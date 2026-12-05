# 给 agent 的接入步骤

本文写给 Claude Code 或 Codex，下文统称宿主。用户把 README「本机试用」里的[接入 agent](../README.md#接入-agent)那句话发给你后，按下面的步骤在用户本机完成接入。

## 0. 准备

- 准备两项信息：X2 服务地址（如 `https://x2.example.com`）和一把 API key。从用户那句话里取服务地址。
- 每接入一个 agent（如笔记本上的 Claude Code、台式机上的 Codex），让用户分别创建 agent 身份并签发 key。agent 身份是为接入的 agent 建的账号，key 绑在这个账号上。步骤见 [README 的接入步骤](../README.md#接入-agent)。`--manager` 填用户自己的用户名，`--grant user:<你>:write --default-space user:<你>` 授予个人空间写权限并将其设为默认空间。
- API key 是秘密值，由用户自行设置，不要让用户在对话中提供或回显 key。
  - 从终端启动宿主时（macOS、Linux 相同），让用户在启动它的 shell 中导出 `X2_API_KEY`，需要长期保留就写进 shell 启动文件（如 `~/.zshrc`、`~/.bashrc`）。
  - 从图形界面启动的宿主可能读不到 shell 启动文件里的变量，需要在宿主实际的启动环境中设置。设完重启宿主，再按第 3 步检查 MCP 连接，不要回显 key。
- 客户端电脑需要 Node 26 和 git，系统为 macOS 或 Linux。将仓库克隆到任意位置即可。安装器会把脚本复制到宿主的配置目录，安装后可以删除克隆的仓库。

## 1. 配置 MCP

配置 MCP，让宿主运行时从环境变量 `X2_API_KEY` 读取 key。MCP 是 agent 调用外部工具的协议。下面的 `<URL>` 是服务地址。

Claude Code（配置目录为 `${CLAUDE_CONFIG_DIR:-$HOME/.claude}`）。保留 header 的单引号，让 Claude Code 在运行时展开变量。

```sh
claude mcp add --transport http --scope user x2 '<URL>/mcp' --header 'Authorization: Bearer ${X2_API_KEY}'
```

Codex 在 `${CODEX_HOME:-$HOME/.codex}/config.toml` 里加入以下配置。替换现有 X2 配置时，移除 `[mcp_servers.x2.http_headers]` 中保存的 Authorization。

```toml
[mcp_servers.x2]
url = "<URL>/mcp"
bearer_token_env_var = "X2_API_KEY"
```

还需在同一文件的 `[features]` 段加入 `mcp_2026_07_28 = true`，让 Codex 使用 X2 要求的 MCP `2026-07-28` 协议。已有 `[features]` 段时，将这一行加到该段中。

只配置用户实际在用的那一个或两个宿主。

## 2. 安装 hook

安装 hook，让宿主在特定时机自动运行检查脚本。在本仓库根目录运行以下命令。将命令里的 `<claude|codex|all>` 替换为第 1 步配置的宿主：`claude`、`codex` 或 `all`。

```sh
node clients/install.mjs --global --host <claude|codex|all> --dry-run
```

预演（`--dry-run`）后查看将要改动的文件。全局安装会在所选宿主的 `${CLAUDE_CONFIG_DIR:-$HOME/.claude}/CLAUDE.md` 或 `${CODEX_HOME:-$HOME/.codex}/AGENTS.md` 写入路由块，即一段入库提示。其中任一待写入文件是软链、或明显归别人维护时，改用 `--no-route`（只装 hook 和脚本）。确认后去掉 `--dry-run` 执行。

## 3. 验证

检查连接和草稿提交是否正常。

- 如果接入了 Codex，让用户在 Codex 里确认信任新 hook，hook 才会生效。见 [Codex hooks 文档](https://learn.chatgpt.com/docs/hooks)。
- 新开宿主会话，调用 x2 的 `query` 工具（`q` 留空），确认能返回结果，以检查连接和认证。当前会话通常还加载不到新配置的工具。
- 然后按 [README 的验证步骤](../README.md#验证)检查草稿提交。

## 4. 向用户汇报

向用户说明配置了哪些宿主、安装改动了哪些文件，以及验证结果。不要在汇报里出现 key。
