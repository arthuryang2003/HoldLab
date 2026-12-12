# 德州扑克好友教学桌 · 技术架构

房主和朋友使用同一个 Windows 桌面程序（`HoldLab-Setup.exe` 安装版或 `HoldLab.exe` 便携版）。房主开桌时，程序在房主本机启动权威牌局服务，并默认通过内置 EasyTier（`--no-tun` 用户态模式）建立免配置跨网 P2P 通道；好友只需输入 6 位房间号即可跨网直连入座。

[项目说明与运行指南](./README.md) · [产品需求](./PROJECT.md) · [开发进度与交接](./PROGRESS.md)

## 九人桌与人数试算（v0.34.0）

共享协议 MAX_SEATS 为 9，座位索引为 0–8。客户端和服务端均为 AI 练习房保留一个真人座位。摊牌使用 describeRevealedHighCard 从已公开的最佳五张中提取底牌信息，评分和分池逻辑不变。

九人翻前新增 UTG+2。人数试算复用翻后 Worker，输入 simulatedPlayerCount 可选 2–9，输出 simulated 标记。试算沿用本手牌面、底池、位置和合法动作，仅调整抽象对手数量。客户端独立保存试算结果，局面改变或关闭面板后丢弃旧请求。翻前采用 100BB 近似频率，翻后多人模型共享对手先验范围，未逐座构建行动树或单独求解边池。

## 角色与名牌定位（v0.33.2）

场景将包含耳朵、鳍的头部网格投影到容器 CSS 像素坐标。getAnchors().seats 中的 nameX、nameY 对应头顶中心。亮牌时 CSS 将牌组锁定在名牌水平中心，按原始名牌纵坐标从上到下布局。clientLogic.revealShift 分别测算牌和名牌需要避开的纵向区间，取最小下移量，角色不参与避让。名牌基准宽度为对手 148、自身 174 CSS 像素，随舞台等比缩放。fitCamera 根据舞台宽高比在 37° 至 41° 之间平滑调整俯角。江景照片与水面反射共用采样映射，两侧平滑过渡至夜色，移除程序生成的楼群，八人桌两侧座位略向外展开。保留 headX、headY 供筹码与礼物定位。胜率作为名牌子元素参与尺寸计算，继续使用 allInEquities。

## 核心架构分层

| 模块 | 路径 | 职责 |
| --- | --- | --- |
| Electron 主进程 | `src/main/main.js`, `preload.js` | 窗口管理（含 `build/icon.ico` 图标、`contextIsolation: true`、`sandbox: true`、严格 CSP）、IPC 路由、`worker_threads` 翻后 GTO 后台求解、DeepSeek HTTPS 请求代理与 `safeStorage` 密钥加密、EasyTier 子进程生命周期管理与退出强制清理。 |
| 内置跨网 P2P 组网 | `src/main/easytierManager.js`, `vendor/easytier/easytier-core.exe` | 基于 EasyTier `v2.6.4`（`--no-tun --use-smoltcp --rpc-portal 0 --disable-upnp`），免管理员权限、免虚拟网卡驱动。房主通过 `-n 127.0.0.1/32->10.144.145.1/32` 映射本地牌局服务；客户端通过 `--port-forward` 映射到本地随机空闲端口并探活就绪后建立标准 WebSocket。启动前自动拉取社区在线低延迟可中转节点并与多运营商兜底节点池合并容灾；由房间号 SHA-256 派生隔离网络名与密钥。 |
| 房主牌局服务 | `src/server/roomServer.js`, `network.js`, `lanDiscovery.js` | Node.js + `ws` 权威房间服务器（默认端口 `37890`，占用自动顺延）与局域网 UDP 自动发现（`37899`）。维护 `clientUid` 与 `departedPlayers` 跨迁移账本（离桌/房主转移后重进恢复原形象、筹码与买入记录）、房主随机转移（`HOST_HANDOFF` / `HOST_MIGRATED`）、观战选座（`chooseSeat` / `take_seat`）、房主局间动态增删 AI、暂停/恢复（`set_paused`）、动态调整行动时限（`set_turn_time_limit`）、全下逐街发牌定时器与房主策略辅助总开关（`allowCoach`）。 |
| 德州规则与 AI 引擎 | `src/engine/game.js`, `deck.js`, `evaluator.js`, `equity.js`, `ai.js` | 纯 JS 确定性实现 2–9 人桌盲注（强制 `SB = BB / 2`）、发牌顺序、合法动作范围、全下逐街跑马与实时胜率计算（`equity.js`）、主/边池与平分底池结算、累计买入与净盈亏账本（单次重买上限等于 `startingStack`）、结构化行动记录 `handActions` 及分场景对手统计。 |
| 内置在线更新 | `src/main/updateService.js` | 检查 GitHub Releases（`/releases/latest` 兜底 `/releases` 预发布并区分私有仓库 404），内置多镜像容灾下载，安装版自动拉起 `HoldLab-Setup.exe`，便携版生成临时更新脚本原地替换 `HoldLab.exe` 并重启。 |
| 策略教学与求解引擎 | `src/engine/coach.js`, `handOdds.js`, `gtoPreflopData.js`, `gtoPostflopSolver.js`, `gtoWorker.js`, `localBookStrategy.js` | 整合五大模块：① 底池赔率；② 2–9 人桌 169 起手牌翻前 GTO 数据库 + 2–9 人翻后纯 JS Discounted CFR+ 异步求解器；③ 本土实战规则引擎（含对手样本门槛校验）；④ 可选 DeepSeek AI 教练（`src/main/deepseekService.js`）；⑤ 全牌型降序成牌概率（要求底牌参与非公共牌纯对子，已成牌时汇总「到河牌变大」概率）与去重听牌补牌。 |
| 3D 桌面客户端 | `src/client/index.html`, `styles.css`, `app.js`, `scene3d.js` | 大厅采用三栏等高布局（AI 实战练习桌 / 好友联机开桌 / 加入好友牌桌）；牌桌由本地 Three.js 渲染全席位 3D 椅子（空椅投影精准锚定 `+` / `+ 入座` 按钮）、3D 动物角色、3D 荷官、陆家嘴俯视夜景与 GLSL 江面实时倒影；策略面板默认 5 卡折叠，右侧决策统一胶囊样式。 |
| 共享协议契约 | `src/shared/protocol.js` | 统一定义 `CLIENT_MSG` / `SERVER_MSG` / `ERROR_CODES`、`normalizeBlinds`、`normalizeTurnTimeLimit`、`generateClientUid`、`parseRoomCodeTarget`、`formatRoomShareCode`、`computeBetPreview`、`computeQuickBetTargets` 与 `computePotOdds`。 |

## 打包与分发设计

- `package.json` 配置 `electron-builder --win nsis portable`：
  - `build/icon.ico`（含 16–128px 32 位 BGRA DIB + 256px PNG 六档分辨率，由 `scripts/generate-icon.js` 无依赖生成）同时注入 `HoldLab.exe`、`HoldLab-Setup.exe` 与运行窗口。
  - `asarUnpack` 解压 `src/engine/**/*` 与 `src/shared/**/*`，保证 `worker_threads` 翻后 GTO 求解器在打包后正常运行。
  - `extraResources` 随包内置 `easytier-core.exe` 与其静态依赖 `Packet.dll`（不携带内核驱动 `wintun.dll` / `WinDivert64.sys`），保证全新 Windows 电脑零驱动、免管理员权限一键运行。
