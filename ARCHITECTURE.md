# 德州扑克好友教学桌 · 技术架构

房主和朋友使用同一个 Windows 桌面程序（`HoldLab-Setup.exe` 安装版或 `HoldLab.exe` 便携版）。房主开桌时，程序在房主本机启动权威牌局服务，并默认通过内置 EasyTier（`--no-tun` 用户态模式）建立免配置跨网 P2P 通道；好友只需输入 6 位房间号即可跨网直连入座。

[项目说明与运行指南](./README.md) · [产品需求](./PROJECT.md) · [开发进度与交接](./PROGRESS.md)

## v0.38.7 · 收池显示

- refreshPotChips 和筹码归集动画共用 BET_CHIP_SCALE，筹码直径、厚度和堆叠间距使用同一比例。底池金额、筹码数量、座位映射和相机投影保持原逻辑。

## v0.38.6 · 服务端自动发牌

- 房间按 handId 维护结算计时器，结算结束时重新确认阶段、人数、暂停、迁移、重入和比赛状态，再发下一手。START_HAND 仅用于首手开局，SNG_RESTART 保留重新报名行为。
- 房主经 SET_SETTLEMENT_TIMES 提交 foldMs 和 showdownMs，协议统一约束 1000–30000 毫秒、500 毫秒步进。settlementTimes 随视图和迁移快照同步。当前手已确定的期限不变。
- 客户端基于 nextHandRemainingMs 与本机单调时钟显示倒计时，无需客户端触发发牌。暂停时冻结剩余时间，恢复后继续。

## v0.38.5 · 受击方向与动作衔接

- WALK_STATE.players 的 hitYaw 为从攻击者指向受击者的世界方向，hitDuration 为本次动画总毫秒数，hit 为剩余时间。hitId 每次命中递增，用于区分新命中和同一动画的同步帧。姿态按房间旋转及角色局部坐标投影，不改相机朝向。
- 受击飞行期间仍允许转向和动作，水平击退不被移动输入抵消。新命中覆盖旧水平速度，垂直高度限制为 3.1。保留旧 hp 和 stun 字段兼容旧客户端，stun 恒为零。按 50ms 步长将动作衔接间隔缩至拳 100ms、棒 250ms。

## v0.38.4 · 动作声音事件

- WalkRoom 在发生动作的 WALK_STATE 帧附带一次性 swings 数组，每项记录 clientUid、bat 和 hit。普通同步和重连快照不重放，客户端无需从剩余动画时长猜测是否命中。
- Web Audio 复用游戏音量总线与噪声缓冲，挥拳与挥棒命中声分别延迟 72ms、242ms 调度。听者为本地漫游角色或桌面中心，按距离衰减，多人同时动作优先本地并限制并发。

## v0.38.3 · 首手确认与渲染参数

- RoomServer 仅对显式 autoStart 的常规桌尝试自动首手。walkEnabled 只控制漫游，好友房经 START_HAND 开局。练习赛继续走已有的一次性开赛请求。
- 本地 graphics.resolution 使用 auto 或目标像素高度，graphics.quality 取 low、medium 或 high。旧版 pixelRatio 1、1.5、2 按顺序迁移为三档画质。渲染缓冲区按容器比例计算，受显卡能力和 1200 万像素限制。投影和 HUD 仍用布局像素。场景经 getResolution 和 holdlab-resolution-change 报告实际尺寸。

## v0.38.2 · 漫游输入、镜头与体力

- 鼠标转向基准每单位 0.00175 弧度。过滤锁定时的异常位移和离群输入，每渲染帧累计净转角最多 22.5°。相机沿角色后向射线限制跟随距离，漫游时保留房间墙体。
- WalkRoom 以 50ms 步长计算体力，WALK_STATE.players 新增 stamina、running 和 sprintExhausted。用实际位移判定冲刺，过滤浮点漂移。界面仅显示体力，原有受击和短时眩晕逻辑保留。风线由客户端按实际位移和 running 状态生成。

## v0.38.1 · 练习赛和场景方向

- AI 与好友房共用 bindTournamentForm 和既有 mode、sng 协议，独立维护表单数据。AI 入口固定 walkEnabled=false。练习赛房主在首次等待状态清除启动意图并发送一次 START_HAND，好友赛仍由房主手动开赛。
- 游戏设置沿用牌桌控件原有节点和事件绑定，漫游帮助按房间能力显示。3D 地毯独立于随座次转动的房间，桌面和地毯共用固定方向。

## v0.38.0 · 房间模式和入座投影

- 房主显式指定 walkEnabled 后，房间通过 walkModeLocked 保持模式，加入者能力不改写房间选择，迁移时保留。未显式指定沿用兼容路径。漫游房添加 AI 和重连后重新检查首手条件。
- 服务端座位号、行动和各座位可见的牌保持不变。客户端在固定相机下按本地座位映射桌边位置，3D 版同步映射荷官、牌盒、筹码和房间方向，经典版保留固定荷官。例，玩家已投 20 加注到 80 仍提交目标 80，只补 60，双方底池一致，各端只看自己的未公开底牌。
- walkLockNeedsClick 记录主动释放，右键松开和房间状态刷新不重新捕获。gameSettings 管理本地偏好，Electron 主进程处理窗口全屏，WebGL 请求 high-performance 并报告实际渲染器，显卡选择仍由系统和驱动决定。

## v0.37.2 · 输入与场景坐标

客户端用 Pointer Lock 接收鼠标相对位移，以本地 yaw 的前向和右向合成归一化移动向量。右键按住、失焦、弹窗及入座时解除锁定。WALK_INPUT 和各座的可见信息不变。

房间地面止于墙体边界，外立面在漫游时可见。镜头靠近墙体时提前隐藏对应内饰。底池使用 DEALER_POT_POS 固定世界坐标，公共牌按座位投影调整，筹码动画将底池和座位转换到公共牌局部坐标绕行。桌布只在座位朝向改变时重绘文字，荷官侧的框保持固定。

## v0.37.1 · 世界坐标与第三人称相机

WALK_INPUT 增加可选 yaw，弧度制，前向为 (sin(yaw), cos(yaw))，初始 π 指向窗户。转向和前后移动可独立进行，客户端按帧更新本地朝向，约每秒 20 次同步。房主广播朝向，携带 yaw 的命中检测限定在前方 120°，未携带时兼容旧输入。

镜头在角色背后 4.6、高于脚底 2.55，近墙时仅切去镜头和人物之间的遮挡。入座相机根据实际座位坐标朝向桌心，人物、椅子和荷官使用服务端世界方位。公共牌、底池和相应筹码运动在客户端按观察角度排布。

## v0.37.0 · 房间同步与视角

WalkRoom 按 50 ms 步进。WALK_INPUT 的 sprint 表示持续冲刺，pickup 为一次 F 操作，由房主根据持有状态决定拿起或放下。WALK_STATE 面向走动者和坐席广播，players[].bat 表示是否持棒，bats 仅包含未持有的四根棒中的可见实体，id 为 0–3，rack 表示在架，y 为离地高度。seatHits 的 seatIndex 为座位编号，-1 表示荷官，hit 是剩余毫秒。该消息不包含任何私牌。

入座后客户端将座位角度统一偏移 π/2 减自己的原座位角，荷官及发牌起点同步移动，固定牌桌和相机。漫游恢复服务端世界坐标。3D 桌面只使用公开亮牌，个人面板读取服务端按座位下发的底牌。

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
