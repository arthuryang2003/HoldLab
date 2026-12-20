# HoldLabEOS · Windows x64

这个子进程只负责 EOS 传输。HoldLab 房主仍运行现有本地牌桌和 WebSocket 服务；桥接器不结算筹码、不分配席位、也不读取牌局消息。源码不包含第三方 SDK、账号、客户端凭据或测试用假实现。

## 构建与配套

1. 在 [Epic Developer Portal](https://dev.epicgames.com/portal/) 创建产品和客户端，取得产品、沙盒、部署、客户端 ID 和客户端凭据。为相同部署的游戏客户端配置 Device ID Connect、Lobbies 和 P2P 所需权限。不要使用服务端客户端或把凭据写进源码、命令行、日志、截图或发布包。
2. 从 Epic 的 [EOS SDK](https://dev.epicgames.com/docs/epic-online-services/eos-get-started/eos-sdk) 官方入口下载并解压 Windows SDK。根目录或 `SDK/` 下应有 `Include/eos_sdk.h`、`Lib/EOSSDK-Win64-Shipping.lib` 和 `Bin/EOSSDK-Win64-Shipping.dll`。当前源码使用相应 API 的最新结构体版本，应先使用当前正式 SDK 构建验证。
3. 安装 CMake 3.20+、Visual Studio 2022 Windows x64 C++ 工具链和 Windows 10/11 SDK。在项目根目录运行：

```powershell
cmake -S native/eos -B dist/eos-native-build -G 'Visual Studio 17 2022' -A x64 -DEOS_SDK_ROOT='D:/SDKs/EOS'
cmake --build dist/eos-native-build --config Release
ctest --test-dir dist/eos-native-build -C Release --output-on-failure
cmake --install dist/eos-native-build --config Release --prefix "$PWD/vendor/eos"
```

开发入口读取 `vendor/eos/HoldLabEOS.exe` 与同目录 `EOSSDK-Win64-Shipping.dll`；将两文件一同放入打包资源的 `eos` 子目录后，打包入口可用。它们应来自同一 SDK 构建，不要提交二进制或私有配置。EOS 客户端配置由主程序从用户数据目录 `eos.json` 读取，辅助进程不直接读取配置文件。未安装 SDK 时，构建明确失败，程序不会用本地服务冒充 EOS 联机。

排查 Device ID 建立或登录失败时，可将启动应用的环境变量 `HOLDLAB_EOS_DIAGNOSTICS` 设为 `1`。辅助进程仅将已识别的错误类别和白名单内的 curl 错误码写到标准错误（最多 64 条）；不输出 SDK 原文、域名、URL、账户信息或凭据。设置其他值或不设置时不注册 SDK 日志回调。创建 Device ID 与初始登录各等待最多 40 秒。

## IPC 合约

- 每行一个 JSON 对象，以换行结束。标准输出只传 IPC JSON；标准错误可含无凭据的诊断信息。以管道启动进程，将凭据置于第一行配置，而不是命令行：`{"type":"start","role":"host","roomCode":"AB12CD","config":{"productId":"…","sandboxId":"…","deploymentId":"…","clientId":"…","clientSecret":"…"}}`。双方须使用相同产品、沙盒、部署。
- 房主 `ready` 表示大厅属性已发布；客机 `ready` 表示已找到唯一目标并加入 EOS 大厅。公开检索字段是 `SHA-256("HoldLab:EOS:room:v1:" + roomCode)`，不会发布明文码。短码用于发现，并非强鉴权；不能用房间码或 EOS 大厅成员资格代替 HoldLab 座位凭证。
- 客机接着发 `{"type":"open","peer":"host","streamId":"<32 个小写十六进制字符>"}`，每条本地 TCP 连接从 16 个随机字节产生新 `streamId`。握手成功后双方输出 `open`：客机别名为 `host`，回传同一个 `streamId`；房主的 `peer` 是对方的 EOS Product User ID，房主端 `streamId` 由辅助进程生成（64 个小写十六进制字符）。客机可在 `open` 命令后立即排队 `data`。
- 双向 `{"type":"data","peer":"…","streamId":"…","data":"…"}` 是 Base64 传输的**字节流片段**，每条输入可含 1–16384 原始字节，输出分片大小不保证与输入一致。双方收发 `{"type":"close","peer":"…","streamId":"…"}` 管理连接；本端主动请求关闭不会再收到回声。`data` 和 `close` 必须携带相同流的 `streamId`，旧流操作不会被投递给同一玩家的新流。致命启动/运行失败输出 `{"type":"error","message":"…"}`，然后退出。标准输入 EOF 退出，尽力关闭 P2P 并销毁/离开大厅。
- 单大厅 socket 名是 16 个随机字节的 32 字符小写十六进制字符串（符合 EOS 1–32 字符限制）；房主只接受 EOS 大厅成员，客端只接受大厅房主。所有流量使用同一 EOS 通道的 `ReliableOrdered`；每个逻辑流采用新的双方标记，分片附递增序号。旧流数据不进入新流，确认序号缺口则关闭，而非接着拼接损坏的字节流。遇到断开应让原 WebSocket 客户端走现有重连/座位恢复流程。

## 验收边界

- 无官方 SDK、配套凭据和两台设备时，只能运行独立的 IPC/封包单测；这不代表 EOS 辅助进程已经编译或服务可用。Device ID 可能在同一 Windows 用户的两个进程中返回同一个产品用户，不能用它冒充两名独立玩家。
- 拿到配置后，从应用正常入口在两台 Windows 电脑、不同网络开桌和加入。双方检查公共状态，再验证已投 20 时加注到 80 只扣 60、对手底牌不会串席、提交后断开重连不会重复扣款，并核对房主交接：交接成功后继任房主应重新发布 EOS 房间；没有交接时，原房间关闭。上述跨设备和交接路径尚未真机验证。
