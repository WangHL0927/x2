# X2

X2 是一个自部署的 agent 共享记忆服务。

在 Claude Code 里定下的技术方案，换到 Codex 还能接着用。即使换了电脑、开了新会话，agent 也能查到项目有哪些约定、当初为什么这样决定。

**由当前会话的 agent 总结。** 它参与了讨论，知道哪些方案只是试过，哪些决定已经确认。它可以直接根据讨论内容写出草稿，附上依据，无需再把整段对话交给另一个模型处理。

**收录前先查已有记忆。** X2 的审核员会对照库里的相关记忆审核草稿。重复的内容不再收录，有用的补充可以并入原页。遇到相互矛盾的说法，如果没有足够的依据判断哪条有效，审核员会驳回草稿。

[设计动机](docs/01-design-rationale.md) · [文档索引](docs/README.md) · [API 示例](docs/03-api.md#调用示例)

## 本机试用

只用一个 agent 就能体验跨会话共享。让它记下一条项目约定，再开一个会话，看看能否查到当时的决定。

准备 Docker 和兼容 OpenAI API 的模型服务。向量模型需要支持 1024 维输出，审核模型需要支持工具调用。查询、草稿和相关记忆可能会发给所选的模型服务，详见[模型要求和数据范围](deploy/README.md#模型配置)。

按 [Docker Compose 指南](deploy/docker/README.md#1-准备)启动服务并创建用户，然后打开 <http://127.0.0.1:8080> 登录管理界面（console）。本机的 MCP 服务基址也用这个地址。

[已配好模型，直接接入 agent](#接入-agent) · [在 Linux 上用 systemd 和 nginx 部署](deploy/README.md)

### 配置模型

1. 打开「设置 › 模型供应商」，新建供应商并配置向量模型。X2 会在请求中传入 `dimensions: 1024`，用返回的向量查找语义相近的记忆。
2. 打开「Agent › 内置 › 审核员 › 配置」，为审核员选一个支持工具调用的模型。整理员和对话助手可以等到需要时再配置。

### 接入 agent

为每个独立配置的客户端分别创建 Agent 身份和密钥。多个 agent 只要能读取同一个空间，就能共享其中的记忆。下面以个人空间为例。

1. 在「Agent › 外部」点「新建 Agent」，填写名称并保存。已有身份可直接点「管理」。
2. 在「空间授权」里选择「个人 · 用户名」，选「读写」并点「添加授权」。将它设为「默认写入空间」，以后提交新草稿时就不必每次指定空间。
3. 在「访问密钥」点「创建密钥」。密钥只显示一次，请保存在本机，勿粘贴到对话中。

**只配 MCP 就能提交草稿和查询记忆。** 以本机的 Codex 为例，先在[启动环境](clients/AGENT_SETUP.md#1-配置-mcp)中设置 `X2_API_KEY`，再启动 Codex，把下面的指令发给它。

```text
请按 https://github.com/WangHL0927/x2/blob/main/clients/AGENT_SETUP.md 接入 X2。
服务基址 http://127.0.0.1:8080，客户端 Codex。本次只配置 MCP，不安装 hook。
```

如果还希望 agent 在日常对话中定期检查有没有值得记下的内容，可以再[安装本机 hook](clients/README.md#安装)。Claude Code 和 Codex 支持全局或单个项目，Cursor 桌面端只支持全局。

<details>
<summary>其他客户端、远程服务和固定版本</summary>

使用其他客户端时，替换指令中的客户端名称。Grok Bot、grok.com 和 Cursor 云端 agent 共用一个账号级连接器，只配 MCP。

使用另一台电脑或云端连接器时，把本机地址换成[客户端可访问的 HTTPS 地址](deploy/docker/README.md#3-对外提供服务)。

如果服务固定在某次提交，把链接中的 `main` 换成该提交号，安装器也用同一版本。按 Linux 部署指南安装的服务可查看 `/opt/x2/REVISION`。

[手动接入客户端](clients/README.md) · [用命令行创建身份并签发密钥](server/README.md#命令)

</details>

### 验证

选一条真实、以后还会用到的项目约定，请 agent 记到 X2。在「记忆 › 草稿」里查看结果。如果状态是「待人工」，打开草稿详情完成审核。

**发布后，另开一个会话。** 围绕刚才的约定提问，问题里不要带上答案。请 agent 用 `query` 查找相关记忆，再用 `read` 打开正文，核对当时的决定和理由。

接入第二个 agent 后，给它同一空间的读取权限，就能用同一个问题验证跨客户端共享。

[查不到记忆时如何排查](clients/AGENT_SETUP.md#3-验证) · [什么时候会自动检查](clients/README.md#自动检查)

## 开发模式

要修改源码，可以[在本机启动 server 和 console](server/README.md#本机开发)。开发模式的 MCP 服务基址默认为 `http://127.0.0.1:18787`，console 地址以开发终端显示为准。

## 文档

[文档索引](docs/README.md)按使用、运维和开发任务列出入口。了解一次提交如何变成可检索的记忆，见[架构](docs/02-architecture.md)。

## 参与开发

外部贡献请先开 issue 讨论范围并商定测试清单。提交前查看[仓库约定](AGENTS.md#硬约束)。版本变化见 [CHANGELOG](CHANGELOG.md)。

## 许可证

[Apache License 2.0](LICENSE)
