package server

import (
	"github.com/y1chu666/solvesync/internal/config"

	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"strings"
	"time"
)

type teamMember struct {
	Name string
	Role string
}

func parseTeamFile(path string) ([]teamMember, error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	var f struct {
		Members []struct {
			Name string `json:"name"`
			Role string `json:"role"`
		} `json:"members"`
	}
	if err := json.Unmarshal(raw, &f); err != nil {
		return nil, fmt.Errorf("解析失败: %w", err)
	}
	seen := make(map[string]bool, len(f.Members))
	out := make([]teamMember, 0, len(f.Members))
	for i, m := range f.Members {
		name := strings.TrimSpace(m.Name)
		role := strings.TrimSpace(m.Role)
		if name == "" || role == "" {
			return nil, fmt.Errorf("第 %d 个成员缺少姓名或角色", i+1)
		}
		if seen[name] {
			return nil, fmt.Errorf("成员 %q 重复", name)
		}
		seen[name] = true
		out = append(out, teamMember{Name: name, Role: role})
	}
	return out, nil
}

func issueLink(cfg config.Config, token string) {
	link := strings.TrimRight(cfg.PublicURL, "/") + "/#t=" + token
	path := filepath.Join(cfg.DataDir, "links.txt")
	f, err := os.OpenFile(path, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
	if err != nil {
		log.Printf("警告：无法写入 %s: %v", path, err)
	} else {
		_ = f.Chmod(0o600)
		_, werr := f.WriteString(link + "\n")
		cerr := f.Close()
		if werr != nil || cerr != nil {
			log.Printf("警告：写入 %s 失败", path)
		}
	}
	fmt.Println(link)
}

// syncTeam 按姓名同步成员配置：保留既有令牌，新成员生成令牌，配置中缺失的成员停用而不删除。
func syncTeam(ctx context.Context, store *Store, cfg config.Config) {
	members, err := parseTeamFile(cfg.TeamFile)
	if errors.Is(err, os.ErrNotExist) {
		log.Printf("警告：成员文件 %s 不存在，跳过成员同步", cfg.TeamFile)
		return
	}
	if err != nil {
		log.Printf("警告：成员文件 %s %v，保持现有成员数据", cfg.TeamFile, err)
		return
	}

	type issued struct {
		name  string
		token string
	}
	var created []issued
	err = store.writeTx(ctx, func(conn *sql.Conn) error {
		type existingUser struct {
			id     int64
			role   string
			active bool
		}
		existing := make(map[string]existingUser)
		rows, err := conn.QueryContext(ctx, "SELECT id, name, role, active FROM users")
		if err != nil {
			return err
		}
		for rows.Next() {
			var id int64
			var name, role string
			var active int
			if err := rows.Scan(&id, &name, &role, &active); err != nil {
				rows.Close()
				return err
			}
			existing[name] = existingUser{id: id, role: role, active: active != 0}
		}
		if err := rows.Close(); err != nil {
			return err
		}
		if err := rows.Err(); err != nil {
			return err
		}

		changed := false
		now := time.Now().Unix()
		wanted := make(map[string]bool, len(members))
		for _, m := range members {
			wanted[m.Name] = true
			if ex, ok := existing[m.Name]; ok {
				if ex.role != m.Role || !ex.active {
					if _, err := conn.ExecContext(ctx, "UPDATE users SET role=?, active=1 WHERE id=?", m.Role, ex.id); err != nil {
						return err
					}
					changed = true
				}
				continue
			}
			tok, err := generateToken()
			if err != nil {
				return err
			}
			if _, err := conn.ExecContext(ctx,
				"INSERT INTO users(name, role, token_hash, active, created_at) VALUES(?,?,?,1,?)",
				m.Name, m.Role, hashToken(tok), now); err != nil {
				return err
			}
			created = append(created, issued{name: m.Name, token: tok})
			changed = true
		}
		for name, ex := range existing {
			if !wanted[name] && ex.active {
				if _, err := conn.ExecContext(ctx, "UPDATE users SET active=0 WHERE id=?", ex.id); err != nil {
					return err
				}
				changed = true
			}
		}
		if !changed {
			return nil
		}
		if _, err := bumpVersion(ctx, conn); err != nil {
			return err
		}
		_, err = insertEvent(ctx, conn, "update", 0, "system", "", "", now)
		return err
	})
	if err != nil {
		log.Printf("同步成员失败: %v", err)
		return
	}
	for _, c := range created {
		issueLink(cfg, c.token)
	}
}

func rotateToken(ctx context.Context, store *Store, cfg config.Config, name string) error {
	name = strings.TrimSpace(name)
	var token string
	err := store.writeTx(ctx, func(conn *sql.Conn) error {
		var id int64
		err := conn.QueryRowContext(ctx, "SELECT id FROM users WHERE name=?", name).Scan(&id)
		if errors.Is(err, sql.ErrNoRows) {
			return fmt.Errorf("成员 %q 不存在", name)
		}
		if err != nil {
			return err
		}
		tok, err := generateToken()
		if err != nil {
			return err
		}
		token = tok
		now := time.Now().Unix()
		if _, err := conn.ExecContext(ctx, "UPDATE users SET token_hash=? WHERE id=?", hashToken(tok), id); err != nil {
			return err
		}
		if _, err := bumpVersion(ctx, conn); err != nil {
			return err
		}
		_, err = insertEvent(ctx, conn, "update", 0, "system", "", "", now)
		return err
	})
	if err != nil {
		return err
	}
	issueLink(cfg, token)
	return nil
}
