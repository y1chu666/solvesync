package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"time"
)

type importBody struct {
	ContestName *string       `json:"contestName"`
	TeamName    *string       `json:"teamName"`
	Problems    []problemItem `json:"problems"`
}

func (s *Server) handleImport(w http.ResponseWriter, r *http.Request, viewer *User) {
	if r.Method != http.MethodPost {
		s.methodNotAllowed(w)
		return
	}
	if viewer.Role != "captain" {
		writeError(w, 403, "forbidden")
		return
	}
	raw, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 1<<20))
	if err != nil {
		writeError(w, 400, "bad_request")
		return
	}
	var body importBody
	if strings.HasPrefix(strings.TrimSpace(string(raw)), "[") {
		err = json.Unmarshal(raw, &body.Problems)
	} else {
		err = json.Unmarshal(raw, &body)
	}
	if err != nil || body.Problems == nil {
		writeError(w, 400, "bad_request")
		return
	}
	names := map[string]*string{"contestName": body.ContestName, "teamName": body.TeamName}
	for _, v := range names {
		if v != nil {
			*v = strings.TrimSpace(*v)
			if !validLabel(*v) {
				writeError(w, 400, "invalid_input")
				return
			}
		}
	}
	for i := range body.Problems {
		p := &body.Problems[i]
		p.Category = strings.TrimSpace(p.Category)
		p.Title = strings.TrimSpace(p.Title)
		if !validLabel(p.Category) || !validLabel(p.Title) {
			writeError(w, 400, "invalid_input")
			return
		}
	}
	ctx := r.Context()
	var added, version int64
	var event Event
	err = s.store.writeTx(ctx, func(conn *sql.Conn) error {
		changed := false
		for key, value := range names {
			if value == nil {
				continue
			}
			n, err := importExec(ctx, conn, "INSERT INTO meta(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value WHERE meta.value<>excluded.value", key, *value)
			if err != nil {
				return err
			}
			changed = changed || n > 0
		}
		now := time.Now().Unix()
		// 接口新增的题目与手动新增的题目共用来源，避免文件同步将其归档。
		for _, p := range body.Problems {
			n, err := importExec(ctx, conn, "INSERT INTO challenges(category,title,source,archived,created_at,updated_at) VALUES(?,?,'manual',0,?,?) ON CONFLICT(category,title) DO NOTHING", p.Category, p.Title, now, now)
			if err != nil {
				return err
			}
			added += n
		}
		var err error
		if added == 0 && !changed {
			version, err = getVersion(ctx, conn)
			return err
		}
		version, err = bumpVersion(ctx, conn)
		if err != nil {
			return err
		}
		event, err = insertEvent(ctx, conn, "update", 0, viewer.Name, "", "", now)
		return err
	})
	if err != nil {
		s.internalError(w, err)
		return
	}
	if event.ID != 0 {
		s.hub.Broadcast(event)
	}
	writeJSON(w, 200, map[string]int64{"added": added, "skipped": int64(len(body.Problems)) - added, "version": version})
}

func importExec(ctx context.Context, conn *sql.Conn, query string, args ...any) (int64, error) {
	result, err := conn.ExecContext(ctx, query, args...)
	if err != nil {
		return 0, err
	}
	return result.RowsAffected()
}
