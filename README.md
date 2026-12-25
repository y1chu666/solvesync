# SolveSync

[![CI](https://github.com/y1chu666/solvesync/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/y1chu666/solvesync/actions/workflows/ci.yml) [![Release](https://img.shields.io/github/v/release/y1chu666/solvesync?include_prereleases)](https://github.com/y1chu666/solvesync/releases) [![Downloads](https://img.shields.io/github/downloads/y1chu666/solvesync/total?include_prereleases)](https://github.com/y1chu666/solvesync/releases)

English · [简体中文](README.zh-CN.md)

**Solve together. Stay in sync.**

SolveSync is a self-hosted workspace for teams in CTFs, programming contests and other challenge-based events. Schedule contests, distribute private links, coordinate claims, follow solves and reopens in real time, and review individual results.

[GitHub](https://github.com/y1chu666/solvesync) · [Deployment](docs/en/deployment.md) · [User guide](docs/en/usage.md) · [API](docs/en/api.md)

## Screenshots

### Contest board

See who is working together, follow recent solves and reopens, and review your own results.

![Contest board](docs/en/images/board.webp)

### Contest manager

Find live, upcoming and past contests by team or event name.

![Contest manager](docs/en/images/manager.webp)

### Challenge management

Captains can assign credit for a solve or reopen a challenge marked solved by mistake.

![Challenge management](docs/en/images/challenges.webp)

## Quick start

Download the archive for your OS and CPU from [Releases](https://github.com/y1chu666/solvesync/releases), verify it against `checksums.txt`, and extract it. Run `./solvesync` (Windows PowerShell: `.\solvesync.exe`) and open [Contest manager](http://127.0.0.1:18080/manage/). For macOS, choose `darwin`.

### Build from source

Use the Go toolchain specified in [go.mod](go.mod). The built management UI is included. Run from the repository root on a fresh installation. For existing installations, reuse your configuration.

```sh
go build -o solvesync .
./solvesync
```

1. Open [Contest manager](http://127.0.0.1:18080/manage/) on the server and set the root password.
2. Create a contest with a schedule, team name and captain. Members can join later.
3. Configure a reachable HTTPS address for team use. Copy personal links from contest details and share each privately.
4. After the start, add challenges in Settings or use the [incremental API](docs/en/api.md). Repeated uploads preserve progress.

The language menu follows browser preferences by default. Choose from nine languages in either interface.

## Design and development

The board uses vanilla JavaScript and SSE. The manager loads separately. Go embeds both interfaces in one executable. Keep the SQLite data directory with your deployment.

See [Architecture](docs/en/architecture.md) and [Development](docs/en/development.md). Write-up uploads, attachment archives and automatic platform synchronization are planned.
