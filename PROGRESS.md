# 德州扑克好友教学桌 · 开发进度

更新于 2026-12-10。产品需求和牌例见 [PROJECT.md](PROJECT.md)，技术方案和待定选择见 [ARCHITECTURE.md](ARCHITECTURE.md)。

## 当前进度

已完成 **v0.17（策略推荐全面升级：全牌型成牌概率 + 169牌翻前/CFR+翻后实时 GTO + 《读懂本土牌桌》实战引擎 + DeepSeek AI 教练 + 折叠卡片 UI）**，并重新构建便携版 Windows EXE（`dist/HoldLab.exe`，`112,451,193` 字节；`npm test` 82/82、`--smoke-test` `SMOKE_OK`、打包 EXE 冒烟退出码 0；真实 DeepSeek API 联测待人工填入 Key 后验收）：

- **v0.17**：
  - **全牌型成牌概率 (`src/engine/handOdds.js`, `scripts/generate-preflop-odds.js`, `src/engine/preflopOddsTable.json`)**：去掉“精确”与“底牌参与”限制，按「至少使用 1 张底牌参与最佳 5 张成牌」口径计算皇家同花顺到一对共 9 项概率，按牌力从高到低排列并自动隐藏 0% 牌型；支持翻前 169 牌查表、翻牌/转牌实时枚举与顺花双听去重补牌。
  - **GTO 双层引擎 (`src/engine/gtoPreflopData.js`, `src/engine/gtoPostflopSolver.js`, `src/engine/gtoWorker.js`)**：翻前支持 2–8 人桌 169 起手牌精细混合频率（0ms 查表）；翻后单挑通过 Electron 主进程 `worker_threads`（`asarUnpack` 解压）后台运行纯 JS Discounted CFR+ 求解器，多人池自动提示降级。
  - **《读懂本土牌桌》实战策略引擎 (`src/engine/localBookStrategy.js`, `src/engine/game.js`)**：`PokerEngine` 新增每手结构化 `handActions` 与分节点统计（面对 3-Bet/C-Bet/转牌二枪）；覆盖翻前 `PF-01~09`、翻后 `FL-01~06`、`TU-01~04`、`RI-01~03` 与 7 类对手画像及样本门槛检验。
  - **DeepSeek AI 综合教练 (`src/main/deepseekService.js`, `src/main/main.js`, `src/main/preload.js`)**：可选开启，支持 `safeStorage` 本地加密存储 API Key、**极速** (`deepseek-chat`) 与 **深度推理** (`deepseek-reasoner`) 双模式及自定义 Base URL/模型名，所有请求经主进程发出（保持前端严格 CSP）。
  - **策略推荐折叠卡片 UI (`src/client/index.html`, `src/client/styles.css`, `src/client/app.js`，由本机 Codex `gpt-6.2-sol / medium` 完成)**：修复 `freqPct` 恒为 `0%` 与重复动作行 Bug，放大字号，改造成同屏 4 张折叠卡片（GTO 基准 / 本土实战 / DeepSeek AI / 成牌概率与底池赔率），新增 AI 设置弹窗与自动/手动分析防串台机制。

上一版（v0.16）：
已完成 **v0.16（写实级 3D 模拟俯视外滩陆家嘴夜景 + 实时 GLSL 倒影江面与 3D 游船）** 升级，并重新构建便携版 Windows EXE（`dist/HoldLab.exe`，`112,425,753` 字节；`npm test` 57/57、`--smoke-test` `SMOKE_OK`、打包 EXE 冒烟退出码 0；人工验收待做）：

- **v0.16**：保留 v0.15 精细动物形象、座椅与荷官建模，将窗外背景升级为高写实俯视夜景照片贴合弧形 3D 穹顶（`src/client/assets/bund-elevated-3d.jpg` + 动态窗灯微闪、塔顶航空信标、飘动夜雾、玻璃微反光与多层视差），并配合真实 3D 水平黄浦江 GLSL 实时倒影水面（对天际线做物理反射采样、多频水波与岸线融合）及多航道 3D 夜游船与尾迹（由本机 Codex `gpt-6.2-sol / medium` 完成 `src/client/scene3d.js`）。

上一版（v0.15）：
- **v0.15**：窗外背景由平面贴图改为略俯视的程序化 3D 城市（东方明珠、会议中心双穹顶、金茂、环球金融中心、螺旋上海中心、花旗媒体幕墙塔，黄浦江霓虹倒影、游船与尾迹、窗灯闪烁、塔顶信标、云雾与飞机灯）；6 个动物形象、座椅与 3 位荷官重新精细建模并加入待机/弃牌/获胜/发牌动画与柔光。均仅改动 `src/client/scene3d.js`（由本机 Codex `gpt-6.2-sol / medium` 完成）。

上一版（v0.14）：

- **v0.14 核心升级**：
  - **加注面板精简与放大（`src/client/index.html`、`src/client/styles.css`、`src/client/app.js`）**：移除冗余的「最低加注到 XX · 全下 XXXX」「本轮投入总额」标签以及合法输入时的「再投入 XX」提示（仅在输入无效时显示错误）；加宽 `.raise-popover` 至 `320px`，放大快捷下注按钮（最小高度 `44px`、字号 `15px`）并将竖直筹码罐拉伸至 `260px` 高，保留二次点击确认、全下火焰与盲注倍数步进。
  - **弧形全景陆家嘴夜景背景（`src/client/scene3d.js`、`src/client/assets/bund-skyline.jpg`）**：用本地生成的外滩视角陆家嘴夜景全景贴图替换原有积木式程序楼群，配合深夜兜底材质、玻璃微反光、暖金窗框与黄浦江动态光影/微光粒子营造室内贵宾厅窗景。
  - **精细 3D 荷官建模（`src/client/scene3d.js`）**：全面重塑三位荷官（苍音 `miku`、樱咲 `sakura`、白雪 `yuki`）的头部比例、分层刘海与发饰（双马尾/樱花发卡/水晶头饰）、`512×512` 手绘风格面部贴图（含定期眨眼动画）及荷官马甲/衬衫/领结与白手套发牌动画。
- **可运行入口**：
  - 开发模式：`npm start`
  - 便携版 Windows EXE：`dist/HoldLab.exe`（由 `npm run build:win` 构建，`111,668,027` 字节）
- **本轮实测记录（Windows 11 / Node v22.22.1 / Electron 45.6.2）**：
  - `npm test`：**57/57 全部通过**。
  - `npx electron . --smoke-test`：**通过（`SMOKE_OK`，退出码 0）**。
  - `dist\win-unpacked\HoldLab.exe --smoke-test`：**通过（`EXE_SMOKE_EXIT=0`）**。
- **验证状态标注**：57 项自动化测试、Electron 冒烟与打包 EXE 冒烟均已通过；**人工打开 `dist/HoldLab.exe` 体验新版加注面板、全景外滩夜景与精细 3D 荷官待你亲自验收**。

已按组合数核过一组可用于验收的数字。拿到 8♠ 7♠ 时，翻牌直接成黑桃同花为 165 / 19,600，显示 **0.8%**。截至河牌成黑桃同花为 135,597 / 2,118,760，显示 **6.4%**。实现教学面板后应从正常发牌流程重放这手牌，检查显示是否随公共牌更新。

## 开发里程碑

| 顺序 | 当前状态 | 怎样验证 |
| --- | --- | --- |
| 1. 两台 Windows 电脑打一手牌 | 原型与 EXE 已产出（自动化与冒烟已测，双机实测待做） | 同一份 `dist/HoldLab.exe` 在两台 Windows 电脑上分别创建、加入牌桌。双方看到相同的公共牌和底池，各自只收到自己可见的底牌。走完下注和结算，断线重连能回到原座位。 |
| 2. 异地好友入座 | 待开发 | 两台电脑处于不同网络，朋友通过房主分享的邀请信息入座并完成一手。 |
| 3. AI 陪练与桌边教学 | 待开发 | 一名玩家与 AI 打完一手。用固定牌例核对下注金额、跟注赔率、转牌及河牌成牌概率和补牌图标。 |
| 4. 房主规则与策略覆盖 | 待开发 | 分别验证升盲、Ante 和 Straddle 的扣注与行动顺序，以及多人全下的分池。用指定局面验证 AI 难度、对手统计和首批 GTO 建议，检查未覆盖的桌规能照常打牌。 |

## 下次从哪里继续

1. 使用 `dist/HoldLab.exe` 完成一次**本机双开手测**（或两台 Windows 电脑局域网实测）：创建牌桌 -> 复制邀请地址加入 -> 完整打完弃牌与摊牌两手 -> 关闭一方窗口后粘贴重连口令回到原座位。
2. 确认里程碑 1 双机体验无问题后，进入里程碑 2（异地好友接入方案）或里程碑 3（AI 陪练 + 精确成牌概率与听牌教学面板）。

每次开发或测试收尾时，记录实际跑过的场景、观察到的结果和接下来要做的一件事。影响后续实现的决定写入架构文档，玩家可见行为的变更写入需求文档。
