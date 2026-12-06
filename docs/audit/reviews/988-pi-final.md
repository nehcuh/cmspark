# #988 独立 Pi 复审

Pi CLI 0.73.1 使用项目当前配置的模型服务审阅了公开草稿 PR 的代码、机器检查摘要和三份独立对抗报告。审查代码为 `30ec45102c2c1cae7f3eb609f66798350160c700`，对照 `db93e8bd`。Pi 以静态方式复核实现，一次调用。下文保留作出判断时的证据范围。随后完成的模型配对与平台检查单独记录于[实施 PR](https://github.com/nehcuh/cmspark/pull/989)。

编者说明：普通侧栏的分叉请求会指定边界消息。文中允许省略边界的描述指底层兼容调用。Pi 将候选 40 题写为进行中，反映其收到的材料时点。

项目组随后对第 4、6 项做了只读对照。在旧版 `db93e8bd` 由生产入口生成没有 `control_id` 的记录，再交给当前版面板消息处理器。等待、阶段报告、合并和暂不合并四项沿原 `offer_id` 均成功。旧版生产 `execution_id` 来自 `randomUUID()`，缺少 `offer_id` 时的停止跟踪也成功。同一 Board 内，已暂停 worker 的原文在阶段报告中可见且标为已暂停，自动写入事实数为零；正常完成的兄弟 worker 写入一条已验证事实。[既有阶段报告约定](../../superpowers/specs/2026-11-07-fleet-supervision-continuity.md)

# PR #989 独立 Pi 复审（候选 `30ec4510` ↔ 基线 `db93e8bd` / v1.15.1）

## 复审方式与边界

本环境未执行代码。结论基于对完整 diff 的静态核对、三份独立对抗报告与两份验收/性能材料的交叉比对；报告中声明的运行数据（198/198、2204/2204、52/52、139 项等）按其口径采信，并核对与我读到的实现一致。评估限定在既有边界内：已有会话读/侧栏、已有 L2 批准、同一线程、单写者。

## 对三份对抗报告的确认 / 反驳

### 1）`988-runtime-storage-recall`（APPROVE）— **确认**

- **Fork 扩大缺陷修复可定位**：`ThreadManager.fork` 中 `if (index < 0 && (atMessage !== undefined || operationId)) throw`。旧客户端省略 `message_id` 才允许整线程分叉；显式但失效的 cutoff 在新旧两代请求下均拒绝。回归 `child-publication-988.test.ts` 覆盖两代客户端。
- **发布原子性**：`publishChild` 采用 marker → 暂存正文 → 索引 rename 提交；模糊 rename 后用 `readArchiveIndex` 判定提交并保留子线程（对应“响应丢失重放返回原子线程”）；`recoverPreparedThreads` 只凭自家 marker 清理、index 不可读时整体拒绝（closed 方向）。rename 前/后真实子进程中断用例与报告描述一致。
- **派发单次消费**：`dispatchKey`（parent + created_at + runId + 计划 binding 或批准 token）；计划 binding 含 attempt 序号，兄弟任务与新 attempt 不受影响。与“同批准双发只启动一次、删除 worker 后重放仍失败”的复现一致。
- **召回与下一轮交付**：`readThreadHistory` 四态区分、`__thread_id` 宿主绑定、16,384/行与 1,048,576/请求扫描上限、敏感工具 fail-closed；`recall-continuation` 只认可“当前线程 + 未截断 + 单调用”的原生读，目录收窄仅作用于紧邻下一步，下一次独立请求恢复（`recall-continuation-988.test.ts` 覆盖 24,576/512,000 两档窗口内合计不超限）。
- **MEM6**：`summarySource` 前缀指纹——追加不失效、编辑/删除/淘汰失效，出站前 `sourceIsCurrent` 复验、失效降 M1；费用表与实现（每次流式尝试全量读盘 + 哈希前缀）一致，未测慢盘/冷缓存的限定已披露。

无反驳点。

### 2）`988-knowledge-adversary`（APPROVE_WITH_NITS）— **确认**

- **标量标签**：`textBlob` 仅接受数组/字符串 tags；缓存键校验拒绝非字符串域（不缓存但完整计算），与基线逐字段一致的修复成立。
- **冷启动首帧**：首次 `refresh()` 对同指纹持久索引做 `isDeepStrictEqual` 输入核对，变更即重建；`ensureKnowledgeIndex` 用 `refreshChangedIndexInputs` 封住两条缓存路径——“停机期间同 mtime 还原文件”的首帧一致性有实现支撑。
- **多余聚类**：`validatedOnStartup` 通过则跳过防抖重建，十次打开聚类一次的观测与实现一致。
- **宿主绑定**：`workerParentThreadId` 统一确认中心与派发的父线程解析；scope 覆盖完整 brief（去掉 400/200 截断），500 字相同前缀不同结尾得到不同 scope 的修复在 `bindingPayloadFor` 中可定位。

nits 维持（见下文第 3、7 条）。无反驳。

### 3）`988-worker-adversary`（APPROVE）— **确认**

- **回执归属**：assistant 行持久化 `execution_thread_id`/`execution_id`（仅 worker 角色），fork 复制时剥离——副本无法为源执行作证；`readWorkerReport` 按执行过滤 + 指纹；Board `applied_handback_receipts` 幂等且指纹冲突拒绝（`COOPERATION_STALE_ATTEMPT`）；“B 结束无输出不消费 A 的报告”在过滤语义下成立。
- **停止/中断窗口**：收取前后 `sourceStillCurrent`/`sameReport` 双向复验，停止窗口内不落事实、不发摘要、不释放；三项变异反证的声明与仓内断言结构一致（我未复跑，按声明采信）。

无反驳。

## 验收维度核对（outcome / trajectory / component）

- **同执行回执**：✔ 执行戳 + 指纹 + 收据三层；重收幂等、换执行即失效。
- **无半成品 / 错归属**：✔ 发布（marker/索引提交/模糊 rename 判定）、恢复（仅自家 marker 清理）、收取（执行归属 + 未验证历史拒绝）三处闭环；worker 历史写失败不提升父角色。
- **匹配位置原话与脱敏**：✔ `excerpt_start/end` 为脱敏文本的精确 UTF-16 偏移且字素边界安全（含 `İ`、组合字符、emoji ZWJ 用例）；扫描上限提高到 16,384 使 4,600 字符后的中文更正可命中（基线 4,000 会漏）；工具参数、system、reasoning、调用参数不参与匹配；跨轮重复调用 ID 的工具名解析改为轮内一次性消费，文档正文不再经全局 ID 映射泄漏进抽取输入。
- **窗口不溢出**：✔ provider 包装按产品估算硬校验 `input + tools + max_tokens ≤ window`，输出上限收敛并在截断型 finish 时归因 `context_window`；recall-only 收敛失败时安全降级（256 窗口返回 undefined），16k 窗口 + 25k 输入在发送前被拒。
- **同一数据回包与排序等价**：✔ fork 重放深相等；知识清单/图谱帧深比较（含缓存命中路径的 JSON 往返 detach）；召回排序确定（score desc、同分 index desc，`source_order` 按时间序）。

## 会改变合并判断的真实反例

**未发现**满足“具体触发条件 + 阻断后果”的缺陷。我重点尝试构造而未成立的：

- 同 `operation_id` 并发/跨进程双 fork —— 单写者 + owner lock + 索引内 receipt 查重；
- 分叉副本伪造执行归属 —— 产品路径剥离执行戳，绕过需直接改盘（超出模型能力边界），`execution_thread_id` 仍拦截；
- 摘要在编辑/删除/权限变化后复活 —— `insertMessageAt`/`updateMessage`/`deleteMessagesFrom` 三入口失效 + 出站前复验；
- recall-only 步骤调用未提供工具 —— `TOOL_NOT_OFFERED` 拒绝（测试覆盖）；
- 相似度/边缓存键漂移 —— 键覆盖全部评分输入，display/锁/vec 不入边计算（有专项用例）。

## 非阻断 nits（建议跟进，不改变合并判断）

1. **兼容性（已披露的取舍）**：升级前已接受的 browser 结果无 fingerprint → 快照统一降级 `stale` 且 summary/evidence 清空，重收返回 `COOPERATION_UNVERIFIED_HISTORY`；原始报告仍在归档可读。建议 release note 明示，避免用户误判数据丢失。
2. `reconcileFleetFollowup` 保存 `read_failures` 后 `return true` 提前结束本 tick，其余 parent 延后一拍处理——仅时序延迟，无数据丢失。
3. `KnowledgeSimilarityCache.get` 遇不可缓存输入（>256 篇或旧形状）会清空现有条目，交替负载下热命中失效——性能项。
4. `fleet.followup.choose` 的 `offer_id` 校验要求 UUID；旧持久 followup 的 `control_id` 回退到 `execution_id`，若非 UUID 形状则新增 stop/reread 不可用（旧四动作不受影响，且 `armFleetFollowup` 新数据总是 UUID）。
5. **脱敏 fail-closed 的放大效应**：含 credential 形状/敏感键名的整条消息对召回不可见；M2 整段摘要可能退化为 `[redacted-secret]`（H1 为逐行脱敏，较温和）。不泄漏，但对“配置 API key”类常见对话的召回/摘要质量有影响，建议观察盲评、考虑 M2 逐行化。
6. board 模式下 `paused` worker 的报告不再折算 facts（`collectWorkerHandbackRaw` 新增提前返回，与基线行为不同，方向保守）——请确认有意。
7. 冷分叉渲染峰值 +30.66 MiB [26.58, 42.18]（约 3%，低于 10% 设计上限）、热分叉 −9.96 MiB——已披露、可复现，属可接受代价。
8. **Windows 原生重跑尚未在最新版计绿**（现有证据来自同文件修复的前序版本）——合并前应等待该 CI 完成；属证据流程项，非已证实缺陷。
9. index 文件缺失时 `recoverPreparedThreads` 直接返回，遗留 marker 可能滞留（无害孤儿）。

## 证据边界

- 40 题真实模型基线（34/40 最终正确）是**输入基线**；候选单次配对盲评与真实用户试用未完成——按既定口径不构成本代码实现失败，但也不得引用为候选收益结论。
- 冻结合成语料上的能力（更正召回、H1 输入组装、知识清单等价）与真实使用分开；本复审只对代码与整改本身背书。MEM0 观察到的回查循环/超时属模型行为层，候选的 `source_order` 与工具描述整改针对它，效果待配对盲评核定。

VERDICT: APPROVE_WITH_NITS
