package migration

import (
	"database/sql"
	"fmt"
	"net/url"
	"path/filepath"
)

// RebuildMemberIndex 在管理库事务内发布完整索引，避免重复令牌导致部分比赛失去入口。
func RebuildMemberIndex(tx *sql.Tx) error {
	var path string
	if err := tx.QueryRow("SELECT file FROM pragma_database_list WHERE name='main'").Scan(&path); err != nil {
		return err
	}
	rows, err := tx.Query("SELECT id FROM games")
	if err != nil {
		return err
	}
	var ids []string
	for rows.Next() {
		var id string
		if err = rows.Scan(&id); err != nil {
			rows.Close()
			return err
		}
		ids = append(ids, id)
	}
	rows.Close()
	if err = rows.Err(); err != nil {
		return err
	}
	if _, err = tx.Exec("DELETE FROM member_tokens"); err != nil {
		return err
	}
	for _, id := range ids {
		if id == "original" {
			_, err = tx.Exec("INSERT INTO member_tokens SELECT token_hash,'original',id FROM users WHERE active=1 AND token_hash IS NOT NULL")
		} else {
			err = copyMembers(tx, filepath.Dir(path), id)
		}
		if err != nil {
			return fmt.Errorf("比赛 %s 成员索引: %w", id, err)
		}
	}
	_, err = tx.Exec(`DELETE FROM member_sessions WHERE expires_at<=unixepoch() OR NOT EXISTS
 (SELECT 1 FROM member_tokens t WHERE t.token_hash=member_sessions.token_hash
 AND t.game_id=member_sessions.game_id AND t.user_id=member_sessions.user_id)`)
	return err
}

func copyMembers(tx *sql.Tx, root, id string) error {
	if !filepath.IsLocal(id) || filepath.Base(id) != id || id == "." {
		return fmt.Errorf("比赛标识无效")
	}
	u := url.URL{Scheme: "file", Path: filepath.Join(root, "games", id, "team.db"), RawQuery: "mode=ro"}
	db, err := sql.Open("sqlite", u.String())
	if err != nil {
		return err
	}
	defer db.Close()
	rows, err := db.Query("SELECT id,token_hash FROM users WHERE active=1 AND token_hash IS NOT NULL")
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var uid int64
		var digest string
		if err = rows.Scan(&uid, &digest); err != nil {
			return err
		}
		if _, err = tx.Exec("INSERT INTO member_tokens VALUES(?,?,?)", digest, id, uid); err != nil {
			return err
		}
	}
	return rows.Err()
}
