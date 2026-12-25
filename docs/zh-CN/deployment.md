# SolveSync · 部署与迁移

[返回首页](../../README.zh-CN.md) · [English](../en/deployment.md)

## 配置

启动参数 `-config <路径>` 指定配置文件，默认 `config.json`；文件不存在时使用全部默认值。相对路径以配置文件所在目录为基准解析。

| 字段 | 默认值 | 说明 |
| --- | --- | --- |
| `listen` | `127.0.0.1:18080` | 监听地址 |
| `data_dir` | `data` | 数据目录，不存在时自动创建（权限 0700），SQLite 库为 `team.db` |
| `public_url` | `http://127.0.0.1:18080` | 对外访问地址，用于拼接成员专属链接 |
| `problems_file` | `problems.json` | 外部题目文件 |
| `team_file` | `team.json` | 成员配置 |

示例见 `configs/config.example.json`。

## 成员与令牌

`team.json` 格式（示例见 `configs/team.example.json`）：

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
./solvesync -config config.json -rotate-token 李四
```

轮换后旧令牌无法再次登录，新链接追加到 `links.txt` 并输出到标准输出。请限制链接文件和日志的访问权限。当前版本的签名会话有效期为 30 天，签名绑定成员 ID 和过期时间。轮换令牌后旧会话在下一次请求时失效。管理后台重置时还会关闭该成员当前的 SSE 连接。

## 外部题目导入

`problems.json` 格式（示例见 `configs/problems.example.json`）：

```json
[
  {"category": "Web", "title": "Ez SQLi"},
  {"category": "Reverse", "title": "Simple Crackme"}
]
```

题目以 `category + title` 为身份键。服务启动时导入一次，此后每 2 秒检查文件修改时间，变化后重新导入：已有题目取消归档并保留解题状态，新题目新增为 `source=import`，文件里已移除的导入题目置为归档。文件解析失败或字段非法时输出告警并保持原数据不变。

## 运行

```sh
cp configs/config.example.json config.json
cp configs/team.example.json team.json
cp configs/problems.example.json problems.json
./solvesync -config config.json
```

## 验证、部署与迁移

1. 在项目根目录运行 `go test ./...` 和 `node --check web/board/app.js`，检查后端行为与前端语法。下方写入示例适用于独立测试库。
2. 按[构建指南](development.md)生成二进制文件。前端资源随程序编译，修改网页后也需重新构建并重启服务。反向代理应允许 SSE 持续传输并关闭事件流缓冲。
3. 迁移同版本实例时，先停止源服务，再完整复制数据目录、服务配置、成员文件和外部题目文件。完整复制可保留 WAL 中的事务、成员身份、历史事件和签名密钥。限制备份访问权限。
4. 在目标环境核对路径和公开地址，尤其注意启动时的成员同步和外部题目归档规则。使用副本启动，检查 `/healthz`、登录、比赛名称、题目数量及最近动态。核验完成前保留原目录和原程序，以便回退。
5. 题目 JSON 仅用于导入题目，无法恢复认领、解题记录和会话。当前版本尚无跨版本配置转换工具。
