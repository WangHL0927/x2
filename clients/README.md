# X2 客户端接入

你可以用本目录的安装器为 Claude Code 和 Codex 安装 X2 的本机 hook，以及可选的路由块。路由块是写进 `CLAUDE.md` 或 `AGENTS.md` 的一段入库提示。hook 是 Claude Code 或 Codex 在特定时机自动运行的脚本。安装器支持 macOS 和 Linux。

让 agent 自己完成接入（配置 MCP 并运行安装器），见 [AGENT_SETUP.md](AGENT_SETUP.md)。

## 使用须知

安装后照常对话：满足检查条件时，agent 会在下一条消息检查值得记住的内容，并提交符合标准的草稿。审核通过后，草稿才成为可检索记忆；提交的是草稿和来源说明，不是完整对话。

## 安装

先在 Claude Code 或 Codex 中配置 X2 MCP 连接。

在 macOS 或 Linux 的仓库根目录运行以下命令，需要 Node。客户端支持见[客户端与 MCP](../docs/decisions/05-clients-and-mcp.md)。

```sh
node clients/install.mjs --project /path/to/project --dry-run
node clients/install.mjs --project /path/to/project
node clients/install.mjs --global
node clients/install.mjs --global --host codex --dry-run
node --test clients/*.test.mjs
```

用 `--host claude|codex|all` 选择要安装或卸载的客户端，默认是 `all`。指定单个客户端时，预演（`--dry-run`）和写入都只处理它的文件和路由块。

`--no-route` 不写 `CLAUDE.md` 和 `AGENTS.md` 的路由块，只装 hook 和脚本。适用于 Claude Code 或 Codex 的指令文件已经说明入库要求、或指令文件归别人维护的情况（例如指令文件是指向共享配置的软链）。

项目安装修改项目中的宿主配置并安装脚本；全局安装使用 Claude 的 `CLAUDE_CONFIG_DIR`（默认 `~/.claude`）和 Codex 的 `CODEX_HOME`（默认 `~/.codex`）。预演只显示变更路径，Codex 安装后还需通过其信任流程启用 hooks。

用 `--mcp-server` 指定 MCP 配置名，默认 `x2`；名称应与宿主中的配置一致。
从旧版升级时，手工删除 `~/.claude/skills/x2-intake` 和 `~/.agents/skills/x2-intake`（项目安装对应 `.claude/skills/x2-intake` 和 `.agents/skills/x2-intake`）。

## 卸载

按下面的步骤移除安装和配置。

1. 在仓库根目录运行安装器卸载对应安装；可用 `--host claude|codex|all` 选择客户端，项目安装与全局安装分别执行：

   ```sh
   node clients/install.mjs --project /path/to/project --uninstall
   node clients/install.mjs --global --uninstall
   ```

2. 移除 Claude Code 或 Codex 里的 X2 MCP 配置：Claude Code 运行 `claude mcp remove x2 --scope user`；Codex 从 `${CODEX_HOME:-$HOME/.codex}/config.toml` 删除 `[mcp_servers.x2]` 配置及其子表。
3. 从设置它的 Claude Code 或 Codex 启动环境和 shell 启动文件中移除 `X2_API_KEY`，并重启对应客户端。
4. 可选：在 console 的「Agent」中打开该 agent，在「访问密钥」吊销对应 key。吊销后使用该 key 的其他客户端也将无法连接。
5. 如不再需要，可手工删除对应客户端配置目录下的 `x2-intake/state/` 状态目录。

## 自动检查

交互会话中，出现决定、纠正等信号或累计到一定轮数时，hook 安排下一条消息检查；如果没有下一条消息，检查不会发生。后台和可识别的定时任务通常跳过。Claude Code 压缩上下文时还会提示保留未提交的决定与证据。

默认每六轮检查一次；至少两轮且上下文较上次检查增长 80,000 token 时也会检查。可用正整数环境变量 `X2_INTAKE_EVERY_TURNS` 和 `X2_INTAKE_CONTEXT_TOKENS` 调整阈值；设置 `X2_INTAKE_TRIGGER=off` 可关闭自动检查，不影响主动提交。

hook 在宿主配置目录的 `x2-intake/state/` 按会话保存状态，出错时放行；卸载保留状态目录。hook 的具体识别和反馈处理见 `intake/trigger.mjs`。
