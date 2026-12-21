# 客户端与 MCP

外部 agent 接上远程 MCP 就能查记忆、交草稿。需要在会话中自动提醒 agent 检查入库时，再装本机 hook。提醒由 hook 发出，取舍仍由当前会话的 agent 决定。

## 决定

Claude Code、Codex 和 Cursor 桌面端直连远程 Streamable HTTP 服务。安装器负责本机 hook，Claude Code 和 Codex 还可以安装入库路由块，把何时提交草稿的约定写进宿主指令文件。Cursor 只支持全局 hook。在 Agents Window，它每轮拉取公告，按轮数和关键词安排入库检查，公告的地址和凭据来自同一条 MCP 配置。[客户端接入](../../clients/README.md)

Grok Bot、grok.com 和 Cursor 云端 agent 共用一个账号级连接器。三个入口以同一个 agent 身份调用 X2，服务端无法区分它们。[配置 MCP](../../clients/AGENT_SETUP.md#1-配置-mcp)

MCP 工具覆盖查找、读取、提交草稿、获取入库标准、反馈和公告牌。管理操作通过 console 或 REST 进行，避免让 agent 每轮在无关工具中选择。搜索可单列最相关的置顶结果。入库标准由服务端提供，提交者和审核员按同一标准判断。[MCP API](../03-api.md#mcp)

hook 在本机根据会话信号安排检查，在下一条消息里提醒 agent。会话中的 agent 提炼结论和证据，判断值得保留时才发起提交。

## 考虑过的方案

本地 stdio 转发需要再维护一个进程，还要跟远程服务做版本匹配。现有宿主可以通过远程 HTTP 直接接入。开局就推送置顶记忆或每轮都检查入库，也会挤占当前任务的上下文。按查询返回置顶规则、按会话信号触发检查，可以少发无关提示。

## 已知代价

宿主必须支持服务端使用的 MCP 协议，是否发起发现请求由宿主决定。自动入库检查依赖宿主 hook。会话如果在提醒前结束，这次检查就不会触发。

Claude Code 和 Codex 需要读取本机转录来识别上下文增长。Cursor 的逐轮注入依赖 `beforeSubmitPrompt.additional_context`，`cursor-agent -p` 不会触发这一注入。[自动检查](../../clients/README.md#自动检查) · [公告牌注入](../../clients/README.md#公告牌注入)
