# 文档

文档按读者分为两类。文档量不大，统一平铺在 `docs/` 下，由本页分组索引；现行设计决策按主题放在 `decisions/`。

## 使用

| 文档 | 内容 |
|---|---|
| [快速开始](../README.md#快速开始本机) | 本机启动 server 和 console |
| [部署](../deploy/README.md) | 单机部署、升级、备份与恢复 |
| [客户端接入](../clients/README.md) | Claude Code 与 Codex 的 skill、hook 安装和自动检查规则 |
| [API 参考](03-api.md) | HTTP 接口、MCP 工具、鉴权与审核 |
| [server](../server/README.md)、[console](../console/README.md) | 各组件的命令与开发说明；环境变量见 [server/.env.example](../server/.env.example) 和 [deploy/x2.env.example](../deploy/x2.env.example) |

## 设计

| 文档 | 内容 |
|---|---|
| [架构](02-architecture.md) | 组成、写入与读取流程、身份与权限 |
| [设计动机](01-design-rationale.md) | 要解决的问题和设计原则 |
| [决策记录](decisions/README.md) | 按主题维护的现行设计决策 |
| [路线图](06-roadmap.md) | 当前阶段与后续计划 |
| [console UI 规范](04-ui.md) | console 的技术栈、原则与验收 |
| [测试规范](05-testing.md) | 关键环节及输入输出 |

## 运行时提示词

[server/prompts/](../server/prompts/) 下的入库标准和审核、修订、合并提示词在运行时加载，属于代码的一部分，说明见 [server/README.md](../server/README.md#运行时提示词)。
