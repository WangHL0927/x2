# clients

Node 脚本，无第三方依赖。用法和触发规则见 [README.md](README.md)，让 agent 完成接入的步骤见 [AGENT_SETUP.md](AGENT_SETUP.md)。

## 结构

- `install.mjs`：为 Claude Code 和 Codex 写入 hook 配置、hook 脚本和可选的路由块，支持全局与项目安装。Cursor 只支持全局安装，写入 hook 配置和脚本。各宿主均支持 `--dry-run` 和 `--uninstall`。
- `intake/trigger.mjs`：hook 脚本，安装时复制到宿主配置目录下的 `x2-intake/`。

## 约定

- 只使用宿主官方文档支持的 hook 字段和行为。
  例外是 Cursor 的 `beforeSubmitPrompt.additional_context`，已在 Cursor 3.33.23 的 Agents Window 实测，升级 Cursor 后须回测。
- 安装器只改动自己写入的内容，重复安装结果一致，卸载保留用户自己的配置。
- 入库说明不放在客户端，由服务端 MCP 工具 `intake_standard` 提供。
- hook 出错时静默放行，不影响宿主的正常操作。

## 测试

`node --test`。测安装器和 hook 的一次完整运行，按 [测试规范](../docs/05-testing.md)。不要在本机真实配置目录上运行安装器做测试，用临时目录。
