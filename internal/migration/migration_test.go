package migration

import (
	"database/sql"
	"errors"
	"os"
	"path/filepath"
	"testing"
)

func TestUpgrade(t *testing.T) {
	dir := t.TempDir()
	db, err := sql.Open("sqlite", filepath.Join(dir, "team.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if _, err = db.Exec(game); err != nil {
		t.Fatal(err)
	}
	lock, err := Prepare(dir, 3)
	if err != nil {
		t.Fatal(err)
	}
	if other, err := Prepare(dir, 3); err == nil {
		other.Close()
		t.Fatal("duplicate lock")
	}
	lock.Close()
	lock, err = Prepare(dir, 3)
	if err != nil {
		t.Fatal(err)
	}
	defer lock.Close()
	matches, _ := filepath.Glob(filepath.Join(dir, "backups", "*", "success"))
	if len(matches) != 1 {
		t.Fatal(matches)
	}
	if err = apply(db, "game", 2, step{name: "bad", sql: "CREATE TABLE bad(id)", run: func(*sql.Tx) error { return errors.New("stop") }}); err == nil {
		t.Fatal("missing failure")
	}
	if found, err := exists(db, "bad"); found || err != nil {
		t.Fatal("rollback", err)
	}
	if _, err = db.Exec("UPDATE schema_migrations SET version=99 WHERE scope='game'"); err != nil {
		t.Fatal(err)
	}
	if Apply(db, "game") == nil {
		t.Fatal("future version")
	}
}

func TestMemberUpgradeRecovery(t *testing.T) {
	root := t.TempDir()
	child := filepath.Join(root, "games", "second")
	if err := os.MkdirAll(child, 0700); err != nil {
		t.Fatal(err)
	}
	initDB := func(dir string) *sql.DB {
		t.Helper()
		db, err := sql.Open("sqlite", filepath.Join(dir, "team.db"))
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { db.Close() })
		if _, err = db.Exec(game + "INSERT INTO users(name,role,token_hash) VALUES('A','captain','duplicate')"); err != nil {
			t.Fatal(err)
		}
		return db
	}
	main := initDB(root)
	other := initDB(child)
	if _, err := main.Exec(portal + "INSERT INTO games VALUES('second','root','Test','B',0,0,'{}')"); err != nil {
		t.Fatal(err)
	}
	if lock, err := Prepare(root, 1); err == nil {
		lock.Close()
		t.Fatal("duplicate accepted")
	}
	if n, err := version(main, "portal"); err != nil || n != 1 {
		t.Fatal(n, err)
	}
	if _, err := other.Exec("UPDATE users SET token_hash='unique'"); err != nil {
		t.Fatal(err)
	}
	lock, err := Prepare(root, 1)
	if err != nil {
		t.Fatal(err)
	}
	defer lock.Close()
	var count int
	if err = main.QueryRow("SELECT count(*) FROM member_tokens").Scan(&count); err != nil || count != 2 {
		t.Fatal(count, err)
	}
	backups, _ := filepath.Glob(filepath.Join(root, "backups", "*", "manifest.json"))
	if len(backups) != 2 {
		t.Fatal("missing recovery backup")
	}
}
