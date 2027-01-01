# SolveSync · 开发与构建

[返回首页](../../README.zh-CN.md) · [English](../en/development.md)

## 构建

管理后台源码位于 `frontend/admin/`。修改源码后依次运行 `npm ci --prefix frontend/admin` 和 `npm --prefix frontend/admin run build`，将编译结果写入 `web/admin/`，再构建 Go 服务。比赛看板单独加载原生静态资源。

```sh
CGO_ENABLED=0 go build -o solvesync .
```

交叉编译示例：

```sh
CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -o solvesync-linux-amd64 .
```

## 界面翻译

同步维护 web/locales/ 下的语言文件，保留编号占位符。新增语言时在 web/shared/i18n.js 注册名称。运行 `node scripts/check-locales.mjs` 检查语言匹配、翻译键与占位符。

翻译键使用英文，以点分隔模块与语义，各段采用小驼峰命名，例如 `team.nameNotSet`。管理后台在编译时从 `web/locales/en.json` 推导可用键名。

## 数据库迁移

在 `internal/migration` 中按 `portal` 或 `game` 追加迁移步骤。嵌入 SQL 和用于数据转换的 Go 源文件，并将二者纳入校验。已发布的迁移文件保持不变。结构变更与迁移记录在同一事务中提交，业务请求处理函数只使用已建立的结构。使用隔离数据库覆盖空库初始化、历史数据、跨版本升级、中断重试及高版本拒绝。CI 在打包前执行这些检查。
