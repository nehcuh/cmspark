# TESTING

## 后台窗口（#1105）

- Companion 的 `task-window-1105` 覆盖消息格式、连接、执行、工具声明、取消和历史分支。同一连接的普通页与后台页共用模型调用编号时，`ws-tool-forward` 核对两份结果、迟到回执及进度卡片的归属。`task-tabs-server-path-848` 在实际分派器的确认、转发和返回三个阶段更换所有者或权限。
- 扩展的 `task-windows-1105` 覆盖排队、移走、换页、失联和文档内写入前的校验。`ws-client-orphan-socket` 检查连接切换不重发旧授权。
- macOS 上先 `nvm use`、`node scripts/version-lockstep.mjs --check`，再分别对 Companion 和扩展执行 `npm run build`。用 `uv run --no-project --with playwright playwright install chromium` 准备 Chromium。仓库根目录执行 `uv run --no-project --with playwright python scripts/tests/background-window.py`。可追加一组场景名，例如 `switch reconnect takeover`。

| 场景 | 核对结果 |
| --- | --- |
| `draft draft-edit draft-rejected` | 发送回执延迟期间切换对话，保留各自的草稿。 |
| `otp label authorize challenge-consent split-zh split-en spans wide two-step step-zh code-pin` | 启动时的中英文验证页不进入模型，中途出现提示则转交用户。普通折扣码仍可见。 |
| `form-action cross-submit proxy-submit proxy-child nested-submit` | 同名字段、标签和按钮内部角色不能更改实际提交目标。 |
| `owner-input owner-area owner-select owner-button owner-style owner-override` | 登录表单位于控件外，或自身没有可见边框，仍应在模型调用前转交。 |
| `auth-hidden auth-alias auth-alt auth-role auth-ref auth-button` | 页面通过隐藏的引用、图片替代文字、命名属性或说明标注验证与授权。网页交由用户接管，模型请求数为零。 |
| `name-hidden name-alias name-alternative name-role name-generated` | 网页改变不在短标签里的字段名称，包含通过 CSS 呈现的文字。已输入后不再派发变更事件。 |
| `label-wrapped label-aria label-second label-aria-second label-select label-description` | 网页只改包裹标签、引用文字或多个关联标签中的一个，仍须在 `input` 后停下。仅更新剩余字数的描述则照常完成。 |
| `owner-save owner-cross owner-password owner-change owner-disabled owner-retarget` | 允许关联普通同站表单，拒绝跨站或含密码的表单。输入时改绑登录表单、改为按钮或上级容器被禁用，均不再派发 `change` 事件。 |
| `option-group option-list option-hidden-group option-hidden-style` | 折叠下拉框与展开列表均能选中正常分组选项。隐藏选项或分组时，原选择保留，无输入事件。 |
| `option-changed option-rebuilt option-disabled option-hidden-late option-retarget option-ambiguous` | 输入后改名、替换选项、禁用分组、隐藏选项、修改字段用途或出现重名项，拒绝继续派发 `change`，不向模型报告成功。 |
| `deny stop-pending revoke-pending` | 等待开窗确认时拒绝、停止或移除开窗权限。确认消失，零开窗、零模型调用。另在 `task-window-1105` 验证迟到批准无法写入配置、无关确认保留、正常记住站点后任务继续。 |
| `offscreen clipped covered veil nested-veil generated translated scaled offset` | 裁切、遮挡、移出视口或覆盖定位伪元素时，目标按钮无事件。局部装饰不应阻挡远处普通控件。 |
| `late-stop late-reconnect late-whitelist` | 在网页隔离环境内暂缓交付已批准的写入许可。停止、断线或收紧工具权限后再交付，输入框保持空白。 |

复验 macOS 安装包时，把解出的应用路径作为 `--app /path/to/CMspark.app` 传给 `background-window.py`。这会先核对应用签名，随后使用包内的 Node、服务与扩展。若本机已启动桌面端，协议与协作脚本 `scripts/tests/packaged-panel.py` 可加 `--private-port` 运行。默认仍要求生产端口空闲。

脚本使用临时 Chrome 配置和本机回环地址。只在临时扩展副本内替换本机服务端口。它运行构建产物、受限的 Companion 子进程、合成网页和返回指定工具调用的 SSE 服务。Playwright 关闭测试框架的焦点模拟，逐次检查浏览器焦点、活动标签、文本、光标与模型收到的内容。此项不覆盖系统窗口管理器、任意网站和真实模型决策。

## 模型、语音、协作和 ACP（#1100–#1103）

使用 `nvm use` 选择仓库运行时，在 Companion 与扩展各自执行 `npm ci`、`npm run build` 和 `npm test`。通过下列入口定位回归。

| 目标 | Companion 测试 | 扩展交互脚本 |
|---|---|---|
| 模型格式、工具回传、用量覆盖 | `llm-wire-protocols.test.ts`、`adapter-usage.test.ts` | `test-model-protocols-ui.py` |
| 本机语言包、失败与切换 | `voice-tinyasr.test.ts` | `test-tinyasr-ui.py` |
| 预算、证据归属与补验 | `chat-tool-budget.test.ts`、`cooperation-plan.test.ts` | `test-cooperation-review-ui.py` |
| 接续、追问、授权归属 | `acp-turn-receipts.test.ts` | `test-acp-continuity-ui.py` |

在 `chrome-extension` 目录中用 `uv run --no-project --with playwright python scripts/<脚本名>` 运行交互测试，需要 Playwright Chromium。另见[应用内扩展和两页补证复验](superpowers/specs/2027-01-01-context-cooperation.md#从签名包复验一次补证)。本地回环数据只验证协议行为，线上命中率和真实模型效果需分别测量。

## #1087 工作台与快速对话视觉回归

先按 `.nvmrc` 切换 Node 并构建 Companion，再在 `chrome-extension` 中执行 `uv run --no-project --with playwright python scripts/test-workspace-appearance.py --screenshots /tmp/cmspark-ui`。它启动隔离的本机夹具，使用实际 React 页面，核对工作台重排、更多菜单、单行气泡、输入法事件、主题和滚动位置。快速对话的标题、菜单、窗口提示和对比度由 `companion/tests/summoner-web.test.ts` 覆盖。见[界面对照](design/desktop-1087/index.html)。

## #904 截图视觉模型复用

`companion/tests/vision-reuse-toggle-904.test.ts` 覆盖截图总开关、独立模型选择、主模型切换、配置保存与重载时的专用凭据保留；`vision-reuse-probe-904.test.ts` 通过真实本机 HTTP 设置路由及 WebSocket handler 验证测试连接选用的 Key 和鉴权头。通过 `companion/scripts/run-tests.mjs` 运行，数据目录与真实安装隔离。

`office-import-entry.test.ts` 的 #904 场景通过实际 `file.upload` producer 验证扫描文档的原生主模型识别不受截图总开关和复用偏好影响；关闭文档视觉分析仍拒绝扫描文档。原文本模型加独立视觉服务的成功和拒绝用例保留。

`chrome-extension/tests/vision-reuse-toggle-904.test.ts` 覆盖偏好归一化及能力覆盖、精确端点探测。先编译 Companion 测试，再在 `chrome-extension/` 执行 `uv run --no-project --with playwright python scripts/test-vision-reuse-ui.py`，验证真实 App 和本机 Web 页在 390px／1440px 下的置灰、独立配置保留、模型切换、用途摘要、保存及测试连接请求。该浏览器夹具使用合成传输，不读写用户配置，不代表真实模型识别效果验收。

## 活状态（以 `companion/package.json` 与 `docs/release-status.md` 为准）

当前版本与发布回执见 `companion/package.json`（版本唯一事实来源）与 [版本与交付状态](release-status.md)（历史快照：1.10.0 于 2026-11-25 发布，[发行回执](release-status.md#1100-正式发布)）。

Node 要求看 `.nvmrc`、`companion/package.json` 与仓库根 `package.json` 的 `engines.node`（`>=22.23.4 <23`）。CI 固定版本读取 `.nvmrc`。`chrome-extension/package.json` 没有单独的 `engines` 字段。测试统一经 `companion/scripts/run-tests.mjs` 与 `chrome-extension/scripts/run-tests.mjs` 运行。

在仓库根执行下面两条命令。现行 `*.test.ts` 数以命令结果为准。口径是对应目录中文件名匹配 `*.test.ts` 的个数。`*.test.mjs`、`*.test.js` 和 `scripts/tests` 另计。该文件数也不同于 `node:test` 跑出来的用例条数。

```bash
find companion/tests -name '*.test.ts' | wc -l
find chrome-extension/tests -name '*.test.ts' | wc -l
```

1.10.0 发行提交 `9befde2b` 中，按同一口径数到 Companion **781**、扩展 **234** 个测试文件。

2026-11-16 在上述基线上按该口径数到 Companion **761**、扩展 **211**。这是当天快照，以后以命令结果为准。

下文各票笔记保留写作当时的版本说法，其中包括 0.5.0 与 0.6.14。那些句子记录笔记所属时期。当前发行状态以本节为准。Issue 开闭以 GitHub 为准。

### #705 原生工作区的测试 Runner 签名

macOS 固定 `OwnedPickerUITests` 是未发布的 UI 验收目标。其 Debug 配置显式使用 fixture 内唯一的 entitlement 文件，将 `com.apple.security.app-sandbox` 设为 false，使同次 Runner 可以在 Node 自有场景目录发布握手；不改变生产应用或 observer 权限。构建声明不等于实际签名，须核实际生成 Runner 的签名及原生用例结果。

场景仍要求相同 nonce、PID、bundle/executable URL、0700 目录、0600 单链接文件和完整 ACK／UI 返回／进程关闭；原 45 秒预算及全部断言不变。启动失败只追加闭集阶段／errno 回执并保留原错误，不以 completion 或诊断回执覆盖失败。Windows 夹具使用同次 retained dialog 的真实 Cancel 按钮；其惰性源码消费者必须读取实际捕获的 nonce 和完整当前性谓词，不继续断言旧 COM Close。

### #723 Job CPU 的 live claim 共享

`cockpit-bridge-chrome-job-cpu.cs` 在 Node 的 `wx+` owner 句柄仍存活时读取原 claim。Framework `File.ReadAllText` 默认只共享 Read，不能与现存写访问兼容；fixture 改用 Read access、`ReadWrite|Delete` share 的显式流，沿用原文本读取和后续 `JobInput.Parse/CheckClaim` 的 nonce、64/65 字节与所有权拒绝。真实 Windows 自检还须亲证旧默认读以 sharing violation（Win32 32）拒绝，不能把任意 IOException 当正控；不关闭或降级父 lease。

`cockpit-chrome-job-env-723.test.ts` 新回归从实际 C# 读取片段投影构造参数，以惰性双向 share 模型核 LF/CRLF、旧读／只共享 Read 反例及外来独占持有者拒绝。其余四个环境／固定155生产者控原样保留。模型不是 .NET／Windows执行；精确新 head 的真实 CPU EXE、Chrome/native 身份和清理仍须通过。8e3 的官方有限首错只定位到 CPU 退出码断言，不能冒称已取得该次内部异常或浏览器首窗成功。

### #732 当前完整验收状态

PR735 的真实 hosted Linux 场景已完成正常 daemon 重启、既有页面及 reload 页面中断历史、终态保留和自有清理；Windows 同时完成完整 canonical 与两项 ACL／NTFS 历史原生检查。下文供应／PANEL 的 NOT_READY 描述保留对应历史阶段，不是当前结论；不据此声称 Windows 浏览器、真实 ACP provider 或真人审批通过，版本仍为开发版。

## Windows CI 两条独立验收链（#750）

`smoke (windows-latest)` 保持原 canonical 身份：同一 checkout 的 install/build/stage/完整 npm test、原生 fixture 准备、Registry／SMB／8.3、逐批记账与密封上传均保留。其末尾 module-scope 诊断只观察这台 canonical VM 的 sealed baseline，不能声称观察另一台桌面。

`smoke (windows-native)` 在另一台全新的 Windows VM 安装两端锁定依赖，并用原 `npm run stage:win-scripts` 准备 staged PS 布局、独立构建原 UIA／desktop fixture，串行运行原 Office 与后续定向原生／进程／确认／UNC 测试。完整 canonical 自身也发现原生 case，因此两台机器保守地重复必要准备及原 #480 控制；不跨 job 传可执行产物、profile、registry、lease 或证据。Ubuntu/macOS 及 hosted history 原门保留。

七个实际 jobs（含 #758 独立 Linux X11 活动验收）必须全部成功，不能只看旧 Windows check；`fail-fast:false` 保留，某一路失败不取消另一条证据链。不得把两个 Windows 作业改成同一桌面里的并行 native 测试，也不提高原 `--test-concurrency=1`。确定性源码契约用现有 `nsis-ci-setup.test.mjs` 和 `windows-ci-feedback-750.test.mjs` 在原生编译前执行；后者读取实际 YAML，核四记录矩阵、原命令／错误语义守恒、各 lane 的真实条件与 LF/CRLF 负控。

双锁 setup-node 缓存仅用于 npm 下载数据，原 npm ci／生命周期与 clean census 环境不变；不保证 canonical 命中父进程缓存。重复 tsc 尚无完整输入／emit 等价证明，本轮全部保留。真实新 head/main 的两个 Windows 终态、官方 artifact 身份和完整 tag/SHA/TAP/EOF／逐 skip 来源仍是交付门。#723 first-identity 的历史失败仍未解决；该实验入口及专属失败上传已按用户要求退出自动 CI，独立验收脚本仍保留，CI 全绿不代表 #723 完成。性能结果需同时记录 native 反馈时间、完整 census 时间、总墙钟及总 job 分钟；不能用快失败声称成功加速。


### #732 历史连接观察与聊天清理分离

`coding-history-connection-732.test.ts` 除原快速／同批重连及 owner/request/runtime 围栏外，验证管理连接广播不改变聊天 busy、processing、stream、reasoning、messages；原 `SET_CONNECTION` 状态路径仍清理断线工作。新增 `OBSERVE_CODING_HISTORY_CONNECTION` 仅属于 UI 内存动作，不改变 wire／后端权限。必须同时复验原 `board-hint-receipts-660` lifecycle 的断线保草稿、无自动重试及聊天不变断言，不可只看 ACP 正控。惰性 callback／SSR 与普通前端类型程序不称 mounted React 或远端原生通过。

### #732 固定 Linux CFT 供应边界与历史拒绝记录

Xvfb 显示号就绪由供应正证与历史业务共享同一个消费者：保留最多 8 字节、1–5 位十进制数字加 LF 的帧与原 5 秒就绪期限；帧前的 fd3 EOF/关闭/错误、子进程错误/真实关闭立即拒绝。`exit` 可能先于末尾管道数据，故不据此丢弃尚在传输的帧；但帧就绪后仍须核原子进程存活，才可启动 Chrome。帧后的正常 fd3 EOF 不使仍存活的显示服务器失败。原 120 秒、浏览器启动参数、完整历史断言及 owned close/EOF 清理不变。

### #1085 托管验收间歇失败的有限脱敏观测

`accept-github-comparison-hosted.mjs` 回执新增四个有限字段，均在 `github-comparison-hosted-harness.test.mjs` 点名：

- `xvfbReadyMs`：spawn 到显示号帧的毫秒，0–10000，**只在被测 X 启动就绪成功时记录**；就绪被拒时不出现该字段，耗时改由 `xvfbWait.elapsedMs` 与 `xvfbLate.ms` 承载。
- `xvfbWait`：仅就绪被拒时出现，含 `procState`、CPU tick、线程数、子进程数与其状态、wchan 类别、描述符计数与已等待毫秒，全部为固定枚举或饱和整数，不含 pid、原始 wchan、路径或管道正文。
- `xvfbLate`：就绪被拒后一次 1500ms 有界排空后的显示状态与毫秒，只用于区分「帧迟到」与「永不产帧」，不改变原 5 秒就绪期限与拒绝结论。
- `xvfbWarm`：被测启动前那次丢弃式预热的结果，闭集 `settled`（FRAME／TIMEOUT／SPAWN_REFUSED）与 0–10000 的毫秒数；每次通过都能从回执看出被丢弃的那次启动是否在时限内就绪（`settled` 为 TIMEOUT 或 SPAWN_REFUSED 时被测启动仍可能通过）。

测试名：`actual Xvfb PENDING timeout projects owned proc wait facts before cleanup without PIDs or raw wchan`、`actual Xvfb terminal states still drain once and keep the refusal as the final display fact`、`owned Xvfb proc reader handles comm spaces/parens, missing proc, and never leaks child identifiers`、`xvfbWait receipt projection is closed, bounded and getter-safe`、`the X server observation facts survive every later runtime rebuild`、`xvfbWarm receipt projection is closed, bounded and never passes through raw runtime keys`、`xvfb timing and late-drain projections are closed, bounded and never pass through raw runtime keys`、`a refusal before the business deadline keeps its stage, sends only SIGTERM and removes the owned directory`。

`cft-linux-supplier-732.mjs` 新增 `prepareXvfbWarm`：一次被丢弃的同参数 X 服务器启动，等待上限与就绪期限同为 5 秒（默认退出宽限 1000ms），其显示号帧永不被接受，返回前等到真实 `exit`，并在被测启动前结束；用于把服务器镜像、链接库、GL 驱动、字体路径与 XKB 数据换入页缓存，使被测启动是热启动。**它不新增也不放宽被测启动的 5 秒就绪期限，但比较夹具的 X 阶段现在排在 120 秒外层期限之外（原入口的 `remaining()` 检查随之删除），作业内最多多 8.5 秒等待：预热窗口 5 秒、两段退出宽限共 2 秒、迟到排空 1.5 秒；其中第二段宽限只在预热服务器对 SIGTERM 不退出、走到 SIGKILL 之后才出现。** 该区间内的清理改用固定 5 秒上限（`cleanupRemaining` 在 `deadline` 未赋值时返回 5000），阶段标签、SIGTERM-only 与目录删除保持原样。测试名：`the discarded preparation start is bounded, never accepts its frame and is killed before the measured spawn`、`the preparation start defaults to the 5000ms readiness window and a 1000ms exit grace and waits for exit`。

两个托管夹具都把 X 服务器的启动与原 5 秒就绪等待提到自身重写入之前：比较验收在固定 CFT 供应、git fetch 与 bundle 之前，ACP 历史验收在 prepared 子进程、扩展拷贝与 daemon 启动之前。实测该项单独不改变冷启动尾分布，只让窗口与夹具自身写入无关；理由与证据见 PR 说明。测试名：`actual entry supplies the fixed browser before imports and starts no business timer on refusal`（含顺序断言）、`actual X server readiness is awaited before the prepared child, the extension copy and the daemon start`、`the ACP preparation start is awaited before the measured X server spawn and its facts reach the receipt`。

`accept-acp-history-hosted-732.mjs` 仅在 RECONNECT 被拒时附加 `reconnect`：子阶段（SECRET/SPAWN/HEALTH/AUTH_CALL/AUTH_WAIT/DONE）、daemon 退出码与信号类别、固定 stderr 标记类别与饱和字节数、认证终态、有限 close 码与两个有界毫秒；`xvfbWarm` 同样进回执。由 `reconnectProjection`／`warmProjection` 封闭投影；回执上限由 1024 字节提到 1536 字节（带 RECONNECT 块与预热事实的最宽回执实测 1100 字节，余量约 436 字节）。认证超时保留最后一次观察到的 `auth` 事实（未见 challenge 记 TIMEOUT，已发 handshake 未等到 `auth.ok` 记 CHALLENGE，耗时长由 `authMs` 承载）；`ALREADY_RUNNING` 类别已删除，因为该提示走 stdout 而本夹具丢弃 stdout。测试名：`reconnect receipt projection is closed, bounded and getter-safe within the 1536-byte receipt`、`actual RECONNECT second records secret, health and auth substeps while preserving original refusal`、`actual RECONNECT start classifies only fixed daemon stderr markers and caps retained byte count`、`actual main finally snapshots RECONNECT failure before cleanup signals can rewrite daemon exit`。

历史供应有限回执增加 `display`：固定 `state`、饱和到 9 的字节计数、EOF/close 布尔、有限退出码与信号类别，均在清理前快照；不输出管道、stderr、错误正文或路径，当时不参与原通过谓词。当前单业务候选的 schema2 将真实精确版本、清理前 READY／存活快照及两个 supplier 子进程的 close／双 EOF／无错误事实共同作为成功条件；缺失或未知仍拒绝，零子进程不得成为 allClosed 正证。`PENDING` 只表示未观察到帧或已知终态，不证明具体底层原因。run `39800748286` 的旧 `XVFB/childCount:1/cleanup:true` 缺少这些观察，实际物理原因仍为 UNKNOWN；不能把源码生命周期反例当作该次 runner 的实测根因。

`accept-acp-history-hosted-732.mjs` 仅在 Node22、Linux x64、GitHub-hosted Ubuntu22 的正常 build artifact 身份核对后运行：一次官方 CFT155.0.8059.84 固定包供应 → 唯一真实业务浏览器上的端口及精确 `Browser.getVersion` 核对 → 原完整原生 SidePanel／正常 daemon 重启／历史／reload 业务。独立 supplier 浏览器启动不再是生产入口，不把旧 utility 的受控正例或失败正证记作当前业务成功。包199014491字节与309成员的 SHA256、CRC、布局、普通文件身份及只读模式全部固定；无系统安装、外部解包工具、缓存、重定向、重试或任意 executable override。

本次是明确的 CI 契约整合：保留供应120秒，移除独立正证120秒阶段；唯一业务仍为原120秒，Xvfb就绪5秒、端口10秒、导航60秒、认证5秒和工具15秒不变。版本和后续 SidePanel／历史操作来自同一个真实业务 CDP／profile／端点；仅 Xvfb 与 Chrome 增加管道双 EOF／错误事实核验，daemon 的原关闭路径不变。HOME、sandbox 和原启动参数不变，不声称冷启动或已解释历史原因。旧 image-supplier A/B 步骤及独立 witness 的原源码／受控测试／拒绝 raw 仍保留，不据旧正例声称当前运行成功。

当前业务必须精确 `Chrome/155.0.8059.84`，其两个 supplier 子进程须真实 close、stdout/stderr 两 EOF、无 child/pipe 错误，包身份、全部原业务断言与清理也须通过；任一失败或未知最终退出非零，不以独立 witness 失败作为成功。close 未知先保留包，禁止清理过程中抛错后误删仍在使用的 executable。该边界只属于验收，不增加产品权限。纯 CPU、实际包纯文件解压和 ELF 静态读取不是浏览器启动／安装／原生或真实 SidePanel 通过。PR735 head `ac686c0e59f4e739f04ed0f14fae9845d8f86b56` 的真实远端供应 witness 已完成端口、精确版本、close、两 EOF 和清理正证；原完整业务随后在 `AUTH_DONE`／`PANEL` 拒绝、尚未进入 durable，仍 NOT_READY。历史 BINARY_SELECTED／PANEL 唯一原因仍 UNKNOWN，原三轮上限不重置；不得本机启动测试浏览器。

### #723 固定构建前置正控

Windows 原 Node 标量九项之后、Registry 和完整 census 之前，运行独立的固定桥接构建验证。它调用原 PS5.1 build-only 脚本，使用与注册路径相同的最小 child environment 和编译参数，要求真实 child close/exit0、普通自有产物和匹配的 SHA256 文件。编译器的公开源码输出直接进入 CI 两个流，不被嵌套调用的 `Out-Null` 消耗；不输出环境或凭据。

固定 csc 与原 framing EXE 各自使用 `ProcessStartInfo.UseShellExecute=false`，启动成功、等待原进程终止后读取其自身 `ExitCode`，在 finally 释放对象；不初始化／复用 `$LASTEXITCODE`，不依赖 PS5.1 对 EXE 的 GUI／console 或 shell 分类。原编译 flags、warn-as-error、摘要和 framing JSON 校验保持。编译器输出继承原流，framing stdout 继续保存实际固定 C# serializer 的 JSON 行。

前置入口先在自有布局复制同一 builder，用同固定 PS5.1／csc 验证公开惰性好源码的真实 exit0、产物与摘要，以及坏源码的真实非零 `CompilerExitCode`、原 build 拒绝且无成功产物／摘要。路径包含空格、字符码构造的中文和字面 `%`；明确拒绝引号／NUL／CR／LF，参数通过 Framework `Arguments` 的有限双引号传递。控制不执行生成的 EXE，泛异常／未设置退出码不能算坏源码负控通过；之后仍实际构建固定产品 host。Node 源码合同和 VM 检查不是 PS5.1／C# 解释执行，真实控制必须由精确新 head 的 Windows 决定。

同一必需控制子进程还复制实际 Job builder：正控复制字节相同的 wrapper／CPU 两份 C# 源，核两个 `/main` 的实际 Int32 exit0 和两个产物；两个公开惰性负控分别缺失第一 Main、第二 Main，核固定目标与实际数值非零，第二负控还须先观察第一项 exit0／产物。所有 fixture EXE 只编译不执行，失败必须保原 build 拒绝且无失败目标产物。Job 循环逐项直接等待原编译进程并在 finally 释放，不复用自动变量；用户已明确批准：固定编译前移至同次 120 秒准备阶段，交接与原 CPU／Chrome／清理仍限原 45 秒。当前 first-identity 的具体失败仍 UNKNOWN，编译正控不等真实身份通过。

此路径不执行生成的 EXE、不写注册、不启动浏览器。只有构建成功、产物验证通过、child 已知关闭且临时根身份未变化时才清理自有目录；构建拒绝、关闭或归属未知时保留并拒绝，不能把失败 shell 的 close 当成所有编译后代已退出。后续原注册／framing／真实身份和全部原断言、时限继续存在。两个构建使用不同自有目录／子进程，不复用产物或 PowerShell 状态；共享 OS 缓存可能被预热，不宣称冷启动。受控 Node/VM 正负控不是 PS5.1／C# 实际构建通过，必须由新 head 的真实 Windows 决定。旧 `registration-framing` 内层异常仍 UNKNOWN；前置拆分不假称修复其历史原因。

### #723 首个 Windows 窗口身份门：失败证据

新增 `cockpit-bridge-first-evidence.test.mjs` 的源派生 Windows Stats 正控：实际安装 Node 的 mode 检查函数在 Windows 绑定下仍须让原 fd3 FIFO 产生完整完成帧；普通文件、设备、未知／非整数 mode 与写入失败仍拒绝或保持原结果。POSIX 实际 fd3／Node:test 测试不是 Windows 通过，新 head 的真实 Windows 控制不可跳过。

`coding-history-connection-732.test.ts` 执行实际 `handleStateChange` 时显式绑定惰性 bridge 断线接口，并核它仅随断线被调用。原八项历史／聊天／围栏控制不变；移除真实断线调用的源变体应令新增控制失败。此处不是浏览器、原生 host 或真人授权证明。

`COCKPIT_BRIDGE_FIRST_IDENTITY_INCOMPLETE` 保留原阶段名；同次 `COCKPIT_BRIDGE_FIRST_FAILURE` 仅给出固定步骤、真实 close/退出、输出字节数、有限 PS 源角色／行列／检查序号及 C# 错误代码／framing 检查数。原始输出仍只在 owned 临时文件中，公开回执不包含正文、路径、命令、环境或 Registry 值；格式未知、超限或身份变化时证据为 unavailable，不改变原失败。

`registration-framing` 也覆盖 PS 成功后的 receipt 数量断言，不能单凭阶段名判定 PS／C#／Registry 或 pipe 根因。子进程 exit0 后的控制器拒绝与子进程失败分别记录。此证据修复不是原生注册修复；完整 canonical、原有 Windows 回归和真实 Chrome pipe／PID／HWND 身份门仍须实际通过。不得据新回执延时、重试、跳过断言或启用遮罩。

> 框架均为 Node 内置 `node:test` + `node:assert/strict`（无 Jest/Vitest）。产品版本与 `*.test.ts` 文件规模以文首「活状态」为准。2026-08-09 体检时曾与产品 0.5.0 对齐，当时文件规模约 186 / 66；该组数字只属于那次体检。

Windows／跨平台变更先读 [Windows 开发与失败定位](windows-development.md)：包含系统化调试、路径／换行／真实消费者预检和原生证据边界；只选本次必要回归，不新增全仓或模型门。

## 测试架构

### #723 D2 固定 native bridge 首门

`cockpit-chrome-job-env-723.test.ts` 对实际 C# EnvironmentBlock 完整方法做有限源码降级，核六字段、固定 ComSpec、受污染父环境、排序和 UTF-16 双 NUL；固定155主源片段保留 URL/字节/hash，核 managed/default feature 选择与 legacy 缺 ComSpec 拒绝。控制不执行 C#/C++/Win32 或 Chrome，不证明当前实际 feature/policy。原真实 PS5.1 编译正控自动复制当前 C#，固定编译前移至用户明确批准的同次 120 秒准备阶段，交接、原生运行与清理仍限原 45 秒，全部原生断言保留。

[首个身份纵向说明](browser-native-bridge.md) 区分源码/惰性 CPU、C# framing/owned 注册与真实 document→parent pipe/HWND→当前 owner/认证 WS 的验收。经 2026-10-22 用户明确批准，自动 CI 已移除 `run-cockpit-bridge-first.ps1` 及其专属失败产物上传；保留独立验收脚本，只有另行安排的隔离 Windows 验证才运行。该脚本复用 `.test-dist/src`、构建当前候选扩展；固定 CFT pin 未具备完整归档/EXE 证明时先失败为 NOT_READY。新供应器只用一次 600000 ms 网络准备，无 redirect/retry。用户另行明确批准同次固定源码编译最多 120 秒，再进入原 45 秒 native／cleanup；5000 ms bind 保持，两段不是旧整体 45 秒测量。所有新增子进程使用显式环境、owned npm 配置/cache；C# framing、注册负控、document receipt CPU 在真实 controller 之前，Job CPU 在 controller 内只执行一次。惰性 ZIP/生命周期控不称浏览器/原生通过，mask/opaque scope 仍未实现，整张 #723 不因此关闭。

### Windows 选夹的短名与长名

`companion/tests/picker-native-path-domain-726.test.ts` 执行当前 Node 的真实 JS `realpathSync` 实现与原生选夹测试的实际预期路径声明／严格比较。仅原生绑定用明确的惰性短名→长名 seam；不会执行 Win32、窗口或选夹。它同时覆盖 LF/CRLF、原 JS-only 声明的失败、已展开路径正控、异目录拒绝及原生身份不可得的失败传播。`workspace-picker-windows-native-726.test.ts` 的预期根使用 `fs.realpathSync.native`，实际选夹及全部绑定／取消／ACP cwd／清理断言不变。该 CPU 检查不能证明真实 Windows API 或替代远端新 head 的原生用例。

### #726 MCP 本机目录来源

`companion/tests/mcp-workspace-observation-726.test.ts` 使用实际 client.connect/callTool、manager.callTool、dispatch 成功投影、server chat 分支、adapter tool.result 与完整 WorkspaceHints；SDK／transport／根归一化是明确惰性 seam，不启动 MCP 服务、浏览器、PTY 或读取真实配置。正常 backend/frontend 测试项目仍按原选项机检，不能只凭此 AST 运行声称真实服务器／平台验收。

只对真实官方 stdio startup 的 effective root 快照生成私有结果关联；当前 client／config／授权／route／selection、同一原 chat auth socket 在结果与发送时仍有效才发布 outer `workspace_observation`。远端或结果自报 local/path 不构成来源，普通 ToolResult JSON 与模型输入不变。已知目录操作用实际准备路径，有限文件操作只用唯一明确非 home 的共同根；相对／设备／控制字符／跨根／部分成功 multi-file／未知或超16根、4096字符路径均省略观察。默认 home 下单个文件不推导项目 dirname。

边界控制覆盖完整来源链成功、原结果不变、HTTP／自称 filesystem／injected、过期 client/config ABA／授权／route／选择／取消、发送前 auth 失效、伪返回 metadata、三条 live hint 预算／ID 歧义／折叠／foreign／断线与 shell 原正控。它只展示“访问目录候选”，原生选择器仍唯一绑定；受控 mounted Panel 消费链与独立 Windows 原生证据见下文，精确发布 head/main CI 保留原门禁。

### #726 既有 Git 状态请求关联

`chrome-extension/tests/workspace-git-hints-726.test.ts` 由原前端 canonical `tests/**/*.ts` 编译与 `*.test.js` 入口发现。测试运行实际 Panel status effect → 原 Git 状态返回函数／handler → 原 WS `id` 包络 JSON → 当前 observer／实际完整 live hook → 原候选按钮 callback；Git 子进程、realpath、Chrome 发送与 React 生命周期为显式惰性 seam。没有真实 Git、文件系统探测、浏览器、picker、PTY 或 provider 执行。

只有现有 Panel 状态查询会登记；其它未登记 `coding.git_status`／`acp.workspace_status` 回复拒作候选。请求绑定当前线程、选择 revision、真实连接对象与规范 expected path，下一请求退休前一请求。回复和 Chrome 发送确认两者均须成功，先回复后发送失败也不保存；断线、发送异常、effect cleanup、同线程 ABA、旧 callback、重放、未知 owner/id、错误／非仓库／缺路径／异路径及不完整值均不产生提示。原活动 tool ID 歧义仍停用该选择／连接的收集。现有 handler 的成功形状是 `is_repo:true` 且无 error，不伪造不存在的 `success` 字段。

已成功观察的目录在 `thread.updated`／真实 reducer 解绑后保留于当前 live hint，reload／切换／断线仍清空。它是 Git 实际 cwd，不能称仓库顶根或自动确认；最多3条预算与 native-pick 唯一绑定不变，按钮只发原 `workspace.pick`。当前状态查询本来仅在已绑定时发出，本片不为未绑定者新探测目录；MCP 本机来源见上一节；实际 CodingAgentPanel 的受控挂载证据与独立 Windows 原生链见下文，不把两者冒称同一次物理浏览器／原生 e2e。正常测试项目包含现有 node-shims，不能以遗漏该文件的 selected program 冒充 canonical 类型检查。

### Windows sentinel 对象身份夹具

case36 的数值句柄可被当前子进程的无关对象复用，不能单用 GetHandleInformation 推断 sentinel 继承。夹具使用128位随机 Local Event 名称与原子拒绝重名创建；在打开只读同步引用之前捕获候选，再用既有 CompareObjectHandles 比较。V2 sidecar 只在 owned 文件传递已知三句柄和固定格式名称，旧 V1 case35 保留。未知 API、引用、比较或关闭结果仍拒绝；原 launcher、inherit=false、pipe/parent 检查、ACK、20s和真实 native gate 不变。CPU 词法投影不等 Windows SDK／原生通过，也不确定旧 launch 失败的唯一原因。

### #572 Windows sibling 就绪事件

既有 `scripts/tests/uia-no-autofocus-572.test.mjs`（原 CI 入口显式执行）追加实际 fixture ContentRendered/Activated/发布函数的有限 PS→JS 语法投影。LF/CRLF 均覆盖请求返回未激活、从未激活、错前台、Activated 先于渲染、重复事件、既存 ready 与写失败；target 四模式原始基线不变。投影使用真实 owned 文件写入/rename，窗口与事件为惰性 seam，不执行 PowerShell、WPF 或 user32。

夹具只给自有 sibling 请求一次原 Activate，再用当前 IsActive 和精确自有 HWND 判断是否可发布；没有新增计时器、轮询、retry、SetForegroundWindow 或输入注入。真实 Windows 的原 45 秒生命周期和全部背景四 oracle 保留；无真实激活就无 ready 并失败。受控 CPU 不证明本轮 Windows 原因或通过，仍须精确新 head 的真实平台验收。

### #722 UI 确认续体与容量反馈

`companion/tests/acp-busy-feedback-722.test.ts` 的原有19个源码控制保留，追加实际完整 WS handler → 真实 manager 方法的确认续体回归，由原 canonical 入口发现。两个 owner 先各有 offered，A 批准后占槽、长会话尚未终结时即回复；B 随后批准必须得到绑定所属对话/会话的 `ACP_CONCURRENCY_LIMIT`，无第二次启动、无 foreign holder 泄漏。另覆盖确认前 typed busy、拒绝确认、worker/缺失 owner、确认期间配置失效、同步取消，以及实际前端错误路由的可见性和其它 owner/缺失 owner 拒绝。

追加创建子进程后的第二次 timeline 同步取消回归：回复须在真实 close 前给出取消，运行槽在 close 前仍占用、close 后才释放，不得在 closed 状态等待长 Promise 或回 accepted。请求内准入 receipt 只由 handler 构造，manager 在真实占槽后记录；不进入协议、会话、历史或模型，测试 interception 必须真实转发该参数。

配置、用户批准决定和子进程/计时器为显式惰性 seam；不是有效 L2 token、真人确认、实际连接断线或 Windows/Agent 原生证明。实际 hook 的 accepted 文案仅为“启动请求已受理，正在准备…”，不证明 Agent 已启动。多 offered、回收生命周期等原 #722 余项仍独立保留；无新队列、重试、权限、容量或时限。

### #732 hosted restart 的有限浏览器启动回执（PR735）

既有第五个 job 的首轮有限回执为 `stage:BROWSER`、`cleanup:true`，其余九检查为 false；它不能区分 Xvfb、端口、CDP、worker、配对或认证阶段的实际失败，根因仍未知。现仅扩展原固定回执：`browserPhase` 为最后到达的固定源码观察点，取 `XVFB_REQUEST`、`DISPLAY_OBSERVED`、`BINARY_SELECTED`、`PORT_FILE`、`CDP_CONNECTED`、`WORKER_FOUND`、`WORKER_READY`、`PAIR_PAGE`、`PAIRED`、`AUTH_DONE` 或 null；不是失败原因、唯一失败 API 或阶段完成总证明。`WORKER_READY` 只表示原 workerScriptReady 返回，随后原 Runtime.enable 仍可能失败。

`browserPresent`／`xvfbPresent` 只表示当前保存了已创建的 child 对象，不能证明成功 spawn、仍存活或已关闭；两个 `ExitCode` 是 cleanup 之前的实际 own-data int32 或 null，不能从 cleanup SIGTERM 推断启动退出原因，也不当 writer EOF、真实 close 或根因。未知、getter、错型或非有限值不回显。无 stderr、正文、PID、路径、目标 ID、argv、环境或 secret 输出。

原 schema1、stage、十项检查和 pass predicate 保留；诊断不增加成功条件、不将 cleanup 成功当启动通过。原120s／60s／5s／15s与端口10s预算、浏览器二选一、参数、环境、沙箱、正常 daemon／SidePanel／清理均不变。新增四个永久 CPU callback，其中一组执行实际 BROWSER 源片段并在各 await 注入受控失败；这不是本机或 hosted Chromium/daemon 成功。旧39控制复用，后续真实新 head／CI 仍必须通过。

### #732 Windows 隐私拒绝的显式 CI 诊断

默认 `acp-history-privacy.ps1` 继续只输出原 `PRIVATE`／`REFUSED`／`UNKNOWN` JSON 字符串，生产 `verifyHistoryPrivacy` 调用不变、只读谓词和顺序不变。只有第一个参数精确 `--diagnostic-732`，且 `GITHUB_ACTIONS=true`／`RUNNER_OS=Windows` 大小写精确时，才对原同一或两个 owned 路径输出 `{status,reason,pathIndex}`。原因闭集为 `PATHARGS/REPARSE/OWNER/DACL/ACE_TYPE/ACE_PRINCIPAL/ACE_QUALIFIER/IO_UNKNOWN/NONE`，索引只为0／1／null；没有 SID、SDDL、路径、错误正文或 ACL 变更。`IO_UNKNOWN` 也涵盖补充查询或解析不可用，不证明某个真实 IO 原因。

两个原生 positive 的首次隐私结果仍是权威断言；只在首次失败后，每个 case 最多对相同路径进行一次原15s预算的只读补充查询，并输出固定 `ACP_HISTORY_PRIVACY_732` 回执。即使第二读为 PRIVATE、日志 sink 或解析失败，也不能放过原失败；这不是重试成功或修 ACL。最终 history-file 隐私断言与 cleanup 原样保留。七项新增 CPU 控制覆盖 LF/CRLF 全脚本逆变、闭字段解析、精确开关／GHA gate、单次查询与 primary 保存；不是 PS5.1／NTFS 运行。首次真实两 REFUSED 的 OWNER/DACL 具体原因仍未知，需后续远端原生回执再裁定。

### #731 shell 输出编码

`companion/tests/shell-output-encoding-731.test.ts` 由原 canonical 测试入口发现，运行实际 `shell.ts` 模块与受控 child pipe 字节。覆盖中文／emoji 的所有单个拆分位置、stderr、结束残片、固定 CP936 字节、含 NUL 的混合输出、进度／输出上限、退出码、停止／超时及原模块／allowlist 拒绝。测试使用内存 spawn、虚拟时钟和 owned UTF-8 文件，不启动 cmd、PowerShell 或真实子 shell。

有效 UTF-8 优先；没有真实编码声明时不推断 ACP／GBK。非法 UTF-8、含 NUL 或 Windows 非 ASCII 命令经 shell 转换后的非空输出，既有 `note` 和相应进度尾部包含 `OUTPUT_ENCODING_UNDETERMINED`；正文可能有替换字符，不能据此判断文件损坏。这不是自动 GBK 转码。真实 Windows 上 `echo 中文`、`type` UTF-8 文件及 GBK-only 程序的输出仍需原生验收；CPU seam 不冒充平台通过。确认／沙箱、命令／环境、退出码、取消、超时及原输出预算均不改变。

`shell-encoding-windows-native-731.test.ts` 仅非 Windows skip；Windows 必须先通过 GHA 和 canonical preload owned 目录身份／边界核验，否则在导入应用或 spawn 前失败。原 runner 自动发现，无新增 CI 参数。测试通过实际 `shellExec` 跑固定 `echo`、owned UTF-8 文件的 `type` 和当前 Node.exe 的固定 CP936 字节 emitter；`type` 与符合单一 literal cmd 分支的 `echo 中文` 都必须精确中文／CRLF 且无警告，进度保真；CP936 两流必须明确标注。只保存／恢复 test-owned 配置并检查并发变更，等待自有命令结束后清理；不改 HOME、系统代码页或原 60 秒默认时限。Mac/Linux skip 与源码编译不代表此 Windows 验收已通过。

Windows 单一、无引号／变量展开／控制符／链／管道／重定向／分组／开关的非 ASCII literal cmd `echo`，使用原选定 cmd、原 `/d /s /c` 引号与原命令，仅新增 `/u` 输出模式；stdout 据该启动合同按 UTF-16LE 流式解码／严格校验，不靠字节猜码。非法／奇数结束／孤立 surrogate／NUL 输出仍标不可判定，非空 stderr 不宣称已知格式。`type` 和所有不满足该严格语法、自定义非 cmd shell、外部 exe/com、非 Windows 均保留旧路径；禁止全局 `/u` 或 `chcp`。新增实际模块惰性 spawn 控覆盖原 argv/命令/options、全部拆分、stderr/空流、上限／退出和不适用语法；没有执行 cmd 或 native。UTF-16LE 仍需同新 head 真实 Windows 断言确认，CPU 格式假设不能冒平台通过或整个 #731 关闭。

| 端 | 测试框架 | 测试目录 | 规模 | 运行命令 |
|----|---------|---------|-----------|---------|
| Companion | `node:test` | `companion/tests/`（含 `security/`、`integration/` 子目录） | 文首活状态的 `*.test.ts` 现数 | `npm --prefix companion test` |
| Extension | `node:test` | `chrome-extension/tests/` | 文首活状态的 `*.test.ts` 现数 | `npm --prefix chrome-extension test` |

- Companion 编译：`companion/tsconfig.test.json`（`outDir: .test-dist`）
- Extension 编译：`chrome-extension/tsconfig.test.json`
- Companion 的 `test` 脚本会排除 `_*.test.js` 辅助文件，并将 `settings-web.test.js` 单独串行跑（避免端口争用）

## 运行测试

```bash
# 全部（Makefile）
make test

# Companion（全部）
npm --prefix companion test

# Companion（单文件：先 tsc 再 node --test）
cd companion && npx tsc -p tsconfig.test.json \
  && node --test .test-dist/tests/security-thread.test.js

# 子目录示例（编译产物路径镜像源码树）
cd companion && npx tsc -p tsconfig.test.json \
  && node --test .test-dist/tests/security/*.test.js
cd companion && npx tsc -p tsconfig.test.json \
  && node --test .test-dist/tests/integration/*.test.js

# Extension
npm --prefix chrome-extension test
```

要求 **Node.js ≥ 22.23.4 且 < 23**（当前受支持的安全运行时范围；与 CONTRIBUTING 一致，发行 runtime 为 22.23.4）。

### 未发行的 macOS picker 验收包（#705）

发送 Command-Shift-G 不证明“前往文件夹”的输入控件已出现在 AX 查询中。未发行的 XCTest 夹具在同一 nonce-owned picker 范围等待 combo box 或 text field 候选出现，使用原 `remaining()` 共享 45 秒期限；候选集合只用于就绪等待，最终仍按原类型选择、唯一输入、可点击及真实目录输入／选择／取消门禁验收。没有候选、非唯一、不可点击、取消或过期仍拒绝，不发额外快捷键或恢复焦点。源码排程控制不等于历史原生失败的唯一原因或真实 macOS 通过。

既有 native workspace 失败诊断点另发出有界 `D705_XCODE_FAILURE` schema1 记录：只有已观察到 xcodebuild 父进程 close 后，才分别读取场景中已有的固定 `xcode.stdout` / `xcode.stderr`，每份最多 256KiB（多读一字节即整份拒绝），严格 UTF-8、私有目录/文件身份、权限、链接数及最终命名文件/FD 全元数据均须稳定。输出仅包含固定状态、每流首个完整行标记，以及首个合法 NSError 域/有符号 int32；仅四种 Foundation 域映射到固定枚举，其他域的 code 恒为 null。不输出原文、路径、userInfo、原始域名或摘要，JSON 最多 1024 字节。读取、解析和输出失败均不替代原错误或清理结果。

这是父进程关闭后的稳定有界快照，不是继承日志句柄的 EOF、完整日志、两流全局顺序或根因证明。未终止的末行不解析；未知格式保持 UNKNOWN/NONE。退出码 65、未观察到启动回执，仍不能说明实际 Xcode 选择、Runner 环境或目标是否启动。原 45 秒、同实例身份/ACK、真实 UI 和关闭门禁保持不变。`companion/tests/desktop-workspace-xctest-705.test.ts` 用实际 AST producer、受控故障及真实 owned 文件验证上述边界；这些 CPU/文件控制不冒充 macOS XCTest 通过。

父窗口查询先保留 `count == 1`，再使用 `firstMatch`；sheet 存在性等待后仍须通过原 `count == 1` 才能返回。输入框和 Choose／Cancel 的唯一性、可点击性及真实动作保持原样。`desktop-workspace-query-101.test.ts` 投影实际 Swift 查询语句，验证缺失／多重匹配拒绝及原等待调用；源码逆变换只用于还原完整历史源码，不转换运行时证据。原生通过仍以无临时诊断代码的实际 CI 为准。

`companion/scripts/tests/desktop-workspace-ui-705.test.mjs` 覆盖固定 Format1 `OwnedPickerUITests` 的 `UITargetAppPath=__TESTROOT__/../OwnedPicker705.app` 绑定、其它描述字段保留、最终描述文件唯一清单行及坏形状/外部路径/转换失败拒绝。构建器先完成固定 app 的签名校验，再绑定描述文件；原始描述文件和无路径的前后摘要留在 generated 工作目录，不改已签名 app 或 Runner。

这些 Node/owned FS 检查不运行 XCTest，也不证明 Xcode 不会在测试方法之前启动应用。真实 changed-head CI 仍须通过原 addon 启动与身份、owner ACK、实际系统 picker 选择/取消和严格关闭/静默门禁；缺字段和 exit65 的历史因果关系保持 UNKNOWN，不增加权限、等待预算、重试或 skip。该夹具不属于发行应用载荷，开发版本仍为 0.6.14。

macOS runner startup 的 `bundle_url` 使用唯一目录 URL 表示（末尾一个 `/`），`executable_url` 仍严格匹配文件 URL。Swift producer 明确 `isDirectory:true`；Node consumer 不对回执做 trim、URL 重写或容忍替代表示。`foundation-startup.json` 是 Foundation/ownedFS 原语生成的完整冻结回执，旁附源与字节摘要；CPU 回归直接消费该回执并证明旧 consumer 拒绝，同时保留外部路径、重复斜杠、query/fragment 和错误可执行文件 URL 拒绝。冻结 PID 仅是测试数据，不用于进程发现或信号。

## Companion 测试地图

### 代码审阅与终端回传（#464）

- GitHub 完整 SHA 双点比较：`companion/tests/github-comparison-464.test.ts` 与 `chrome-extension/tests/github-comparison-464.test.ts` 执行生产 serialized snapshot→有界观察→真实 capture/store/service 的受控正负链，Windows compiled 布局仍读取源 CJS；离线 HTTP DOM 不冒真实浏览器。PR711 head6b1f52a5 / CI39189613843 的固定公开比较有历史真实 Chromium 11case，后续093启动/清理红原因 UNKNOWN，不能覆盖当前 producer。`companion/scripts/tests/github-comparison-hosted-harness.test.mjs` 提供 60 项无浏览器控制；`chrome-extension/scripts/accept-github-comparison-hosted.mjs` 只在 GitHub-hosted Linux 以独立 MV3/认证 WebSocket 跑真实公开比较，当前 head 必须重新通过，whole464 的真实 Agent/企业验收仍为 Partial。

- `companion/tests/code-review.test.ts`：来源范围、diff 行、持久化与容量、身份与引用、两类材料及过期/错 SHA。
- `companion/tests/pty-terminal.test.ts`：原任务/peer 绑定、确认竞态、输入编码、输出上限、报告确认与幂等历史回传。
- `chrome-extension/tests/terminal-relay.test.ts`、`terminal-wire.test.ts`：扩展页面/会话归属、断线和真实生产者帧格式。
- `chrome-extension/scripts/test-terminal-review-ui.py`：可选隔离 Chrome 测试，使用真实 React/xterm 和生产者录制帧；验证复制不输入命令、显式回传、面板布局及断线停止输入。
  先在扩展目录执行 `nvm use 22`，再执行 `uv run --no-project --with playwright python scripts/test-terminal-review-ui.py`。
  它使用本机 Chrome 和合成传输，不操作已安装扩展，也不证明真实企业网站/Agent 已验收。
- 语料记录脚本：`chrome-extension/scripts/record-code-diff-fixture.mjs`、`companion/scripts/record-terminal-review-fixture.cjs`。
  前者使用真实 Git diff 和 BrowserBridge 的合成 DOM，后者使用真实 handler 与合成 PTY；不能把这些语料作为企业试点结果。

路径均相对 `companion/tests/`。文件名随实现演进；下列按**领域**分组，便于找回归入口。

### 安全与确认 / 策略

| 区域 | 代表文件 |
|------|----------|
| 线程 + 安全策略回归 | `security-thread.test.ts` |
| L2 确认队列 / origin / 广播 | `security-confirmation-origin.test.ts`, `security-confirmation-broadcast.test.ts` |
| 策略 HMAC / token（`security/`） | `security/security-policy.test.ts`（该目录目前仅此文件；`security/*.test.js` 示例只覆盖 policy） |
| 门禁与 evaluate token（`integration/`） | `integration/security-gates.test.ts`, `integration/evaluate-token.test.ts` |
| 配置路由安全 | `message-router-config-security.test.ts` |
| 越狱扫描 / 不可信标记 | `llm-stream-jailbreak-scan.test.ts`, `m2-untrusted-marker.test.ts` |
| 内容清洗 | `content-sanitizer.test.ts`, `text-sanitize.test.ts` |
| 会话信任 / 企业信任 | `session-trust-v4.test.ts`, `enterprise-session-trust.test.ts` |
| App 启动门（`integration/`） | `integration/app-launch-gate.test.ts` |

### 集成 / WS / 守护

| 区域 | 代表文件 |
|------|----------|
| WS 鉴权握手 / origin | `integration/ws-auth-handshake.test.ts`, `integration/ws-origin-handshake.test.ts`, `ws-auth-paired-marker.test.ts`, `ws-origin.test.ts` |
| 往返与锁 | `integration/ws-roundtrip.test.ts`, `integration/server-lock.test.ts` |
| Daemon CLI | `integration/daemon-cli.test.ts`, `daemon.test.ts` |
| 健康检查 | `healthz.test.ts` |
| 崩溃 / abort 孤儿 | `crash-handlers.test.ts`, `m10-abort-orphans.test.ts` |
| 托盘配对 / Swift 完整性 | `tray-pairing.test.ts`, `swift-tray-integrity.test.ts` |

### Computer Use

大量 `computer-*.test.ts`：policy、executor、session-trust、estop、evidence、preview、coords、danger、rate-limit、self-ui、locate-chain、UIA、Windows adapters、Darwin 注入/前台/降级 capture，以及 TinyClick（tokenizer / preprocess / locator / runtime / session / golden-eval）与 model 管线（manifest / download / admission / license / handlers / states）。

### Host Use / Apps

| 区域 | 代表文件 |
|------|----------|
| Host 黑名单 / adapter / nonce / Hello | `host-use-blacklist.test.ts`, `host-use-darwin-*.test.ts`, `host-use-win-*.test.ts`, `host-use-linux-nonce.test.ts` |
| Apps | `apps-*.test.ts`（handlers / launch / guards / biometric-gate / config / …） |

### Mission Pack / Capability / Netsec

| 区域 | 代表文件 |
|------|----------|
| Pack 引擎 / 校验 / 审计 | `packs-engine.test.ts`, `packs-validator.test.ts`, `packs-audit-log.test.ts`, `thread-pack-patch.test.ts` |
| Workspace / shell·netsec 能力 | `capability-workspace.test.ts`, `capability-shell-netsec.test.ts` |
| Netsec scope | `netsec-scope.test.ts` |

### Mission Board / Orchestrator

| 区域 | 代表文件 |
|------|----------|
| Board schema / service / handback / complete / intent | `board-schema.test.ts`, `board-service.test.ts`, `board-collect-handback.test.ts`, `board-complete.test.ts`, `board-intent-claim.test.ts` |
| 多 Agent | `orchestrator-tab-lease.test.ts`, `orchestrator-l2-flight.test.ts` |

### MCP

| 区域 | 代表文件 |
|------|----------|
| 管理器 / 确认缓存 / 错误提示 | `mcp.test.ts`, `mcp-manager.test.ts`, `mcp-confirm-cache.test.ts`, `mcp-error-hints.test.ts` |
| 能力门（`integration/`） | `integration/mcp-capability-gate.test.ts`, `integration/mcp-meta-tool-gate.test.ts` |

### Obsidian / 导出 / 线程 / LLM / Skills

| 区域 | 代表文件 |
|------|----------|
| Vault 档案 / 索引 / 模板 | `vault-profiler.test.ts`, `vault-index.test.ts`, `vault-templates.test.ts` |
| 导出合成 / 摘要 | `obsidian-export-compose.test.ts`, `obsidian-summary-compose.test.ts`, `markdown-export.test.ts`, `summary-export.test.ts`, `message-router-summary.test.ts` |
| 线程 / 历史 | `thread-manager-lock.test.ts`, `threads-history.test.ts`, `history.test.ts` |
| LLM adapter | `adapter.test.ts`, `adapter-recovery.test.ts`, `adapter-usage.test.ts` |
| Skills | `skill-engine.test.ts`, `skills.test.ts`, `site-matcher.test.ts` |
| Bridge / schemas | `bridge.test.ts`, `tool-schemas.test.ts` |
| 配置 / 日志 | `config.test.ts`, `config-broadcast-redact.test.ts`, `logger-redact.test.ts`, `log-rotation.test.ts` |
| 文件解析 | `file-parser.test.ts` |
| HUD（实验） | `hud-protocol.test.ts`, `hud-shell-router.test.ts`, `hud-spike.test.ts` |
| 设置 Web | `settings-web.test.ts`（串行） |

> **已删除/不存在**：历史上文档曾引用的 `server.test.ts` — **无此文件**；服务端行为覆盖分散在 `security/`（policy）、`integration/`（WS/门禁/MCP gate）、`message-router-*`、`bridge` 等领域测试中。

## Extension 测试地图

路径相对 `chrome-extension/tests/`。**只测纯逻辑**（reducer、工具函数、选择器解析），不挂载 React 组件树。

| 区域 | 代表文件 |
|------|----------|
| Side Panel 状态 | `sidepanel-state.test.ts`, `sidepanel-state-security.test.ts`, `stream-thread-gate.test.ts` |
| 模式 / UI 契约 | `mode-controller.test.ts`, `ui-mode-acceptance.test.ts`, `tokens-helpers.test.ts` |
| 安全确认转发 / sanitizer | `security-confirmation-forward.test.ts`, `page-sanitizer.test.ts`, `dangerous-apis.test.ts` |
| Tab / 活动 hostname | `tab-queue.test.ts`, `active-tab-hostname.test.ts` |
| Context / 模型切换 | `context-strip-logic.test.ts`, `model-switch-logic.test.ts` |
| Computer 镜像状态 | `computer-task-state.test.ts`, `computer-model-state.test.ts` |
| Cockpit / Apps 面板逻辑 | `cockpit-window-logic.test.ts`, `apps-panel-logic.test.ts` |
| NotebookLM | `notebooklm-extractor.test.ts`, `notebooklm-markdown-builder.test.ts`, `notebooklm-selectors.test.ts`, `notebooklm-v12-modules.test.ts` |
| 其它 | `background-notifications.test.ts`, `image-extract-utils.test.ts`, `selector-js-literal.test.ts`, `use-modal-dialog.test.ts` |

## 新增测试

### Companion

1. 在 `companion/tests/`（或 `security/`、`integration/`）创建 `your-module.test.ts`
2. 使用 `node:test` 的 `test()` / `describe()` 与 `node:assert/strict`
3. 应用导入前沿用 [`test-data-dir.cjs`](../companion/scripts/test-data-dir.cjs) preload：绝对、test-owned `CMSPARK_TEST_RUN_DIR` 下创建独立 `CMSPARK_DATA_DIR`；不改 HOME，不触碰真实安装配置
4. 动态 `import("../src/…")` 加载源码（编译后路径由 tsc 映射）
5. 共享 setup 可用 `_*-setup.ts`（不会被 `node --test` 主 glob 直接当用例跑）

### Extension

1. 在 `chrome-extension/tests/` 创建测试文件
2. 只测纯函数与可注入依赖的逻辑；不测完整 React 渲染
3. Store 相关导入 `agentStore` 的 reducer / initialState

## 测试原则

- **纯函数优先**：可独立调用的函数（分类错误、序列化、schema 校验、坐标换算）
- **边界覆盖**：happy-path + 空/非法输入 + 超时/拒绝路径
- **安全路径必测**：L2 token、白名单、trust 盖章、能力门、WS auth
- **不测 UI 外观**：React 组件视觉靠手工 / QA
- **不测真实外部 LLM API**：adapter 测 context 组装与恢复逻辑；外部调用 mock 或跳过
- **不测未声明的 E2E 浏览器**：CDP 真浏览器 E2E 不在默认 `npm test` 内

---

*文档重梳 Phase 1（2026-07-28）：按 0.3.0 代码树重写测试地图；移除过时 `server.test.ts` 引用。*

## 工作区 UI/UX 回归（#469）

使用 Node22（先 `nvm use 22`）、本机 Chrome 与临时 Playwright 环境：

```sh
uv run --no-project --with playwright python chrome-extension/scripts/test-workspace-ui.py
uv run --no-project --with playwright python chrome-extension/scripts/test-terminal-review-ui.py
uv run --no-project --with playwright python companion/scripts/test-web-surfaces-ui.py
```

第一项运行真实 React App 和合成 Chrome/Companion 传输，覆盖宽窄断点、短屏、导航与确认/停止同时显示、历史键盘、设置定位、编程面板顶栏定位、长消息和离线。第二项使用真实 React/xterm 与录制协议帧。第三项提取实际 HTML 常量，只运行表现层（移除脚本、拦截网络），并断言非样式源码与基线一致。均不连接当前安装程序或企业账户。200% 等效 CSS 视口测试不是浏览器真实缩放或 WCAG 认证；Swift/Windows 原生窗口需平台验收。

## #471 设置与召唤器交互

会后纪要编辑（#955）使用真实 Chrome、会议处理器、临时会议目录及固定输出的本地模型服务。编译 Companion 测试产物后，运行 `uv run --no-project --with playwright python chrome-extension/scripts/test-meeting-workflow-ui.py --editor-only --artifacts <目录>`。覆盖旧会议重开、手工编辑、带引文的追问、两种批量修改范围及重新生成的覆盖确认。同一脚本的 `--minutes-only` 检查宽窄排版、截图来源与删除后的阅读体验。

会议画面留存的 Chrome 回归入口是 `uv run --no-project --with playwright python chrome-extension/scripts/test-desktop-meeting-mix.py`。该用例核对录屏与 PCM 音轨、JPEG 哈希、旧库迁移、数字变化兜底与删除。图表、滚动代码、表格识别和纪要回查的模型实测见[会议画面证据验收](audit/meeting-visual-evidence-20261124.md)。

在 `nvm use 22` 后，从仓库根运行 `uv run --no-project --with playwright python chrome-extension/scripts/test-settings-pages-ui.py` 与 `uv run --no-project --with playwright python companion/scripts/test-summoner-workspace-ui.py`。使用本机 Chrome headless、真实 React/HTML 和隔离传输，覆盖四档宽度、分类草稿与深链、语音迟到回调取消、隐藏快捷键录制、许可焦点隔离及召唤器输入操作顺序；不会改写已安装程序或真实配置。

设置入口与能力指引收敛（#798）在先编译 Companion（`npm --prefix companion run build`）后，从仓库根运行 `uv run --no-project --with playwright python chrome-extension/scripts/test-settings-798-migration-ui.py`（配合 `chrome-extension/scripts/test-settings-convergence-798-ui.py`）。脚本在 420px 与 1260px 两种宽度下以真实 `useWebSocket`（`--real-hook`）与 Companion 生产格式化函数验证：`SETTINGS_REQUIRED` 指针直达 `tools-network`、NetSec/shell `chat.error` 与已规范/人工备注原样保留、`NetSecSettingsSection` 首份 `modules.list` 到达前的待核对态与跨页 `available=false` 不可用态、`PacksPanel` NetSec 只读去重、shell 四态只读引导与取消确认、键盘逐级返回及普通设置迁移一致性；全程隔离零写入、零工具执行。配套单测与集成测试位于 `chrome-extension/tests/settings-convergence-798-ui.test.ts`、`settings-pointer.test.ts`、`shell-enable-2b.test.ts`、`shell-provision-ui-3.test.ts` 与 `companion/tests/integration/settings-pointer.test.ts`、`shell-provision-3-assistant.test.ts`。

模型中心回归覆盖命名连接、不同用途选择、旧模型继承、配置版本冲突和密钥脱敏。会议用例覆盖准备接收方、取消、显式确认和权限失效。先编译 Companion 测试产物，再运行 `uv run --no-project --with playwright python chrome-extension/scripts/test-meeting-workflow-ui.py --external-asr --artifacts <目录>`，可核对实际浏览器的导入、分段、取消、HTTP 429 与已完成段保留。转写服务是受控夹具。真实服务的识别准确率需要单独验收。

## #917 Windows 托盘快速对话

`.github/workflows/quick-chat-windows.yml` 在独立 GitHub 托管 Windows 桌面以左、右两个隔离 runner 运行 `quick-chat-windows-917.test.ts`。从真实 `dist/index.js tray` 的通知区菜单打开「快速对话」，核对 Chromium app-window 的实际边界、输入焦点、虚构草稿、宽窄切换和次级菜单 Escape；菜单项放开时立即以 `GetTickCount64` 记录本轮起点，并行只读采样原生窗口前台，按同一时钟的 `releaseTick + 10000ms` 判定，CDP 初始化不能续期；selftest 以 10000ms 接受、10001ms 拒绝，且不由驱动抢焦点；再以受控无浏览器路径观察真实 `rundll32` 系统浏览器回退。菜单验收在 Companion/WS 就绪后等待本托盘实际的 Mini `ready`，并汇合启动器已有的最后一次 burst 状态写入，避免把启动期的正常菜单重建误判为缺菜单；不新增固定等待，仍受原截止约束。驱动记录实际鼠标事件、稳定身份、立即现场及全部候选菜单，并核对目标 Win32 可见性与真实前台窗口身份。菜单期 helper 重建时，仅在原截止内重新绑定一次稳定身份，仍要求同一自有可见菜单及精确首项，不追加图标手势。两次菜单查找与实际点击共享同一单调截止；截图后重新枚举并以 `WindowFromPoint` 核对命中 popup HWND、托盘 PID、`#32768` 及可见性，遮挡时零输入；枚举观察到托盘身份变更时丢弃该次枚举结果，在原截止内重新绑定稳定身份后再核，旧菜单零输入；菜单点击把同一 Stopwatch 与截止传到发送处，在定位与记账完成后、按下前再次核时，过期按下为零，已按下无条件配对放开。selftest 以第一次及时、第二次越界、错误命中、枚举期身份变更和过期按下分别证明零次实际点击，正常按下恰好配对一次；过期按下用受控时钟推进到界外（伪造时钟固定读数，不实等），各对照完成时向 stderr 写闭集 `SELFTEST_PHASE` 标记，外层时限杀死子进程时仍保留最后完成相位；15 秒菜单、10 秒前台与 15 秒外层时限不变。浏览器窗口先用 Win32 标题、类名、PID 和可见性筛选，再用 UIA 的 `OmniboxViewViews/view_1017`（Name=`Address and search bar`）读取地址，正文编辑控件不作导航证据；仅当地址栏省略 scheme 时，将 `127.0.0.1:23403[/]` 与本次 `rundll32` 的精确 HTTP 根 URL 对照，其他主机、路径和查询均拒绝。selftest 同时以错误路径地址栏和正文精确目标 URL 验证该边界。仅预载附加本候选浏览器的回环调试端口和记录启动，不发送对话或调用模型。回退前先读取一次性测试账户的真实 HTTP 默认浏览器；Edge 首启按 [Microsoft 的 HideFirstRunExperience 策略](https://learn.microsoft.com/en-us/deployedge/microsoft-edge-policies/hidefirstrunexperience)只在该测试账户的 HKCU 设置并保存原值，验收后恢复。随后用其注册可执行文件和 `about:blank` 完成初始化，经 CDP 核对该次 PID 后关闭，再从原 `rundll32` 入口验证。草稿证据只描述同一页面在展开和次级菜单操作后的保留，不声称重开回退后读取了原始草稿。回退清理只关闭精确快速对话标签，后台 TabItem 不以 IsOffscreen 判为不存在，仍须有可点击矩形并在点击后核真实前台；创建并保留同进程 `about:blank` 见证标签，核目标消失、见证窗口与进程仍活。存活默认浏览器 profile 保留并记录，其他隔离文件删除，不要求同进程其他窗口退出。编译后入口为 `node companion/scripts/run-tests.mjs .test-dist/tests/quick-chat-windows-917.test.js`，需要 `CMSPARK_QUICK_CHAT_WINDOWS_917=1` 与 `CMSPARK_QUICK_CHAT_GESTURE=left|right`；不在默认桌面或当前用户配置中直接运行。

真实手势之前，验收先在本机把 app 浏览器启动一次（`menuAfterFirstLaunch`）。做法是同一产品启动行，向全新隔离的 `first-launch-0` 配置目录（在测试自己的根目录下，不在产品的配置目录内）打开本测试在回环地址上临时提供的一页静态控制页，等所请求的文档提交并完成，经 CDP 关闭，再确认该进程和文档完成时经 `SystemInfo.getProcessInfo` 记下的每个所属进程都已退出。这一步每次运行都执行，只有带 `timed-cold` 的派发省略它；顺序是派发实验的读负载（如有）、首次启动、菜单，有测试锁定这个顺序。`COLD_LAUNCH_CONTROL_917` 单独记录从启动到端口文件有效、到出现页面目标、到文档完成的毫秒数，以及所属进程个数 `processes`、是否全部退出 `ownedGone` 和是否关闭 `closed`，预算 60 秒。预算从开机单调毫秒读出，这一步的每个等待都听命于它：轮询在问机器之前先看预算是否用完，给浏览器的每次调用只拿到剩余的预算，且不超过 15 秒。没有执行（例如找不到 app 浏览器）或未在预算内完成，运行以 `APP_BROWSER_FIRST_LAUNCH` 失败；未能确认退出，以 `APP_BROWSER_FIRST_LAUNCH_EXIT` 失败；两种情况都不继续到手势，也不留下进程。未完成时回执写 `failure`，取值是闭集：`code` 是 `WAIT_TIMEOUT`、`CDP_TIMEOUT`、`CONNECT_TIMEOUT`、`CDP_CLOSED`、`CDP_REJECTED`、`ASSERTION`、`SYSTEM`、`OTHER` 之一；`step` 是停下的那一步（`start`、`port`、`connect`、`page`、`attach`、`document`、`processes`）；`afterMs` 是至多五位的毫秒数；至多再带一个本测试或运行时自己的名字（超时的 CDP 方法名，或 `ENOENT` 这样的系统错误码）。错误的原文留在机器上，它可以带路径。

这一步整体至多 95 秒：预算 60 秒，关闭调用 `Browser.close` 至多 15 秒，等退出至多 15 秒，强杀之后再等至多 5 秒。测试运行器给这条验收的时限因此从 180 秒改为 300 秒。这个数不是验收时限，只是整条用例的保护上限；被测的四项（菜单放开起 10 秒、15 秒菜单、15 秒外层、50 毫秒轮询）不变。慢的首启停在自己的失败码上，不停在运行器的上限上。更正：本节此前写「最坏情况的 110 秒」，PR 描述也这样写过，那个数不是严格上界。按 `cf75e9f5` 的代码逐项相加（不是实测）：预算用完之后，握手（5 秒）、`Target.getTargets`、`Target.attachToTarget`、末次 `Runtime.evaluate`、`SystemInfo.getProcessInfo` 和 `Browser.close`（各 15 秒）都不受 60 秒预算约束，再加等退出（15 秒）和强杀后的等待（5 秒），上界是 160 秒，180 加 160 超过 300。实测的一例：预算 3 秒、浏览器不应答时，那次启动 45 秒后才记下失败，因为 `Target.getTargets` 拿到了完整的 15 秒。把每个等待收到同一个预算之后，上界才是 95 秒，180 加 95 小于 300。15 秒菜单、从菜单放开起算的 10 秒前台截止、15 秒外层时限、50 毫秒轮询、真实手势与前台断言都没有改。

自动验收从此不再证明「该机器上的第一次启动也在 10 秒内到前台」，只证明冷首启能在 60 秒内完成一次导航并关闭，以及热启动下（随后那次启动）10 秒内到前台。原因在机器：托管机器上 app 浏览器冷首启要先把约 320 MB 自身文件从磁盘读入，端口文件才有效，第一次导航和第一个渲染进程也会迟到，而 10 秒前台截止从菜单放开起算。按自然运行（push、pull_request）的首次尝试计，2026 年 12 月 10、11、12 日失败的 job 分别是 3/52、18/34、5/42。自然运行 48941182968 里同一提交的左右两个 job：右侧页入速率 55 MB/s，端口在菜单放开后 7719 ms 才有效，失败；左侧 147 MB/s，3890 ms，通过。

独立 app 窗口经 CDP 关闭后，测试先在原 15 秒内对该浏览器快照中的每个 PID 实测一次 `ESRCH`，再开始准备系统浏览器。日志 `APP_BROWSER_EXIT_917` 记录完成数量。每个已确认退出的 PID 随即移出等待集合，末尾清理钩子复用这次等待的结果。若其他进程在首次观察到退出之前复用编号，测试仍可能超时。

定位启动延迟时，用菜单放开的 `menuSelectionTick` 对齐驱动的 HWND 采样、`QUICK_CHAT_CHILDREN_917` 与 `QUICK_CHAT_PHASES_917`。三个入口在 Windows 上共用开机单调毫秒。子进程记录区分自有 app 和向该 PID 移交前台的 PowerShell 的实际 spawn、异步错误及 exit。helper 成功退出仍须核窗口的真实前台。JS 记录专用端口文件缺失、不可读、内容不符或两行通过，以及同一次 DOM 采样中的文档完成、页面焦点和输入框焦点。每个状态保存首次、末次观察和次数，首次观察是上界。托管作业在安装依赖前建立专用 home、应用数据与缓存目录。

定位机器侧原因时，托管作业在启动托盘前另起脱敏的机器脉动 `tests/fixtures/quick-chat-windows-pulse.ps1`，输出 `cmspark-quick-chat-917-*-pulse-<gesture>.jsonl`，随第 8 步的隔离桌面证据保存。内容是系统 CPU、磁盘与内存计数，机器、处理器与磁盘型号，各进程按本轮序号的 CPU、缺页和读写增量，浏览器进程树的线程状态与等待原因直方图、新载入的模块名，以及该进程树连接的状态、远端端口和是否回环。首次见到 `chrome.exe` 或 `msedge.exe` 时写回此前 30 秒的环形缓冲，其后 20 秒约每 50 毫秒细采样，其余时间约每 250 毫秒粗采样。记录不含进程号、命令行、窗口标题、地址或路径，浏览器配置目录只保留基名与内层目录名。进程表里线程数组与计数块的位置在启动时从实测数据自定位，`QUICK_CHAT_PULSE_917` 的 `start` 给出自检结果；脉动只用于诊断，缺席或出错不改变验收结果。脉动脚本自己的失败（`k` 为 `error` 的行）只写停在哪一步、错误的类别、类型名和内部类型名（取自固定名单，名单外记 `other`）、HResult、原生错误码、消息的长度和行号；不写消息，也不写路径。`QUICK_CHAT_PULSE_917` 在日志里重复至多五行，同样只有这些名字和有界的数。读负载夹具的失败行是同一套字段。`BROWSER_FILES_917` 给出所用浏览器自身文件的个数、总大小与最大文件的相对名和大小，用来与启动期间磁盘读走的字节数对照。

带实验输入的派发（`load-<读线程数>` 或 `timed-cold`）在验收出结果之后，用同一产品启动行再向全新隔离的 `warm-launch-1`、`warm-launch-2` 配置目录各启动一次，打开本测试在回环地址上临时提供的一页静态控制页（带标记元素，不触达产品自己的服务），`WARM_LAUNCH_CONTROL_917` 记录从启动到端口文件有效、到出现页面目标、到所请求的文档提交并完成（标记元素存在）的毫秒数，用来区分本机首次启动的开销与每次启动都有的开销；新页面目标在仍显示初始空文档时就报告文档完成，所以以所请求的文档为准。这两轮只是诊断，不是结果的条件：自然运行（push、pull_request）和空输入的派发都不跑（`warmLaunchRounds`，有测试锁定）。它们在用例的收尾钩子里运行，每轮预算 15 秒，连同关闭至多 50 秒。钩子里出错只写一行 `WARM_LAUNCH_CONTROL_917`，不能让已经通过的验收变红；某一轮没有关干净时，它留下的配置目录只记一行 `ROOT_CLEANUP_FAILURE`。不在托管运行器上时记 `not-hosted`，未能确认 app 窗口退出时记 `app-window-unconfirmed`，两种情况都跳过。

手动派发（`workflow_dispatch`）可以带字符串输入 `experiment`，为空时与自然运行相同。`load-<读线程数>` 让 `tests/fixtures/quick-chat-windows-diskload.ps1` 在验收期间以无缓冲方式读镜像里其他不小于 4 MB 的文件，让磁盘保持忙碌（不读 app 浏览器自己的目录），每秒只记读到的 MB 数和平均每次读的毫秒数，不写文件名、路径或标识；`timed-cold` 省略手势前的首次启动，让真实手势直接面对冷首启；两者以 `+` 相连。读线程数是不以 0 开头的两位以内整数，至少是 1：`load-0`、`load-00`、`load-01` 不是实验。`load-0` 此前会与空输入一样既不加载也不跑诊断轮，却让人以为带了条件；现在它与这些写法一律被拒绝（`UNKNOWN_QUICK_CHAT_EXPERIMENT`），包括旧名 `cold-control`。push 与 pull_request 运行里这个输入为空：工作流只在验收那一步把它作为 `CMSPARK_917_EXPERIMENT` 传入，默认值为空，所以自然运行既不启动读负载，也不省略首次启动；读取工作流文件的测试锁定了这一点。读负载夹具有硬上限，作业不会因它挂住：脚本开始后至多 240 秒自行结束，不论停止文件是否出现；`-MaxMs` 只接受 1000 到 240000，调用方抬不高上限；启动它的测试到 300 秒仍未见到退出就结束该进程。夹具的上限自测只在带实验输入的 Windows 派发里运行（`DISK_LOAD_CAP_917`），自然运行不执行夹具。

隔离 app 验收同时开启 `CMSPARK_917_HANDOFF_RECEIPT=1`。已绑定的 helper 以 `GetTickCount64` 记录进入移交函数和首次返回，只写固定的阶段及原因。移交之前 helper 先核对身份，任一项不成立就记 `identity` 并返回，不发消息：两个进程的句柄都持有，托盘与浏览器不是同一进程，浏览器主模块路径与启动它的命令一致，两个进程的创建时间都早于「记录的启动时刻加 1 秒」。这 1 秒是容差：浏览器的内核创建时间可以略晚于启动回调里读到的墙上时钟（托管运行器上量到的差值在几毫秒以内，以回执的 `d=` 为准），没有容差时刚启动的进程会被当成复用的编号，窗口已就绪却不移交（#1093）；创建时间落在容差之外的进程仍记 `process-start`。完整回执的第二行末尾带 `d=<毫秒>`，即浏览器创建时间减记录的启动时刻，带符号、至多五位，超出 ±99999 记 ±99999，所以下一次不必靠机器脉动去夹这段差值。对照脚本 `tests/fixtures/quick-chat-handoff-control.ps1` 保留 helper 的托管守卫，只把 Win32 声明换成不向桌面发消息的替身，逐个场景核对回执；其中 `fresh-spawn`（创建时间晚 8 毫秒，照常移交）和 `reused-pid`（晚 60 秒，`identity process-start`，`d=60000`）锁定这条界线，`reused-pid-hour`（晚一小时，`d=99999`）锁定差值有界。子进程记录在 stdout 关闭后区分缺失、仅进入、无效与完整回执，每行至多 128 个字符。完整回执给出是否调用 `SendMessageTimeout`；返回零表示交付未获确认，非零表示 API 调用成功。前台和输入焦点仍分别以原生观察和页面采样判定。

回退清理以页名绑定原目标，原目标另以 runtime ID 绑定。标签的可访问名称等于页名，或等于页名后接浏览器自己的一行（` - Memory usage - <数字> <单位>`），其余名称一律视为另一页面。这一行来自 run 48971313731 右侧 job 150622564913：未见配对的那一段跑了 141 次枚举，最后一次的两个标签都带这一行，而不到一秒前绑定原目标时它的名称只有页名。浏览器何时加这一行未查明。见证导航后在同一次枚举中绑定唯一的原目标和唯一的 `about:blank`。发出关闭键前，在原前台 HWND/PID 下复核两个 runtime ID 各出现一次，精确 Omnibox 地址匹配，原目标元素确实选中，见证仍在且未选中。共享的 15 秒截止同时约束等待和实际发送。上述条件均成立时，`ready-name-changed` 记录原目标的可访问名称已变化。`browser-witness` 记录接受配对时两个名称是否带浏览器的那一行，见证的名称只记形状（`witnessShape`）。标签的可访问名称是浏览器当时打开的页面，留在机器上：`browser-tab-candidates` 与 `browser-tab-pair-unreached` 对每个标签只记名称的形状和长度（至多 4096），形状是 `page`（等于页名）、`page+line`（页名加那一行）、`blank`、`blank+line`、`other` 五者之一，不记名称本身。合成树的对照同时核对这三个记录只含形状、长度和位置，页名、那一行与 `about:blank` 都不出现在记录里。合成树覆盖改名后的原目标、同名替换、原元素失效、错误地址、第三个标签被选中及发送前切换，也覆盖这一行出现在阶段开始、导航后首次枚举和重新选中三个时刻；只带这一行的一部分、或页名后接其他文字的名称不被接受。合成树对照在 stderr 写 `QC917_CONTROL_PHASE <相位> <毫秒>`：相位是 `functions-loaded`、`types-compiled`、29 个场景名和 `done`，至多 32 行，都是对照自己的名字加一个有界整数，进程被杀时能看出停在哪个场景。该对照进程的 15 秒时限不变；`91964a58` 的自然运行 49137350378 左侧 job 151154100613 里它在 15051 ms 被杀，而同一提交在派发 run 49136902235 左侧 job 里同一对照只用 3151 ms 通过。那个 job 里排在前面的另一条要起外部进程的测试（编译一个小 C# 程序、再起 Node 子进程，不经 PowerShell）用了 3685 ms，同一次运行的右侧 job 里是 898 ms，最终头六个 job 里是 777–1307 ms；其后的两个 PowerShell 对照 796 / 615 ms，正常。这属托管机阶段性卡顿，物理原因未观察。

回退清理的账本另有几行用于事后定位。阶段开始时 `browser-tab-candidates` 记每个标签名称的形状和长度、是否在屏幕外和边界矩形。配对阶段（原标签与 `about:blank` 见证在同一次枚举里出现）到截止仍未见配对、且最后一次枚举没有拒绝时，写 `browser-tab-pair-unreached`：已用毫秒数 `elapsedMs`、枚举次数 `probes`、最慢一次枚举的毫秒数 `slowestMs`，以及当时每个标签名称的形状和长度、是否在屏幕外、边界矩形和是否为绑定的原标签 `original`。配对成立时写 `browser-witness`，其中 `targetDecorated` 与 `witnessDecorated` 记录接受配对时两个名称是否带浏览器自己加的那一行。重新选中后原目标的名称已不是页名、而其余复核都成立时，选择复核返回 `ready-name-changed`，仍允许在原截止内发出关闭键。

前台观察器在原采样轮次记录自有可见启动标题 `127.0.0.1_/` 与最终标题各自的候选数，唯一匹配时记录其 HWND/PID，同时读取当前前台 HWND/PID 和本轮 tick。观察结束后一次写入 `foreground-samples`，最多 128 轮，`incomplete` 标示记录不完整。启动标题只用于观察；通过仍要求原截止前采到最终标题的自有前台窗口，随后与 CDP 和实际紧凑窗口核对。

2.0 的发布验证使用 [#1084](https://github.com/nehcuh/cmspark/pull/1084) 的同一套驱动。除常规左、右键验收外，单独派发 `timed-cold` 在另两台机器上直接冷启动，分别查看结果。四次手势都从菜单放开起算，10 秒内必须取得正式标题的自有前台窗口。

[托管机的一次冷启动](https://github.com/nehcuh/cmspark/actions/runs/49189255791/job/151320273796)在手势后 11906 毫秒取得端口，13953 毫秒收到文档请求，13968 毫秒完成本机响应，14984 毫秒观测到页面和输入焦点就绪。此时端口出现前就已超过前台预算。浏览器导航计时另以导航开始为零点，两组值不可直接相减。记录只含阶段、布尔值和时间，不收集网页内容或凭据。

## #473 对话管理

`uv run --no-project --with playwright python chrome-extension/scripts/test-thread-management-ui.py`（先 `nvm use 22`）验证真实 App 在320/390/759/760/1440宽度的创建/管理入口、手动分类保存与拒绝、AI标签保留、AI提取/规则整理/图谱调用，以及320短屏下停止/风险/确认优先级。运行时传输为隔离 fixture，不连接真实 Companion。后端 `thread-digest.test.ts` 验证分类字段通过真实路由写入、AI digest 替换后 reload 仍保留、非法输入拒绝；扩展 `thread-management.test.ts` 验证 ACK/错请求/未回显字段不构成保存成功。

Brand/tray (#474): `node chrome-extension/scripts/generate-icons.mjs` and `node companion/scripts/generate-tray-icons.mjs` generate shared-geometry assets. On macOS, `uv run --no-project --with pillow python companion/scripts/test-brand-rendering.py` renders the production Swift function offscreen and compares 18 size/color combinations to JS PNG output. It does not start the tray. `bash companion/src/tray/build-tray.sh` verifies native compilation. `tray-status-474.test.ts` exercises the actual compatibility menu shape and action map after the title/header removal.


## #571 hosted AX 原生失败观测

`companion/scripts/build-ax-native-571.mjs` 仅给未发布的原生验收 host 加 `CMSPARK_AX571_DIAGNOSTICS` 编译条件；普通 host 的 locate JSON 形状不变。同次 locate 结果只附固定 `ax571Reason`，区分 CG/AX 绑定拒绝、完整复核变化与遍历未找到，不输出标题、窗口 ID、几何或任意异常。日志里的固定阶段不是唯一系统根因，也不是动作成功回执。

owned 夹具用现有两次 CG 读取，记录首次/第二次 target、sibling 绑定的八种有限理由和原 stable 布尔值到私有 `ready.json.binding`。父测试只接纳同一 0700 目录、当前用户的 0600 单链接普通文件；长度至多512字节，禁止符号链接，读取前后复核身份与稳定性。缺失、模式不符、字段非法或写入/读取异常仅丢弃观测，原 locate 断言、ready 条件、20秒期限、E-Stop 与后台效果/焦点/光标/z-order 和 owned 清理继续原样生效。

现有 MJS 入口用有界惯性 seams 验证这些路径，不运行 Swift/AppKit 或证明真实原生成功。真实 macOS 编译、AppKit 必需动作及全部生命周期仍必须通过 hosted 原生步骤；WK 仅精确已知 Gap 可经 fresh zero-effect/同轮四 oracle 验收，正常已定位动作仍走原路线。组件绿、日志字段或受控测试不能替代它。不要在用户桌面启动此夹具。


### #571 traversal failure observation

The unshipped acceptance host built with `CMSPARK_AX571_DIAGNOSTICS` may attach `ax571Traversal` only to a `found:false`/`TREE_EXHAUSTED` locate result. The parent emits `AX571_TRAVERSAL` with schema 1, nine fixed booleans, depth 0..50 and `EMPTY_FRONTIER`/`DEPTH_LIMIT`, or null for invalid/unknown observation. Flags describe branches encountered anywhere during that one call, not the properties of a particular node or the historical WK cause. They contain no names, roles, titles, IDs, PIDs, paths, frames or error text. Shipping serialization and all existing AX/CG calls, hidden/size/name/children/depth decisions and strict native assertions remain unchanged. The canonical `ax-native-571.test.mjs` entry statically imports the source-derived traversal controls; CPU projection is not a Swift SDK/native result. True hosted Mac validation remains required.


### #571 已知 WK Gap 与原始最低 DoD

原票允许每行 Delivered/Refused/Gap，只要求至少一条真实后台动作。d66 head `d66da90e92f99c439cdd98280733e34c7499e6b1` / CI39166888090 的 AppKit press 已有 target effect 与完整 oracle；同轮 WK 在 locate 前置后因 TREE_EXHAUSTED 失败，缺 after-oracle，原2P1F历史保留。

新分支仅接受 WK 的 own foundfalse、确切 TREE_EXHAUSTED 与完整有效 traversal EMPTY_FRONTIER/depth<50。安全/当前 owned binding/initial sibling/estop 后，必须 fresh after snapshot、同一严格全 z-order/focus/cursor/derived noLeak 比较，双 marker 不存在及原 finally owner-close/lease 清理；不执行动作，不制造 Refused/unsupported 码。其它拒绝/未知/null/畸形/permission/timeout/cancel/DEPTH_LIMIT 仍硬失败；原 AppKit 与正常 WK action/role-negative、至少一条 Delivered 均保留。新 head 全部原生/CI 门尚待真实通过，不把 CPU 或旧 AppKit 证据当新 WK 动作成功。TCC责任归因仍 UNKNOWN、generic executor Mac AX 接线残余不变。


## #476 原生永久归档

永久受控测试位于 `desktop-thread-archive-store-476.test.ts`、`desktop-thread-archive-channel-476.test.ts` 和 `desktop-archive-renderer-476.test.ts`。它们使用真实 canonical ThreadManager、HMAC/channel 和 DOM 代码，验证 peer archive／restore-null 保留、旧无归档字段重复索引兼容、自动清理保护、目标／状态版本／活动／断连拒绝，以及 rename 已提交但回执丢失时的 SAVE_UNCONFIRMED。未知归档索引仍拒绝写入，不为普通旧重复行兼容放开 archive snapshot／commit。

真正的平台验收沿用现有 `desktop-native-thread-metadata-476.test.ts` 的 OS／surface lease／清理链，新增 `#476 actual native permanent archive history restore and lost ACK use the canonical index`。Windows/macOS 必须真实编译并运行该回调：实际 owned 窗口键盘、归档视图、原历史、恢复、忙碌拒绝及真实保存 ACK 丢失。成功需要十次键盘动作、三次真实提交及专属离线终态76；普通退出0不算通过。Linux 的平台 skip 不算原生成功。原20秒预算、原测试列表和权限门不放宽，不在用户桌面启动验收窗口。

当前桌面协议v8的方法表、launcher、两 host、builder 和原 fixture 消费者必须一致；固定三段 read 例外仅 archive.list／archive.state／browser.status／browser.tasks 四条，不开放通用桌面 RPC。原spec及实施计划见 [归档合同](superpowers/specs/2026-10-19-desktop-thread-archive-476.md)／[计划](superpowers/plans/2026-10-19-desktop-thread-archive-476.md)。


## #476 浏览器任务纵向切片

`desktop-browser-task-476.test.ts` 使用 stock renderer、真实 HMAC/channel、canonical run 注册、真实 adapter 和 ThreadManager 保存／reload，配合受控 provider／Chrome API 接口，验证选择不是执行、15秒内绑定后模型延迟不续期／不丢同一运行限制、精确 peer/tab 和零背景激活。实际工厂与原 pending-map／BrowserBridge 的 CDP／scripting 读取闭包另核，不能把受控 API 当浏览器证据。永久负控覆盖同名／错 peer、旧 ACK、A/B/A、失权、导航观察、错误租约、已有确认、64容量与取消后挂起调用。

真实扩展源码经 Owned 加载器加载：读取、转译和编译模块及其相对依赖都在计时运行之前完成，原 1000ms 时限只约束脚本执行，没有放宽。源码边界、受控页面、后台标签身份和求值顺序都不变。永久负控另含计时运行期间读取依赖源码的次数为 0、每次运行的时限都是 1000ms，以及永不让出的脚本仍按原 1000ms 报 `ERR_SCRIPT_EXECUTION_TIMEOUT`。

本批源验证不启动真实浏览器或本机原生 host。后续精确 head 的 Windows/macOS native 与真实已认证扩展证据仍为验收门，旧归档／MCP／资源／对话原生回调也必须保留；没有为本片伪造新 native PASS 或改变原预算、测试列表和平台 skip。背景读取不允许 image phase1／phase2 或 unknown 分支绕过矩阵；非 native 路径保留原语义。方法表实际 v8/read11/renderer25/native27，controller-only retire 与 confirmation 决策均不进 renderer 表。

### 并发企业注册夹具的授权回执（#625）

`enterprise-registration-625.test.ts` 的真实 first 子进程先独占写完自有 `first.issued.tmp`，关闭写句柄后 rename 为 `first.issued`。父进程保留原存在性等待和严格 JSON 解析，避免在最终文件刚创建但内容尚未写入时读取空文件；不增加等待或解析重试。两个真实竞争注册、失败方 `INSTANCE_BUSY`、获胜身份及已签发 grant 仍须全部通过。源驱动的 ownedFS 对照在真实 open 与首次写入之间观察旧／新发布路径，不能以手造回执代替实际 grant 验证。

### Windows 原生管道夹具的 JSON 就绪回执（#605）

`cross-os-process-605.test.ts` 的 protocol fixture 用自有 `.pending` 文件的独占写入、关闭及 rename 发布完整 ready JSON。确定性 CPU 控制在实际写入开始时检查最终文件仍不可见，写入失败时不能宣布协议就绪；不通过增加等待、重试 JSON.parse 或捕获语法错误绕过断言。Windows CI 仍需真实验证双向管道、继承 cwd、ignored stdio 及进程清理。


### #722 待启动提案有限生命周期

`acp-offered-lifecycle-722` 执行真实 manager 方法与 config sanitizer 的受控 CPU 回归：4/64/15min 提案元数据界限、未知时间保守拒绝、保护 confirmed/running/准备与 owned child、固定1配置、原 WS selected-session 校验。`acp-busy-feedback-722` 继续执行真实 manager/dispatcher/handler、原真实 slot-close callback 和 R2准入 receipt，另补既有offer原快照确认／重复／取消／过期／配置失效／foreign owner／批准前容量拒绝。模型 propose 不再把 offered 当执行槽，因此旧提案断言改由四提案边界测 busy，而执行槽始终由实际 start/close 控制。

`coding-offered-lifecycle-722` 使用真实 reducer、生产 JSX／onClick、原 send helper 与 React SSR，验证同线程选择、ABA旧选择拒绝、非选中回执隔离、过期不自动换下一项和显式启动请求形状。它是受控组件／事件投影，不是 mounted browser、真实 Agent 或 Windows native。

## #480 Windows closing 取消入口回归

`desktop-native-windows-480.test.ts` 的原20秒 native callback 以同一 owned abort promise 覆盖 metadata race 与发送 `desktop.close` 后的 exit 等待；already-aborted 在 launch 前拒绝，finally 先卸载自己 listener，再执行原 retain／captured child terminate／真实 exit／WS与server close／settled。取消仍是失败，不能因 cleanup 完成变成 PASS。原退出0／HMAC通路／四元数据／native window／lease 断言不弱化，不加 timer/retry/等待额度。

`desktop-native-close-lifetime-480.test.ts` 提取该真实整段 callback，使用明确惰性 network/auth/child/surface seam 覆盖 normal、metadata/closing abort、held exit、preaborted、launch/send throw 和 window 拒绝。它不是 Windows/WebView2/native 运行。main1dde deadline/closing 后 exit0 的实际原因仍 UNKNOWN；`childExited` 是 JS onExit 已送达，不独立证明此前 OS 进程仍活。精确新 head 仍须在原20秒下真实 Windows 自然完成；不要无变化重跑、延长时限或以纯CPU通过替代原生门禁。

### #480 hostile cancelled-navigation completion fixture

The unshipped Windows acceptance variant observes the exact blocked top-level navigation ID and ready document generation. It emits the existing `REMOTE_DENIED` marker and issues the existing popup script only after matching `NavigationCompleted` reports unsuccessful `OPERATION_CANCELED`, all getters succeed, and the current top-level Source/generation remain owned. Starting alone, unrelated/duplicate completion, failed getters, changed document, or foreign sender cannot advance. Shipped native source and the Mac fixture remain unchanged.

`desktop-hostile-completion-480.test.ts` lowers the actual limited C++ fixture bodies and drives a controlled event schedule, including LF/CRLF generator inverses and exact UINT64 identities. These are CPU/source controls, not C++ compilation or WebView2 execution. Exact-head Windows native acceptance must still finish naturally within the original 20 seconds with all original markers/assertions and cleanup; the historical timeout cause remains unknown.


### #739 bounded-N bridge / 多会话视图

- `companion/tests/acp-bounded-n-739.test.ts` 直接执行真实 manager、saveConfig、WS handler 与实际工具 L2／dispatch 分支，进程、确认、文件和时钟均为显式惰性 seam；覆盖 N1/2/4、同 Agent、降额／禁用、prepare／exit-before-close／failed-spawn／fallback 与替换对象。该 CPU 证据不是原生或真实 CLI 正控。
- `chrome-extension/tests/coding-bounded-n-739.test.ts` 执行真实 reducer／private send producer 与完整 WS listener，覆盖有序 membership、同线程／跨线程 ABA、唯一回执、Stop先于Start回执、manual-entry、compact marker与legacy未知关联。原522／607／722／727消费者按已批准新容量／显式选择合同同步，保留其 owner、真正close、工作区和拒绝断言。
- `companion/tests/integration/acp-bounded-n-739.test.ts` 仅 Windows CI 执行：N1/2/4各创建精确 owned Node bridge，以原子 JSON marker 确认真实独立 PID 重叠，同 Agent 拒绝、取消一方后另一方仍活、真实close后仅释放其槽。每case45秒、marker20秒、原bridge10秒，不扩时限／权限。它不启动配置的 Agent/provider，不是本机已跑证据；非Windows注册后显式skip，必须在真实Windows计数通过。
- 原607六个受管close／probe→fallback场景完整保留，当前case不以UI closed、cancelACK或exitCode提前释放。源审批、一次必要共享locked ARM与精确head/main完整CI另行验收；不能凭多个offered、VM、SSR或ARM单独关闭整票。


### #726 当前对话目录提示（开发候选，分层验收证据）

`companion/tests/workspace-hints-726.test.ts` 执行真实 workspace.pick 分支和整份原生 helper 的惰性导入；`acp-workspace-priority-726.test.ts` 执行真实 manager/handler/提案工具生产结果，并喂给提示观察器；扩展 `tests/workspace-hints-726.test.ts` 执行完整 live hook、reducer、实际 Panel JSX/点击及晚回复 callback。CPU seams 不启动 shell/Agent/浏览器/原生选择器，不冒称真实 L2 或 OS 导航通过。

提示最多三个、仅内存；仅当前实时 start/result 配对且 shell exit0/no-timeout/no-abort、ACP 实际 offered 可纳入。`cwd` 标为进程启动目录，严格字面 `cd` 只标参数声明；不解释泛 `--cwd`、环境展开、文件父目录或 MCP 远端本地性。初始首片未收 Git 提示；本版仅按上文既有 Git 状态请求关联契约纳入。真实连接广播须在提前返回前退休旧视图与两种未完成的回复／发送确认，重连只接纳新连接的请求。未知／折叠／失败及历史回放均不补候选。

显式点击只给既有 `workspace.pick` 传可选 initial_path/request_id，不代替原 native OK；取消（即使 SelectedPath 保留提示）零绑定，选中其它目录绑定实际返回值。原 picker120秒、ACP/L2/45秒、plan_readonly 和 setWorkspaceRoot 的单次原生收据条件不改。服务器在两个 await 后复核原 thread 对象与真实当前 panel socket；UI A→B→A／断线的旧反馈不能改新选择，真实用户仍可确认原A（只绑定A，绝不B或自动启动）。

独立 owned 夹具的6项受控 mounted 验收使用真实 ReactDOM/createRoot、完整 CodingAgentPanel、context／canonical reducer／whole useWebSocket、实际 App 的 Panel JSX/props，以及真实 shell 消息 producer；实际候选 DOM 点击经完整 workspace.pick case 的 native-return seam，由该实际 case 生成的回执驱动重渲染后，只有明确 Start 才发出带实际所选 workspace_root 的 acp.ui_start。Chrome runtime／ACK／广播、原生返回／FS／receipt／持久化是显式惰性 seam，ACP Start 帧只捕获不执行。

另一个远端 Windows 原生用例已验证真实 picker OK/Cancel、原线程绑定与合成 ACP 进程实际 cwd；它不从物理 Panel 发起。这两类证据不是同一次物理浏览器／原生 e2e，也不证明真实 MCP 服务、真人确认或真实 Agent/provider。候选仍不绑定，原生门禁独立，整体验收以精确发布 head/main CI 通过为准；0.6.14 仍为开发版，不据此 tag/release。


#726 R2：真实 server 的 tool.start 参数摘要不包含 command，故首轮手工 command seam 不代表可达能力。新增 `shell-workspace-declaration-726.test.ts` 执行整份 shellExec（惰性 child）、真实 server start 摘要与 adapter result 序列化后再喂真实观察器；仅原 exit0／无超时／未取消输出可选 declared_cwd，cwd 仍为 spawn cwd。严格已知 cmd 或 /bin/sh 的完整字面 cd 语法，不执行／展开／猜目录，不发送命令或后缀。重复活动 tool ID 后保已验证提示，但本选择／连接后续收集停用，直到真实选择／连接变化；没有隐藏墓碑或自动重试。ALM／C1 等 Unicode 控制、格式、surrogate 与行分隔符路径拒绝；cmd 单引号不当 POSIX 引号。R1 全源码／27回执和4个真实反例保留；独立 Windows 原生证据见上，精确发布 head/main CI 保留原门禁。

### #726 remote picker thread-scoped discovery

`picker-native-discovery-726.test.ts` lexically projects the actual unshipped C# decision bodies with inert API facts; it does not execute PowerShell, C#, Win32 or UIA. It preserves the original coordinator/transport controls and covers a live hidden-owner modal with MainWindowHandle zero, exact child-thread PID/TID checks, unique visible #32770, 64-thread/256-callback refusal limits, empty versus partial native enumeration, and original captured HWND/root/UIA/OK/Cancel rechecks. No desktop enumeration, title targeting, input, foreground change, polling, retry or timeout expansion is added. A separate hosted Windows acceptance has established the original OK/Cancel binding and synthetic ACP process cwd; retain the exact published head/main platform gates. This is separate from the controlled mounted Panel evidence; the prior120781.7155ms failure's cause remains UNKNOWN.

### #725 terminal-tail consent and readonly boundary

`terminal-tail-725.test.ts` executes the whole production session/handler/formatter/private-reader functions under inert process/env/audit/timer seams, plus actual private server-property/source parsing. It tests output-only collection, legacy/current-object consent, two disclosed L2 branches, cancellation/failure, socket/thread/worker/plan refusal, zero read-side input/process effects, close privacy, UTF-16 split normalization, control expansion and exact8192byte/8000char output framing. Synthetic output is not a native PTY run, user approval, provider call or proof of model injection resistance. Real exact-head Windows/macOS PTY echo/>8KiB/closed-tab and original owner/L2/cleanup acceptance remain future hard gates; no timeout/skip/retry relaxation.


### #725 pinned Windows PTY worker source correction

`node-pty-worker-retire-725.test.ts` 用锁定 beta.15 的真实 Windows JS 与实际 PTY session 函数、惰性 native/socket/worker 边界核对自然退出后的 worker 退休；这不是本机 PTY/Windows 验收。上游 JS 保留 MIT 版权和来源，x64/arm64 原包分别按 companion lock integrity 校准。补丁只在 `_cleanUpProcess` 的原输出 destroy 后调用既有 retained output-worker dispose，沿用原始 flush/terminate；不在退出后调用数值 PID kill，不证明所有 HPCON 已释放，pre-ready deferred kill 仍单独待核。

正常 companion postinstall 与两个 Windows 打包入口使用同一精确源码补丁。非 Windows 不查询 native 包；正常安装无 optional PTY 包/不支持架构时报告 NOT_INSTALLED/NOT_SUPPORTED 并保留原终端不可用降级。Windows 打包必须有匹配包且修正成功，完整真实 companion lock 的独立读取上限为256KiB；package/source 文件仍各128KiB，均完整读取且不截断。未知版本/完整性/源码、别名/身份替换或不完整写入均拒绝。受控 CPU 不能替代新 head 的原两条真实 PTY 测试、20s/6s/45s 原预算和完整 canonical；当前长时间 pending 的具体原因仍 UNKNOWN，不以本修正假定历史根因。


### #723 D3 同连接只读同意候选

`companion/tests/computer-readonly-session-723.test.ts` 沿实际普通chat evidence binder→whole server executor→真实ThreadManager/L2/confirmation manager/token，验证首次deny、真实origin批准后复用/fresh token、privileged同形不授信、重连/subject ABA/取消/失权/失败清理及单连接pending接续；另实际executor→原dispatch广播→focus producer验证presentation-only started标记、混入注入/paused/首次heavy/nonce原行为。捕获/OCR/证据等OS边界仅inert DI，既有45秒/权限/注入G1不改；限率用独立账户和原常量，失败捕获也计。受控CPU不是人工批准、真实浏览器或Windows native。

首次确认可见范围明确为当前认证扩展端点/对话/App，仅全describe/screenshot/wait；无新TTL/具名Chrome profile证明，不借G1跨重连。D2 HWND正身份/双帧mask仍未完成；D1真实Windows及发布head/main的实际门禁继续独立，不能由本测试关闭whole723。

### #723 Windows observation quality

The focused inert families are `computer-capture-self-723` (existing ownership/fallback controls plus actual adapter/executor taint), `computer-observation-723` (closed parser, bounded actual C# source lowering, real owned evidence serialization and model framing), `computer-l2-preview-image`, and extension `computer-task-state`. Related executor, OCR, preview and Windows error mapping tests retain their existing assertions. Source lowering and runner seams do not compile or execute PowerShell/C#/Windows APIs; fake sealer bytes do not claim real encryption.

Required later Windows checks: usable PrintWindow, overlapped BitBlt, stable sampled-empty BitBlt, API/identity/DPI/limit refusal, passive minimized/nonforeground refusal, credential blackout, quality on model/UI/preview/evidence, unchanged injection/dialog/stop/cleanup gates. No local screenshot, browser, foreground rescue, native test or provider is needed for the CPU controls. Native-mask requirements remain incomplete; scoped read-only admission is described in the D3 section above. No new hosted Chrome runner is assumed.


### #723 D1 Windows capture producer (independent remote acceptance)

`computer-capture-native-controls-723.test.ts` runs inert helpers and whole-callback VM controls. `computer-capture-windows-native-723.test.ts` registers five Windows-only hard cases automatically discovered once by the existing canonical Windows CI runner (no duplicate #572 step entry): default real PrintWindow, passive minimized/nonforeground refusal, forced-after-real-PrintWindow BitBlt partial and owned NOACTIVATE overlay occluded. Each retains fresh owned WPF/real helper children through close under45s/15s remaining budgets. No screenshots/raw metadata are printed. The one test-only variant changes observed printed=false after the actual PrintWindow call and is inverse-checked; it is not natural PrintWindow failure or a production option. Only the exact changed-head five-mode Windows result can complete this gate; the #572 UIA job alone does not prove this capture path.


### #476 terminal acceptance within the #705 / #747 composition

`desktop-terminal-work-705`, `desktop-terminal-renderer-705` and `desktop-terminal-native-controller-705` are guarded CPU/source controls for the actual HMAC channel, terminal actor, canonical thread store, existing PTY API with an inert spawn callback, and exact controller/renderer source. The renderer host is a controlled DOM/xterm seam; no browser, native window, real PTY process or human approval is claimed. The same-owner terminal shell confirmation must leave `readPtyTail` unavailable; the existing model-tail grant is separate.

The isolated terminal-runtime acceptance adapter consumes an explicitly prebound canonical root and advertises no Agent capability. The composed product retains #705 workspace selection, read-only Explorer and Agent methods under method-set v10; its full local-runtime actor and the terminal-only injected actor are selected exclusively per connection. Keep current archive/browser capability members and ACP execution claims; the existing PTY core is unchanged. Closed metadata is retained for explicit return until a later open actually succeeds, then retired; a close request does not free the backend's actual closing slot. Normal configuration, source-reading consumers, fixed offline assets/integrity, and finite negative controls remain required.

Independent changed-head Windows/macOS terminal-native acceptance is **NOT_RUN** for this candidate: actual native confirmation → owned PTY/xterm keyboard/Unicode/resize/Stop/actual close → explicit selected-return confirmation → same-thread durable reopen. Original45s native lifetime, owner/nullcaller, cleanup and strict foreground oracles are not weakened. The composition also retains the #705 workspace picker/XCTest/ACP native callbacks and their independent assertions. Source integration does not complete them; no skip, unchanged rerun or CPU substitute completes those gates or whole #476.

### #476 用户终端的远端原生载体

`build-desktop-native.mjs --test-fixtures` 生成不随产品交付的 `acceptance/terminal`，沿现有 `desktop-native-thread-metadata-476.test` 串行文件与 surface lease 验收。新增回调要求实际 GitHub Actions Windows/macOS、canonical owned 数据目录与真实 @lydell PTY；无 MockPty、平台冒充、testSetSpawn 或回执伪造。它涵盖原生拒绝／取消零启动、真实 shell Unicode 与超过16KiB输出、逐帧 ACK、resize、Stop／实际进程退出及 partial 摘录的原对话重开。原生按钮和键盘激活是合成测试而非人工批准。本机禁止运行；CPU 控制与 native 编译／运行结果分开记账，不以载体存在称为 native PASS。

Windows 验收控制器仅通过本次自有 WebView2 COM 对象串行发送固定 `Input.dispatchKeyEvent`，逐字符后 Enter；每次完成回调后才发下一事件，最多一个活动动作与一个待处理固定动作。它验收原生宿主浏览器引擎输入 → 实际 renderer/xterm → 实际 PTY，不证明 Win32 键盘队列、物理键盘或真人操作。当前文档／owner／epoch、真实前台、`isTrusted`／activeElement、原生确认和45秒边界仍严格要求；未清空输入不得完成，不使用 focus rescue、DOM 假事件或 `insertText`。CPU 源码控制不证明这些原生条件已通过，原 Windows 超时的唯一原因仍未知。

终端输出验收的两个观察器均要求公开 active buffer 中的完整 `D476_TERMINAL_中`。Node 侧独立使用同一固定 xterm 包，按实际成功 open 的尺寸初始化，串行处理原始字节、实际 write callback 和成功 resize；DONE 等待已捕获队列，原 abort 仍立即拒绝。页面侧仅在未发货夹具中捕获真实 Terminal，并核同文档、generation、operation 和 holder 后读取；不替换产品 parser。硬换行、erase、空 alternate buffer、只有“中”和 foreign operation 均不能补成阳性。惰性 CPU 控制的 DOM/input seams 仍为受控对象，no-open parser 只证明解析语义；原生确认、真实 PTY、窗口输入、选择回传和退出仍由正常 Windows/macOS CI 验收。

## #732 ACP 最小历史的 Windows 私有存储验收

`companion/tests/acp-history-native-732.test.ts` 由原 canonical test discovery 收集，不增 runner 列表。它仅在 Windows 执行；非 Windows 的两个 skip 不代表 NTFS 通过。Windows 回调在任何临时文件或 PowerShell 操作前要求既有 hosted 标记 `GITHUB_ACTIONS=true` 且 `RUNNER_OS=Windows`，手工本机运行固定拒绝，不用伪造变量启动。该夹具标记不是运行身份认证，最终证据仍须绑定真实受审 GitHub head/job/run。

两个正控分别在保留身份的 owned outer temp 内，以显式当前 SID owner／受保护 user/SYSTEM/Administrators DACL 原子新建 UUID 子目录及空文件；只使用 canonical drive-letter local 路径，拒 UNC／设备路径与已存在 final child，不修改 outer parent 或用户/config 目录。新创建例外取代旧的“仅 mode600 即可构造 Windows positive”假设；`acp-history-privacy.ps1` 原只读判据和两个 hard assertions 保持不变。夹具 helper 和调用方均限定 Windows／精确 GHA 标记，标记不是安全身份认证。

生产 store 仍先验证已有 root PRIVATE；只对本次 O_EXCL、仍为空的 UUID temp，在实际保留 fd 与 helper 新开原生句柄上，按 Node22/libuv 的 volume serial uint32 + file index uint64 精确匹配后设置 owner／受保护 DACL。父目录句柄及路径、file fd/path、nlink1、regular/nonreparse/empty 在 await 两侧复核；成功回执不替代原 PRIVATE before-write 与 fsync/rename/final checks。原生 API 通过 SafeFileHandle 单次释放，输出仅 INITIALIZED/REFUSED/UNKNOWN；不改 token／系统权限、不修已有目录或文件、未知拒绝且不写 metadata。POSIX 路径保留原操作。

新增 `acp-history-empty-owner-732.test.ts` 只用实际 TypeScript 类／函数与明确惰性 owner/native seam；覆盖默认 owner 不同的空文件、精确大整数／父子替换／部分失败／disabled／有限输出，以及原生源码约束。它不执行 PS/C#，不是 NTFS 证明。原 `acp-history-732.test.ts` 的 Windows-shaped ACL seam 显式容纳新 initializer，原 assertions 不删；不得把此 seam 当实际 owner/DACL 成功。真实 Windows 两 positive 和 writer temp/fresh loader 仍须新 head CI；unsafe 既有 root 继续 private_refused，不允许无变化重跑代替修复。

清理只针对本次 unique directory 且先核原 dev/ino、目录类型和非 symlink；固定错误类别不打印 path/SID/SDDL/异常正文。两个实际 Windows PASS 仍只证明私有 metadata roundtrip，不能冒充 Companion daemon 真重启或侧栏真刷新/旧会话行为验收，#732 整票剩余 DoD 单独记录。不要在用户桌面启动测试浏览器、原生窗口或 PowerShell 夹具。


### #732 actual daemon restart and native SidePanel reload (hosted only)

Fresh-document 验收复用既有 stock 导航按钮选中预置的合成对话，核实际 `aria-current=page` 与 mobile disclosure 已关闭后才发原 open-panel 事件。header 出现不等于异步 thread.list／owner 已提交；不改产品的 owner-change close，不直接写 React/store，不重置 pairing 起算的 60s navigation 或原 120s 业务期限。永久源控制覆盖延迟 hydrate、已就绪、延迟导航提交、缺失／disabled 行和 foreign owner；CPU 不是 mounted browser 或真实原生通过。

The existing document consumes actual background connection observations directly.
A UI-only history invalidation revision survives a disconnect/reconnect committed
in one render batch, invalidates pending old replies, and refreshes read-only
history only when the open current-owner panel is connected and enabled. Repeated
unchanged labels and unknown states do not loop; owner/request/selection and
runtime-reference guards remain. Controlled source/reducer/effect checks cover
the missed-between-polls schedule; they do not prove the hosted failure's unique
cause or replace actual existing/fresh document acceptance.

`node chrome-extension/scripts/tests/acp-history-hosted-732.test.mjs` runs the
inert CPU controls. It does not launch a daemon, browser, shell, or real Agent.
The dedicated `acp-history-restart` job consumes normal build outputs from the
same `github.sha` and runs `accept-acp-history-hosted-732.mjs` only on an official
Ubuntu 22.04 hosted runner. Original build and three-platform gates, including
both actual Windows history ACL tests, remain required.

The real path is production daemon/WS HMAC → shipping extension and actual
manifest SidePanel → original synthetic ACP peer through the normal start/L2
UI → durable history reply → exact retained daemon crash/close and peer EOF →
same-data new daemon → **existing document interrupted/no live ghost** → actual
`Page.reload` with new loader/default realm/load → same history. The pairing tab
is excluded from panel target selection. No unique non-tab SidePanel target is
an explicit failure. Automated disclosure/L2 clicks are synthetic test actions,
not human authorization. A separate real session cancel retains its terminal
history; normal shutdown is never relabeled as a crash.

Before the daemon starts, the existing isolated configuration preparation child
uses the normal shipped ThreadManager create/update and serializer to seed exactly
one synthetic existing conversation (fixed ID/alias) with this run's owned
workspace. A pre-existing threads directory or inconsistent reload refuses. The
shipping daemon/UI must load that exact one-thread store; the helper clicks the
actual navigation toggle/conversation button, checks its selected aria-current,
and then verifies the exact workspace title and actual agent option. It does not
call workspace.set, recordNativePick, forge a picker, dispatch internal React
state or claim a fresh conversation-New UI test. This is explicit synthetic
prebound user data, not human/native-picker authorization. Original actual ACP
session creation through the stock UI/L2 and every restart/reload/cancel/privacy
check remain. A permanent real-store serializer/reload control and the actual
workspace.set policy refusal keep these boundaries distinct.

After installing its temporary listeners, the worker awaits a real filtered
getContexts response and requires the pre-open set still empty before the
separate pairing renderer opens. EventRouter registration and RequestWorker
share the worker proxy associated group, unlike the independent worker DevTools
reply. A mere CDP script acknowledgement does not establish browser-side listener
installation. Controlled asynchronous delivery/refusal/occupied-context cases
exercise this ordering; they are not a replay of the hosted scheduler and do not
prove the old run's unique cause. No timer/retry/event-replay fallback is added.

The request first resolves its owned pairing tab's concrete window and known,
nonempty browser context. A temporary `sidePanel.onOpened` listener observes
that exact window and URL pathname, followed by one fresh native
`runtime.getContexts({contextTypes:['SIDE_PANEL']})` document. Fixed Chromium
155 uses a lowercase hyphenated UUID for `contextId`, but a nonzero uppercase
32-hex UnguessableToken for `documentId`; these are different producer domains.
The normal non-tab `Port.sender` supplies its extension ID, URL and origin,
without tab/frame/document/lifecycle fields. Unexpected fabricated fields are
rejected; the port is secondary endpoint/lifetime evidence, not a document-ID
proof. The former hand-written UUID/document-bearing Port positives are retained
in historical reports, not accepted as native DTOs.

The positive target binding uses the complete joint set from
`chrome.debugger.getTargets()` and browser `Target.getTargets()`. Fixed155's
`GetOrCreateAll` enumerates the loaded native SidePanel as a same-profile page
in both sets with the same agent-host ID; debugger emits its `extensionId` and
omits `tabId`. Exactly one matching non-tab page must exist in both complete
sets, including old same-URL popup candidates. Missing, divergent or ambiguous
sets, an unknown/wrong profile, an old selected target or a different pairing
tab refuse. URL equality, absent `tabId`, a supplied payload or an open ACK
alone are insufficient. There is no ordinary-tab fallback.

The owned CDP client's actual main-frame URL, frame ID and loader ID are pinned
before the port connection. Request-local Page/Runtime/Inspector listeners
latch observed navigation, detach or context teardown; returning to previous
values cannot revive the request. Native context/document, complete target set
and frame/loader are checked before/after the port ACK and again after witness
retirement, immediately before return. Cleanup keeps these event controls until
the final checks and removes every listener. Chromium's global native context
has `windowId: -1`; the concrete owned window comes from `onOpened`, and a known
conflicting window is rejected. Original shared navigation/outer deadlines and
actual endpoint/browser cleanup remain required.

Chromium 155's `onOpened` producer serializes `GURL::path()` with its leading
slash: a configured `panel.html` produces event path `/panel.html`, as verified
by its upstream serialized-event browser test. The helper compares only that
exact pathname; it does not accept the relative spelling or a matching basename.
Permanent inert events derive their path from `new URL(url).pathname`, with an
explicit relative-path refusal alongside the existing owner/context/port checks.
This source-proven acceptance bug is not a uniquely observed explanation of the
hosted `PANEL` failure; the original complete business gate still must pass.

`node chrome-extension/scripts/tests/acp-history-sidepanel-provenance-732.test.mjs`
executes the actual serialized worker and target helpers with inert Chrome API
boundaries, including actual fixed155 DTO domains, stale/foreign documents, tab/popup
contexts, full-set/profile ambiguity, duplicate events, late ports, observed
navigation ABA, frame/loader changes and cleanup. These CPU controls are not native SidePanel
execution. The original hosted `PANEL` failure remains of unknown unique cause;
this strengthens its source oracle without claiming that failure is resolved.

The harness keeps the original 5s authentication, 15s tool, 60s absolute shared
navigation, and 120s outer bounds. It changes no permissions, sandbox flags,
production API, environment defaults or automatic recovery policy. Test-owned
DATA/profile/config and transient HMAC values are never uploaded. Only the fixed
Boolean receipt leaves the trusted process; no screenshot, image hash, raw CDP,
WS messages, IDs, paths, process logs, credentials or profile artifacts are kept.
Owned directories are removed only after pending requests/endpoints/children
settle; uncertain cleanup fails and retains the owned root. CPU success is not
real process/browser or Windows NTFS evidence. Published PR735 head
`76f46998ed2ae9e2fe504afae3d88ad862bf36c1` reached `PANEL` / `AUTH_DONE` and
failed; its unique hosted cause is not established.

`tests/create-blank-thread.test.ts` also executes the actual StatusRail New
callback, shared explicit create producer, empty-list auto producer and SW
receiver with a fixed clock. Explicit UI requests remain independent while
automatic empty-list requests retain the original 2-second deduplication. Its
`user_gesture: true` is only an internal deduplication hint: it proves no human
action, authorizes nothing, and is stripped by the existing WS message builder.
This CPU regression is not a changed-head hosted/browser or native PASS.


### #723 CDP transport 终态传播

`cockpit-bridge-cdp-lifecycle.test.mjs` 直接执行真实 controller 的完整 `aborted`／`Cdp`，使用惰性 EventTarget 协议 seam，核空 target snapshot／Runtime.enable 已 ACK 后的关闭、并发命令与事件等待、已关闭入口、原对象 abort、原匹配结果及 malformed／迟到事件。LF/CRLF 均覆盖事件等待；此类 CPU 不建立 WebSocket、Chrome 或原生正证。命令 Map 与事件等待独立，transport close 必须使二者拒绝，并在成功／拒绝／abort 后退订；不能让终态错误拖到外层 deadline。

这不证明6521真的发生了 CDP close，旧 worker 缺失／启动失败／具体剩余时长仍 UNKNOWN。原 first-identity 真实窗口、认证 WS、parent-zero 拒绝和 Job 真实 close／清理仍必须由精确新 head 的 Windows 证明；不得延45秒或添加猜测启动参数、强制唤醒／缓存旧目标。


## 聊天事项与语义设置（#752–#754）

Companion `activity-752.test.ts`、`settings-assistant.test.ts`、`personal-workspace-transport.test.ts` 执行真实服务/存储/处理器；fixture 来自实际返回，使用独立临时目录和惰性适配器。覆盖默认关闭、来源与候选、明确确认、提醒持久状态/迟到回执、暂停后的留存、owner/旧值/过期和认证拒绝。既有路由锁步、Board/MCP/Meeting 消费者随影响范围回归。扩展 `activity-workspace-752.test.ts`、`semantic-settings.test.ts`、`workspace-sender.test.ts` 使用真实组件/生产回调，覆盖最近来源、日期精度、语义方案选择与可信页面边界。

`chrome-extension/scripts/render-workspace-fixture.cjs` 与 `personal-workspace-ui-fixture.cjs` 可构建真实 App 的受控演示；后者使用真实后台处理器和独立临时数据，替换采集、模型和通知。当前证据及完整命令见 [机器报告](audit/reviews/2026-10-21-chat-action-workspace-machine.md)。这些检查不证明真实 TCC/屏幕录制/Vision、模型准确率或通知展示，不能替代平台现场验收。


### #756 非阻断后续回归

`activity-752.test.ts` 使用实际存储 producer 达到 16 MiB 元数据边界，核超额编辑/提醒拒绝时持久字节不变，以及清理来源后保留确认事项并恢复写入。另用实际服务响应检查状态读取不先克隆原始 OCR，返回的来源、配置、证据和运行状态相互隔离。`semantic-settings.test.ts` 用真实设置/工作中心/面板组件及实际线程 reducer 覆盖导航受阻、已接受导航和线程切换后的迟到结果。

缺少 Windows 通知资源的回归使用实际独立打包产物；缺失路径必须返回 `NOTIFICATION_FAILED`，不把通知请求视为成功展示。这些 CPU 与打包检查不替代真实平台原生 CI。

### 截图录待办的一次性确认与 8000 输出上限（#1078）

Companion `activity-manual-confirm-1078.test.ts`（6 个用例）用本机回环模型替身核实际线请求：未设置/清空时活动图像 `max_tokens` 为 8000（复用与专用两种模式，旧 `vision.max_tokens=1024` 不压低），显式 1024/64000 仍优先；一次性确认只绑定 64 位严格接收方，不写 `image_ai_enabled`/`ocr_ai_enabled`/consent，不带 `once` 的后续导入被拒，非手动来源被拒，接收方变化时迟到作业不提交，重试沿用同一原图，目标不可用时 `model_unavailable` 提供原因且 `model_receiver` 不再冒充接收方、一次性请求以 `MODEL_UNAVAILABLE` 拒绝，且标题核验与 Mini 询问图片仍取模型自身预算。扩展 `activity-screenshot-entry-1078-ui.test.ts`（13 个用例）用真实 `WorkspaceFrame → PersonalWorkspace → ScreenshotTodoEntry/RecentActivitySources` 组件和实际 `ActivityService`（`tests/helpers/activity-ui-753.ts`）覆盖工作台入口与 Mini 票据入口的首次确认、已授权直接提交、取消/目标变化清理、旧 Companion 提示、失败重试、活动来源列表在重开工作台后的原行一次性重试（确认前 0 请求、同一 source id 与原图哈希、不新增来源）、自动来源不借用一次性确认、目标不可用时只显示原因以及设置占位符。两者都不读现场应用目录、真实截图或凭据。

## 活动记录平台适配（#758）

`activity-platform-758.test.ts` 验证真实服务的适配器选择、PNG/WS 预算、导入权限和迟到结果、手动来源日期、Windows Passive 路径/身份/桌面/权限、固定 OCR 和系统通知退出状态。`activity-platform-native-758.test.ts` 仅在显式原生 driver 中启用，复用原 `native-surface-650` 桌面 lease；Windows hosted 自有 WPF 窗口验证实际 helper/WinRT OCR/不抢焦点/最小化拒绝和通知提交。Linux `cd companion && bash scripts/test-activity-x11-758.sh`总是创建私有 D-Bus 和 Xvfb，实际 XRes/焦点/像素/Tesseract、伪造 PID、遮挡、最小化、XScreenSaver 与通知提交均执行。桌面屏幕锁定 D-Bus 协议使用明确的受控服务，测试 true/false/服务退出后 unknown 拒绝；这不是实际 GNOME/KDE 锁屏的证明。原生 driver 依赖见 CI 新 Linux lane；不连接真实聊天、模型或现有安装配置。

`node --test scripts/tests/activity-notifier-package.test.cjs` 执行真实 esbuild 通知模块产物，在没有源 node_modules 的独立目录核固定 sidecar/缺失资源拒绝，以及实际 staging 字节和两个 Windows 打包入口；不以开发 resolve 代替 SEA 资源闭包。

普通无桌面全量会明确跳过这个原生家族；CI 另设 Linux X11 和 Windows native 的实际执行门。通知请求提交不证明视觉展示或已读；Wayland 的自动采集保持不支持，主动导入/本地识别由真实 App 受控浏览器验证。

### #757 与 Node 安全／原生阶段 CI 的组合

新增 Linux X11 job 与其余 CI job 一样固定 Node 22.23.4；Windows notifier staging 使用 SEA 已校验并用于复制的同一 `$NodeExe`。`node-security-runtime-759.test.mjs` 核 CI 四处、release 两处 setup-node 及全部十次直接 Node 调用，不以更新计数代替逐项版本和身份断言。750 契约先核完整 #758 新对象与 #760 四阶段，再投影到不变历史基线；保留 #723 两个退休自动步骤的禁入控制。组合的源码／CPU 结果仍不代替新 head 与 main 的七项真实 CI。

## Windows conversation-save rename recovery

`companion/tests/io-rename-recovery.test.ts` executes the actual writer module with controlled syscall failures and real owned files, including one real Node `Atomics.wait` case. It covers transient and persistent errors, JSON/text consumers, unchanged POSIX behavior, cleanup and synchronous return semantics. These controls do not establish a Windows lock owner.

`companion/tests/io-rename-windows-native.test.ts` runs only on Windows. An owned direct Win32 test executable holds a real conversation file with GENERIC_READ and FILE_SHARE_READ | FILE_SHARE_WRITE, without FILE_SHARE_DELETE. The shared test runner compiles it once from the current C source, with the installed Visual Studio/Windows SDK discovery, into that invocation’s existing private run root before starting either native case; it does not download an SDK or reuse an executable cache. The real `ThreadManager.addMessage` must observe a native rename refusal, recover after the first refusal releases the holder, and persist exactly one new message. With the holder retained, all five attempts must fail, the prior JSON must remain byte-identical, and saving after holder close must work. Child readiness/close are bounded; cleanup waits for actual owned process close.

The `Session save recovery` workflow runs these together with MCP edit recovery and config controls in its `Windows session persistence` job. The ordinary Windows census still includes them through its unchanged npm test → shared runner route. Run targeted validation with `node scripts/run-tests.mjs .test-dist/tests/io-rename-windows-native.test.js`; direct `node --test` bypasses fixture preparation and must not be used for this native module. On other platforms the two native cases explicitly skip; those skips do not count as Windows validation.

## Windows Whisper GPU

After compiling `companion/tsconfig.test.json`, use the shared test runner for `voice-whisper-acceleration`, `voice-whisper-runner`, `voice-whisper-handlers`, `whisper-gpu-distribution`, validator lockstep, and broadcast authentication controls. These cover virtual/physical vendors, full pin validation, unknown DLL refusal, deadlines/abort, native tar-close ordering, backend-scoped cancellation and extension-only lightweight execution updates. The extension's `voice-whisper-acceleration-settings` cases cover decoder compatibility, actual vs candidate status, backend-targeted controls and latest-only execution merges that cannot change engine/model preferences.

Real Windows x64 NVIDIA acceptance is explicit, uses a private data directory and requires actual native device/allocation/init evidence. See `companion/scripts/verify-windows-voice-gpu.mjs` and the [2026-11-23 receipt](audit/windows-voice-gpu-20261123.md) for commands. Native fixture and model hashes, same-input CUDA/Vulkan/CPU outputs, automatic selection, real unavailable-CUDA fallback, native child cancel/exit and recovery are distinct from controlled tests. AMD/Intel inventory tests do not count as physical AMD/Intel acceptance.

## 托管 Windows 的配对页就绪与 census Git 检出夹具（#1090、#1089）

`companion/tests/mini-translation-windows-pairing-page.test.ts`（7 个用例）在 `vm` 替身文档上执行 helper 生成的表达式并核 helper 的判定：新建标签页的初始空白文档（`about:blank`、`readyState` 已是 `complete`、没有 `chrome.runtime`）满足旧判定但不算配对页；已提交的配对页到加载完成才就绪；同扩展的其它页面、别的扩展、错误页和带片段的地址都不就绪；不可读的应答，以及落在文档替换瞬间的探测（`Execution context was destroyed`、`CDP_TIMEOUT`），只记为未就绪的闭集标记；失败描述只有文档类别、`readyState` 和 `runtime` 有无，不含地址。`mini-translation-windows-990.test.ts` 的 PAIR 阶段改用同一个 helper，预算仍是 15 秒。编译 `companion/tsconfig.test.json` 后单跑 `companion/.test-dist/tests/mini-translation-windows-pairing-page.test.js`。这些用例不启动浏览器；重启保持在途时导航何时提交，证据来自托管 Windows 的诊断运行（#1090），本机单测不证明这一段。

`scripts/tests/windows-census-evidence.test.mjs` 的对照 `actual autocrlf checkout is three single-process Git calls` 用 `GIT_TRACE` 核 actual autocrlf 检出夹具只有 `init`、`add`、`checkout-index` 三次调用，各是一个 Git 进程、没有子进程；相邻的密封对照断言不变。检出目录在调用前建好，Git for Windows 不会创建反斜杠前缀本身的目录。单跑：`node --test --test-reporter=tap scripts/tests/windows-census-evidence.test.mjs`。
