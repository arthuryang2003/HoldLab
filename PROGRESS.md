# 德州扑克好友教学桌 · 开发进度

更新于 2026-12-12。项目启动说明见 [README.md](README.md)，产品需求见 [PROJECT.md](PROJECT.md)，技术架构见 [ARCHITECTURE.md](ARCHITECTURE.md)。

## v0.34.0 · 本地验证，未发布 GitHub

Windows x64、Node.js 22.22.1、Electron 45.6.2。npm test 通过 160 项。九个本机 WebSocket 客户端完成入座、私牌隔离、行动、8 号位重连与摊牌，第十人被拒绝。固定牌序验证公牌 A 高时只列 Q/J 底牌，以及完全使用公牌平分的场景。

Electron 从大厅选择 8 名 AI，进入九人桌，翻牌后从 GTO 基准选择 9 人试算，得到独立结果。Chrome 无头 WebGL 检查 1200×720、1280×720、1600×900 九人布局及六种动物和三位荷官近景。保存「跟注站」后，带倒计时的真人名牌高度仍为 66 CSS 像素。逐一选择并保存六种标签，确认选中色和名牌颜色一致。模拟 AI 长回复时，推荐动作「弃牌」仅显示一次，金色共识框已移除，推理内容可查看。新版安装版及便携版位于 dist/v0.34.0-ui，包内 13 个关键文件与源码一致。解包版九人桌启动返回 SMOKE_OK。系统盘只余约 109 MiB，此前便携版用默认临时目录启动返回 2，本次新版便携版用 D 盘临时目录启动返回 0。可直接从 dist/v0.34.0-ui/win-unpacked/HoldLab.exe 运行。双机跨网和安装向导待实测。

## [v0.33.2 · 江景与双行名牌](https://github.com/arthuryang2003/HoldLab/releases/tag/v0.33.2)

Windows x64、Node 22.22.1，151 项测试通过。新增头顶空间与相邻座位避让测试。在 1200×720、1280×720、1600×900 和 1920×1080 模拟八人桌，首次与多次买入切换前后各座位名牌宽高保持一致。双行名牌在五位数筹码示例中，对手 148×50、带倒计时 148×66、自身 174×56 CSS 像素。六至八人桌额外检查长昵称、六位数筹码、房主与庄家状态，未发现信息溢出。全景窗与俯角调整后，已复测上排相邻座位间距。1280×720 和 1600×720 检查宽屏视角与面板切换。Chrome 无头 WebGL 在 1280×720 模拟六、七、八人全下，逐座验证全下标记唯一、胜率与名牌水平中心偏差小于 1 像素。后续修正八人局左侧两家同时亮牌的横向错位。已取消头部避让，改为名牌下移。在六组模拟场景（六至八人、1200×720 至 1600×900）测量实际两张牌的中心与名牌中心，水平偏差不超过 1 像素，未见相邻名牌与亮牌重叠。已修复首份牌局数据到达前读取胜率的错误。江景双行名牌版的安装包与便携版位于 dist/v0.33.2-river，便携版与解包版启动测试通过。安装向导、双机联机和实机灯光观感待确认。

## 历史进度（v0.33.1 · 本地待确认，未发布 Release）

已完成 **v0.33.1** 7 人局（及多人局）Show 牌防名牌遮挡自适应上下排布与策略推荐「GTO 基准」单排精简修复（149 项自动化测试与 Electron 冒烟测试全部通过，待用户实机确认后再发布 GitHub Release）：

- **v0.33.1（7 人局 Show 牌自适应下方避让、移除 GTO 基准标题金色框防换行）**：
  - **Show 牌/摊牌防遮挡自适应排布**（`src/client/app.js`, `src/client/styles.css`）：亮牌与成牌标签自动检测顶栏和其他玩家名牌碰撞，上方受阻时（如 7 人局左手边玩家遇再左手边名牌）自动切换至自身名牌下方展示，并提升亮牌层 `z-index` 高于普通名牌，确保 6/7/8 人局亮牌均清晰无遮挡。
  - **策略推荐「GTO 基准」单排精简**（`src/client/app.js`）：移除「GTO 基准」标题右侧金色胶囊框，场景上下文移入展开正文，彻底解决该栏折成两排的问题。
- **v0.33.0（策略推荐互斥交互、行为标签与 AI 性格精细划分、新手「牌力说明」弹窗）**：
  - **策略推荐互斥交互**（`src/client/index.html`, `src/client/styles.css`, `src/client/app.js`）：点击左下角「策略推荐」打开弹窗后立即隐藏开关按钮，弹窗贴齐左下角底边；点击右上角 `×` 关闭弹窗后按钮恢复显示（房主禁用策略辅助时两者均隐藏）。
  - **行为标签与 AI 性格精分**（`src/shared/protocol.js`, `src/engine/ai.js`, `tests/ai.test.js`, `tests/v032-ai-ping.test.js`）：玩家打标更新为「紧凶 / 松凶 / 紧弱 / 松弱 / 跟注站 / 傻凶」6 类；AI 随机分配的隐藏性格精简为「紧凶 / 松凶 / 紧弱 / 平衡」4 类。
  - **新手「牌力说明」弹窗**（`src/client/index.html`, `src/client/styles.css`, `src/client/app.js`）：牌桌顶栏新增「牌力说明」按钮，弹窗由强到弱列出皇家同花顺到高牌全部 10 种牌型，每种配有 5 张红黑分明的可视化迷你牌例与简明说明，支持点击 `×`、遮罩或按 `Esc` 关闭。
- **v0.32.0（筹码起飞底池即刻清零、联机实时延迟显示、AI 隐藏行为风格与概率化正 EV 决策、行为标签统一、整体界面比例美化）**：
  - **筹码开始移动即清空荷官底池**（`src/client/scene3d.js`, `src/client/app.js`）：结算筹码飞离荷官面前的瞬间，3D 中央底池筹码堆与 2D `#pot-display` 数字立刻归零为 `0`，不再等飞行结束才清空。
  - **联机实时网络延迟（Ping ms）**（`src/shared/protocol.js`, `src/server/roomServer.js`, `src/client/index.html`, `src/client/app.js`, `src/client/styles.css`）：新增 `PING`/`PONG` 心跳协议，牌桌顶栏每 3 秒实时展示绿/黄/红状态圆点与毫秒级 RTT 延迟。
  - **AI 隐藏行为风格 + 概率化混合策略 + 难度正 EV 权衡**（`src/engine/ai.js`, `src/engine/game.js`, `src/server/roomServer.js`, `tests/v032-ai-ping.test.js`）：添加 AI 时自动随机分配 6 种隐藏行为风格（紧凶 `tag`、松凶 `lag`、紧弱 `nit`、跟注站 `calling_station`、激进疯鱼 `maniac`、平衡 `balanced`）并随快照持久化；采用近似 EV + 性格偏好 + Softmax 概率化抽样，越高级的 AI 越偏向正 EV 决策；玩家打标列表 `PLAYER_TAGS` 同步统一为这 6 种行为标签。
  - **整体界面协调性美化**（`src/client/styles.css`, `src/client/app.js`）：统一顶栏控件高度、阶段提示、对手两排名牌、底部三大块（策略按钮 / 底牌与名牌 / 操作栏）及底池/下注/飞行框的尺寸比例与视觉重量，在默认窗口与全屏下更和谐。
- **v0.31.0（两排紧凑对手名牌、顶部大横幅仅限四条/同花顺、小巧结算飞行框、3D 人物直接砸番茄/送花娇羞互动）**：
  - **两排紧凑对手名牌**（`src/client/app.js`, `src/client/styles.css`）：对手名牌重排为左侧头像 + 右侧两排（上排昵称与位置/行动徽章，下排筹码、标签、离线/倒计时），显著收窄横向宽度，6–8 人桌更清爽。
  - **去重结算恭喜提示**（`src/client/app.js`）：保留荷官上方的赢池播报（自动淡出），顶部大横幅 `#showdown-banner` 改为仅在获胜牌型为「四条」、「同花顺」或「皇家同花顺」时才显示。
  - **小巧结算飞行金额框**（`src/client/styles.css`, `src/client/app.js`）：结算飞行金额胶囊与个人下注框保持一致的字号、内边距、边框和半透明质感，视觉协调不突兀。
  - **3D 人物之间直接砸番茄/送玫瑰互动**（`src/client/scene3d.js`, `src/client/app.js`）：新增 `playGiftAnimation(fromSeat, toSeat, giftType)` 与 `getSeatCharacterScreenPos(seatIndex)`，3D 番茄/玫瑰直接从发送者 3D 动物人物飞向目标 3D 动物人物（不再飞给头顶名牌框）；命中时触发目标 3D 人物受击后仰抖动+溅汁红渍（番茄）或双颊粉晕+害羞扭动点头微跳+花瓣螺旋升起（玫瑰）。
- **v0.30.0（翻页发牌与干爽陶瓷筹码音效、结算筹码飞向玩家筹码堆、纯图标玫瑰/番茄互动礼物、恢复成牌金色发光特效）**：
  - **音效质感精修**（`src/client/audio.js`）：发牌改为温润柔和的翻页纸声并内置 `170ms` 防抖杜绝连发机关枪感；下注/收池改用高纯度短促陶瓷共振瞬态，干爽清脆无黏腻感；新增玫瑰风铃与番茄砸中音效。
  - **结算筹码飞向赢家筹码堆**（`src/client/scene3d.js`, `src/client/app.js`）：3D 派彩筹码与 2D 金额标签（通过 `getSeatStackScreenPos`）同步精准飞向赢家桌面的个人筹码堆，而非名牌位置。
  - **纯图标互动礼物系统**（`src/shared/protocol.js`, `src/server/roomServer.js`, `src/client/app.js`, `src/client/styles.css`, `tests/v030-gift.test.js`）：点击对手头像或资料窗顶部头像弹出纯图标 🌹 / 🍅 礼物浮层（全程无文字），支持联机广播（450ms 节流）、抛物线飞行与花瓣绽放/番茄爆裂粒子特效。
  - **恢复成牌五张牌金色发光特效**（`src/client/scene3d.js`, `src/client/app.js`, `src/client/styles.css`）：修复新版圆角 3D 公共牌金框尺寸适配，恢复 3D 公共牌与 2D 英雄/对手亮牌中属于 `bestFive` 成牌的外圈金色发光边框、多层光晕与轻微上浮呼吸光效。
- **v0.29.0（拟真音效重做、统一半透明底池/下注框、下注位置对正玩家底牌、慢速带数字筹码飞行、「结算中」文案、公共牌高级质感、策略关闭按钮、全量 169 手翻前概率校验）**：
  - **拟真牌桌音效**（`src/client/audio.js`）：重做发牌咻咻刷牌声、清脆黏土/陶瓷筹码撞击与收池流声、实木桌指节「笃笃」两声敲击声、柔滑弃牌声与克制温暖的胜利和弦。
  - **3D 公共牌质感与座位筹码对齐**（`src/client/scene3d.js`）：公共牌改为与英雄手牌同款的象牙白渐变圆角纸牌、700 字重精致排版与宝石红/炭黑配色；2–8 人桌下注筹码统一放在玩家盖牌正前方径向线上，消除荷官左手边与玩家右手边下注歪斜。
  - **统一下注框与底池框样式、紧贴筹码对齐**（`src/client/styles.css`, `src/client/app.js`）：个人下注框（`.seat-bet-pill`）与荷官底池框（`#pot-display`）统一半透明深色毛玻璃与细金边样式；下注数字框直接贴合各自 3D 筹码投影，移除横向推歪避让。
  - **慢速带数字筹码飞行与「结算中」文案**（`src/client/scene3d.js`, `src/client/app.js`, `src/client/styles.css`）：3D 与 2D 赢池飞行同步放慢至 `1650ms`（多池间隔 `550ms`），飞行筹码标签附带金色筹码图标与醒目金额数字并在赢家处停留 `2200ms`；冷却提示由「看牌中」改为「结算中」。
  - **策略推荐面板关闭按钮**（`src/client/index.html`, `src/client/styles.css`, `src/client/app.js`）：标题栏右上角新增 `×` 关闭按钮并同步复位左下角开关状态。
  - **翻前概率表完整性修复**（`src/engine/handOdds.js`, `scripts/generate-preflop-odds.js`, `src/engine/preflopOddsTable.json`, `tests/coach.test.js`）：修复非同花起手牌被同花分支吞掉约 4% 河牌样本的问题并重算全量 169 手翻前表（`86o` 一对翻牌 `28.96%` / 河牌 `35.95%`），新增全量 169 手非口袋对 `riverPct > nextStreetPct` 自动化测试。
- **v0.28.0（公共牌清晰度与防遮挡、Web Audio 牌桌音效、弃牌保留花色、放慢看牌节奏、主/边池与高牌结算、自身数据弹窗、有时效摊牌提示、亮牌牌型、赢池飞行动画与上一轮底池纯数字）**：
  - **公共牌清晰度与防遮挡**（`src/client/scene3d.js`, `src/client/app.js`, `src/client/styles.css`）：放大 3D 公共牌尺寸并升级为 768×1080 高对比度加粗点数与花色纹理；调整右上角及右侧座位下注/ALL-IN 锚点并增加 2D 公共牌安全区与手牌区避让，消除右上角下注遮挡公共牌及右侧双人 ALL-IN 遮挡右手边手牌的问题。
  - **牌桌音效系统**（`src/client/audio.js`, `src/client/index.html`, `src/client/app.js`）：新增纯 Web Audio 合成音效引擎（发牌、下注筹码、筹码归池/派发、过牌敲桌、弃牌滑牌、胜利庆祝），顶栏新增静音/音效开关并本地持久化。
  - **弃牌保留清晰花色**（`src/client/styles.css`）：移除弃牌手牌的完全灰度滤镜，改用低饱和微暗样式保留红心/方块与黑桃/梅花的花色辨识度。
  - **放慢牌局节奏与看牌冷却**（`src/server/roomServer.js`, `src/client/app.js`）：AI 默认行动间隔调至 1000ms；每局结束后增加看牌冷却（摊牌 4.5s、弃牌收池 3.0s），冷却期间服务端拦截提前开局，房主「下一局」按钮展示看牌倒计时并在到期后自动解锁。
  - **边池与高牌结算明细、亮牌牌型展示**（`src/engine/game.js`, `src/client/clientLogic.js`, `src/client/app.js`）：结算奖池按主池/边池逐一记录赢家与分得金额，明确展示「赢得边池」及「凭高牌 X 赢得边池」文案；摊牌自动公开与主动「亮牌」均下发并展示对应成牌牌型（`revealedHandStrength`）。
  - **结算筹码飞行动画、有时效恭喜提示、上一轮池子纯数字、紧凑策略框与自身数据弹窗**（`src/engine/game.js`, `src/client/scene3d.js`, `src/client/app.js`, `src/client/styles.css`）：荷官面前仅显示上一轮收池后的纯数字（`collectedPot`），当街下注不改变该数字直至本轮收池刷新；结算时主池/边池筹码与金额胶囊分批飞向赢家并弹出 `+XXX` 获胜飘字；摊牌恭喜横幅约 4.2 秒后自动淡出；缩小策略推荐面板占屏比例；点击自身名牌可随时查看个人牌局统计数据。
- **v0.27.1（直接关闭软件自动离桌防卡局、口袋对翻前标记「已成」）**：
  - **直接关闭软件自动离桌与断线兜底**（`src/client/app.js`, `src/main/main.js`, `src/server/roomServer.js`）：非房主玩家直接点右上角关闭窗口时在 `beforeunload`/`pagehide` 立即发送 `LEAVE_ROOM` 离桌（自动弃牌并归档筹码/形象）；房主直接关闭窗口且桌上仍有其他在线真人时，主进程短暂拦截关闭（最多 2.5 秒）自动完成房主无缝迁移后再退出；遇到进程崩溃/断网等异常掉线时，服务端 15 秒宽限期后自动离桌弃牌并保留玩家档案以便后续重进，彻底消除「不限时房间掉线卡死」。
  - **口袋对翻前一对标记「已成」**（`src/engine/handOdds.js`, `tests/coach.test.js`）：口袋对子在翻前直接将「一对」标为 `已成`，成牌概率标题栏自动汇总展示「到河牌变大：XX.X%」，消除翻牌一对高于到河牌一对的显示困惑。
- **v0.27.0（弃牌保留灰化手牌、亮牌 Show 功能、成牌概率排除公两对/明三条/明四条）**：
  - **弃牌保留自己的底牌（灰化显示）**（`src/client/app.js`, `src/client/styles.css`）：玩家弃牌后，自己的两张底牌在本手剩余阶段与结算阶段仍保持正面可见并呈现灰化效果与「已弃牌」标签，同时名牌和筹码保持清晰可读。
  - **亮牌（Show Cards）功能**（`src/shared/protocol.js`, `src/engine/game.js`, `src/server/roomServer.js`, `src/client/app.js`, `src/client/styles.css`）：新增 `SHOW_CARDS` 协议；本手结束（`HAND_OVER`）时，底牌尚未自动公开的玩家（如弃牌获胜的赢家或提前弃牌的玩家）可点击「亮牌」按钮主动向全桌公开底牌，对手和旁观者看到正面底牌与金色「亮牌」标签；手牌进行中禁止亮牌。
  - **成牌概率严格排除公共牌成牌**（`src/engine/handOdds.js`, `scripts/generate-preflop-odds.js`, `src/engine/preflopOddsTable.json`, `tests/coach.test.js`）：计算两对时严格排除「公两对」与「公对+单底牌对」，仅统计自己两张手牌分别配对形成的两对（口袋对两对概率为 0%）；计算三条、四条时同样排除场面上明三条、明四条；并重算全量 169 起手牌翻前概率表确保各街口径完全一致。
- **v0.26.4（操作栏精简）**：
  - **移除操作栏底池赔率与所需权益提示**（`src/client/index.html`, `src/client/app.js`, `src/client/styles.css`）：右下角弃牌/过牌/加注操作框不再附带底池赔率文本，按钮区更简洁（策略推荐面板内保留「底池赔率」折叠卡供按需查看）。
- **v0.26.3（联网取消按钮、个人名牌放大精简、右下角操作栏恒定锚定与缩放稳定性修复）**：
  - **取消连接按钮**（`src/client/index.html`, `src/client/app.js`）：加入好友牌桌在局域网探测、EasyTier 组网或 WebSocket 握手期间显示「取消连接」按钮，点击立即中止连接与后台通道、恢复按钮可用，并丢弃迟到回调。
  - **个人名牌放大与精简**（`src/client/styles.css`, `src/client/app.js`）：显著放大本地玩家名牌（`.my-plaque` 最小宽 `215px`、头像 `44px`、昵称 `17px`、筹码 `18px`、加粗倒计时条），移除冗余的「在线」徽标，仅在离线或展示房主/庄家/买入等关键信息时显示。
  - **操作栏恒定右下角锚定**（`src/client/app.js`, `src/client/styles.css`）：移除将 `#action-bar` 向上顶起的逻辑，使其始终固定在舞台右下角，基于未缩放 `offsetWidth` 确定性计算 `--action-scale`（窗口极窄时自动切换单列），并在窗口/全屏切换后追加下一帧复排，消除缩放抖动。
- **v0.26.2（牌桌 HUD 等比缩放与初始/全屏排版修复）**：
  - **统一舞台等比缩放 `--stage-scale`**（`src/client/app.js`, `src/client/styles.css`）：以 `1280×720` 为基准计算 `0.76×–1.50×` 舞台缩放比例，驱动对手名牌、本地名牌与底牌、底池、桌面筹码角标、阶段提示、操作栏与策略面板随 3D 舞台同步等比缩放——初始窗口下紧凑不拥挤、操作栏不再顶上绿毡，全屏/大屏下玩家名牌等元素不再偏小。
  - **基于真实渲染尺寸防碰撞**：所有锚点夹紧与避让改用 `getBoundingClientRect()` 缩放后尺寸计算，避免大屏裁切或小屏与荷官重叠。
- **v0.26.1（修复新电脑跨网直连 EasyTier 启动即退出）**：
  - **内置 EasyTier 静态依赖 `Packet.dll`**（`package.json`, `scripts/ensure-easytier.js`, `.gitignore`）：将 EasyTier v2.6.4 官方包自带的 `Packet.dll`（220 KB）随 `extraResources` 与 `easytier-core.exe` 同目录打包，解决未安装 Npcap/WinPcap 的全新 Windows 机器加载时因缺少 `Packet.dll`（`0xC0000135`）直接退出的问题。
  - **EasyTier 退出诊断增强**（`src/main/easytierManager.js`, `tests/easytier.test.js`）：捕获子进程末行 `stderr` 并对 `0xC0000135` 给出明确中文修复提示。
- **v0.26.0（弃牌 3D/2D 特效、ALL-IN 胜率文案、荷官精简与权限隐藏、牌桌内换形象与重进偏好、房主迁移 P2P 容错修复）**：
  - **弃牌特效**（`src/client/scene3d.js`, `src/client/app.js`, `src/client/styles.css`）：玩家或对手弃牌时触发 420ms 3D 盖牌滑向荷官淡出动画与 650ms 2D「弃牌」印章涟漪特效。
  - **ALL-IN 胜率显示**（`src/client/app.js`）：全下实时徽章文案改为「胜率 XX.X%」（不再显示「权益」）。
  - **荷官选择器精简**（`src/client/index.html`, `src/client/app.js`）：文案统一由「3D 荷官」精简为「荷官」，非房主玩家自动隐藏该选择器。
  - **牌桌内换形象与重进规则**（`src/shared/protocol.js`, `src/server/roomServer.js`, `src/client/index.html`, `src/client/app.js`）：新增 `SET_AVATAR` 协议与工具栏「形象」下拉框支持局内实时更换 3D 动物形象；重进房间时若选定新形象则以新形象为准、若留空昵称则保留原昵称，同时完整恢复原筹码量与买入记录。
  - **房主迁移跨网直连异常修复**（`src/main/main.js`, `src/main/easytierManager.js`, `src/client/app.js`）：接管房主时清理旧客户端隧道状态并等待 450ms 待原房主释放虚拟 IP，放宽 `start-host-p2p` 房间校验，EasyTier 启动期异常退出自动重试 2 次再报错，彻底消除房主转移后「跨网直连异常」。
- **v0.25.0（离桌再返完整恢复、买入上限锁定、全下逐街发牌与实时胜率、暂停/局内改时限、内置直连更新器）**：
  - **离桌/房主转移后重进完整恢复**（`src/engine/game.js`, `src/server/roomServer.js`）：房间快照新增 `departedPlayers` 账本（按 `clientUid` 索引），房主意外退出触发房主转移后，再次凭房间号与原 `clientUid` 加入房间时自动恢复原先选择的 3D 动物形象、剩余筹码量、累计买入记录与牌桌统计（且不再被加入表单默认形象覆盖）。
  - **重新买入上限限制**（`src/engine/game.js`, `src/client/app.js`）：单次重新买入上限锁定为本桌 `startingStack`（如初始买入 2000，则单次最多再买入 2000），客户端输入框与服务端双重校验。
  - **ALL-IN 逐街发牌与实时胜率**（`src/engine/equity.js`, `src/engine/game.js`, `src/server/roomServer.js`, `src/client/app.js`）：全下锁定后立即亮出存活玩家底牌并实时计算展示各方胜率（翻牌/转牌精确枚举、翻前/多人快速蒙特卡洛），公共牌按「翻牌 3 张 → 间隔 1.5 秒转牌 1 张 → 间隔 1.5 秒河牌 1 张」逐街发出并同步刷新胜率徽章。
  - **房主暂停与局内动态调整时限**（`src/shared/protocol.js`, `src/server/roomServer.js`, `src/client/index.html`, `src/client/app.js`）：顶部工具栏新增房主专属「暂停 / 继续牌局」按钮（冻结倒计时、AI 与全下发牌节奏）与「行动时限」下拉菜单（局内随时切换为不限时 / 30 秒 / 45 秒 / 60 秒）。
  - **内置一键更新器升级**（`src/main/updateService.js`, `src/client/index.html`, `src/client/app.js`）：移除「前往 GitHub」跳转按钮，点击「一键更新」直接内嵌下载（支持 GitHub 镜像自动容灾重试）并自动拉起安装程序或便携版原地自更新脚本重启；检查更新新增 `/releases/latest` → `/releases` 预发布兜底与私有仓库 404 明确诊断提示。
- **v0.24.0（房主随机转移与主机无缝迁移、最后一位真人离桌自动关房、加注数字放大）**：
  - **房主退出随机转移与完整状态迁移**（`src/engine/game.js`, `src/server/roomServer.js`, `src/main/main.js`, `src/client/app.js`）：房主点击返回大厅且桌上仍有其他在线真人玩家时，服务端随机选出一名在线真人继承房主并下发完整房间快照（筹码、买入账本、AI 座位、牌局进度）；新房主本地接管房间服务并保持同一房间号，其余玩家自动无缝重连；手牌进行中离桌自动弃牌不卡局；直到最后一位真人玩家离开后房间才自动关闭。
  - **加注数字输入框放大**（`src/client/styles.css`）：将 `#bet-input` 字号放大至 `22px` 加粗等宽数字（高度 `48px`），输入与阅读更醒目。
- **v0.23.0（局域网零配置秒连、跨网节点一致性修复、GitHub 在线更新与全屏居中）**：
  - **修复房间号连接超时**：新增局域网 UDP 自动发现（`src/server/lanDiscovery.js`，好友输入 6 位房间号时先 0.8s 探测同网/本机房主实现毫秒级直连，即使关闭跨网直连也能凭房间号加入）；同步修复 EasyTier 公共节点池不对称问题（始终优先保留 6 个共享锚点节点 + 扩展至 9 节点 + 30s 超时与客户端实时接入节点数提示）。
  - **GitHub Releases 在线检查与一键更新**（`src/main/updateService.js`）：大厅顶部展示版本号与「检查更新」按钮，支持检查 `arthuryang2003/HoldLab` 最新 Release、展示更新日志、带进度条下载新版 `HoldLab-Setup.exe` 并一键启动安装更新。
  - **大厅全屏垂直居中**：优化 `#lobby.screen` 布局，全屏/大屏下内容垂直水平居中，小屏仍平滑滚动不裁切。
- **v0.22（大厅三栏美化、状态精简与图标兼容升级）**：
  - 大厅改为三栏等高对齐卡片布局（左：AI 实战练习桌 / 中：好友联机开桌 / 右：加入好友牌桌），三枚主按钮底部水平对齐，适配 `1280×760` 一屏完整展示。
  - 精简跨网状态文案（如「跨网直连已就绪」）。
  - 升级 `scripts/generate-icon.js` 输出标准 Windows 32 位 DIB + 256px PNG 混合多分辨率 `build/icon.ico`，确保便携版 `HoldLab.exe` 与安装版 `HoldLab-Setup.exe` 均正常显示「一对 A」图标。
- **v0.21（3D 椅子与 `+` 对齐、清理旧中继/端口/口令 UI、自包含安装程序）**：
  - `scene3d.js` 按房间人数完整渲染全部 3D 椅子并输出空椅屏幕投影坐标，房主 `+` 添加 AI 与好友 `+ 入座` 精准居中于椅子上方。
  - 移除建房端口输入、旧版中继地址与死代码、侧边栏「重连口令」及冗长局域网地址行，统一展示简洁房间号。
  - 配置 NSIS 中文向导安装程序 `dist/HoldLab-Setup.exe`（一键安装全部依赖并创建桌面/开始菜单快捷方式）与便携版 `dist/HoldLab.exe`。
- **v0.20（内置 EasyTier `--no-tun` 跨网直连）**：
  - 内置 `easytier-core.exe`（v2.6.4，免驱动、免管理员权限、进程退出强制清理），支持自动拉取社区在线低延迟节点 + 多运营商兜底节点池容灾、房间号派生隔离网络与密钥，好友仅凭 6 位房间号即可跨网直连。
- **v0.19（自动唯一玩家 ID、动态选座与增删 AI、行动倒计时、单一大盲注）**：
  - 客户端首次启动自动生成持久化 `clientUid`（`HL-XXXXXX`），与可自定义昵称解耦；支持好友选座入座、房主局间加删 AI、30s/45s/60s/不限时行动倒计时（超时自动过牌/弃牌）以及强制 `SB = BB / 2`。
- **v0.18（底池赔率折叠卡、默认全折叠、房主策略开关、破产重新买入与盈亏账本）**：
  - 策略推荐 5 张卡片默认全部折叠；底池赔率标题栏仅显示赔率、展开看详情；房主建房可控制是否允许开启策略辅助；人类筹码归零后需手动重新买入，名牌与侧边栏实时展示买入次数与净盈亏。
- **v0.17–v0.17.5（策略推荐全面升级）**：
  - 完成全牌型成牌概率（含「到河牌变大」汇总、排除公共牌纯对子）、2–8 人桌翻前 169 牌 GTO 库与翻后多人 DCFR+ 异步求解器、本土实战规则引擎、可选 DeepSeek AI 教练（含连接测试）及统一决策胶囊 UI。

### 最新实测记录（Windows 11 x64 / Node v22.22.1 / Electron 45.6.2）
- `npm test`：**122/122 全部通过**（含 v0.26.0 牌桌内换形象、重进形象/昵称优先级与 EasyTier 房主迁移启动重试回归测试）。
- `npx electron . --smoke-test`：**通过（`SMOKE_OK`，退出码 `0`）**。
- `dist/win-unpacked/HoldLab.exe --smoke-test`：**通过（`EXE_SMOKE_EXIT=0`）**。
- 真实公共 EasyTier 节点端到端实测：双 `--no-tun` 节点经公共节点打通转发耗时 **1.8 秒**。
- 交付产物：
  - Windows 安装程序：`dist/HoldLab-Setup.exe`
  - Windows 便携版：`dist/HoldLab.exe`

## 开发里程碑

| 顺序 | 当前状态 | 说明与待测项 |
| --- | --- | --- |
| 1. Windows 桌面端与局域网联机 | 已完成（自动化 + 冒烟通过） | 已支持完整 2–8 人桌对局、选座、增删 AI、倒计时、重新买入与账本统计。 |
| 2. 跨局域网零配置直连 | 已完成（本机双进程 + 公共节点实测通过，**双机公网实测待做**） | 已内置 EasyTier `--no-tun`，仅凭 6 位房间号即可跨网直连并凭 `clientUid` 自动恢复座位。 |
| 3. AI 陪练与多维策略教学 | 已完成（自动化 + 冒烟通过） | 含底池赔率、2–8 人 GTO、本土实战、可选 DeepSeek AI 教练、全牌型成牌与「到河牌变大」概率。 |
| 4. 进阶房主桌规 | 待按需排期 | 升盲表、Ante（前注）、Straddle（抓头）及牌局历史复盘导出。 |

## 下一步建议

1. 将 `dist/HoldLab-Setup.exe` 复制到另一台不同网络的 Windows 电脑，双击完成安装，用 **6 位房间号** 完成一次真实双机跨网对局、选座、加删 AI、重新买入与断线重连验收。
2. 如需在桌面端增加升盲表、Ante、Straddle 或手牌历史复盘导出，可基于现有 `PokerEngine` 与 `RoomServer` 继续扩展。
