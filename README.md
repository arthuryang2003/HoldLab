# HoldLab · 3D 德州扑克好友教学桌

HoldLab 是一款面向 Windows 桌面的中文 3D 德州扑克好友联机与策略教学桌面应用（Electron + Node.js + Three.js + 内置 EasyTier P2P 组网 + 实时 GTO / 实战策略 / 可选 AI 教练）。

- **一键跨网联机（无需自建服务器、无需账号、无需管理员权限）**：内置 EasyTier `--no-tun` 用户态 P2P 组网，房主开桌后好友仅需输入 **6 位房间号** 即可跨局域网直连入座；系统为每位玩家自动分配独立于昵称的唯一玩家 ID（`HL-XXXXXX`），断线重连或改名后自动恢复原座位、底牌、筹码与买入记录。
- **3D 私人扑克室体验**：完整 2–9 人桌 3D 椅子与动态选座（房主点击空位 `+` 动态增删 AI 并设置难度/形象，好友点击空位 `+ 入座`）、6 种 3D 动物形象、3 位 3D 荷官、陆家嘴夜景与江面实时倒影。
- **德州规则与账本完备**：强制 `小盲 = 大盲 / 2`、行动倒计时（不限时 / 30s / 45s / 60s，超时自动过牌或弃牌）、筹码归零重新买入与右侧「买入与盈亏」账本、全下主边池结算。
- **多维度策略推荐（房主建房可统一开关）**：
  - **底池赔率**（折叠显示总底池、需补注、赔率与所需胜率）
  - **GTO 基准**（2–9 人桌 169 起手牌翻前混合频率 + 翻后 2–9 人 DCFR+ 后台近似求解，展开「GTO 基准」可单独试算不同人数）
  - **本土实战**（结合位置、牌面结构、听牌补牌与对手本桌样本统计给出实战建议）
  - **AI 教练**（可选接入 DeepSeek API，支持极速与深度推理双模式，本地加密保存密钥）
  - **成牌概率**（全牌型降序精确计算，已成牌时自动显示「到河牌变大」概率及去重听牌补牌）

---

## 一、直接运行（普通用户推荐，无需安装 Node.js）

在 `dist/` 目录（或 GitHub Releases）中获取任意一种安装包，复制到任意 Windows 10/11 64 位电脑即可运行：

1. **标准安装版（推荐用于迁移到新电脑）**：双击 `dist/HoldLab-Setup.exe`
   - 中文安装向导，自动安装全部依赖（Electron、Three.js、GTO 求解器、内置 EasyTier P2P）并创建桌面与开始菜单快捷方式。
2. **绿色便携版**：直接双击 `dist/HoldLab.exe`，免安装即开即用。

### 好友跨网联机步骤
1. **房主**：打开 HoldLab → 在中间栏 **「好友联机开桌」** 设置人数、大盲注、初始筹码与行动时限（默认勾选「开启跨网直连」）→ 点击 **「创建房间并入座」** → 在右上侧房间面板复制 **6 位房间号** 发给好友。
2. **好友**：打开 HoldLab → 在右栏 **「加入好友牌桌」** 输入 **6 位房间号** 和自定义昵称 → 点击加入（首次 P2P 打洞约 2–6 秒）→ 点击牌桌任意空椅子上的 **`+ 入座`** 即可开打。
3. **局间增删 AI**：非手牌进行期间，房主可随时点击空椅子上的 **`+`** 添加 AI（可选入门/标准/进阶难度与形象），或点击 AI 名牌上的 **`×`** 移除 AI。

### 在线检查更新
- 在大厅顶部点击 **「检查更新」**，程序会自动查询 `arthuryang2003/HoldLab` 的最新 GitHub Release；检测到新版本后可直接查看更新说明、带进度条下载新版 `HoldLab-Setup.exe` 并一键启动安装。
- 发布新版本时，在 GitHub 仓库创建 Release（Tag 格式如 `v0.24.0`）并上传 `dist/HoldLab-Setup.exe` 即可让所有已安装客户端自动检测到更新。

### 配置可选 AI 教练（DeepSeek）
1. 进入牌桌后点击顶部 **「策略推荐」** → 右上角 **「AI 设置」**。
2. 勾选 **「启用 AI 教练」**，填入你的 DeepSeek API Key（使用 Windows 系统级加密存储，不会明文落盘），选择「极速」或「深度推理」，点击 **「测试连接」** 验证后保存即可。

---

## 二、从源码运行与开发

### 环境要求
- Windows 10 / 11 (x64)
- Node.js `>= 20`（实测 `v22.22.1`）与 npm

### 1. 克隆并安装依赖
```powershell
git clone https://github.com/arthuryang2003/HoldLab.git
cd HoldLab
npm install
```

### 2. 下载内置 EasyTier 组件（首次从源码运行或打包前执行）
`vendor/easytier/easytier-core.exe` 未提交至 Git 仓库，首次开发或打包前运行一次脚本即可自动下载 `v2.6.4`（如已存在则自动跳过）：
```powershell
npm run fetch:easytier
```

### 3. 启动桌面应用
```powershell
npm start
```

### 4. 运行自动化测试与冒烟测试
```powershell
# 运行全部 98 项单元测试与集成测试（含引擎、GTO、AI、EasyTier 双进程联调）
npm test

# 运行 Electron 无头界面冒烟测试（预期输出 SMOKE_OK）
npx electron . --smoke-test
```

### 5. 打包 Windows 安装程序与便携版 EXE
```powershell
# 同时构建 dist/HoldLab-Setup.exe（NSIS 安装程序）和 dist/HoldLab.exe（便携版）
npm run build:win

# 或单独构建：
npm run build:installer   # 仅构建 dist/HoldLab-Setup.exe
npm run build:portable    # 仅构建 dist/HoldLab.exe

# 重新生成「一对 A」应用图标（build/icon.svg, build/icon.png, build/icon.ico）
npm run generate:icon
```

---

## 三、项目目录概览

```text
HoldLab/
├── build/                 # 应用图标（icon.svg / icon.png / icon.ico）
├── scripts/               # 工具脚本（图标生成、EasyTier 拉取、翻前成牌概率表生成）
├── src/
│   ├── client/            # 渲染进程 UI（HTML / CSS / app.js / Three.js 3D 场景）
│   ├── engine/            # 德州规则引擎、AI、成牌概率、GTO 翻前库与翻后 CFR+ 求解器、本土实战引擎
│   ├── main/              # Electron 主进程、IPC、EasyTier P2P 管理器、DeepSeek AI 服务
│   ├── server/            # 房主 WebSocket 牌局服务与网络地址发现
│   └── shared/            # 前后端共享协议、盲注与下注预览纯函数
├── tests/                 # 98 项自动化单元测试与端到端集成测试
├── PROJECT.md             # 产品需求与玩家体验规范
├── ARCHITECTURE.md        # 技术架构与跨模块契约
└── PROGRESS.md            # 开发里程碑与版本验证记录
```
