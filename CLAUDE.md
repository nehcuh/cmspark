# Project Context

> **Project-level CLAUDE.md** — highest priority in Claude Code

## 架构治理入口

- 改架构先查[权威实现与真实消费者表](docs/architecture-inventory.md)；本文只保留导航，不复制完整模块目录。
- [ADR-030](docs/adr/030-architecture-entropy-governance.md) 规定每批机器负例与 Deletion Test；[治理任务池](docs/governance/architecture-entropy-task-pool.md) 维护优先级，[进度记录](docs/governance/architecture-entropy-progress.md) 保存逐批证据。
- 当前版本值只有 `companion/package.json` 一个 SoT。用 `node scripts/version-lockstep.mjs <x.y.z>` 显式同步新版本，用 `node scripts/version-lockstep.mjs --check` 只读检查；不要手工维护另一份版本文件清单。

## Windows 与跨平台交付

涉及 Windows、原生生命周期或跨平台测试时，先读共享 [Windows 开发与失败定位](docs/windows-development.md)。按原 DoD 亲证原因、核真实消费者与平台边界；不以重复 CI、放宽时限／权限或模型共识替代验收。

## Dynamic Workflow Routing

`workflows/*.ts`（`phase()` / `log()`）是 **playbook / 历史 DSL，不是执行器**——仓库内没有 runner。活路由是 VibeSOP 与 `.grok/workflows/*.rhai`。可保留 `workflows/` 文件当参考，不要包装成可执行运行时。

1.  **Analyze** the user request to determine the task type
2.  **Match** against playbooks in `workflows/` (historical; not executed in-repo)
3.  Live execution follows VibeSOP / `.grok/workflows/*.rhai`

### 需求设计 Issue-first（锁定 · 2026-08-27）

任何**需求设计**（新产品行为、形态切片、能力边界、用户可见流程）必须**先**在 GitHub 建 Issue，再写 spec/plan，再实现。禁止只在 `docs/superpowers/specs/` 里写完设计——下场会话会忘。

- 模板：[`.github/ISSUE_TEMPLATE/design.md`](.github/ISSUE_TEMPLATE/design.md)
- spec/plan 文件头写 `GitHub: #N`
- 实现 PR：`Closes #N` 或 `Refs #N`
- 例外：无新需求的 typo/文档；已有行为的 bugfix
- 本季余项：[#230](https://github.com/nehcuh/cmspark/issues/230) 冻（F-S-10 / overlay-acl）。T1 [#228](https://github.com/nehcuh/cmspark/issues/228) 已记分，**禁扩** outbound profile。#229 已关。Hex PTT / Windows SAPI / speaker embedding 已有实现；embedding 仍实验。

Playbook categories (not executors):
- `workflows/bridge-*.ts` — bridge/ module fixes and reviews
- `workflows/dev-router.ts` — development task routing (bug-fix / feature / refactor / review)

Custom playbooks may still live as `.ts` in `workflows/` (`meta` + phase comments); they are not a runtime.

## Project-Specific Context

## Project Overview

CMspark — 浏览器内 AI Agent。通过 Chrome Side Panel 与用户交互，通过 Chrome DevTools Protocol 操控浏览器，通过本地 Companion 进程管理 LLM 调用。

双层拓扑：Chrome Extension (Plasmo + React) ↔ WebSocket ↔ Companion (Node.js + TypeScript)

当前阶段：源码版本 **1.14.0（已于 2026-12-01 正式发布）**。发行包与当前源码、验收边界见 [版本与交付状态](docs/release-status.md)。家 = **已登录 Chrome + 硬闸**，侧栏是 Operate 面之一。操作面已完成工具步骤收成审计芯、舰队 Glance/Inspect、spawn kick、子任务不摊成平级聊天。Capture HTML 卡默认 **1040×760**（紧凑切换 **360×420**；流式出字）· ChatShell「要对这页做什么 / 弹出对话框」· 租手钥匙 CLI + L8 · 知识 CRUD 诚实（AI 草稿 / 检索打分 / 分布视图 / 多级文件夹 / sha256 去重）· 知识默认 TF-IDF top-k 注入 · 知识图谱（#427）· 内嵌终端（#432/#584，macOS/Windows，默认关）· `search_threads`/`search_knowledge`（#439）· 技能 TF-IDF + 当轮活计划（页面工具前必须 propose；成功后才挂卡；放弃/纯问答则无卡）。**不是**召唤器/租手完成里程碑——T1 已记分（CMspark 臂 Y / Playwright `ERR_EMPTY_RESPONSE`），**禁扩**默认 outbound profile（[#228](https://github.com/nehcuh/cmspark/issues/228) 已关）。Side Panel ↔ Companion 闭环、线程持久化、确认台、Pack/MCP/Multi-agent、桌面电脑操控（优先用原生控件与 OCR 定位，授权后可按需向当前多模态主模型发送目标窗口图。本机 Qwen 用于工作中心的图片提取）已交付。**听写+ / 本机 Whisper（含 M2、自动激活、当次会话回退横幅、HF 镜像）/ 会议工作台（说话人「自动」档）** 已交付（[用户指南](docs/meeting-and-dictation-user-guide.md)，ADR-023/024）。**对话框用户附图**（粘贴 / 点选 / 拖入；主模型多模态则原生看图）。**Obsidian 导出**（[ADR-008](docs/adr/008-obsidian-export.md)）· **Mermaid**（[ADR-009](docs/adr/009-mermaid-rendering.md)）· **Mission Pack**（[ADR-014](docs/adr/014-mission-pack-enterprise-modules.md)）见既有文档。

## Quick Start

```bash
# Extension (Chrome plugin)
cd chrome-extension && npm run dev

# Companion (local agent server)
cd companion && npm start        # production
cd companion && npm run dev      # hot-reload

# Tests
npm --prefix companion test
npm --prefix chrome-extension test
```

Load extension: `chrome://extensions` → "加载已解压的扩展程序" → `chrome-extension/build/chrome-mv3-prod/`

## Architecture

```
Chrome Extension (Plasmo + React)  ←→  WebSocket (ws://127.0.0.1:23401)  ←→  Companion (Node.js + TypeScript)
│                                                                              │
├─ sidepanel/  (React UI, 320px)                                              ├─ server.ts (WS 服务器 + 连接管理)
│  ├─ components/ (ChatView, InputArea, ThreadList, ...)                     ├─ message-router.ts (消息路由 + tool 调度)
│  ├─ hooks/ (useWebSocket)                                                  ├─ llm/adapter.ts (OpenAI streaming + tool calling)
│  │   + 📥 per-message/header export, 🧠 summary                            ├─ llm/llm-extract.ts (one-shot structured extraction: profile/summary)
│  └─ store/ (agentStore)                                                    ├─ bridge/ (tool-definitions, tab-resolver)
├─ background/ (Service Worker, CDP, tabs)                                    ├─ skills/ (skill-engine, skill-craft, semantic-match, ...)
│  ├─ browser-bridge.ts (CDP/tabs/cookies)                                   ├─ threads/thread-manager.ts (多线程消息隔离)
│  ├─ page-sanitizer.ts, security-token.ts                                   ├─ history/store.ts (sql.js 操作记录)
│  └─ ws-client.ts, keep-alive.ts                                            ├─ security.ts + security-policy.ts + security-confirmation.ts
└─ popup/ (连接状态)                                                          ├─ security/ (input-validation — see audit 2026-06-16 roadmap item 19)
                                                                              ├─ tray/ (Swift NSStatusBar / systray2 / readline 适配)
                                                                              ├─ daemon.ts (后台运行 + launchd/systemd)
                                                                              ├─ obsidian/ (vault-profiler, vault-index, vault-templates, threads/summary-export, folder-picker)
                                                                              └─ config.ts, logger.ts, platform.ts
```

**消息流**：User Input → Companion → LLM streaming → tool_call → Extension (CDP) → tool_result → Companion → LLM (loop)

**导出流**（Obsidian）：UI 📥/🧠 → `thread.export_obsidian` → Companion 序列化（+ vault 档案/索引/模板套用 + 摘要 LLM 调用）→ `thread.exported_obsidian` → 浏览器 Blob 下载（不写宿主文件）

**数据目录**：~/.cmspark-agent/ (config.json, skills/, builtin-skills/, builtin-skills/security/, threads/, history.db, logs/, cache/, knowledge/global/, knowledge/sites/, **obsidian/ (profile.json + vault-index.json + templates.json — vault 档案/索引/模板缓存, mode 0o600)**)

## Key Design Decisions

- **A1. 双层拓扑**：Extension 只做浏览器操作，LLM 推理和状态管理在 Companion
- **A2. 通信协议**：WebSocket + OpenAI-compatible streaming，异步 tool 回路 (Promise bridge)
- **A3. 数据目录**：~/.cmspark-agent/ 统一管理配置、技能、线程、历史
- **A4. 安全**：双层安全架构（实际生效）—
  - ① **Cookie 信任域**：`trusted_domains` 通配符门控 cookie 工具（`get_cookies`/`set_cookie`/`delete_cookie`/`list_all_cookies`）。
  - ② **`evaluate`/`osascript_eval` 默认阻断**：所有调用强制走 `SecurityConfirmationManager` 交互确认；`checkHighRiskExecution` 正则黑名单（~57 模式）仅作为风险预览升级提示，不再 gate WHETHER to confirm。
  - ③ **`navigate`/`create_tab`/`set_tab_url` URL 门**：非 http(s) scheme 直接阻断（仅 `allow_all_schemes` 可绕过 L1，含 `javascript:` 且不再问）。确认 skip = `auto_approved_domains` ∪ `auto_approve_dangerous` ∪ `allow_all_schemes`。`trusted_domains` = cookie-only，**不**跳过 URL 确认。
  - ④ **域白名单 + 全局自动批准**（2026-06-24 新增，详见 [ADR-007](docs/adr/007-domain-whitelist-auto-approve.md)）：
    - `auto_approved_domains: string[]` — 独立于 `trusted_domains`，专管工具执行确认的跳过（evaluate/navigate 等），支持 `*` / 精确 / `*.suffix` 通配符。
    - `security.auto_approve_dangerous: boolean`（默认 false）— 全局 kill-switch，跳过危险工具确认；仅供无人值守工作流。
    - 确认弹窗支持「添加到白名单」单选（精确 / `*.domain` 通配符），由 extension 端构造 pattern；companion 端**强制校验** add_to_whitelist 必须等于 `relevant_domains[0]` 或其通配形式，防止 WS 注入。
  - ⑤ **关键实现要点**：`osascript_eval` 因属宿主执行（任意 shell）**不走域白名单**，只能由全局开关放行；`tabUrlCache` 在 `list_tabs`/`navigate`/`set_tab_url`/`create_tab` 后同步刷新，避免跨域自动批准；`respondFrom` 必须先于 `saveConfig` 完成，且白名单持久化以 `responded === true` 为前提。
  - 配合 `security-policy.ts`（token 颁发 + HMAC 服务端校验，constant-time）、`security-confirmation.ts`（45s 超时的 Promise-based 确认队列 + origin 绑定）、`page-sanitizer`（extension 端 ~11 模式 prompt-injection 过滤）、错误三级分类、越狱检测。
  - 注：原设计的 risk-engine / privilege-manager / page-scanner 三层在 2026-06-16 审计后删除（dead code，runtime 零调用）。
- **A5. Skill 格式**：Markdown + YAML frontmatter，支持内置技能、Skill Crafting、技能匹配 **TF-IDF**（`semantic-match` 的 IDF 仅用于 skills；知识 related / Obsidian 仍纯 TF）+ 低分 LLM 精排
- **A6. Obsidian 对话导出**（2026-06-30，详见 [ADR-008](docs/adr/008-obsidian-export.md)）— 把对话导出成贴合 vault 约定的 markdown 笔记：
  - **UI 下载（v1）**：companion 生成 markdown → 浏览器 Blob 下载；**不写宿主文件、无路径沙箱**。
  - **四档导出**：单条 `single`（📥 per-message）/ 整 thread（📥 header）/ 🧠 NotebookLM 摘要（LLM 结构化 TL;DR·关键主题·结论·决策·待办 + 折叠完整对话附录）。
  - **vault 档案**：扫描 ~200 篇笔记，LLM 提取 frontmatter/命名/tag 约定（**隐私：仅 basename + frontmatter(capped) + 正文前 200 字**），缓存于 `~/.cmspark-agent/obsidian/`，导出套用；frontmatter 用**行解析器**（非 yaml.load，保 `{{}}`/冒号/URL）。
  - **wikilinks/模板**：纯 TF 余弦（复用 semantic-match，不加 IDF）top-K footer `[[wikilinks]]`；模板骨架**静态占位符替换**（`{{title}}`/`{{date}}`/常见 `<% tp.* %>`），**不执行 Templater JS**。
  - **健壮性/安全**：`resolveTemplatesDir` 在 **realpath** 上做 containment（防 symlink 逃逸/TOCTOU）；`stripLoneSurrogates` 防 emoji/CJK 切分产生的 lone surrogate 致 LLM 400；`folder-picker` 走 companion 原生对话框（扩展无法读真实路径）。
- **A7. Side Panel Mermaid 图表渲染**（2026-07-01，详见 [ADR-009](docs/adr/009-mermaid-rendering.md)）— 把 ` ```mermaid ` 块渲染成 SVG 图（流程图/时序图/gantt/类图/ER/状态机…全类型）：
  - **客户端直跑 + strict CSP**：spike 验证 mermaid 11.16 无 eval 类构造，MV3 默认 CSP 下直跑；**无需** sandbox/offscreen/server。
  - **纵深防御净化**：`securityLevel:'strict'` + `htmlLabels:false`（纯 SVG）→ DOMPurify SVG profile 二次过；特权页面下不可信 SVG 绝不绕过净化。
  - **仅落定消息渲染**（`renderMermaid` prop 分流，流式当代码块）；**响应式缩放 + 点击新标签页开全尺寸**（Blob URL）；懒加载 + idle/流式双预取；坏语法回退代码块 + 错误标签。
  - **关键坑**：`@mermaid-js/parser` 的 `exports` 缺 `default` 需 Parcel `alias`；`htmlLabels:false` 是 mandatory（DOMPurify SVG profile 剥 `foreignObject`，否则节点文字消失）；React 异步 effect 用 `pending`/`isConnected` 守竞态。
- **A8. Tray 配对码弹窗**（2026-07-13）— 既然做了 tray，配对（`ws_secret`）就不该逼用户开命令行：
  - **触发**：tray 启动后若扩展**从未配对**（`~/.cmspark-agent/.paired` 不存在）且 `ws_secret` 已生成，**自动弹一次**配对窗；常驻菜单项「🔑 显示配对码」可随时重显。Swift backend 弹原生可选窗口（📋 复制 / 🧩 复制并打开 Chrome）；systray2/readline 退化成「复制到剪贴板 + 系统通知」。
  - **密钥流向**：launcher（`menu-bar-agent.ts`）读 `ws_secret` → 经 stdin JSON `{cmd:"show-pairing-window",secret,paired}` 推给 Swift 二进制（`Tray.swift` PairingController）。**密钥只走这条 stdin 管道，从不落日志**。
  - **`.paired` 契约（跨进程，必须保持 lock-step）**：companion 在首次 `auth.ok` 时由 `ws-auth.markPaired()` 幂等写 `~/.cmspark-agent/.paired`（0o600，best-effort 不阻塞鉴权）；launcher 的 `tray/pairing.ts hasPaired()` 读它判断是否停止自动弹窗。两侧文件名/目录必须一致（皆基于 `DATA_DIR`/`getConfigDir()`）—— 任一方改名都会让自动弹窗永远停不下来。
  - **Swift 二进制完整性**：改 `Tray.swift` 后必须 `bash companion/src/tray/build-tray.sh` 重编译，并把输出的 SHA256 更新到 `swift-tray-bridge.ts` 的 `SWIFT_TRAY_SHA256`（launcher 启动时校验哈希，不匹配则自动重编）。
- **A9. Mission Pack + 企业模块**（2026-07-26，详见 [ADR-014](docs/adr/014-mission-pack-enterprise-modules.md)、[使用说明](docs/mission-pack-usage.md)，PR #77）— 场景任务包与企业 opt-in 能力：
  - **Pack**：`pack.yaml` → apply 到 Thread（skills/knowledge/tool_whitelist/`system_prompt_append`/snapshot）；非新 runtime。
  - **Modules**：`appsec` / `devsec-workspace` / `shell` / `netsec`；默认 enabled=false；shell/netsec 需 `capability_profile=enterprise`。
  - **工具**：`workspace_*`（未绑定工作区时用「设置 → 默认工作目录」，未选则内置 `~/CMspark-project`；真实仓库可「选择工作区」）、`shell_exec`（单次 + L2 forceConfirm）、`netsec_port_scan`（allowlist + 任务授权 + L2）。
  - **UI**：Side Panel 底栏「任务包」；审计 `logs/capability-audit.jsonl`。

## Common Issues

- Skill 需要 `DATAYES_TOKEN` 等密钥：Side Panel → **设置 → 环境变量（Secrets）** 配置（见 [docs/user-env.md](docs/user-env.md) / [ADR-019](docs/adr/019-user-env-secrets.md)），勿在聊天粘贴
- `config.json corrupted`: `rm ~/.cmspark-agent/config.json` 后重启
- `No tab with id`: LLM 幻觉 tabId，安全策略标记为可恢复，LLM 会自动调用 `list_tabs` 重试
- Companion 端口占用: `npx cmspark-agent daemon stop` 或 `pkill -f "dist/index.js"` 后重启
- Extension 加载失败: 确认 `chrome-extension/build/chrome-mv3-prod/` 存在（需先运行 `npm run build`）
- Tray 不显示: 检查 Swift 编译产物（macOS）或 systray2 安装（Linux）
- PDF 扫描件渲染不可用: `canvas` native 模块缺失时不影响文本 PDF 解析，扫描件会优雅降级输出提示。打包分发时需包含 `canvas` 二进制（macOS/Linux/Windows 均有预编译）
- `workspace_*` / 默认工作目录: 未绑定 `workspace_root` 时按 `project_directory.default_root`（设置 → **数据 → 默认工作目录**，仅原生 picker 可写，`config.set` 拒绝该字段），未选则内置 `~/CMspark-project`（不写线程；内置目录创建失败见 `default_sandbox_unavailable`，用户目录不可用不会静默重建）。旧 `~/CMspark-projects` 只作为迁移来源，不再新建。真实仓库：Side Panel → **场景** → **选择工作区**。AppSec 审查不需要工作区。详见 [docs/mission-pack-usage.md](docs/mission-pack-usage.md)

## Related Docs

- docs/README.md — 文档导航（用户 / 架构 / ADR / 工程 / 归档）
- CONTRIBUTING.md — 需求设计 **Issue-first**（新行为必须先开 GitHub Issue）
- CHANGELOG.md — **活切点 1.14.0（正式发布）**。发行包与验收边界见 [docs/release-status.md](docs/release-status.md)。
- docs/superpowers/specs/2026-08-27-post-227-status.md — **SNAPSHOT** 0.5.3 / #227；不是活状态
- docs/GOAL.md — 项目目标与阶段规划
- docs/architecture.md — 完整架构文档（§0 能力三轴 · §7 Packs · §8–11 MCP/CU·Host·Apps/Orchestrator·Board）
- docs/adr/020-capability-model-three-axes.md — Surface · Composition · Autonomy 本体（能力叠加纪律）
- docs/mission-pack-usage.md — 任务包 / 企业模块使用说明
- docs/confirm-center-user-guide.md — 确认台（Confirm Center / Cockpit）用户说明
- docs/mcp.md — MCP 配置与排错（Inbound + Outbound ADR-022 / Grok config.toml）
- docs/computer-use-user-guide.md — Computer Use 启用 / 急停 / 限制
- docs/host-and-apps.md — Host 读写与 Apps 白名单
- docs/notebooklm-user-guide.md — NotebookLM 导入
- docs/multi-agent-user-guide.md — spawn_worker / tab 锁 / Mission Board
- docs/TROUBLESHOOTING.md — 常见故障
- docs/archive/2026-07/ — 过程件归档（proposals / roadmaps / rfcs / audits）
- docs/adr/ — 架构决策记录（含 ADR-014 Pack / 015–016 multi-agent·board / 017–018 CU·Host / 019 user-env / **020 能力三轴**）
