# #988 存储、派发、召回与压缩的独立复核

2026-12-05 至 12-06，参照旧版 `db93e8bd`，从 PR #989 的 `148a2942` 开始复核。复核者没有实现本文涉及的分叉、派发、召回和压缩代码。测试使用 macOS、Node 22.23.4、隔离目录、宿主自己签发的确认及本机回环 WebSocket。实际外部账户和模型均未参与。ADR-020 的 L1/L2、现有多 worker 与 Board 仍为能力及归属边界。[ADR-020](../../adr/020-capability-model-three-axes.md) · [PR #989](https://github.com/nehcuh/cmspark/pull/989)

## 用户选择的对话与任务范围（Outcome）

在原始候选 `148a2942` 复现旧客户端分叉扩大的错误。新建含两个用户回合的对话，原侧栏已看到第二回合的 ID。用现有删除接口删掉第二回合，追加一句新内容。在本机专用端口实际完成生产 HMAC 握手，然后发送旧客户端正常提供的 `thread.fork`，携带失效消息 ID，无 operation_id。实际返回 `thread.forked`，含两个回合，且能看到新内容。附同一位置的新版请求原已失败。修复 `d3fe0177` 后，以同一夹具用新旧请求各重放一次，两者都返回错误，源文件逐字节相同。接着从仍存在的第一回合分叉，旧客户端返回一条；新版重传两次返回同一子线程和一条相同正文。省略 message_id 的旧式 WS 调用在两版都被协议校验拒绝。结果可按相同顺序重建。[协议校验](../../../companion/src/ws/validate.ts) · [分叉生产入口](../../../companion/src/threads/thread-manager.ts) · [新旧客户端的确定性回归](../../../companion/tests/child-publication-988.test.ts)

独立调用正常 `executeCompanionTool`，同一个父线程、同一条目标和同一个有效的单次 L2 批准同时发送两个派发。真实 dispatcher 只接受一次，受控工作队列只收到一次启动。随后回收并永久删除该 worker、从磁盘重开 ThreadManager，重送同一批准仍失败，累计启动保持一次。计划内更改尝试号、新增兄弟任务或在旧批准后修改父任务的反例也复核通过。这里把实际入队替换为可计数的本地回调，运行后端没有调用模型。已存在的真实侧栏三次批准及各自 worker 的轨迹另列。[批准消费](../../../companion/src/tool/companion-dispatch.ts) · [计划竞态](../../../companion/tests/cooperation-races.test.ts) · [侧栏验收](../2026-12-05-worker-and-fork-acceptance-988.md)

## 中断恢复和下一轮交付（Trajectory）

注入附件、历史、索引各自的替换失败。每次均从新 ThreadManager 重开并对比磁盘文件集合，未发布子线程、半份历史或 PNG 均为零，原会话和源消息相同。worker 历史写失败也未提升父角色。分别在索引 rename 前后中断实际子进程，下一所有者回收准备标记，前者只留原线程，后者保留可读取子线程。提交后响应丢失时，重复操作返回原子线程。两个独立进程争同一 profile 的所有者锁后按次序接手，合法兄弟均可读。核验了已有可恢复存储在索引读失败时拒绝写回、归档损坏时拒绝清空覆盖，以及源历史满 1,000 条时写失败仍能打开原图。[发布及回收](../../../companion/src/threads/thread-manager.ts) · [故障断点及跨进程](../../../companion/tests/child-publication-988.test.ts) · [Windows 原生锁冲突专测](../../../companion/tests/io-rename-windows-native.test.ts)

普通聊天工具执行器在活动线程的第 4,600 个字符后找到中文更正。附上另一线程 ID 的相同请求只返回宿主绑定的线程，另一会话特有正文的命中数为零。向当前线程加入超过扫描上限的长回合后，范围标记变为不全。撤销工具白名单后返回拒绝且无摘录；把归档截坏后返回不可读错误，空归档照常返回零命中。另在三条实际 chatCreate 轨迹中，用可控本地 provider 对接生产工具调用：下一个模型请求能看到来源消息 ID、逐字更正与可见来源的顺序；同线程的合成 cookie 返回正文未进入该请求，受保护工具也不暴露全文位置。这些证据说明检索和投递按期望发生，真实模型最后会否答对需另行评估。[运行时召回](../../../companion/tests/thread-recall-runtime-988.test.ts) · [下一轮模型收到的证据](../../../companion/tests/thread-recall-replay-988.test.ts) · [MEM0 盲评](../../evidence/988-memory-baseline.md)

在 `c6f06bf5`、`c1c97f7d` 上另核对响应过大时的下一轮交付。真实聊天循环在合成的 16,384-token 窗口只提供当前仍允许的召回工具，当轮引用与消息 ID 可见，合成模型要求一个未提供的标签页工具时没有执行。下一次正常对话恢复原工具目录，空命中没有触发收窄。压缩、交接、召回及该新回归合计 64 项通过。[上下文受限时的实际回合](../../../companion/tests/recall-continuation-988.test.ts)

## 归档材料进入摘要的边界（Component）

将两次真实工具回合按旧归档形状交给生产 `rebuildMessagesFromHistory`。第一轮读取工作区文档，第二轮收取 worker 回执；工具调用 ID 在不同回合重复。旧档第一行结果有 ID 和结果，没有工具名。生产重建保留 assistant/tool/user/assistant/tool 五行。初次复核的 MEM3 候选在全局按 ID 取最后一次工具名，第一轮文档的合成正文由此出现在抽取输入。正常具名的工作区文档结果仍被完整屏蔽。[历史重建](../../../companion/src/llm/adapter.ts) · [抽取前脱敏](../../../companion/src/llm/context-budget.ts)

用 12 条长背景、一次带简短说明的 `collect_handback`、一条短回执和用户的最后确认，调用同一个 2,500-token 生产摘要入口。初版留下无调用来源的 `tool` 回执，实际只用了 1,437 个估算 token。另一个合成会话在 1,150 字用户发言末尾写下最新更正。首个候选在 2,500 或 5,000 的预算内均未包含更正；同一归档经 MEM2 能返回完整原话。九档预算的转录均未超限。源发言预截取首 800 个字符，摘要阶段的预算重排无法再找回尾句。[摘要材料选择](../../../companion/src/llm/context-budget.ts) · [原摘要门禁](../../superpowers/specs/2026-12-05-optimization-roadmap.md)

另用 `generateThreadHandoff` 捕获正常提交给 `llmExtract` 的参数，以本地常量应答代替模型。只在前轮合成 reasoning 中放一个夹具专用的凭据赋值，打开 reasoning 时该值进入初版候选的完整 H1 输入；关闭时没有。转录估算为 925 token，完整 system + user 输入分别为 7,920 / 1,191。相同配置的 `148a2942` 则为 8,817 / 2,088，定位到旧有的可选 reasoning 切片有独立脱敏实现。在修复 `4c560494` 上原样重跑，开关两臂均未出现该值；相应完整输入为 7,941 / 1,191，均低于同配置旧版。该结果区分实际整份请求和 2,500-token 转录预算。[H1 输入组装](../../../companion/src/llm/context-handoff-generator.ts)

在冻结的 `7c5d6a63` 上重新编译 Companion，复用上述三组输入，从生产 `generateThreadHandoff` 跟踪至真正提交给 `llmExtract` 的 system 与 user 字段。旧档跨轮重复调用 ID 时，工作区文档正文消失，之后的合法 worker 回执和工具名同时保留。会被裁切的 worker 回执现在也与其工具名同批入选。1,150 字背景后的更正与开头目标均进入同一份抽取请求。三组完整请求分别估算为 322 / 1,190 / 2,225 token，同配置的 `148a2942` 为 329 / 2,045 / 2,568。未增加抽取次数。另将三组材料各用九档预算重放，27 次估算均在各自上限内。9 档覆盖 20 至 5,000 token；极窄的预算会舍弃整组材料。可选 reasoning 开关两臂也在此冻结版复验通过。此组检查模型实际收到的文字，最终回答质量按独立盲评核定。[预算与工具回合](../../../companion/src/llm/context-budget.ts) · [差分门禁](../../../companion/scripts/tests/memory-eval-988.test.cjs)

## 旧摘要对来源的复验（MEM6）

另做两组双臂实验。第一组由两次正常 `chatCreate` 生成材料，只有第一次辅助抽取真正看到原句才返回一个不同于原句的唯一摘要标记。两臂均将摘要落盘、重开 ThreadManager、在相同配置下触发第二次压缩，各有一次辅助调用。修复前，无论保留来源还是删除原回合、追加新材料，第二次实际 `PRIOR_HANDOFF_JSON` 均含旧摘要。修复后保留来源的一臂仍携带旧摘要；删除来源的一臂既没有原句，也没有旧摘要。既有无来源证明的旧摘要另行实际重放，同样不入辅助请求。

第二组在辅助调用已收到材料、回执尚未交给主模型时，分别通过产品删除接口移除来源，及使实际会话文件暂时不可读（chmod 000，独立读取返回 EACCES）。两种情况下主模型的第一份请求均没有旧摘要、刚生成的结果或原话，并降为 M1。删除一臂再次打开仍没有旧内容。恢复权限一臂先逐字节核对文件未改变，再重开；H1 再次看到可读原话，重新生成摘要。该组使用独立真实文件、真实历史管理器及实际辅助/主模型请求构造，以本地应答终止调用。在 `f306e7fc` 与包含该修复的 `7c5d6a63` 上两次重放四种状态，结果相同。[来源摘要](../../../companion/src/threads/runtime-context-budget.ts) · [出站前复验](../../../companion/src/llm/adapter.ts)

冻结版共运行 12 套，139 项全部通过。覆盖分叉发布、两个真实进程的所有者接管、合作计划与竞态、L2 审批、团队派发、召回与实际下一回合交付、压缩预算、H1 和来源生命周期。对本次检查的存储、W1、MEM1–3 及 MEM6 正常产品入口，前述阻断反例均已关闭。此次结论限于所列配置及合成负载，Windows 真实执行和模型盲评各有独立验收。[来源生命周期回归](../../../companion/tests/summary-source-retention-988.test.ts) · [模型盲评](../../evidence/988-memory-baseline.md)

VERDICT: APPROVE
