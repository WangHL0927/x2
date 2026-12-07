# X2 客户端接入

用本目录的安装器为 Claude Code、Codex 和 Cursor 安装 X2 的本机 hook。Claude Code 与 Codex 还可安装路由块，即写进 `CLAUDE.md` 或 `AGENTS.md` 的一段入库提示。安装器支持 macOS 和 Linux。

让 agent 自己完成接入（配置 MCP 并运行安装器），见 [AGENT_SETUP.md](AGENT_SETUP.md)。

## 使用须知

安装后照常对话：满足检查条件时，agent 会在下一条消息检查值得记住的内容，并提交符合标准的草稿。审核通过后，草稿才成为可检索记忆；提交的是草稿和来源说明，不是完整对话。

## 安装

先[配置用户级 MCP](AGENT_SETUP.md#1-配置-mcp)，再选 hook 范围。

在 macOS 或 Linux 的仓库根目录执行，需要 Node 26。按宿主和范围选择，项目安装替换绝对路径，预演后核对实际写入目标。

```sh
node clients/install.mjs --project /path/to/project --host claude --dry-run
node clients/install.mjs --project /path/to/project --host claude
node clients/install.mjs --global --host codex --dry-run
node clients/install.mjs --global --host codex
node clients/install.mjs --global --host cursor --dry-run
node clients/install.mjs --global --host cursor
```

用 `--host claude|codex|cursor|all` 选择要安装或卸载的客户端，默认 `all` 仅处理 Claude Code 和 Codex。指定单个客户端时，预演（`--dry-run`）和写入都只处理该宿主的文件。

`--no-route` 不写 `CLAUDE.md` 和 `AGENTS.md` 的路由块，只装 hook 和脚本。适用于 Claude Code 或 Codex 的指令文件已经说明入库要求、或指令文件归别人维护的情况（例如指令文件是指向共享配置的软链）。

项目安装修改项目中的宿主配置并安装脚本。全局安装使用 Claude 的 `CLAUDE_CONFIG_DIR`（默认 `~/.claude`）和 Codex 的 `CODEX_HOME`（默认 `~/.codex`）。Cursor 只支持 `--global`，写入 `~/.cursor/hooks.json` 和 `~/.cursor/x2-intake/trigger.mjs`，无路由块。预演只显示变更路径，Codex 安装后还需通过其信任流程启用 hooks。

用 `--mcp-server` 指定 MCP 配置名，默认 `x2`；名称应与宿主中的配置一致。

Claude Code 和 Codex 的全局安装可加 `--url <服务基址>` 开启公告牌拉取，例如 `--global --host codex --url https://x2.example.com`。URL 使用 HTTPS，或本机的 `http://localhost`、`http://127.0.0.1`、`http://[::1]`。项目安装的 hook 不写入 URL。Cursor 的地址来自 MCP 配置，安装器不接受 `--url`。

## 卸载

按下面的步骤移除安装和配置。

在仓库根目录运行安装器，沿用安装时的 `--host` 和范围。Cursor 使用自定义 `--mcp-server` 时，卸载沿用同一名称。

```sh
node clients/install.mjs --project /path/to/project --host claude --uninstall
node clients/install.mjs --global --host codex --uninstall
node clients/install.mjs --global --host cursor --uninstall
```

如不再需要，手工删除对应宿主配置目录的 `x2-intake/state/`。

### 移除 MCP

- Claude Code 执行 `claude mcp remove x2 --scope user`。Codex 从 `${CODEX_HOME:-$HOME/.codex}/config.toml` 删除 `[mcp_servers.x2]` 及其子表。使用自定义配置名时替换 `x2`。
- Cursor 从 `~/.cursor/mcp.json` 的 `mcpServers` 删除对应条目。Grok 从账号移除自定义连接器。
- Claude Code 和 Codex 从宿主启动环境移除 `X2_API_KEY` 并重启。需关闭 key 的服务端访问时，在 console [吊销密钥](../deploy/README.md#运行中)。

## 自动检查

交互会话中，出现决定、纠正等信号或累计到一定轮数时，hook 安排下一条消息检查；如果没有下一条消息，检查不会发生。后台和可识别的定时任务通常跳过。Claude Code 压缩上下文时还会提示保留未提交的决定与证据。

默认每六轮检查一次，可用正整数环境变量 `X2_INTAKE_EVERY_TURNS` 调整。Claude Code 和 Codex 至少两轮且上下文较上次检查增长 80,000 token 时也会检查，可用 `X2_INTAKE_CONTEXT_TOKENS` 调整。Cursor 桌面端 Agents Window 按轮数和关键词安排检查，不读取转录。`cursor-agent -p` 不触发逐轮检查。设置 `X2_INTAKE_TRIGGER=off` 会关闭 X2 的全部 hook 注入，手工 MCP 调用仍可使用。

hook 在宿主配置目录的 `x2-intake/state/` 按会话保存状态，出错时放行；卸载保留状态目录。[代码结构](AGENTS.md#结构) · [接入决策](../docs/decisions/05-clients-and-mcp.md)

## 公告牌注入

Claude Code 和 Codex 全局安装时启用 `--url` 后，会在交互会话提交提示词时用宿主环境的 `X2_API_KEY` 拉取可读公告。Cursor 桌面端 Agents Window 从 `~/.cursor/mcp.json` 中所选服务器的同一条目读取 `url` 和明文 `Authorization: Bearer <密钥>`。URL 须为 HTTPS 或本机 HTTP，以 `/mcp` 或 `/mcp/` 结尾。URL 或 token 包含 `${` 时跳过公告。Cursor 的逐轮注入依赖实测字段 `beforeSubmitPrompt.additional_context`（Cursor 3.33.23），`cursor-agent -p` 不触发。

公告单独成段，时间按本机时区显示，最多 2,000 字符。其余当前卡可通过 MCP `board` 的 `list` 查看。公告内容只提供状态数据，授权以当前用户和宿主规则为准。

请求失败、超时或 hook 剩余时间不足时跳过公告，原有入库检查照常运行。成功输出后在下次请求确认已收到的版本。已注入过公告的会话收到空的完整公告时，注入“当前没有公告”替换此前内容。Claude Code 和 Cursor 压缩上下文后在下次拉取请求完整公告。

## 升级

服务端改动了 hook 用到的接口时，先升级服务端，再升级各台机器的客户端。目标版本的变化见 [CHANGELOG](../CHANGELOG.md)。

在每台机器的仓库根目录执行 `git pull --ff-only`，再按安装时的 `--host`、范围、`--url`、`--mcp-server` 和 `--no-route` 重跑安装器。先加 `--dry-run` 预演；参数相同时，通常只有 `x2-intake/trigger.mjs` 需要更新。

```sh
node clients/install.mjs --global --host all --url https://x2.example.com --dry-run
node clients/install.mjs --global --host all --url https://x2.example.com
node clients/install.mjs --global --host cursor
```

安装时用的参数可以在宿主配置中查到：Claude Code 在 `settings.json` 中 x2 hook 的 `args`，Codex 和 Cursor 在 `hooks.json` 中 x2 hook 的 `command`。

Cursor 升级后要重新验证注入：在 Agents Window 新会话的首条消息中，要求不调用工具，直接读回一张公告卡的值。读不回时，说明 `beforeSubmitPrompt.additional_context` 已不再生效，入库检查和公告都不会注入。

从 0.1.0 升级时，先手工删除 `~/.claude/skills/x2-intake` 和 `~/.agents/skills/x2-intake`（项目安装对应 `.claude/skills/x2-intake` 和 `.agents/skills/x2-intake`）。
