# SolveSync · 开发与构建

[返回首页](../README.md)

## 构建

管理后台源码位于 `admin/`。修改源码后依次运行 `npm ci --prefix admin` 和 `npm --prefix admin run build`，将编译结果写入 `web/admin/`，再构建 Go 服务。比赛看板单独加载原生静态资源。

```sh
CGO_ENABLED=0 go build -o solvesync .
```

交叉编译示例：

```sh
CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -o solvesync-linux-amd64 .
```
