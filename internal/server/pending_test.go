package server

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"
)

func TestPendingLifecycle(t *testing.T) {
	dir := t.TempDir()
	st, err := openStore(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	if _, err = st.db.Exec("INSERT INTO users(name,role,token_hash) VALUES('A','member',?),('B','member',?),('C','captain',?)", hashToken(newOpaque()), hashToken(newOpaque()), hashToken(newOpaque())); err != nil {
		t.Fatal(err)
	}
	s := &Server{store: st, hub: newHub()}
	s.cfg.DataDir = dir
	p, err := newPortal(s)
	if err != nil {
		t.Fatal(err)
	}
	g, err := p.lookup("original")
	if err != nil {
		t.Fatal(err)
	}
	links, err := p.singleLinks(g, s, "A", false)
	if err != nil {
		t.Fatal(err)
	}
	ts := httptest.NewServer(p)
	defer ts.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	client := mcp.NewClient(&mcp.Implementation{Name: "test", Version: "1"}, nil)
	cs, err := client.Connect(ctx, &mcp.StreamableClientTransport{Endpoint: ts.URL + links["A"]}, nil)
	if err != nil {
		t.Fatal("MCP connection failed")
	}
	defer cs.Close()
	a := &User{ID: 1, Name: "A", Role: "member"}
	b := &User{ID: 2, Name: "B", Role: "member"}
	captain := &User{ID: 3, Name: "C", Role: "captain"}
	state := func(u *User) State {
		t.Helper()
		v, e := buildState(ctx, st.db, u)
		if e != nil {
			t.Fatal(e)
		}
		return v
	}
	call := func(name string, q target, want string) {
		t.Helper()
		r, e := cs.CallTool(ctx, &mcp.CallToolParams{Name: name, Arguments: q})
		if e != nil {
			t.Fatal(e)
		}
		text := r.Content[0].(*mcp.TextContent).Text
		if !strings.Contains(text, want) || r.IsError != (want == "尚未认领") {
			t.Fatalf("%s: %s", name, text)
		}
	}
	upload := func(items ...target) {
		t.Helper()
		data, _ := json.Marshal(items)
		w := httptest.NewRecorder()
		s.handleImport(w, httptest.NewRequest("POST", "/", strings.NewReader(string(data))), captain)
		if w.Code != 200 {
			t.Fatal(w.Code)
		}
	}
	change := func(user *User, id, challenge int64, code int) {
		t.Helper()
		method := "POST"
		if challenge == 0 {
			method = "DELETE"
		}
		data := fmt.Sprintf(`{"id":%d,"challengeId":%d,"baseVersion":%d}`, id, challenge, state(user).Version)
		w := httptest.NewRecorder()
		s.handlePending(w, httptest.NewRequest(method, "/api/pending", strings.NewReader(data)), user)
		if w.Code != code {
			t.Fatalf("pending %d: %s", w.Code, w.Body.String())
		}
	}
	const start, solve = "start_challenge", "solve_challenge"
	q := target{"Let‘ sCrypt", "pWn"}
	call(solve, q, "尚未认领")
	call(start, q, "已记录")
	v := state(a)
	call(start, q, "已记录")
	if len(v.Pending) != 1 || state(a).Version != v.Version || len(state(b).Pending) != 0 || len(state(captain).Pending) != 1 {
		t.Fatal("pending visibility or duplicate")
	}
	call(solve, q, "已记录")
	v = state(a)
	call(solve, q, "已记录")
	if v.Pending[0].Solved == 0 || len(v.Recent) != 0 || state(a).Version != v.Version {
		t.Fatal("pending solve")
	}
	if _, err = st.db.Exec("UPDATE agent_claims SET started=100,solved=123"); err != nil {
		t.Fatal(err)
	}
	upload(target{"Let's Crypto", "Pwn"})
	v = state(a)
	if len(v.Pending) != 0 || v.Challenges[0].SolvedAt != 123 || v.Recent[0].At != 123 || v.Recent[0].By != "A" {
		t.Fatal("delayed solve", v)
	}
	call(solve, q, "团队已有人解出")
	q = target{"No exact match", "Web"}
	call(start, q, "已记录")
	upload(target{"Formal", "Web"})
	v = state(a)
	id := v.Pending[0].ID
	var formal int64
	for _, o := range v.Challenges {
		if o.Title == "Formal" {
			formal = o.ID
		}
	}
	change(b, id, formal, 403)
	change(a, id, 0, 403)
	change(a, id, formal, 200)
	call(solve, target{"Formal", "Web"}, "已标记解出")
	q = target{"Alias", "Misc"}
	call(start, q, "已记录")
	id = state(a).Pending[0].ID
	change(captain, id, 0, 200)
	call(solve, q, "尚未认领")
	upload(target{"LongName", "Misc"})
	q = target{"LongNme", "misc"}
	call(start, q, "已认领")
	if _, err = st.db.Exec("UPDATE challenges SET title='Renamed' WHERE title='LongName'"); err != nil {
		t.Fatal(err)
	}
	upload(q)
	call(solve, q, "Renamed")
	q = target{"Overlap", ""}
	upload(target{"Overlap", "Web"}, target{"Overlap", "Pwn"})
	call(start, q, "已记录")
	call(solve, q, "已记录")
	id = state(captain).Pending[0].ID
	change(captain, id, formal, 200)
	if len(state(a).Recent) != 3 {
		t.Fatal("pre-existing solve overwritten")
	}
}
