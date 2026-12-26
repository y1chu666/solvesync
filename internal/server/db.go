package server

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/base64"
	"errors"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"strconv"

	_ "modernc.org/sqlite"
)

type Store struct {
	db *sql.DB
}

type User struct {
	ID     int64
	Name   string
	Role   string
	Active bool
}

type querier interface {
	ExecContext(ctx context.Context, query string, args ...any) (sql.Result, error)
	QueryContext(ctx context.Context, query string, args ...any) (*sql.Rows, error)
	QueryRowContext(ctx context.Context, query string, args ...any) *sql.Row
}

const schema = `
CREATE TABLE IF NOT EXISTS roster_order (name TEXT PRIMARY KEY, position INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS users (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	name TEXT UNIQUE NOT NULL,
	role TEXT NOT NULL,
	token_hash TEXT UNIQUE,
	active INTEGER NOT NULL DEFAULT 1,
	created_at INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS challenges (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	category TEXT NOT NULL,
	title TEXT NOT NULL,
	source TEXT NOT NULL DEFAULT 'manual',
	archived INTEGER NOT NULL DEFAULT 0,
	solved_by INTEGER DEFAULT NULL,
	solved_at INTEGER NOT NULL DEFAULT 0,
	created_at INTEGER NOT NULL DEFAULT 0,
	updated_at INTEGER NOT NULL DEFAULT 0,
	UNIQUE(category, title)
);
CREATE TABLE IF NOT EXISTS claims (
	challenge_id INTEGER NOT NULL,
	user_id INTEGER NOT NULL,
	created_at INTEGER NOT NULL DEFAULT 0,
	PRIMARY KEY(challenge_id, user_id)
);
CREATE TABLE IF NOT EXISTS agent_claims (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 user_id INTEGER NOT NULL,
 category TEXT NOT NULL,
 title TEXT NOT NULL,
 challenge_id INTEGER,
 started INTEGER NOT NULL,
 solved INTEGER NOT NULL DEFAULT 0,
 UNIQUE(user_id,category,title)
);
CREATE INDEX IF NOT EXISTS agent_claim_target ON agent_claims(challenge_id);
CREATE TRIGGER IF NOT EXISTS clear_agent_member AFTER UPDATE OF active ON users WHEN NEW.active=0
BEGIN DELETE FROM agent_claims WHERE user_id=NEW.id; END;
CREATE TRIGGER IF NOT EXISTS clear_agent_target AFTER DELETE ON challenges
BEGIN DELETE FROM agent_claims WHERE challenge_id=OLD.id; END;
CREATE TRIGGER IF NOT EXISTS clear_agent_reopen AFTER UPDATE OF solved_by ON challenges WHEN NEW.solved_by IS NULL
BEGIN DELETE FROM agent_claims WHERE challenge_id=NEW.id; END;
CREATE TRIGGER IF NOT EXISTS clear_agent_release AFTER DELETE ON claims
WHEN EXISTS(SELECT 1 FROM challenges WHERE id=OLD.challenge_id AND solved_by IS NULL)
BEGIN DELETE FROM agent_claims WHERE user_id=OLD.user_id AND challenge_id=OLD.challenge_id; END;
CREATE TABLE IF NOT EXISTS events (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	type TEXT NOT NULL,
	challenge_id INTEGER NOT NULL DEFAULT 0,
	actor TEXT NOT NULL DEFAULT '',
	category TEXT NOT NULL DEFAULT '',
	title TEXT NOT NULL DEFAULT '',
	created_at INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS activity_order ON events(created_at DESC,id DESC)
WHERE type IN ('solved','reopened');
CREATE TABLE IF NOT EXISTS meta (
	key TEXT PRIMARY KEY,
	value TEXT NOT NULL
);
CREATE TRIGGER IF NOT EXISTS revoke_sessions AFTER UPDATE OF token_hash ON users
BEGIN
 INSERT OR REPLACE INTO meta(key,value) VALUES('revoked-' || NEW.id,NEW.token_hash);
END;
`

func openStore(dataDir string) (*Store, error) {
	if err := os.MkdirAll(dataDir, 0o700); err != nil {
		return nil, fmt.Errorf("创建数据目录: %w", err)
	}
	dbPath := filepath.Join(dataDir, "team.db")
	u := url.URL{Scheme: "file", Path: dbPath}
	dsn := u.String() + "?_pragma=busy_timeout(5000)&_pragma=journal_mode(WAL)&_pragma=synchronous(NORMAL)&_pragma=foreign_keys(1)"
	db, err := sql.Open("sqlite", dsn)
	if err != nil {
		return nil, err
	}
	// 单连接使进程内读写事务串行执行，配合 BEGIN IMMEDIATE 避免写冲突。
	db.SetMaxOpenConns(1)
	if _, err := db.Exec(schema); err != nil {
		db.Close()
		return nil, fmt.Errorf("初始化表结构: %w", err)
	}
	s := &Store{db: db}
	if err := s.ensureMeta(context.Background()); err != nil {
		db.Close()
		return nil, err
	}
	return s, nil
}

func (s *Store) Close() error {
	return s.db.Close()
}

func (s *Store) ensureMeta(ctx context.Context) error {
	return s.writeTx(ctx, func(conn *sql.Conn) error {
		if _, err := conn.ExecContext(ctx, "INSERT OR IGNORE INTO meta(key, value) VALUES('version', '0')"); err != nil {
			return err
		}
		var n int
		if err := conn.QueryRowContext(ctx, "SELECT COUNT(*) FROM meta WHERE key='secret'").Scan(&n); err != nil {
			return err
		}
		if n > 0 {
			return nil
		}
		secret := make([]byte, 32)
		if _, err := rand.Read(secret); err != nil {
			return err
		}
		_, err := conn.ExecContext(ctx,
			"INSERT INTO meta(key, value) VALUES('secret', ?)",
			base64.RawURLEncoding.EncodeToString(secret))
		return err
	})
}

func (s *Store) secret(ctx context.Context) ([]byte, error) {
	var v string
	if err := s.db.QueryRowContext(ctx, "SELECT value FROM meta WHERE key='secret'").Scan(&v); err != nil {
		return nil, err
	}
	return base64.RawURLEncoding.DecodeString(v)
}

// writeTx 在单条连接上以 BEGIN IMMEDIATE 开启写事务，fn 返回错误时回滚。
func (s *Store) writeTx(ctx context.Context, fn func(conn *sql.Conn) error) error {
	conn, err := s.db.Conn(ctx)
	if err != nil {
		return err
	}
	defer conn.Close()
	if _, err := conn.ExecContext(ctx, "BEGIN IMMEDIATE"); err != nil {
		return err
	}
	committed := false
	defer func() {
		if !committed {
			_, _ = conn.ExecContext(context.Background(), "ROLLBACK")
		}
	}()
	if err := fn(conn); err != nil {
		return err
	}
	if _, err := conn.ExecContext(ctx, "COMMIT"); err != nil {
		return err
	}
	committed = true
	return nil
}

func getVersion(ctx context.Context, q querier) (int64, error) {
	var v string
	if err := q.QueryRowContext(ctx, "SELECT value FROM meta WHERE key='version'").Scan(&v); err != nil {
		return 0, err
	}
	return strconv.ParseInt(v, 10, 64)
}

func bumpVersion(ctx context.Context, q querier) (int64, error) {
	v, err := getVersion(ctx, q)
	if err != nil {
		return 0, err
	}
	v++
	if _, err := q.ExecContext(ctx, "UPDATE meta SET value=? WHERE key='version'", strconv.FormatInt(v, 10)); err != nil {
		return 0, err
	}
	return v, nil
}

func insertEvent(ctx context.Context, q querier, typ string, challengeID int64, actor, category, title string, at int64) (Event, error) {
	res, err := q.ExecContext(ctx,
		`INSERT INTO events(type, challenge_id, actor, category, title, created_at) VALUES(?,?,?,?,?,?)`,
		typ, challengeID, actor, category, title, at)
	if err != nil {
		return Event{}, err
	}
	id, err := res.LastInsertId()
	if err != nil {
		return Event{}, err
	}
	return Event{ID: id, Type: typ, ChallengeID: challengeID, Category: category, Title: title, By: actor, At: at}, nil
}

func eventsAfter(ctx context.Context, q querier, lastID int64) ([]Event, error) {
	rows, err := q.QueryContext(ctx,
		`SELECT id, type, challenge_id, actor, category, title, created_at FROM events WHERE id > ? ORDER BY id ASC`, lastID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []Event
	for rows.Next() {
		var ev Event
		if err := rows.Scan(&ev.ID, &ev.Type, &ev.ChallengeID, &ev.By, &ev.Category, &ev.Title, &ev.At); err != nil {
			return nil, err
		}
		out = append(out, ev)
	}
	return out, rows.Err()
}

type UserInfo struct {
	Name string `json:"name"`
	Role string `json:"role"`
}

type MemberInfo struct {
	Name   string `json:"name"`
	Role   string `json:"role"`
	Active bool   `json:"active"`
}

type ChallengeState struct {
	ID       int64    `json:"id"`
	Category string   `json:"category"`
	Title    string   `json:"title"`
	Source   string   `json:"source"`
	Status   string   `json:"status"`
	Claims   []string `json:"claims"`
	SolvedBy string   `json:"solvedBy"`
	SolvedAt int64    `json:"solvedAt"`
}

type State struct {
	Pending     []pendingClaim   `json:"pending,omitempty"`
	ContestName string           `json:"contestName"`
	TeamName    string           `json:"teamName"`
	Recent      []Event          `json:"recent"`
	Version     int64            `json:"version"`
	LastEventID int64            `json:"lastEventId"`
	Challenges  []ChallengeState `json:"challenges"`
	Me          UserInfo         `json:"me"`
	Members     *[]MemberInfo    `json:"members,omitempty"`
}

func buildState(ctx context.Context, q querier, viewer *User) (State, error) {
	st, err := buildBoardState(ctx, q, viewer)
	if err != nil {
		return State{}, err
	}
	err = q.QueryRowContext(ctx, "SELECT COALESCE(MAX(CASE WHEN key='contestName' THEN value END),''), COALESCE(MAX(CASE WHEN key='teamName' THEN value END),'') FROM meta WHERE key IN ('contestName','teamName')").Scan(&st.ContestName, &st.TeamName)
	return st, err
}

func buildBoardState(ctx context.Context, q querier, viewer *User) (State, error) {
	ver, err := getVersion(ctx, q)
	if err != nil {
		return State{}, err
	}
	var lastID int64
	if err := q.QueryRowContext(ctx, "SELECT COALESCE(MAX(id), 0) FROM events").Scan(&lastID); err != nil {
		return State{}, err
	}
	rows, err := q.QueryContext(ctx, `
		SELECT c.id, c.category, c.title, c.source, c.solved_at, COALESCE(u.name, '')
		FROM challenges c LEFT JOIN users u ON u.id = c.solved_by
		WHERE c.archived = 0
		ORDER BY c.category, c.title, c.id`)
	if err != nil {
		return State{}, err
	}
	challenges := make([]ChallengeState, 0)
	index := make(map[int64]int)
	for rows.Next() {
		var c ChallengeState
		if err := rows.Scan(&c.ID, &c.Category, &c.Title, &c.Source, &c.SolvedAt, &c.SolvedBy); err != nil {
			rows.Close()
			return State{}, err
		}
		c.Claims = make([]string, 0)
		index[c.ID] = len(challenges)
		challenges = append(challenges, c)
	}
	if err := rows.Close(); err != nil {
		return State{}, err
	}
	if err := rows.Err(); err != nil {
		return State{}, err
	}

	claimRows, err := q.QueryContext(ctx, `
		SELECT ch.challenge_id, u.name
		FROM claims ch
		JOIN users u ON u.id = ch.user_id
		JOIN challenges c ON c.id = ch.challenge_id AND c.archived = 0
		ORDER BY ch.created_at ASC, ch.user_id ASC`)
	if err != nil {
		return State{}, err
	}
	for claimRows.Next() {
		var cid int64
		var name string
		if err := claimRows.Scan(&cid, &name); err != nil {
			claimRows.Close()
			return State{}, err
		}
		if i, ok := index[cid]; ok {
			challenges[i].Claims = append(challenges[i].Claims, name)
		}
	}
	if err := claimRows.Close(); err != nil {
		return State{}, err
	}
	if err := claimRows.Err(); err != nil {
		return State{}, err
	}

	for i := range challenges {
		c := &challenges[i]
		switch {
		case c.SolvedBy != "":
			c.Status = "solved"
		case len(c.Claims) > 0:
			c.Status = "solving"
		default:
			c.Status = "open"
		}
	}

	st := State{
		Version:     ver,
		LastEventID: lastID,
		Challenges:  challenges,
		Me:          UserInfo{Name: viewer.Name, Role: viewer.Role},
	}
	if viewer.Role == "captain" {
		members := make([]MemberInfo, 0)
		mrows, err := q.QueryContext(ctx, `SELECT name, role, active FROM users LEFT JOIN roster_order USING(name)
        ORDER BY active DESC, role='captain' DESC, position IS NULL, position, id`)
		if err != nil {
			return State{}, err
		}
		for mrows.Next() {
			var m MemberInfo
			var active int
			if err := mrows.Scan(&m.Name, &m.Role, &active); err != nil {
				mrows.Close()
				return State{}, err
			}
			m.Active = active != 0
			members = append(members, m)
		}
		if err := mrows.Close(); err != nil {
			return State{}, err
		}
		if err := mrows.Err(); err != nil {
			return State{}, err
		}
		st.Members = &members
	}
	st.Pending, err = pendingClaims(ctx, q, viewer)
	if err != nil {
		return State{}, err
	}
	recent, historyErr := recentActivity(ctx, q)
	if historyErr != nil {
		return State{}, historyErr
	}
	st.Recent = recent
	return st, nil
}

var errNoChallenge = errors.New("challenge not found")

func recentActivity(ctx context.Context, q querier) ([]Event, error) {
	return activityPage(ctx, q, 0, 0, false)
}

// 补录的解出时间可能早于写入时间，同秒事件按编号区分。
func activityPage(ctx context.Context, q querier, at, id int64, newer bool) ([]Event, error) {
	query := `SELECT id,type,challenge_id,actor,category,title,created_at FROM events WHERE type IN ('solved','reopened')`
	var args []any
	if id > 0 {
		if newer {
			query += " AND (created_at,id) > (?,?)"
		} else {
			query += " AND (created_at,id) < (?,?)"
		}
		args = []any{at, id}
	}
	if newer {
		query += " ORDER BY created_at,id LIMIT 20"
	} else {
		query += " ORDER BY created_at DESC,id DESC LIMIT 20"
	}
	rows, err := q.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	events := make([]Event, 0, 20)
	for rows.Next() {
		var ev Event
		if err := rows.Scan(&ev.ID, &ev.Type, &ev.ChallengeID, &ev.By, &ev.Category, &ev.Title, &ev.At); err != nil {
			return nil, err
		}
		events = append(events, ev)
	}
	return events, rows.Err()
}
