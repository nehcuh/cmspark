# 架构熵治理任务池

GitHub: #935
上轮基线: `48abbdf9`（2026-11-30，v1.13.3，第 069–070 批）
本轮基线: `95729fe2`（2026-12-04，v1.14.6，第 071 批起）

本池接续既有 001–070 批与 #962–#983，不重复包装已完成事项。本轮直面实际痛点（小功能反复出错、会议纪要/录制不稳定、对话框被占），按「热点程度 × 份数 × 各份已经走样 ÷ 风险」重排前 15 项；只有两份且未走样的语义仅记录，不实施。

## 一、热点清单

统计窗口为近 60 天（2026-10-05 至 2026-12-04），并叠加近 14 天高频缺陷窗口（1.13.4–1.14.6 连续发版）。已剔除纯版本号锁步补丁。

| 热点 | 证据（60d / 14d 源码触点） | 反复修复的本质 |
| --- | --- | --- |
| 会议、Mini 与连续采集 | `summoner-web.ts` 29/27；`MeetingPanel.tsx` 19/18；`meeting-handlers.ts` 18/15；`summoner/meeting-workflow.ts` 14/14；`meeting-store.ts` 9/9；`meeting-minutes.ts` 8/8 | 双端状态机分裂、核验规则不对齐、停止/断连宽限互踩、帧存储与目录录屏脱节 |
| 对话框占用与输入锁 | `summoner-web.ts` 29/27；`agentStore.tsx` 31/13；`useWebSocket.ts` 36/19；`composer-lease.ts` | `composer.lease` 跨窗/切模式漏释放、SSE 共享阻塞清租、侧栏断连残锁与 `stopped:false` 卡死 |
| 会话路由、入口与停止清理 | `message-router.ts` 56/25（33 修复）；`ws/validate.ts` 37/18；`ws/lifecycle.ts` 34/13 | 3 条聊天入口与 7 条停止清理路径各自演进、清理矩阵走样 |
| 模型流式与辅助调用 | `llm/adapter.ts` 38/21（23 修复）；`providers/openai.ts` 15/14 | 4 个辅助调用绕过 `llmExtract` 漏接 `#968` 低思考档位、超时与错误分类分裂 |
| 设置草稿与配置修订 | `SettingsSlideout.tsx` 38/25（25 修复）；`config.ts` 28/15；`handlers/config.ts` 20/11 | 7 套保存回执并存，无超时路径存在永久死锁 |
| 错误分类与工具终态 | `security.ts` 29（23 修复）；`companion-dispatch.ts` 32/7；`l2-admission.ts` 27/6 | 7 个复合码漏注回落子串启发式、`BOARD_HOST_INVALID` 语义冲突 |
| 原生桌面确认与 ACP/MCP | `computer/executor.ts` 20/12；`acp/manager.ts` 15 修复；`mcp/dispatch.ts` 13 修复 | 5 份原生确认票据投递失败处理不一致、`local-work`/`terminal-work` 复制、ACP 14 处散落终态 |
| 构建、生成物与发布门 | `ci.yml` 63；`build-desktop-windows.mjs` 31；`package.sh` 25；`fast-gate.sh` | 新增 `meeting-mp4` 生成物漏接 `fast-gate`、ARM CI 与文档绕过数据隔离 runner |

热点覆盖现状：`SettingsSlideout.tsx`（5,019 行 / 12 测）、`menu-bar-agent.ts`（2,448 行 / 15 测）、`confirm-response.ts`（346 行 / 1 测）、`useComposerVoice.ts`（518 行 / 0 测）、`useComposerIngest.ts`（260 行 / 0 测）等热点测试薄弱；另有 955 个非生成 TS/TSX 文件中检出 32 组完全相同函数体（含 1.13.4–1.14.6 新引入的 `desktop-capture-guard.ts` 整文件拷贝、`conversation-font.ts` 跨包手拷、`resolveMeetingId` 重复、`project-dir` 三份路径比较）。修改前必先补锁行为测试。

## 二、重复实现与走样清单（HEAD `95729fe2`）

| 业务语义 | 份数与位置 | 已走样差异 | 权威方向 |
| --- | --- | --- | --- |
| Overlay `composer.lease` 抢占/释放 | `ws/composer-lease.ts`（CAS 重试）vs `summoner-web.ts` `/api/lease*`（单次无重试）+ 前端多处开关 | 切到会议、点「打开侧栏」不释放；共享 `sseClients` 致关快聊不清租、关壳误杀会议；侧栏无收回入口、断连残锁、`APPLY_COMPOSER_LEASE` 漏核 `threadId` | `ws/composer-lease.ts` 唯一 CAS 入口 + `summoner-web.ts` 分离 chat/meeting SSE 与切态释租 + 扩展严格归属与收回 |
| 桌面录屏防误关守卫 | `background/desktop-capture-guard.ts` vs `sidepanel/voice/desktop-capture-guard.ts` | 6 个函数整文件手拷；加上工作台帧存储仍 inner-join IndexedDB 录屏行致 `#977` 后留帧 100% 失败 | 收归 `chrome-extension/src/shared/desktop-capture-guard.ts` + 解耦帧存储 |
| 会议纪要核验与生成状态 | `minutes-evidence.ts`（4 路径）+ `meeting-reference.ts` + `meeting-minutes-edit.ts`/`meeting-assist.ts` + 双端生成状态机 | 8 字符引文阈值仅 2 路径生效；参考笔记用未校对 `raw` 核验；视觉 JSON 将 `frameNumber:null` 当失败；SidePanel watchdog 漏清 `minutesRequestRef`；重启不恢复 `generating` | 统一核验规则与边界、修复 watchdog/重启恢复与纯转写上下文预检 |
| 连续采集停止、断连与视频上传 | `MeetingPanel.tsx` / `meeting-runtime-channel.ts` vs `summoner/meeting-workflow.ts` + `meeting-video-upload.ts` | `meeting-runtime-channel` 0ms 杀采集绕过 5s 宽限；Summoner `releaseServerRecording` 跳过 `voice.stt.abort` 必撞 `resource_conflict`；`acceptMeetingVideo` 返回 `error` 而非 `message`；全局单槽视频上传互踩 | 统一采集退场协议与错误形状、按 `meetingId` 隔离上传、删死代码与重复 `resolveMeetingId` |
| 停止线程工作 | `chat.abort`、native stop、确认台 `stopThread`、`worker_cancel`、`fleet.stop_all`、`worker.pause`、`release_overlay`/`ws.close`（7 份） | 各路径对 loop、followup、Board、L2、CDP、tab lease、PTY、shell、computer、queue 清理覆盖严重走样；侧栏 `chat.aborted(stopped:false)` 卡死 `threadBusy` | 提取 `companion/src/threads/stop-thread-work.ts` 统一清理矩阵 + 修 `conversation-stream.ts` busy 清除 |
| 辅助文本 LLM 调用与错误分类 | `llm-extract.ts` vs 标题生成、技能精排、`assessFleetTask`、`assessSettledFleet`；`meeting-minutes.ts` vs `meeting-assist.ts` | 4 处绕过 `llmExtract` 漏接 `#968` 低思考档位且易 8–15s 超时；技能精排不可取消；`meeting-assist` 吞掉 HTTP 状态与超时归类 | 扩展 `llmExtract`（保留 `usage`/`finish_reason` + 共享错误分类），迁完 4 处并加架构禁令 |
| 三种聊天入口上下文装配 | `chat.create`、`file.upload`、`chat.regenerate` | `file.upload` 先解析/看图后检查 `thrGate` 且暂停/取消写 `❌` 落盘；后两者丢 `llm_override`/`context_refs`；`regenerate` 先改盘后停旧运行 | 提取 `message-router/chat-entry.ts` 共享闸门与装配核心 |
| 设置保存回执 | 主 `settings-draft`、`ImmediateSave`、`localDraft`、`computerDraft`、`voice-*`、`CapabilityProfile`、`ModelCenter`（7 份） | `ImmediateSave` 与主 `handleSave(false)` 无超时致永久锁死保存；语音不匹配不立即释放 pending 锁 15s；`handlers/config.ts` 重复赋值 | 提取共享保存超时/回执守卫并修复三处死锁 |
| 原生确认票据 & 本地/终端工作 | `mcp-save`、`resources`、`workspace`、`local-work`、`terminal-work`（5 份） | `resources` 投递失败不立即 abort 干等 45s；`mcp-save` 忽略 `send()` 返回值且缺 `purpose`；4 份未 canonicalize JSON；`local-work`/`terminal-work` 7 函数重复 | 提取 `desktop/confirmation-coordinator.ts` 与共享运行核心 |
| ACP 会话终态转换 | `acp/manager.ts`（14 处散落 `state = "closed"`） | 启动取消漏调 `emitTerminal`/`noteHistory`，重启误标 `interrupted` 甚至留幽灵 `running` | 集中 `transitionToClosed()` 终态转换器 + 静态防回归 |
| 错误分类与 MCP 确认规范化 | `security.ts` + `mcp/dispatch.ts` + `adapter.ts` / `l2-admission.ts` | 7 复合码漏注回落子串启发式；`BOARD_HOST_INVALID` 声明与注册冲突；`mcp/dispatch.ts` 两处重复确认失败处理 | 收口 `ERROR_CODE_LEVELS` 与错误码提取/MCP 确认失败 helper |
| 视觉模型配置 & 接收方指纹 | `likely-multimodal`、`vision-config`、`model-center`、`activity/model-config`、`computer/main-model-vision`（5 份）；指纹 3 份 | 桌面视觉绕过统一解析；指纹排序器混用 `<` 与 `localeCompare` | 收归 `llm/vision-config.ts` 与 `llm/recipient.ts` |
| Mini 跨平台调度 & 会议渲染/文案 | `desktop-mini` / `windows-mini` / `linux-mini`；`MeetingMinutesDocument` vs `summoner-web.ts`；3 份占用文案 | `WindowsMini` 无串行队列；Mini 渲染纪要未掩码 `〔...〕` 导致特殊字符引文断链；3 份占用错误文案重复 | 补齐 `WindowsMini` 串行化、抽取共享引文掩码与占用文案 |
| 跨包字体配置 & 工作目录路径比较 | `companion/src/conversation-font.ts` vs `chrome-extension/src/sidepanel/utils/conversation-font.ts`；`project-dir*` 3 份 `pathsEqual`/`inside` | 未纳入 `generate-client-contracts.mjs`；3 份路径归一化重复 | 纳入生成投影；提取共享路径比较 helper |

既往已关闭（不重做）：版本 SoT（069）、共享 `fast-gate` 主骨架（070）、G-002/G-003 语音字段回执与分支归属（#962）、G-004/G-005 外部 ASR 顺序与桌面指纹头排序（#963）、G-006 `BoardPanel` UI 规范（#964）。只记录不合并：生成投影（已有 `--check`）、不同 scope/TTL 的授权缓存、知识相关推荐/字面检索/冷档召回、Project/workspace/topic_folder 三种身份。

## 三、规范偏离清单（HEAD `95729fe2`）

1. **高**：`scripts/fast-gate.sh` 与 `companion/package.json test` 漏掉 `generate-meeting-mp4.mjs --check`（#980/#981 新增 808 KB 生成物）；`companion test` 同时漏掉 `generate-client-contracts.mjs --check`。
2. **中**：`companion/src/threads/markdown-export.ts` 声明纯函数无 IO，却运行时导入含 `fs`/`config` 的 `obsidian/vault-templates.ts`。
3. **中**：`chrome-extension/scripts/check-sidepanel-raw-colors.mjs` 仅覆盖 7/254 文件，其余 31 个未纳管文件已有 373 处违规（需逐步扩面并先锁净文件防增量回退）。
4. **中**：`.github/workflows/arm-acceptance.yml`、`.github/workflows/linux-integration-arm.yml` 与 `docs/TESTING.md` 直接调用 `node --test .test-dist/...`，绕过 `companion/scripts/run-tests.mjs` 数据目录隔离，且多处硬编码 Node `22.23.4` 而非读取 `.nvmrc`。
5. **中**：`chrome-extension/package.json test` 使用平面通配 `.test-dist/tests/*.test.js`，子目录测试会被静默跳过。
6. **中**：`docs/TESTING.md` 仍停在 v1.10.0（2026-11-25）；`CLAUDE.md` 架构树仍列出 3 个不存在文件（`InputArea.tsx`、`security-token.ts`、`input-validation.ts`）。
7. **待确认**：完整 19 项发布资产跨 workflow 手工补传；`release-guard.sh` 对 untracked 源文件的白名单策略；systray2/Issue-first/ADR-020 PR 门禁；公开聊天协议 `run_id` 字段演进。

## 四、本轮前 15 项（按「热点 × 份数 × 走样 ÷ 风险」排序）

| # | 批次 | 任务 | 主要收益 | 风险/前置 |
| --- | --- | --- | --- | --- |
| 1 | 071 | 统一 `composer.lease` 抢占/释放、分离会议与快聊 SSE、补侧栏断连清锁与收回入口 | 直击「对话框被占」（G-007~G-012） | 低中；先补跨面 lease 回归测试 |
| 2 | 072 | 修复工作台会议留帧存储并合并 `desktop-capture-guard.ts` 单一实现 | 修复 `#977` 留帧 100% 失效（G-013），消 6 重复函数 | 低；不 mock `saveMeetingFrame` 实测 |
| 3 | 073 | 统一会议纪要核验边界、修复 watchdog 锁死与重启 `generating` 恢复 | 直击「会议纪要老是出错」（G-014~G-018） | 中；先锁 6 条核验路径行为测试 |
| 4 | 074 | 统一连续采集停止/断连宽限、视频上传按会议隔离、合并 `resolveMeetingId` 并删死代码 | 修复采集 0ms 误杀、释放撞锁、上传互踩（G-019~G-021） | 中；测试对接真实 `handleMeetingMessage` |
| 5 | 075 | 提取 `stopThreadWork` 清理矩阵统一 7 条停止路径，并修侧栏 `stopped:false` busy 卡死与跨线程清空附件 | 直击「运行/输入框卡死」（G-022~G-024） | 中；先补 7 路径矩阵测试 |
| 6 | 076 | 辅助 LLM 调用全迁 `llmExtract`（补 `#968` 档位与取消）并统一会议问答错误分类 | 消除标题/精排/Fleet 超时与不可取消（G-025~G-026） | 低中；加静态门禁防直调 `provider.complete` |
| 7 | 077 | 补齐 `fast-gate` 生成物检查、`conversation-font` 纳管、`markdown-export` 纯度解耦与 `project-dir` 路径去重 | 消除 4 处规范/生成物漂移（G-027） | 低；纯度与生成物负例验证 |
| 8 | 078 | 抽取 `chat-entry` 统一 `chat.create` / `file.upload` / `chat.regenerate` 闸门与装配 | 消除暂停/取消误写 `❌` 与 `llm_override`/`context_refs` 丢失（G-028~G-029） | 中高；先补三入口 parity 测试 |
| 9 | 079 | 统一设置保存超时与回执守卫，修复 `ImmediateSave`/主保存/语音保存三处锁死 | 消除设置面板保存按钮永久卡死（G-030~G-032） | 中；补超时与不匹配单测 |
| 10 | 080 | 提取原生确认票据协调器（统一 canonical digest 与投递失败即 abort）并收敛 `local-work`/`terminal-work` | 修复 `resources` 45s 干等与 `mcp-save` 漏检（G-033），消 7 重复函数 | 中；不改原生协议字段语义 |
| 11 | 081 | 集中 ACP `transitionToClosed()` 终态转换器，消除 14 处散落终态与启动取消幽灵 `running` | 修复重启误标与幽灵运行（G-034） | 中；加静态门禁防裸写终态 |
| 12 | 082 | 收口错误分类注册表（补 7 复合码、修 `BOARD_HOST_INVALID` 冲突）与 MCP 确认失败规范化 | 防止非可恢复错误被子串启发式降级（G-035） | 中；保留兼容测试，涉及对外语义变动转待确认 |
| 13 | 083 | 收敛 purpose-aware 视觉模型解析器与模型接收方指纹单一实现 | 消除桌面视觉旁路与指纹排序分歧 | 中；覆盖 5 视觉场景与 3 指纹消费者 |
| 14 | 084 | 补齐 `WindowsMini` 串行队列、统一 Mini 纪要引文掩码与占用状态文案 | 消除 Mini 并发竞态、引文断链与 3 份文案重复（G-036） | 低中；不改原生窗口可见性语义 |
| 15 | 085 | 规范收口：ARM CI/文档统一 `run-tests.mjs` 与 `.nvmrc`、扩展递归测、修 `CLAUDE.md`/`TESTING.md` 漂移、UI hygiene 锁定净文件防回退 | 规范偏离清零并加机器防漂移检查 | 低；不一次改 31 个大面板的存量样式 |

## 五、执行状态

- 当前分支：`chore/architecture-governance-071`（基线 `95729fe2` v1.14.6，已同步合并 `origin/main` `38729459` #986 v1.15.0）。
- 既往已完成：#069（版本 SoT）、#070（共享发布 fast-gate）、#962–#986（含 G-002~G-006）。
- 本轮进度：15/15 + 第 086 批待确认项闭环全部完成（071–086 + `#986` 合并加固 + 3 轮独立审查闭环 + 3 路新会话 Agent 实测 100% 通过 + 全量扩展 2,202 测、82 文件 UI 洁净门与 `fast-gate.sh` 全绿；非生成重复函数组由 32 降至 15；待确认项清零）。
- 连续无收益批次数：0/3。
- 停止条件：前 15 项完成；或连续 3 批无 bug 且无走样消除；或预算耗尽。
