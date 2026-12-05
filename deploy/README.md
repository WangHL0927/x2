# 部署

你可以在一台 Linux 主机上部署 X2：用 systemd 运行 X2 server，用 nginx 对外提供服务。数据库使用托管 PostgreSQL，通过内网连接，见 [存储设计](../docs/decisions/01-storage-and-memory-model.md)。nginx 提供 console 的静态文件，并将 `/v1` 和 `/mcp` 反向代理到 server。

本目录的文件：

- [x2.service](x2.service)：systemd 单元，以 `x2` 用户运行 `/opt/x2/server`。
- [x2.env.example](x2.env.example)：环境变量模板，实际文件放在 `/etc/x2/x2.env`。
- [ensure-secret-key.sh](ensure-secret-key.sh)：安装和升级时在配置文件中补齐模型供应商主密钥。
- [x2.nginx.conf](x2.nginx.conf)：nginx 站点模板，负责 HTTPS 和代理。

## 准备

部署前，准备好主机、数据库、域名和模型服务。

- 主机：Node 26、nginx（模板的 `http2 on` 需要 1.25.1 或更新版本）、certbot、OpenSSL、flock、git（通过 Git 安装时需要）。
- Node 26 按 [Node.js 官方下载说明](https://nodejs.org/en/download)安装；发行版自带的版本通常较旧，安装后用 `node -v` 确认。
- 数据库：单独建库和账号，只给这个库的权限，白名单只放主机的内网地址。
- 域名指向主机，证书用 certbot 申请。
- 准备 OpenAI 兼容模型服务的接口地址和密钥。启动后，在 console 的「设置 › 模型供应商」添加供应商并设置向量模型。向量模型须接受 `dimensions: 1024` 并返回 1024 维向量。X2 内置的审核员、整理员和对话助手依赖工具调用，对话依赖流式输出。对话助手在界面中叫「哈基基」。在各自 Agent 详情页设置它们使用的模型。缺少审核或向量配置时，需要模型的草稿会留在待审并退避重试，错误分别为 `ai_not_configured` 或 `embedding_not_configured`。

## 安装

在主机上以可执行 `sudo` 的身份运行下面的命令，从任意目录开始。命令会创建用户、获取代码、安装依赖并准备配置文件。

```sh
# 主机上
sudo useradd --system --home /opt/x2 --shell /usr/sbin/nologin x2
sudo git clone https://github.com/WangHL0927/x2.git /opt/x2 && sudo chown -R x2:x2 /opt/x2
sudo -u x2 git -C /opt/x2 rev-parse HEAD | sudo tee /opt/x2/REVISION > /dev/null
cd /opt/x2/server && sudo -u x2 npm ci --omit=dev   # 含原生模块 @node-rs/jieba，必须在目标平台安装

sudo install -d -m 0750 -o root -g x2 /etc/x2
sudo test -e /etc/x2/x2.env || sudo install -m 0640 -o root -g x2 ../deploy/x2.env.example /etc/x2/x2.env
sudo sh ../deploy/ensure-secret-key.sh   # 然后填入数据库等实际配置
```

配置文件缺少 `X2_SECRET_KEY` 时，部署脚本会自动生成 32 字节随机数，按 base64 写入。脚本不会覆盖已有配置。请把主密钥和数据库备份一起妥善保管。恢复供应商密钥时需要当时使用的主密钥。

构建 console 有两种方式。你可以在服务器的仓库根目录运行 `cd console && npm ci && npm run build`；也可以在开发机的仓库根目录运行下面的命令，构建后同步到主机的 `/opt/x2/console/dist`。同步时使用对 `/opt/x2` 有写权限的身份（如 root）：

```sh
cd console && npm ci && npm run build
rsync -a --delete dist/ <host>:/opt/x2/console/dist/
```

## 初始化

初始化会迁移数据库、创建用户，并为 agent 创建账号和 key。数据库需要 PostgreSQL 18，以及安装在 `public` 的 TimescaleDB 2.24.0 和 pgvector。部署兼容 TimescaleDB 的 Apache 许可模式，可用 `show timescaledb.license` 检查。日汇总和保留期清理由 X2 服务执行。

环境文件为 `root:x2`、`0640`。在服务器上以可执行 `sudo` 的身份运行下面的命令，从任意目录开始。命令以 `x2` 身份加载环境文件。命令行加载时使用 root 或 `x2` 身份，不要以普通用户直接加载或打印内容。

```sh
cd /opt/x2/server
sudo -u x2 sh -c 'set -a; . /etc/x2/x2.env; set +a; npm run migrate'
sudo -u x2 sh -c 'set -a; . /etc/x2/x2.env; set +a; npm run user:create -- --name <username>' # 从标准输入读密码，至少 12 位；第一个用户同时成为整理用户
sudo -u x2 sh -c 'set -a; . /etc/x2/x2.env; set +a; npm run agent:create -- --name claude-code --manager <username> --grant user:<username>:write --default-space user:<username>'
sudo -u x2 sh -c 'set -a; . /etc/x2/x2.env; set +a; npm run key:create -- --agent claude-code --name <key-name>' # 只输出一次 key，直接交给客户端配置
```

## 启动

启动服务前，确认 systemd 单元使用的 `/usr/bin/node` 是 Node 26，否则修改单元里的路径。

首次申请证书时，在服务器上以有权限写入配置的身份，将下面的最小 HTTP 站点保存为 `/etc/nginx/conf.d/x2.conf`。把 `x2.example.com` 替换为你的域名：

```nginx
server {
  listen 80;
  server_name x2.example.com;
  location /.well-known/acme-challenge/ { root /var/www/certbot; }
}
```

在服务器上以可执行 `sudo` 的身份从任意目录运行以下命令，启动服务并配置 nginx 和证书：

```sh
sudo install -m 0644 /opt/x2/deploy/x2.service /etc/systemd/system/x2.service
sudo systemctl daemon-reload && sudo systemctl enable --now x2
# 首次申请证书：启用上面的 HTTP 站点
sudo install -d /var/www/certbot
sudo nginx -t && sudo systemctl reload nginx
sudo certbot certonly --webroot -w /var/www/certbot -d <domain>
# 取得证书后，先在完整模板中替换域名和证书路径，再安装
sudo install -m 0644 /opt/x2/deploy/x2.nginx.conf /etc/nginx/conf.d/x2.conf
sudo nginx -t && sudo systemctl reload nginx
```

## 检查

启动后，检查服务、console 和客户端连接。

- `systemctl status x2` 为 active，`journalctl -u x2` 中有 `Server listening`。
- 浏览器打开 `https://<domain>/`，能用账号登录 console，并在页头通知中心查看需要处理的通知。
- 先完成模型配置；按[客户端接入步骤](../clients/AGENT_SETUP.md)配置并检查连接，也可用 [README 接入 agent](../README.md#接入-agent) 里的那句话让 agent 自己接入。然后按 [README 的验证步骤](../README.md#验证)检查草稿提交。

## 升级

顺序是先停服、再备份、再同步代码，备份点对应升级前的代码和库结构。

在开发机的仓库根目录，以有权读写仓库和导出目录的身份运行下面的命令。先确认 `main` 工作树干净，再构建 console 并导出当前提交。导出目录权限须为 755，否则 rsync 会把 700 带到服务器目录，导致 nginx 返回 403/500。

```sh
git switch main
git status --short                         # 确认没有改动
cd console && npm ci && npm run build && cd ..
install -d -m 0755 <export-dir>
git archive HEAD | tar -x -C <export-dir>
cp -R console/dist <export-dir>/console/dist
git rev-parse HEAD > <export-dir>/REVISION
```

在服务器上以可执行 `sudo` 的身份从任意目录停服，并做逻辑备份（见下文「备份与恢复」）。同时保存匹配的 `X2_SECRET_KEY`，记下 `/opt/x2/REVISION` 里的升级前版本：

```sh
sudo systemctl stop x2
# 备份数据库
```

从开发机的任意目录运行以下命令，同步导出目录。使用对服务器 `/opt/x2` 有写权限的身份（如 root）：

```sh
rsync -a --delete --exclude '/server/node_modules/' --exclude '/console/node_modules/' <export-dir>/ <host>:/opt/x2/
```

macOS 的 rsync 不支持 `--chown`。同步后，在服务器上以可执行 `sudo` 的身份执行 `sudo chown -R x2:x2 /opt/x2`。再以同一身份从任意目录运行以下命令。依赖有变化时才安装依赖，完成迁移后启动：

```sh
cd /opt/x2/server
sudo -u x2 npm ci --omit=dev              # 仅依赖有变化时执行
sudo sh ../deploy/ensure-secret-key.sh
sudo -u x2 sh -c 'set -a; . /etc/x2/x2.env; set +a; npm run migrate'
sudo systemctl start x2
```

检查 `/opt/x2/REVISION`、服务状态和日志无 error，确认首页返回 200、MCP `query` 可用。

## 备份与恢复

备份数据库和主密钥，需要时用匹配的备份恢复。

- X2 的数据都在数据库里，备份数据库就够了。使用托管数据库的自动备份，确认保留天数，并开启时间点恢复。
- 升级或迁移时停服后额外做一次逻辑备份：以 root 或 `x2` 身份加载环境文件，执行 `pg_dump -Fc "$DATABASE_URL" > x2-<date>.dump`，存放在私有位置。一并备份 `log_access`、`log_audit`、`log_job`、`metric_biz` 和 `metric_page`。`pg_dump` 对扩展自带目录表的“循环外键”警告属正常现象。
- 将 `X2_SECRET_KEY` 与数据库备份一起保存。丢失主密钥后，供应商密钥需要重新填写。
- 恢复到新库时，先停止 X2 并恢复匹配的 `X2_SECRET_KEY`。将 `TARGET_DATABASE_URL` 设置为新库连接地址。用 `psql "$TARGET_DATABASE_URL" -c 'CREATE EXTENSION IF NOT EXISTS timescaledb WITH SCHEMA public;'` 和 `psql "$TARGET_DATABASE_URL" -c 'CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA public;'` 安装同版本的 TimescaleDB 和 pgvector。执行 `psql "$TARGET_DATABASE_URL" -c 'SELECT timescaledb_pre_restore();'`，再用 `pg_restore -d "$TARGET_DATABASE_URL" x2-<date>.dump` 恢复。完成后执行 `psql "$TARGET_DATABASE_URL" -c 'SELECT timescaledb_post_restore();'`。验证恢复的数据后启动 X2 并做检查。也可使用托管数据库的时间点恢复。
