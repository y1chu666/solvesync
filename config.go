package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
)

type Config struct {
	Listen       string `json:"listen"`
	DataDir      string `json:"data_dir"`
	PublicURL    string `json:"public_url"`
	ProblemsFile string `json:"problems_file"`
	TeamFile     string `json:"team_file"`
}

func defaultConfig() Config {
	return Config{
		Listen:       "127.0.0.1:18080",
		DataDir:      "data",
		PublicURL:    "http://127.0.0.1:18080",
		ProblemsFile: "problems.json",
		TeamFile:     "team.json",
	}
}

// loadConfig 读取配置文件；文件不存在时使用全部默认值。相对路径以配置文件所在目录为基准解析。
func loadConfig(path string) (Config, error) {
	def := defaultConfig()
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
	if cfg.ProblemsFile == "" {
		cfg.ProblemsFile = def.ProblemsFile
	}
	if cfg.TeamFile == "" {
		cfg.TeamFile = def.TeamFile
	}
	base, err := filepath.Abs(filepath.Dir(path))
	if err != nil {
		return cfg, err
	}
	cfg.DataDir = resolvePath(base, cfg.DataDir)
	cfg.ProblemsFile = resolvePath(base, cfg.ProblemsFile)
	cfg.TeamFile = resolvePath(base, cfg.TeamFile)
	return cfg, nil
}

func resolvePath(base, p string) string {
	if filepath.IsAbs(p) {
		return p
	}
	return filepath.Join(base, p)
}
