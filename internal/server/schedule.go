package server

import (
	"context"
	"errors"
	"path/filepath"
	"strings"
	"time"
)

func (g game) finished() bool { return g.End != 0 && time.Now().Unix() >= g.End }

func (p *portal) remove(g game) error {
	tx, err := p.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if g.ID == "original" {
		if _, err = tx.Exec("INSERT OR REPLACE INTO meta VALUES('originalState','deleted')"); err != nil {
			return err
		}
	}
	if _, err = tx.Exec("DELETE FROM saved_links WHERE game=?", g.ID); err != nil {
		return err
	}
	if _, err = tx.Exec("DELETE FROM games WHERE id=?", g.ID); err != nil {
		return err
	}
	if err = tx.Commit(); err != nil {
		return err
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	if s := p.games[g.ID]; s != nil {
		s.hub.Close()
		if s != p.base {
			s.store.Close()
			delete(p.games, g.ID)
		}
	}
	return nil
}

func (p *portal) edit(ctx context.Context, s *Server, g game, b request) (map[string]string, error) {
	invalid := errors.New("invalid contest")
	b.Title = strings.TrimSpace(b.Title)
	b.Team = strings.TrimSpace(b.Team)
	now := time.Now().Unix()
	if b.Title == "" || b.Team == "" || len(b.Members) > 200 || b.Start < 0 || g.Start <= now && b.Start != g.Start || b.End <= now || b.End <= b.Start {
		if !(g.ID == "original" && b.Start == 0 && b.End == 0 && b.Title != "" && b.Team != "" && len(b.Members) <= 200) {
			return nil, invalid
		}
	}
	roles := map[string]string{}
	for i, name := range append([]string{b.Captain}, b.Members...) {
		name = strings.TrimSpace(name)
		if name == "" || roles[name] != "" || len(name) > 200 {
			return nil, invalid
		}
		roles[name] = "member"
		if i == 0 {
			roles[name] = "captain"
		}
	}
	links := map[string]string{}
	prefix := "/"
	table := "games"
	conn, err := s.store.db.Conn(ctx)
	if err != nil {
		return nil, err
	}
	defer conn.Close()
	// 新比赛的名单和管理库中的赛程使用同一连接提交，校验失败时一起回滚。
	if g.ID != "original" {
		prefix = "/g/" + g.ID + "/"
		table = "catalog.games"
		if _, err = conn.ExecContext(ctx, "ATTACH DATABASE ? AS catalog", filepath.Join(p.base.cfg.DataDir, "team.db")); err != nil {
			return nil, err
		}
		defer conn.ExecContext(context.Background(), "DETACH DATABASE catalog")
	}
	tx, err := conn.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	res, err := tx.Exec("UPDATE "+table+" SET title=?,team=?,start=?,finish=? WHERE id=? AND (finish=0 OR finish>unixepoch())", b.Title, b.Team, b.Start, b.End, g.ID)
	if err != nil {
		return nil, err
	}
	if n, _ := res.RowsAffected(); n != 1 {
		return nil, invalid
	}
	if g.ID == "original" {
		if _, err = tx.Exec("INSERT OR REPLACE INTO meta VALUES('originalState','managed')"); err != nil {
			return nil, err
		}
	}
	rows, err := tx.Query("SELECT name,role FROM users WHERE active=1")
	if err != nil {
		return nil, err
	}
	old := map[string]string{}
	for rows.Next() {
		var name, role string
		if err = rows.Scan(&name, &role); err != nil {
			rows.Close()
			return nil, err
		}
		old[name] = role
	}
	if err = rows.Err(); err != nil {
		return nil, err
	}
	rows.Close()
	for name := range old {
		if roles[name] == "" {
			if _, err = tx.Exec("UPDATE users SET active=0,token_hash=lower(hex(randomblob(32))) WHERE name=?", name); err != nil {
				return nil, err
			}
		}
	}
	if _, err = tx.Exec("DELETE FROM claims WHERE user_id IN (SELECT id FROM users WHERE active=0)"); err != nil {
		return nil, err
	}
	for name, role := range roles {
		if old[name] != "" {
			if _, err = tx.Exec("UPDATE users SET role=? WHERE name=?", role, name); err != nil {
				return nil, err
			}
			continue
		}
		token, e := generateToken()
		if e != nil {
			return nil, e
		}
		if _, err = tx.Exec("INSERT INTO users(name,role,token_hash,created_at) VALUES(?,?,?,unixepoch()) ON CONFLICT(name) DO UPDATE SET active=1,role=excluded.role,token_hash=excluded.token_hash", name, role, hashToken(token)); err != nil {
			return nil, err
		}
		links[name] = prefix + "#t=" + token
	}
	if _, err = tx.Exec("INSERT OR REPLACE INTO meta VALUES('contestName',?),('teamName',?)", b.Title, b.Team); err != nil {
		return nil, err
	}
	if _, err = bumpVersion(ctx, tx); err != nil {
		return nil, err
	}
	ev, err := insertEvent(ctx, tx, "update", 0, "", "", "", now)
	if err != nil {
		return nil, err
	}
	if err = tx.Commit(); err != nil {
		return nil, err
	}
	s.hub.mu.Lock()
	for c := range s.hub.clients {
		if old[c.name] != roles[c.name] {
			c.close()
		}
	}
	s.hub.mu.Unlock()
	s.hub.Broadcast(ev)
	return links, nil
}
func (s *Store) originalManaged() bool {
	var value string
	return s.db.QueryRow("SELECT value FROM meta WHERE key='originalState'").Scan(&value) == nil
}
