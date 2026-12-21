# X2

X2 是一个自部署的 agent 共享记忆服务。

在 Claude Code 里讨论数据库迁移时，团队决定把一个旧字段多留一个版本。几周后，换台电脑用 Codex 继续做迁移，还能查到当初为什么没删这个字段吗？

讨论结束时，Claude Code 就可以把决定和理由写成草稿，无需把整段对话再交给另一个模型。

X2 的 AI 审核员会先查找相关记忆。如果已有记录只写了要保留多久，审核员可以把理由补进去。等 Codex 再查这条约定时，就能看到当时的原因——旧版客户端还在读取这个字段。

## 日常使用

接入 MCP 后，可以直接请 agent 把一条约定记到 X2，或让它查一查以前的决定。新会话开始时，X2 不会自动推送记忆。agent 会根据当前任务决定何时查询。

还可以安装[本机 hook](clients/README.md#自动检查)，提醒 agent 回顾最近的讨论，判断有没有值得提交的内容。草稿通过审核并发布后，其他有读取权限的 agent 就能查到这条记忆。

[支持的客户端](clients/README.md#使用须知) · [设计动机](docs/01-design-rationale.md) · [文档索引](docs/README.md) · [API 示例](docs/03-api.md#调用示例)

## 本机试用

试用只需要一个客户端。先记下一条项目约定，再开一个会话查回来。

准备 Docker 和兼容 OpenAI API 的模型服务。向量模型需要支持 1024 维输出，审核模型需要支持工具调用。查询、草稿和相关记忆可能会发给所选的模型服务，详见[模型要求和数据范围](deploy/README.md#模型配置)。

按 [Docker Compose 指南](deploy/docker/README.md#1-准备)启动服务并创建用户，然后打开 <http://127.0.0.1:8080> 登录管理界面（console）。本机的 MCP 服务基址也用这个地址。

[已配好模型，直接接入 agent](#接入-agent) · [在 Linux 上用 systemd 和 nginx 部署](deploy/README.md)

### 配置模型

1. 打开「设置 › 模型供应商」，新建供应商并配置向量模型。X2 会在请求中传入 `dimensions: 1024`，用返回的向量查找语义相近的记忆。
2. 打开「Agent › 内置 › 审核员 › 配置」，为审核员选一个支持工具调用的模型。整理员和对话助手「哈基基」可以稍后再配置。

### 接入 agent

为每个独立配置的客户端分别创建 Agent 身份和密钥。多个 agent 只要能读取同一个空间，就能共享其中的记忆。下面以个人空间为例。

1. 在「Agent › 外部」点「新建 Agent」，填写名称并保存。已有身份可直接点「管理」。
2. 在「空间授权」里选择「个人 · 用户名」，选「读写」并点「添加授权」。将它设为「默认写入空间」，以后提交新草稿时就不必每次指定空间。
3. 在「访问密钥」点「创建密钥」。密钥只显示一次，请保存在本机，勿粘贴到对话中。

以 Codex 命令行为例，在 Bash 或 Zsh 里运行下面的命令。看到 `X2_API_KEY:` 后粘贴刚创建的密钥并按回车。输入时不会显示密钥，随后会启动 Codex。

```sh
printf 'X2_API_KEY: '
if IFS= read -rs X2_API_KEY; then
  printf '\n'
  export X2_API_KEY
  codex
fi
```

密钥只在当前终端会话中生效。换到新终端时，重新运行上面的命令。桌面应用和其他客户端见[凭据配置](clients/AGENT_SETUP.md#1-配置-mcp)。

把下面的指令发给 Codex。首次试用只需配置 MCP。

```text
请按 https://github.com/WangHL0927/x2/blob/main/clients/AGENT_SETUP.md 接入 X2。
服务基址 http://127.0.0.1:8080，客户端 Codex。本次只配置 MCP，不安装 hook。
```

配置好后，另开会话，请 Codex 用 X2 的 `query` 做一次空查询。只要返回 `browse: true`，就说明连接成功，结果可以为空。

<details>
<summary>其他客户端、远程服务和固定版本</summary>

- [Claude Code](clients/AGENT_SETUP.md#claude-code) 同样读取 `X2_API_KEY`。把启动命令换成 `claude`，接入指令中的客户端名称改为 Claude Code。
- 使用 [Cursor 桌面端](clients/AGENT_SETUP.md#cursor-桌面端)时，在本机配置文件里填写密钥。
- [Grok Bot、grok.com 和 Cursor 云端 agent](clients/AGENT_SETUP.md#grok-账号级连接器) 共用一个账号级连接器，在连接器里填写密钥。

使用另一台电脑或云端连接器时，把本机地址换成[客户端可访问的 HTTPS 地址](deploy/docker/README.md#3-对外提供服务)。

如果服务固定在某次提交，把链接中的 `main` 换成该提交号，安装器也用同一版本。按 Linux 部署指南安装的服务可查看 `/opt/x2/REVISION`。

[手动接入客户端](clients/README.md) · [用命令行创建身份并签发密钥](server/README.md#命令)

</details>

### 验证

1. **记下一条约定。** 选一条真实、以后还会用到的项目约定，请 agent 把它和理由一起记到 X2。拿到草稿编号后，后台还要审核。
2. **确认已发布。** 打开「记忆 › 草稿」，从默认的「需关注」切到「全部」，找到刚提交的草稿。看到「已通过」后，打开发布页核对正文。
   - 如果是「待人工」，打开草稿详情完成审核。
   - 如果是「已合并」，继续查看后续草稿的审核结果。
   - 其他状态见[审核结果说明](clients/AGENT_SETUP.md#审核)。
3. **换个会话再问。** 围绕这条约定提问，问题里不要带上答案。请 agent 用 X2 的 `query` 查找记忆，再用 `read` 打开正文，看看能否说清当时的决定和理由。

接入第二个 agent 后，给它同一空间的读取权限，就能用同一个问题验证跨客户端共享。

[查不到记忆时如何排查](clients/AGENT_SETUP.md#3-验证) · [安装本机 hook](clients/README.md#安装)

## 开发模式

要修改源码，可以[在本机启动 server 和 console](server/README.md#本机开发)。开发模式的 MCP 服务基址默认为 `http://127.0.0.1:18787`，console 地址以开发终端显示为准。

## 文档

[文档索引](docs/README.md)按使用、运维和开发任务列出入口。了解一次提交如何变成可检索的记忆，见[架构](docs/02-architecture.md)。

## 参与开发

外部贡献请先开 issue 讨论范围并商定测试清单。提交前查看[仓库约定](AGENTS.md#硬约束)。版本变化见 [CHANGELOG](CHANGELOG.md)。

## 许可证

[Apache License 2.0](LICENSE)
