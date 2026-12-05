# #988 存储、派发、召回与压缩的独立复核

2026-12-05，参照旧版 `db93e8bd`，从 PR #989 的 `148a2942` 开始复核。复核者没有实现本文涉及的分叉、派发、召回和压缩代码。测试使用 macOS、Node 22.23.4、隔离目录、宿主自己签发的确认及本机回环 WebSocket。实际外部账户和模型均未参与。ADR-020 的 L1/L2、现有多 worker 与 Board 仍为能力及归属边界。[ADR-020](../../adr/020-capability-model-three-axes.md) · [PR #989](https://github.com/nehcuh/cmspark/pull/989)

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

独立编译并以 Companion 项目目录运行分叉故障、合作计划与竞态、L2 审批、成组派发、归档召回及三例实际下一回合交付，共 91 项全部通过。上述额外负例在这组回归之外。本文结论仅覆盖单机合成输入和所列正常入口。当前仍需在修复后的摘要入口复核旧工具回合、工作回执归属与长更正。

VERDICT: REJECT
