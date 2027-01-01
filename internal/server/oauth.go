package server

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"html/template"
	"net"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"

	"github.com/modelcontextprotocol/go-sdk/auth"
)

func newOpaque() string {
	var b [32]byte
	rand.Read(b[:])
	return base64.RawURLEncoding.EncodeToString(b[:])
}
func pkce(s string) string {
	sum := sha256.Sum256([]byte(s))
	return base64.RawURLEncoding.EncodeToString(sum[:])
}

type authorization struct{ Issuer, Client, Redirect, Challenge, State string }

var verifier = regexp.MustCompile(`^[A-Za-z0-9._~-]{43,128}$`)

func invalid(w http.ResponseWriter, code string) { writeJSON(w, 400, map[string]string{"error": code}) }

func (p *portal) oauthRoute(w http.ResponseWriter, r *http.Request) {
	origin := "https://" + r.Host
	if !isHTTPS(r) {
		if !localHost((&url.URL{Host: r.Host}).Hostname()) {
			http.Error(w, "HTTPS required", 403)
			return
		}
		origin = "http://" + r.Host
	}
	r = r.WithContext(context.WithValue(r.Context(), deviceKey{}, origin))
	r.Body = http.MaxBytesReader(w, r.Body, 16384)
	resource := origin + "/mcp"
	metadata := origin + "/.well-known/oauth-protected-resource/mcp"
	switch r.URL.Path {
	case "/mcp":
		auth.RequireBearerToken(func(ctx context.Context, t string, _ *http.Request) (*auth.TokenInfo, error) {
			var id string
			var exp int64
			if p.db.QueryRowContext(ctx, "SELECT device,expires FROM oauth_sessions WHERE access=? AND issuer=? AND expires>unixepoch()", hashToken(t), origin).Scan(&id, &exp) != nil {
				return nil, auth.ErrInvalidToken
			}
			return &auth.TokenInfo{UserID: id, Expiration: time.Unix(exp, 0)}, nil
		}, &auth.RequireBearerTokenOptions{ResourceMetadataURL: metadata})(p.agents.handler).ServeHTTP(w, r)
	case "/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/mcp":
		writeJSON(w, 200, map[string]any{"resource": resource, "authorization_servers": []string{origin}, "bearer_methods_supported": []string{"header"}})
	case "/.well-known/oauth-authorization-server":
		writeJSON(w, 200, map[string]any{"issuer": origin, "authorization_endpoint": origin + "/oauth/authorize", "token_endpoint": origin + "/oauth/token", "registration_endpoint": origin + "/oauth/register", "response_types_supported": []string{"code"}, "grant_types_supported": []string{"authorization_code", "refresh_token"}, "code_challenge_methods_supported": []string{"S256"}, "token_endpoint_auth_methods_supported": []string{"none"}})
	case "/oauth/register":
		p.registerClient(w, r, origin)
	case "/oauth/authorize":
		q := r.URL.Query()
		a := &authorization{origin, q.Get("client_id"), q.Get("redirect_uri"), q.Get("code_challenge"), q.Get("state")}
		b, e := base64.RawURLEncoding.DecodeString(a.Challenge)
		if e != nil || len(b) != 32 || q.Get("response_type") != "code" || q.Get("code_challenge_method") != "S256" || !validResource(q, resource) || !p.registered(a) {
			invalid(w, "invalid_request")
			return
		}
		p.bindAgent(w, r, a)
	case "/oauth/token":
		p.exchange(w, r, origin)
	case "/mcp/setup":
		p.deviceSetup(w, r, origin)
	case "/mcp/bind":
		p.bindAgent(w, r, nil)
	default:
		http.NotFound(w, r)
	}
}
func localHost(host string) bool { return host == "localhost" || net.ParseIP(host).IsLoopback() }
func validResource(v url.Values, resource string) bool {
	return !v.Has("resource") || len(v["resource"]) == 1 && v.Get("resource") == resource
}

type registration struct {
	Redirects []string `json:"redirect_uris"`
	Method    string   `json:"token_endpoint_auth_method"`
}

func (p *portal) registerClient(w http.ResponseWriter, r *http.Request, origin string) {
	var c registration
	if r.Method != "POST" || json.NewDecoder(r.Body).Decode(&c) != nil || len(c.Redirects) < 1 || len(c.Redirects) > 10 || c.Method != "" && c.Method != "none" {
		invalid(w, "invalid_client_metadata")
		return
	}
	for _, v := range c.Redirects {
		u, e := url.Parse(v)
		if e != nil || u.Hostname() == "" || u.User != nil || strings.ContainsAny(v, "#\\") || u.Scheme != "https" && !(u.Scheme == "http" && localHost(u.Hostname())) || u.Query().Has("code") || u.Query().Has("state") {
			invalid(w, "invalid_redirect_uri")
			return
		}
	}
	id := newOpaque()
	data, _ := json.Marshal(c.Redirects)
	_, e := p.db.Exec("INSERT INTO oauth_clients VALUES(?,?,?)", id, origin, data)
	if e != nil {
		http.Error(w, "unavailable", 503)
		return
	}
	writeJSON(w, 201, map[string]any{"client_id": id, "redirect_uris": c.Redirects, "token_endpoint_auth_method": "none", "grant_types": []string{"authorization_code", "refresh_token"}, "response_types": []string{"code"}})
}
func (p *portal) registered(a *authorization) bool {
	var data []byte
	var urls []string
	if p.db.QueryRow("SELECT redirects FROM oauth_clients WHERE id=? AND issuer=?", a.Client, a.Issuer).Scan(&data) != nil || json.Unmarshal(data, &urls) != nil {
		return false
	}
	for _, s := range urls {
		if s == a.Redirect {
			return true
		}
	}
	return false
}

var consent = template.Must(template.New("consent").Parse(`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>SolveSync MCP</title>
<style>:root{color-scheme:light dark;font:16px/1.6 system-ui}main{max-width:30rem;margin:10vh auto;padding:2rem}small{color:#7084ac}input,button{display:block;width:100%;box-sizing:border-box;font:inherit;padding:.65rem;border-radius:.6rem;margin:.5rem 0 1rem;border:1px solid #8995ab}button{background:#365ccd;color:white;border:0;cursor:pointer}code{overflow-wrap:anywhere}</style>
<main><small>SolveSync · MCP</small><h1>授权比赛协作</h1>
{{if .Redirect}}<p>授权回调地址 / Redirect URI<br><code>{{.Redirect}}</code></p>{{end}}
<p>仅在本人发起请求且信任客户端时继续。客户端将能以您的身份认领题目和标记解出。</p>
<p>Only authorize a trusted client you requested. It can claim and mark challenges solved on your behalf.</p>
<form method="post"><input type="hidden" name="csrf" value="{{.Nonce}}"><label>成员登录令牌 / Member token<input required type="password" autocomplete="off" name="token"></label><button>授权 / Authorize</button></form></main></html>`))

func renderConsent(w http.ResponseWriter, r *http.Request, a *authorization) {
	nonce := newOpaque()
	http.SetCookie(w, &http.Cookie{Name: "mcp-consent", Value: hashToken(nonce + r.URL.RequestURI()), HttpOnly: true, Secure: isHTTPS(r), SameSite: http.SameSiteLaxMode, Path: r.URL.Path, MaxAge: 300})
	redirect := ""
	if a != nil {
		redirect = a.Redirect
	}
	w.Header().Set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'")
	consent.Execute(w, struct{ Redirect, Nonce string }{redirect, nonce})
}
func (p *portal) approve(w http.ResponseWriter, r *http.Request, a *authorization, b binding) {
	code := newOpaque()
	tx, e := p.db.Begin()
	if e != nil {
		http.Error(w, "unavailable", 503)
		return
	}
	defer tx.Rollback()
	if _, e = tx.Exec("INSERT INTO agent_devices VALUES(?,?,?,?,?)", b.device, b.game, b.user, b.hash, b.epoch); e == nil {
		_, e = tx.Exec("INSERT INTO oauth_codes VALUES(?,?,?,?,?,?,unixepoch()+120)", hashToken(code), b.device, a.Issuer, a.Client, a.Redirect, a.Challenge)
	}
	if e != nil || tx.Commit() != nil {
		http.Error(w, "unavailable", 503)
		return
	}
	u, _ := url.Parse(a.Redirect)
	q := u.Query()
	q.Set("code", code)
	if a.State != "" {
		q.Set("state", a.State)
	}
	u.RawQuery = q.Encode()
	http.Redirect(w, r, u.String(), 303)
}
func (p *portal) exchange(w http.ResponseWriter, r *http.Request, origin string) {
	if r.Method != "POST" || r.ParseForm() != nil || !validResource(r.PostForm, origin+"/mcp") {
		invalid(w, "invalid_request")
		return
	}
	f := r.PostForm
	client := f.Get("client_id")
	access, refresh := newOpaque(), newOpaque()
	tx, e := p.db.Begin()
	if e != nil {
		http.Error(w, "unavailable", 503)
		return
	}
	defer tx.Rollback()
	switch f.Get("grant_type") {
	case "authorization_code":
		v := f.Get("code_verifier")
		var device string
		if !verifier.MatchString(v) || tx.QueryRow("DELETE FROM oauth_codes WHERE digest=? AND issuer=? AND client=? AND redirect=? AND challenge=? AND expires>unixepoch() RETURNING device", hashToken(f.Get("code")), origin, client, f.Get("redirect_uri"), pkce(v)).Scan(&device) != nil {
			invalid(w, "invalid_grant")
			return
		}
		_, e = tx.Exec("INSERT INTO oauth_sessions VALUES(?,?,?,?,?,unixepoch()+3600,unixepoch()+2592000)", device, origin, client, hashToken(access), hashToken(refresh))
	case "refresh_token":
		var device string
		e = tx.QueryRow("UPDATE oauth_sessions SET access=?,refresh=?,expires=unixepoch()+3600,deadline=unixepoch()+2592000 WHERE refresh=? AND client=? AND issuer=? AND deadline>unixepoch() RETURNING device", hashToken(access), hashToken(refresh), hashToken(f.Get("refresh_token")), client, origin).Scan(&device)
		if e != nil {
			invalid(w, "invalid_grant")
			return
		}
	default:
		invalid(w, "unsupported_grant_type")
		return
	}
	if e != nil || tx.Commit() != nil {
		http.Error(w, "unavailable", 503)
		return
	}
	writeJSON(w, 200, map[string]any{"access_token": access, "refresh_token": refresh, "token_type": "Bearer", "expires_in": 3600})
}
