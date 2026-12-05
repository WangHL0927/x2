# X2 console

X2 的 Web console：浏览和检索记忆、查看来源、审核草稿，管理项目和 agent，并与内置记忆助手对话。技术栈与开发规范见 [docs/04-ui.md](../docs/04-ui.md)。

## 开发

需要 Node 26。先按 [server/README.md](../server/README.md) 在本机以 `PORT=18787 COOKIE_SECURE=false npm start` 启动 server，开发代理（`config/proxy.ts`）把 `/v1` 转发到 `http://127.0.0.1:18787`。

```sh
npm ci
npm run dev
```

用 `npm run user:create` 创建的用户名和密码登录。登录页目前不显示租户输入，登录 `default` 租户。

## 命令

| 命令            | 用途                                                   |
| --------------- | ------------------------------------------------------ |
| `npm run dev`   | 开发服务器                                             |
| `npm run build` | 生产构建，输出到 `dist/`，构建后删除 `dist/stats.json` |
| `npm run tsc`   | 类型检查                                               |
| `npm run lint`  | Biome 检查加类型检查                                   |
| `npm test`      | Vitest 测试                                            |

生产环境由 nginx 提供 `dist/` 静态文件，见 [deploy/README.md](../deploy/README.md)。
