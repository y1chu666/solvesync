package server

import (
	"context"
	"database/sql"
	"net/http"
)

type pendingClaim struct {
	target
	ID      int64  `json:"id"`
	By      string `json:"by"`
	Started int64  `json:"started"`
	Solved  int64  `json:"solvedAt"`
	user    int64
}

func pendingClaims(ctx context.Context, q querier, u *User) ([]pendingClaim, error) {
	rows, err := q.QueryContext(ctx, `SELECT a.id,a.user_id,u.name,a.category,a.title,a.started,a.solved FROM agent_claims a JOIN users u ON u.id=a.user_id WHERE a.challenge_id IS NULL AND u.active=1 AND (a.user_id=? OR ?='captain') ORDER BY a.solved=0,a.solved,a.id`, u.ID, u.Role)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var result []pendingClaim
	for rows.Next() {
		var a pendingClaim
		if err = rows.Scan(&a.ID, &a.user, &a.By, &a.Category, &a.Title, &a.Started, &a.Solved); err != nil {
			return nil, err
		}
		result = append(result, a)
	}
	return result, rows.Err()
}

func availableOptions(ctx context.Context, c *sql.Conn) ([]option, error) {
	rows, err := c.QueryContext(ctx, "SELECT id,category,title,solved_by IS NOT NULL FROM challenges WHERE archived=0")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var items []option
	for rows.Next() {
		var o option
		if err = rows.Scan(&o.id, &o.Category, &o.Title, &o.solved); err != nil {
			return nil, err
		}
		items = append(items, o)
	}
	return items, rows.Err()
}

// 负编号仅用于区分会话关注的待关联记录与正式题目。
func resolveClaim(ctx context.Context, c *sql.Conn, user int64, q target, solve bool) (option, bool, error) {
	rows, err := c.QueryContext(ctx, `SELECT a.id,a.category,a.title,COALESCE(a.challenge_id,0),COALESCE(t.category,''),COALESCE(t.title,''),t.solved_by IS NOT NULL
 FROM agent_claims a LEFT JOIN challenges t ON t.id=a.challenge_id WHERE a.user_id=? AND (a.challenge_id IS NULL OR t.archived=0)`, user)
	if err != nil {
		return option{}, false, err
	}
	defer rows.Close()
	var match option
	best := 0
	for rows.Next() {
		var a target
		var o option
		var id int64
		if err = rows.Scan(&id, &a.Category, &a.Title, &o.id, &o.Category, &o.Title, &o.solved); err != nil {
			return option{}, false, err
		}
		if o.id == 0 {
			o.id = -id
			o.target = a
		}
		score := 0
		if a == q {
			score = 3
		} else if (q.Category == "" || normalized(a.Category) == normalized(q.Category)) && a.Title == q.Title {
			score = 2
		} else if normalized(q.Title) != "" && normalized(q.Title) == normalized(a.Title) && (q.Category == "" || normalized(a.Category) == normalized(q.Category)) {
			score = 1
		}
		if score > best {
			best = score
			match = o
		} else if score == best && match.id != o.id {
			match = option{}
		}
	}
	if err = rows.Err(); err != nil {
		return option{}, false, err
	}
	if match.id < 0 {
		if !solve {
			return match, false, nil
		}
		n, err := importExec(ctx, c, "UPDATE agent_claims SET solved=unixepoch() WHERE id=? AND solved=0", -match.id)
		return match, n > 0, err
	}
	if match.id > 0 {
		return match, false, nil
	}
	items, err := availableOptions(ctx, c)
	if err != nil {
		return option{}, false, err
	}
	o, missing := choose(q, items)
	if solve || o.solved {
		return o, false, nil
	}
	var dest any
	if missing == nil {
		dest = o.id
	}
	res, err := c.ExecContext(ctx, "INSERT INTO agent_claims(user_id,category,title,challenge_id,started) VALUES(?,?,?,?,unixepoch())", user, q.Category, q.Title, dest)
	if err != nil {
		return option{}, false, err
	}
	if missing != nil {
		id, err := res.LastInsertId()
		return option{id: -id}, true, err
	}
	return o, false, nil
}

type association struct {
	record, challenge int64
	event             Event
	recipients        []int64
}

func linkClaim(ctx context.Context, c *sql.Conn, a pendingClaim, id int64) (association, error) {
	link := association{record: a.ID, challenge: id}
	var category, title string
	var solved bool
	err := c.QueryRowContext(ctx, "SELECT category,title,solved_by IS NOT NULL FROM challenges WHERE id=? AND archived=0", id).Scan(&category, &title, &solved)
	if err != nil {
		return link, err
	}
	if _, err = c.ExecContext(ctx, "UPDATE agent_claims SET challenge_id=? WHERE id=?", id, a.ID); err != nil || solved {
		return link, err
	}
	if a.Solved == 0 {
		_, err = c.ExecContext(ctx, `INSERT INTO claims(challenge_id,user_id,created_at) VALUES(?,?,?) ON CONFLICT(challenge_id,user_id) DO UPDATE SET created_at=min(created_at,excluded.created_at)`, id, a.user, a.Started)
		return link, err
	}
	link.recipients, err = participants(ctx, c, id, a.user)
	if err != nil {
		return link, err
	}
	if _, err = c.ExecContext(ctx, "UPDATE challenges SET solved_by=?,solved_at=?,updated_at=unixepoch() WHERE id=?", a.user, a.Solved, id); err != nil {
		return link, err
	}
	if _, err = c.ExecContext(ctx, "DELETE FROM claims WHERE challenge_id=?", id); err != nil {
		return link, err
	}
	link.event, err = insertEvent(ctx, c, "solved", id, a.By, category, title, a.Solved)
	return link, err
}

func reconcileClaims(ctx context.Context, c *sql.Conn) ([]association, error) {
	pending, err := pendingClaims(ctx, c, &User{Role: "captain"})
	if err != nil || len(pending) == 0 {
		return nil, err
	}
	items, err := availableOptions(ctx, c)
	if err != nil {
		return nil, err
	}
	var links []association
	for _, a := range pending {
		if o, e := choose(a.target, items); e == nil {
			link, err := linkClaim(ctx, c, a, o.id)
			if err != nil {
				return nil, err
			}
			links = append(links, link)
		}
	}
	return links, nil
}

func (s *Server) publishLinks(links []association) {
	for _, link := range links {
		s.agents.Range(func(k, v any) bool {
			w := k.(watch)
			if w.id == -link.record {
				s.agents.Delete(k)
				if link.challenge != 0 {
					w.id = link.challenge
					s.watchAgent(w, v.(*portal))
				}
			}
			return true
		})
	}
	for _, link := range links {
		if link.event.ID != 0 {
			s.hub.Broadcast(link.event)
			s.notifyAgents(link.event, link.recipients)
		}
	}
}

func (s *Server) handlePending(w http.ResponseWriter, r *http.Request, u *User) {
	if r.Method != "POST" && r.Method != "DELETE" {
		s.methodNotAllowed(w)
		return
	}
	var b struct {
		versionedBody
		ID, ChallengeID int64
	}
	if decodeBody(w, r, &b) != nil || b.ID <= 0 || http.NewCrossOriginProtection().Check(r) != nil {
		writeError(w, 400, "bad_request")
		return
	}
	s.runMutation(w, r, u, b.BaseVersion, func(ctx context.Context, c *sql.Conn) (mutation, *apiError, error) {
		rows, err := pendingClaims(ctx, c, u)
		if err != nil {
			return mutation{}, nil, err
		}
		for _, a := range rows {
			if a.ID != b.ID {
				continue
			}
			link := association{record: a.ID}
			if r.Method == "DELETE" {
				if u.Role != "captain" {
					break
				}
				_, err = c.ExecContext(ctx, "DELETE FROM agent_claims WHERE id=?", b.ID)
			} else {
				link, err = linkClaim(ctx, c, a, b.ChallengeID)
				if err == sql.ErrNoRows {
					return mutation{}, &apiError{status: 404, code: "not_found"}, nil
				}
			}
			return mutation{eventType: "update", httpStatus: 200, links: []association{link}}, nil, err
		}
		return mutation{}, &apiError{status: 403, code: "forbidden"}, nil
	})
}
