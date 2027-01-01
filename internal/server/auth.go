package server

import (
	"crypto/rand"
	"crypto/sha256"

	"encoding/base64"
	"encoding/hex"

	"net/http"

	"strings"
)

const (
	sessionCookie = "solvesync_member"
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

type memberKey struct{}

func (s *Server) authenticate(r *http.Request) *User {
	u, _ := r.Context().Value(memberKey{}).(*User)
	return u
}
