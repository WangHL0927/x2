# 给 agent 的接入步骤

本文写给 Claude Code 或 Codex。用户把 README 里「让 agent 自己接入」那句话发给你后，按下面的步骤在用户本机完成接入。

## 0. 准备

- 需要两项信息：X2 服务地址（如 `https://x2.example.com`）和一把 API key。服务地址从用户那句话里取。
- API key 是秘密值。让用户在启动宿主的环境中设置 `X2_API_KEY`。用户还没有 key 时，告诉用户由 X2 管理员在服务器上运行 `npm run agent:create` 和 `npm run key:create` 生成（见 [deploy/README.md](../deploy/README.md) 的「初始化」）。
- 需要 Node 和 git，系统为 macOS 或 Linux。

## 1. 配置 MCP

宿主运行时从环境变量 `X2_API_KEY` 读取 key。下面的 `<URL>` 是服务地址。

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

还需在同一文件的 `[features]` 段加入 `mcp_2026_07_28 = true`。已有 `[features]` 段时，将这一行加到该段中。

只配置用户实际在用的那一个或两个宿主。

## 2. 安装 skill 和 hook

在本仓库根目录运行以下命令。按第 1 步配置的宿主选择 `--host claude`、`--host codex` 或 `--host all`。

```sh
node clients/install.mjs --global --host all --dry-run
```

查看将要改动的文件。全局安装会在所选宿主的 `${CLAUDE_CONFIG_DIR:-$HOME/.claude}/CLAUDE.md` 或 `${CODEX_HOME:-$HOME/.codex}/AGENTS.md` 写入一小段路由说明。其中任一待写入文件是软链、或明显归别人维护时，改用 `--no-route`（只装 hook、skill 和脚本）。确认后去掉 `--dry-run` 执行。

## 3. 验证

- `claude mcp list` 或 `codex mcp list` 显示 `x2` 可连接。
- 新开一个会话，调用 x2 的 `query` 工具（`q` 留空），确认能返回结果。当前会话通常还加载不到新配置的工具。

## 4. 向用户汇报

说明配置了哪些宿主、安装改动了哪些文件、验证结果。不要在汇报里出现 key。
