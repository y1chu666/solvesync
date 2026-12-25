# SolveSync · Architecture

[Home](../../README.md) · [简体中文](../zh-CN/architecture.md)

The original board lives at /. Each new contest uses a separate SQLite database and event stream. cmd/solvesync/main.go starts the service via internal/server. The root entry point supports existing build commands. internal/config loads configuration. web/embed.go embeds assets. In internal/server, static.go serves the assets, team.go synchronizes members and auth.go validates identities. Compare incremental imports in import.go with file reconciliation in problems.go in [API](api.md) and [Deployment](deployment.md).

SQLite runs in WAL mode. db.go manages these board tables.

| Table | Data |
| --- | --- |
| users | Identity, role, enabled flag and token digest |
| challenges | Category, title, source, archive flag, solver and time |
| claims | Members working on each challenge |
| events | Ordered activity and reconnect history |
| meta | Version, session signing key, contest and team names |

api.go checks the version within each write transaction. After commit, sse.go publishes events. Clients fetch a fresh snapshot on change. Versions control concurrent edits. Event IDs allow resuming a stream. Localized labels are rendered in the browser from event fields.
