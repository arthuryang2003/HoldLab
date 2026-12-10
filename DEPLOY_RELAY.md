# HoldLab 公网中继部署

跨网络联机时，房主和好友都连接同一个公网中继地址。只需部署一个中继实例，开桌和打牌期间保持中继和房主的 HoldLab 运行。中继重启后，只要房主的 HoldLab 仍在运行，房间会自动重新注册，好友可点击「重新连接」回到牌桌。

## 本机启动与检查

在含有 `package.json` 和 `package-lock.json` 的项目根目录运行以下命令。

```powershell
npm ci --omit=dev
npm run relay
```

如果 PowerShell 提示禁止运行 `npm.ps1`，把两条命令中的 `npm` 换成 `npm.cmd`。

中继默认监听 `37900`。要换端口，先设置环境变量 `PORT`，例如 PowerShell 中运行 `$env:PORT = '38000'`，再启动中继。另开窗口访问 `http://127.0.0.1:37900/health`，新启动且没有牌桌时会返回 HTTP 200 和 `{"ok":true,"rooms":0}`。同一台电脑上的客户端可填 `ws://127.0.0.1:37900`。

## 公网部署

任选一个方案。部署完成后，先从另一网络打开 `https://你的域名/health`，确认返回 HTTP 200，再把 `wss://你的域名` 填进 HoldLab。保持单实例运行，关闭会中断牌局的自动休眠，避免打牌期间重新部署。

### Render

从包含中继代码的 Git 分支创建 **Web Service**。Build Command 填 `npm ci --omit=dev`，Start Command 填 `npm run relay`，Health Check Path 填 `/health`。服务会读取 Render 提供的 `PORT`。中继地址形如 `wss://你的服务.onrender.com`。[Render Web Service](https://render.com/docs/web-services) · [WebSocket 支持](https://render.com/docs/websocket)

### Railway

从包含中继代码的 Git 分支创建服务，在设置中将 Start Command 覆盖为 `npm run relay`，Healthcheck Path 填 `/health`。在 **Networking → Public Networking** 中点击 **Generate Domain**。服务会读取 Railway 提供的 `PORT`。使用分配的公网域名，地址形如 `wss://你的服务.up.railway.app`。[启动命令](https://docs.railway.com/deployments/start-command) · [公网域名](https://docs.railway.com/networking/public-networking)

### Fly.io

在部署用的项目副本根目录放入以下 `Dockerfile`。

```dockerfile
FROM node:24-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY src/relay/ src/relay/
COPY src/shared/ src/shared/
ENV PORT=37900
EXPOSE 37900
CMD ["npm", "run", "relay"]
```

运行 `fly launch --no-deploy`，在生成的 `fly.toml` 的 `[http_service]` 中将 `internal_port` 设为 `37900`，将 `force_https` 设为 `true`，并将 `auto_stop_machines` 设为 `"off"`。运行 `fly deploy --ha=false`，确认应用只有一台 Machine。中继地址形如 `wss://你的应用.fly.dev`。[Fly.io 应用配置](https://docs.fly.io/reference/configuration)

### 自己的 VPS

在服务器上安装 Node.js 和 Caddy，把项目放到服务器上，执行 `npm ci --omit=dev`。用 `systemd` 将 `npm run relay` 配置为服务的启动命令，将工作目录设为项目根目录，启用开机启动和失败自动重启。把域名解析到服务器公网 IP，防火墙对公网开放 TCP 80 和 443，`37900` 留给本机代理。把以下内容写入 Caddyfile，换成你的域名后重新加载 Caddy。

```caddyfile
relay.example.com {
    reverse_proxy 127.0.0.1:37900
}
```

中继地址形如 `wss://relay.example.com`。[Caddy 自动 HTTPS](https://caddyserver.com/docs/automatic-https) · [Caddy 反向代理](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy)

## 房主和好友怎么填

1. 房主在创建房间时填写可选的中继地址，例如 `wss://relay.example.com`，开桌后把这个地址和房间码 `AB12CD` 发给好友。
2. 好友在加入房间时填写同一个中继地址、房间码 `AB12CD` 和自己的玩家 ID，例如 `Alice`。
3. 好友断线后，用同一个中继地址、同一个房间码和原来的玩家 ID `Alice` 重新加入，回到原座位。

同一局域网内开桌时，房主可以留空中继地址，好友仍可使用原有的邀请地址，例如 `192.168.1.5:37890/AB12CD`。
