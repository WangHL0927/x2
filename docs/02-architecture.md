# 架构

本文描述当前实现的组成和数据流。设计原则见[设计动机](01-design-rationale.md)，各项取舍见[决策记录](decisions/README.md)。

## 组成

```text
 Claude Code / Codex                         浏览器
  ├─ x2-intake skill                           │
  └─ 本机 hook（clients/）                     │ cookie 会话
        │ MCP（Bearer key）                     │
        ▼                                       ▼
 ┌──────────────── nginx（HTTPS） ─────────────────┐
 │   /mcp、/v1 → X2 server        / → console 静态文件 │
 └──────────────────────────────────────────────────┘
        │
 ┌──────▼─────────────── X2 server（单进程）──────────┐
 │  HTTP API (/v1)  ·  MCP (/mcp)                      │
 │  审核  ·  向量索引  ·  任务队列  ·  指标         │
 └──────┬───────────────────────────┬─────────────────┘
        │                           │
   PostgreSQL（事实来源）        审核与 embedding 模型（OpenAI 兼容 API）
```

| 组件 | 位置 | 职责 |
|---|---|---|
| server | `server/` | Fastify 提供 HTTP API 和 MCP；同一进程内运行审核、向量索引、任务队列和指标循环，并提供流式对话。所有写入都经过 server |
| 数据库 | PostgreSQL + TimescaleDB + pgvector | 唯一的事实来源，结构见 `server/migrations/` |
| console | `console/` | 静态单页应用，通过 `/v1` 访问 server |
| 客户端 | `clients/` | 为 Claude Code 和 Codex 安装入库 skill 与本机 hook，hook 不联网、不调用模型 |
| 部署模板 | `deploy/` | systemd、nginx 和环境变量模板 |

### server 代码结构

`server/src` 按业务能力分目录（[代码组织](decisions/10-code-and-dependencies.md)）。目录内部的文件平铺，不分层。依赖只能朝下，跨目录只能引用对方的 `index.ts`，由 `npm run lint` 里的 `scripts/check-deps.ts` 检查。

| 层 | 目录 | 内容 |
|---|---|---|
| 0 | `shared/` | 数据库、错误、公共输入、配置、跨目录共用的 SQL 状态判断（`sql.ts`）、迁移、日志·指标·定时任务（`infra/`） |
| 1 | `ai/` | 模型供应商与配置、模型调用、通用工具循环、提示词、模型用量、向量化 |
| 2 | `access/` | 登录、会话、权限、agent 与 key、模型配置接口，请求上下文 `Context` |
| 3 | `catalog/` · `tasks/` | 项目与空间；后台任务队列本身 |
| 4 | `memory/` | 检索、读取、Agent 只读工具、反馈、标签、向量索引 |
| 5 | `intake/` | 草稿提交、审核员运行与裁决、发布与合并 |
| 5 | `agent/` | 流式对话、长会话压缩、内置 Agent 会话查询 |
| 6 | `upkeep/` | 整理：扫描碎片、执行任务 |
| 7 | `observe/` | 运行状态、通知、日志查询 |

各业务模块通过 `routes.ts` 注册自己的 `/v1` 接口。`main.ts` 负责组装服务、鉴权、响应封装和启动 worker，`mcp.ts` 负责 MCP 协议转接。命令行入口在 `server/scripts/`。数据库结构的起点是 `migrations/0001_baseline.sql`（[存储与迁移](decisions/01-storage-and-memory-model.md)）。console 的接口类型 `console/src/api/types/` 按同样的目录名拆分。

## 写入流程

1. **端侧总结**：本机 hook 在出现确认、纠正等信号或累计一定轮数后，让 agent 在当前会话里按入库标准检查一次（见 [clients/README.md](../clients/README.md)）。agent 决定提交时，通过 MCP `submit` 提交草稿，附上来源类型和来源定位，创建时给出建议标签。
2. **同步校验**：server 只做鉴权、必填字段、枚举、长度、空间权限和幂等检查，草稿以 `pending` 落库并立即返回回执。
3. **后台审核**：审核 worker 按 `REVIEW_INTERVAL_MS` 分批处理草稿。服务端先校验权限、目标与版本，不合格的草稿直接驳回；合格草稿由内置审核员判断。提交者的 `explicit` 与证据不能直接放行，console 用户可按权限直接裁决。整理草稿由审核员在会话中逐页对照。停用提交者的待审草稿直接驳回，不调用模型。
4. **发布**：通过的草稿在同一事务写正式页和标签。标签变动单独审计，用户在 console 编辑标签时可锁定。页面保留版本计数 `rev` 和最近一次改动的 `draft_id`，审核者、版本和理由记入审计。合并与取代生成后续更新草稿，再独立审核。
5. **重试**：暂时失败的草稿退避重试。判断类、容量或额度类错误累计三次时按 `ai_failed` 驳回。配置错误与临时错误不计入，留在待审按封顶 1 小时的指数退避一直重试，错误原因保留在 `review_error`。待人工的草稿可以人工裁决或重新送审。

## 内置 Agent

- 每个租户有 `reviewer`、`curator` 和 `assistant`，各带一份 `agent_profile`。审核员负责草稿审核、修订、合并正文与整理稿审核。整理员执行整理和修正任务。对话助手负责 console 对话。各 Agent 的模型在各自详情页配置。默认提示词来自 `server/prompts/`。配置版本记录在运行上。
- 一份草稿或一个任务各对应一条 `conversation`，每次尝试新增一条 `agent_run`。模型输入、回复和工具结果逐条保存。内置 Agent 与对话使用同一个工具循环。审核员收到草稿、目标页和相关页清单及标签词表，以提交者身份使用 `query` 和 `read`，访问日志来源为 `review`。普通草稿正文是否随输入提供按模型上下文窗口估算；超过预算的草稿及所有整理稿提供小节目录，正文通过 `read_draft` 分段读取。整理员先收到任务页清单、目标及适用的修正说明、反馈和上次驳回理由，以及标签词表，以任务主体身份读取正文，日志来源为 `curate`。工作目录存于 `agent_file`，按会话隔离并跨运行保留。续跑的输入附文件清单，回放按路径显示可展开的文件。两者的检索均不计入 `page_recalls`。
- 裁决通过 `submit_verdict` 提交，引用限于初始清单及本次运行通过 `query` 或 `read` 实际获得的页。修订和合并阶段在本次运行内追加输入，共用请求额度 `max_requests` 和 30 分钟时限。最后一次请求仅提供当前阶段的结束工具。可通过 `preview_assembly` 预览工作目录中拼接的正文，再调用 `submit_revision` 或 `submit_merge` 提交有序的 `sections`，也可直接提交至多 8,000 字的 `body`。写回事务同时校验运行租约、草稿状态、目标版本和写权限并记录裁决。
- 运行期间按定时器续租运行租约。下一轮扫描将过期运行标为 `interrupted`，再按草稿或任务各自的重试规则重新运行。重试沿用会话，从新输入和文件清单开始。模型请求达到按上下文窗口推算的阈值时，可省略保留轮次之前的 `read`、`read_draft` 和 `query` 结果，阈值与保留轮次见[内置 agent 的预算](decisions/07-builtin-agents.md#决定)，回放仍保留完整消息。模型用量按运行 ID 记录，用途为 `review`、`revise`、`merge`、`consolidate` 或 `correct`。
- console 在设置中显示内置 Agent 的模型配置、提示词和会话列表，也可从草稿或整理页打开回放。只有能读取处理对象所在空间的用户可以读取会话，涉及不可读空间的消息按运行隐藏。设计见[内置 Agent](decisions/07-builtin-agents.md)。

## 模型供应商

- `model_provider` 与 `embedding_config` 按租户隔离，每个租户最多一份向量模型配置。供应商密钥用环境变量 `X2_SECRET_KEY` 作为 AES-256-GCM 主密钥加密，接口只返回密钥提示。管理接口仅用户主体可用。
- 三个内置 Agent 的供应商、模型和超时存于各自的 `agent_profile`；打标签使用整理员的模型。向量模型单独配置，只有向量配置缓存 30 秒。缺少审核或向量配置时，需要模型的草稿留在待审并退避重试。

## 读取流程

- MCP `server/discover` 下发固定的查询、读取和入库指引，入库标准由 `x2-intake` skill 携带。置顶不在开局下发，查询命中时单独返回。
- `query` 在可见空间内检索。应用侧归一化、切词后匹配标签与标题，向量路按页取最相似的分片。两路在筛选后各取前 50 页并按 RRF 融合。console 可按项目筛选，项目只来自提交者显式填写。
- `read` 按 ID 读取当前页并支持按字符续读。服务端按草稿可见性展示来源。console 还读取证据和页级反馈。
- 被并入的页仍可按 ID 读取。可见时返回并入目标，归档页正文与读取归属保持在原 ID。查询和浏览只返回有效页。
- 查询与读取异步写入 `log_access`，记录实际返回版本，供反馈归属和使用统计。访问日志默认保留 180 天，见 [基础设施与观测](decisions/09-infra-and-observability.md)。

## 向量索引

- worker 按页切分 Markdown，由 `page_chunk` 保存分片向量。模型名和维度标记在页上，模型切换后索引重新计算。
- 旧版本向量可暂时参与排序，摘要取当前正文。embedding 未配置时向量 worker 跳过本轮。整批失败时退避最长 10 分钟，单页拒绝只计入该页的失败次数。建索引期间使用 session 级 advisory lock，外发不占用事务，写回事务复核页面版本。
- 自动审核用草稿标题与正文开头的向量找相关页，仅将页面清单加入审核输入。审核写回时复核草稿空间、目标页、合并目的页和修订目的空间。具体规则见 [检索](decisions/04-retrieval.md)。

## 任务队列

- `task` 记录整理、修正和标签刷新。console、发布钩子、人工质量反馈和每日扫描共用 `enqueueTask()`。同空间的入队串行校验，改正文的任务和未终结的草稿按涉及的页去重。
- `task-worker.ts` 按顺序领取任务。领取更新 10 分钟的租约和单调递增的代次。模型调用在事务之外运行，期间每 2 分钟续租。写回事务复核代次、租约、权限与页版本，再原子写入草稿或标签。最多尝试 3 次。
- 系统按有写权的租户整理用户扫描候选，按空间和 kind 对当前模型的分片取最高余弦相似度。扫描先用只读查询形成分组，最多 30 页的合格组在独立的短事务内逐组尝试入队。报告记录跳过的组及原因。内容快照未变时，模型返回无需修改或生成草稿被驳回触发 7 天冷却。
- 整理员可先用 `preview_assembly` 分段预览拼接正文，再以 `submit_consolidation` 或 `submit_correction` 提交有序文件路径 `sections`，也可直接提交不超过 8,000 字的 `body`。写回事务校验运行租约后，由 worker 分别生成 `consolidate` 或 `update` 草稿，`no_change` 直接结束任务。审核员根据原页清单和整理稿小节目录，用 `read` 和 `read_draft` 逐页核对。通过时在同一写事务重新验证整组，更新目标，取项目并集，归档并展平被并入页的指向。标签刷新经单次模型调用后直接写入，已锁标签只追加，快照不匹配时结束。
- 程序入口、默认值和权限规则见 [整理与维护任务](decisions/06-upkeep-tasks.md)。

## 运行状态

- review、index、task 和 metrics 在进程内记录每轮的开始、结束与错误。服务端根据心跳、积压及失败等信号生成需要处理的通知。
- 派生指标随事件写入更新。指标 worker 每小时按保留期清理日志和指标，并检查是否需要补写昨天按空间保存的 UTC 记忆库健康快照。
- 模型调用日志及 token 指标带供应商名称。用户可在 console 查看服务、模型用量、记忆库健康及检索效果的 UTC 趋势，模型看板可按供应商区分。看板与指标口径见[基础设施与观测](decisions/09-infra-and-observability.md)。

## 身份与权限

- 外部主体分为用户和外部 agent，各持有自己的 key。用户还可用用户名密码登录 console。内置 Agent 由租户的自动化用户管理，无 key 或独立空间权限。
- 权限只按空间判断，所有读写经过同一个空间可见性入口，租户过滤也在此完成。
- 用户管理自己负责的外部 agent：创建、授权、设置默认空间、签发和吊销 key。

当前模型见 [存储与记忆模型](decisions/01-storage-and-memory-model.md)和[空间、权限与项目](decisions/02-spaces-and-access.md)。

## 尚未实现

- 通用页间关系（冲突、依赖链接）和团队成员关系。
- agent 协作层：运行环境、任务、控制权交接、agent 之间的消息和通知，见[路线图](06-roadmap.md#阶段二agent-协作)。
