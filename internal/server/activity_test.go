package server

import (
	"context"
	"database/sql"
	"testing"
)

func TestActivityReplay(t *testing.T) {
	ctx := context.Background()
	store, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	err = store.writeTx(ctx, func(conn *sql.Conn) error {
		for i := 0; i < 12; i++ {
			for _, kind := range []string{"solved", "reopened", "update"} {
				if _, err := insertEvent(ctx, conn, kind, 1, "Alex", "Web", "Example", int64(i)); err != nil {
					return err
				}
			}
		}
		history, err := recentActivity(ctx, conn)
		if err != nil {
			return err
		}
		if len(history) != 20 || history[0].Type != "reopened" || history[0].By != "Alex" || history[1].Type != "solved" {
			t.Fatalf("最近动态顺序或内容异常: %v", history)
		}
		replay, err := eventsAfter(ctx, conn, history[1].ID)
		if err != nil {
			return err
		}
		if len(replay) != 2 || replay[0] != history[0] || replay[1].Type != "update" {
			t.Fatalf("事件补发异常: %v", replay)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}

func TestActivityWindow(t *testing.T) {
	ctx := context.Background()
	st, err := openStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	err = st.writeTx(ctx, func(c *sql.Conn) error {
		for i := 0; i < 123; i++ {
			kind := "solved"
			if i%2 == 0 {
				kind = "reopened"
			}
			if _, err := insertEvent(ctx, c, kind, 1, "Lee", "Web", "Example", int64(500+i/42)); err != nil {
				return err
			}
		}
		if _, err := insertEvent(ctx, c, "solved", 1, "Lee", "Web", "Late", 100); err != nil {
			return err
		}
		if _, err := insertEvent(ctx, c, "update", 1, "Lee", "Web", "Hidden", 505); err != nil {
			return err
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	var all []Event
	var edge Event
	for {
		page, err := activityPage(ctx, st.db, edge.At, edge.ID, false)
		if err != nil {
			t.Fatal(err)
		}
		if len(page) == 0 {
			break
		}
		for _, v := range page {
			if edge.ID > 0 && (v.At > edge.At || v.At == edge.At && v.ID >= edge.ID) {
				t.Fatal("顺序错误")
			}
			edge = v
			all = append(all, v)
		}
	}
	if len(all) != 124 || edge.Title != "Late" {
		t.Fatal("动态缺失")
	}
	for i := len(all) - 2; i >= 0; {
		page, err := activityPage(ctx, st.db, edge.At, edge.ID, true)
		if err != nil || len(page) == 0 {
			t.Fatal("向上加载失败", err)
		}
		for _, v := range page {
			if i < 0 || all[i] != v {
				t.Fatal("双向结果不一致")
			}
			i--
			edge = v
		}
	}
}
