# #988 worker 收取、重启与停止的独立对抗复核

审阅对象为 `13ce3e68` 上的 W2–W6。审阅者未实现 worker、Board 或批准链。按 ADR-020 检查已有 L2 派发确认、单次执行归属、Board 收取及父对话。受控案例只使用本地临时目录和合成资料。[治理边界](../../adr/020-capability-model-three-axes.md) · [路线图](../../superpowers/specs/2026-12-05-optimization-roadmap.md)

## Outcome

独立编译后运行五组生产路径回归，共 52/52。保留一次应用已经提交的事实，排除错误执行、错误父任务、分叉复制的报告及取消后的迟到总结。单独在“Board 已提交、评估已读过结果、父摘要尚未发送”的窗口停止父任务，重开 `ThreadManager` 并再次调用生产调度器。观察到收取 1 次、停止后父消息帧 0、保留旧事实 1 条、释放 worker 0、恢复后待收 0。该观察区分了停止时已经生效的操作与可能在停止后继续发生的操作。[Board 收取](../../../companion/src/board/service.ts) · [父任务跟踪](../../../companion/src/orchestrator/fleet-continuity.ts) · [停止入口](../../../companion/src/threads/stop-thread-work.ts)

## Trajectory

| 反例与实际入口 | 观察 |
| --- | --- |
| A 有输出，B 已结束但无输出，再让 C 提交；对同一 child 重收 C | B 没有把 A 的报告当成本次来源，C 的原消息和指纹一致，只写一条事实。替换原消息正文后不能再据此收取 |
| 从真实归档分叉，给副本设置与 A 相同的执行号，再主动收取和跟踪 | 副本里的旧 assistant 保留原执行所属线程，副本无法把它投给自己，父 Board 没有新事实 |
| 去掉文件、将文件变目录、截断 JSON、写入合法空归档 | 读取结果能区分缺失、不可读、损坏和有效空。重开多个管理器，按相同执行的退避预算只尝试 3 次，恢复文件后手动收取能继续，父摘要只发送一次 |
| 收取已入父锁队列，此时停止并重启 | 没有新增事实、没有发送摘要、没有保存待收 |
| 已 commit Board，在 `assess` 内检查已有事实，调用 `stopThreadWork`，再给出带释放请求的迟到评估，最后重新打开并调用 `reconcileFleetFollowup` | 停止前事实保留。没有迟到摘要、二次派发或释放。使用原有的批准和停止入口 |

前四行由仓内回归覆盖。复核额外检查了最后一行的断点，并分别重放真实生产的普通收取与自动收取。[回执、重启与中断用例](../../../companion/tests/worker-handback-provenance-988.test.ts) · [父端选择和迟到结果](../../../companion/tests/fleet-chat-path.test.ts)

## Component

在独立编译产物上做了三项反证，分别移除执行所属线程检查、移除执行号检查、将缺少已验证回执视为可退出待收。每个变体都使对应现有回归失败，撤销各变异后原实现通过。产品树没有因反证而改变。这里验证 worker 来源和是否确有持久回执，只凭相同正文、同名或最近一条 assistant 都不足以放行。[来源筛选](../../../companion/src/orchestrator/worker-report.ts) · [生产调度](../../../companion/src/orchestrator/fleet-continuity.ts)

回放在 `companion/` 创建独立编译目录，先用 `tsc -p tsconfig.test.json --outDir <临时目录>/compiled` 构建，再用 `node --test` 运行编译树的 `worker-handback-provenance-988`、`child-publication-988`、`cooperation-races`、`fleet-chat-path`、`worker-lifecycle-939` 五个测试文件。用 tsx 直接加载混合 CJS mock 的这组测试有三项失败，仓库的编译后入口 52/52。复核以生产兼容的编译入口计数。

W7 的观测支持停派与停追收之后的只读降级、原件兼容和再升级。W8 的记录来自真实 Mac Chrome 侧栏和真实标签操作，使用合成页面、受控模型、进程强停和受控等待时钟。不能据此推导运行旧守护进程持续派发的安全性、Windows 原生 UI 的实测结果或线上模型的一般完成率。未发现与这些已声明交付范围矛盾的 worker 阻断项。[W7/W8/G1 证据](../2026-12-05-worker-and-fork-acceptance-988.md)

VERDICT: APPROVE
