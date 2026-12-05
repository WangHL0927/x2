# X2

自部署的 agent 共享记忆服务。

## 为什么

同时用 Claude Code、Codex 等多个 agent 时，记忆各自独立：在一个 agent 里定下的约定、踩过的坑，换个 agent 还得重讲。X2 让它们共用一个记忆库，写入前先审核，避免重复、矛盾和过时的内容越积越多。

## 怎么运作

1. agent 通过 MCP 检索记忆。
2. 出现决定、纠正等信号或累计一定轮数时，本机 hook 提醒 agent 按入库标准提交草稿。
3. X2 在后台审核：校验权限和版本，再由模型对照已有记忆判断重复、冲突或合并，然后收录或驳回。
4. 收录后，有权读取该空间的 agent 都能检索到。

## 特点

- **在会话里总结**：草稿由当前会话的 agent 当场整理。它有完整上下文，分得清用户确认的决定和试过就放弃的方案；也不必把对话再发给另一个模型总结，直接复用会话上下文和缓存，省 token。
- **对照记忆库审核**：审核员把草稿和库里的相关页比对，重复的不收，可补充的并入已有页，矛盾或依据不足的驳回，记忆库保持精简、准确。见[入库与审核](docs/decisions/03-intake-and-review.md)。

## 本机试用

用开发模式在本机跑起来。部署到服务器见[部署说明](deploy/README.md)，完成后从「接入 agent」继续。

需要 Node 26、OpenAI 兼容的模型服务，以及装好 TimescaleDB 2.24.0 和 pgvector（`public` schema）的空 PostgreSQL 18 库。

```sh
# server
cd server && npm ci
cp .env.example .env                          # 填写 DATABASE_URL
sed -i.bak "s|^X2_SECRET_KEY=$|X2_SECRET_KEY=$(openssl rand -base64 32)|" .env && rm .env.bak
npm run migrate
npm run user:create -- --name alice           # 从标准输入读密码
npm start                                     # 127.0.0.1:18787

# console（另开终端）
cd console && npm ci && npm run dev
```

登录 console 后，在「设置 › 模型供应商」添加供应商并设置向量模型（需返回 1024 维向量），再在「Agent」里为审核员、整理员和对话助手选模型（需支持工具调用，对话还需流式输出）。

## 接入 agent

每个 agent 用自己的身份和 key。本机试用时在 `server/` 下执行：

```sh
npm run agent:create -- --name claude-code --manager alice \
  --grant user:alice:write --default-space user:alice
npm run key:create -- --agent claude-code --name laptop   # key 只显示一次
```

服务器上执行：

```sh
cd /opt/x2/server && sudo -u x2 sh -c 'set -a; . /etc/x2/x2.env; set +a; npm run agent:create -- --name claude-code --manager alice --grant user:alice:write --default-space user:alice'
cd /opt/x2/server && sudo -u x2 sh -c 'set -a; . /etc/x2/x2.env; set +a; npm run key:create -- --agent claude-code --name laptop'
```

其他 agent 换个 `--name` 照做。`--grant` 和 `--default-space` 让 agent 把记忆写进用户的个人空间。

在客户端机器上把 key 设为 `X2_API_KEY`（Claude Code 或 Codex 启动时能读到的环境变量，见[接入步骤](clients/AGENT_SETUP.md#0-准备)），然后让 agent 自己完成接入：

```text
克隆 https://github.com/WangHL0927/x2 ，按其中 clients/AGENT_SETUP.md 为我接入 X2，服务地址是 <服务地址>。
```

### 验证

新开会话，说一句带信号词的约定，如“记住：这个项目的测试只连本机数据库”，再随便发一条消息（检查在下一条消息时进行）。在 console 的「记忆 › 草稿」选「全部」能看到这条草稿和审核结果。

## 文档

[文档索引](docs/README.md)：API、客户端接入、部署、架构与设计决策。

## 参与开发

见 [AGENTS.md](AGENTS.md)。变更记录见 [CHANGELOG.md](CHANGELOG.md)。

## 许可证

[Apache License 2.0](LICENSE)
