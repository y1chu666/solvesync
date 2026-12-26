package server

import (
	"context"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"
)

func TestSingleContestSession(t *testing.T) {
	dir := t.TempDir()
	st, err := openStore(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	if _, err = st.db.Exec("INSERT INTO users(name,role,token_hash) VALUES('A','member',?),('B','member',?)", hashToken(newOpaque()), hashToken(newOpaque())); err != nil {
		t.Fatal(err)
	}
	if _, err = st.db.Exec("INSERT INTO challenges(category,title) VALUES('Web','Test')"); err != nil {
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
	links, err := p.singleLinks(g, s, "", false)
	if err != nil || links["A"] == links["B"] {
		t.Fatal(err)
	}
	ts := httptest.NewServer(p)
	defer ts.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	changed := make(chan struct{}, 1)
	connect := func(path string) *mcp.ClientSession {
		opts := &mcp.ClientOptions{}
		if path == links["A"] {
			opts.ToolListChangedHandler = func(_ context.Context, _ *mcp.ToolListChangedRequest) {
				select {
				case changed <- struct{}{}:
				default:
				}
			}
		}
		client := mcp.NewClient(&mcp.Implementation{Name: "test", Version: "1"}, opts)
		cs, e := client.Connect(ctx, &mcp.StreamableClientTransport{Endpoint: ts.URL + path}, nil)
		if e != nil {
			t.Fatal("MCP connection failed")
		}
		return cs
	}
	list := func(c *mcp.ClientSession, n int) {
		t.Helper()
		r, e := c.ListTools(ctx, nil)
		if e != nil || len(r.Tools) != n {
			t.Fatalf("expected %d tools, got %v, %v", n, r, e)
		}
		for _, tool := range r.Tools {
			if tool.Name == "authenticate" {
				t.Fatal("unexpected pairing tool")
			}
		}
	}
	times := func(start, end int) {
		p.changes.Lock()
		defer p.changes.Unlock()
		if _, e := p.db.Exec("UPDATE games SET start=unixepoch()+?,finish=unixepoch()+?", start, end); e != nil {
			t.Fatal(e)
		}
		p.refreshSingles(g.ID)
	}
	times(60, 3600)
	a := connect(links["A"])
	defer a.Close()
	list(a, 1)
	times(-1, 3600)
	list(a, 3)
	call := func(c *mcp.ClientSession, name string) string {
		t.Helper()
		r, e := c.CallTool(ctx, &mcp.CallToolParams{Name: name, Arguments: target{"Test", "Web"}})
		if e != nil || r.IsError {
			t.Fatal("call failed", name, e)
		}
		return r.Content[0].(*mcp.TextContent).Text
	}
	call(a, "start_challenge")
	b := connect(links["B"])
	defer b.Close()
	list(b, 3)
	select {
	case <-changed:
	case <-ctx.Done():
		t.Fatal("missing start notification")
	}
	p.changes.Lock()
	fresh, err := p.singleLinks(g, s, "A", true)
	p.refreshSingles(g.ID)
	p.changes.Unlock()
	if err != nil || fresh["A"] == links["A"] {
		t.Fatal("rotation failed")
	}
	select {
	case <-changed:
	case <-ctx.Done():
		t.Fatal("missing reset notification")
	}
	list(a, 0)
	if call(a, "solve_challenge") != expiredMessage {
		t.Fatal("stale call")
	}
	list(b, 3)
	again := connect(links["A"])
	defer again.Close()
	list(again, 0)
	c := connect(fresh["A"])
	defer c.Close()
	list(c, 3)
	call(c, "solve_challenge")
	times(-100, -1)
	list(c, 0)
	list(b, 0)
}
