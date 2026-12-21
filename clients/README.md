# X2 客户端接入

MCP 让 agent 能查记忆、提交草稿。装上本机 hook 后，日常对话中还会定期提醒 agent 检查有没有值得留下的决定。是否提交由 agent 判断，审核通过并发布后，其他会话才能查到。

要让 agent 代办，先[创建身份和密钥](../README.md#接入-agent)，再把同一节的接入指令交给它。手动配置可以从下面选一条路线。

## 使用须知

| 客户端 | MCP | 本机 hook |
|---|---|---|
| Claude Code、Codex | 用户级配置，各用独立身份 | 全局或单个项目 |
| Cursor 桌面端 Agents Window | 用户级配置 | 只支持全局，升级后要重新验证注入 |
| Grok Bot、grok.com、Cursor 云端 agent | 共用一个账号级连接器，X2 无法区分这三个入口 | 无 |

先按[配置 MCP](AGENT_SETUP.md#1-配置-mcp)连接选定的客户端。只用 MCP 就可以直接[验证连接与读回](AGENT_SETUP.md#3-验证)。要在交互时自动检查会话，再安装 hook。`cursor-agent -p` 可以使用 MCP，但不会触发逐轮检查。

## 安装

以下步骤只安装 hook。安装器需要 macOS 或 Linux 和 Node 26。先选好范围，再从仓库根目录运行下面的一条命令预演。Claude Code 和 Codex 都支持 `--global` 和 `--project <项目绝对路径>`。

```sh
node clients/install.mjs --project /path/to/project --host claude --dry-run
node clients/install.mjs --global --host codex --dry-run
node clients/install.mjs --global --host cursor --dry-run
```

预演只列出将要变更的路径。检查软链接指向的实际文件，确认范围正确后，去掉 `--dry-run` 再运行同一条命令。Codex 还需要在宿主里确认信任新 hook。

### 安装器会改哪些文件

项目安装在项目目录内写入配置和脚本。全局安装使用以下目录，Claude Code 和 Codex 可通过环境变量更换位置。

| 客户端 | 全局目录 | hook 配置 | 入库提示 |
|---|---|---|---|
| Claude Code | `CLAUDE_CONFIG_DIR`，默认 `~/.claude` | `settings.json` | `CLAUDE.md` |
| Codex | `CODEX_HOME`，默认 `~/.codex` | `hooks.json` | `AGENTS.md` |
| Cursor | `~/.cursor` | `hooks.json` | 不写入 |

脚本保存在对应配置目录的 `x2-intake/trigger.mjs`。项目安装时，入库提示写在项目根目录的指令文件里。这段提示称为路由块，用来说明何时向 X2 提交草稿。

- 如果指令文件由其他流程维护，或已经包含入库要求，加 `--no-route` 只安装 hook 和脚本。
- MCP 配置名默认为 `x2`。另取了名称时，用 `--mcp-server <名称>` 让 hook 和路由块使用相同名称。
- 省略 `--host` 等同于 `--host all`，只处理 Claude Code 和 Codex。Cursor 始终单独指定。

## 自动检查

需要当场记下时，可以直接请 agent 向 X2 提交。hook 如果检测到这一轮已经提交，就不会再为同一轮安排提醒。

如果这一轮没有提交，遇到「定了」「记住」等关键词或达到下表中的阈值时，hook 会安排一次检查。agent 会在下一条消息到来时收到提醒。如果会话就此结束，这次提醒就不会发出。

| 触发条件 | 默认值 | 调整方式 |
|---|---|---|
| 累计对话轮数 | 6 轮 | `X2_INTAKE_EVERY_TURNS`，正整数 |
| Claude Code、Codex 的上下文增长 | 至少两轮，且比上次检查增长 80,000 token | `X2_INTAKE_CONTEXT_TOKENS`，正整数 |

Cursor 只按轮数和关键词安排检查，不读转录。Claude Code 压缩上下文时还会提示保留未提交的决定和证据。后台和可识别的定时任务通常跳过检查。

每个会话的状态都保存在宿主全局配置目录的 `x2-intake/state/`，项目安装也一样。hook 出错时对话可以继续。设置 `X2_INTAKE_TRIGGER=off` 会同时关闭检查和公告注入，仍可手动调用 MCP。

[检查提交和审核结果](AGENT_SETUP.md#3-验证) · [客户端设计](../docs/decisions/05-clients-and-mcp.md) · [代码结构](AGENTS.md#结构)

## 公告牌注入

[公告牌](../docs/decisions/11-board.md)适合共享会过期的状态。启用后，每次提交交互消息时，hook 都会尝试拉取可读公告。卡片只提供状态信息，操作权限仍由用户和宿主规则决定。

**Claude Code 和 Codex** 在全局安装时加 `--url <服务基址>`，例如 `--global --host codex --url https://x2.example.com`。凭据来自宿主环境的 `X2_API_KEY`。项目安装不会写入 URL。

**Cursor** 从 `~/.cursor/mcp.json` 的同一 MCP 条目读取以 `/mcp` 或 `/mcp/` 结尾的地址和明文 `Authorization: Bearer <密钥>`。地址或 token 含 `${` 时跳过公告。安装器不接受 Cursor 的 `--url`。

两种方式都要求 HTTPS。本机的 `localhost`、`127.0.0.1`、`[::1]` 也可用 HTTP。

### 会话里能看到什么

公告单独成段，时间按本机时区显示，最多 2,000 字符。用 MCP `board` 的 `list` 可以查看其余有效卡片。请求失败、超时或剩余时间不足时跳过公告，入库检查照常运行。

hook 输出成功后，在下次请求中确认收到的版本。曾收到公告的会话如果收到空的完整列表，会显示「当前没有公告」来替换旧内容。Claude Code 和 Cursor 压缩上下文后会在下一次请求时拉取完整公告。

## 升级

先看 [CHANGELOG](../CHANGELOG.md)。如果 hook 依赖的接口变了，先升级服务端，再逐台更新客户端。从 0.1.0 升级时，先手工移除旧的 `~/.claude/skills/x2-intake` 和 `~/.agents/skills/x2-intake`，项目安装则移除项目下的对应目录。

在每台机器的仓库根目录用 `git pull --ff-only` 更新源码。固定版本的服务使用配套修订。重跑安装器时沿用原来的宿主、安装范围、`--url`、`--mcp-server` 和 `--no-route`，先预演再写入。参数相同时通常只更新脚本。

忘记客户端配置时，查看 Claude Code 的 `settings.json` 中 X2 hook 的 `args`，或 Codex、Cursor 的 `hooks.json` 中的 `command`。以下示例适用于同时全局安装了 Claude Code 和 Codex、并启用公告的机器。

```sh
node clients/install.mjs --global --host all --url https://x2.example.com --dry-run
node clients/install.mjs --global --host all --url https://x2.example.com
```

Cursor 仍按[安装](#安装)里的单独命令更新。Agents Window 的注入依赖在 Cursor 3.33.23 实测的 `beforeSubmitPrompt.additional_context`。升级后，在新会话的首条消息中要求不调用工具，直接说出一张可读有效公告卡的值。如果读不到，先核对卡片、凭据和地址，再检查该字段是否仍生效。字段失效会同时影响公告和入库检查。

## 卸载

在仓库根目录用原来的宿主和范围运行卸载命令，下面三条按需选择。安装器保留会话状态，如不再需要，可手工删除宿主配置目录中的 `x2-intake/state/`。

```sh
node clients/install.mjs --project /path/to/project --host claude --uninstall
node clients/install.mjs --global --host codex --uninstall
node clients/install.mjs --global --host cursor --uninstall
```

### 移除 MCP

卸载 hook 后，MCP 连接仍然可用。要断开连接，按客户端移除配置。自定义过服务名时用实际名称替换 `x2`。

- Claude Code 执行 `claude mcp remove x2 --scope user`。
- Codex 从 `${CODEX_HOME:-$HOME/.codex}/config.toml` 删除 `[mcp_servers.x2]` 及其子表。
- Cursor 从 `~/.cursor/mcp.json` 的 `mcpServers` 删除对应条目。Grok 从账号移除自定义连接器。

Claude Code 和 Codex 还需从宿主启动环境移除 `X2_API_KEY` 并重启。要使密钥本身失效，在 console [吊销密钥](../deploy/README.md#运行中)。
