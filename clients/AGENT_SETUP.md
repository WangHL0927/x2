# 给 agent 的接入步骤

按 [README 的委托句](../README.md#接入-agent)配置所选宿主，验证 MCP 连接和跨会话读回。安装了本机 hook 的宿主还需验证自动提交。

## 0. 准备

- 确认服务基址、console 地址、宿主和适用的 hook 范围。Claude Code 与 Codex 可选全局或项目绝对路径，Cursor 只支持全局，Grok 的账号级连接器只配置 MCP。固定部署修订使用同一修订的手册和安装器，服务端版本见 `/opt/x2/REVISION`。
- 安装器需 macOS 或 Linux、Node 26 和 Git。将仓库克隆到本机，安装器会复制运行脚本。
- 每个独立配置的宿主或连接器用[单独签发的 Agent key](../README.md#接入-agent)。Claude Code 和 Codex 使用启动环境中的 `X2_API_KEY`，终端启动时由启动宿主的 shell 导出，图形界面启动时核对进程环境。勿要求用户在对话中提供或回显 key。

## 1. 配置 MCP

MCP 为用户级配置，与 hook 的安装范围各自设置。将示例中的 `https://x2.example.com` 替换为服务基址。本机默认基址为 Docker 方式的 `http://127.0.0.1:8080` 或开发模式的 `http://127.0.0.1:18787`。开发模式下 console 地址以开发终端显示的前端地址为准，和 MCP 服务基址分开。仅配置用户选定的宿主。

Claude Code 用以下命令。保留 header 的单引号，由宿主展开变量：

```sh
claude mcp add --transport http --scope user x2 'https://x2.example.com/mcp' \
  --header 'Authorization: Bearer ${X2_API_KEY}'
```

Codex 写入 `${CODEX_HOME:-$HOME/.codex}/config.toml`。替换旧配置时移除 `[mcp_servers.x2.http_headers]` 中的 Authorization：

```toml
[mcp_servers.x2]
url = "https://x2.example.com/mcp"
bearer_token_env_var = "X2_API_KEY"
```

在同一文件的 `[features]` 段设置 `mcp_2026_07_28 = true`，使用服务要求的 MCP 协议。[协议参考](../docs/03-api.md#mcp)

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

Grok Bot 使用「添加自定义连接器」，填入 `https://x2.example.com/mcp`，由用户在界面填写 Bearer key。Grok Bot、grok.com 和 Cursor 云端 agent 共用这个账号级连接器，X2 无法区分三个入口。

## 2. 安装 hook

从克隆的仓库根目录预演。按用户选择指定 `--host claude`、`--host codex` 或 `--host cursor`。项目安装替换绝对路径。

```sh
node clients/install.mjs --global --host claude --dry-run
node clients/install.mjs --project /path/to/project --host codex --dry-run
node clients/install.mjs --global --host cursor --dry-run
```

Claude Code 和 Codex 全局安装可用 `--url <服务基址>` 开启公告。服务基址须为 HTTPS 或本机 HTTP（`localhost`、`127.0.0.1`、`[::1]`），凭据来自同一宿主环境的 `X2_API_KEY`。Cursor 的 hook 范围为 `--global`，公告地址和凭据来自 `~/.cursor/mcp.json` 的同一 MCP 条目。MCP 服务器名自定义时加 `--mcp-server <名称>`。

核对预演路径和实际写入目标（含目录及文件软链）。Claude Code 或 Codex 的指令文件由其他流程维护时，用 `--no-route` 重做预演并确认已有指令覆盖入库要求。Cursor 仅安装 hook 配置和脚本，项目入库路由可复用已有 `AGENTS.md`。[安装和卸载](README.md#安装)

确认目标后去掉 `--dry-run` 执行。接入 Codex 时，请用户在 Codex 确认信任新 hook，再开新会话。[Codex hooks](https://learn.chatgpt.com/docs/hooks)

## 3. 验证

即使按项目安装，hook 状态仍写入宿主的全局配置目录。Claude Code 和 Codex 分别使用 `${CLAUDE_CONFIG_DIR:-$HOME/.claude}` 和 `${CODEX_HOME:-$HOME/.codex}`。

| 步骤 | 可核对的结果 |
|---|---|
| 1. 连接 | 在新会话调用空 `query`。返回 `browse: true` 即连通，即便结果为空。工具缺失先查 MCP 配置并重启宿主。`401` 或鉴权失败时核对对应的凭据来源、key 和 Agent 状态。 |
| 2. 提交 | 仅接 MCP 时，遇到真实可复用的约定，按 `intake_standard` 调用 `submit`，保存回执中的 `draft_id`。装有 hook 时验证自动提交。同一交互会话先给出真实、可复用且无秘密的约定（如「记住：这个项目的测试只连本机测试库」）。在宿主配置目录的 `x2-intake/state/` 核对该会话生成 `pendingCheck`，下一条消息消费该标记，再查同轮 `submit` 回执。Cursor 使用 Agents Window，状态文件为 `~/.cursor/x2-intake/state/<conversation_id>.json`。 |
| 3. 审核 | 有 `draft_id` 时，在已登录的浏览器打开 `<console 地址>/drafts/<draft_id>`。没有回执时，在 console「记忆 › 草稿」将「审核状态」设为「全部」，按 Agent 和约定核对草稿及裁决。无草稿时查 hook 范围、信任和提交调用，也可能无合格内容。「审核中」或「待人工」仍待裁决。「已驳回」看原因。「已合并」跟随后续草稿或合并目标。「已通过」打开发布页。 |
| 4. 读回 | 有实际发布后，新开会话用 `query` 找约定，再用命中 ID 调用 `read` 核对正文。配置了第二个独立身份时，用其 key 重做连接与读回。在「观测 › 日志 › 查询记录」按时间和 `read` 类型定位记录，展开后用 `request_id` 对照读回结果，核对两个身份的 `principal_id` 和 `key_id` 各不相同。 |

启用公告牌时，选一张该主体可读的有效卡，在交互会话提交提示词后核对 hook 的独立公告段。Cursor 在 Agents Window 新会话的首条消息要求直接读回卡片值，且不调用工具。设置 `X2_INTAKE_TRIGGER=off` 会关闭公告和入库检查等全部 X2 hook 注入。[公告牌注入](README.md#公告牌注入)

提交时只传 X2 已登记的项目名，尚未确定时省略 `projects`。若返回 `unknown_project`，先在「设置 › 项目」核对名称。收到 `draft_id` 只表示已登记草稿。若首轮已主动提交，另用一条约定观察 hook 路径。收录以实际裁决和读回为据。

空查询只能验证连通。读回没有命中时，用同一把 Agent key [列出可读空间](../docs/03-api.md#调用示例)，核对 `spaces` 和目标空间的授权，再用已发布页的标题重试。`degraded: true` 表示本次只用了关键词检索。

## 4. 向用户汇报

列出宿主、安装范围、修改文件和各项验证结果。勿附 key。
