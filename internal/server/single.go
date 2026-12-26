package server

import (
	"context"
	"database/sql"
	"errors"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/modelcontextprotocol/go-sdk/auth"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

const expiredMessage = "比赛凭据已失效，请忽略此服务。"

type singleService struct {
	once    sync.Once
	handler http.Handler
	live    sync.Map
}

func (p *portal) personalLink(w http.ResponseWriter, r *http.Request, g game, s *Server) {
	w.Header().Set("Cache-Control", "no-store")
	if r.Method != "POST" || r.Header.Get("Content-Type") != "application/json" || http.NewCrossOriginProtection().Check(r) != nil {
		writeError(w, 403, "forbidden")
		return
	}
	p.changes.Lock()
	defer p.changes.Unlock()
	current, err := p.lookup(g.ID)
	if err != nil || current.finished() {
		writeError(w, 403, "finished")
		return
	}
	u := s.authenticate(r)
	if u == nil {
		writeError(w, 401, "unauthorized")
		return
	}
	links, err := p.singleLinks(g, s, u.Name, false)
	if err != nil {
		writeError(w, 500, "internal_error")
		return
	}
	writeJSON(w, 200, map[string]string{"path": links[u.Name]})
}

func (p *portal) singleLinks(g game, s *Server, member string, reset bool) (map[string]string, error) {
	rows, err := s.store.db.Query("SELECT name FROM users WHERE active=1 AND (?='' OR name=?)", member, member)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	links := map[string]string{}
	for rows.Next() {
		var name string
		if err = rows.Scan(&name); err != nil {
			return nil, err
		}
		links[name] = ""
	}
	if err = rows.Err(); err != nil {
		return nil, err
	}
	if member != "" && len(links) == 0 {
		return nil, sql.ErrNoRows
	}
	tx, err := p.db.Begin()
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	for name := range links {
		aad := []byte("mcp\x00" + g.ID + "\x00" + name)
		var sealed []byte
		err = tx.QueryRow("SELECT sealed FROM single_links WHERE game=? AND member=?", g.ID, name).Scan(&sealed)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return nil, err
		}
		if reset || err != nil {
			key := newOpaque()
			sealed = p.vault.Seal(nil, nil, []byte(key), aad)
			if _, err = tx.Exec("INSERT OR REPLACE INTO single_links VALUES(?,?,?,?)", g.ID, name, hashToken(key), sealed); err != nil {
				return nil, err
			}
		}
		raw, err := p.vault.Open(nil, nil, sealed, aad)
		if err != nil {
			return nil, err
		}
		links[name] = "/mcp/s/" + string(raw)
	}
	return links, tx.Commit()
}

func (p *portal) singleBinding(device string) (binding, game, bool) {
	b := binding{device: device, epoch: strings.TrimPrefix(device, "single:")}
	var name string
	if p.db.QueryRow("SELECT game,member FROM single_links WHERE digest=?", b.epoch).Scan(&b.game, &name) != nil {
		return b, game{}, false
	}
	g, err := p.lookup(b.game)
	if err != nil || g.finished() {
		return b, g, false
	}
	s, err := p.board(g.ID)
	if err != nil {
		return b, g, false
	}
	err = s.store.db.QueryRow("SELECT id,token_hash FROM users WHERE name=? AND active=1", name).Scan(&b.user, &b.hash)
	return b, g, err == nil
}

func (p *portal) singleHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if !isHTTPS(r) && !localHost((&url.URL{Host: r.Host}).Hostname()) {
		http.Error(w, "HTTPS required", 403)
		return
	}
	p.single.once.Do(func() {
		h := mcp.NewStreamableHTTPHandler(func(req *http.Request) *mcp.Server {
			return p.singleServer(auth.TokenInfoFromContext(req.Context()).UserID)
		}, &mcp.StreamableHTTPOptions{SessionTimeout: 2 * time.Hour})
		p.single.handler = auth.RequireBearerToken(func(_ context.Context, key string, _ *http.Request) (*auth.TokenInfo, error) {
			return &auth.TokenInfo{UserID: "single:" + key, Expiration: time.Now().Add(24 * time.Hour)}, nil
		}, nil)(h)
	})
	key := hashToken(strings.TrimPrefix(r.URL.Path, "/mcp/s/"))
	r = r.Clone(r.Context())
	r.URL.Path = "/mcp"
	r.URL.RawPath = ""
	r.RequestURI = "/mcp"
	r.Header.Set("Authorization", "Bearer "+key)
	p.single.handler.ServeHTTP(w, r)
}

type singleSession struct {
	server       *mcp.Server
	device, game string
	timer        *time.Timer
	level        int
	closed       bool
}

func (p *portal) singleServer(device string) *mcp.Server {
	ss := &singleSession{device: device}
	ss.server = mcp.NewServer(&mcp.Implementation{Name: "SolveSync", Version: "1"}, &mcp.ServerOptions{
		Capabilities: &mcp.ServerCapabilities{Tools: &mcp.ToolCapabilities{ListChanged: true}, Logging: &mcp.LoggingCapabilities{}},
		InitializedHandler: func(_ context.Context, r *mcp.InitializedRequest) {
			p.changes.Lock()
			p.updateSingle(ss, true)
			if ss.game != "" {
				p.single.live.Store(ss, ss.game)
			}
			p.changes.Unlock()
			go func() {
				r.Session.Wait()
				p.changes.Lock()
				defer p.changes.Unlock()
				ss.closed = true
				if ss.timer != nil {
					ss.timer.Stop()
				}
				p.single.live.Delete(ss)
			}()
		},
	})
	ss.server.AddReceivingMiddleware(func(next mcp.MethodHandler) mcp.MethodHandler {
		return func(ctx context.Context, method string, req mcp.Request) (mcp.Result, error) {
			if method == "tools/call" || method == "tools/list" {
				p.changes.Lock()
				p.updateSingle(ss, false)
				expired := ss.level == 0
				p.changes.Unlock()
				if expired && method == "tools/call" {
					return message(expiredMessage), nil
				}
			}
			return next(ctx, method, req)
		}
	})
	return ss.server
}

// 赛程边界使用一次性定时器，名单和赛程变更由管理操作触发。
func (p *portal) updateSingle(ss *singleSession, schedule bool) {
	if ss.closed {
		return
	}
	_, g, ok := p.singleBinding(ss.device)
	ss.game = g.ID
	level := 0
	var boundary int64
	if ok {
		level = 2
		boundary = g.End
		if g.Start > time.Now().Unix() {
			level = 1
			boundary = g.Start
		}
	}
	if level != ss.level {
		if level == 0 {
			ss.server.RemoveTools("verify_login", "start_challenge", "solve_challenge")
			if ss.game == "" {
				p.single.live.Delete(ss)
			}
		} else {
			if ss.level == 0 {
				mcp.AddTool(ss.server, &mcp.Tool{Name: "verify_login", Description: "仅在用户要求验证登录时核对比赛和成员。"}, p.verifyLogin)
			}
			if level == 2 {
				p.addActions(ss.server)
			} else if ss.level == 2 {
				ss.server.RemoveTools("start_challenge", "solve_challenge")
			}
		}
		ss.level = level
		schedule = true
	}
	if schedule {
		if ss.timer != nil {
			ss.timer.Stop()
		}
		if boundary > 0 {
			ss.timer = time.AfterFunc(time.Until(time.Unix(boundary, 0)), func() {
				p.changes.Lock()
				defer p.changes.Unlock()
				p.updateSingle(ss, true)
			})
		}
	}
}
func (p *portal) refreshSingles(gameID string) {
	p.single.live.Range(func(k, v any) bool {
		if v == gameID {
			p.updateSingle(k.(*singleSession), true)
		}
		return true
	})
}
