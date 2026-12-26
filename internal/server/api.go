package server

import (
	"github.com/y1chu666/solvesync/internal/config"
	"sync"

	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"strconv"
	"strings"
	"time"
)

type Server struct {
	store  *Store
	cfg    config.Config
	agents sync.Map
	hub    *Hub
	secret []byte
}

type apiError struct {
	status int
	code   string
	state  *State
}

type mutation struct {
	links       []association
	reconcile   bool
	recipients  []int64
	actor       string
	httpStatus  int
	eventType   string
	challengeID int64
	category    string
	title       string
}

var errAbort = errors.New("abort transaction")

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func writeError(w http.ResponseWriter, status int, code string) {
	writeJSON(w, status, map[string]string{"error": code})
}

func (s *Server) internalError(w http.ResponseWriter, err error) {
	log.Printf("内部错误: %v", err)
	writeError(w, http.StatusInternalServerError, "internal_error")
}

func (s *Server) methodNotAllowed(w http.ResponseWriter) {
	writeError(w, http.StatusMethodNotAllowed, "method_not_allowed")
}

func decodeBody(w http.ResponseWriter, r *http.Request, dst any) *apiError {
	r.Body = http.MaxBytesReader(w, r.Body, 1<<20)
	if err := json.NewDecoder(r.Body).Decode(dst); err != nil {
		return &apiError{status: http.StatusBadRequest, code: "bad_request"}
	}
	return nil
}

// runMutation 在写事务内校验 baseVersion、执行变更、递增版本号并写入事件；提交成功后广播事件。
func (s *Server) runMutation(w http.ResponseWriter, r *http.Request, viewer *User, baseVersion int64,
	fn func(ctx context.Context, conn *sql.Conn) (mutation, *apiError, error)) {

	ctx := r.Context()
	var (
		result   mutation
		apiErr   *apiError
		conflict *State
		ev       Event
		newVer   int64
	)
	txErr := s.store.writeTx(ctx, func(conn *sql.Conn) error {
		cur, err := getVersion(ctx, conn)
		if err != nil {
			return err
		}
		if cur != baseVersion {
			st, err := buildState(ctx, conn, viewer)
			if err != nil {
				return err
			}
			conflict = &st
			return errAbort
		}
		res, aerr, err := fn(ctx, conn)
		if err != nil {
			return err
		}
		if aerr != nil {
			apiErr = aerr
			return errAbort
		}
		if res.reconcile {
			res.links, err = reconcileClaims(ctx, conn)
			if err != nil {
				return err
			}
		}
		nv, err := bumpVersion(ctx, conn)
		if err != nil {
			return err
		}
		actor := res.actor
		if actor == "" {
			actor = viewer.Name
		}
		evt, err := insertEvent(ctx, conn, res.eventType, res.challengeID, actor, res.category, res.title, time.Now().Unix())
		if err != nil {
			return err
		}
		result, ev, newVer = res, evt, nv
		return nil
	})
	if txErr != nil && !errors.Is(txErr, errAbort) {
		s.internalError(w, txErr)
		return
	}
	if conflict != nil {
		writeJSON(w, http.StatusConflict, map[string]any{"error": "version_conflict", "state": conflict})
		return
	}
	if apiErr != nil {
		if apiErr.state != nil {
			writeJSON(w, apiErr.status, map[string]any{"error": apiErr.code, "state": apiErr.state})
		} else {
			writeError(w, apiErr.status, apiErr.code)
		}
		return
	}
	s.publishLinks(result.links)
	s.hub.Broadcast(ev)
	s.notifyAgents(ev, result.recipients)
	writeJSON(w, result.httpStatus, map[string]int64{"version": newVer})
}

func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	p := r.URL.Path
	if p == "/healthz" {
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			s.methodNotAllowed(w)
			return
		}
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		_, _ = w.Write([]byte("ok"))
		return
	}
	if p == "/api" || strings.HasPrefix(p, "/api/") {
		s.handleAPI(w, r)
		return
	}
	serveStatic(w, r)
}

func (s *Server) handleAPI(w http.ResponseWriter, r *http.Request) {
	p := r.URL.Path
	switch p {
	case "/api/login":
		if r.Method != http.MethodPost {
			s.methodNotAllowed(w)
			return
		}
		s.handleLogin(w, r)
		return
	case "/api/logout":
		if r.Method != http.MethodPost {
			s.methodNotAllowed(w)
			return
		}
		setSessionCookie(w, r, "", -1)
		w.WriteHeader(http.StatusNoContent)
		return
	}

	viewer := s.authenticate(r)
	if viewer == nil {
		writeError(w, http.StatusUnauthorized, "unauthorized")
		return
	}

	switch p {
	case "/api/me":
		if r.Method != http.MethodGet {
			s.methodNotAllowed(w)
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"user": UserInfo{Name: viewer.Name, Role: viewer.Role}})
	case "/api/state":
		if r.Method != http.MethodGet {
			s.methodNotAllowed(w)
			return
		}
		s.handleState(w, r, viewer)
	case "/api/activity":
		if r.Method != http.MethodGet {
			s.methodNotAllowed(w)
			return
		}
		params := r.URL.Query()
		at, e1 := strconv.ParseInt(params.Get("at"), 10, 64)
		id, e2 := strconv.ParseInt(params.Get("id"), 10, 64)
		direction := params.Get("direction")
		if e1 != nil || e2 != nil || id < 1 || at < 0 || (direction != "older" && direction != "newer") {
			writeError(w, 400, "bad_request")
			return
		}
		items, err := activityPage(r.Context(), s.store.db, at, id, direction == "newer")
		if err != nil {
			s.internalError(w, err)
			return
		}
		w.Header().Set("Cache-Control", "private, no-store")
		writeJSON(w, 200, items)
	case "/api/events":
		if r.Method != http.MethodGet {
			s.methodNotAllowed(w)
			return
		}
		s.hub.Serve(w, r, s.store, viewer)
	case "/api/test/broadcast":
		if r.Method != http.MethodPost {
			s.methodNotAllowed(w)
			return
		}
		if viewer.Role != "captain" {
			writeError(w, http.StatusForbidden, "forbidden")
			return
		}
		// 测试推送复用 solved 事件结构并以 test 标记区分，内容固定、id 为 0 且不落库，避免干扰未读计数与去重。
		ev := Event{Type: "solved", ChallengeID: 0, Category: "测试", Title: "通知测试", By: "", At: time.Now().Unix(), Test: true}
		delivered := s.hub.Broadcast(ev)
		writeJSON(w, http.StatusOK, map[string]int{"delivered": delivered})
	case "/api/pending":
		s.handlePending(w, r, viewer)
	case "/api/challenges/import":
		s.handleImport(w, r, viewer)
	case "/api/challenges":
		if r.Method != http.MethodPost {
			s.methodNotAllowed(w)
			return
		}
		s.handleCreate(w, r, viewer)
	default:
		if strings.HasPrefix(p, "/api/challenges/") {
			s.handleChallengeSub(w, r, viewer)
			return
		}
		writeError(w, http.StatusNotFound, "not_found")
	}
}

type loginBody struct {
	Token string `json:"token"`
}

func (s *Server) handleLogin(w http.ResponseWriter, r *http.Request) {
	var body loginBody
	if aerr := decodeBody(w, r, &body); aerr != nil {
		writeError(w, aerr.status, aerr.code)
		return
	}
	if body.Token == "" {
		writeError(w, http.StatusUnauthorized, "invalid_token")
		return
	}
	var u User
	err := s.store.db.QueryRowContext(r.Context(),
		"SELECT id, name, role FROM users WHERE token_hash=? AND active=1", hashToken(body.Token)).
		Scan(&u.ID, &u.Name, &u.Role)
	if err != nil {
		writeError(w, http.StatusUnauthorized, "invalid_token")
		return
	}
	exp := time.Now().Unix() + sessionTTL
	setSessionCookie(w, r, signSession(s.secret, u.ID, exp)+"~"+signSession(append([]byte(hashToken(body.Token)), s.secret...), u.ID, exp), sessionTTL)
	writeJSON(w, http.StatusOK, map[string]any{"user": UserInfo{Name: u.Name, Role: u.Role}})
}

func (s *Server) handleState(w http.ResponseWriter, r *http.Request, viewer *User) {
	st, err := buildState(r.Context(), s.store.db, viewer)
	if err != nil {
		s.internalError(w, err)
		return
	}
	etag := fmt.Sprintf(`"v%d"`, st.Version)
	w.Header().Set("ETag", etag)
	if strings.TrimSpace(r.Header.Get("If-None-Match")) == etag {
		w.WriteHeader(http.StatusNotModified)
		return
	}
	writeJSON(w, http.StatusOK, st)
}

func (s *Server) handleChallengeSub(w http.ResponseWriter, r *http.Request, viewer *User) {
	rest := strings.TrimPrefix(r.URL.Path, "/api/challenges/")
	parts := strings.Split(rest, "/")
	id, err := strconv.ParseInt(parts[0], 10, 64)
	if err != nil || id <= 0 {
		writeError(w, http.StatusNotFound, "not_found")
		return
	}
	if len(parts) == 1 {
		switch r.Method {
		case http.MethodPatch:
			s.handleUpdate(w, r, viewer, id)
		case http.MethodDelete:
			s.handleDelete(w, r, viewer, id)
		default:
			s.methodNotAllowed(w)
		}
		return
	}
	if len(parts) == 2 && parts[1] != "" {
		if r.Method != http.MethodPost {
			s.methodNotAllowed(w)
			return
		}
		switch parts[1] {
		case "claim":
			s.handleClaim(w, r, viewer, id)
		case "release":
			s.handleRelease(w, r, viewer, id)
		case "solve":
			s.handleSolve(w, r, viewer, id)
		case "reopen":
			s.handleReopen(w, r, viewer, id)
		default:
			writeError(w, http.StatusNotFound, "not_found")
		}
		return
	}
	writeError(w, http.StatusNotFound, "not_found")
}

type versionedBody struct {
	BaseVersion int64 `json:"baseVersion"`
}

type challengeBody struct {
	BaseVersion int64  `json:"baseVersion"`
	Category    string `json:"category"`
	Title       string `json:"title"`
}

type challengeRow struct {
	ID       int64
	Category string
	Title    string
	Source   string
	SolvedBy int64
}

func findChallenge(ctx context.Context, q querier, id int64) (challengeRow, *apiError, error) {
	var c challengeRow
	var solved sql.NullInt64
	err := q.QueryRowContext(ctx, "SELECT id, category, title, source, solved_by FROM challenges WHERE id=?", id).
		Scan(&c.ID, &c.Category, &c.Title, &c.Source, &solved)
	if errors.Is(err, sql.ErrNoRows) {
		return c, &apiError{status: http.StatusNotFound, code: "not_found"}, nil
	}
	if err != nil {
		return c, nil, err
	}
	if solved.Valid {
		c.SolvedBy = solved.Int64
	}
	return c, nil, nil
}

func (s *Server) handleCreate(w http.ResponseWriter, r *http.Request, viewer *User) {
	if viewer.Role != "captain" {
		writeError(w, http.StatusForbidden, "forbidden")
		return
	}
	var body challengeBody
	if aerr := decodeBody(w, r, &body); aerr != nil {
		writeError(w, aerr.status, aerr.code)
		return
	}
	category := strings.TrimSpace(body.Category)
	title := strings.TrimSpace(body.Title)
	if !validLabel(category) || !validLabel(title) {
		writeError(w, http.StatusBadRequest, "invalid_input")
		return
	}
	s.runMutation(w, r, viewer, body.BaseVersion, func(ctx context.Context, conn *sql.Conn) (mutation, *apiError, error) {
		var existing int64
		err := conn.QueryRowContext(ctx,
			"SELECT id FROM challenges WHERE category=? AND title=?", category, title).Scan(&existing)
		if err == nil {
			st, err := buildState(ctx, conn, viewer)
			if err != nil {
				return mutation{}, nil, err
			}
			return mutation{}, &apiError{status: http.StatusConflict, code: "duplicate", state: &st}, nil
		}
		if !errors.Is(err, sql.ErrNoRows) {
			return mutation{}, nil, err
		}
		now := time.Now().Unix()
		res, err := conn.ExecContext(ctx,
			"INSERT INTO challenges(category, title, source, archived, created_at, updated_at) VALUES(?, ?, 'manual', 0, ?, ?)",
			category, title, now, now)
		if err != nil {
			return mutation{}, nil, err
		}
		newID, _ := res.LastInsertId()
		return mutation{httpStatus: http.StatusCreated, eventType: "update", reconcile: true, challengeID: newID, category: category, title: title}, nil, nil
	})
}

func (s *Server) handleUpdate(w http.ResponseWriter, r *http.Request, viewer *User, id int64) {
	if viewer.Role != "captain" {
		writeError(w, http.StatusForbidden, "forbidden")
		return
	}
	var body challengeBody
	if aerr := decodeBody(w, r, &body); aerr != nil {
		writeError(w, aerr.status, aerr.code)
		return
	}
	category := strings.TrimSpace(body.Category)
	title := strings.TrimSpace(body.Title)
	s.runMutation(w, r, viewer, body.BaseVersion, func(ctx context.Context, conn *sql.Conn) (mutation, *apiError, error) {
		c, aerr, err := findChallenge(ctx, conn, id)
		if err != nil || aerr != nil {
			return mutation{}, aerr, err
		}
		if c.Source != "manual" {
			return mutation{}, &apiError{status: http.StatusBadRequest, code: "imported"}, nil
		}
		if !validLabel(category) || !validLabel(title) {
			return mutation{}, &apiError{status: http.StatusBadRequest, code: "invalid_input"}, nil
		}
		var existing int64
		err = conn.QueryRowContext(ctx,
			"SELECT id FROM challenges WHERE category=? AND title=? AND id<>?", category, title, id).Scan(&existing)
		if err == nil {
			st, err := buildState(ctx, conn, viewer)
			if err != nil {
				return mutation{}, nil, err
			}
			return mutation{}, &apiError{status: http.StatusConflict, code: "duplicate", state: &st}, nil
		}
		if !errors.Is(err, sql.ErrNoRows) {
			return mutation{}, nil, err
		}
		now := time.Now().Unix()
		if _, err := conn.ExecContext(ctx,
			"UPDATE challenges SET category=?, title=?, updated_at=? WHERE id=?", category, title, now, id); err != nil {
			return mutation{}, nil, err
		}
		return mutation{httpStatus: http.StatusOK, eventType: "update", reconcile: true, challengeID: id, category: category, title: title}, nil, nil
	})
}

func (s *Server) handleDelete(w http.ResponseWriter, r *http.Request, viewer *User, id int64) {
	if viewer.Role != "captain" {
		writeError(w, http.StatusForbidden, "forbidden")
		return
	}
	var body versionedBody
	if aerr := decodeBody(w, r, &body); aerr != nil {
		writeError(w, aerr.status, aerr.code)
		return
	}
	s.runMutation(w, r, viewer, body.BaseVersion, func(ctx context.Context, conn *sql.Conn) (mutation, *apiError, error) {
		c, aerr, err := findChallenge(ctx, conn, id)
		if err != nil || aerr != nil {
			return mutation{}, aerr, err
		}
		if c.Source != "manual" {
			return mutation{}, &apiError{status: http.StatusBadRequest, code: "imported"}, nil
		}
		if _, err := conn.ExecContext(ctx, "DELETE FROM claims WHERE challenge_id=?", id); err != nil {
			return mutation{}, nil, err
		}
		if _, err := conn.ExecContext(ctx, "DELETE FROM challenges WHERE id=?", id); err != nil {
			return mutation{}, nil, err
		}
		return mutation{httpStatus: http.StatusOK, eventType: "update", challengeID: id, category: c.Category, title: c.Title}, nil, nil
	})
}

func (s *Server) handleClaim(w http.ResponseWriter, r *http.Request, viewer *User, id int64) {
	var body versionedBody
	if aerr := decodeBody(w, r, &body); aerr != nil {
		writeError(w, aerr.status, aerr.code)
		return
	}
	s.runMutation(w, r, viewer, body.BaseVersion, func(ctx context.Context, conn *sql.Conn) (mutation, *apiError, error) {
		c, aerr, err := findChallenge(ctx, conn, id)
		if err != nil || aerr != nil {
			return mutation{}, aerr, err
		}
		if c.SolvedBy != 0 {
			return mutation{}, &apiError{status: http.StatusBadRequest, code: "solved"}, nil
		}
		if _, err := conn.ExecContext(ctx,
			"INSERT OR IGNORE INTO claims(challenge_id, user_id, created_at) VALUES(?, ?, ?)",
			id, viewer.ID, time.Now().Unix()); err != nil {
			return mutation{}, nil, err
		}
		return mutation{httpStatus: http.StatusOK, eventType: "update", challengeID: id, category: c.Category, title: c.Title}, nil, nil
	})
}

func (s *Server) handleRelease(w http.ResponseWriter, r *http.Request, viewer *User, id int64) {
	var body versionedBody
	if aerr := decodeBody(w, r, &body); aerr != nil {
		writeError(w, aerr.status, aerr.code)
		return
	}
	s.runMutation(w, r, viewer, body.BaseVersion, func(ctx context.Context, conn *sql.Conn) (mutation, *apiError, error) {
		c, aerr, err := findChallenge(ctx, conn, id)
		if err != nil || aerr != nil {
			return mutation{}, aerr, err
		}
		if c.SolvedBy != 0 {
			return mutation{}, &apiError{status: http.StatusBadRequest, code: "solved"}, nil
		}
		if _, err := conn.ExecContext(ctx, "DELETE FROM claims WHERE challenge_id=? AND user_id=?", id, viewer.ID); err != nil {
			return mutation{}, nil, err
		}
		return mutation{httpStatus: http.StatusOK, eventType: "update", challengeID: id, category: c.Category, title: c.Title}, nil, nil
	})
}

func (s *Server) handleSolve(w http.ResponseWriter, r *http.Request, viewer *User, id int64) {
	var body struct {
		versionedBody
		Solver *string
	}
	if aerr := decodeBody(w, r, &body); aerr != nil {
		writeError(w, aerr.status, aerr.code)
		return
	}
	s.runMutation(w, r, viewer, body.BaseVersion, func(ctx context.Context, conn *sql.Conn) (mutation, *apiError, error) {
		c, aerr, err := findChallenge(ctx, conn, id)
		if err != nil || aerr != nil {
			return mutation{}, aerr, err
		}
		solver := *viewer
		if body.Solver != nil {
			if viewer.Role != "captain" {
				return mutation{}, &apiError{status: http.StatusForbidden, code: "forbidden"}, nil
			}
			err = conn.QueryRowContext(ctx, "SELECT id,name FROM users WHERE active=1 AND name=?", *body.Solver).Scan(&solver.ID, &solver.Name)
			if errors.Is(err, sql.ErrNoRows) {
				return mutation{}, &apiError{status: http.StatusBadRequest, code: "bad_request"}, nil
			}
			if err != nil {
				return mutation{}, nil, err
			}
		}
		if c.SolvedBy != 0 && (body.Solver == nil || c.SolvedBy == solver.ID) {
			return mutation{}, &apiError{status: http.StatusBadRequest, code: "solved"}, nil
		}
		if viewer.Role != "captain" {
			var one int
			err := conn.QueryRowContext(ctx, "SELECT 1 FROM claims WHERE challenge_id=? AND user_id=?", id, viewer.ID).Scan(&one)
			if errors.Is(err, sql.ErrNoRows) {
				return mutation{}, &apiError{status: http.StatusForbidden, code: "forbidden"}, nil
			}
			if err != nil {
				return mutation{}, nil, err
			}
		}
		now := time.Now().Unix()
		if _, err := conn.ExecContext(ctx,
			"UPDATE challenges SET solved_by=?, solved_at=CASE WHEN solved_by IS NULL THEN ? ELSE solved_at END, updated_at=? WHERE id=?", solver.ID, now, now, id); err != nil {
			return mutation{}, nil, err
		}
		ids, err := participants(ctx, conn, id, solver.ID)
		if err != nil {
			return mutation{}, nil, err
		}
		if _, err := conn.ExecContext(ctx, "DELETE FROM claims WHERE challenge_id=?", id); err != nil {
			return mutation{}, nil, err
		}
		return mutation{httpStatus: http.StatusOK, eventType: "solved", recipients: ids, actor: solver.Name, challengeID: id, category: c.Category, title: c.Title}, nil, nil
	})
}

func (s *Server) handleReopen(w http.ResponseWriter, r *http.Request, viewer *User, id int64) {
	var body versionedBody
	if aerr := decodeBody(w, r, &body); aerr != nil {
		writeError(w, aerr.status, aerr.code)
		return
	}
	s.runMutation(w, r, viewer, body.BaseVersion, func(ctx context.Context, conn *sql.Conn) (mutation, *apiError, error) {
		c, aerr, err := findChallenge(ctx, conn, id)
		if err != nil || aerr != nil {
			return mutation{}, aerr, err
		}
		if c.SolvedBy == 0 {
			return mutation{}, &apiError{status: http.StatusBadRequest, code: "bad_request"}, nil
		}
		if viewer.Role != "captain" && c.SolvedBy != viewer.ID {
			return mutation{}, &apiError{status: http.StatusForbidden, code: "forbidden"}, nil
		}
		if _, err := conn.ExecContext(ctx,
			"UPDATE challenges SET solved_by=NULL, solved_at=0, updated_at=? WHERE id=?", time.Now().Unix(), id); err != nil {
			return mutation{}, nil, err
		}
		return mutation{httpStatus: http.StatusOK, eventType: "reopened", challengeID: id, category: c.Category, title: c.Title}, nil, nil
	})
}
