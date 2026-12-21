<a id="部署"></a>

# Linux 单机部署

在一台 Linux 主机上用 systemd 运行 X2，用 nginx 提供 HTTPS 和 console，再连接自装的 PostgreSQL 或内网托管库。希望由 Compose 一起运行数据库、server 和网页入口时，见 [Docker Compose 部署](docker/README.md)。

- 首次部署从[准备](#准备)开始，装好后按[检查](#检查)登录、配置模型并接入 Agent。
- 日常排查、重置密码和换 key 见[运行中](#运行中)。
- 更新版本见[升级](#升级)，迁移或找回数据见[备份与恢复](#备份与恢复)。

## 准备

- 安装 Node 26、nginx、certbot、OpenSSL、flock、Git 和 PostgreSQL 客户端工具。[nginx 模板](x2.nginx.conf)中的 `http2 on` 需要 nginx 1.25.1 或更新版本。主机上的命令需要可执行 `sudo` 的账号。
- 准备指向主机的域名。若通过开发机投放代码，两端都要安装 rsync。
- 准备兼容 OpenAI API 的模型服务地址和密钥。确认向量模型支持 1024 维输出，审核模型支持工具调用，详见[模型配置与数据范围](#模型配置)。

### 数据库预检

准备一个 PostgreSQL 18 专用空库，以及运行迁移和 X2 的数据库角色。使用托管库时，先确认可安装所需扩展，并把访问限制在内网。由有权限的角色把 [TimescaleDB](https://www.tigerdata.com/docs/get-started/choose-your-path/install-timescaledb) 和 [pgvector](https://github.com/pgvector/pgvector#installation) 装到目标库的 `public`。

以迁移角色连接将填入 `DATABASE_URL` 的数据库，在 `psql` 中运行以下查询。

```sql
select current_database(), current_user, current_schema(), current_setting('server_version'),
       has_schema_privilege(current_user, 'public', 'USAGE') as can_use,
       has_schema_privilege(current_user, 'public', 'CREATE') as can_create;
select extname, extversion, extnamespace::regnamespace as schema
  from pg_extension where extname in ('timescaledb', 'vector');
show timescaledb.license;
```

确认 PostgreSQL 为 18，当前 schema 为 `public`，两项权限为真，两个扩展均在 `public`，TimescaleDB 版本为 `2.24.0`、许可为 `apache`。

## 安装

在主机上创建服务账号，确认 `x2` 能使用 Node 26 和 npm。若 `/usr/bin/node` 缺失或指向其他版本，记下 Node 26 的绝对路径，启动前用它更新 [systemd 单元](x2.service)的 `ExecStart`。

```sh
sudo useradd --system --home /opt/x2 --shell /usr/sbin/nologin x2
sudo -u x2 node -v
sudo -u x2 npm -v
sudo -u x2 /usr/bin/node -v
```

将代码检出到 `/opt/x2`，在主机上安装 server 的依赖，其中包含原生模块。

```sh
(
  set -e
  sudo git clone https://github.com/WangHL0927/x2.git /opt/x2
  sudo chown -R x2:x2 /opt/x2
  revision=$(sudo -u x2 git -C /opt/x2 rev-parse HEAD)
  printf '%s\n' "$revision" | sudo tee /opt/x2/REVISION >/dev/null
  cd /opt/x2/server
  sudo -u x2 npm ci --omit=dev
  sudo install -d -m 0750 -o root -g x2 /etc/x2
  sudo test -e /etc/x2/x2.env || sudo install -m 0640 -o root -g x2 \
    /opt/x2/deploy/x2.env.example /etc/x2/x2.env
  sudo sh /opt/x2/deploy/ensure-secret-key.sh
)
```

编辑 `/etc/x2/x2.env`，填入通过预检的 `DATABASE_URL`。[主密钥脚本](ensure-secret-key.sh)会补齐缺失的 `X2_SECRET_KEY`，保留已有值。

在服务器的 `/opt/x2/console` 中运行 `sudo -u x2 npm ci && sudo -u x2 npm run build`。也可从开发机仓库根目录构建并同步，替换示例 SSH 地址。

```sh
cd console &&
  npm ci &&
  npm run build &&
  rsync -a --delete dist/ \
    root@x2.example.com:/opt/x2/console/dist/
```

## 初始化

在服务器上以 `x2` 加载 `/etc/x2/x2.env`（属主 `root:x2`，权限 `0640`），运行迁移并创建 console 用户。替换示例用户名 `alice`。出现 `Password:` 后输入密码并回车，至少 12 个字符，最多 72 个 UTF-8 字节。

```sh
cd /opt/x2/server &&
  sudo -u x2 sh -ec '
    set -a; . /etc/x2/x2.env; set +a
    npm run migrate
    npm run user:create -- --name alice
  '
```

其他[服务端命令](../server/README.md#命令)沿用这个环境加载方式。

## 启动

首次申请证书时，在 `/etc/nginx/conf.d/x2.conf` 保存下面的临时 HTTP 站点，并把示例域名换成实际域名。

```nginx
server {
  listen 80;
  server_name x2.example.com;
  location /.well-known/acme-challenge/ { root /var/www/certbot; }
}
```

在服务器任意目录用 `sudo install -m 0644 /opt/x2/deploy/x2.service /etc/systemd/system/x2.service` 安装单元。需要自定义 Node 路径时，编辑已安装的单元。

把 `domain` 改成同一个域名。申请证书后，命令会用正式 HTTPS 站点替换临时配置，并在通过 `nginx -t` 后重新加载。

```sh
(
  set -e
  domain=x2.example.com
  sudo systemctl daemon-reload
  sudo systemctl enable --now x2
  sudo install -d /var/www/certbot
  sudo nginx -t
  sudo systemctl start nginx
  sudo systemctl reload nginx
  sudo certbot certonly --webroot -w /var/www/certbot -d "$domain"
  sed "s/x2\.example\.com/$domain/g" /opt/x2/deploy/x2.nginx.conf |
    sudo tee /etc/nginx/conf.d/x2.conf >/dev/null
  sudo nginx -t
  sudo systemctl reload nginx
)
```

## 检查

用 `systemctl status x2` 确认服务为 active，在 `journalctl -u x2` 中查找 `Server listening`。打开部署域名的 HTTPS 首页，确认可以登录 console 并打开记忆库。

首次部署继续按根 README [配置模型](../README.md#配置模型)、[接入 Agent](../README.md#接入-agent)并[验证](../README.md#验证)。MCP 服务基址为 console 的 HTTPS 地址。

## 模型配置

首次配置按[根 README 的步骤](../README.md#配置模型)添加供应商，保存向量模型和审核员。两者可以使用同一个供应商。整理员和对话助手「哈基基」按需配置。

| 配置项 | 要求和用途 |
|---|---|
| 供应商 | 填写 OpenAI 兼容的 API 地址和供应商 API key。X2 用这把 key 调用模型。 |
| 向量模型 | 在「设置 › 模型供应商 › 向量模型」选择供应商，填写模型 ID 和超时（毫秒）。接口须接受 `dimensions: 1024` 并返回 1024 维向量。「相似度下限」可留空，设置后只返回达到下限的语义匹配。 |
| 审核员与整理员 | 在「Agent › 内置」打开对应 Agent 的「配置」，选择支持工具调用的模型。填写该供应商的模型 ID，按需调整请求超时和最大输出。 |
| 对话助手「哈基基」 | 使用支持工具调用和流式输出的模型。在对应内置 Agent 的「配置」中保存。 |

向量端点会收到非空查询、草稿检索用的标题和正文摘录，以及构建索引时的正式页标题、小节路径和正文片段。审核模型可收到草稿、证据摘录和审核时读取的记忆。整理和对话也会将任务或对话输入及查到的记忆发给各自配置的模型端点。

`X2_SECRET_KEY` 是服务端加密保存供应商 key 的主密钥，使用 32 字节随机值的 Base64 表示。备份数据库时一并保管，否则恢复后将无法解密已存的供应商 key。外部 Agent 用独立签发的访问密钥连接 X2 MCP。Claude Code 和 Codex 从 `X2_API_KEY` 读取密钥，其他客户端见[配置 MCP](../clients/AGENT_SETUP.md#1-配置-mcp)。

## 运行中

console 顶部「通知中心」的「去处理」会打开可以排查或修复问题的页面。

| 现象 | 入口和动作 |
|---|---|
| 向量模型未配置（`embedding_not_configured`）、缺主密钥（`model_secret_key_missing`） | 「设置 › 模型供应商」。配置向量模型，或恢复 `X2_SECRET_KEY`、重启服务后保存供应商。 |
| 自动整理缺少整理用户（`automation_user_missing`） | 「观测 › 后台任务」。按[生产环境加载方式](#初始化)运行 [`tenant:set-automation-user`](../server/README.md#命令)。 |
| worker 连续失败或心跳超时（`worker_failing`、`worker_stalled`） | 「观测 › 日志」（任务与模型调用，`job_finished`）。服务级故障查 `journalctl -u x2`。 |
| 审核因配置暂停或等待人工（`drafts_configuration_paused`、`drafts_queued_human`） | 「记忆 › 草稿」。打开详情查看审核错误，修好配置后[自动重试](../docs/03-api.md#草稿提交与审核)。「待人工」可在详情裁决。 |
| 整理任务失败（`tasks_failed`） | 「记忆 › 整理」，查看失败原因和可用操作。 |
| 向量索引失败（`pages_index_failed`） | 「观测 › 后台任务」，在索引任务卡片打开失败页面。 |
| 页面待复核（`pages_needs_review`） | 「记忆 › 记忆库」的「待复核」筛选。 |
| 数据库占用 | 「观测 › 后台任务 › 数据库」。 |

**重置 console 密码**。按[初始化](#初始化)的方式加载环境并执行 `user:create`，在 `--name alice` 后加 `--reset`。重置会撤销该用户现有会话。

**更换 Agent key**。在「Agent › 外部 › 管理 › 访问密钥」签发新 key，按[客户端配置](../clients/AGENT_SETUP.md#1-配置-mcp)更新凭据。确认新 key 可以连接后，再吊销旧 key。

停用 Agent 期间，它的全部 key 都无法认证。重新启用后，未吊销的 key 恢复可用。要永久撤销某把 key，请单独吊销。

## 升级

先读目标版本的 [CHANGELOG](../CHANGELOG.md)，记下 `/opt/x2/REVISION` 并留好[回退](#回退)所需的文件。用 `sudo systemctl stop x2` 停服，再[备份数据库及主密钥](#备份与恢复)。

通常在服务器上用 `git pull` 升级。确认工作树干净、位于升级分支，且可从旧提交重建 console 后执行以下命令。服务器无法访问 GitHub 或不便构建 console 时，改用[开发机投放](#备选从开发机投放)。

```sh
(
  set -e
  cd /opt/x2
  sudo -u x2 git pull --ff-only
  cd console
  sudo -u x2 npm ci
  sudo -u x2 npm run build
)
```

更新代码后，在服务器上安装 server 依赖、运行迁移并启动。依赖已安装且未变时可略过 `npm ci`。

```sh
cd /opt/x2/server &&
  sudo -u x2 npm ci --omit=dev &&
  sudo sh /opt/x2/deploy/ensure-secret-key.sh &&
  sudo -u x2 sh -ec '
    set -a; . /etc/x2/x2.env; set +a
    npm run migrate
  ' &&
  sudo systemctl start x2
```

按[检查](#检查)核对 console，确认宿主可以调用 MCP `query`。从 Git 更新时，再用[安装](#安装)中读取提交和写文件的两行命令更新 `REVISION`。

服务端升级后，按[客户端升级](../clients/README.md#升级)更新各台机器的 hook。

### 备选：从开发机投放

服务器无法访问 GitHub 或不便构建 console 时，在开发机仓库根目录切到待部署提交，确认工作树干净，再构建并导出。保留旧导出目录（含代码、`console/dist` 和 `REVISION`）。

```sh
(
  set -e
  export_dir=$(mktemp -d /tmp/x2-export.XXXXXX)
  chmod 0755 "$export_dir"
  (cd console && npm ci && npm run build)
  git archive --output="$export_dir/source.tar" HEAD
  tar -xf "$export_dir/source.tar" -C "$export_dir"
  rm "$export_dir/source.tar"
  cp -R console/dist "$export_dir/console/dist"
  git rev-parse HEAD >"$export_dir/REVISION"
  printf '%s\n' "$export_dir"
)
```

主机停服且完成备份后，在开发机把 `export_dir` 改为上一步打印的路径，再填写 SSH 地址 `host`。先核对目标目录确为 X2 的 `/opt/x2/`。`--delete` 会移除目标目录中源端没有的文件，包括 `.git`。此后该目录继续使用投放升级。

```sh
export_dir=/tmp/x2-export.ABC123
host=root@x2.example.com
test -s "$export_dir/REVISION" &&
  test -s "$export_dir/console/dist/index.html" &&
  rsync -a --delete \
    --exclude '/server/node_modules/' \
    --exclude '/console/node_modules/' \
    "$export_dir/" "$host:/opt/x2/"
```

在服务器运行 `sudo chown -R x2:x2 /opt/x2`，再执行[升级](#升级)中投放后的迁移和启动步骤。

### 回退

停服后先看迁移是否成功。迁移失败会回滚该次事务。旧版本与当前库兼容时可沿用当前库，否则将升级前备份[恢复到新库](#恢复到新库)。保留当前库和连接配置，备份后的写入仍在当前库中。

| 部署方式 | 恢复材料和动作 |
|---|---|
| Git 检出 | 在 `/opt/x2` 以 `x2` 身份 `git checkout --detach` 到记录的旧提交，按该版本依赖重装并重建 console，恢复 `REVISION`。 |
| 开发机投放 | 用旧导出目录按[投放](#备选从开发机投放)同步，修正目录属主，按旧锁文件重装 server 依赖。 |

恢复匹配的环境配置，启动旧版本并按[检查](#检查)验收。

## 备份与恢复

为自装库安排定期备份，或在托管库配置备份与保留期。升级或迁移前，停服后另存逻辑备份及匹配的 `X2_SECRET_KEY`，放在同一处私有存储中。

在私有目录中运行，把 `dump_file` 改成尚未使用的文件名。备份角色必须能读取整库。导出成功且 `pg_restore -l` 能列出内容后，才可使用该备份。

```sh
(
  set -eC
  umask 077
  dump_file=x2-backup.dump
  sudo -u x2 sh -ec '
    set -a; . /etc/x2/x2.env; set +a
    exec pg_dump -Fc "$DATABASE_URL"
  ' >"$dump_file"
  pg_restore -l "$dump_file"
)
```

### 恢复到新库

停止 X2，保管现有环境配置，以便切回原库。在空的新库中准备与备份匹配的扩展，核对备份中的对象所属角色在目标库中存在，并确认导入角色和应用角色具备所需权限。

为下列命令设置 `TARGET_DATABASE_URL`（以有权执行恢复的角色连接新库），替换 `dump_file`。先核对目标实例、库名和角色。导入出错时先排查，再用另一个空目标库重试。

```sh
(
  set -eu
  dump_file=x2-backup.dump
  psql -X -v ON_ERROR_STOP=1 "$TARGET_DATABASE_URL" \
    -c 'CREATE EXTENSION IF NOT EXISTS timescaledb WITH SCHEMA public;' \
    -c 'CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA public;' \
    -c 'SELECT timescaledb_pre_restore();'
  pg_restore --exit-on-error -d "$TARGET_DATABASE_URL" "$dump_file"
  psql -X -v ON_ERROR_STOP=1 "$TARGET_DATABASE_URL" \
    -c 'SELECT timescaledb_post_restore();'
)
```

用应用角色连接新库，验证数据和权限后再修改 `/etc/x2/x2.env`。把 `DATABASE_URL` 指向新库，恢复与备份匹配的 `X2_SECRET_KEY` 后启动。按[检查](#检查)核对服务，读回恢复的数据并在「设置 › 模型供应商」测试连接。需要切回时，停服后恢复原来的连接配置和主密钥，并启动与原库兼容的版本。
