# #798 设置入口与能力启用流程收敛：主线核查、全量映射与迁移设计

- **GitHub**：主票 [#798](https://github.com/nehcuh/cmspark/issues/798)；关联 [#753](https://github.com/nehcuh/cmspark/issues/753)（整体布局与侧栏/工作中心，**整体 UI 由负责人先看稿，本稿保留明确边界**）、[#754](https://github.com/nehcuh/cmspark/issues/754)（语义设置与候选确认）、[#853](https://github.com/nehcuh/cmspark/issues/853)（已关闭：enterprise 档始终提供 shell）、[#806](https://github.com/nehcuh/cmspark/issues/806)（已关闭：草稿保护与权威回执）、[#865](https://github.com/nehcuh/cmspark/issues/865)（已关闭：v1.1 完整侧栏与历史入口）、[#876](https://github.com/nehcuh/cmspark/issues/876)（已关闭：模型中心与会议模型）、[#990](https://github.com/nehcuh/cmspark/issues/990) / [#1038](https://github.com/nehcuh/cmspark/pull/1038)（两级翻译模型、保留版式接收方与截图翻译超时）。
- **核查基线**：`origin/main` `a3e51763`（`v1.17.1`，已含 `#1044` `05be2ad4`、`#1049` `a5e9adad` 及 `#1038`/`#1028`/`#1025`/`#1020`/`#1014`/`#1023`/`#1012`）。
- **状态**：**可供非作者评审的设计与迁移映射交付 + 本分支窄收敛修复与隔离验收**；不越界实施 `#753` 整体 UI 重构，不修改用户 live config，不放宽任何底层安全策略、L2 确认或硬禁止。
- **直接复用的既有基线文档**（不重复抄写原文，仅核对当前主线演进差值）：
  - [2026-11-16-shell-enablement-inventory.md](2026-11-16-shell-enablement-inventory.md)（原 shell 启用路径盘点与三条非 shell 终端边界）
  - [2026-11-16-enterprise-shell-enablement-design.md](2026-11-16-enterprise-shell-enablement-design.md)（`#853` 设计与六层职责模型）
  - [2026-11-21-settings-model-center-design.md](2026-11-21-settings-model-center-design.md)（`#877` 六大类设置首页与模型中心）
  - [2026-10-21-workspace-and-semantic-settings-design.md](2026-10-21-workspace-and-semantic-settings-design.md)（`#753`/`#754` 整体布局设计稿与语义设置行为模型）
  - [2026-11-18-v11-sidebar-history-design.md](2026-11-18-v11-sidebar-history-design.md)（`#865` 侧栏、历史与设置保存演进勘误）

---

## 1. 准确清单：主线确已完成、本批收敛交付、仍待设计评审或实现

### 1.1 主线（`origin/main` `826394c8`）确已完成并核验的内容

| 能力域 | 主线实际交付与权威源码 | 对应 PR / 提交 | 核验状态与已知限制 |
| --- | --- | --- | --- |
| **设置草稿保护、版本基线与真实持久化回执（#806/#865）** | `agentStore.tsx` 分离已提交快照与草稿；`SettingsSlideout.tsx` 页脚「保存」支持 13 路草稿按序保存并留页；`settings-save-guard.ts` 统一即时保存与 15s 超时守卫（含 `CodingAgentPanel` 模式 C 开关）；断线重连重新取得配置版本基线；离线页脚不误报升级 Companion。 | #807, #811, #813, #816, #818, #852, #885, #962, #1025, #1028, 批 079 | **已完成**。非 `config.set` 的少量旧组件（如 `NetSecSettingsSection`、`CodingHandoffSettingsSection` 探测按钮、`McpPanel`、`OutboundMcpSettingsSection`）尚未接入统一关联回执。 |
| **enterprise 档始终提供 shell，取消独立电源（#853）** | `companion/src/capability/shell-provision.ts` + `shell-projection.ts` 单一真相源（`ready_provided` / `ready_not_provided` / `unknown`）；`setModuleEnabled("shell")` 返回 `shell_switch_removed`；`config.set` 显式携带 `config.modules.shell.enabled` 整次拒绝；`CapabilityProfileSection` 确认文案明示提供 shell 且 netsec 独立；`PacksPanel` 以只读 `ShellProvisionRow` 替换原开启按钮；乱序/无编号 `modules.list` 由 `modules-list-epoch.ts` 拦截。 | #817, #819, #854, #862, #1014 | **已完成（#853 已闭票）**。仍残留 2 处历史文案/深链漂移：`SettingsSlideout.tsx` `tools-capabilities` 仍写「工作区 / 扫描 / 命令等电源」，`settings-pointer.ts` / `gate-error-copy.ts` / `shell-provision.ts` 仍写旧分类名「本机与工具」。 |
| **按用户任务组织的六大类 33 个设置目的地与模型中心（#876/#877）** | `settings-navigation.ts` 定义 6 大类（模型与服务、输入与交互、数据与知识、隐私与权限、工具与集成、连接与维护）与 33 个二级目的地，保留 8 个 legacy section 深链映射；`SettingsModelUses.tsx` 展示全部 12 项用途的当前绑定、发送范围与入口；会议纪要模型与会议外部 ASR 独立配置并逐次确认。 | #877, #861, #886, #942, #1023 | **已完成**。外部听写「已配置」状态已在 `#1023` 补回；本地搜索表 `LOCAL_SETTINGS_SEARCH` 尚未补齐全部 33 个目的地别名。 |
| **两级翻译模型、保留版式接收方与独立截图翻译超时（#993/#1038）** | `TranslationModelControls.tsx` + `companion/src/model-center.ts` + `translation-service.ts`：顶层收拢「跟随主对话模型（`inherit_target: "chat"`）」与「单独设置翻译模型（本地 / 远程 / 已保存配置）」；旧配置带 `meeting_minutes_profile_id` 不静默切接收方并提供显式迁移；`layout_receiver`（`vision` / `local`）支持本地多模态且纯文本模型 fail-closed 拦截；独立温度/思考强度与 `layout_timeout_ms`（10–300s）。 | #993, #994, #1001, #1037, #1038 | **已完成**。尚未纳入 `companion/src/settings-assistant/catalog.ts` 的语义目录或 `namedModelProposal`（仅本地搜索「翻译模型」可打开 `model-translation`）。 |
| **MCP 确认撤销（#230 切片 A）与浮窗最小权限（#230 切片 B）** | `McpPanel.tsx` 增加撤销本连接 MCP 确认授权（`mcp.confirm.revoke`）；浮窗限制管理动作并给出侧栏指引。 | #1020, #1019 | **已完成**。`McpPanel` 仍缺客户端通道错误显式回执。 |
| **默认工作目录三步迁移、站点失败计数、工作中心与个人待办基础能力** | `ProjectDirectorySettingsSection.tsx`（`config_revision` + 三步迁移状态机）、`SiteCounterSettingsSection.tsx`（按线程与标签绑定的关联回执）、`PersonalWorkspace.tsx`（今日/待办/对话/会议/资料/活动记录及批量逐项确认、窗口绑定与采集授权）。 | #757, #772, #879, #938, #1004, #1011 | **基础能力已在主线**。但 `#753` 整体工作中心/侧栏视觉与布局重构仍待负责人审稿。 |
| **一句话设置的基础框架与受控目录（#754 部分）** | `SettingsIntentBar.tsx` + `companion/src/settings-assistant/`：离线查找、思考过程显示、当前对话知识范围、命名模型切换（chat / meeting_minutes）、`shell.provision` 受控说明、7 项可写 Companion 设置与 8 项 manual 引导，提交前检查 revision/before，提交后读回核对。 | #771, #854, #877 | **仅部分完成（#754 仍 OPEN）**。目录仅 15 项且返回 legacy 5 section，未覆盖翻译、NetSec、MCP、桌面操作、编程接力、默认工作目录等高频目标。 |

### 1.2 本分支（`feat/798-settings-convergence`）完成的可安全落地交付

在不触碰 `#753` 整体 UI、不放松任何权限/确认门、不修改 live config 的前提下，本分支按 `#798` 顺序交付：
1. **全量盘点、迁移映射与收敛设计规格**（本文档，供非作者与负责人评审）。
2. **五项高确定性真实性/深链收敛修复**：
   - `PacksPanel.tsx`：「网络扫描目标 / 本对话授权 → 设置」由只开设置首页（`SET_SETTINGS_OPEN`）改为直达 `tools-network`（`OPEN_SETTINGS_SECTION`）。
   - `SettingsSlideout.tsx`（`tools-capabilities`）：修正与 `#853` 冲突的旧说明「工作区 / 扫描 / 命令等电源」，明确 `shell` 随下方 `enterprise` 能力档提供，不再是场景页电源。
   - `NetSecSettingsSection.tsx`：为 `modules.set_enabled` / `modules.update` / `netsec.authorize_task` 分配唯一请求关联 `id` 与 10 秒未知超时，严格按所属请求过滤 `error` / `modules.updated` / `netsec.authorized`（无关 `voice` 等 family 或非匹配 `id` 不得清空待授权状态或污染本节回执，已结清/超时的迟到与重复回执自动忽略）；输入草稿仅在权威 `modules.updated` 确认后清空，通道/后端失败、超时、断连及取消均保留草稿；移除盲目 `setTimeout(..., 200)` 串联授权，改为仅在 `modules.updated` 确认白名单后发送 `netsec.authorize_task`；回执输出至语义 `role="status"` / `role="alert"` live region。
   - `CodingHandoffSettingsSection.tsx`：移除 `acp.rediscover` / `acp.adopt_discovered` 无视 `lastError` 的 200ms 乐观假成功提示，改为携带关联 `id` 检查通道错误并等待真实 `acp.list` / 所属 `error` 回执（含 10s 超时未知态与断连未知态，拒绝无关错误与迟到回执），回执输出至 `role="status"` / `role="alert"` live region。
   - `settings-intent.ts`：`LOCAL_SETTINGS_SEARCH` 补齐 `tools-network`、`tools-desktop`、`privacy-autonomy`、`privacy-secrets`、`input-font` 及 `#1038` 翻译相关离线查找别名（纯导航，零写入）。
3. **隔离代表性验收套件**（隔离临时目录，不读写 `~/.cmspark-agent/config.json`）：
   - 覆盖 **已授权隔离 shell 设置**（community 拒 / `shell_switch_removed` / 确认升档 enterprise 且 netsec 保持关闭 / 只读磁盘写入失败进入 `SHELL_PROVISION_RESULT_UNKNOWN` 不入 L2 / 恢复可写后 `modules.list` 恢复 `ready_provided` / 降档回收）
   - 覆盖 **翻译模型（#1038）**（正常保存含温度与 `layout_timeout_ms` / 过期 revision 冲突失败与本地纯文本模型设为 `layout_receiver: "local"` 的 fail-closed 拦截 / 重取 revision 恢复保存且不污染主模型）
   - 覆盖 **NetSec（`tools-network`）与界面真实回执**（community 拒 / 升档启用 / 非法目标拒 / 白名单确认后再授权 / 通道失败取消串联不假成功 / 恢复重试成功）。

### 1.3 还待设计评审或后续实现的准确清单

| 类别 | 项目 | 当前缺口 | 所需决定 / 边界 |
| --- | --- | --- | --- |
| **待负责人先看稿（硬边界）** | **#753 侧栏与完整工作中心整体 UI** | `workspace.html` 与侧栏顶部、导航分工、组件体系（shadcn/Lucide 等）及 `DESIGN.md` 合同更新。 | **严格保留由负责人先看稿再实施**；本票 `#798` 仅收敛设置与能力启用语义及回执，不重排工作中心或侧栏整体 UI。 |
| **待设计评审后再实现** | **#798 / #754 语义设置目录与细粒度目的地扩展** | `companion/src/settings-assistant/catalog.ts` 仅 15 项且 `section` 仍是旧 5 域（导致 `voice.engine` 落到 `input-dictation`、`security.permissions` 落到 `privacy-autonomy`）；缺 `translation`、`netsec`、`mcp`、`outbound_mcp`、`desktop`、`project_directory`、`coding.acp/terminal`、`meeting.asr` 的受控 manual/导航项及 `SHELL_ASK` 广义触发。 | 需评审确认：目录返回 `SettingsDestinationId`（含对旧扩展的兼容回落）及哪些新增项保持 `scope: "manual"`（禁止模型直写权限/密钥/外发）。 |
| **已实现（本切片收敛）** | **旧分类名「本机与工具」→「工具与集成」全局文案与 `settings-pointer` 迁移** | 原 `companion/src/capability/settings-pointer.ts`（`netsec_port_scan` 仅指 `integrations` → 落 `tools-capabilities`）、`shell-provision.ts`、`user-gate-copy.ts`、`capability-context.ts`、`catalog.ts`、`packs/builtin/netsec-port-survey/*`、`gate-error-copy.ts`、`CockpitApp.tsx` 仍写旧分类「本机与工具」或扁平路径「设置 → 网络扫描 / 能力档」。 | 已保留旧扩展兼容字段 `settings_section: "integrations"`，新增精确目标 `settings_destination: "tools-network"`（新扩展直达「工具与集成 → 网络授权」，非法值 fail-closed），并统一 shell/NetSec 指引至实际 6 分类路径。 |
| **部分收敛 / 余项待设计评审** | **多入口电源收敛（NetSec 已收口；`appsec` / `devsec-workspace` / `ACP 首启` / `MCP` 待评审）** | **已收口**：`PacksPanel` 中与 `NetSecSettingsSection` 重复的 `netsec` 裸「开启」按钮已改为只读状态（未开启/不可用/已开启）+ 直达 `tools-network` 导航。<br>**仍待取舍**：① `appsec` 与 `devsec-workspace` 目前全扩展仅 `PacksPanel` 有开启入口（且无关闭与请求关联 `id`）：**方案 A**（效仿 `#853`/`netsec`，迁入 `tools-capabilities` 并补关闭与关联 `id`，场景页改只读状态 + 深链）vs **方案 B**（保留在场景页作为场景前置，仅就地补关闭与关联 `id`）；待确认用户是否预期在场景页直接开关场景前置。<br>② `CodingAgentPanel` 首启 `acp.enabled: true` 仍发无 `id`/`config_revision` 的裸 `config.set`，`McpPanel` 与 `OutboundMcpSettingsSection` 缺通道错误回执与请求关联 `id`：待按独立可靠性切片排期。 | `netsec` 去重已独立完成；`appsec`/`devsec-workspace` 迁移方向及 `ACP 首启`/`MCP` 协议补齐须先确认取舍再实施。 |
| **已实现（后续切片已补齐）** | **`SettingsSlideout` 页脚 13 路混排的异步完成一致性与分项回执** | 原 `saveRemaining` 中 `canSaveExternal`、`canSaveEnv`、`canSaveVoicePrefs`、`canSaveEngine` 未 `await` 真实回执即结束 `footerRunning`，且多项保存缺少分项状态与错后草稿保留说明。 | 已通过 `settings-footer-batch.ts` + `UserEnvSection.tsx` + `SettingsSlideout.tsx` + `agentStore.tsx` 补齐顺序 `await`、关闭锁、`data-testid="settings-footer-batch"` 分项回执（`已保存` / `未保存` / `结果未知` / `未提交`）、断连/超时未知态，以及 `config.set` / `user_env.set` / `voice.external.set` / `voice.model.set_prefs` / `voice.model.set_engine` 的迟到回执与过期 `family:"voice.model"` 错误拦截。 |
| **待评估边界** | **Companion 独立 Web 设置页（`companion/src/settings-web.ts`）** | 仅覆盖主对话模型与通用视觉配置，与扩展 33 目的地相比属于应急/无扩展入口。 | 保持明确标注为「基础模型/视觉应急入口」，不复制第二套全量设置界面。 |

---

## 2. 全量真实入口映射（设置、场景、本机能力与工作中心）

> **映射规则**：每一行均核对自 `origin/main` `826394c8` 真实源码，明确「用户目标」「真实入口」「前置依赖」「确认方与防绕过门」「真实保存与成功/失败/未知回执」「现存重复、深跳或断点」。

### 2.1 插件设置：`SettingsSlideout.tsx`（6 大类 · 33 个目的地）与独立 Web 设置

#### A. 模型与服务（`models` · 总览 `SettingsModelUses.tsx`）

| 目的地 ID | 用户目标 | 真实源码入口 | 前置依赖 | 确认方与边界 | 真实保存路径与回执 | 重复 / 深跳 / 断点 |
| --- | --- | --- | --- | --- | --- | --- |
| `model-chat` | 配置主对话文本模型、地址、密钥、推理强度与输出上限 | `SettingsSlideout.tsx:1569` | Companion 已连接 + `configRevision` 有效 | 用户点击页脚「保存」；`config.test` 显式点「测试模型连接」；密钥在 Companion 脱敏不回传明文 | `config.set`（带 `id` + `config_revision`）→ 等待 `config.updated` 且 `config_applied_revision` 匹配；冲突进 `draft.conflicts` 逐字段二选一；断连/超时进 `unknown` 保留草稿并需「我已核对，允许重新保存」 | **清晰**。独立应急入口 `companion/src/settings-web.ts`（`POST /api/config`）仅覆盖主模型与通用视觉，受 session token + SSRF 保护。 |
| `model-vision` | 配置通用看图/截图模型、主模型复用与视觉超时 | `SettingsSlideout.tsx:1916` | Companion 已连接 + `configRevision` | 用户显式保存；复用主模型不删除独立视觉配置 | 同 `config.set` 权威回执与冲突保护 | 与 `model-translation` 的截图「保留版式」超时（`layout_timeout_ms`）互不覆盖，已清晰分界。 |
| `model-profiles` | 保存、命名、编辑与复用文本模型档案 | `SettingsSlideout.tsx:2071` → `ModelCenterControls.tsx` | Companion 已连接 + `config_revision` | 页内保存或页脚串联保存；密钥留空仅同端点保留 | `model.center.save`（带 `config_revision`）→ 等 `model.center.state` 回执；revision 不符拒绝并保留草稿 | **清晰**。 |
| `model-meeting-transcribe` | 选择会议麦克风与导入录音的本机/外部转写服务 | `SettingsSlideout.tsx:2087` → `MeetingExternalAsrSettings.tsx` | Companion 已连接 + `expected_identity` | 保存仅存配置不上传音频；实际转写上传前在会议面板逐次确认音频与接收方 | `meeting.asr.set`（带 `expected_identity`）经独立 `meeting-runtime-channel` → `meeting.asr.state` 核对；失败保留草稿并提示 | **清晰**。 |
| `model-meeting-visual` | 选择会议画面理解模型 | `SettingsSlideout.tsx:2075` → `ModelCenterControls.tsx` | Companion 已连接 + 已配置视觉或档案 | 仅保存绑定；会中/会后外发画面仍单独确认 | `model.center.save` → `model.center.state` 核对 | **清晰**。 |
| `model-meeting-minutes` | 选择会议纪要模型（继承主对话或独立档案） | `SettingsSlideout.tsx:2079` → `ModelCenterControls.tsx` | Companion 已连接 + 已配置档案 | 仅影响后续新生成；生成前逐次确认逐字稿与接收方 | `model.center.save` → `model.center.state` 核对 | **清晰**；`namedModelProposal` 已支持一句话切换。 |
| `model-translation` | 配置文字与截图翻译模型（#1038 两级选择、保留版式接收方、独立温度/思考强度、截图翻译超时） | `SettingsSlideout.tsx:2083` → `TranslationModelControls.tsx` | Companion 已连接；本地模型探测仅限 loopback 且禁重定向；本地保留版式须实证多模态 | 用户显式保存；旧配置沿用纪要模型时不静默改接收方，需显式点迁移；纯文本本地模型 fail-closed 拦截 | `model.center.save`（`kind: "set_translation"` + `config_revision`）→ `model.center.state` 读回核对；支持 `keep_saved_key: true`；冲突/拦截拒绝写入并保留草稿 | **缺口**：尚未进入 `settings-assistant/catalog.ts` 语义目录（本分支先补离线查找别名，语义目录扩充待 `#754` 评审）。 |
| `model-activity` | 选择活动采集的 OCR / 文本 / 视觉提取目标 | `SettingsSlideout.tsx:2091` → `SettingsSlideout` 导航卡 | Companion 已连接 | **无直接写入**，仅跳转工作中心「活动记录」的「设置应用与隐私」并核对 `expected_model_target` 授权 | 实际保存落在工作中心 `activity.configure`（带 `expected_revision` + `expected_model_target`） | 入口清晰，但从设置跳转到工作中心跨标签页；本设置页为纯导航指针。 |
| `model-local` | 管理工作中心本机视觉定位模型（Qwen3-VL 变体、Python 隔离环境、下载源、许可、下载/删除/熔断） | `SettingsSlideout.tsx:4237` | Companion 已连接；下载前必须通过环境检查（`canDownload === true`）且接受许可弹窗 | 参数草稿（变体/Python 模式/下载源）经页脚保存；下载需显式接受 `computer.model.license_response`；删除需两次点击确认 | 参数：`computer.model.set_*` 带 `id` 等待 `computer.model.state` 且字段值匹配（15s 超时）；下载/删除/熔断由 Companion 广播权威状态，无乐观更新 | **清晰**。 |
| `model-background` | 配置对话压缩与后台摘要/标签默认继承说明 | `SettingsSlideout.tsx:2096` | Companion 已连接 | 随主配置草稿保存 | `config.set` 权威回执 | **清晰**。 |

#### B. 输入与交互（`input`）

| 目的地 ID | 用户目标 | 真实源码入口 | 前置依赖 | 确认方与边界 | 真实保存路径与回执 | 重复 / 深跳 / 断点 |
| --- | --- | --- | --- | --- | --- | --- |
| `input-font` | 调整跨端对话字体档位 | `SettingsSlideout.tsx:2103` | Companion 已连接（跨端同步至 `summoner.conversation_font_size`） | 页脚「保存」 | `handleSaveLocal` 先 `config.get` 取 revision → `config.set` 核对 `config_applied_revision` 与字段值 → 再写 `chrome.storage.local`；断连/冲突拒绝并保留草稿 | **清晰**。本分支补齐离线搜索别名。 |
| `input-display` | 控制思考过程默认展开/折叠 | `SettingsSlideout.tsx:2123` | 仅本浏览器（离线可存） | 页脚「保存」或一句话设置预览后「确认更改显示」 | `chrome.storage.local.set` 并读回核对 | **清晰**。 |
| `input-shortcuts` | 发送快捷键与按住说话热键 | `SettingsSlideout.tsx:2148` | 发送键需 Companion 连接（同步 `summoner.send_shortcut`）；热键仅本浏览器 | 页脚「保存」 | 发送键走 `config.get` → `config.set` 读回核对；热键写 `chrome.storage.local` | **清晰**。 |
| `input-dictation` | 聊天听写开关、麦克风选择、语言、连续/短听与实时出字 | `SettingsSlideout.tsx:2212` + `MicrophoneDeviceSelect.tsx` | 浏览器麦克风权限（独立授权） | 页脚「保存」 | `chrome.storage.local.set`；失败保留草稿 | **清晰**。 |
| `input-dictation-engine` | 切换聊天听写引擎（浏览器 / Windows 系统 / 本机 Whisper / 外部转写）及下载模型、硬件加速 | `SettingsSlideout.tsx:2362` + `WhisperAccelerationSettings.tsx` | Companion 已连接；切本机/系统须勾选 `privacy_ack_v2` 且模型就绪；切外部须勾选 `privacy_ack_external_v1` 且已保存密钥 | 页内专用按钮或页脚保存；保存外部配置不自动探测或上传音频；硬件加速选择需显式保存 | `voice.external.set` / `voice.model.set_prefs` / `voice.model.set_engine` 带 `id` 等待对应回执；通道失败清 pending 并报 `voiceModelError` | **已补齐**：页脚 `saveRemaining` 已顺序 `await` 三条路径并输出分项回执，断连/超时转未知态并忽略迟到回执，跨页保留 `engine` 错误可见。 |
| `input-asr-refiner` | 开启/关闭听写后模型纠错 | `SettingsSlideout.tsx:2330` | 已配置对话模型（发送转写文本） | 页脚「保存」 | `chrome.storage.local.set("asrRefinerEnabled")` | **清晰**。 |

#### C. 数据与知识（`data`）

| 目的地 ID | 用户目标 | 真实源码入口 | 前置依赖 | 确认方与边界 | 真实保存路径与回执 | 重复 / 深跳 / 断点 |
| --- | --- | --- | --- | --- | --- | --- |
| `data-knowledge` | 核对当前对话的知识使用模式与勾选范围 | `SettingsSlideout.tsx:4009` | 存在活动对话与面板宿主 | 本页仅导航「打开知识面板」；一句话设置支持预览后「确认更改知识范围」 | 面板内 `thread.update` 或一句话 `applyManualKnowledge` 核对当前范围与回执 | **清晰**。 |
| `data-files` | 配置单文件大小上限、文本截断 Token 与附件视觉分析 | `SettingsSlideout.tsx:4014` | Companion 已连接 + `configRevision` | 页脚「保存」 | `config.set` 权威回执 | **清晰**。 |
| `data-index` | 会话索引惰性提取开关、空闲阈值与每日上限 | `SettingsSlideout.tsx:4064` | Companion 已连接 + `configRevision` | 页脚「保存」；对话管理手动批量提取另需确认弹窗（`#865`） | `config.set` 权威回执 | **清晰**。 |
| `data-archive` | 控制是否在对话 JSON 持久化完整工具历史 | `SettingsSlideout.tsx:4144` | Companion 已连接 + `configRevision` | 页脚「保存」；开启后仍脱敏 cookie/shell/密钥 | `config.set` 权威回执 | **清晰**。 |
| `data-notes` | Markdown 导出包含思考过程、笔记库路径选择与档案刷新 | `SettingsSlideout.tsx:4172` | 选文件夹与刷新档案需 Companion 连接 | 勾选思考过程随页脚本地保存；路径随 `config.set` 保存；「选择文件夹」走 OS 原生选择器 | `obsidian.pick_vault_folder` / `obsidian.refresh_profile` 独立反馈；主路径经 `config.set` | **清晰**。 |
| `data-project-directory` | 查看内置目录、选择已有目录并执行三步迁移/取消/重试 | `SettingsSlideout.tsx:4140` → `ProjectDirectorySettingsSection.tsx` | Companion 已连接 + `config_revision` | 选已有目录不改权限、不扩 ACP/shell/MCP 范围；三步迁移每步显式确认；仅未复制且无错误预检可取消 | `project_directory.*` 带 `id` + `config_revision` → `project_directory.state` / `progress`；通道失败提示未送达 | **清晰**。 |

#### D. 隐私与权限（`privacy`）

| 目的地 ID | 用户目标 | 真实源码入口 | 前置依赖 | 确认方与边界 | 真实保存路径与回执 | 重复 / 深跳 / 断点 |
| --- | --- | --- | --- | --- | --- | --- |
| `privacy-autonomy` | 查看并控制运行自主度档位、三旗武装/解除与无人值守桌面值守 | `SettingsSlideout.tsx:3298` + `AutopilotConsequenceMatrix.tsx` | Companion 已连接 + `configRevision`；无人值守另需系统权限与独立 grant | **严格硬确认**：武装需手工输入确认短语（`GODMODE_CONFIRM_PHRASE` / `ENT_B_PHRASE` / `SECURITY_ARM_PHRASE`）并透传服务端校验；解除无摩擦且中止进行中桌面任务 | `submitImmediateConfigSave`（带 `id` + `config_revision` + `confirmation_phrase` + 15s 超时守卫）+ `security.unattended.*`；不走普通草稿保存 | **清晰**，边界严格锁定。 |
| `privacy-trust` | 管理信任域、自动批准域、分项高危开关与审计日志查看 | `SettingsSlideout.tsx:3548` | Companion 已连接 + `configRevision` | 域名列表随页脚保存；三个高危开关走 `submitImmediate` 且开启须确认短语 | 域名：`config.set` 草稿回执；高危开关：`submitImmediateConfigSave` 权威回执 | **清晰**。 |
| `privacy-activity` | 跳转活动记录与重置当前对话/当前网页站点失败计数 | `SettingsSlideout.tsx:3906` + `SiteCounterSettingsSection.tsx` | 站点计数需在目标网页打开侧栏（完整工作页非被统计网页）+ Companion 已连接 + 非忙 | 「打开活动记录」纯导航；重置计数需 `user_gesture: true` 且校验 `context_tab_id` 与 `selectionRevision` | `site.counter.status` / `site.counter.reset` 带 `id` 与 5s 超时，严格拒绝非当前标签/线程回执 | **清晰**。 |
| `privacy-secrets` | 新增、更新、删除工具使用的环境变量/密钥（ADR-019） | `SettingsSlideout.tsx:3294` → `UserEnvSection.tsx` | Companion 已连接 | 界面仅显示变量名与掩码；删除需 Modal 二次确认；行内可单独保存或随页脚提交 | `user_env.set` / `user_env.delete` 带 `id` 与超时守卫 → 等 `user_env.updated` 或 `error` | **已补齐**：页脚串联 `envFooter.save()` 返回真实终态 `Promise`，在途锁关闭按钮，断连/超时转未知并保留草稿。 |

#### E. 工具与集成（`tools`）

| 目的地 ID | 用户目标 | 真实源码入口 | 前置依赖 | 确认方与边界 | 真实保存路径与回执 | 重复 / 深跳 / 断点 |
| --- | --- | --- | --- | --- | --- | --- |
| `tools-capabilities` | 理解「场景 / 本机能力 / 运行自主度」三道门，切换 `community ⇄ enterprise` 能力档以获得 `shell` 资格 | `SettingsSlideout.tsx:3911` → `CapabilityProfileSection.tsx` | Companion 已连接 | `window.confirm` 两步确认（`buildProfileSwitchConfirm`）：升档明示提供 `shell` 且 `netsec` 不自动开，命令仍需策略与 L2；降档明示 `shell` 停供并关闭已开 `netsec`。取消不发送。 | `modules.set_profile` 带 `id` + 15s 超时 → 仅接受同时满足目标档位与权威 `shell_provision` 的 `modules.updated`/`modules.profile.result`；拒绝/断连/超时保持原态；`modules-list-epoch` 屏蔽乱序旧列表。 | **已修正（本分支）**：原 3928 行文案仍称场景页有「命令等电源」，已改为说明 `shell` 随下方 enterprise 能力档提供。 |
| `tools-network` | 开启网络扫描（NetSec）模块、维护安装级目标白名单并授权当前对话扫描目标 | `SettingsSlideout.tsx:3945` → `NetSecSettingsSection.tsx` | `capability_profile === "enterprise"`（否则 `enterprise_profile_required`）；授权本对话需存在活动线程 | 开启 `netsec` 需显式点击；授权扫描目标需 `window.confirm` + `user_gesture: true`；实际调用 `netsec_port_scan` 仍走 L2 | `modules.set_enabled("netsec", true)`、`modules.update`、`netsec.authorize_task` | **已发现并部分修复（本分支）**：① 原缺 `lastError`/`ok:false` 通道错误检查且用 200ms 盲目 `setTimeout` 串联授权 → **本分支已修为确认 `modules.updated` 后再授权，失败释放 `busy` 并取消串联**；② 与 `PacksPanel` 存在**双入口开启按钮**，且 `settings-pointer.ts` 仍指 `integrations`（落 `tools-capabilities` 而非 `tools-network`），记入待评审收敛项。 |
| `tools-mcp` | 管理出站 MCP（供外部编程 Agent 调用 CMspark）的授权开关与 grant 签发/撤销 | `SettingsSlideout.tsx:3949` → `OutboundMcpSettingsSection.tsx` | Companion 已连接 | 撤销单条/全部需 `confirm`；token 仅签发瞬间显示一次；T1 #228 禁扩 outbound profile | `outbound_mcp.grants.issue/revoke/revoke_all`、`outbound_mcp.set_require_grant` → 等 `outbound_mcp.grants.*` 或 `error` | **断点（待后续收敛）**：缺 `lastError`/`ok:false` 与请求关联 `id`，任何并发 `error` 帧都会触发全局 flash。 |
| `tools-desktop` | 了解原生桌面操作（macOS/Windows）并进入应用面板管理坐标授权与桌面最大权限 | `SettingsSlideout.tsx:3954` | 侧栏面板宿主；macOS 辅助功能/录屏权限或 Windows 原生宿主 | 本页仅说明并纯导航「打开应用面板」；实际授权在 `AppsPanel`（身份验证/确认弹窗） | 无写入；失败时提示「应用面板尚未打开」 | **清晰**。本分支补齐离线搜索别名。 |
| `tools-coding` | 配置编程接力（ACP 总开关、并发上限 1–4、自动建议）、模式 C 本机终端、内嵌 PTY（macOS/Windows 实验）与 Agent 探测/写入 config | `SettingsSlideout.tsx:3963` → `CodingHandoffSettingsSection.tsx` | Companion 已连接；内嵌 PTY 仅支持 macOS/Windows（Linux 返回 `unsupported`，与 `shell_exec` 无关） | 开关与并发上限均经 `stageNested` 走页脚「保存」；启动单次 ACP 会话仍需云模型披露与每次确认 | 开关/并发：`config.set` 权威回执；探测/写入：`acp.rediscover` / `acp.adopt_discovered` | **已修复（本分支）**：原 `runList` 无视 `lastError` 并在 200ms 后假报「已重新检测/已写入 config」，**本分支已改为校验通道错误并等待真实 `acp.list`/`error` 回执（含超时未知态）**。另 `CodingAgentPanel` 首启 `acp.enabled` 仍发无 `id`/revision 的裸 `config.set`，记入后续收敛。 |

#### F. 连接与维护（`connection`）

| 目的地 ID | 用户目标 | 真实源码入口 | 前置依赖 | 确认方与边界 | 真实保存路径与回执 | 重复 / 深跳 / 断点 |
| --- | --- | --- | --- | --- | --- | --- |
| `connection-pairing` | 粘贴本机 WS 配对密钥建立鉴权连接 | `SettingsSlideout.tsx:1502` | 本机 Companion 已启动并输出 `--ws-secret` | 用户手工粘贴并点「配对」 | `ws.setSecret` 回调检查 `resp?.ok`，更新配对状态并重连 | **清晰**。 |
| `connection-maintenance` | 查看 Companion 连接态、配对态与配置版本同步状态 | `SettingsSlideout.tsx:1559` | 无 | 只读诊断 | 只读投影 `state.connectionState` / `wsPaired` / `configRevision` | **清晰**（`#1028` 已消除离线误报升级提示）。 |

---

### 2.2 场景与专家、本机能力及工具面板（侧栏 `ContextPanelHost` 9 面板）

| 真实入口 | 用户目标 | 前置依赖 | 确认方与边界 | 真实保存与失败回执 | 重复 / 深跳 / 断点 |
| --- | --- | --- | --- | --- | --- |
| **场景与专家（`PacksPanel.tsx`）— 场景装配 / Trust** | 为当前对话应用/退出任务场景，或创建/克隆用户场景与专家 | 存在活动对话 + Companion 已连接；含受限工具场景受 `computeApplyBlocked` 检查 | 「用于本对话」弹确认；若 Trust 写入巡航旗必须输入「我了解风险」；冲突接管另需输入短语；服务端 `pack-engine` 复核 | `pack.apply`（`user_gesture: true` + `confirmation_phrase`）/ `pack.unapply` → `pack.applied`/`pack.unapplied`/`error`（含 `trust_holder_conflict`） | **清晰**，安全边界完整。 |
| **场景与专家（`PacksPanel.tsx`）— 工作区绑定** | 为当前对话绑定/更换/清除本机文件夹 `workspace_root` | 活动对话 + Companion 已连接 | 用户主动点「选择工作区」呼出 OS 目录选择器；未绑定时安全回落 `~/CMspark-project` 默认沙箱 | `workspace.pick` → `workspace.pick_result` / `workspace.set` → `workspace.set_result` / `workspace.clear_result` | **清晰**。但「默认工作目录」在设置 `data-project-directory`、「本对话工作区」在场景页，需在信息架构里持续区分「全局默认 vs 本对话绑定」。 |
| **场景与专家（`PacksPanel.tsx`）— 本机能力区** | 查看 `shell` 资格，开启 `appsec`/`devsec-workspace`/`netsec`，跳转网络扫描设置 | Companion 已连接；`netsec` 需 `enterprise` 档 | `shell` 只读 `ShellProvisionRow`（无开关，community 仅导航「前往能力档确认升档」，unknown 仅「刷新本机能力列表」）；其余 3 项有「开启」按钮 | `modules.set_enabled` 检查 `lastError`/`resp?.ok === false`；`modules-list-epoch` 防乱序覆盖 | **已修复 1 项 + 2 项待评审**：① **本分支已修**「网络扫描目标 / 本对话授权 → 设置」改为直达 `tools-network`（原只开设置首页）；② `netsec` 开启按钮与 `NetSecSettingsSection` 重复，且 `appsec`/`devsec-workspace`/`netsec` 开启后无关闭按钮、发送即乐观 flash「已请求开启」，记入待评审收敛。 |
| **MCP 面板（`McpPanel.tsx` + `McpServerForm.tsx`）** | 启停全局 MCP、增删改 MCP server、选本对话模式（自动/全部/按需）与**撤销本连接确认授权（#1020）** | Companion 已连接 | 删除 server 需 `confirm`；`trusted`/`first-use`/`manual` 确认策略由服务端执行；「撤销本连接确认」仅作用于当前连接派生会话 | `mcp.toggle_enabled` / `mcp.toggle_server` / `mcp.delete` / `mcp.confirm.revoke` + `thread.update` | **断点（待后续收敛）**：未检查 `lastError`/`resp?.ok === false`，`handleModeChange`/`handleToggleActive` 先乐观 `dispatch` 再发 `thread.update`。 |
| **应用面板（`AppsPanel.tsx` + `DesktopMaximumDialog.tsx`）** | 添加/启停本机应用与 CLI、切换策略、授权坐标操作、桌面最大权限与二进制漂移重审 | Companion 已连接；全局 `apps.enabled` 在 `config.json` 只读展示 | 删除需 `confirm`；改策略/坐标操作/漂移重审均由 Companion 走身份验证与 L2 确认；桌面最大权限显式披露窗口图外发与留存（`#1008`） | `apps.*` 变更由 Companion 广播 `apps.updated` / `apps.drift.result`（带 `id`）；无客户端乐观写入 | **清晰**（漂移检查已带请求关联 `id`）。 |
| **编程接力面板（`CodingAgentPanel.tsx`）** | 启停 ACP 编程会话、切模式 C 本机终端、打开内嵌终端与审批 diff/权限 | Companion 已连接 + 活动线程工作区 | 启动前需勾选云模型披露 + 每次 L2 确认；diff 应用与权限请求走 `acp_permission` 独立确认 | 模式 C 开关已接入 `submitImmediateConfigSave`（批 079）；但**首次启动的 `acp.enabled: true` 仍发裸 `config.set`（无 `id`/`config_revision`）**再轮询 `acp.list` | **断点（待后续收敛）**：统一首次启动 `acp.enabled: true` 走 `submitImmediateConfigSave` 权威回执。 |
| **技能 / 知识 / 会议 / 任务板 / 浏览器标签页 / 操作历史** | 分别管理当前对话技能与知识（含分布图谱）、会议录制/导入/实时纪要、Agent 执行任务板、标签页上下文、工具操作与失败事件历史（`#944`） | Companion 已连接（标签页来自浏览器） | 会议外发转写/画面/纪要各自显式确认；知识导出/删除、失败事件脱敏导出均单独确认；任务板与个人待办严格区分 | 各自走独立协议（`skill.*`/`knowledge.*`/`meeting.*`/`board.*`/`history.*`） | **清晰**；`WorkspaceFrame` 保证待确认/电脑执行中优先阻塞跳转。 |

---

### 2.3 工作中心（`tabs/workspace.html` · `WorkspaceFrame.tsx` · `PersonalWorkspace.tsx`）

> **边界声明（#753）**：以下仅盘点当前主线已存在的真实工作中心入口与状态回执；工作中心/侧栏的整体布局、视觉刷新与组件库选型属于 **#753，由负责人先看稿再实施**，本稿不作整体 UI 改版。

| 工作中心目的地 | 用户目标 | 真实入口与数据源 | 前置依赖 | 确认方与边界 | 真实保存与失败回执 | 现状与边界 |
| --- | --- | --- | --- | --- | --- | --- |
| `today`（今日） | 查看今日及逾期个人待办、待整理候选、快速进入会议/录屏/转写/翻译与最近会议 | `PersonalWorkspace.tsx` + `RecentWorkbenchMeetings.tsx`；单一 Companion 数据源（`useActivity`） | Companion 已连接 | 今日仅待办投影；确认候选/改事项走 `TaskEditor` 显式提交 | `todo.confirm` / `todo.update` / `todo.dismiss` 均带 `expected_revision`，失败保留草稿 | 明确区分个人待办与 Agent `BoardPanel`。 |
| `todos`（待办） | 筛选（全部/我的/督办/待反馈/已完成/待整理）、批量逐项处理、核对来源截图与手动补录 | `PersonalWorkspace.tsx:67-173` + `ScreenshotTodoEntry.tsx` | Companion 已连接 | 批量操作逐项串行提交，首项未确认即停止后续，不自动重试；处理完成与反馈完成分开记录且不自动向聊天软件发消息 | `mutateBulk` 逐项展示「后台确认 / 未确认 / 未发送」；`revision` 变化标 `bulkStale` 阻止覆盖 | 权威回执设计完整（`#772`）。 |
| `activity`（活动记录） | 启停前台应用采集、选择应用与对话范围、选择 OCR/视觉提取模型并授权、固定窗口、导入截图、清理来源 | `PersonalWorkspace.tsx:250-304` + `ChatScopeEditor.tsx` | Companion 已连接；自动采集受平台与屏幕权限限制（不支持环境明确标仅支持主动导入截图） | 改采集范围/模型需确认 `expected_model_target`；清全部来源需二次确认（已确认待办保留） | `activity.configure` 带 `expected_revision` + `expected_model_target`；配额满返回 `QUOTA_EXCEEDED`；在线/停止/无窗口/重复画面状态分明 | 与设置 `model-activity` / `privacy-activity` 为深链指针关系，单一保存源在工作中心。 |
| `chat`（对话） | 在宽工作中心继续当前对话与使用全部侧栏面板 | `WorkspaceFrame.tsx:272` 复用同一 `children`（聊天与面板） | 同侧栏 | 待确认操作或电脑执行中强制停留在 `chat`，阻塞切走 | 同侧栏 `agentStore` / `useWebSocket` | 与侧栏共享同一 Companion 真相。 |
| `meeting` / `transcribe` / `recording` / `translation` | 会议录制与纪要、纯实时转写、仅画面录屏、工作台文字翻译 | `WorkspaceFrame.tsx:259-271`（`MeetingPanel` / `WorkbenchRecording` / `WorkbenchTranslation`） | Companion 已连接；录屏/麦克风需系统/浏览器权限 | 录制中切换视图顶部显示返回横幅；外发转写/纪要/翻译逐次按已配置接收方核对 | 翻译共享 `#1038` 模型中心配置；会议录制保留可回放 WAV（`#1029`）与独立纪要/转写授权 | **清晰**。 |
| `materials`（资料） | 聚合打开知识、会议与对话资料 | `PersonalWorkspace.tsx:61` → `openResource` | 侧栏面板宿主 | 纯导航回 `chat` 并打开对应面板 | 无写入 | 纯导航，不复制数据。 |
| 工作中心「设置」 | 打开全局设置 | `WorkspaceFrame.tsx:255` → `SET_SETTINGS_OPEN` | 无待确认/电脑执行中 | 复用同一 `SettingsSlideout` Modal | 同 2.1 全部设置回执 | 单一设置入口，无双份设置表单。 |

---

## 3. 目标信息架构、迁移映射与收敛设计（#798）

### 3.1 六层职责模型（延续 `#853`，推广至全部能力）

判断任何控件是否应该保留、合并或改为只读指针，统一按六层职责划分（**不是六个并列开关，绝不通过隐藏开关绕过任何一层**）：

| 职责层 | 回答的问题 | 代表能力与权威归属 |
| --- | --- | --- |
| **1. 连接** | 扩展/工作中心是否已配对并连上本机 Companion？ | `connection-pairing` / `connection-maintenance`；未连接时禁止假成功，保留离线只读/本地偏好边界。 |
| **2. 能力资格** | 当前安装的能力档是否提供该类能力？ | `tools-capabilities`（`CapabilityProfileSection`）：`enterprise` 恒提供 `shell` 资格并解锁 `netsec` 资格；`community` 禁用二者。 |
| **3. 启用意愿** | 在具备资格后，用户是否显式启用该可选能力？ | `netsec` / `appsec` / `devsec-workspace`（待收敛至单一主入口）、`mcp_enabled`、`acp.enabled`、`vision_enabled`、`activity.enabled`。**`shell` 已无此层。** |
| **4. 运行策略与绑定** | 启用后作用在哪个模型/目录/目标/规则？ | 模型中心各用途绑定（含 `#1038` 翻译两级模型与 `layout_receiver`/`layout_timeout_ms`）、`netsec.target_allowlist`、工作区 `workspace_root` 与默认目录、MCP 模式、场景白名单。 |
| **5. 单次/高危授权** | 本次危险动作或数据外发是否经过明确同意？ | L2 确认台、`security_token`、`netsec.authorize_task`（本对话）、`privacy-autonomy` 三旗确认短语、Trust 巡航短语、会议音频/纪要/画面外发确认、模型下载许可、MCP 确认及撤销（`#1020`）、坐标/桌面最大权限。 |
| **6. 系统/平台前提** | 操作系统、硬件或外部依赖是否满足？ | 麦克风/屏幕录制/辅助功能权限、Whisper 模型就绪、Qwen3-VL 环境检查、内嵌 PTY 的 macOS/Windows 边界（不与 `shell_exec` 混淆）。 |

### 3.2 迁移映射：唯一主入口与按需展开规则

| 用户目标 | 默认清晰主入口（唯一写入口） | 允许保留的只读指针 / 深链 | 默认流程 vs 按需展开 | 落地阶段 |
| --- | --- | --- | --- | --- |
| **让 CMspark 能执行本机命令（shell）** | 设置 → 工具与集成 → 本机能力（`tools-capabilities` 能力档确认升 `enterprise`） | 场景页 `ShellProvisionRow`（只读状态 + 「前往能力档确认升档」/「刷新本机能力列表」）；工具报错卡片深链；一句话设置 `shell.provision` 受控说明 | 默认仅显示当前资格与升档确认；命令 allowlist/策略与 L2 确认独立保留 | **主线已完成（#853）**；本分支修正 `tools-capabilities` 旧文案 |
| **配置并使用网络扫描（NetSec）** | 设置 → 工具与集成 → 网络授权（`tools-network`：`NetSecSettingsSection`） | 场景页本机能力区只读状态（未开启/不可用/已开启）+ 直达 `tools-network` 深链（**已去重开启按钮**）；`netsec_port_scan` 报错 `SETTINGS_REQUIRED` 指针（**已带 `settings_destination: "tools-network"` 并保留 `settings_section: "integrations"` 兼容旧扩展**） | 默认先看是否需升 `enterprise` → 开启模块 → 添白名单 → 授权本对话；场景页不再保留重复写入按钮 | **已完成收敛**（`#1044` 回执串联 + 本切片去重与指针迁移） |
| **配置翻译模型与保留版式（#1038）** | 设置 → 模型与服务 → 翻译（`model-translation`） | `SettingsModelUses` 总览行；Mini 翻译超时提示直达说明；本地搜索别名（**本分支已补齐**） | 默认两级选「跟随主对话」或「单独设置」；温度、思考强度、保留版式接收方与 10–300s 超时在单独设置内按需展开；旧配置沿用纪要时显式迁移 | **主线已完成（#1038）**；语义目录项待 `#754` 评审 |
| **配置其他模型用途（对话/看图/听写/会议/活动/本机）** | 设置 → 模型与服务（`SettingsModelUses`）→ 各自二级目的地（活动提取跳工作中心） | 会议/听写界面内状态提示与深链 | 总览先答「当前谁处理、发什么数据」，点进二级页再调参数/密钥/协议细节 | **主线已完成（#877）** |
| **开启编程接力 / 本机终端 / 内嵌 PTY** | 设置 → 工具与集成 → 编程接力（`tools-coding`） | 编程面板 `CodingAgentPanel`（保留模式 C 同步开关与会话控制，明确不称为 shell） | 默认仅开/关 ACP 与并发上限；本机终端程序路径、内嵌 PTY（实验）与「重新检测 / 写入 config」按需展开 | **本分支已修探测/写入假成功**；`CodingAgentPanel` 首启 `acp.enabled` 统一走 `submitImmediateConfigSave` 待下批 |
| **管理本机能力开关（`appsec` / `devsec-workspace`）与工作区绑定** | 开关待评审收口至 `tools-capabilities`；**默认工作目录**归 `data-project-directory`；**当前对话工作区**保留在场景页（对话级上下文） | 场景页保留本对话工作区与能力只读摘要；`gate-error-copy` 明确区分默认沙箱与真实项目目录 | 全局能力资格/开关归设置，对话级装配（场景模板 + 本对话工作区）归场景面板 | 待评审收口 `appsec`/`devsec-workspace` 开关与关闭能力 |
| **管理入站 MCP 与出站 MCP** | 入站 MCP：侧栏 `McpPanel`（含 `#1020` 撤销本连接确认）；出站 MCP：设置 → 工具与集成 → 出站 MCP 授权（`tools-mcp`） | 设置页说明区分入站（CMspark 调外部工具）与出站（外部 Agent 调 CMspark） | 默认展示总开关与连接状态；添加 server、grant 签发、origin/知识导出范围按需展开 | 下批补齐 `lastError` 与关联 `id` 失败回执 |
| **管理活动采集与个人待办** | 工作中心 `activity` / `todos` / `today`（**保持 `#753` 整体 UI 边界**） | 设置 `model-activity` / `privacy-activity` 与语义助手 `activity.privacy` / `tasks.reminders` 纯导航跳转 | 默认展示状态、采集范围与待整理数；应用范围、窗口绑定与清理按需展开 | **待 `#753` 负责人看稿后再动整体 UI** |
| **一句话设置（语义助手 + 离线查找）** | 设置首页 `SettingsIntentBar` | 召唤器折叠入口 | 精确设置名/别名离线直达；明确低风险本地指令先预览后保存；复杂目标走受控 `SETTINGS_CATALOG` 候选比较；高风险/授权/密钥恒为 `manual` 仅导航 | 主线基础已成；**扩充目录 + 细粒度 `SettingsDestinationId` 返回待 `#754` 评审** |

### 3.3 统一状态与失败回执契约（#798 禁止假装底线）

所有设置与能力写路径（无论走 `config.set`、`model.center.save`、`modules.*`、`acp.*`、`mcp.*` 还是 `activity.*`）必须遵守同一真实状态契约：
1. **已启用 / 已保存**：仅在收到 Companion 权威快照或读回核对一致后显示；传输回调 `{ ok: true }`、页面跳转、定时 `setTimeout` 或模型建议**绝不等于**已保存或已授权。
2. **等待确认**：涉及权限、能力档升/降、确认短语、数据外发或下载许可时，用户取消不产生任何写消息。
3. **保存失败 / 拒绝**：明确区分通道失败（`chrome.runtime.lastError` / `ok: false` / 断连）、配置修订冲突（`CONFIG_REVISION_CONFLICT`）、权限档拒绝（`enterprise_profile_required`）、已移除开关拒绝（`shell_switch_removed`）与校验拦截（如纯文本模型不可做本地保留版式）；**失败保留用户草稿、释放 `busy`、取消后续串联操作**。
4. **部分完成 / 结果未知**：超时、断连或修复写入失败进入 `unknown`（如 `SHELL_PROVISION_RESULT_UNKNOWN`、`settingsSave.status === "unknown"`），拒绝工具执行且不进入 L2，提供显式刷新/核对恢复入口（仅发读请求，不盲目重放写副作用）。

---

## 4. 安全与 Blast 声明（ADR-020 / #798）

```text
Surface: 插件设置（SettingsSlideout / NetSecSettingsSection / CodingHandoffSettingsSection）、场景面板（PacksPanel）、本地搜索（settings-intent）与设计文档
L2-classes: 无新增，完全保留现有 L2、security_token、三旗确认短语、Trust 短语、netsec 任务授权、模型下载许可与所有硬禁止
Compose: 用户目标 → 依赖与影响说明 → 既有显式确认 → 既有受控操作 → 权威快照/失败回执
Autonomy: 无提升；所有导航与离线查找零写入
Trust: 不修改用户 live config，不静默开启任何高风险能力
Channel: 沿用既有已认证扩展与 Companion 通道
```

---

## 5. 代表性隔离验收方案与通过准则

验收严格在隔离临时 `CMSPARK_DATA_DIR` 与合成夹具中执行，**执行前后核对 `~/.cmspark-agent/config.json` mtime 不变**：

1. **已授权隔离 Shell 路径（正常 + 失败 + 恢复）**（`companion/tests/settings-convergence-798-acceptance.test.ts`）：
   - `community` 下 `checkShellScope` 返回 `enterprise_profile_required` 且不含 `modules.set_enabled`；旧客户端 `modules.set_enabled("shell", true|false)` 均返回 `shell_switch_removed` 且零写入；
   - 经 `modules.set_profile("enterprise")` 升档后，权威快照为 `enterprise` + `shell_provision: "provided"` + `modules.shell.enabled: true`，且 `modules.netsec.enabled` 保持 `false`；`checkShellScope` 通过但仍受策略/L2 约束；
   - 构造磁盘旧 `shell.enabled: false` 且只读目录（写失败）→ `repairShellProjection` 进入 `unknown`，`checkShellScope` 返回 `SHELL_PROVISION_RESULT_UNKNOWN` 拒绝执行、不入 L2；
   - 恢复可写后显式 `modules.list` 恢复为 `ready_provided` 且落盘 `shell.enabled: true`；降回 `community` 后 `shell` 不再提供且已开 `netsec` 被关闭。
2. **翻译模型路径（#1038：正常 + 保存失败 + 恢复）**（同套件）：
   - `model.center.get` 读取初始状态与 `config_revision`；保存独立翻译模型（含温度与 `layout_timeout_ms: 90000`）后读回与磁盘一致，且主对话 `config.llm` 未被污染；
   - 失败路径 1：使用过期 `config_revision` 保存被冲突拒绝，磁盘保留先前配置；
   - 失败路径 2：将本地纯文本模型设为 `layout_receiver: "local"` 被 fail-closed 拦截，磁盘未改；
   - 恢复路径：重读最新 `config_revision` 后改用合规配置保存成功并读回核对。
3. **NetSec、编程接力与无障碍/交互回执路径（正常 + 无关错误隔离 + 失败保留草稿 + 超时未知 + 迟到/重复回执 + 取消 + 恢复）**（Companion 套件 + `chrome-extension/tests/settings-convergence-798-ui.test.ts` + 真实 Chrome Playwright `chrome-extension/scripts/test-settings-convergence-798-ui.py`）：
   - Companion：`community` 拒绝 `modules.set_enabled("netsec", true)`；升 `enterprise` 后开启，非法白名单拒绝，合法白名单更新 + `netsec.authorize_task(user_gesture: true)` 成功绑定线程；
   - 真实 Chrome 交互（本地消息桩，不运行任何网络任务）：
     - 无关错误（如 `family: "voice"` 或非匹配 `id`）不得取消待处理 `netsec.authorize_task` 或污染本节回执；
     - 通道失败（`lastError` / `{ ok: false }`）、所属后端错误、10 秒未知超时、断连以及点击/回车取消均保留用户输入草稿、释放 `busy` 且不发送 `netsec.authorize_task`；重试可恢复成功；
     - 迟到或重复的已退休 `id` 回执不得再次触发 `netsec.authorize_task` 或覆写已结清回执；
     - `CodingHandoffSettingsSection` 隔离无关错误、拒绝 200ms 假成功、超时进入未知态并忽略迟到 `acp.list`；
     - **无障碍与键盘**：`NetSecSettingsSection` 与 `CodingHandoffSettingsSection` 的成功/进展回执落在 `role="status"`、失败/未知落在 `role="alert"`；从 `PacksPanel` 键盘 `Enter` 跳转 `tools-network`、离线搜索直达 `tools-network` / `model-translation` 后，对应目的地标题（`tabIndex={-1}`）获焦且零写入。
4. **旧分类/指针收敛、Shell 只读导航与普通设置迁移一致性（真实 Chrome）**（`chrome-extension/scripts/test-settings-798-migration-ui.py`）：
   - `SETTINGS_REQUIRED` 指针卡片显示 `设置 → 工具与集成 → 网络授权（NetSec）`、键盘 `Enter` 直达 `tools-network` 并支持键盘逐级返回，零写入；
   - Shell 只读导航（对话门禁提示 → `tools-capabilities` 能力档取消确认零写入；`PacksPanel` 覆盖 `unavailable` / `unknown` 刷新只读 / `community` / `provided` 四态；`PacksPanel` NetSec 行只读状态与直达 `tools-network`，无重复「开启」按钮）；
   - 普通设置迁移一致性（`model-translation` 经分类与离线搜索一致落点 + 断连禁用保存；`input-display` 虚构草稿在键盘返回重进后保留且零写入）。
5. **回归门禁**：
   - `bash scripts/fast-gate.sh`
   - `companion` 与 `chrome-extension` 类型检查与全量测试
   - Playwright `test-settings-798-migration-ui.py`、`test-settings-convergence-798-ui.py`、`test-settings-pages-ui.py`、`test-settings-footer-multi-save-ui.py`（隔离夹具）
   - CI 全量工作流与非作者评审至可合并。
