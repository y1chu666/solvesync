package server

import (
	"crypto/subtle"
	"database/sql"
	"net"
	"net/http"
	"regexp"
	"sync"
	"time"
	"unicode/utf8"

	"golang.org/x/crypto/argon2"
)

type accounts struct {
	db       *sql.DB
	hashing  chan struct{}
	mu       sync.Mutex
	window   int64
	attempts map[string]int
}

var accountName = regexp.MustCompile("^[a-zA-Z0-9_.-]{1,48}$")

func newAccounts(db *sql.DB) (*accounts, error) {
	_, err := db.Exec(`
 CREATE TABLE IF NOT EXISTS managers(name TEXT PRIMARY KEY, salt TEXT, digest BLOB, enabled INTEGER DEFAULT 1);
 CREATE TABLE IF NOT EXISTS sessions(id TEXT PRIMARY KEY, manager TEXT, expires INTEGER);
 CREATE TABLE IF NOT EXISTS audit(at INTEGER, actor TEXT, action TEXT, target TEXT);`)
	return &accounts{db: db, hashing: make(chan struct{}, 2)}, err
}

func derive(password, salt string) []byte {
	return argon2.IDKey([]byte(password), []byte(salt), 3, 64*1024, 2, 32)
}
func (a *accounts) change(action, name, password string) error {
	if !accountName.MatchString(name) {
		return sql.ErrNoRows
	}
	var salt string
	var digest []byte
	if action == "add" || action == "password" {
		if utf8.RuneCountInString(password) < 8 || len(password) > 256 {
			return sql.ErrNoRows
		}
		var err error
		salt, err = generateToken()
		if err != nil {
			return err
		}
		a.hashing <- struct{}{}
		digest = derive(password, salt)
		<-a.hashing
	}
	tx, err := a.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var result sql.Result
	switch action {
	case "add":
		result, err = tx.Exec("INSERT INTO managers(name,salt,digest) VALUES(?,?,?)", name, salt, digest)
	case "password":
		result, err = tx.Exec("UPDATE managers SET salt=?,digest=? WHERE name=?", salt, digest, name)
	case "disable", "enable":
		result, err = tx.Exec("UPDATE managers SET enabled=? WHERE name=? AND name!='root'", action == "enable", name)
	default:
		return sql.ErrNoRows
	}
	if err != nil {
		return err
	}
	if n, _ := result.RowsAffected(); n != 1 {
		return sql.ErrNoRows
	}
	if _, err = tx.Exec("DELETE FROM sessions WHERE manager=?", name); err != nil {
		return err
	}
	return tx.Commit()
}

func (a *accounts) allow(r *http.Request) bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	if now := time.Now().Unix() / 60; now != a.window {
		a.window = now
		a.attempts = map[string]int{}
	}
	host, _, _ := net.SplitHostPort(r.RemoteAddr)
	if len(a.attempts) >= 4096 || a.attempts[host] >= 10 {
		return false
	}
	a.attempts[host]++
	return true
}

func (a *accounts) identify(r *http.Request) string {
	c, err := r.Cookie("manager_session")
	if err != nil {
		return ""
	}
	var name string
	if a.db.QueryRow("SELECT manager FROM sessions JOIN managers ON manager=name WHERE id=? AND expires>unixepoch() AND enabled=1", hashToken(c.Value)).Scan(&name) != nil {
		return ""
	}
	return name
}
func (a *accounts) check(r *http.Request, name, password string) (string, bool) {
	if !a.allow(r) || len(password) > 256 {
		return "", false
	}
	select {
	case a.hashing <- struct{}{}:
	default:
		return "", false
	}
	defer func() { <-a.hashing }()
	var salt string
	var digest []byte
	err := a.db.QueryRow("SELECT salt,digest FROM managers WHERE name=? AND enabled=1", name).Scan(&salt, &digest)
	valid := subtle.ConstantTimeCompare(derive(password, salt), digest)
	return salt, err == nil && valid == 1
}
func (a *accounts) login(w http.ResponseWriter, r *http.Request, name, password string) {
	salt, ok := a.check(r, name, password)
	if !ok {
		writeError(w, 401, "账号或密码错误，或请求过于频繁")
		return
	}
	key, err := generateToken()
	if err != nil {
		writeError(w, 500, "会话创建失败")
		return
	}
	a.db.Exec("DELETE FROM sessions WHERE expires<=unixepoch()")
	res, err := a.db.Exec("INSERT INTO sessions SELECT ?,name,unixepoch()+28800 FROM managers WHERE name=? AND salt=? AND enabled=1", hashToken(key), name, salt)
	if err != nil {
		writeError(w, 500, "会话创建失败")
		return
	}
	if n, _ := res.RowsAffected(); n != 1 {
		writeError(w, 401, "账号已变更")
		return
	}
	managerCookie(w, r, key, 28800)
	writeJSON(w, 200, name)
}
func managerCookie(w http.ResponseWriter, r *http.Request, value string, age int) {
	http.SetCookie(w, &http.Cookie{Name: "manager_session", Path: "/manage/", HttpOnly: true, Secure: isHTTPS(r), SameSite: http.SameSiteStrictMode, Value: value, MaxAge: age})
}

// 账号名同时是比赛归属和会话的关联字段，改名需要一次提交全部引用。
func (a *accounts) rename(old, name string) error {
	tx, err := a.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	for _, q := range []string{"UPDATE managers SET name=? WHERE name=?", "UPDATE games SET owner=? WHERE owner=?", "UPDATE sessions SET manager=? WHERE manager=?"} {
		if _, err = tx.Exec(q, name, old); err != nil {
			return err
		}
	}
	return tx.Commit()
}
