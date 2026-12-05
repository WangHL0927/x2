# X2

> 文档分三层：本文件（仓库结构、任务导航、硬约束）→ 子目录的 `AGENTS.md`（技术栈、命令、局部约定）→ `docs/`（完整设计）。按任务读到能完成为止，不必逐层读完。

X2 是自部署的 agent 共享记忆服务。各目录：

| 目录 | 内容 | 细则 |
|---|---|---|
| `server/` | API、MCP、后台审核与维护任务（Node、Fastify、PostgreSQL） | [server/AGENTS.md](server/AGENTS.md) |
| `console/` | Web 管理界面（Umi、antd） | [console/AGENTS.md](console/AGENTS.md) |
| `clients/` | Claude Code 与 Codex 的本机 hook 和安装器 | [clients/AGENTS.md](clients/AGENTS.md) |
| `deploy/` | 单机部署模板与升级、备份步骤 | [deploy/README.md](deploy/README.md) |
| `docs/` | 架构、API、决策记录、UI 与测试规范 | [docs/README.md](docs/README.md) |

## 任务导航

| 要做的事 | 先读 |
|---|---|
| 改 HTTP 接口或 MCP 工具 | [docs/03-api.md](docs/03-api.md)，改完同步该文档 |
| 新增错误 | `server/src/shared/error-codes.ts` 先登记，编号区段见 [API 错误](docs/03-api.md) |
| 改表结构 | [存储与记忆模型](docs/decisions/01-storage-and-memory-model.md) 的迁移约定 |
| 改审核、整理或内置 agent | [内置 agent](docs/decisions/07-builtin-agents.md)、[入库与审核](docs/decisions/03-intake-and-review.md) |
| 改入库标准或提交步骤 | `server/prompts/intake.md`、`server/prompts/intake-procedure.md`，见 [server/README.md](server/README.md#运行时提示词) |
| 改 console 页面 | [docs/04-ui.md](docs/04-ui.md) |
| 写测试 | [docs/05-testing.md](docs/05-testing.md) |
| 改部署步骤 | [deploy/README.md](deploy/README.md) |

## 硬约束

- 测试按 [测试规范](docs/05-testing.md)：只测系统边界、断言结果；测什么由设计确定，不自行扩展。外部贡献先开 issue 讨论范围，测试清单在 issue 里商定。
- 结构变更用新增迁移；已发布的迁移文件不改。
- 对外契约（HTTP、MCP、环境变量、安装方式）的变化写进 `CHANGELOG.md`。
- 文档只写现状，不写人名、对话原话和修订过程。决策被取代时直接改写决策文档。
- 不提交凭据、`.env`、数据库备份。
- 提交前在改动涉及的目录运行检查：server `npm run lint && npm test`，console `npm run lint && npm test && npm run build`，clients `node --test`。server 测试需要先启动本机测试库，见 [server/README.md#测试](server/README.md#测试)。

## 文档维护

| 层 | 载体 | 放什么 | 不放什么 |
|---|---|---|---|
| L0 | 根 `AGENTS.md` | 目录、任务导航、全仓硬约束 | 单个子项目的技术细节、接口规格 |
| L1 | 子目录 `AGENTS.md` | 技术栈、结构、局部约定、测试方式 | 完整设计、接口细节、历史 |
| L2 | `docs/`、各目录 README | 架构、API、决策、规范、命令说明 | 编码约定（已在 L1） |

- 每层只写本层读者完成典型任务所需的内容，更细的链接到下一层，不复制。判断标准：只读这一层，能完成该层的典型任务吗。
- 导航一行一个去处：看到任务类型，就能得到一个要读的文档。
- 行为或约定变化时，改承载它的那一层；新增文档要在上一层的导航或索引里登记。
