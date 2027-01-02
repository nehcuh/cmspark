# 架构熵治理进度

GitHub: #935

## 当前状态

- 既往基线：`48abbdf9`（069/070）；本轮基线：`95729fe2`（v1.14.6）并已合并同步 `origin/main` `38729459`（#986，v1.15.0）；隔离分支：`chore/architecture-governance-071`。
- 既有治理：保留 001–070 批及 #962–#986 结果，不重建已有 conversation-stream、active-runs、生成投影、版本 SoT、fast-gate 和依赖环门。
- 当前批次：071–086 全部完成（前 15 项 + `#986` 合并加固 + 全部待确认项按最佳实践与用户体验闭环处理）；已完成 3 轮独立审查与 3 路新会话 Agent 实测（100% 命中）；Chrome 扩展全量测试 2,202/2,202 通过，Companion `#563`/治理回归全绿，`fast-gate.sh`（0 环 / 1.15.0 / 82 文件洁净门）与两端生产构建全绿；全仓非生成重复函数组由 32 降至 15（-53%）。
- 连续无收益批次：0/3。

## 已完成

### 重启验收加载真实线程模块（#732、#1102、#1103）

[托管重启准备阶段](https://github.com/nehcuh/cmspark/actions/runs/53305907601/job/165081969774)的 9 例在加载真实线程管理器时同时触发 `UNEXPECTED_STORE_IMPORT`。补入线程删除检查点依赖的五条精确模块边，仍从仓库转译真实工作报告、执行证据和脱敏实现。移除这些边会在正常会话种入前失败。不改变未知依赖拒绝、UI 归属、重启或断言，原命令 134 项通过。

### SSE 断行和 Responses 完成事件（#1100、#1104）

- 只按换行字符切分时，单回车结尾的保活注释会吞掉下一片有效内容。将三个分隔符逐字节混用，旧版三个用例均失败。共用读取器现在把回车、换行和两者的组合分别当作一次断行，保留多行内容和跨块中文。
- 只比较参数结束帧时，单个工具完成事件与全体结果矛盾的十例仍能执行。按位置核对已收到的项目类型、工具名、项目及调用标识、参数与结束状态。删去项目完成事件处理，替换目标、未完成标记和迟到分片等用例均失败。单独收到完整最终结果的兼容端继续通过。

### OpenAI 两种流的损坏参数（#1100、#1104）

- 受控 HTTP 服务经真实 SDK 和对话适配器复现 13 个旧失败。将目标 `p123` 的中间数字改为无效 UTF-8，Chat 与 Responses 均错误分派替换字符。单独移除 Chat 中片下标则分派 `p13`。
- 两个 SDK 请求沿用同一客户端和授权，在固定的 openai 6.0.0 流入口复用通用严格 SSE 读取。移除任一入口会让相应坏字节用例误执行。去掉工具分片检查会让错位、悬空、缺参及换标识用例失败。Responses 的最终结果还要与已经收到的参数结束帧一致。
- `llm-wire-protocols.test.ts` 用真实分块响应核对四种格式。坏字节只请求一次、一条错误、零分派。正常分片、合法多字节、缺 DONE 但有终止原因、工具使用量和后续回传均保留。

### 第四轮复核与跨平台测试（#1100、#1102、#1103、#1104）

- 移除解码边界的异常分类，损坏的中间 UTF-8 字节虽不派发工具，却会重新请求。增加坏字节和尾部截断两例，均只请求一次、单条回执、零分派。视觉端点的媒体加载错误只显示固定类别，输入中的私有路径和外层错误文本都不传递。
- 项目被同名替换后，移除审批前的目录身份校验会多显示一份无效补丁。新例要求既不弹出确认，也不写入。原有写入时检查保留。
- [构建日志](https://github.com/nehcuh/cmspark/actions/runs/53304560965/job/165077735374)中的 8 项失败均在本机复现。MCP 观测测试编入真实删除路径和普通对话的前置检查结果，覆盖删除再建与旧观测失效。Windows 测试启动回执用共用的同目录原子发布，移除改名会在文件未关闭前暴露最终路径，见[排查记录](../windows-development.md)。

### 第三轮复核与跨平台测试（#1100、#1103、#1104）

- Anthropic 的三个合法参数分片组成目标 `p123`。仅破坏中间帧，旧实现仍向 `p13` 分派。守住分片类型、块身份和 UTF-8 解码后，完整流只调用一次，畸形流不派发。失败码沿用 #944 的显式登记。
- 初次确认就绑定真实目录和设备、文件号、创建时间。只核对路径会让同名替换目录承接原任务。用临时目录和真实 ACP 子进程检查启动前与握手后，模型审批也核对同一身份。普通目录内容更新不撤销项目。补丁内的 Markdown 围栏由上下文行前缀区分。
- 旧测试恢复空密钥地址时撞上生产防护，临时服务器仍监听。将关闭提前到恢复之前，测试只为自有的空密钥地址声明恢复意图。三组图像调用与诊断回归随主测试运行。Windows 控制器回调时序和测试环境变更见[排查记录](../windows-development.md)。

### 第二轮复核的负例（#1100、#1102、#1103、#1104）

- 旧实现允许切成暂不读环境密钥的协议，换址保存后再切回。换址检查改为直接看可继承的凭据，保留显式 CLI 授权。移除该检查，带或不带版本号保存都能把旧密钥引向新地址。两条 HTTP 200 坏 JSON 负例验证异常不回显密钥，两个已结束的 Anthropic 工具流不能追加参数。五项失败均已转绿。
- 创建计划时拒绝把固定引文与多来源放在同一条条件。否则重复引文按规则去重后无法满足，且已占用唯一计划。修正为两条独立条件后原对话可立即重建，预览保留两条要求。
- 真实子进程验证初始化、建立会话、恢复、连接与命令行回退。移除项目和对话代次检查，任务仍可能在等待期间换目录、回收或同名重建后发送，旧批准还可写入。模型和用户界面均核对 ACP 开关。撤销、停用、接管和审批中磁盘变化均拒绝。
- 原始输出进入统一补丁读取器，保留 HTML、行内围栏和尾空格。多段结果不取前缀，删除末行保留上一行自己的换行。移除文件回执关联会使迟到的广播清掉新请求，写入中断用例同时核对已写入、失败和未处理清单。
- 175 个 Companion 测试文件通过 2,030 项，本机跳过 16 项。扩展 2,401 项通过，根目录与打包合同 77 项通过。两端生产构建和实际扩展的编程对话验收通过。托管全量和正式标签分别核验。

### ACP 审批与文件核对（#1103、#1104）

- 原始失败涵盖截断补丁、覆盖用户刚创建的文件、丢弃修改、选目录时替换草稿、选择提案或审批期间换项目。共享 `readUnifiedHunk` 按两侧行数消费，移除旧的宽松读取器。去掉完整性校验会使截断回合在正常结束时出现可应用文件。
- 预览和写入共用文件预检。移除整组预检会先写入排在冲突目标之前的文件。移除单次审批与实际分派的绑定，在确认之后清空项目或改写文件仍能执行。模型发起、已提议和界面启动均在子授权前后核对项目。真实 Chrome 的选择器用例覆盖编辑、编辑后撤销和未修改三种情况，后者仍只启动一次。
- 52 个相关 Companion 测试文件中 720 项通过，12 项平台测试在本机跳过。Chrome 扩展 2,399 项通过。旧的拒绝预览样例从独立的 `+ok` 换成完整补丁，继续验证错误归属不询问、正确归属只询问一次。

### 协作证据和摘要复用（#1102、#1104）

- 复现同一行换两个编号和两段引文后被计为两个独立来源。保留匹配记录的摘要指纹，未知来源的自报分组不能增加票数。删除记录指纹会漏过跨站镜像，删除来源限制会漏过同一工具自报的多个来源。
- 永久删除和回收站清理在写入索引前共用一次来源核对。若仅凭旧指纹保留验收，已删去原始回复的任务会重新通过。保留有效报告删除后仍能继续的正例。确认后重新核对父子权限、只读策略和 MCP 传输授权。移除末次核对会让等待中撤销的工具继续执行。
- 去掉冷启动直接拼入旧交接的路径。镜像清理和进程重启后按现存原文重提取，否则新的接收方可能收到上个接收方生成的记忆。同一作用域的完整前缀仍免提取，新增分组只提取增量。相关 33 个 Companion 测试文件共 442 项通过。

### 系统托盘图标（#1106）

- 应用标识升级后，菜单栏和系统托盘还在绘制旧的节点图。原有品牌测试甚至禁止生成器使用 Mini。这是漏查真实消费者造成的回归。
- PNG 和 ICO 由静态图标生成器复用 Mini 并叠加状态，删除原节点几何、自写 PNG 编码及覆盖资源的桌面预构建步骤。Swift 直接复用浮窗已有绘制函数，初始显示和更新都用状态角标。
- 两次独立的本机开发构建产生相同 SHA-256，已同步开发桥及测试的固定值。正式打包仍使用构建时注入的签名产物指纹。
- 恢复旧绘制或只改安装器会让品牌路径和像素测试失败。三种状态、六个尺寸下实际 Swift 图形与导出图的轮廓交并比最低 0.988，测试保留菜单动作、状态颜色、形状与透明角检查。

### 1.18.0 集成验收（#1104）

- ARM 验收实际运行 12 个设置用例，旧计数只接受 11。校正总数并核对取消数，保留同地址和换地址两条凭据边界。删掉其中一条会使总数校验失败。
- Windows Mini 在调试端口写出后握手超时。现在在原发现预算内用真实浏览器返回的身份核对主机、端口和路径，保持单次握手、输入、焦点及选区断言。去掉核对会放过错误端点，超时根因仍未确定。托管 Windows 已通过新检查。
- ACP 历史的四项测试曾在还原面板可见性时报 `codingVisible is not defined`。测试现在同时读取实际 JSX 及其可见性绑定。切换会话后、effect 运行前旧面板必须立即隐藏。只判断开关会使新增负例失败。两个验收脚本测试文件共 134 项通过。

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

### #1087 · 工作台与快速对话（2026-12-12）

[实图](../design/desktop-1087/index.html)使用隔离合成数据。扩展沿用 tokens、现有 SVG 和组件，Quick Chat 保留现有模板与操作入口。扩展 2,346 项通过，快速窗口相关 141 项通过。两端生产构建、版本锁步、架构与 fast-gate 通过，Companion 现有生产依赖审计报告 4 项中等风险。原工作台测试沙箱最初拒绝图标模块，改为只加载该真实模块后全量重跑。换回基线 ChatView 时单行高度断言失败。Quick Chat 的 28 个宽度 × 2 种指针模式无操作溢出，去掉标签压缩会在窄窗复现。非作者复核后补充宽屏导航约定与展开、收起动态提示。

移除视觉改动会重新引入窄窗操作溢出和消息空行。此轮验收未覆盖 Windows 或 Linux 原生界面、系统输入法候选或实际帧率。

### #898 · #391 · 提示词复用与任务复核（2026-12-12）

- 权威实现及消费路径已登记到[工程实现清单](../architecture-inventory.md)。沿用站点上下文服务、模型适配器、线程临时镜像、续跑内核和桌面终态协议。[实验方法](../superpowers/specs/2026-11-24-prompt-cache.md)给出复现命令、开源对照与分词实验。仓库未收录用户的请求记录、模型路由或用量汇总。
- 负例与修复。旧版同站换页时无法保留固定说明。两个真实请求夹具复现跨轮同名调用的回填、隔离错行。流式快照 11、15、15 旧版累计 41，按尝试结算后为 15。重试无用量记为未知。受阻项、缺清单、收口仍调用工具和中途退出等负例分别拦截误报和预算漏记。Chrome 重开按持久化清单复核。强制在汉字的第一字节后分块，浮窗 HTTP 测试旧版 4/5，使用流式 UTF-8 后 5/5，ACL 与派发断言未改。
- 协作评测固定 9 个逻辑任务，并发 1、2、4 各 10、6、4 波。每组实际启动与回收各 10 次，注入失败 1 次，重试 1 次，重复启动 0 次。各波磁盘重载后逐项验证，最终 9/9 通过。错误执行归属被拒绝。0 次模型调用，结论限于合成调度与复核。
- 两端类型检查及生产构建、架构依赖与界面规范通过。Chrome 扩展 2,354/2,354。Companion 定向 258/258。全套三批合计 10,410 通过、193 跳过、7 失败。#571 两个 UI 目标初始前台校验未成立，汇总也未交付，系统同时报告 axTrusted=false。工作区选择器夹具需要完整 Xcode，本机只有 Command Line Tools，独立补编其余 Swift 与 C 夹具。#705 和 #725 的 3 个终端测试要求托管 GitHub Actions。没有改变系统权限、模拟 CI 标志或放宽断言。快速门报告 Companion 生产依赖仍有 4 项中危，扩展 0 项。
- Deletion Test。去掉统一结算会把预算和报表重新分散到正常、重试、异常路径。用调用编号代替持久化行会破坏回放与隔离。删去重复读盘和二次参数解析后，图片与历史仍来自同一快照。删除终态汇总会让后续释放帧覆盖未完成提示。按模型复用当前请求内已序列化的工具定义作比较，不增加存储提示词的第二份缓存。

### 2027-01-01 · 清理评审输入与语音原型

基线 `a6ef4d30` 的 Git 文件共 118,906,310 字节。核对原件后，移出 276 个临时评审输入和日志、6 个早期任务与调试文件，所有文件都能从[原提交](../audit/reviews/README.md)取回。#502 的五份回执与评审归档在一起。保留测试用补丁、明确封存的压缩差异、模型清单、历史裁决和生产生成源。两份语音试验页从 Plasmo 的自动入口移入 diagnostics，保留类型检查与手工复测方法，构建后 tabs 下唯一语音页为 voice-permission。

`node --test scripts/tests/source-footprint.test.mjs` 按 Git 对象计算体积，避免 CRLF 影响。拿走忽略规则时四个生成物样本全部进入候选，恢复后两项通过。W1e 回放 14/14，两端生产构建、UI 检查、版本锁步和架构检查通过。删除两份诊断源码会丢掉旧报告的手动复测方法，所以只移走自动入口。移除旧差异文件不会改变生成器、运行时或回归夹具。

### 2027-01-01 · macOS 完整应用压缩

`make package-macos-compact` 走 `package.sh` 既有运行时与架构检查、`create-dmg.sh` 既有签名与应用核验，再使用系统 tar 的 XZ 模式。标准 ZIP、DMG 入口和发布守卫保持原样。基线 `a6ef4d30` 在独立目录归档 Unreleased 作为开发测量，无发行标签。arm64 便携 ZIP 为 150,625,420 字节，签名应用的紧凑归档为 88,753,936 字节。两者封装不同，均含完整运行时与离线 Office。体积目标只适用于紧凑归档。

新路径实际解压比对完整文件树和链接，并验证签名。移除解压校验会漏掉文件篡改或错误宿主链接。另测签名失败与超限后不覆盖旧件。压缩、语音包与快速门合同共 69 项通过。

### 2027-01-01 · #1087 / #1092 · Mini 与工作台视觉

沿用扩展、Quick Chat 和设置已有消费者，按 [设计约定](../../DESIGN.md) 与 [Operate 简报](../../.impeccable/briefs/sidepanel.md) 更新。静态 Mini 源图来自本项目 Rust 版本，平台尺寸由已有 sharp 依赖离线生成。Swift 悬浮 Mini 保留悬停表情，托盘仍显示实际运行状态。移除旧应用图形的生成分支后，托盘 18 组颜色与尺寸对照仍通过，最低轮廓 IoU 0.894。旧比较脚本依赖已改名的 Menu tag 注释，现只截取顶层绘制函数。

320 × 480 的多项回执原先只给设置表单留约 156 px，收紧头部和回执排版后，四档宽度的可滚动表单区域均至少 190 px。去掉共享配色的投影会让九项隔离界面测试找不到依赖，沙箱仅放行这个纯数据模块。扩展 2374/2374，Companion 设置及快速对话 105/105，工作台宽窄屏、侧栏、快捷对话、设置路由与 IME 合成事件通过。两端构建和架构门通过，Impeccable 变更检测返回空列表。测试使用隔离数据，未替换用户正在使用的程序。

### 2027-01-01 · #898 / #1102 · 提示词与跨轮统计

直连 OpenAI Chat 旧请求缺失会话亲和字段，新增测试先失败。对官方端点的聊天和 Responses 使用同一线程键，伪域名、代理路径和中继均不发送。手动选择的技能索引放在随查询变化的资料之前。新数据目录只复制了顶层内置技能，旧代码的两次规则拼接都可能拿到空列表。现在读取随包的三份规则，由适配器在最后追加一次。对照含同名可写目录和伪造 SKILL.md 的场景，确认不会把它提升到规则位置。

把对照范围从一次 run 延长到同会话下一轮。仅保存三个摘要，保留原有线程镜像容量和清理时机。移除这一步会使下一轮用户请求始终标记 first。接收方变更、同线程重用、镜像失效、读写缺报与重复 usage 已覆盖，定向 225/225。受控请求使用传输夹具；本轮没有供应商账单或真实流量，不能推算线上命中率。

### 2027-01-01 · #1100 · 四种模型消息格式

`llm/protocol.ts` 由 Companion 持有，扩展消费生成投影。设置、CLI、模型中心、视觉、翻译、活动图像与模板归纳保留格式。沿用 `createProvider`，复用 Responses SDK 和 Anthropic 的 SSE 分帧，新增 Gemini 原生内容与工具转换。协议显式非法时拒绝，原 Chat 默认值与既有工具特例保留。切换接收地址不会把旧服务的已存密钥和网关头带给探测。图片探测键包含协议。

本机回环 HTTP 夹具核对四种地址、鉴权、单次请求、图片探测、SSE、工具结果和取消。删除 Gemini 的实时签名桥会使第二次请求不再携带原签名。移除协议键会错误复用另一个格式的图像能力。删除独立预设事件绑定会把 API 预设当成纯模型按钮。扩展全量 2374 项、Companion 相关 287 项、两套设置界面点击、版本检查和 1015 模块依赖图通过。没有使用真实云端密钥或计费请求。

### 2027-01-01 · #1101 · 可选 TinyASR 语言包

复用语音模型下载、设置鉴权、磁盘预算、会议排队和会话生命周期，六个包和十种语言用同一目录生成侧栏投影。删除语言过滤会让显式错误语言到达解码器。移除独立运行时分支时，无 whisper-cli 的听写与两段会议不能识别。删除独立清单或摘要复核时，等长损坏文件和测试清单替换负例失效。删除选中包不能触发浏览器听写。连接错误在收到响应前最多重试两次，证书、地址、取消、内容和完整性失败不重试。

[复验输入](../superpowers/specs/2027-01-01-tinyasr.md)包括十种语言的本机合成短句、两段会议、中途识别、最终结果、简繁、静音、错误、恢复及取消。真实模型 6/6 项，正式下载器已从固定快照取回普通话包并验为就绪。扩展 2376/2376 项和两组 Chrome 设置操作通过。未借此推断真实会议的错误率。

### 2027-01-01 · #1100 · 旧客户端与密钥归属

全量回归发现两个隔离执行环境没有引入真实协议函数。补入同一来源后，维持旧的配置修订、草稿冲突与 ACP 并发断言。旧客户端省略修订号而尝试把掩码密钥带到不同服务时，写入层原有的拒绝现在也会送回可识别的错误。原有测试同时更换地址并要求保留密钥，改为分别核对同地址保留、异地址拒绝或清空，以及用户显式提供新密钥的成功路径。受拒的复合请求连同信任域一起保持未写入。相关测试 214/214。

### 2027-01-01 · #1102 · 依赖、验收和有界补证

保留父线程的唯一计划、Board 交接、工具归档与 L2 授权。输入修订按预期版本更新。检查点绑定本分支输入修订和直接上游验收产物，父级变化逐层失效。写资源在建议窗口和实际绑定两处排他。等待确认时上游发生变化也会拒绝过期操作。版本条件通过成功读取行核对同一执行的引文，归并同源，反证不依赖评审主动引用。回收、计划、状态和延迟汇总避免继续分发已失效的报告。

删除版本检查会让旧的绿色测试结果阻止补证并造成误接受。去掉输入指纹，上游重新通过会让合并结论错误复活。去掉二次检查，确认期间发生变化的任务仍能执行。删除模型侧分页，32 项长任务的状态 JSON 会被通用工具上限截断。定向 215/215，依赖图 1020 模块无环。[可复验比较](../superpowers/specs/2027-01-01-context-cooperation.md)在独立数据目录使用确定性回执，工作线程真实绑定、回收和重载，未调用外部模型。

### 2027-01-01 · #1102 · 上下文、摘要和实际缓存读取

定向 122/122。移除临时镜像或修改历史、可用工具、接收方都会重新整理。删除前缀核对会把已编辑内容再次带回。取消调用分组或消息标记，引用归档提示的真实问题和图片可能丢失。取消按请求合并和有效数对筛选会重复计量，或把缺报显示为读取零。单独问候与“继续”不产生额外评估。

本机 Node 22.23.4 离线样例，Chat Completions 续轮的工具和上一轮输入共 87,139 字节完全相同。裁剪对照为 802 行，200 组用户、助手调用、工具结果和助手答复，首尾另附系统与最后问题。两版都从估算 101,553 个 token 减至 8,182，移除 741 行。一次预热、八次交替计时的中位数从 639.18 ms 至 2.36 ms。这里只测裁剪函数。可重复字节、摘要调用节省及供应商缓存实际读数应分开解释。

### 2027-01-01 · #1102 · 主对话复核与可见读数

把协作检查点从普通会话更新、重新加载和 SSE 推送中移除。面板只在查看和刷新时由 `cooperationPlanSnapshot` 生成依据。删除绑定会串入旧执行的响应。删除服务端投影会把历史结果和进程号带回索引。删除来源检查会在原记录被改动后继续展示评审。删除侧栏清理会让已撤回的摘要重新出现。定向 243/243，依赖图 1,026 个模块无环。Chrome 验证 320、390、760、1000、1440 五档，覆盖版本不符、来源、缓存缺报、失效、反复刷新、Tab 和 Escape。Impeccable 检查未报告问题。

### 2027-01-01 · #1102 · 有界工具声明

原 16K 窗口下，一句话加上默认工具目录在第一次请求前就已溢出。沿用 `isToolAllowed` 与批量声明共用的判定，复查可见工具、当前 MCP 选择和只读权限。移除声明快照会在同批次执行尚未提供的工具，移除实时交集会在撤销后执行，删除启动时的窗口判断则退回首次溢出。定向 287/287，包括真实服务端选择规则、冷档回查、作用域拒绝、临时重试和大窗口对照。修正旧巡航夹具只替换单次检查的做法，在内存中对声明和执行注入相同配置。

### 2027-01-01 · 扩展图表产物

按 [ADR-009](../adr/009-mermaid-rendering.md) 保留唯一的渲染器和双层净化。原始构建 a6ef4d30 为 65,671,468 字节。去掉独立入口后，每个大页面内联一份代码，侧栏单个脚本达 5,888,381 字节。保留该入口后，侧栏和工作区共享 3,424,713 字节的文件，扩展共 14,711,737 字节。浏览器用发布版两个入口离线各验证普通聊天不请求、包含图表时一次请求、五张有效图和一份无效源码。扩展测试 2,378 项通过。最终数字随本轮后续功能更新。

### 2027-01-01 · #1103 · ACP 轮次边界与权限

[范围与取舍](../superpowers/specs/2027-01-01-acp-continuity.md)。先用实际 NDJSON 子进程复现 18 个失败。没有回合过滤时，原结果混入用户、另一会话、未知事件和结束后四段文字。撤掉同步收尾会让同一数据块的迟到帧通过。去掉选项、对象版本或工具编号检查会把单次人工确认错误地交给另一请求。移除停止原因判定后，不完整的补丁仍可进入应用路径。现按启动请求绑定确认通道，原生连接保留独占，停止仍由 `transitionToClosed` 归一化。更新两个调度器摘录测试，传入真实的可选执行上下文。受控原生对端提供工作区内的独立样例与单次选项，仍须真实拒绝。ACP 回归 597 通过、11 跳过，依赖图 1,030 模块无环。

### 2027-01-01 · #1103 · 会话接续和原进程退出

原路径在 7 条续问验收上全部失败，长输出截掉新问题。修正后只保留最近至多 64 个可核对的进程内接续目标，不保存登录信息。删除连接指纹或上一问答的核对会让错误记录进入新轮次。删除 EOF 收尾会使本机 Kimi 的下一轮看不到上一答。删除退出占位会造成进程重叠。独立程序及受控对端见[复验步骤](../superpowers/specs/2027-01-01-acp-continuity.md)。ACP 相关回归 608 通过，11 跳过。

### 2027-01-02 · #1103 · 编程交接、草稿和完整预览

- 负例覆盖晚到的回执、工作区切换、草稿改回同一文本、中文输入法按回车、断连和取消。首次选中对话与存储回调在同一 React 批次里竞争时，浏览器复现了初始选择被清空。在 reducer 核对选择版本后，手动入口 42 项及工作区矩阵通过。撤去版本检查会退回旧选择。去掉接收方或父会话检查会使无关终态清掉草稿。
- 真实 WebSocket 钩子和浏览器内隔离传输验证了完整末尾、逐次拒绝、一次只挂载一个确认框、仅当前存活记录允许点击复查。删除孤立的 `CodingSessionShell` 和旧弹窗输入。两入口共用 `CodingAgentPanel`。`CodingFollowup` 负责编辑，传输与归属只由 `coding-operation-send` 和 reducer 处理。不会把原稿传给会话索引、日志或普通聊天。
- 24 文件补丁复现五个失败，包含第 21 个文件起未预览、空选择意外应用全部及批准过程中替换发起人、工作区或内容。移除 `acpPatchReview` 的执行前复核会使修改后的内容进入写入。工具和面板复用同一预览，完整内容仅用于确认。未交付、已取消、非零退出的结果不提供补丁。交付路径测试覆盖真实对端和多个受控子进程，见[核验方法](../superpowers/specs/2027-01-01-acp-continuity.md)。
- 扩展 2,388 项通过。ACP、计划与 L2 共 690 项，通过 679，跳过 11。架构扫描 1,034 个模块，两种依赖环均为零。Impeccable 对本批修改无命中。

### 2027-01-02 · #1100、#1102 · 模型切换与自动推荐

旧的签名测试包通过扩展切换到第二个回环服务后，Responses 正确到达新地址，但技能排序仍向启动时的 Chat Completions 地址请求两次。三入口回归在修复前也录到五次发往旧模型的请求。删除提示与通知之间的重复排序，三入口统一调用 `resolveTurnSkills`，只缓存当前轮的自动命中。撤去本轮模型参数会重现接收方错误。撤去候选核对会接纳模型虚构的技能。删除统一入口或另行匹配会被 078 负例检出。

聊天、上传、重新生成、站点上下文、手选与并发覆盖共 310 项通过。设置草稿回归要求更换服务时提交对应密钥，旧掩码保留原配置并返回可操作的错误。架构扫描 1,034 个模块，静态及动态依赖环均为零。

### 2027-01-02 · #1100、#1101 · 设置中的接收方与语言选择

- 两个设置页删去独立维护的型号候选，使用已有目录并按协议和地址筛选，未知中继仍可手填。扩展和本机设置页均通过真实浏览器测试。删除地址检查后，手动换地址会保留旧地址的输入。若取消密钥编辑对地址的关联，另一窗口的更新会使未保存密钥与错误地址组合。地址规范化、冲突先后顺序、同次填写新密钥和空输入无回执均有回归。
- 浏览另一个语言包时，当前选择和就绪状态继续显示。去掉状态行会使 320 像素设置页无法区分正在查看和实际使用的模型。检查只有点击切换才向服务端发送激活请求。真实浏览器通过。
- 扩展 2,390 通过，设置与协议的 Companion 回归 42 通过。更新 806 测试的源代码提取范围，仍使用生产者与实际消费代码。扩展设计检查没有报告问题。架构 1,034 个模块无依赖环。

### 2027-01-02 · #1102 · 协作状态和审计归属

- 签名包中一次 `cooperation_status` 被显示为浏览器操作。现在只在本轮全部为浏览器工具时使用该标签，单独查询协作状态和混合调用分别显示。分页传入全轮数据，审计展开后按钮显示收起。
- `FleetStrip` 唯一挂载位置是 `FocusBand`。删除旧的内嵌列表与重复的停止逻辑，详情由 `App` 里的 `FleetWorkerList` 提供。两个入口共享 `useScopedRunBusy` 的可见范围、当前执行标记和停止请求。没有运行或父会话归属时不能从这两个入口发出全局停止。
- 真实浏览器的反例中，旧快照或暂停中的同级线程会遮住正在运行的子任务。删除模型执行标记的优先判断会重现该问题。320 像素宽度下验证进入、退出、焦点恢复和拒绝确认不发请求，确认后仅携带当前运行编号，其他运行的活动不会点亮状态条。扩展 2,392 项通过，五种尺寸复验通过。

### 2027-01-02 · #1100、#1101、#1102 · 解包与真实扩展

用[签名包回归](../superpowers/specs/2027-01-01-model-protocols.md#解包后的复验)对照两次构建。早期包在首轮就无法找到协作查询的审计按钮。把界面与计数断言从对照实验单独拿掉后，第一轮仍有两次排序，换地址后旧地址拒绝两次请求。若只观察主模型最终文字，上述错误均会漏过。

`cbd69245` 通过完整断言，包括四种格式连续切换、工具回传、审计开合和合成缓存读数。带普通话听写和不带听写两种调用都通过。扩展独立包和应用内文件逐一相等。主面板与工作区分别加载一份 Mermaid，均通过五个图和一个回退样例。

### 2027-01-02 · #1100 · Gemini 预设和采样能力

旧预设会选中已重定向的 2.5 Flash。两个设置页面和发请求的生产代码现在共用型号目录、思考参数和采样判断。删除对官方服务的识别会把弃用参数交给新型号，或让同名中继丢掉有效的温度零值。删除对旧名称的处理会使兼容配置得到错误的模型参数。2.5 Flash-Lite 的预算也需和新型号的档位分开核验。

修复前，独立的服务请求测试和两套设置页的浏览器测试均在型号检查处失败。修复后通过，连同主模型、配置版本、输出预算及翻译定向 120 项，扩展全量 2,392 项。见[参数依据](../superpowers/specs/2027-01-01-model-protocols.md#gemini-预设和能力)。

### 2027-01-02 · #1102 · 派发审批与桌面状态

签名包 `eea9ddb3` 的实测中，两个只读子任务及一次补验均触发桌面操控通知。第一次审批同时出现两个确认台，且首屏只能看到参数编号。现在自动聚焦由后台的既有规则处理，侧栏删去重复开窗请求。把待审批的动作重新当作桌面活动，或在侧栏再加一次开窗，真实侧栏钩子测试会捕获错误的提示或多发的请求。桌面操控通知需要实际的运行任务。普通审批、手动打开与后端的权限检查保留。

计划派发的预览直接来自已锁定的任务。删除授权前填入目标的步骤，伪造的调用者目标会代替已保存的目标。删除默认名称的条件判断，自定义名称将被覆盖。上述回归与等待调度共 74 项通过。扩展 2,393 项通过。浏览器补测了拒绝、焦点、窄窗及 ACP 草稿。

### 2027-01-02 · #1102 · 切换证据版本的浏览器回归

[解包后的两页回归](../superpowers/specs/2027-01-01-context-cooperation.md#从签名包复验一次补证)沿用 `packaged-panel.py` 的进程、签名、配对和模型收发检查，只增加合成页面和回合。旧包 `eea9ddb3` 未显示「启动子任务」，实际打开两个确认台。`42ac61aa` 在同一台 Mac 上连续三次通过。撤去工具返回和版本检查，仅验证最后的回复，模型宣称通过的旧报告也能得到相同文本。脚本分别核对工具读数、后端单项判断、计划汇总和侧栏显示，且不保存密钥或真实用户资料。

### 2027-01-02 · #1102 · 锁定确认台展示的工具

- 重现三项失败。省略工具时，预览未列出实际可委派的交互工具，父线程稍后放宽时还能扩大默认范围。任务包写回替代列表或 MCP 通配符，也能让子线程获得确认之外的工具。`plannedApproval` 使用已有的 `computeWorkerWhitelist`，在颁发凭证前列明并绑定当时的具体名称。`plannedSpawnCheck` 在派发与绑定时都检查当前范围。删去最后的交集会再次留下多余的导航、点击和 MCP 通配符。删除审批前的展开会让之后才出现的 MCP 工具进入范围。
- 删除准入层内另一份拼接代码。预览显示输入、条件、引用原文和版本。按原次序显示全部行，保留未知字段、重复字段和超长内容。控制换行和方向的输入按转义字符显示。审批结果仍只关联确认编号，页面不从显示文字重建参数。
- 相关 Companion 236 项、扩展 2,394 项、五种尺寸的协作复核通过。架构扫描 1,034 个模块，两种依赖环均为零。Impeccable 没有报告问题。

### 2027-01-02 · #723、#1102 · 连续批准时的旧窗口

- 真实扩展的两页复验间歇性缺少第二个确认台。记录 Chrome 的窗口操作可见，第一次 `windows.remove` 成功后 5 毫秒，`getAll` 仍返回同一个窗口，`get` 和 `update` 也成功。第 8 毫秒才收到 `onRemoved`。第二次确认仍在等待，窗口已经消失。
- 在相同的事件顺序下，旧代码从窗口列表和存储编号两条路径都认领了正在被移除的窗口。现在由原窗口管理器在移除成功与事件到达之间排除该编号。删除这段检查会重现两项失败。异步查询还需排除查询发起时正在移除的编号。移除失败、显式收起、焦点过期和归属不符仍按既有规则处理。
- 扩展 2,398 项通过，类型检查通过。打包测试在确认窗口所有者所处标签已加载后独立核对 Chrome 窗口数量及预览全文。

### 2027-01-02 · 本地交付核对

- 源码分支 `codex/provider-voice-workspace`，归档源提交 `67a0919c`。临时目录从此提交导出，在临时仓库标出开发快照并运行打包流程。正式仓库保留 Unreleased 和原发布门。未打标签，未发布。本机和打包源码版本均以 `companion/package.json` 的 1.17.1 为准。公开维护标签 `v1.17.2` 指向 `4d515b82`。
- arm64 的 `app.tar.xz` 为 88,204,556 字节，SHA-256 为 `1b3d5e1c6514c6c858798b10c7a97a96898144be599e775c4286d5f72269d3c6`。独立扩展为 4,645,533 字节，SHA-256 为 `4789f4a8a37de82a69f04823242ba496fd16a480ea2e978f186b0c350cd303db`。从交付目录解包后深度签名校验通过，应用和复验对象逐文件相同，解包后的独立扩展和内置扩展相同。应用内普通文件合计 403,149,762 字节，扩展 14,768,203 字节。没有把依赖安装目录、Git 历史或按需下载的模型计入源码上限。
- 在 [#1102 的两页场景](../superpowers/specs/2027-01-01-context-cooperation.md#从签名包复验一次补证)连续运行十次。三十次审批均在当前窗口显示与服务端逐字相同的内容。旧测试记录都只通过 1/2，补验一次后均到 2/2。合成模型的四种请求、辅助排序、工具记录和普通话听写通过。六个本机语音包共十条样本均返回预期内容。Kimi Code、OpenCode 在本机模型下各验证一次跨进程接续。工作台和侧栏各加载一次图表资源，各验证五图和一次源码回退。
- 扩展 2,398 项通过。根项目在 Mac 上跑 49 个测试文件，915 通过，14 跳过，另两份需要 Linux 或指定远程环境的文件未计。架构扫描 1,034 个模块，无静态或动态依赖环。
- Companion 最近一次全量 10,769 项，10,561 通过，201 跳过，7 失败，无取消。`computer-ax-native-571` 三项的前置目标未就绪，系统报告 `axTrusted=false`。`desktop-native-thread-metadata-476` 的工作区选择器缺 XCTest 产物，本机只有 Command Line Tools。该文件另一项及 `terminal-tail-native-725` 两项分别要求 `TERMINAL705_REMOTE_GHA_REQUIRED` 与 `NATIVE725_GHA_REQUIRED`。早先锁屏时另有界面超时和取消，桌面就绪后的整套复验已消失。单独排除以上三份文件及 `desktop-native-macos-480`、`desktop-native-mcp-476` 后跑 884 个文件，10,549 通过，201 跳过，零失败。

### 2027-01-02 · #1105 · 单次后台窗口

- 入口与执行沿用侧栏、认证连接、`chat.create`、原工具审批与标签队列。后台页使用单独的单次权限，普通静默标签仍走原清理路径。过期、失败、成功分开显示。历史记录只保存任务类型，不保存可复用的开窗权限。
- 真实负例包括切换用户标签、移走任务标签、停止、接管、跳转、验证浮层、隐藏输入、敏感字段与断线重连。真实 Chromium 和本地服务共 102 个场景。日用页输入期间核对焦点、光标和页面内容。模型收包未出现日用页标记。早期点击工具仍有快照编号可选项，展开完整声明后才发现。删除专用投影会使声明检查失败。
- Deletion Test 在两套编译副本逐一移除校验。Companion 去掉请求字段限制、原连接校验、运行代次或标签绑定，`task-window-1105` 各有失败。扩展去掉主框架、文档、一次性标识、重复调用、窗口焦点或写入前的窗口复核，`task-windows-1105` 分别失败 6、6、1、1、1、3 项。旧文档即使被事后拒绝也不应消耗当前文档的权限。预先用旧文档尝试同一个许可，补齐了这个反例。没有在日用配置运行删除实验。
- 本批在 Node 22 上对 Companion 的 273 个相关测试文件验收，3,512 项通过、37 项平台跳过。Chrome 扩展全量 2,431 项通过。额外运行 ACP 托管验收脚本测试 134 项。浏览器场景使用服务端限定的工具请求与隔离配置，未验证所有系统的窗口管理、真实账号和任意站点行为。
- `df310d34` 的打包版在授权页与嵌套验证码标签下仍发出 9 次模型请求，可以点击遮挡或裁切的按钮。新版本在对应初始验证页零请求，中途出现授权或验证码会转交用户，遮挡和视口外测试页的按钮无副作用。后台读取排除可编辑草稿和选项值。发送回执延迟后切换对话，原先会留下可按普通模式发送的文本。新增真实侧栏切换，分别核对成功、发送前拒绝和等待期间改稿。
- 同一认证连接下两个会话使用同一模型调用编号，旧版把前台内容交给后台模型。合成收包验证修复后只收到本任务页面，普通标签恢复继续使用原工具编号。分支重试也曾丢失单次限制，修复后原消息和回复的重试均产生零次模型请求。在编译副本分别移除分派编号隔离、保留前缀或分支标志，`ws-tool-forward` 和 `task-window-1105` 各命中相应反例。
- 多进程测试时协作时钟用例偶现 176 毫秒耗时。控制事件循环停顿 120 毫秒，在 `a08e85e2` 和新实现均先观察到 100 毫秒等待截止，再收到原定 10 毫秒回执。改用 Node 测试时钟，逐毫秒确认结束前收集次数为零，结束后只收一次。生产等待上限不变，原超时反例独立保留。
- `28b03e9b` 仍接受只在提交按钮属性中给出的授权文案和相邻元素提示，单元素查询还能读到自定义编辑框。新用例覆盖分散提示、动态提交按钮、第三方登录、带角色的输入框和下拉框、折叠区、可穿透遮罩及嵌套遮罩。验证、正文和控件清单在原文档的同次注入里取样，原有读取来源核对与脱敏仍在执行。
- 让原任务文档在收到真实的写入许可后暂缓交付，随后停止或重连。旧打包版两次都写入 `sample`。针对原文档撤销后，两个场景均保持空白。删除传输中许可的撤销，扩展在停止、切入、分离和断连四个场景均失败。不能据此承诺撤回已经执行的操作。
- 流式响应期间切成只读后，旧版重复五次权限失效并附加配置报错。调用仍须通过当前运行校验。失效后由路由为当前执行报告一次原因，模型请求计数与页面操作计数均不增长。
- 在 `a2a3d353` 上，隐藏的同名字段能盖住表单提交地址，中文和英文验证提示跨元素时漏检，普通标题 `Design inspiration` 又会误停。改用浏览器原生表单属性，按可见文字和词边界匹配。控件读取同时排除关联列表的选择值，点击排除伪元素遮挡。临时 Chromium 合成页两组对照分别由 69/110、7/14 提高到 110/110、14/14。仓库内保留七个新增端到端场景，在正常路径同时验证误报、表单提交与选项隐私。
- `b1e2d0e4` 打包版在二步验证页仍请求模型 9 次，标签和子元素能间接激活隐藏提交，变换后的整页遮罩下也会触发点击。修正后验证页零请求，间接提交、带其他提交目标的嵌套按钮和遮挡下点击均拒绝。右下角的小型固定装饰不影响普通表单。对无法可靠定位的变换伪元素保守停下，可能拒绝部分正常操作。182 项合成对照通过。在临时测试副本中单独删掉变换、边距、两步验证、数字码、转交点击及上层按钮目标限制，72 项相关用例分别失败 4、1、4、4、18、12 项。
- `0b282139` 在收紧权限后，队列中的点击和已许可但尚未交付的点击仍可落到网页。通过真实路由和标签队列，分别在这两个时段改成只读、撤销点击权限，四组动作计数均由 1 变为 0，许可未变时仍为 1。复用原连接的单次完成回执，在线程索引提交、归档、站点策略改变或运行取消时立即撤销。停止和终态回执不能互相覆盖。生产扩展暂缓交付许可并撤销工具权限后，输入框保持空白。删除终态回执、线程观察、站点观察、取消监听、工具范围核对，各有 9、7、1、1、1 项失败。
- 原生表单可以和控件分开。`0b282139` 对 21 项核对漏掉 8 项，登录表单与外部输入框关联时模型请求 9 次。修正为 21 项通过，该页零请求。普通同站关联仍成功。删掉原生表单归属或相关字段集合的核对，136 个临时用例分别失败 28 和 9 项。另将只在原范围内收缩的下划线与移动、放大遮罩分开，扩展合成网页对照由 241/246 变为 246/246。其余复杂变换仍保守处理。
- `8b916b85` 开窗确认尚未处理时改为只读、收紧工具清单或改变站点授权，旧批准仍能保存域名，下一线程会跳过确认。在临时配置重放三种情况并以停止作对照，修正后待确认数和失效线程占用均为零，迟到批准未写入，下一线程均需再次确认。无关确认不受影响。合法勾选记住当前站点时，同一任务从未开窗变为完成一次开窗。临时副本分别删除开窗前取消、阻止记住站点、放宽到其他站点，触发 5、2、2 项失败。
- `8b916b85` 的安装包在撤销开窗权限后仍等待用户确认，且网页在输入后禁用上级容器，仍会收到变更事件。修正后 `revoke-pending` 无开窗与模型调用，`owner-disabled` 仅触发已完成的输入。初检、控件清单和输入后复查共用禁用判断。
- `93f7d295` 的安装包复现隐藏分组、隐藏选项、输入时改名或替换选项、禁用分组、晚到隐藏、同名歧义及字段改作他用。保留普通折叠下拉框和展开列表两条成功路径。用隔离 Chromium 对照 147 个场景。分别移除分组、样式、展开列表命中、输入后选项复查、文字、原所属分组和字段身份核对，分别有 4、7、1、42、4、4、6 项失败。临时副本删改后执行原脚本，安装目录和仓库文件保持原样。
- `1bfc73b1` 的打包扩展在短标签不变而外层或第二个标签改变时，仍会触发后续变更，5 个场景复现。改用现有的可见文字提取，分别核对原生标签和 `aria-labelledby` 指向的完整命名，仍允许计数等描述更新。18 个复现对照均通过。另在输入框、文本区和下拉框检查 120 项，核对控件收到的实际事件与回传数据，未见私有输入标记。删除关联文字复核、漏掉原生标签、漏掉引用文字、只看第一个标签，分别失败 54、36、12、12 项。选择工具进入队列和获许可后再分别变更权限，12 次失权动作计数为零，两个正例各执行一次。
- `96469912` 仍会漏掉显式引用的隐藏文字、命名属性与图片替代文字。原包 6 种验证或授权提示各触发 9 次请求，修正后均为零。另 5 种输入后名称变化均停止后续事件。22 个控件对照以 Chromium 无障碍树名称、任务状态、实际事件和回执为据。分别移除隐藏关联文字、命名属性、图片替代文字、准入检查及输入后复验，各有 4、8、2、6、7 项失败。未关联的隐藏文字及普通优惠码保留成功路径。
