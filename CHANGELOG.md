# 变更记录

本文件记录 X2 面向使用者的重要变化。格式遵循 [Keep a Changelog 1.1.0](https://keepachangelog.com/zh-CN/1.1.0/)，版本号遵循 [语义化版本 2.0.0](https://semver.org/lang/zh-CN/spec/v2.0.0.html)。

## [Unreleased]

### 新增

- [Docker Compose 部署方式](deploy/docker/README.md)，支持本机试用和单机部署。
- 安装器支持 `--global --host cursor`，为 Cursor 桌面端 Agents Window 安装公告注入和记忆检查 hook。[客户端接入](clients/README.md)
- `POST /v1/board/delta` 接受 `host: cursor`，数据库由 `0003_board_cursor_host.sql` 更新宿主约束。[公告牌 API](docs/03-api.md#公告牌)

### 修复

- 公告牌全部失效后，hook 注入“当前没有公告”并确认版本，不再让会话保留已失效的公告。[公告牌注入](clients/README.md#公告牌注入)

## [0.2.0] - 2026-12-07

从 0.1.0 升级：按[部署说明](deploy/README.md#升级)升级服务，会执行新迁移 `0002_board.sql`；各客户端机器清理旧 skill 后重新运行安装器（需要公告注入时加 `--url`）。

### 新增

- 公告牌：高频、短时的状态同步，比记忆更轻，每张卡必须设有效期。MCP 新增 `board` 工具，HTTP 提供列表、写入、删除和会话增量，console 新增「公告牌」页面（当前卡片、新建编辑、删除、历史）。全局安装时用 `--url` 启用公告注入，新会话先收到全部公告，之后只收到变化。[API](docs/03-api.md#公告牌) · [接入](clients/README.md#公告牌注入)（#9）
- console 支持简体中文和英语，右上角新增语言切换和 GitHub 入口，登录页也可切换语言。（#11）

### 变更

- 自动入库检查改为在同一会话的下一条用户消息中静默注入，界面上不再显示钩子文字和状态提示。（#3）
- 入库说明统一由服务端提供：MCP 发现说明及 `submit` 工具说明要求每个会话首次提交前调用 `intake_standard`，获取提交流程和入库标准。（#1）

### 移除

- 客户端入库 skill。从 0.1.0 升级时需[手工清理旧 skill](clients/README.md#从旧版升级)，并重新运行安装器。（#1）

### 修复

- console 公告牌空间筛选框过窄导致选项被截断，空间名称与记忆库统一显示。（#10）

## [0.1.0] - 2026-12-06

初始版本。
