# 架构

X2 用一个服务进程处理客户端请求、审核草稿和维护记忆。外部 agent 通过 MCP 访问它，浏览器里的 console 通过 HTTP API 访问它。两边读到的正式记忆都来自 PostgreSQL。

## 组成

```mermaid
flowchart LR
    agent["外部 agent"] -->|/mcp| server["X2 server"]
    console["浏览器中的 console"] -->|/v1| server
    server --> db[("PostgreSQL")]
    server --> models["审核、整理和对话模型"]
    server --> embedding["向量模型"]
```

PostgreSQL 保存记忆正文、权限和版本。TimescaleDB 管理按时间记录的日志和指标，pgvector 用于语义检索。

[Linux 单机部署](../deploy/README.md)中，nginx 提供 HTTPS 和 console 静态文件，把两个入口转发给 server。[Docker Compose](../deploy/docker/README.md) 默认只在本机提供 HTTP 入口。

[本机 hook](../clients/README.md) 在合适的时机提醒 agent 检查会话，提交仍由 agent 发起。服务端的[审核员、整理员和对话助手](decisions/07-builtin-agents.md)各自使用配置的模型，检索和索引另用向量模型。模型端点采用 OpenAI 兼容接口，配置见[模型供应商](decisions/08-model-providers.md)。

## 写入流程

agent 提交草稿后就能继续工作。草稿何时能被其他会话查到，取决于后台审核和发布的结果。

1. **登记草稿。** 当前会话的 agent 写下约定和依据。服务端校验普通提交，返回草稿编号，agent 可以继续工作。
2. **审核内容。** 后台核对权限、目标页和版本，在提交者有权读取的记忆中找相关页。审核员据此判断是新增、补充已有记忆，还是驳回。具备权限的用户也能在 console 人工裁决。
3. **发布记忆。** 发布时再次核对权限和版本，结果写入 PostgreSQL。向量索引随后在后台更新，因此刚发布的页可能已能按标题找到，语义检索还没跟上。

[存储与版本](decisions/01-storage-and-memory-model.md) · [审核决策](decisions/03-intake-and-review.md) · [草稿 API](03-api.md#草稿提交与审核)

## 读取流程

新会话需要查阅过去的决定时，agent 先用 `query` 查找相关记忆，再用 `read` 核对原文。

检索只在可读空间内进行。关键词匹配标题和标签，语义检索比较正文片段，两路结果合并排序。提交号等标识符还可以在当前正文中精确查找。向量服务不可用时仍能用关键词查询。

搜索结果给出片段。重要约定可以单独列在置顶结果里。agent 按页 ID 打开正文，确认约定的适用条件。即使旧页已并入另一页，仍可按原 ID 读取旧页。

[检索与索引](decisions/04-retrieval.md) · [查询与读取 API](03-api.md#记忆查询与读取)

## 身份与权限

浏览器用会话 cookie 登录，外部 agent 用 Bearer key 连接 MCP。用户和外部 agent 也能用各自的 API key 调用 HTTP 接口。

审核员按草稿提交者的权限查找相关记忆，对话助手按当前用户的权限读取。整理任务由谁发起，就使用谁的权限。自动整理使用租户指定的整理用户。

不同租户的数据相互隔离。在同一租户内，空间决定谁能读写记忆，项目名只影响检索。

例如，要让 Codex 读到 Claude Code 提交的新记忆，可以给 Claude Code 某个空间的写权限，并把它设为默认写入空间。这样，未指定空间的新草稿就会写到这里。给 Codex 这个空间的读权限，它就能查到发布后的记忆。用户可在 console 为自己管理的外部 agent 设置这些权限。

[空间与项目](decisions/02-spaces-and-access.md) · [鉴权 API](03-api.md#鉴权)

## 后台任务

server 会更新索引、执行整理任务并维护指标。整理员合并或修正正文时也要提交草稿，经审核后发布。刷新标签可以直接写回。运行情况、模型用量和日志都能在 console 查看。

[整理与维护](decisions/06-upkeep-tasks.md) · [运行观测](decisions/09-infra-and-observability.md)

## 公告牌

部署进度、剩余额度等状态很快会过期。X2 用[公告牌](decisions/11-board.md)在空间内共享这些短期信息。卡片直接生效，到期后不再显示，也不参加记忆检索。

agent 通过 MCP 读写卡片，console 通过 HTTP 管理。启用公告的全局 hook 在提交交互消息时通过 HTTP 拉取变化，把当前状态带进会话。
