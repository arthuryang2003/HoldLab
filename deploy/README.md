# HoldLab Ubuntu 云房间部署

## 准备

- 一台支持 Docker Engine 和 Docker Compose v2 的 Ubuntu 云主机。准备 `openssl`、`tar` 与 `curl`；Docker 请按[官方安装说明](https://docs.docker.com/engine/install/ubuntu/)安装。以下命令需使用有权限运行 Docker 的账户。
- 一个域名，例如 `game.example.com`。将 A 记录指向主机公网 IPv4；仅当 IPv6 可用时添加 AAAA 记录。使用 DNS 解析直连，不启用 CDN 或其他 TLS 代理。使用中国大陆云主机前，请先按云厂商和当地要求确认域名备案及公网接入条件。
- 在云安全组、主机防火墙和 NAT（如有）放行 **公网 TCP 443**，且主机上没有别的服务占用该端口。Caddy 通过此端口完成 TLS-ALPN-01 验证和续期；不开放 TCP 80 或 8787。主机还需能对外访问 DNS、镜像仓库、npm 和证书签发服务。

## 首次安装

把服务端归档上传到 Ubuntu，以下命令中的 `版本` 替换为归档对应的数字版本，`game.example.com` 替换为自己的域名：

```sh
mkdir -p "$HOME/holdlab"
tar -xzf "$HOME/HoldLab-Server-v版本.tar.gz" -C "$HOME/holdlab" --strip-components=1
cd "$HOME/holdlab"
sh ./configure.sh game.example.com
docker compose up -d --build
docker compose ps
curl -fsS https://game.example.com/healthz
```

`configure.sh` 只需要域名，自动生成 32 字节随机访问口令（64 位十六进制字符），保存在权限为 `0600` 的 `.env`。重复执行不会覆盖已有配置。证书申请可能需要片刻；如健康检查不通过，查看 `docker compose logs --tail=100 caddy holdlab`，先核实 DNS、TCP 443、代理状态与备案要求。不要把 `.env` 上传到仓库、发到群聊或附在日志中。Docker 管理员可以读取容器的环境变量，请限制主机和 Docker 的访问权限。

## 邀请好友

0.60.4 Windows 客户端默认 `wss://43.142.18.248/`。腾讯云现有反向代理必须提供受信任且 SAN 包含该 IP 的有效证书；下面的域名模板不能直接为这个 IP 配证。保留已有 TLS 入口，不要同时启动另一个占用 443 的代理。若改用域名，需同步修改客户端默认地址并重新打包。

服务端需升级至同版本，在 `.env` 中单独加一行 `HOLDLAB_ROOM_CODE_ONLY=1`，使用新版 Compose 重建 holdlab 服务（直接运行 Node 时设置同名环境变量）。未显式启用时仍按旧版强制校验整服口令，新客户端无法接入。启用后，所有能连接服务的人均可开房，知道六位房号即可加入；不要公开房号。重连身份仍由个人令牌验证。旧口令可保留用于回退，不能放进客户端。

Caddy 终止 TLS，仅把流量转发到 Docker 网络内部的 Node 22 服务，牌局规则和逐座位投影仍由服务端执行。比如本轮已投 20、加注到 80 时只再扣 60；正常对局中各端只收到自己有权看的底牌。短时断线可借原凭据重连仍在运行的房间。

## 本地手动存档与云端恢复（0.60.9）

存档文件只保存在房主电脑，服务端只持久保管独立的 `HOLDLAB_SAVE_KEY`（32 字节随机值，64 位十六进制）。首次配置脚本会自动生成。升级旧部署时，在复制原 `.env` 后、启动新容器前，在新版目录中执行一次：

```sh
umask 077
if ! grep -q '^HOLDLAB_SAVE_KEY=' .env; then
  key=$(openssl rand -hex 32) && printf '\nHOLDLAB_SAVE_KEY=%s\n' "$key" >> .env
  unset key
fi
```

请单独安全备份密钥，不要在更新时重新生成；丢失密钥将无法恢复此前的云房密封存档。未配置密钥时不允许保存或上传恢复，但普通开房仍可用。保留现有 TLS 入口，除 WebSocket 根路径外还要将 HTTPS POST `/save`、`/restore` 转发给同一服务，支持 25 MiB 请求体，禁用请求体日志、磁盘缓冲和响应缓存。不要把 8787 直接暴露到公网。使用自有反向代理时勿覆盖原证书配置。恢复时只在内存创建房间，原号占用则分配新号。

## 更新、停止与恢复

**房间只保存在内存。** 更新、停止、容器崩溃或主机重启后，未手动保存的房间及对局无法恢复；请先通知朋友，等本场结束。两个容器配置为随 Docker 服务及异常退出自动重启（手动停止的容器不会自动启动）。

把新版解压到新目录，复制当前部署的 `.env` 后重建。这样旧版源码不会混入新镜像，也不需要重新生成口令。此处假设当前部署目录是 `$HOME/holdlab`；以后更新以实际正在使用的目录为准。

```sh
mkdir "$HOME/holdlab-v新版本"
tar -xzf "$HOME/HoldLab-Server-v新版本.tar.gz" -C "$HOME/holdlab-v新版本" --strip-components=1
install -m 600 "$HOME/holdlab/.env" "$HOME/holdlab-v新版本/.env"
cd "$HOME/holdlab-v新版本"
docker compose up -d --build
docker compose ps
curl -fsS https://game.example.com/healthz
```

发布包不包含 `.env`。新旧目录使用同名 Compose 项目，共用证书卷，不会额外启动第二套服务。需要回滚时，在旧目录使用当前有效的 `.env`，运行 `docker compose up -d --build`；不能恢复已丢失的房间。手动停止用 `docker compose stop`，恢复用 `docker compose up -d`；不要用 `docker compose down -v`，否则会删除证书卷。若访问口令泄露，替换 `.env` 中的口令（用 `openssl rand -hex 32` 重新生成），运行 `docker compose up -d --force-recreate holdlab`，再私下通知好友改用新口令；此操作同样会中断牌局。
