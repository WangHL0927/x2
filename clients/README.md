# X2 客户端接入

本目录为 Claude Code 和 Codex 安装 X2 的本机 hook 与可选的路由块。支持 macOS 和 Linux。

让 agent 自己完成接入（配置 MCP 并运行安装器），见 [AGENT_SETUP.md](AGENT_SETUP.md)。

## 安装

先在使用的宿主中将 X2 配置为可连接的 MCP server。草稿通过宿主现有的 MCP 连接提交。

在 macOS 或 Linux 的仓库根目录运行，需要 Node。每个会话在首次提交前调用一次服务端 MCP 工具 `intake_standard`，获取提交流程和审核员使用的入库标准。协议与客户端支持见[客户端与 MCP](../docs/decisions/05-clients-and-mcp.md)。

```sh
node clients/install.mjs --project /path/to/project --dry-run
node clients/install.mjs --project /path/to/project
node clients/install.mjs --global
node clients/install.mjs --global --host codex --dry-run
node clients/install.mjs --project /path/to/project --uninstall
node clients/install.mjs --global --uninstall
node --test clients/*.test.mjs
```

`--host claude|codex|all` 选择要安装或卸载的宿主，默认 `all`。指定单个宿主时，干跑和写入均只处理该宿主的文件和路由块。

`--no-route` 不写 `CLAUDE.md` 和 `AGENTS.md` 的路由块，只装 hook 和脚本。适用于宿主的指令文件已经说明入库要求、或指令文件归别人维护的情况（例如指令文件是指向共享配置的软链）。

项目安装更新根目录的 `CLAUDE.md`、`AGENTS.md`、`.claude/settings.json` 和 `.codex/hooks.json`，并写入 `.claude/x2-intake/trigger.mjs` 和 `.codex/x2-intake/trigger.mjs`。全局安装将 `x2-intake/trigger.mjs` 写入 Claude 的 `CLAUDE_CONFIG_DIR`（默认 `~/.claude`）和 Codex 的 `CODEX_HOME`（默认 `~/.codex`）。安装和卸载用各文件内的 X2 标记识别所属内容，重装替换当前版本安装的条目；更早版本留下的 hook 需手工删除。干跑仅显示变更路径。安装后的 Codex hooks 由宿主信任流程启用。`--mcp-server` 指定宿主里 X2 的 MCP 配置名（默认 `x2`），Stop 用它识别会话里的 `query` 和 `read`，Claude Code 的 PostToolUse 用它匹配 `submit`。

从旧版升级时，手工删除 `~/.claude/skills/x2-intake` 和 `~/.agents/skills/x2-intake`（项目安装对应 `.claude/skills/x2-intake` 和 `.agents/skills/x2-intake`）。

## 自动检查

- Claude Code 和 Codex 的 `UserPromptSubmit` 记录交互会话的轮数和用户输入中的信号。信号关键词为「就这样」「定了」「不对」「改成」「记住」「以后都」、`remember` 和 `from now on`。
- 两家的 `Stop` 都是同步命令，超时两秒。命中信号、距上次检查满六轮，或已满两轮且最近一次模型请求的输入比上次检查时增长 80,000 token，任一条件成立就让宿主在同一会话内继续一次，按服务端入库标准检查是否值得提交草稿。本轮 x2 `submit` 有匹配的成功回执时视为已检查，清零计数。Claude Code 用 Stop 的 `additionalContext` 让会话继续（界面显示为 hook feedback，而不是 hook error），Codex 用 `decision: block`。触发后清零轮数和信号，`stop_hook_active` 为真时直接放行。上下文用量来自本机转录。基线是上次检查时的用量，会话还没检查过时取首次 Stop 的用量，所以开场就很大的系统提示不计入增长；压缩后用量低于基线时，从压缩后的用量重新计。缺少可识别的用量时，信号和轮数仍可独立触发。
- Claude Code 的 `PostToolUse` 只匹配 `--mcp-server` 指定的 `submit` 工具，收到成功回执即记下本轮已提交。
- Stop 检查最多附上 10 个候选页的标题、ID、版本和 `request_id`，按读取页、查询命中页的顺序排列。当前轮已提交时保存候选，在下次正常检查时附上。Agent 可在同一次继续中批量反馈，只报明显的情况，说明选填，结束时只输出一个零宽空格。相关性反馈使用候选对应的 `request_id`。hook 只读本地转录，每次反馈扫描最多读取 4 MiB，跳过超过 1 MiB 的单行并在下一次检查续扫。
- Claude Code 的 `PreCompact` 指示压缩摘要保留尚未提交的决定、纠正和简短证据摘录。

`X2_INTAKE_EVERY_TURNS` 和 `X2_INTAKE_CONTEXT_TOKENS` 可覆盖六轮和 80,000 token 增长的默认值。两者接受正整数，非法值使用默认值。`X2_INTAKE_TRIGGER=off` 关闭自动检查，主动提交仍可使用。首次分类时已关闭的会话会缓存跳过结果。

分类按会话缓存。hook 用首个用户输入和宿主入口判断是否为交互会话。恢复会话时跳过宿主插入的延续消息。识别出的后台任务、系统发起会话及非交互入口不触发自动检查。

hook 可通过本机运行器的自动化列表或 `<scheduled-task>` 标签识别定时任务。未能识别的任务可能触发一次 Stop 检查。

状态写在 `x2-intake/state/<session_id>.json`，位于 Claude 的 `CLAUDE_CONFIG_DIR`（默认 `~/.claude`）或 Codex 的 `CODEX_HOME`（默认 `~/.codex`）下。状态保存分类、原因、轮数、信号、最近检查时间、上下文基线和转录偏移。读写状态失败时放行。初始化会话状态时会顺手清理七天未改动的状态文件，卸载保留状态目录。

- Claude Code [UserPromptSubmit](https://code.claude.com/docs/en/hooks#userpromptsubmit)、[Stop](https://code.claude.com/docs/en/hooks#stop)、[PreCompact](https://code.claude.com/docs/en/hooks#precompact)
- Codex [配置位置](https://learn.chatgpt.com/docs/hooks#where-codex-looks-for-hooks)、[UserPromptSubmit](https://learn.chatgpt.com/docs/hooks#userpromptsubmit)、[Stop](https://learn.chatgpt.com/docs/hooks#stop)
