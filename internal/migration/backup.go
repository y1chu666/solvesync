package migration

import (
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"fmt"
	"io"
	"net/url"
	"os"
	"path/filepath"
	"runtime/debug"
	"sort"
	"time"
)

type database struct {
	Path     string
	Versions map[string]int
}

func open(path string) (*sql.DB, error) {
	u := url.URL{Scheme: "file", Path: path, RawQuery: "mode=rw"}
	db, err := sql.Open("sqlite", u.String())
	if err == nil {
		db.SetMaxOpenConns(1)
	}
	return db, err
}
func inspect(root string) ([]database, bool, error) {
	list := []database{{"team.db", map[string]int{"game": 0, "portal": 0}}}
	pending := false
	for i := 0; i < len(list); i++ {
		item := list[i]
		db, err := open(filepath.Join(root, item.Path))
		if err != nil {
			return nil, false, err
		}
		err = func() error {
			defer db.Close()
			var result string
			if err := db.QueryRow("PRAGMA integrity_check").Scan(&result); err != nil {
				return err
			}
			if result != "ok" {
				return fmt.Errorf("完整性检查失败")
			}
			for scope := range item.Versions {
				n, err := version(db, scope)
				if err != nil {
					return err
				}
				item.Versions[scope] = n
				pending = pending || n < len(plans[scope])
			}
			if i != 0 {
				return nil
			}
			ok, err := exists(db, "games")
			if !ok || err != nil {
				return err
			}
			rows, err := db.Query("SELECT id FROM games WHERE id!='original'")
			if err != nil {
				return err
			}
			defer rows.Close()
			for rows.Next() {
				var id string
				if err := rows.Scan(&id); err != nil {
					return err
				}
				if !filepath.IsLocal(id) || filepath.Base(id) != id || id == "." {
					return fmt.Errorf("比赛标识无效")
				}
				list = append(list, database{filepath.Join("games", id, "team.db"), map[string]int{"game": 0}})
			}
			return rows.Err()
		}()
		if err != nil {
			return nil, false, fmt.Errorf("%s: %w", item.Path, err)
		}
	}
	return list, pending, nil
}
func snapshot(root, dir string, list []database) error {
	sums := map[string]string{}
	for _, item := range list {
		dest := filepath.Join(dir, item.Path)
		if err := os.MkdirAll(filepath.Dir(dest), 0700); err != nil {
			return err
		}
		db, err := open(filepath.Join(root, item.Path))
		if err != nil {
			return err
		}
		_, err = db.Exec("VACUUM INTO ?", dest)
		db.Close()
		if err != nil {
			return err
		}
		if err = os.Chmod(dest, 0600); err != nil {
			return err
		}
		sums[item.Path] = ""
	}
	key, err := os.ReadFile(filepath.Join(root, "links.key"))
	if err == nil {
		if err = os.WriteFile(filepath.Join(dir, "links.key"), key, 0600); err != nil {
			return err
		}
		sums["links.key"] = ""
	} else if !os.IsNotExist(err) {
		return err
	}
	for path := range sums {
		f, err := os.Open(filepath.Join(dir, path))
		if err != nil {
			return err
		}
		h := sha256.New()
		_, err = io.Copy(h, f)
		f.Close()
		if err != nil {
			return err
		}
		sums[path] = fmt.Sprintf("%x", h.Sum(nil))
	}
	version := "development"
	if info, ok := debug.ReadBuildInfo(); ok {
		version = info.Main.Version
		for _, setting := range info.Settings {
			if setting.Key == "vcs.revision" {
				version = setting.Value
			}
		}
	}
	data, err := json.MarshalIndent(map[string]any{"build": version, "created": time.Now().UTC(), "databases": list, "sha256": sums}, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(filepath.Join(dir, "manifest.json"), data, 0600)
}
func Prepare(root string, keep int) (*sql.DB, error) {
	abs, err := filepath.Abs(root)
	if err != nil {
		return nil, err
	}
	root = abs
	if err = os.MkdirAll(root, 0700); err != nil {
		return nil, err
	}
	// 独立连接持有进程锁，备份期间各比赛库可依次关闭。
	u := url.URL{Scheme: "file", Path: filepath.Join(root, "migration.lock")}
	lock, err := sql.Open("sqlite", u.String())
	if err != nil {
		return nil, err
	}
	lock.SetMaxOpenConns(1)
	if _, err = lock.Exec("BEGIN EXCLUSIVE"); err == nil {
		err = upgrade(root, keep)
	}
	if err != nil {
		lock.Close()
		return nil, err
	}
	return lock, nil
}
func upgrade(root string, keep int) error {
	if _, err := os.Stat(filepath.Join(root, "team.db")); os.IsNotExist(err) {
		return nil
	} else if err != nil {
		return err
	}
	list, pending, err := inspect(root)
	if err != nil || !pending {
		return err
	}
	base := filepath.Join(root, "backups")
	if err = os.MkdirAll(base, 0700); err != nil {
		return err
	}
	dir, err := os.MkdirTemp(base, "migration-"+time.Now().UTC().Format("20060102-150405.000000000")+"-")
	if err != nil {
		return err
	}
	if err = snapshot(root, dir, list); err != nil {
		return err
	}
	for i := len(list) - 1; i >= 0; i-- {
		db, err := open(filepath.Join(root, list[i].Path))
		if err != nil {
			return err
		}
		err = Apply(db, "game")
		if err == nil && i == 0 {
			err = Apply(db, "portal")
		}
		db.Close()
		if err != nil {
			return err
		}
	}
	if _, pending, err = inspect(root); err != nil {
		return err
	} else if pending {
		return fmt.Errorf("迁移未完成")
	}
	if err = os.WriteFile(filepath.Join(dir, "success"), nil, 0600); err != nil {
		return err
	}
	if keep <= 0 {
		return nil
	}
	entries, err := os.ReadDir(base)
	if err != nil {
		return err
	}
	var done []string
	for _, e := range entries {
		if ok, _ := filepath.Match("migration-????????-??????.?????????-*", e.Name()); !e.IsDir() || !ok {
			continue
		}
		path := filepath.Join(base, e.Name())
		if _, err := os.Stat(filepath.Join(path, "success")); err == nil {
			done = append(done, path)
		}
	}
	sort.Strings(done)
	for len(done) > keep {
		if err = os.RemoveAll(done[0]); err != nil {
			return err
		}
		done = done[1:]
	}
	return nil
}
