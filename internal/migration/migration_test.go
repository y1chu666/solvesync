package migration

import (
	"database/sql"
	"errors"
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
	if err = apply(db, "game", 2, step{"bad", "CREATE TABLE bad(id)", func(*sql.Tx) error { return errors.New("stop") }}); err == nil {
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
