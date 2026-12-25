# SolveSync

English · [简体中文](README.zh-CN.md)

**Solve together. Stay in sync.**

SolveSync is a self-hosted workspace for teams in CTFs, programming contests and other challenge-based events. Schedule contests, distribute private links, coordinate claims, follow solves and reopens in real time, and review individual results.

[GitHub](https://github.com/y1chu666/solvesync) · [Deployment](docs/en/deployment.md) · [User guide](docs/en/usage.md) · [API](docs/en/api.md)

## Quick start

Use the Go toolchain specified in [go.mod](go.mod). The built management UI is included. Run from the repository root on a fresh installation. For existing installations, reuse your configuration.

```sh
go build -o solvesync .
printf '%s\n' '{"listen":"127.0.0.1:18080","data_dir":"data","public_url":"http://127.0.0.1:18080"}' > solvesync-local.json
./solvesync -config solvesync-local.json
```

1. Open [Contest manager](http://127.0.0.1:18080/manage/) on the server and set the root password.
2. Create a contest with a schedule, team name and captain. Members can join later.
3. Configure a reachable HTTPS address for team use. Copy personal links from contest details and share each privately.
4. After the start, add challenges in Settings or use the [incremental API](docs/en/api.md). Repeated uploads preserve progress.

The language menu follows browser preferences by default. Choose from nine languages in either interface.

## Design and development

The board uses vanilla JavaScript and SSE. The manager loads separately. Go embeds both interfaces in one executable. Keep the SQLite data directory with your deployment.

See [Architecture](docs/en/architecture.md) and [Development](docs/en/development.md). Write-up uploads, attachment archives and automatic platform synchronization are planned.
