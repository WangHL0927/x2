# 客户端与 MCP

## 决定

- 外部 agent 通过 MCP 接入共享记忆。console 对话使用同一套记忆查询和读取实现，见[内置 agent](07-builtin-agents.md)。
- Claude Code 与 Codex 直接连接远程 Streamable HTTP `/mcp`，使用 Bearer key。唯一的客户端安装器 `clients/install.mjs` 管理本机 hook 与可选的路由块，宿主的 MCP 连接独立配置。安装与触发条件见[客户端接入](../../clients/README.md)。
- MCP 工具为 `query`、`read`、`submit`、`intake_standard`、`feedback`，用空查询检查连通性。管理操作留在 console 和 REST，减少工具描述和模型选错工具的成本。
- MCP 使用 `2026-07-28` 协议，拒绝旧协议。`server/discover` 提供固定的查询、读取和入库指引。置顶在查询命中时单独返回，agent 行动前先用 `read` 取全文。客户端每个会话在首次提交前调用一次 `intake_standard`，获取服务端的提交流程和入库标准。
- hook 只在本机记录会话的轮数、信号及必要状态。对于交互会话，出现确认或纠正信号、满六轮，或至少两轮且上下文增长 80,000 token 时，Stop 记录待检查指令。下一次用户提交消息时，UserPromptSubmit 用用户不可见的 `additionalContext` 向模型注入一次入库和反馈检查指令。检测到本轮已有成功提交时视为已检查。hook 不直接联网或调用模型。

## 考虑过的方案

- **本地 stdio 中转或单独的安装二进制**：远程 HTTP 已满足接入需要。中转会多一个可能残留或版本错配的进程，安装脚本已能处理配置文件。
- **通过 hook 上报状态或常驻采集进程**：需要网络重试、状态缓冲或进程生命周期管理，且要持续适配各宿主的转录格式。当前先投入记忆能力。
- **开局下发置顶或每轮强制检查入库**：占用上下文，并增加交互开销。置顶在查询命中时单独返回，检查由本机信号触发。

## 已知代价

- 客户端须支持新协议。是否发起 `server/discover` 由宿主决定。
- 本机检查依赖宿主 hook 和转录格式。检查晚一轮发生，用户不再发言则不触发。没有 hook 时仍可显式调用 MCP 工具。
