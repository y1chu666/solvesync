# SolveSync · Deployment and migration

[Home](../../README.md) · [简体中文](../zh-CN/deployment.md)

## Configuration

Use `-config config.json` to specify the configuration file. The default is config.json. A missing file selects defaults. Relative paths resolve from its directory. See configs/config.example.json.

| Field | Default | Purpose |
| --- | --- | --- |
| listen | 127.0.0.1:18080 | Bind address |
| data_dir | data | Created with mode 0700, contains team.db |
| public_url | http://127.0.0.1:18080 | Public base for personal links |
| problems_file | problems.json | External challenge list |
| team_file | team.json | Original roster |

## Original board

Example team.json (see configs/team.example.json)

```json
{"members":[{"name":"Alice","role":"captain"},{"name":"Bob","role":"member"}]}
```

At startup, matching names retain tokens and receive updated roles and active status. Missing members are disabled with history retained. Missing files produce a warning. New members get 32 random bytes. The original roster stores SHA-256 digests. Links append /#t= and the token to public_url. Protect stdout and data_dir/links.txt (0600).

Run `./solvesync -config config.json -rotate-token Bob` to replace a token. The new link is printed and appended to links.txt. Signed sessions bind the member ID and expiration and last 30 days. Rotation invalidates old sessions on their next request. Manager resets also close existing event streams.

Example problems.json (see configs/problems.example.json)

```json
[{"category":"Web","title":"Welcome"}]
```

Imports run at startup and after changes detected every two seconds. Category and title identify a challenge. Matching rows are restored with progress intact. New rows use source=import. Missing imported rows are archived. Invalid input logs a warning and preserves existing data.

For a fresh installation with sample files, run the following after [building](development.md).

```sh
cp configs/config.example.json config.json
cp configs/team.example.json team.json
cp configs/problems.example.json problems.json
./solvesync -config config.json
```

## Operations

Finish root setup locally before exposing the service. Use HTTPS and disable proxy buffering for SSE. Management records live in the original database. New boards use games/{id}/team.db inside the data directory.

To migrate between identical versions, stop the source service and copy the entire data directory including WAL files and signing material, configuration, roster and challenge files. Restrict backup access. Verify paths and public URL before startup to avoid unintended roster or archive changes. Start the copy and verify /healthz, login, contest names, counts and activity. Retain the original until verified. Challenge JSON alone cannot restore claims, solves or sessions. There is no automatic cross-version configuration conversion.
