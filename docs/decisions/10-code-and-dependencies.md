# 代码组织与依赖

## 决定

- 后端按业务能力分目录，目录内部平铺。模块依赖由底层到上层为 `shared`、`ai`、`access`、`catalog` 与 `tasks`、`memory`、`intake` 与 `agent`、`upkeep`、`observe`、服务入口、脚本。导入只能指向下层，跨目录通过对方的 `index.ts`，同层模块不互相导入。命令行入口在 `server/scripts/`，路由由负责的模块注册。
- 依赖约束适用于 TypeScript 导入。多个模块共用的表状态判断放在 `shared/sql.ts`。`npm run lint` 通过仓库内的检查脚本执行导入约束。console 按页面组织，API 类型按业务模块拆分。
- Chat Completions 和 embeddings 使用 OpenAI SDK 请求兼容端点。共享的客户端关闭 SDK 重试、拒绝重定向，保留超时和中止信号。HTTP 错误按状态码映射并读取 `Retry-After`，由业务 worker 控制退避、租约及重试。模型响应按各调用的业务约束验证。
- MCP 使用官方 TypeScript SDK v2。Fastify 每次请求用当前鉴权上下文建立底层 `Server` 和 handler，再写回标准 Web `Response`。工具使用 X2 的输入校验和错误格式。协议和客户端兼容边界见[客户端与 MCP](05-clients-and-mcp.md)。

## 考虑过的方案

- **完整领域分层，或按 routes、services、repositories 等技术职责分层**：前者会为直接以 SQL 表达的规则增加转发层，后者让一个业务修改散在多个目录。只打断已有循环依赖也无法约束新代码。
- **继续手写模型请求，或开启 SDK 重试**：前者要自行维护流式输出、工具调用等协议细节，后者会和 worker 的重试节奏叠加。
- **继续用 MCP SDK v1 或兼容旧协议**：协议能力较少。旧协议响应可能改为 SSE，保留旧 JSON 行为则需要再维护一条接入路径。
- **使用额外的 Node 或 Fastify MCP 适配层、跨请求复用 handler 或改用高层工具注册**：分别会引入额外依赖或应用实例、增加鉴权上下文传递、改变参数校验和错误格式。

## 已知代价

- SDK 需要随依赖升级做回归。兼容服务商的非标准用量字段仍需单独处理。Fastify 升级时要验证 Web `Response` 的转发行为。
- 导入边界无法约束 SQL 表之间的耦合，共用的查询条件需要在修改时核对调用方。
