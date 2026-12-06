# 变更记录

本文件记录 X2 面向使用者的重要变化。格式遵循 [Keep a Changelog 1.1.0](https://keepachangelog.com/zh-CN/1.1.0/)，版本号遵循 [语义化版本 2.0.0](https://semver.org/lang/zh-CN/spec/v2.0.0.html)。

## [Unreleased]

- console 支持简体中文和英语，右上角新增语言切换和 GitHub 入口，登录页也可切换语言。
- 新增限时公告牌。MCP 新增 `board` 工具，HTTP 提供列表、写入、删除和会话增量，console 新增公告牌页面。全局 hook 可通过 `--url` 启用公告注入。[API](docs/03-api.md#公告牌) · [接入](clients/README.md#公告牌注入)

- 移除客户端入库 skill。MCP 发现说明及 `submit` 工具说明要求每个会话首次提交前调用 `intake_standard`，获取提交流程和服务端入库标准。升级时[手工清理旧 skill](clients/README.md#从旧版升级)。（`9d284f9`）
- 自动入库检查改为在同一会话的下一条用户消息中静默注入，移除 `statusMessage` 状态提示。（`496df95`）

## [0.1.0] - 2026-12-06

初始版本。
