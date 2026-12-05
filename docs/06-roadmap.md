# 路线图

## 阶段一：共享记忆（当前）

范围：

- **记忆模型**：正式页、版本、草稿，见 [存储与记忆模型](decisions/01-storage-and-memory-model.md)；归属（租户、空间、项目）见 [空间、权限与项目](decisions/02-spaces-and-access.md)。
- **存储**：PostgreSQL 作为事实来源。
- **API 和 MCP**：唯一的写入入口，带鉴权。对 agent 开放[五个工具](03-api.md#mcp)。
- **草稿与审核**：草稿提交接口、按入库标准的后台审核、处理异常草稿的人工审核入口和审核记录。
- **端侧触发**：本机 hook 在合适的时机提示 agent 总结，见[入库与审核](decisions/03-intake-and-review.md)。
- **web console**：浏览、检索、查看来源、审核、管理与[对话](decisions/07-builtin-agents.md#决定)。

上述范围已实现。

### 上线后迭代

- [x] **草稿列表减重**：`/draft/list` 只返回摘要，由服务端搜索和分页。console 打开草稿时用 `/draft/get` 取详情。实现见[服务端列表和详情](../server/src/intake/drafts.ts)、[console 列表请求](../console/src/pages/Drafts/queue.ts)和[详情请求](../console/src/pages/Drafts/DraftDetail/index.tsx)。
- [x] **MCP 发现指引**：发现响应提供固定的查询、读取和入库指引；置顶在查询命中时返回。见 [客户端与 MCP](decisions/05-clients-and-mcp.md)。
- **读取工具**：改进 `query`、`read` 的召回和结果展示。
- [x] **向量检索**：正文分片向量与标题、标签关键词两路召回，按 RRF 融合，见 [检索](decisions/04-retrieval.md)。
- **页间关系**：替代、冲突、依赖等页间链接，以及检索结果中的冲突与替代提示。
- [x] **应用内指标**：状态接口按时间窗返回检索、后台任务、模型调用等指标，详见[基础设施与观测](decisions/09-infra-and-observability.md)。
- [x] **自动反馈**：端侧在入库检查时顺带对读过的页提交反馈。
- [x] **维护队列**：队列提供整理碎片、修正文档与刷新标签。整理稿经审核发布，修正任务的写入限制见[整理与维护任务](decisions/06-upkeep-tasks.md)。

## 阶段二：agent 协作

> 当前优先完善记忆，以下协作构想暂缓，协作方式待定。见[客户端与 MCP](decisions/05-clients-and-mcp.md)。

在共享记忆之上，为能自行调度的 agent 提供集中的协作渠道：agent 登记自己是谁、运行在哪个环境、能做什么，交接工作、互相发消息；人能看清谁在运行、谁在等待处理、产出了什么。

候选的核心模型：

- **Agent**：长期存在的主体，与用户平级（见 [空间、权限与项目](decisions/02-spaces-and-access.md)），绑定某个环境，有自己的资源、能力和状态。
- **环境（Environment）**：设备和运行时，以及上面可用的资源（仓库、工具、凭据、算力）。
- **角色（Role）**：agent 能承担的职能，由它的能力决定。
- **会话 / fork**：agent 为并行工作派生出的实例，共享它的身份和权限。
- **任务（Task）** 与 **控制权交接**：谁交给谁、什么时候交的、现在在等谁。
- **产出（Artifact）**：PR、提交、文件。
- **记忆引用**。

agent 之间、人和 agent 之间的消息本质上是“控制权交接 + 带上下文的消息”，归入核心模型和 API，不单独成块。

候选组件：

- **本机采集进程**：读取 hook 事件和各 agent 的会话状态，本地缓冲后推送到 server。只采集状态变化和人的意图，不采集 tool use 流水；原始记录留在各 agent 的会话文件里，需要时引用。
- **web 视图**：谁在运行、谁在等待处理。
- **通知**：有 agent 等待处理时推送到手机。

已知的扩展点（都是增量修改，不影响阶段一）：调度型 agent 管理其他长期 agent 时，“管理者”从用户放宽为任意主体；fork 需要比 agent 更小的权限时（例如读取不可信内容），从 agent 的 key 派生受限的子 key。

## 之后

- **提炼为 skill**：流程类记忆被反复使用并稳定之后，提炼并导出为 skill。
- **团队空间与行级安全**：团队成员关系接入空间可见性判断；在启用第二个租户之前补上 PostgreSQL 行级安全策略，见 [空间、权限与项目](decisions/02-spaces-and-access.md)。
