# Docker Compose 部署

Compose 会在同一台机器上运行数据库、X2 server 和网页入口。默认可以从本机打开 console 和连接 MCP。

- [启动](#2-启动)后回到根 README 配置模型并接入 Agent。
- 需要从其他机器访问时，按[对外提供服务](#3-对外提供服务)加上 HTTPS 入口。
- 日常维护见[日志与检查](#4-日志与检查)、[升级](#5-升级)和[备份](#6-备份)。[恢复](#7-恢复)使用新卷，可保留原数据。

已有 PostgreSQL 或希望用 systemd 管理 X2 时，见 [Linux 单机部署](../README.md)。

## 1. 准备

准备 Docker Engine 28 或更新版本、Compose v2、OpenSSL 和 curl。还需准备兼容 OpenAI API 的模型服务。向量模型须支持 1024 维输出，审核模型须支持工具调用。启动前可先核对[接口要求和数据范围](../README.md#模型配置)。

## 2. 启动

克隆本仓库或解压源码，进入仓库根目录后执行以下命令。首次启动会生成 `.env` 并保存数据库密码和主密钥。服务就绪后创建 console 用户，等待时间最多 120 秒。把示例用户名 `alice` 换成所需名称，出现 `Password:` 后输入密码并回车，输入时不回显。密码至少 12 个字符，最多 72 个 UTF-8 字节。

```sh
cd deploy/docker && (
  set -e
  if [ ! -e .env ]; then
    umask 077
    set -C
    postgres_password=$(openssl rand -hex 24)
    secret_key=$(openssl rand -base64 32)
    sed -e "s|^POSTGRES_PASSWORD=$|POSTGRES_PASSWORD=$postgres_password|" \
        -e "s|^X2_SECRET_KEY=$|X2_SECRET_KEY=$secret_key|" \
        .env.example > .env
  fi

  docker compose up -d --build
  web_address=$(docker compose port web 80)
  deadline=$(($(date +%s) + 120))
  while :; do
    remaining=$((deadline - $(date +%s)))
    if [ "$remaining" -le 0 ]; then
      printf '%s\n' '等待 X2 就绪超时，请查看 docker compose logs server。' >&2
      exit 1
    fi
    if status=$(curl -q -s --noproxy '*' --max-time "$remaining" \
      -o /dev/null -w '%{http_code}' -H 'Content-Type: application/json' \
      --data '{}' "http://$web_address/v1/board/list") && [ "$status" = 401 ]; then
      break
    fi
    sleep 1
  done

  docker compose exec server npm run user:create -- --name alice
)
```

打开 `http://127.0.0.1:8080` 登录。默认 MCP 服务基址也是这个地址。按根 README [配置模型](../../README.md#配置模型)、[接入 Agent](../../README.md#接入-agent)并[验证](../../README.md#验证)。

后续命令在 `deploy/docker/` 下执行。需要其他服务端选项时，从 [server 环境变量表](../../server/.env.example)取相应变量，加到 `compose.yaml` 的 `server.environment`。改动 `.env` 或 Compose 配置后，用 `docker compose up -d` 应用配置。单独执行 `restart` 不会重读配置。

## 3. 对外提供服务

让宿主上的 TLS 反向代理把 HTTPS 请求转发到 `X2_BIND`。保持 `X2_BIND` 为回环地址，由反向代理统一对外提供服务。

保留原始 Host，包含非默认端口。转发 console 以及 `/v1` 和 `/mcp` 请求，关闭 API 和 MCP 的响应缓冲，读超时至少设为 300 秒。

在 `.env` 中设 `COOKIE_SECURE=true`，执行 `docker compose up -d`。从 HTTPS 入口重新检查 console 登录。远程 Agent 使用该 HTTPS 地址作为 MCP 服务基址，连接后按[验证](../../README.md#验证)读回记忆。

## 4. 日志与检查

用 `docker compose ps` 确认 `db`、`server` 和 `web` 都在运行，且 `db` 为 `healthy`。用 `docker compose logs server` 查找 `Server listening` 或检查启动错误。模型和后台任务问题可从 console 的通知中心排查，见[运行中](../README.md#运行中)。

## 5. 升级

先读目标版本的 [CHANGELOG](../../CHANGELOG.md)，用 `git rev-parse HEAD` 记下当前提交。执行 `docker compose stop server web` 停止写入，保留数据库运行，再完成[备份](#6-备份)。

备份通过检查后执行 `git pull --ff-only`，再执行 `docker compose up -d --build`。server 启动时会执行迁移。按[日志与检查](#4-日志与检查)核对服务，并检查 console 登录和 MCP 连接。需要撤回升级时见[回退](#8-回退)。

服务端升级后，按[客户端升级](../../clients/README.md#升级)更新各台机器的 hook。

## 6. 备份

一起保管数据库备份和该实例使用的 `.env`。把 `backup_root` 改成仓库外已有的私有目录。每次备份会创建独立目录，导出成功且 `pg_restore -l` 能列出内容后才会打印路径。实例使用了自定义项目名或环境文件时，沿用其 Compose 参数，并把 `cat .env` 的输入改为实际环境文件。

```sh
(
  set -eC
  umask 077
  backup_root=/path/to/private-backups
  backup_dir=$(mktemp -d "$backup_root/x2.XXXXXXXX")
  dump_file="$backup_dir/x2.dump"

  docker compose exec -T db pg_dump -U x2 -Fc x2 > "$dump_file"
  docker compose exec -T db pg_restore -l < "$dump_file"
  cat .env > "$backup_dir/.env"
  printf '%s\n' "$backup_dir"
)
```

## 7. 恢复

用新的 Compose 项目把备份导入空卷，保留原服务的卷和配置。先核对[备份](#6-备份)及配套的 `.env`。把该文件复制到私有位置作为恢复用配置，保留与备份匹配的 `X2_SECRET_KEY`。新卷会用恢复配置中的 `POSTGRES_PASSWORD` 初始化数据库角色。

把 `project` 换成尚未使用的 Compose 项目名，把 `restore_env` 和 `dump_file` 改为绝对路径。新项目将使用同一网页端口时，先在原项目执行 `docker compose stop server web`。命令先启动新项目的 `db` 并导入备份，再启动 server 和 web。

```sh
(
  set -e
  project=x2-restore
  restore_env=/path/to/private-restore/.env
  dump_file=/path/to/private-backups/x2.XXXXXXXX/x2.dump
  test -s "$restore_env"
  test -s "$dump_file"

  if docker volume inspect "${project}_x2-db" >/dev/null 2>&1; then
    printf '%s\n' '目标卷已存在，请使用新的 Compose 项目名。' >&2
    exit 1
  fi

  unset POSTGRES_PASSWORD X2_SECRET_KEY X2_BIND COOKIE_SECURE
  restore_compose() {
    docker compose -p "$project" --env-file "$restore_env" "$@"
  }

  restore_compose up -d --wait db
  restore_compose exec -T db psql -X -v ON_ERROR_STOP=1 -U x2 -d x2 \
    -c 'CREATE EXTENSION IF NOT EXISTS timescaledb WITH SCHEMA public;' \
    -c 'CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA public;' \
    -c 'SELECT timescaledb_pre_restore();'
  restore_compose exec -T db pg_restore --exit-on-error -U x2 -d x2 < "$dump_file"
  restore_compose exec -T db psql -X -v ON_ERROR_STOP=1 -U x2 -d x2 \
    -c 'SELECT timescaledb_post_restore();'

  restore_compose up -d --build
)
```

任一步出错时，排查后用另一个新项目名重试，确保再次导入空卷。启动后，登录 console 读回恢复的数据，在「设置 › 模型供应商」测试连接。后续管理恢复后的实例时，每次都用相同的 `-p` 和 `--env-file`，并避免同名 shell 环境变量覆盖文件里的配置。

需要切回原实例时，先用恢复项目的参数停止其 server 和 web，再从原来的代码目录用原配置运行 `docker compose up -d`。恢复后新增的写入仍保存在恢复项目的卷中。

## 8. 回退

先看 [CHANGELOG](../../CHANGELOG.md)，确认旧版本包含 `deploy/docker/` 并判断旧版本能否使用当前数据库。

- **兼容当前库**。执行 `git checkout --detach <旧提交>`（把占位符换成记录的提交），再执行 `docker compose up -d --build`。
- **需要升级前的库**。在单独的检出目录准备旧提交，再从其 `deploy/docker/` 按[恢复](#7-恢复)使用升级前备份。原卷保留备份之后的写入。

按[日志与检查](#4-日志与检查)核对服务，并检查 console 登录和 MCP 连接。
