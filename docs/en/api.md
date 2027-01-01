# SolveSync · API reference

[Home](../../README.md) · [简体中文](../zh-CN/api.md)

Use `/api/` for automatic contest selection by token. Existing clients can keep `/g/{id}/api/` with its own cookie. Use the same prefix throughout a session.

## Incremental import

With a captain session cookie, POST up to 1 MiB of JSON to /api/challenges/import. No baseVersion is required.

```json
{"problems":[{"category":"Web","title":"Welcome"}]}
```

A bare array also works. Only `problems` and the challenge fields `category` and `title` are accepted. Any additional field, including `contestName` or `teamName`, causes HTTP 400 for the entire batch. Only root and the contest owner can edit contest details in the management portal. Trimmed titles and categories must contain 1–100 characters. Exact category/title duplicates including archived challenges are skipped. Missing challenges remain. New challenges use source=manual. The batch is validated before writing. Changes trigger one broadcast. Example response `{"added":1,"skipped":0,"version":2}`.

## Sessions and state

Send only the personal token in the login request body. The board sends the `X-Board-Session` marker returned by login or `/api/me` to reject stale requests after another tab changes identity. Excessive login attempts return 429. Management actions that issue member credentials return raw tokens keyed by member name. The independent MCP links remain URLs.

- POST /api/login with `{"token":"..."}` sets solvesync_member and returns `{"user":{"name":"...","role":"..."}}`. Invalid tokens return 401 invalid_token.
- POST /api/logout clears the cookie and returns 204. GET /api/me returns the current member. Protected endpoints return 401 unauthorized or 403 forbidden.
- GET /api/state returns an ETag of the form `"v12"`. A matching If-None-Match returns 304. The snapshot contains contestName, teamName, me, version, lastEventId, challenges and recent (latest 20 solves and reopens, newest first). Captains also see members and active flags. Challenges contain id, category, title, source, status, claims, solvedBy and solvedAt.

## Changes

Except for incremental import, send the current baseVersion. A stale write returns 409 version_conflict and the latest state. Review it before retrying. Successful updates return the new version.

- Captains POST /api/challenges (201) or PATCH /api/challenges/{id} with `{"baseVersion":12,"category":"Web","title":"Example"}`. DELETE the latter with `{"baseVersion":12}`.
- POST /api/challenges/{id}/claim or /release with the version to join or leave. Claimants and captains can POST to the solve suffix. Captains and the solver can use reopen.
- A captain may send `{"baseVersion":12,"solver":"Alice"}` to solve for an active member or correct attribution while retaining the original timestamp. The solve event names the solver and the reopen event names the operator.
- POST /api/test/broadcast as captain without a body returns a delivered count. Every active connection receives a synthetic solved event with test=true, zero IDs and empty actor. It changes neither history nor version.

## Events and management

GET /api/events?notify=granted opens a cookie-authenticated SSE stream. Last-Event-ID replays newer events before live delivery. Heartbeats occur every 25 seconds. Tests omit the SSE id line. Captains receive presence events. A member is online while any connection remains active. Warnings appear only when all active connections explicitly lack permission. Disconnect detection can lag.

```text
id: 13
data: {"id":13,"type":"solved","challengeId":3,"category":"Web","title":"Welcome","by":"Alice","at":1735000000}
```

POST /manage/api accepts JSON with the X-Manager header set to 1. Supported action values include setup, login, logout, list, add, enable, disable, password, rename, selfPassword, create, detail, edit, delete, rotate, export and footer. Deletion requires confirm to match the title. Login and link reset share IP-based throttling. GET /healthz returns ok. Unknown static paths fall back to index.html.

## Examples for an isolated test database

Replace the token, challenge ID and version after each change.

```sh
BASE=http://127.0.0.1:18080

curl -i -c /tmp/cap.jar -H 'Content-Type: application/json' \
  -d '{"token":"<captain-token>"}' $BASE/api/login

curl -s -b /tmp/cap.jar -D - $BASE/api/state

curl -s -b /tmp/cap.jar -H 'Content-Type: application/json' \
  -d '{"baseVersion":0,"category":"Web","title":"Ez SQLi"}' $BASE/api/challenges

curl -s -b /tmp/cap.jar -H 'Content-Type: application/json' \
  -d '{"baseVersion":1}' $BASE/api/challenges/3/claim
curl -s -b /tmp/cap.jar -H 'Content-Type: application/json' \
  -d '{"baseVersion":2}' $BASE/api/challenges/3/solve

curl -N -b /tmp/cap.jar -H 'Last-Event-ID: 0' $BASE/api/events

curl -s -b /tmp/cap.jar -X POST $BASE/api/test/broadcast
```
