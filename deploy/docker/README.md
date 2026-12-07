# Docker Compose 部署

用 Docker Compose 在本机试用 X2，或在单台主机长期运行。默认只有本机能访问 console 和 MCP。对外服务时，由宿主上的 TLS 反向代理接收 HTTPS 请求。

## 1. 准备

准备 Docker Engine 28 或更新版本、Compose v2、OpenSSL、curl 和 OpenAI 兼容模型服务。

## 2. 启动

从仓库根目录执行。命令仅在缺少 `.env` 时生成数据库密码和主密钥。未登录的 `POST /v1/board/list` 返回 401 后创建用户，最多等待 120 秒。密码从标准输入读取，至少 12 个字符。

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

打开 `http://127.0.0.1:8080` 登录，按[模型配置](../README.md#模型配置)配置模型。默认 MCP 服务基址也是 `http://127.0.0.1:8080`。[接入 agent](../../README.md#接入-agent)

需要其他服务端选项时，按 [server 变量表](../../server/.env.example)加到 `compose.yaml` 的 `server.environment`。改动 `.env` 或 Compose 配置后，用 `docker compose up -d` 应用配置。`restart` 不会重读配置。后续命令在 `deploy/docker/` 下执行。

## 3. 对外提供服务

让宿主上已有的 TLS 反向代理把请求转发到 `X2_BIND`。保持 `X2_BIND` 为回环地址，避免容器端口直接暴露给局域网。

代理保留原始 Host（包括非默认端口），转发 `/v1` 和 `/mcp`，关闭响应缓冲，读超时设为至少 300 秒。

在 `.env` 中设 `COOKIE_SECURE=true`，执行 `docker compose up -d`。从 HTTPS 入口重新检查 console 登录和 MCP 连接。

## 4. 日志与检查

用 `docker compose ps` 确认三个服务都已运行，且 `db` 为 `healthy`。用 `docker compose logs server` 确认出现 `Server listening`。

## 5. 升级

先读 [CHANGELOG](../../CHANGELOG.md)，用 `git rev-parse HEAD` 记下当前提交。执行 `docker compose stop server web`，再完成[备份](#6-备份)。

备份通过检查后执行 `git pull --ff-only`，再执行 `docker compose up -d --build`。server 启动时执行迁移。按[日志与检查](#4-日志与检查)核对服务，并检查 console 登录和 MCP 连接。服务端升级后，按[客户端升级](../../clients/README.md#升级)更新各台机器的 hook。

## 6. 备份

将数据库备份和匹配的 `.env` 一起保管。把 `backup_root` 改成仓库外已有的私有目录。命令为每次备份创建独立目录，禁止覆盖已有文件。导出成功且 `pg_restore -l` 能列出内容后，才可使用该备份。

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

恢复需要空卷。确认备份已通过[检查](#6-备份)，且配套的 `.env` 可用，再执行 `docker compose down` 停止服务。

**若已有 `x2_x2-db` 卷，执行 `docker volume rm x2_x2-db`。删除后原卷的数据无法找回。**

在 `.env` 中填入与备份匹配的 `X2_SECRET_KEY`。`POSTGRES_PASSWORD` 可使用原值或重新生成的十六进制值，空卷初始化时会按当前值创建数据库角色。

将 `dump_file` 改为备份文件的绝对路径。先单独启动 `db`，让导入先于 server 迁移执行。任一步失败即停止。

```sh
(
  set -e
  dump_file=/path/to/private-backups/x2.XXXXXXXX/x2.dump
  test -s "$dump_file"

  docker compose up -d --wait db
  docker compose exec -T db psql -X -v ON_ERROR_STOP=1 -U x2 -d x2 \
    -c 'CREATE EXTENSION IF NOT EXISTS timescaledb WITH SCHEMA public;' \
    -c 'CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA public;' \
    -c 'SELECT timescaledb_pre_restore();'
  docker compose exec -T db pg_restore --exit-on-error -U x2 -d x2 < "$dump_file"
  docker compose exec -T db psql -X -v ON_ERROR_STOP=1 -U x2 -d x2 \
    -c 'SELECT timescaledb_post_restore();'

  docker compose up -d
)
```

登录 console，读回恢复的数据，在「设置 › 模型供应商」测试连接。

## 8. 回退

回退只适用于包含 `deploy/docker/` 的版本。先读 [CHANGELOG](../../CHANGELOG.md)，判断旧版本是否兼容当前库，再用 `git checkout --detach <旧提交>` 切回记录的提交。

- 兼容时执行 `docker compose up -d --build`。
- 不兼容时先执行 `docker compose build` 构建旧版本镜像，再按[恢复](#7-恢复)使用升级前的备份。备份之后的写入不会进入恢复库。

按[日志与检查](#4-日志与检查)核对服务，并检查 console 登录和 MCP 连接。
