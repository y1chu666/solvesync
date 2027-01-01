# SolveSync · 系统架构

[返回首页](../../README.zh-CN.md) · [English](../en/architecture.md)

## 架构与数据流

所有比赛共用根路径入口，新比赛使用独立的数据库和事件流。`cmd/solvesync/main.go` 通过 internal/server 启动服务，根目录入口兼容原构建命令。internal/config 加载配置，web/embed.go 嵌入静态资源。以下文件均位于 internal/server 目录中。`static.go` 提供内嵌网页，`portal.go` 管理比赛，`members.go` 校验身份。`import.go` 处理接口增量导入，详见[接口参考](api.md)。

SQLite 使用 WAL 模式。`db.go` 管理以下数据表。

| 表 | 用途 |
| --- | --- |
| `users` | 保存成员身份、角色、启用状态和令牌摘要 |
| `challenges` | 保存题型、题名、来源、归档状态、解题人及解出时间 |
| `claims` | 关联题目与认领成员 |
| `events` | 按事件 ID 记录变更，供动态展示与断线补发使用 |
| `meta` | 保存版本、比赛和队伍名称等元数据 |

`api.go` 在写事务中校验版本并更新比赛数据。事务提交后通过 `sse.go` 广播事件。浏览器通过事件获知变更，再从状态接口获取快照。版本号用于并发写入校验，事件 ID 用于断线续传，两者用途不同。

根数据库中的 `member_tokens` 按令牌摘要定位比赛，`member_sessions` 保存可撤销的成员会话。目标比赛数据库负责核对成员状态、摘要及角色。服务端持续检查事件流的会话有效期。历史比赛与管理库共用同一文件，因此 `schema_migrations` 分别记录两类迁移历史。
