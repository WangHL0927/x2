# 给 agent 的接入步骤

按 [README 的委托句](../README.md#接入-agent)在用户本机配置 Claude Code 或 Codex，完成连接、自动提交和跨会话读回验收。

## 0. 准备

- 确认服务基址、宿主、hook 范围（全局或项目绝对路径）。固定部署修订使用同一修订的手册和安装器，服务端版本见 `/opt/x2/REVISION`。
- 客户端需 macOS 或 Linux、Node 26 和 Git。将仓库克隆到本机，安装器会复制运行脚本。
- 每个宿主用[单独签发的 Agent key](../README.md#接入-agent)。请用户把它设为该宿主实际启动环境中的 `X2_API_KEY`，终端启动时在启动宿主的 shell 中导出。图形界面启动时需核对该进程的环境。分别重启并验证，勿要求用户在对话中提供或回显 key。

## 1. 配置 MCP

MCP 为用户级配置，与 hook 的安装范围各自设置。将示例中的 `https://x2.example.com` 替换为服务基址。本机默认基址为 Docker 方式的 `http://127.0.0.1:8080` 或开发模式的 `http://127.0.0.1:18787`。仅配置用户选定的宿主。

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

## 2. 安装 hook

从克隆的仓库根目录预演。按用户选择使用对应命令，`--host` 显式填 `claude` 或 `codex`，项目安装替换绝对路径。

```sh
node clients/install.mjs --global --host claude --dry-run
node clients/install.mjs --project /path/to/project --host codex --dry-run
```

用户选择全局公告牌注入时，在预演和安装命令中加 `--url <服务基址>`。服务基址须为 HTTPS 或本机 HTTP（`localhost`、`127.0.0.1`、`[::1]`），使用同一宿主环境的 `X2_API_KEY`。项目 hook 不带 URL。

核对预演路径和实际写入目标（含目录及文件软链）。指令文件由其他流程维护时，用 `--no-route` 重做预演，另外确认已有指令覆盖入库要求。该选项只跳过指令文件，仍会写 hook 配置和脚本。[安装和卸载](README.md#安装)

确认目标后去掉 `--dry-run` 执行。接入 Codex 时，请用户在 Codex 确认信任新 hook，再开新会话。[Codex hooks](https://learn.chatgpt.com/docs/hooks)

## 3. 验证

| 步骤 | 可核对的结果 |
|---|---|
| 1. 连接 | 在新会话调用空 `query`。返回 `browse: true` 即连通，即便结果为空。工具缺失先查用户级 MCP 配置和重启。`401` 或鉴权失败查该宿主的 `X2_API_KEY`、key 和 Agent 状态。 |
| 2. 自动提交 | 同一交互会话先给出真实、可复用且无秘密的约定（如「记住：这个项目的测试只连本机测试库」）。在宿主配置目录的 `x2-intake/state/` 核对该会话生成 `pendingCheck`，下一条消息消费该标记，再查同轮 `submit` 回执。 |
| 3. 审核 | console「记忆 › 草稿」将「审核状态」设为「全部」，按 Agent 和约定核对草稿及裁决。无草稿时查 hook 范围、信任和提交调用，也可能无合格内容。「审核中」或「待人工」仍待裁决。「已驳回」看原因。「已合并」跟随后续草稿或合并目标。「已通过」打开发布页。 |
| 4. 读回 | 有实际发布后，新开会话用 `query` 找约定，再用命中 ID 调用 `read` 核对正文。选了第二宿主时，用其独立启动环境和 key 重做连接与读回。在「观测 › 日志 › 查询记录」按读回的 `request_id` 核对两个宿主的 `principal_id` 和 `key_id` 各不相同。 |

启用公告牌时，选一张该主体可读的有效卡，在交互会话提交提示词后核对 hook 的独立公告段。设置 `X2_INTAKE_TRIGGER=off` 会关闭公告和入库检查等全部 X2 hook 注入。[公告牌注入](README.md#公告牌注入)

手工调用 `submit` 成功返回 `{draft_id}`，表示已登记草稿。若首轮已主动提交，另用一条约定观察 hook 路径。收录以实际裁决和读回为据。

## 4. 向用户汇报

列出宿主、安装范围、修改文件和各项验证结果。勿附 key。
