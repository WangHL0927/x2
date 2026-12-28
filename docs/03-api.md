# API 契约

X2 的 HTTP API（`/v1`）供脚本和自写客户端调用。支持 MCP 的 agent 可通过 `/mcp` 查询记忆、提交草稿、反馈或读写公告牌。HTTP 将结果放在 `result`，MCP 工具结果需再解析一层 JSON。

- [发送第一个请求](#调用示例)，核对[鉴权](#鉴权)和[响应格式](#响应格式)。
- [查找和读取记忆](#记忆查询与读取)，按需提交[批量反馈](#批量反馈)或查阅 [MCP 工具](#mcp)。
- [提交草稿和查询审核结果](#草稿提交与审核)，或发起[整理任务](#任务队列)。
- [读写公告牌](#公告牌)，查看会话中的短期状态。
- [查管理接口、运行指标和日志](#http-接口前缀-v1json)，或查[错误码](#错误码)。接口设计见[决策记录](decisions/README.md)。

## 调用示例

将 `X2_URL` 设为服务基址，末尾省略斜线。在执行环境设置 `X2_API_KEY`。以下示例用同一把 key。[签发密钥](../README.md#接入-agent)

### HTTP · 列出可读空间

```sh
X2_URL=https://x2.example.com
curl -sSi "${X2_URL}/v1/space/list" \
  -H "Authorization: Bearer ${X2_API_KEY}" \
  -H 'Content-Type: application/json' \
  --data '{}'
```

HTTP 200 的 `result.items` 列出这把 key 可访问的空间，`access` 为 `read` 或 `write`。调用检索接口时，可用其中的 `space` 值指定搜索范围。

### MCP · 浏览可读记忆

```sh
curl -sSi "${X2_URL}/mcp" \
  -H "Authorization: Bearer ${X2_API_KEY}" \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' \
  -H 'MCP-Protocol-Version: 2026-07-28' \
  -H 'Mcp-Method: tools/call' -H 'Mcp-Name: query' \
  --data '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{
    "name":"query","arguments":{"q":""},"_meta":{
      "io.modelcontextprotocol/protocolVersion":"2026-07-28",
      "io.modelcontextprotocol/clientCapabilities":{}}}}'
```

JSON-RPC 成功响应的 `result.content[0].text` 是 JSON 字符串。解析后可查看 `request_id`、`pinned`、`hits` 和 `browse: true`。无可见的有效页时，`pinned` 和 `hits` 都为空。

### HTTP · 从搜索结果读取正文

将 `X2_QUERY` 改为该 key 可读空间里已发布页的标题或关键词。脚本用 `jq` 编码参数，从 `pinned` 或 `hits` 取首个结果的 ID，再调用 `/page/get`。空结果会显示提示。

```sh
X2_QUERY='已发布页的标题'
(
  set -eu

  x2_post() {
    curl -fsS "${X2_URL}/v1$1" \
      -H "Authorization: Bearer ${X2_API_KEY}" \
      -H 'Content-Type: application/json' \
      --data "$2"
  }

  query_body=$(jq -n --arg q "$X2_QUERY" '{q: $q}')
  matches=$(x2_post /memory/query "$query_body")
  page_id=$(printf '%s\n' "$matches" |
    jq -r '(.result.pinned + .result.hits) | .[0].id // empty')

  if [ -z "$page_id" ]; then
    printf '%s\n' '未找到可读的匹配页。' >&2
    exit 1
  fi

  read_body=$(jq -n --arg id "$page_id" '{id: $id}')
  page=$(x2_post /page/get "$read_body")
  printf '%s\n' "$page" | jq '.result | {title, body, rev, next_offset}'
)
```

MCP 客户端可用同样的流程调用 `query` 和 `read`。如果 `next_offset` 有值，传给下次读取的 `offset`，并带上首次读取返回的 `rev`。[读取和续读](#读取和续读)

## 鉴权

**脚本与 agent**使用 `Authorization: Bearer <key>`。key 由 32 字节随机数经 base64url 编码生成，数据库只存 SHA-256，明文仅在创建时输出一次。`/mcp` 仅接受 Bearer。

- 每把 key 绑定租户内的一个用户或 Agent，各主体有自己的空间权限。只有用户主体可以审核草稿、管理项目与 Agent。用户只能管理由自己负责的外部 Agent。内置 Agent 无 API key。
- HTTP 受保护接口同时收到 Bearer 和会话 cookie 时，优先验 Bearer。没有有效凭据返回 401。接口要求用户主体时返回 403 `user_required`，要求浏览器会话时返回 403 `session_required`。

**浏览器 console**使用租户、用户名和密码登录。省略租户时使用 `default`。登录后服务器设置 30 天有效的 `x2_session` cookie，属性为 `HttpOnly`、`SameSite=Strict` 和 `Path=/`。数据库只存 token 的 SHA-256。查当前会话、退出和修改密码需要浏览器会话。

- 通过 cookie 鉴权的 POST 都要发送同源 `Origin`，包括相同的协议、Host 和端口。`COOKIE_SECURE` 默认为 `true`，公开 Origin 此时须为 HTTPS。本机使用 HTTP 时可设 `COOKIE_SECURE=false`。
- 反向代理须保留浏览器访问的 Host。按代理转发的客户端 IP 限流时，通过 `TRUST_PROXY` 配置可信 IP 或 CIDR，多个值用逗号分隔。

**登录和改密失败**按 IP 和用户名限流。登录失败统一返回 401 `invalid_credentials`。同一 IP 或同一租户内用户名在 15 分钟内累计失败 5 次时锁定 15 分钟。锁定返回 429 `login_rate_limit`，通过 `details.retry_after_seconds` 和 `Retry-After` 提示等待秒数。计数保存在当前进程。

修改密码时，新密码须至少 12 个字符且至多 72 个 UTF-8 字节。当前密码错误返回 400 `wrong_password`，计入同一套失败次数。触发锁定或已锁定时返回同样的 429。改密成功保留当前会话并删除该用户的其他会话。

创建用户或 Agent、签发 key、重置密码见[服务端命令](../server/README.md#命令)。本机启动见[开发模式](../README.md#开发模式)。

## 响应格式

### HTTP JSON

成功响应为 `{code: 0, message: "ok", request_id, result}`。读取的资源放在 `result`。只执行写入且接口未指定回执时，`result` 为 `null`。

失败响应为 `{code, message, request_id, details}`，HTTP 状态与[错误码表](#错误码)一致。客户端按数字 `code` 或 `details.reason` 分支，`message` 供人阅读。详情的形状为 `{reason, fields?, context?, retry_after_seconds?}`。

通用入参校验返回 HTTP 400 `invalid_input`。标签无效、页面跨空间等情况分别返回专用错误（如 `invalid_tag`、`mixed_space`）。`fields` 的元素为 `{field, reason, message?}`，字段原因取 `required`、`unsupported`、`empty_patch` 或 `invalid`。

信封的 `request_id` 用于追踪，取请求头 `X-Request-Id` 或由服务端生成。提交相关性反馈取查询或读取结果正文的 `request_id`。传入追踪头时，或者同一 MCP 请求内前面已有一次 `query` 或 `read` 调用时，服务端会为该结果另分配 ID。

### 列表分页

页码式接口在请求体顶层接收 `page`（从 1 开始，默认 1）和 `rows`。草稿列表的筛选条件放在 `filters`，记忆查询的筛选条件放在顶层。

| 路径 | `rows` 默认值 / 上限 | `result` |
|---|---|---|
| `/draft/list`、`/space/list`、`/board/list` | 100 / 1000 | `{items, total}` |
| `/memory/query` | 5 / 50 | `{request_id, pinned, hits, total, browse?, degraded?}` |

### MCP 与其他错误响应

- MCP 的 HTTP 401 响应带 `message`、`request_id` 以及响应头 `WWW-Authenticate: Bearer`。
- JSON-RPC 协议错误在顶层 `error`。工具失败时 `result.isError` 为 `true`，解析 `result.content[0].text` 可得到 `{code, message, reason, fields?, context?}`。SSE `error`、批量反馈拒收项和内置工具的 `error` 值也用这一结构。
- 公告牌工具返回的错误为 `{code, message, details}`，字段错误位于 `details.fields`。

## 租户、空间与项目

空间决定能读写哪些资源。标识为 `global`、`user:<name>`、`agent:<name>` 或预留的 `team:<name>`，名称用小写。每个租户有独立的 `global`。用户和 Agent 可以读写全局空间、自己的空间以及获得写授权的空间，写授权包含读权限。用户也可读写自己管理的 Agent 空间，并审核其中的草稿。

访问不可见空间或其中的资源返回 404。向只读空间提交草稿或写管理设置返回 403 `space_read_only`。有读权限即可对页提交反馈。检索会对所选空间与可读空间取交集。Agent 调用管理接口返回 403。

页面可关联多个项目。项目名称在租户内唯一，每个租户初始化一个可改名的 `default` 项目。发布时根据草稿的 `projects` 及[发布规则](#草稿提交与审核)确定归属。查询也可以指定项目，调整结果排序和置顶范围。[查询参数](#查询参数和返回值)

草稿、反馈和访问日志记录 `principal_type`（`user` 或 `agent`）、`principal_id`、`key_id` 和 `channel`。浏览器会话没有 `key_id`。渠道包括 `console`（会话访问 `/v1`）、`api`（Bearer 访问 `/v1`）、`mcp`、`assistant`（对话助手，界面显示为“哈基基”）、`review`（审核）和 `curate`（整理）。

## HTTP 接口（前缀 `/v1`，JSON）

本节路径都须加上 `/v1`。统一使用 POST，参数放在 JSON 请求体中。无参数的接口可发送 `{}`。表中的「用户」指用户主体，「管理者」指负责相应外部 Agent 的用户。

| 操作 | 接口与参数 |
|---|---|
| 登录、退出、改密、吊销自己的 key | [登录与个人密钥](#登录与个人密钥) |
| 列出空间、查询和读页 | [记忆查询与读取](#记忆查询与读取) |
| 维护正式页 | [页面复核](#页面复核)、[页面标签](#页面标签)、[批量反馈](#批量反馈) |
| 提交草稿、查询状态和裁决 | [草稿提交与审核](#草稿提交与审核) |
| 创建整理任务、查进度、重试或放弃 | [任务队列](#任务队列) |
| 列出、写入或增量获取公告牌卡片 | [公告牌](#公告牌) |
| 收发消息、回看处理过程 | [对话](#对话)、[内置 Agent 会话](#内置-agent-会话) |
| 配置项目、Agent、模型 | [项目管理](#项目管理)、[Agent 管理](#agent-管理)、[模型供应商与模型配置](#模型供应商与模型配置) |
| 查运行指标与日志 | [运行状态](#运行状态) |

### 登录与个人密钥

登录、改密和浏览器会话要求见[鉴权](#鉴权)。用户也可列出或吊销自己的 key。

| 路径 | JSON 请求体 | 返回或动作 |
|---|---|---|
| `/auth/login` | `{tenant?, username, password}` | 设置会话 cookie，返回 `{username}` |
| `/auth/logout` | `{}` | 删除会话、清除 cookie，返回 null |
| `/auth/me` | `{}` | 返回当前登录用户的 `{id, username}` |
| `/auth/password` | `{current_password, new_password}` | 校验当前密码后更新密码，删除其他会话，返回 null |
| `/auth/key-list` | `{}` | 列出当前用户自己的 key：`{items: [{id, name, revoked_at}]}` |
| `/auth/key-revoke` | `{id}` | 吊销当前用户自己的 key，返回 null |

### 记忆查询与读取

先列出可读空间或检索记忆，再用结果中的页 ID 读取正文。

| 路径 | JSON 请求体 | 返回或动作 |
|---|---|---|
| `/space/list` | `{page?, rows?}` | 每项为 `{id, space, access, page_count}`。页数含归档页，排除已删除页 |
| `/memory/query` | [查询参数](#查询参数和返回值) | 按空间检索 |
| `/page/get` | `{id, offset?, rev?}` | 按 ID 读取当前页，支持按字符续读 |
| `/page/related` | `{id, include_reason?}` | 返回最多 5 条调用者可见的相关记忆 |

#### 查询参数和返回值

`/memory/query` 的参数都可省略。空 `q` 浏览可见的有效页，返回 `browse: true`，`total` 为完整计数。有搜索词时省略 `browse`。

| 参数 | 用途 |
|---|---|
| `q`、`spaces` | 搜索词、空间列表。服务端只检索指定空间中可读的部分 |
| `project`、`project_only` | `project` 传项目名，影响排序和置顶。项目不存在时，HTTP 返回 400 `unknown_project`。`project_only: true` 要求同时提供 `project`，并严格过滤 `pinned` 和 `hits`。console 的记忆页 URL 用项目 ID，查询时传该 ID 对应的当前项目名 |
| `kind` | `rule`（置顶）、`knowledge`（知识）或 `fragment`（碎片）。HTTP 和 MCP 的查询、读取均返回已存储的 `kind` |
| `page`、`rows` | [分页](#列表分页) |
| `sort` | 传 `"updated"` 可按 `updated_at` 倒序排列，同时间按 ID 排列 |
| `has_negative_feedback` | 为 `true` 时只返回当前版本有负面质量反馈的页 |
| `needs_review` | 为 `true` 时只返回有[待复核事项](#页面复核)的有效页 |
| `cold`、`untagged` | 布尔值。为 `true` 时分别只返回与 `health.counts.cold_pages` 同口径的冷门页、标签数组为空的页。省略或传 `false` 时不限 |

筛选条件在分页前取交集。结果为 `{request_id, pinned, hits, total, browse?, degraded?}`。

置顶页记录某个主题下 agent 应遵循的既定决定、偏好或约定。有搜索词且未指定 `kind` 时，`pinned` 最多返回 3 条相关置顶页。浏览、指定类别或无置顶命中时，`pinned` 为空。其余置顶页仍可进入 `hits`，包括超过 3 条的置顶页和其他项目的规则。

指定 `project` 后，`pinned` 只选关联该项目的规则和通用规则。通用规则是未关联项目或只关联默认项目的规则。省略 `project` 时，各项目的规则都可以置顶。

- 两个数组的元素均含 `id, rev, title, kind, space, projects, tags, snippet, snippet_heading?, updated_at, has_negative_feedback, change, absorbed_count`。
- `change` 在 `rev = 1` 时为 `created`，其余为 `updated`。`absorbed_count` 统计调用者可见空间内被并入这一页的归档页。
- 只有 HTTP 用户主体能在 `pinned`、`hits` 和 `/page/get` 详情中看到 `latest_correction`。同空间同页的 `correct` 任务按 `created_at desc, id desc` 排序，取第一条。失败或无需修改时返回 `{id, outcome}`，其中 `outcome` 为 `failed` 或 `no_change`。其余情况返回 `null`。当前版本质量反馈独立计算，两种复核原因可以并存。

#### 排序、匹配和降级

不指定 `sort` 时，检索按相关度排序。精确命中优先，其次比较当前项目，最后比较检索得分。

**按标识符查找。** 在当前正文、标题和标签中匹配独立的标识符，忽略英文大小写。支持 7–40 位十六进制提交号、64 位摘要、UUID、`#417` 一类的独立编号、`ERR-1024` 和 `E1234` 一类的错误码，以及部分字母数字混合的设备编号。短提交号可匹配完整 40 位提交号的前缀。`repo#417` 按完整输入处理，服务端不会把它拆成 `#417` 做精确匹配。正文精确命中时，摘要取命中位置附近的原文。

- 只传一个裸标识符（不加引号或反引号）时，仅做精确匹配，最多取 50 个普通候选，无需调用向量服务。单独的纯数字、标识符与描述混合的输入走常规检索。
- 单搜 `#417` 会跨项目查找独立编号。搜索 `release #417` 这类带描述的输入时，指定 `project` 才会优先匹配该项目的编号，省略时按常规检索排序。若输入还带提交号等其他标识符，精确匹配只用这些更具体的标识符。

**常规检索。** 有搜索词时查标题和标签，也查分片向量。两路先按条件过滤，各取前 50 页，再用 RRF 合并。标识符精确命中优先进入关键词候选，并且不受最低匹配词数限制。

- 向量可用且页面已按当前模型索引时，只靠关键词命中的页要匹配至少两个不同的查询词。单词查询匹配该词即可。多字查询中的单码点词只做标签精确匹配，整个查询只有一个码点时也匹配标题。
- `hits` 可能少于 `rows`。非空查询的 HTTP `total` 是两路候选通过匹配门槛、排除 `pinned` 后的去重计数，最多 100。
- 当前分片的向量命中可带 `snippet` 和 `snippet_heading`。旧向量参与排序且正文未精确命中时，摘要取当前正文开头。

**向量回退。** 需要语义检索时，embedding 未配置、超时或失败会使用关键词结果，并返回 `degraded: true`。翻页途中发生回退时，结果可能跳过或重复。正常检索和浏览会省略该字段。

语义检索会把 `q` 发给 embedding 服务。草稿审核查找相关页时，也会把草稿标题和正文开头发给 embedding 服务，两者合计约 800 字符。

#### 读取和续读

`/page/get` 按 ID 返回可见页的当前内容，已删除页返回 404。HTTP 和 MCP 的 `body` 均按 Unicode 字符分段，每次最多 100,000 字符。`next_offset` 为 `null` 时已读完。

- 返回字段含 `request_id, id, kind, title, space, projects, status, rev, body, next_offset, updated_at, tags`。HTTP 还提供 `tags_locked, evidence_snippet, feedback, noted_quality_feedback, recalls_30d`。
- 续读时沿用首次读到的 `rev`，把 `next_offset` 传给 `offset`。当 `offset > 0` 且传入的 `rev` 与当前版本不同时，HTTP 返回 409 `page_changed`，版本在 `details.context.rev`。MCP 返回 `isError: true`，文本 JSON 中有 `reason: "page_changed"` 和 `context.rev`。发生冲突后从头读。省略 `rev` 会按当前版本截取，可能拼接到不同版本的正文。
- 被并入页按 ID 读取时返回自己的归档内容与版本。若调用者能看到并入目标，REST 和 MCP 均附 `superseded_by: {id, title, status}`。目标已删除时附 `{id, status: "deleted"}`，不带标题。
- 概览页和细节页见[整理成概览](decisions/06-upkeep-tasks.md#整理成概览)。细节页附 `overview: {id, title}`，指向所属概览。概览页有细节页比对应行新时，附 `stale_details: [{id, title}]`。概览正文里的链接写作 `[标题](page:<ID>)`。HTTP 和 MCP 均返回这两个字段，不适用时省略。
- `origin` 可能是 `{kind: "draft", draft_id, submitter}`、`{kind: "hidden"}` 或 `{kind: "system"}`。关联草稿及其原草稿均可见时显示草稿来源，`submitter` 为 `{type, id, name}`。没有关联草稿时标为系统写入。HTTP 的 `evidence_snippet` 取来源草稿证据的第一条非空摘录，无摘录时为 `null`。
- `feedback` 按当前版本和类型计数，`noted_quality_feedback` 是当前版本带说明的质量反馈条数。console 的 `recalls_30d` 按租户和页面汇总最近 30 个 UTC 自然日（含今天）的 `page_recalls`，无记录时为 0。

#### 相关页

`/page/related` 返回 `{items: [{id, title}]}`。候选是调用者有权读取的其他有效页，按以下顺序取前 5 条。传 `include_reason: true` 时，每项附最高优先级的 `reason`。

1. `reference`。候选页标题在当前页正文中出现。标题至少 4 个字符，忽略大小写。
2. `tag`。两页有共同标签，按共同标签数排序。响应附 `shared_tag_count`。
3. `project`。两页关联同一项目。

共同标签数量相同时，以及其他同优先级的候选，按更新时间倒序、ID 升序排列。

#### 查询与读取日志

- query 与 read 异步写入访问日志。query 日志原样保存 `q`，并记录实际返回的 ID、版本和命中数。单独按 `kind` 筛选仍可归属。`project_only`、`has_negative_feedback`、`needs_review`、`cold` 或 `untagged` 为真时跳过记录。
- `fields.project_status` 记录项目提示状态。MCP 和 HTTP 未传项目名时记为 `omitted`，找到项目时记为 `resolved`，只有此时才写 `fields.project_id` 和查询时的 `fields.project_name`。MCP 遇到未知项目会以普通查询执行，记为 `unknown`。HTTP 遇到未知项目直接返回 400，无该次访问日志。
- 在控制台「观测 → 日志 → 查询记录」展开一条查询，或通过 `/log/list`（`stream: access`、`type: query`）查看。项目字段沿用[访问日志的权限与保留期](#运行状态)。
- 历史日志、内置 Agent 查询和 `read` 没有项目状态。统计项目提示使用率时，按渠道分组，在当前可见的成功查询中，仅统计带项目状态且查询文本非空的记录，计算 `resolved` 和 `unknown` 合计所占的比例。这个比例不涵盖未写入访问日志的请求。

### 页面复核

可写空间的用户可以确认一页无需改动。

| 路径 | JSON 请求体 | 返回或动作 |
|---|---|---|
| `/page/review/confirm` | `{id, snapshot}` | 用户。确认当前页无需改动，返回[复核状态](#页面复核) |

- HTTP 用户的 `/memory/query` 为 `hits` 和 `pinned` 条目返回 `needs_review`，`/page/get` 为详情返回 `review: {needs_review, snapshot, confirmed_by, confirmed_at}`。确认人用户名和时间取该页最后一次确认，未确认时两者均为 `null`。有新问题时仍保留上次确认信息。Agent 和 MCP 不返回这些新增字段。
- `snapshot` 含 `rev`、`feedback_total`、`correction_id`、`correction_generation`。前两项是当前版本和该版本去重后的质量反馈总数，后两项是 `latest_correction` 指向的任务 ID 与执行代次，没有对应结果时均为 `null`。
- 有效页满足下列任一条件即待复核。其一，当前版本的质量反馈尚未确认或数量增加。其二，最近的单页整理失败或无需改动，且该任务的这次执行尚未确认。两项独立计算。重复反馈和旧版反馈不增加当前版本的待办，更新正文也不会重新打开已确认的旧任务。
- `POST /page/review/confirm` 原样传回读取时的 `snapshot`。成功后为整个空间确认该页本次复核，返回更新后的 `review`，原反馈、内容版本、任务状态和负面筛选结果保持不变。重复提交相同且仍有效的已确认快照，返回原记录，不覆盖确认人和时间。
- 仅可写用户可提交。无权读取或页面失效返回 404，只读空间或 Agent 返回 403。快照已变化或没有可确认的事项时返回 409 `review_stale`，重新读取详情并核对后再决定是否确认。

### 页面标签

用户可替换或清空有效页的标签。

| 路径 | JSON 请求体 | 返回或动作 |
|---|---|---|
| `/page/tags/set` | `{id, tags, locked?, expected: {tags, tags_locked}}` | 用户主体。要求页面有效且所在空间可写。返回 `{tags, tags_locked}` |

- 保存标签默认上锁，传 `locked: false` 可保存并解锁。修改不会推进内容版本或更新时间。
- `expected` 使用读取页详情时的标签和锁状态。标签或锁已变化时返回 409 `tags_conflict`。归档页返回 409 `page_not_active`，已删除页返回 404。

### 批量反馈

反馈可描述一次检索或读取结果是否有用，也可指出特定页面版本的质量问题。

| 路径 | JSON 请求体 | 返回或动作 |
|---|---|---|
| `/feedback/submit` | [反馈提交字段](#批量反馈) | 提交可读页的版本反馈 |

- 提交 `{items, session_id?}`。每批 1–50 条，每项为 `{page_id, rev, type, note?, request_id?}`。支持当前版本及之前的版本号，范围为 `1 ≤ rev ≤ page.rev`。
- 相关性反馈为 `helpful` 和 `irrelevant`，必须带查询或读取结果正文的 `request_id`。质量反馈为 `wrong`、`stale`、`conflict` 或 `superseded`，说明和结果 ID 选填。
- 带结果 ID 时，过去 168 小时内须有唯一一条同租户、同主体、同 key 的访问记录，会话的 key 均为空。反馈的页 ID 和版本须在该记录的结果中。日志异步写入，紧接调用时可能收到 `request_not_found`。
- 返回顺序对应的 `{items}`。成功项为 `{accepted: true}`，拒收项为 `{code, message, reason, fields?, context?}`。相关性反馈按结果与页去重，质量反馈按凭据或会话用户、会话、页、版本、类别去重。

通过 API 或 MCP 为当前版本提交质量反馈时，如果附有说明，系统可以自动发起修正。发布草稿时发现的[冲突页](#裁决与发布)也会写入 `conflict` 反馈，并尝试触发修正。修正稿发现的冲突页会[补修一次](decisions/06-upkeep-tasks.md#触发与防循环)，补修稿再发现的只写反馈。当时因页面被占用而没能修正的冲突页，由每日扫描补修，扫描前页面已有新版本的不再处理。所有来源合计，每个页面版本最多自动触发一次。页面更新后，需要针对新版本的反馈才能再次触发。

如果同一版本的自动修正任务还在排队，后续符合条件的反馈会追加到该任务中，最多 10 条。超出上限或任务开始后收到的反馈仍会保存。用户在 console 里也能发起修正，前提是有空间写权限，且页面未被其他正文任务或待审草稿占用。

### 草稿提交与审核

草稿提交返回回执。发布结果可在草稿详情中查看。

| 路径 | JSON 请求体 | 返回或动作 |
|---|---|---|
| `/draft/submit` | [提交字段](#提交字段) | 提交草稿，返回 `{draft_id}` |
| `/draft/list` | `{page?, rows?, sort?, filters?}` | 用户。[筛选条件](#列表和详情) |
| `/draft/get` | `{id}` | 用户主体。读取可读空间内的草稿及裁决，含 `can_review` |
| `/draft/approve` | `{id, reason}` | 用户。通过可写空间内的草稿，返回 `{state, decision, page_id}`（驳回、改判同） |
| `/draft/overrule` | `{id, reason}` | 用户。[改判 AI 裁决](#裁决与发布) |
| `/draft/requeue` | `{ids}` | 用户。将选中的待人工草稿重新送审，每次最多 100 条，返回 `{requeued}` |
| `/draft/reject` | `{id, reason}` | 用户。驳回可写空间内的草稿 |

#### 提交字段

请求的 `op` 决定 `proposed` 和目标页字段如何填写。

| `op` | `proposed` | 其他字段 |
|---|---|---|
| `create` | `kind, title, body, tags` | 可另给空间和项目上下文 |
| `update` | `kind, title, body` 中至少一项，可附 `tags` | `target_page_id, base_rev` 必填 |
| `delete` | 省略 | `target_page_id, base_rev` 必填，可选顶层 `reason`，最多 512 字符 |

- 创建时必须附 1–5 个标签。标签经 NFKC、空白合并和小写转换后去重，长度为 1–32 个 Unicode 码点，不含逗号、换行、NUL 或孤立代理项。无效标签和去重后超过 5 个标签分别返回 400 `invalid_tag` 和 `too_many_tags`。
- 只改标签的更新返回 400 `tags_server_managed`。
- 可选的 `space` 用于指定写入空间。更新或删除时省略该字段，会使用可见目标页所在的空间。
- `projects` 接受小写项目名称。创建时省略该字段，或创建和更新时传空数组，发布都会关联租户的默认项目。更新时省略该字段则保留原归属。
- `evidence` 的元素是 `{locator, snippet?, observed_at?}`。证据、`explicit` 和 `source_type` 供审核时参考。`source_type` 取 `user_quote`、`tool_verified` 或 `agent_inference`（默认）。可传 `idempotency_key`，用于[幂等重试](#提交回执与重试)。
- 提交时同步校验入参、空间写权限和目标页归属。更新已归档页返回 409 `target_not_active`。普通提交成功后进入 `pending`，后台会校验 `base_rev` 等条件并裁决，裁决后才可能发布。
- `POST /draft/submit` 可带 `expected_user_id`（用户 UUID）。控制台编辑记忆时传打开编辑器时的用户 ID。如果当前身份与预期不符，服务端在写入前返回 409 `session_changed`。省略时沿用当前身份。
- console 会话中的用户可带 `decide: "approve"` 和 `reason`，在同一事务内提交并人工批准发布。发布冲突返回 409 `publication_failed` 并回滚。使用 API key 调用时传入 `decide` 返回 `invalid_input`（HTTP 400，字段原因为 `unsupported`）。
- MCP 另有只读工具 `intake_standard`，返回 `{text}`，包含提交流程及服务端审核员当前使用的入库标准。每个会话在首次 `submit` 前调用一次。

#### 提交回执与重试

REST 和 MCP 回执同为 `{draft_id}`。同一主体用相同幂等键重试且仍可写原空间时，规范化内容相同则返回原草稿 ID，内容不同则报 `idempotency_key_reused`（HTTP 409）。有原空间读权限的用户主体可通过 `/draft/get` 查状态与裁决。

提交校验会忽略未知键，包括 `proposed` 和 `evidence` 元素里的未知键。缺少必填字段时返回 400 `invalid_input`，字段原因是 `required`。删除时若传 `proposed`，返回同一错误码，字段原因为 `unsupported`。

#### 列表和详情

`/draft/list` 默认按 `created_at` 倒序，可改用 `decided_at`。

| `filters` 字段 | 筛选值 |
|---|---|
| `state` | `pending`、`queued_human`、`approved`、`merged`、`rejected`，可传一个值或数组 |
| `kind` | 正式页的三种类别，优先用拟议类别，缺省时用目标页当前类别 |
| `q` | 搜索词 |
| `submitter` | 主体数组，如 `["user:<id>", "agent:<id>"]` |
| `project` | 项目 ID 或 ID 数组，console 草稿页的 URL 也使用项目 ID |
| `attention` | 为 `true` 时，仅返回 `queued_human` 和 `review_error` 非空的 `pending` 草稿，并和其他条件取交集 |

列表的 `result` 为 `{items, total}`。每项含 `id, op, state, title, proposed, target, submitter, channel, created_at, decided_at, merge_target_id, merge_target_title, review_error`。没有拟议类别时 `proposed.kind` 为 `null`，`target` 为 `{kind}`，无目标页时为 `null`。列表与详情均含 `submitter: {type, id, name}` 和 `channel`。

`/draft/get` 按空间权限显示来源、关联页、后续草稿和裁决详情。`followup_draft` 为 `{id, title}`，只指向本轮的后续草稿。没有后续草稿、已退回原稿重审或后续草稿空间不可读时为 `null`。`page_titles` 以页 ID 为键，列出当前裁决里可见的重复页、冲突页和目标页标题。

#### 自动审核与重试

- `/draft/get` 返回审核失败总数 `review_attempts`、计入驳回的失败数 `review_judgment_failures` 和驳回上限 `review_judgment_limit`。`review_retry_at` 是下次可开始审核的 ISO 8601 时间，未安排退避重试时为 `null`。
- 裁决的 `reviewer` 为 `{type, id, name}`，规则裁决时为 null。`reviewer_type` 标为 `human`、`ai` 或 `rule`。AI 审核产生裁决时，如已确定提示词版本，`decision.prompt_version` 记录该版本，审计也随裁决保存该值。
- 审核流程见[内置 agent](decisions/07-builtin-agents.md#决定)，内置工具的参数见 [审核工具定义](../server/src/ai/review-ai.ts)。
- 自动审核失败后从 30 秒起指数退避，指数部分最多 1 小时。服务商的 `Retry-After` 可延长等待。失败时保留最近的 `review_error`，不转 `queued_human`。
- 下列错误累计三次时按 `ai_failed` 驳回。
  - 判断类包括 `ai_invalid_json`、`ai_invalid_response`、`ai_invalid_references`。
  - 容量或额度类包括 `context_budget`、`ai_context_exceeded`、`ai_output_truncated`、`run_request_quota`、`run_deadline`、`run_stage_budget`。
  - 删除依据在发布前变化时为 `delete_coverage_stale`，包括覆盖范围和 `obsolete` 引用的原文。
- 配置或临时错误不计入驳回，草稿留在 `pending` 重试。此类错误包括 `embedding_not_configured`、`embedding_auth_failed`、`embedding_failed`。

#### 裁决与发布

- REST 与 MCP 提交的 `proposed.kind` 和审核修订的 `kind` 只接受 `rule`、`knowledge`。服务端发布时保留审核通过的 `rule`。其余页若发布后 `rev = 1` 且完整正文不足 300 个 Unicode 字符，写为 `fragment`，否则写为 `knowledge`。
- 用户可通过或驳回 `pending`、`queued_human` 草稿，可将待人工草稿送回 `pending`。`/draft/requeue` 返回 `{requeued}`。
- 收录写入正式页并在裁决保留 `page_id`。页内容变化和删除递增 `rev`。普通裁决遇到 `conflict`（如 `base_rev` 已过期）或 `target_not_active` 时，草稿记为 `rejected`，`decision.reason` 保留原错误码。合并或取代会生成后续更新草稿，原草稿标为 `merged`。审核修订后的正文留在 `decision.revision.body`。
- 自动合并或取代遇到版本冲突时，若目标页仍有效、提交者仍有相关写权限且原稿本身未过期，服务端从原稿重新审核。原稿回到 `pending`，`review_error` 为 `conflict`，分别等待 30 秒和 60 秒，最多重审两次。再次冲突时原稿以 `conflict` 驳回。已生成的过期续稿按冲突驳回，保留记录。重审会重新读取目标页，仍需合并时生成新的续稿，内容已被完整收录时可以按重复驳回。普通编辑、人工裁决和整理任务沿用各自的冲突处理规则。
- AI 通过或修订创建、更新草稿时，`conflicts_with` 不阻止发布。发布带正文的草稿后，对其中审核时读取过、与发布页同空间、仍有效且版本未变的页，各写入一条 `channel` 为 `review` 的 `conflict` 反馈，并尝试创建自动修正任务。修正任务生成的更新草稿也会这样触发一次补修，补修任务生成的草稿只写反馈，不再创建任务。一份草稿最多涉及 5 页。整理草稿，以及以 `obsolete`、`unused` 为依据的删除草稿，带有冲突时仍驳回。
- AI 审核修正任务生成的删除草稿时，只接受 `covered`，或至少引用一段同空间其他页原文的 `obsolete`。
- 用户可改判 AI 驳回的创建、更新或整理。改判发布遇到上述错误时返回 409 `publication_failed`，具体原因为 `details.context.reason`，审计记为 `overrule_failed`。创建或更新保留原裁决。整理草稿记为 `rejected`，保留原错误码，并将原裁决放在 `decision.prior_review`。成功改判也保留 `decision.prior_review`。
- 任务生成的草稿在发布时遇到冲突，或规则裁决为 `conflict` 时，按[任务重试规则](#任务何时重试)处理。技术性驳回（`ai_failed`）清除任务的冷却标记。其余驳回写入冷却标记。

### 任务队列

通过任务队列整理、修正或刷新正式页的标签。创建后可按任务 ID 查询进度。

| 路径 | JSON 请求体 | 返回或动作 |
|---|---|---|
| `/task/list` | `{id?, state?, kind?, page?, rows?}` | 用户。[任务列表与回执](#任务列表与回执) |
| `/task/create` | `{kind, page_ids, instruction?, return_id?}` | 用户。[创建任务](#创建任务)，默认返回 null，指定 `return_id: true` 时返回 `{id}` |
| `/task/retry` | `{id}` | 用户。重试失败或已放弃的任务 |
| `/task/dismiss` | `{id}` | 用户。放弃排队中、失败或租约到期的任务 |
| `/task/summary` | `{}` | 用户。[整理概况](#整理概况) |

#### 创建任务

- `/task/create` 传入 `return_id: true` 时，成功响应的 `result.id` 可用于 `/task/list` 精确查询。刷新标签复用未结束任务时返回该任务的 ID。省略或传 `false` 时仍返回 `result: null`。

| `kind` | `page_ids` 要求 | `instruction` |
|---|---|---|
| `consolidate` | 同一空间内 2–30 个不重复的有效页。知识和碎片可同组，人工发起时不含置顶页和概览页，每日扫描将置顶页单独分组 | 省略 |
| `correct` | 1 页 | 人工修正可填 1–2000 字符。省略时使用当前版本最近 10 条带说明的质量反馈 |
| `refresh_tags` | 1 页 | 省略 |

- 修正指令和可用反馈都缺失时，返回 400 `invalid_input`，`instruction` 标为 `required`。其他任务传入指令时返回 400 `invalid_input`，`instruction` 标为 `unsupported`。`organize` 任务只由系统创建。
- 各页所在空间必须可写。页数不满足要求或页跨空间时分别返回 400 `invalid_page_count`、`mixed_space`。其他结果包括 409 `page_pinned`、`page_is_overview`、`page_not_active`、`task_overlap`，403 `space_read_only` 或 404 `not_found`。任务状态不允许重试或放弃时返回 409 `task_state_invalid`。

#### 任务列表与回执

- `/task/list` 按可读空间过滤，可用 `id` 定位单条任务。按 `created_at desc, id desc` 排序，返回 `{items, total}`。第一页从 1 起，默认每页 20 条，最多 100 条。`state` 可传一个值或数组，取值为 `queued`、`running`、`done`、`failed`、`dismissed`。
- 任务条目含 `id, kind, state, space, pages: [{id, title}], input, attempts, result, draft, draft_count, can_dismiss, can_retry, created_at`。`input` 只公开 `instruction` 和 `organize` 任务的 `mode`。`conversation_id` 指向[回放](#内置-agent-会话)，尚无会话时为 `null`。`draft_count` 为该任务在同一空间产出的草稿总数。两个操作标记按当前状态和租约计算，实际重试或放弃仍要求空间可写。
- `draft` 为本次完成时生成的草稿 `{id, state, reason?, page?}`，未生成时为 `null`。`reason` 仅在驳回时返回，`page` 为已发布且仍存在的页 `{id, title}`。`result` 为 `{no_change: true, reason}`、`{error}`、`{tags}`、`{duplicates}` 或 `null`，刷新成功时在 `result.tags` 返回写入后的标签。

#### 自动整理与关联草稿

修正任务可以生成更新草稿，也可以在整页失效时生成删除草稿。人工任务以发起者的身份运行。修正稿写回前，系统会再次核对权限和页面版本。

配置整理用户和向量模型后，系统每天为每个租户扫描一次，在整理用户可写的空间内查找相近的页面。一次合并只涉及同一空间内的页面。自动分组会比较页面向量和共享标签，置顶页另行分组。分组先交给整理员判断，确认重复后才创建合并任务。

**合并到哪一页。** 系统统计最近 30 个 UTC 自然日（含今天）内，有多少个不同的会话把每页标为有用。只统计能关联到非空查询的反馈，按 `session_key` 去重。会话数最多的页成为合并目标。如果并列，依次优先选择召回次数更多、正文更长、创建更早、ID 更小的页。

**整理成概览。** 每日扫描把相近的页面分组，创建 `organize` 任务，由整理员判断是重复还是同一主题。任务的 `input.mode` 有三种。

| `mode` | 何时创建 | 结果 |
|---|---|---|
| `group` | 一组相近且没有归属的页面。含碎片或均为置顶时至少 2 页，其余至少 3 页，最多 30 页 | 有重复时转为 `consolidate` 任务，任务结果为 `{duplicates}`，值为重复的组数。没有重复时生成草稿，新建概览或补进已有概览。置顶页只判断重复 |
| `split` | 正文超过 8,000 个字符、没有归属也不是概览的页面 | 原页改为概览，各段原文搬到新建的细节页。细节页沿用原页的项目和标签 |
| `refresh` | 细节页发布了新版本。每日扫描也会补建 | 只重写落后的行 |

概览只能由服务端生成的草稿建立，一篇最多 30 行。审核员通过新建草稿时，可以把新页挂到同空间未满的概览下，裁决里记为 `overview_page_id`。挂接失败时照常发布，不影响裁决。

外部提交 `op: "organize"` 返回 400。来自这类任务的草稿，详情附 `organize: {mode, intro?, entries: [{page_id?, rev?, title?, entry, before?, body?}]}`。`before` 是更新前的行，`body` 是拆分后细节页的正文，原页版本已变时省略。

用户编辑概览时删掉某一行，对应页面解除归属，该版本不再自动挂回。概览页不能作为 `consolidate` 任务的成员，也不能成为合并或取代的目标，返回 409 `page_is_overview` 或按冲突处理。

**如何核对原页。** 从任务生成的草稿带有 `task: {id, kind}`。整理草稿尚未终结，或当前用户有权改判 AI 的驳回结果时，详情还会返回 `consolidate_pages: [{id, base_rev, title?, body?}]`。无法按原版本读取某页时，省略该页的标题和正文。

`consolidate`、`absorbed`、`task_id` 仅供服务端生成草稿。外部提交 `op: "consolidate"` 返回 400。额外传入的 `absorbed` 和 `task_id` 会作为未知字段忽略。给已归档的页面提交新的 `update` 草稿返回 409 `target_not_active`。

##### 任务何时重试

后台默认每 30 秒领取一批任务，每批最多 5 个。可通过 `TASK_INTERVAL_MS` 和 `TASK_BATCH_SIZE` 调整。同一任务最多可被领取三次，包含首次。因版本冲突重新入队时，领取次数从头计算。

| 情况 | 后续处理 |
|---|---|
| 页面已有未完成的正文任务或待审草稿 | 拒绝新的正文任务，避免同时改写同一页。 |
| 修正任务执行时既没有指令，也没有有效反馈 | 结束任务，不生成草稿（`no_feedback`）。 |
| 执行整理任务时，发现页面版本已变或分组已失效 | 以 `done` 结束任务，结果为 `{no_change: true, reason: "stale"}`。 |
| 合并稿或带人工指令的更新稿在发布时发生冲突，或规则审核判为 `conflict` | 按当前页版本重新入队。此类重新入队不限制次数。 |
| 仅由反馈触发的更新稿，或修正任务生成的删除草稿，因版本冲突被驳回 | 结束任务，不再重试。 |
| 整理概览的草稿发布时，相关页面已变或有其他任务、草稿占用 | 驳回这份草稿并结束任务。页面仍需整理时由下次扫描重新创建。更新概览的草稿只要求对应的行仍在。 |
| 整理概览的任务失败，或草稿因 `ai_failed` 被驳回 | 下次扫描重新创建。同一组页面版本累计三次后不再创建。判断为重复的任务也计入次数，因占用或版本变化作废的不计。 |
| 上次整理认为无需修改，或审核根据内容驳回草稿且原因不是版本冲突 | 记录冷却标记。任务失败、放弃或因 `ai_failed` 被驳回时不设置标记。 |

自动扫描检查同一分组的最新任务。如果该任务有冷却标记，且分组成员和页面版本都没变，就跳过这组页面。判断只看标记是否存在，不比较时间。改变标签、反馈、模型或提示词也不会解除这个限制。人工发起的任务和由反馈触发的修正不做这项检查。

##### 根据反馈刷新标签

新建或更新记忆时，遇到以下任一情况，系统会在发布时安排刷新标签。合并和删除不触发这一步。

- 草稿由 AI 以外的审核者批准。
- AI 修订了草稿，但没有提供标签。
- 新建页面时没有成功写入任何标签。

每页同时最多有一个未完成的刷新任务。已有任务时，系统将它更新到当前页版本。

每日扫描还会检查当前版本的反馈。只有能关联到 MCP 非空查询、且从未被刷新任务使用过的反馈才参与判断。

| 查询结果与反馈 | 可建议的变更 |
|---|---|
| 关键词命中，反馈为无关 | 移除与查询词匹配且未锁定的标签。 |
| 仅靠向量命中，反馈为有用 | 添加出现在标题或正文中、但还不是标签的查询词。 |

至少两个不同的会话（按 `session_key` 区分）都支持添加同一个词时，系统才会把它列为候选。移除标签也遵循这条规则。新增和移除各取最多 20 个候选词。五个标签全部锁定时跳过该页。模型根据标题和正文决定是否采纳建议，写回时保留锁定的标签。

同版本的刷新任务还在排队时，新证据会并入该任务。任务已经开始时，新证据留到下次扫描。无论任务处于什么状态，系统都保留已选反馈的 ID，避免重复使用。

#### 整理概况

`/task/summary` 返回扫描日期 `last_scan_day` 和错误 `last_error`。以下计数只涵盖可读空间。

- `merged_pages` 统计最近 30 天有多少页被并入其他页。例如，三页合并成一页时，这个计数增加 2。
- `rejected` 统计同期被驳回的任务草稿。
- `pending` 统计仍在等待裁决的任务草稿。

### 公告牌

公告牌用来共享会过期的状态。客户端可以读取当前卡片、查看历史，或按会话同步变化。

| 接口 | JSON 请求 | 结果 |
|---|---|---|
| `/board/list` | `{space?, status?, rows?, page?}` | `{items, total}`，仅含可读空间。默认 `active` 按最后更新倒序，`ended` 按结束时间倒序 |
| `/board/set` | [卡片字段](#写入和到期) | 创建或覆盖同空间同键的当前公告，返回写入后的卡片 |
| `/board/delete` | `{space?, key}` | 删除当前公告，返回删除前的卡片。缺失或已过期时返回 `not_found` |
| `/board/delta` | `{host, session_id, ack?, full?}` | `{version, full, cards, removed}`，仅接受 Bearer key |

卡片为 `{space, key, name, type, text, data, description, expires_at, updated_at, updated_by: {type, name}}`。历史额外返回 `reason`（`deleted` 或 `expired`）和 `ended_at`。

#### 写入和到期

`/board/set` 接收以下字段。省略 `space` 时使用主体的默认写入空间。指定不可见空间返回 404，只读空间返回 403。

| 字段 | 取值 |
|---|---|
| `key` | 必填，符合 `^[a-z0-9][a-z0-9._-]{0,63}$` |
| `text` | 必填。写入会将换行替换为空格，移除控制和零宽字符，结果须为 1–200 字符 |
| `ttl_hours`、`expires_at` | 二选一。前者为正数，后者为带时区的 ISO 8601 时间。到期时间须在未来 30 天内 |
| `type`、`data` | `type` 默认为 `text`，此时省略 `data`。`number` 要求 `data: {value, unit?}`，`value` 为有限数，`unit` 最多 16 字符 |
| `name`、`description` | 可选，分别最多 64 和 500 字符 |
| `create_only` | 可选。传 `true` 时只创建，已有同键生效公告返回 409 `board_card_exists` |

已结束的键可以复用，每个空间限 50 张有效卡，过期卡不会占用名额。

#### 会话增量

`host` 为 `claude`、`codex` 或 `cursor`。`session_id` 为 1–256 字符，Cursor 客户端使用 `conversation_id`。游标按凭据、宿主和会话隔离。

- 新会话、传入 `full: true` 或可读空间变化时返回完整有效卡片和空的 `removed`，并重置游标。
- 增量请求返回游标之后每个空间和键的最终状态，以及上次读取后到期的已确认卡。移除项为 `{space, key, reason}`。
- 客户端成功注入后，将响应的 `version` 作为下次请求的 `ack`。增量游标只接受小于或等于快照版本的确认。

写入与删除记入审计流，类型为 `board_set` 和 `board_delete`，`fields.object_type` 为 `board`。系统每小时清理一次，删除超过 30 天的历史记录和闲置超过 7 天的游标。详见[公告牌决策](decisions/11-board.md)。

### 对话

对话消息和运行保存在会话中。发送接口通过 SSE 传回生成进度。

| 路径 | JSON 请求体 | 返回或动作 |
|---|---|---|
| `/conversation/list` | `{cursor?, rows?, q?}` | 用户。列出未归档会话，返回 `{items: [{id, title, updated_at}], next_cursor}` |
| `/conversation/get` | `{id}` | 用户。返回会话详情、全量消息和运行。按 ID 可读取归档会话 |
| `/conversation/send` | `{conversation_id?, content, timezone?}` | 用户。发送消息，省略 ID 时新建会话。返回 SSE |
| `/conversation/rename` | `{id, title}` | 用户。去首尾空白后为 1–100 字，设置 `title_source = 'user'`，返回 null |
| `/conversation/archive` | `{id}` | 用户。设置归档时间，返回 null |

#### 查会话和消息

- 仅接受用户 key 或同源 console 会话。会话归属由租户和用户决定，其他用户的会话返回 404。
- 列表按 `(updated_at, id)` 倒序，`rows` 默认 30、上限 100。可选 `q` 去首尾空白后为 1–100 字符，按标题做不区分大小写的字面子串匹配。空白表示列出全部未归档会话。
- 翻页保持同一搜索词，并把 `next_cursor` 传给下次请求的 `cursor`。`next_cursor` 为 `null` 时已到末页。
- `/conversation/get` 返回 `{id, title, title_source, summary_seq, archived_at, created_at, updated_at, messages, runs}`。`title_source` 取 `auto`、`model` 或 `user`。
- 消息按 `seq` 正序排列，形状为 `{id, conversation_id, run_id, seq, role, content, tool_calls, tool_call_id, created_at}`。`tool_calls` 由 `{id, name, arguments}` 组成，`arguments` 是模型给出的原始字符串。
- 运行元素为 `{id, status, error, started_at, finished_at}`。`status` 取 `running`、`succeeded`、`failed` 或 `cancelled`。

#### 发消息与处理 SSE

- `content` 为 1–20000 字，`timezone` 传 IANA 名称，省略或无效时用 UTC。
- 建立运行前的错误使用 JSON 信封。模型未配置时返回 503 `ai_not_configured`。会话已归档或已有进行中的运行时返回 409，分别为 `conversation_archived`、`run_in_progress`。
- 会话读取过的页所在空间中，只要一个空间当前对用户不可读，`/conversation/get` 和 `/conversation/send` 都返回 403 `conversation_access_revoked`。
- 运行和用户消息提交后，响应类型为 `text/event-stream`，每个事件为 `event: <类型>\ndata: <JSON>\n\n`。客户端中止请求即可停止生成，运行记为 `cancelled`。中止或失败时丢弃尚未写库的增量。已写入的消息保留。

| SSE 事件 | 数据 | 说明 |
|---|---|---|
| `run` | `{run_id, conversation_id, title, user_message}` | 第一条事件，含已写入的用户消息 |
| `compacting` | `{}` | 开始压缩历史 |
| `delta` | `{text}` | 本步模型输出的文本增量 |
| `message` | 与详情中的消息元素相同 | 已写入一条 assistant 或 tool 消息。assistant 消息替换本步积累的增量 |
| `title` | `{title}` | 模型生成标题并写入会话 |
| `done` | `{run_id}` | 运行成功，流结束 |
| `error` | `{code, message, reason, fields?, context?}` | 当前流的运行失败，流结束 |

### 内置 Agent 会话

审核员和整理员的处理过程可按草稿或任务回放。

| 路径 | JSON 请求体 | 返回或动作 |
|---|---|---|
| `/conversation/agent-list` | `{agent_id, page?, rows?}` | 用户。按处理对象所在空间的读权限过滤，列出该内置 Agent 处理的草稿或任务会话 |
| `/conversation/by-draft` | `{draft_id}` | 可读该草稿的用户。返回 `{id}`，尚无会话时返回 `null` |
| `/conversation/agent-get` | `{id}` | 用户。[内置 Agent 回放](#内置-agent-会话) |

- 用户可访问列表、按草稿或任务定位和回放，均按处理对象所在空间的读权限过滤。不可见的草稿、任务或会话返回 404。回放保留运行记录，隐藏包含其他不可读空间内容的整次运行消息。
- `/conversation/agent-list` 返回 `{items, total}`。`page` 从 1 起，`rows` 默认 30、上限 100，按 `(updated_at, id)` 倒序。每项共有 `{id, title, state, updated_at, duration_ms, steps, tokens}`。审核员会话带 `draft_id`，整理员会话带 `task_id`、`kind`（`consolidate`、`correct` 或 `organize`）和 `page_count`。状态取当前草稿或任务状态，耗时、步数和 token 取最新运行。步数按模型回复计，尚无耗时或 token 记录时为 `null`。
- `/conversation/agent-get` 返回 `{id, agent_id, agent_name, title, updated_at, duration_ms, steps, tokens, messages, runs, files}` 和处理对象的 `draft_id` 或 `task_id`。`files` 是工作目录中按路径排序的 `{path, content}`。工作目录可能含有不可读空间的内容时，隐藏文件及受影响的运行消息。消息格式与对话相同，`tool_calls` 的元素可带 `analysis: {requests, tokens, status}`。运行另带 `attempt` 和 `profile_rev`，按尝试顺序返回。租约过期的运行记为 `failed`，错误码为 `interrupted`。审核裁决的 `decision.run_id` 指向应用该裁决的运行。
- 常规草稿审核、修订、合并正文及整理稿审核均使用内置会话，重试沿用会话。[运行与预算](decisions/07-builtin-agents.md#决定)

### 项目管理

用户主体可列出、创建或重命名租户内的项目。

| 路径 | JSON 请求体 | 返回或动作 |
|---|---|---|
| `/project/list` | `{}` | 用户。返回本租户的 `{items}`，每项为 `{id, name}` |
| `/project/create` | `{name}` | 用户。创建项目 |
| `/project/rename` | `{id, name}` | 用户。改名 |

### Agent 管理

用户可以查看内置 Agent 和自己管理的外部 Agent，并为外部 Agent 管理空间授权和密钥。

| 路径 | JSON 请求体 | 返回或动作 |
|---|---|---|
| `/agent/list` | `{}` | 用户。返回本租户的内置 Agent 和自己管理的外部 Agent，格式为 `{items}`。外部 Agent 项含默认空间、停用时间、授权、key 元数据和最后使用时间 |
| `/agent/create` | `{name}` | 用户。创建 Agent 及其空间，当前用户负责管理 |
| `/agent/update` | `{id, default_space_id?, disabled?}` | 管理者。设置外部 Agent 的默认空间、启用或停用。默认空间传 null 时使用 Agent 自己的空间 |
| `/agent/grant` | `{id, space_id, access}` | 管理者。为 Agent 授予自己可写空间的 `read` 或 `write` |
| `/agent/revoke-grant` | `{id, space_id}` | 管理者。撤销该授权，若默认空间失去写权限则回到 Agent 自己的空间 |
| `/agent/key-create` | `{id, name}` | 管理者。返回 `{key}`，只在本次响应返回明文 |
| `/agent/key-revoke` | `{id, key_id}` | 管理者。吊销该 Agent 的 key |

- `/agent/list` 的每项带 `builtin` 和 `profile`。内置 Agent 包括 `reviewer`（审核员）、`curator`（整理员）与对话助手。内置配置含 `provider_id, model, timeout_ms, context_window, max_output_tokens, prompt, rev, updated_at, updated_by`。模型未配置时 `provider_id, model, timeout_ms` 均为 null。提示词只读，空提示词使用默认值。外部 Agent 的 `profile` 为 `null`。

#### Agent 活动

- `last_used_at` 为现存活动记录的最新时间（ISO 8601），暂无记录时为 `null`。
- 按 Agent 名下的 API key 归属记录，包含已吊销的 key。使用 query、read、实际提交的草稿和实际写入的反馈记录。query 和 read 日志异步写入，最后使用时间受记录保留期影响。

### 模型供应商与模型配置

用户可以保存供应商连接信息、为租户配置向量模型或为内置 Agent 配置模型。

| 路径 | JSON 请求体 | 返回或动作 |
|---|---|---|
| `/provider/list` | `{}` | 用户。返回本租户的 `{items}`，每项为供应商 |
| `/provider/detail` | `{id}` | 用户。返回指定供应商 |
| `/provider/save` | `{id?, name, base_url, api_key?}` | 用户。省略 ID 时新建，返回已保存的供应商 |
| `/provider/delete` | `{id}` | 用户。删除未被内置 Agent 或向量模型引用的供应商，返回 null |
| `/provider/test` | `{id?, base_url, api_key?}` | 用户。测试表单中的接口地址和密钥，返回测试结果 |
| `/embedding/get` | `{}` | 用户。返回本租户的 `{provider_id, model, timeout_ms, min_similarity}`，未配置时返回 null |
| `/embedding/save` | `{provider_id, model, timeout_ms, min_similarity?}` | 用户。保存向量模型配置，返回与 `/embedding/get` 相同的字段 |
| `/embedding/test` | `{provider_id, model, timeout_ms}` | 用户。测试所选向量模型，返回测试结果 |
| `/agent/model/save` | `{id, provider_id, model, timeout_ms, context_window, max_output_tokens}` | 用户。保存本租户内置 Agent 的模型配置，成功返回 null |
| `/agent/model/test` | `{id, provider_id, model, timeout_ms}` | 用户。测试本租户内置 Agent 表单中的模型，返回测试结果 |

#### 地址与密钥

- 供应商字段为 `{id, name, base_url, api_key_hint, created_at, updated_at}`。`name` 在租户内唯一，`base_url` 只接受不带账号密码的 HTTP 或 HTTPS 地址。
- 保存和测试时，未提供 `id` 或地址与已存值不同时必填 `api_key`，缺失返回 400 `invalid_input`，`details.fields` 含 `{field: 'api_key', reason: 'required'}`。提供 `id` 且地址相同时可沿用原密钥。
- 响应的 `api_key_hint` 仅含末 4 位，密钥至多 4 位时留空。

#### 模型参数

- 每个租户保存一份向量模型配置，`provider_id` 指向本租户的供应商，`model` 是接口模型名，`timeout_ms` 是 1–2147483647 的毫秒整数。
- 内置 Agent 另有两个正整数参数 `context_window`（默认 131072）和 `max_output_tokens`（默认 4096）。保存要求 `context_window − ceil(context_window / 5) − max_output_tokens > 0`。模型测试只用供应商、模型和超时。
- `min_similarity` 接受 `[0, 1)` 内的数字或 `null`。省略时保存为 `null`，表示关闭相似度过滤。越界返回 `invalid_input`。只修改下限时沿用现有向量索引。

#### 测试与错误

- 连接测试向所填地址执行一次 `GET /models`，超时 10000 毫秒。模型测试使用所选供应商的地址和密钥。向量模型调用 Embeddings，内置 Agent 调用 Chat Completions。测试请求不保存配置。
- 测试成功和上游测试失败都返回 HTTP 200，`result` 分别为 `{ok: true}` 和 `{ok: false, code, message, reason}`，`code` 和 `reason` 对应错误码中的 `ai_*` 项。响应省略上游正文和密钥。
- 供应商不存在或不属于本租户时返回 404。名称重复或删除仍被引用的供应商时返回 409，分别为 `provider_name_exists`、`provider_in_use`。主密钥缺失或无效时保存返回 503 `model_secret_key_missing`。

### 运行状态

用户主体可查询按时段聚合的运行指标、通知和日志。

| 路径 | JSON 请求体 | 返回或动作 |
|---|---|---|
| `/status/get` | `{from?, to?, sections?}` | 用户。返回[指标和通知](#时间范围和通知) |
| `/log/list` | `{stream, type?, worker?, from, to, limit?, cursor?}` | 用户。按权限筛选[日志](#日志查询)，返回 `{items, next_cursor}` |

#### 时间范围和通知

`/status/get` 仅用户主体可调用。返回 `{notices, sections}`，请求可用 `sections` 数组选择 `drafts`、`health`、`retrieval`、`workers`、`usage`、`storage` 中需要计算的部分，省略时返回所有可用区块，传空数组只返回通知和空的 `sections`。

- `from`、`to` 为带时区的 ISO 8601 时间，区间左闭右开。省略 `to` 时截止当前时刻，省略 `from` 时取终点之前 30 天。跨度必须大于零且不超过 366 天，非法端点或跨度返回 400，`details.reason` 为 `invalid_range`。
- 有时间序列的区块各自返回 `bucket` 和 `series`。跨度不超过 48 小时用 `hour`，其余用 `day`，记忆健康固定用 `day`。每个点的 `t` 是 UTC 桶起点。未来桶与缺测指标留 `null`。
- 草稿提交与裁决、新增页和质量反馈按各自记录时间统计。模型 token 来自派生指标，调用次数和耗时来自任务日志。[基础设施与观测](decisions/09-infra-and-observability.md)

`notices` 只列需要人处理的事项，与所选时间范围和 `sections` 无关。没有通知时返回空数组。

| `type` | 通知的其他字段 |
|---|---|
| `embedding_not_configured`、`automation_user_missing`、`model_secret_key_missing` | 无 |
| `worker_failing` | `{worker, failures, error}`，后台任务连续失败达到上限 |
| `worker_stalled` | `{worker}`，后台任务心跳超时 |
| `drafts_configuration_paused`（配置错误的待审稿）、`drafts_queued_human`（其余待人工）、`tasks_failed`、`pages_index_failed`、`pages_needs_review` | `{count}`，按可读空间统计，只在大于 0 时出现 |

#### 草稿和记忆健康

- `drafts` 内有 `counts: {pending, processing, queued_human, attention, oldest_wait_minutes}`，序列包含 `submitted`、`approved`、`rejected`、`merged`。`attention` 按可读空间统计，口径与 `/draft/list` 的 `filters.attention: true` 相同。
- `health.counts` 包含 `needs_review`、`untagged_pages`、`pending_topics`。`needs_review` 与 `/memory/query` 同口径。`series.absorbed_pages` 以被并入的归档页的 `updated_at` 计数。`counts.cold_pages` 为调用者可见空间内创建时间早于 30 天前、且近 30 天在 `metric_page` 中没有对应正值 `page_recalls` 记录的 `active` 页数。

#### 检索与反馈指标

- `retrieval.counts.zero_hit_queries` 是所选时段内零命中查询的总次数，`retrieval.lists.zero_hit_queries` 按 `btrim(query)` 分组，每组为 `{query, count, last_at, sources}`。`last_at` 是最近一次发生的 ISO 8601 时间。`sources` 按名称去重并排序，依次取 API key 关联的 Agent 名、API key 名、日志的 `channel`。列表按 `count`、`last_at` 依次降序排列，最多 100 组。总次数和列表沿用检索统计的有效时间范围，只包含当前用户和其管理的 Agent 发出的非空 MCP 查询。
- `retrieval.counts.useful_feedback` 与 `retrieval.counts.irrelevant_feedback` 分别汇总所选时段内有访问日志覆盖的 `helpful` 和 `irrelevant` 反馈，与趋势各点之和一致。只计可读空间内的页面。反馈的 `request_id` 须关联同租户、反馈前 168 小时内的非浏览 MCP 查询（`channel = 'mcp'`、`tool = 'query'`），且访问和反馈的主体类型、主体 ID 及凭据 ID 一致。
- `retrieval.series` 的查询趋势按租户汇总。超出原始日志保留期的趋势桶留 `null`。上线后且完整落在保留期内的空桶，计数为 0，比率为 `null`。`latency_p50_ms`、`latency_p95_ms` 按桶聚合非空 MCP 查询的服务端检索耗时（毫秒），只使用带 `duration_ms` 的访问日志，桶内没有耗时记录或超出覆盖范围时返回 `null`。

#### 后台任务与模型调用

- `workers` 返回所有运行中 worker 的心跳 `workers`（含 `consecutive_failures`）、`counts: {pending_reviews, pending_vectors, index_failed_pages, ready_tasks}` 与 `lists.index_failed_pages`。`pending_reviews` 是可读空间内状态为 `pending` 的草稿数，`ready_tasks` 是租户内满足 worker 执行条件的整理任务数。列表最多 20 条 `{id, title}`，仅含可见的当前索引失败锁定页。序列点为 `{t, by_worker: {<name>: {failed}}}`，按租户统计 `job_finished` 中失败的轮次。超出任务日志保留期的桶返回 `by_worker: null`。
- `usage` 的 `by_model`、`by_provider` 各组返回三种 token 以及 `succeeded`、`failed`、`duration_p95_ms`。`succeeded` 与 `failed` 分别只数明确成功或失败的调用。该组没有带 `outcome` 的日志时，计数通常为 `null`。保留期内有 token 指标但无对应调用聚合行时，`succeeded` 为 0。耗时 p95 按模型和供应商各自计算，只使用带 `duration_ms` 的日志。超出任务日志覆盖范围时，计数和耗时为 `null`，token 仍可按指标保留范围返回。供应商按 ID 汇总，以当前名称为键，已删除的供应商回退到该 ID 最新调用记录中的名称，同名合并。没有供应商 ID 的记录只参与模型汇总。

#### 存储占用

仅在默认租户请求 `storage` 时计算。返回 `{database_bytes, groups: [{key, bytes, rows?, tables: [{name, bytes, rows}]}]}`。

`database_bytes` 是整个数据库的占用，普通表包含索引和 TOAST，超表包含分块。行数是估计值。前五类的占用和行数分别为各表之和。

| 类别 | 表 |
|---|---|
| `memory` | `page`、`page_chunk`、`page_project`、`project`、`task`、`consolidate_scan` |
| `drafts` | `draft`、`feedback` |
| `conversations` | `conversation`、`agent_run`、`conversation_message`、`agent_file` |
| `logs` | `log_access`、`log_audit`、`log_job` |
| `metrics` | `metric_biz`、`metric_page` |
| `other` | 占用为数据库总占用减去前五类后取非负值。`tables` 为空，省略 `rows` |

#### 日志查询

日志按 `principal_type`、`principal_id` 记录主体，`access` 另以 `key_id` 记录访问凭据。

`/log/list` 的 `access` 流按 `tool` 返回查询或读取类型，请求的 `type` 参数按 `tool` 筛选。审核审计以审核员 Agent 为主体，模型名记录在 `fields.model`。

- `stream: job` 时可用 `type` 选择 `job_finished` 或 `model_call`。只有 `job_finished` 可以再传 `worker`，按后台任务名精确筛选后分页。
- `model_call` 的 `fields.provider_id` 是供应商 ID，`fields.provider` 是调用时的供应商名称。
- 三种流的条目返回该行的列和 `fields`，省略 `id`、`tenant_id`、值为 `null` 的键，以及 `access.fields.returned`、`audit.fields.before` 和 `audit.fields.after`。权限与保留期见[基础设施与观测](decisions/09-infra-and-observability.md)。

## MCP

通过 Streamable HTTP `POST /mcp` 调用 MCP，使用 Bearer key。服务使用 `2026-07-28` 协议，也接受仍用 2025 版协议（`initialize` 握手）的客户端，例如 Claude 手机小组件。旧版请求无状态处理，响应为 SSE，不下发 instructions。`tools/list` 返回工具和入参 schema，`tools/call` 调用选定工具。请求头和结果解析见[调用示例](#调用示例)及[响应格式](#响应格式)。

`server/discover` 从 `server/package.json` 读取服务版本，并下发以下固定 instructions。

> x2 is this user's shared memory across agents and machines. Before relying on past decisions, preferences, project conventions or earlier troubleshooting, call `query` and use `read` for full pages. Pinned results are the most important pages on their topic: read and follow them before acting. When submitting, call `intake_standard` once per session before the first `submit` and follow it.

| 工具 | 参数与返回 |
|---|---|
| `query` | `{q?, spaces?, project?, kind?, rows?}`，`project` 是可选的项目名提示。项目名不存在时按未指定项目检索。`rows` 默认 5，上限 50。返回 `{request_id, pinned, hits, browse?, degraded?}`，`hits` 可能少于 `rows`。`browse` 和 `pinned` 的返回条件与 REST 相同。两个数组的元素形状相同，含 `id, rev, title, kind, space, projects, tags, snippet, snippet_heading?, updated_at` |
| `read` | `{id, offset?, rev?}`。续读时带首次读到的 `rev`。返回当前页正文、`tags`、分页信息、`origin`、可见的 `superseded_by`、概览相关的 `overview` 和 `stale_details`，以及结果 `request_id` |
| `submit` | 与 REST 草稿提交共用字段、校验、权限和回执 |
| `intake_standard` | `{}`，返回 `{text}`，包含提交流程及当前入库标准 |
| `feedback` | 与 REST 共用批量反馈形状 |
| `board` | `{op: "list", space?}` 返回 `{items}`，列出可读的有效卡。 `{op: "set", ...}` 和 `{op: "delete", ...}` 与 [board REST](#公告牌) 共用参数与返回 |
| `board_list` | `{space?}`，返回与 `board` 的 `list` 相同。带 `readOnlyHint` 标注，供只在后台运行只读工具的客户端使用，例如 Claude 手机小组件 |

## 错误码

编号区段为 1xxxx 入参、2xxxx 鉴权与权限、3xxxx 资源不存在、4xxxx 状态冲突、5xxxx 限流、6xxxx 依赖与内部。登记表见 [error-codes.ts](../server/src/shared/error-codes.ts)。下表的 HTTP 状态用于 HTTP 错误响应。模型测试结果、反馈逐项结果、内置工具结果和 SSE 事件各用所属接口的传输状态。

- `invalid_input` 按 `fields` 修正请求。401 检查凭据，403 检查主体类型、会话或空间权限。
- `page_changed` 从头读取。`idempotency_key_reused` 检查重试内容，不同草稿使用不同的幂等键。[幂等回执](#提交回执与重试)
- `request_not_found` 检查结果 ID、主体与 key，并考虑日志异步写入。[批量反馈](#批量反馈)
- `login_rate_limit` 按 `Retry-After` 等待后再试。

| 名称 | 业务码 | HTTP 状态 |
|---|---:|---:|
| `invalid_input` | 10001 | 400 |
| `invalid_range` | 10002 | 400 |
| `invalid_tag` | 10003 | 400 |
| `too_many_tags` | 10004 | 400 |
| `tags_server_managed` | 10005 | 400 |
| `invalid_page_count` | 10006 | 400 |
| `mixed_space` | 10007 | 400 |
| `request_id_required` | 10008 | 400 |
| `request_page_mismatch` | 10009 | 400 |
| `unknown_tool` | 10010 | 400 |
| `body_too_large` | 10011 | 413 |
| `unsupported_media_type` | 10012 | 415 |
| `missing_authorization_header` | 20001 | 401 |
| `invalid_api_key` | 20002 | 401 |
| `invalid_credentials` | 20003 | 401 |
| `invalid_session` | 20004 | 401 |
| `user_required` | 20005 | 403 |
| `session_required` | 20006 | 403 |
| `invalid_origin` | 20007 | 403 |
| `space_read_only` | 20008 | 403 |
| `review_context_not_visible` | 20009 | 403 |
| `revise_target_not_writable` | 20010 | 403 |
| `conversation_access_revoked` | 20011 | 403 |
| `wrong_password` | 20012 | 400 |
| `session_changed` | 20013 | 409 |
| `not_found` | 30001 | 404 |
| `unknown_project` | 30002 | 400 |
| `request_not_found` | 30003 | 400 |
| `publication_failed` | 40001 | 409 |
| `page_pinned` | 40002 | 409 |
| `target_not_active` | 40003 | 409 |
| `draft_not_ai_rejected` | 40004 | 409 |
| `draft_delete_cannot_overrule` | 40005 | 409 |
| `draft_already_decided` | 40006 | 409 |
| `key_exists` | 40007 | 409 |
| `agent_exists` | 40008 | 409 |
| `project_exists` | 40009 | 409 |
| `provider_name_exists` | 40010 | 409 |
| `provider_in_use` | 40011 | 409 |
| `conversation_archived` | 40012 | 409 |
| `run_in_progress` | 40013 | 409 |
| `tags_conflict` | 40014 | 409 |
| `page_not_active` | 40015 | 409 |
| `page_changed` | 40016 | 409 |
| `task_overlap` | 40017 | 409 |
| `task_state_invalid` | 40018 | 409 |
| `idempotency_key_reused` | 40019 | 409 |
| `board_card_limit` | 40020 | 409 |
| `review_stale` | 40021 | 409 |
| `board_card_exists` | 40022 | 409 |
| `page_is_overview` | 40023 | 409 |
| `login_rate_limit` | 50001 | 429 |
| `ai_rate_limited` | 50002 | 429 |
| `database_unavailable` | 60001 | 503 |
| `internal_error` | 60002 | 500 |
| `model_secret_key_missing` | 60003 | 503 |
| `model_api_key_unavailable` | 60004 | 503 |
| `ai_not_configured` | 60005 | 503 |
| `ai_prompt_unavailable` | 60006 | 503 |
| `ai_invalid_endpoint` | 60007 | 503 |
| `ai_auth_failed` | 60008 | 503 |
| `ai_timeout` | 60009 | 503 |
| `ai_provider_error` | 60010 | 503 |
| `ai_http_error` | 60011 | 503 |
| `ai_context_exceeded` | 60012 | 503 |
| `ai_call_failed` | 60013 | 503 |
| `ai_output_truncated` | 60014 | 503 |
| `ai_invalid_json` | 60015 | 503 |
| `ai_invalid_references` | 60016 | 503 |
| `ai_invalid_response` | 60017 | 503 |
| `embedding_not_configured` | 60018 | 503 |
| `embedding_auth_failed` | 60019 | 503 |
| `embedding_failed` | 60020 | 503 |
| `context_budget` | 60021 | 500 |
| `run_request_quota` | 60022 | 500 |
| `run_deadline` | 60023 | 500 |
| `run_stage_budget` | 60024 | 500 |
| `tool_failed` | 60025 | 500 |
| `not_executed` | 60026 | 500 |
