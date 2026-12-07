# 部署

容器方式见 [Docker Compose 部署](docker/README.md)。

在单台 Linux 主机部署、升级和恢复 X2。systemd 运行 server，nginx 提供 console 并代理 API，数据库可自装或使用符合预检要求的内网托管库。

## 准备

- 主机安装 Node 26、nginx（[模板](x2.nginx.conf)中的 `http2 on` 需要 1.25.1 或更新版本）、certbot、OpenSSL、flock、Git 和 PostgreSQL 客户端工具。部署命令在主机上以可执行 `sudo` 的身份运行，另有说明的除外。
- 域名指向主机。需要从开发机同步产物时，两端安装 rsync。
- 准备 OpenAI 兼容模型服务的接口地址和供应商 key。配置与数据外发范围见[模型配置](#模型配置)。

### 数据库预检

准备 PostgreSQL 18 专用空库和迁移角色。托管库先确认支持所需扩展，并限制内网来源。用有权限的角色把 [TimescaleDB](https://www.tigerdata.com/docs/get-started/choose-your-path/install-timescaledb) 和 [pgvector](https://github.com/pgvector/pgvector#installation) 装到目标库的 `public`。

用实际迁移角色连接 `DATABASE_URL` 所指的库，在 `psql` 中检查库名、角色、版本及 `public` 权限。

```sql
select current_database(), current_user, current_schema(), current_setting('server_version'),
       has_schema_privilege(current_user, 'public', 'USAGE') as can_use,
       has_schema_privilege(current_user, 'public', 'CREATE') as can_create;
select extname, extversion, extnamespace::regnamespace as schema
  from pg_extension where extname in ('timescaledb', 'vector');
show timescaledb.license;
```

确认 PostgreSQL 为 18，当前 schema 为 `public`，两项权限为真，两个扩展均在 `public`，TimescaleDB 版本为 `2.24.0`、许可为 `apache`。

### 模型配置

登录后，在「设置 › 模型供应商」点「新建供应商」并配置「向量模型」（接受 `dimensions: 1024`，返回 1024 维）。在「Agent › 内置 › 审核员」的「配置」中选支持工具调用的模型。整理员和「哈基基」在启用相应功能时配置，后者还需要流式输出。

| 密钥 | 用途 |
|---|---|
| 供应商 API key | X2 调用所配模型端点 |
| `X2_SECRET_KEY` | 服务端加密保存供应商 key，随数据库备份保管 |
| 外部 Agent key | 宿主用 `X2_API_KEY` 配置 X2 MCP |

向量服务接收非空查询、草稿检索用的标题和正文摘录，以及索引用的正式页标题、小节路径和正文片段。审核模型可接收草稿、证据摘录及审核读取的记忆。整理和对话模型也可接收相应输入及查到的记忆。

## 安装

主机上从任意目录执行。先创建服务账号并核对 Node 26，确认 `sudo -u x2` 的 Node/npm 可用。若 [systemd 单元](x2.service)的 `/usr/bin/node` 与实际路径不同，记录 Node 26 的绝对路径，启动前更新已安装单元的 `ExecStart`。

```sh
sudo useradd --system --home /opt/x2 --shell /usr/sbin/nologin x2
sudo -u x2 node -v
sudo -u x2 npm -v
sudo -u x2 /usr/bin/node -v
```

版本和路径正确后安装 server。依赖含原生模块，须在目标平台安装。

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

在服务器上从任意目录执行。以 `x2` 加载 `root:x2`、`0640` 的环境文件后运行迁移和 CLI。替换示例用户名 `alice`，从标准输入提供至少 12 个字符的密码。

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

在 `/etc/nginx/conf.d/x2.conf` 保存以下最小 HTTP 站点并替换域名，用于首次申请证书：

```nginx
server {
  listen 80;
  server_name x2.example.com;
  location /.well-known/acme-challenge/ { root /var/www/certbot; }
}
```

在服务器任意目录用 `sudo install -m 0644 /opt/x2/deploy/x2.service /etc/systemd/system/x2.service` 安装单元。需要自定义 Node 路径时，编辑已安装的单元。

替换 `domain` 的赋值，再启动服务和申请证书。证书路径与站点域名一起替换。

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

- `systemctl status x2` 显示 active，`journalctl -u x2` 中有 `Server listening`。
- 打开部署域名的 HTTPS 首页，确认能登录 console 并打开记忆库。
- 完成[模型配置](#模型配置)，从首页[接入 Agent](../README.md#接入-agent)签发身份和 key，并按[验收步骤](../README.md#验证)检查读回。

## 运行中

console 顶部「通知中心」的「去处理」打开对应页面：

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

- 重置 console 密码：按[初始化](#初始化)执行用户命令，在 `--name alice` 后加 `--reset`，撤销该用户现有会话。
- 换 key：在「Agent › 外部 › 管理 › 访问密钥」签发新 key，更新宿主启动环境并验证连接，再「吊销密钥」。停用整个身份用管理面板的「停用」，该 Agent 的全部 key 随即失效。

## 升级

先读目标版本的 [CHANGELOG](../CHANGELOG.md)，记下 `/opt/x2/REVISION`，按所用方式保留回退材料。用 `sudo systemctl stop x2` 停服，并[备份库及主密钥](#备份与恢复)。

Git 检出方式在服务器运行以下命令。先确认工作树干净、位于升级分支，并可从旧提交重建 console。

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

Git 更新或开发机投放后，从服务器任意目录执行。依赖已安装且未变时可略过 `npm ci`。按[检查](#检查)核对 console 和宿主 MCP `query`，Git 检出方式再用[安装](#安装)里的两行版本记录命令更新 `REVISION`。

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

主机停服备份后，在开发机替换 `export_dir` 为上一步打印的路径，设置 SSH 地址 `host`。`--delete` 会移除服务器端的 `.git`，该目录随后使用投放升级。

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

停服，核对迁移是否已提交及旧版本与当前库是否兼容。迁移失败会回滚该次事务。已提交且与旧版本不兼容时，将升级前备份[恢复到新库](#备份与恢复)，备份后的写入不会进入恢复库。

| 部署方式 | 恢复材料和动作 |
|---|---|
| Git 检出 | 在 `/opt/x2` 以 `x2` 身份 `git checkout --detach` 到记录的旧提交，按该版本依赖重装并重建 console，恢复 `REVISION`。 |
| 开发机投放 | 用旧导出目录按[投放](#备选从开发机投放)同步，修正目录属主，按旧锁文件重装 server 依赖。 |

恢复匹配的环境配置，启动旧版本并按[检查](#检查)验收。

## 备份与恢复

自装库定期备份。托管库按所支持的备份方式配置保留期。升级或迁移停服后另存逻辑备份及匹配的 `X2_SECRET_KEY`，存放于私有位置。

在受控的备份目录运行，替换为尚未使用的文件名。备份角色须能读取整库，失败的导出不作为备份使用。

```sh
(
  set -C
  umask 077
  dump_file=x2-backup.dump
  sudo -u x2 sh -ec '
    set -a; . /etc/x2/x2.env; set +a
    exec pg_dump -Fc "$DATABASE_URL"
  ' >"$dump_file"
)
```

### 恢复到新库

停止 X2。准备空的新库及与备份匹配的扩展和主密钥。核对备份所需的对象角色，以及导入角色和应用角色在新库中的权限。

为下列命令设置 `TARGET_DATABASE_URL`（以有权执行恢复的角色连接新库），替换 `dump_file`。先核对目标库名和角色。导入出错即停止，排查后重建空目标库再执行，服务连接串保持原值。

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

用应用角色连新库验证数据和权限。将 `/etc/x2/x2.env` 的 `DATABASE_URL` 改为该连接地址，恢复匹配的 `X2_SECRET_KEY` 后启动。按[检查](#检查)核对服务，读回恢复的数据并在「设置 › 模型供应商」测试连接。
