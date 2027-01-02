# Windows 开发与失败定位

### Windows 首次导航与元数据（#480、#773）

[主线原生作业](https://github.com/nehcuh/cmspark/actions/runs/53340566355/job/165191869734)的 relaunch 与 inheritance 在首个进程已认证、还没有读取元数据时达到原 20 秒截止。两者都记录了注册顶层导航回调和调用 `Navigate` 成功，后者分别在原生时钟第 26、37 个 250 ms 时间段返回，均未收到首次资源请求的回执。同一文件树的 [PR 作业](https://github.com/nehcuh/cmspark/actions/runs/53336869849/job/165180055367)在第 6、8 个时间段记录首次资源请求并完成读取。原记录无法区分首次导航回调未送达、拒绝与放行，超时原因仍为 UNKNOWN。

Windows #480 测试副本只在首次顶层 `NavigationStarting` 做出原判断、调用 `put_Cancel` 后增加一条观察。沿用站点 16、序号 1，边 2 的 `code` 是该调用的 HRESULT，`present` 只说明目标地址是否匹配。不记录地址，只接受当前认证连接的回执。保留 192 行上限和跨进程去重，缺失回执不能证明回调没有执行。#476 不接收这一行。判断结果、元数据、重启、继承身份、退出和清理仍按原用例各自验证。

### 原生目录选择和 ACP 工作目录（#726）

[Windows 普查](https://github.com/nehcuh/cmspark/actions/runs/53332590368/job/165166364732)在 7,499 ms 后报告此用例失败。第 63 行是测试注册处。公开记录没有给出失败断言，也不能据此认定是选择框、ACP 握手或清理超时。该用例使用原 PowerShell 选择框，与同一机器上已通过的 #476 桌面窗口验收分开计数。

用例首次捕获失败时仅标记当时正在检查的环节。普查在同一批次、同一编译测试文件、固定标题摘要与唯一注册位置上核对一条诊断，只有失败用例才附加 `picker_check`。缺失、冲突或范围外的值均为 `UNKNOWN`。该字段不提供异常文本、路径、命令或权限内容，也不证明具体物理原因。原 120 秒选择框限制、真实选择与取消、严格工作区身份、ACP 子进程目录、权限拒绝和清理要求均保留。

### Windows 工作区选择框的验收顺序（#476、#705）

[主线作业](https://github.com/nehcuh/cmspark/actions/runs/53329953372/job/165157920021)在 45 秒内记录了未绑定回执和第一次选择请求，未收到窗口观察、选择结果或首条原生诊断。连接仍处于已认证状态。同一文件树在 [PR 作业](https://github.com/nehcuh/cmspark/actions/runs/53325597714/job/165144089052)收到全部十条回执。缺少诊断不能证明系统窗口是否显示，也不能确定这一次超时的物理原因。

Windows 测试宿主原先直接进入 `IFileDialog::Show`，驱动消息排在请求之后，依赖模态调用期间继续分派这条消息。提取实际生成的 C++ 分派、驱动和 `Show` 调用点，以惰性边界分别允许和禁止嵌套分派。旧顺序在禁止时进入调用却尚未启动驱动，允许时正常。夹具现在先在同一连接和文档上核对连续两帧的选择编号，将原请求按原期限交回宿主校验，在调用 `Show` 前启动已有的观察计时器。用户应用和 macOS 夹具未改。

这两种分派顺序各做三次对照。临时副本中移除编号、连接、文档、断线、重复与穿插消息校验，丢弃原请求或将驱动移回 `Show` 后均会触发回归。见[调度测试](../companion/tests/desktop-workspace-picker-readiness-705.test.ts)。原生验收仍要求 45 秒内通过真实选择框、目录身份和授权、列出文件、读取内容与重新打开工作区、第二次取消、十条回执和退出检查。

### ACP npm 启动参数回执（#605、#1104）

[Windows 原生作业](https://github.com/nehcuh/cmspark/actions/runs/53304560965/job/165077735343)在 522 ms 后首次读取 `argv.json` 时出现 `Unexpected end of JSON input`。原测试进程直接创建最终文件，父进程一看见文件就解析。新反例在打开文件到写入、关闭之间检查可见性，也模拟写入失败。启动参数、协议就绪和子进程号共用同目录临时文件关闭后改名的逻辑。保留无扩展名启动、同名 cmd、真实 Job、单次读取与完整参数断言，启动等待仍为 15 秒。

### 系统托盘图形与快速对话（#917、#1106）

[左右键实机验收](https://github.com/nehcuh/cmspark/actions/runs/53245232739)都在托盘图标可见性检查处失败。两张失败截图中，Explorer 返回的 40 × 40 图标矩形都在 (760,663) 至 (800,703)。旧检查用 32 像素 PNG 的中心色匹配屏幕，实测命中 0 像素。猫脸中心是渐变色，16 像素 ICO 与 32 像素 PNG 此处颜色不同。改采运行中角标中心 (25,25)，两张图都精确命中 9 像素。保留原 8 像素下限、窗口归属、进程、提示文字、左右键与焦点检查。

### Mini 浏览器就绪与握手（#990、#1104）

[首次验收](https://github.com/nehcuh/cmspark/actions/runs/53236901152/job/164862906804)在 4 ms 内完成 TCP 连接并写出握手请求，5,005 ms 时没有收到 HTTP 升级或浏览器退出回执。日志中的网络服务重启发生在握手超时之后，无法证明超时原因。端口文件只能证明 Chrome 公布了监听地址。

在原 15 秒端口发现预算内，Windows 测试向本次临时配置的回环端口请求一次 `/json/version`。只接受与端口文件中浏览器路径和端口完全匹配的回执，拒绝重定向和其他会话。记录文件出现时间、服务就绪时间与握手结果。后续仍只握手一次，限时 5 秒。保留真实翻译焦点、区域像素和模型调用断言。回归见 `mini-translation-windows-cdp-handshake.test.ts`。

[另一次失败](https://github.com/nehcuh/cmspark/actions/runs/53243906936/job/164885295711)发生在端口发现阶段。没有有效的端口文件回执，也没有进程退出，不能把它归为握手失败或断言是磁盘扫描。原流程在 Mini 启动后才下载、解压及校验浏览器。现将该阶段放在原生窗口和服务启动之前，临启动再次比对磁盘上的可执行文件摘要。只用一个全新配置、一次启动。诊断记录进程创建、配置与 Default 目录出现时间、轮询数和端口文件读取结果，不输出文件内容。原 15 秒和 5 秒时限不变。

### 托管 Windows 的 WebView2 运行时

两个 x64 Windows 验收任务在 checkout 后检查机器级 Evergreen Runtime。低于托管基线 159.0.4402.78 时，安装固定摘要并通过微软签名验证的 x64 安装器，核对退出码和安装后的注册版本。已满足基线的机器直接继续。此步骤只用于 GitHub 托管环境。首次启动应用仍创建独立的新配置目录，原 20 秒内须完成 MCP 表单、两次允许、一次拒绝和持久化检查。

2027-01-02 的 [census 启动记录](https://github.com/nehcuh/cmspark/actions/runs/53270703882/job/164970426637) 在 158.0.4370.61 上再次停在控制器回调前。快照 751 显示环境与控制器请求同步返回，外层分派和最后一次观测发送已完成。截止前未收到业务请求。同一提交在[另一台托管机器](https://github.com/nehcuh/cmspark/actions/runs/53270703882/job/164970426701)完成了三个窗口、两次批准、一次拒绝和持久化。两台机器预装的版本相同，单次观察不能区分运行时、缓存和调度。托管准备脚本更新为微软 x64 Evergreen 159.0.4402.78，核对的是安装包内运行时版本，外层更新器的文件版本是 1.3.329.19。继续验证签名、摘要和注册表版本。两条验收线仍需各自跑完原 20 秒用例。

2026-11-28 的同镜像独立 VM 对照中，预装 157.0.4341.60 和更新后的 158.0.4370.45 环境在准备完成时均有 0 个 WebView2 进程。首次观测到核心 DLL 映射分别在宿主启动后 4.500 秒和 0.449 秒，原 MCP 验收分别在 7.760 秒和 2.617 秒完成。安装同时改变了运行时版本和机器的磁盘缓存，这次对照无法单独归因于版本。早先预装镜像曾在控制器回调前超时，决定交付时仍须看候选和主线两条 Windows 验收结果。[预装镜像](https://github.com/nehcuh/cmspark/actions/runs/46112091737/job/140877652037) · [更新运行时](https://github.com/nehcuh/cmspark/actions/runs/46112091737/job/140877651859) · [微软 Evergreen 分发文档](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/distribution)

#476 的 macOS 工作区夹具有一例在选择与取消均成功后退出 41。XCTest 用时 18.990 秒并通过，10 项业务回执齐全，observer 与 xcodebuild 均退出 0。宿主建立了第二条连接，整个用例在 33.755 秒结束。关闭通道时先撤销能力，再发送最终控制消息，并在 WebSocket 正常关闭帧中标明宿主已撤销。Swift 在原 5 秒重连窗口内只从刚失联的已认证连接接收最终关闭指示。失败投影无法分辨读写回调的先后顺序。[CI 日志与 XCTest 附件](https://github.com/nehcuh/cmspark/actions/runs/44966424916/job/137036378958)

macOS 的 #476 工作区夹具在收到经原生窗口和 nonce 核对的就绪回执后，首个选择框也先查窗口和 sheet 的唯一性。只有查询结果为零时才等待元素出现并重新计数。保留原 45 秒、按钮可点击性、真实选择和取消、工作区绑定及清理断言。失败用例的 XCTest 活动显示，首个窗口和 sheet 的两次存在等待合计约 2.7 秒，开始第二次取消点击时原预算仅余约 408 毫秒。[macOS 失败与活动回执](https://github.com/nehcuh/cmspark/actions/runs/44844411898/job/136660479711)

MCP 原生表单用例复用 #480 已有的固定启动阶段与导航回执，仅在未分发的 Windows MCP 测试宿主编译启用。已认证、已请求窗口但无业务请求，不能区分 WebView 初始化、导航、脚本与消息接收边界；缺失阶段保持未知。原 20 秒、表单/确认/持久化断言及清理仍生效，诊断不改变生产宿主。

MCP 测试宿主的初始化区间另外复用原 #773 WebView API 前后、HRESULT 和 250ms native-first-hook 时钟；共用原固定站点、每站点前八次及总 192 行上限，只在原失败投影附加闭集 BOOT 行。未植入 #480 checker/auth/attach 行为，原 #480 输出不变；API 返回成功不等于导航或业务成功，缺失行不能直接认定某个 API 故障，也不与 Node 时钟相减。

#826 的新增 Windows CPU 快照驱动按构建→运行验证分离：在既有 `testFixtures` 构建阶段使用当前源生成并编译私有产物，编译接受上限由新增测试原设的 20 秒移至构建命令已有的 120 秒；30 秒 case 改为只计运行验证，旧端到端总界限并非不变。负责人在三次实际编译门失败后作此结构裁决，见[裁决与原 DoD](audit/reviews/activity-826-cpu-build-separation-coordinator-decision.md)。两个 Windows lane 均须在构建后执行明确消费者，核当次生成源、输入、目标和完整二进制摘要；缺失、陈旧或损坏直接失败，不现场重编译或跳过。Mac/Linux 保留原测试内 20 秒编译路径；MCP 原生 20 秒、CPU 运行 30 秒、每 exe 6 秒、业务资格、权限与清理保持。该结构修正不认定 MSVC 历史超时的唯一原因。

#826 曾在 `6d42d79e` 通过独立 Windows VM 进行一次明确的 NON_ACCEPTANCE 延迟测量，仅将派生测试的注册时限 20→60 秒，原快照仍按 20 秒截止取样。实际完整业务在 7.964 秒通过，属于非判别结果；未扩大原验收时限。该一次测量入口和脚本现已退役，Release 与 Node 清单逐字恢复原流程；[实际回执](audit/reviews/activity-826-mcp-probe-6d42d79e.md)及[当时源码复审](audit/reviews/activity-826-mcp-probe-glm-source.md)归档保留，不再追加测量。

#826 的临时 CDB 取证入口与四个脚本现已退役。最终 `aad9d65e` 的真实 CPU 工具资格为 OBSERVED／COMPLETE、OK／实际退出码 0，真实解析、分离后 IPC 和 dummy 关闭均通过；随后原 MCP **20 秒**用例在 **10.747 秒**完成全部业务及清理。本次未触发超时、没有目标调用栈，不能据此认定历史 SDK 原因；前四次准备失败仍保留。见[实际回执](audit/reviews/activity-826-mcp-stack-aad9d65e.md)。诊断资格曾将 agent 新设的工具工作窗口 6→120 秒，未改变原 MCP 验收；该临时配置已随入口移除。正常 Release 恢复原流程，仅保留两处已验证的 CPU 安装配置；[独立退役核验](audit/reviews/activity-826-probe-retirement-independent-source.md)与[实际 GLM 源码门](audit/reviews/activity-826-probe-retirement-glm-source.md)已通过，最终发行树 `38a1d6e9` 的正常 CI 已 10 项全绿，三平台预演与正式 v0.8.0 Release 已完成。工具成功或这次业务通过不能抵消原 canonical 失败。

Apps 的 201／4096／4097 条批量边界夹具现用 `List[object].Add` 构造记录后一次转数组，避免 PowerShell 5.1 逐条数组追加的重复复制；所有输入字段、顺序、过滤、重复身份与真实生产者断言保持。仍只调用一次 PowerShell，原调用 15 秒、用例 30 秒及 MCP 20 秒不变。失败时仅保留原错误的整数退出码、killed 布尔值和固定 signal，再原样抛出；这些字段不单独证明历史超时原因。原完整源码 seal 只增加五处精确逆变换，原 d94 摘要与 LF／CRLF 字节契约保持。该测试修正已通过[非作者验证](audit/reviews/activity-826-apps-producer-independent-source.md)和[实际 GLM 源码门](audit/reviews/activity-826-apps-producer-glm-source.md)，`0805bca0` 的真实 Windows producer 已在原调用 15 秒／case 30 秒内以 9.973 秒通过，不将此前失败武断归因于单一物理原因。

NSIS 的停止宏在系统原生 PowerShell 可见时从 `Sysnative` 启动，否则使用原系统目录。宏仍同步等待同一个停止脚本，并检查失败回执。原 30 秒、目标进程停止、相邻安装及无关进程存活的断言仍有效。一次托管对照从宏进程启动计时，原生子进程于 3.152 秒退出，WOW64 子进程于 6.091 秒退出，两组都完整通过。此前的超时记录停在 `exec-enter`，其中还不能确定 PowerShell 是否已进入脚本。[失败日志](https://github.com/nehcuh/cmspark/actions/runs/44842082011/job/136652689285) · [托管对照](https://github.com/nehcuh/cmspark/actions/runs/44843930101)

LOCAL／ARCHIVE／TERMINAL 的未分发 Windows 原生夹具现有显式的初始标题栏选择契约：Node 入口仅允许 GitHub 托管 Windows 环境，原启动前台汇合只增加至多一次自有标题栏 move/down/up。检查可见／非最小化／启用、当前 PID 与 root HWND、物理坐标和虚拟桌面边界、HTCAPTION 及实际命中；每线程 DPI 上下文必须恢复。尝试围栏在系统调用前设置，只有完整三项插入并恢复 DPI 才完成，短输入、拒绝和迟到激活不重试／不开表单；之后重核文档／连接／控制器身份与原实际前台条件。这明确改变夹具初始输入，不改变产品、macOS、键盘控制器、启动器环境或权限；命中检查与 SendInput 并非原子 HWND 绑定。原 20／45 秒及全部确认、PTY、业务和清理断言保持。Dialog 同批只在已有回执增加 terminalAttempted 布尔值、最多 6 的 openReplyAttempts 和最多 4 的 sendRequests；尝试不表示送达或业务接纳，第三次用户 ACK 丢弃路径保持。设计与[非作者源码核验](audit/reviews/activity-826-initial-owned-input-independent-source.md)、[实际 GLM 源码门](audit/reviews/activity-826-initial-owned-input-glm-source.md)通过；`a4ddaf13` 的实际 Windows SDK 编译、两路原 MCP 和 interaction12 已通过，完整普查 9572 PASS／67 SKIP／0 FAIL；见[实际回执](audit/reviews/activity-826-shipping-a4ddaf13-ci.md)。该轮旧 CI 消费者失败已保留历史记录；修复后的精确 PR `7bbda8f9` 与主线 `38a1d6e9` 完整检查均已全绿，见[正式主线回执](audit/reviews/activity-826-main-38a1d6e9-ci.md)。

同批已迁移真实 CI 消费者：根目录 `scripts/tests/native-join-observation-788.test.cjs` 的生成器密封先执行已审的显式初始输入行为逆变换，再执行原观察逆变换，历史摘要不变。其 VM 消费完整当前生成的 wrapper，补齐尝试／完成状态及受控系统输入叶，不能剥掉新分支或回退旧生成器来判绿。原 30 项（含 macOS 关闭和 ACP 检查）保留，另加短输入／DPI 恢复拒绝、重入、过期身份和不可重试控制；同一官方命令旧 23 PASS／7 FAIL，修复后 32 PASS／0 FAIL／0 SKIP，已通过[非作者](audit/reviews/activity-826-native-join-consumer-independent-source.md)与[实际 GLM 源码门](audit/reviews/activity-826-native-join-consumer-glm-source.md)。这些源码控制随后由精确主线 `38a1d6e9` 的实际 Windows 编译、完整交互与普查通过补齐，源码结果与平台结果分开记账。

聊天范围的未分发 WPF 夹具以一次受限 OS 点击替换原 `Activate`／`Focus` setup，模拟用户先选中自己的聊天窗口。这是夹具输入契约的改变，不是真人批准，也不改变产品的被动采集。每个新主窗／独立窗只在渲染后派生只读文本框内点，核当前布局、实际 WPF 命中、native root HWND 与本进程 PID 后发送一个 move/down/up 批；遮挡或资格失败即零输入，不抬窗、不重试。只有完整插入后才开启成功围栏，ready 仍须满足原真实前台及键盘焦点条件；短输入后的迟到事件不能发布 ready。命中检查与系统输入并非原子 HWND 绑定；精确主线 `38a1d6e9` 的实际原生业务和清理已通过，原 10 秒收据和 180 秒用例门不变；五款聊天软件的具体版本与权限组合仍未逐一现场认证。

`d94d5db5` 的真实 Windows 失败暴露了诊断丢失：Scope setup 将 12 类受控异常合并为单一类型，Apps 所有回执等待共用一个超时标签。现只在原失败中保留精确白名单原因（其它为 UNKNOWN）与六个固定调用阶段；Apps 沿原 GUI 生命周期最多记录六个 first-once 正历史点，并在原 child close 后投影固定 GUI／headless 目录。原类型、成功围栏、API、输入次数、10／90／180 秒及完整业务／清理保持；缺失点不证明事件未发生，不从相位或原因类推唯一 OS 根因。该有限改动已通过 19 项实际源码控制、[非作者复审](audit/reviews/activity-826-activity-failure-independent-source.md)与 [GLM 源码门](audit/reviews/activity-826-activity-failure-glm-source.md)，其后精确主线 `38a1d6e9` 的实际 Apps／Scope 业务、原 19 项源码控制及全部活动 28 项均已通过；历史未知原因保持 UNKNOWN，不重置历史轮数或扩展观测框架。

终端原生验收先拒绝不受支持或非 CI 宿主，再取得共享桌面租约，随后才读取并核验运行数据目录；前一用例若已 retain，未确认清理前不会主动释放该租约，具体 owner 和子进程的完成仍须按原回执核对。原路径、目录身份、环境过滤、45 秒及业务断言不变。受控并发反例证明旧检查顺序可能读取前一用例的临时目录，不证明某次实际拒绝的原因，也不解释更早的窗口无回执超时。

Windows 打包的 PS1 资源以当前 `companion/src/host-use/win/scripts/` 为准；普通 TypeScript build 不会刷新旧 dist 副本。ZIP 打包及 NSIS 编译前须核完整文件集合与逐文件原始字节，不能用“目录非空”代替完整性。独立诊断包能枚举窗口不证明正在运行的 Companion 已加载同一资源；现场缺文件也不能单独归因于某次 CI 产物。

归档原生验收的首错观察仅在未分发夹具中区分固定脚本、renderer 和 Windows 分支编号；经原已认证通道锁存首个编号及原失败类别。组合 guard 编号不区分内部每个条件，缺失观察保持 UNKNOWN。原失败、真实按键、20 秒、退出码与清理断言不变；其它测试宿主和生产源码不增加 hook，也不把观察当作历史根因或修复成功。

Windows OCR 原生预检 (#780) 仅在原来那一次调用上使用可逐字节还原的测试脚本变体；产品 `computer-ocr.ps1` 不变，不增加语言探测、第二次 OCR 或预热。原 Node 15 秒和用例 90 秒时限、argv、环境及全部业务/身份/清理断言保留。观察只投影固定子进程数值/布尔/信号枚举、输出字节数，以及脚本自身 Stopwatch 的 250ms 阶段 bucket 和捕获异常的数值 HRESULT；不输出原始命令、路径、正文或异常文本。脚本与 Node 时钟不能相减，最后阶段只约束未完成区间，缺失/损坏观察为 UNKNOWN；成功调用的 stderr 未由原 runner 返回，明确记 UNKNOWN。原结果与错误对象保持，观察写入或投递失败不能覆盖它们。

Windows #480 的额外观察只编入未分发的 inheritance 与 visual 测试宿主；reconnect/relaunch 实际共用 visual 二进制，只有 inheritance/relaunch 用例投影这些行。同一 native 首 hook 时钟以 250ms bucket 记录原 checker、WebView2 API 与回调的有界 entry/return，使用原已认证通道发送。relaunch 两个进程的行可能合并、去重，不能归属某次进程；等待首次 metadata 的失败也不能写成重启清理失败。返回 HRESULT、收到回执或缺失阶段均不能替代 metadata、完整用例或真实进程清理；不跨钟域相减，原 20 秒保持。Linux #758 的测试副本仅投影真实窗口栈与逐窗口拒绝类别；空应用列表本身不能区分空栈和全部拒绝。

#480 验收协调器（仅测试夹具，Windows 与 macOS 共用，无原生改动）另记协调器侧节奏：进入受控验收动作即启动单一 Node 单调时钟，把租约取得、首次/第二次启动返回、首次/第二次认证、首次 AUTH 与 store 读取、协调器主动断开或关闭、分支完成这组固定检查点的首次出现各投影为 250ms bucket；截止与成功回执同时附协调器通道看到的连接、hello、authenticate 尝试次数（有界计数，不含帧、proof、能力或端点）。两份 20 秒 reconnect 截止回执字段完全相同：[48224812157](https://github.com/nehcuh/cmspark/actions/runs/48224812157/job/148033753560) 之前的 visual 用例 19.19 秒，[48232237836](https://github.com/nehcuh/cmspark/actions/runs/48232237836/job/148058663876) 之后的 relaunch 用例 11.39 秒且其 native 行里 Navigate 之后的首个资源请求落在 bucket 44（已保存日志的常规范围 5–17）。现有回执分不清首段生命周期过慢与重连后未认证；该观察只区分这两类，不与 native 首 hook 行相减，不是成功回执，也不能据此认定某个 API、引擎或安全软件原因。原 20 秒、身份、授权、拒绝条件与清理断言不变。

原生确认验收的有限观察只编入未分发的 Windows local/terminal 测试宿主。每个原确认请求序号分别记录首次固定阶段/原拒绝谓词及各自时钟的 250ms bucket；server-send 返回不是 native 收帧，确认窗创建不是 foreground/用户决定，跨两个钟域不能相减。测试夹具可逆还原完整生产源码，原断言、权限与 45 秒截止不变。Windows census 将 `D476_NATIVE_CONFIRMATION_PHASE` 按原测试 title hash/注册位置/唯一诊断关联，未观测、歧义及未覆盖阶段仍为 UNKNOWN；新增观察本身不证明修复了历史超时。

Windows 原生宿主的 owner-death 是异常孤儿回收路径：在原 SYNCHRONIZE parent HANDLE 已实际 signaled 后，只终止当前宿主并保留 exit1。未知其它线程状态时，`ExitProcess` 的 DLL detach 可能争用被终止线程持有的锁；该路径使用 `TerminateProcess(GetCurrentProcess(),1)`，避免执行 DLL detach。正常 UI 关闭流程不变。测试仍须等待同一 native HANDLE signaled、核 exit1 和原文件锁/字节，不能把调用终止 API 当作已退出；pending I/O 仍可能影响退出。源码模型不证明历史超时就是 DLL 死锁。接口依据：[ExitProcess](https://learn.microsoft.com/en-us/windows/win32/api/processthreadsapi/nf-processthreadsapi-exitprocess)、[TerminateProcess](https://learn.microsoft.com/en-us/windows/win32/api/processthreadsapi/nf-processthreadsapi-terminateprocess)。

同时编译 Node 与 DOM 类型时，Windows Job 的 cwd 使用从 `node:url` 导入的 URL 构造器收窄；不依赖可能由 DOM 声明合并的全局 `URL`。字符串与文件 URL 仍走原路径规范化及所有权检查。

安装器与 ZIP 卸载的进程查询先以固定两名称 WQL `-Filter` 请求 `node.exe` 或 `cmspark-agent.exe`，随后仍执行原完整 Name／ExecutablePath／安装目录和系统 Node 首脚本／模式检查。不得把安装路径拼进 WQL 或以过滤替代所有权检查。NSIS 观察器须匹配真实查询全文，并保留整脚本 BOM／CRLF 字节逆变换。`cim-enter` 在命令调用前，未出现首行不能区分命令解析、查询初始化或 CIM 内部等待；过滤不保证 provider 内部免全扫描，也不证明历史超时根因。原完整 Windows stop／sibling 存活验收及 30 秒上限保留。接口依据：[Get-CimInstance 5.1 的 Filter](https://learn.microsoft.com/en-us/powershell/module/cimcmdlets/get-ciminstance?view=powershell-5.1)。

Windows 继承验收须区分句柄数值槽位与内核对象身份：`GetHandleInformation` 成功只能证明当前槽位有效，不能证明它是父进程的原 protected pipe/process。#480 sibling 夹具在恢复 suspended checker 前，由父进程以不可继承、零访问权副本及 `CompareObjectHandles` 核三份原对象，raw exit mask 与 identity mask 分开保存；真实泄漏、缺少／UNKNOWN 身份、checker 或 cleanup 失败仍拒绝。源码受控反例不认定历史失败槽位的实际对象，历史原因保持 UNKNOWN；原生门禁、权限、原累计时限均不删改，也不重置旧诊断上限。官方接口依据：[GetHandleInformation](https://learn.microsoft.com/en-us/windows/win32/api/handleapi/nf-handleapi-gethandleinformation)、[CompareObjectHandles](https://learn.microsoft.com/en-us/windows/win32/api/handleapi/nf-handleapi-compareobjecthandles)。

跨 Node／Framework 的同一文件须核双向 access/share 兼容。Node lease 的 `wx+` 即使共享 Read/Write/Delete，Framework 默认 `File.ReadAllText` 仍只共享 Read，会拒绝现存写句柄；读取者的 share 必须允许已有 access，不能提前关 owner 或放宽权限掩盖。#723 Job CPU fixture 的修复保持 Read access、显式 ReadWrite|Delete share 和后续原 nonce/claim 校验；真实 Windows 还验证旧读的精确 sharing violation。惰性共享模型／原厂源码链不等于已观测某次 CPU 内部异常，也不等于 native 窗口身份成功。原厂依据：[Framework StreamReader](https://github.com/microsoft/referencesource/blob/ec9fa9ae770d522a5b5f0607898044b7478574a3/mscorlib/system/io/streamreader.cs)、[CreateFile 的双向共享规则](https://learn.microsoft.com/en-us/windows/win32/api/fileapi/nf-fileapi-createfilew)。

适用于 coding agent 和贡献者。先按当前 Issue 的原始 DoD、精确 head/main 和实际失败阶段定位；历史 Windows 红灯不是同一个系统根因。本文是已有调试、隔离与验收纪律的短入口，不新增模型、全仓重测或平台前置门。测试地图见 [TESTING](TESTING.md)，开发约定见 [CONTRIBUTING](../CONTRIBUTING.md)。

Windows 终端原生夹具须将首次表单安装与同一 HWND、GWLP_USERDATA、文档代数、连接 epoch 和 WebView 的实际可见前台状态汇合；收到 `desktop.window` 或 DOM focus 不证明已获系统前台。文档就绪现场检查覆盖先激活的顺序，原窗口 `WM_ACTIVATE` 经默认处理后的检查覆盖后激活；安装请求仅一次。启动后的每次输入和 COM 回调仍按原前台守卫立即拒绝，不排队等待重新获得焦点。系统始终未授予前台时，原 45 秒验收必须失败；源码 CPU 排程不等于历史失败归因或原生通过。接口依据：[WM_ACTIVATE](https://learn.microsoft.com/en-us/windows/win32/inputdev/wm-activate)、[SetForegroundWindow](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-setforegroundwindow)。

## 系统化调试：先亲证，再改动

1. **复现**：固定 commit/tree、运行命令、cwd、Node/依赖、编译源与产物，找到最小真实 producer/原 callback。先核复现输入有效；无法复现就写 UNKNOWN，不修猜测。
2. **观察**：写清 expected/actual，保存原错误、stack、退出码、signal、阶段及 setup 失败。公开共享只用已允许的有限投影；不读取或传播凭据、cipher、恢复明文或私人业务。
3. **假设**：一次提出一个可证伪原因，明确哪条新观察可以否定它；最后阶段、空输出、注册行号、超时或取消都不是根因。
4. **隔离**：用实际源码/实际 payload 的最小受控实验只改变一个变量，保留正负结果。区分夹具、操作器、产品和原生行为，不用手写 shadow 实现代替真实分支。
5. **修复**：亲证后只改原因；保留原拒绝、身份、权限、错误优先级、时限和清理。邻近但无关的问题另记，不顺带重构。
6. **验证**：原反例修前 RED、修后 GREEN；对必要的最小惰性/CPU 复现共核三次，并找同类消费者。**三次不是三次 CI、桌面操作或真实外部调用，也不是全套测试三遍。** 不可安全重复的动作按已批准的真实验收路径执行，并说明证据限制。

## 按改动边界做预检

- **路径与换行**：宿主路径用相应 Node path API；固定 POSIX 的虚拟 FS 则全链使用 posix，不能混宿主 win32。路径相关 producer 覆盖 source/compiled 布局、win32/posix 与误导祖先目录；先辨 `resolve`、`normalize`、`realpath` 的真实职责。Windows 8.3 短名／长名需在同一已声明的 canonical 域比较；JS `realpath` 与 native binding 的实际行为不能凭名字视为相同。保持严格身份断言，不以去盘符、大小写折叠或模糊路径匹配代替。源码提取器喂原 LF/CRLF 两种字节，严格边界不删；checkout、TS printer、模板字面量各自的换行不能混成一次全局归一化。
- **真实契约与消费者**：fixture 来自实际返回/序列化；负控先查当前 dispatcher、role/token/owner API。修改函数、闭包、helper 或 workflow 时用 `rg` 查 import 之外的 readFile/AST/VM/字符串消费者，跑真正受影响 family；不能为过期 fake 删除产品保护或旧安全断言。抽取 return 的动态函数也必须绑定该语句实际使用的平台变量与模块 helper；AST 找到语句不等于执行闭包完整。
- **编译与工具闭包**：使用本次工程的实际 tsconfig/include、ambient shims、文件名、cwd 和 Node 版本；selected 零诊断不冒完整项目通过，诊断为零也不等 emit 成功。从实际 package/lock 核 helper、版本、argv、输出/参数预算；部署完整所需 package scope（含 package.json、相对资源、类型），不只搬 trace 中几个 JS。无关已通过机器按精确输入复用。
- **夹具与操作器**：在 import 应用前设独立 test-owned DATA_DIR，沿用 [preload](../companion/scripts/test-data-dir.cjs)；不改 HOME、不接触 live config，不继承 provider/key/proxy 全环境。保留原 runner 必需的 Windows 允许变量。先核 driver 语法、入口、cwd、目录 UID/ACL、依赖、输出可写性、guard 和真实包路径，再启动；setup 错误保留但不计产品 RED。不靠逐次失败无限加 allowlist。
- **字节与语言语义**：真实 TS 字符串先解码/编译再分析反斜杠，不能数工具展示的转义。中文文件内容与 stdout 编码分开；UTF-8 分块、非 UTF-8 与 stderr 均据真实字节/声明判断，不猜 GBK或更改系统代码页。PS 比较规则、C++ 字符串/SDK 参数所有权必须按真实语言；保留实际 MSVC warning/UTF-8 选项，不压警告换绿。
- **原生身份与生命周期**：请求 Activate/Invoke、收到 ACK 或文件存在，不等于实际前台/效果/完整 ready。固定 owned PID/TID/HWND/对象身份与同次请求；数字 HANDLE、MainWindowHandle、标题或字节相同不独立证明所有权。ready JSON 完整发布后才可见；成功终态、exit、stdio close、cancel 与 cleanup 分开。槽和共享桌面 lease 保留到真实 close/teardown，不能用 UI closed 或 timeout 提前释放仍存活的 worker。ACP 清理按同一 ChildProcess 对象在 spawn 时记录的实际 close 判断；退出码或退出信号本身不代表 stdio 已关闭。已实际关闭后再请求清理不会等待一个丢失的未来事件，原 2 秒加 1 秒的有界拒绝保持。
- **64 位文件身份**：`lstat` 与打开后的 `fstat` 比较 device/inode 时，两端都使用 `{ bigint: true }`。不同的 64 位值转换成 JavaScript Number 后可能相等，不能据此放行替换文件。正控须允许相同的大整数身份，负控须在读取 transcript 前拒绝不同身份；保留真实文件替换回归。CPU 精度反例不独立证明某次远端失败的实际文件 ID。

以上只按本次影响选择必要证据；不是要求每个文档或普通改动执行全部原生/全仓测试。

桌面 host 的有意关闭与暂时断线分开处理：仅已验证的 `desktop.close` 与 owned `WM_CLOSE`／`WM_DESTROY` 在清理前锁存关闭状态，网络线程看到后不再发布 offline 或重连。暂时断线仍保持原 5 秒重连及未 ready 的 exit41。源码提取 CPU 对照只能证明这类关闭竞争可达；若 UI 关闭消息尚未派发，关闭状态尚未设置，不能据此解释历史第二连接。真实 Windows 原生回归继续要求单连接与原 45 秒上限。选择器夹具只操作同次 retained dialog、nonce、owner、UI thread 与真实 Cancel 按钮，不把 `Close` 的 SUCCEEDED 或观察回执当完整用例通过。

通道主动关闭先撤销该 host 的能力，再向本次拥有的已认证连接发送最终 `desktop.close` 并正常关闭连接；同步撤销监听器不会提前终止这些连接。直接 registry 撤销、未认证连接和其它 host 仍沿用原拒绝；重入关闭只清理本次标记，不能移除外层关闭标记。原生验收必须亲证单连接和真实 exit0，源码或按钮回执不能替代。

## 已证类别的公共仓库案例

这些回归载体可直接读源；它们不解释其它 UNKNOWN 的 Windows/原生失败。

| 已证类别 | 公共代码案例 | 要保住的验证目的 |
|---|---|---|
| 编译目录的正斜杠判定漏 Windows | [#464 fixture 路径](../companion/tests/github-comparison-464.test.ts) | source/compiled 都读取正确原 fixture，不去盘符或把 hint 当实际路径 |
| LF 提取留下 CR，末尾边界错位 | [#476 native receipts](../companion/tests/desktop-native-receipts-476.test.ts) | 原完整 callback 同时核 LF/CRLF，保 primary failure 与所有 cleanup |
| exists 时 JSON 尚未写完 | [#605 protocolFixture](../companion/tests/integration/cross-os-process-605.test.ts) | 独占 pending 写完/关闭再 rename；实际写失败不宣布 ready，不吞 parse 错误 |
| 8.3 短名与原生返回长名落在不同断言域 | [#726 原生 picker 回归源](https://github.com/nehcuh/cmspark/blob/a4bbb5754b1264dc1f9627dba168d1d873328cb1/companion/tests/workspace-picker-windows-native-726.test.ts) | 已核该次真实 OK／绑定后严格路径断言失败；不能把 `fs.realpathSync` 等同 native canonicalization 或放松最终同根断言 |
| fake 缺新增角色查询，首错污染后续 token 计数 | [postauth dispatcher 回归](../companion/tests/acp-postauth-id-563.test.ts) | 补真实只读接口，保 worker/foreign/replay 与单次 token 断言 |
| 文件正常但管道解码不可判定 | [#731 字节 producer](../companion/tests/shell-output-encoding-731.test.ts) | 精确声明才解码，不明就标注；CPU 字节 seam 不能冒真实 Windows echo/type |
| 列档程序随 runner 镜像更换，条目路径分隔符不同 | [Windows ZIP 断言回归](../scripts/tests/release-zip-listing-windows.test.mjs) | 同一归档、同一列档程序只换分隔符即复现首败；缺资源、读不到列档、没有列档程序各列其名，77ab19f5 的首败文本逐字保留 |

Registry／#732 已认识过 8.3 差异，但未把这个已证类别升级为共享路径预检，#726 再次遗漏；修单个 fixture 后还须检查同类实际消费者。本例是已认证的强证据，不解释 #725 worker 长 pending 或 #735 原生未知原因，也不声称所有 Windows 失败同根。

[Release 48328688590](https://github.com/nehcuh/cmspark/actions/runs/48328688590/job/148395850005)（77ab19f5）的 Windows ZIP 断言只打印一行 `Checking` 后退出 1；同一提交 Build installers 的 Windows x64 归档（artifact 16297863978）并不缺资源，含 36 个 `host-scripts-win/*.ps1` 与根目录 `qwen-vl-worker.py`。镜像 20261207.335.1 的 Git for Windows 2.56.1.windows.2 不再带 `usr/bin/unzip.exe`，断言改由 7-Zip 列档，而 `7z l` 在 Windows 打印反斜杠路径（[48363656303](https://github.com/nehcuh/cmspark/actions/runs/48363656303) 的列档普查在真实 Windows 上读到 CRLF 行、反斜杠路径）。runner 当时还同时分发上一版镜像 20261129.326.1（Git 2.56.1.windows.1，带 unzip），旧文本在那上面通过，同一提交因此时过时不过。同一归档、同一 7-Zip 26.06，只切换分隔符这一个变量，旧文本在反斜杠下退出 1、正斜杠下通过。旧文本对缺资源与列档失败输出相同；修正后三类分别报错，两类资源的断言要求不变。回归由 CI 的 ubuntu `build` 任务经 `test-package-gates.sh` 运行（替身列档程序，加上该主机已有的真实列档程序），并在 Release 的 Windows 打包任务上对该 runner 的真实列档程序运行。

## 收敛与交付边界

- 每轮先绑定官方 head/tree/run/attempt、完整批次与实际终态。多段 TAP footer 要分别累计；PASS、FAIL、CANCEL、SKIP、INCOMPLETE 分开。普通 exit0、上传成功或某一阶段通过不等整个原生 case 成功。
- 两位真正非作者的互盲源码意见、CPU/ARM 和真实原生验收各有边界；都不相互替代。原生 DoD 必须在精确新 head 的真实 Windows 与所要求 main 路径上验证，不以 macOS/Linux、VM/DOM、编译或旧 head 代替。
- 不靠延长 timeout、sleep、重试、skip/COE、弱断言、权限放宽、恢复焦点或无变化 CI rerun 消红。若需要改变实验/合同，先陈述已证缺口和原 DoD，由负责人裁决；新的观测字段也不能无限按轮追加。
- 同一问题最多三轮修复/复审，之后负责人缩小或重想方案；换目录/packet 名不重置轮数。首轮读完整差量，之后仅核受影响增量，复用字节/输入未变的有效意见与机器；NIT 不触发新 CI，不追加第三/第四必需模型。

## 新增依赖和窗口状态的短检查

- 修改生产函数依赖后，检查删除 import 后执行函数的 VM/AST/readFile 消费者。真实依赖须同时进入消费端 import 和 VM globals；只跑被修改函数的测试会漏掉旧消费端的 ReferenceError。#723 的 `transient-rate-feedback-730` 回归保留了这个失败。
- 前台就绪必须核最后一个可能改变激活的操作。WPF 最小化会调用 SW_MINIMIZE，API 允许激活下一顶层窗口；先激活另窗再最小化不能证明最终前台仍是另窗。当前修复候选只调整原操作顺序，CPU 正负控不冒真实 Windows 验收，也不证明历史唯一原因。禁止补救焦点或放松前台断言。
- 首条 worker 消息的 schema 与终止路径先查真实 producer：font-cache 消息没有 `ok` 字段，observer 的 false 不等字体失败；`finally` 主动 terminate 后的非零 exit 也不单独证明崩溃。冷启动耗时的物理原因未证实时保留 UNKNOWN。
- 原生编译的退出码必须绑定实际已终止进程。#723 的真实前置在读取未设置的 `$LASTEXITCODE` 时拒绝，不能初始化 0、猜 compiler 成功或把十余秒解释成 timeout。需要明确原 compiler 的启动／等待／自身 ExitCode，连同下一 executable 消费者审计，保原 flags、stdout、摘要和拒绝。跨 PS 版本的公开源码不证明实际 GUI／PATHEXT／ShellExecute 分类；好／坏源码控制必须用同固定编译器得到真实 0／非零，泛异常不是有效负控。
- 编译同族审计必须沿实际 controller 找到嵌套 builder 的每个 `/main`。Job wrapper／CPU 共用循环时，第一项失败会遮住第二项；前置正控编译实际两份源，负控分别缺失第一、第二 Main，并核对应目标的真实 Int32 非零，第二项负控还须保第一项真实 0。只编译不执行，保原 flags 与真实控制；first-identity 固定编译按下面的明确批准拆分，原生运行／清理45秒及后续门保留；这不定位当前 UNKNOWN 的原生失败。
- 原生 controller 的首错须覆盖同步前置、Promise 和异步事件回调；仅保留 child 退出码或 TAP 字节数不能定位谓词。固定 fd3 的首拒、独立 abort 未决集合、completion／cleanup 有限回执只用于诊断，最多捕获 4KiB，洪泛后继续 drain，不改变原退出；PASS 完成也会 abort 测试 signal，只有实际 Node:test 顶层 timeout 类型可判超时。源码坐标绑定明确原版 SHA；共享 lease 内部不可见细节保留 UNKNOWN，不能用最后阶段猜首因。失败时只上传 owned gate-summary.json 有限投影，绝不上传 raw/profile/凭据。
- 重建子进程环境时须核后续真实消费者。固定 CFT155 支持的 Native Messaging legacy 分支需要 ComSpec；Chrome Job 只从同 admitted SystemRoot 派生 System32/cmd.exe，不能复制任意父 ComSpec、扩 PATH 或强制 direct feature。六字段排序／UTF-16 双 NUL 和原 CreateProcessW 不变；源码降级正负控不是 C#/Windows 执行，也不证明当前实际 feature/policy 或首错。

## Chrome 原生 DTO 与完整集合证明

同名或说明中同称 UUID 的字段不保证同一序列化形状。先逐字段追固定版本的实际 producer → serializer → consumer，再生成正负 fixture：Chromium 155 的 contextId、documentId 与非 tab Port.sender 分属不同域，不能手工拼成一个不存在的“完整回执”。原生枚举的完整集合也不能在计数前丢掉旧候选；两个未知 profile 的相等不是已知同源正证。源派生 CPU 控制仍不是浏览器实测，也不解释所有历史 UNKNOWN；变更后的原完整业务和真实原生门继续保留。

## Node22 Windows pipe 类型与实际源码消费者

Node22 的 `Stats.isFIFO()`／`isSocket()` 在 Windows 上会固定返回 false，不能据此认定 `fstat` 得到的 fd3 不是管道；同版 libuv 会将实际 named pipe 的 mode 标为 FIFO。有限观察器只接受整数 mode 中真实 S_IFMT 对应的 FIFO／已导出的 SOCK 类型，继续拒绝普通文件、目录、字符设备与未知类型，不按平台无条件放行。可选常量未导出不应在 fixture 中手造；源派生正控应执行实际安装 Node 的 Stats 函数并保持 Windows FIFO 正控必需。参考 [Node22 Stats 实现](https://github.com/nodejs/node/blob/v22.23.2/lib/internal/fs/utils.js#L539-L545) 与 [同版 libuv fstat](https://github.com/nodejs/node/blob/v22.23.2/deps/uv/src/win/fs.c#L2200-L2220)。这是此次新增观察器回归的因果修复，不是历史窗口身份失败原因的证明。

修改实际函数的依赖时，须找全提取该函数的 AST／VM 消费者，不能只验证改动附近的 switch。`handleStateChange` 加入 bridge 断线消费者后，历史连接测试必须显式绑定这个惰性接口，并用真实函数调用次数证明断线通知；原历史、聊天、owner/request/selection 断言不能删除或放松。只读源合并无冲突与类型绿都不能代替这类实际消费者执行。

## 长 CI 的反馈与桌面隔离（#750）

先用连续实际 job/step 元数据分开“在哪一步失败”和“这一步内部为什么失败”。2026-10-21 的20个不同 revision 样本为 Windows10FAIL/10PASS，中位约26.5分钟；18次执行到完整 census 的中位约17.2分钟。这不是固定版本 flake 率，也不能据此把新功能验收错误称系统根因。

CI 的 Windows canonical 与 directed native 使用两个独立 fresh hosted VM，原生动作在各自桌面内仍串行，原 lease/close/身份／预算不变。两路都必须成功；新增 job 不能只凭旧 check 通过而省略。canonical 保全原 npm test／封存，native 自己安装 frontend、执行原 stage:win-scripts 并构建全部必需 fixture；不要借另一 VM 的副作用、已注册窗口、缓存可执行文件或路径当准备正证。末尾被动模块诊断仅观察 canonical sealed baseline。

源码／YAML／LF-CRLF／真实返回契约应在慢原生门之前跑受影响 CPU 控制，避免花半小时才发现确定性夹具错误。下载缓存恢复放实际安装之前，键覆盖两端锁；保原安装和供应完整性。相同 tsc 入口不等于相同输入／输出，未有完整编译闭包等价就不删。分 VM 可缩短关键路径但增加总 CPU／下载，报告真实 head/main 两项成本；不延时、重试、skip/COE 或增加同桌面并发消红。


## 命令 ACK 之后仍要传播 transport 终态（#723）

CDP target／context 的事件等待不能只依靠命令 pending Map：初始 getTargets／Runtime.enable 已 ACK 后，Map 可以为空，socket close 仍须拒绝独立事件等待者；已有 closed 入口不能再发命令，成功与 abort 应退订。用真实完整类及原 reason／并发／迟到事件反例验证，保持原时限和清理。此源码缺口只证明一类错误会被最终 timeout 掩盖，不证明历史 Windows 的 transport 曾关闭；不要因此猜 flag、复活旧 worker、延预算或以 CPU 冒原生。

## 工作流移动也会影响未改过的测试消费者（#723）

拆分 Windows lanes 后，读取 YAML 的旧 companion 测试仍可能要求“原生身份门在 census 诊断之后”。测试文件本身未改，不代表它不受影响：须沿实际 readFile/AST 消费者运行完整 family，并检查两条执行路径的最终条件和顺序。此前本地预检因缺少 owned 夹具目录未执行的八项，不能据此当作“无关”；补齐原夹具环境并保留旧失败，再用原 callback 亲证修正及错误顺序／错 lane 负控。不得靠删除断言、泛忽略新增 step 或跳过原生门消红。

## 明确批准的编译／原生测量拆分（#723）

编译和身份 await 共用45秒、最终落在 registrar，只证明最终等待点，不证明编译或 registrar 的历史物理原因。用户明确批准同次固定源码 build-only 最多120秒，再进入原运行与清理45秒；这是成功测量边界的扩大，不称旧预算未变或冷启动。必须等待两个真实 compiler-helper close、锁存超时并 drain，拒绝晚成功；同次源码／FD／摘要／nonce绑定交接，真实 FileAttributes 非 reparse 核验在绑定 FD 内，不能借缓存、旧注册产物或 CPU 绿代替真实 Windows。其余门和零重试保持。

同次交接的限额必须在第一次 body read/hash 前检查，不能扫描完再拒绝。新编译 callback 的失败也须等实际 child close，不能把 error/exit 当作 stdio 已关闭。写入自有目标时，Windows 只保证最后写句柄关闭后的时间戳正确；保写 FD 的 inode/dev/mode/nlink/size 和完整摘要，close 后再绑定只读 FD 的时间戳，不能泛忽略文件身份或内容变化。此次原源码 CPU 反例不是历史原生失败原因；依据：[Microsoft File Times](https://learn.microsoft.com/en-us/windows/win32/sysinfo/file-times)。

工作流新增 `node --test` 参数时，也要搜索原命令里的测试路径和 parsed-YAML／整段命令合同；只搜索本次改动的模块文件名会漏掉这些消费者。#755 的首次 Ubuntu 早期 NSIS 步骤实际因精确 cockpit 命令差量未同步而拒绝，未进入原生，不能称 Windows 失败或下载根因。只允许本次精确新增的测试参数，补缺失／重复／替换负控，原历史 pin、lane、环境和失败上传约束保持。

### #723 one bounded phase observation (human-approved cap exception)

The remote first-identity gate may emit optional closed phase buckets on its
existing finite pipe. Runtime stages 1–9 mean entry, prepared-stage complete,
server ready, CPU close, Job started, observer ready, registrar invocation,
first registrar ENTRY, and actual registrar close. Buckets are monotonic elapsed
250 ms intervals (0–180) within the existing runtime; they are coarse observations,
not an extension of its 45 seconds. Registrar checkpoint buckets use their own
process-relative clock; never subtract the two clock domains.

Only the explicit hosted-Windows gate opts into registrar ASCII checkpoints:
ENTRY, root/record, views, binary pin, JSON, flushed files, registry readback,
terminal after disposal. They include no path, ID, PID, hash or error text. At
most 16 lines, 64 bytes per line and 1024 bytes total are consumed; malformed,
truncated, duplicate, out-of-order or failed-sink observations become UNKNOWN.
First abort or actual registrar close freezes the projection. Late output cannot
rewrite it. Default registration, action/identity assertions, actual child-close
joins and cleanup remain authoritative; the fd3 bound stays 4096 bytes.

This is one explicitly approved changed-head remote diagnosis after the three-round
cap, not a fourth behavioral fix. Build remains 120 seconds and runtime plus cleanup
45 seconds, with zero retries. Missing ENTRY or a last checkpoint bounds an unknown
interval; it cannot prove PowerShell startup, a particular Windows API, antivirus,
or the historical failure cause. If this one run is still insufficient, stop UNKNOWN.


## 固定 PowerShell 内置命令的模块绑定（#755）

2026-10-22 的一次获准双 fresh-runner 对照，使用相同闭集 childEnv 与普通 owned 目录：裸 `Get-Item` 停在解析阶段并触及15秒截止；`Microsoft.PowerShell.Management\Get-Item` 在约299毫秒完成解析及内置命令身份核验，读取及目录断言也通过（同进程观测约27毫秒）。run39693953668 的两个模式各只执行一次；这是本次命令发现路径的证据，不证明此前所有Windows超时都由它引起，也不保证全局缓存冷态。

registrar 的六处 `Get-Item` 明确绑定该内置模块，避免为这项固定文件系统检查走裸命令发现。保留每次实际读取、LiteralPath、目录/普通文件及reparse检查、两Registry view所有权和注销前重读；不缓存或删减检查。其余命令未因猜测改写。源码消费者同时核全文件仅六处绑定差异、原业务与registry反例；真正修复仍须精确head原生验收，编译120秒、运行与清理45秒不扩大，单次修复验收若失败即停。

## Node runtime security baseline (2026-10-22)

CI, Windows SEA packaging and native builds use exact Node 22.23.4, including matching official headers and x64 import library. SEA resolves one `node.exe` application path before checking its version and architecture, then reuses that path for all direct Node calls and the executable copy; a bare `node` shim cannot supply a different validated runtime. Development supports `>=22.23.4 <23`; Node 24/26 are not yet qualified. This incorporates the [2026-10-21 security release](https://nodejs.org/en/blog/vulnerability/october-2026-security-releases). Older version links above document historical observations, not the current runtime requirement. Do not infer that this update fixes an existing native timeout or identity failure.

安全基线跟踪：[Issue #759](https://github.com/nehcuh/cmspark/issues/759)。

## #723 首个身份验收移出自动 CI（2026-10-22）

用户明确要求移除不稳定的首次身份验收合并条件。仅删除 `run-cockpit-bridge-first.ps1` 自动调用及其专属失败上传；保留脚本、源码/CPU 控制、独立验收的原编译120秒与运行/清理45秒以及全部身份断言。其余 Windows 原生、全量 census、macOS 与构建检查保持。以上旧门禁记录是历史，不表示该调用仍在自动 CI 中。

最新 head `3980ccbc` 的回执是 `CODE_FAILURE`、site48，即 controller 第241行获取 Chrome DevTools 连接地址的 await 拒绝；尚未连接 WebSocket、注册 host 或验证身份。具体底层拒绝原因仍 UNKNOWN，不能沿用此前 TIMEOUT 或 Get-FileHash 归因。移出 CI 是验收范围调整，#723 仍未完成；CI 通过不能作为该功能可用或可发布的证据。


## CI 原生验收分层（#760）

原先一个步骤包含的四组命令，现按原顺序分别显示：`Build native desktop fixtures (#480)`、`Compile native desktop acceptance tests (#480)`、`Native desktop bootstrap and process acceptance (#480)`、`Native desktop interaction acceptance (#476)`。每步保留相同 OS 条件与 bash 失败退出；任一步失败，后续正常步骤不运行，原 job/check 名和合并验收要求不变。阶段名用于区分构建、编译、进程/协议和桌面交互的失败，不代表每个混合测试文件已进一步拆成单一类别。

#826 将当前需求的 Windows 活动验收前置于完整原生测试编译之后、MCP bootstrap 之前；保留原三个测试文件并明确追加两个源码控制文件。四组原生门保留相对顺序，原连续调度只允许这一个完整验证的步骤介入；750／760 与直接 NSIS 消费者须先严格核唯一位置、完整对象和五个精确参数，再投影至历史密封形状，当前源码不能以旧调度判绿。[负责人裁决](audit/reviews/activity-826-activity-first-coordinator-decision.md)明确承认 native lane 的 UI／输入历史改变，不作为 MCP 修复或原桌面上下文等价证明；census 条件过滤后的 MCP 前实际执行前缀保持逐对象相同。任一原 MCP 20 秒、interaction、census 或活动用例失败，整个任务仍失败。已完成的临时测量同时退役；独立设计与 [GLM 设计门](audit/reviews/activity-826-activity-first-glm-design.md)通过，[独立源码核验](audit/reviews/activity-826-activity-first-independent-source.md)和 [GLM 源码门](audit/reviews/activity-826-activity-first-glm-source.md)也已通过，精确平台结果继续决定交付。

编译、协议、Windows HANDLE/进程与资源清理仍是必需验收。前台、键盘、原生确认等交互用例只有在证明当前环境不满足具体前提后，才考虑迁到经过验证的专用交互 runner，并保留同一提交/产物的必需结果。GitHub Windows 并非天然无法运行图形测试；[微软提供了 windows-latest UI 示例](https://learn.microsoft.com/en-us/windows/apps/develop/ai-assisted/testing#run-tests-in-ci)，但它不保证本项目所有 Win32 焦点前提。

输入框未创建、进程异常退出、身份或清理未完成仍按失败处理。此分层没有移除测试、放宽断言/时限、增加重试或启用 continue-on-error，也不宣称修复 #705/#747/#723 的原生根因。


## Windows 桌面资源的唯一 nonce 响应路径（#705 / #747）

WebView2 virtual-host folder mapping 会绕过 `WebResourceRequested`，而桌面 HTML 的 nonce 只由现有 response handler 注入。该 origin 因而只使用原精确 URL handler；进入 `Navigate` 前须核 `NavigationStarting`、resource filter、resource handler 的注册 HRESULT，失败保原 exit54 并返回实际 HRESULT。参考 [WebResourceRequested 与 virtual-host mapping](https://learn.microsoft.com/en-us/microsoft-edge/webview2/how-to/webresourcerequested)。

组合保留 #705 两个独立 CSP/meta 占位符的完整 nonce helper、七项资源的原顺序/MIME、nosniff、403 未知资源拒绝、精确同源文档身份及 local/workspace/browser/archive/dialog/confirmation 退休顺序。测试须从这份真实 helper 和固定 xterm transform 导出，不能直接套用另一分支的单标记 fixture。四个实际 xterm style factory 的 CPU 反例约束占位符拒绝和响应 nonce，但不代替 Windows WebView/native 验收，也不证明历史 macOS exit65、Windows picker/焦点拒绝或独立 `0xC0000374` 回执的唯一原因；这些原因保持 UNKNOWN。原时限、CI 条件与全部原生断言不变。


## Owned native test suppliers and resize constraints

The terminal-only acceptance fixture requests a 120-pixel inward resize and still
requires both real GetWindowRect calls, successful SetWindowPos, the exact measured
delta, subsequent terminal dimensions and every original completion assertion.
This avoids requiring a window to grow beyond its effective upper size limit;
it does not prove which operand of an earlier W16 refusal failed. The original
foreground, owner, trusted input, ACK, Stop, real exit and 45-second limits remain.

The Windows Session suite prepares its small current-source Win32 lock holder once
through the shared test runner, using installed Visual Studio/Windows SDK tooling
and the existing private test-run directory. It opens the actual conversation file
with read/write sharing and no delete sharing. Both native cases still require
real rename refusals, the original five-attempt/150 ms replacement policy, actual
holder close and exact history preservation. Its 5-second readiness and 15-second
case limits remain unchanged. Preparation failure is a failure; direct node --test
bypasses that preparation. Use the targeted shared-runner command in
[TESTING.md](TESTING.md#windows-conversation-save-rename-recovery). No SDK download or executable cache
is introduced for this supplier.


## Local state consumption and final output acknowledgements

A hide/open transition can leave an untracked local-state reply in flight. The
local view returns whether it actually consumed the reply, the app adapter forwards
that result, and the unshipped acceptance observer advances only on a consumed
reply. This does not authorize a button, bypass disabled controls or infer an agent
start from a retirement snapshot.

An xterm parse callback can complete after its real PTY has closed. The native
adapters keep at most one server-only, exact-session ACK capability for genuinely
outstanding sequences. The closed branch settles the original byte accounting;
it cannot invoke the handle, resume output, refresh activity, input, resize or ping.
Owner retirement, socket closure, reset and any new successful PTY spawn invalidate
it. A failed open does not revoke the existing session's receipts. The renderer
also requires the same retained operation object and current document. Generic
PTY ACK behavior remains unchanged.

Reopened history is not an ACK drain barrier. The terminal acceptance form emits
DONE only after its real successful ACK count equals its received output count;
its original R14/R15 refusals and the parent's exact output/ACK sequence comparison
remain mandatory. CPU schedules establish these reachable ordering defects, not
the unique physical cause of a prior hosted run. Exact-head Windows/macOS native
acceptance is still required.


## Source seals and fixture line endings

The local-state acceptance consumer matches the complete guard statement without
assuming a line terminator, and exercises the same actual HMAC replies under LF
and CRLF. The two SHA-sealed workspace XCTest Swift sources have exact LF Git
attributes; their raw-byte seal assertions remain unchanged. Do not normalize
compiled output or official evidence to satisfy a source seal. The bounded picker
identity census reports only fixed enum classes, never button strings or paths,
and supplies no UI success or cleanup authority.


## OCR 观察与负向夹具的换行契约（#780 / #781）

闭集观察必须保留原生产脚本全部字节、BOM、LF/CRLF、原调用与业务截止时间；同一用例只调用原 OCR 一次，不通过预热、重试、放大时限或放宽断言获得绿色。Node 与 PowerShell 时钟分别记录，缺失数据保持 UNKNOWN；总耗时不能证明具体 API 或超时原因。

测试若按脚本实际行尾寻找唯一锚点，构造“重复锚点”反例也必须沿用该行尾。固定追加 LF 在 Windows CRLF 源码上可能根本没有制造重复，导致 assert.throws 误报；对真实源派生 LF 与 CRLF 两组，分别核实缺失及重复锚点，不归一化官方证据来迎合预期。

验收器应把测试断言完成与结果收集分开记账。收集器写入越过自有输出目录而退出 1，不能宣称整个机器检查成功；保留错误、复用已经确证完成的检查，只补缺口。交付还须核精确 head/main 全部 jobs、受审全树与实际逐项回执；一次成功不证明旧原生失败的唯一物理原因。

Node:test 用例超时后，`t.diagnostic()` 可能不再进入 TAP。需要保留截止现场时，仅把既有闭集快照写入有字节上限的 stdout；日志异常不得覆盖原失败或中断清理。不得据后续无回执的排队超时推断多个独立原生故障。

## Office staged 复制与固定 Node 的 Windows 路径（#611）

固定 Node 22.23.4 的无过滤递归复制会进入 `cpSyncCopyDir`；其 Windows
C++ 路径处理与普通 UTF-8 文件 API 不同，文件系统错误还可能导致进程终止。
仅加恒真过滤器不够：重复覆盖已存在文件仍可能进入 `cpSyncOverrideFile`。
见该版本的 [目录复制实现](https://github.com/nodejs/node/blob/v22.23.4/src/node_file.cc)
及上游 [错误转换问题](https://github.com/nodejs/node/issues/63970)。

Office 的 Windows staged 消费器复用生产器的图重建方式：复制每个记录包时
排除该包根的 `node_modules`，再由真实 staging 记录逐个复制所选嵌套依赖，
避免提前复制后再次覆盖。普通资源不被过滤，中文路径、完整哈希和真实转换
断言都保留；不得靠去掉中文、重试、补缺文件或跳过校验消红。此策略依赖实际
staging 生产器和完整记录，不能作为任意目录复制的通用过滤规则。

排查时区分源端、复制返回后和校验前的固定元数据状态。源端完整而目标缺失
证明复制边界失效，不单独证明历史唯一物理机制；受控文件或模拟复制用例
通过也不替代 Windows 正式打包及转换验收。
