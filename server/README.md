# X2 server

提供 HTTP API（`/v1`）、MCP 端点（`/mcp`）、后台审核、记忆维护和流式对话。本文介绍启动、数据库迁移和测试；接口见 [API 参考](../docs/03-api.md)。

## 运行

本机启动步骤见[根 README 的开发模式](../README.md#开发模式)。默认监听 `127.0.0.1:18787`，可用 `HOST`、`PORT` 修改。`npm start` 会加载本地未跟踪的 `.env`（如存在），可用变量见 [.env.example](.env.example)。

开发定位见[代码结构](AGENTS.md#结构)和[设计决策](../docs/decisions/README.md)。

## 命令

| 命令 | 用途 |
|---|---|
| `npm start` | 启动 server |
| `npm run migrate` | 应用 `migrations/` 下的数据库迁移 |
| `npm run user:create -- --name <u> [--tenant <t>] [--reset]` | 创建用户及其个人空间；租户还没有整理用户时，新用户同时成为整理用户。`--reset` 重置密码并撤销现有会话 |
| `npm run agent:create -- --name <n> --manager <u> [--tenant <t>] [--grant <space>:{read\|write}]… [--default-space <space>]` | 创建 Agent、Agent 空间与授权，`--grant` 可重复 |
| `npm run key:create -- (--user <u> \| --agent <n>) [--tenant <t>] [--name <label>]` | 签发 Bearer key，明文只输出一次 |
| `npm run tenant:set-automation-user -- [--tenant <t>] <u>` | 设置租户的整理用户 |
| `npm test` | 运行 `test/**/*.test.ts`（模型调用通常使用 `mockModels`） |
| `npm run lint` | 类型检查与依赖分层检查 |
| `npm run typecheck` | 类型检查 |

在 `server/` 下执行。本机命令读取 `.env`，生产环境按[初始化](../deploy/README.md#初始化)加载。以下示例将 `alice` 的个人空间授权给外部 Agent 并设为默认写入空间。

```sh
npm run agent:create -- --name codex --manager alice \
  --grant user:alice:write --default-space user:alice
npm run key:create -- --agent codex --name laptop
```

## 迁移

`migrations/` 下的文件按文件名顺序执行。已执行的文件名登记在 `schema_migrations` 表中，`npm run migrate` 跳过已登记的文件。结构变更只追加新迁移。

空库先做[数据库预检](../deploy/README.md#数据库预检)。迁移等待单个锁最多 5 秒，失败后可以重跑。

## 日志保留

日志和指标保留期按流设置，变量与默认值见 [.env.example](.env.example) 的 retention 段。`0` 表示永久保留。访问日志至少保留 7 天，页面指标至少保留 30 天。指标任务每小时为上个 UTC 日写健康快照并清理过期分块。

## 测试

测试库使用 PostgreSQL 18 和 TimescaleDB 2.24.0，使用 Apache 许可启动：测试库只启用 Apache 许可的 TimescaleDB 功能，与部署要求一致。测试在数据库里建临时 schema，只允许连接 `127.0.0.1:54319` 上名为 `x2` 的库。用户名或密码与以下示例不同时，用 `DATABASE_URL` 覆盖。

```sh
docker run -d --name x2-tsdb-test -p 127.0.0.1:54319:5432 \
  -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=x2 \
  timescale/timescaledb:2.24.0-pg18 -c timescaledb.license=apache
docker exec x2-tsdb-test psql -U postgres -d x2 -c 'show timescaledb.license'  # 应返回 apache
docker exec x2-tsdb-test psql -U postgres -d x2 -c 'create extension if not exists timescaledb' -c 'create extension if not exists vector'  # 测试并发建 schema，扩展需先建好
npm test
```

## 运行时提示词

运行时加载 [prompts/](prompts/) 中的提示词。[intake.md](prompts/intake.md) 有两个固定二级标题，顺序如下。

1. `What belongs in memory`，审核使用的入库标准。
2. `How to write the draft`，提交方使用的草稿写法。

MCP `intake_standard` 向提交方返回 [intake-procedure.md](prompts/intake-procedure.md) 的提交流程和两节全文。审核提示词版本根据加载后的审核、修订和合并提示词文本生成。[裁决记录](../docs/03-api.md#草稿提交与审核)
