# X2

自部署的 agent 共享记忆服务。

## 为什么

同时使用 Claude Code、Codex 等多个 agent 时，每个 agent 的记忆各自独立：在一个 agent 里确认过的项目约定、踩过的坑，换到另一个 agent 还得重新讲一遍。X2 让这些 agent 共用一个记忆库，写入的内容先经过审核，避免重复、矛盾和过时的信息越积越多。

## 怎么运作

1. agent 在会话中通过 MCP 检索记忆，需要时读取全文。
2. 你确认了一个决定或纠正了 agent 时，本机 hook 提醒 agent 按入库标准提交一条草稿。
3. 服务端在后台审核草稿：校验权限和版本，由模型判断重复、冲突与合并，然后收录或驳回。
4. 之后任何一个接入的 agent 都能检索到这条记忆。

## 特点

- **在会话里总结**：草稿由当前会话的 agent 当场整理，它掌握完整上下文，分得清哪些是你确认的、哪些只是试过的方案，总结更准；也不用把对话再发给另一个模型总结，复用会话已有的上下文和缓存，省 token。
- **对照记忆库审核**：服务端审核员把草稿和库里的相关页比对，重复的不收，可补充的并入已有页，矛盾或依据不足的驳回，记忆库保持精简、准确。见[入库与审核](docs/decisions/03-intake-and-review.md)。

## 本机试用

这里用开发模式启动 console，适合试用和开发；长期使用请按[部署说明](deploy/README.md)部署。

需要 Node 26 和一个空的 PostgreSQL 18 数据库：由有权限的角色先把 TimescaleDB 2.24.0 和 pgvector 扩展装到 `public`，迁移账号需能在该库建表。还需要一个 OpenAI 兼容的模型服务。

**1. 启动 server**

```sh
cd server
npm ci
cp .env.example .env
${EDITOR:-vi} .env                          # 填写 DATABASE_URL
key=$(openssl rand -base64 32) && sed -i.bak "s|^X2_SECRET_KEY=$|X2_SECRET_KEY=$key|" .env && rm .env.bak
npm run migrate
npm run user:create -- --name alice          # 从标准输入读密码，至少 12 个字符
npm start                                    # 监听 127.0.0.1:18787
```

**2. 启动 console 并登录**（另开终端，从仓库根目录开始）

```sh
cd console
npm ci
npm run dev
```

打开命令输出的地址，用上一步创建的用户名和密码登录。

**3. 配置模型**

在「设置 › 模型供应商」添加 OpenAI 兼容服务并设置向量模型，再在「Agent」里为审核员、整理员和对话助手选择模型。要求：向量模型接受 `dimensions: 1024` 并返回 1024 维向量；内置 agent 依赖工具调用，对话依赖流式输出。

### 接入 agent

另开终端，从仓库根目录开始。每接入一个 agent（如笔记本上的 Claude Code、台式机上的 Codex），分别创建 agent 身份并签发 key。`--manager` 填你的用户名；`--grant user:<你>:write --default-space user:<你>` 授予个人空间写权限并将其设为默认空间。

```sh
cd server
npm run agent:create -- --name claude-code --manager alice \
  --grant user:alice:write --default-space user:alice
npm run key:create -- --agent claude-code --name laptop   # key 只输出一次
```

按[接入步骤](clients/AGENT_SETUP.md#0-准备)在宿主的启动环境中设置 `X2_API_KEY`，然后把下面这句话发给 Claude Code 或 Codex，它会配置 MCP 并安装 hook。本机试用时将服务地址填为 `http://127.0.0.1:18787`；正式部署时填你的域名，如 `https://x2.example.com`。

```text
克隆 https://github.com/WangHL0927/x2 ，按其中 clients/AGENT_SETUP.md 为我接入 X2，服务地址是 <你的服务地址>。
```

### 验证

新开一个 agent 会话，说一句带信号词的约定，例如“记住：这个项目的测试只连本机数据库”，等 agent 回复后再发一条消息（检查在下一条消息时进行）。到 console 的「记忆 › 草稿」选择「全部」，能看到这条草稿及其审核结果。

## 部署

单机部署、升级、备份与恢复见 [deploy/README.md](deploy/README.md)。

## 文档

从 [文档索引](docs/README.md) 开始：使用类文档有 API 参考、客户端接入、部署；设计类文档有架构、设计动机、决策记录。

## 参与开发

仓库结构、约定和提交前的检查见 [AGENTS.md](AGENTS.md)，变更记录见 [CHANGELOG.md](CHANGELOG.md)。

## 许可证

[Apache License 2.0](LICENSE)
