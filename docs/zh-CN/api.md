# SolveSync · 接口参考

[返回首页](../../README.zh-CN.md) · [English](../en/api.md)

## 通过接口增量导入题目

队长登录后携带会话 Cookie，向 `POST /api/challenges/import` 提交 JSON（最多 1 MiB），无需 baseVersion。

```json
{"problems":[{"category":"Web","title":"Welcome"}]}
```

也可直接提交题目数组。仅接受 `problems` 及题目中的 `category` 和 `title` 字段。若包含 `contestName`、`teamName` 等额外字段，接口返回 HTTP 400，整批拒绝导入。仅 root 和该比赛的创建者可通过管理后台修改比赛信息。题型和题名去除首尾空白后须为 1 至 100 个字符。按题型和题名精确去重，重复项（含已归档题目）跳过，缺失题目保留。新增题目来源为 manual。整批校验通过后写入，有变化时广播一次更新。返回示例为 `{"added":1,"skipped":0,"version":2}`。看板从 `GET /api/state` 读取比赛名称与队名。

## 接口

### 认证

使用 `/api/` 时，服务端根据个人令牌定位比赛。现有客户端仍可使用 `/g/{id}/api/` 及其独立 Cookie。同一会话的请求应沿用相同前缀。登录请求体仅提交个人令牌。看板提交登录或 `/api/me` 返回的 `X-Board-Session` 标记，以便在其他标签页切换身份后拒绝旧请求。登录过于频繁时返回 429。管理端签发的成员凭据按成员名称返回原始令牌，独立 MCP 地址仍为 URL。

- `POST /api/login`：请求体 `{"token":"..."}`，成功后设置 `solvesync_member` Cookie，返回 `{"user":{"name":"...","role":"..."}}`；失败返回 401 `{"error":"invalid_token"}`。
- `POST /api/logout`：清除 Cookie，返回 204。
- `GET /api/me`：返回当前成员。
- 其他 `/api/*` 需登录；未登录返回 401 `{"error":"unauthorized"}`，权限不足返回 403 `{"error":"forbidden"}`。

### 状态与变更

- `GET /api/state`：返回完整快照，响应头 `ETag: "v<version>"`；`If-None-Match` 命中时返回 304。
- 除增量导入外，题目变更请求体均须包含 `baseVersion`，与当前版本不符时返回 409 `{"error":"version_conflict","state":<快照>}`。
- `POST /api/challenges`（队长）：新建手动题，返回 201。
- `PATCH /api/challenges/{id}`（队长）：编辑手动题。
- `DELETE /api/challenges/{id}`（队长）：删除手动题。
- `POST /api/challenges/{id}/claim`、`release`：认领或取消认领。
- `POST /api/challenges/{id}/solve`：已认领成员或队长标记已解。
- `POST /api/challenges/{id}/reopen`：队长或解题人本人恢复未解。
- `POST /api/test/broadcast`（队长）：无需请求体，向所有在线 SSE 连接推送固定内容的测试已解事件（`type` 为 `solved`、`test` 为 `true`、`id` 为 0、`challengeId` 为 0、`category` 为 `测试`、`title` 为 `通知测试`、`by` 为空串），不写入事件表、不改变版本号，返回 `{"delivered":n}`。

### 请求与响应示例

创建和编辑题目时提交 `{"baseVersion":12,"category":"Web","title":"Example"}`。删除、认领、取消认领、自行标记已解和还原时提交 `{"baseVersion":12}`。普通题目变更成功后返回更新后的版本，如 `{"version":13}`。遇到版本冲突时，先根据响应中的快照核对当前状态，再决定是否重新提交。

队长可向 `POST /api/challenges/{id}/solve` 提交 `{"baseVersion":12,"solver":"Alice"}`。成员名须对应启用的成员。对已解题目指定另一名成员可更正归属，原解出时间保持不变。解出事件的 `by` 为指定解题人，还原事件的 `by` 为实际操作人。

状态快照包含 `contestName`、`teamName`、`me`、`version`、`lastEventId`、`challenges` 和 `recent`。队长还可获取 `members`，其中 `active` 表示成员是否启用。每道题包含 `id`、`category`、`title`、`source`、`status`、`claims`、`solvedBy` 和 `solvedAt`。`recent` 按事件 ID 倒序返回最近 20 条解出或还原记录。

### 事件流

浏览器通过 `GET /api/events?notify=granted` 等请求报告通知权限。队长连接收到名为 `presence` 的事件。服务端按成员合并多个连接，只要存在有效连接即显示在线。仅当所有在线连接均明确未获授权时显示通知提醒。网络异常时，离线状态可能延迟至服务端检测到断开后更新。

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

# 认领和解出（将 3 替换为快照中的实际题目 ID，并使用最新版本号）
curl -s -b /tmp/cap.jar -H 'Content-Type: application/json' \
  -d '{"baseVersion":1}' $BASE/api/challenges/3/claim
curl -s -b /tmp/cap.jar -H 'Content-Type: application/json' \
  -d '{"baseVersion":2}' $BASE/api/challenges/3/solve

# 订阅事件流（另开终端）
curl -N -b /tmp/cap.jar -H 'Last-Event-ID: 0' $BASE/api/events

# 测试广播
curl -s -b /tmp/cap.jar -X POST $BASE/api/test/broadcast
```
