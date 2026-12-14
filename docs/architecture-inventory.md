# 工程实现清单

本清单的重复实现盘点以 `36af0151` 为**历史基线**；治理盘点以 `48abbdf9` 为起点，第 070 批实际代码基线为 `6244e9e9`，用于定位真实消费者及评估下一次改动。当前依赖边及强连通分量可用 `node scripts/architecture-dependencies.mjs --json` 从锁定的 Companion 依赖生成。

## 权威实现入口

| 要做什么 | 权威实现与唯一事实来源 | 真实消费者与机器门 |
| --- | --- | --- |
| 提示词复用与调用用量（[#898](superpowers/specs/2026-11-24-prompt-cache.md)） | Companion 的 `site-context/service.ts` 每轮重选内容。`llm/adapter.ts` 按调用结算流式快照，`threads/thread-manager.ts` 按消息行绑定临时工具结果。独立客户端由 `rust/desktop/src/inference.rs` 读取本机返回值。 | `scripts/prompt-cache-report.mjs`、续跑预算与原生设置。回归见 `adapter-usage`、`live-rebuild-continuity`、`site-context-service`、`prompt-cache-report` 及 Rust 回环测试。 |
| 持续执行与完成复核（#391） | `companion/src/loop/loop-kernel.ts` 和 `loop-state.ts` 持有续跑判定与预算，`loop-status.ts` 生成实时提示。 | Chrome 的 `LoopStatusRow.tsx` 重开时按可核实清单回填，原生对话仅消费 `desktop/dialog.ts` 的本次运行回执。测试见 `loop-kernel`、`loop-unattended`、`loop-status-row-390` 与 `rust/desktop/src/companion/tests.rs`。 |
| 工作台工具、模板与设置导航（[#1092](superpowers/specs/2026-12-12-workspace-navigation.md)） | 扩展 `sidepanel/navigation/tool-groups.ts` 的 `PANEL_INFO` 提供名称与用途，`utils/settings-navigation.ts` 提供设置目标。`companion/src/packs/pack-engine.ts` 仍持有会话模板，`src/message-router.ts` 为保存与归纳提供请求关联。 | `PersonalWorkspace`、`ContextPanelHost`、`ComposeDrawer`、`SettingsSlideout` 和 `PacksPanel` 使用现有目的地。`test-workspace-appearance.py`、`test-sidebar-review-ui.py`、`semantic-settings.test.ts` 和 `pack-save-receipt-1092.test.ts` 验证导航与回复归属。 |
| 快速对话历史与 macOS Mini（#1092） | `companion/src/summoner-web.ts` 使用 `summoner/quick-chat-view.ts` 与 `thread-management.ts`，项目、标签和分类沿用真实会话元数据。`src/tray/Tray.swift` 与 `MiniActionFan.swift` 实现浮窗及选区。 | 标准包的托盘和 Mini 打开现有快速对话。浏览器交互由 `test-summoner-workspace-ui.py` 验证，`mini-orb-macos.test.ts` 通过真实 AppKit 驱动验证图形、手势与取消。[截图](design/workspace-1092/index.html) |
| 使用 Rust 原生对话与工作台（[#1094](superpowers/plans/2026-12-12-rust-native.md)） | [Rust 进程](../rust/desktop/README.md)以 GPUI Kit 渲染。独立模式由 `store.rs` 写独立 SQLite、`connection.rs` 授权，`inference` 经 `transport.rs` 请求回环或所选公网服务。集成模式由 `desktop/capabilities.ts` 与 `DesktopHostLauncher` 发放，`bridge`、`companion` 分别处理认证与窗口状态，原 Companion 仍是业务记录唯一写入方。 | macOS 选择 `CMSPARK_RUST_DESKTOP=1` 构建。菜单、快捷键和 Mini 通过 `menu-bar-agent.ts` 进入同一个桌面宿主。`tests/host-smoke.mjs` 验证真实 TS 通道与授权撤销。仅装独立包不连接旧会话。 |
| 独立版会议、网页、目录与任务（[#1095](superpowers/plans/2026-12-12-rust-runtime.md)） | [Rust 独立工作台](../rust/desktop/README.md)的 `studio.rs` 调用 `runtime.rs`，`store/jobs.rs` 负责 SQLite 作业与中断恢复。录制和本机转写共用 `meeting::local_asset`，导入及迁移通过 `transcription::validate_webm` 复用同一条 Rust WebM 和系统 Opus 解码路径，`browser` 持有临时 Chrome，`library` 只读用户选定目录，模型调用复用 `inference`。`store/migrate`、`store/speakers` 管理导入和校阅。`planner` 与 `store/plans` 管理三平台的文字任务、续写与逐项核对。`execution` 受理经确认的本机进程或 MCP 端点，`protocol` 复用同一客户端处理 stdio 与单次 Streamable HTTP。`menu/login` 读写独立程序的系统登录项，`runtime/model/review` 和 `store/speakers/response` 核实翻译和问答的来源与发布，`desktop` 复核应用目标。 | GPUI 的 `ui/studio.rs`、原生 `menu.rs`、`mini.rs` 均投递到同一个 Workspace。`ui/tabs` 和原扩展 `SelectedTabDialog.tsx` 仅在显式配对时经 `tabs` 交换单页授权。`ui/updates` 经 `updates` 手动查版本和下载。`package-macos.sh` 以 standalone 打包，`tests/standalone-macos.sh` 验收实际应用，`headed-chrome` 在隔离环境实跑正式浏览器监护入口。Linux 和 Windows 的发布窗口分别由 `tests/standalone-linux.sh`、`tests/standalone-windows.ps1` 核对。集成包编译时关闭 native-runtime，保留现有 Chrome 和已授权宿主协议。 |
| 旧会议原对话（#1095） | [会议归属](../rust/desktop/src/store/migrate/ownership.rs)复核同次导入的会话身份、版本和时间，不能凭标题关联。 | 校阅页「打开原对话」在显示和点击时分别核对，原会话已归档或删除时隐藏。 |
| 配对 Chrome 扩展与独立版（#1095） | [桌面配对](../rust/desktop/src/ui/host.rs)在本机生成配对码，[侧栏配对框](../chrome-extension/src/sidepanel/components/PairingCode.tsx)交给 `background/ws-client.ts` 验证。首次绑定和端口复用由 `host/wire.rs` 管理。[双方确认](../rust/desktop/src/host/wire/session.rs)完成后才保存首次绑定，独立回执同步桌面配置。已配对连接通过 [Rust 扩展宿主](../rust/desktop/src/host.rs)分发消息，桌面和扩展共享同一个 `Store`、凭据授权和推理入口。浏览器操作需在侧栏逐项确认。 | [回环验收](../rust/desktop/tests/paired-host.mjs) 驱动现有客户端。可选真实 Chrome 消费生产 MV3。旧版凭据继续由旧服务持有。 |
| 独立版托盘与 Mini（#1095） | [关窗与菜单](../rust/desktop/src/studio.rs)复用 [控制服务](../rust/desktop/src/host/control.rs)和正常退出。只由 [Mini 手势](../rust/desktop/src/mini.rs)和[操作菜单](../rust/desktop/src/mini/actions.rs)转发本机点击。 | [快速对话](../rust/desktop/src/mini/chat.rs)复用 Store 与浮窗，[会议小窗](../rust/desktop/src/mini/meeting.rs)复用录制卡片，[Mac 框选](../rust/desktop/src/mini/capture.rs)与 [Win32 和 X11 框选](../rust/desktop/src/mini/region.rs)共用会议采集锁和[截图结果](../rust/desktop/src/mini/shot.rs)，[检索与翻译](../rust/desktop/src/mini/tools.rs)复用 host/mini，[我的待办](../rust/desktop/src/mini/tasks.rs)以原表和 todo.update 同步。主事件及审批回到 [update_origin](../rust/desktop/src/main.rs) 绑定的发起窗口，macOS [全局热键](../rust/desktop/src/menu/hotkey.rs)走原托盘快速对话命令。 |
| 独立版后台、变量与任务循环（#1095） | [后台控制](../rust/desktop/src/host/control.rs)调用正常退出路径。[本机变量](../rust/desktop/src/host/env.rs)只提供脱敏列表并复用私有文件写入。[任务进度](../rust/desktop/src/host/progress.rs)在既有对话事务中保存核对结果。 | 控制台参数、原生窗口、UserEnvSection 和 LoopStatusRow。用 [真实客户端联调](../rust/desktop/tests/host-session.mjs)验证撤销与重发。 |
| 本机模型查询与网页来源（#1095） | [本机查询](../rust/desktop/src/host/browser/library.rs)和页面操作共用 [单次确认](../rust/desktop/src/host/browser/calls.rs)，确认后才进入 [召回和检索](../rust/desktop/src/store/recall.rs)或 [来源记录](../rust/desktop/src/store/observations.rs)。 | 同一条配对工作区工具链。通过 [双客户端](../rust/desktop/tests/host-session.mjs) 与 [真实生产扩展](../rust/desktop/tests/host-browser-real.mjs)核对。 |
| 本机凭证、菜单和程序调用（#1095） | [模型连接](../rust/desktop/src/host/book.rs)与变量共用 [系统凭证后端](../rust/desktop/src/host/vault.rs)且分开密钥。[MCP 审批](../rust/desktop/src/host/plugins/mcp.rs)沿用程序连接、执行与结果复核。[应用启动](../rust/desktop/src/host/apps.rs)绑定已选应用和当前连接。 | GPUI 设置、Chrome 设置与当前本地模型。扩展不会收到模型连接密钥。 |
| 设置、导入和模型预算（#1095） | [配置事务](../rust/desktop/src/store/host_config.rs)和[旧偏好投影](../rust/desktop/src/store/host_config/restore.rs)限制写入项。[语义设置](../rust/desktop/src/host/probe/semantic.rs)只提交已确认的候选。[推理连接](../rust/desktop/src/inference/endpoint.rs)为本轮副本设置输出上限。 | SettingsIntentBar、双窗口输入框、导入预检、流式及工具调用、host-settings.mjs。 |
| 定时检查指定聊天（#1095） | [会话与授权](../rust/desktop/src/host/activity/windows.rs)持有系统选择的过滤器。[单帧处理](../rust/desktop/src/store/host_activity/image/scope.rs)在选定内容区复核标题整行，验证应用、尺寸、标题和区域后再交给现有图片存储。 | Chrome 个人待办设置与 GPUI 停止控件。配对改变会移除范围与许可，采集不调用模型。 |
| 独立代码评审（#1095） | [请求审批](../rust/desktop/src/host/plugins/reviews.rs)与[评审记录](../rust/desktop/src/store/host_threads/reviews.rs)绑定连接、线程及修订。 | 扩展评审页、GPUI 和本机只读工具。交互终端连接不能写入评审。 |
| Chrome 工作区与单次截图（#1095） | [视图路由](../rust/desktop/src/host/handoff.rs)限定单连接、已知入口和回执。[系统选择](../rust/desktop/src/meeting/screen/snapshot.rs)与会议共用系统选择器和会话互斥。[预览](../rust/desktop/src/host/activity/preview.rs)与 [Mini](../rust/desktop/src/host/mini.rs)都使用[专用端口](../chrome-extension/src/background/mini-actions.ts)。 | [截图待办](../chrome-extension/src/sidepanel/components/personal-workspace/ScreenshotTodoEntry.tsx)先显示预览。[Mini 页面](../chrome-extension/src/tabs/mini.tsx)按一次性票据领取图像，正文查询复用[本机分页读取](../rust/desktop/src/store/host_resources/passages.rs)。 |
| 专家与技能归纳（#1095） | [分批读取](../rust/desktop/src/store/packs/distill/scan.rs)在总量限制内生成带原文依据的批次。[逐层合并](../rust/desktop/src/host/manage/drafts/tree.rs)检查输入预算和引文。 | 侧栏模板与技能编辑器共用[审批与草稿](../rust/desktop/src/host/manage/drafts.rs)。旧请求不能替代新确认，跨启动只记成功操作的指纹。 |
| 截图待办与笔记（#1095） | [同意范围](../rust/desktop/src/host/activity/extract.rs)签发一次性目标。[草稿](../rust/desktop/src/store/host_activity/extract.rs)复核引文并复用原待办事务。[笔记](../rust/desktop/src/host/manage/obsidian.rs)限制资料库和会话导出。 | ScreenshotTodoEntry、PersonalWorkspace、NativeObsidianSettings、host-screenshot.mjs 与 host-obsidian.mjs。 |
| 侧栏协作与报告复核（#1095） | [派发与撤销](../rust/desktop/src/host/fleet.rs)复用逐次确认和主会话授权。[任务与报告](../rust/desktop/src/store/fleet.rs)在同一个 SQLite 事务内登记任务、尝试次数和首条消息。[计划](../rust/desktop/src/store/fleet/plan.rs)检查依赖、报告版本与逐字引用。[摘录选择](../rust/desktop/src/store/fleet/followup.rs)独立记录人工决定，审批时[复核编辑权](../rust/desktop/src/host/fleet/followup.rs)。 | [侧栏任务列表](../chrome-extension/src/sidepanel/components/FleetWorkerList.tsx)、BoardPanel、配对 WSClient 与[双客户端测试](../rust/desktop/tests/host-fleet.mjs)。模型判定不自动升级为用户确认。 |
| 任务板审批与连接归属（#1095） | [主对话任务板](../rust/desktop/src/store/fleet/completion.rs)只接受[宿主](../rust/desktop/src/host/fleet.rs)逐次确认的事实及完成决定。[任务板视图](../chrome-extension/src/sidepanel/components/BoardPanel.tsx)读取同一投影。暂停与恢复的控制权跟随经过认证的连接。[上传](../rust/desktop/src/host/uploads.rs)按连接与会话限定分片和额度。 |
| 对话分组和旧档（#1095） | [项目表与成员关系](../rust/desktop/src/store/projects.rs)以 SQLite 行标识对话。旧档由[导入事务](../rust/desktop/src/store/migrate/groups.rs)核对原 id 和创建时间。 | `thread.list`、`thread.select`、侧栏项目列表和旧档预览。用 `groups_keep_incarnations` 与 `tests/host-session.mjs` 核对同名项目、复用 id 和本地改动。 |
| 场景与专家（#1095） | [构建脚本](../rust/desktop/build.rs)只读原有内置清单。[会话模板](../rust/desktop/src/store/packs.rs)保存选用时的版本，[安装副本](../rust/desktop/src/store/packs/install.rs)只接收被动模板，工具过滤与调用端共用 `permits`。[团队派发](../rust/desktop/src/host/fleet/team.rs)复用原有任务表。 | GPUI 指令与模板、PacksPanel、模型请求和任务板。窄窗点击、`tests/host-packs.mjs`、`tests/host-fleet.mjs` 验证版本冲突、撤销和团队回滚。 |
| 知识库、技能与关系图（#1095） | [资料表](../rust/desktop/src/store/host_resources.rs)保存被动文档。[关系图](../rust/desktop/src/store/host_resources/graph.rs)与详情共用相似度计算。[桌面导入](../rust/desktop/src/host/import.rs)核对用户选择。本机模型的建议与整理经[会话入口](../rust/desktop/src/host/probe/catalog.rs)返回。 | 侧栏知识库、导入预览、知识图谱页与 SkillCraftPanel。手动保存才修改文档或技能。 |
| 对话归纳与专用目录（#1095） | [对话摘录](../rust/desktop/src/store/packs/distill.rs)绑定内容、行和授权。[专家与技能草稿](../rust/desktop/src/host/manage/drafts.rs)复用本机摘要许可。[项目目录](../rust/desktop/src/host/plugins/directories.rs)绑定本机选择和配置版本。 | 侧栏场景与专家、项目目录、编程助手和桌面资料检索。目录复制保留原件，不授予程序执行权。 |
| 工具历史与导出（#1095） | [操作表](../rust/desktop/src/store/diagnostics.rs)引用实际回答行。[导出审批](../rust/desktop/src/host/history.rs)按连接和快照核对。 | 侧栏 HistoryPanel 和实际 TS 导出通道。第二条连接代批、超时、改动后提交均拒绝。 |
| 会议模型及旧画面文字（#1095） | [语音控制](../rust/desktop/src/host/meetings/voice.rs)复用[校验与安装](../rust/desktop/src/transcription/catalog.rs)。[外部转写](../rust/desktop/src/host/meetings/external.rs)分开管理文件与实时授权。[旧画面导入](../rust/desktop/src/store/migrate/archive/visual.rs)保存校验过的文字副本。 | GPUI 校阅、Chrome 会议与听写设置、host-meetings.mjs。 |
| 原生回听与程序交接（#1095） | [分段回听](../rust/desktop/src/ui/speakers/replay.rs)读取原始音轨。[ACP 交接](../rust/desktop/src/host/plugins/handoff.rs)将已审差异交给[本机补丁执行器](../rust/desktop/src/execution/patch.rs)。 | GPUI 校阅、侧栏 CodingAgentPanel 与桌面审批页。外部程序不可代用户通过复核，单个文件替换失败后停止后续写入。 |
| Linux 和 Windows 用户安装（#1095） | [打包工具](../rust/desktop/examples/package-native.rs)构建独立 ZIP，[安装器](../rust/desktop/src/installer.rs)核对程序指纹、用户目录与运行锁。 | 两端 standalone 验收脚本、应用菜单和开始菜单。安装、升级、回退与移除均保留数据目录。 |
| 核对 Rust 租约和滚动夹具（#1086） | 原服务由 `ws/composer-lease.ts` 持有输入权。独立版原生浮窗和配对侧栏使用 [Rust 租约注册表](../rust/lease/README.md)。`revision.rs` 的等值判断也用于本机流式回执校验。[万行夹具](../rust/desktop/examples/scroll.rs)只接合成数据。 | [差分与变异门](../.github/workflows/rust-lease.yml)直接导入 TS 类与真实 CAS、断连、聊天门函数。[Anneal](../rust/verification/README.md)仅选择版本比较；[迁移计划](superpowers/plans/2026-12-12-rust-core.md)记录生产切换条件。 |
| macOS 安装包的语音资源 | `scripts/package.sh` 负责按平台拷贝资源。`companion/src/voice/whisper-binary-download.ts` 只在 `win-x64-vulkan` 使用 `whisper-vulkan-win-x64.zip`。 | Mac 两个架构排除该归档，保留共享清单及声明。`scripts/tests/whisper-package-generation.test.mjs` 执行真实拷贝片段，按字节摘要比对六个平台的输出。 |
| 设置或检查当前产品版本 | `companion/package.json` 的 `version` 是唯一版本值 SoT；`scripts/version-manifest.json` 只声明本批已核对的 18 个版本消费文件（含随包 `companion/README.txt`）中的 27 个当前锚位置，不保存版本值；`scripts/version-lockstep.mjs` 是唯一同步/检查实现。设置用 `node scripts/version-lockstep.mjs <x.y.z>`，只读检查用 `node scripts/version-lockstep.mjs --check`。 | `scripts/check-architecture-ci.sh`、`scripts/release-guard.sh`、`scripts/package.sh`、`scripts/build-windows-exe.ps1` 均调用该入口；两个打包实现都会复制随包 README。`companion/tests/version-lockstep.test.ts` 只是兼容与真实临时副本行为测试。包装门的重复版本比较已删除。 |
| 执行发布前共享快速质量门 | `scripts/fast-gate.sh` 是唯一组合入口：复用 `check-architecture-ci.sh` 完成版本 lockstep 与架构依赖检查，再执行客户端/会议采集/会议 MP4 全部三项生成物 `--check`、扩展 `check:ui-hygiene` 和两端生产依赖 audit。它不运行完整 `npm test` 或生产 build；这些仍由调用方显式拥有。 | 主 CI `build`、Release `preflight`、Build installers 独立 `preflight` 与 `chrome-extension` job 使用同一命令；六平台 `desktop` 只 `needs: preflight`。独立 ZIP 和 `Makefile package-chrome-extension` 在 fast-gate 后跑完整扩展测试及生产 build，Make 目标依赖两个安装 stamp。`scripts/tests/fast-gate-contract.test.mjs` 真实解析 YAML 并执行 42 项正/负例（含三项生成物检查删除负例）。 |
| 查找架构边界、治理规则或本批进度 | 本文件是“做什么用哪个”的权威入口；[ADR-030](adr/030-architecture-entropy-governance.md) 规定权威实现、负例和 Deletion Test；[任务池](governance/architecture-entropy-task-pool.md) 排优先级；[治理进度](governance/architecture-entropy-progress.md) 记录每批证据。 | `AGENTS.md` 与 `CLAUDE.md` 只保留导航和必要约束，不复制本表。 |
| 检查运行时依赖边与环 | `scripts/architecture-dependencies.mjs` 从两个真实源码树生成依赖报告；基线及环检查由现有架构测试持有。 | `scripts/check-architecture-ci.sh` 同时执行版本锚检查和依赖环门；可独立运行，也由共享 fast-gate 复用，不存在第二份依赖扫描实现。 |
| 抢占、释放与恢复输入框占用（`composer.lease`） | `companion/src/ws/composer-lease.ts`（`claimOverlayLeaseCas`、`releaseOverlayLeaseCas`、`handleComposerLeaseFamily`）是唯一租约状态机与 CAS 重试实现；`summoner-web.ts` 仅做按角色（`role=chat` / `role=meeting`）隔离的 HTTP/SSE 适配，切入会议、打开侧栏、最后 chat SSE 断开均释放租约且在会议窗活跃时不误杀共享 Chrome 进程；扩展侧栏 `agentStore.tsx` 按 `threadId` 校验归属、断连清锁并提供「在此继续输入」收回入口。 | `companion/tests/composer-lease-occupancy-071.test.ts` 与 `chrome-extension/tests/overlay-standby.test.ts` 锁定 CAS 重试、角色隔离、断连清锁与反手写内联租约架构负例。 |
| 桌面共享防误关守卫与工作台留帧存储 | `chrome-extension/src/sidepanel/voice/desktop-capture-guard.ts` 是唯一桌面共享守卫实现（background 与 voice 共用，已删除 `background/desktop-capture-guard.ts` 副本）；`workbench-recording-store.ts` 与 `meeting-directory-store.ts` 通过 `storage: "directory"` 轻量 owner 行绑定目录录屏与本地留帧，且不污染旧 IndexedDB 录屏列表。 | `chrome-extension/tests/meeting-directory-store.test.ts` 不 mock `saveMeetingFrame` 端到端验证留帧/读取/删除与单守卫 Deletion Test 负例；`generate-meeting-capture.mjs --check` 锁定生成物。 |
| 会议纪要核验、上下文预检与状态恢复 | `companion/src/meeting/minutes-evidence.ts`（`matchingExcerptInSources` + 4 条核验路径）与 `meeting-minutes.ts` 负责全路径上下文长度预检、可选 `null` 画面字段容错及已校对转写核验；`meeting-store.ts` 的 `reconcileStaleRecordings` 在重启时同时恢复卡死的 `recording` 与 `generating`；`meeting-handlers.ts` 的 `mergeEditedTranscriptLines` 保留未改行元数据；`MeetingPanel.tsx` watchdog 超时清 `minutesRequestRef` 并发 `meeting.get` 核对。 | `companion/tests/meeting-minutes-grounding-073.test.ts` 覆盖 G-014～G-018 回归与架构负例，`meeting-minutes`/`meeting-reference`/`meeting-visual-minutes`/`meeting-owner-recovery` 锁定反编造安全边界。 |
| 会议连续采集宽限、释放协议、视频上传与 ID 解析 | `companion/src/meeting/meeting-paths.ts` 的 `resolveMeetingId` 是唯一会议 ID 解析器（`meeting-handlers.ts` 透出复用，`meeting-knowledge-export.ts` 已删重复）；`summoner/meeting-video-upload.ts` 按 `${meetingId}:${captureId}` 隔离上传并在 `acceptMeetingVideo` 失败时同时返回 `message`/`error`；`meeting-runtime-channel.ts` 支持 `disconnectGraceMs`（连续采集绑定 `MEETING_DISCONNECT_FINALIZE_MS`）；`summoner/meeting-workflow.ts` 释放服务端录制前先发 `voice.stt.abort(queue_contract:1)`；工作台麦克风会议（`purpose === "meeting" && !desktopInput`）默认传 `save_recording: true` 保存本机可回放 WAV（与 Mini 会议对齐；`transcribe` 保持仅转写）。 | `companion/tests/meeting-capture-video-074.test.ts`、`chrome-extension/tests/meeting-capture-stop.test.ts` 与 `meeting-desktop-input.test.ts` 锁定多会议并发视频上传、断连宽限、本地录音保存开关与 4 项架构负例。 |
| 用户发起的线程/子任务停止清理 | `companion/src/threads/stop-thread-work.ts` 的 `stopThreadWork()` 是唯一清理矩阵实现，按严格顺序执行：worker 终态落盘 → `abortThreadChat(clearQueue)` → 取消 fleet follow-up 与 loop → 放弃 Board 意图 → 拒绝 L2 确认/CDP 待决/释放 tab lease → 终止 PTY 与 `shell_exec`。`chat.abort`、确认台 `stop_thread`、`fleet.stop_all`、`worker_cancel`、`worker.pause` 均委托该入口。 | `companion/tests/stop-thread-work-075.test.ts` 与 `user-stop-clears-nextrun.test.ts` 锁定完整清理矩阵与 5 条调用方委托负例；`ws/lifecycle.ts` 不再重复 `abortShellRunsForThread`（仅保留 `flipAllComputerTaskAborts` 避环）。 |
| worker 外部操作缺少回执 | 工具执行前后的登记和归档核对由 `orchestrator/worker-effects.ts` 负责。Fleet、Board、计划和派工入口经 `orchestrator/worker-external-effect.ts` 投影待核实状态。侧栏核实绑定父任务、子执行和未决调用，旧报告保留在历史中。 | [真实工具强停计数](../companion/tests/worker-effect-crash-988.test.ts) · [批量升级与写失败](../companion/tests/worker-effect-migration-988.test.ts) |
| 单轮辅助文本 LLM 调用与错误分类 | `companion/src/llm/llm-extract.ts` 的 `llmExtract` / `llmExtractWithMeta` 是唯一单轮辅助调用入口（自动应用 `#968` `auxiliary_reasoning_effort`、`stripLoneSurrogates`、`timeoutMs` 与 `rejectRedirects`）；`classifyLlmExtractError` 是唯一辅助模型错误分类器（统一区分 `aborted`/`timeout`/`unavailable`/`auth`/`error`）。标题生成、技能精排、`assessSettledFleet`、会议纪要与会议问答均收归于此；`assessFleetTask` 通过注入 provider 显式应用 `auxiliaryReasoningEffort`。 | `companion/tests/auxiliary-llm-extract-076.test.ts` 锁定 4 处辅助调用与会议错误分类的架构门禁与负例。 |
| 跨包对话字体、纯模板套用与项目目录路径比较 | `companion/src/conversation-font.ts` 经 `generate-client-contracts.mjs` 投影至 `chrome-extension/src/shared/conversation-font.ts`；`companion/src/obsidian/template-apply.ts` 是零 IO 纯模板替换实现（供 `threads/markdown-export.ts` 与 `obsidian/vault-templates.ts` 共用）；`companion/src/capability/project-dir-paths.ts` 是唯一 `pathsEqual`/`pathInside` 实现。 | `companion/tests/norm-gates-purity-077.test.ts` 锁定 `markdown-export.ts` 纯度、`project-dir` 零重复与字体生成投影；`fast-gate.sh` 与 `companion test` 同步锁三项生成物 `--check`。 |
| 聊天入口闸门、模型覆写与 `@` 引用装配 | `companion/src/message-router/chat-entry.ts`（`gateChatThread`、`resolveEffectiveLlmConfig`、`resolveContextRefsSegment`）是 `chat.create`、`file.upload`、`chat.regenerate` 三条聊天入口的唯一前置闸门与装配实现；`file.upload` 入口先闸门再解析且暂停/回收/删除/取消时不向历史落盘 `❌` 消息；`chat.regenerate` 先 `abort + drain` 再改写磁盘用户消息。 | `companion/tests/chat-entry-parity-078.test.ts` 锁定三入口 parity、`llm_override`/`context_refs` 生效、先中止再改盘顺序与架构负例。 |
| 设置即时保存提交、超时守卫与语音回执解锁 | `chrome-extension/src/sidepanel/utils/settings-save-guard.ts`（`submitImmediateConfigSave`、`scheduleSaveWatchdog`、`immediatePatchApplied`、`isImmediateSaveInFlight`）是 `SettingsSlideout.tsx` 与 `CodingAgentPanel.tsx` 共享的即时保存与 15s 超时守卫实现；覆盖 `immediateSave` 全态与主配置纯保存 `handleSave(false)`；语音/外部转写回执不匹配立即释放 pending 锁。 | `chrome-extension/tests/settings-save-guard-079.test.ts`、`settings-immediate-receipt-806.test.ts`、`coding-panel-terminal-receipt-3a.test.ts` 锁定提交、超时与架构负例；`config.ts` 去除重复 `auxiliary_reasoning_effort` 赋值。 |
| 原生桌面二次确认票据协调与 `local-work`/`terminal-work` 共享 | `companion/src/desktop/confirmation-coordinator.ts`（`canonicalConfirmationJson`、`requestDesktopConfirmation`、`resolveDesktopConfirmationTicket`、`exactFrameKeys`）是 `mcp-save`/`resources`/`workspace`/`local-work`/`terminal-work` 五类原生确认的唯一协调器（统一按 key 排序 canonical JSON + SHA-256 摘要，且 `send()` 返回 `false` 立即 `controller.abort()`）；`desktop/local-work-shared.ts` 消除 `local-work.ts` 与 `terminal-work.ts` 间 7+ 份重复函数。 | `companion/tests/desktop-confirmation-080.test.ts` 与既有 `desktop-mcp-save-476`/`desktop-resource-476`/`desktop-workspace-476`/`desktop-local-work-476`/`desktop-terminal-work-705` 锁定投递失败零阻塞、摘要一致性与架构负例。 |
| ACP 会话终态转换（`closed`） | `companion/src/acp/manager.ts` 的 `private transitionToClosed()` 是全文件唯一写入 `session.state = "closed"` 的终态转换器，统一设置 `terminal_kind`、落盘 `noteHistory()`、解绑 `detachNativeAbort()` 并触发 `emitTerminal()`，消除启动期取消漏记录与幽灵 `running` 会话（G-034）。 | `companion/tests/acp-terminal-state-081.test.ts` 与既有 `acp-*.test.ts` 锁定启动取消终态行为与单写点静态负例。 |
| 错误等级注册表与 MCP 确认失败规范化 | `companion/src/security.ts` 的 `ERROR_CODE_LEVELS`（177 项，含 7 个显式定级为 `non_recoverable` 的复合码与锁定为 `recoverable` 的 `PATH_ESCAPE`）是错误码等级唯一真相源，`board/service.ts` 对 `BOARD_HOST_INVALID` 统一输出 `recoverable: true` 与之对齐；`companion/src/mcp/dispatch.ts` 的 `buildMcpConfirmationDenialResult()` 统一普通 MCP 工具与 meta-tool 的拒绝原因规范化、审计日志与 `Security Block` 文案（G-035）。 | `companion/tests/error-registry-mcp-confirm-082.test.ts`、`classify-by-code.test.ts` 与全套 `*-563.test.ts` 锁定抗子串降级、一致性与负例。 |
| 视觉模型用途解析与模型接收方指纹 | `companion/src/llm/vision-config.ts`（`resolveVisionLlmConfig`、`isMainModelVisionReuseAllowed`）与 `llm/likely-multimodal.ts`（`visionConfigForAnalyze`、`visionConfigForDocumentImages`）是视觉配置继承与主模型看图复用判定的唯一实现；`companion/src/llm/recipient.ts`（`sortedExtraHeaderEntries`、`modelRecipient`、`modelRouteIdentity`、`activityVisionRecipientId`）以与区域无关的码位排序统一全部接收方指纹，并兼容工作中心既有持久化同意哈希格式。 | `companion/tests/vision-recipient-083.test.ts`、`computer-desktop-maximum.test.ts`、`activity-model-auth-825.test.ts` 锁定用途解析、同意失效与去重负例。 |
| Mini 串行生命周期、纪要引文掩码、占用文案与会中实时资料/纪要（#986） | `companion/src/mini/windows-mini.ts` 与 `desktop-mini.ts` 均以 `changes` Promise 队列串行化 `start`/`toggle`/`openHotkeySettings`/`stop`；`companion/src/summoner/status-labels.ts`（`SUMMONER_STATUS_LABELS`、`resolveSummonerStatusCode`）统一 Mini 客户端/服务端/HTML 占用与队列文案；`summoner-web.ts` 镜像 `MeetingMinutesDocument.tsx` 使用随机前缀 + DOM `Text` 节点 `TreeWalker` 安全还原 `〔...〕` 引文（防 Markdown 拆裂与 HTML 属性注入）；会前资料与会中实时纪要由 `chrome-extension/src/sidepanel/voice/meeting-assistant.ts`（工作台与 Mini 共用投影）、`companion/src/meeting/meeting-materials.ts`、`meeting-live.ts`、`meeting-live-schema.ts` 统一承接（`MeetingPanel.tsx` 助手通道绑定 5s 断连宽限且在瞬断期间不销毁挂件，`meeting-live.ts` 复用 `auxiliaryReasoningEffort` 与有限默认上下文预检）。 | `companion/tests/mini-citation-live-084.test.ts`、`meeting-live-materials.test.ts`、`summoner-web.test.ts`、`summoner-client.test.ts` 锁定串行化、DOM 文本节点引文还原、文案去重与实时整理负例。 |
| 扩展递归测试运行器、ARM CI 运行时锁、发布守卫与 UI 视觉洁净门 | `chrome-extension/scripts/run-tests.mjs` 递归发现 `.test-dist/tests/**/*.test.js` 并带相对路径与 32k argv 分批防 Windows `ENAMETOOLONG`（与 `companion/scripts/run-tests.mjs` 对等）；`.github/workflows/arm-acceptance.yml` 与 `linux-integration-arm.yml` 直接读取 `.nvmrc` 校验运行时且后者经 `run-tests.mjs` 执行；`scripts/release-guard.sh` 在 `CMSPARK_RELEASE_STRICT=1` 下额外拦截 `companion/src`/`chrome-extension/src`/`scripts` 构建输入目录内的未跟踪源文件（根部草稿放行）；`chrome-extension/scripts/check-sidepanel-raw-colors.mjs` 将洁净门扩展并锁定至 82 个洁净侧栏文件（含 `MeetingPanel.tsx`/`ThreadList.tsx`/`personal-workspace/*` 等）防回退；`CLAUDE.md` 清理 3 处已删除路径并由单测验证。 | `companion/tests/norm-convergence-085.test.ts`、`scripts/tests/test-package-gates.sh` 与 `chrome-extension/tests/sidepanel-hygiene-gate.test.ts` 锁定 ARM CI、严格发布守卫、扩展递归运行器、文档路径与 82 文件洁净门负例。 |

版本同步只替换 manifest 定位的当前 token；“全部当前锚”仅指这份已核对清单，不是对全仓历史版本字符串或未登记文本的穷举。目标版本没有变更记录段时，入口在 `CHANGELOG.md` 与 `docs/release-status.md` 插入空的发布准备段；已有段（包括回设到的已有正式版本及其旧格式标题）逐字保留。发布说明、正式发布日期和发布状态仍由发布流程维护。JSON 按属性路径定位字符串 token，不重序列化，因此保留原有缩进与换行。

## 进程、协议与运行状态

视觉模型的网关认证继承与请求地址由 `llm/vision-config.ts` 解析。工作中心消费解析结果，并使用原有指纹格式保存用户对目标模型的授权。

| 边界 | 写入方、读者及生命周期 |
| --- | --- |
| Chrome 扩展 | MV3 background 负责浏览器权限与操作。侧栏 `useWebSocket` 经 background 接收消息，`agentStore` 维护 UI 投影、已选择线程与历史。聊天历史的成功与失败都按回包中的线程归属更新，当前选择的重试状态由 reducer 持有；持久化、断线与会话操作各有独立生命周期。 |
| Mini 文字与截图翻译（#990） | 三端菜单经 `mini/actions.ts` 进入同一扩展页。Companion 在 `mini/translation-service.ts` 绑定面板、文档和接收方，文字走工作台临时翻译，选区走受确认的视觉通道。模型输出经 `mini/translation-output.ts` 核对来源和保护片段，扩展在 `utils/mini-translation-output.ts` 从同一份块生成预览与剪贴板。 |
| Mini 与原生桌面 | 小窗服务负责会议网页和本机桥接；原生宿主经 desktop 通道进入后台。线程、工作区、PTY 与 ACP 的句柄、确认及序号归各自连接。Swift 与 C++ 消费 `desktop/capabilities.ts` 派生的协议能力名称。 |
| Companion | `ws/lifecycle.ts` 管理已认证的连接及断线，`ws/tool-forward.ts` 管理目标、超时及租约，`llm/active-runs.ts` 持有运行控制器、代次和面板归属，`message-router.ts` 处理请求。`security/companion-confirmations.ts` 持有跨界面确认，`server.ts` 组合服务。移除这些依赖前须确定初始化、订阅和销毁的唯一责任方。 |
| 模型、上下文与工具目录 | provider 负责供应商协议及传输重试。预算和交接拥有各自数据模型。MCP 聚合器提供已连接工具清单，管理器提供 schema 和会话；公开 schema、执行器与授权分别在调用链对应的位置。推理时选择按需加载的工具只来自已有授权目录。 |
| 会议与文件 | 语音服务持有在途转写，会议存储持有音视频、时间索引、文本与纪要。停止采集、后台确认、会后恢复与 UI 关闭分别有入口，离线重启后的中断范围由获得端点的服务恢复。 |
| 会议录制回放与导出 | 工作台通过已配对的 Companion 按范围读取会议文件，并保留旧版 IndexedDB 录屏。工作台与 Mini 网页共用 `sidepanel/voice/meeting-mp4-export.ts`，Mini 按需加载由该模块生成的本机脚本。Mac Mini 原生录制的 MP4 通过系统保存面板直接复制。 |
| 会议技能、知识与实时纪要 | 两端录制入口共用 `sidepanel/voice/meeting-assistant.ts`。Companion 通过 `meeting-materials.ts` 从现有技能库或上传文档读取选定文字，会议存储持有快照。`meeting-live.ts` 将单次录制的模型和材料绑定到连接，按已保存转写增量纠错并流式修订会中草稿。正式纪要沿用已有证据校验。 |
| 会后纪要校订 | 侧栏与工作台共用 `MeetingPanel`。Mini 的校订入口打开对应的会议。会议模型返回带出处的答复或待应用的文字修改；`meeting-store.ts` 校验正文修订并保存纪要与用户选择的转写校订。阅读器依据会议本地帧及原文呈现图文。 |
| Windows 托盘提示 | `menu-bar-agent.ts` 的 `safeNotify` 接收原有状态与操作结果。`tray/windows-notices.ts` 管理由托盘拥有的临时通知和需关闭的详情窗口，`host-use/win/scripts/tray-notice.ps1` 显示它们。服务在线与 WebSocket 连接分别来自托盘已有状态。 |
| 配置与日志 | `config.ts` 管理配置缓存、修订检查和变更事件。目录按安装资源或选定数据 profile 解析。日志轮转按 UTC 日期或实际大小，原子替换重试限于文件系统瞬态错误；LLM 重试、MCP 重启和用户确认都有自己的副作用边界。 |
| 构建、测试与发布 | 两个 npm 项目分别锁定工具链，扩展通过 Plasmo 打包，Companion 用 tsc 与 esbuild，安装器额外封装所选平台的 Node 与原生库。发行矩阵在 `.github/workflows/build-installers.yml`，发布在 `release.yml`。平台签名/摘要检查与业务权限分别验证。运行普通 Companion 测试时，标准测试入口为子进程分配独立数据目录。 |

## 重复实现的基线

对两个源码树中有名称和函数体的 TypeScript 函数，用 TypeScript printer 去掉注释，按相同函数体分组，仅计打印后至少 85 个字符且出现两次的组。共 72 组、149 个声明。嵌套的页面执行函数及每端打包的代码也会计入。下表保留原排序编号、符号与相对源码路径；重复出现在同一文件的声明标出次数。符号随修复迁移后的所有者见[治理记录](architecture-governance.md)。

### 跨客户端的协议与投影

第 059 批复扫 911 个源码文件，得到 59 组重复函数体、118 个声明，包含生成的客户端投影。

第 052 批后以同一规则复扫 910 个文件，仍匹配到 72 组、149 个声明，成员已变化。其中 27 组含按源文件生成的客户端副本，8 组位于 NotebookLM 页面注入代码。扫描结果包括这些部署边界，治理进度按具体规则的归属与真实调用方记录。

推理力度、输出预算、模型目录和图片探测分别由第 008、015 批建立了生成和漂移检查。第 062 批把输出上限的读写规则并入同一预算策略，覆盖基线第 42、61 组。相关线程的时间、CJK 分词与排序由第 030 批统一生成。侧栏和服务端分别保留各自的结果数量，图只对已裁剪的快照计算。安全档位的状态文字与实际授权分别由界面和服务端消费。掩码密钥与页面草稿的空值也有独立语义。

第 063 批将基线第 15、29、39 组的内嵌图片解码、格式规范化和缩略图地址收归 `companion/src/image-data-url.ts`。后台 Worker 和侧栏使用同一生成副本。文件签名识别和浏览器画布压缩仍归各自执行端。第 064 批将独立附图的上传限额、格式提示及模型选择迁至 `llm/composer-image-policy.ts`。其中 6 MiB 约束整批文件，内嵌 URL 的同值上限只约束单个载荷。

第 066 批合并第 55 组文档提示。聊天与知识选择器的文档清单从解析器的 `DOCUMENT_MIMES` 生成，聊天单独接受图片及交给服务端识别的 WPS 文件。

第 067 批将第 54 组本机模型状态消息和设置使用的规格都改为生成投影。设置拥有焦点和确认交互，模型目录拥有内存需求、下载量及默认规格。

第 068 批将第 48、69 组的预览诊断与界面命令词表改为受构建检查的客户端投影。扩展负责窗口操作并解释渲染字段。全仓收敛复扫及保留项见[治理工作记录](architecture-governance.md)。

| 组 | 基线符号 | 源码位置（相对于对应包的 src） |
| --- | --- | --- |
| 2 | `directProvider` | `Companion / llm/reasoning-effort.ts`、`扩展 / sidepanel/utils/reasoning-effort.ts` |
| 3 | `likelyMultimodal` | `Companion / llm/likely-multimodal.ts`、`扩展 / sidepanel/components/vision-reuse-logic.ts` |
| 5 | `modelSpec` | `Companion / llm/reasoning-effort.ts`、`扩展 / sidepanel/utils/reasoning-effort.ts` |
| 6 | `calculateChatOutputBudget` | `Companion / llm/chat-output-policy.ts`、`扩展 / sidepanel/utils/chat-output-policy.ts` |
| 7 | `reasoningParams` | `Companion / llm/reasoning-effort.ts`、`扩展 / sidepanel/utils/reasoning-effort.ts` |
| 11 | `reasoningWireEffort` | `Companion / llm/reasoning-effort.ts`、`扩展 / sidepanel/utils/reasoning-effort.ts` |
| 13 | `glmCodingPlan` | `Companion / llm/reasoning-effort.ts`、`扩展 / sidepanel/utils/reasoning-effort.ts` |
| 15 | `estimateDataUrlPayloadBytes` | `Companion / image-data-url.ts`、`扩展 / background/image-extract-utils.ts` |
| 17 | `findRelatedThreads` | `Companion / threads/related.ts`、`扩展 / sidepanel/utils/thread-related.ts` |
| 18 | `normalizeProbeUrl` | `Companion / llm/native-vision-probe-cache.ts`、`扩展 / sidepanel/components/vision-reuse-logic.ts` |
| 24 | `deriveAutopilotTier` | `Companion / security/autopilot-tier.ts`、`扩展 / sidepanel/components/autopilot-tier.ts` |
| 25 | `tierShortLabel` | `Companion / security/autopilot-tier.ts`、`扩展 / sidepanel/components/autopilot-tier.ts` |
| 27 | `textBlob` | `Companion / threads/related.ts`、`扩展 / sidepanel/utils/thread-related.ts` |
| 29 | `previewDataUrl` | `Companion / llm/image-preview.ts`、`扩展 / sidepanel/utils/image-compose.ts` |
| 33 | `uniqueIndexThreads`、`uniqueGraphThreads` | `Companion / threads/thread-manager.ts`、`扩展 / background/thread-graph.ts` |
| 35 | `effectiveContextWindow` | `Companion / llm/chat-output-policy.ts`、`扩展 / sidepanel/utils/chat-output-policy.ts` |
| 37 | `isMaskedApiKey` | `Companion / config.ts`、`扩展 / sidepanel/utils/normalize-config.ts` |
| 38 | `modelSuggestions` | `Companion / llm/reasoning-effort.ts`、`扩展 / sidepanel/utils/reasoning-effort.ts` |
| 39 | `normalizeImageMime` | `Companion / image-data-url.ts`、`扩展 / background/image-extract-utils.ts` |
| 41 | `tagSet` | `Companion / threads/related.ts`、`扩展 / sidepanel/utils/thread-related.ts` |
| 42 | `normalizeSavedChatOutputLimit` | `Companion / llm/output-budget.ts`、`扩展 / sidepanel/utils/normalize-config.ts` |
| 44 | `threadRecency` | `Companion / threads/thread-manager.ts`、`扩展 / sidepanel/utils/thread-timeline.ts` |
| 48 | `normalizePreviewUnavailableReason` | `Companion / computer/preview-availability.ts`、`扩展 / sidepanel/utils/confirmation-preview.ts` |
| 54 | `modelStateMessage` | `Companion / computer/model-state-messages.ts`、`扩展 / sidepanel/components/model-switch-logic.ts` |
| 55 | `normalizeDocumentWarning` | `Companion / file-formats.ts`、`扩展 / sidepanel/utils/document-warning.ts` |
| 57 | `inRelatedPool` | `Companion / threads/related.ts`、`扩展 / sidepanel/utils/thread-related.ts` |
| 61 | `isChatOutputLimit` | `Companion / llm/output-budget.ts`、`扩展 / sidepanel/utils/normalize-config.ts` |
| 69 | `isUiCommandAction` | `Companion / ui-command.ts`、`扩展 / background/ui-command.ts` |
| 70 | `deriveDisplayTier` | `Companion / security/autopilot-tier.ts`、`扩展 / sidepanel/components/autopilot-tier.ts` |
| 71 | `normalizeEndpointUrl` | `Companion / llm/vision-reuse-inherit.ts`、`扩展 / sidepanel/components/vision-reuse-logic.ts` |

### NotebookLM 页面执行

下表八组基线重复来自已退役的三个表单操作流程，第 055 批已删除。创建和来源导入的请求由 `notebooklm/rpc-client.ts` 发出；`background/notebooklm-import-orchestrator.ts` 持有批次状态。每个运行循环只更新自己的批次；发起或重试写请求前确认该批次仍在运行。后台重启从最近一次保存的进度恢复。开发用选择器探测脚本继续消费 `notebooklm/selectors.ts`。

| 组 | 基线符号 | 源码位置（相对于对应包的 src） |
| --- | --- | --- |
| 1 | `openAddSourceDialog` | `扩展 / notebooklm/dom-automation.ts` × 2 |
| 4 | `waitForAngularEnabled` | `扩展 / notebooklm/dom-automation.ts` × 2、`扩展 / notebooklm/notebook-api.ts` |
| 8 | `waitForDomQuiescence` | `扩展 / notebooklm/dom-automation.ts` × 2 |
| 12 | `setAngularValue` | `扩展 / notebooklm/dom-automation.ts` × 2、`扩展 / notebooklm/notebook-api.ts` |
| 14 | `waitForSelector` | `扩展 / notebooklm/dom-automation.ts` × 2、`扩展 / notebooklm/notebook-api.ts` |
| 20 | `waitForRaf` | `扩展 / notebooklm/dom-automation.ts` × 2、`扩展 / notebooklm/notebook-api.ts` |
| 28 | `closeAnyOpenDialog` | `扩展 / notebooklm/dom-automation.ts` × 2 |
| 64 | `currentSourceCount` | `扩展 / notebooklm/dom-automation.ts` × 2 |

### 桌面操作与文件身份

第 016 批合并了按消息 ID 确认写入的实现。其他嵌套函数读取各自连接的 operation、epoch 和 pending 状态。第 057 批统一根目录快照的取样、复核与文件身份字段。终端与工作区各自映射失败，资源库保留缺失父目录和可写版本检查。操作队列、取消与确认回执继续按连接隔离。

| 组 | 基线符号 | 源码位置（相对于对应包的 src） |
| --- | --- | --- |
| 9 | `decide` | `Companion / desktop/local-work.ts`、`Companion / desktop/terminal-work.ts` |
| 10 | `commitLocalWorkMessage` | `Companion / desktop/local-work.ts`、`Companion / desktop/terminal-work.ts` |
| 16 | `chain` | `Companion / desktop/terminal-root.ts`、`Companion / desktop/workspace-files.ts` |
| 21 | `snapshotRoot` | `Companion / desktop/terminal-root.ts`、`Companion / desktop/workspace-files.ts` |
| 30 | `canonical` | `Companion / desktop/local-work.ts`、`Companion / desktop/terminal-work.ts` |
| 34 | `abortPending` | `Companion / desktop/local-work.ts`、`Companion / desktop/terminal-work.ts` |
| 36 | `assertRoot` | `Companion / desktop/terminal-root.ts`、`Companion / desktop/workspace-files.ts` |
| 47 | `lookup` | `Companion / desktop/local-work.ts`、`Companion / desktop/terminal-work.ts` |
| 53 | `identity`、`statIdentity` | `Companion / desktop/terminal-root.ts`、`Companion / desktop/workspace-files.ts`、`Companion / skills/desktop-resource-store.ts` |
| 60 | `emit` | `Companion / desktop/local-work.ts`、`Companion / desktop/terminal-work.ts` |
| 63 | `io` | `Companion / desktop/terminal-root.ts`、`Companion / desktop/workspace-files.ts` |
| 65 | `code` | `Companion / desktop/local-work.ts`、`Companion / desktop/terminal-work.ts` |
| 72 | `retireAck` | `Companion / desktop/local-work.ts`、`Companion / desktop/terminal-work.ts` |

### 侧栏视图与采集

第 060 批迁移了基线第 45 组。技能和知识站点视图通过 `useSiteGroups` 消费当前窗口的活动标签，扩展构建使用 `skills/site-matcher.ts` 的生成投影。图标映射和形状转换只负责渲染。第 052 批将听写的设备选择和麦克风轨道释放收归 `sidepanel/voice/microphone-device.ts`。PCM 和 WAV 采集仍分别拥有各自的上下文、计时器与编码资源。会议混音另有多流轨道的去重与所有权约定。

| 组 | 基线符号 | 源码位置（相对于对应包的 src） |
| --- | --- | --- |
| 22 | `kindIcon` | `扩展 / sidepanel/components/CodingAgentPanel.tsx`、`扩展 / sidepanel/components/CodingSessionShell.tsx` |
| 45 | `matchesSite` | `扩展 / sidepanel/components/ContextPanelHost.tsx`、`扩展 / sidepanel/components/KnowledgeSubPanel.tsx` |
| 52 | `stopTracks` | `扩展 / sidepanel/voice/audio-capture.ts`、`扩展 / sidepanel/voice/pcm-stream-capture.ts` |
| 58 | `asRecord` | `扩展 / sidepanel/utils/redacted-stub-utils.ts`、`扩展 / sidepanel/utils/shell-card-utils.ts` |

### Companion 的域内实现

第 010 批合并了本机 HTTP 文本接收，第 022 批统一扩展 Origin 语法，第 038 批将下表第 26 组的对象保留键规则收归 `security/object-keys.ts`。第 043 批统一第 31 组的语音模型清单读取，第 044 批复用第 51 组的应用路径展开。第 050 批将第 32 组的摘要触发规则统一到 `llm/context-budget.ts`，将结构化交接失败后的回退收归 `llm/context-compaction-summary.ts`。保留 ACP 和 CLI 各自的 taint 状态，避免不同授权域共享可变集合。文件身份、进程是否可执行、原生协议分帧分别由实际平台契约决定。

| 组 | 基线符号 | 源码位置（相对于对应包的 src） |
| --- | --- | --- |
| 19 | `readBody` | `Companion / settings-web.ts`、`Companion / summoner-web.ts` |
| 23 | `parseQuery` | `Companion / settings-web.ts`、`Companion / summoner-web.ts` |
| 26 | `hasPrototypePollutionKey` | `Companion / apps/types.ts`、`Companion / message-router/handlers/config.ts` |
| 31 | `diarizeManifestCandidates`、`whisperManifestCandidates` | `Companion / voice/diarize-manifest.ts`、`Companion / voice/whisper-manifest.ts` |
| 32 | `shouldRunM2`、`shouldRunH1` | `Companion / llm/context-budget-m2.ts`、`Companion / llm/context-handoff.ts` |
| 40 | `isExecutableFile` | `Companion / acp/discover.ts`、`Companion / acp/open-local-terminal.ts` |
| 43 | `scrubTool`、`scrubToolName` | `Companion / threads/run-progress.ts`、`Companion / tool/execution-contract.ts` |
| 46 | `forbidden` | `Companion / settings-web.ts`、`Companion / summoner-web.ts` |
| 49 | `vaultPathIsBrowser`、`isBrowserVaultExePath` | `Companion / computer/policy.ts` × 2 |
| 50 | `hostOk` | `Companion / settings-web.ts`、`Companion / summoner-web.ts` |
| 51 | `expandEnvVars`、`expandEnv` | `Companion / apps/add-flow.ts`、`Companion / apps/presets.ts` |
| 56 | `statInodeDev` | `Companion / host-use/darwin/host-integrity.ts`、`Companion / tray/swift-tray-bridge.ts` |
| 59 | `isChromeExtensionOrigin` | `Companion / voice/stt-handlers.ts`、`Companion / voice/whisper-handlers.ts` |
| 62 | `isAcpHandbackTainted`、`isCliOutputTainted` | `Companion / acp/taint.ts`、`Companion / apps/cli-q5.ts` |
| 66 | `clearAcpHandbackTaint`、`clearCliOutputTaint` | `Companion / acp/taint.ts`、`Companion / apps/cli-q5.ts` |
| 67 | `markAcpHandbackSeen`、`markCliOutputSeen` | `Companion / acp/taint.ts`、`Companion / apps/cli-q5.ts` |
| 68 | `parseSwiftLine`、`parseSummonerLine` | `Companion / hud/protocol.ts`、`Companion / summoner/protocol.ts` |

## 存储、权限与客户端的边界

| 议题 | 已确认的消费者与决定 |
| --- | --- |
| 侧栏会话选择 | `sidepanel/store/thread-selection.ts` 管理选择修订号、两槽历史缓存、会话设置和删除后的选择。列表和更新在 reducer 中读取当时的会话；WebSocket hook 在提交选择后请求历史，本地持久化负责记住目的地。启动代次和导航目标的判断由 `navigation/startup-destination.ts` 持有。 |
| 聊天消息与回执 | 侧栏和 Cockpit 使用同一份 `store/transcript.ts` 合并消息。服务工作进程回显普通发送，Companion 确认持久消息并合并轮中引导。旧版磁盘历史可能缺少客户端 ID，面板保留无法确定归属的本地待确认行。第 065 批将正文、推理、结束和错误回执的归属移入 `store/conversation-stream.ts`，监听器不再缓存第二份正文。 |
| 图与列表中的相关线程 | 两端共用同一套排序和时间取值，均默认最多 200 条边，保留共享标签。扩展额外标注边的种类，默认显示三个相关线程，服务端默认返回五个。扩展可离线算图。 |
| 多浏览器与标签页 | `ws/tab-url-cache.ts` 以数值标签 ID 缓存 URL；`ws/tool-forward.ts` 依据连接选择接收方。两个浏览器的相同 ID 需要有明确的归属、断线处理和路由选择协议。单纯把缓存键改为字符串无法决定其他调用方应该选择哪个连接。 |
| 本机协议 | `desktop/capabilities.ts` 是能力名称来源。Swift 与 C++ 仍须在自身进程校验原始请求。主机的文件、终端与 MCP 通道分别持有授权和取消状态；框架通用的「全部停止」不能表达这些所有权。 |
| 原生交付 | Windows 使用命名管道和 Job，macOS 使用 AppKit、WKWebView 与 Accessibility，Linux 的可用桌面路径由实际组件决定。安装器的版本选择与下载摘要验真是独立责任。新增 Linux 原生窗口能力或 Windows 多配置控制管道属于产品兼容性决定。 |
| 设置、日志、重试 | 配置提交的修订号和嵌套写入状态都在当前进程生效。环境密钥和已持久化的密钥保有不同来源。日志轮转尽力完成，写入失败不能改变用户操作结果；模型传输重试、上下文溢出恢复和 MCP 重连不共享重放条件。 |
| 运行期组合 | 服务器连接、对话执行控制器和授权确认分别拥有订阅、取消和超时。企业 HTTP 服务拥有状态写入锁和停机门，WebSocket 层在模块加载时提供实时连接与执行器查询。第 053 批后，两个应用的可解析导入图中同步与延后加载均无环。 |
