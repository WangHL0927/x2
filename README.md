# X2

自部署的 agent 共享记忆服务。

## 为什么

同时使用 Claude Code、Codex 等多个 agent 时，它们的记忆各自独立。你在一个 agent 里确认过的项目约定、踩过的坑，换到另一个 agent 还得重新讲一遍。X2 让它们共用一个记忆库。写入前先审核内容，避免重复、矛盾和过时的信息越积越多。

## 怎么运作

1. agent 在会话中通过 MCP 检索记忆，需要时读取全文。MCP 是 agent 调用外部工具的协议。
2. 你确认了一个决定或纠正了 agent 时，本机 hook 提醒 agent 按入库标准提交草稿。hook 是 Claude Code 或 Codex 在特定时机自动运行的脚本；草稿是等待审核的记忆。
3. X2 在后台审核草稿，先检查权限和版本，再由模型判断是否重复、冲突或需要合并。审核后，X2 收录或驳回草稿。
4. 审核通过的内容成为记忆页，之后接入的 agent 都能检索到。

## 特点

- **在会话里总结**：当前会话的 agent 当场整理草稿。它掌握完整上下文，能分清你确认的决定和只是试过的方案，总结更准。它也能复用已有上下文和缓存，不用把对话再发给另一个模型总结，省 token。
- **对照记忆库审核**：X2 内置的审核员把草稿和相关记忆页比对。重复的不收，可补充的并入已有页，矛盾或依据不足的驳回。这样可以让记忆库保持精简、准确。见[入库与审核](docs/decisions/03-intake-and-review.md)。

## 本机试用

要部署到服务器，先按[部署说明](deploy/README.md)完成部署，再回来看「接入 agent」。你也可以用开发模式在本机试用或开发 X2。

你需要 Node 26、一个空的 PostgreSQL 18 数据库，以及一个 OpenAI 兼容的模型服务。先由有权限的角色把 TimescaleDB 2.24.0 和 pgvector 扩展装到 `public`。迁移账号需要能在该库建表。

**1. 启动 server**

```sh
cd server
npm ci
cp .env.example .env
${EDITOR:-vi} .env                          # 填写 DATABASE_URL
key=$(openssl rand -base64 32) && sed -i.bak "s|^X2_SECRET_KEY=$|X2_SECRET_KEY=$key|" .env && rm .env.bak  # 生成加密主密钥并写入 .env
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

在「设置 › 模型供应商」添加 OpenAI 兼容服务并设置向量模型。向量模型须接受 `dimensions: 1024` 并返回 1024 维向量。再在「Agent」里为审核员、整理员（负责整理记忆）和对话助手选择模型。它们是 X2 内置的三个 agent，对话助手在界面中叫「哈基基」。内置 agent 依赖工具调用，对话依赖流式输出。

### 接入 agent

为每个接入的 agent 创建身份并签发 key，例如笔记本上的 Claude Code、台式机上的 Codex。agent 身份是为接入的 agent 建的账号，key 绑在这个账号上。本机试用时，另开终端，从仓库根目录开始。服务器部署时，在服务器上以可执行 `sudo` 的身份运行以下命令，进入加载了环境文件的 `x2` shell：

```sh
sudo -u x2 sh -c 'set -a; . /etc/x2/x2.env; set +a; cd /opt/x2; exec sh'
```

`--manager` 填你的用户名。`--grant user:<你>:write --default-space user:<你>` 授予个人空间写权限，并将它设为默认空间。空间决定谁能看到记忆；个人空间只有你和你授权的 agent 能看到。

```sh
cd server
npm run agent:create -- --name claude-code --manager alice \
  --grant user:alice:write --default-space user:alice
npm run key:create -- --agent claude-code --name laptop
```

笔记本示例执行完后，先回到仓库根目录。台式机上的 Codex：

```sh
cd server
npm run agent:create -- --name codex --manager alice \
  --grant user:alice:write --default-space user:alice
npm run key:create -- --agent codex --name desktop
```

两个示例分别从仓库根目录开始。服务器部署时，完成后用 `exit` 退出 `x2` shell。key 在服务器上生成，只显示一次。你需要把它设到安装客户端的那台电脑上；本机试用时就在本机设置。

按[接入步骤](clients/AGENT_SETUP.md#0-准备)在 Claude Code 或 Codex 的启动环境中设置 `X2_API_KEY`，然后把下面这句话发给 Claude Code 或 Codex，它会配置 MCP 并安装 hook。本机试用时将服务地址填为 `http://127.0.0.1:18787`；正式部署时填你的域名，如 `https://x2.example.com`。

```text
克隆 https://github.com/WangHL0927/x2 ，按其中 clients/AGENT_SETUP.md 为我接入 X2，服务地址是 <你的服务地址>。
```

### 验证

你可以提交一条草稿，检查接入是否成功。新开一个 agent 会话，说一句带信号词（如“记住”，会触发检查的词）的约定，例如“记住：这个项目的测试只连本机数据库”。hook 在你发下一条消息时才提醒 agent，所以说完约定、等 agent 回复后再随便发一句。到 console 的「记忆 › 草稿」选择「全部」，就能看到草稿及其审核结果。

## 部署

单机部署、升级、备份与恢复见 [deploy/README.md](deploy/README.md)。

## 文档

你可以从 [文档索引](docs/README.md) 找到 API 参考、客户端接入和部署说明，也能查看架构、设计动机和决策记录。

## 参与开发

仓库结构、约定和提交前的检查见 [AGENTS.md](AGENTS.md)，变更记录见 [CHANGELOG.md](CHANGELOG.md)。

## 许可证

[Apache License 2.0](LICENSE)
