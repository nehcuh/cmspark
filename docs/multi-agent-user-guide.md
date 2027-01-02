# Multi-Agent 与 Mission Board 使用说明

> **面向使用者**：编排者如何拉起 Worker、tab 锁是什么、任务板怎么用、上限与禁区。  
> 协作验收与缓存读数适用于包含 [#1102](https://github.com/nehcuh/cmspark/issues/1102) 的源码构建。
> **决策**：[ADR-015](adr/015-multi-agent-orchestrator-tab-lock.md) · [ADR-016](adr/016-mission-board.md)  
> **任务包交叉**：[mission-pack-usage.md §10](mission-pack-usage.md#10-multi-agent编排-worker与任务包) · **确认台**：[confirm-center-user-guide.md](confirm-center-user-guide.md)

### 能力坐标

| 轴 | 本指南位置 |
|----|------------|
| **Surface** | Worker 默认在 **L1 网页**（浏览器工具）；**硬禁** L2 类 `host_*` / shell / netsec — **高自主度 ≠ 更深桌面** |
| **Composition** | Pack 只作 worker **角色模板**（白名单 + skills），不新开 runtime |
| **Autonomy** | **本指南主轴** — 单线程 → multi-worker + tab lease → Mission Board（Fact/Intent/Hint） |
| **Trust** | `spawn_worker` **必须** L2 HITL；无 auto-spawn / 静默 fan-out |
| **规范** | [ADR-020](adr/020-capability-model-three-axes.md) · [ADR-015](adr/015-multi-agent-orchestrator-tab-lock.md) · [ADR-016](adr/016-mission-board.md) |

---

## 1. 一句话

复杂任务可由 **Orchestrator（编排线程）** 经你确认后 **`spawn_worker`** 拉起多个 **Worker（子线程）**；同一 Chrome **tab 同时只能被一个 holder 操作**（tab lease）。子任务在最近对话里默认藏在主任务下面（「N 子任务」打开已有 Fleet 列表；进入后顶栏「← 主任务」）。图谱、相关、检索只纳主对话（含 spawn 后升成编排的父），不把 worker 当平级节点。  
**Mission Board** 是线程上的结构化黑板（Fact / Intent / Hint）。`collect_handback`：worker 仍在跑 → `WORKER_STILL_RUNNING`（不停兄弟，也不把正常等待累计成主任务的三次执行失败）；写完的 Markdown 研究报告是成功收取（`structured=false`），不是 JSON 解析失败。结构化 Fact/Intent 仍合并进板。

这与 GOAL 里实验性 **Type C Skill / `sub_agent`** 设想、以及「再装一个深层 Agent」**不是同一机制**：这里是 **同一 Companion 上的编排 + 子线程**。

---

## 2. 角色模型

| 角色 | 是什么 | 默认工具面 |
|------|--------|------------|
| **Orchestrator** | 窄工具面主线程 | `spawn_worker` · `wait_workers` · `collect_handback` · `list_workers` · `get_worker_status` · `list_tab_locks` · `ask_user` · `board_*` 等 |
| **Worker** | 子 Thread（`parent_thread_id` + `orchestrator_run_id`） | 浏览器 **L1** 工具等（受 whitelist）；**硬禁** shell/netsec/host_* / osascript（**L2 不交给 worker**） |
| **Mission Pack** | 角色 **模板**（skills + whitelist + 提示词） | **组合面**配方；**不**抬 `capability_profile`，**不**偷偷开 shell/netsec |

Orchestrator **默认不能**直接 mutate 浏览器 / shell / host；执行细节交给 Worker。

---

## 3. Spawn：必须你点同意

1. 用自然语言让当前线程扮演编排者（或系统已把工具面收成 orchestrator）。  
2. 模型调用 **`spawn_worker`** → **L2 确认**（侧栏红条或 FleetStrip **确认台**）。  
3. **没有** auto-spawn / 静默 fan-out；参数里的 `user_confirmed` **不被信任**。  
4. 你批准后：Companion 建子线程 → 可选 `pack.apply` 角色模板 → 计算非空 `tool_whitelist`：  
   `parent ∩ pack.allow \ WORKER_HARD_DENY`。

### 默认上限（`ORCHESTRATOR_CAPS`）

| 上限 | 默认值 |
|------|--------|
| 每次运行同时占用的子任务名额 | **5** |
| 每次运行累计创建子任务的上限 | **20** |
| 进程内 multi-agent LLM 环并发 | **5** |
| 每个 worker 持有的 tab lease | **2** |
| 进程总 tab lease | **10** |
| 单 run / 进程活跃 L2 | 1 / 2 |
| tab lease 空闲 TTL | **120s**（`idle_ttl_ms`） |
| tab lease 硬上限 | **600s**（`hard_max_lease_ms`） |

超限会得到可理解错误（如 `MULTI_AGENT_LLM_CAP` / `TAB_LEASE_CAP`），应等待或取消 worker，而不是死循环 spawn。

**`wait_workers` 工具本身仍是轮询/状态查询**。主线程请求等待，或提前收取尚在运行的自有 worker 时，运行时会在整批工具返回后接管有界等待，释放主线程的模型并发槽，让排队子任务运行；不需要模型反复查询。等待最多沿用本次请求的 10 分钟预算，完成后收集结果并继续汇总。到期会明确披露仍在运行的子任务；若模型再次轮询，就以可追溯的“仍在运行”回复结束本轮，不冒充任务已完成，也不自动重派。用户停止、安全阻断和原有失败保护仍生效。

---

## 4. Tab 排他锁

- **单位**：Chrome `tabId`。  
- **不变量**：同一时刻最多 **一个** exclusive holder。  
- 改页面的调用（navigate、click、`evaluate`、screenshot…）在这一次调用期间独占该标签。`get_page_text`、`get_page_html`、`wait_for` 不占锁，也可以读别人正在用的页面。  
- 其它 worker 在对方正在修改时去改同一页 → 可恢复错误（如 `TAB_LOCKED` / `TAB_BUSY_CONFIRMING`），**不会**并行进第二确认。  
- 权威在 Companion（`orchestrator/tab-lease`）；扩展另有 per-tab 串行队列防 CDP 竞态。  
- 你向 worker 发 follow-up **不会**自动偷锁；要操作非己持锁 tab 须等待释放或 **force-release**（高级）。  
- **`host_computer` vs Chrome 窗**：存在任意 tab lease 时，禁止对 Chrome/Chromium 窗口做坐标操控（见 Computer Use 指南）。

可查询：`list_tab_locks` / FleetStrip 状态。

---

## 5. Mission Board（任务板）

侧栏聊天列的 **「本轮步骤」**（RunProgress，H1 `open_todos` 种子）**不是** Mission Board：无 Fact/Intent/Hint，无 L2 `board_complete`，召唤器不能勾选。

### 5.1 概念

线程作用域内的可变 run 状态（P0 已交付）：

| 字段 | 含义 |
|------|------|
| `origin` / `goal` | 起点与成功条件 |
| `facts[]` | 已记录主张（带 trust tier，**默认非绝对真理**） |
| `intents[]` | 待探索 / 进行中 / 废弃意图 |
| `hints[]` | 人/编排侧约束与提示 |
| `status` | `open` \| `completed` \| `abandoned` |

### 5.2 工具与 UI

| 工具 | 作用 |
|------|------|
| `board_read` | 读板 |
| `board_complete` | 申请收工（**L2** + 可完成性检查；`empty_complete` 等会在确认里暴露） |
| `board_claim_intent` / `board_heartbeat_intent` | Intent 认领 / 心跳（进阶） |
| `collect_handback` | 收取真实终态报告；散文报告保留来源与部分结果标记，结构化 Fact/Intent 经校验后入板；运行完成不等于业务结论已验收 |

Side Panel：**BoardPanel**（底栏/上下文入口以当前 UI 为准）展示板状态。  
点击「查看子任务」打开列表。「查看」只展开当前记录，「进入子任务」会切换到该对话。回到主对话后可以继续起草下一条。主对话已答完时，子任务仍可能在运行。停止本轮、停止该子任务与停止全部子任务的范围不同。确认前请核对当前运行。

### 5.3 怎样复核协作结果

以发布检查为例，同一份清单的版本、测试和说明必须相互对应。可以在主对话中这样提要求。

> 请建立协作计划，分别核对候选版本的测试记录与发布说明。测试必须来自我指定的提交，并引用通过记录。发布说明要标明来源。两项都通过后才能汇总。遇到相反证据请列出冲突。只读检查，不要发布。

1. 在确认台核对各个子任务的目标、输入版本和工具范围。能独立验证的工作可以并行。依赖尚未通过或同一写入资源被占用时，后续任务需要等待。
2. 有协作计划时，在主对话点击「查看协作验收」。展开任务核对条件、目标版本、引用和反证。点「刷新」可重新核对原始记录。没有计划的普通对话或独立子任务不会生成这份验收表。
3. 即使测试报告本身写着“通过”，如果它来自旧提交，仍要补证。同源复述只算一个来源。输入版本变化后，对应任务和依赖它的下游需重新验收。无关分支原有的有效结论可保留。
4. 让主对话只补缺少的部分，再确认新的派发。有「需核实外部操作」时，先到实际接收方确认结果，避免重复提交。重试次数有上限，不能自动绕过暂停、拒绝或取消。

「已通过」表示计划规定的条件已满足。记录、来源与版本可由程序核对，引用是否足以支撑业务结论仍需判断。没有任务可拆时，直接完成检查更省时。

模型可用 `cooperation_plan` 设置依赖和条件，用 `cooperation_status` 查看可执行项与缺口，收取交接后用 `cooperation_review` 按条件评审。长列表会分页，单个任务可按 `task_id` 核对引用。详见[协作验收设计与复验](superpowers/specs/2027-01-01-context-cooperation.md)。

### 5.4 怎样看长对话开销

- **本地摘要**显示「沿用上次摘要」「仅整理新增内容」或「已生成新摘要」等状态。历史、工具授权和模型接收方变化可能使先前摘要失效。
- **模型缓存**按这一轮主对话中服务有完整读数的请求计算。若 4,096 个输入 token 有 1,536 个来自缓存，显示 37.5%。「部分请求」表示只有部分调用有可用读数。「未报告」表示缺少数据。只有服务明确报告没有读取缓存时，读数才是零。
- **比较时**尽量保持同一服务、模型、系统规则和工具选择。先看报告覆盖率，再看首轮与后续轮次的读取比例。子任务和辅助调用有各自的消耗，单条回复的比例不能代表总费用。

在源码目录可按服务、调用来源和请求前缀的变化分组查看本机日志。使用自定义数据目录时，把下方路径换为其中的 `logs` 目录。

```sh
nvm use
node scripts/prompt-cache-report.mjs --details --by-setup --by-source "$HOME/.cmspark-agent/logs"
```

### 5.5 当前限制

| 项 | 状态 |
|----|------|
| auto-spawn | **不做** |
| 只读 tab 共享 | 只读已不占锁（#526）；正式 observer 状态机仍不做 |
| 全量图 Dashboard / Intent 抢占调度 | 后置（ADR-016 阶段 3+） |

---

## 6. 与任务包 / 企业模块

- Worker **硬禁**：`shell_exec`、`netsec_port_scan`、`osascript_eval`、`host_computer`、`host_write`、`host_read`、`host_app`。  
- **`evaluate` 不禁**，但仍走 L2。  
- Spawn **不得**改 `capability_profile` 或启用 modules。  
- 需要 shell/netsec：仍走 [mission-pack-usage](mission-pack-usage.md) 本机 opt-in；多 agent 下另有 process **single-flight**。

---

## 7. 推荐试用路径

1. 开新线程，描述「你编排，子 agent 分头看页面 A/B」。  
2. 批准 **spawn** 确认；在 FleetStrip 看 worker。  
3. 危险浏览器操作与 spawn 看清 **worker / tab / run** 再批。  
4. 需要结构化收尾：启用/使用 Board，`board_complete` 再批一次。  
5. 失控时用 **全停** 或确认台 **拒绝并停止**。

---

## 8. 相关文档

| 文档 | 用途 |
|------|------|
| [ADR-020](adr/020-capability-model-three-axes.md) | Autonomy 轴；Worker≠深层 Agent |
| [ADR-015](adr/015-multi-agent-orchestrator-tab-lock.md) | Orchestrator / tab lock |
| [ADR-016](adr/016-mission-board.md) | Board 契约 |
| [mission-pack-usage.md](mission-pack-usage.md) | Pack 与 §10 交叉 |
| [confirm-center-user-guide.md](confirm-center-user-guide.md) | L2 / 舰队确认 |
| [architecture.md](architecture.md) §10 | 模块路径 |

---

*文档版本：2026-07-29 · 对齐 ADR-020 能力坐标 · 与 `orchestrator/*` · `board/*` · ORCHESTRATOR_CAPS 一致。*

### 等待、部分报告与恢复

worker 在工具调用后异常结束时，系统可以保留此前最后一段非空报告，并明确标为部分结果。收集和计划复审使用同一份报告来源；新的报告或运行版本出现后，旧来源不能继续接受验收。失败报告只能记录未通过的条件，不能以“已经收到文字”代替成功。任务所有权、执行版本、确认与重试预算保持原有约束。
