package server

import (
	"context"
	"encoding/json"
	"github.com/modelcontextprotocol/go-sdk/mcp"
	"io"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"net/url"
	"regexp"
	"strings"
	"testing"
	"time"
)

type agentTransport string

func (a agentTransport) RoundTrip(r *http.Request) (*http.Response, error) {
	r = r.Clone(r.Context())
	r.Header.Set("Authorization", "Bearer "+string(a))
	return http.DefaultTransport.RoundTrip(r)
}
func TestAgentSync(t *testing.T) {
	dir := t.TempDir()
	st, e := openStore(dir)
	if e != nil {
		t.Fatal(e)
	}
	defer st.Close()
	token, _ := generateToken()
	_, e = st.db.Exec("INSERT INTO users(name,role,token_hash) VALUES('A','member',?),('B','captain',NULL)", hashToken(token))
	if e != nil {
		t.Fatal(e)
	}
	_, e = st.db.Exec("INSERT INTO challenges(category,title) VALUES('Pwn','Let''s Crypto')")
	if e != nil {
		t.Fatal(e)
	}
	base := &Server{store: st, hub: newHub()}
	base.cfg.DataDir = dir
	p, e := newPortal(base)
	if e != nil {
		t.Fatal(e)
	}
	ts := httptest.NewServer(p)
	defer ts.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	notices := make(chan any, 2)
	client := mcp.NewClient(&mcp.Implementation{Name: "test", Version: "1"}, &mcp.ClientOptions{LoggingMessageHandler: func(_ context.Context, r *mcp.LoggingMessageRequest) { notices <- r.Params.Data }})
	key := authorizeTest(t, ts.URL, token)
	cs, e := client.Connect(ctx, &mcp.StreamableClientTransport{Endpoint: ts.URL + "/mcp", HTTPClient: &http.Client{Transport: agentTransport(key)}}, nil)
	if e != nil {
		t.Fatal(e)
	}
	defer cs.Close()
	if e = cs.SetLoggingLevel(ctx, &mcp.SetLoggingLevelParams{Level: "warning"}); e != nil {
		t.Fatal(e)
	}
	call := func(name string, args any) string {
		t.Helper()
		result, err := cs.CallTool(ctx, &mcp.CallToolParams{Name: name, Arguments: args})
		if err != nil {
			t.Fatal(err)
		}
		if result.IsError {
			t.Fatal(result.Content[0].(*mcp.TextContent).Text)
		}
		return result.Content[0].(*mcp.TextContent).Text
	}
	q := target{"Let‘ sCrypt", "pWn"}
	for range 2 {
		if !strings.Contains(call("start_challenge", q), "Let's Crypto") {
			t.Fatal("match")
		}
	}
	v, e := getVersion(ctx, st.db)
	if e != nil || v != 1 {
		t.Fatal(v, e)
	}
	w := httptest.NewRecorder()
	p.base.handleSolve(w, httptest.NewRequest("POST", "/", strings.NewReader(`{"baseVersion":1}`)), &User{ID: 2, Role: "captain", Name: "B"}, 1)
	if w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	expected := "团队已有人解出【Pwn / Let's Crypto】，请停止解答该题，或询问用户是否继续。"
	select {
	case data := <-notices:
		if data != expected {
			t.Fatal(data)
		}
	case <-ctx.Done():
		t.Fatal("no notification")
	}
	for _, name := range []string{"start_challenge", "solve_challenge"} {
		if call(name, q) != expected {
			t.Fatal(name)
		}
	}
	if _, e = st.db.Exec("INSERT INTO games VALUES('second','root','Second','Team',0,unixepoch()+3600,'{}')"); e != nil {
		t.Fatal(e)
	}
	second, e := p.board("second")
	if e != nil {
		t.Fatal(e)
	}
	defer second.store.Close()
	next := newOpaque()
	if _, e = second.store.db.Exec("INSERT INTO users(name,role,token_hash) VALUES('C','member',?)", hashToken(next)); e != nil {
		t.Fatal(e)
	}
	if _, e = second.store.db.Exec("INSERT INTO challenges(category,title) VALUES('Pwn','Let''s Crypto')"); e != nil {
		t.Fatal(e)
	}
	link := strings.Fields(call("authenticate", map[string]any{}))[1]
	if !strings.HasPrefix(link, ts.URL+"/mcp/bind?") {
		t.Fatal("invalid binding URL")
	}
	if err := p.indexMembers("second", second.store.db); err != nil {
		t.Fatal(err)
	}
	consentTest(t, link, next, 200)

	if got := call("verify_login", map[string]any{}); got != "已认证\n比赛名称：Second\n队名：Team\n成员名：C\n是否可用：是" {
		t.Fatal("incorrect identity after switching contests")
	}
	if !strings.Contains(call("start_challenge", q), "已认领") || !strings.Contains(call("solve_challenge", q), "已标记解出") {
		t.Fatal("switch failed")
	}
	for _, tc := range []struct {
		start, end int
		want       string
	}{
		{60, 3600, "否（比赛尚未开始）"}, {-3600, -1, "否（比赛已结束）"}, {-60, 3600, "是"},
	} {
		if _, e = st.db.Exec("UPDATE games SET start=unixepoch()+?,finish=unixepoch()+? WHERE id='second'", tc.start, tc.end); e != nil {
			t.Fatal(e)
		}
		if !strings.HasSuffix(call("verify_login", map[string]any{}), "是否可用："+tc.want) {
			t.Fatal(tc.want)
		}
	}
	if _, e = second.store.db.Exec("UPDATE users SET token_hash=lower(hex(randomblob(32)))"); e != nil {
		t.Fatal(e)
	}
	if call("verify_login", map[string]any{}) != "是否可用：否（成员绑定已失效）" {
		t.Fatal("stale identity returned")
	}
	result, e := cs.CallTool(ctx, &mcp.CallToolParams{Name: "start_challenge", Arguments: q})
	if e != nil || !result.IsError {
		t.Fatal("stale membership accepted")
	}

}
func consentTest(t *testing.T, link, member string, status int) string {
	t.Helper()
	jar, _ := cookiejar.New(nil)
	c := http.Client{Jar: jar, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	resp, e := c.Get(link)
	if e != nil {
		t.Fatal(e)
	}
	data, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	m := regexp.MustCompile(`name="csrf" value="([^"]+)"`).FindSubmatch(data)
	if len(m) != 2 {
		t.Fatal("consent unavailable", resp.StatusCode)
	}
	resp, e = c.PostForm(link, url.Values{"token": {member}, "csrf": {string(m[1])}})
	if e != nil {
		t.Fatal(e)
	}
	defer resp.Body.Close()
	if resp.StatusCode != status {
		t.Fatal("consent", resp.StatusCode)
	}
	return resp.Header.Get("Location")
}
func authorizeTest(t *testing.T, base, member string) string {
	resp, e := http.Post(base+"/oauth/register", "application/json", strings.NewReader(`{"redirect_uris":["http://127.0.0.1:7777/callback"],"token_endpoint_auth_method":"none"}`))
	if e != nil {
		t.Fatal(e)
	}
	var reg struct {
		ID string `json:"client_id"`
	}
	json.NewDecoder(resp.Body).Decode(&reg)
	resp.Body.Close()
	if reg.ID == "" {
		t.Fatal("registration failed")
	}
	v := newOpaque()
	q := url.Values{"client_id": {reg.ID}, "response_type": {"code"}, "state": {"check"}, "redirect_uri": {"http://127.0.0.1:7777/callback"}, "code_challenge_method": {"S256"}, "code_challenge": {pkce(v)}, "resource": {base + "/mcp"}}
	dest, e := url.Parse(consentTest(t, base+"/oauth/authorize?"+q.Encode(), member, 303))
	if e != nil || dest.Query().Get("state") != "check" {
		t.Fatal("state")
	}
	exchange := func(f url.Values, status int) (string, string) {
		t.Helper()
		r, e := http.PostForm(base+"/oauth/token", f)
		if e != nil {
			t.Fatal(e)
		}
		defer r.Body.Close()
		if r.StatusCode != status {
			t.Fatal("exchange", r.StatusCode)
		}
		var data struct {
			Access  string `json:"access_token"`
			Refresh string `json:"refresh_token"`
		}
		json.NewDecoder(r.Body).Decode(&data)
		return data.Access, data.Refresh
	}
	f := url.Values{"client_id": {reg.ID}, "grant_type": {"authorization_code"}, "code": {dest.Query().Get("code")}, "redirect_uri": q["redirect_uri"], "code_verifier": {newOpaque()}}
	exchange(f, 400)
	f.Set("code_verifier", v)
	_, refresh := exchange(f, 200)
	exchange(f, 400)
	f = url.Values{"client_id": {reg.ID}, "grant_type": {"refresh_token"}, "refresh_token": {refresh}}
	key, _ := exchange(f, 200)
	exchange(f, 400)
	return key
}

func TestDeviceRestart(t *testing.T) {
	dir := t.TempDir()
	member := newOpaque()
	var key string
	for n := 0; n < 2; n++ {
		func() {
			st, e := openStore(dir)
			if e != nil {
				t.Fatal(e)
			}
			defer st.Close()
			if n == 0 {
				if _, e = st.db.Exec("INSERT INTO users(name,role,token_hash) VALUES('Alice','member',?)", hashToken(member)); e != nil {
					t.Fatal(e)
				}
				if _, e = st.db.Exec("INSERT INTO challenges(category,title) VALUES('Web','Test')"); e != nil {
					t.Fatal(e)
				}
			}
			base := &Server{store: st, hub: newHub()}
			base.cfg.DataDir = dir
			p, e := newPortal(base)
			if e != nil {
				t.Fatal(e)
			}
			ts := httptest.NewServer(p)
			defer ts.Close()
			origin := "http://127.0.0.1:18194"
			if n == 0 {
				req := httptest.NewRequest("POST", origin+"/mcp/setup", nil)
				req.Header.Set("Origin", origin)
				w := httptest.NewRecorder()
				p.ServeHTTP(w, req)
				m := regexp.MustCompile(`Bearer ([A-Za-z0-9_-]{43})`).FindStringSubmatch(w.Body.String())
				if len(m) != 2 {
					t.Fatal("missing config", w.Code)
				}
				key = m[1]
			}
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			cl := mcp.NewClient(&mcp.Implementation{Name: "restart", Version: "1"}, nil)
			cs, e := cl.Connect(ctx, &mcp.StreamableClientTransport{Endpoint: ts.URL + "/mcp", HTTPClient: &http.Client{Transport: fixedOrigin{key}}}, nil)
			if e != nil {
				t.Fatal(e)
			}
			defer cs.Close()
			if n == 0 {
				result, e := cs.CallTool(ctx, &mcp.CallToolParams{Name: "authenticate", Arguments: map[string]any{}})
				if e != nil || result.IsError {
					t.Fatal("pair")
				}
				link := strings.Fields(result.Content[0].(*mcp.TextContent).Text)[1]
				consentTest(t, strings.Replace(link, origin, ts.URL, 1), member, 200)
			}
			name := []string{"start_challenge", "solve_challenge"}[n]
			result, e := cs.CallTool(ctx, &mcp.CallToolParams{Name: name, Arguments: target{"Test", "Web"}})
			if e != nil || result.IsError {
				t.Fatal(name, e)
			}
		}()
	}
}

type fixedOrigin struct{ key string }

func (f fixedOrigin) RoundTrip(r *http.Request) (*http.Response, error) {
	r = r.Clone(r.Context())
	r.Host = "127.0.0.1:18194"
	return agentTransport(f.key).RoundTrip(r)
}
