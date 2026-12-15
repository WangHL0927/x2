# 架构

外部 agent 和 console 共用一个 X2 服务，正式记忆以 PostgreSQL 为准。
服务接收草稿、提供检索和读取，并在同一进程内完成审核和日常维护。[设计动机](01-design-rationale.md)

## 组成

- **Claude Code / Codex** 用 Bearer key 请求 `/mcp`，本机 hook 提示检查会话。[客户端接入](../clients/README.md)
- **浏览器** 加载 console 静态文件，用会话 cookie 请求 `/v1`。
- **nginx** 在单机部署中提供 HTTPS 和静态文件，将 `/mcp` 与 `/v1` 转发到 X2 server。[部署](../deploy/README.md)
- **X2 server** 连接 PostgreSQL（含 TimescaleDB、pgvector）和配置的 OpenAI 兼容模型端点。审核员、整理员和对话助手在服务端运行，向量模型单独配置。

[存储](decisions/01-storage-and-memory-model.md) · [内置 agent](decisions/07-builtin-agents.md) · [模型供应商](decisions/08-model-providers.md)

## 写入流程

agent 在当前会话里总结内容并附上必要的来源信息，普通提交通过校验后只返回草稿回执。
后台审核先检查权限、目标和版本，再结合提交者可读的相关页判断是否收录及如何处理。
console 用户可以按权限人工裁决。
[入库与审核](decisions/03-intake-and-review.md) · [草稿 API](03-api.md#草稿提交与审核)

## 读取流程

查询在可读空间内匹配标题和标签，并结合正文的向量匹配排序。提交号等标识符还会在当前正文里精确查找。向量服务不可用时，仍可用关键词查找。
搜索返回片段，可单列置顶页，这些页记录某个主题下已确定的关键决定、偏好或约定。
按页 ID 读取正文，已并入其他页的旧页仍可按原 ID 读取。
[检索](decisions/04-retrieval.md) · [查询与读取 API](03-api.md#记忆查询与读取)

## 公告牌

公告牌按空间共享有到期时间的短状态。Agent 通过 MCP 读写，console 通过 HTTP 管理，配置了服务地址的全局 hook 在交互提示词提交时通过 HTTP delta 拉取并注入。[公告牌](decisions/11-board.md)

## 后台任务

除审核外，服务还在后台更新向量索引、处理整理任务并维护指标。
合并或修正正文时，整理员生成草稿交审核，刷新标签可直接写回。
用户可以在 console 查看任务、模型用量和运行日志。
[整理与维护](decisions/06-upkeep-tasks.md) · [运行观测](decisions/09-infra-and-observability.md)

## 身份与权限

用户通过浏览器会话登录，用户和外部 agent 也可以使用各自的 API key。租户隔离数据，空间决定记忆的读写权限。
用户可以管理自己负责的外部 agent 及其空间授权。内置 agent 使用当前用户或整理用户的权限。
[空间与权限](decisions/02-spaces-and-access.md) · [鉴权 API](03-api.md#鉴权)
