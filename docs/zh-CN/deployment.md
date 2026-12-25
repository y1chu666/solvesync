# SolveSync · 部署与迁移

[返回首页](../../README.zh-CN.md) · [English](../en/deployment.md)

## 配置

将 `configs/config.example.json` 复制为 `configs/config.json`，运行 `./solvesync`。默认配置缺失时兼容根目录已有的 config.json，也可用 `-config` 指定文件。配置项包括监听地址 `listen`、公开地址 `public_url` 和数据目录 `data_dir`。相对路径以配置文件所在目录为基准，示例使用 `../data`。

对外开放前在本机访问 `/manage/` 完成 root 初始化。建议启用 HTTPS 并关闭 SSE 代理缓冲。参加同一赛事的各队分别创建比赛。成员维护和链接重置由管理后台处理。队长可在看板添加题目或通过[增量导入接口](api.md)上传题目。

## 迁移

停止服务后备份服务配置和完整数据目录，包括 SQLite WAL 文件、签名密钥和 games/{id}/team.db。限制备份访问权限。移动配置后应确保数据目录仍指向原位置。已有比赛保留原入口，升级后仅使用已经入库的成员和题目。核对 /healthz、登录、成员、题目和最近动态后再处理旧备份。
