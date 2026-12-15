# X2

X2 是自部署的共享记忆服务，让 Claude Code、Codex、Cursor（Grok Build）和 Grok 等 agent 跨会话检索和读回记忆。

[本机试用](#本机试用) · [Docker 部署](deploy/docker/README.md) · [Linux 单机部署](deploy/README.md) · [接入 agent](#接入-agent) · [脚本与自写客户端](docs/03-api.md#调用示例)

- **在会话里总结。** 草稿由当前会话的 agent 当场提炼：它有完整上下文，分得清确认的决定和试过就放弃的方案，总结更准；复用会话已有的上下文和缓存，不必把对话再发给另一个模型，省 token。[自动检查](clients/README.md#自动检查)
- **对照记忆库审核。** 审核员把草稿和库里的相关页比对，重复的不收，可补充的并入已有页，矛盾或依据不足的驳回，记忆库保持精准。[入库与审核](docs/decisions/03-intake-and-review.md)

## 本机试用

用 Docker Compose 启动 X2。按[启动步骤](deploy/docker/README.md#2-启动)生成配置、启动服务并创建用户，再打开 `http://127.0.0.1:8080` 登录。Docker 方式的默认 MCP 服务基址也是 `http://127.0.0.1:8080`。

## 开发模式

准备 Node 26、OpenSSL、psql、OpenAI 兼容的模型服务和[通过预检的空开发库](deploy/README.md#数据库预检)。开发库单独创建，[测试库命令](server/README.md#测试)仅作同镜像参考。

```sh
# server（仓库根目录）
cd server && npm ci
cp .env.example .env                          # 填写开发库的 DATABASE_URL
sed -i.bak "s|^X2_SECRET_KEY=$|X2_SECRET_KEY=$(openssl rand -base64 32)|" .env && rm .env.bak
npm run migrate
npm run user:create -- --name alice           # 从标准输入读密码，至少 12 个字符
npm start

# console（另开终端，仓库根目录）
cd console && npm ci && npm run dev
```

打开开发终端显示的地址，登录 console 并[配置首次所需的模型](deploy/README.md#模型配置)。开发模式的默认 MCP 服务基址为 `http://127.0.0.1:18787`。

## 接入 agent

| 宿主 | 支持方式 |
|---|---|
| Claude Code、Codex | MCP + hook。按轮数、关键词和上下文增长安排检查，配置全局 URL 时逐轮拉取公告。 |
| Cursor 桌面端 Agents Window | MCP + hook。逐轮拉取公告，按轮数和关键词安排检查，无上下文增长触发。注入依赖实测字段 `beforeSubmitPrompt.additional_context`（Cursor 3.33.23）。`cursor-agent -p` 不触发此流程。 |
| Grok Bot、grok.com、Cursor 云端 agent | 仅 MCP。账号级连接器在三个入口共用一个 Agent 身份，X2 无法区分入口。 |

本机和服务器共用 console 签发路径，每个独立配置的宿主或账号级连接器各用一个 Agent 身份和一把 key。

1. 「Agent › 外部 › 新建 Agent」，输入名称并保存，自动进入管理抽屉。已有 Agent 可点该行的「管理」。
2. 「空间授权」选登录用户的「个人 · 用户名」空间，选「读写」并点「添加授权」，再将该空间选为「默认写入空间」。
3. 「访问密钥 › 创建密钥」，填写名称并保存只显示一次的 key，按所选宿主配置凭据。[配置 MCP](clients/AGENT_SETUP.md#1-配置-mcp)

[CLI 备选](server/README.md#命令) · [生产环境加载方式](deploy/README.md#初始化)

把下面的委托句发给选定的宿主，替换服务基址、宿主及 hook 范围。服务部署在固定修订时，使用该修订的手册，Linux 部署的版本见 `/opt/x2/REVISION`。

```text
按 https://github.com/WangHL0927/x2 的 clients/AGENT_SETUP.md 接入 X2。
服务基址 https://x2.example.com，宿主 Codex，hook 范围全局。
```

### 验证

首次验收以新会话能用 `query` 找到并用 `read` 读回已发布的记忆为准。[连接、草稿和读回的验证步骤](clients/AGENT_SETUP.md#3-验证)

## 文档

[文档索引](docs/README.md)：API、客户端接入、部署、架构与设计决策。

## 参与开发

外部贡献先开 issue 讨论范围并商定测试清单，见[仓库硬约束](AGENTS.md#硬约束)。变更见 [CHANGELOG.md](CHANGELOG.md)。

## 许可证

[Apache License 2.0](LICENSE)
