package server

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"os"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

type problemItem struct {
	Category string `json:"category"`
	Title    string `json:"title"`
}

func validLabel(s string) bool {
	n := utf8.RuneCountInString(s)
	return n >= 1 && n <= 100
}

func loadProblems(path string) ([]problemItem, error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	if trimmed := strings.TrimSpace(string(raw)); !strings.HasPrefix(trimmed, "[") {
		return nil, errors.New("顶层结构应为数组")
	}
	var items []problemItem
	if err := json.Unmarshal(raw, &items); err != nil {
		return nil, fmt.Errorf("解析失败: %w", err)
	}
	seen := make(map[[2]string]bool, len(items))
	out := make([]problemItem, 0, len(items))
	for i, it := range items {
		cat := strings.TrimSpace(it.Category)
		title := strings.TrimSpace(it.Title)
		if !validLabel(cat) || !validLabel(title) {
			return nil, fmt.Errorf("第 %d 条题目的 category 或 title 非法", i+1)
		}
		key := [2]string{cat, title}
		if seen[key] {
			return nil, fmt.Errorf("第 %d 条题目与前面重复", i+1)
		}
		seen[key] = true
		out = append(out, problemItem{Category: cat, Title: title})
	}
	return out, nil
}

// importProblems 以 category+title 为键同步导入题；已解题目的解题状态保持不变，移除的题目仅归档。
func importProblems(ctx context.Context, store *Store, path string) (bool, error) {
	items, err := loadProblems(path)
	if err != nil {
		return false, err
	}
	present := make(map[[2]string]bool, len(items))
	for _, it := range items {
		present[[2]string{it.Category, it.Title}] = true
	}
	changed := false
	err = store.writeTx(ctx, func(conn *sql.Conn) error {
		changed = false
		now := time.Now().Unix()
		for _, it := range items {
			var id int64
			var archived int
			err := conn.QueryRowContext(ctx,
				"SELECT id, archived FROM challenges WHERE category=? AND title=?", it.Category, it.Title).Scan(&id, &archived)
			switch {
			case errors.Is(err, sql.ErrNoRows):
				if _, err := conn.ExecContext(ctx,
					"INSERT INTO challenges(category, title, source, archived, created_at, updated_at) VALUES(?, ?, 'import', 0, ?, ?)",
					it.Category, it.Title, now, now); err != nil {
					return err
				}
				changed = true
			case err != nil:
				return err
			case archived != 0:
				if _, err := conn.ExecContext(ctx, "UPDATE challenges SET archived=0, updated_at=? WHERE id=?", now, id); err != nil {
					return err
				}
				changed = true
			}
		}

		rows, err := conn.QueryContext(ctx, "SELECT id, category, title FROM challenges WHERE source='import' AND archived=0")
		if err != nil {
			return err
		}
		var toArchive []int64
		for rows.Next() {
			var id int64
			var cat, title string
			if err := rows.Scan(&id, &cat, &title); err != nil {
				rows.Close()
				return err
			}
			if !present[[2]string{cat, title}] {
				toArchive = append(toArchive, id)
			}
		}
		if err := rows.Close(); err != nil {
			return err
		}
		if err := rows.Err(); err != nil {
			return err
		}
		for _, id := range toArchive {
			if _, err := conn.ExecContext(ctx, "UPDATE challenges SET archived=1, updated_at=? WHERE id=?", now, id); err != nil {
				return err
			}
			changed = true
		}
		if !changed {
			return nil
		}
		if _, err := bumpVersion(ctx, conn); err != nil {
			return err
		}
		_, err = insertEvent(ctx, conn, "update", 0, "system", "", "", now)
		return err
	})
	if err != nil {
		return false, err
	}
	return changed, nil
}

type problemWatcher struct {
	store *Store
	path  string

	mu   sync.Mutex
	seen bool
	mod  time.Time
	size int64
}

func (w *problemWatcher) Check(ctx context.Context) {
	if w.store.originalManaged() {
		var end int64
		if w.store.db.QueryRow("SELECT finish FROM games WHERE id='original'").Scan(&end) != nil || end > 0 && time.Now().Unix() >= end {
			return
		}
	}
	info, err := os.Stat(w.path)
	if err != nil {
		w.mu.Lock()
		w.seen = false
		w.mu.Unlock()
		return
	}
	w.mu.Lock()
	changed := !w.seen || !info.ModTime().Equal(w.mod) || info.Size() != w.size
	if changed {
		w.seen = true
		w.mod = info.ModTime()
		w.size = info.Size()
	}
	w.mu.Unlock()
	if !changed {
		return
	}
	_, err = importProblems(ctx, w.store, w.path)
	if err != nil {
		log.Printf("警告：导入题目文件 %s 失败，保持原数据: %v", w.path, err)
	}
}

func (w *problemWatcher) Run(ctx context.Context) {
	ticker := time.NewTicker(2 * time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			w.Check(ctx)
		}
	}
}
