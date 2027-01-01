package server

import (
	"context"
	"database/sql"
	"net/http"
	"net/url"
	"path/filepath"
	"strings"
	"time"
)

func (p *portal) rebuildIndex() error {
	rows, err := p.db.Query("SELECT id FROM games")
	if err != nil {
		return err
	}
	var ids []string
	for rows.Next() {
		var id string
		if err = rows.Scan(&id); err != nil {
			rows.Close()
			return err
		}
		ids = append(ids, id)
	}
	if err = rows.Err(); err != nil {
		rows.Close()
		return err
	}
	rows.Close()
	if _, err = p.db.Exec("DELETE FROM member_tokens"); err != nil {
		return err
	}
	for _, id := range ids {
		if id == "original" {
			err = p.indexMembers(id, p.db)
		} else {
			path, err := filepath.Abs(filepath.Join(p.base.cfg.DataDir, "games", id, "team.db"))
			if err != nil {
				return err
			}
			u := url.URL{Scheme: "file", Path: path, RawQuery: "mode=ro"}
			db, err := sql.Open("sqlite", u.String())
			if err != nil {
				return err
			}
			err = p.indexMembers(id, db)
			db.Close()
			if err != nil {
				return err
			}
		}
		if err != nil {
			return err
		}
	}
	return nil
}
func (p *portal) indexMembers(id string, db *sql.DB) error {
	rows, err := db.Query("SELECT id,token_hash FROM users WHERE active=1 AND token_hash IS NOT NULL")
	if err != nil {
		return err
	}
	defer rows.Close()
	members := map[int64]string{}
	for rows.Next() {
		var uid int64
		var digest string
		if err = rows.Scan(&uid, &digest); err != nil {
			return err
		}
		members[uid] = digest
	}
	if err = rows.Err(); err != nil {
		return err
	}
	// 历史比赛与管理库共用单连接，读取完成后再启动写事务。
	rows.Close()
	tx, err := p.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err = tx.Exec("DELETE FROM member_tokens WHERE game_id=?", id); err != nil {
		return err
	}
	for uid, digest := range members {
		if _, err = tx.Exec("INSERT INTO member_tokens VALUES(?,?,?)", digest, id, uid); err != nil {
			return err
		}
	}
	if _, err = tx.Exec("DELETE FROM member_sessions WHERE game_id=? AND token_hash NOT IN (SELECT token_hash FROM member_tokens WHERE game_id=?)", id, id); err != nil {
		return err
	}
	return tx.Commit()
}

func memberByDigest(s *Server, digest string) (*User, error) {
	var u User
	err := s.store.db.QueryRow("SELECT id,name,role FROM users WHERE token_hash=? AND active=1", digest).Scan(&u.ID, &u.Name, &u.Role)
	u.Active = true
	return &u, err
}
func (p *portal) resolveMember(digest, scope string) (game, *Server, *User, error) {
	var id string
	var uid int64
	err := p.db.QueryRow("SELECT game_id,user_id FROM member_tokens WHERE token_hash=?", digest).Scan(&id, &uid)
	if err != nil || scope != "" && scope != id {
		return game{}, nil, nil, sql.ErrNoRows
	}
	g, err := p.lookup(id)
	if err != nil {
		return g, nil, nil, err
	}
	s, err := p.board(id)
	if err != nil {
		return g, nil, nil, err
	}
	u, err := memberByDigest(s, digest)
	if err != nil || uid != u.ID {
		return g, nil, nil, sql.ErrNoRows
	}
	return g, s, u, nil
}
func lifetime(end, now int64) (string, int64, int) {
	if end > now {
		return "contest", end + 7200, int(end + 7200 - now)
	}
	return "review", now + 7200, 0
}
func (p *portal) memberLogin(w http.ResponseWriter, r *http.Request, scope, previous string) {
	var body loginBody
	if !p.memberLimit.allow(r) {
		writeError(w, 429, "rate_limited")
		return
	}
	if e := decodeBody(w, r, &body); e != nil {
		writeError(w, e.status, e.code)
		return
	}
	p.changes.Lock()
	defer p.changes.Unlock()
	digest := hashToken(body.Token)
	g, _, u, err := p.resolveMember(digest, scope)
	if err != nil || body.Token == "" {
		writeError(w, 401, "invalid_token")
		return
	}
	value, err := generateToken()
	if err != nil {
		writeError(w, 500, "internal")
		return
	}
	now := time.Now().Unix()
	kind, expires, age := lifetime(g.End, now)
	tx, err := p.db.Begin()
	if err != nil {
		writeError(w, 500, "internal")
		return
	}
	defer tx.Rollback()
	if _, err = tx.Exec("DELETE FROM member_sessions WHERE expires_at<=? OR session_hash=?", now, previous); err == nil {
		_, err = tx.Exec("INSERT INTO member_sessions VALUES(?,?,?,?,?,?,?)", hashToken(value), g.ID, u.ID, digest, now, expires, kind)
	}
	if err != nil || tx.Commit() != nil {
		writeError(w, 500, "internal")
		return
	}
	setSessionCookie(w, r, value, age)
	w.Header().Set("X-Board-Session", hashToken(hashToken(value)))
	writeJSON(w, 200, map[string]any{"user": UserInfo{Name: u.Name, Role: u.Role}})
}

type streamKey struct{}

func (p *portal) memberAPI(w http.ResponseWriter, r *http.Request, scope string) {
	w.Header().Set("Cache-Control", "no-store")
	path := r.URL.Path
	c, _ := r.Cookie(cookieName(r))
	key := ""
	if c != nil {
		key = hashToken(c.Value)
	}
	if path == "/api/login" || path == "/api/logout" {
		if r.Method != "POST" {
			p.base.methodNotAllowed(w)
			return
		}
		if path == "/api/login" {
			p.memberLogin(w, r, scope, key)
			return
		}
	}
	marker := hashToken(key)
	if expected := r.Header.Get("X-Board-Session"); expected != "" && expected != marker {
		writeError(w, 401, "unauthorized")
		return
	}
	if path == "/api/logout" {
		if _, err := p.db.Exec("DELETE FROM member_sessions WHERE session_hash=?", key); err != nil {
			writeError(w, 500, "internal")
			return
		}
		setSessionCookie(w, r, "", -1)
		w.WriteHeader(204)
		return
	}
	var id, digest string
	err := p.db.QueryRow("SELECT game_id,token_hash FROM member_sessions WHERE session_hash=? AND expires_at>unixepoch()", key).Scan(&id, &digest)
	if err != nil || scope != "" && id != scope {
		writeError(w, 401, "unauthorized")
		return
	}
	g, s, u, err := p.resolveMember(digest, id)
	if err != nil {
		writeError(w, 401, "unauthorized")
		return
	}
	w.Header().Set("X-Board-Session", marker)
	if !g.allowBoard(w, r, strings.TrimPrefix(path, "/")) {
		return
	}
	ctx := context.WithValue(r.Context(), memberKey{}, u)
	if path == "/api/events" {
		ctx = context.WithValue(ctx, streamKey{}, func() bool {
			var valid bool
			return p.db.QueryRow("SELECT expires_at>unixepoch() FROM member_sessions WHERE session_hash=?", key).Scan(&valid) == nil && valid
		})
	}
	r = r.WithContext(ctx)
	if path == "/api/mcp-link" {
		p.personalLink(w, r, g, s)
		return
	}
	s.ServeHTTP(w, r)
}
