# X2 console

console 是 X2 的 Web 管理界面。登录后可以浏览记忆、审核草稿、向助手提问，也可以在这里配置模型和外部 agent。只想接入客户端，直接看[首次配置](../README.md#配置模型)。

## 开发

先[启动 server](../server/README.md#本机开发)，再从仓库根目录打开另一个终端。开发环境使用 Node 26。

```sh
cd console
npm ci
npm run dev
```

打开终端显示的前端地址，用初始化时创建的账号登录。登录页使用 `default` 租户，没有租户输入框。

[开发代理](config/proxy.ts)将 `/v1` 请求转到 `http://127.0.0.1:18787`。如果页面能打开但接口无法访问，先确认 server 已启动且监听地址与代理一致。MCP 客户端直接连接 server。

## 命令

在 `console/` 下运行以下命令。

| 任务                  | 命令            |
| --------------------- | --------------- |
| 启动开发服务器        | `npm run dev`   |
| 单独检查类型          | `npm run tsc`   |
| 运行 Biome 和类型检查 | `npm run lint`  |
| 运行 Vitest           | `npm test`      |
| 构建生产版本          | `npm run build` |

构建产物在 `dist/`，构建后会自动移除 `dist/stats.json`。[Linux 单机部署](../deploy/README.md)用 nginx 提供这些静态文件。

修改页面时，从[路由](config/routes.ts)找到入口，按[开发约定](AGENTS.md#约定)实现，再对照 [UI 规范](../docs/04-ui.md)验收。
