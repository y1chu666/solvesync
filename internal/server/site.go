package server

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"database/sql"
	"net/http"
	"os"
	"path/filepath"
	"strings"
)

func linkCipher(dir string) (cipher.AEAD, error) {
	path := filepath.Join(dir, "links.key")
	key, err := os.ReadFile(path)
	if os.IsNotExist(err) {
		key = make([]byte, 32)
		if _, err = rand.Read(key); err != nil {
			return nil, err
		}
		if err = os.WriteFile(path, key, 0600); err != nil {
			return nil, err
		}
	} else if err != nil {
		return nil, err
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	return cipher.NewGCMWithRandomNonce(block)
}

func (p *portal) saveLinks(gid string, links map[string]string) error {
	s, err := p.board(gid)
	if err != nil {
		return err
	}
	if err = p.indexMembers(gid, s.store.db); err != nil {
		return err
	}
	tx, err := p.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	for name, token := range links {
		sealed := p.vault.Seal(nil, nil, []byte("v2:"+token), []byte(gid+"\x00"+name))
		if _, err = tx.Exec("INSERT OR REPLACE INTO saved_links VALUES(?,?,?)", gid, name, sealed); err != nil {
			return err
		}
	}
	return tx.Commit()
}

func (p *portal) readLinks(gid string, db *sql.DB) map[string]string {
	result := map[string]string{}
	rows, err := p.db.Query("SELECT member,sealed FROM saved_links WHERE game=?", gid)
	if err != nil {
		return result
	}
	defer rows.Close()
	for rows.Next() {
		var name string
		var sealed []byte
		if rows.Scan(&name, &sealed) != nil || len(sealed) < p.vault.Overhead() {
			continue
		}
		raw, err := p.vault.Open(nil, nil, sealed, []byte(gid+"\x00"+name))
		if err == nil {
			token, ok := strings.CutPrefix(string(raw), "v2:")
			if !ok {
				_, token, ok = strings.Cut(string(raw), "#t=")
			}
			if ok {
				result[name] = token
			}
		}
	}
	rows.Close()
	for name, token := range result {
		var n int
		if db.QueryRow("SELECT 1 FROM users WHERE active=1 AND name=? AND token_hash=?", name, hashToken(token)).Scan(&n) != nil {
			delete(result, name)
		}
	}
	return result
}

func (p *portal) footer(w http.ResponseWriter) {
	var value string
	err := p.db.QueryRow("SELECT value FROM meta WHERE key='footer'").Scan(&value)
	if err != nil && err != sql.ErrNoRows {
		writeError(w, 500, "无法加载页脚")
		return
	}
	w.Header().Set("Cache-Control", "no-cache")
	writeJSON(w, 200, value)
}
