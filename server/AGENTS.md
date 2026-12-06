# server

Node 26（直接运行 TypeScript）、Fastify、PostgreSQL 18 + TimescaleDB + pgvector。命令与本机启动见 [README.md](README.md)。

## 结构

- `src/` 按业务能力分目录，依赖由下到上：`shared` → `ai` → `access` → `catalog`、`tasks`、`board` → `memory` → `intake`、`agent` → `upkeep` → `observe` → `main.ts`/`mcp.ts` → `scripts/`。只能导入下层，跨目录只经对方的 `index.ts`，同层不互相导入。`npm run lint` 会检查，规则见[代码组织](../docs/decisions/10-code-and-dependencies.md)。
- `migrations/`：从 `0001_baseline.sql` 起的结构迁移，按文件名执行并登记。
- `prompts/`：运行时加载的入库标准与内置 agent 提示词，修改会改变提示词版本。
- `scripts/`：命令行入口（建用户、建 agent、签发 key、迁移）。

## 约定

- 错误一律抛登记过的业务码：先在 `src/shared/error-codes.ts` 加条目，再在代码里使用，并同步 [API 错误表](../docs/03-api.md)。
- 写操作在事务里完成权限、版本检查和写入；多个模块共用的表状态判断放 `src/shared/sql.ts`。
- 配置从环境变量读取，样例见 `.env.example`；本机 `npm` 脚本自动加载 `server/.env`。

## 测试

- `npm test` 运行 `test/**/*.test.ts`，需要本机测试库 `127.0.0.1:54319/x2`（启动命令见 [README.md](README.md#测试)），测试只允许连这个库。
- 模型与 embedding 一律用 `test/retrieval-fixtures.ts` 的 `mockModels`；夹具只用 `test/fixtures.ts` 和 `test/retrieval-fixtures.ts`。
- 测什么按 [测试规范](../docs/05-testing.md)。
