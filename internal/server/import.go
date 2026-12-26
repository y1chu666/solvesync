package server

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"time"
)

type importBody struct {
	Problems []problemItem `json:"problems"`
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
	raw = bytes.TrimSpace(raw)
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	if bytes.HasPrefix(raw, []byte("[")) {
		err = decoder.Decode(&body.Problems)
	} else {
		err = decoder.Decode(&body)
	}
	if err != nil || body.Problems == nil || decoder.Decode(new(any)) != io.EOF {
		writeError(w, 400, "bad_request")
		return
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
	var links []association
	err = s.store.writeTx(ctx, func(conn *sql.Conn) error {
		now := time.Now().Unix()

		for _, p := range body.Problems {
			n, err := importExec(ctx, conn, "INSERT INTO challenges(category,title,source,archived,created_at,updated_at) VALUES(?,?,'manual',0,?,?) ON CONFLICT(category,title) DO NOTHING", p.Category, p.Title, now, now)
			if err != nil {
				return err
			}
			added += n
		}
		var err error
		if added == 0 {
			version, err = getVersion(ctx, conn)
			return err
		}
		links, err = reconcileClaims(ctx, conn)
		if err != nil {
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
		s.publishLinks(links)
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
