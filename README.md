# SolveSync

[![CI](https://github.com/y1chu666/solvesync/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/y1chu666/solvesync/actions/workflows/ci.yml) [![Release](https://img.shields.io/github/v/release/y1chu666/solvesync?include_prereleases)](https://github.com/y1chu666/solvesync/releases) [![Downloads](https://img.shields.io/github/downloads/y1chu666/solvesync/total?include_prereleases)](https://github.com/y1chu666/solvesync/releases)

English · [简体中文](README.zh-CN.md)

**Solve together. Stay in sync.**

SolveSync is a self-hosted workspace for teams in CTFs, programming contests and other challenge-based events. Schedule contests, distribute personal sign-in tokens, coordinate claims, follow solves and reopens in real time, and review individual results.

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
3. Configure a reachable HTTPS address for team use. Copy each member’s token from contest details and send it privately. Members enter the token at `/`.
4. After the start, add challenges in Settings or use the [incremental API](docs/en/api.md). Repeated uploads preserve progress.

The language menu follows browser preferences by default. Choose from nine languages in either interface.

## Design and development

The board uses vanilla JavaScript and SSE. The manager loads separately. Go embeds both interfaces in one executable. Keep the SQLite data directory with your deployment.

See [Architecture](docs/en/architecture.md) and [Development](docs/en/development.md). Write-up uploads, attachment archives and automatic platform synchronization are planned.

## Remote MCP

### Single-contest links

Open **Settings → MCP access** on the board and copy your personal URL or JSON. Clients that support Streamable HTTP can connect directly without OAuth. Reuse the link across reconnects and replace it for the next contest.

```json
{
  "type": "http",
  "url": "https://example.com/mcp/s/<personal-credential>"
}
```

In contest details, managers can select **Show MCP links** to reveal all member links together. Resetting one link requires the manager password and immediately invalidates the old URL. Web sign-in and OAuth grants remain unchanged. Treat the entire URL as a secret. Keep it out of chat and access logs. Configure the reverse proxy to redact or omit requests under `/mcp/s/`.

Only `verify_login` is available before the contest. During the contest, `start_challenge` and `solve_challenge` are also available. The old URL returns an empty tool list after the contest ends, the member is removed, the contest is deleted or the link is reset. Reconnect if the client caches old tools.

### Persistent OAuth access

> **Important: The examples below require an MCP client with OAuth support enabled.** Without it, the client cannot complete authorization and the agent cannot use SolveSync tools.
>
> If your client does not support OAuth, see [Compatibility and deployment](#compatibility-and-deployment).

Expand your client below. Replace `https://example.com` with your deployment origin, or use `http://127.0.0.1:18194` for local testing. Merge only the SolveSync entry into existing configurations.

<details>
<summary>Claude Code</summary>

Use `.mcp.json` in the project root. In Claude Code, open `/mcp`, select `solvesync` and authenticate.

```json
{
  "mcpServers": {
    "solvesync": {
      "type": "http",
      "url": "https://example.com/mcp"
    }
  }
}
```

</details>

<details>
<summary>Codex</summary>

Add this table to `~/.codex/config.toml`, then run `codex mcp login solvesync`.

```toml
[mcp_servers.solvesync]
url = "https://example.com/mcp"
```

</details>

<details>
<summary>OpenCode</summary>

For OpenCode V2, use `opencode.jsonc` in the project root. In V1, place `solvesync` directly under `mcp`. Run `opencode mcp auth solvesync` to sign in.

```json
{
  "mcp": {
    "servers": {
      "solvesync": {
        "type": "remote",
        "url": "https://example.com/mcp"
      }
    }
  }
}
```

</details>

<details>
<summary>DeepSeek Harness (DSH)</summary>

Edit the active profile’s `cordis.patch.yml` (for example, `~/.dsh/profiles/web/cordis.patch.yml`). If CC Switch already created the entry, keep its ID and add `inject` and `config.oauth` in place. Remove any `Authorization` header. Start authorization manually from MCP management when the connection shows `waiting-authorization`.

```yaml
- insert:
    - id: mcp-solvesync
      name: '@deepseek-ai/dsh-mcp-client'
      inject: [credentials]
      config:
        url: https://example.com/mcp
        serverName: solvesync
        transport: streamable-http
        oauth:
          credentialKey: mcp-client/solvesync
```

</details>

<details>
<summary>Hermes Agent</summary>

Use `~/.hermes/config.yaml`. Run `hermes mcp login solvesync` and reload the tools with `/reload mcp` in an existing session.

```yaml
mcp_servers:
  solvesync:
    url: https://example.com/mcp
    auth: oauth
```

</details>

### Contest authorization and collaboration

Add the site's `/mcp` URL as a Streamable HTTP server in an MCP client that supports OAuth discovery, dynamic registration and PKCE (S256). Select OAuth and open the authorization page. Verify the callback address, paste your member token in the browser and authorize. Keep the token out of chat. The client manages access tokens (one hour) and rotating refresh tokens (30 days of inactivity).

For another contest, close previous tasks and explicitly ask the agent to call `authenticate`. Open its five-minute link and authorize the new membership. The latest binding applies to all sessions sharing that authorization. Writes stop when the contest ends or the member token is reset.

Call `verify_login` once only when the user explicitly requests a login check or confirms completion of browser authorization. It returns the contest, team and member names, current sync availability and any reason for unavailability. Skip it during routine challenge updates.

Call `start_challenge` to claim or refresh a claim and `solve_challenge` to mark a claimed challenge solved. Supply `title` and optionally `category`. Use the original claim details or the official challenge title and category when reporting a solve. Release claims on the board.

If a challenge is missing or ambiguous, SolveSync records the claim and subsequent solve without requiring a retry. The member and captain can open **Pending links** beside recent activity to link the record later. Only the captain can delete it. Importing, adding or editing challenges automatically links reliable matches. Pending records count toward results only after linking. Original timestamps are preserved and existing solves take precedence.

Live notices require an open event stream and `logging/setLevel` configured to accept warnings. Some clients only display logs. Repeat the claim after reconnecting to restore notices. Both tools check for prior solves.

### Compatibility and deployment

For clients that support custom headers but do not launch OAuth, open `/mcp/setup` on your server. Generate and save the private JSON once per client. Keep it out of chat. The device credential persists until revoked. Keep the setup tab to revoke it.

Use HTTPS outside loopback. Forward the original Host and set X-Forwarded-Proto to https at the trusted reverse proxy. Route `/.well-known/oauth-*`, `/oauth/*` and `/mcp` including its subpaths to SolveSync. Remove any manually configured bearer header before reconnecting.
