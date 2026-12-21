# X2 server

server 在同一进程里提供 HTTP API（`/v1`）和 MCP（`/mcp`），处理对话、审核和记忆维护。只想试用 X2，可以直接[启动 Docker Compose](../deploy/docker/README.md)。以下步骤用于开发源码。

## 本机开发

准备 Node 26、OpenSSL、psql 和兼容 OpenAI API 的模型服务。创建独立的 PostgreSQL 18 开发库，按[数据库预检](../deploy/README.md#数据库预检)核对扩展、许可和权限。[测试库](#测试)使用相同的数据库镜像，但有专用的端口和用途。

在仓库根目录安装依赖。首次配置时复制示例文件，用 `openssl` 生成主密钥。

```sh
cd server
npm ci
(umask 077 && set -C && cp -n .env.example .env)
openssl rand -base64 32
```

在 `.env` 填入开发库的 `DATABASE_URL`，将生成的值填到 `X2_SECRET_KEY`。已有配置时沿用原来的主密钥，替换后将无法解密此前保存的供应商密钥。不要提交 `.env`。

在同一个终端初始化数据库并创建用户。密码从标准输入读取，至少 12 个字符，最多 72 个 UTF-8 字节。已有用户可以跳过创建步骤。

```sh
npm run migrate
npm run user:create -- --name alice
npm start
```

另开终端[启动 console](../console/README.md#开发)，登录后[配置模型](../README.md#配置模型)并[接入 agent](../README.md#接入-agent)。

## 运行

`npm start` 读取本地 `.env`，默认监听 `127.0.0.1:18787`。修改地址或端口可设置 `HOST`、`PORT`，并同步调整 console 的开发代理和 MCP 配置。

[环境变量](.env.example) · [代码结构](AGENTS.md#结构) · [设计决策](../docs/decisions/README.md) · [API 参考](../docs/03-api.md)

## 命令

以下命令都在 `server/` 下执行。本机管理命令读取 `.env`。在 Linux 服务器上操作时，先按[初始化](../deploy/README.md#初始化)加载部署环境。

例如，给已有用户 `alice` 创建一个名为 `codex` 的外部 Agent，允许它读写该用户的个人空间，并默认把新内容写到这里。第二条命令会输出一次密钥，需当场保存。

```sh
npm run agent:create -- --name codex --manager alice \
  --grant user:alice:write --default-space user:alice
npm run key:create -- --agent codex --name laptop
```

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

## 迁移

`npm run migrate` 在一个事务内按文件名顺序执行 `migrations/` 下的 SQL 文件。执行过的文件名记在 `schema_migrations` 里，下次运行会跳过。因此，变更结构要新增迁移，已发布的文件保持不动。

空库先做[数据库预检](../deploy/README.md#数据库预检)。等待单个锁的上限为 5 秒，排除阻塞后可以重跑。

## 日志保留

[环境变量示例](.env.example)列出了各类日志和指标的保留天数。`0` 表示永久保留。设置有限保留期时，访问日志至少保留 7 天，页面指标至少保留 30 天。指标任务每小时为上一个 UTC 日写入健康快照，同时清理过期分块。

## 测试

测试会并发创建临时 schema，只允许连接 `127.0.0.1:54319/x2`。用户名或密码不同可以通过 `DATABASE_URL` 覆盖。以下命令在 `server/` 下执行，已有同配置的本机测试库可以跳过启动。

```sh
docker run -d --name x2-tsdb-test -p 127.0.0.1:54319:5432 \
  -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=x2 \
  timescale/timescaledb:2.24.0-pg18 -c timescaledb.license=apache
docker exec x2-tsdb-test pg_isready -h 127.0.0.1 -U postgres -d x2
```

等到 `pg_isready` 返回 `accepting connections`，确认许可为 `apache`，再预装两个扩展，避免测试并发创建扩展。

```sh
docker exec x2-tsdb-test psql -U postgres -d x2 -c 'show timescaledb.license'
docker exec x2-tsdb-test psql -U postgres -d x2 -v ON_ERROR_STOP=1 \
  -c 'create extension if not exists timescaledb' -c 'create extension if not exists vector'
npm test
```

## 运行时提示词

[prompts/](prompts/) 下的文件会在运行时加载。修改提示词会影响实际行为，审核、修订和合并所用的文本还决定[审核记录](../docs/03-api.md#草稿提交与审核)里的提示词版本。

[intake.md](prompts/intake.md) 的两个二级标题和顺序固定。第一节 `What belongs in memory` 是审核员与提交方共用的入库标准，第二节 `How to write the draft` 说明草稿写法。MCP 工具 `intake_standard` 把 [intake-procedure.md](prompts/intake-procedure.md) 中的提交流程和这两节全文一起返回给提交方。
