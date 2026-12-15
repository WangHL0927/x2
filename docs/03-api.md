# API 契约

脚本和自写客户端可通过 HTTP 或 MCP 调用 X2。设计背景见[决策记录](decisions/README.md)。

[调用示例](#调用示例) · [鉴权](#鉴权) · [响应格式](#响应格式) · [HTTP 接口](#http-接口前缀-v1json) · [MCP](#mcp) · [错误码](#错误码)

## 调用示例

替换服务基址 `https://x2.example.com`，在执行环境设置 `X2_API_KEY`。[签发密钥](../README.md#接入-agent)

**HTTP · 列出可读空间**

```sh
curl -sSi https://x2.example.com/v1/space/list \
  -H "Authorization: Bearer ${X2_API_KEY}" \
  -H 'Content-Type: application/json' --data '{}'
```

HTTP 200 响应中的 ID 为示例值。

```json
{"code":0,"message":"ok",
 "request_id":"00000000-0000-4000-8000-000000000010","result":{
  "items":[{"id":"00000000-0000-4000-8000-000000000001",
            "space":"agent:writer","access":"write","page_count":0},
           {"id":"00000000-0000-4000-8000-000000000002",
            "space":"global","access":"write","page_count":0}],
  "total":2}}
```

**MCP · 浏览可读记忆**

```sh
curl -sSi https://x2.example.com/mcp \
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

JSON-RPC 成功响应的 `result.content[0].text` 是 JSON 字符串。无可见的有效页时，解析后含 `request_id`、空的 `pinned` 和 `hits` 数组及 `browse: true`。

## 响应格式

- 成功：`{code: 0, message: "ok", request_id, result}`。资源放在 `result` 里；没有负载时 `result` 为 `null`。只做写入的接口（创建、改名、设置、删除、授权、重试、放弃等）不返回内容，`result` 为 `null`，下表注明返回内容的除外。
- 失败：`{code, message, request_id, details}`，HTTP 状态码照实返回。
  - `code` 是[错误码表](#错误码)登记的数字业务码，`details.reason` 是同一条记录的名称。
  - `details` 为 `{reason, fields?, context?, retry_after_seconds?}`。HTTP 400 的通用入参校验使用 `invalid_input`；有专门错误码的校验（如 `invalid_tag`、`mixed_space`）直接返回该码。`fields` 每项为 `{field, reason, message?}`，字段原因取值为 `required`、`unsupported`、`empty_patch`、`invalid`。
  - `message` 只给人看，程序不得拿它做分支判断。
- HTTP 信封的 `request_id` 用于请求追踪，取请求头 `X-Request-Id` 或由服务端生成。反馈取 query 或 read 结果正文的 `request_id`。传入追踪头时，或同一 MCP 请求内已有一次 query/read 调用时，服务端另分配结果 ID。
- 分页：`page`（默认 1）和 `rows` 放在请求体顶层。草稿列表筛选使用 `filters`，记忆检索参数直接放在顶层。
  - `/draft/list`、`/space/list` 和 `/board/list` 的 `rows` 默认 100，上限 1000，`result` 包含 `{items, total}`。
  - `/memory/query` 的 `rows` 默认 5，上限 50，`result` 含 `request_id`、`pinned`、`hits`、`total` 和可选的 `browse`、`degraded`。
- MCP 的 HTTP 401 响应含 `message`、`request_id` 和 `WWW-Authenticate: Bearer` 响应头。JSON-RPC 协议错误看顶层 `error`，工具失败看 `result.isError: true`，并解析 `result.content[0].text` 的 `{code, message, reason, fields?, context?}`。SSE `error`、批量反馈拒收项和内置工具的 `error` 值使用同一对象。公告牌工具的错误使用 `{code, message, details}`，字段错误位于 `details.fields`。

## 鉴权

- **服务（agent、脚本）**使用 `Authorization: Bearer <key>`。key 是 32 字节的随机数，用 base64url 编码，库里只存 SHA-256。明文只在创建时输出一次。
- 每把 key 绑定一个租户内的用户或 Agent。两者各自拥有权限。仅用户主体可以审核草稿和管理项目与 Agent。用户只能管理由自己负责的外部 Agent。内置 Agent 无 API key。
- **浏览器 console** 使用租户、用户名和密码登录。租户省略时使用 `default`。服务器设置 30 天有效的 `x2_session` cookie，属性为 `HttpOnly`、`SameSite=Strict`、`Path=/`，数据库仅存 token 的 SHA-256。
- 通过 cookie 鉴权的所有 POST 都必须携带同源 `Origin`，同源比较包含协议、Host 和端口。设置 `COOKIE_SECURE=false` 可在本机 HTTP 下使用 cookie，默认值为 `true`，此时公开 Origin 必须是 HTTPS。反向代理需保留浏览器访问的 Host。若需按代理转发的客户端 IP 限流，使用 `TRUST_PROXY` 指定可信代理的 IP 或 CIDR（逗号分隔）。
- 受保护接口同时收到两种凭据时优先校验 Bearer。登录接受用户名和密码，`POST /auth/me`、`POST /auth/logout` 和 `POST /auth/password` 需要浏览器会话。`/mcp` 仅接受 Bearer。
- 无有效凭据返回 401。已认证但主体须为用户时返回 403 `user_required`，必须使用浏览器会话时返回 403 `session_required`。
- 登录凭据无效统一返回 401，`details.reason = invalid_credentials`。同一 IP 或用户名在 15 分钟内累计 5 次失败，锁定 15 分钟，返回 429（`details.reason = login_rate_limit`），并给出 `details.retry_after_seconds` 和 `Retry-After`。计数保存在当前进程内存中。
- 修改密码时，新密码须至少 12 个字符且至多 72 个 UTF-8 字节。当前密码错误返回 400，`details.reason = wrong_password`，并计入登录共用的 IP 和租户内用户名失败计数。触发锁定或处于锁定期间时返回相同的 429。改密成功后保留当前会话，删除该用户的其他会话。
- 创建用户或 Agent、签发 key 和重置密码见[服务端命令](../server/README.md#命令)。本机开发见[开发模式](../README.md#开发模式)。

## 租户、空间与项目

- 空间标识为 `global`、`user:<name>`、`agent:<name>` 和预留的 `team:<name>`，名称为小写。每个租户有自己的 `global`。用户和 Agent 对全局空间、自己的空间以及获得写授权的空间可读写。写授权包含读权限。用户还可审核、读写自己管理的 Agent 空间。授权由空间决定。
- 访问不可见的空间或其中的资源返回 404。对只读空间提交草稿或写管理设置返回 403，`details.reason = space_read_only`。可读空间的页允许提交反馈。检索中的空间筛选与可读空间取交集。Agent 调用管理接口返回 403。
- 项目名称在租户内唯一。页面可以关联多个项目。每个租户初始化一个名为 `default` 的默认项目，可以改名。项目归属由提交者填写的 `projects` 和下文的发布规则决定。检索可以指定项目来调整排序和置顶范围，详见[记忆查询与读取](#记忆查询与读取)。

草稿、反馈和访问日志记录 `principal_type`（`user` 或 `agent`）、`principal_id`、`key_id` 和 `channel`。会话没有 `key_id`。渠道为 `console`（会话访问 /v1）、`api`（Bearer 访问 /v1）、`mcp`、对话助手（`assistant`，界面显示为“哈基基”）、`review`（审核）或 `curate`（整理）。

## HTTP 接口（前缀 `/v1`，JSON）

所有接口使用 POST，参数放在 JSON 请求体中。无参数的接口可发送 `{}`。

| 方法和路径 | JSON 请求体 | 返回或动作 |
|---|---|---|
| `POST /auth/login` | `{tenant?, username, password}` | 设置会话 cookie，返回 `{username}` |
| `POST /auth/logout` | `{}` | 删除会话、清除 cookie，返回 null |
| `POST /auth/me` | `{}` | 返回当前登录用户的 `{id, username}` |
| `POST /auth/password` | `{current_password, new_password}` | 校验当前密码后更新密码，删除其他会话，返回 null |
| `POST /auth/key-list` | `{}` | 列出当前用户自己的 key：`{items: [{id, name, revoked_at}]}` |
| `POST /auth/key-revoke` | `{id}` | 吊销当前用户自己的 key，返回 null |
| `POST /conversation/list` | `{cursor?, rows?, q?}` | 用户。列出未归档会话。可选 `q` 为 1–100 字符，去首尾空白后按标题做不区分大小写的字面子串匹配。空白表示全部，翻页保持同一搜索词，返回 `{items: [{id, title, updated_at}], next_cursor}` |
| `POST /conversation/get` | `{id}` | 用户。返回会话详情、全量消息和运行。按 ID 可读取归档会话 |
| `POST /conversation/agent-list` | `{agent_id, page?, rows?}` | 用户。按处理对象所在空间的读权限过滤，列出该内置 Agent 处理的草稿或任务会话 |
| `POST /conversation/by-draft` | `{draft_id}` | 可读该草稿的用户。返回 `{id}`，尚无会话时返回 `null` |
| `POST /conversation/agent-get` | `{id}` | 用户。[内置 Agent 回放](#内置-agent-会话) |
| `POST /conversation/send` | `{conversation_id?, content, timezone?}` | 用户。发送消息，省略 ID 时新建会话。返回 SSE |
| `POST /conversation/rename` | `{id, title}` | 用户。去首尾空白后为 1–100 字，设置 `title_source = 'user'`，返回 null |
| `POST /conversation/archive` | `{id}` | 用户。设置归档时间，返回 null |
| `POST /memory/query` | [查询参数](#记忆查询与读取) | 按空间检索 |
| `POST /page/get` | `{id, offset?, rev?}` | 按 ID 读取当前页，支持按字符续读 |
| `POST /page/review/confirm` | `{id, snapshot}` | 用户。确认当前页无需改动，返回[复核状态](#页面复核) |
| `POST /page/related` | `{id, include_reason?}` | 返回最多 5 条调用者可见的相关记忆 |
| `POST /page/tags/set` | `{id, tags, locked?, expected: {tags, tags_locked}}` | 用户主体。要求页面有效且所在空间可写。返回 `{tags, tags_locked}` |
| `POST /space/list` | `{page?, rows?}` | 每项为 `{id, space, access, page_count}`。页数含归档页，排除已删除页 |
| `POST /draft/submit` | [草稿提交字段](#草稿提交与审核) | 提交草稿，返回 `{draft_id}` |
| `POST /draft/list` | `{page?, rows?, sort?, filters?}` | 用户。[草稿列表](#草稿提交与审核) |
| `POST /draft/get` | `{id}` | 用户主体。读取可读空间内的草稿及裁决，含 `can_review` |
| `POST /draft/approve` | `{id, reason}` | 用户。通过可写空间内的草稿，返回 `{state, decision, page_id}`（驳回、改判同） |
| `POST /draft/overrule` | `{id, reason}` | 用户。[改判 AI 裁决](#草稿提交与审核) |
| `POST /draft/requeue` | `{ids}` | 用户。将选中的待人工草稿重新送审，每次最多 100 条，返回 `{requeued}` |
| `POST /draft/reject` | `{id, reason}` | 用户。驳回可写空间内的草稿 |
| `POST /feedback/submit` | [反馈提交字段](#批量反馈) | 提交可读页的版本反馈 |
| `POST /task/list` | `{id?, state?, kind?, page?, rows?}` | 用户。[任务列表](#任务队列) |
| `POST /task/create` | `{kind, page_ids, instruction?, return_id?}` | 用户。创建[任务](#任务队列)，默认返回 null，指定 `return_id: true` 时返回 `{id}` |
| `POST /task/retry` | `{id}` | 用户。重试失败或已放弃的任务 |
| `POST /task/dismiss` | `{id}` | 用户。放弃排队中、失败或租约到期的任务 |
| `POST /task/summary` | `{}` | 用户。[整理概况](#任务队列) |
| `POST /status/get` | `{from?, to?, sections?}` | 用户。[运行状态](#运行状态) |
| `POST /log/list` | `{stream, type?, worker?, from, to, limit?, cursor?}` | 用户。按权限筛选[日志](#运行状态)，返回 `{items, next_cursor}` |
| `POST /project/list` | `{}` | 用户。返回本租户的 `{items}`，每项为 `{id, name}` |
| `POST /project/create` | `{name}` | 用户。创建项目 |
| `POST /project/rename` | `{id, name}` | 用户。改名 |
| `POST /provider/list` | `{}` | 用户。返回本租户的 `{items}`，每项为供应商 |
| `POST /provider/detail` | `{id}` | 用户。返回指定供应商 |
| `POST /provider/save` | `{id?, name, base_url, api_key?}` | 用户。省略 ID 时新建，返回已保存的供应商 |
| `POST /provider/delete` | `{id}` | 用户。删除未被内置 Agent 或向量模型引用的供应商，返回 null |
| `POST /provider/test` | `{id?, base_url, api_key?}` | 用户。测试表单中的接口地址和密钥，返回测试结果 |
| `POST /embedding/get` | `{}` | 用户。返回本租户的 `{provider_id, model, timeout_ms, min_similarity}`，未配置时返回 null |
| `POST /embedding/save` | `{provider_id, model, timeout_ms, min_similarity?}` | 用户。保存向量模型配置，返回与 `/embedding/get` 相同的字段 |
| `POST /embedding/test` | `{provider_id, model, timeout_ms}` | 用户。测试所选向量模型，返回测试结果 |
| `POST /agent/list` | `{}` | 用户。返回本租户的内置 Agent 和自己管理的外部 Agent，格式为 `{items}`。外部 Agent 项含默认空间、停用时间、授权、key 元数据和最后使用时间 |
| `POST /agent/create` | `{name}` | 用户。创建 Agent 及其空间，当前用户负责管理 |
| `POST /agent/update` | `{id, default_space_id?, disabled?}` | 管理者。设置外部 Agent 的默认空间、启用或停用。默认空间传 null 时使用 Agent 自己的空间 |
| `POST /agent/model/save` | `{id, provider_id, model, timeout_ms, context_window, max_output_tokens}` | 用户。保存本租户内置 Agent 的模型配置，成功返回 null |
| `POST /agent/model/test` | `{id, provider_id, model, timeout_ms}` | 用户。测试本租户内置 Agent 表单中的模型，返回测试结果 |
| `POST /agent/grant` | `{id, space_id, access}` | 管理者。为 Agent 授予自己可写空间的 `read` 或 `write` |
| `POST /agent/revoke-grant` | `{id, space_id}` | 管理者。撤销该授权，若默认空间失去写权限则回到 Agent 自己的空间 |
| `POST /agent/key-create` | `{id, name}` | 管理者。返回 `{key}`，只在本次响应返回明文 |
| `POST /agent/key-revoke` | `{id, key_id}` | 管理者。吊销该 Agent 的 key |

- `min_similarity` 接受 `[0, 1)` 内的数字或 `null`。省略时保存为 `null`，表示关闭相似度过滤。越界返回 `invalid_input`。只修改下限时沿用现有向量索引。
- `/agent/list` 的每项带 `builtin` 和 `profile`。内置 Agent 包括 `reviewer`（审核员）、`curator`（整理员）与对话助手。内置配置含 `provider_id, model, timeout_ms, context_window, max_output_tokens, prompt, rev, updated_at, updated_by`。模型未配置时 `provider_id, model, timeout_ms` 均为 null。提示词只读，空提示词使用默认值。外部 Agent 的 `profile` 为 `null`。

### 公告牌

| 接口 | JSON 请求 | 结果 |
|---|---|---|
| `POST /board/list` | `{space?, status?, rows?, page?}` | `{items, total}`，仅含可读空间。默认 `active` 按最后更新倒序，`ended` 按结束时间倒序 |
| `POST /board/set` | `{space?, key, text, ttl_hours?, expires_at?, type?, data?, name?, description?, create_only?}` | 默认创建或覆盖同空间同键的当前公告，返回写入后的卡片。传 `create_only: true` 时仅新建，已有同键生效公告返回 409 `board_card_exists`。已结束的键可复用 |
| `POST /board/delete` | `{space?, key}` | 删除当前公告，返回删除前的卡片。缺失或已过期时返回 `not_found` |
| `POST /board/delta` | `{host, session_id, ack?, full?}` | `{version, full, cards, removed}`，仅接受 Bearer key |

卡片为 `{space, key, name, type, text, data, description, expires_at, updated_at, updated_by: {type, name}}`。历史额外返回 `reason`（`deleted` 或 `expired`）和 `ended_at`。写入省略 `space` 时使用主体默认写入空间，指定不可见空间返回 404，只读空间返回 403。

`key` 符合 `^[a-z0-9][a-z0-9._-]{0,63}$`，`name` 最多 64 字符，`description` 最多 500 字符。写入将 `text` 中的换行替换为空格，移除控制和零宽字符，结果须为 1–200 字符。`type` 默认 `text`，此时省略 `data`。`number` 要求 `data: {value, unit?}`，`value` 为有限数，`unit` 最多 16 字符。`ttl_hours`（正数）与 `expires_at`（带时区的 ISO 8601 时间）恰选一项。到期时间须在未来 30 天内。每空间限 50 张有效卡，过期卡不占名额。

`host` 为 `claude`、`codex` 或 `cursor`。`session_id` 为 1–256 字符，Cursor 客户端使用 `conversation_id`。游标按凭据、宿主和会话隔离。新会话、请求 `full: true` 或可读空间变化时返回完整有效卡片和空的 `removed`。其余请求只返回游标后的每个空间及键的最终状态，以及自上次读取后到期的已确认卡。移除项为 `{space, key, reason}`。客户端成功注入后，把此响应的 `version` 作为下一次的 `ack`。全量重置游标，增量游标只接受不超过快照版本的确认。

写入与删除记入审计流，类型为 `board_set` 和 `board_delete`，`fields.object_type` 为 `board`。历史保留 30 天，游标空闲 7 天后清理。详见[公告牌决策](decisions/11-board.md)。

### 模型供应商与模型配置

- 供应商字段为 `{id, name, base_url, api_key_hint, created_at, updated_at}`。`name` 在租户内唯一，`base_url` 只接受不带账号密码的 HTTP 或 HTTPS 地址。保存和测试时，缺少 `id` 或地址与已存值不同时必填 `api_key`，缺失则返回 400 `invalid_input`，`details.fields` 包含 `{field: 'api_key', reason: 'required'}`。提供 `id` 且地址相同时可沿用原密钥。响应只返回末 4 位 `api_key_hint`，密钥至多 4 位时留空。
- 向量模型字段为 `{provider_id, model, timeout_ms}`，每个租户一份配置。`provider_id` 指向本租户供应商，`model` 是接口模型名，`timeout_ms` 是 1–2147483647 的毫秒整数。内置 Agent 另有两个正整数参数 `context_window`（默认 131072）与 `max_output_tokens`（默认 4096）。保存时要求 `context_window − ceil(context_window / 5) − max_output_tokens > 0`。模型测试只使用供应商、模型和超时。
- 连接测试向所填地址执行一次 `GET /models`，超时 10000 毫秒。模型测试使用所选供应商的地址和密钥。向量模型调用 Embeddings，内置 Agent 调用 Chat Completions。测试请求不保存配置。
- 不存在或不属于本租户的供应商返回 404。名称重复或删除被引用的供应商时返回 409，`details.reason` 分别为 `provider_name_exists`、`provider_in_use`。主密钥缺失或无效时保存返回 503 `model_secret_key_missing`。模型测试成功和上游测试失败均返回 HTTP 200，`result` 为 `{ok: true}` 或 `{ok: false, code, message, reason}`，`code` 与 `reason` 同错误对象，取登记表中的 `ai_*` 项。响应不带上游正文或密钥。

### Agent 活动

- `last_used_at` 为现存活动记录的最新时间（ISO 8601），暂无记录时为 `null`。
- 按 Agent 名下的 API key 归属记录，包含已吊销的 key。使用 query、read、实际提交的草稿和实际写入的反馈记录。query 和 read 日志异步写入，最后使用时间受记录保留期影响。

### 对话

- 仅接受用户 key 或同源 console 会话。归属按租户和用户判断，其他用户的会话返回 404。列表按 `(updated_at, id)` 倒序，`rows` 默认 30，上限 100。翻页透传 `next_cursor`，其值为 `null` 时已到末页。
- `/conversation/get` 返回 `{id, title, title_source, summary_seq, archived_at, created_at, updated_at, messages, runs}`。`title_source` 取 `auto`、`model` 或 `user`。消息按 `seq` 正序，字段为 `{id, conversation_id, run_id, seq, role, content, tool_calls, tool_call_id, created_at}`。`tool_calls` 的元素为 `{id, name, arguments}`，`arguments` 是模型给出的原始字符串。运行字段为 `{id, status, error, started_at, finished_at}`，状态取 `running`、`succeeded`、`failed`、`cancelled`。
- `/conversation/send` 的 `content` 为 1–20000 字。`timezone` 传 IANA 时区名，省略或无效时使用 UTC。建立运行前的错误使用 JSON 信封。模型未配置返回 503 `ai_not_configured`，归档会话返回 409 `conversation_archived`，已有进行中运行返回 409 `run_in_progress`。会话读到过的页所在空间中，只要有一个当前用户已不可读，`/conversation/get` 与 `/conversation/send` 均返回 403 `conversation_access_revoked`。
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

- 用户可访问列表、按草稿或任务定位和回放，均按处理对象所在空间的读权限过滤。不可见的草稿、任务或会话返回 404。回放保留运行记录，隐藏包含其他不可读空间内容的整次运行消息。
- `/conversation/agent-list` 返回 `{items, total}`。`page` 从 1 起，`rows` 默认 30、上限 100，按 `(updated_at, id)` 倒序。每项共有 `{id, title, state, updated_at, duration_ms, steps, tokens}`。审核员会话带 `draft_id`，整理员会话带 `task_id`、`kind`（`consolidate` 或 `correct`）和 `page_count`。状态取当前草稿或任务状态，耗时、步数和 token 取最新运行。步数按模型回复计，尚无耗时或 token 记录时为 `null`。
- `/conversation/agent-get` 返回 `{id, agent_id, agent_name, title, updated_at, duration_ms, steps, tokens, messages, runs, files}` 和处理对象的 `draft_id` 或 `task_id`。`files` 是工作目录中按路径排序的 `{path, content}`。工作目录可能含有不可读空间的内容时，隐藏文件及受影响的运行消息。消息格式与对话相同，`tool_calls` 的元素可带 `analysis: {requests, tokens, status}`。运行另带 `attempt` 和 `profile_rev`，按尝试顺序返回。租约过期的运行记为 `failed`，错误码为 `interrupted`。审核裁决的 `decision.run_id` 指向应用该裁决的运行。
- 常规草稿审核、修订、合并正文及整理稿审核均使用内置会话，重试沿用会话。[运行与预算](decisions/07-builtin-agents.md#决定)

### 记忆查询与读取

- `/memory/query` 接受 `q`、`spaces`、`project`、`project_only`、`kind`、`page`、`rows`、`sort`、`has_negative_feedback`、`needs_review`、`cold` 和 `untagged`，均为可选。
- 正式页的 `kind` 取 `rule`（置顶）、`knowledge`（知识）、`fragment`（碎片）。置顶是同一主题里最重要的页，记录 agent 遇到该主题时必须遵守的既定决定、偏好或约定。REST 和 MCP 的正式页查询与读取均返回已存储的 `kind`。REST `/memory/query` 和 MCP `query` 的 `kind` 筛选均接受这三个值。
- `/memory/query` 返回 `{request_id, pinned, hits, total, browse?, degraded?}`。浏览时返回 `browse: true`，有搜索词时省略 `browse`。有搜索词且未指定 `kind` 时，在 `pinned` 单独返回最多 3 条相关置顶页。浏览、指定 `kind` 或没有置顶命中时，`pinned` 为空数组。其余页面仍可进入 `hits`，包括超出 3 条的置顶页和其他项目的规则。两个数组的元素形状相同，含 `id, rev, title, kind, space, projects, tags, snippet, snippet_heading?, updated_at, has_negative_feedback, change, absorbed_count`。
- 指定 `project` 时，只有关联该项目的规则和通用规则能进入 `pinned`。通用规则指未关联项目或只关联默认项目的规则。省略 `project` 时，各项目的规则都可以置顶。REST 的 `project_only: true` 对两个数组都严格按项目过滤。
- 检索能在当前正文、标题和标签中查找独立的标识符，忽略英文大小写。支持 7–40 位十六进制提交号、64 位摘要、UUID、`#417` 这样的独立编号、`ERR-1024`、`E1234` 等错误码及部分字母数字混合的设备编号。短提交号也能匹配完整 40 位提交号的前缀。带仓库名的 `repo#417` 不会拆成 `#417` 做精确匹配。正文命中时，摘要显示命中位置附近的原文。
- 单独查询一个标识符（不加引号或反引号）时只返回精确匹配，最多取 50 个普通候选，不调用向量服务。纯数字有其他含义，保留常规检索。标识符与描述混合时也保留常规检索。按相关度排序时，优先精确命中，再优先当前项目，最后比较检索得分。
- 单搜 `#417` 时跨项目查找独立编号。用 `release #417` 这类带描述的查询时，指定 `project` 才会优先匹配该项目的编号，未指定时按常规检索排序。查询还含提交号等其他标识符时，只用这些更具体的标识符做精确匹配。
- 常规非空查询走标题、标签关键词和分片向量两路。标识符的精确匹配计入关键词候选，优先入选且不受最低匹配词数限制。两路在筛选后各取前 50 页，按 RRF 合并。向量查询可用且页已按当前模型索引时，除标识符精确命中外，只靠关键词命中的页须匹配至少两个不同的查询词。单词查询匹配该词即可。返回的 `hits` 可能少于 `rows`。REST 的 `total` 是通过匹配门槛并排除 `pinned` 中的页后，两路候选去重的数量，最多 100。空 `q` 浏览所有可见有效页，`total` 为完整计数。多字查询时，单码点查询词只参与标签的精确匹配。整个查询只有一个码点时，也匹配标题。
- 向量命中可返回当前版本分片的 `snippet` 和 `snippet_heading`。旧向量参与排序且正文没有精确命中时，摘要取当前正文开头。
- 需要语义检索但 embedding 未配置、超时或失败时，返回 `degraded: true` 并使用关键词结果。翻页途中降级可能造成跳过或重复。正常检索和浏览省略该字段。
- 需要语义检索时，`q` 会发给 embedding 服务。草稿在审核找相关页时，标题加正文开头（合计约 800 个字符）也会发给 embedding 服务。
- `sort: "updated"` 按页的 `updated_at` 倒序，以 ID 打破同时间的并列。REST 的 `project` 接受项目名，项目不存在时返回 400 `unknown_project`。`project_only: true` 要求提供 `project`。console 记忆页的 URL 使用项目 ID，查询时传该 ID 对应的当前项目名。`has_negative_feedback: true` 仅匹配当前版本已有负面质量反馈的页。`needs_review: true` 仅匹配仍有[待复核事项](#页面复核)的有效页。`cold: true` 仅匹配与 `health.counts.cold_pages` 相同的冷门页，`untagged: true` 仅匹配标签数组为空的页。两者均为布尔值，省略或传 `false` 不限制结果。所有筛选取交集，在分页前执行。
- HTTP 用户在 `/memory/query` 的 `hits` 和 `pinned` 条目及 `/page/get` 详情中可见 `latest_correction`。按同空间、同页的 `correct` 任务以 `created_at desc, id desc` 排序，只看第一条。失败或无需修改时返回 `{id, outcome}`，其中 `outcome` 为 `failed` 或 `no_change`，其余情况返回 `null`。当前版本的质量反馈单独计算，两种复核原因可并存。Agent 和 MCP 不返回该字段。
- `change` 在 `rev = 1` 时为 `created`，其余为 `updated`。`absorbed_count` 统计调用者可见空间里被并入该页的归档页。
- `/page/get` 按 ID 读取可见的当前页。已删除页返回 404。结果含 `request_id, id, kind, title, space, projects, status, rev, body, next_offset, updated_at, tags` 及 console 所需的 `tags_locked, evidence_snippet, feedback, noted_quality_feedback, recalls_30d`。正文偏移按 Unicode 字符计，每次最多 100,000 个字符，`next_offset` 为空表示读完。
- REST 和 MCP 续读仅在 `offset > 0` 且传入的 `rev` 与当前版不同时报 `page_changed`。HTTP 为 409（`details.reason` 和 `details.context.rev`）。MCP 为 `isError: true`（文本 JSON 的 `reason` 和 `context.rev`）。冲突后从头读。省略 `rev` 会按当前版截取，可能拼接到不同版本的正文。
- 被并入页按 ID 读取时返回自己的归档内容与版本。若调用者能看到并入目标，REST 和 MCP 均附 `superseded_by: {id, title, status}`。目标已删除时附 `{id, status: "deleted"}`，不带标题。
- `origin` 为 `{kind: "draft", draft_id, submitter}`、`{kind: "hidden"}` 或 `{kind: "system"}`。关联草稿及其原草稿均可见时才显示草稿身份和来源。`submitter` 为 `{type, id, name}`。正式页没有关联草稿时标为系统写入。REST 另给 `evidence_snippet`：来源草稿证据里第一条非空摘录，没有时为 null。
- `feedback` 按当前版本和类型计数，`noted_quality_feedback` 是当前版本带说明的质量反馈条数。console 的 `recalls_30d` 按租户和页面汇总最近 30 个 UTC 自然日（含今天）的 `page_recalls`，无记录时为 0。
- `/page/related` 默认返回 `{items: [{id, title}]}`。传入 `include_reason: true` 时每项附最高优先级的 `reason`，其中 `tag` 另附共同标签数量 `shared_tag_count`。候选为调用者可见的有效页，排除当前页。先选标题在正文中出现的页（`reference`，标题至少 4 个字符，忽略大小写），再按共享标签数选页（`tag`），最后选共享项目的页（`project`）。同优先级按更新时间倒序、ID 升序排列。
- query 与 read 异步写入访问日志。query 日志原样保存 `q`，并记录实际返回的 ID、版本和命中数。单独按 `kind` 筛选仍可归属。`project_only`、`has_negative_feedback`、`needs_review`、`cold` 或 `untagged` 为真时跳过记录。
- MCP 和 REST 的查询访问日志在 `fields.project_status` 区分未传项目名（`omitted`）、已识别（`resolved`）和未找到（`unknown`）。只有已识别时才记录 `fields.project_id` 和查询时的 `fields.project_name`。未登记的名称不会写入这些字段。MCP 遇到未知项目会回退到普通查询，REST 仍返回 400，不产生该次查询的访问日志。
- 在控制台「观测 → 日志 → 查询记录」展开一条查询，或通过 `/log/list`（`stream: access`、`type: query`）查看。项目字段沿用[访问日志的权限与保留期](#运行状态)。
- 历史日志、内置 Agent 查询和 `read` 没有项目状态。统计项目提示使用率时，按渠道分组，在当前可见的成功查询中，仅统计带项目状态且查询文本非空的记录，计算 `resolved` 和 `unknown` 合计所占的比例。这个比例不涵盖未写入访问日志的请求。

### 页面复核

- HTTP 用户的 `/memory/query` 为 `hits` 和 `pinned` 条目返回 `needs_review`，`/page/get` 为详情返回 `review: {needs_review, snapshot, confirmed_by, confirmed_at}`。确认人用户名和时间取该页最后一次确认，未确认时两者均为 `null`。有新问题时仍保留上次确认信息。Agent 和 MCP 不返回这些新增字段。
- `snapshot` 含 `rev`、`feedback_total`、`correction_id`、`correction_generation`。前两项是当前版本和该版本去重后的质量反馈总数，后两项是 `latest_correction` 指向的任务 ID 与执行代次，没有对应结果时均为 `null`。
- 有效页满足下列任一条件即待复核。其一，当前版本的质量反馈尚未确认或数量增加。其二，最近的单页整理失败或无需改动，且该任务的这次执行尚未确认。两项独立计算。重复反馈和旧版反馈不增加当前版本的待办，更新正文也不会重新打开已确认的旧任务。
- `POST /page/review/confirm` 原样传回读取时的 `snapshot`。成功后为整个空间确认该页本次复核，返回更新后的 `review`，原反馈、内容版本、任务状态和负面筛选结果保持不变。重复提交相同且仍有效的已确认快照，返回原记录，不覆盖确认人和时间。
- 仅可写用户可提交。无权读取或页面失效返回 404，只读空间或 Agent 返回 403。快照已变化或没有可确认的事项时返回 409 `review_stale`，重新读取详情并核对后再决定是否确认。

### 页面标签

- 用户可通过 `/page/tags/set` 替换或清空有效页的标签。保存默认上锁，传 `locked: false` 可保存并解锁。修改不会推进内容版本或更新时间。
- `expected` 使用读取页详情时的标签和锁状态。标签或锁已变化时返回 409 `tags_conflict`。归档页返回 409 `page_not_active`，已删除页返回 404。

### 批量反馈

- 提交 `{items, session_id?}`。每批 1–50 条，每项为 `{page_id, rev, type, note?, request_id?}`。支持当前版本及之前的版本号，范围为 `1 ≤ rev ≤ page.rev`。
- `helpful` 和 `irrelevant` 要求结果正文的 `request_id`。质量反馈包括 `wrong`、`stale`、`conflict`、`superseded`，说明和结果 ID 选填。带结果 ID 时，须有过去 168 小时内的唯一访问记录，且与反馈使用同租户、同主体、同 key（会话同为无 key），页 ID 和版本须在该结果中。日志异步写入，紧接调用可能收到 `request_not_found`。
- 返回顺序对应的 `{items}`。成功项为 `{accepted: true}`，拒收项为 `{code, message, reason, fields?, context?}`。相关性反馈按结果与页去重，质量反馈按凭据或会话用户、会话、页、版本、类别去重。
- console、API 和 MCP 首次保存带非空说明的当前版本质量反馈时，可触发修正任务。API 和 MCP 共用每页每版本一次的自动触发上限。任务仍在排队时，后续符合条件的反馈可合并到同一自动任务，每个任务最多携带 10 条反馈。其余反馈照常保存。console 可以发起新的修正任务，仍须满足原有的页面占用与写权限约束。

### 草稿提交与审核

| 操作 | `proposed` | 其他字段 |
|---|---|---|
| `create` | `kind, title, body, tags` | 可另给空间和项目上下文 |
| `update` | `kind, title, body` 中至少一项，可附 `tags` | `target_page_id, base_rev` 必填 |
| `delete` | 省略 | `target_page_id, base_rev` 必填，可选顶层 `reason`，最多 512 字符 |

- 创建时必须附 1–5 个标签。标签经 NFKC、空白合并和小写转换后去重，长度为 1–32 个 Unicode 码点，不含逗号、换行、NUL 或孤立代理项。无效标签和去重后超过 5 个标签分别返回 400 `invalid_tag` 和 `too_many_tags`。
- 只改标签的更新返回 400 `tags_server_managed`。
- 草稿还可指定 `space`、`projects`、`explicit`、`source_type`、`evidence` 和 `idempotency_key`。`projects` 接受项目小写名称。新建省略 `projects` 或新建与更新传空数组时，服务端在发布时关联租户的默认项目。更新省略 `projects` 时保留原归属。更新和删除省略 `space` 时，使用可见目标页所在空间。`evidence` 每项为 `{locator, snippet?, observed_at?}`。
- 提交时同步校验入参、空间写权限和目标页归属。提交指向已归档页的 update 返回 409 `target_not_active`。普通提交成功后进入 `pending`，由后台校验 `base_rev` 等条件并裁决，裁决后才可能发布。证据、`explicit` 和 `source_type` 供审核参考。后者取 `user_quote`、`tool_verified` 或 `agent_inference`（默认）。
- `POST /draft/submit` 可带 `expected_user_id`（用户 UUID）。控制台编辑记忆时传打开编辑器时的用户 ID。如果当前身份与预期不符，服务端在写入前返回 409 `session_changed`。省略时沿用当前身份。
- console 会话中的用户可带 `decide: "approve"` 和 `reason`，在同一事务内提交并人工批准发布。发布冲突返回 409 `publication_failed` 并回滚。使用 API key 调用时传入 `decide` 返回 `invalid_input`（HTTP 400，字段原因为 `unsupported`）。
- MCP 另有只读工具 `intake_standard`，返回 `{text}`，包含提交流程及服务端审核员当前使用的入库标准。每个会话在首次 `submit` 前调用一次。
- REST 和 MCP 回执同为 `{draft_id}`。同一主体用相同幂等键重试且仍可写原空间时，规范化内容相同则返回原草稿 ID，内容不同则报 `idempotency_key_reused`（HTTP 409）。有原空间读权限的用户主体可通过 `/draft/get` 查状态与裁决。
- 服务端忽略草稿提交中的未知键，包括 `proposed` 和 `evidence` 条目里的未知键。缺少必填字段时返回 400 `invalid_input`，字段原因为 `required`。删除时传入 `proposed` 同样返回 400 `invalid_input`，`proposed` 标为 `unsupported`。
- REST 与 MCP 提交的 `proposed.kind` 和审核修订的 `kind` 只接受 `rule`、`knowledge`。服务端发布时保留审核通过的 `rule`。其余页若发布后 `rev = 1` 且完整正文不足 300 个 Unicode 字符，写为 `fragment`，否则写为 `knowledge`。
- `/draft/list` 默认按 `created_at` 倒序，可选 `decided_at`。支持 `filters.state`、`kind`、`q`、`submitter`、`project`。草稿有 `pending`、`queued_human`、`approved`、`merged`、`rejected` 五种状态，状态筛选可传一个值或数组。`kind` 筛选接受三种分类，优先用拟议类别，缺省时用目标页当前类别。提交主体筛选为 `["user:<id>", "agent:<id>"]` 格式的数组。`project` 接受项目 ID 或 ID 数组，console 草稿页的 URL 也使用项目 ID。列表与详情中的 `submitter` 为 `{type, id, name}`，并返回 `channel`。
- `filters.attention: true` 只返回 `queued_human` 草稿和 `review_error` 非空的 `pending` 草稿，与 `state` 等其他筛选条件取交集。
- `/draft/list` 返回 `{items, total}`，每项含 `id, op, state, title, proposed, target, submitter, channel, created_at, decided_at, merge_target_id, merge_target_title, review_error`。`proposed.kind` 无拟议类别时为 `null`，`target` 为 `{kind}`，无目标页时为 `null`。`/draft/get` 按空间权限显示来源、关联页、后续草稿和裁决详情。后续草稿由顶层 `followup_draft` 返回，形状为 `{id, title}`，没有后续草稿或其空间不可读时为 `null`。`/draft/get` 的 `page_titles` 以页 ID 为键，返回当前裁决里可见的重复页、冲突页和目标页标题。
- `/draft/get` 返回审核失败总数 `review_attempts`、计入驳回的失败数 `review_judgment_failures` 和驳回上限 `review_judgment_limit`。`review_retry_at` 是下次可开始审核的 ISO 8601 时间，未安排退避重试时为 `null`。
- 裁决的 `reviewer` 为 `{type, id, name}`，规则裁决时为 null。`reviewer_type` 标为 `human`、`ai` 或 `rule`。AI 审核产生裁决时，如已确定提示词版本，`decision.prompt_version` 记录该版本，审计也随裁决保存该值。
- 审核流程见[内置 agent](decisions/07-builtin-agents.md#决定)，内置工具的参数见 [审核工具定义](../server/src/ai/review-ai.ts)。
- 自动审核失败后按 30 秒起指数退避，指数部分封顶 1 小时，服务商的 `Retry-After` 可延长等待。判断类（`ai_invalid_json`、`ai_invalid_response`、`ai_invalid_references`）、容量或额度类（`context_budget`、`ai_context_exceeded`、`ai_output_truncated`、`run_request_quota`、`run_deadline`、`run_stage_budget`）及 `delete_coverage_stale` 累计三次按 `ai_failed` 驳回。配置或临时错误（含 `embedding_not_configured`、`embedding_auth_failed`、`embedding_failed`）不计入，留在 `pending` 重试。`review_error` 保留最近一次失败原因，审核失败不转 `queued_human`。
- 用户可通过或驳回 `pending`、`queued_human` 草稿，可将待人工草稿送回 `pending`。`/draft/requeue` 返回 `{requeued}`。
- 收录写入正式页并在裁决保留 `page_id`。页内容变化和删除递增 `rev`。普通裁决遇到 `conflict`（如 `base_rev` 已过期）或 `target_not_active` 时，草稿记为 `rejected`，`decision.reason` 保留原错误码。合并或取代会生成后续更新草稿，原草稿标为 `merged`。审核修订后的正文留在 `decision.revision.body`。
- 用户可改判 AI 驳回的创建、更新或整理。改判发布遇到上述错误时返回 409 `publication_failed`，具体原因为 `details.context.reason`，审计记为 `overrule_failed`。创建或更新保留原裁决。整理草稿记为 `rejected`，保留原错误码，并将原裁决放在 `decision.prior_review`。成功改判也保留 `decision.prior_review`。
- 任务生成的草稿遇到发布冲突或规则裁决为 `conflict` 时，按任务重排规则处理。技术性驳回（`ai_failed`）清除任务的冷却标记。其余驳回写入冷却标记。

### 任务队列

- `/task/create` 传入 `return_id: true` 时，成功响应的 `result.id` 可用于 `/task/list` 精确查询。刷新标签复用未结束任务时返回该任务的 ID。省略或传 `false` 时仍返回 `result: null`。
- `kind` 取 `consolidate`、`correct` 或 `refresh_tags`。整理需要 2–30 个不重复的有效页，须在同一空间，知识与碎片可以同组，人工发起整理时不能包含置顶页；每日扫描会把置顶页单独分组。修正和刷新各需要 1 页。人工修正可提供 1–2000 字符的 `instruction`；省略时按该页当前版本最近 10 条带说明的质量反馈修正，没有这类反馈时返回 400 `invalid_input`，`fields` 中的 `instruction` 标为 `required`。其他任务传入指令时返回 400 `invalid_input`，`fields` 中的 `instruction` 标为 `unsupported`。
- 各页所在空间必须可写。页数不满足要求或页跨空间时分别返回 400 `invalid_page_count`、`mixed_space`。其他结果包括 409 `page_pinned`、`page_not_active`、`task_overlap`，403 `space_read_only` 或 404 `not_found`。任务状态不允许重试或放弃时返回 409 `task_state_invalid`。
- `/task/list` 按可读空间过滤，可用 `id` 定位单条任务。按 `created_at desc, id desc` 排序，返回 `{items, total}`。第一页从 1 起，默认每页 20 条，最多 100 条。`state` 可传一个值或数组，取值为 `queued`、`running`、`done`、`failed`、`dismissed`。
- 任务条目含 `id, kind, state, space, pages: [{id, title}], input, attempts, result, draft, draft_count, can_dismiss, can_retry, created_at`。`input` 只公开 `instruction`。`conversation_id` 指向[回放](#内置-agent-会话)，尚无会话时为 `null`。`draft_count` 为该任务在同一空间产出的草稿总数。两个操作标记按当前状态和租约计算，实际重试或放弃仍要求空间可写。
- `draft` 为本次完成时生成的草稿 `{id, state, reason?, page?}`，未生成时为 `null`。`reason` 仅在驳回时返回，`page` 为已发布且仍存在的页 `{id, title}`。`result` 为 `{no_change: true, reason}`、`{error}`、`{tags}` 或 `null`，刷新成功时在 `result.tags` 返回写入后的标签。
- 系统入队时，若同一任务分组的最新任务带冷却标记且成员与版本都相同，则跳过。无需修改和非冲突的判断类驳回会写入该标记，已过期的时间戳同样生效。成员与版本未变时，标签、反馈、模型或提示词的变化均不解除标记。人工发起和反馈触发的修正绕过此检查。
- `/task/summary` 返回扫描日期 `last_scan_day` 和错误 `last_error`。以下计数限于可读空间，`merged_pages` 为最近 30 天通过的合并稿并掉的页数（每份为任务页数减 1），`rejected` 为同期驳回的任务草稿数，`pending` 为尚未结束的任务草稿数。
- 修正任务写入前复核权限与页版本，见[整理与维护任务的决定](decisions/06-upkeep-tasks.md#决定)。
- 草稿接口对任务生成的稿件附 `task: {id, kind}`。未终结的整理草稿，以及当前用户有权改判的 AI 驳回整理草稿，详情另附 `consolidate_pages: [{id, base_rev, title?, body?}]`，当某一原页无法按原版本对比时，省略该页的标题及正文。`consolidate`、`absorbed`、`task_id` 仅供服务端生成草稿。外部提交的 `op` 为 `consolidate` 时返回 400，额外传入的 `absorbed` 和 `task_id` 按未知键忽略。提交指向已归档页的新 update 返回 409 `target_not_active`。

### 运行状态

`/status/get` 仅用户主体可调用。返回 `{notices, sections}`，请求可用 `sections` 数组选择 `drafts`、`health`、`retrieval`、`workers`、`usage`、`storage` 中需要计算的部分，省略时返回所有可用区块，传空数组只返回通知和空的 `sections`。

- `from`、`to` 为带时区的 ISO 8601 时间，区间左闭右开。省略 `to` 时截止当前时刻，省略 `from` 时取终点之前 30 天。跨度必须大于零且不超过 366 天，非法端点或跨度返回 400，`details.reason` 为 `invalid_range`。
- 有时间序列的区块各自返回 `bucket` 和 `series`。跨度不超过 48 小时用 `hour`，其余用 `day`，记忆健康固定用 `day`。每个点的 `t` 是 UTC 桶起点。未来桶与缺测指标留 `null`。
- `notices` 只列需要有人处理的事，与所选范围和 `sections` 无关，没有时为空数组。每项有 `type`：
  - `embedding_not_configured`、`automation_user_missing`、`model_secret_key_missing`：无其他字段；
  - `worker_failing`：`{worker, failures, error}`，后台任务连续失败达到上限；
  - `worker_stalled`：`{worker}`，后台任务心跳超时；
  - `drafts_configuration_paused`（待审且 `review_error` 为配置错误）、`drafts_queued_human`（其余待人工）、`tasks_failed`、`pages_index_failed`、`pages_needs_review`：`{count}`，只在大于 0 时出现，按可读空间统计。
- 草稿提交与裁决、新增页和质量反馈按各自记录时间统计。模型 token 来自派生指标，调用次数和耗时来自任务日志。详细口径见 [基础设施与观测](decisions/09-infra-and-observability.md)。

- `drafts` 内有 `counts: {pending, processing, queued_human, attention, oldest_wait_minutes}`，序列包含 `submitted`、`approved`、`rejected`、`merged`。`attention` 按可读空间统计，口径与 `/draft/list` 的 `filters.attention: true` 相同。
- `health.counts` 包含 `needs_review`、`untagged_pages`、`pending_topics`。`needs_review` 与 `/memory/query` 同口径。`series.absorbed_pages` 以被并入的归档页的 `updated_at` 计数。`counts.cold_pages` 为调用者可见空间内创建时间早于 30 天前、且近 30 天在 `metric_page` 中没有对应正值 `page_recalls` 记录的 `active` 页数。
- `retrieval.counts.zero_hit_queries` 是所选时段内零命中查询的总次数，`retrieval.lists.zero_hit_queries` 按 `btrim(query)` 分组，每组为 `{query, count, last_at, sources}`。`last_at` 是最近一次发生的 ISO 8601 时间。`sources` 按名称去重并排序，依次取 API key 关联的 Agent 名、API key 名、日志的 `channel`。列表按 `count`、`last_at` 依次降序排列，最多 100 组。总次数和列表沿用检索统计的有效时间范围，只包含当前用户和其管理的 Agent 发出的非空 MCP 查询。
- `retrieval.counts.useful_feedback` 与 `retrieval.counts.irrelevant_feedback` 分别汇总所选时段内有访问日志覆盖的 `helpful` 和 `irrelevant` 反馈，与趋势各点之和一致。只计可读空间内的页面。反馈的 `request_id` 须关联同租户、反馈前 168 小时内的非浏览 MCP 查询（`channel = 'mcp'`、`tool = 'query'`），且访问和反馈的主体类型、主体 ID 及凭据 ID 一致。
- `retrieval.series` 的查询趋势按租户汇总。超出原始日志保留期的趋势桶留 `null`。上线后且完整落在保留期内的空桶，计数为 0，比率为 `null`。`latency_p50_ms`、`latency_p95_ms` 按桶聚合非空 MCP 查询的服务端检索耗时（毫秒），只使用带 `duration_ms` 的访问日志，桶内没有耗时记录或超出覆盖范围时返回 `null`。
- `workers` 返回所有运行中 worker 的心跳 `workers`（含 `consecutive_failures`）、`counts: {pending_reviews, pending_vectors, index_failed_pages, ready_tasks}` 与 `lists.index_failed_pages`。`pending_reviews` 是可读空间内状态为 `pending` 的草稿数，`ready_tasks` 是租户内满足 worker 执行条件的整理任务数。列表最多 20 条 `{id, title}`，仅含可见的当前索引失败锁定页。序列点为 `{t, by_worker: {<name>: {failed}}}`，按租户统计 `job_finished` 中失败的轮次。超出任务日志保留期的桶返回 `by_worker: null`。
- `usage` 的 `by_model`、`by_provider` 各组返回三种 token 以及 `succeeded`、`failed`、`duration_p95_ms`。`succeeded` 与 `failed` 分别只数明确成功或失败的调用。该组没有带 `outcome` 的日志时，计数通常为 `null`。保留期内有 token 指标但无对应调用聚合行时，`succeeded` 为 0。耗时 p95 按模型和供应商各自计算，只使用带 `duration_ms` 的日志。超出任务日志覆盖范围时，计数和耗时为 `null`，token 仍可按指标保留范围返回。供应商按 ID 汇总，以当前名称为键，已删除的供应商回退到该 ID 最新调用记录中的名称，同名合并。没有供应商 ID 的记录只参与模型汇总。
- `storage` 只在默认租户请求该区块时计算，返回 `{database_bytes, groups: [{key, bytes, rows?, tables: [{name, bytes, rows}]}]}`。`database_bytes` 为当前数据库总占用。普通表大小包含索引和 TOAST，超表大小包含分块，行数为估计值。类别固定为 `memory`（`page`、`page_chunk`、`page_project`、`project`、`task`、`consolidate_scan`）、`drafts`（`draft`、`feedback`）、`conversations`（`conversation`、`agent_run`、`conversation_message`、`agent_file`）、`logs`（`log_access`、`log_audit`、`log_job`）、`metrics`（`metric_biz`、`metric_page`）和 `other`。前五类的大小与行数分别为各表之和。`other` 为数据库总占用减去前五类大小后取非负值，`tables` 为空数组，省略 `rows`。

日志按 `principal_type`、`principal_id` 记录主体，`access` 另以 `key_id` 记录访问凭据。

`/log/list` 的 `access` 流按 `tool` 返回查询或读取类型，请求的 `type` 参数按 `tool` 筛选。审核审计以审核员 Agent 为主体，模型名记录在 `fields.model`。

`/log/list` 的 `job` 流可通过 `type` 选择 `job_finished` 或 `model_call`。仅 `stream: job` 且 `type: job_finished` 时可传 `worker`，按后台任务名称精确筛选后分页。三种流的每条 item 都是该行全部列（含 `fields`），去掉 `id`、`tenant_id` 和值为 `null` 的键。新增的 `model_call` 在 `fields.provider_id` 记录供应商 ID，在 `fields.provider` 记录调用时的供应商名称。敏感字段 `access.fields.returned`、`audit.fields.before` 和 `audit.fields.after` 从响应中省略。权限与保留期见[基础设施与观测](decisions/09-infra-and-observability.md)。

## MCP

MCP 使用 Streamable HTTP `POST /mcp` 和 Bearer 鉴权，仅支持 `2026-07-28` 协议。`server/discover` 返回的服务版本来自 `server/package.json`，并下发以下固定 instructions。置顶页在查询命中时单独返回。

> x2 is this user's shared memory across agents and machines. Before relying on past decisions, preferences, project conventions or earlier troubleshooting, call `query` and use `read` for full pages. Pinned results are the most important pages on their topic: read and follow them before acting. When submitting, call `intake_standard` once per session before the first `submit` and follow it.

| 工具 | 参数与返回 |
|---|---|
| `query` | `{q?, spaces?, project?, kind?, rows?}`，`project` 是可选的项目名提示。项目名不存在时按未指定项目检索。`rows` 默认 5，上限 50。返回 `{request_id, pinned, hits, browse?, degraded?}`，`hits` 可能少于 `rows`。`browse` 和 `pinned` 的返回条件与 REST 相同。两个数组的元素形状相同，含 `id, rev, title, kind, space, projects, tags, snippet, snippet_heading?, updated_at` |
| `read` | `{id, offset?, rev?}`。续读时带首次读到的 `rev`。返回当前页正文、`tags`、分页信息、`origin`、可见的 `superseded_by` 和结果 `request_id` |
| `submit` | 与 REST 草稿提交共用字段、校验、权限和回执 |
| `intake_standard` | `{}`，返回 `{text}`，包含提交流程及当前入库标准 |
| `feedback` | 与 REST 共用批量反馈形状 |
| `board` | `{op: "list", space?}` 返回 `{items}`，列出可读的有效卡。 `{op: "set", ...}` 和 `{op: "delete", ...}` 与 [board REST](#公告牌) 共用参数与返回 |

## 错误码

编号区段为 1xxxx 入参、2xxxx 鉴权与权限、3xxxx 资源不存在、4xxxx 状态冲突、5xxxx 限流、6xxxx 依赖与内部。登记表见 [error-codes.ts](../server/src/shared/error-codes.ts)。下表的 HTTP 状态用于 HTTP 错误响应。模型测试结果、反馈逐项结果、内置工具结果和 SSE 事件各用所属接口的传输状态。

- `invalid_input` 按 `fields` 修正请求。401 检查凭据，403 检查主体类型、会话或空间权限。
- `page_changed` 从头读取。`idempotency_key_reused` 检查重试内容，不同草稿使用不同的幂等键。[幂等回执](#草稿提交与审核)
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
