# 文档

第一次使用，从[本机试用](../README.md#本机试用)开始。准备一个真实的项目约定，用一个会话记下来，换一个会话再查回来。

## 使用

| 想做什么 | 从哪里开始 |
|---|---|
| 让 agent 自己配置连接 | [创建身份并委托 agent 接入](../README.md#接入-agent) |
| 为已接入的客户端安装、升级或卸载 hook | [客户端接入](../clients/README.md) |
| 检查为什么新会话找不到记忆 | [逐步检查连接、提交、审核和读回](../clients/AGENT_SETUP.md#3-验证) |
| 用脚本查记忆或写客户端 | [HTTP 和 MCP 示例](03-api.md#调用示例) · [API 契约](03-api.md) |

## 部署与运维

选一种部署方式，升级、备份和恢复时继续用对应的手册。

| 部署方式 | 安装 | 升级 | 备份与恢复 |
|---|---|---|---|
| Docker Compose | [启动容器](../deploy/docker/README.md) | [更新镜像](../deploy/docker/README.md#5-升级) | [备份](../deploy/docker/README.md#6-备份) · [恢复](../deploy/docker/README.md#7-恢复) |
| Linux 单机 | [安装服务](../deploy/README.md) | [更新服务](../deploy/README.md#升级) | [备份与恢复](../deploy/README.md#备份与恢复) |

两种方式共用[模型配置](../deploy/README.md#模型配置)和 [console 通知排查表](../deploy/README.md#运行中)。环境变量见 [server 示例](../server/.env.example)和 [Linux 部署示例](../deploy/x2.env.example)。

## 设计

想知道为什么由当前会话总结、为什么需要审核，先读[设计动机](01-design-rationale.md)。[架构](02-architecture.md)沿一次写入和读取介绍各组件的分工。具体取舍按问题查[决策记录](decisions/README.md)。

## 开发

- [server](../server/README.md) 说明如何启动开发环境、迁移数据库和运行测试。
- [console](../console/README.md) 列出开发与构建命令。界面行为、模板差异和验收要求见 [UI 规范](04-ui.md)。
- [测试规范](05-testing.md) 列出 server、console 和 clients 各自需要验证的结果。

## 运行时提示词

[提交流程和审核提示词](../server/prompts/)由 server 在运行时加载。修改这些文件会改变处理行为，维护前先看[入库标准与提示词版本](../server/README.md#运行时提示词)。
