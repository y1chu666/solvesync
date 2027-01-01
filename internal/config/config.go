package config

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
)

type Config struct {
	MigrationBackups int    `json:"migration_backups"`
	Listen           string `json:"listen"`
	DataDir          string `json:"data_dir"`
	PublicURL        string `json:"public_url"`
}

func Default() Config {
	return Config{
		MigrationBackups: 3,
		Listen:           "127.0.0.1:18080",
		DataDir:          "data",
		PublicURL:        "http://127.0.0.1:18080",
	}
}

// Load 以配置文件所在目录为基准解析相对路径。
func Load(path string) (Config, error) {
	def := Default()
	if filepath.Clean(path) == "configs/config.json" {
		def.DataDir = "../data"
	}
	cfg := def
	raw, err := os.ReadFile(path)
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return cfg, fmt.Errorf("读取配置文件: %w", err)
	}
	if err == nil {
		if err := json.Unmarshal(raw, &cfg); err != nil {
			return cfg, fmt.Errorf("解析配置文件 %s: %w", path, err)
		}
	}
	if cfg.Listen == "" {
		cfg.Listen = def.Listen
	}
	if cfg.DataDir == "" {
		cfg.DataDir = def.DataDir
	}
	if cfg.PublicURL == "" {
		cfg.PublicURL = def.PublicURL
	}
	base, err := filepath.Abs(filepath.Dir(path))
	if err != nil {
		return cfg, err
	}
	cfg.DataDir = ResolvePath(base, cfg.DataDir)
	return cfg, nil
}

func ResolvePath(base, p string) string {
	if filepath.IsAbs(p) {
		return p
	}
	return filepath.Join(base, p)
}

// DefaultPath 优先使用集中配置，同时兼容原有部署的工作目录。
func DefaultPath() string {
	const path = "configs/config.json"
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		return path
	}
	if _, err := os.Stat("config.json"); !os.IsNotExist(err) {
		return "config.json"
	}
	return path
}
