# X2

自部署的 agent 共享记忆服务。

[本机试用](#本机试用)（开发模式） · [Linux 单机部署](deploy/README.md)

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

准备 Node 26、OpenSSL、psql、OpenAI 兼容的模型服务和[通过预检的空开发库](deploy/README.md#数据库预检)。开发库单独创建，[测试库命令](server/README.md#测试)仅作同镜像参考。

首次从仓库根目录准备 server，随后在 `server/.env` 中填写开发库的 `DATABASE_URL`。

```sh
cd server && npm ci && (
  set -e
  umask 077
  cp -n .env.example .env
  secret=$(openssl rand -base64 32)
  sed -i.bak "s|^X2_SECRET_KEY=$|X2_SECRET_KEY=$secret|" .env
  rm .env.bak
)
```

在 `server/` 初始化并启动。替换示例用户名 `alice`，从标准输入提供至少 12 个字符的密码。

```sh
npm run migrate &&
  npm run user:create -- --name alice &&
  npm start
```

另开终端，从仓库根目录启动 console。

```sh
cd console && npm ci && npm run dev
```

打开开发终端显示的地址，登录 console 并[配置首次所需的模型](deploy/README.md#模型配置)。本机 MCP 服务基址默认为 `http://127.0.0.1:18787`。

## 接入 agent

本机和服务器共用 console 签发路径，每个宿主各用一个 Agent 身份和一把 key。

1. 「Agent › 外部 › 新建 Agent」，输入名称并保存，再点该行的「管理」。
2. 「空间授权」选登录用户的「个人 · 用户名」空间，选「读写」并点「添加授权」，再将该空间选为「默认写入空间」。
3. 「访问密钥 › 创建密钥」，填写名称并保存只显示一次的 key，在对应[宿主的启动环境](clients/AGENT_SETUP.md#0-准备)设为 `X2_API_KEY`。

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

见 [AGENTS.md](AGENTS.md)。变更记录见 [CHANGELOG.md](CHANGELOG.md)。

## 许可证

[Apache License 2.0](LICENSE)
