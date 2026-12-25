package server

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"time"
)

const (
	sessionCookie = "ctfn_session"
	sessionTTL    = 30 * 24 * 3600
)

func generateToken() (string, error) {
	b := make([]byte, 32)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(b), nil
}

func hashToken(token string) string {
	sum := sha256.Sum256([]byte(token))
	return hex.EncodeToString(sum[:])
}

func signSession(secret []byte, userID, exp int64) string {
	payload := base64.RawURLEncoding.EncodeToString([]byte(fmt.Sprintf("%d:%d", userID, exp)))
	mac := hmac.New(sha256.New, secret)
	mac.Write([]byte(payload))
	return payload + "." + base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
}

func verifySession(secret []byte, value string) (int64, bool) {
	payload, sig, ok := strings.Cut(value, ".")
	if !ok {
		return 0, false
	}
	got, err := base64.RawURLEncoding.DecodeString(sig)
	if err != nil {
		return 0, false
	}
	mac := hmac.New(sha256.New, secret)
	mac.Write([]byte(payload))
	if !hmac.Equal(got, mac.Sum(nil)) {
		return 0, false
	}
	raw, err := base64.RawURLEncoding.DecodeString(payload)
	if err != nil {
		return 0, false
	}
	idStr, expStr, ok := strings.Cut(string(raw), ":")
	if !ok {
		return 0, false
	}
	id, err1 := strconv.ParseInt(idStr, 10, 64)
	exp, err2 := strconv.ParseInt(expStr, 10, 64)
	if err1 != nil || err2 != nil || time.Now().Unix() >= exp {
		return 0, false
	}
	return id, true
}

func isHTTPS(r *http.Request) bool {
	return r.TLS != nil || strings.EqualFold(strings.TrimSpace(r.Header.Get("X-Forwarded-Proto")), "https")
}

func cookieName(r *http.Request) string {
	if id, ok := r.Context().Value(gameKey{}).(string); ok {
		return sessionCookie + "_" + id
	}
	return sessionCookie
}
func setSessionCookie(w http.ResponseWriter, r *http.Request, value string, maxAge int) {
	http.SetCookie(w, &http.Cookie{
		Name:     cookieName(r),
		Value:    value,
		Path:     "/",
		MaxAge:   maxAge,
		HttpOnly: true,
		SameSite: http.SameSiteLaxMode,
		Secure:   isHTTPS(r),
	})
}

// authenticate 每次请求都验签并回查数据库，成员被停用或删除后会话立即失效。
func (s *Server) authenticate(r *http.Request) *User {
	c, err := r.Cookie(cookieName(r))
	if err != nil || c.Value == "" {
		return nil
	}
	raw, _, _ := strings.Cut(c.Value, "~")
	uid, ok := verifySession(s.secret, raw)
	if !ok {
		return nil
	}
	var u User
	var active int
	err = s.store.db.QueryRowContext(r.Context(),
		"SELECT id, name, role, active FROM users WHERE id=?", uid).
		Scan(&u.ID, &u.Name, &u.Role, &active)
	if errors.Is(err, sql.ErrNoRows) || err != nil {
		return nil
	}
	var version string
	err = s.store.db.QueryRow("SELECT value FROM meta WHERE key=?", fmt.Sprintf("revoked-%d", uid)).Scan(&version)
	if err != nil && err != sql.ErrNoRows {
		return nil
	}
	if err == nil {
		_, proof, _ := strings.Cut(c.Value, "~")
		if id, ok := verifySession(append([]byte(version), s.secret...), proof); !ok || id != uid {
			return nil
		}
	}
	if active == 0 {
		return nil
	}
	u.Active = true
	return &u
}
