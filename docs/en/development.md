# SolveSync · Development

[Home](../../README.md) · [简体中文](../zh-CN/development.md)

The management frontend lives in frontend/admin/. Install locked dependencies with `npm ci --prefix frontend/admin`, then run `npm --prefix frontend/admin run build`. Commit the generated web/admin/ assets. The board loads separate vanilla JavaScript.

Edit web/locales/ JSON files together. Keep numbered placeholders intact and register new language names in web/shared/i18n.js. Use text nodes for user values. Run these checks before rebuilding.

```sh
node scripts/check-locales.mjs
node --check web/board/app.js
go test ./...
CGO_ENABLED=0 go build -o solvesync .
```

For Linux on AMD64 use `CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -o solvesync-linux-amd64 .`.

Use English camelCase segments separated by dots, such as `team.nameNotSet`. The manager derives valid keys from `web/locales/en.json` at compile time.
