# SolveSync

[![CI](https://github.com/y1chu666/solvesync/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/y1chu666/solvesync/actions/workflows/ci.yml) [![Release](https://img.shields.io/github/v/release/y1chu666/solvesync?include_prereleases)](https://github.com/y1chu666/solvesync/releases) [![Downloads](https://img.shields.io/github/downloads/y1chu666/solvesync/total?include_prereleases)](https://github.com/y1chu666/solvesync/releases)

[English](README.md) · 简体中文

**Solve together. Stay in sync.**

SolveSync 是一个自托管的团队竞赛协作平台。赛前安排比赛和分发成员链接，赛中同步认领、解出和还原记录，赛后查看个人战绩与比赛动态。适合 CTF、算法竞赛及其他按题目分工的团队比赛。

[GitHub · y1chu666/solvesync](https://github.com/y1chu666/solvesync) · [部署指南](docs/zh-CN/deployment.md) · [使用指南](docs/zh-CN/usage.md) · [接口参考](docs/zh-CN/api.md)

## 项目展示

### 比赛看板

按题型查看队友的分工与解题进度，在右侧查看解出、还原动态和个人战绩。

![比赛看板](docs/zh-CN/images/board.webp)

### 比赛管理

按队名或比赛名称查找进行中、即将开始和已结束的比赛。

![比赛管理](docs/zh-CN/images/manager.webp)

### 题目管理

队长可以指定解题人，也可以将误标为已解出的题目还原。

![题目管理](docs/zh-CN/images/challenges.webp)

## 快速开始

从 [Releases](https://github.com/y1chu666/solvesync/releases) 下载匹配系统和处理器架构的压缩包，macOS 请选择 `darwin`。根据 `checksums.txt` 核对 SHA-256 后解压，运行 `./solvesync`（Windows PowerShell 使用 `.\solvesync.exe`），访问[比赛管理后台](http://127.0.0.1:18080/manage/)。

### 从源码构建

使用满足 [go.mod](go.mod) 版本要求的 Go 工具链，在项目根目录运行以下命令。仓库已包含编译后的管理页面。

```sh
go build -o solvesync .
./solvesync
```

以上示例适用于首次安装。已有配置时，请使用原配置文件启动。

1. 在服务所在机器打开 [比赛管理](http://127.0.0.1:18080/manage/)，设置 root 密码。
2. 选择「新建比赛」，填写赛程、队名和队长。队员可以稍后加入。
3. 在比赛详情中复制成员专属链接。回环地址仅供本机体验，团队使用前请先配置可访问的 HTTPS 地址。
4. 开赛后，队长可在看板添加题目，也可通过[增量导入接口](docs/zh-CN/api.md)同步题目。重复上传会保留已有进度。

## 设计与开发

管理后台和比赛看板分别加载资源。看板使用原生 JavaScript 和 SSE，服务端使用 Go 和 SQLite，部署时只需分发一个可执行文件并保管运行数据。

- [系统架构](docs/zh-CN/architecture.md)介绍存储、身份和事件同步。
- [开发与构建](docs/zh-CN/development.md)说明如何修改前端并重新构建服务。
- [部署与迁移](docs/zh-CN/deployment.md)介绍配置、成员管理和备份。

WP 上传、附件归档及不同竞赛平台的自动同步适配仍在规划中。
