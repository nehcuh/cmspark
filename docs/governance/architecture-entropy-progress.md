# 架构熵治理进度

GitHub: #935

## 当前状态

- 既往基线：`48abbdf9`（069/070）；本轮基线：`95729fe2`（v1.14.6）并已合并同步 `origin/main` `38729459`（#986，v1.15.0）；隔离分支：`chore/architecture-governance-071`。
- 既有治理：保留 001–070 批及 #962–#986 结果，不重建已有 conversation-stream、active-runs、生成投影、版本 SoT、fast-gate 和依赖环门。
- 当前批次：071–086 全部完成（前 15 项 + `#986` 合并加固 + 全部待确认项按最佳实践与用户体验闭环处理）；已完成 3 轮独立审查与 3 路新会话 Agent 实测（100% 命中）；Chrome 扩展全量测试 2,202/2,202 通过，Companion `#563`/治理回归全绿，`fast-gate.sh`（0 环 / 1.15.0 / 82 文件洁净门）与两端生产构建全绿；全仓非生成重复函数组由 32 降至 15（-53%）。
- 连续无收益批次：0/3。

## 已完成

### 会议转写助手、登录项与 HTTP MCP（#1095，e599d5f8 → f2a883e7）

- 会议校阅复用现有模型确认、档案关联和任务取消。对单段翻译和全文问答使用本机回环模型服务，校验发出的字段、逐字引文、原文件版本、结果授权与独立保存。GPUI 真实点击覆盖取消及变更段落、问题、模型、页面、文档或编辑状态。删除引文与发布前来源校验后两项反例均错误保存。真实麦克风和屏幕断流、线上模型、实时助手及边录边译仍待验收。
- 原 MCP 目录、工具、提示词、资源与参数核对复用于匿名 Streamable HTTP。真实 SDK 1.32.0 通过 JSON 与 SSE 共 12 种回环场景，含权限外工具调用为零、多帧通知、ping 和关闭会话。替换会话 ID、重定向、断流、超长和取消另测。删除会话 ID 连续性检查后，失效会话仍能发出目录请求，负例会失败。持久认证与长会话管理尚未迁移。
- 登录时启动只在独立应用设置中操作系统主应用服务。旧状态不匹配时不写，批准状态以系统为准。只读测试包的独有标识返回未找到服务，本机没有注册登录项或修改原版服务。Chrome for Testing 159 以全新资料和 ZIP 内的真实侧栏连接同版 Rust 标签服务测试进程，八项通过，拒绝与撤权未导航，批准后同站导航一次。另以两个原 WS 客户端在隔离回环验证配置冲突、租约与轮换。原在线服务仍是 TypeScript。
- macOS 两种构建各 288 项普通测试、滚动测试各 2 项，关闭默认特性 82 项及滚动 2 项。另有 15 项 Chrome、9 项合成媒体与下载属性、限文件描述符迁移、认证和可见浏览器实跑。Linux ARM64 118 项及 Xvfb 窗口检查通过。Windows x64 同一测试程序在 Rosetta 下两次报 `invalid gdt selector index 5`，开启 Wine 异常日志后 116 项通过。保留不稳定记录，未通过 Windows 真机门槛。使用限制与撤回见[迁移清单](../superpowers/plans/2026-12-12-rust-runtime.md)。

### 原生独立工作台与旧客户端交接（#1095，基线 780e134b）

[使用边界与回退](../../rust/desktop/README.md) · [第六组验收](../superpowers/plans/2026-12-12-rust-runtime.md)。本批保留旧账号和运行中客户端的原服务，不切换现有用户配置，未删除旧系统路径。

- 使用真实旧 ThreadManager、MeetingStore、SkillEngine 写入隔离合成夹具，验证一次性迁入、重复、改动、冲突与分类。GPUI 验证读取、预览、追加草稿、释放目录。删除资料敏感检测、目录身份检查或元数据剥离后对应负例失败。说话人建议基于合成波形测试，静音、同音色或缺失时间范围不提供建议。
- 原有 Chrome 侧栏使用单次配对。临时真实 Chrome 验证同站链接、只读、拒绝、变更目标、刷新、切换、密码页，未读取个人资料。移除 Origin 检查后伪造源负例失败。macOS 接收套接字会继承非阻塞状态，删除阻塞恢复会使慢首帧失败。取消、过期或重复确认不能恢复权限。440 与 1110 宽度测试批准和预览按钮分离。
- 子进程通过真实管道验证 MCP/ACP 的配对、目录查询、调用和权限拒绝，覆盖目录替换、超时、取消、输出限制与日志最小化。桌面控制先用注入宿主，再用独立签名的测试应用和同一份 AppKit 实现，验证失焦拒绝及前台打开计算器，核对进程后只关闭测试启动的实例。任务草稿按步写入，过期版本及迟到回执不得提交。移除最终证据检查会允许缺依据清单完成。远端模型和安装包下载由临时 TLS 服务验收，不用个人凭据，不替换在线资产。
- 含后续退出保护的 macOS 默认与独立特性各 273 项及滚动夹具 2 项通过，关闭默认特性 82 项及滚动夹具 2 项通过。两种组合 Clippy、真实集成协议夹具和打包后隔离启动恢复通过。扩展 2382 项、临时 Chrome 专项 15 项另测，`headed-chrome` 实跑非测试监护进程。修复前同源加载跳转与 204 超时，拒下载后原页误判跨域，断网误报地址格式。修复后 4 项及慢导航、最小化与所有者中断用例通过。地址栏保留查询参数，快照与任务记录不保留地址参数。
- 合成 WAV 及 WebM 经本机 Whisper、带引用纪要通过。校验 9 个合成 WebM、3 小时合成 Opus 时钟、单轨与双轨 MP4 回读及 48 kHz AAC 重采样。旧 WebM 仅有魔数、音轨校验未通过或来源不明均不得自动转写。64 个文件描述符上限的迁移负例、落盘隔离属性回读通过。模型结果超过 128 KiB 时由传输消费者主动断流，原实现的回环反例会等待服务端超时。取消、页面更改或换模型均不发起授权外请求。
- Linux ARM64 在隔离虚拟机 118 项及 Debian 12 Xvfb 发布窗口、SQLite 与无子进程检查通过。Windows x64 生成 PE 并核对 16 份着色器，Wine 中 116 项逻辑测试通过。Wine 9 和 11 的 DirectWrite 字体接口不全，未通过 Windows 原生渲染验收。Anneal 仅核对已有版本等值比较与变异负例回执，没有重新证明整套状态机。
- 终审追加了 Dock 退出路径。已有 `main.rs` 的 `on_app_quit` 会保存对话草稿并停止生成，但到该回调时已无法否决未保存的校阅。只向本进程 GPUI 委托补入缺失的 `applicationShouldTerminate:`，复用菜单退出与 `try_close`，不覆盖已有实现。独立 HOME 的签名测试应用先向 AppKit 发出退出请求，确认未保存的会议校阅仍在，然后解除保护并在流式输出和未发草稿并存时再次退出，重读 SQLite 验证两份文字及停止状态。从测试副本移除保护后，第一个退出请求即结束进程。终审另提示的超时强制退出在真实 GPUI 按钮测试中先失败，修复后取消或过期确认均不放行，只有等待超过 30 秒且再次确认才释放退出保护。使用合成数据，没有读取用户桌面内容。Chrome 返回历史记录时仅在提交后切换来源。超时断流和写入前取消分别验证，连续 8 次通过。
- 持续保留真机授权与断流、实际旧档、真实已登录页面、线上模型与开发者签名的验收项。未将单元测试、模型评价或未执行的 CI 计入实测。仍缺少全量旧账号和配置同步、常驻自动化及各平台系统端完整对等，不可撤下正式集成版。

### macOS 分发包的冗余 Windows 资源（34e9eb21）

`scripts/package.sh` 原样拷贝 `companion/assets`，其中 Windows Vulkan 离线归档只由 `win-x64-vulkan` 读取。两个 Mac 目标跳过该文件，其他平台的拷贝不变。删除这个过滤会让两个 Mac 目标多出 7,090,825 字节。真实拷贝段逐文件哈希对比覆盖六种目标配置。删除过滤、所有平台过滤、只过滤 ARM 和误删共享声明四个变异均失败。打包测试 14 项和共享快速质量门通过。

同一设备上的 arm64 本机试用 DMG 从 154,917,964 字节降至 147,958,804 字节。只读挂载后验证镜像校验和、应用严格深度签名、宿主 CDHash 与同批 Chrome 扩展逐文件一致。Windows 和 Linux 未原生构建。仍随包交付文档处理、Node 与说话人分离运行库。此次没有切换生产运行时。

### 界面入口、回执归属与 Mini（#1092，基线 b275489b）

[交互范围](../superpowers/specs/2026-12-12-workspace-navigation.md) · [同尺寸图与原生渲染](../design/workspace-1092/index.html)。不更改既有治理批次编号。

- **快聊历史**（23f1cd41）。相同 1040 × 760 样例首屏由 2 条完整记录变为 10 条。项目、标签与分组沿用会话元数据。去掉会话切换后的归属检查，迟到的模板回执会被错误消费。删除展开式行菜单会丢失键盘整理与回收站入口。
- **目录、模板和设置**（edbc09b0）。删除两个分类各自渲染的列表与分散的工具名称，保留一份面板目标表。移除该表会使目录、对话工具和快捷面板失去共同名称与说明。设置仍读取原来的 33 个目标。负例包含中文组词、执行或待确认时误跳转、A→B→A、错误请求和模板标识、其他窗口的归纳草稿、迟到的查看回执及失联。移除保存回执的独立模板标识，新建时 WebSocket 会把生成的 id 覆盖为空。移除请求标识，同一模板在两个窗口保存时就无法区分来源。未引入二次自动应用或新的持久化状态。
- **Mini**（2ebe2875、d69401f5）。原生驱动拒绝旧图、实色底板、丢失透明度、悬停无变化及连线遮脸五种变异。延时截图选区在收到 Esc 时可见且第一响应者正确，但窗口尚未成为键盘焦点。修复前选区未关闭，直接调用取消可恢复。修复后同一状态下一次 Esc 关闭所有选区且 Mini 恢复，保留拖动选区的正例。删除窗口级按键处理会重新依赖焦点切换时序。
- **本机验证**。扩展全量 2352 项通过。Companion 对应 262 项中 256 项通过，6 项 Windows 专属测试在 macOS 跳过。实际启用 `CMSPARK_MINI_NATIVE_ORB=1`。补跑 TypeScript、快速质量门、工作台、窄栏、快聊与设置交互。依赖审计仍报告 Companion 4 个中危项，扩展 0 项。本批没有改依赖。签名与镜像验证仅针对本机试用产物。

### Windows 会议回放、快速对话与 MP4 导出（#980）

工作台在 Mini 创建会议时接收不含会议内容的列表变更通知，返回会议栏目或重新聚焦窗口也会重新读取历史。Windows 复现使用了已打开的工作台和另一个已配对的 Mini 客户端。纪要生成的 Mini 托盘等待时间由后端生成时限派生，收到明确失败会显示原因，回执丢失时先读取已保存的纪要。旧版在 90 秒处超时的调用已有 143.94 秒后成功保存的实证。

Windows 小球、扇形菜单与快捷键均经托盘打开现有快速对话窗口，删除了只在内存里保存消息的 WPF 聊天实现。工作台回放同时读取会议目录和旧浏览器录屏。两个录屏导出入口共用一份转换实现，删除它会让两端各自处理容器、音轨、保存和取消。Mac 原生录制的 MP4 直接复制。

Windows Chrome 验收覆盖工作台与 Mini 的历史 WebM、原格式下载，以及取消后重试。工作台的范围读测试覆盖过期连接、错误来源和文件大小变化。录制回归覆盖服务端提前发放额度而本机尚有八个请求等待回执，以及正常停止时仍有尾段待送。单路四分钟录制保存了 240.17 秒音频、240.38 秒视频。并行运行两个虚拟音源时，一次四分钟录音只收到 206.34 秒音频，成因未确定。

### 桌面界面与会议入口（产品 #957）

界面继续消费既有会议、录音、设置和工作台数据。Chrome 工具栏的设置意图按窗口投递，Mini 在 Windows 上复用托盘的通知生产者。Windows 展示适配器必须分别管理短通知与需用户关闭的详情，以及托盘退出时的子进程清理。删除这层会把生命周期分支散回每一个通知调用点，因此保留一个适配器。

负例覆盖在未收到录制结束回执时尝试收起、正文未保存时尝试离开，以及短通知替换、托盘退出后仍有旧子进程回调。分别由实际会议 UI 工作流和 `windows-tray-notices.test.ts` 验证。[设计评审及实装证据](../design/desktop-957/README.md)

Windows 150% 缩放下捕获到一次鼠标抬起与最后送达的移动事件相差 6 个物理像素。Mini 现在于释放捕获前以抬起事件更新锚点，再保存位置；拖动验收保留原有 3 像素阈值。

- 读懂 Capture / Operate / Confirm / 租手的业务价值与 Chrome 扩展、Companion、原生层关系。
- 核对两个 npm 工程的测试、类型检查、生产构建、CI、Release 和六平台安装器流程。
- 形成热点、重复实现、规范偏离三份清单与前 15 项任务池。
- 确认 OrbStack 可用于 Linux 验证，但不替代 Windows/macOS 原生验收。

## 每批记录

### 086 待确认项按最佳实践与用户体验全部确认与处理

状态：已完成并验证，独立提交于 `chore/architecture-governance-071`。

决策与实现：

- **7 个 `#563` 复合错误码显式登记 + `PATH_ESCAPE` 锁定**：在 `companion/src/security.ts` 将 `EMERGENCY_STOP_UNAVAILABLE`、`OUTBOUND_CONFIRM_REQUIRED`、`ORCHESTRATOR_GATE_ERROR`、`SETTINGS_REQUIRED`、`SPAWN_INTENT_FAILED`、`SPAWN_BRIEF_FAILED`、`SPAWN_PACK_FAILED` 全部显式登记为 `"non_recoverable"`（`ERROR_CODE_LEVELS` `170 → 177`，原 `DEFAULT_NON_RECOVERABLE_CODES` 59 条不动），彻底杜绝嵌套诊断/模块名含 `"not found"` / `"timeout"` 导致安全急停或配置缺口被静默降级为可重试；`PATH_ESCAPE` 正式确认锁定为 `"recoverable"`（路径沙箱本身 fail-closed 拦截越界，反馈给模型在同回合修正路径误写比整轮 `security_halt` 体验更佳，且受 `same-tool-guard` 熔断保护）。
- **`release-guard.sh` strict 模式构建源目录 untracked 拦截 & Release 资产节奏确认**：`scripts/release-guard.sh` 在 `CMSPARK_RELEASE_STRICT=1` 下额外拦截 `companion/src`、`chrome-extension/src`、`scripts` 内的未跟踪源文件（防 stray 文件被误编入正式包），同时保留仓库根部/本地非 strict 草稿豁免（如 `.alma/`）；`release.yml` 保持 3 主平台快速发布门，6 平台扩展安装器保留在共用 `fast-gate.sh` preflight 的 `build-installers.yml`，避免慢/抖 runner 阻塞紧急发版。
- **工作台麦克风会议默认 `save_recording: true` 与 Mini 对齐 & Windows SAPI / `run_id` 确认关闭**：`MeetingPanel.tsx` 与 `meeting-panel-continuous.ts` 对 `purpose === "meeting" && !desktopInput` 默认传 `save_recording: true`（在本地会议目录保存可回放 WAV，与 Mini 会议及工作台桌面录屏一致；`transcribe` 保持仅转写、不存盘）；Windows SAPI（`#259`）已用于短听写兜底，批处理 SAPI 不引入连续实时会议；公开聊天协议保持现有 `active-runs.ts` `generations` + `drainThreadOnSupersede` + `shouldApplyStreamEvent` 防串流契约，不破坏性新增外部 wire `run_id`。
- **UI 视觉洁净门第二波棘轮（58 → 82 文件）**：清理 11 个低违规组件（含 `MeetingPanel.tsx`、`ThreadList.tsx`、`ToastHost.tsx`、`VoiceMicButton.tsx`、`AtThreadPopover.tsx`、`LoopStatusRow.tsx`、`ContextPanelBody.tsx`、`McpServerForm.tsx`、`UserEnvSection.tsx`、`NetSecSettingsSection.tsx`、`OutboundMcpSettingsSection.tsx`）共 22 处原始色值/死回退/`9px` 字号至语义 `tokens.*` 与 `10px`，连同 13 个已洁净组件（`personal-workspace/*`、`components/ui/*` 等）一并纳入 `check-sidepanel-raw-colors.mjs` `SCOPE`，锁定 **82** 个洁净侧栏文件（仅余 15 个存量重型遗留面板按“改到即顺手清理”渐进迁移）。

### 终审闭环与 3 路新会话 Agent 实测（080–085 独立审查 #3 + 全量验证）

状态：已完成并独立提交（`819605da`）。

独立审查 #3（080–085 + `#986` 合并）7 项发现与 Agent A 补充边界全部闭环修复：

- **BLOCKING（G-036 安全加固）**：`summoner-web.ts` 的 `esc()` 补齐 `"` (`&quot;`) 与 `'` (`&#39;`) 转义；`displayMeetingMinutes` 改为与 `MeetingMinutesDocument.tsx` 一致的每轮随机前缀 `crypto.randomUUID()` + DOM `Text` 节点 `TreeWalker` 还原 `〔...〕` 引文（绝不在原始 HTML 字符串上正则替换，根除 Markdown 链接/标题属性跳出 XSS 与静态 token 碰撞）；按 Deletion Test 删除零生产调用者的 `renderMeetingMinutesHtml`。
- **MEDIUM（扩展测试运行器 Windows 边界）**：`chrome-extension/scripts/run-tests.mjs` 补齐 `existsSync` 防护、相对路径收集、32,000 字符 `chunkByArgv` 分批与 `result.error`/`signal` 显式报错，避免 Windows `CreateProcess` `ENAMETOOLONG` 静默退出（#546）。
- **MEDIUM（G-037 真实生效）**：`MeetingPanel.tsx` 将助手挂件拆分为“挂载期保活 + 卸载清理”双 effect，瞬断期间 `companionConnected` 翻 `false` 不再立即销毁 `widget`/`channel`，使 5s `disconnectGraceMs` 真正生效；超时失联后再重连自动重建通道。
- **MEDIUM + LOW（080 确认协调器边界）**：`requestDesktopConfirmation` 分离 `approved` 与 `expired` 字段，恢复 `resources.ts` / `workspace.ts` 在截止边界审批后的 `*_STALE`（而非误判 `*_DENIED`）语义；`canonicalConfirmationJson` 对数组内 `undefined` 输出合法 JSON `null`。
- **LOW（082/083 清理）**：按 Deletion Test 删除零生产调用者的 `resolveVisionForPurpose()`；修正 `mcp/dispatch.ts` JSDoc 函数名引用。
- **Agent A 实测发现的边界（G-039）**：`summoner-web.ts` 的 `hideSummonerWebShell()` 仅在 `countSseRole("meeting") === 0` 时调用 `killOverlayShellPid()` / `closeOverlayChrome()`，避免关闭快聊时误杀共享 Chrome 配置文件中的活跃会议窗口。
- **全量扩展测试（2,201 项）守恒**：恢复 `SettingsSlideout.tsx` 在同 ID 陈旧语音快照（`VOICE_SAVE_RECEIPT_MISMATCH`）下保留 pending 等待后续匹配回执的 `#962` 锁定契约（由 15s `scheduleSaveWatchdog` 兜底），`voice-external-asr-settings.test.ts` 与 `sidepanel-state.test.ts` 全部通过（2,201/2,201）。

3 路新会话 Agent 实测结果（只读规划，不提交）：

| 实测会话 | 模拟需求 | 是否经 `AGENTS.md` → `architecture-inventory.md` 命中权威实现 | 违规门禁与备注 |
| --- | --- | --- | --- |
| Agent A（Mini & Lease） | Mini 增加「快捷切换模型」按钮并接入租约状态提示 | **100% 命中**：选用 `claimOverlayLeaseCas`/`releaseOverlayLeaseCas`、`SUMMONER_STATUS_LABELS`、`resolveSummonerStatusCode`、按角色隔离 `sseClients`、`WindowsMini.changes` 串行队列、58 文件 UI 洁净门与 `fast-gate.sh` | 正确识别全部防回归单测，并额外发现 `hideSummonerWebShell` 共享 Chrome 进程边界（已修为 G-039） |
| Agent B（Meeting & Live） | 为会议新增「导出纪要与选中资料到 Markdown/Obsidian」并支持会中自动刷新 | **100% 命中**：选用 `meeting-materials.ts`、`meeting-live.ts`、`meeting-assistant.ts`、`createMeetingRuntimeChannel(..., { disconnectGraceMs: MEETING_DISCONNECT_FINALIZE_MS })`、`meeting-minutes.ts`/`minutes-evidence.ts`、`meeting-paths.ts` `resolveMeetingId`、`obsidian/template-apply.ts`、`meetingDirectoryStore`、`desktop-capture-guard.ts` | 正确识别全部 072–074/077/084 门禁，未新造任何重复实现 |
| Agent C（Chat, LLM, Stop, Settings） | 为侧栏新增「一键总结并重发」与对应设置开关 | **100% 命中**：选用 `chat-entry.ts`（`gateChatThread`/`resolveEffectiveLlmConfig`/`resolveContextRefsSegment`）、`llmExtract`/`llmExtractWithMeta`/`classifyLlmExtractError`/`auxiliaryReasoningEffort`、静态导入 `stopThreadWork`（保 `#307`）、`settings-save-guard.ts`（`submitImmediateConfigSave`/`scheduleSaveWatchdog`）、58 文件洁净门与 `fast-gate.sh` | 正确识别全部 075–079/085 门禁，未绕过单一实现 |

全仓收口实测指标：
- 非生成 TS/TSX 重复函数组（AST 去注释 ≥85 字符）：基线 **32 组** → 当前 **15 组**（**-53%**，余 15 组均为已登记的刻意跨端/安全隔离边界，0 组走样重复）。
- 机器门与构建：`bash scripts/fast-gate.sh`（42/42 YAML 契约、`1.15.0` 版本锁步、973 模块 0 依赖环、3 项生成物 `--check`、58 文件 UI 洁净门、两端生产 audit）、Companion 349/349、Chrome 扩展全量 2,201/2,201、两端 `tsc --noEmit` 与生产构建全绿。

### 085 规范收口：ARM CI、扩展递归测、文档死路径与 58 文件 UI 洁净门锁定

状态：已完成并验证，独立提交于 `chore/architecture-governance-071`。

实现与迁移：

- `.github/workflows/arm-acceptance.yml` 与 `.github/workflows/linux-integration-arm.yml` 去除硬编码 `v22.23.4`，改由 `.nvmrc` 动态校验 Node 版本；`linux-integration-arm.yml` 改经 `node scripts/run-tests.mjs` 运行隔离数据目录的 Companion 测试。
- 新增 `chrome-extension/scripts/run-tests.mjs` 递归发现 `.test-dist/tests/**/*.test.js`，并迁移 `chrome-extension/package.json` `scripts.test`（与 `companion/scripts/run-tests.mjs` 对等，不再漏跑子目录测试）。
- 扩展 `chrome-extension/scripts/check-sidepanel-raw-colors.mjs` 的 `SCOPE` 从 7 个文件增至 58 个当前零违规侧栏文件，不改动存量遗留大面板的前提下永久锁定全部洁净组件防回退。
- 修复 `CLAUDE.md` 3 处已删除死路径（`InputArea` → `FocusBand`，删除 `security-token.ts` 与 `input-validation` 改指实际 `confirm-response.ts`/`companion-confirmations.ts`），并将 `docs/TESTING.md` 活状态统一指向 `companion/package.json`（v1.15.0）与 `docs/release-status.md`。

| 前后对比 | 085 前 | 085 后 |
| --- | --- | --- |
| ARM CI & 扩展测试入口 | 硬编码 `v22.23.4`、直跑 `node --test`、扩展单层 glob 漏子目录 | 读取 `.nvmrc`、统一 `run-tests.mjs`（Companion + 扩展递归发现） |
| 侧栏 UI 洁净门 & 文档准确度 | 仅锁 7 文件；`CLAUDE.md` 含 3 处死路径、`TESTING.md` 停在 1.10.0 | 锁定 58 个洁净组件；死路径清零并由 `norm-convergence-085.test.ts` 机器守卫 |

Deletion Test（已执行）：
- `norm-convergence-085.test.ts` 与 `sidepanel-hygiene-gate.test.ts` 验证全量 58 文件洁净门零违规，并对硬编码 Node、退回平层 glob、恢复 `InputArea` 死路径、缩小洁净门范围四类负例全部拦住。

### 084 `WindowsMini` 串行队列、Mini 引文掩码、占用文案统一及 `#986` 实时纪要加固（G-036～G-038）

状态：已完成并验证，独立提交于 `chore/architecture-governance-071`（基于已同步的 `origin/main` #986 v1.15.0）。

实现与迁移：

- `companion/src/mini/windows-mini.ts` 补齐与 `DesktopMini` 对等的 `changes` Promise 串行队列（`enqueue`），串行化 `start`/`toggle`/`openHotkeySettings` 并在 `stop()` 中等待队列排空，消除快速双击切换与启停并发竞态（G-036）。
- 新增权威模块 `companion/src/summoner/status-labels.ts`（`SUMMONER_STATUS_LABELS`、`resolveSummonerStatusCode`、`renderMeetingMinutesHtml`），收敛 `summoner-web.ts` 服务端、Mini HTML 前端脚本与 `summoner/client.ts` 三处重复的占用/队列文案表（G-036）。
- `summoner-web.ts` 渲染会议纪要前先将 `〔...〕` 引文替换为安全占位符再执行 `renderMd` 并回填 HTML 转义文本，防止发言原文中的 `*`/`_`/`\``/`[` 拆碎 DOM 节点导致 `linkMeetingQuotes` 失配（G-036）。
- 审查并修复合并入的 `#986` 新能力中 2 处稳定性隐患：`MeetingPanel.tsx` 的 `meeting-assistant` 运行时通道补传 `{ disconnectGraceMs: MEETING_DISCONNECT_FINALIZE_MS }`（G-037，防止 0ms 瞬断杀死会中实时纪要）；`meeting-live.ts` 补齐 `context_window ?? 100_000` 有限预检并改用权威 `auxiliaryReasoningEffort()`（G-038）。

| 前后对比 | 084 前 | 084 后 |
| --- | --- | --- |
| `WindowsMini` 启停与切换 | 无串行队列，双击 `toggle` 与 `start`/`stop` 并发踩状态 | `changes` 队列串行化，与 `DesktopMini` 对等 |
| Mini 纪要引文 & 占用文案 | `renderMd` 破坏含 Markdown 符号的 `〔...〕`；3 份硬编码文案表 | 渲染前掩码 `〔...〕`；单一 `SUMMONER_STATUS_LABELS` 源驱动三处 |
| `#986` 会中实时纪要稳态 | 助手通道 0ms 断连即停；`context_window` 缺省跳过且硬编码 `"low"` | 绑定 5s 断连宽限；有限默认上下文预检 + `auxiliaryReasoningEffort` |

Deletion Test（已执行）：
- 删除 `summoner-web.ts` 与 `summoner/client.ts` 内联文案表后，`mini-citation-live-084.test.ts`、`meeting-live-materials.test.ts`、`summoner-web.test.ts`、`summoner-client.test.ts` 全绿；4 类架构负例全部拦住。

### 083 用途感知视觉解析与模型接收方指纹统一

状态：已完成并验证，独立提交于 `chore/architecture-governance-071`。

实现与迁移：

- `companion/src/llm/recipient.ts` 新增 `sortedExtraHeaderEntries`（与系统 locale 无关的码位排序，替代 `localeCompare`）、`modelRouteIdentity` 与 `activityVisionRecipientId`；保留工作中心已持久化 `title_ai_consent`/`image_ai_consent` 哈希格式不变。
- `companion/src/computer/desktop-maximum.ts` 删除内联 `routeIdentity`，改调 `modelRouteIdentity` 与 `isMainModelVisionReuseAllowed`；`companion/src/activity/model-config.ts` 改调 `activityVisionRecipientId`。
- `companion/src/llm/vision-config.ts` 新增 `isMainModelVisionReuseAllowed` 与 `resolveVisionForPurpose("analyze" | "document_images" | "desktop_main_vision")`，`llm/adapter.ts` 复用主模型看图开关判定。

| 前后对比 | 083 前 | 083 后 |
| --- | --- | --- |
| 模型接收方指纹与 header 排序 | 3 处各自排序哈希，`recipient`/`desktop-maximum` 用 `localeCompare`，`activity` 用码位比较 | 统一收归 `llm/recipient.ts` 且全路径采用确定性码位排序 |
| 桌面主模型看图复用判定 | `adapter.ts` 与 `desktop-maximum.ts` 各自内联 `vision?.enabled && reuse_main_model !== false` | 统一收归 `llm/vision-config.ts` 的 `isMainModelVisionReuseAllowed` / `resolveVisionForPurpose` |

Deletion Test（已执行）：
- 删除 `desktop-maximum.ts` 内联 `routeIdentity` 与 `activity/model-config.ts` 内联哈希后，既有桌面与工作中心授权测试及 `vision-recipient-083.test.ts` 全绿；恢复 `localeCompare` 或重复 `routeIdentity` 均被负例拦住。

### 082 错误等级对齐与 MCP 确认拒绝规范化（G-035）

状态：已完成并验证，独立提交于 `chore/architecture-governance-071`。

实现与迁移：

- 修复 `companion/src/board/service.ts` 3 处 `BOARD_HOST_INVALID` 误写 `recoverable: false`（与 `security.ts` `ERROR_CODE_LEVELS.get("BOARD_HOST_INVALID") === "recoverable"` 冲突），全部对齐为 `recoverable: true`。
- 核对 `#563` 既有锁定测试（10+ 测试文件锁死 `ERROR_CODE_LEVELS.size === 170`、`DEFAULT_NON_RECOVERABLE_CODES.length === 59` 与 `SETTINGS_REQUIRED` 未登记），按授权原则不擅改对外错误分级契约，将 7 个复合错误码（`SPAWN_INTENT_FAILED`/`SPAWN_BRIEF_FAILED`/`SPAWN_PACK_FAILED`/`SETTINGS_REQUIRED`/`ORCHESTRATOR_GATE_ERROR`/`OUTBOUND_CONFIRM_REQUIRED`/`EMERGENCY_STOP_UNAVAILABLE`）并入待确认。
- 在 `companion/src/mcp/dispatch.ts` 新增权威 helper `buildMcpConfirmationDenialResult()`，消除普通 MCP 工具与 meta-tool 两处重复的 `decision.reason` 规范化、审计日志与 `Security Block` 拼接逻辑。

| 前后对比 | 082 前 | 082 后 |
| --- | --- | --- |
| `BOARD_HOST_INVALID` 语义 | `security.ts` 记为 `recoverable`，`board/service.ts` 3 处写 `recoverable: false`、3 处省略 | 全量对齐 `ERROR_CODE_LEVELS`（`recoverable: true`），静态门禁防漂移 |
| MCP 确认拒绝失败路径 | `dispatchMcpTool` 与 `dispatchMcpMetaTool` 各写一份 reason 规范化与审计日志 | 共享 `buildMcpConfirmationDenialResult()` 单一实现 |

Deletion Test（已执行）：
- 删除两处内联拒绝规范化块后，`error-registry-mcp-confirm-082.test.ts`、`classify-by-code.test.ts`、`busy-error-grading-563.test.ts` 与 `board-*` 回归全绿；恢复 `recoverable: false` 或内联 reason 规范化均被负例拦住。

### 081 ACP 会话终态转换集中化（G-034）

状态：已完成并验证，独立提交于 `chore/architecture-governance-071`。

实现与迁移：

- 在 `companion/src/acp/manager.ts` 新增唯一终态转换器 `private transitionToClosed(session, kind, opts)`，统一写入 `session.state = "closed"`、`session.error`、`session.terminal_kind`、`emitProgress` 与 `emitTerminal`（含 `noteHistory` 与 `detachNativeAbort`）。
- 迁移全文件原有 14 处散落的 `session.state = "closed"` 写入点全部走 `transitionToClosed`。
- 修复 G-034：非原生会话在 `starting…` / Windows prep 后 / ACP 协议握手后被取消（或握手后 `closeAcpChild` 失败）时，不再跳过 `emitTerminal()`/`noteHistory()` 或遗留幽灵 `"running"` 状态。

| 前后对比 | 081 前 | 081 后 |
| --- | --- | --- |
| ACP `session.state = "closed"` | 14 处散落手写，3 处启动取消路径漏 `emitTerminal`/`noteHistory` 甚至遗留 `running` | 全文件唯一写点 `transitionToClosed()`，启动取消必落盘 `closed`/`cancelled` 且历史记为非活跃 |

Deletion Test（已执行）：
- 删除 13 处散落终态赋值后，全量 `acp-*.test.ts` 与 `acp-terminal-state-081.test.ts` 全绿；静态门禁对任意新增裸 `session.state = "closed"` 负例直接拦住。

### 080 原生确认票据协调器与 `local-work`/`terminal-work` 共享收口（G-033）

状态：已完成并验证，独立提交于 `chore/architecture-governance-071`。

实现与迁移：

- 新增权威模块 `companion/src/desktop/confirmation-coordinator.ts`，提供 `canonicalConfirmationJson`、`sha256Hex`、`exactFrameKeys`、`requestDesktopConfirmation` 与 `resolveDesktopConfirmationTicket`。
- 将 `desktop/mcp-save.ts`、`desktop/resources.ts`、`desktop/workspace.ts`、`desktop/local-work.ts`、`desktop/terminal-work.ts` 全部 5 个原生确认执行器迁移至单一协调器，`desktop/channel.ts` 的 `send()` 返回真实 `boolean` 投递结果。
- 修复 G-033：`resources.ts` 与 `mcp-save.ts` 在 `send()` 失败/返回 `false` 时立即 `controller.abort()`，彻底消除 45s 干等；5 处统一采用递归按 key 排序的 `canonicalConfirmationJson` 计算 SHA-256 摘要。
- 新增 `companion/src/desktop/local-work-shared.ts`，收拢 `local-work.ts` 与 `terminal-work.ts` 之间 7+ 份完全相同的验证器、错误码、`emit`/`canonical`/`retireAck`/`abortPending`/`lookup`/`decide` 逻辑，保持两条通道的协议边界不变。

| 前后对比 | 080 前 | 080 后 |
| --- | --- | --- |
| 原生确认票据协调 | 5 处手写 `manager.request`，`resources` 漏 abort 干等 45s、`mcp-save` 忽略 `send` 返回、4 处未用 canonical JSON | 统一 `requestDesktopConfirmation` + `canonicalConfirmationJson`，投递失败毫秒级 abort |
| `local-work` / `terminal-work` | 7+ 份核心辅助函数整块复制粘贴 | 共享 `local-work-shared.ts`，保留 `terminal-work` 独立不暴露 Agent 的边界 |

Deletion Test（已执行）：
- 删除 5 处内联确认状态机与 `local-work`/`terminal-work` 重复函数后，全量桌面确认回归测试与 `desktop-confirmation-080.test.ts`（含 `resources` 投递失败 <1s 返回实测与 2 类架构负例）全绿。

### 079 设置保存超时与回执守卫统一（G-030～G-032）

状态：已完成并验证，独立提交于 `chore/architecture-governance-071`。

实现与迁移：

- 新增权威模块 `chrome-extension/src/sidepanel/utils/settings-save-guard.ts`，统一提供 `submitImmediateConfigSave`、`scheduleSaveWatchdog`（15s）、`immediatePatchApplied` 与 `isImmediateSaveInFlight`。
- `SettingsSlideout.tsx` 与 `CodingAgentPanel.tsx` 删除各自重复的 `BEGIN_IMMEDIATE_SAVE` / `chrome.runtime.sendMessage("config.set")` 提交流程，统一委托给 `submitImmediateConfigSave`。
- 修复 G-030：`SettingsSlideout.tsx` 对处于 `sending`/`accepted` 的 `immediateSave` 增加 15s `scheduleSaveWatchdog` 兜底，超时自动派发 `SETTINGS_SAVE_UNKNOWN`，彻底消除 `saveBlocked` 永久锁死。
- 修复 G-031：对 `state.settingsSave.status === "pending"` 增加 15s `scheduleSaveWatchdog`，覆盖仅修改主配置（`handleSave(false)`、`footerWaiting === false`）场景。
- 修复 G-032：`SettingsSlideout.tsx` 在 `engineSaveRef`、`voicePrefsRef`、`externalSaveRef` 收到 `VOICE_SAVE_RECEIPT_MISMATCH` 时立即清空 pending ref 与 `set*Pending(false)`；删除 `companion/src/message-router/handlers/config.ts` 重复的 `normalized.llm.auxiliary_reasoning_effort` 赋值行。

| 前后对比 | 079 前 | 079 后 |
| --- | --- | --- |
| 即时保存（`ImmediateSave`） | 2 份重复提交且无超时，丢回执或失配永久卡死 `saveBlocked` | 统一 `submitImmediateConfigSave` + 15s watchdog 兜底解锁 |
| 仅改主配置保存（`handleSave(false)`） | `footerWaiting === false` 无超时，回执丢失保存按钮永久禁用 | 统一监听 `pendingSettingsSaveId`，15s 超时自动转 `SETTINGS_SAVE_UNKNOWN` |
| 语音/外部转写回执不匹配 | 只报错不清 pending，锁死保存 15s；`config.ts` 重复赋值 | 失配立即清 pending 并允许立即重试；`config.ts` 单次赋值 |

Deletion Test（已执行）：
- 删除两面板内联 `BEGIN_IMMEDIATE_SAVE` 与重复 `immediatePatchApplied` 后，既有真实组件测试（`settings-immediate-receipt-806`、`coding-panel-terminal-receipt-3a`）与 `settings-save-guard-079.test.ts` 全绿；故意删 watchdog、内联派发或重复赋值均被负例拦住。

### 078 聊天三入口闸门、`llm_override` 与 `context_refs` 收口（G-028～G-029）

状态：已完成并验证，独立提交于 `chore/architecture-governance-071`。

实现与迁移：

- 新增权威模块 `companion/src/message-router/chat-entry.ts`，统一导出 `gateChatThread`、`resolveEffectiveLlmConfig` 与 `resolveContextRefsSegment`。
- `message-router.ts` 的 `chat.create`、`file.upload`、`chat.regenerate` 三条入口及 `file.upload` Phase 2 内嵌图分析全部迁入单一实现，删除 4 处内联 `config_override` 合并与 3 处散落线程状态检查（净减 81 行）。
- 修复 G-028：`file.upload` 在声明运行槽与解析/视觉分析之前先执行 `gateChatThread`；`uploadError` 支持 `{ persistError?: boolean }`，当线程已暂停/回收/删除或解析已取消时不再向历史持久化 `❌` 助手消息。
- 修复 G-029：`file.upload` 与 `chat.regenerate` 补齐客户端 `llm_override` 优先级与 `@` 线程 `context_refs` 注入；`chat.regenerate` 将编辑用户消息的 `updateMessage` 落盘移至 `claimThreadRun` + `existing.abort()` + `drainThreadOnSupersede` 之后。

| 前后对比 | 078 前 | 078 后 |
| --- | --- | --- |
| `file.upload` 暂停/取消行为 | 解析/视觉跑完才检线程状态，且把 `❌` 落盘污染暂停/删除/已取消线程 | 入口即拦截且零落盘；解析中取消亦不写入 `❌` 消息 |
| `llm_override` 与 `context_refs` | 仅 `chat.create` 生效，`file.upload` 与 `chat.regenerate` 静默丢失 | 三入口共享 `resolveEffectiveLlmConfig` 与 `resolveContextRefsSegment` |
| `chat.regenerate` 编辑落盘顺序 | 先改盘 `updateMessage` 再 `abort + drain`，存在竞态 | 严格先 `abort + drain` 后 `updateMessage + deleteMessagesFrom` |

Deletion Test（已执行）：
- 删除三入口散落闸门与合并块后，76/76 聊天回归测试全绿；`chat-entry-parity-078.test.ts` 对恢复内联闸门或绕过 `resolveEffectiveLlmConfig` 两类故意违规负例全部拦住。

### 077 构建与质量门收敛、`conversation-font` 纳管、`markdown-export` 纯度解耦与路径去重（G-027）

状态：已完成并验证，独立提交于 `chore/architecture-governance-071`。

实现与迁移：

- `scripts/fast-gate.sh`、`scripts/tests/fast-gate-contract.mjs` 与 `fast-gate-contract.test.mjs` 补齐 `node companion/scripts/generate-meeting-mp4.mjs --check`（含删除负例）；`companion/package.json` `test` 脚本同步补齐全部三项生成物 `--check`（G-027）。
- `companion/scripts/generate-client-contracts.mjs` 纳管 `conversation-font.ts` 投影至 `chrome-extension/src/shared/conversation-font.ts`；`sidepanel/utils/conversation-font.ts` 删除重复逻辑，只保留浏览器 CSS 变量 helper。
- 拆分零 IO 纯模块 `companion/src/obsidian/template-apply.ts`（`vault-templates.ts` 透出复用），`threads/markdown-export.ts` 改导入该纯模块，彻底断开运行期 `fs`/`config` 依赖。
- 提取 `companion/src/capability/project-dir-paths.ts`（`pathsEqual`/`pathInside`），消除 `project-dir-migration.ts`、`project-directory-service.ts`、`project-directory-activity.ts`、`handlers/project-directory.ts` 中的 3+2 份重复函数。

| 前后对比 | 077 前 | 077 后 |
| --- | --- | --- |
| 生成物检查门禁 | `fast-gate` 漏 `meeting-mp4`，`companion test` 漏 `client-contracts` 与 `meeting-mp4` | 两入口均覆盖全部三项生成物 `--check` 且带删除负例 |
| `conversation-font` 与 `project-dir` 路径 | 跨包手拷 1 份；路径比较/包含共 5 份重复 | 纳入生成投影；统一 `capability/project-dir-paths.ts` |
| `markdown-export.ts` 纯度 | 声明纯函数却导入含 `fs`/`config` 的 `vault-templates.ts` | 导入零 IO 的 `obsidian/template-apply.ts` |

Deletion Test（已执行）：
- `fast-gate-contract.test.mjs` 42/42 通过（删除 `generate-meeting-mp4.mjs --check` 立即失败）；`norm-gates-purity-077.test.ts` 锁定 `markdown-export`/`template-apply` 无 `fs`/`config` 与 `project-dir` 零重复，故意违规全部拦住。

### 076 辅助文本 LLM 调用全收归 `llmExtract` 与错误分类统一（G-025～G-026）

状态：已完成并验证，独立提交于 `chore/architecture-governance-071`。

实现与迁移：

- `companion/src/llm/llm-extract.ts` 新增 `llmExtractWithMeta()`（保留 `usage`/`finish_reason`，`llmExtract` 委托于此）与权威 `classifyLlmExtractError()`（统一区分 `aborted`、502/503/504 `unavailable`、408/SDK/transport `timeout`、401/403 `auth` 与通用 `error`）。
- 迁完 4 处绕过 `llmExtract` 的辅助调用方：`adapter.ts` `generateThreadTitle` 迁至 `llmExtractWithMeta`（保留 `usage` 日志）；`skill-engine.ts` `llmRerank` 迁至 `llmExtract`（删除 `createProvider` 导入，支持父 `AbortSignal`）；`fleet-continuity.ts` `assessSettledFleet` 迁至 `llmExtract`；`fleet-assessment.ts` `assessFleetTask` 显式接入 `auxiliaryReasoningEffort`、`stripLoneSurrogates`、`timeoutMs` 与 `rejectRedirects`（G-025）。
- `meeting-minutes.ts` 删除内联错误分类改用 `classifyLlmExtractError`；`meeting-assist.ts` 接入同一分类器区分 `llm_timeout`/`llm_unavailable`/auth 与 `assist_failed`（G-026）。

| 前后对比 | 076 前 | 076 后 |
| --- | --- | --- |
| 辅助文本 LLM 调用 | 4 处直调 `provider.complete()` 漏接 `#968` 低思考档位、缺 `timeoutMs`/清洗/取消 | 全收归 `llmExtract`/`llmExtractWithMeta`（`assessFleetTask` 注入 provider 复用同档位策略） |
| 辅助 LLM 错误分类 | `meeting-minutes.ts` 内联 15 行；`meeting-assist.ts` 全部吞成 `assist_failed` | 共享 `classifyLlmExtractError()`，两处统一分类 |

Deletion Test（已执行）：
- 删除 `skill-engine.ts` 的 `createProvider` 导入与 `meeting-minutes.ts` 内联错误分类；`auxiliary-llm-extract-076.test.ts` 对 5 类回退负例全部拦住。

### 075 提取权威 `stopThreadWork` 统一线程停止清理矩阵（G-024）

状态：已完成并验证，独立提交于 `chore/architecture-governance-071`。

实现与迁移：

- 新增权威实现 `companion/src/threads/stop-thread-work.ts`，按严格不变量顺序（settle worker → sync abort+clearQueue → cancelFollowup + stopLoop → abandonBoard → reject L2/CDP + release tab leases → killPty + abortShell）提供全默认开启的清理矩阵。
- 迁完全部 5 条用户停止路径：`message-router.ts` 的 `chat.abort`、`fleet.stop_all`、`worker.pause`，`security/confirm-response.ts` 的 `stop_thread`，以及 `tool/companion-dispatch.ts` 的 `worker_cancel`；同时从 `ws/lifecycle.ts` 删除重复的 `abortShellRunsForThread`（保留 `flipAllComputerTaskAborts` 避环），总计删除 180+ 行走样清理代码，使确认台补齐 loop/PTY/followup、非 WS `chat.abort` 补齐 shell、`fleet.stop_all`/`worker_cancel` 补齐 PTY/shell、`worker.pause` 补齐 Board/L2/CDP/tab-lease/loop/PTY/shell（G-024）。
- 逐份核对既有测试契约：`chat.aborted(stopped:false)` 保持 `clearBusy:false`（#308，`chat-abort-ack.test.ts:38`）、`file.uploaded` 全局递增 `composerUploadClearSeq`（`stream-thread-gate.test.ts:120`）、`abortLlmLoopsForPanel` 不清 `nextRun`（#306，`user-stop-clears-nextrun.test.ts:12`）均为既有刻意契约，保持原语义不破坏。

| 前后对比 | 075 前 | 075 后 |
| --- | --- | --- |
| 用户停止线程清理 | 5 处手写清理块 + `lifecycle.ts` 重复 shell 中止，清理覆盖项各缺 2–7 项 | 唯一 `threads/stop-thread-work.ts`，5 条路径全部委托，0 依赖环 |

Deletion Test（已执行）：
- 删除 5 处旧内联清理块与 `lifecycle.ts` 重复 shell 中止后，0 static/deferred 依赖环；`stop-thread-work-075.test.ts` 对任意调用方取消委托或恢复 `lifecycle.ts` 重复中止均直接拦住。

### 074 会议连续采集宽限、释放协议、视频上传隔离与去重（G-019～G-021）

状态：已完成并验证，独立提交于 `chore/architecture-governance-071`。

实现与迁移：

- `chrome-extension/src/sidepanel/voice/meeting-runtime-channel.ts` 新增 `opts?.disconnectGraceMs` 并在重连时取消失联定时器；`meeting-panel-continuous.ts` 传入 `MEETING_DISCONNECT_FINALIZE_MS`（5s），修复瞬时断连 0ms 立即杀采集的回归（G-019）。
- `companion/src/summoner/meeting-workflow.ts` 的 `releaseServerRecording(s, epoch)` 在调用 `/api/meeting/end` 前先发 `/api/stt/abort { v:1, queue_contract:1, sessionId, capture_epoch }`，避免撞 `resource_conflict` 锁槽 30s（G-020）。
- `companion/src/summoner/meeting-video-upload.ts` 将单槽 `this.video` 改为按 `${meetingId}:${captureId}` 隔离的 `Map`（仅同会议新开才收尾旧录制，跨会议/跨窗互不踩踏），并在 `acceptMeetingVideo` 失败响应中同时提供 `message` 与 `error`（G-021）。
- 将 `resolveMeetingId` 收归 `companion/src/meeting/meeting-paths.ts` 单一实现（`meeting-handlers.ts` 重导出，删除 `meeting-knowledge-export.ts` 中的重复 `resolveExportMeetingId`）；删除 `MeetingVisualReview.tsx` 中零调用的死代码 `MinutesWithFrameLinks`。

| 前后对比 | 074 前 | 074 后 |
| --- | --- | --- |
| 工作台连续采集断连 | `meeting-runtime-channel.ts` 0ms 立即杀采集，绕过 5s 宽限 | 绑定 `MEETING_DISCONNECT_FINALIZE_MS`，宽限内重连不中断 |
| Mini 释放服务端录制 | 直接调 `/api/meeting/end` 必撞 `resource_conflict` | 先 `/api/stt/abort(queue_contract:1)` 再 `/api/meeting/end` |
| 视频上传与会议 ID 解析 | 单槽 `this.video` 跨窗互踩、错误缺 `message`、`resolveMeetingId` 2 份、含死导出 | 按会议隔离、补齐 `message`、`meeting-paths.ts` 单一 `resolveMeetingId`、删死代码 |

Deletion Test（已执行）：
- 删除 `resolveExportMeetingId` 与 `MinutesWithFrameLinks` 后编译与测试全绿；`meeting-capture-video-074.test.ts` 对 4 类故意违规负例全部拦住。

### 073 会议纪要核验一致性、超时恢复与状态机修复（G-014～G-018）

状态：已完成并验证，独立提交于 `chore/architecture-governance-071`。

实现与迁移：

- `chrome-extension/src/sidepanel/components/MeetingPanel.tsx`：`MEETING_MINUTES_WATCHDOG_MS` 超时回调清空 `minutesRequestRef.current = null` 并在连接存活时补发 `meeting.get` 核对已保存纪要，消除超时后重试永久静默失效（G-014）。
- `companion/src/meeting/meeting-store.ts`：`reconcileStaleRecordings` 在重启时同时恢复卡死的 `recording` 与 `generating` 会议至 `ready`（G-015）。
- `companion/src/meeting/meeting-minutes.ts` & `minutes-evidence.ts`：纯转写也纳入 `context_window` 预检（不再仅限参考笔记/画面）；`matchingExcerptInSources` 统一 4 条核验路径的引号剥离与经验证 `corrected_transcript` 核对；`groundDefaultVisualMinutes` 容忍 JSON 模式模型在 `tldr`/`risks` 返回 `frameNumber: null, frameQuote: null`，且不放松 8 字符反编造或双依据安全边界（G-016、G-017）。
- `companion/src/meeting/meeting-handlers.ts`：`meetingExtractConfig` 透传 `max_tokens`；新增 `mergeEditedTranscriptLines` 保留未改行的说话人/时间戳/segment_id 元数据；生成失败且存在旧纪要时保持 `ready` 而非覆写 `error`（G-018）。

| 前后对比 | 073 前 | 073 后 |
| --- | --- | --- |
| SidePanel 超时重试 | watchdog 漏清 `minutesRequestRef` 致 `confirmMinutes` 永久空转且不核对 | 清 ref 并补发 `meeting.get` 核对已落盘纪要 |
| 重启与上下文预检 | `generating` 卡死永不恢复；纯转写跳过 `context_window` 预检 | 重启同时恢复 `recording`/`generating`；全路径统一 `context_window` 预检 |
| 纪要核验与转写编辑 | 视觉 JSON 拒 `frameNumber:null`、参考校对拿未校对 `raw` 核验、编辑丢元数据 | 统一 `matchingExcerptInSources`、容忍可选 `null` 字段、按行保留未改元数据 |

Deletion Test（已执行）：
- 保留 8 字符反编造与双依据等既有安全门；`meeting-minutes-grounding-073.test.ts` 对删 watchdog 清 ref、退回仅限参考笔记的上下文检查、删 `generating` 重启恢复三类故意违规负例全部拦住。

### 072 工作台会议留帧存储恢复与 `desktop-capture-guard.ts` 去重（G-013）

状态：已完成并验证，独立提交于 `chore/architecture-governance-071`。

实现与迁移：

- 删除完全拷贝的 `chrome-extension/src/background/desktop-capture-guard.ts`（消除 6 个完全重复函数，总模块数 961 → 960），迁移 `background/task-tabs.ts`、`background/browser-bridge.ts` 及 `tests/task-tabs-848.test.ts` 统一引用权威文件 `chrome-extension/src/sidepanel/voice/desktop-capture-guard.ts`。
- 修复 `#977` 回归（G-013）：`ScreenRecording` 新增 `storage?: "indexeddb" | "directory"`，`meetingDirectoryStore.save/remove` 在写入 Companion 目录视频的同时同步维护轻量 `storage: "directory"` owner 行，使 `saveMeetingFrame`/`listMeetingFrames`/`readMeetingFrame`/`removeMeetingRecordings` 全链路恢复可用；`recordingStore.list()` 过滤 `storage === "directory"` 防止空行污染旧 IndexedDB 录屏列表；`MeetingVisualReview.tsx` 的 `RECORDING_REMOVALS` 监听同时覆盖目录留帧。
- 重新生成 `companion/src/summoner/meeting-continuous-generated.ts` 并通过 `generate-meeting-capture.mjs --check`。

| 前后对比 | 072 前 | 072 后 |
| --- | --- | --- |
| 桌面共享守卫 | `background/` 与 `sidepanel/voice/` 2 份整文件手拷（6 函数重复） | 唯一权威 `sidepanel/voice/desktop-capture-guard.ts`，background 直接复用 |
| 工作台桌面留帧 | `#977` 后 IndexedDB 无 owner 行，第 1 帧返回 `closed` 致 100% `unavailable` | `meetingDirectoryStore` 维护 `storage: "directory"` owner 行，留帧/读帧/删帧全通且不污染旧录屏列表 |

Deletion Test（已执行）：
- 删除 `background/desktop-capture-guard.ts` 后 `architecture-dependencies.mjs` 确认 0 环；`meeting-directory-store.test.ts` 实跑未 mock 的 `saveMeetingFrame`/`listMeetingFrames`/`readMeetingFrame`/`removeMeetingRecordings` 闭环，并对重建重复文件或导入旧路径两类负例全部拦住。

### 071 统一 `composer.lease` 占用生命周期与输入恢复（G-007～G-012）

状态：已完成并验证，独立提交于 `chore/architecture-governance-071`。

实现与迁移：

- `companion/src/ws/composer-lease.ts` 成为唯一 CAS 重试实现：`releaseOverlayLeaseCas` 新增 `alwaysRelease` 选项，`summoner-web.ts` 的 `/api/lease` 与 `/api/lease/release` 删除原有单次 `get + claim/release` 重复实现，全部委托给 `claimOverlayLeaseCas` / `releaseOverlayLeaseCas`（修 G-010）。
- `summoner-web.ts` 将 `sseClients` 改为 `Map<ServerResponse, "chat" | "meeting">`，前端按 `opensInMeeting` 分别连接 `/api/events?role=meeting` 与 `/api/events?role=chat`：`summonerWebIsShowing()` 只看 `chat` 角色、`hideSummonerWebShell()` 只向 `chat` 发 `shell.close`（不误杀会议窗）、最后一条 `chat` SSE 断开时即使会议窗存活也释放 overlay 租约（修 G-009）。
- `summoner-web.ts` 在 `showMeetingDesk(true)` 主动调用 `releaseLeaseAsync()` 释租并在 `meetingBack` 返回已初始化对话时重新声明（修 G-007）；`/api/operate` 成功打开侧栏后立即调用 `composer.lease.release_overlay`（修 G-008）；前端 `es.onmessage` 消费 `composer.lease` 广播。
- 扩展侧 `agentStore.tsx` 在 `APPLY_COMPOSER_LEASE` 内校验 `threadId === activeThreadId`、在 `SET_CONNECTION("disconnected")` 清除 `overlayStandby`/`computerTask`/`pendingSecurityConfirmations`/`processingStatus`/`pendingThreadFork`；`background/computer-task-mirror.ts` 新增 `clearMirrorOnDisconnect()` 并在 `onConnectionLost` 调用（修 G-011）。
- 扩展 `background/index.ts` 转发 `composer.lease.release_overlay` 与 `composer.lease.get`，`useWebSocket.ts` 建连/切线程时主动同步当前租约，`App.tsx` 在 `overlayStandby` 态展示 token 规范的「在此继续输入」一键收回按钮（修 G-012）。

| 前后对比 | 071 前 | 071 后 |
| --- | --- | --- |
| `/api/lease*` 实现 | `summoner-web.ts` 手写单次 `get+claim/release`（2 份） | 统一委托 `ws/composer-lease.ts` 3 次 CAS 重试 |
| 快聊/会议 SSE 与切态 | 共享 Set；切会议/开侧栏不释租；关快聊被会议阻塞、关壳误杀会议 | 按 `chat`/`meeting` 角色隔离；切会议、开侧栏、关快聊均自动释租且不误杀会议 |
| 侧栏断连与错线程租约 | 断连残锁、reducer 忽略 `threadId`、无收回入口 | 断连全清、reducer 严格按 `threadId` 过滤、建连同步 + 一键「在此继续输入」 |

Deletion Test（已执行）：
- 删除 `summoner-web.ts` 内联单次租约代码后由 `validateSummonerLeaseArchitecture` 锁定；4 个故意违规负例（回填内联 `dispatchAllowed("composer.lease.claim"`、删 `showMeetingDesk` 释租、删 `/api/operate` 释租、撤回 SSE 角色分离）全部被机器门拒绝。

### 070 共享发布 fast-gate

状态：共享快速质量门已实现并完成本地验证；未提交、未发布。完整发布资产图、六平台原生验收和上传闭包不属于本切片。

实现与迁移：

- `scripts/fast-gate.sh` 是唯一组合入口，无新 npm 依赖。它先运行真实 YAML/脚本契约，再复用 `check-architecture-ci.sh` 执行版本 lockstep、架构依赖测试与环检查，随后检查客户端和会议生成物、扩展 UI hygiene，最后执行 Companion 生产依赖 high+ audit 与扩展生产依赖 audit。版本脚本和架构脚本仍是各自权威实现，fast-gate 不复制其文件清单或算法，也不运行两端全量 `npm test` 或生产 build。
- 主 CI `build`、Release `preflight`、Build installers 新增独立 `preflight`、同 workflow 的独立 Chrome ZIP `chrome-extension` job 均执行同一 `bash scripts/fast-gate.sh`。Build installers 的六平台 `desktop` matrix 只声明 `needs: preflight`，不在每个平台重复快速门。独立 Chrome ZIP 在 fast-gate 后显式执行完整扩展 `npm test`、生产 `npm run build`，再按原顺序打包和上传；Companion 安装使用 `ONNXRUNTIME_NODE_INSTALL=skip`。
- 主 CI 和 Release 中已迁入共享入口的独立架构、UI hygiene、生产 audit 步骤被删除，不保留第二份执行清单。主 CI 的扩展全树 informational audit 保留，因为它与生产依赖 gating audit 的范围和失败语义不同。Release 的测试、构建、打包、`release needs: package` 和资产上传步骤未改。
- `Makefile package-chrome-extension` 同时依赖两个安装 stamp，依次运行共享 fast-gate、完整扩展测试、生产 build 和既有 ZIP 打包脚本。快速门因此不会把全量测试暗中重复到主 CI、Release 或 matrix 中，独立扩展包装仍明确拥有完整测试与构建职责。
- `scripts/tests/fast-gate-contract.test.mjs` 通过 Companion 已有的 `js-yaml` 真实解析三个 workflow YAML，验证四个 job 入口、安装顺序、matrix 依赖、共享脚本命令及 Makefile 契约。`windows-ci-feedback-750-contract.mjs` 只投影本批已审查的步骤合并，继续守恒其他历史 CI 门；`release-cpu-install-826.test.ts` 改锁共享 Release 入口，保留原有 CPU 安装负例。

| 前后对比 | 070 前 | 070 后 |
| --- | --- | --- |
| 快速质量门 | 主 CI 分散执行；Release 缺架构与扩展 audit；安装器 matrix 无统一前置门 | 四个 job 调用同一脚本；架构、生成物、UI 与两端生产 audit 命令只有一份组合清单 |
| 六平台安装器 | 每个平台各自安装和构建，没有独立共享 preflight | `desktop needs: preflight`，共享门只跑一次，平台依赖安装与原生打包仍归 matrix |
| 独立 Chrome ZIP | 安装扩展依赖后直接生产 build | 两端锁定安装 + fast-gate + 完整扩展测试 + 生产 build，随后才走原打包/上传 |
| 本地扩展包装 | 只依赖扩展 stamp 和 build | 依赖 Companion/扩展 stamp，并显式执行与独立 ZIP 相同的质量职责 |

Deletion Test（已执行）：

1. 若删除整个共享入口，版本/生成物/架构/UI/audit 的调用清单会重新扩散到主 CI、Release、安装器 preflight、独立 ZIP 和 Makefile，且 matrix 容易逐平台重复；因此保留一个薄组合脚本，而不新增产品运行层。若删除 fast-gate 中的全量测试隔离约束，主 CI 和 Release 会重复两端完整套件；脚本契约明确禁止 `npm test`/`npm run build` 进入 fast-gate。
2. 契约测试共 41 项：1 个真实文件正例和 40 个已实际执行的负例。负例逐项删除 fast-gate/架构脚本的 12 条必需命令，删除四个 job 的共享入口、Companion ORT 控制及两端锁定安装，删除 matrix `needs: preflight`、独立扩展 test/build/package、Makefile 两个 stamp 和四条目标命令；另验证 matrix 重复 fast-gate、恢复旧独立门都会被拒绝。工作流负例先由 `js-yaml` 解析真实 YAML，在内存删除后重新 dump，再调用同一 validator，不能用文本没匹配到制造假失败。
3. 初次两个 Makefile stamp 负例误删了变量定义而非目标依赖，测试正确暴露“负例未实际删除目标”的问题；修正为目标行真实删除后才计入上述 40 个负例。中断续跑又发现：四个 job 的 Companion/扩展安装负例遇到合并的多行 install step 时，会各自删除同一个完整 step。现改为真实解析 YAML 后逐行只删除目标 `npm ci`，断言恰好删除一行，再重新序列化并交给同一 validator，保证两个负例独立有效。完整 Companion 测试此前还发现 #826 旧断言要求 Release 独立 audit，已改为锁共享入口；没有通过保留重复 audit 来迁就旧测试。

中断续跑复核（Node 22.23.4）：

- `node --test scripts/tests/fast-gate-contract.test.mjs`：41/41 通过（1 个真实文件正例、40 个负例）。`node --test scripts/tests/windows-ci-feedback-750.test.mjs`：115/115 通过。
- `node --test scripts/tests/nsis-ci-setup.test.mjs scripts/tests/windows-ci-feedback-750.test.mjs scripts/tests/node-security-runtime-759.test.mjs scripts/tests/native-ci-stages-760.test.mjs`：合计 185/185 通过；`node --import tsx --test tests/release-cpu-install-826.test.ts` 在 `companion/` 下 3/3 通过，其中真实 CPU binding 用例未跳过。
- `bash scripts/fast-gate.sh`：实际通过；版本锚为 1.13.3，930 modules、0 static import cycles、0 cyclic groups；客户端/会议生成物一致，UI hygiene 通过。Companion 生产 audit 报告既有 8 个 moderate，high+ 门通过；扩展生产依赖为 0 vulnerabilities。
- 两端 `npx tsc --noEmit` 均通过；`npm --prefix companion run build` 与 `npm --prefix chrome-extension run build` 均通过。扩展构建仅提示既有 `caniuse-lite` 数据已六个月未更新，没有构建失败。
- `make -n package-chrome-extension` 确认顺序为两个安装 stamp、fast-gate、完整扩展测试、生产 build、既有 ZIP 包装；未为检查 Make 而实际重复全量测试或打包上传。解析 HEAD 与当前 YAML 后逐步比较，Release 的 3 个 upload/release 定义和 Build installers 的 2 个 upload 定义完全一致，`release needs: package` 未改；`git diff --check` 通过。
- 按“不重复全量测试”边界，本续跑没有再次执行两端完整 `npm test`。中断前已有记录保留如下，不重复计作本续跑的新结果：Companion 标准隔离 runner 在 Node 22.23.4 Bookworm 非 root 临时副本中合计 9988 tests、9779 pass、209 skip、0 fail；Chrome 扩展完整测试 2109/2109 通过。临时容器、依赖卷及 APFS 克隆均已清理。
- macOS 直接全套测试不是本批通过证据：本机只有 Command Line Tools，`desktop-workspace-ui-705` 需要完整 Xcode，且宿主机 MCP/native 路径用例有环境失败。中断前完整套件结果来自上述独立 Linux 副本；没有把它表述为 macOS/Windows 原生验收。
- 本续跑临时根 `node_modules`、两个依赖符号链接及 `companion/dist`、`chrome-extension/build`、`.plasmo` 均已清理；主 worktree 的依赖目录和旧 070 worktree 均保留。`companion/picker-failure-evidence/evidence-status.json` 的意外换行变化已还原，与 HEAD 无差异。

未完成边界：完整 19 项发布资产图与自动上传闭包仍未实现；未改变 Release 发布时机。UI hygiene 仍是既有四文件 PR-1 scope，G-006 不在本批顺带扩大。六平台安装器、macOS/Xcode 与 Windows 原生验收留给对应 hosted runners；本批没有产品代码改动、新依赖、提交或发布。额外非发布依赖观察：临时根工具链安装的 audit 显示既有根 lock 的 `js-yaml@4.2.0` 有 high advisory；真实 contract 从 Companion 锁定的 `js-yaml@4.3.2` 加载，根工具链不属于本批两个发布端 production audit 范围，因此未顺带扩大依赖升级。

### 069 版本 SoT 单一入口

状态：版本 SoT 切片已完成，独立非作者审查在两轮负例后 APPROVE；当前版本保持 1.13.3。完整发布资产 fast-gate 不属于本切片。

实现与迁移：

- `companion/package.json` 是唯一版本值 SoT。`scripts/version-manifest.json` 只登记本批已核对的 18 个版本消费文件、27 个当前锚的位置，不登记版本值；`scripts/version-lockstep.mjs` 以 Node 内置模块提供 `--set <x.y.z>`（也接受位置参数）和 `--check`，没有新依赖。“全部当前锚”以该 manifest 为边界，不声称穷举全仓历史版本字符串或未登记文本。
- 两个 package、两个 lock、CLI fallback、ACP clientInfo、MCP serverInfo、NSIS fallback、随包 `companion/README.txt` 的标题与 Setup/Windows ZIP 文件名，以及 AGENTS/CLAUDE/PRODUCT/README/CHANGELOG/docs 当前锚都由同一实现渲染。`package.sh` 和 `build-windows-exe.ps1` 均实际复制这份 README。JSON 按属性路径定位字符串 token，只改版本值；不重序列化，保留缩进、CRLF/LF 和其他依赖版本。
- 目标版本没有段时只在 `CHANGELOG.md` 和 `docs/release-status.md` 插入空发布准备段；已有所有版本段逐字保留，包括回设到已有正式版本时的 `## 1.8.0` 旧格式标题。发布说明和正式发布状态仍由发布流程维护。
- `check-architecture-ci.sh`、`release-guard.sh`、`package.sh`、`build-windows-exe.ps1` 和包装门均调用共享入口。删除 `package.sh` 的扩展号比较、包装门的 NSIS/扩展独立比较、PS1 的第二套比较以及 CLI 测试的 fallback 旧等值断言；原 `version-lockstep.test.ts` 成为共享入口的薄兼容与行为测试，没有第二份锚清单。CLI 运行时解析与 `--version` 行为测试保留，PS1 既有的本地 `CMSPARK_ALLOW_VERSION_DRIFT=1` 豁免保留。
- `docs/architecture-inventory.md` 新增权威实现入口表；AGENTS.md、CLAUDE.md 只链接 inventory、ADR-030、任务池和 progress。`docs/GOAL.md` 与 CHANGELOG 导言也改为 Companion 单 SoT。

| 前后对比 | 069 前 | 069 后 |
| --- | --- | --- |
| 版本更新 | 按最近一次版本提交手工修改 17 个文件 | companion/package.json 提供值，共享 manifest 提供位置，一个命令同步或检查 |
| 漂移检查 | Companion 测试、包装门、package.sh、PS1 各自覆盖不同子集 | 四个真实调用方执行同一 27 锚检查；旧测试只保留运行时行为与共享入口兼容/负例 |
| 历史与格式 | 全仓替换或 JSON 重写存在误改风险 | 新版本段插入且旧段逐字保留；JSON 仅替换目标 token |

Deletion Test（已执行）：

1. 删除上述重复旧检查而非在其旁边再叠一套检查；随后真实临时副本破坏 MCP 单锚，checker 仍非零并指出文件，release-guard 动态组也在 `CMSPARK_ALLOW_DIRTY=1` 隔离 dirty 原因后拒绝该漂移。删除重复实现没有损失机器门。
2. 在临时副本实际删除 `version-manifest.json`，`--check` 非零并指出 manifest，不能空转假绿。若改为删除 manifest 抽象而在脚本和测试各写一份文件列表，真实副本测试与 release-guard fixture 会重新产生两份清单，因此保留共享 manifest。
3. 若删除整个共享入口，18 个已登记文件又需手工同步，各真实调用方也只能恢复各自比较；复杂性会扩散回调用方，所以入口保留。没有新增产品运行层或改变产品行为。

负例与格式证据：

```text
[version-lockstep] FAIL companion/README.txt: current anchor differs from companion/package.json version 9.9.9
exit=1
[version-lockstep] FAIL companion/src/outbound-mcp/stdio-server.ts: current anchor differs from companion/package.json version 9.9.9
exit=1
```

同一真实临时副本先执行 `--set 9.9.9` 再通过 `--check`；所有 manifest JSON 路径均为 9.9.9，非历史文本没有旧当前号。随包 README 的标题、Setup 文件名、Windows ZIP 文件名分别单独改回 9.9.8，三次 `--check` 均非零并指出 `companion/README.txt`，然后恢复真实同步文本再执行 MCP 单锚负例。测试把四个 JSON 改成双倍缩进和 CRLF 后同步，将新版本 token 还原后与原 fixture 逐字节相等；CHANGELOG 与 release-status 的每个旧版本段（显式包含 1.13.2）逐字相等。另一真实副本回设 `--set 1.8.0`，从裸标题 `## 1.8.0` 到文件末尾的 Buffer 与回设前逐字节相等，没有生成 `## 1.8.0 正式发布`，随后 `--check` 通过。另有预写正式发布段用例，证明四个源码状态投影及 CLAUDE 活切点不会把正式发布写成开发版本。

验证记录：

- `node scripts/version-lockstep.mjs --check`：通过，当前仍为 1.13.3。
- Companion 标准隔离 runner：`version-lockstep`、`cli-version`、`acp-initialize-version` 合计 24/24 通过；其中共享同步/负例/Deletion Test 4 项、CLI 2 项、ACP 18 项。新增用例覆盖随包 README 三锚独立负例和回设 1.8.0 的旧段 Buffer 字节保持。
- `bash scripts/check-architecture-ci.sh`：通过；930 modules，0 static import cycles，0 cyclic groups（含 require/import）。
- `bash scripts/tests/test-package-gates.sh`：macOS 为 176 通过、1 环境失败（缺 `dpkg-deb`）。随后在 OrbStack 的 Node 22.23.4 Bookworm 容器中实跑为 173 通过、1 环境失败；`dpkg-deb` 已可用，但容器没有交互式 user systemd，DEB 安装脚本的 `systemctl --user ...` 序列实际为空，因此不能把该容器结果冒充完整 Linux 桌面包验收。新增 release-guard 单锚漂移用例通过；完整包装门仍由 Ubuntu CI 裁决。
- `npm --prefix companion run build`、`npm --prefix chrome-extension run build`：均通过；两端另跑 `tsc --noEmit` 均通过。依赖用 APFS copy-on-write 克隆自根 worktree，构建输出和依赖写入均发生在本隔离 worktree；本轮克隆依赖、`.test-dist`、`dist`、`build` 与 `.plasmo` 已在验证后清理。
- `CMSPARK_ALLOW_DIRTY=1 CMSPARK_ALLOW_UNTAGGED=1 bash scripts/release-guard.sh`：共享版本检查、HEAD v1.13.3 tag 和空 Unreleased 均通过；这只是本地脏树显式豁免验证，不是发布。
- 首次 PR CI 发现 `node-security-runtime-759` 的真实消费者仍锁定 11 次 SEA Node 调用；共享版本检查新增一次合法调用后为 12。已更新完整调用清单并断言 version-lockstep 恰好一次，13/13 通过；删除该调用会因清单不完整而失败。这个遗漏不计作产品 bug，也不以跳过该 CI 套件处理。
- 第二次 Windows 完整普查的公开 accounting 精确指向 `version-lockstep.test.js:182`：旧版回设测试用 LF 查找裸历史标题，而 Windows 检出是 CRLF。测试已改为读取 fixture 实际 EOL，验证目标仍是历史字节保持而非宿主换行；版本相关 24/24 再次通过。

## 发现的 bug

| 编号 | 影响 | 复现 | 修复批次 |
| --- | --- | --- | --- |
| G-001 | 完整 Release 需要手工补传，可能先公开不完整资产 | Release 仅上传 6 项；19 项需另一 workflow 与手工上传 | 待处理 |
| G-002 | 语音保存可能把同 ID 旧快照当成功，清掉未生效草稿 | 保存目标引擎后注入同 ID、旧字段值的 state | 已修复 #962 |
| G-003 | Side Panel 分支回执可抢走用户后来选择的线程 | A 发起 fork，切到 B，再投递 A 的 `thread.forked` | 已修复 #962 |
| G-004 | 外部 ASR 重复/乱序音频块会被静默写入 | `chunk({seq,pcm})` 不读取 seq；`end` 不核 totalSeq | 已修复 #963 |
| G-005 | 桌面授权可能因 headers 仅顺序不同而错误失效 | 比较 `modelRecipient` 与 desktop `routeIdentity` 序列化 | 已修复 #963 |
| G-006 | UI 规范检查在真实违规文件上仍为绿 | BoardPanel 裸色/9px，但 SCOPE 不含该文件 | 已修复 #964 |
| G-007 | 快速对话切到会议窗口后持续占用侧栏输入框 | 打开快聊占租后点「会议」或收到 `shell.meeting`，`showMeetingDesk(true)` 不释租 | 已修复（071） |
| G-008 | 从快聊点「打开侧栏」后侧栏输入框被占用锁死 | 快聊调用 `/api/operate` 开侧栏前不释租，用户落入只读侧栏 | 已修复（071） |
| G-009 | 共享 `sseClients` 致关闭快聊不清租且关壳误杀会议窗 | 同开 `MiniMeetingWindow` 与 `MiniQuickChatWindow` 时关快聊 `sseClients.size===1` 不触发清租，`hideSummonerWebShell` 广播 `shell.close` 误关会议 | 已修复（071） |
| G-010 | `/api/lease` 与 `/api/lease/release` 缺 CAS 重试，并发易失败 | 服务端路由手写单次 `get+claim/release`，未复用 `claimOverlayLeaseCas`/`releaseOverlayLeaseCas` | 已修复（071） |
| G-011 | 侧栏断连残留 `overlayStandby`/L2 锁且 `APPLY_COMPOSER_LEASE` 不核 `threadId` | `SET_CONNECTION("disconnected")` 未清 `overlayStandby`/`computerTask`/`pendingSecurityConfirmations`；切换线程同批到达的 lease 可错写新线程 | 已修复（071） |
| G-012 | 侧栏无「收回输入权」入口与建连租约同步 | 漏收广播或切到被占线程后 textarea 禁用无恢复路径 | 已修复（071） |
| G-013 | `#977` 后工作台桌面会议留帧 100% 失败 | `meeting-panel-continuous.ts` 改用 `meetingDirectoryStore` 不写 IndexedDB `rows`，`saveMeetingFrame` 查不到行在第 1 帧返回 `closed` 致 `unavailable` | 已修复（072） |
| G-014 | SidePanel 纪要 watchdog 超时后 `confirmMinutes` 永久失效且不核对已存纪要 | 190s watchdog 清了 `pendingGenerate`/`busy` 却未清 `minutesRequestRef.current` | 已修复（073） |
| G-015 | Companion 重启后卡死的 `generating` 会议永不恢复 | `reconcileStaleRecordings` 只恢复 `recording`，忽略 `generating` | 已修复（073） |
| G-016 | 参考笔记纪要拿未校对 `raw` 核验且纯转写漏上下文长度检查 | `meeting-minutes.ts` 对校对后纪要仍传 `raw` 核验；纯转写跳过 token 预检直撞模型报错 | 已修复（073） |
| G-017 | 视觉纪要 JSON `frameNumber:null` 误判失败、短中文引文 `<8` 字硬截断跨路径不一致 | LLM 返回可选字段 `null` 被 `in row` 拒绝；`groundDefaultVisualMinutes` 漏用 `matchingExcerpt` 引号剥离 | 已修复（073） |
| G-018 | 生成纪要覆盖转写正文时丢弃说话人与时间戳元数据 | `meeting-handlers.ts` 写裸 `{text, source:"user_edit"}` 未保留结构且 `meetingExtractConfig` 漏传 `max_tokens` | 已修复（073） |
| G-019 | 工作台连续采集遇瞬时断连 0ms 立即死亡，绕过 5s 宽限 | `meeting-runtime-channel.ts` 在首个非 connected 帧直接 `closed=true; onLost()` | 已修复（074） |
| G-020 | Summoner `releaseServerRecording` 必撞 `resource_conflict` 锁 STT 槽 30s | 未先发 `voice.stt.abort(queue_contract:1)` 直接调 `/api/meeting/end` | 已修复（074） |
| G-021 | `acceptMeetingVideo` 错误字段失配且全局单槽视频上传跨窗互踩 | 返回 `{error}` 而前端读 `msg.message`；单槽 `this.video` 会截断另一窗口录制 | 已修复（074） |
| G-022 | `chat.aborted(stopped:false)` 致侧栏 `threadBusy` 永久卡死 | 经核实为 #308 刻意契约（`chat-abort-ack.test.ts:38`，防启动竞态隐藏停止键），维持原语义 | 已核实保留（075） |
| G-023 | 后台线程 `file.uploaded` 无条件清空当前活跃线程附件芯片 | 经核实为刻意契约（`stream-thread-gate.test.ts:120`，切窗后仍清已提交的全局附件芯片），维持原语义 | 已核实保留（075） |
| G-024 | 7 条停止线程路径清理矩阵严重走样 | 确认台漏停 loop/PTY、`worker.pause` 漏清 tab lease/Board、非 WS `chat.abort` 漏 shell、`fleet.stop_all`/`worker_cancel` 漏 PTY/shell（`ws.close` 不清队列经核实为 #306 刻意契约） | 已修复（075） |
| G-025 | 4 个辅助 LLM 调用漏接 `#968` 低思考档位且技能精排不可取消 | 标题/技能精排/Fleet 评估直调 `provider.complete()` 继承主模型 `high` 在 8–15s 超时 | 已修复（076） |
| G-026 | `meeting-assist.ts` 吞掉模型 401/408/502/503/504 归类 | 统一回落 `assist_failed`，丢失超时与不可用诊断 | 已修复（076） |
| G-027 | `fast-gate.sh` 与 `companion test` 漏检 `generate-meeting-mp4.mjs --check` | 修改 MP4 导出器后生成物漂移仍能绿过 `fast-gate` | 已修复（077） |
| G-028 | `file.upload` 在检查线程状态前解析/调视觉，暂停或取消还落盘 `❌` 助手消息 | `thrGate` 位于解析/视觉之后，取消也调用持久化 `uploadError` | 已修复（078） |
| G-029 | `file.upload` / `chat.regenerate` 丢弃 `llm_override` 与 `context_refs`，且 `regenerate` 先改盘后停旧运行 | 仅 `chat.create` 读取并装配；`regenerate` 未先 `abort + drain` | 已修复（078 + 审查 #2） |
| G-030 | `ImmediateSave` 无超时，丢包或快照不匹配永久锁死所有设置保存 | `status: "sending"/"accepted"` 无定时器回收，阻塞 `saveBlocked` 至断连 | 已修复（079） |
| G-031 | 主 `handleSave(false)` 仅改主配置时无超时 | 15s 定时器只在 `footerWaiting` 为真时启用 | 已修复（079） |
| G-032 | `handlers/config.ts` 重复赋值 `auxiliary_reasoning_effort`；语音回执不匹配行为核验 | `config.ts` 存在冗余重复赋值（已修）；同 ID 陈旧语音回执保留 pending 等待后续匹配回执经全量测试核实为 `#962` 锁定契约（由 15s watchdog 兜底） | 已修复 + 核实保留（079 + 审查 #3） |
| G-033 | 原生确认 `resources.ts` 投递失败干等 45s，`mcp-save.ts` 忽略 `send()` 返回值且 4 份未 canonicalize JSON | 5 份确认票据处理走样，未在 `send()===false` 时 abort | 已修复（080 + 审查 #3） |
| G-034 | ACP 非原生会话启动取消遗漏终态历史或留幽灵 `running` | 14 处散落 `state = "closed"`，3 处启动取消路径漏调 `emitTerminal`/`noteHistory` 或漏设 `closed` | 已修复（081） |
| G-035 | `BOARD_HOST_INVALID` 声明 `recoverable:false` 却注册为 `recoverable`，MCP 两处拒绝处理重复 | `board/service.ts` 3 处与 `ERROR_CODE_LEVELS` 冲突；7 复合码属 `#563` 锁定契约已转待确认 | 已修复（082） |
| G-036 | `WindowsMini` 缺串行队列；Mini 纪要渲染未掩码 `〔...〕` 致引文断链且原始 HTML 替换有属性注入风险 | 并发热键/切换竞态；改为随机前缀 + DOM `Text` 节点 `TreeWalker` 还原 + `esc()` 转义引号；统一 3 份占用文案 | 已修复（084 + 审查 #3） |
| G-037 | `#986` 工作台会议助手通道缺 5s 断连宽限且受 `[companionConnected]` 卸载销毁 | 瞬断 0ms 即杀实时整理与清空会中草稿 DOM | 已修复（084 + 审查 #3） |
| G-038 | `#986` `meeting-live.ts` 在 `context_window` 缺省时跳过预算预检且硬编码 `"low"` 推理档位 | 未配置 `context_window` 时不兜底 100k；未走 `auxiliaryReasoningEffort()` | 已修复（084） |
| G-039 | `hideSummonerWebShell()` 在会议窗存活时仍无条件杀共享 overlay Chrome 进程 | 仅对 `chat` 发 `shell.close`，却随后无条件执行 `killOverlayShellPid()` / `closeOverlayChrome()` | 已修复（审查 #3 / Agent A 发现） |

## 待确认

无悬而未决的待确认项（上述全部 6 类决策已于第 086 批按最佳实践与用户体验完成确认、实现与文档归档）。仅保留既定发布后流程项：发起 PR/CI/合并发布，并在发布后清理特性分支。

## 最终交付核对

- [x] 前 15 项完成，或满足停止条件（071–085 全部完成，含 `#986` 合并同步与加固）
- [x] 前后对比表
- [x] 发现的 bug 清单及影响/复现/修复（G-007～G-039）
- [x] “做什么用哪个”权威实现表（`docs/architecture-inventory.md`）
- [x] AGENTS.md / CLAUDE.md 指向权威表
- [x] 三个近期需求的新会话方案实测（Agent A/B/C 均 100% 命中，并顺带修复 Agent A 发现的 G-039）
- [x] 每批独立提交、3 轮独立审查与本地全量门禁/构建验证（待人工决策发起 PR/CI/合并发布）
- [ ] 发布后删除 worktree 和特性分支（待合并发布后执行）

## #988 交互、记忆与多 Worker 优化验收

本批基线为 v1.15.1 的 `db93e8bd`。实现和发布证据分开记录。工作由[独立规划](../superpowers/specs/2026-12-05-optimization-roadmap.md)、[设计工单 #988](https://github.com/nehcuh/cmspark/issues/988) 与[实施 PR #989](https://github.com/nehcuh/cmspark/pull/989) 串联。

| 使用路径 | 故障反例与结果 | Deletion Test |
| --- | --- | --- |
| 200 篇文档的知识侧栏 | 同一进程反复取清单曾反复评分 39,800 对。当前测试在 9 次连续命中时观察到评分与重新聚类均为零。200 篇完整热清单处理器 P50 从 966.63 ms 降至 2.10 ms，两版各 30 次。 | 移除缓存会恢复重复计算。保留由引擎持有、以真实输入失效的内存缓存，R3 原生移植关闭。 |
| 当前对话的原话检索 | 旧实现漏掉距开头 4,500 字的更正。新实现按脱敏正文取命中前后文，受保护内容不能影响命中，超过扫描预算时向调用者说明范围。 | 移除命中定位会返回与问题无关的消息开头。沿用现有 `thread_recall` 入口。 |
| Worker 结果 | A 有答复、B 无产出、C 成功时，按生产线程与执行双键取源。损坏或暂不可读的历史留待核对。旧版只读降级后再升级，只能核验真正带来源的执行。 | 撤掉任一归属维度会把旧执行或分叉历史当成当前执行。Board、父摘要和侧栏共用 `readWorkerReport`。用户停止通过现有停止矩阵生效。 |
| 分叉与派工提交 | 约 1 KiB × 1,000 条的单次分叉，子历史从 1,001 次写入降到 1 次，索引从 1,002 次降到 1 次。注入附件、历史和索引写失败，或在索引提交前后终止进程，重新打开后只见原线程或完整副本。重送同一请求可查回已提交副本。 | 移除发布顺序会让空副本提前可见。恢复只处理当前写者协议留下的准备标记。前台与 daemon 共用已有实例锁，第二进程须在取得所有权后重新加载。B4 跨进程通用文件锁没有合法生产写者需求。 |

宿主审批把父线程和完整任务说明一并绑定。切换宿主或只改长说明的末尾会得到不同批准范围。损坏历史不能被下一次追加覆盖，图片在新的历史成功落盘后才清理。Windows 专项已用原生句柄持有索引，观察到系统拒绝替换，原索引与原历史逐字节保留。解除占用后同一请求只提交一个完整副本。[Windows 原生验收日志](https://github.com/nehcuh/cmspark/actions/runs/47498860396/job/145608086795)

可复查 `companion/tests/child-publication-988.test.ts` 的进程退出、抢占及重送，`worker-handback-provenance-988.test.ts` 的失败分类与取消，`knowledge-display-cache.test.ts` 的真实清单处理器和 `thread-recall.test.ts` 的脱敏原话窗口。上述测试由 Companion 的常规 `npm test` 编译并隔离执行。

[浏览器性能与内存](../audit/2026-12-05-knowledge-fork-performance-988.md) · [升级、停止与组合验收](../audit/2026-12-05-worker-and-fork-acceptance-988.md) · [40 题模型基线](../evidence/988-memory-baseline.md)

### 按路线图核对交付

| 任务 | 已取得的证据与适用范围 |
| --- | --- |
| B1–B4 | 基线、正常入口和故障样例在下列专项报告中。daemon 与宿主前台实例在写索引之前争用同一 profile 的所有权，托盘和常规 CLI 通过已有入口操作。无锁的两个存储实例可以重放旧快照。保留生产单写者和失败关闭，关闭通用 JSON 文件锁方案。 |
| P1–P6 | 列表与图谱缓存命中及失效逐帧对比，分别测首次与重复读取。256 条带图分叉从侧栏点按至就绪的热态中位数为 565.25 → 372.05 ms。独立 Chrome profile 的冷分叉进程树峰值中位数增加约 30.7 MiB，仍在预设相对上限内。实测仅涵盖报告所列硬件、语料和入口。 |
| W1–W8 | 审批重送、来源归属、停止和晚到结果均有独立断点。真实侧栏任务中，活动父会话可收回原执行一次，已停止的父会话重启后没有新增收取、合并或通知。验证了旧版只读查看后再升级，混用两个版本继续写入不在已验证范围内。 |
| MEM0–MEM2 | 已公开 40 题固定基线和召回的本地回放。新聊天请求在相同线程用消息 ID、可见顺序、摘录文字和 UTF-16 区间定位原件。工具与线程授权仍由宿主判定。 |
| MEM3、MEM6 | 用户长消息先做整段脱敏，再保留首尾。摘要采样保留整组工具调用与结果。摘要写入时记录归档前缀的行数及 SHA-256，再次使用前验证。追加消息仍可复用，删除、同长度改写、裁剪、无凭证旧摘要和分叉均不能复用旧内容。提取过程中修改来源时，主模型收到普通省略提示。没有改动原文的暂时读取失败在恢复后可以重新生成摘要。该校验只能证明归档仍与生成时相同。模型对一句原话的理解另行评分。[来源回归](../../companion/tests/summary-source-retention-988.test.ts) |
| MEM4–MEM5、R1–R3 | 引文逐条验证及跨事项消歧的开工依据是相应类型成为主导错误。现阶段保留已有原件检索和主对话澄清。模型自主压缩缺少跨模型和重复运行的证据。Worker 之间的直接邮箱缺少十个真实依赖任务。两项实验均保留在原提案中，Rust 移植关闭。 |
| MEM7、G1 | 在原生 Chrome 分叉并手动选一份知识，逐个批准三个 worker。两个实际 H1 请求都包含原目标和长消息末尾的更正。选中期间，父端每个适用请求携带该知识一份，三个 worker 未收到。侧栏撤选后和再次重启后各发一问，该知识均未进入请求。窄窗与宽窗也分别验证了可追溯的归档答复。[浏览器组合验收](../audit/2026-12-05-worker-and-fork-acceptance-988.md) |

两臂各完成一次 40 题的合成任务评测。固定同一题库、模型配置与超时，候选逐题基于匿名纸卷独立判断。最终结论由 34/40 提至 40/40，严格逐字引文由 33/40 提至 38/40，正确来源由 35/40 提至 40/40。固定的 7 道应弃答题两臂都正确弃答。有一道关于红绳的题，两次回答都指出用户还没选择，也都没有追问，语义评阅的尺度不同。若同时要求结论和登记动作都正确，则为 34/40 → 39/40。结论、引用、响应交付和耗时分别计分。[逐题配对与限制](../evidence/988-memory-paired.md)

代码独立对抗复核的三个结论为通过、通过并保留非阻断意见、通过。Pi 对公开候选 `30ec4510` 复审，给出 `APPROVE_WITH_NITS`。旧版已收取但缺少来源指纹的回执仍可在原会话查看，升级后需重新核对才可计入当前执行。冷分叉占用和超大知识库的缓存限制见性能报告。[Pi 复审原文](../audit/reviews/988-pi-final.md)

Pi 所审代码版本的 13 项托管检查全部通过，含 Windows 原生和 ACP 重启。[对应检查](https://github.com/nehcuh/cmspark/commit/30ec45102c2c1cae7f3eb609f66798350160c700/checks)

本轮按项目方选择交付草稿，G2 的真人试用另排。真实试用任务数为 0，人工干预次数暂无可计分母，发布裁决保持待定。具备参与者后，用独立本地 profile 逐任务记录是否完整完成、人工干预次数、耗时、纠正或回退原因，再由发布维护者作出放量决定。

追加评测文档后的 `52045d42` 在 Windows 主验收中有一项父进程退出测试到达 20 秒。旧清理回执能确认本例已创建的受控进程得到清理，无法定位最后完成的业务步骤。同一提交的独立 Windows 原生作业在 2.45 秒内取得全套成功回执，前一代码相同的 Windows 主作业为 2.31 秒。后续 #650 诊断缺少当次基线，在启动其被测子进程前返回。验收夹具在失败回执中增加固定阶段名，截止时按 Node 可见状态记录 issuer 和 probe 是否仍在运行，保留原时限、进程隔离和成功时读回同一文件一个字节的要求。两项本地故障对照分别缺少夹具文件、缺少 issuer 启动所需的 preload，均返回预期阶段且不产生成功回执。另用一个启动后尚未就绪的本地 issuer 触发取消，观察到 issuer 已启动、probe 尚未启动，原失败继续传播。历史超时的物理原因仍未知。[Windows 主作业](https://github.com/nehcuh/cmspark/actions/runs/47566788345/job/145820244204) · [同提交独立 Windows 原生作业](https://github.com/nehcuh/cmspark/actions/runs/47566788345/job/145820244243)

### #988 增量复审 · 中断时的外部回执

Gemini 在 `af69b9a8` 找到一处可重复执行外部操作的产品路径。worker 已收到接收端回复、尚未归档时被终止，父任务将其视为普通中断。同一目标获得第二次批准后，隔离接收端两次记录了操作。新实现复用原执行号，在可能改变外部状态的工具进入执行器前持久登记，按同一 assistant 和调用标识核对归档回执。宿主的超时、断连和合成补洞保留待核实状态。用户从原侧栏核实后才能按现有策略发起新尝试。去掉派发前登记、把本地失败当成接收端回执，或只在侧栏隐藏重试入口，均无法守住该断点。[工具执行边界](../../companion/src/llm/adapter.ts) · [派工与核实](../../companion/src/orchestrator/worker-external-effect.ts) · [逐项计数和侧栏验收](../audit/2026-12-05-worker-and-fork-acceptance-988.md)

冷启动沿用单写者与现有索引，批量合并同一代执行仍匹配的回执字段。在含 510 个可确认、1 个待核实、1 个历史文件缺失的 512-worker 夹具上，逐项写入为 512 次、149,070,584 字节，批量为 1 次、329,459 字节。两组均读 512 份归档。再次启动只重读两份未决记录，索引写入为零。周期刷新直接读取元数据。移除批量提交会重新引入逐个重写完整索引的成本。单次耗时在这台 Mac 上为 870 毫秒和 11 毫秒。[冷暖迁移、写失败与同级变动回归](../../companion/tests/worker-effect-migration-988.test.ts)

真实任务试用仍按 G2 另排。记忆的三道争议题沿用原始逐题结果，统一按回答和动作计分为 34/40 → 39/40。[逐题复核](../evidence/988-memory-paired.md)

从冻结提交 `39c17d2f` 重新导出和编译后，独立审阅者确认了核实前与重新批准后两次尝试的边界，裁决为 `APPROVE`。Linux arm64 全量运行共 10,028 项通过，211 项按运行环境或既有测试前提跳过，失败为零。扩展全量 2,205 项通过。托管构建另发现 ACP 历史验收的封闭 VM 缺少线程存储的新导入，7 个用例在初始化时失败。补入真实模块的精确导入后，两组托管 CPU 控制从 115/122 提至 122/122。独立审阅者也在原有封闭 VM 中复验其中 66/66。[独立回放和逐项计数](../audit/reviews/989-external-effect-independent.md) · [原失败作业](https://github.com/nehcuh/cmspark/actions/runs/47592951742/job/145903303196)

### #990 · Mini 文字与截图翻译

原生菜单复用 Mini 动作及选区票据，文字复用工作台临时翻译，版式走绑定接收方的视觉调用。两种入口显示源语及目标语；译文从统一块结构投影到纯文本、Markdown、HTML 和剪贴板。12 份合成材料首轮内容达标 6 题，同报文离线修正后达标 9 题。三题实跑补测有一题全面达标，双栏阅读顺序正确，另两题的语言歧义和视觉混排弃答须保留。删除测试、模型回包、时延及本机证据见[验收记录](../audit/2026-12-06-mini-translation-990.md)。

标准发布前追加三题：两张不同措辞的真实模型混排截图均只改选定英语并保住原单元格与编号。歧义文字保留 West 并提示核对，原定具体西区答案仍单列未过。共 3 次请求、2,997 token。[发布候选回包](../evidence/990-mini-translation/release-candidate.json)

### #1086 · Rust 核心与形式验证试验（2026-12-12）

以 `a3e51763` 独立工作树为基线，生产状态仍归 TS。按[计划](../superpowers/plans/2026-12-12-rust-core.md)建立[只读试验与性能对照](../../rust/lease/README.md)。4 项 Rust 单测通过，10,025 步 × 8 个线程的逐步核对未见域内差异。放宽版本比较、漏释放、漏递增、破坏同线程例外或侧栏收回后保留错误占用均在预期步骤被拦截。现有 Companion 租约测试 43 项通过。非作者复核指出负整数、孤立代理字符、桌面与侧栏共享 panel 身份和连接退役的兼容边界，已补进迁移条件。对照中索引化 TS 消除了线性扫描，暂缓为单个租约引入 Rust 绑定。

[Anneal 实验](../../rust/verification/README.md)仅对独立编译的 `matches_revision` 验证全 u64 输入的终止与等值。默认隔离下正例成功，改成 `<=` 后证明失败。另将候选改坏并复用旧回执，离线摘要门拒绝。保留导出的原始回执和规约。生产构建不读取试验目录，删除候选会让差分与证明失去对象，不会迫使产品保留两套实现。

### #1087 · 工作台、快速对话和 GPUI Kit 样机（2026-12-12）

[实图](../design/desktop-1087/index.html)使用隔离合成数据。扩展沿用 tokens、现有 SVG 和组件，Quick Chat 保留现有模板与操作入口。扩展 2,346 项通过，快速窗口相关 141 项通过。两端生产构建、版本锁步、架构与 fast-gate 通过，Companion 现有生产依赖审计报告 4 项中等风险。原工作台测试沙箱最初拒绝图标模块，改为只加载该真实模块后全量重跑。换回基线 ChatView 时单行高度断言失败。Quick Chat 的 28 个宽度 × 2 种指针模式无操作溢出，去掉标签压缩会在窄窗复现。非作者复核后补充宽屏导航约定与展开、收起动态提示。

[原生样机](../../rust/desktop/README.md)在 macOS 通过 2 项组件与布局测试。强制回底、缩小发送目标和错误处理 Shift + Enter 的负例均失败。删除样机不会影响现有产品；移除视觉改动会重新引入已复现的窄窗溢出和消息空行。没有对 Windows 或 Linux 原生 UI、系统输入法候选、用户试用、帧率或生产迁移做出验收结论。

### #1094 · macOS 原生客户端和独立本机对话（2026-12-12）

[交付计划](../superpowers/plans/2026-12-12-rust-native.md)与[执行说明](../../rust/desktop/README.md)。以 `5ebeb7a6` 为基线。原生工作区、独立推理和 SQLite 见 `790e2f92`，macOS 构建和菜单路由见 `6e98b507`。默认包还是 Swift 路径。Rust 集成变体的托盘和 Mini 聊天、工作台及快捷键复用已认证桌面通道。现有后台、浏览器、会议、指定会话与高权限控制器未迁移。本批没有升级已安装应用或迁移用户数据。

- 独立复核发现的跨端口密钥复用、归档回执覆盖草稿、新建时的草稿串线、列表行错选、发停动作竞争和链接文件写入均已修正。GPUI Kit 以合成中文输入驱动真实控件，覆盖 440 × 460 边界、端口切换、归档异步回执、回环 HTTP 流式回复与重开历史。导出首页、空状态、设置、常用指令与宽窄深浅对话共 8 张原生图。
- Cargo 格式、默认与全部特性 Clippy 以警告为错误通过。二进制 45 项常规测试、压力夹具 2 项通过。另 1 项仅由 `host-smoke.mjs --dialog` 提供真实 TS 服务端后执行，通过两轮合成问答、停止一次、丢弃迟到回复。独立 HOME 的真实桌面控制器和合成资源联测覆盖技能、知识库、目录下钻、返回、文本读取、二进制拒绝。无真实模型凭据，未验证本机 oMLX 认证后回答质量。
- 版本锁、两端 TypeScript、架构门、快速门、50 项桌面脚本测试通过。桌面及快速窗口的 114 项定向回归有 112 项通过，2 项限定 GitHub 托管 macOS 图形环境的长按分离测试按原条件跳过。直接运行 Node 测试绕过数据目录隔离会使子进程中止断言失败，使用仓库 `scripts/run-tests.mjs` 复测通过，未更改原断言。Companion 生产依赖审计报告 4 项中等风险，扩展为 0。未自动升级依赖。
- 负例均仅在临时副本执行。去除挑战身份检查会在发出证明前的拒绝断言处失败。取消资源列表约束、资源种类或目录版本比较被读权限测试拦截。移除运行标识校验、放宽设置写入行数、放行截断流以及去掉签名步骤分别被所属门拦截。把本机运行票据等值判断放宽成 `>=`，上一轮中止后的旧片段进入重试，`stop_then_retry_rejects_late_events` 失败，恢复后通过。
- 租约候选 4 项测试、每步核对 8 线程的 10,025 步差分与 5 个变异通过。复用同一份 `revision.rs` 检查本机片段及终态。离线核对 Anneal 规约、源码摘要和既有正反回执通过。本批没有重跑 Lean 证明，不能从等值函数外推网络协议、状态提交或整个产品。
- Deletion Test 结果。删除旧离线主程序的生产入口后业务窗口不再混入样例。将万行滚动夹具移为 example 保留压力回归。删除 Store 会迫使组件分别处理事务、草稿和晚到流。删除协议适配会把身份、请求时序、确认归属和只读投影散入控件。删除可选开关则无法按原链路构建兼容包。保留这三层，未增加出站权限。
- Apple Silicon 本地试装，按现有未打标签及脏工作树的本地构建流程，复用未修改的扩展生产产物。独立 ZIP 8,590,214 字节，SHA-256 `5a165eb61f151beef761ba2d740fe7ccc088c20f66db09b0977b1d0d9d0f7398`，解压后验证签名并在隔离 HOME 启动，数据库完整性通过且无样例消息。集成 DMG 156,371,596 字节，SHA-256 `d0840dcdcc997a6b3bb2218fc48e6c2fef94f3fcf05399dc377cfcd6f49246ed`，只读挂载、签名、Mach-O、语音资源、最终宿主及启动器字节验证通过。从卷内取出的实际宿主经 C 发放器测试真实认证、发窗、拉取列表、撤销、正常退出与错误身份拒绝。属于本机 ad hoc 签名，未公证、未发布。

### #898 · #391 · #1094 · 提示词复用、任务复核和原生用量（2026-12-12）

- 权威实现及消费路径已登记到[工程实现清单](../architecture-inventory.md)。沿用站点上下文服务、模型适配器、线程临时镜像、续跑内核和桌面终态协议。[实验方法](../superpowers/specs/2026-11-24-prompt-cache.md)给出复现命令、开源对照与分词实验。仓库未收录用户的请求记录、模型路由或用量汇总。
- 负例与修复。旧版同站换页时无法保留固定说明。两个真实请求夹具复现跨轮同名调用的回填、隔离错行。流式快照 11、15、15 旧版累计 41，按尝试结算后为 15。重试无用量记为未知。受阻项、缺清单、收口仍调用工具和中途退出等负例分别拦截误报和预算漏记。Chrome 重开按持久化清单复核。强制在汉字的第一字节后分块，浮窗 HTTP 测试旧版 4/5，使用流式 UTF-8 后 5/5，ACL 与派发断言未改。
- Rust 分别移除过期票据校验和缓存读取上界的临时变异被两项测试检出。恢复正式源码并重编，52 项主程序与 2 项 example 测试通过。默认忽略的跨语言对话用 `host-smoke.mjs --dialog` 单独通过，生产启动器认证与撤销通过。6 个终态变异均被检出。Clippy 全目标与全特性通过。本批未扩大 Anneal 已验证的范围。
- 协作评测固定 9 个逻辑任务，并发 1、2、4 各 10、6、4 波。每组实际启动与回收各 10 次，注入失败 1 次，重试 1 次，重复启动 0 次。各波磁盘重载后逐项验证，最终 9/9 通过。错误执行归属被拒绝。0 次模型调用，结论限于合成调度与复核。
- 两端类型检查及生产构建、架构依赖与界面规范通过。Chrome 扩展 2,354/2,354。Companion 定向 258/258。全套三批合计 10,410 通过、193 跳过、7 失败。#571 两个 UI 目标初始前台校验未成立，汇总也未交付，系统同时报告 axTrusted=false。工作区选择器夹具需要完整 Xcode，本机只有 Command Line Tools，独立补编其余 Swift 与 C 夹具。#705 和 #725 的 3 个终端测试要求托管 GitHub Actions。没有改变系统权限、模拟 CI 标志或放宽断言。快速门报告 Companion 生产依赖仍有 4 项中危，扩展 0 项。
- Deletion Test。去掉统一结算会把预算和报表重新分散到正常、重试、异常路径。用调用编号代替持久化行会破坏回放与隔离。删去重复读盘和二次参数解析后，图片与历史仍来自同一快照。删除终态汇总会让后续释放帧覆盖未完成提示。按模型复用当前请求内已序列化的工具定义作比较，不增加存储提示词的第二份缓存。
- Apple Silicon 本机试装包沿用 1.17.1，代码至 `f929c285`。独立 ZIP 8,598,689 字节，临时 HOME 运行、签名和 SQLite 完整性检查通过。集成 DMG 156,376,791 字节，SHA-256 `f09c560d3ecabb2f18c55531f09594748a96af9c648e229d158f0138b54a7b88`。只读挂载核对签名、完整性清单、Rust 宿主和启动器字节，真实启动器的错权拒绝、读取、撤销和退出通过。内置扩展与本次生产构建及单独 ZIP 解包逐文件一致。未公证，未替换本机已有安装。

### #1095 · Apple Silicon 独立运行时（2026-12-12）

- [迁移计划](../superpowers/plans/2026-12-12-rust-runtime.md)和[消费者](../architecture-inventory.md)记录了两条发行路径。验收代码到 `72f4312d`，`standalone` 固定本机工作区。录制、转写、纪要、网页操作和目录读取复用同一套任务编号、持久化和取消。目录正文、网页和表单值均不入任务日志。应用没有向外公开新的控制端口。完整旧后台、已登录 Chrome、历史数据、供应商、技能与协议、更新和其他宿主的替换仍未通过第 6 组验收。
- 普通桌面测试 97 项、滚动示例 2 项通过。默认忽略 9 项中，6 项 Chrome 测试和 1 项真实 Whisper 链路分别显式运行通过，旧协议对话用 `host-smoke.mjs --dialog` 跑过，剩下的 1 项是供监护测试启动的内部子进程入口。关闭默认功能后独立回归 52+2，通过 release 客户端的握手、线程读取、撤销、拒绝错误能力与退出。两种配置的 Clippy 严格检查和 rustfmt 通过。GPUI 实测键盘目录检索、选文件加入草稿、关闭目录、页面切换和 Mini 左右键，实际透明面板快照成功，关闭后主窗口仍可渲染。
- 合成中英文 WAV、MP4 和 M4A 通过本机 AVFoundation 与原版 medium 权重推理。主程序测试覆盖合成语音导入、落盘、真实转写、时间戳、回环模拟模型的引用检查及 Markdown 文件。另一轮用无音轨、错误行引用、过期回执、等待模型时取消和来源替换验证失败路径。录制模块用合成媒体检查 WAV 文件头、采样连续性和 MP4 双轨。没有打开用户设备。真机麦克风、系统选择器、TCC、双源同步、长录制、拔插和系统强退仍待设备验收。
- Chrome 仅连接临时资料与合成回环页面。覆盖点击、填入、回退、控件重建、跨域、超时、浏览器先退、父进程跳过 Drop、模型虚构控件与可编辑控件建议。独立测试发现只关管道时 Chrome 仍存活。改为同一签名二进制的子进程持有浏览器和资料，实测强制结束模拟宿主后约 0.7 秒二者均清理。操作返回只代表网页更新，不能代表任务目标达成。固定的 DOM 逻辑在 Chrome 隔离世界中运行。
- 负例与 Deletion Test。临时副本移除捕获双回执、时间戳连续检查、模型摘要、逐行引用或任务互斥均被测试检出。删除浏览器节点身份比较会误操作同名替换节点，删除菜单队列保序会丢停止请求。删除目录文件身份、硬链接、隐藏祖先、敏感内容、单文件或数量上限分别被对应测试检出。移除启动恢复会保留虚假的运行中记录。删除原集成入口仍会丢失已授权会话和扩展功能，保留独立编译路径。Anneal 复核现存正反回执及源文件散列，选定的 `matches_revision` 现在也用于就绪、停止和终态编号检查。本次未重跑证明，不覆盖任务编排或系统设备。
- Apple Silicon 本地 ad hoc 包沿用项目 1.17.1。DMG 10,399,689 字节，SHA-256 `0e49d559c834f48e18d66185d127cddff30e6898a8720ad908a7b4399e2a5c6b`。ZIP 9,398,506 字节，SHA-256 `724391b6e8f50749a7a6ec38e5e2450ecefc5b984c7c10891d105fed7e90e1d7`。镜像校验、只读挂载、签名、音频授权、安装链接和可执行文件一致性验证通过。实际归档仅一个可执行文件，动态库均来自系统。无 Node、捆绑 Swift 程序、扩展或模型权重。含静态 whisper.cpp、ggml、SQLite 等原生依赖。临时 HOME 测试独立入口、无子进程空启动、SQLite 完整性以及中断点击不重放。用户目录并排安装后已用临时 HOME 复验。

### #1095 · 配对客户端和独立工作区（2026-12-13）

- 用户的退出条件为独立复审确认可取代旧版。此前的并行试用意见不能满足条件。首轮复审对浮窗身份、审批后撤权、重放、长回复和历史改写提出异议，复查按实际消费者逐项进行。
- Chrome 端复用 WSClient 和现有侧栏，修改配对时先停用旧套接字。配对码区分原服务和 Rust 独立服务，设置写入仅由指定扩展页面发起。现有扩展 2,382 项测试和生产构建通过，Companion 构建及 fast-gate 通过。审计仍报告旧版生产依赖中 4 项 moderate，涉及 fflate、uuid 及其上游。没有强制升级。
- [联调入口](../../rust/desktop/tests/paired-host.mjs)验证了真实侧栏、两个独立 WSClient 和临时 SQLite 之间的并发、回执、终止、重连及旧配对码失效。Chrome 159 隔离资料、仅回环合成页面，拒绝输入时页面事件为零，授权后页面回读验证了中文输入、点击、滚动、按键。操作回执不能代表外部业务目标完成。控制台不记录配对密钥。未使用用户浏览器登录态。
- 负例与 Deletion Test。去掉附件内容摘要比较会令同名异内容复用消息编号。去掉编辑时旧编号作废条件会重放已替换的指令。临时副本实测这两项失败，未变异时通过。删掉提交前的事务，别名可能在后续无效字段被拒绝前单独落盘。原子回滚和事务外写入拒绝均有测试。32 KiB 合并和有界队列的双向回归分别用 320 KiB 模型输出与 360,000 字节工具回执验证。移除租约注册表会把站点、任务与输入权混入各路由的手写状态。复查既有 Anneal 成败回执，未执行新证明。4 项租约单测、10,025 步差分和 3 项变异检查通过。

### #1095 · 第三轮独立复核与回归（2026-12-13）

- agy 仍未认可完整切换。针对快速对话的远程去向、密钥存储与写权限、任务停止、附件重发、界面健康检查和慢连接分别修复。配对服务的旧身份迁入、平台差异、真实设备与完整消费者核验继续列为替换条件。
- 在索引的独立副本运行 `cargo test --locked --features standalone --all-targets`，450 项主体、2 项布局通过，37 项条件测试未由本命令执行。Clippy 全功能全目标通过。扩展 2,384 项通过，生产构建通过。
- [联调入口](../../rust/desktop/tests/paired-host.mjs)另行覆盖真实 WSClient、Chrome 159 临时资料、隔离 SQLite、MCP/ACP SDK、合成媒体。会议通过合成中文 WAV、已安装的 Whisper medium 和回环模型测试。验证逐段翻译、伪造引文拒绝、撤销助手断开模型、保存尾帧与知识去重。未在用户真实录音或账号上执行。
- 负例覆盖同一附件编号替换、128 KiB 原文边界、发起者之外的连接取消分片、队首失效、模型伪造完成、错误凭证、界面事件队列占满、未响应的界面与监听套接字继承。Deletion Test 在索引副本移除变量提交前的授权检查，已撤销的删除操作生效，`revoked_writer_cannot_commit_or_replace_an_existing_value` 按预期失败。保留检查的原测试通过。另在隔离副本移除清理筛选，候选由 1 增至 3。
- Windows 的阻塞写超时曾引发部分帧重发。在 Wine 复现后对已认证连接改用非阻塞传输。Linux ARM64 虚拟机、Wine 和 macOS 通过慢读与心跳回归。系统级真机签收范围单列，Wine 不计入 Windows 原生窗口验收。

### #1095 · 第四、五轮复核与跨平台工作区（2026-12-13）

- agy 第五轮重新读取修复后的主窗口、配对宿主、路由、浮窗及任务授权，确认第四轮五个问题已修复。其新指出的归档删除与浮窗冲突、扩展排队进入桌面轮次已另行修复。完整替换仍未获认可。待核范围见[第六组](../superpowers/plans/2026-12-12-rust-runtime.md)。
- 在 Git 索引单独导出副本，`cargo test --locked --features standalone --all-targets` 主程序 500 项、布局 2 项通过，38 项按运行条件跳过。无默认特性 85 项通过、1 项按条件跳过。全特性全目标 Clippy 警告视为错误通过。Chrome 扩展 2,388 项通过，生产构建成功。
- [联调入口](../../rust/desktop/tests/paired-host.mjs)另跑真实 Chrome 159 的隔离资料、两个已配对客户端、MCP/ACP SDK、Whisper medium、合成中文 WAV、WebM 和回环模型。验证浮窗交还再停止、最后断连收尾、只读切换、会话覆盖变更、回执计数、授权撤销、知识索引不含正文和下拉框的隐藏值不会回给模型。合成 2 小时 45 分钟 WebM 另通过分块封存和校验，未测个人设备。
- 真正的工作区所有者包括迁移和录音工作线程。子进程初始化时可暂时继承旧文件描述符。Deletion Test 在上述副本删除最后一个所有者的显式解锁调用，`inherited_descriptor_does_not_own_the_reopened_store` 在重开时稳定失败。保留真实所有者时第二次打开仍会拒绝。
- Linux ARM64 虚拟机完成跨进程 Secret Service 重开、跨目录拒绝、离线拒绝和真实 SDK 会话。Windows DPAPI 跨目录复制、进程树清理和 Whisper 语音推理通过 Wine 运行，未计作 Windows 原生界面验收。macOS 麦克风、屏幕选择器、设备拔出、开发者签名与公证仍待验。

### #1095 · 协作任务与客户端切换（2026-12-13）

- Rust 在配对工作区创建独立本机任务。SQLite 同一事务写入子线程、尝试次数、输入和待回复行。模型只能收到确认过的任务，未继承浏览器、MCP、凭证或其他对话。报告按 UTF-16 连续取回，验收核对同一消息版本、全部标准和实际引文。模型复核不表示事实已由用户确认。
- 双客户端测试覆盖跨连接中止、改写、分片、排队、浮窗、模型切换、父会话停止、授权范围变化、终态释放、重启及两种顺序的批量删除与恢复。人工注入首条回复落盘失败，验证任务和尝试都不残留。Deletion Test 在独立源码副本中禁用跳读检查，首个偏移为 1 的读取意外成功，回归测试失败。保留检查后通过。
- Chrome 159 与生产扩展在隔离站点验证逐次批准、拒绝、完整表单预览及两字段输入、拖放事件和同源链接导航。负例包括重复编号、混入 CSS 定位符、伪造回执、跨站地址和导航先于回执。新配对先验证新端点。旧版单向认证与 Rust 双向认证分别用临时身份验证，不迁入个人密钥。
- macOS 测试实际 WS 客户端、Whisper、MCP/ACP SDK 和 GPUI。ACP 委托和差异必须走桌面批准。修复仅归档的旧转写可经关联文件另存的问题。回听使用无声音频输出，新增波形、跳转、停止与取消测试。一次合成 AAC 尾部缺失 176 样本被原阈值拒绝，随后 40 轮未复现，继续保留严格检查。
- 本批固定快照运行独立版全目标测试，主程序通过 532 项，示例通过 3 项，38 项需要单独提供环境。无默认特性通过 86 项，1 项按需运行。Clippy 全特性全目标零警告。扩展通过 2394 项并成功生产构建。独立应用 ZIP 通过签名、系统库、隔离启动、控制命令、中断重开与无重放，DMG 通过镜像校验。签名为本机临时签名。
- Linux ARM64 虚拟机与 Windows x64 Wine 隔离目录通过 WebM、连续音频、视频回读和真实 Whisper。两份不同二进制的 ZIP 已验证安装、升级、回退字节一致及卸载。Wine 不能覆盖原生 Windows。当前测试不含真实麦克风、系统音频、屏幕选择和个人浏览器。
- agy 第六轮指出子任务归属、生命周期和归档通知。第七轮未返回报告。第八轮确认主要修复，继续要求处理批量回执、终态操作、分片和撤权。修复后已复测。关于模型切换，原有连接失效路径会停止配对任务，已用双客户端慢响应实测。关于空脱敏，原有脱敏函数使用非空替换串。完整替换仍未通过，保留旧入口和回退路径。

### #1095 · 人工确认、分片传输和非 macOS 录音（2026-12-13）

- agy 第九轮确认旧的撤权路径和非空脱敏，仍未认可全面替换。按报告复现已释放子任务的批量归属、空回复的错误分类、终态跨连接暂停以及上传超时的两次回执。原定时清理实际已存在。现按传输归属清理，超时收尾和迟到帧不再重复报告。已核同一连接限额、第二连接直接和分片上传、独立取消与断线。
- 任务板借用子任务的 SQLite 事务和同一人工确认通道。审批后再校验任务目标、依据和板版本。两个真实 WSClient 实测拒绝、另一连接补充信息致审批过期、重新确认事实和独立闭板。Deletion Test 在导出的索引副本删除事实审批后的版本检查，过期写入意外成功，测试在 unwrap_err 处准确失败。恢复后回归。
- 固定索引全目标通过 539 + 3 项，38 项依赖独立测试条件。随后追加上传取消测试。全特性全目标 Clippy 通过，无默认特性 86 项通过，1 项单独运行。扩展测试 2396 项通过，生产构建成功。旧版 #660 的真实 Chrome React 五组与合成回执测试通过。复测隔离扩展、Whisper medium、合成媒体和 MCP/ACP。
- Linux ARM64 VZ 上以非 root 用户、默认沙箱运行 Chromium，验证匿名管道、取消、超时和进程清理。Linux 与 Windows 接入 CPAL 采集和回听。Wine、虚拟机和无声测试不计作真机设备验收。仍需逐项核实旧版扩展、数据连续性、完整平台功能与安装升级。

### #1095 · 模板、专家分工和本机数据交接（2026-12-13）

- agy 第十轮指出分片超时后迟到请求、跨连接解析、恢复时误撤销、已释放任务的通知、断线接管、报告空白判定和临时任务的结束依据。本批以真实 TS 客户端核对逐请求回执、取消、恢复、桌面接管和看板结束，复审继续进行。撤销连接不会把控制权交给重连方。
- GPUI 与扩展共用应用时的模板版本、工具交集和用户草稿表。内置定义从原始清单构建。独立文字任务在同一事务核对专家、写入首条任务、额度和使用量。修改模板、伪造审批、第二位专家写入失败均不得派发部分团队。原生 440 × 460 视口测试核对选择、退出、保留草稿及标题栏。
- 对话分组及旧档导入使用同一项目与成员表。导入先核对原始对话的创建时间，重导入不覆盖本地整理。Deletion Test 在固定索引副本移除此核对，`groups_keep_incarnations_and_local_edits_and_share_the_chat_transaction` 对错误绑定的断言失败，恢复后通过。工具历史由真实回执写入，跨连接代批、过期或审批后记录有变化均不得导出。
- 实际配对覆盖只读转写分享、文本授权、本机 WAV 分段与 Whisper、持续音频、视频回读、终端只读投送和应用管理。多端预览受当前归属约束。Linux 在 Xvfb 软件驱动上看到了实际内容并点击验证 Mini、恢复和登录项。Windows 仍仅有交叉构建及 Wine 证据。
- 固定索引全目标主程序通过 571 项、另有示例 3 项，39 项需独立条件。无默认特性通过 86 + 3 项，1 项单独运行。Clippy 全特性全目标零警告。扩展通过 2403 项及生产构建。随后扩大握手阶段的否定用例。配对脚本通过 58 组断言，包括 Chrome 159 实际扩展、合成页面、MCP/ACP 和真实 Whisper 权重。Anneal 仅复核原有等值片段的离线凭据。
- 同一固定源码构建 macOS arm64。本机临时签名、系统依赖、隔离启动与控制、重启恢复及镜像校验通过。DMG 14,573,697 字节，SHA-256 `0e45f2f1f5cd30979e7c35ce857b0243e9539540fff7cbca326b55f8bd962e88`，ZIP 13,294,638 字节。未公证、未切换用户默认安装，未以此判定全面替代。

### #1095 · 资料整理和协作权限（2026-12-13）

- agy 第十一至十四轮检查了三次尝试耗尽、用户提示单独建板、写权交接、窗口隐藏撤权、报告脱敏和子任务清理。永久删除的两种输入顺序、回收站和恢复、第二窗口只读与写入拒绝、分片归属已由真实 WSClient 验证。第十四轮确认永久删除与轮询修复，提出进一步核查非侧栏入口、附件重放和已关闭任务的接管。完全替换门禁未通过。
- 文档详情和图谱共用本地评分。分组与锁写入同一资料库，手动整理仅把元数据交给本机模型。正文、标签、成员或锁发生变化时，旧结果失效。Deletion Test 在隔离副本移除 GraphReview 完成时的指纹比较，`fabricated_relation_duplicate_members_missing_click_and_body_change_do_not_replace_a_review` 按预期失败，恢复后通过。拒绝虚构引用、无手势归纳和后连接客户端冒用旧授权。
- 同一配对宿主提供项目目录、文档与技能导入、转写原文校阅、语音纠错和模型连接测试。扩展未确认时不复制目录或注册技能。已有目录、链接和变更过的源文件均不能覆盖目标。Chrome for Testing 159 验证页面结构投影、等待、单次快照定位、同源导航、拒绝与中止。配对脚本输出 68 项 PASS，使用隔离配置和合成媒体，未调用真实用户站点与设备。
- 固定快照主程序通过 601 项和示例 3 项，39 项需独立条件。无默认特性通过 86 + 3 项，另有 1 项单独运行。Clippy 全目标全特性通过。扩展 2409 项通过，生产构建成功。macOS arm64 镜像 14,913,271 字节，SHA-256 `926623c001913037fcab698a1f34a7fd44b8c168a07f146025abaa73d2c1316a`。压缩包 13,628,595 字节。临时签名、系统依赖、隔离启动与控制、重启检查通过。镜像生成后只补入同一实现的测试与文档。未公证、未换装。

### #1095 · 配对权限、偏好恢复与会议服务（2026-12-13）

- 以 4b72c1ca 为起点。扩展和原生输入框共享字号与发送键，恢复旧偏好只写空白项。配置失效保护涵盖导入数据库连接与语义助手候选。主请求和工具回合遵守传输协议的输出上限。资料上限、摘要偏好、模板副本、笔记导出及工作区停用均核对真实消费者。
- 第十五轮 agy 确认已处理上轮三项缺陷。第十六轮提出五组反例。任务板停止和结束原有数据库检查会阻止活跃子任务，主对话权限修改也会同步回收子任务。已在双面板复现并验证等待审批和运行中两种阻断，复核批准与拒绝的每个出口。补查父会话排除、角色标识、显式接手、选择修订、摘录隔离和延迟合并。接手不会复用原有子任务控制。已请求第十七轮独立复核。
- 截图识别仅对用户给出的合成位图执行真实 Vision，无桌面捕获。冷启动在独立 HOME 中单独实测，不放宽 WS 截止时间。一次目标绑定与逐字证据通过后才建草稿。重复确认、已变更的来源和伪造引文拒绝。外部转写以本机 TLS 合成夹具检查。模型下载用测试数据校验临时文件、哈希、复读、取消与原件保护。
- 隔离导出索引后，macOS Rust 全目标主程序 644 通过、39 另需夹具，其他目标 3 通过。全特性 Clippy 零警告。无默认特性 86 加 3 通过。扩展 2,426 通过并构建。paired-host 共 84 条 PASS，含真实 Chrome 159、WSClient、MCP 和 ACP SDK、合成 WebM 与 Whisper。签名、系统依赖、隔离启动、状态、显示、退出及无重放通过。DMG 为 15,373,324 字节，SHA-256 为 `04a0ed91f6f726952266b4ccb2b7eb74469df69638812fc74fdb83fb2239b8dc`。仅为 ad hoc 验收件，未替换现有安装。
- Deletion Test 在隔离副本移除 `Store::followup` 对签名选择的比较，`partial_summary_needs_new_consent_for_late_work_and_never_marks_reports_collected` 失败，恢复后同例通过。不能以独立组件或模拟环境替代整版验收。

### #1095 · 截图、Mini 和任务板收尾（2026-12-13）

- 使用第 12 批隔离快照复测。独立版全目标 684 + 1 + 2 项通过，40 项忽略。无默认特性 86 + 1 + 2 项通过，1 项忽略。全特性全目标 Clippy 无警告。扩展 2,437 项通过并完成生产构建。专用端口覆盖导入、预览、标题识别和原文读取。Mini 的 OCR、问答与翻译经私有连接验证，模型在本机回环返回合成结果。
- 真实 Chrome 159、双连接侧栏、SDK、Whisper、音视频及工作区联调共 95 条 PASS。验证同址重载、跨站失效、HTTPS 临时标签归属、MCP 表单与手动选择、跨页归纳和撤权。模型实际收到的浏览器及协作白名单均逐项核对。确认过期后不得批准，停止限尚未回收的同一请求，结项后取消排队操作。
- Deletion Test 在隔离副本将裁剪宽度检查改为忽略左边距，preview_rejects_overflow_out_of_frame_and_empty_crops 失败。恢复后全目标重新通过。另覆盖错误连接、错误票据、二次领取、畸形图片、暂停后迟到回包、断开和越界标题。联调发现跨线程直接唤醒 GPUI 测试调度器会导致退出失败，改用有界回执和定时读取后完整执行至正常退出。
- macOS arm64 独立 DMG 15,575,465 字节，SHA-256 7d3128794082496b8773e660d14acd69193d2113a980ec16930482a2c8d34cf6。独立 ZIP 经过本地签名、动态依赖、隔离启动、显示、退出和中断不重放验证。真实设备采集、非测试账户、Windows 原生系统和系统签名分发未验收。第 18 轮复审明确否决替换，保持旧版安装和回退路径。

### #1095 · 固定窗口、配对队列与代码评审（2026-12-13）

- 第 13 批隔离快照通过 Rust 主程序 710 项，另有 1 + 2 项，40 项忽略。无默认特性 86 + 1 + 2 项，1 项忽略。全目标全特性 Clippy 严格通过。扩展 2,440 项通过且生产构建成功。真实 Chrome 159、WS、音视频、Whisper、MCP 与 ACP 共 96 条 PASS。
- 取消 Mini 后在原模型请求返回前重发。取消预览、过期、换连接及迟到任务不能领取新请求。撤销排队任务逐一回复。实际浏览器与本机审批分别限流，保持同线程互斥。旧版文字定位消费者用同页快照的完整可见标签解析，重复、截断、混合输入与过期证据均拒绝。
- 原始终端隔离用例捕获未绑定评审提交错误码变化。修复入口并让终端与评审互斥，保留原断言。个人工作区来源表联接后显式限定排序字段，恢复普通截图保存。GPUI 与真实 WS 验证授权前拒绝、双面板丢弃、重复停止及独立回执。
- Deletion Test 在隔离快照移除 allowed_titles 匹配。changed_app_or_title_cannot_leak_another_chat_or_the_sidebar 失败，恢复后全量通过。合成图含红色侧栏，标题外扩、错误应用、重复布局、标题切换均有负例。未实际读取用户窗口。
- arm64 DMG 15,753,002 字节，SHA-256 33139f2d610435258e7f439b57d42db1e1b3bf9d366863d1157a13f9ef4e72c1。独立 ZIP 本地签名、系统库、隔离启动、控制与中断不重放验证通过。该包不含后续实验性神经网络分组。第 19 轮 agy 未批准完全替换，新的复审与物理设备验收独立记录。

### #1095 · 桌面配对、导入恢复与原生更新（2026-12-13）

- 第 14 批独立快照。Rust 主程序 744 项、另 1 + 2 项通过，45 项需显式夹具。全目标全特性 Clippy 严格通过。扩展 2,445 项、生产构建通过。Chrome 159 以全新目录加载生产扩展，未向 Rust 提供 ID，派发密码框粘贴事件，自动连接后继续验证真实 UI、标签操作和 Mini。WS 与两个 Chrome 套件共 31 条 PASS。旧专家清单已列截图，修复既有生产客户端差分断言。曾在扩展重建时并行加载导致 worker 超时，冻结构建目录后重验通过。
- 重复原码保持当前连接及授权。错误证明、恶意来源、并发扩展、过期、端口被占和存储不可用均有负例。Deletion Test 在隔离快照去掉锁内身份复核后，first_pairing_pins_only_after_proof_and_rechecks_concurrent_origins 在第二连接错误获准的断言失败。还原检查后通过。旧资料恢复的隔离副本删除 reclaim 调用，复制崩溃断点遗留文件触发原断言。
- 原生更新器验证本机构建 ZIP、版本、平台、摘要及布局。合成三端归集拒绝错误架构、额外可执行文件、错 tag 与缺端。未触发外部发布。arm64 本机包 DMG 22,115,269 字节，SHA-256 8799fb10732614bffeb071373c91680a3b0c4520d193c7569ac70b7393c33405。隔离安装、签名、系统库、控制、启动和中断不重放通过。调试测试二进制有链接器异常展开表大小提示，发行包构建正常。
- 3D-Speaker 使用现有清单和模型。合成语音 192 维与已有实现的最大误差约 0.0000024。Anneal 仅离线核对 matches_revision 既有正反回执。第 21 轮复审指出轮换失败恢复状态、首次连接中断等问题，未认可整套替换。

### #1095 · 首次配对双向确认和撤销范围（2026-12-13）

- 第 15 批使用 Rust 独立桌面和生产扩展。第一次点「配对」会启动本机服务并写入剪贴板。扩展验证主机证明后返回本次握手的确认，桌面随后绑定扩展。首次绑定独立于会话连接回执，临时断开可重贴。复用绑定时拒绝自动换端口。「连接已配对扩展」不写剪贴板。轮换前清除自动恢复授权，轮换成功后才恢复。
- 负例覆盖初次确认前断开、两个身份竞争、迟到的绑定回执、扩展存储故障、端口占用、换码失败与过期。Deletion Test 在独立快照跳过首次双方确认，first_pairing_pins_only_after_proof_and_rechecks_concurrent_origins 因缺少 auth.enroll 失败。恢复源码再跑。移除旧会议归属绑定后 3 项跳转测试失败，跳过点击时复核后 GPUI 测试捕获撤销后跳转。
- 已确认的纯文字任务、浮窗与 Mini 不随浏览器工具一起停止。工具关闭同时撤销父对话和检索子任务的审批，旧确认不能重放。模拟 SQLite 停止写入失败后运行权限仍撤销。用户逐次答复后可保存同源公开纯文本，限 256 KiB，重定向拒绝，下载查询不遍历其他历史。
- 独立快照主程序 754 项、另 1 + 2 项通过，45 项默认忽略。显式提供模型、安装包和合成夹具后，单独验证其中 13 项全部通过。无默认特性 86 + 1 + 2 项通过，1 项忽略。全目标全特性 Clippy 严格通过。扩展 2,445 项通过，生产构建通过。配对全套用例含 Chrome 159、真实 WSClient、SDK 和合成媒体，共 104 条 PASS。以试用机扩展目录在临时 Chrome 资料下另跑，32 条 PASS。没有把临时资料加载算作日常 Chrome 注册，没有使用个人会话或设备录音。
- 本机更新器校验、签名与隔离启动、无嵌入 JS 及中断不重放通过。macOS arm64 本地签名 DMG 22,122,999 字节，SHA-256 17d08a48738bb923735e4b0a70944d637ec1ee58db0cedd8eb056e2f49090752。ZIP 19,472,644 字节。安装后可执行文件 SHA-256 c81e850ffd66f3b36ccae2e9a8733c3c51f94ed1e989bc6bb7127dc281ff482c。

### #1095 · 配对重试和多窗口断开（2026-12-13）

- 第 16 批。桌面先收到绑定回执、后收到侧栏连接时，配对提示随连接更新。取消、关闭、换码及最后一个连接断开只清除自己的提示。原先两个按钮会无条件清空其他提示。设置页的 host_view 在表单末尾显示非空 host.status，包括换码和关闭时的错误。
- 断开时按票据撤回授权和待处理状态。旧任务已由同会话新任务接替时，保留后者的队列、待确认操作和输出。原实现先在 disconnect_releases_only_the_replaced_turn 中因旧任务残留失败。Deletion Test 在隔离副本将 release_ticket 换成整会话 retire，测试因新任务的浏览器审批被取消失败。恢复后通过。断开时数据库离线、确认先于面板连接、无客户端换码和其他通知保留均有回归。
- 首次确认后不消费最终回执，使用原码立即重连并重启重试成功。扩展首次写入失败时保留原连接及旧凭据，异身份被拒，重贴原码只绑定一次。独立快照主程序 757 项、另 1 + 2 项通过，45 项默认忽略。另跑 13 项显式夹具通过。无默认特性 86 + 1 + 2 项通过，1 项忽略。全目标全特性 Clippy 严格通过。配对联调 105 条 PASS。使用本机扩展目录、隔离 Chrome 配置复测 33 条 PASS，二者存在重叠。
- macOS arm64 本机签名、系统库、启动退出及中断恢复检查通过。DMG 22,123,450 字节，SHA-256 ea0be716e0681c38c23ceaaae0c474083cec804c9b2f768f06091acdeb6ca6b9。ZIP 19,473,209 字节。换装前后数据校验通过，已安装程序 SHA-256 02ddf16704d93634e91d7e234a4714561feffafdb4250fc3a78987b41030df3d。
- agy 第 22 轮指出多连接断开后票据残留，第 23 轮确认修复并提出无客户端时关闭提示的归属问题，第 24 轮认可所审配对路径。尚未认可整体替代，仍需核验旧端行为差异、真实登录站点、跨会话工具、音视频真机、Windows 和 Linux 实机及正式签名。

### #1095 · 关闭主窗、小猫快捷操作和等待条件（2026-12-13）

- 第 17 批。关闭主窗和快捷键默认保留后台，退出仍经同一收尾流程。托盘、菜单、单击小猫、长按和移动分开路由。小窗复用对话、会议控制、检索和翻译的真实消费者。macOS ScreenCaptureKit 在框选后仅采集选区，待办须再次保存。旧版显示偏好独立导入。浏览器等待超时会停止后续动作。
- 反例覆盖重复点击、拖动丢失抬起、切换小猫后迟到的结果、取消延时截图、重复通知、资料搜索翻页期间内容变更和等待超时。隔离 Deletion Test 去掉快速对话与主窗模板的隔离后错误继承模板。去掉截图请求的一次性关闭后取消和重复提交断言失败。去掉显示偏好导入开关后未选中的数据被导入。恢复后通过。
- 树 d8e02fa1 独立程序单测 790 + 1 + 2 通过、46 忽略，另显式运行 14 项媒体和包夹具通过，无默认特性 86 + 1 + 2 通过。全特性严格 Clippy、macOS 本机签名与应用启动退出、Windows GUI 交叉构建通过。前一快照的真实扩展隔离联调 107 条 PASS，Linux ARM64 虚拟机验证关闭后同进程唤回。两项待对最终树复跑。
- agy 第 25 至 27 轮认可本批 Mac 入口，指出菜单失焦和非 Mac 延迟截图仍需处理。真机权限、多端设备、旧版长任务、身份与正式分发仍未验收，不能据此判定全量替换。

### #1095 · 多窗口事件、快速对话接续和任务回执（2026-12-14）

- 第 18 批。小猫和主窗口均可打开同一份个人待办。修改经 todo.update 复核版本。快速对话提供最近列表和闲置后续聊选项。macOS 快捷键默认关闭，导入的组合只是建议，注册需本机选择。退出受阻时显示原主窗口反馈。独立扩展经快照和当次授权打开受限跨站文档。计划任务可指定一种只读索引，审批、撤销和工具清单按父子关系分别检查。收取半份报告即关联原始尝试，完整收取才提供复核版本。
- 真实消费者曾在收起快速对话后不再响应托盘和控制命令。GPUI 依最后读取 Workspace 的视图寻找窗口，原始错误为 entity has no current window。异步 UI 和授权处理统一回到发起窗口，不再经最后查看者。使用原事件泵，control_pump_survives_the_last_viewer_closing 红。换回旧订阅，main_inputs_remain_observed_after_a_compact_view_closes 仍保留旧模型，红。修复后两者通过。Linux 同一脚本以前在 --status 失败，修后原 PID 返回，托盘、小猫、快速对话、待办和重开均可用。移除关窗否决后唤回主窗口，GPUI Quit 场景失败。
- Windows 和 X11 的框选共用边界、计时、单次提交及取消。Linux 缺少合成器时实际黑屏，改为开窗前拒绝。X11 经独立进程粘贴 64×46、640×384 两个 PNG，像素匹配，后者经 INCR 8 段。持焦、切出、右键、Esc、3 秒延时与点按取消均在隔离 ARM64 VM 验证。Win32 仅交叉构建及真实类型纯函数验证，删除桌面匹配、隐藏校验、长度或像素格式保护均有反例。不能确认当前桌面时拒绝采集。
- eb2d3f55 独立程序主测 814 通过、46 忽略，其他目标 1 + 2 通过，另显式媒体及安装包夹具 14 通过。严格全特性 Clippy、Windows x86_64 交叉编译与 PE 检查、macOS arm64 本机签名和系统库、隔离启动退出通过。DMG 22,429,337 字节，SHA-256 508b6486b452a034b59f39b75dbeb6614f9f7c3568afaca528f15869de29464c。扩展 2,448 项通过。前一窗口快照 Linux 51d05125 单测 735 + 2 + 1、39 默认忽略。相邻的 macOS 4fc62b70 无默认特性 86 + 1 + 2、1 忽略。av25 真实扩展隔离联调 110 PASS，av26 的第二次文件审批未出现，单独定位并复测。
- agy 第 28 至 31 轮关注菜单失焦、倒计时、Win32 设备枚举、跨站文档的后台页、任务报告分页。修复后增加主动关闭、重定向、接管、晚到的置顶、已撤回权限和旧尝试等负例。没有正式签名、真实麦克风与屏幕授权、实体 Windows 与 Linux 设备、真实账户等价验收。没有使用旧凭据，也没有自动授权外部工具。原有 Anneal 仅复核留档证明。

### #1095 · 资料核对、托盘命令和评审回执（2026-12-14）

- 第 19 批。原生源码树 `43260a15`，扩展源码树 `e652ebaa`，最后的 Chrome 夹具修订 `2dac4b90`。关窗回后台经主窗关闭回调和单实例恢复验证。非 Mac 托盘复用有序投递，保留满通道下的显示、停止和退出顺序。没有状态栏时提示重新打开应用。小猫在窗口外松开也会清掉拖动锚点，菜单未能激活时，操作截图选项会延续显示。
- 主窗口允许逐次核对选中的文本资料。模板来源已停用、资料已撤销、输入或端点已改、收起主窗、换对话及确认超时都不可沿用先前决定。新模板首条消息取消不创建空对话。单独的工具绑定优先于模板投影。外部评审回执须核对记录才能排除，分支附件顺序同步修正。下载只允许双重确认的同站公开文本，拒绝重定向和公式。只读子任务须逐次确认，不能复用父任务权限。
- 负例与删除验证。在原菜单定时器下点击二级菜单后读不到窗口；停用模板来源后旧快照仍能提交，两项最初均失败。主窗续聊原本没有资料确认提示。主窗重名最初得到两个相同的“知识 · 产品报价”，只核对本轮所选项时单选也无法区分。全库仅扫描标题元数据，按类别和规整后标题核对，未选正文与文档 ID 不进请求。扩展仅返回一条同名技能时，旧渲染缺少 ID 标识，改为始终显示其名称主键且不重复标题。
- macOS 独立版主测 831 通过，46 项默认跳过，其他目标 1 + 2 通过。另显式运行 14 项合成媒体、实际推理、截图文字识别和安装包夹具通过。无默认功能 86 + 1 + 2 通过，1 项跳过。全特性 Clippy 按警告即错误执行通过。扩展 2451 通过。生产扩展经 Chrome 159 隔离环境和配对宿主联调，112 项 PASS，进程退出 0。早期并行端口释放用例曾失败，未调时限，原用例独立 30 次及串并行全套复验通过。独立 Chrome 的拒绝代理记录客户端放弃连接，仅该代理的拒绝套接字处理 ECONNRESET，页面、扩展、模型通信错误仍判失败。
- Linux ARM64 756 通过，39 项默认跳过。独立 X11 虚拟机验证托盘、主窗和小猫唤回、透明框选、倒计时取消、PNG 整图与分段粘贴、磁盘写满拒绝更新并保住原数据、释放空间后升级、回退、重装与保留历史卸载。Windows 首次安装使用私有锁，原有非空锁、存量文件权限和创建时间校验未放宽。Wine 下安装、重装、保留数据卸载和 ZIP 校验通过。Rosetta 曾中断，按 764 个唯一名称分批核对，721 通过，40 默认跳过，3 项恢复失败。另跑附件标记时缺少 AttachmentServices。独立文件探针复现创建时间变化，DirectWrite 缺 GetFontSet，不能代替原生 Windows 验收。
- Mac arm64 DMG 22,452,659 字节，SHA-256 `e3151c6229100799db51def6274fcf815ddd89e31975372d1114a3f26f43ac62`。本机签名、依赖和独立进程启停核验通过。换装后逐行核对会话、消息、草稿与偏好，原配对自动恢复。锁屏下只核对扩展目录与既有连接，没有触碰用户页面或推定运行中的服务工作线程已刷新。Anneal 仅核对存量证明回执。
- agy 第 37、39、40、41 轮认可关窗和小猫的源码行为。第 41 轮复核了同名资料，仍不批准全量替换。长期身份、全量设置、远端工具、MCP 及跨会话编排、无人值守、登录态网页、通用上传与二进制下载、全历史原文和真实宿主验收仍有差异。Mac 仅临时签名，尚无正式签名与公证、真机麦克风及实窗连续录制和断流恢复证据，缺 Linux Wayland 和硬件 Vulkan 验证。

### 2.0 发布验收与 macOS 私有会议目录（#1095）

- 发布时同一提交构建独立包、集成包、安装器与扩展。按来源保留原始四个同名包，以基础清单核验八个文件，以总清单核验其余全部下载项。只有草稿中的 23 项逐一通过名称、上传状态、数量与 SHA-256 比较才公开。缺包、重名、篡改、版本错误和摘要命令中断均须失败。
- Windows 目录句柄需共享写入才能发布子文件，目录仍禁止共享删除。DPAPI 外层固定偏移 10 和 13 的合成扰动产生同一组内层字节，改为分别破坏认证记录和封装尾部。托管 Windows 验证原窗口关窗驻留、恢复、显式退出和资源释放。macOS 先在原五秒预算内验证控件所属进程的认证状态，随后独立验证命令。
- macOS 的 Finder 默认隐藏用户资源库。只测试可见临时目录时，无法发现应用写完转写后读取失败。用单独进程和隔离 HOME 设置真实 UF_HIDDEN，旧实现录制导入和转写发布成功，但在读取纪要来源时报告文件权限异常。修复后以合成逐字稿和回环模型走完逐行引用核验、写入、归档及清理。普通资料库、同名其他目录、隐藏子目录或文件、符号链接、硬链接和宽权限文件仍拒绝。测试不使用真实用户内容或更改系统资源库标志。
