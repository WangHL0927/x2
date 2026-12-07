# 客户端与 MCP

外部 agent 通过远程 MCP 使用共享记忆，本机 hook 用来提醒 agent 检查会话是否有值得保留的内容。

## 决定

- Claude Code、Codex 与 Cursor 桌面端直接连接远程 Streamable HTTP 服务。安装器管理本机 hook，Claude Code 和 Codex 可选入库路由块。Cursor 只装全局 hook，在 Agents Window 逐轮拉取公告，按轮数与关键词安排检查，公告地址和凭据来自同一个 MCP 条目。[客户端接入](../../clients/README.md)
- Grok Bot、grok.com 与 Cursor 云端 agent 通过同一个账号级连接器接入 MCP，共用一个 Agent 身份。X2 无法区分三个入口。[配置 MCP](../../clients/AGENT_SETUP.md#1-配置-mcp)
- MCP 提供查找、读取、提交草稿、获取入库标准、反馈和公告牌六项工具。管理操作留给 console 和 REST，减少工具选择和上下文开销。[MCP API](../03-api.md#mcp)
- 搜索可单列最相关的置顶命中，让重要约定更容易被识别。入库标准由服务端提供，提交方和审核员共用。
- hook 在本机用会话信号安排下一条消息做检查，避免每轮都占用上下文。真正提交草稿仍由宿主里的 agent 发起。

## 考虑过的方案

- 本地 stdio 中转会多一个进程和版本匹配点，直接用远程 HTTP 已能接入。
- 开局就发置顶、每轮都检查，都会增加与当前任务无关的上下文开销。

## 已知代价

- 宿主必须支持服务端使用的 MCP 协议，是否发起发现请求也由宿主决定。
- 本机检查依赖宿主 hook，会话结束前没有下一条消息就不会触发。Claude Code 与 Codex 读取宿主转录以识别上下文增长。Cursor 依赖实测的 `beforeSubmitPrompt.additional_context` 执行注入，`cursor-agent -p` 不触发逐轮注入。
