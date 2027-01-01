# SolveSync · Architecture

[Home](../../README.md) · [简体中文](../zh-CN/architecture.md)

All boards share the entry point `/`. Each new contest uses a separate SQLite database and event stream. cmd/solvesync/main.go starts the service via internal/server. The root entry point supports existing build commands. internal/config loads configuration. web/embed.go embeds assets. In internal/server, static.go serves the assets, portal.go manages contests and members.go validates identities. See the [incremental import API](api.md).

SQLite runs in WAL mode. db.go manages these board tables.

| Table | Data |
| --- | --- |
| users | Identity, role, enabled flag and token digest |
| challenges | Category, title, source, archive flag, solver and time |
| claims | Members working on each challenge |
| events | Ordered activity and reconnect history |
| meta | Version, contest and team names |

api.go checks the version within each write transaction. After commit, sse.go publishes events. Clients fetch a fresh snapshot on change. Versions control concurrent edits. Event IDs allow resuming a stream. Localized labels are rendered in the browser from event fields.

The root database stores `member_tokens` for routing by digest and `member_sessions` for revocable sessions. The selected contest database confirms the active member, digest and role. The server checks live event streams for expiry. The original board shares the root database, so `schema_migrations` records the portal and game histories separately.
