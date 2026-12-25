# CTF 进度板

单二进制 Go 服务，内嵌前端静态资源，使用纯 Go SQLite 驱动 `modernc.org/sqlite`，无需 CGO。服务提供成员令牌登录、题目认领与解题状态、外部题目文件同步、SSE 实时事件推送。

## 比赛管理后台

首次启动后，通过本机回环地址访问 `/manage/` 并设置 root 密码。初始化仅允许来源及主机均为回环 IP 的直连请求。首次初始化完成后再开放外部访问，生产环境通过 HTTPS 提供服务。账号名称支持英文字母、数字、下划线、点号和连字符，长度为 1 至 48。密码建议使用密码管理器生成，长度至少 8 个字符，最多 256 字节。

root 管理所有账号和比赛。普通账号可创建比赛并管理本人创建的比赛。管理会话有效期为八小时。停用账号和重设密码会注销该账号的会话。管理页面通过 `POST /manage/api` 提交 JSON，要求请求头 `X-Manager: 1`。操作字段为 `action`，支持 setup、login、logout、list、add、enable、disable、password、create、detail、rotate 和 export。登录和重置链接的密码校验共用来源 IP 限流。

新建比赛时填写本地起止时间、队长和队员，保存后立即分别复制成员链接。新比赛入口为 `/g/{id}/`，下文的比赛接口路径均加上这一场比赛的路径前缀，例如 `/g/{id}/api/challenges/import`。开赛前限制比赛接口访问，结束后仍可登录查看，写入请求返回 403。原比赛继续使用原有路径、成员配置和题目文件同步机制。

管理数据位于原数据库中，新比赛数据库位于数据目录下的 `games/{id}/team.db`。备份需覆盖整个数据目录。导出配置返回创建时保存的原始 JSON 字节，独立于详情页解析。原比赛导出首次读取的成员文件。导出文件不包含新生成的成员令牌。

### 账号与赛程维护

右上角账号菜单提供改名和修改密码功能。两项操作均需验证当前密码。root 名称固定，普通账号改名后保留比赛归属。修改密码将注销全部管理会话。root 创建账号时，按需生成 24 位随机密码，可重新生成或手动修改。密码框右侧的眼睛按钮独立控制显示状态。

比赛行末菜单支持编辑、导出与删除。开赛后锁定开始时间，结束后保留查看、导出和删除。修改队长时，将原队长列入队员名单即可保留参赛资格。移除成员会撤销登录权限及认领，保留解题记录。重新加入时生成新链接。原比赛首次通过后台编辑后，成员名单由数据库维护，启动时跳过成员文件同步。配置导出仍提供初始快照。

管理接口新增操作 rename、selfPassword、edit 和 delete。删除时 confirm 字段必须与列表中的比赛名称完全一致。删除会移除目录记录及其配置快照，关闭比赛入口，保留磁盘中的看板数据库。

### 登录链接与页脚

新建比赛、添加成员或重置链接后，管理者可在详情页查看并复制有效链接。认证仍使用摘要。链接使用 AES-GCM 加密，备份时请单独保护数据目录下的 links.key。旧版本只保存摘要的链接需要重置后才能展示。

队员可留空，使用「＋ 添加队员」逐行填写。root 可在「站点设置」预览和保存页脚 HTML。两类页面共用 web/footer.js 中的固定项目地址，仓库发布前显示占位文字。自定义内容位于下一行，空白时自动收起。

## 看板使用

成员通过专属链接进入看板。每行对应一种题型，每页最多显示七种题型。题目从左侧依次排列，未解题按新增顺序倒序显示，已解题按解出时间倒序显示。两组题目分别支持横向平滑滚动，箭头提示可滚动方向。

- 成员可认领题目、取消认领、标记已解或还原本人解出的题目。多人可同时认领同一道题。
- 队长可在设置中管理题目，指定或更正解题人，以及还原已解题目。界面仅允许编辑和删除未解的手动题。接口增量导入的题目属于手动题，外部文件同步的题目由源文件维护。
- 右栏上方显示最近动态，下方显示个人战绩。个人战绩默认按解出时间倒序排列，也可按题型分组。两部分独立滚动。个人战绩复用当前快照中的题目数据，切换排序无需请求服务器。
- 解出和还原分别以绿色和橙色背景提示，题目卡片与动态同步闪动五秒。页面处于后台时，待显示的提示按题目合并，每题保留最新状态，最多保留 100 题。返回页面后显示提示。
- 系统通知依赖浏览器授权。浏览器已阻止通知时，可在站点权限中重新允许通知。队长在成员列表中可分别查看在线状态和通知提醒。

## 架构与数据流

原比赛位于根路径，新比赛使用独立的数据库和事件流。`main.go` 负责启动服务，`static.go` 提供内嵌网页，`team.go` 同步成员，`auth.go` 校验身份。`import.go` 处理接口增量导入，`problems.go` 处理外部文件同步。两种导入方式对缺失题目的处理不同，详见下文。

SQLite 使用 WAL 模式。`db.go` 管理以下数据表。

| 表 | 用途 |
| --- | --- |
| `users` | 保存成员身份、角色、启用状态和令牌摘要 |
| `challenges` | 保存题型、题名、来源、归档状态、解题人及解出时间 |
| `claims` | 关联题目与认领成员 |
| `events` | 按事件 ID 记录变更，供动态展示与断线补发使用 |
| `meta` | 保存版本、会话签名密钥及比赛和队伍名称等元数据 |

`api.go` 在写事务中校验版本并更新比赛数据。事务提交后通过 `sse.go` 广播事件。浏览器通过事件获知变更，再从状态接口获取快照。版本号用于并发写入校验，事件 ID 用于断线续传，两者用途不同。

## 构建

管理后台源码位于 `admin/`。修改源码后依次运行 `npm ci --prefix admin` 和 `npm --prefix admin run build`，将编译结果写入 `web/admin/`，再构建 Go 服务。比赛看板单独加载原生静态资源。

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

轮换后旧令牌无法再次登录，新链接追加到 `links.txt` 并输出到标准输出。请限制链接文件和日志的访问权限。当前版本的签名会话有效期为 30 天，签名绑定成员 ID 和过期时间。轮换令牌后旧会话在下一次请求时失效。管理后台重置时还会关闭该成员当前的 SSE 连接。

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

## 验证、部署与迁移

1. 在项目根目录运行 `go test ./...` 和 `node --check web/app.js`，检查后端行为与前端语法。下方写入示例适用于独立测试库。
2. 按构建章节生成二进制文件。前端资源随程序编译，修改网页后也需重新构建并重启服务。反向代理应允许 SSE 持续传输并关闭事件流缓冲。
3. 迁移同版本实例时，先停止源服务，再完整复制数据目录、服务配置、成员文件和外部题目文件。完整复制可保留 WAL 中的事务、成员身份、历史事件和签名密钥。限制备份访问权限。
4. 在目标环境核对路径和公开地址，尤其注意启动时的成员同步和外部题目归档规则。使用副本启动，检查 `/healthz`、登录、比赛名称、题目数量及最近动态。核验完成前保留原目录和原程序，以便回退。
5. 题目 JSON 仅用于导入题目，无法恢复认领、解题记录和会话。当前版本尚无跨版本配置转换工具。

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
