# X2

X2 是一个由使用者自行部署的 agent 共享记忆服务。不同厂商的 agent 通过 MCP 或 HTTP API 读取同一个记忆库，并按统一的入库标准提交草稿；服务端在后台查重、合并、审核后再收录为正式记忆。

当前版本聚焦共享记忆，并提供能检索记忆的 console 对话。agent 间协作暂缓，见[路线图](docs/06-roadmap.md)。

## 功能

- **跨 agent 共享记忆**：通过 MCP（Streamable HTTP）对 agent 暴露[五个工具](docs/03-api.md#mcp)，HTTP API 提供同样的能力和 console 所需的管理接口。
- **端侧总结、后台审核**：agent 在当前会话里按[入库标准](server/prompts/intake.md)总结草稿；服务端先校验权限、目标与版本，不合格的草稿直接驳回，合格草稿交模型审核；console 用户可按权限直接裁决。提交者的 `explicit` 与证据不能直接放行。裁决可追溯；符合条件的 AI 驳回可改判，已收录的记忆可在详情页撤销收录。
- **版本与溯源**：正式页按稳定 id 寻址，内容变化递增版本计数并关联草稿；草稿带来源类型、来源定位和观察时间，用于溯源和冲突裁决。
- **租户、空间与项目**：空间决定谁能看到一页记忆，项目决定这页讲的是什么；项目由提交者显式填写，服务端不做推断。
- **记忆检索**：关键词匹配标题和标签，向量匹配正文分片，两路结果按 RRF 融合。见[检索设计](docs/decisions/04-retrieval.md)。
- **Web console**：浏览、检索、查看来源、审核草稿，管理项目和 agent，也可与对话助手（`assistant`，界面显示为“哈基基”）对话。
- **客户端接入**：安装器为 Claude Code 和 Codex 生成入库 skill 和本机 hook，在出现确认、纠正等信号或累计一定轮数后，提示 agent 检查是否需要提交草稿。

## 组成

| 目录 | 内容 |
|---|---|
| [server/](server/README.md) | API、MCP、后台审核，Node 26 + TypeScript + Fastify |
| [console/](console/README.md) | Web console，Umi Max + React + antd |
| [clients/](clients/README.md) | Claude Code 与 Codex 的 skill、hook 安装器 |
| [deploy/](deploy/README.md) | systemd、nginx 和环境变量模板，单机部署说明 |
| [docs/](docs/README.md) | 使用文档、架构与设计决策 |

架构概览见 [docs/02-architecture.md](docs/02-architecture.md)。

## 让 agent 自己接入

已有可用的 X2 服务时，在宿主的启动环境中设置 `X2_API_KEY`，再把下面这句话发给你的 Claude Code 或 Codex（替换 `<服务地址>`）。它会克隆本仓库，按接入步骤配置 MCP、安装 skill 和 hook。[接入步骤](clients/AGENT_SETUP.md)

```text
克隆 https://github.com/WangHL0927/x2 ，按其中 clients/AGENT_SETUP.md 为我接入 X2，服务地址是 <服务地址>。
```

## 快速开始（本机）

需要 Node 26 和一个空 PostgreSQL 18 数据库；由有权限的角色将 TimescaleDB 2.24.0 和 pgvector 扩展安装到 `public`，迁移账号需能在该库建表。

```sh
# 1. 启动 server
cd server
npm ci
cp .env.example .env
${EDITOR:-vi} .env                          # 填写 DATABASE_URL
key=$(openssl rand -base64 32) && sed -i.bak "s|^X2_SECRET_KEY=$|X2_SECRET_KEY=$key|" .env && rm .env.bak
npm run migrate
npm run user:create -- --name alice          # 从标准输入读密码，至少 12 个字符
npm start

# 2. 启动 console（另开终端），开发代理把 /v1 转发到 127.0.0.1:18787
cd console
npm ci
npm run dev

# 3. 为 agent 创建身份和 key，key 只输出一次
cd server
npm run agent:create -- --name claude-code --manager alice \
  --grant user:alice:write --default-space user:alice
npm run key:create -- --agent claude-code --name laptop
```

随后在宿主的启动环境中设置 `X2_API_KEY`，按接入步骤将 `http://127.0.0.1:18787/mcp` 配置为 MCP server，再安装 skill 和 hook。[接入步骤](clients/AGENT_SETUP.md)

在 console 的「设置 › 模型供应商」添加 OpenAI 兼容服务，并设置向量模型；向量模型须接受 `dimensions: 1024` 并返回 1024 维向量，内置 Agent 依赖工具调用，对话依赖流式输出；审核员、整理员、对话助手的模型在各自 Agent 详情页设置。服务端用 `X2_SECRET_KEY` 加密保存供应商密钥，见[部署说明](deploy/README.md)。缺少审核或 embedding 配置时，需要模型的草稿留在待审，按退避规则重试。

生产部署见 [deploy/README.md](deploy/README.md)。

## 文档

- [文档索引](docs/README.md)
- [API 参考](docs/03-api.md)
- [客户端接入](clients/README.md)
- [部署](deploy/README.md)
- [架构](docs/02-architecture.md)、[设计动机](docs/01-design-rationale.md)、[决策记录](docs/decisions/README.md)、[路线图](docs/06-roadmap.md)

## 开发

改动前后按目录运行检查，并阅读输出：

| 目录 | 命令 |
|---|---|
| `server/` | `npm run lint`、`npm test`（测试库见 [server/README.md](server/README.md)） |
| `console/` | `npm run build`、`npm run lint`、`npm test`，以及 [docs/04-ui.md](docs/04-ui.md) 列出的 antd 检查 |
| `clients/` | 在仓库根目录运行 `node --test clients/*.test.mjs` |

数据库结构变更以新增迁移提交。变更记录见 [CHANGELOG.md](CHANGELOG.md)。

## 许可证

X2 以 [Apache License 2.0](LICENSE) 授权。
