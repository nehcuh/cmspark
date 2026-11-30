# 架构熵治理任务池

GitHub: #935
基线: `48abbdf9`（2026-11-30）

本池接续既有 001–068 批治理，不重复包装已完成事项。优先级综合近 60 天热点、独立实现份数、已发生走样和迁移风险；只有两份且未走样的语义仅记录，不实施。

## 一、热点清单

统计窗口为 2026-10-01 至 2026-11-30，共 720 个提交。文件触点已剔除纯版本号补丁，避免把 ACP/MCP 的版本字符串误判为业务热点。

| 热点 | 证据 | 反复修复的本质 |
| --- | --- | --- |
| 会话路由与界面投影 | `message-router.ts` 48 个行为提交；`useWebSocket.ts` 33；`agentStore.tsx` 29 | 回复、错误、busy、停止和历史必须属于正确 thread/run/connection |
| 模型流式协议 | `llm/adapter.ts` 36；`llm/providers/openai.ts` 15 | delta/full snapshot、重试、终态与历史恢复不一致 |
| 设置草稿与配置修订 | `SettingsSlideout.tsx` 34；`config.ts` 25；`handlers/config.ts` 17 | 本地草稿、传输已接受、服务端已生效被混为一谈 |
| 错误分类与工具终态 | `security.ts` 29（23 修复）；`companion-dispatch.ts` 30；`l2-admission.ts` 27 | 可恢复错误、安全拒绝和用户文案由不同路径各自判断 |
| 桌面授权与输入 | `computer/executor.ts` 23（18 修复）；原生宿主 17 | grant、窗口身份、动作代次和 OS 回执必须是一笔事务 |
| ACP/MCP 生命周期 | `acp/manager.ts` 17（14 修复）；MCP 模块 35（26 修复） | 进程、工具目录、撤销、重启和持久历史的所有权 |
| 原生构建与发布 | `ci.yml` 63；`build-desktop-windows.mjs` 30；`package.sh` 21 | 测试字节、签名后字节和最终用户下载字节闭包 |
| 会议、Mini 与活动采集 | 会议/语音 28 个模块提交；Mini 26；活动 18 | 来源身份、媒体会话、停止恢复和证据链 |
| 版本锚 | 39 轮纯版本触点同时修改 ACP/MCP/CLI，36 个 tag | 同一发布概念依靠多份手工编辑与多点检查 |

热点均有测试，但多为各界面、各入口分别补交错用例；缺少跨界面 conformance 和真实消费者矩阵。热点模块在迁移前必须先补能锁住现有行为的测试。

## 二、重复实现与走样清单

| 业务语义 | 份数与位置 | 已走样差异 | 权威方向 |
| --- | --- | --- | --- |
| 设置保存回执 | 主 `settings-draft`、ImmediateSave、能力档、语音、外部 ASR、本机模型 | 部分路径只凭同 ID 快照清 pending，不核目标字段 | 主配置 revision + 各领域快照证明适配器 |
| 停止线程工作 | `chat.abort`、native stop、确认台 stop、`worker_cancel`、`fleet.stop_all` | 后续评估、loop、Board、L2、PTY 清理覆盖不同 | 提取 `stopThreadWork` 清理矩阵 |
| 编辑重发/分支归属 | Side Panel 与 Quick Chat | Side Panel 的迟到 `thread.forked` 可抢走新线程界面 | Quick Chat owner/revision/operation fence |
| 文本辅助模型调用 | `llm-extract`、Mini、技能重排、Fleet 评估、标题生成 | redirect、清洗、完成原因、取消、usage 各自为政 | 扩展 `llmExtract`，保留领域 prompt/parser |
| 三种聊天入口上下文装配 | `chat.create`、`file.upload`、`chat.regenerate` | auto-match、contextRefs 和副作用顺序不同 | 共享解析核心 + 入口 hooks |
| 客户端停止回执 | Side Panel、Quick Chat、原生桌面 | 原生有 run_id；浏览器旧 SSE 无 ID，只靠 fence | 提升运行身份，旧协议兼容一个版本 |
| 音频块顺序 | STT core、外部 ASR、会议 PCM queue、外部会议 | 外部 ASR session 不读取 seq，乱序/重复会写入 | 轻量共享顺序 guard，不搬整个 ring |
| 原生终端生命周期 | `local-work.ts` 与 `terminal-work.ts` | 后者近似前者副本，root/shell/确认细节不同 | 默认 local-work + terminal-only runtime |
| Mini 可见性与动作调度 | Windows、Desktop、Linux | Windows 可并行、隐藏热键和恢复可见性不同 | Desktop 调度核心 + 平台适配 |
| 原生确认票据 | MCP/resource/workspace/local/terminal | digest canonicalization 与投递失败处理不同 | 共享确认 coordinator，保留领域动作 |
| 模型接收方指纹 | `llm/recipient`、activity、desktop maximum | headers 排序不同可造成错误撤权 | 稳定 route fingerprint |
| 会议原始段持久化 | Side Panel 与 Summoner | Summoner 单 pending slot，恢复语义较弱 | 共享 unconfirmed-write 写入器 |
| 项目变更工作流 | Side Panel 与 Summoner | 取消、列表 revision、创建后归属未知处理不同 | 共享客户端 operation workflow |
| 连续会议 Begin/Stop | Side Panel 与 Summoner | stale begin、锁、consent 和资源所有权不同 | 只统一状态机，不合并音频实现 |
| 发布质量门 | 主 CI、Release、Build installers、独立扩展 ZIP | 架构检查、生成物、测试和扩展 audit 覆盖不同 | 一个可组合的 fast-gate 入口 |

只记录不合并：生成投影（已有 `--check`）、不同 scope/TTL 的授权缓存、知识相关推荐/字面检索/冷档召回、Project/workspace/topic_folder 三种身份。

## 三、规范偏离清单

1. 完整 19 项发布资产依赖仓库外手工补传；Release 只产 6 项，Build installers 只产 Actions artifacts。
2. **第 070 批已关闭**：Release 已接入架构、生成物、UI hygiene 与两端生产审计的共享 fast-gate；独立扩展 ZIP 已补契约检查、完整测试和 UI hygiene。完整发布资产图与上传闭包仍是第 1 项的开放边界。
3. `markdown-export.ts` 声明纯函数，却运行时导入含 fs/config 的 `vault-templates`。
4. UI hygiene 仅覆盖四个文件；`BoardPanel.tsx` 已有裸色、fallback 和 9px 字号而检查为绿。
5. 部分文档和 ARM CI 直接 `node --test .test-dist/...`，绕过 Companion 标准数据目录隔离 runner。
6. `docs/TESTING.md` 版本、Node 配置与当前实现漂移；`CLAUDE.md` 仍列不存在的路径。
7. `release-guard` 只检查 tracked 文件，本地未跟踪扩展入口可能进入正式包；策略需先裁决。
8. systray2 PR 范围、Issue-first 和 ADR-020 PR 声明仍只有文字约束。

## 四、前 15 项（执行顺序会随风险调整）

| # | 任务 | 主要收益 | 风险/前置 |
| --- | --- | --- | --- |
| 1 | 统一运行身份与 delta/full/done/abort/error 协议，兼容旧客户端一个版本 | 消除错会话、旧 abort、重复正文 | 高；先做三界面 conformance |
| 2 | 建立错误码→可恢复性→终态→文案单一注册表 | 避免安全拒绝被降级或误重试 | 极高；默认 fail-closed |
| 3 | 统一配置 committed revision 与各界面草稿回执 | 防止旧快照覆盖新配置/丢草稿 | 高；先补同 ID 旧值测试 |
| 4 | 统一桌面 grant—窗口—动作—OS 回执事务 | 防错窗、重复输入、越权 | 极高；真实 OS 验收 |
| 5 | 统一 MCP 授权目录 revision、延迟工具缓存与确认原因 | 撤销立即生效，防缓存越权 | 高 |
| 6 | 收敛 ACP 会话状态机与持久历史 | 防幽灵 running 和重启状态失真 | 高 |
| 7 | 建立最终发布字节与完整资产图 | 用户下载字节可重建、可验证 | 高；先机器清单，再自动发布 |
| 8 | 版本号 SoT 与发布 fast-gate 单一入口 | 消除手工漂移和入口质量差 | 低中；适合首批 |
| 9 | 复用既有 conversation-stream 收敛历史/pending 投影 | 避免第四套 reducer | 高 |
| 10 | 统一 purpose-aware 视觉模型 resolver | 防图片发往错误端点 | 高；用途矩阵 |
| 11 | 复用 active-runs/live-occupancy 统一 worker 终态 | 防误熔断和名额泄漏 | 高 |
| 12 | 统一会议媒体 session、来源和停止恢复 | 防跨会话污染和静默扩采 | 高；真实平台矩阵 |
| 13 | 统一活动来源身份与证据状态机 | 防采错聊天和待办无原文 | 高 |
| 14 | 共享 Mini/托盘 shell 能力和基础件 | 防平台再次长出不同语义 | 中高；先补 Windows 测试 |
| 15 | 建立脱敏原生失败回执与真实验收矩阵 | 防绿 CI 假信心和诊断泄密 | 高 |

## 五、执行状态

- 当前首批：#8 的版本 SoT 与共享发布 fast-gate 已分别由第 069、070 批完成；完整发布资产图与上传闭包仍按风险后续处理。
- 后续优先：#3（设置回执）与 #2（停止清理矩阵）中风险更可控的切片。
- 连续无收益批次数：0/3。
- 完成前 15 项、连续三批无 bug 且无走样消除、或预算耗尽时停止。
