# X2 客户端接入

用本目录的安装器为 Claude Code 和 Codex 安装 X2 的本机 hook，以及可选的路由块。路由块是写进 `CLAUDE.md` 或 `AGENTS.md` 的一段入库提示。安装器支持 macOS 和 Linux。

让 agent 自己完成接入（配置 MCP 并运行安装器），见 [AGENT_SETUP.md](AGENT_SETUP.md)。

## 使用须知

安装后照常对话：满足检查条件时，agent 会在下一条消息检查值得记住的内容，并提交符合标准的草稿。审核通过后，草稿才成为可检索记忆；提交的是草稿和来源说明，不是完整对话。

## 安装

先[配置用户级 MCP](AGENT_SETUP.md#1-配置-mcp)，再选 hook 范围。

在 macOS 或 Linux 的仓库根目录执行，需要 Node 26。以下两组按原宿主和范围选择，项目安装替换绝对路径，预演后核对实际写入目标。

```sh
node clients/install.mjs --project /path/to/project --host claude --dry-run
node clients/install.mjs --project /path/to/project --host claude
node clients/install.mjs --global --host codex --dry-run
node clients/install.mjs --global --host codex
```

用 `--host claude|codex|all` 选择要安装或卸载的客户端，默认是 `all`。指定单个客户端时，预演（`--dry-run`）和写入都只处理它的文件和路由块。

`--no-route` 不写 `CLAUDE.md` 和 `AGENTS.md` 的路由块，只装 hook 和脚本。适用于 Claude Code 或 Codex 的指令文件已经说明入库要求、或指令文件归别人维护的情况（例如指令文件是指向共享配置的软链）。

项目安装修改项目中的宿主配置并安装脚本；全局安装使用 Claude 的 `CLAUDE_CONFIG_DIR`（默认 `~/.claude`）和 Codex 的 `CODEX_HOME`（默认 `~/.codex`）。预演只显示变更路径，Codex 安装后还需通过其信任流程启用 hooks。

用 `--mcp-server` 指定 MCP 配置名，默认 `x2`；名称应与宿主中的配置一致。

全局安装可加 `--url <服务基址>` 开启公告牌拉取，例如 `--global --host codex --url https://x2.example.com`。URL 使用 HTTPS，或本机的 `http://localhost`、`http://127.0.0.1`、`http://[::1]`。项目安装的 hook 不写入 URL。

## 卸载

按下面的步骤移除安装和配置。

在仓库根目录运行安装器，沿用安装时的 `--host` 和范围：

```sh
node clients/install.mjs --project /path/to/project --host claude --uninstall
node clients/install.mjs --global --host codex --uninstall
```

如不再需要，手工删除对应宿主配置目录的 `x2-intake/state/`。

### 移除 MCP

- Claude Code 执行 `claude mcp remove x2 --scope user`。Codex 从 `${CODEX_HOME:-$HOME/.codex}/config.toml` 删除 `[mcp_servers.x2]` 及其子表。使用自定义配置名时替换 `x2`。
- 从该宿主的启动环境移除 `X2_API_KEY` 并重启宿主。需关闭该 key 的服务端访问时，在 console [吊销密钥](../deploy/README.md#运行中)。

## 自动检查

交互会话中，出现决定、纠正等信号或累计到一定轮数时，hook 安排下一条消息检查；如果没有下一条消息，检查不会发生。后台和可识别的定时任务通常跳过。Claude Code 压缩上下文时还会提示保留未提交的决定与证据。

默认每六轮检查一次；至少两轮且上下文较上次检查增长 80,000 token 时也会检查。可用正整数环境变量 `X2_INTAKE_EVERY_TURNS` 和 `X2_INTAKE_CONTEXT_TOKENS` 调整阈值；设置 `X2_INTAKE_TRIGGER=off` 会关闭 X2 的全部 hook 注入，手工 MCP 调用仍可使用。

hook 在宿主配置目录的 `x2-intake/state/` 按会话保存状态，出错时放行；卸载保留状态目录。[代码结构](AGENTS.md#结构) · [接入决策](../docs/decisions/05-clients-and-mcp.md)

## 公告牌注入

启用 `--url` 后，确认交互的会话会在用户提交提示词时用宿主环境的 `X2_API_KEY` 拉取可读公告。公告单独成段，时间按本机时区显示，最多 2,000 字符。其余当前卡可通过 MCP `board` 的 `list` 查看。公告内容只提供状态数据，授权以当前用户和宿主规则为准。

请求失败、超时或 hook 剩余时间不足时跳过公告，原有入库检查照常运行。成功输出后在下次请求确认已收到的版本。Claude Code 压缩上下文后在下次拉取请求完整公告。

## 从旧版升级

手工删除 `~/.claude/skills/x2-intake` 和 `~/.agents/skills/x2-intake`（项目安装对应 `.claude/skills/x2-intake` 和 `.agents/skills/x2-intake`）。
