# Windows Mini 拖动与应用排序增量独立复核 · #991

复核提交 `c675e7965a6eeef89a3036ea4b5b218a9c04a836` 相对 `f693650304255335e8d2640fad018379cecbef71` 的全部四个文件。前序完整翻译复核沿用 `docs/audit/reviews/990-mini-translation-independent.md`。本增量的独立审阅者未编写改动，未调用模型服务。生产脚本 SHA-256 为 `7234a0672b87dada007dfdda23005f4bcf8eba871614c357fb20e208d172bc58`。

- 前一提交的 Windows WPF 原生作业在两个翻译指令回执、键盘菜单及物理长按均通过后，拖动圆心超出 3 个物理像素。旧日志未采集坐标，无法判定当时偏差发生在按下、移动还是松手。WPF 的 MouseEventArgs 从设备读取位置，系统鼠标路径将上个客户端点投影到活动窗口当前的屏幕位置，当前窗口自身移动时存在坐标参考系变化的机会。[失败作业](https://github.com/nehcuh/cmspark/actions/runs/47622972375/job/146001072737) · [WPF MouseDevice](https://github.com/dotnet/wpf/blob/main/src/Microsoft.DotNet.Wpf/src/PresentationCore/System/Windows/Input/MouseDevice.cs)
- `mini-orb.ps1` 396、403、634–650、677–695 行。生产 WPF 程序使用自己的 `Application.Run()` 消息循环。线程过滤器只暂存本窗口鼠标移动、左键按下、松手或双击的 `MSG`；别的 HWND 或其他消息会清除样本。使用时匹配事件类别及时间，仅消费一次，保留有符号的 32 位屏幕点。触笔、系统提升的有笔输入和缺匹配样本沿用原 WPF 路径。关闭窗口时解除订阅。处理函数只读取消息，从未设置 `handled`，没有新动作、凭据、外发或持久化表面。文档将 ThreadFilterMessage 描述为键盘事件，微软 WPF Dispatcher 的实现会在派发所取到的消息前调用 RaiseThreadMessage；产品标准 WPF 消息循环和缺样本回退均已核对。[Win32 MSG](https://learn.microsoft.com/en-us/windows/win32/api/winuser/ns-winuser-msg) · [WPF Dispatcher](https://github.com/dotnet/wpf/blob/main/src/Microsoft.DotNet.Wpf/src/WindowsBase/System/Windows/Threading/Dispatcher.cs)
- 独立运行隔离的 Windows parity 回归 4/4，退出 0。另从原生产脚本逐字提取并在临时 PowerShell 7.7.0 的 C# 编译器中执行 ObserveMouseMessage、AtScreen、MoveAnchor 三个方法，用受控输入和布局替身驱动。9 项选择与回退检查通过，涵盖其他 HWND、错误事件类型、时间错配、有笔输入、已处理消息、二次消费及双击消息。24 组坐标通过，包含 96、120、144、192 DPI，圆心和两种偏心抓取，以及 x=-50215、y=41230 的大坐标。几何控制并不能验证 Windows 桌面的消息投递或驱动硬件。
- `mini-orb-driver.ps1` 245–268、283 行。原来的一次居中快速物理拖动保留，同时增加 `(7,-5)` 偏心抓取。分别核对圆心位移、写盘内容，按第二次保存的位置验证重启。初次移动没有增加等待，不靠放大时限或误差通过。PS 5.1 的 `[Windows.Point]::new`、参数算术、同一对象的 UIA/HWND 与必要的释放清理均沿用既有用法。个别异常只输出合成的测试坐标及 DPI。托管原生机器只代表该 Windows VM 的 DPI、显示器和鼠标配置，未覆盖真实触控笔、多屏跨 DPI 拖动。

## Windows Apps 枚举排序增量

本段复核 `c675e7965a6eeef89a3036ea4b5b218a9c04a836..bcad850e75fda628ccbd2b010d84a976a987474c` 的全部四个文件。冻结后的排序脚本 SHA-256 为 `27f83f1d29a4974efc5821184c698fa63243c5950d6fdfb2ded4c81f81314f15`。核对 `activity-windows.ps1` 的完整差异，保留进程归属检查、被保护路径排除、可执行文件身份散列、名称清洗、窗口状态合并、4096 上限及 Default 桌面复核。显示名称由 `App-Name` 清除 NUL，UTF-16 序数排序使用 NUL 拼接已清洗名称和已去重身份，可区分同名，前缀排在延长名称之前。新实现调用 .NET Framework 已有的 `Array.Sort(Array,Array,IComparer)`，并显式传 ordinal 比较器。[.NET Framework 签名](https://learn.microsoft.com/en-us/dotnet/api/system.array.sort?view=netframework-4.8.1#system-array-sort(system-array-system-array-system-collections-icomparer))

独立喂给前后两个真实生产函数五组输入，包括空列表、单项、20 条混合记录、其逆序及非 Default 桌面。macOS ARM64 PowerShell 7.7.0 离线运行，传相同合成进程与空窗口集合。原始序列化 JSON 和错误类别逐字一致。另用独立算法重算 15 个保留身份的规范化路径 SHA-256、三字段白名单和 UTF-16 序数排列。输入覆盖大小写、同名与前缀、控制字符、组合/补充平面字符、重复路径、名称长度、受保护程序路径和其他会话。使用仓库启动器独立运行 Apps 与 failure-observation 两套，11 通过，2 个 Windows 原生用例按平台跳过，旧源码 LF/CRLF 逆变换摘要仍通过。上述本地证据与 Windows PowerShell 5.1 的真实时限验收分别登记。

**Windows 原生及最终机器回执**：首次检查在前置 #825 PowerShell 应用枚举用例运行 15.026 秒后触发原 15 秒上限，进程报告 SIGTERM，后续 Mini WPF 步骤跳过。这个作业未运行新的拖动夹具。[首次托管作业](https://github.com/nehcuh/cmspark/actions/runs/47625300804/job/146005303698)

最终冻结提交 `bcad850e75fda628ccbd2b010d84a976a987474c` 的整个 Windows-native 作业通过。原始 TAP 记录应用枚举用例 8.230 秒，包含 PowerShell 5.1 的 201/4096/4097 边界和 7 项混合序数控制。Mini WPF 原生用例为 5.496 秒。原 15 秒单次 PowerShell 预算、原生窗口与路由、两种按法、松手位置及落盘重启均沿用上述判据。步骤 25 于 08:16:39–08:16:46 UTC 执行。[冻结候选 Windows 原生作业](https://github.com/nehcuh/cmspark/actions/runs/47626365978/job/146008623418)

源码、独立几何反例和定向 Windows 步骤均已复核。整体 CI 与 Pi 复审单独记账。

VERDICT: APPROVE_WITH_NITS
