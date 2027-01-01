package server

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	sseHeartbeat = 25 * time.Second
	sseBuffer    = 256
)

type Event struct {
	ID          int64  `json:"id"`
	Type        string `json:"type"`
	ChallengeID int64  `json:"challengeId"`
	Category    string `json:"category"`
	Title       string `json:"title"`
	By          string `json:"by"`
	At          int64  `json:"at"`
	Test        bool   `json:"test,omitempty"`
}

type sseClient struct {
	name       string
	permission string
	presence   chan struct{}
	ch         chan Event
	done       chan struct{}
	once       sync.Once
}

func (c *sseClient) close() {
	c.once.Do(func() { close(c.done) })
}

func (c *sseClient) alive() bool {
	select {
	case <-c.done:
		return false
	default:
		return true
	}
}

type Hub struct {
	mu      sync.Mutex
	clients map[*sseClient]struct{}
	closed  bool
}

func newHub() *Hub {
	return &Hub{clients: make(map[*sseClient]struct{})}
}

// Broadcast 向所有在线连接投递事件，返回成功入队的连接数；缓冲已满的连接视为失联并注销。
func (h *Hub) Broadcast(ev Event) int {
	h.mu.Lock()
	defer h.mu.Unlock()
	delivered := 0
	for c := range h.clients {
		select {
		case c.ch <- ev:
			delivered++
		default:
			delete(h.clients, c)
			c.close()
		}
	}
	return delivered
}

func (h *Hub) Close() {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.closed = true
	for c := range h.clients {
		delete(h.clients, c)
		c.close()
	}
}

func (h *Hub) subscribe(ctx context.Context, lastID int64, replay bool, store *Store) (*sseClient, []Event, error) {
	// 注册与历史查询在同一临界区内完成，保证补发事件与实时通道之间没有间隙。
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.closed {
		return nil, nil, fmt.Errorf("server closed")
	}
	c := &sseClient{ch: make(chan Event, sseBuffer), done: make(chan struct{})}
	h.clients[c] = struct{}{}
	if !replay {
		return c, nil, nil
	}
	events, err := eventsAfter(ctx, store.db, lastID)
	if err != nil {
		delete(h.clients, c)
		return nil, nil, err
	}
	return c, events, nil
}

func (h *Hub) unregister(c *sseClient) {
	h.mu.Lock()
	delete(h.clients, c)
	h.presenceChangedLocked()
	h.mu.Unlock()
	c.close()
}

func encodeEvent(ev Event) ([]byte, error) {
	data, err := json.Marshal(ev)
	if err != nil {
		return nil, err
	}
	var b bytes.Buffer
	if ev.ID > 0 {
		fmt.Fprintf(&b, "id: %d\n", ev.ID)
	}
	b.WriteString("data: ")
	b.Write(data)
	b.WriteString("\n\n")
	return b.Bytes(), nil
}

// Serve 处理 GET /api/events；补发完成后转入实时推送，直至连接失效或服务关闭。
func (h *Hub) Serve(w http.ResponseWriter, r *http.Request, store *Store, viewer *User) {
	flusher, ok := w.(http.Flusher)
	if !ok {
		writeError(w, http.StatusInternalServerError, "stream_unsupported")
		return
	}

	var lastID int64
	replay := false
	if v := strings.TrimSpace(r.Header.Get("Last-Event-ID")); v != "" {
		if id, err := strconv.ParseInt(v, 10, 64); err == nil && id >= 0 {
			lastID = id
			replay = true
		}
	}

	c, replayEvents, err := h.subscribe(r.Context(), lastID, replay, store)
	if err != nil {
		if h.isClosed() {
			writeError(w, http.StatusServiceUnavailable, "shutting_down")
		} else {
			writeError(w, http.StatusInternalServerError, "internal_error")
		}
		return
	}
	defer h.unregister(c)
	h.mu.Lock()
	c.name = viewer.Name
	c.permission = r.URL.Query().Get("notify")
	if viewer.Role == "captain" {
		c.presence = make(chan struct{}, 1)
	}
	h.presenceChangedLocked()
	h.mu.Unlock()

	hdr := w.Header()
	hdr.Set("Content-Type", "text/event-stream")
	hdr.Set("Cache-Control", "no-cache")
	hdr.Set("X-Accel-Buffering", "no")
	hdr.Set("Connection", "keep-alive")
	w.WriteHeader(http.StatusOK)
	flusher.Flush()

	// 补发期间可能有新事件在注册前提交、解锁后发布，其 id 不大于 lastID 时已涵盖在补发范围或客户端已持有，跳过。
	for _, ev := range replayEvents {
		frame, err := encodeEvent(ev)
		if err != nil {
			return
		}
		if _, err := w.Write(frame); err != nil {
			return
		}
	}
	if len(replayEvents) > 0 {
		flusher.Flush()
	}

	valid, _ := r.Context().Value(streamKey{}).(func() bool)
	var check <-chan time.Time
	if valid != nil {
		expiry := time.NewTicker(time.Second)
		defer expiry.Stop()
		check = expiry.C
	}
	ticker := time.NewTicker(sseHeartbeat)
	defer ticker.Stop()

	for {
		select {
		case <-r.Context().Done():
			return
		case <-c.done:
			return
		case <-c.presence:
			if valid != nil && !valid() {
				return
			}
			data, err := json.Marshal(h.onlineMembers())
			if err != nil {
				return
			}
			if _, err := fmt.Fprintf(w, "event: presence\ndata: %s\n\n", data); err != nil {
				return
			}
			flusher.Flush()
		case ev := <-c.ch:
			if valid != nil && !valid() {
				return
			}
			if !c.alive() || r.Context().Err() != nil {
				return
			}
			if ev.ID > 0 && replay && ev.ID <= lastID {
				continue
			}
			frame, err := encodeEvent(ev)
			if err != nil {
				continue
			}
			if _, err := w.Write(frame); err != nil {
				return
			}
			flusher.Flush()
		case <-check:
			if !valid() {
				_, _ = io.WriteString(w, "event: expired\ndata: {}\n\n")
				flusher.Flush()
				return
			}
		case <-ticker.C:
			if !c.alive() || r.Context().Err() != nil {
				return
			}
			if _, err := io.WriteString(w, ": ping\n\n"); err != nil {
				return
			}
			flusher.Flush()
		}
	}
}

func (h *Hub) isClosed() bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.closed
}

// 队长只需最新快照，合并尚未发送的变化。
func (h *Hub) presenceChangedLocked() {
	for c := range h.clients {
		select {
		case c.presence <- struct{}{}:
		default:
		}
	}
}

// 键为在线成员，值表示所有连接均明确报告未授权。
func (h *Hub) onlineMembers() map[string]bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	online := make(map[string]bool)
	for c := range h.clients {
		if c.name == "" {
			continue
		}
		missing, seen := online[c.name]
		online[c.name] = (!seen || missing) && c.permission == "off"
	}
	return online
}
