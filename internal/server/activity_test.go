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
