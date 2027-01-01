package server

import (
	"github.com/y1chu666/solvesync/internal/config"

	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestPortalLifecycle(t *testing.T) {
	dir := t.TempDir()
	st, e := openStore(dir)
	if e != nil {
		t.Fatal(e)
	}
	defer st.Close()
	p, e := newPortal(&Server{store: st, cfg: config.Config{DataDir: dir}, hub: newHub()})
	if e != nil {
		t.Fatal(e)
	}
	defer func() {
		for _, s := range p.games {
			if s != p.base {
				s.store.Close()
			}
		}
	}()
	call := func(path string, body any, c *http.Cookie, status int) *httptest.ResponseRecorder {
		t.Helper()
		data, _ := json.Marshal(body)
		method := "POST"
		if body == nil {
			method = "GET"
		}
		req := httptest.NewRequest(method, "http://127.0.0.1:18194"+path, bytes.NewReader(data))
		req.RemoteAddr = "127.0.0.1:8000"
		req.Header.Set("X-Manager", "1")
		req.Header.Set("Content-Type", "application/json")
		if c != nil {
			req.AddCookie(c)
		}
		w := httptest.NewRecorder()
		p.ServeHTTP(w, req)
		if w.Code != status {
			t.Fatalf("%s: %d, want %d", path, w.Code, status)
		}
		return w
	}
	const api = "/manage/api"
	pass, _ := generateToken()
	root := call(api, request{Action: "setup", Password: pass}, nil, 200).Result().Cookies()[0]
	call(api, request{Action: "add", Name: "alice", Password: pass}, root, 200)
	user := call(api, request{Action: "login", Name: "alice", Password: pass}, nil, 200).Result().Cookies()[0]
	call(api, request{Action: "detail", ID: "original"}, user, 403)
	call(api, request{Action: "disable", Name: "root"}, user, 403)
	w := call(api, request{Action: "create", Title: "A", Team: "B", Captain: "C", Members: []string{"Z", "A"}, End: time.Now().Unix() + 3600}, user, 200)
	var links map[string]string
	if json.Unmarshal(w.Body.Bytes(), &links) != nil {
		t.Fatal("links")
	}
	token := links["C"]
	if token == "" || strings.Contains(token, "/") {
		t.Fatal("expected token")
	}
	var id string
	if err := p.db.QueryRow("SELECT game_id FROM member_tokens WHERE token_hash=?", hashToken(token)).Scan(&id); err != nil {
		t.Fatal(err)
	}
	prefix := "/g/" + id + "/"
	detail := call(api, request{Action: "detail", ID: id}, user, 200)
	checkOrder := func(w *httptest.ResponseRecorder, want string) {
		t.Helper()
		var state State
		if json.Unmarshal(w.Body.Bytes(), &state) != nil || state.Members == nil {
			t.Fatal("missing members")
		}
		var got []string
		for _, m := range *state.Members {
			if m.Active {
				got = append(got, m.Name)
			}
		}
		if strings.Join(got, ",") != want {
			t.Fatalf("roster %v, want %s", got, want)
		}
	}
	checkOrder(detail, "C,Z,A")
	if !strings.Contains(detail.Body.String(), token) {
		t.Fatal("missing saved link")
	}
	call(api, request{Action: "footer", Title: "test"}, user, 403)
	call(api, request{Action: "footer", Title: "test"}, root, 200)
	call(api, request{Action: "add", Name: "short", Password: pass[:7]}, root, 400)
	call(api, request{Action: "add", Name: "eight", Password: pass[:8]}, root, 200)
	login := loginBody{Token: token}
	global := call("/api/login", login, nil, 200).Result().Cookies()[0]
	call("/api/me", nil, global, 200)
	if err := p.rebuildIndex(); err != nil {
		t.Fatal(err)
	}
	call("/api/me", nil, global, 200)
	if _, err := p.db.Exec("UPDATE games SET finish=unixepoch()+600 WHERE id=?", id); err != nil {
		t.Fatal(err)
	}
	var delta int
	if err := p.db.QueryRow("SELECT expires_at-finish FROM member_sessions JOIN games ON game_id=id WHERE session_hash=?", hashToken(global.Value)).Scan(&delta); err != nil || delta != 7200 {
		t.Fatal(delta, err)
	}
	refreshed := call("/api/state", nil, global, 200).Result().Cookies()
	if len(refreshed) != 1 || refreshed[0].MaxAge > 7800 || refreshed[0].MaxAge < 7790 {
		t.Fatal("schedule cookie")
	}
	call("/api/logout", struct{}{}, global, 204)
	call("/api/me", nil, global, 401)
	review := call("/api/login", login, nil, 200).Result().Cookies()[0]
	if _, err := p.db.Exec("UPDATE games SET finish=1 WHERE id=?", id); err != nil {
		t.Fatal(err)
	}
	call("/api/me", nil, review, 401)
	if _, err := p.db.Exec("UPDATE games SET finish=unixepoch()+3600 WHERE id=?", id); err != nil {
		t.Fatal(err)
	}
	call("/api/me", nil, review, 401)
	cookie := call(prefix+"api/login", login, nil, 200).Result().Cookies()[0]
	call(prefix+"api/me", nil, cookie, 200)
	call(api, request{Action: "rename", Current: pass, Name: "newname"}, user, 200)
	call(api, request{Action: "detail", ID: id}, user, 200)
	edit := request{Action: "edit", ID: id, Title: "B", Team: "new", Captain: "C", Members: []string{"D"}, End: time.Now().Unix() + 5000}
	call(api, edit, user, 200)
	edit.Members = []string{"Z", "D", "A"}
	call(api, edit, user, 200)
	checkOrder(call(prefix+"api/state", nil, cookie, 200), "C,Z,D,A")
	edit.Members = []string{"D"}
	edit.Start = time.Now().Unix() + 120
	call(api, edit, root, 200)
	call(prefix+"api/login", login, nil, 200)
	call(prefix+"api/state", nil, cookie, 200)
	call(prefix+"api/challenges/import", []problemItem{}, cookie, 403)
	edit.Start, edit.End = 1, time.Now().Unix()-1
	call(api, edit, user, 200)
	call(prefix+"api/state", nil, cookie, 200)
	call(prefix+"api/challenges/import", []problemItem{}, cookie, 403)
	edit.Start, edit.End = 0, time.Now().Unix()+5000
	call(api, edit, user, 200)
	call(prefix+"api/challenges/import", []problemItem{}, cookie, 200)
	var all map[string]string
	if json.Unmarshal(call(api, request{Action: "mcpLinks", ID: id}, user, 200).Body.Bytes(), &all) != nil || len(all) != 2 {
		t.Fatal("missing MCP links")
	}
	personal := func() {
		var own map[string]string
		if json.Unmarshal(call(prefix+"api/mcp-link", map[string]string{"name": "D"}, cookie, 200).Body.Bytes(), &own) != nil || len(own) != 1 || own["path"] != all["C"] {
			t.Fatal("incorrect personal link")
		}
	}
	personal()
	call(prefix+"api/mcp-link", struct{}{}, nil, 401)
	call(api, request{Action: "resetMCP", ID: id, Name: "C", Password: pass}, cookie, 401)
	prior := all["C"]
	if json.Unmarshal(call(api, request{Action: "resetMCP", ID: id, Name: "C", Password: pass}, root, 200).Body.Bytes(), &all) != nil || prior == all["C"] {
		t.Fatal("reset failed")
	}
	personal()
	call(api, request{Action: "rotate", Name: "C", ID: id, Password: pass}, user, 200)
	call(prefix+"api/me", nil, cookie, 401)
	call(prefix+"api/login", login, nil, 401)
	device := "single:" + hashToken(strings.TrimPrefix(all["C"], "/mcp/s/"))
	if _, _, ok := p.singleBinding(device); !ok {
		t.Fatal("web login reset affected MCP")
	}
	edit.Captain = "D"
	edit.Members = nil
	call(api, edit, user, 200)
	if _, _, ok := p.singleBinding(device); ok {
		t.Fatal("removed member retained access")
	}
	call(api, request{Action: "rotate", ID: id, Name: "C", Password: pass}, user, 400)
	if _, err := p.db.Exec("UPDATE games SET raw='broken',finish=1 WHERE id=?", id); err != nil {
		t.Fatal(err)
	}
	call(prefix+"api/challenges", request{}, cookie, 401)
	if call(api, request{Action: "export", ID: id}, root, 200).Body.String() != "broken" {
		t.Fatal("raw export")
	}
	call(api, request{Action: "rotate", ID: id, Name: "D", Password: pass}, user, 200)
	call(api, edit, root, 200)
	call(api, request{Action: "delete", ID: id, Confirm: "wrong"}, user, 400)
	call(api, request{Action: "delete", ID: id, Confirm: "B"}, user, 200)
	call(prefix+"api/me", nil, cookie, 404)
	call(api, request{Action: "selfPassword", Current: pass, Password: pass + "!"}, user, 200)
	call(api, request{Action: "disable", Name: "newname"}, root, 200)
	call(api, request{Action: "list"}, user, 401)
}

func TestPortalLegacyBoard(t *testing.T) {
	dir := t.TempDir()
	st, err := openStore(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	base := &Server{store: st, cfg: config.Config{DataDir: dir}, hub: newHub()}
	for _, legacy := range []bool{false, true} {
		if legacy {
			if _, err := st.db.Exec("INSERT INTO users(id,name,role) VALUES(1,'Alex','captain')"); err != nil {
				t.Fatal(err)
			}
		}
		p, err := newPortal(base)
		if err != nil {
			t.Fatal(err)
		}
		var count int
		if err := p.db.QueryRow("SELECT count(*) FROM games").Scan(&count); err != nil {
			t.Fatal(err)
		}
		if !legacy && count != 0 || legacy && count != 1 {
			t.Fatalf("legacy=%t games=%d", legacy, count)
		}
		if legacy {
			if _, err := p.lookup("original"); err != nil {
				t.Fatal(err)
			}
		}
	}
}

func TestMemberLifetime(t *testing.T) {
	for _, end := range []int64{0, 99, 100, 101} {
		kind, exp, age := lifetime(end, 100)
		if end > 100 {
			if kind != "contest" || exp != end+7200 || age != 7201 {
				t.Fatal(end)
			}
		} else if kind != "review" || exp != 7300 || age != 0 {
			t.Fatal(end)
		}
	}
}
