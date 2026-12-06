# X2 console

X2 的 Web console 用于浏览记忆、审核草稿、管理配置和对话。本文列出开发与构建命令，页面规范见 [console UI 规范](../docs/04-ui.md)。

## 开发

本机启动步骤见[根 README 的本机试用](../README.md#本机试用)。开发代理（`config/proxy.ts`）把 `/v1` 转发到 `http://127.0.0.1:18787`。登录页目前不显示租户输入，登录 `default` 租户。

代码位置见[开发约定](AGENTS.md#约定)，页面入口见[路由](config/routes.ts)。

## 命令

| 命令            | 用途                                                   |
| --------------- | ------------------------------------------------------ |
| `npm run dev`   | 开发服务器                                             |
| `npm run build` | 生产构建，输出到 `dist/`，构建后删除 `dist/stats.json` |
| `npm run tsc`   | 类型检查                                               |
| `npm run lint`  | Biome 检查加类型检查                                   |
| `npm test`      | Vitest 测试                                            |

生产环境由 nginx 提供 `dist/` 静态文件，见 [deploy/README.md](../deploy/README.md)。
