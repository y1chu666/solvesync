package server

import (
	"github.com/y1chu666/solvesync/internal/config"

	"context"
	"errors"
	"flag"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"
)

func Run() {
	log.SetFlags(log.LstdFlags)
	configPath := flag.String("config", "config.json", "配置文件路径")
	rotate := flag.String("rotate-token", "", "为指定成员生成新令牌，输出链接后退出")
	flag.Parse()

	cfg, err := config.Load(*configPath)
	if err != nil {
		log.Fatalf("配置错误: %v", err)
	}
	store, err := openStore(cfg.DataDir)
	if err != nil {
		log.Fatalf("打开数据库失败: %v", err)
	}

	baseCtx := context.Background()
	if !store.originalManaged() {
		syncTeam(baseCtx, store, cfg)
	}

	if *rotate != "" {
		if err := rotateToken(baseCtx, store, cfg, *rotate); err != nil {
			fmt.Fprintf(os.Stderr, "令牌轮换失败: %v\n", err)
			_ = store.Close()
			os.Exit(1)
		}
		_ = store.Close()
		return
	}

	secret, err := store.secret(baseCtx)
	if err != nil {
		log.Fatalf("读取会话密钥失败: %v", err)
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	watcher := &problemWatcher{store: store, path: cfg.ProblemsFile}
	watcher.Check(ctx)
	go watcher.Run(ctx)

	hub := newHub()
	portal, err := newPortal(&Server{store: store, cfg: cfg, hub: hub, secret: secret})
	if err != nil {
		log.Fatal(err)
	}
	srv := &http.Server{
		Addr:              cfg.Listen,
		Handler:           http.NewCrossOriginProtection().Handler(portal),
		ReadHeaderTimeout: 10 * time.Second,
	}
	ln, err := net.Listen("tcp", cfg.Listen)
	if err != nil {
		log.Fatalf("监听 %s 失败: %v", cfg.Listen, err)
	}
	log.Printf("服务已启动，监听 %s，数据目录 %s", ln.Addr().String(), cfg.DataDir)

	errCh := make(chan error, 1)
	go func() { errCh <- srv.Serve(ln) }()

	failed := false
	select {
	case <-ctx.Done():
		log.Printf("收到退出信号，正在关闭服务")
	case err := <-errCh:
		if err != nil && !errors.Is(err, http.ErrServerClosed) {
			log.Printf("服务异常退出: %v", err)
			failed = true
		}
	}

	hub.Close()
	shutdownCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := srv.Shutdown(shutdownCtx); err != nil {
		log.Printf("关闭服务超时: %v", err)
	}
	_ = store.Close()
	if failed {
		os.Exit(1)
	}
}
