# 变更记录

本文件记录 X2 面向使用者的重要变化。格式遵循 [Keep a Changelog 1.1.0](https://keepachangelog.com/zh-CN/1.1.0/)，版本号遵循 [语义化版本 2.0.0](https://semver.org/lang/zh-CN/spec/v2.0.0.html)。

## [Unreleased]

### 新增

- 在控制台「观测 → 日志 → 查询记录」展开一条查询，可查看是否传入项目名、是否匹配，以及匹配到的项目。详见[记忆查询与读取](docs/03-api.md#记忆查询与读取)。

### 修复

- 新草稿推翻旧页内容时照常发布，不再因冲突驳回。系统会给同空间的旧页记录冲突反馈，并尝试自动修正。修正稿发现其他页也过时时同样照常发布，但只记录反馈。此前已驳回的草稿不会自动重审。详见[裁决与发布](docs/03-api.md#裁决与发布)。

- 单页修正发现整页已失效时，可以提交删除草稿，AI 审核须确认有其他页完整覆盖，或引用同空间另一页的原文，才会删除。删除后无法在控制台恢复。

- 反馈纠错或其他编辑先更新目标页时，自动合并会从原稿重新审核，避免遗漏尚未写入的内容。最多重审两次。升级时需运行迁移 `0008_merge_retries.sql`。此前已驳回的草稿不会自动重审。

## [0.6.0] - 2026-12-16

从 0.5.0 升级时，按[部署说明](deploy/README.md#升级)或 [Docker 升级说明](deploy/docker/README.md#5-升级)执行迁移 `0007_page_reviews.sql`，先更新服务端，再更新控制台。重新连接 MCP 后即可使用项目提示。如需使用本版的 hook 修复，请按[客户端升级说明](clients/README.md#升级)重新运行安装器。

### 新增

- 可按提交号、问题编号和错误码等精确查找记忆正文。混合查询时优先显示精确命中，摘要定位到匹配处。提问中带有 `#417` 这样的编号时，仅在指定项目内优先匹配编号。
- MCP `query` 新增可选项目名 `project`。MCP 和 REST 指定项目后，只单列当前项目和通用的置顶规则，其他项目的规则仍可在普通结果中找到。

- 记忆详情支持查看关联原因、预览和沿阅读路径返回。`/page/related` 可选传入 `include_reason: true`，默认响应不变。

- 桌面草稿列表可按审核状态切换并连续查看。合并稿可逐页核对原文和归档范围，`/draft/get` 对有权改判的 AI 驳回整理稿也返回 `consolidate_pages`。审核出错时可人工处理。

- 记忆检索标记匹配词，合并整理前可对照原文并调整选择。

- 桌面记忆库支持分栏阅读、方向键切换、返回原结果和一键打开详情。从记忆提问保留新对话未发送的内容。

- 编辑记忆时会核对登录账号。`POST /draft/submit` 新增可选字段 `expected_user_id`，账号不匹配返回 409 `session_changed`。先更新服务端，再更新控制台。MCP 公告工具也支持 `create_only`。

- 记忆详情可直接编辑标题和正文，预览排版并核对本次修改。未发布的修改在本机保留 7 天，同一标签页刷新后自动恢复。保存时直接批准，版本冲突时保留输入。桌面端可在右栏跳转章节。

- 对话可按标题搜索所有未归档会话（`POST /conversation/list` 增加可选 `q`，先更新服务端）。可查看每轮读取和命中的记忆，从原文反馈后返回。输入按会话暂存至刷新，归档前需确认，断流会重新核对会话状态。

- 公告牌新建时使用 `POST /board/set` 的可选字段 `create_only: true`，同空间有同键生效公告时返回 409 `board_card_exists`。旧调用仍可覆盖同键公告。先更新服务端，再更新控制台。

- 从后台任务和异常通知可查看对应任务的日志。`POST /log/list` 在 `job` 流的 `job_finished` 类型下支持按 `worker` 筛选。

- 从头像进入账户，从项目名称打开相关记忆。内置 Agent 回放保留会话分页，手机可单列查看历史公告和各类日志。

- [通知中心](docs/04-ui.md#通知中心)分开列出记忆待办和系统问题。审核异常可直达出错草稿，首页可单独移除筛选。首条记忆发布后，即使其他草稿仍在审核，空库也会自动更新。

- [记忆统计](docs/04-ui.md)可直达冷门页、无标签页和按原词重新搜索。查询表现显示评价样本量，手机可直接阅读零命中明细和访问日志。`POST /memory/query` 新增可选布尔筛选 `cold`、`untagged`。

- 控制台提供[首次接入引导](docs/04-ui.md#首次接入)，新建 Agent 后可直接管理。安装器预演同时显示软链接解析后的目标路径。

- 可从记忆库和正文[带着问题进入对话](docs/04-ui.md#从记忆提问)。首页直达待处理草稿与失败任务，记忆详情集中显示来源与版本，草稿可直达来源任务。

- 空间可写用户可在记忆详情[确认无需改动](docs/03-api.md#页面复核)。待复核列表和计数只显示未处理事项，新问题可再次触发复核。新增 `POST /page/review/confirm`、`review_stale` 和用户查询、详情的复核字段。升级前执行数据库迁移 `0007_page_reviews.sql`。

- console 的记忆库和详情可查看待复核原因并直达对应整理任务。提交整理后可跟踪本次任务，手机上可收起筛选、单列浏览任务。HTTP 用户接口新增可选任务回执和最近一次整理结果，默认写入响应保持不变。[界面](docs/04-ui.md#整理任务) · [接口](docs/03-api.md#任务队列)

### 修复

- 外部 Agent 的自有空间和全局空间显示固定读写权限，避免误设为只读。

- 客户端路由块使用 `--mcp-server` 指定的配置名。Cursor 重装或卸载时会清理安装器为旧配置名生成的 hook。[客户端接入](clients/README.md)
- Codex hook 能识别直接输出 MCP 提交回执内容的调用，避免在草稿已收到时再次安排入库检查。

## [0.5.0] - 2026-12-10

从 0.4.0 升级：按[部署说明](deploy/README.md#升级)或 [Docker 升级](deploy/docker/README.md#5-升级)升级服务，没有新迁移。客户端无需重装。

### 变更

- 合并整理草稿不再转为待人工：审核员拿不准、或通过时标出重复或冲突，一律驳回，任务进入冷却。已在待人工的草稿不受影响，可在 console 处理或送回重审。[入库与审核](docs/decisions/03-intake-and-review.md)（#27）
- console 草稿详情在 AI 裁决带冲突或重复时显示裁决卡片，列出冲突页与重复页。（#27）
- 人工发起单页修正时 `instruction` 可省略，省略时按该页当前版本带说明的质量反馈修正；`/page/get` 新增 `noted_quality_feedback`。console 整理弹窗列出该页的反馈类型，有带说明的反馈时指令可留空。[任务队列](docs/03-api.md#任务队列)（#27）
- 整理任务仅因发布冲突或规则判定的冲突触发重排。系统入队时，同一分组的最新任务已有无需修改或非冲突判断类驳回标记，且成员与版本相同，就跳过入队。过期标记也生效，技术性驳回会清除标记。[整理与维护任务](docs/decisions/06-upkeep-tasks.md#触发与防循环)（#27）
- 任务条目新增 `draft_count`，console 在累计产稿超过一份时显示总数，并按接口权限标记显示重试和放弃操作。[任务队列](docs/03-api.md#任务队列)（#27）
- `/draft/list` 新增 `filters.attention` 和摘要字段 `review_error`，`/status/get` 的草稿统计新增 `counts.attention`。console 草稿默认显示待人工和审核出错的待审稿。[草稿提交与审核](docs/03-api.md#草稿提交与审核)（#27）
- `/draft/get` 新增 `review_retry_at`、`review_judgment_failures` 和 `review_judgment_limit`，console 草稿详情显示审核失败次数和下次可重审时间。[草稿提交与审核](docs/03-api.md#草稿提交与审核)（#27）

## [0.4.0] - 2026-12-09

从 0.3.0 升级：按[部署说明](deploy/README.md#升级)或 [Docker 升级](deploy/docker/README.md#5-升级)升级服务，会执行迁移 `0004_rerank_config.sql`、`0005_drop_rerank_config.sql`、`0006_embedding_min_similarity.sql`。设置过 `RETRIEVAL_MIN_SIMILARITY` 的部署，升级后须在 console 的向量配置里重新填写相似度下限。客户端无需重装。

### 变更

- MCP 与 API 首次写入带说明的质量反馈可触发当前版本的修正任务。每日整理使用相关性反馈刷新标签，并优先保留在检索中被更多会话标为有用的合并目标页。[整理与维护任务](docs/decisions/06-upkeep-tasks.md)（#22）
- MCP 查询和 console 搜索中，向量查询可用且页已按当前模型索引时，只靠关键词命中的页须匹配至少两个不同的查询词。单词查询匹配该词即可。[检索规则](docs/decisions/04-retrieval.md)（#21）
- 相似度下限从 `RETRIEVAL_MIN_SIMILARITY` 移到 console 的向量配置。升级执行迁移 `0006_embedding_min_similarity.sql`。此前通过环境变量设置过下限的部署，升级后须在 console 重新填写才能继续启用该下限。环境变量已失效。[向量配置](docs/decisions/08-model-providers.md)（#21）

## [0.3.0] - 2026-12-07

从 0.2.0 升级：先按[部署说明](deploy/README.md#升级)或 [Docker 升级](deploy/docker/README.md#5-升级)升级服务，会执行新迁移 `0003_board_cursor_host.sql`；再按[客户端升级](clients/README.md#升级)在各台机器重跑安装器。

### 新增

- [Docker Compose 部署方式](deploy/docker/README.md)，支持本机试用和单机部署。（#13）
- 接入 Cursor（Grok Build）桌面端：安装器支持 `--global --host cursor`，在 Agents Window 逐轮注入公告，并按轮数和关键词安排入库检查；公告地址和凭据取自 `~/.cursor/mcp.json` 的同一 MCP 条目。`POST /v1/board/delta` 接受 `host: cursor`。Grok Bot、grok.com 与 Cursor 云端 agent 可通过账号级自定义连接器接入 MCP。[客户端接入](clients/README.md) · [公告牌 API](docs/03-api.md#公告牌)（#14）
- 客户端升级步骤。[客户端升级](clients/README.md#升级)（#16）

### 修复

- 公告牌全部失效后，hook 注入“当前没有公告”并确认版本，不再让会话保留已失效的公告。[公告牌注入](clients/README.md#公告牌注入)（#15）

## [0.2.0] - 2026-12-07

从 0.1.0 升级：按[部署说明](deploy/README.md#升级)升级服务，会执行新迁移 `0002_board.sql`；各客户端机器清理旧 skill 后重新运行安装器（需要公告注入时加 `--url`）。

### 新增

- 公告牌：高频、短时的状态同步，比记忆更轻，每张卡必须设有效期。MCP 新增 `board` 工具，HTTP 提供列表、写入、删除和会话增量，console 新增「公告牌」页面（当前卡片、新建编辑、删除、历史）。全局安装时用 `--url` 启用公告注入，新会话先收到全部公告，之后只收到变化。[API](docs/03-api.md#公告牌) · [接入](clients/README.md#公告牌注入)（#9）
- console 支持简体中文和英语，右上角新增语言切换和 GitHub 入口，登录页也可切换语言。（#11）

### 变更

- 自动入库检查改为在同一会话的下一条用户消息中静默注入，界面上不再显示钩子文字和状态提示。（#3）
- 入库说明统一由服务端提供：MCP 发现说明及 `submit` 工具说明要求每个会话首次提交前调用 `intake_standard`，获取提交流程和入库标准。（#1）

### 移除

- 客户端入库 skill。从 0.1.0 升级时需[手工清理旧 skill](clients/README.md#升级)，并重新运行安装器。（#1）

### 修复

- console 公告牌空间筛选框过窄导致选项被截断，空间名称与记忆库统一显示。（#10）

## [0.1.0] - 2026-12-06

初始版本。
