package server

import (
	"context"
	"crypto/cipher"
	"database/sql"
	"encoding/json"
	"net"
	"net/http"

	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
)

type portal struct {
	single singleService
	agents agentService
	vault  cipher.AEAD
	*accounts
	base    *Server
	mu      sync.Mutex
	changes sync.Mutex
	games   map[string]*Server
}
type game struct {
	ID, Owner, Title, Team string
	Start, End             int64
}
type request struct {
	Current, Confirm                                 string
	Action, Name, Password, ID, Title, Team, Captain string
	Members                                          []string
	Start, End                                       int64
}

func newPortal(base *Server) (*portal, error) {
	a, err := newAccounts(base.store.db)
	if err != nil {
		return nil, err
	}
	vault, err := linkCipher(base.cfg.DataDir)
	if err != nil {
		return nil, err
	}
	_, err = a.db.Exec(`CREATE TABLE IF NOT EXISTS single_links(game TEXT,member TEXT,digest TEXT UNIQUE,sealed BLOB,PRIMARY KEY(game,member)); CREATE TABLE IF NOT EXISTS saved_links(game TEXT,member TEXT,sealed BLOB,PRIMARY KEY(game,member));
 CREATE TABLE IF NOT EXISTS games(id TEXT PRIMARY KEY,owner TEXT,title TEXT,team TEXT,start INTEGER,finish INTEGER,raw BLOB);
 INSERT OR IGNORE INTO games SELECT 'original','root',COALESCE(NULLIF((SELECT value FROM meta WHERE key='contestName'),''),'原有比赛'),COALESCE((SELECT value FROM meta WHERE key='teamName'),''),0,0,'{}' WHERE (EXISTS(SELECT 1 FROM users) OR EXISTS(SELECT 1 FROM challenges)) AND NOT EXISTS(SELECT 1 FROM meta WHERE key='originalState' AND value='deleted')`)
	return &portal{vault: vault, accounts: a, base: base, games: map[string]*Server{"original": base}}, err
}
func (p *portal) board(id string) (*Server, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if s := p.games[id]; s != nil {
		return s, nil
	}
	cfg := p.base.cfg
	cfg.DataDir = filepath.Join(cfg.DataDir, "games", id)
	st, err := openStore(cfg.DataDir)
	if err != nil {
		return nil, err
	}
	secret, err := st.secret(context.Background())
	if err != nil {
		st.Close()
		return nil, err
	}
	s := &Server{store: st, secret: secret, cfg: cfg, hub: newHub()}
	p.games[id] = s
	return s, nil
}
func (p *portal) lookup(id string) (g game, err error) {
	err = p.db.QueryRow("SELECT id,owner,title,team,start,finish FROM games WHERE id=?", id).Scan(&g.ID, &g.Owner, &g.Title, &g.Team, &g.Start, &g.End)
	return
}

type gameKey struct{}

func (p *portal) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Referrer-Policy", "no-referrer")
	path := r.URL.Path
	if strings.HasPrefix(path, "/mcp/s/") {
		p.singleHTTP(w, r)
		return
	}
	if path == "/mcp" || path == "/mcp/bind" || path == "/mcp/setup" || strings.HasPrefix(path, "/oauth/") || strings.HasPrefix(path, "/.well-known/oauth-") {
		p.serveAgent(w, r)
		return
	}
	if path == "/site-footer" && r.Method == "GET" {
		p.footer(w)
		return
	}
	if path == "/manage" || path == "/manage/" {
		w.Header().Set("Content-Security-Policy", "default-src 'self'; img-src 'self' https:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")
		r.URL.Path = "/manage.html"
		serveStatic(w, r)
		return
	}
	if path == "/manage/api" {
		p.manage(w, r)
		return
	}
	if strings.HasPrefix(path, "/g/") {
		id, tail, ok := strings.Cut(path[3:], "/")
		g, err := p.lookup(id)
		if !ok || id == "original" || err != nil {
			http.NotFound(w, r)
			return
		}
		if strings.HasPrefix(tail, "api/") && !g.allowBoard(w, r, tail) {
			return
		}
		s, err := p.board(id)
		if err != nil {
			writeError(w, 500, "比赛暂不可用")
			return
		}
		r.URL.Path = "/" + tail
		r = r.WithContext(context.WithValue(r.Context(), gameKey{}, id))
		if tail == "api/mcp-link" {
			p.personalLink(w, r, g, s)
			return
		}
		s.ServeHTTP(w, r)
		return
	}
	if path == "/" {
		if _, err := p.lookup("original"); err == sql.ErrNoRows {
			http.Redirect(w, r, "/manage/", http.StatusFound)
			return
		}
	}
	if strings.HasPrefix(path, "/api/") {
		g, err := p.lookup("original")
		if err != nil {
			http.NotFound(w, r)
			return
		}
		if !g.allowBoard(w, r, strings.TrimPrefix(path, "/")) {
			return
		}
		if path == "/api/mcp-link" {
			p.personalLink(w, r, g, p.base)
			return
		}

	}
	p.base.ServeHTTP(w, r)
}
func localSetup(r *http.Request) bool {
	remote, _, _ := net.SplitHostPort(r.RemoteAddr)
	host, _, _ := net.SplitHostPort(r.Host)
	return net.ParseIP(remote).IsLoopback() && net.ParseIP(host).IsLoopback() && r.Header.Get("X-Forwarded-For") == ""
}
func (p *portal) manage(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if r.Method != "POST" || r.Header.Get("X-Manager") != "1" || http.NewCrossOriginProtection().Check(r) != nil {
		writeError(w, 403, "请求来源无效")
		return
	}
	var b request
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, 65536)).Decode(&b) != nil {
		writeError(w, 400, "请求格式错误")
		return
	}
	if b.Action != "login" && b.Action != "list" && b.Action != "detail" && b.Action != "export" {
		p.changes.Lock()
		defer p.changes.Unlock()
	}
	actor := p.identify(r)
	audit := func(target string) { p.db.Exec("INSERT INTO audit VALUES(unixepoch(),?,?,?)", actor, b.Action, target) }
	fail := func() { writeError(w, 400, "请检查名称、密码长度、时间范围及成员是否重复") }
	if b.Action == "login" {
		p.login(w, r, b.Name, b.Password)
		return
	}
	if actor == "" {
		var n int
		if localSetup(r) && p.db.QueryRow("SELECT count(*) FROM managers").Scan(&n) == nil && n == 0 {
			if b.Action == "setup" {
				if p.change("add", "root", b.Password) != nil {
					fail()
					return
				}
				p.login(w, r, "root", b.Password)
				return
			}
			writeJSON(w, 200, map[string]bool{"setup": true})
			return
		}
		writeError(w, 401, "请登录")
		return
	}
	switch b.Action {
	case "rename", "selfPassword":
		if _, ok := p.check(r, actor, b.Current); !ok {
			writeError(w, 403, "当前密码错误或请求过于频繁")
			return
		}
		if b.Action == "rename" {
			if actor == "root" || !accountName.MatchString(b.Name) || strings.EqualFold(b.Name, "root") || actor == b.Name {
				fail()
				return
			}
			if p.rename(actor, b.Name) != nil {
				writeError(w, 409, "账号名称已被使用")
				return
			}
			audit(b.Name)
		} else {
			if b.Current == b.Password || p.change("password", actor, b.Password) != nil {
				writeError(w, 400, "新密码须与原密码不同，长度为 至少 8 个字符，最多 256 字节")
				return
			}
			audit(actor)
			managerCookie(w, r, "", -1)
		}
	case "footer":
		if actor != "root" {
			writeError(w, 403, "仅限 root")
			return
		}
		if len(b.Title) > 8192 {
			writeError(w, 400, "页脚超过 8192 字节")
			return
		}
		if _, err := p.db.Exec("INSERT OR REPLACE INTO meta VALUES('footer',?)", b.Title); err != nil {
			fail()
			return
		}
		audit("footer")
	case "logout":
		c, _ := r.Cookie("manager_session")
		if _, err := p.db.Exec("DELETE FROM sessions WHERE id=?", hashToken(c.Value)); err != nil {
			fail()
			return
		}
		managerCookie(w, r, "", -1)
	case "list":
		rows, err := p.db.Query("SELECT id,owner,title,team,start,finish FROM games WHERE owner=? OR ?='root' ORDER BY start DESC", actor, actor)
		if err != nil {
			fail()
			return
		}
		defer rows.Close()
		games := []game{}
		for rows.Next() {
			var g game
			if rows.Scan(&g.ID, &g.Owner, &g.Title, &g.Team, &g.Start, &g.End) != nil {
				fail()
				return
			}
			games = append(games, g)
		}
		users := map[string]bool{}
		if actor == "root" {
			rows, err := p.db.Query("SELECT name,enabled FROM managers ORDER BY name")
			if err != nil {
				fail()
				return
			}
			defer rows.Close()
			for rows.Next() {
				var name string
				var enabled bool
				if rows.Scan(&name, &enabled) != nil {
					fail()
					return
				}
				users[name] = enabled
			}
		}
		writeJSON(w, 200, map[string]any{"actor": actor, "games": games, "users": users})
		return
	case "add", "disable", "enable", "password":
		if actor != "root" {
			writeError(w, 403, "仅限 root")
			return
		}
		if b.Action == "add" && strings.EqualFold(b.Name, "root") || p.change(b.Action, b.Name, b.Password) != nil {
			fail()
			return
		}
		audit(b.Name)
	case "create":
		b.Title = strings.TrimSpace(b.Title)
		b.Team = strings.TrimSpace(b.Team)
		if b.Title == "" || b.Team == "" || !validTimes(b.Start, b.End) || len(b.Members) > 200 {
			fail()
			return
		}
		names := map[string]string{}
		for i, n := range append([]string{b.Captain}, b.Members...) {
			n = strings.TrimSpace(n)
			if n == "" || names[n] != "" || len(n) > 200 {
				fail()
				return
			}
			names[n] = "member"
			if i == 0 {
				names[n] = "captain"
			}
		}
		id, err := generateToken()
		if err != nil {
			fail()
			return
		}
		id = id[:16]
		s, err := p.board(id)
		if err != nil {
			fail()
			return
		}
		links := map[string]string{}
		err = s.store.writeTx(r.Context(), func(conn *sql.Conn) error {
			if _, err := conn.ExecContext(r.Context(), "INSERT INTO meta VALUES('contestName',?),('teamName',?)", b.Title, b.Team); err != nil {
				return err
			}
			for _, rawName := range append([]string{b.Captain}, b.Members...) {
				name := strings.TrimSpace(rawName)
				role := names[name]
				token, err := generateToken()
				if err != nil {
					return err
				}
				if _, err = conn.ExecContext(r.Context(), "INSERT INTO users(name,role,token_hash,created_at) VALUES(?,?,?,unixepoch())", name, role, hashToken(token)); err != nil {
					return err
				}
				links[name] = "/g/" + id + "/#t=" + token
			}
			return nil
		})
		if err != nil {
			fail()
			return
		}
		raw, _ := json.MarshalIndent(map[string]any{"version": 1, "contestName": b.Title, "teamName": b.Team, "start": b.Start, "end": b.End, "members": names}, "", "  ")
		if _, err = p.db.Exec("INSERT INTO games VALUES(?,?,?,?,?,?,?)", id, actor, b.Title, b.Team, b.Start, b.End, raw); err != nil {
			fail()
			return
		}
		if p.saveLinks(id, links) != nil {
			writeError(w, 500, "比赛已创建，链接保存失败")
			return
		}
		audit(id)
		writeJSON(w, 200, links)
		return
	default:
		g, err := p.lookup(b.ID)
		if err != nil || actor != "root" && actor != g.Owner {
			writeError(w, 403, "无比赛管理权限")
			return
		}
		if b.Action == "delete" || b.Action == "edit" || b.Action == "resetMCP" {
			defer p.refreshSingles(g.ID)
		}
		if b.Action == "delete" {
			if b.Confirm != g.Title || p.remove(g) != nil {
				writeError(w, 400, "比赛名称不匹配或删除失败")
				return
			}
			audit(g.ID)
			writeJSON(w, 200, true)
			return
		}

		if b.Action == "export" {
			var raw []byte
			if p.db.QueryRow("SELECT raw FROM games WHERE id=?", g.ID).Scan(&raw) != nil {
				fail()
				return
			}
			audit(g.ID)
			w.Header().Set("Content-Disposition", "attachment; filename=contest.json")
			w.Header().Set("Content-Type", "application/octet-stream")
			w.Write(raw)
			return
		}
		s, err := p.board(g.ID)
		if err != nil {
			fail()
			return
		}
		switch b.Action {
		case "mcpLinks", "resetMCP":
			if b.Action == "resetMCP" {
				if _, ok := p.check(r, actor, b.Password); !ok || b.Name == "" {
					writeError(w, 403, "密码校验失败或请求过于频繁")
					return
				}
				audit(g.ID + "/" + b.Name)
			} else {
				b.Name = ""
			}
			links, err := p.singleLinks(g, s, b.Name, b.Action == "resetMCP")
			if err != nil {
				fail()
				return
			}
			writeJSON(w, 200, links)
			return
		case "detail":
			state, err := buildState(r.Context(), s.store.db, &User{Role: "captain", Name: actor})
			if err != nil {
				fail()
				return
			}
			writeJSON(w, 200, struct {
				State
				Links map[string]string `json:"links"`
			}{state, p.readLinks(g.ID, s.store.db)})
			return
		case "edit":
			links, err := p.edit(r.Context(), s, g, b)
			if err == nil {
				err = p.saveLinks(g.ID, links)
			}
			if err != nil {
				fail()
				return
			}
			audit(g.ID)
			writeJSON(w, 200, links)
			return
		case "rotate":
			if _, ok := p.check(r, actor, b.Password); !ok {
				writeError(w, 403, "密码校验失败或请求过于频繁")
				return
			}
			token, err := generateToken()
			if err != nil {
				fail()
				return
			}
			result, err := s.store.db.Exec("UPDATE users SET token_hash=? WHERE name=? AND active=1", hashToken(token), b.Name)
			if err != nil {
				fail()
				return
			}
			if n, _ := result.RowsAffected(); n != 1 {
				fail()
				return
			}
			s.hub.mu.Lock()
			for c := range s.hub.clients {
				if c.name == b.Name {
					c.close()
				}
			}
			s.hub.mu.Unlock()
			prefix := "/"
			if g.ID != "original" {
				prefix = "/g/" + g.ID + "/"
			}
			if p.saveLinks(g.ID, map[string]string{b.Name: prefix + "#t=" + token}) != nil {
				writeError(w, 500, "链接保存失败")
				return
			}
			audit(g.ID + "/" + b.Name)
			writeJSON(w, 200, map[string]string{b.Name: prefix + "#t=" + token})
			return
		default:
			fail()
			return
		}
	}
	writeJSON(w, 200, true)
}

func validTimes(start, end int64) bool {
	return start >= 0 && start < end && end <= 253402300799
}

func (g game) allowBoard(w http.ResponseWriter, r *http.Request, path string) bool {
	now := time.Now().Unix()
	if path == "api/state" {
		w.Header().Set("X-Contest-Start", strconv.FormatInt(g.Start, 10))
		w.Header().Set("X-Contest-End", strconv.FormatInt(g.End, 10))
		w.Header().Set("X-Contest-Now", strconv.FormatInt(now, 10))
	}
	if r.Method == http.MethodGet || path == "api/login" || path == "api/logout" || path == "api/mcp-link" {
		return true
	}
	if now < g.Start {
		writeError(w, 403, "not_started")
		return false
	}
	if g.End != 0 && now >= g.End {
		writeError(w, 403, "finished")
		return false
	}
	return true
}
