# 版本与交付状态

源码开发版本 **1.17.2（尚未正式发布）**。当前正式安装包见 [GitHub Releases](https://github.com/nehcuh/cmspark/releases/latest)。

## 1.17.2 发布准备

本版从维护分支 `release/1.17.x` 发行，不经过 `main`。维护分支的起点是 `d1ebb602d9fa579ffbbf2ba52d38a35b0c7a85cf`，即 `main` 合入 #1096 之前的最后一个提交；#1096 于 2026-12-14 合入之后 `main` 的版本是 2.0.0。1.17.2 不含 2.0.0 的内容，`main` 上此后的修复也不会自动进入 1.17.x。自 `v1.17.1`（`a3e51763`）起收入五项：`main` 上的 #1091、#1084、#1088 三个合并提交随起点带入；#1083（`b31275de`）与 #1082（`6e20b103`）在维护分支上以合并提交带入，#1082 的竞态修复 `b0b1f919` 以拣选提交带入。#1083 与 #1082 随后于 2026-12-14 合入 `main`（合并提交 `f08ef779` 与 `f5c185c3`）；`main` 上的版本已按 2.0.0 的代码做冲突适配，两个 PR 带来的改动逐文件核对一致，有差异的文件都同时被 2.0.0 改过。产品改动只有三处：Windows 快速对话的前台移交守卫（#1093，经 #1084 合入）、设置入口与 NetSec 开启入口（#1083）、电脑操控的两帧共同遮罩（#1082）；其余只改验收、测试与文档。#1024（托管 Windows 普通聊天的逐帧窗口图确认）没有纳入：该 PR 已关闭、没有合入，它的 12 个 `companion/src` 源文件的改动不在 v1.17.1、本版和 `main` 里。[变更记录](../CHANGELOG.md)

只认 `main` 的工作流在维护分支上的推送和以它为基分支的 PR 上都不触发，发行提交就没有同一提交上的检查。准备提交把分支顶端 `push` 或 `pull_request` 的分支过滤为 `[main]` 的 10 个工作流改为 `[main, release/1.17.x]`，共 17 行：两处都改的是 `ci.yml`、`arm-acceptance.yml`、`linux-integration-arm.yml`、`observation-723-windows.yml`、`session-save-recovery.yml`、`mini-meeting-media.yml` 和 #1082 带入的 `twoframe-723-windows.yml`；只改 `push` 的是 `mini-linux.yml`、`mini-windows.yml`、`quick-chat-windows.yml`（它们的 `pull_request` 原本不带分支过滤）。没有加 `workflow_dispatch`，没有改作业、权限、时限和步骤。一条钉住推送分支列表的测试断言随同改为精确的新列表（`companion/tests/quick-chat-windows-917.test.ts`）。`scripts/tests/windows-ci-feedback-750-baseline.json` 的 `workflowWithoutJobs` 也随 `ci.yml` 更新：这个摘要覆盖 `ci.yml` 里 `jobs` 以外的全部内容（含触发分支），旧值 `65ed6a4d…` 会让该合同族的 148 个断言全部失败；用与合同相同的规范化 JSON 重算为新值 `1754a56b…`，并证明更新前后 `jobs` 以外的唯一差别就是 `on.push.branches` 与 `on.pull_request.branches` 这两行。

托管 Windows 的 Mini 验收 PAIR 阶段改为只认已提交的配对页（地址等于配对页、加载完成、`chrome.runtime.id` 等于扩展 ID），沿用 15 秒预算，超时失败时输出最后观测到的文档状态；旧判定只看 `readyState`，会放行标签页的初始空白文档，随后的 `chrome.runtime.sendMessage` 抛出 TypeError。census 证据用例的 Git 检出夹具由 `init`、`add`、`commit`、`clone --no-local` 改为 `init`、`add`、`checkout-index`，启动的 Git 进程从 9 个减到 3 个，检出结果逐字节相同。没有改时限、权限和 `ci.yml`，没有产品行为变更。#644 注册表夹具的 `create` 没有改；启动期的浏览器网络服务重启仍每次发生，给解压目录加应用包容器条目是权限改动，是否采用由负责人决定，#1091 没有做。重启晚于测试进度超过 15 秒时，用例仍会失败，失败信息带最后观测到的文档状态。[PAIR 就绪判定与检出夹具修复](https://github.com/nehcuh/cmspark/pull/1091)

Windows 托盘快速对话的前台移交守卫（`quick-chat-foreground.ps1`）在回调读到的时钟比刚拉起的浏览器进程的内核创建时间早至少 1 毫秒时，把新进程误判为复用的进程编号而不发激活，窗口可见却拿不到前台。截止由 `spawnedAt + 1` 改为 `spawnedAt + 1000`；拉起后 1 秒内发生的进程编号复用不再由这一道拦下，改由其后的检查处理（浏览器可执行文件全路径相同、前台来源窗口属于托盘、选择未过期且没有新输入、目标是该进程编号下标题相符的窗口且没有活动弹出窗）。验收在做真实手势之前先把 app 浏览器冷启动一次，10 秒前台截止仍从菜单放开起算；自动验收从此只证明冷首启能在 60 秒预算内完成一次导航并关闭（这一步连同关闭至多 95 秒），以及热启动下 10 秒内到前台，不再证明该机器上的第一次启动也在 10 秒内到前台。app 浏览器冷首启要先把约 320 MB 自身文件从磁盘读入，端口文件才有效；托盘启动时预热浏览器没有实现。同一 PR 还给托盘首次就绪的等待补了两轮观测回执，并修正系统浏览器回退清理里认标签的判定（名称等于页名，或等于页名后接浏览器自己加的那一行才算该页面），这两处只改验收。[前台移交守卫与快速对话验收](https://github.com/nehcuh/cmspark/pull/1084)

公开比较验收与 ACP 历史重启验收在托管 Linux 上有间歇失败。Xvfb 的冷启动是重尾分布：托管复现里 40 次冷启动最大 4808 毫秒，贴近 5000 毫秒期限；预热后被测启动 40 次全部不超过 52 毫秒。现在被测的 X 服务器启动之前先做一次同参数、随后丢弃的预热启动，被测启动的参数、5 秒窗口、就绪判定与通过谓词不变。ACP 的 RECONNECT 那一次只补观测，不改行为。历史失败停在哪一步仍未知；预热是一次被丢弃的 X 服务器启动，宿主停顿超过约 6 秒或落在热启动上时这次改动不覆盖。没有产品行为、权限或界面变更。如实的边界变化：比较夹具的 X 阶段现在排在 120 秒外层期限之外；作业内最多多 8.5 秒等待；ACP 回执上限由 1024 提到 1536 字节；`ALREADY_RUNNING` stderr 类别已删除。该 PR 以头 `67c16add`、合并提交 `d1ebb602` 合入 `main`；`67c16add` 上 9 个自然运行里 8 个第 1 次尝试通过，`Mini Windows native` 第 1 次尝试失败、没有重跑；更早的头 `ffd90fa3` 上有 2 个 `Quick Chat Windows native` 运行失败，CI 有一次被重跑到第 6 次仍失败。合入提交 `d1ebb602` 上 9 个推送运行、18 个作业第 1 次尝试全部通过。[Xvfb 就绪修复](https://github.com/nehcuh/cmspark/pull/1088)

指向设置的指引统一到「设置 → 工具与集成 → 本机能力」和「设置 → 工具与集成 → 网络授权（NetSec）」。`netsec_port_scan` 要求先去设置时，Companion 保留 `settings_section` 兼容旧版扩展，同时下发 `settings_destination: "tools-network"`，扩展按白名单校验后直达网络授权页。场景页不再有 NetSec 的裸「开启」按钮，改为只读状态和「前往网络授权」；NetSec 设置在首份模块状态到达前显示「核对中…」，模块不可用时显示「不可用」并禁用操作。NetSec 未开启或不可用时的聊天提示指向同一入口，不附带 shell 导航按钮。不新增能力，不放宽任何 L2、能力档、白名单或任务授权门禁，不改用户现用配置。#753、#754 相关的整体布局、语义设置目录等余项仍待评审，#798 保持开放。本版带入的是 `b31275de`，即该 PR 分支合到 `main` 的 `1b4708b1`、并落实评审意见之后、尚未合入 2.0.0 的头；该头上 9 个工作流运行、18 项检查都是第 1 次尝试通过。该 PR 的最终头 `5af7df41`（含 2.0.0 合并）上 9 个工作流运行、18 项检查也都是第 1 次尝试通过，随后以 `f08ef779` 合入 `main`；非作者复核（2026-12-14，头 `5af7df41`）的结论是可以合入、没有必改项。[设置入口与 NetSec 入口收敛](https://github.com/nehcuh/cmspark/pull/1083)

Windows 上，桌面任务在每个注入动作之后比较前后两帧，判断动作有没有引出对话框。三个条件都成立时，先把已登记的确认台矩形在两帧里用同一常量填满再比较：两帧都是回退的屏幕拷贝采集（BitBlt）；采集报告的每一行遮挡都与一份登记重合（IoU ≥ 0.85）；每一行背后的窗口仍然存在，且它的可执行文件名在 `security.companion_ui_exe_basenames` 里（名单为空即关闭）。任何一条不成立就回到未遮罩的比较；外来窗口落在登记矩形上时，任务照旧暂停并出一次人工确认。阈值、其余通道（前台、新窗口、UIA）与封存帧不变。确认台矩形由确认台页面自己报告，登记不随扩展连接关闭，只在扩展报告隐藏或窗口关闭、90 秒内没有刷新而过期、Companion 重启时结束；浏览器异常退出、来不及报告隐藏时，原确认台矩形上的点击最多仍会被拒绝 90 秒。登记只用于遮罩与点击守卫，不隐藏、不最小化确认台，也不代为批准任何确认。已知边界：自有界面按可执行文件名认，同一个浏览器里另一个不取前台、位置和大小与确认台登记重合度不低于 0.85 的窗口，仍会被当成自有界面遮罩；疑似对话框的路径上，每个重合的遮挡窗口多一次窗口表读取（Windows 上是一次 PowerShell 启动），读不到时保持暂停。按可信 HWND 认确认台的映射与 D2 其余各项仍未完成，#723 整票未关闭。本版带入的是 `6e20b103`，即该 PR 尚未合入 2.0.0 的头：10 个工作流里 9 个通过（两帧验收 723 在其内），CI 运行 49193891263 的 `build` 作业在第 12 步「Run companion tests」失败，其后的 `acp-history-restart` 被跳过，都是第 1 次尝试，没有重跑。失败的是 `companion-ui-rects-connection-723.test.js` 的「a registration outlives other connections and leaves with the one that sent it」，原因是用例的竞态：托盘连接的 close 事件之后立刻读登记表，这次读可以早于服务端处理这次 close。修复提交 `b0b1f919` 只改这个用例，改为 close 之后 2000 毫秒内移除的有界轮询，产品代码不动；本版把它拣选为 `876c8dfd`。依据是它在 PR #1082 分支（头 `b0b1f919`）上的自然运行：CI 运行 49207784922 第 1 次尝试通过，`build` 作业第 12 步「Run companion tests」就是原先失败的那一步；该头同时启动的 11 个工作流运行里 10 个第 1 次尝试通过，失败的是 `Rust desktop platform checks`（2.0.0 的工作流，本版不含）。那棵树已合入 2.0.0，与本版不同；拣选后的 `876c8dfd` 与 `b0b1f919` 里的这个文件内容逐字节相同。该 PR 的最终头 `09f4a8c7` 上 10 个工作流运行、19 项检查都是第 1 次尝试通过，随后以 `f5c185c3` 合入 `main`；非作者复核（2026-12-14）对 `b0b1f919` 与 `09f4a8c7` 两个头的结论都是可以合入、没有必改项。[两帧共同遮罩](https://github.com/nehcuh/cmspark/pull/1082)

检查依据：`main` 上的合并提交 `f11cf4d7`（#1091）、`1b4708b1`（#1084）、`d1ebb602`（#1088）各自的 9 个推送运行、18 个作业都是第 1 次尝试通过（CI 运行依次是 49131548621、49191478462、49200552423），`smoke (windows-latest)` 的 census 三步（第 27、28、47 步）都成功。本版带入的两个头：`b31275de`（#1083）的 9 个工作流运行、18 项检查第 1 次尝试通过（CI 运行 49196114809，census 三步成功）；`6e20b103`（#1082）的 10 个工作流运行里 9 个第 1 次尝试通过，CI 运行 49193891263 的 `build` 作业第 12 步「Run companion tests」失败、`acp-history-restart` 被跳过（其余作业含 census 三步成功），竞态修复头 `b0b1f919` 上 CI 运行 49207784922 第 1 次尝试通过。`main` 上新合入的 `f08ef779`（#1083）的 9 个推送运行、18 个作业与 `f5c185c3`（#1082）的 10 个推送运行、19 个作业都是第 1 次尝试通过（CI 运行依次是 49217753034、49217864591）。维护分支上本准备 PR 的自然运行与合入后 `release/1.17.x` 的推送运行结果逐条记入发行回报，本文件不预写尚未发生的运行。

已知没有解决、本版没有处理的事项：托管 Windows 上整套用例的 census 阶段仍会变红，有记录的几次里每次失败的用例都不同、原因未查明（2026-12-08 至 12-13 的 CI 运行里核对过五次：48049220215 失败 1 例，在 `knowledge-folders`；48105594890 失败 24 例，在 `acp-cancel-id-563`、`acp-postauth-id-563`、`apps-binary-drift-files-689`、`powershell-bounded-364`；48226487758 失败 1 例，在 `local-acp-phase-476`；48783021216 失败 5 例，在 `computer-twoframe-describe-723`；49132925637 失败 1 例，在 `computer-capture-windows-native-723`；这几次的失败作业都没有重跑）；#644 注册表夹具在 `windows-latest` 上的间歇失败有诊断、没有改代码（按 #1091 的记录，失败那次同一作业的 census 一步里 118 个用例有 26 个是对照的 2.0–21.8 倍，停在哪一步、物理原因都没有观测到）；Windows 快速对话的冷首启在磁盘读入慢的机器上会超过 10 秒才到前台，这一点没有产品修复（验收改为先做一次冷启动，托盘启动时预热浏览器没有实现）；macOS 发行件尚无 Developer ID 签名和公证，Windows 安装器尚无 Authenticode 签名，首次打开可能出现系统提示。

## 1.17.1 正式发布

北京时间 2026-12-11 发布，标签 `v1.17.1` 指向主线提交 `a3e51763f5338882eed78ed3ed80561676fff821`，共 20 份公开附件。[正式安装包](https://github.com/nehcuh/cmspark/releases/tag/v1.17.1) · [安装器校验清单](https://github.com/nehcuh/cmspark/releases/download/v1.17.1/SHA256SUMS-INSTALLERS.txt)

macOS Mini 会议录制在「结束录制」后系统尚未确认停止时，会保留录制与隐藏影片，显示停止错误并保留重试；重试对原录制 ID 请求，正常结束、紧急停止和断连共用同一次有界重试。关窗会先保存参考笔记与已受理的参考文件，未读取过材料的恢复页不再把空表单写回。恢复页已确认会议结束时跳过重复结束，保留原状态与首次结束时间；状态缺失、读取失败或仍在等待时仍可能再发一次结束，已生成纪要的 `done` 可退回 `ready` 并改写 `ended_at`。验收使用隔离的受控服务端、虚构笔记与文件名，以及真实 WKWebView 与真实解析/存储处理器；托管 CI 不运行该 Swift 驱动，只以源码断言保留信号。未启动真实 ScreenCaptureKit 采集，服务端 `meeting.end` 仍不幂等，重复结束仍是独立工作项。[停止与关窗修复](https://github.com/nehcuh/cmspark/pull/1076) · [变更记录](../CHANGELOG.md)

正常停止浏览器录屏时，历史 WebM 时长改为按 `MediaRecorder.start()` 与 `stop()` 之间的单调时钟间隔写入，并等已接受的分块按序写完再提交完成记录；尾块晚到不再把时长写长，空尾块也保留正常停止时长。非作者在 macOS 合成回放中把真实 stop 后的页面线程延迟 900 ms 作对照：父提交的历史 WebM／MP4 为 3.952／3.065 秒，修复后为 3.048／3.035 秒，完整尾块与下载原件均通过。[录屏时长修复](https://github.com/nehcuh/cmspark/pull/1081)

macOS 快速对话再次长按复用已打开窗口和当前草稿、流式内容与排队消息；首次加载失败或同一端口服务重启后，普通长按可恢复页面与登录会话；已关闭窗口不会被迟到的还原请求重新显示。托管 macOS 原生驱动在候选头 `5f042243` 六组全部通过，旧头与 `main` 的关闭组失败；PR 的 19 项检查全部通过。[快速对话修复](https://github.com/nehcuh/cmspark/pull/1075)

截图录待办的两个手动入口（Mini 票据与工作台）可在预览处只确认本次接收方并直接识别，关闭重开工作台后可从「最近的采集来源」对失败或已保存的手动来源原图重试。一次性确认不写持久授权。发送前取消、接收方先改变等会阻止发送的情形不发出请求；原接收方已收到截图、识别仍在处理时更换接收方，本次作业取消，已发送的图像无法追回，迟到结果不会写入候选。识别已经完成后再更换接收方，已有候选会保留。目标不可用会显示原因。活动图像输出上限在复用视觉配置或单独配置图像模型、且未填写／为 0／清空时默认为 8000 tokens；一般按显式值请求并受适配器约束（本机回环 Gemma 4 在显式 1024 时最少请求 2048），内置 Qwen、OCR 文本、标题核验与 Mini 询问图片不套用该默认值。上述路径已用真实 Chromium、真实 service-worker 中继与编译后的 Companion 链在隔离数据和回环模型替身上验收；本机 Companion 完整套件仍有同类既有原生/环境失败，活动相关用例全部通过。#1024 未完成同头非作者逐帧验收，不纳入本候选。[一次性确认与输出上限](https://github.com/nehcuh/cmspark/pull/1079) · [工作台说明](personal-workspace.md)

## 1.17.0 正式发布

北京时间 2026-12-10 发布，标签 `v1.17.0` 指向主线提交 `59d57011314499df12492542d62f2127818da9a3`，共 20 份公开附件。[正式安装包](https://github.com/nehcuh/cmspark/releases/tag/v1.17.0) · [安装器校验清单](https://github.com/nehcuh/cmspark/releases/download/v1.17.0/SHA256SUMS-INSTALLERS.txt)

可在 macOS、Windows 和 Linux 的 Mini「快速翻译」中粘贴两段文字，中间留一个空白行，再核对译文及复制结果。截图「只译文字」也使用这条文字翻译路径。已合入的浏览器验收用受控模型分别返回完整多行、缺行和截断回包，覆盖实际输入框、译文显示与复制内容。Windows 托管原生验收另核对菜单开窗焦点和实际选区像素。Windows 触控笔和跨 DPI 多屏拖动仍待实机验证。[多行与空白行验收](https://github.com/nehcuh/cmspark/pull/1037) · [Windows 选区验收](https://github.com/nehcuh/cmspark/pull/1036)

打开「设置 → 模型与服务 → 翻译」，保存主对话模型或独立翻译配置后，可在提交文字前核对实际接收方。要让选区图片留在本机，选择支持图像输入的本地模型，再把「保留版式」接收方改为该模型。纯文本模型不能接收截图，任一接收方失败都不会把图片转给另一方。可给速度较慢的模型单独延长截图读图时间。模型选择、参数保存、超时重试已用隔离浏览器和回环服务验收；实机可选档位以所连服务及具体模型能力为准。[模型选择与验收](https://github.com/nehcuh/cmspark/pull/1038) · [快速对话、听写及其他改动](../CHANGELOG.md)

公开 GitHub 提交比较的托管验收使用独立的 Linux Chromium。启动失败时，日志会记录临时配置目录的创建进度，并在剩余时间允许时检查显示服务能否响应。合入 #1046 后，主线 `f12d4a98` 上的浏览器已连接，同一份固定公开差异的 11 项检查全部通过。此前偶发停在浏览器启动阶段的原因仍未确定。[主线公开比较验收](https://github.com/nehcuh/cmspark/actions/runs/48131864422/job/147709873487) · [诊断与实测范围](https://github.com/nehcuh/cmspark/pull/1046)

## 1.16.4 正式发布

北京时间 2026-12-07 发布，标签 `v1.16.4` 指向主线提交 `082a9d31cca6aa218aaa473c973627ffa158d017`，共 20 份公开附件。[正式安装包](https://github.com/nehcuh/cmspark/releases/tag/v1.16.4) · [安装器校验清单](https://github.com/nehcuh/cmspark/releases/download/v1.16.4/SHA256SUMS-INSTALLERS.txt)

五项修复已合入正式主线，合并后的文件树与本地组合验收时一致。桌面开窗失败可重试，桌面会议结束后可回放完整录屏，取消听写后可立即开始下一次。侧栏可以选用刚创建的翻译配置，Mini 截图过期后可重新框选或手动输入。最近对话按本次选择显示正文和输入状态，ODT、ODS 导入保留所引用的插图、表格数值和受支持的图表内容。[主线提交](https://github.com/nehcuh/cmspark/commit/0a81b7334c8a4637ee80f3fa457ba967ce368916) · [变更记录](../CHANGELOG.md)

在同一份生产扩展中，用隔离对话和合成音频验证了连续切换最近对话、听写回填、Mini 翻译和会议录音收尾。另将含数值 0 的 ODS 作为聊天附件上传，切换对话再返回后，仍能从已保存的历史看到该单元格。通过知识入口导入同一文件，预览与重新读取的正文逐字节一致。

## 1.16.3 正式发布

北京时间 2026-12-07 发布，标签 `v1.16.3` 指向主线提交 `1609a2f5bb599b26343a4c0363439e2a1d613b00`，共 20 项公开附件。[正式安装包](https://github.com/nehcuh/cmspark/releases/tag/v1.16.3) · [校验清单](https://github.com/nehcuh/cmspark/releases/download/v1.16.3/SHA256SUMS-INSTALLERS.txt)

关闭正在读取的网页后，Companion 会查询可用标签页。修复了侧栏把这次内部查询一直显示为运行中、进而拒绝下一次提问的问题。在隔离对话中模拟关闭网页后，已验证后续提问在同一对话中正常得到答复，历史中只保存一次。

## 1.16.2 正式发布

北京时间 2026-12-07 发布，共 20 项附件。[正式安装包](https://github.com/nehcuh/cmspark/releases/tag/v1.16.2) · [校验清单](https://github.com/nehcuh/cmspark/releases/download/v1.16.2/SHA256SUMS-INSTALLERS.txt)

本版修复了截图版式翻译的输出截断、侧栏外部转写配置保存后引擎仍为本机，以及 Mac 侧栏听写默认设备与系统输入不一致的问题。使用隔离 Chrome 和合成音频复现了 Mini 会议收不到首帧的问题。修复后，侧栏启用外部聊天转写时，Mini 会议仍在本机识别，正常结束并生成了约两秒的 WAV，外部接收端收到零次请求。三张合成截图已在本机 oMLX Qwen4 上验证。表格中的时间与时区保留，模型偶尔也会保留英文星期缩写。外部转写使用合成静音验证了接收路径。[侧栏听写指南](meeting-and-dictation-user-guide.md#28-聊天外部转写)

## 1.16.1 正式发布

北京时间 2026-12-07 发布，共 20 项附件。[正式安装包](https://github.com/nehcuh/cmspark/releases/tag/v1.16.1) · [校验清单](https://github.com/nehcuh/cmspark/releases/download/v1.16.1/SHA256SUMS-INSTALLERS.txt)

文字翻译支持独立配置。用户可以在设置中选择翻译服务，提交文字或会议片段前可核对实际接收方。[翻译模型设置 #993](https://github.com/nehcuh/cmspark/pull/993)

## 1.16.0 正式发布

2026-12-06 发布。[正式安装包](https://github.com/nehcuh/cmspark/releases/tag/v1.16.0)

本版包括 Mini 文字和截图翻译、知识侧栏性能、长对话召回与多 worker 来源和恢复修复。混排截图已在两张不同措辞的合成材料上实跑，同格中的中文、编号和全角标点保留。没有上下文的方向或地名标签可能保留原文并提示核对。[Mini 翻译验收](audit/2026-12-06-mini-translation-990.md) · [性能、召回和 worker 修复](https://github.com/nehcuh/cmspark/pull/989)

独立复核与 Pi 最终裁决均为 `APPROVE_WITH_NITS`。真实模型覆盖单一模型的三道候选题，最初十二题未在最终提示词下全部重跑。共用同一种文字的多语内容可对照原文核对。真实 Wayland 桌面、Windows 触控笔和跨 DPI 多屏拖动仍待实机验证。[Pi 裁决与实测范围](audit/reviews/990-mini-translation-pi.md)

## 1.15.1 正式发布

2026-12-05 发布。[正式安装包](https://github.com/nehcuh/cmspark/releases/tag/v1.15.1)

本版完成第 071–086 批架构熵治理与稳定性加固（含对 1.15.0 会中实时纪要的断连宽限与上下文预检修复），重点解决输入框占用、会议录制/留帧/纪要稳定性、停止清理走样、设置保存卡死与原生确认干等，全仓非生成重复函数组降低 53%，侧栏 UI 洁净门锁至 82 个组件，并新增严格发布守卫与权威实现清单。

## 1.15.0 正式发布

2026-12-04 发布，正式版共 20 项附件。[正式安装包](https://github.com/nehcuh/cmspark/releases/tag/v1.15.0) · [校验清单](https://github.com/nehcuh/cmspark/releases/download/v1.15.0/SHA256SUMS-INSTALLERS.txt)

本版新增按会议选择资料、结合上文纠错与会中流式纪要。录制前展示接收模型与文字范围，同一范围的文字纪要沿用录制设置。[实现与验证](https://github.com/nehcuh/cmspark/pull/986)

## 1.14.6 正式发布

2026-12-04 发布，正式版共 20 项附件，已逐项回读校验大小和 SHA-256。[正式安装包](https://github.com/nehcuh/cmspark/releases/tag/v1.14.6) · [校验清单](https://github.com/nehcuh/cmspark/releases/download/v1.14.6/SHA256SUMS-INSTALLERS.txt)

本版修复 Mini 会议记录误占侧栏输入权，并在 macOS 安装包中合并内容相同的 ONNX Runtime 动态库。Apple Silicon 本机试装包已验证 DMG 内应用签名、动态库别名与包内 ONNX CPU 推理。

## 1.14.5 正式发布

北京时间 2026-12-04 发布。标签 `v1.14.5` 指向主线提交 [4ad0ab7a](https://github.com/nehcuh/cmspark/commit/4ad0ab7a9352f992b8caeef50e1143a813ca9cd1)。[发布准备 PR #982](https://github.com/nehcuh/cmspark/pull/982) 的 13 项检查全部通过。[主线 CI](https://github.com/nehcuh/cmspark/actions/runs/47149726122) 首轮 Windows 全量测试的一项旧版 Word 文档读取用例在 30 秒时失败。相同源码树在 Windows 本机按原时限复验通过，仅重跑该 CI 作业后也通过。

[三平台发布预演](https://github.com/nehcuh/cmspark/actions/runs/47149821650)、[六平台安装器预演](https://github.com/nehcuh/cmspark/actions/runs/47150020725)、[正式 Release](https://github.com/nehcuh/cmspark/actions/runs/47164865547)和[同标签安装器](https://github.com/nehcuh/cmspark/actions/runs/47164864462)均通过。

[正式下载](https://github.com/nehcuh/cmspark/releases/tag/v1.14.5)共 20 项附件、2,030,377,526 字节，逐项核对了文件大小与 GitHub 的 SHA-256 摘要。[总清单](https://github.com/nehcuh/cmspark/releases/download/v1.14.5/SHA256SUMS-INSTALLERS.txt)列出的 19 项均一致，覆盖 Windows、macOS、Linux 的 x64 与 ARM64 软件包、独立 Chrome 扩展、对应的 FFmpeg 源码及分项清单。六个便携 ZIP 和独立扩展 ZIP 内的离线 AAC 编码文件均与锁定的上游版本一致。

[功能修复与验收记录](https://github.com/nehcuh/cmspark/pull/981)涵盖 Windows 会议采集、纪要回执、工作台会议列表与回放、Mini 和工作台的 MP4 下载，以及桌面快速对话。Windows 和 Ubuntu 的真实 Chrome [录制与导出验收](https://github.com/nehcuh/cmspark/actions/runs/47138681254)均已通过。

已下载公开的 Windows x64 便携 ZIP，用其内置 Node 和扩展在隔离环境中测试。Mini 新录的会议可在工作台历史中找到，录音和录屏均可播放并拖至末尾。原生 AAC 和随包离线 AAC 两条路径导出的 H.264/AAC MP4 均保留了末帧和声音。快速对话可搜索和恢复历史、选择及移除附件，虚拟麦克风输入和测试识别结果回填均通过。

## 1.14.4 正式发布

2026-12-03 发布。标签 `v1.14.4` 指向主线提交 `a75d32c8`。[PR #978](https://github.com/nehcuh/cmspark/pull/978) 的检查、[主线 CI](https://github.com/nehcuh/cmspark/actions/runs/47069844492)通过；[正式 Release](https://github.com/nehcuh/cmspark/actions/runs/47069872919)与[同标签安装器](https://github.com/nehcuh/cmspark/actions/runs/47069951922)通过，[ARM 验收](https://github.com/nehcuh/cmspark/actions/runs/47069844563)、[Mini 会议录制](https://github.com/nehcuh/cmspark/actions/runs/47069844488)、[会话保存恢复](https://github.com/nehcuh/cmspark/actions/runs/47069844483)同样通过。

Release 工作流默认只上传 6 项便携包；macOS DMG、Linux DEB/RPM、其余架构包和 Chrome 扩展已从安装器构建补传到同一 Release。已逐项核对 **19 项公开附件**的字节数、SHA-256 与 GitHub 摘要（18/18 一致，清单自身除外）。[正式安装包](https://github.com/nehcuh/cmspark/releases/tag/v1.14.4) · [SHA-256 清单](https://github.com/nehcuh/cmspark/releases/download/v1.14.4/SHA256SUMS-INSTALLERS.txt)

包含八项：会议沉淀为知识源（[#970](https://github.com/nehcuh/cmspark/pull/970)）、纪要按已存输入锁定与并列分栏（[#971](https://github.com/nehcuh/cmspark/pull/971)）、采集停止与断连收尾（[#972](https://github.com/nehcuh/cmspark/pull/972)）、快速对话原生缩放（[#973](https://github.com/nehcuh/cmspark/pull/973)）、连续采集缓冲与录屏尾块（[#974](https://github.com/nehcuh/cmspark/pull/974)）、纪要引用核对（[#975](https://github.com/nehcuh/cmspark/pull/975)）、删除会议清本机录屏（[#976](https://github.com/nehcuh/cmspark/pull/976)）、工作台视频写入会议目录（[#977](https://github.com/nehcuh/cmspark/pull/977)）。这些 PR 经独立复审或测试修复后，CI 全绿再合并。

发布前验证：版本锁步 18 文件一致、发布快速质量门；合并后主线 CI 通过，再打标签正式构建并补传安装器。

## 1.14.3 正式发布


2026-12-02 发布。标签 `v1.14.3` 指向主线提交 `ea01cd0f`。[PR #969](https://github.com/nehcuh/cmspark/pull/969) 的检查、[主线 CI](https://github.com/nehcuh/cmspark/actions/runs/46853754151)、[三平台发布预演](https://github.com/nehcuh/cmspark/actions/runs/46853771940)与[六平台安装器预演](https://github.com/nehcuh/cmspark/actions/runs/46853785246)均通过。[正式 Release](https://github.com/nehcuh/cmspark/actions/runs/46860609475)通过；[同标签安装器](https://github.com/nehcuh/cmspark/actions/runs/46860614529)的 macOS x64 首次因 DMG 镜像弹出 Resource busy 失败，仅重跑该 job 后通过。

Release 工作流默认只上传 6 项便携包；macOS DMG、Linux DEB/RPM、其余架构包和 Chrome 扩展已从安装器构建补传到同一 Release。已逐项核对 **19 项公开附件**的本机字节数、SHA-256 与 GitHub 摘要（18/18 一致）。[正式安装包](https://github.com/nehcuh/cmspark/releases/tag/v1.14.3) · [SHA-256 清单](https://github.com/nehcuh/cmspark/releases/download/v1.14.3/SHA256SUMS-INSTALLERS.txt)

包含普通 AI 任务独立思考强度（[PR #968](https://github.com/nehcuh/cmspark/pull/968)）：纪要、ASR 纠错、摘要等 `llmExtract` 任务默认轻度思考，可在设置页改为不思考；主对话思考强度不变。

实测同一份 545 字转写：轻度约 5.6 秒，不思考约 5.2 秒；原主对话 high 强度下约 113 秒。

发布前验证：版本锁步 18 文件一致、发布快速质量门、扩展测试与生产构建、OrbStack 隔离 Companion 全量测试；合并后主线 CI、三平台发布预演与六平台安装器预演通过后再打标签正式构建，并逐项核对 19 项附件与 SHA-256 清单。

## 1.14.2 正式发布

2026-12-02 发布。标签 `v1.14.2` 指向主线提交 `5cf23a27`。[PR #967](https://github.com/nehcuh/cmspark/pull/967) 的检查、[主线 CI](https://github.com/nehcuh/cmspark/actions/runs/46820070576)、[三平台发布预演](https://github.com/nehcuh/cmspark/actions/runs/46820268892)与[六平台安装器预演](https://github.com/nehcuh/cmspark/actions/runs/46820274736)（Linux ARM64 首次因 Ubuntu 安全源镜像同步失败，仅重跑该 job 后通过）均通过。[正式 Release](https://github.com/nehcuh/cmspark/actions/runs/46826921857)与[同标签安装器](https://github.com/nehcuh/cmspark/actions/runs/46826948068)通过。

Release 工作流默认只上传 6 项便携包；macOS DMG、Linux DEB/RPM、其余架构包和 Chrome 扩展已从安装器构建补传到同一 Release。已逐项核对 **19 项公开附件**的本机字节数、SHA-256 与 GitHub 摘要（18/18 一致）。[正式安装包](https://github.com/nehcuh/cmspark/releases/tag/v1.14.2) · [SHA-256 清单](https://github.com/nehcuh/cmspark/releases/download/v1.14.2/SHA256SUMS-INSTALLERS.txt)

包含五项修复：会议纪要临界超时与模型错误诊断（[PR #965](https://github.com/nehcuh/cmspark/pull/965)）、目录迁移三步状态与安全取消预检（[PR #966](https://github.com/nehcuh/cmspark/pull/966)）、语音设置回执与分支归属（[PR #962](https://github.com/nehcuh/cmspark/pull/962)）、外部 ASR 顺序与桌面授权指纹（[PR #963](https://github.com/nehcuh/cmspark/pull/963)）、UI 规范假绿（[PR #964](https://github.com/nehcuh/cmspark/pull/964)）。

纪要超时基于真实事故调整：两分钟会议、524 字转写、无画面证据、reasoning high，实际生成耗时 89.6 秒，旧限制为 90 秒；新预算为 3 分钟，且 OpenAI SDK 的 120 秒隐藏上限同步按请求覆盖。目录迁移在确认切换前保持当前默认目录不变，只有尚未复制的空预检可以取消；任何源目录、目标目录、已有副本或非空 staging 都不会被删除。

发布前验证：版本锁步 18 文件一致、发布快速质量门、扩展测试与生产构建、OrbStack 隔离 Companion 全量测试与 settings-web；合并后主线 CI、三平台发布预演与六平台安装器预演通过后再打标签正式构建，并逐项核对 19 项附件与 SHA-256 清单。

## 1.14.1 正式发布

2026-12-02 发布。标签 v1.14.1 指向主线提交 [1c32768c](https://github.com/nehcuh/cmspark/commit/1c32768c3c4910d0a2015d744f74363ca700bf84)。[发布准备 PR #961](https://github.com/nehcuh/cmspark/pull/961) 13 项检查与[主线 CI](https://github.com/nehcuh/cmspark/actions/runs/46786404961)、[三平台预演](https://github.com/nehcuh/cmspark/actions/runs/46786640009)、[六平台预演](https://github.com/nehcuh/cmspark/actions/runs/46786429966)、[正式 Release](https://github.com/nehcuh/cmspark/actions/runs/46790257027)和[同标签安装器](https://github.com/nehcuh/cmspark/actions/runs/46790261605)均通过。

公开端 19 件附件逐一回读校验大小与 SHA-256，总清单的 18 项全部一致。[下载地址](https://github.com/nehcuh/cmspark/releases/tag/v1.14.1) · [校验清单](https://github.com/nehcuh/cmspark/releases/download/v1.14.1/SHA256SUMS-INSTALLERS.txt)

包含 ws 高危公告修复及会议录制计时验收修正。

修复 Chrome 工具栏弹窗宽度与中文按钮换行，详见 [PR #960](https://github.com/nehcuh/cmspark/pull/960)。

## 1.14.0 正式发布

2026-12-01 发布。标签 `v1.14.0` 指向主线提交 [`d8587077`](https://github.com/nehcuh/cmspark/commit/d8587077ecd785f5125a6f21af809dd1f0aec28b)。[发布准备 PR #959](https://github.com/nehcuh/cmspark/pull/959) 的 13 项检查、[主线 CI](https://github.com/nehcuh/cmspark/actions/runs/46673682188)、[三平台发布预演](https://github.com/nehcuh/cmspark/actions/runs/46673744074)和[六平台安装器预演](https://github.com/nehcuh/cmspark/actions/runs/46673765895)均通过。[正式 Release](https://github.com/nehcuh/cmspark/actions/runs/46679571233)和[同标签安装器](https://github.com/nehcuh/cmspark/actions/runs/46679734720)均从该提交构建。

Windows x64 便携包与独立 Chrome ZIP 均通过全部归档成员的 CRC 校验。前者内置 AMD64 Node，Companion 中可定位纪要保存及 AI 校订接口。两份包的扩展清单均为 1.14.0，按清单追踪到的入口含会议编辑、双稿预览与配图布局。

北京时间 2026-12-02 00:06 完成公开下载核验。19 项附件共 1,990,977,645 字节，各自的大小与 SHA-256 均与 GitHub 一致。总清单的 18 条记录与其余 18 项附件逐项匹配，覆盖 Windows、macOS 和 Linux 的 x64 与 ARM64 软件包，以及 Chrome 扩展。[正式安装包](https://github.com/nehcuh/cmspark/releases/tag/v1.14.0) · [SHA-256 清单](https://github.com/nehcuh/cmspark/releases/download/v1.14.0/SHA256SUMS-INSTALLERS.txt)

本次交付包括[会议纪要编辑、AI 问答与图文排版](https://github.com/nehcuh/cmspark/pull/956)和[桌面 Material 3 Expressive 改版](https://github.com/nehcuh/cmspark/pull/958)。会议校订覆盖双稿命中预览、原始转写核对、跨窗口保存与重开。桌面验收覆盖真实 Chrome、Windows 安装器与 150% 缩放的 WPF 浮窗，另有 Linux GTK 图形测试。macOS AppKit 视觉效果尚待实机核对。

## 1.13.6 正式发布

2026-12-01 发布。标签 `v1.13.6` 指向主线提交 `7ba1a109`。[PR #954](https://github.com/nehcuh/cmspark/pull/954) 的 13 项检查（Windows census 首次因原生 PowerShell 进程超时被 SIGTERM，保留证据后仅重跑失败 job 通过）、合并后[主线 CI](https://github.com/nehcuh/cmspark/actions/runs/46628874128)、[三平台发布预演](https://github.com/nehcuh/cmspark/actions/runs/46628888788)与[六平台安装器预演](https://github.com/nehcuh/cmspark/actions/runs/46628898640)均通过。[正式 Release 构建](https://github.com/nehcuh/cmspark/actions/runs/46633940550)与[同标签安装器构建](https://github.com/nehcuh/cmspark/actions/runs/46633942677)通过。

已逐项核对 **19 项公开附件**的本机字节数、SHA-256 与 GitHub 摘要（18/18 一致），覆盖 macOS、Windows、Linux 的 x64 和 ARM64 安装包以及 Chrome 扩展；`SHA256SUMS-INSTALLERS.txt` 的 18 条记录与其余 18 项附件逐项一致。[正式安装包](https://github.com/nehcuh/cmspark/releases/tag/v1.13.6) · [SHA-256 清单](https://github.com/nehcuh/cmspark/releases/download/v1.13.6/SHA256SUMS-INSTALLERS.txt)

包含两项修复：目录选择响应扁平化与迁移入口（[PR #952](https://github.com/nehcuh/cmspark/pull/952)）、会议纪要仅转写生成选项与超时引导（[PR #953](https://github.com/nehcuh/cmspark/pull/953)）。两个 PR 均经独立非作者复审并通过全部 CI 检查后合并。

目录选择、恢复内置目录和迁移确认现在统一返回扁平状态，选择后立即显示有效路径与来源；操作错误优先于视图错误。纪要可选择仅基于录音转写生成，画面证据默认保留且需要用户明确关闭；纯转写纪要不会因未使用的画面文件变化误判过期。

发布前验证：版本锁步 18 文件一致、发布快速质量门、扩展 2143 项测试与生产构建、OrbStack 隔离 Companion 全量测试与 settings-web 22 项。真实 macOS 目录选择器、迁移界面和纪要模型超时仍需安装后手测。

## 1.13.5 正式发布

2026-12-01 发布。标签 `v1.13.5` 指向主线提交 `b86a37b9`。[PR #951](https://github.com/nehcuh/cmspark/pull/951) 的 13 项检查、合并后[主线 CI](https://github.com/nehcuh/cmspark/actions/runs/46586928597)、[三平台发布预演](https://github.com/nehcuh/cmspark/actions/runs/46586989783)与[六平台安装器预演](https://github.com/nehcuh/cmspark/actions/runs/46586995508)均通过。[正式 Release 构建](https://github.com/nehcuh/cmspark/actions/runs/46590635044)与[同标签安装器构建](https://github.com/nehcuh/cmspark/actions/runs/46590685983)通过。

已逐项核对 **19 项公开附件**的本机字节数、SHA-256 与 GitHub 摘要（18/18 一致），覆盖 macOS、Windows、Linux 的 x64 和 ARM64 安装包以及 Chrome 扩展；`SHA256SUMS-INSTALLERS.txt` 的 18 条记录与其余 18 项附件逐项一致。[正式安装包](https://github.com/nehcuh/cmspark/releases/tag/v1.13.5) · [SHA-256 清单](https://github.com/nehcuh/cmspark/releases/download/v1.13.5/SHA256SUMS-INSTALLERS.txt)

包含三项修复：会议整屏共享失败分类与固定停止/生成入口（[PR #948](https://github.com/nehcuh/cmspark/pull/948)）、macOS 快速对话原生窗口不再新开 Chrome（[PR #949](https://github.com/nehcuh/cmspark/pull/949)）、Mini 延时截图十字光标与 macOS 目录选择 -1700（[PR #950](https://github.com/nehcuh/cmspark/pull/950)）。三个 PR 均经独立非作者复审并通过全部 CI 检查后合并。

会议整屏共享现在区分用户取消、权限拒绝、无共享音轨、无媒体与来源丢失；无系统音轨时仅在用户明确同意后单次改用麦克风，不静默扩采；停止与生成入口固定可见，macOS 录制窗口浮层。macOS 快速对话使用原生 WKWebView，保留线程/Cookie/关闭清理并补看门狗与重开排队。延时截图框选强制十字光标并在退出恢复；目录选择默认位置只用已存在目录。

发布快速质量门首次运行时拦截了新公布的 cross-spawn critical 公告（GHSA-ghv9-86vm-4v8m）；已对 cross-spawn、hono、@hono/node-server、fast-uri、ip-address 做 semver 兼容性安全升级后重跑通过。剩余 fflate（无修复）与 uuid（需 node-notifier 破坏性大版本）为 moderate，不在 `--audit-level=high` 门槛内，记录待后续处理。

发布前验证：版本锁步 18 文件一致、发布快速质量门、扩展 2143 项测试与生产构建、OrbStack 隔离 Companion 全量测试（0 失败）与 settings-web 22 项；合并后主线 CI、三平台发布预演与六平台安装器预演通过后打标签正式构建。真实 Chrome 系统选择器、macOS ScreenCaptureKit 与原生窗口手感、Linux parec 实机行为仍需平台手测。

## 1.13.4 正式发布

2026-11-30 发布。标签 `v1.13.4` 指向主线提交 `cdc58699`。[PR #947](https://github.com/nehcuh/cmspark/pull/947) 的 13 项检查、合并后[主线 CI](https://github.com/nehcuh/cmspark/actions/runs/46451462041)、[三平台发布预演](https://github.com/nehcuh/cmspark/actions/runs/46451508237)与[六平台安装器预演](https://github.com/nehcuh/cmspark/actions/runs/46451544544)均通过。[正式 Release 构建](https://github.com/nehcuh/cmspark/actions/runs/46456217113)与[同标签安装器构建](https://github.com/nehcuh/cmspark/actions/runs/46459480474)通过。

已逐项核对 **19 项公开附件**的本机字节数、SHA-256 与 GitHub 摘要，覆盖 macOS、Windows、Linux 的 x64 和 ARM64 安装包以及 Chrome 扩展；`SHA256SUMS-INSTALLERS.txt` 的 18 条记录与其余 18 项附件逐项一致。[正式安装包](https://github.com/nehcuh/cmspark/releases/tag/v1.13.4) · [SHA-256 清单](https://github.com/nehcuh/cmspark/releases/download/v1.13.4/SHA256SUMS-INSTALLERS.txt)

会议视频默认整个屏幕，支持开始前切换窗口；Windows Mini 与 macOS 视觉几何对齐。设置新增三档对话字体，默认工作目录改为 `~/CMspark-project`，支持用户选目录和带全量验证、回滚保护、独立回收站确认的安全迁移，不会在更新时自动迁移数据。

Worker 启动/取消/重启统一使用 execution 身份，启动失败保留结构化终态并继续走现有 Attempt/L2 恢复；成功、失败、轮数上限和取消后的任务 tab 只在所有权与捕获证据仍匹配时清理，用户或其他 worker 页面不误关。版本同步和发布质量门统一到共享实现，主 CI、Release、安装器及独立扩展包使用相同检查。
## 1.13.3 正式发布

2026-11-30 发布。标签 `v1.13.3` 指向主线提交 `48abbdf9`。[PR #932](https://github.com/nehcuh/cmspark/pull/932) 的 13 项检查、合并后[主线 CI](https://github.com/nehcuh/cmspark/actions/runs/46286469194)、[三平台发布预演](https://github.com/nehcuh/cmspark/actions/runs/46286515055)与[六平台安装器预演](https://github.com/nehcuh/cmspark/actions/runs/46286520737)均通过。[正式 Release 构建](https://github.com/nehcuh/cmspark/actions/runs/46317148656)与[同标签安装器构建](https://github.com/nehcuh/cmspark/actions/runs/46319066350)通过。

已逐项核对 **19 项公开附件**的本机字节数、SHA-256 与 GitHub 摘要，覆盖 macOS、Windows、Linux 的 x64 和 ARM64 安装包以及 Chrome 扩展；`SHA256SUMS-INSTALLERS.txt` 的 18 条记录与其余 18 项附件逐项一致。[正式安装包](https://github.com/nehcuh/cmspark/releases/tag/v1.13.3) · [SHA-256 清单](https://github.com/nehcuh/cmspark/releases/download/v1.13.3/SHA256SUMS-INSTALLERS.txt)

桌面最大权限确认语在比较与提交前进行 NFC 规范化并去除首尾空白，中文输入法 composition 结束时同步输入值。授权弹窗对授权范围未返回、无符合条件应用、缺少发图接收模型、无人值守已武装及确认语不符显示对应阻塞原因；打开弹窗和设置时刷新授权状态，授权失败保留实际原因并引导重新打开刷新。

快速对话改用无浏览器、桌面或其他执行工具的独立提示，不再伪装可用工具或声称已执行外部动作。发送与停止增加超时处理，编辑重发和新建分支采用有界等待；迟到的旧停止回包不会误结束后续运行，停止结果未确认时不会被旧 idle 回包解除忙碌状态。消息列表支持复制、编辑重发和新建分支，运行中可停止；编辑草稿在轮询、流式刷新及结果未确认期间保留，权威运行或历史变更后才清理，并补充消息操作、编辑状态与触屏布局 UI。

## 1.13.2 正式发布

2026-11-29 10:09（北京时间）发布。标签 `v1.13.2` 指向主线提交 `f10f7b64`。已逐项核对 19 项公开附件的大小与 GitHub SHA-256 摘要，覆盖 macOS、Windows、Linux 的 x64 和 ARM64 安装包以及 Chrome 扩展；`SHA256SUMS-INSTALLERS.txt` 的 18 条记录与其余 18 项附件逐项一致。[正式安装包](https://github.com/nehcuh/cmspark/releases/tag/v1.13.2) · [主线 CI](https://github.com/nehcuh/cmspark/actions/runs/46211141618) · [发行构建](https://github.com/nehcuh/cmspark/actions/runs/46213328410) · [同标签安装器](https://github.com/nehcuh/cmspark/actions/runs/46214498726) · [SHA-256 清单](https://github.com/nehcuh/cmspark/releases/download/v1.13.2/SHA256SUMS-INSTALLERS.txt)

修复「会议画面理解」的选模：在「模型与服务 → 会议画面理解」选择已配置的视觉服务并开启复用主模型时，会议画面与截图使用同一套选模逻辑，主模型支持图片时直接使用主模型，不再回落到独立视觉服务；关闭复用或主模型不支持图片时仍使用独立配置。设置页展示的视觉服务与实际运行一致。用法见[会议记录指南](meeting-and-dictation-user-guide.md)。[实现 #931](https://github.com/nehcuh/cmspark/pull/931)

## 1.13.1 正式发布

2026-11-28 17:20（北京时间）发布。标签 `v1.13.1` 指向主线提交 `49673f19`。已逐件下载并核对 19 项公开附件的 SHA-256，覆盖 macOS、Windows、Linux 的 x64 和 ARM64 安装包以及 Chrome 扩展。[正式安装包](https://github.com/nehcuh/cmspark/releases/tag/v1.13.1) · [主线 CI](https://github.com/nehcuh/cmspark/actions/runs/46125375386) · [发行构建](https://github.com/nehcuh/cmspark/actions/runs/46128792757) · [同标签安装器](https://github.com/nehcuh/cmspark/actions/runs/46128794356) · [校验记录](https://github.com/nehcuh/cmspark/actions/runs/46130517127)

Mini 的「资料搜索」可同时查知识库正文和历史对话。点开结果会在小窗定位并高亮对应段落，返回后可继续浏览和翻页。使用方式见[个人工作台指南](personal-workspace.md)。[需求 #929](https://github.com/nehcuh/cmspark/issues/929) · [实现 #930](https://github.com/nehcuh/cmspark/pull/930)

## 1.13.0 正式发布

2026-11-28 15:00（北京时间）发布。标签 `v1.13.0` 指向主线提交 `96fa2637`。治理改动随小窗会议录制、跨平台转写及 MCP 工具按需加载一起交付。[正式安装包](https://github.com/nehcuh/cmspark/releases/tag/v1.13.0) · [合并记录](https://github.com/nehcuh/cmspark/pull/927)

两条托管 Windows 检查均通过 WebView2 启动、表单确认和持久化验收。macOS、Windows 和 Linux 的 x64、ARM64 安装器均用随包 Whisper 完成音频转写。[主线 CI](https://github.com/nehcuh/cmspark/actions/runs/46115868251) · [正式构建](https://github.com/nehcuh/cmspark/actions/runs/46118075626) · [同标签安装器](https://github.com/nehcuh/cmspark/actions/runs/46118077950)

19 项公开附件已逐件下载核对大小和 SHA-256，安装器总清单覆盖其余 18 项附件。[校验记录](https://github.com/nehcuh/cmspark/actions/runs/46119260791) · [SHA-256 清单](https://github.com/nehcuh/cmspark/releases/download/v1.13.0/SHA256SUMS-INSTALLERS.txt)

Mini 浮球的单击菜单、长按快聊和延时截图操作见[个人工作台指南](personal-workspace.md)。小窗会议、转写语言、纪要和章节见[会议记录指南](meeting-and-dictation-user-guide.md)。相关需求见 [#921](https://github.com/nehcuh/cmspark/issues/921) 和 [#922](https://github.com/nehcuh/cmspark/issues/922)。

小窗支持回放和导出会议录音，以及从选定窗口或屏幕录制的视频。[会议录制与文件](https://github.com/nehcuh/cmspark/issues/926)

使用官方 DeepSeek Flash 的主对话支持按需加载已授权的 MCP 工具。适用范围和调用方式见 [MCP 指南](mcp.md)。

## 1.12.0 正式发布

2026-11-27 发布，提供 macOS、Linux 和 Windows 的桌面 Mini 功能。[v1.12.0 安装包](https://github.com/nehcuh/cmspark/releases/tag/v1.12.0)

## 1.10.0 正式发布

自研电脑操控、可选主模型视觉与桌面最大权限的变更已在 macOS 和 Windows 登录桌面实测。Windows 记录包含表单提交、输入中途急停、后台 UIA、单帧图像授权及安装包核验。本版沿用 v1.9.1 的发布签名方式。干净 macOS 用户首次安装、同一 Developer ID 签名的两个版本原位覆盖升级仍待验。[Windows 记录](audit/reviews/native-computer-windows-20261125.md) · [macOS 记录](audit/reviews/native-computer-macos-paired-20261125.md)

2026-11-25 15:23:13（北京时间）正式发布。标签 `v1.10.0` 指向 `9befde2bc6de2e974542e74f5e01e5365e75e032`，完整 Git 树为 `a1c91c1eccc386969530f3a4257cdb51dbaf558c`。

发行源的[主线 CI](https://github.com/nehcuh/cmspark/actions/runs/45562454456)、[Linux ARM 集成](https://github.com/nehcuh/cmspark/actions/runs/45562454443)、[ARM 验收](https://github.com/nehcuh/cmspark/actions/runs/45562454407)、[Windows 会话恢复](https://github.com/nehcuh/cmspark/actions/runs/45562454483)通过。同提交的[三平台发布预演](https://github.com/nehcuh/cmspark/actions/runs/45562499063)与[安装器预演](https://github.com/nehcuh/cmspark/actions/runs/45562511771)通过。

[正式 Release 构建](https://github.com/nehcuh/cmspark/actions/runs/45565851595)与[同标签安装器构建](https://github.com/nehcuh/cmspark/actions/runs/45565857159)通过。补齐任务重新下载 19 项公开附件，逐件核对字节数与 SHA-256。公开资产与任务回执逐项一致。全量清单的 18 条记录与其余 18 项附件的公开摘要一致，清单自身也通过摘要核对。[补齐与校验记录](https://github.com/nehcuh/cmspark/actions/runs/45567809159)

Windows x64 正式 Setup 与 ZIP 的下载大小、SHA-256 均与 GitHub 一致。ZIP 中 6,617 个有效负载文件与 Setup 中的同名文件逐项相同，包内 CLI 返回 `cmspark-agent v1.10.0`。核验使用隔离解包副本，Windows 原位覆盖安装仍待验。[Windows 验收与正式文件摘要](audit/reviews/native-computer-windows-20261125.md)

## 1.9.1 正式发布

看图与截图设置新增显式「复用主模型」开关，关闭复用后使用保留的独立视觉配置。截图分析总开关与实际选模一致；输入框原生图片、文档内嵌图片保持原有独立选模，文档视觉分析仍受自己的开关控制。需求与实现见 [#904](https://github.com/nehcuh/cmspark/issues/904) / [PR #905](https://github.com/nehcuh/cmspark/pull/905)。

2026-11-24 22:44:23（北京时间）正式发布，标签 `v1.9.1` 指向源码提交 `30a7356938bd5a44894be7a00b9cb7b63e5dc49f`，完整树为 `a641556c50dc6a105da5683464121a92bacb8327`。标签保留发布前准备状态，本页为发布后的交付回执。

- 精确发行源的[主线 CI](https://github.com/nehcuh/cmspark/actions/runs/45409736855)、[Linux ARM 集成](https://github.com/nehcuh/cmspark/actions/runs/45409736808)、[ARM 验收](https://github.com/nehcuh/cmspark/actions/runs/45409737085)与[Windows 会话恢复](https://github.com/nehcuh/cmspark/actions/runs/45409736813)共 10 项检查通过；同提交的[三平台发布预演](https://github.com/nehcuh/cmspark/actions/runs/45409751775)和[安装器预演](https://github.com/nehcuh/cmspark/actions/runs/45409758828)均通过。
- [正式 Release 构建](https://github.com/nehcuh/cmspark/actions/runs/45414670226)及[同标签六平台安装器与 Chrome 扩展构建](https://github.com/nehcuh/cmspark/actions/runs/45415183192)全部通过。发行地址见 [v1.9.1](https://github.com/nehcuh/cmspark/releases/tag/v1.9.1)。
- Windows x64 本机使用公开 Setup 安装器换装，安装器 SHA-256 为 `41603453548a7dd9fc511a1a719c0e3a80546fb5db3736c4670889ea6cecdb18`，与 GitHub digest 及基础校验清单一致；安装退出码 0。官方 ZIP 的 6,617 个文件与安装目录逐一核对一致，Windows 宿主脚本 32 个全部一致。注册表与包内 CLI 均为 1.9.1；新启动进程使用安装目录的 Node 与 Companion，健康检查正常，配置文件摘要保持不变。
- 两个既有 Chrome 个人资料使用的扩展目录均已更新为官方 1.9.1 文件。浏览器控制工具无法可靠识别当前 URL，已停止自动操作；扩展的手动重新加载及浏览器运行版本仍待用户确认。此处不计作浏览器验收通过。

## 1.9.0 正式发布

2026-11-24 16:55:46（北京时间）正式发布，源码提交为 `9970ed3a2cb66e280cd4b63f254abd5efded64f1`。正式 [Release 构建](https://github.com/nehcuh/cmspark/actions/runs/45358153095)与[六平台安装器构建](https://github.com/nehcuh/cmspark/actions/runs/45358156509)均通过；[安装包](https://github.com/nehcuh/cmspark/releases/tag/v1.9.0)已公开。

### 1.9.0 验收范围

聊天截图采集、识别回执和待办候选改进见 [#900](https://github.com/nehcuh/cmspark/issues/900)。固定可见窗口的物理双屏、真实聊天客户端和 Wayland 选窗回传仍待现场验收。

## 1.8.1 发布准备

缓存命中优化已合入 [PR #899](https://github.com/nehcuh/cmspark/pull/899)。供应商实测覆盖合成请求，发布后正常流量由 [#898](https://github.com/nehcuh/cmspark/issues/898) 持续跟踪。

## 1.8.0

2026-11-24 00:39:25 UTC 正式发布，标签指向 `bd841e56456d60f9d1674e16732b0058acd9ae7f`。发行源主线 10 项检查、三平台发布预演及安装器预演均通过。正式版共 19 项附件，已核对下载文件与公开 SHA-256。[正式发行](https://github.com/nehcuh/cmspark/releases/tag/v1.8.0) · [正式构建](https://github.com/nehcuh/cmspark/actions/runs/45296715577) · [同标签安装器](https://github.com/nehcuh/cmspark/actions/runs/45296730128)

桌面会议可选择保留变化画面，确认后交给已有视觉模型识别，生成带时间和来源的纪要。实际覆盖与采样限制见[浏览器和本机模型验收](audit/meeting-visual-evidence-20261124.md)。

## 1.7.2

2026-11-23 15:43:46 UTC 正式发布，标签指向 `58960958596328b18c11a49277645aa5eb157ea9`。发行源主线 10 项检查、同树三平台预演和同标签正式 Release 构建均通过。附件与校验清单见 [v1.7.2 Release](https://github.com/nehcuh/cmspark/releases/tag/v1.7.2)，全平台安装器来自[同标签构建](https://github.com/nehcuh/cmspark/actions/runs/45205695995)。

Windows x64 本机听写新增 CUDA / Vulkan 可选运行组件、显卡识别与实际执行状态。RTX 4080 SUPER 的同音频转写、CPU 回退和取消恢复见[实际验收记录](audit/windows-voice-gpu-20261123.md)。AMD / Intel 的实体卡执行仍待验证。正式发布和附件状态以 [v1.7.2 Release](https://github.com/nehcuh/cmspark/releases/tag/v1.7.2) 为准；本功能不新增 Windows ARM64 或非 Windows GPU 支持承诺。

## 1.7.1

2026-11-23 正式发布，公开附件共 19 项。[v1.7.1 Release](https://github.com/nehcuh/cmspark/releases/tag/v1.7.1)

## 1.6.0

2026-11-22 发布，标签指向 `84c88647`，共有 19 项公开附件。[v1.6.0 Release](https://github.com/nehcuh/cmspark/releases/tag/v1.6.0)

## 1.5.0

2026-11-21 发布，标签指向 `712b94e3`，共有 19 项公开附件。[v1.5.0 Release](https://github.com/nehcuh/cmspark/releases/tag/v1.5.0)

## 1.4.0

历史发行版本为 [v1.4.0 Release](https://github.com/nehcuh/cmspark/releases/tag/v1.4.0)。设置与模型中心支持按场景配置模型、会议录音导入和一句话配置。

## 1.3.1

- 正式标签 `v1.3.1` 指向 `79a5af9829c014f0281c604c709e2f7f0eac0477`。2026-11-21 发布，公开资产共 19 项。 [正式发行](https://github.com/nehcuh/cmspark/releases/tag/v1.3.1) · [安装器校验清单](https://github.com/nehcuh/cmspark/releases/download/v1.3.1/SHA256SUMS-INSTALLERS.txt)

- 本版恢复 Chrome 扩展窄栏与弹出对话框的紧凑导航布局。发布内容见 [CHANGELOG](../CHANGELOG.md) 与 [#867](https://github.com/nehcuh/cmspark/pull/867)。
- 合并候选同时包含外部模型输出预算、自动知识注入，以及 Windows Apps 与 macOS 选择框的验收夹具修复。[#875](https://github.com/nehcuh/cmspark/pull/875) · [#874](https://github.com/nehcuh/cmspark/pull/874) · [#871](https://github.com/nehcuh/cmspark/pull/871)

## 1.3.0

- 正式标签 `v1.3.0` 指向 `32227749b0fb4ab394dac8f4bf15e31a84763b97`，于 2026-11-20 发布。公开资产共 19 项。[GitHub Release](https://github.com/nehcuh/cmspark/releases/tag/v1.3.0) · [安装器校验清单](https://github.com/nehcuh/cmspark/releases/download/v1.3.0/SHA256SUMS-INSTALLERS.txt)

- 发布基线为 main `1f8daa1176f232c1893056843b8446813e735410`，包含 [#861](https://github.com/nehcuh/cmspark/pull/861) 和 [#869](https://github.com/nehcuh/cmspark/pull/869)。#869 的最后提交 `12fcfff2` 通过全部 10 项检查。Windows 的 WebView2 回调和 Apps 枚举在原时限内通过；macOS 完成两次真实选择框交互、核对目录并正常退出，耗时 37.18 秒。[原生平台 CI](https://github.com/nehcuh/cmspark/actions/runs/44666158868)
- 聊天外部转写已在该合并里实现，范围以已审的[用户指南 §2.8](meeting-and-dictation-user-guide.md) 为准：只发送聊天麦克风这一段；会议不走这条地址。该 head 的四条 workflow 均 success：[CI 44238627364](https://github.com/nehcuh/cmspark/actions/runs/44238627364)、[Session save recovery 44238627291](https://github.com/nehcuh/cmspark/actions/runs/44238627291)、[ARM acceptance 44238627294](https://github.com/nehcuh/cmspark/actions/runs/44238627294)、[Linux integration ARM 44238627250](https://github.com/nehcuh/cmspark/actions/runs/44238627250)。本准备没有重跑它们。
- 没有对真实 DeepSeek 或 OpenAI 转写服务做准确率测量或实服务验收。#860 保持开放。本机 Whisper 的速度和准确率优化仍是以后的计划。#853 保持开放。

## 1.2.1

- annotated tag `v1.2.1` 对象 `9a85685ee51eeb3057360d516c5b05744b299450`，peeled commit `cc39bd3eaf8b8baa6d778105083a3d08dd2d893e`。[v1.2.1 Release](https://github.com/nehcuh/cmspark/releases/tag/v1.2.1) 已于 2026-11-18T04:49:07Z 发布，不是 draft，也不是 prerelease。
- 公开资产 19 项。先上传的 6 项摘要没有被后补资产覆盖：`SHA256SUMS` 为 `b566b89ee08ea75475388cac889e8b2d346ddf65b018d71f41fe96851d4c9cbf`，`SHA256SUMS.txt` 为 `7383fc893043c528f163285b6d9e5875eafbe47cc18fff4ce5953898cd7d59fb`。后补 12 项与 [SHA256SUMS-INSTALLERS.txt](https://github.com/nehcuh/cmspark/releases/download/v1.2.1/SHA256SUMS-INSTALLERS.txt)（1170 字节，`444f39e114bdd88d2784f76fcaaadd23d55f8c9e6b740d5557942aa7d906f193`）逐行一致，并与 GitHub digest 一致。没有在这条记录里把 DMG 挂载或 Windows 安装器 smoke 写成已完成。
- 行为仍是能力档 list 显示修复。外部聊天转写不在本版。#853 保持开放。不改变 enterprise 档恒提供 shell，不改变命令授权。

## 1.2.0

- annotated tag `v1.2.0` 对象 `77e601c796bc8e33e923504fbb60eccc242dee40`，peeled commit `55f82f93434b4d1dc6edf69412b16cbbdf923434`。[v1.2.0 Release](https://github.com/nehcuh/cmspark/releases/tag/v1.2.0) 已发布，不是 draft，也不是 prerelease。本准备核到公开资产数量为 19。没有在本提交重算每一份 digest，也没有把 DMG 挂载或 Windows 安装器 smoke 写成已完成。
- 行为说明见 [CHANGELOG](../CHANGELOG.md) 的 1.2.0。最近对话仍没有「全部 / 项目 / 项目外」筛选。

## 1.1.0

- 标签 `v1.1.0` 的 peeled commit 是 `4b1f4891db39d945c31b2b226bfa7eb58db0337d`。[v1.1.0 Release](https://github.com/nehcuh/cmspark/releases/tag/v1.1.0) 已发布。行为说明见 [CHANGELOG](../CHANGELOG.md) 的 1.1.0：enterprise shell、即时保存，以及 #853 迟到 `modules.list` 只影响展示。
- 该版 19 项资产的完整回执不在这条 main 上。本准备不并入未合并的文档回执，也不把 DMG 包内 CLI 或签名写成已在本提交重新核验。

## 1.0.1 正式发行回执

- 附件解析修复 [PR #850](https://github.com/nehcuh/cmspark/pull/850) 与 macOS 原生验收优化 [PR #851](https://github.com/nehcuh/cmspark/pull/851) 已合入。标签 `v1.0.1` 指向 `06d5727142a250509bb00a1f1bb976309df50655`；该提交的[主线 CI](https://github.com/nehcuh/cmspark/actions/runs/43212532048)、[ARM](https://github.com/nehcuh/cmspark/actions/runs/43212531931)、[Linux ARM 集成](https://github.com/nehcuh/cmspark/actions/runs/43212532137)与[会话持久化](https://github.com/nehcuh/cmspark/actions/runs/43212531958)共 10 项检查通过。完整 tree 为 `84bc276dae45a8470149b15bd3603b6fa876ea18`，与已通过[发布预演](https://github.com/nehcuh/cmspark/actions/runs/43208604627)和[安装器预演](https://github.com/nehcuh/cmspark/actions/runs/43208613087)的候选一致。
- 正式发布时间为 2026-11-12 20:31:12（北京时间）。[正式 Release 构建](https://github.com/nehcuh/cmspark/actions/runs/43216610549)与[同标签安装器构建](https://github.com/nehcuh/cmspark/actions/runs/43216641707)全部通过；发行记录为 latest、draft=false、prerelease=false。提供 macOS／Windows／Linux 的 x64 与 ARM64 安装包，以及独立 Chrome 扩展 ZIP。
- 共 19 项资产已上传，三个校验清单、所有资产名称、大小及 GitHub SHA-256 摘要已核对，见[安装器校验清单](https://github.com/nehcuh/cmspark/releases/download/v1.0.1/SHA256SUMS-INSTALLERS.txt)。正式 macOS ARM64 DMG 已只读挂载核验镜像、应用签名与宿主 CDHash，包内 CLI 返回 `cmspark-agent v1.0.1`。
- macOS 工作区验收只减少父窗口与 sheet 的重复全量查找，保留原 45 秒时限、唯一性／可点击性、同实例身份／ACK、真实选择／取消及关闭门禁。历史间歇超时的物理原因仍未证明；诊断运行通过不作为根因证明。

## 1.0.0 正式发行回执

- [PR #849](https://github.com/nehcuh/cmspark/pull/849) 与[版本准备 PR #847](https://github.com/nehcuh/cmspark/pull/847) 已合入。标签 `v1.0.0` 指向 `14603ff67cd82337feffa7f56c670bbf0555c1c6`；该提交的[主线 CI](https://github.com/nehcuh/cmspark/actions/runs/43170594301)、[ARM](https://github.com/nehcuh/cmspark/actions/runs/43170594339)、[Linux ARM 集成](https://github.com/nehcuh/cmspark/actions/runs/43170594329)与[会话持久化](https://github.com/nehcuh/cmspark/actions/runs/43170594296)共 10 项检查通过。完整 tree 为 `cbabc61d9b44fcc7866cbf5ac9f1e428a1a3eb9c`，与已通过[发布预演](https://github.com/nehcuh/cmspark/actions/runs/43164462622)和[安装器预演](https://github.com/nehcuh/cmspark/actions/runs/43164467995)的候选一致。
- 正式发布时间为 2026-11-12 15:30:32（北京时间）。[正式 Release 构建](https://github.com/nehcuh/cmspark/actions/runs/43173917764)与[同标签安装器构建](https://github.com/nehcuh/cmspark/actions/runs/43173924588)均通过；发行记录为 latest、draft=false、prerelease=false。提供 macOS／Windows／Linux 的 x64 与 ARM64 安装包，以及独立 Chrome 扩展 ZIP。
- [隔离安装升级／恢复验收](https://github.com/nehcuh/cmspark/actions/runs/43170063318)使用官方 0.9.1 DEB、真实 Chrome 配置与上述同树 1.0.0 候选安装器，验证项目、历史、设置和配对保留，真实工具往返与断线重连通过。两个任务页在提前释放／成功结束时关闭，关闭后的证据可回查，原有用户页保留；恢复备份与 0.9.1 也通过。解压版扩展升级与恢复均经 `chrome://extensions` 正常重新加载，并检查实际运行代码。
- 共 19 项资产已上传，三个校验清单、所有资产名称及 GitHub SHA-256 摘要已核对，见[安装器校验清单](https://github.com/nehcuh/cmspark/releases/download/v1.0.0/SHA256SUMS-INSTALLERS.txt)。正式 macOS ARM64 DMG 已只读挂载核验镜像、应用签名与宿主 CDHash，包内 CLI 返回 `cmspark-agent v1.0.0`。

## 0.9.1 正式发行回执

- [PR #844](https://github.com/nehcuh/cmspark/pull/844) 通过 10 项检查后合入 `6f2b6938`。标签 `v0.9.1` 指向 `b9b29d8fc616cf9b52bd388f1603a4827efb0903`。该提交的[主线 CI](https://github.com/nehcuh/cmspark/actions/runs/42489085068)、ARM、Linux ARM 集成和会话持久化共 10 项检查通过，[同提交发布预演](https://github.com/nehcuh/cmspark/actions/runs/42488540269)通过。
- 正式发布时间为 2026-11-08 22:55:03（北京时间）。[正式 Release 构建](https://github.com/nehcuh/cmspark/actions/runs/42490934297)与[同标签安装器构建](https://github.com/nehcuh/cmspark/actions/runs/42490936585)均通过。Linux x64／ARM64 的 DEB 和 RPM 均包含桌面入口与图标，Chrome 扩展提供独立 ZIP。
- 共 19 项资产的 SHA-256 已与 GitHub 摘要核对，见[安装器校验清单](https://github.com/nehcuh/cmspark/releases/download/v0.9.1/SHA256SUMS-INSTALLERS.txt)。正式 macOS ARM64 DMG 已只读挂载核验镜像、应用签名与宿主 CDHash，包内 CLI 返回 `0.9.1`。在途急停和精确输入的既有安装版验收记录见 [PR #844](https://github.com/nehcuh/cmspark/pull/844)。

## 0.9.0 正式发行回执

- [PR #839](https://github.com/nehcuh/cmspark/pull/839) 通过 10 项检查后合入 `f91e29ab`。[PR #840](https://github.com/nehcuh/cmspark/pull/840) 更新到该主线基线，通过 10 项检查后合入 `ddef9c80`。标签 `v0.9.0` 指向 `19763d73b91943579c634aca1842ae7c9234575d`。[主线 CI](https://github.com/nehcuh/cmspark/actions/runs/42455409059)、ARM、Linux ARM 集成、会话持久化与[同树发布预演](https://github.com/nehcuh/cmspark/actions/runs/42453619136)均通过。
- 正式发布时间为 2026-11-08 15:18:49（北京时间）。[正式 Release 构建](https://github.com/nehcuh/cmspark/actions/runs/42457168616)与[同标签安装器构建](https://github.com/nehcuh/cmspark/actions/runs/42457169844)均通过。Linux x64／ARM64 的 DEB 和 RPM 均含桌面入口与图标，Chrome 扩展以独立 ZIP 提供。
- 共 19 项资产已与 GitHub 的 SHA-256 摘要核对，见[安装器校验清单](https://github.com/nehcuh/cmspark/releases/download/v0.9.0/SHA256SUMS-INSTALLERS.txt)。本机使用同标签 macOS ARM64 DMG 完成换装，应用签名与 Companion 健康检查通过。

## 0.8.5 正式发行回执

- [PR #843](https://github.com/nehcuh/cmspark/pull/843) 的 10 项检查通过后合入 `9a52ad5c`。标签 `v0.8.5` 指向 `5a3606cfcdef61415b6e77101caa997dbe632525`。[主线 CI](https://github.com/nehcuh/cmspark/actions/runs/42383981682)、ARM、Linux ARM 集成、会话持久化与[同树发布预演](https://github.com/nehcuh/cmspark/actions/runs/42382995301)均通过。
- 正式发布时间为 2026-11-07 23:36:40（北京时间）。[正式 Release 构建](https://github.com/nehcuh/cmspark/actions/runs/42386075801)和[同标签安装器构建](https://github.com/nehcuh/cmspark/actions/runs/42386077660)均通过。Linux x64／ARM64 的 DEB 和 RPM 均包含桌面入口与图标，Chrome 扩展以独立 ZIP 提供。
- 正式包及补充安装器的 SHA-256 已与 GitHub 资产摘要核对，见[安装器校验清单](https://github.com/nehcuh/cmspark/releases/download/v0.8.5/SHA256SUMS-INSTALLERS.txt)。本机使用该 macOS ARM64 DMG 完成换装，应用签名与 Companion 健康检查通过。

## 0.8.4 正式发行回执

- PR #842 的 10 项检查通过后合入 `1c4c045b`。标签 `v0.8.4` 指向 `b981f2e9e00b032df421bd100b31ba29abd925e1`。主线 CI、ARM、会话持久化和同树发布预演通过。[PR #842](https://github.com/nehcuh/cmspark/pull/842) · [主线 CI](https://github.com/nehcuh/cmspark/actions/runs/42359913243) · [发布预演](https://github.com/nehcuh/cmspark/actions/runs/42359418417)
- macOS 实测使用真实聊天应用，允许群保存一份裁图，切换到另一群后标题不匹配且来源数量保持为一。实测配置和截图已清理。Linux X11 的真实原生夹具同样验证了切群拒绝。[Linux X11 验证](https://github.com/nehcuh/cmspark/actions/runs/42359913243/job/128365921831)
- 正式发布时间为 2026-11-07 18:10:03（北京时间）。同标签生成六种平台与架构安装器及独立 Chrome ZIP。正式包及补充资产的 SHA-256 已核对，本机 macOS ARM64 DMG 签名与 Companion 健康检查通过。[Release 构建](https://github.com/nehcuh/cmspark/actions/runs/42361744730) · [安装器构建](https://github.com/nehcuh/cmspark/actions/runs/42361746397) · [安装器校验清单](https://github.com/nehcuh/cmspark/releases/download/v0.8.4/SHA256SUMS-INSTALLERS.txt)

## 0.8.3 正式发行回执

- [PR #836](https://github.com/nehcuh/cmspark/pull/836) 的 10 项检查通过后合入 `e9c9b412`。正式标签 `v0.8.3` 指向 `0bebed7a1e5506c4d39a588ac9f96cb6aa397541`。[主线 CI](https://github.com/nehcuh/cmspark/actions/runs/42216182194) 和 ARM、会话持久化工作流均通过。
- [发布预演](https://github.com/nehcuh/cmspark/actions/runs/42212674692) 使用相同源码树。正式 [Release 工作流](https://github.com/nehcuh/cmspark/actions/runs/42219517582) 完成预检、依赖审计、三平台打包及发布，发布时间为 2026-11-06 20:52:31（北京时间）。
- [同标签安装器工作流](https://github.com/nehcuh/cmspark/actions/runs/42219519110) 的六个平台／架构构建及独立 Chrome ZIP 构建均通过。macOS ARM64 DMG 已用 GitHub 资产摘要和应用签名核对，并验证 Companion 启动后健康检查正常。

## 0.8.2 正式发行回执

- [PR #835](https://github.com/nehcuh/cmspark/pull/835) 的 10 项检查通过后合入 `8a012a8f`。正式标签 `v0.8.2` 指向 `efb6a837b72fc9e718b25f6adf142a6d8bf94659`。
- [正式发布构建](https://github.com/nehcuh/cmspark/actions/runs/42137849215)通过预检、依赖审计及三平台打包。正式发布时间为 2026-11-06 08:46:55（北京时间）。
- [同标签安装器构建](https://github.com/nehcuh/cmspark/actions/runs/42137862842)通过。x86_64 和 ARM64 的 DEB、RPM 由[补充发布任务](https://github.com/nehcuh/cmspark/actions/runs/42139714285)上传。Release 共 12 项资产，三份校验清单均已下载并与 GitHub 的资产摘要核对。

## 0.8.1 正式发行回执

- 发布范围包含 [PR #828](https://github.com/nehcuh/cmspark/pull/828) 的本机视觉、来源截图与大附件修复，以及 [PR #830](https://github.com/nehcuh/cmspark/pull/830) 的附件兼容性修复。Linux WPS 的标准 Office/PDF MIME 别名归一至对应标准类型，继续沿用上传白名单；聊天可导入内部确认为未加密标准 DOC 的 .wps，见 [Office 导入契约](office-import-contract.md)。
- 正式发布时间 **2026-11-05T07:06:08Z**，draft=false、prerelease=false。标签 `v0.8.1` 指向 `669f399906d404341135f2549940995a02e20944`，完整树为 `5980de0d1b7e28101e65c789f5cb1e11cbefdf4b`，包含附件修复提交 `9e753332`。标签内文档保留打标签前的准备状态，本页为发布后回执。
- 精确主线[正常 CI](https://github.com/nehcuh/cmspark/actions/runs/41980305278)及相关检查共 **10 SUCCESS**；同树候选的[三平台预演](https://github.com/nehcuh/cmspark/actions/runs/41979339691)通过；[正式 Release](https://github.com/nehcuh/cmspark/actions/runs/41983243784)预检、macOS arm64／Linux x64／Windows x64 打包和发布五个 job 全部 SUCCESS。发布前独立对抗与 Pi 复审均通过。
- 已实际下载四份二进制和两份校验清单，六项 API digest 与文件摘要相符，两份清单的四条二进制记录一致。正式 Linux ZIP 内 Companion 与扩展均为 **0.8.1**，双方均含 WPS MIME 归一及 .wps 支持。
- 正式 Linux x64 包在无网络容器中使用自带 Node **v22.23.4**，通过真实鉴权聊天上传与本地解析链路：WPS MIME DOCX 一份、四份公开 .wps 原件共 **5 次成功**，正文、数字和培训表结构符合预期；切换 PDF-only 白名单后 DOCX／.wps **2 次拒绝**，未新增用户消息。测试未使用用户私有文档。
- 本机已从该发行源码构建并换装 `/Applications/CMspark.app` **0.8.1**；签名有效，主程序与宿主单一 CDHash 均为 `a89c3a9e9f887be589a4fe07e4baa055d5647667`，与 staging 一致。应用已启动，后台由已安装包的 Node／Companion 运行，`127.0.0.1:23401/healthz` 正常。既有 Chrome 扩展目录已原位更新，身份和权限不变，Chrome 显示 **0.8.1／已重新加载**。本机 DMG 为本地构建产物，不混同 GitHub ZIP 资产。

下载：[正式 Release](https://github.com/nehcuh/cmspark/releases/tag/v0.8.1) · [SHA256SUMS](https://github.com/nehcuh/cmspark/releases/download/v0.8.1/SHA256SUMS) · [SHA256SUMS.txt](https://github.com/nehcuh/cmspark/releases/download/v0.8.1/SHA256SUMS.txt)。

| 文件 | 字节数 | SHA-256 |
|---|---:|---|
| [CMspark-Setup-v0.8.1.exe](https://github.com/nehcuh/cmspark/releases/download/v0.8.1/CMspark-Setup-v0.8.1.exe) | 106648744 | `523924ceacbc69b60e9c18e409e8f2901aa7a69ef5801ad447eb4d86b4040a46` |
| [cmspark-v0.8.1-linux-x64.zip](https://github.com/nehcuh/cmspark/releases/download/v0.8.1/cmspark-v0.8.1-linux-x64.zip) | 140704958 | `58eabaf7295b124fdcabf45f2a23f3ea721148dbc6f18892fa5500772d7a26f6` |
| [cmspark-v0.8.1-macos-arm64.zip](https://github.com/nehcuh/cmspark/releases/download/v0.8.1/cmspark-v0.8.1-macos-arm64.zip) | 158696204 | `cbc51473ba2733eccd1ddd2023f345a7b75d9df1202a9cf949d94a19b00ccf95` |
| [cmspark-v0.8.1-windows-x64.zip](https://github.com/nehcuh/cmspark/releases/download/v0.8.1/cmspark-v0.8.1-windows-x64.zip) | 164234843 | `0d08c22413f3276b93aa2fe200d2ef81ca4a9dac08c1079f42ac129d3589157c` |

以下保留 **0.8.0 正式发行回执**，核对日期为 2026-11-03。

## 0.8.0 历史源码、发行包与已安装应用

| 项目 | 当前事实 |
|---|---|
| 源码版本 | Companion 与扩展统一为 **0.8.0**；锁文件、CLI、协议声明和安装器默认值同步。 |
| GitHub 正式发行包 | [v0.8.0](https://github.com/nehcuh/cmspark/releases/tag/v0.8.0) 已于 **2026-11-03 06:23:26 UTC（北京时间同日）**正式发布，draft=false、prerelease=false；四份二进制与两份校验清单共 6 项资产已验证。 |
| 本机应用 | 2026-11-03 已从本地候选包换装为 **0.8.0**，签名、主程序／宿主标识和 `127.0.0.1:23401` 监听已验证。实际加载目录的扩展已重载，Chrome 已显示 **0.8.0／已重新加载**，本地换装完成。 |
| 本批动作 | 0.8.0 已正式发布，包含跨协议视觉、截图待办、Windows 稳定进程发现、指定聊天区域及最短 3 秒检查；采集和模型默认关闭。PR #826 已合并，精确主线 10 项检查与最终同树三平台预演通过，正式 tag Release 五项 job 及资产内容校验完成。 |

## 0.8.0 历史发布验收基线

视觉功能 [PR #823](https://github.com/nehcuh/cmspark/pull/823) 与 Windows 采集、版本和指南 [PR #824](https://github.com/nehcuh/cmspark/pull/824) 已合入主线 `b585eb6bc29baa2e2a0314dad2793de29a72209b`。测试准备和失败回执由 [PR #826](https://github.com/nehcuh/cmspark/pull/826) 完成并合入；最终主线与正式发布证据如下。

| 验收项 | 已核对事实 |
|---|---|
| 当前发布验收 | [PR #826](https://github.com/nehcuh/cmspark/pull/826) 的精确 head `7bbda8f9` **10 SUCCESS** 后 squash 合并为 `ab3c2ca9`。原 squash 消息携带历史 skip-ci 标记，随后仅加空元数据提交 `38a1d6e9` 触发主线检查；三者完整树均为 `2cdb5fba61d27adaa15444d68af1b7ddaace706a`。精确 `38a1d6e9` 的[主线检查](https://github.com/nehcuh/cmspark/actions/runs/41585511749) **10 SUCCESS**，不以 PR 结果代替 main；见 [PR 回执](audit/reviews/activity-826-shipping-7bbda8f9-ci.md)与[主线回执](audit/reviews/activity-826-main-38a1d6e9-ci.md)。 |
| Windows 定向原生 | 正式源码 `38a1d6e9` 活动 **28 PASS／0 FAIL／0 SKIP**（原 5 CPU＋4 Windows 路径及 19 源码控制）。真实 producer **12.198 秒**在原 15 秒调用／30 秒 case 内通过；GUI／OCR／完整范围及图片业务通过。原 MCP **11.250 秒**、interaction12 全通过，LOCAL／ARCHIVE／TERMINAL 收据 255／63／255，实际 PTY／ACP／确认、退出及清理通过。 |
| Windows 完整普查 | 精确主线 `38a1d6e9` canonical 原 MCP **7.728 秒**、interaction12 全通过；完整 census **9572 leaf PASS／67 SKIP／0 FAIL／0 CANCEL、157 suites**，complete／execution_complete 与实际 exit0 满足。公开 artifact13208667677 绑定精确 head／tree／run；census 内原 MCP **1.676 秒**。GUI／OCR／Scope 由独立 native lane 实际验证，不把既定跳过计作通过。 |
| macOS 原生 | 精确主线 `38a1d6e9` 全 lane 成功；原 MCP **8.915 秒**、Workspace **42.601 秒**，保持原 20／45 秒。interaction12 全通过；完整选择／持久化／重开／读取／取消、receipt1023／UI31、observer／xcode／原生子进程退出码 0 与租约释放通过；LOCAL／ARCHIVE／TERMINAL 全业务成功。 |
| 三平台发布预演 | 最终发行树 `ab3c2ca9` 的[正常 main 预演](https://github.com/nehcuh/cmspark/actions/runs/41585362043)预检与 macOS arm64／Linux x64／Windows x64 打包全成功，四个 ZIP／Setup artifact 已核对，发布步骤跳过。后续 `38a1d6e9` 仅改元数据，完整树及实际打包输入相同，未发现嵌入 commit SHA 的构建消费者，故复用此最终同树结果；见[预演回执](audit/reviews/activity-826-release-preview-ab3c2ca9.md)。 |
| 调用栈诊断已退役 | `aad9d65e` 的[最终任务](https://github.com/nehcuh/cmspark/actions/runs/41570019778)成功：23 项控制全通过，真实工具资格 OBSERVED／COMPLETE、OK／实际退出码 0，原 MCP **20 秒**完整业务及清理在 **10.747 秒**通过。本次没有超时或目标调用栈，旧原因仍未证实；[实际回执](audit/reviews/activity-826-mcp-stack-aad9d65e.md)保留前四次 NOT_RUN。临时入口及四脚本现已退役，正常 Release 保留两处 CPU 安装配置，最终发行树的正常 CI、三平台预演与正式发布现均已完成。 |
| 单次 MCP 反事实测量 | `6d42d79e` 的独立测量完整业务 **7.964 秒通过**，属于既定的非判别结果，不扩大原 20 秒、不替代 CI 或预演。旧延迟测量入口和两脚本已退役；当时原 Release／Node 清单逐字恢复，后续调用栈诊断及退役另记。[实际回执](audit/reviews/activity-826-mcp-probe-6d42d79e.md)归档保留。 |

测试改动保留新 CPU 驱动的[明确构建／运行边界裁决](audit/reviews/activity-826-cpu-build-separation-coordinator-decision.md)：编译由新增测试的 20 秒移至标准构建原有 120 秒，30 秒 case 仅计运行，不称旧端到端预算不变。Scope 用一次命中自有只读文本框的 OS 点击替换旧激活／焦点 setup，成功围栏与原前台、键盘焦点、10／180 秒及业务／清理断言保持；其[独立源码验证](audit/reviews/activity-826-scope-input-independent-source.md)与 [GLM 源码门](audit/reviews/activity-826-scope-input-glm-source.md)已通过。闭集拒绝原因及等待阶段的 [19 项源码控制与复审](audit/reviews/activity-826-activity-failure-glm-source.md)也已完成；`8aa98dbb` 中原有 9 项 Windows 活动用例已全部通过。新增源码控制的 Windows 路径缺陷经[实际旧红／新绿复现](audit/reviews/activity-826-path-harness-independent-repro.md)定位，仅修测试路径；[非作者源码验证](audit/reviews/activity-826-path-harness-independent-source.md)确认双路径和原断言保持，19 项定向测试通过。[增量 GLM 源码门](audit/reviews/activity-826-path-harness-glm-source.md)也已通过；修复后本地、独立与实际 Windows 定向 19 项均通过；路径修正不声称解释历史 MCP 超时；最新正常 CI 的实际结果以上表为准。

为完成当前需求的独立验证，活动步骤现在于自身准备完成后、MCP bootstrap 前执行；census 的实际 MCP 前缀不变，native lane 输入历史变化由[负责人明确裁决](audit/reviews/activity-826-activity-first-coordinator-decision.md)，[独立与 GLM 设计门](audit/reviews/activity-826-activity-first-glm-design.md)、[非作者源码核验](audit/reviews/activity-826-activity-first-independent-source.md)及 [GLM 源码门](audit/reviews/activity-826-activity-first-glm-source.md)均通过。原 MCP、interaction、census 与整体失败门禁继续生效；`273c1aff` 的 canonical MCP 门再次失败，原启动边界的唯一原因仍 UNKNOWN。上一轮据此停止追加阶段观测，未重试无变化任务、重置历史轮数或扩大时限；本轮用户继续授权后，限定的工具诊断与退役已完成，没有取得唯一 SDK 归因；不据此猜测产品补丁。已有测试准备、路径与 Release CPU 安装修正已由最终发行树的正常 CI 验收；当时的原生失败曾阻塞合并和发布，最终精确主线已通过上述完整验收。

2026-11-03 用户继续授权后的两路[宿主源码](audit/reviews/activity-826-mcp-resume-source-analysis.md)／[准备流程](audit/reviews/activity-826-mcp-resume-setup-analysis.md)复核没有确认产品源码缺陷。限定 CDB 工具诊断最终完成真实资格和原 MCP 业务，但未命中超时，对历史原因无判别；临时入口已按[非作者](audit/reviews/activity-826-probe-retirement-independent-source.md)与[实际 GLM 源码门](audit/reviews/activity-826-probe-retirement-glm-source.md)退役，不再追加工具探针。其后正常 `1e2fea18` 已通过 canonical MCP 与完整普查；其后仅修实际失败的 Apps 夹具逐条数组复制开销，并保留原错误的有限执行字段。单次调用、15 秒调用／30 秒 case／原 MCP 20 秒、生产者数据与全部断言保持；[非作者](audit/reviews/activity-826-apps-producer-independent-source.md)和[实际 GLM 源码门](audit/reviews/activity-826-apps-producer-glm-source.md)已通过，`0805bca0` 的真实 Windows producer 已在原时限内通过；该提交未通过的交互随后由 `a4ddaf13` 在原时限内实际通过，历史唯一原因仍不据此补记。

针对 `0805bca0` 的交互失败，LOCAL／ARCHIVE／TERMINAL 的未分发 Windows 夹具现明确增加一次自有窗口标题栏选择，补齐原被动前台汇合之前的初始输入条件。它只在 GitHub 托管 Windows 测试中运行，核当前窗口／PID、物理命中、遮挡、DPI 与文档身份；完整 move/down/up 插入及 DPI 恢复后才允许继续，拒绝或短输入不重试，原真实前台和 20／45 秒业务门保持。Dialog 只增加三个有界请求尝试字段，用来区分后续失败边界，不改变输入或业务顺序。该显式夹具输入契约已通过[独立设计门](audit/reviews/activity-826-initial-owned-input-independent-design.md)、[实际 GLM 设计门](audit/reviews/activity-826-initial-owned-input-glm-design.md)、[非作者源码门](audit/reviews/activity-826-initial-owned-input-independent-source.md)及[实际 GLM 源码门](audit/reviews/activity-826-initial-owned-input-glm-source.md)，相关 108 项与生成器 42 项检查通过。产品宿主和 macOS 输出不变；`a4ddaf13` 的实际 Windows 编译、两路完整交互及普查已通过。该轮另有真实 CI 消费者漏迁移：旧生成器密封未先执行既有行为逆变换，VM 缺少新增状态。单文件适配保留历史摘要和完整当前 wrapper，原 30 项加两项拒绝控制，同一官方命令由 23 PASS／7 FAIL 修复为 32 PASS／0 FAIL／0 SKIP；[非作者](audit/reviews/activity-826-native-join-consumer-independent-source.md)及[实际 GLM 源码门](audit/reviews/activity-826-native-join-consumer-glm-source.md)均通过，其后精确 PR `7bbda8f9` 与主线 `38a1d6e9` 的完整检查均已全绿；历史红灯仍保留。

正式发布已完成版本一致性、相关测试、精确 PR 和合并后 main CI，以及实际构建输入相同的最终三平台预演。`v0.8.0` 指向已通过的主线 `38a1d6e9`；[正式 Release 工作流](https://github.com/nehcuh/cmspark/actions/runs/41588183961) 五个 job 全部 SUCCESS，发布后四份二进制实际下载流的 SHA-256、六项资产 API digest 与两份校验清单的四行记录均相符。没有执行下载的安装器或二进制。标签内文档保留准备时事实，本页是发布后的正式回执。

[#457 历史验收台账](audit/0.7.0-20260907/release-acceptance.md) 的企业双场景仍未完成；0.7.0 已发布这一事实不证明该验收通过。0.8.0 沿用现有公开发行范围，不将该企业验收列为本次已完成能力；用户本次明确授权发布，未授权扩大企业能力声明。

## v0.8.0 正式发行资产

正式发布时间：**2026-11-03T06:23:26Z**；标签目标：`38a1d6e9ce1f58a842c41fe589bc68a1dd1448e7`，完整树：`2cdb5fba61d27adaa15444d68af1b7ddaace706a`。这四项为正式 Release 资产，大小和摘要不沿用预演的 Actions 外层归档。

下载：[正式 Release](https://github.com/nehcuh/cmspark/releases/tag/v0.8.0) · [SHA256SUMS](https://github.com/nehcuh/cmspark/releases/download/v0.8.0/SHA256SUMS) · [SHA256SUMS.txt](https://github.com/nehcuh/cmspark/releases/download/v0.8.0/SHA256SUMS.txt)。[独立正式发布回执](audit/reviews/activity-826-release-v0.8.0-ci.md)与本页记录实际发布结果。

| 文件 | 字节数 | SHA-256 |
|---|---:|---|
| [CMspark-Setup-v0.8.0.exe](https://github.com/nehcuh/cmspark/releases/download/v0.8.0/CMspark-Setup-v0.8.0.exe) | 106627995 | `8f909d741b338c207e5f916d7541e691c6d84a5021ac186b6720edb170a3042a` |
| [cmspark-v0.8.0-linux-x64.zip](https://github.com/nehcuh/cmspark/releases/download/v0.8.0/cmspark-v0.8.0-linux-x64.zip) | 140698076 | `1fcc5676398346a275e26ff0da75ed165bb214028e12c01c67024aef53483de6` |
| [cmspark-v0.8.0-macos-arm64.zip](https://github.com/nehcuh/cmspark/releases/download/v0.8.0/cmspark-v0.8.0-macos-arm64.zip) | 158689430 | `6691a8de8dcbb8891733ed2363f457ff92eb7db7f3547091f9e0c35c118b7684` |
| [cmspark-v0.8.0-windows-x64.zip](https://github.com/nehcuh/cmspark/releases/download/v0.8.0/cmspark-v0.8.0-windows-x64.zip) | 164229031 | `a69b5ef45ad2e5091bac8b7b810452f6914ad0fbc30cb716462cdbfc2b1d8e8e` |

两份校验清单分别为 380 字节与 590 字节，均列出相同四项二进制摘要；六项资产的 GitHub digest 也全部匹配。

## 已合并与尚待验收的边界

- **Office**：DOC/DOCX、XLS/XLSX、PPT/PPTX、ODT/ODS/ODP 与 PDF 入口扩展已合入。聊天支持内部为未加密标准 DOC 的 .wps，其他 WPS 变体和 ET/DPS 需另存为标准 Office 格式；严格 XML、表格与图表预算可能拒绝复杂文档。#615 原范围已完成公开大表预算核验，四份原件均未成功转换，不能称为业务大表兼容保证。见 [导入契约](office-import-contract.md)。
- **协作、编程接力与项目**：父任务导航、汇总/操作反馈、终端入口和持久化项目元数据已合入；项目归属不授予目录权限。内嵌终端支持 macOS / Windows、默认关闭，Linux 仍不支持。原生工作区、文件/PTY/编程 Agent 组合的完整验收仍由 [#476](https://github.com/nehcuh/cmspark/issues/476) 跟踪。
- **连续会议**：#494 的有界采集/识别队列已合入；慢识别时继续采集，容量、断连和三小时上限仍会终止输入。连续协议不保留原始音频。见 [会议指南](meeting-and-dictation-user-guide.md)。
- **桌面与 Windows**：已有原生验收仅覆盖记名的工具包、动作和夹具。#572 原范围已完成；macOS AX 的 [#571](https://github.com/nehcuh/cmspark/issues/571) 已按原范围完成 AppKit 后台动作与 WK 已知 TREE_EXHAUSTED Gap 验收；这不表示所有工具包或 WK 根因已修复。上述 #476 整票仍未完成。永久归档的源码能力、数据寿命和原生验收边界见 [归档指南](desktop-thread-archive.md)。能力范围见 [Computer Use 台账](computer-capability-ledger.md)，不把 Linux 或受控 seam 的成功当作 Windows/macOS 原生成功。[#639](https://github.com/nehcuh/cmspark/issues/639) 的历史 10 秒失败根因仍未证明。
- **ITCra 与企业业务**：REST/grant 适配已合入、默认关闭。真实 23 项 P0、业务链接与第二身份验收由 [#618](https://github.com/nehcuh/cmspark/issues/618) 跟踪；模拟驱动与单身份扫码不能替代完整联调。[企业试点](enterprise-pilot.md) 的双场景和 0.7.0 里程碑仍待实际材料验收。
- **LCU 与编辑恢复**：LCU 默认关闭，只对 macOS arm64 / LCU 0.13.0 / ChatGPT 26.1016.61520 / CUA 0.0.33 自有窗口组合有有限实测记录，保留逐次确认和 Touch ID，不推广为 Windows 或全部应用支持。#776 已修当前编辑匹配失败被误判目录拒绝的路径，历史截图的唯一原因仍未关联。Windows OCR #780 已补原单次调用的闭集观察并通过本次原生验收；历史物理根因仍 UNKNOWN，整票保持开放。
- **其它余项**：#621 的条件性非 JSON 编码、#627 的真人图片回执，以及明确冻结/观察期项目保持各自边界。此页与版本号不会自动关闭这些票。

## 后续维护

每批功能或行为修复同时检查对应用户指南、能力台账和 CHANGELOG；版本切点同步包、锁文件、CLI/协议声明、安装器及 README、architecture、AGENTS、CLAUDE、PRODUCT、GOAL 活状态。历史审计与安装记录保留当时版本，不全仓替换。

合并继续遵循相关测试、两路独立非作者复审及精确 head / main CI。正式发布须另走 [发行工作流](../.github/workflows/release.yml) 与 [release guard](../scripts/release-guard.sh)；开发版本记录不替代该流程。
