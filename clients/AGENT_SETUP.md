# 给 agent 的接入步骤

按[根 README 的接入指令](../README.md#接入-agent)配置用户指定的客户端。先验证连接，再确认一条已发布的记忆能在新会话中读回。只接 MCP 时，完成第 1 步后直接进入[第 3 步](#3-验证)。用户要求安装 hook 时，再执行第 2 步并验证自动检查。

## 0. 准备

确认服务基址、console 地址和客户端。Docker 默认两者都是 `http://127.0.0.1:8080`。开发模式的服务基址默认为 `http://127.0.0.1:18787`，console 使用前端开发终端显示的地址。

每个独立配置的客户端或账号级连接器使用[单独签发的 Agent key](../README.md#接入-agent)。请用户在本机提供凭据，勿要求用户把 key 发到对话里，也不要回显。

如果服务固定在某次提交，手册和安装器都使用该版本。按 Linux 部署指南安装的服务可查看 `/opt/x2/REVISION`。

## 1. 配置 MCP

仅操作用户指定的客户端。MCP 配置对当前用户生效，hook 可以另选范围。把下列示例中的 `https://x2.example.com` 换成服务基址，保留末尾的 `/mcp`。

Claude Code 和 Codex 都从启动环境读取 `X2_API_KEY`。从终端启动时，在同一个终端设置密钥并启动客户端，见 [Codex 命令行示例](../README.md#接入-agent)。使用桌面应用时，在终端里导出变量不会影响已经打开的应用。请用户确认应用的启动环境已设置该变量，然后完全退出并重新启动应用。

### Claude Code

保留请求头的单引号，让宿主在运行时展开变量。

```sh
claude mcp add --transport http --scope user x2 'https://x2.example.com/mcp' \
  --header 'Authorization: Bearer ${X2_API_KEY}'
```

### Codex

Codex 写入 `${CODEX_HOME:-$HOME/.codex}/config.toml`。替换旧配置时移除 `[mcp_servers.x2.http_headers]` 中的 Authorization。

```toml
[mcp_servers.x2]
url = "https://x2.example.com/mcp"
bearer_token_env_var = "X2_API_KEY"
```

在同一文件的 `[features]` 段设置 `mcp_2026_07_28 = true`，使用服务的 `2026-07-28` MCP 协议，才能收到使用说明。[协议参考](../docs/03-api.md#mcp)

### Cursor 桌面端

Cursor 在 `~/.cursor/mcp.json` 的 `mcpServers` 中配置。`<密钥>` 由用户在本机填入明文，文件权限设为 `600`。

```json
{
  "mcpServers": {
    "x2": {
      "url": "https://x2.example.com/mcp",
      "headers": { "Authorization": "Bearer <密钥>" }
    }
  }
}
```

可选步骤。若 `cursor-agent -p` 需要无人值守调用 MCP，在 `~/.cursor/cli-config.json` 的 `permissions.allow` 中加入 `Mcp(x2:*)`，自定义服务器名时替换 `x2`。该模式不触发逐轮 hook 注入。

### Grok 账号级连接器

Grok Bot 使用「添加自定义连接器」，填入 `https://x2.example.com/mcp`，由用户在界面填写 Bearer key。Grok Bot、grok.com 和 Cursor 云端 agent 共用这个账号级连接器，X2 无法区分三个入口。这个连接器只需配置 MCP，直接进入[验证](#3-验证)。

## 2. 安装 hook

仅在用户要求安装 hook 时执行。安装器需要 macOS 或 Linux、Node 26 和 Git。先克隆仓库，进入仓库根目录。

从下面选择一条命令预演。Claude Code 和 Codex 都能用 `--global` 或 `--project <项目绝对路径>`，Cursor 只支持 `--global`。

```sh
node clients/install.mjs --global --host claude --dry-run
node clients/install.mjs --project /path/to/project --host codex --dry-run
node clients/install.mjs --global --host cursor --dry-run
```

预演时检查三件事。

1. **目标文件。** 核对每个写入路径，包括目录和文件软链接。Claude Code 或 Codex 的指令文件若由其他流程维护，先确认已有指令覆盖入库要求，再加 `--no-route` 重新预演。Cursor 只安装 hook 配置和脚本，可沿用项目 `AGENTS.md` 里的入库说明。
2. **服务名。** 自定义过 MCP 服务器名时，加 `--mcp-server <名称>`。
3. **公告。** Claude Code 和 Codex 全局安装可加 `--url <服务基址>`，使用同一环境的 `X2_API_KEY`。Cursor 直接使用 MCP 配置里的地址和凭据。地址限制见[公告牌注入](README.md#公告牌注入)。

确认后保留所有选项，只去掉 `--dry-run` 再执行。接入 Codex 时，请用户在 Codex 中[确认信任新 hook](https://learn.chatgpt.com/docs/hooks)，再开新会话。

## 3. 验证

### 连接

如果刚设置了 `X2_API_KEY`，请用户从带有该变量的环境重新启动客户端。同一台机器上的 Claude Code 和 Codex 应分别使用各自的密钥。

在新会话调用空 `query`。返回 `browse: true` 即已连通，结果可以为空。找不到工具时检查 MCP 配置并重启宿主。遇到 `401` 或鉴权失败时，检查凭据来源、密钥和 Agent 状态。

### 提交

选用用户已经确认、值得复用且不含秘密的约定。不要为了测试编造规则。只有项目名已在 X2 登记时才填写 `projects`，否则省略。收到 `unknown_project` 时到「设置 › 项目」核对名称。

- **只用 MCP** 时，按 `intake_standard` 的要求调用 `submit`，记录回执中的 `draft_id`。
- **验证 hook** 时，观察用户用「定了」或「记住」等关键词确认约定的那一轮。若 agent 在当轮已主动提交，hook 不会重复提醒，另有合适约定时再验证。否则，检查轮末是否生成 `pendingCheck`。等用户在同一会话发出下一条普通消息后，核对提醒是否出现、标记是否清除。内容符合入库标准时，再检查这一轮的 `submit` 回执。

即使按项目安装，状态文件也在宿主全局配置目录的 `x2-intake/state/`。Claude Code 和 Codex 的根目录分别是 `${CLAUDE_CONFIG_DIR:-$HOME/.claude}` 和 `${CODEX_HOME:-$HOME/.codex}`。Cursor 请在 Agents Window 验证，文件为 `~/.cursor/x2-intake/state/<conversation_id>.json`。

### 审核

有 `draft_id` 时，在已登录的浏览器打开 `<console 地址>/drafts/<draft_id>`。没有回执时，到「记忆 › 草稿」切到「全部」，按 Agent 和约定查找。默认的「需关注」只显示待人工审核或审核出错的草稿。

| 看到的结果 | 接下来做什么 |
|---|---|
| 没有草稿 | 检查 hook 范围、信任状态和提交调用。也可能本次没有符合标准的内容。 |
| 审核中 | 等待后台审核。显示审核错误时打开详情查看原因。 |
| 待人工 | 请有审核权限的用户在草稿详情里裁决。 |
| 已驳回 | 查看原因。 |
| 已合并 | 跟随后续草稿或合并目标，核实最终发布情况。 |
| 已通过 | 打开发布页，核对标题和正文。 |

### 读回

确认发布后另开会话。用 `query` 查约定，再用命中页的 ID 调用 `read` 核对正文。没有命中时，用同一把 Agent key [列出可读空间](../docs/03-api.md#调用示例)，核对 `spaces` 和目标空间授权，再按发布页标题重试。返回 `degraded: true` 表示本次只用了关键词检索。

接入了第二个独立身份时，用它的 key 重做连接和读回。在「观测 › 日志 › 查询记录」按时间和 `read` 类型定位记录，展开后用 `request_id` 对照结果。两次访问的 `principal_id` 和 `key_id` 都应不同。

### 公告牌（仅启用时）

选一张该身份可读的有效卡，提交交互消息后核对 hook 的独立公告段。Cursor 在 Agents Window 新会话的首条消息中要求直接说出卡片值，不调用工具。检查宿主是否设置了 `X2_INTAKE_TRIGGER=off`，它会关闭公告和入库检查。

## 4. 向用户汇报

列出客户端、安装范围和改过的文件。分别说明连接、提交、审核、读回以及适用的自动检查和公告验证结果。只完成连接或拿到草稿编号时，明确写出仍待验证的步骤。勿附 key。
