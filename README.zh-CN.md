# SolveSync

[![CI](https://github.com/y1chu666/solvesync/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/y1chu666/solvesync/actions/workflows/ci.yml) [![Release](https://img.shields.io/github/v/release/y1chu666/solvesync?include_prereleases)](https://github.com/y1chu666/solvesync/releases) [![Downloads](https://img.shields.io/github/downloads/y1chu666/solvesync/total?include_prereleases)](https://github.com/y1chu666/solvesync/releases)

[English](README.md) · 简体中文

**Solve together. Stay in sync.**

SolveSync 是一个自托管的团队竞赛协作平台。赛前安排比赛和分发成员令牌，赛中同步认领、解出和还原记录，赛后查看个人战绩与比赛动态。适合 CTF、算法竞赛及其他按题目分工的团队比赛。

[GitHub · y1chu666/solvesync](https://github.com/y1chu666/solvesync) · [部署指南](docs/zh-CN/deployment.md) · [使用指南](docs/zh-CN/usage.md) · [接口参考](docs/zh-CN/api.md)

## 项目展示

### 比赛看板

按题型查看队友的分工与解题进度，在右侧查看解出、还原动态和个人战绩。

![比赛看板](docs/zh-CN/images/board.webp)

### 比赛管理

按队名或比赛名称查找进行中、即将开始和已结束的比赛。

![比赛管理](docs/zh-CN/images/manager.webp)

### 题目管理

队长可以指定解题人，也可以将误标为已解出的题目还原。

![题目管理](docs/zh-CN/images/challenges.webp)

## 快速开始

从 [Releases](https://github.com/y1chu666/solvesync/releases) 下载匹配系统和处理器架构的压缩包，macOS 请选择 `darwin`。根据 `checksums.txt` 核对 SHA-256 后解压，运行 `./solvesync`（Windows PowerShell 使用 `.\solvesync.exe`），访问[比赛管理后台](http://127.0.0.1:18080/manage/)。

### 从源码构建

使用满足 [go.mod](go.mod) 版本要求的 Go 工具链，在项目根目录运行以下命令。仓库已包含编译后的管理页面。

```sh
go build -o solvesync .
./solvesync
```

以上示例适用于首次安装。已有配置时，请使用原配置文件启动。

1. 在服务所在机器打开 [比赛管理](http://127.0.0.1:18080/manage/)，设置 root 密码。
2. 选择「新建比赛」，填写赛程、队名和队长。队员可以稍后加入。
3. 在比赛详情中复制个人令牌并分别私下发送。成员在站点首页 `/` 输入令牌登录。回环地址仅供本机体验，团队使用前请先配置可访问的 HTTPS 地址。
4. 开赛后，队长可在看板添加题目，也可通过[增量导入接口](docs/zh-CN/api.md)同步题目。重复上传会保留已有进度。

## 设计与开发

管理后台和比赛看板分别加载资源。看板使用原生 JavaScript 和 SSE，服务端使用 Go 和 SQLite，部署时只需分发一个可执行文件并保管运行数据。

- [系统架构](docs/zh-CN/architecture.md)介绍存储、身份和事件同步。
- [开发与构建](docs/zh-CN/development.md)说明如何修改前端并重新构建服务。
- [部署与迁移](docs/zh-CN/deployment.md)介绍配置、成员管理和备份。

WP 上传、附件归档及不同竞赛平台的自动同步适配仍在规划中。

## 远程 MCP

### 单场比赛专属链接

在比赛看板的「设置 → MCP 接入」中复制个人地址或 JSON。支持 Streamable HTTP 的客户端可以直接使用该地址，无需 OAuth。链接允许重复连接，仅供本人使用。切换比赛时请更换地址。

```json
{
  "type": "http",
  "url": "https://example.com/mcp/s/<个人凭据>"
}
```

比赛管理者可在比赛详情中选择「显示 MCP 地址」，统一查看全体成员的链接。重置某位成员的 MCP 地址需要管理密码，旧地址立即失效，网页登录和 OAuth 授权保持不变。完整地址包含访问凭据，请勿公开、发送给 Agent 或写入访问日志。反向代理应对 `/mcp/s/` 路径关闭日志或隐藏凭据。

赛前仅提供 `verify_login`。赛中增加 `start_challenge` 和 `solve_challenge`。比赛结束、成员移除、比赛删除或地址重置后，旧地址返回空工具列表。客户端如仍缓存旧工具，请重新连接。

### OAuth 长期接入

> **重要：使用下方配置时，MCP 客户端必须支持并启用 OAuth。** 否则客户端无法完成授权，Agent 也无法使用 SolveSync 工具。
>
> 不支持 OAuth 的客户端请参阅[兼容配置与部署](#兼容配置与部署)。

展开对应客户端的配置示例，将 `https://example.com` 替换为部署地址。本地测试可使用 `http://127.0.0.1:18194`。已有配置时仅合并 SolveSync 条目。

<details>
<summary>Claude Code</summary>

在项目根目录的 `.mcp.json` 中配置。进入 Claude Code 后输入 `/mcp`，选择 `solvesync` 并发起授权。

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

在 `~/.codex/config.toml` 中添加以下配置，运行 `codex mcp login solvesync` 发起授权。

```toml
[mcp_servers.solvesync]
url = "https://example.com/mcp"
```

</details>

<details>
<summary>OpenCode</summary>

在项目根目录的 `opencode.jsonc` 中配置。以下示例适用于 OpenCode V2。V1 将 `solvesync` 直接放在 `mcp` 下。运行 `opencode mcp auth solvesync` 发起授权。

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

编辑当前配置的 `cordis.patch.yml`（例如 `~/.dsh/profiles/web/cordis.patch.yml`）。若 CC Switch 已创建条目，保留原 ID，在原条目中补充 `inject` 和 `config.oauth`，移除手动设置的 `Authorization` 请求头。出现 `waiting-authorization` 时，在 MCP 管理界面手动发起授权。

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

在 `~/.hermes/config.yaml` 中配置，运行 `hermes mcp login solvesync` 发起授权。已打开的会话可使用 `/reload mcp` 重新加载工具。

```yaml
mcp_servers:
  solvesync:
    url: https://example.com/mcp
    auth: oauth
```

</details>

### 比赛认证与协作

在支持 OAuth 服务发现、动态客户端注册和 PKCE（S256）的 MCP 客户端中添加本站的 `/mcp` 地址，选择 Streamable HTTP 和 OAuth。首次连接时打开浏览器授权页，核对回调地址，粘贴个人登录令牌并授权。请勿将成员令牌发送给 Agent。客户端负责保存和刷新凭据。访问令牌有效期为一小时，刷新令牌每次使用后轮换，连续三十天未使用后失效。

换比赛时先结束上一场的任务，再明确要求 Agent 调用 `authenticate`。在五分钟内打开返回的地址，使用新比赛成员令牌授权。共用该授权的会话将同步切换。比赛结束或成员令牌重置后，原绑定无法继续写入。

仅在用户明确要求验证登录或确认已完成浏览器比赛认证后调用一次 `verify_login`，核对比赛名称、队名、成员名及当前能否同步。无法同步时会显示原因。日常认领与标记解出时无需调用。

`start_challenge` 可重复认领，`solve_challenge` 标记已认领的题目。参数为题名 `title` 和可选题型 `category`。解出时可使用最初认领的信息或正式题名与题型。退出认领在看板操作。

如果题目尚未导入或匹配存在歧义，认领及后续解出会返回「已记录」，无需重试。本人和队长可在最近动态旁查看待关联记录，稍后手动关联，队长还可删除记录。导入、新增或修改题目时，系统自动关联匹配明确的记录。关联前不计入战绩，关联后保留原始时间，已存在的解题人保持不变。

实时提醒要求客户端保持事件流并调用 `logging/setLevel` 接收 warning 级别消息。客户端可能仅显示日志。断线后重新认领可恢复提醒。两个工具均会检查题目是否已经解出。

### 兼容配置与部署

如果客户端支持请求头但未自动启动 OAuth，请打开本站的 `/mcp/setup`，生成并保存专属 JSON 配置。每个客户端仅需配置一次。设备凭据持续有效，生成页面提供撤销按钮，请保留页面并妥善保管配置。

本地回环地址可使用 HTTP，远程部署请使用 HTTPS。可信反向代理应保留原始 Host，设置 X-Forwarded-Proto 为 https，并转发 `/.well-known/oauth-*`、`/oauth/*`、`/mcp` 及其子路径。使用过旧版配置的客户端需移除手动设置的 Bearer 请求头并重新连接。
