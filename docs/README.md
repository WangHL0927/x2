# 文档

从这里查找 X2 的部署、接入、调用和设计文档。

## 使用

| 文档 | 内容 |
|---|---|
| [开发模式](../README.md#开发模式) | 本机以开发模式启动 server 和 console |
| [Docker Compose 部署](../deploy/docker/README.md) | 本机试用或单机部署、升级、备份与恢复 |
| [部署](../deploy/README.md) | 单机部署、升级、备份与恢复 |
| [客户端接入](../clients/README.md) | Claude Code 与 Codex 的 hook 安装和自动检查规则 |
| [脚本与自写客户端](03-api.md#调用示例) | HTTP 与 MCP 调用示例、鉴权及接口参考 |
| [server](../server/README.md)、[console](../console/README.md) | 各组件的命令与开发说明；环境变量见 [server/.env.example](../server/.env.example) 和 [deploy/x2.env.example](../deploy/x2.env.example) |

## 设计

| 文档 | 内容 |
|---|---|
| [架构](02-architecture.md) | 组成、写入与读取流程、身份与权限 |
| [设计动机](01-design-rationale.md) | 会话内总结、对照审核及其代价 |
| [决策记录](decisions/README.md) | 按主题维护的现行设计决策 |
| [console UI 规范](04-ui.md) | console 的布局、原则与验收 |
| [测试规范](05-testing.md) | 关键环节及输入输出 |

## 运行时提示词

[server/prompts/](../server/prompts/) 下的入库标准和审核、修订、合并提示词在运行时加载，属于代码的一部分，说明见 [server/README.md](../server/README.md#运行时提示词)。
