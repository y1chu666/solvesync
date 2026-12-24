package main

import (
	"context"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestIncrementalImport(t *testing.T) {
	store, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	s := Server{store: store, hub: newHub()}
	u := &User{Name: "Alex", Role: "captain"}
	send := func(data string, code int) {
		w := httptest.NewRecorder()
		s.handleImport(w, httptest.NewRequest("POST", "/api/challenges/import", strings.NewReader(data)), u)
		if w.Code != code {
			t.Fatalf("%d %s", w.Code, w.Body.String())
		}
	}
	batch := `{"contestName":"CTF","teamName":"Team","problems":[{"category":"Web","title":"A"},{"category":"Web","title":"A"}]}`
	send(batch, 200)
	read := func() State {
		st, err := buildState(context.Background(), store.db, u)
		if err != nil {
			t.Fatal(err)
		}
		return st
	}
	first := read()
	if len(first.Challenges) != 1 {
		t.Fatal(first)
	}
	if _, err := store.db.Exec("INSERT INTO users(id,name,role) VALUES(1,'Alex','captain')"); err != nil {
		t.Fatal(err)
	}
	if _, err := store.db.Exec("UPDATE challenges SET solved_by=1, solved_at=123"); err != nil {
		t.Fatal(err)
	}
	send(batch, 200)
	if read().Version != first.Version {
		t.Fatal("重复导入改变了版本号")
	}
	send(`[{"category":"Web","title":"B"}]`, 200)
	send(`[{"category":"Web","title":"C"},{}]`, 400)
	u.Role = "member"
	send(batch, 403)
	st := read()
	if len(st.Challenges) != 2 || st.ContestName != "CTF" || st.TeamName != "Team" || st.Challenges[0].Status != "solved" || st.Challenges[0].SolvedBy != "Alex" {
		t.Fatal(st)
	}
}
