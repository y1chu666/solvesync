package migration

import (
	"crypto/sha256"
	"database/sql"
	_ "embed"
	"fmt"
	"strings"

	_ "modernc.org/sqlite"
)

//go:embed game.sql
var game string

//go:embed portal.sql
var portal string

//go:embed members.sql
var members string

//go:embed index.go
var indexSource string

type step struct {
	name, sql, source string
	run               func(*sql.Tx) error
}

var plans = map[string][]step{
	"game":   {{name: "baseline", sql: game}},
	"portal": {{name: "baseline", sql: portal}, {name: "members", sql: members, source: indexSource, run: RebuildMemberIndex}},
}

func (s step) digest() string {
	content := s.name + "\n" + s.sql
	if s.source != "" {
		content += "\n" + s.source
	}
	return fmt.Sprintf("%x", sha256.Sum256([]byte(strings.ReplaceAll(content, "\r\n", "\n"))))
}

func exists(db *sql.DB, name string) (bool, error) {
	var ok bool
	err := db.QueryRow("SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name=?)", name).Scan(&ok)
	return ok, err
}
func version(db *sql.DB, scope string) (int, error) {
	plan, ok := plans[scope]
	if !ok {
		return 0, fmt.Errorf("未知迁移范围 %s", scope)
	}
	if found, err := exists(db, "schema_migrations"); err != nil || !found {
		return 0, err
	}
	rows, err := db.Query("SELECT version,name,checksum FROM schema_migrations WHERE scope=? ORDER BY version", scope)
	if err != nil {
		return 0, err
	}
	defer rows.Close()
	n := 0
	for rows.Next() {
		var v int
		var name, sum string
		if err := rows.Scan(&v, &name, &sum); err != nil {
			return 0, err
		}
		if n >= len(plan) || v != n+1 || name != plan[n].name || sum != plan[n].digest() {
			return 0, fmt.Errorf("%s 迁移记录异常或版本过高 v%d", scope, v)
		}
		n++
	}
	return n, rows.Err()
}
func Apply(db *sql.DB, scope string) error {
	n, err := version(db, scope)
	if err != nil {
		return err
	}
	for i, s := range plans[scope][n:] {
		if err := apply(db, scope, n+i+1, s); err != nil {
			return fmt.Errorf("%s v%d: %w", scope, n+i+1, err)
		}
	}
	return nil
}
func apply(db *sql.DB, scope string, v int, s step) error {
	tx, err := db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err = tx.Exec("CREATE TABLE IF NOT EXISTS schema_migrations(scope TEXT,version INTEGER,name TEXT NOT NULL,checksum TEXT NOT NULL,applied_at INTEGER NOT NULL,PRIMARY KEY(scope,version))"); err != nil {
		return err
	}
	if _, err = tx.Exec(s.sql); err != nil {
		return err
	}
	if s.run != nil {
		if err = s.run(tx); err != nil {
			return err
		}
	}
	if _, err = tx.Exec("INSERT INTO schema_migrations VALUES(?,?,?,?,unixepoch())", scope, v, s.name, s.digest()); err != nil {
		return err
	}
	return tx.Commit()
}
