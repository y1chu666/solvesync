# CTF 进度板

单二进制 Go 服务，内嵌前端静态资源，使用纯 Go SQLite 驱动 `modernc.org/sqlite`，无需 CGO。服务提供成员令牌登录、题目认领与解题状态、外部题目文件同步、SSE 实时事件推送。

## 构建

```sh
CGO_ENABLED=0 go build -o ctf-notify .
```

交叉编译示例：

```sh
CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -o ctf-notify-linux-amd64 .
```

## 配置

启动参数 `-config <路径>` 指定配置文件，默认 `config.json`；文件不存在时使用全部默认值。相对路径以配置文件所在目录为基准解析。

| 字段 | 默认值 | 说明 |
| --- | --- | --- |
| `listen` | `127.0.0.1:18080` | 监听地址 |
| `data_dir` | `data` | 数据目录，不存在时自动创建（权限 0700），SQLite 库为 `team.db` |
| `public_url` | `http://127.0.0.1:18080` | 对外访问地址，用于拼接成员专属链接 |
| `problems_file` | `problems.json` | 外部题目文件 |
| `team_file` | `team.json` | 成员配置 |

示例见 `config.example.json`。

## 成员与令牌

`team.json` 格式（示例见 `team.example.json`）：

```json
{
  "members": [
    {"name": "张三", "role": "captain"},
    {"name": "李四", "role": "member"}
  ]
}
```

启动时按姓名同步数据库：已有成员更新角色并启用，保留原令牌；新成员生成 32 字节随机令牌，库内仅保存 SHA-256 哈希；配置中缺失的成员置为停用，数据保留。新令牌的专属链接 `public_url + "/#t=" + 令牌` 写入 `<data_dir>/links.txt`（权限 0600）并输出到标准输出。`team.json` 不存在时仅输出告警。

轮换令牌：

```sh
./ctf-notify -config config.json -rotate-token 李四
```

轮换后旧令牌立即失效，新链接追加到 `links.txt` 并输出到标准输出。

## 通过接口增量导入题目

队长登录后携带会话 Cookie，向 `POST /api/challenges/import` 提交 JSON（最多 1 MiB），无需 baseVersion。

```json
{"contestName":"Example CTF","teamName":"Example Team","problems":[{"category":"Web","title":"Welcome"}]}
```

支持直接提交旧版题目数组。名称省略时保留原值，使用空数组可仅更新名称。各名称、题型和题名去除首尾空白后须为 1 至 100 个字符。按题型和题名精确去重，重复项（含已归档题目）跳过，缺失题目保留。新增题目来源为 manual。整批校验通过后写入，有变化时广播一次更新。返回示例为 `{"added":1,"skipped":0,"version":2}`。看板从 `GET /api/state` 读取比赛名称与队名。

## 外部题目导入

`problems.json` 格式（示例见 `problems.example.json`）：

```json
[
  {"category": "Web", "title": "Ez SQLi"},
  {"category": "Reverse", "title": "Simple Crackme"}
]
```

题目以 `category + title` 为身份键。服务启动时导入一次，此后每 2 秒检查文件修改时间，变化后重新导入：已有题目取消归档并保留解题状态，新题目新增为 `source=import`，文件里已移除的导入题目置为归档。文件解析失败或字段非法时输出告警并保持原数据不变。

## 运行

```sh
cp config.example.json config.json
cp team.example.json team.json
cp problems.example.json problems.json
./ctf-notify -config config.json
```

## 接口

### 认证

- `POST /api/login`：请求体 `{"token":"..."}`，成功后设置 `ctfn_session` Cookie，返回 `{"user":{"name":"...","role":"..."}}`；失败返回 401 `{"error":"invalid_token"}`。
- `POST /api/logout`：清除 Cookie，返回 204。
- `GET /api/me`：返回当前成员。
- 其他 `/api/*` 需登录；未登录返回 401 `{"error":"unauthorized"}`，权限不足返回 403 `{"error":"forbidden"}`。

### 状态与变更

- `GET /api/state`：返回完整快照，响应头 `ETag: "v<version>"`；`If-None-Match` 命中时返回 304。
- 变更接口的请求体均须包含 `baseVersion`，与当前版本不符时返回 409 `{"error":"version_conflict","state":<快照>}`。
- `POST /api/challenges`（队长）：新建手动题，返回 201。
- `PATCH /api/challenges/{id}`（队长）：编辑手动题。
- `DELETE /api/challenges/{id}`（队长）：删除手动题。
- `POST /api/challenges/{id}/claim`、`release`：认领或取消认领。
- `POST /api/challenges/{id}/solve`：已认领成员或队长标记已解。
- `POST /api/challenges/{id}/reopen`：队长或解题人本人恢复未解。
- `POST /api/test/broadcast`（队长）：无需请求体，向所有在线 SSE 连接推送固定内容的测试已解事件（`type` 为 `solved`、`test` 为 `true`、`id` 为 0、`challengeId` 为 0、`category` 为 `测试`、`title` 为 `通知测试`、`by` 为空串），不写入事件表、不改变版本号，返回 `{"delivered":n}`。

### 事件流

`GET /api/events` 为 SSE 接口，Cookie 鉴权。请求头带 `Last-Event-ID` 时先补发更大 id 的历史事件，再进入实时推送；每 25 秒发送一次心跳。普通事件带 `id:` 行，测试推送事件不带 `id:` 行且 `data` 中 `id` 为 0、`test` 为 `true`。事件格式：

```
id: 13
data: {"id":13,"type":"solved","challengeId":3,"category":"Web","title":"Ez SQLi","by":"李四","at":1735000000}
```

### 其他

- `GET /healthz`：返回 `ok`。
- 其他路径返回内嵌的 `web/` 静态资源，未知路径回退到 `index.html`。

## curl 验证示例

```sh
BASE=http://127.0.0.1:18080

# 登录并保存 Cookie
curl -i -c /tmp/cap.jar -H 'Content-Type: application/json' \
  -d '{"token":"<队长令牌>"}' $BASE/api/login

# 查看状态与 ETag
curl -s -b /tmp/cap.jar -D - $BASE/api/state

# 新建手动题（version 取自上一步）
curl -s -b /tmp/cap.jar -H 'Content-Type: application/json' \
  -d '{"baseVersion":0,"category":"Web","title":"Ez SQLi"}' $BASE/api/challenges

# 认领、解出、重开
curl -s -b /tmp/mem.jar -H 'Content-Type: application/json' \
  -d '{"baseVersion":1}' $BASE/api/challenges/3/claim
curl -s -b /tmp/mem.jar -H 'Content-Type: application/json' \
  -d '{"baseVersion":2}' $BASE/api/challenges/3/solve

# 订阅事件流（另开终端）
curl -N -b /tmp/mem.jar -H 'Last-Event-ID: 0' $BASE/api/events

# 测试广播
curl -s -b /tmp/cap.jar -X POST $BASE/api/test/broadcast
```
