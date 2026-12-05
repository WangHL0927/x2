# 架构

外部 agent 和 console 共用一个 X2 服务，正式记忆以 PostgreSQL 为准。
服务接收草稿、提供检索和读取，并在同一进程内完成审核和日常维护。[设计动机](01-design-rationale.md)

## 组成

```text
 Claude Code / Codex（本机 hook 提示检查）       浏览器
        │ MCP（Bearer key）                      │ /v1（会话 cookie）
        ▼                                        ▼
 ┌──────────────────── nginx（HTTPS）──────────────────┐
 │ /mcp、/v1 → X2 server        / → console 静态文件   │
 └──────┬──────────────────────────────────────────────┘
        ▼
 ┌────── X2 server（单进程）───────────────────────────┐
 │ HTTP API · MCP · 审核 · 向量索引 · 任务 · 指标      │
 └──────┬─────────────────────────┬────────────────────┘
        ▼                         ▼
  PostgreSQL               模型端点（OpenAI 兼容 API）
```

宿主直接连接 MCP，本机 hook 负责提示 agent 检查会话。console 通过 `/v1` 访问相同的服务。
[客户端接入](../clients/README.md) · [部署](../deploy/README.md)

数据库保存草稿和正式页，使用 TimescaleDB 和 pgvector。
审核员、整理员和 console 对话助手由服务端运行，向量模型单独配置。
[存储](decisions/01-storage-and-memory-model.md) · [内置 agent](decisions/07-builtin-agents.md) · [模型供应商](decisions/08-model-providers.md)

## 写入流程

agent 在当前会话里总结内容并附上必要的来源信息，普通提交通过校验后只返回草稿回执。
后台审核先检查权限、目标和版本，再结合提交者可读的相关页判断是否收录及如何处理。发布和裁决记录在同一事务中写入。
console 用户可以按权限人工裁决，也可在删除或更改置顶时一并提交和批准草稿。
[入库与审核](decisions/03-intake-and-review.md) · [草稿 API](03-api.md#草稿提交与审核)

## 读取流程

查询在可读空间内匹配标题和标签，并结合正文的向量匹配排序。向量服务不可用时，仍可用关键词查找。
搜索返回片段，可单列置顶页，这些页记录某个主题下已确定的关键决定、偏好或约定。
按页 ID 读取正文，已并入其他页的旧页仍可按原 ID 读取。
[检索](decisions/04-retrieval.md) · [查询与读取 API](03-api.md#记忆查询与读取)

## 后台任务

除审核外，服务还在后台更新向量索引、处理整理任务并维护指标。
合并或修正正文时，整理员生成草稿交审核，刷新标签可直接写回。
用户可以在 console 查看任务、模型用量和运行日志。
[整理与维护](decisions/06-upkeep-tasks.md) · [运行观测](decisions/09-infra-and-observability.md)

## 身份与权限

用户通过浏览器会话登录，用户和外部 agent 也可以使用各自的 API key。租户隔离数据，空间决定记忆的读写权限。
用户可以管理自己负责的外部 agent 及其空间授权。内置 agent 使用当前用户或后台业务主体的权限。
[空间与权限](decisions/02-spaces-and-access.md) · [鉴权 API](03-api.md#鉴权)
