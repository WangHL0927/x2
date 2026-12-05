# X2 server

提供 HTTP API（`/v1`）、MCP 端点（`/mcp`）、后台审核、记忆维护和流式对话。Node 26 直接运行 TypeScript（原生类型剥离），不需要构建步骤。接口说明见 [docs/03-api.md](../docs/03-api.md)。

## 运行

```sh
npm ci
cp .env.example .env
${EDITOR:-vi} .env                         # 填写数据库连接等配置
npm run migrate
npm run user:create -- --name <用户名>     # 从标准输入读密码，至少 12 个字符
npm start
```

默认监听 `127.0.0.1:18787`，可用 `HOST`、`PORT` 修改。本机配合 console 开发代理时，复制 `.env.example` 为 `.env` 并填写后运行 `npm start`。`npm start` 会加载本地未跟踪的 `.env`（如存在），可用变量见 [.env.example](.env.example)。

## 命令

| 命令 | 用途 |
|---|---|
| `npm start` | 启动 server |
| `npm run migrate` | 应用 `migrations/` 下的数据库迁移 |
| `npm run user:create -- --name <u> [--tenant <t>] [--reset]` | 创建用户及其个人空间；租户还没有整理用户时，新用户同时成为整理用户。`--reset` 重置密码并撤销现有会话 |
| `npm run agent:create -- --name <n> --manager <u> [...]` | 创建 agent、agent 空间和可选授权，参数见 [API 参考](../docs/03-api.md#租户空间与项目) |
| `npm run key:create -- --user <u> \| --agent <n> [--name <label>]` | 为用户或 agent 签发 Bearer key，明文只输出一次 |
| `npm run tenant:set-automation-user -- [--tenant <t>] <u>` | 设置租户的整理用户 |
| `npm test` | 运行 `test/**/*.test.ts`（模型调用通常使用 `mockModels`） |
| `npm run lint` | 类型检查与依赖分层检查 |
| `npm run typecheck` | 类型检查 |

## 迁移

`migrations/` 下的文件按文件名顺序执行。已执行的文件名登记在 `schema_migrations` 表中，`npm run migrate` 跳过已登记的文件。结构变更只追加新迁移。

0.1.0 从空库开始安装。

空库需先由有权限的角色安装 TimescaleDB 和 pgvector 扩展到 `public`，或用有权安装扩展的角色执行迁移。迁移等待单个锁最多 5 秒，失败后可以重跑。

基线创建三个日志流和两个指标流。设计见[基础设施与观测](../docs/decisions/09-infra-and-observability.md)。

日志和指标保留期在 [.env.example](.env.example) 中按流设置，`0` 表示永久保留。访问日志至少保留 7 天，页面指标至少保留 30 天。指标任务每小时为上个 UTC 日写健康快照并清理过期分块。运行日志通过 `journalctl -u x2` 查看。

## 测试

测试库使用 PostgreSQL 18 和 TimescaleDB 2.24.0，使用 Apache 许可启动。测试在数据库里建临时 schema，只允许连接 `127.0.0.1:54319` 上名为 `x2` 的库。用户名或密码与以下示例不同时，用 `DATABASE_URL` 覆盖。

```sh
docker run -d --name x2-tsdb-test -p 127.0.0.1:54319:5432 \
  -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=x2 \
  timescale/timescaledb:2.24.0-pg18 -c timescaledb.license=apache
docker exec x2-tsdb-test psql -U postgres -d x2 -c 'show timescaledb.license'  # 应返回 apache
npm test
```

## 运行时提示词

`prompts/` 下的文件在运行时加载：

- `intake-procedure.md`：通过 MCP `intake_standard` 提供的草稿提交流程。
- `intake.md`：入库标准，供 MCP `intake_standard` 和服务端审核共用。
- `review.md`：审核草稿。
- `revise.md`：修订草稿。
- `merge.md`：合并正文。
- `consolidate.md`：整理多页。
- `correct.md`：修正单页。
- `agent.md`：对话助手。
- `agent-compact.md`：压缩对话历史。
- `agent-title.md`：生成对话标题。
- `delete-coverage-extract.md`：提取删除审核的待核对事实。
- `delete-coverage-check.md`：检查删除后的事实覆盖。
- `tag.md`：生成标签。

提示词版本见 [入库与审核](../docs/decisions/03-intake-and-review.md)。
