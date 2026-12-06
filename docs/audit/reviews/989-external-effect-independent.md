# PR #989 外部操作回执独立复核

2026-12-06，审阅者从 `39c17d2f8296694c65e588518d8899a1acd47ad2` 的 Git 归档独立编译并复验。基线为 `af69b9a8`。审阅者未参与产品实现。Companion 定向回归 144/144，扩展定向回归 9/9。所有子进程都使用临时资料目录，模型使用本地确定性回复，接收端只监听 loopback 并在独立目录写文件。每收到一次获准的 `create_tab` 就新增一个文件。这样可以把真实产生的操作、接收端回包和 Companion 落盘分别计数。[重启夹具](../../../companion/tests/fixtures/worker-effect-crash-988.ts)

## 重启、核实与下一次派工

| 路径 | 接收端观察 | 父任务观察 |
| --- | --- | --- |
| 普通 worker 写操作，已发成功回包，在首次本地回执前强停进程 | 强停前操作 1 次。重开相同资料目录、投递旧批准和请求盲重派后仍为 1 次 | 旧执行显示待核实，收取失败，Board 事实为零。两次跟踪扫描只生成一条通知 |
| 计划任务在相同位置强停 | 重启后仍为原 worker 和原执行，操作 1 次 | 原尝试占已有预算，面板要求核实该操作。无关计划项仍可以按原权限新派 |
| 两案分别向面板处理入口提交“已核对，允许新开尝试”，按普通配置重新批准派工，在真实派工与工具入口跑完新 worker | 各从 1 次变为 2 次。两个不同的 worker、两个不同的执行 ID，确认顺序均为派工、工具、派工、工具 | 旧执行仍不可收。新执行只写入一条新事实。重复投递新批准不再执行 |
| 接收端写成功但不回任何帧，经过生产的 15 秒等待 | 实际操作 1 次，回包 0 次 | 保持待核实，当前工具循环终止，无成功报告 |
| 工具真实成功、回执和报告均已落盘后强停 | 重启后操作仍为 1 次 | 原执行可以收取，Board 有且仅有一条原事实 |

重开后、第一次父端扫描前，再用当前面板控制 ID 停止跟踪。普通和计划两案随后扫描两次，父端新增通知、推送帧、Board 事实和新派工均为零，旧报告收取失败，独立接收端仍各有一个文件。

人工核实按钮授权按现有策略另开尝试。普通模式继续走派工确认。三旗巡航保持既有批准规则，核实前同样被拦。两个本机进程使用真实 WS 工具接收、生产 L2、线程存储与调度入口。此次独立复核没有操作原生浏览器，已有原生侧栏和停止跟踪的验收见原记录。[审批与独立计划项](../../../companion/tests/cooperation-plan.test.ts) · [原生侧栏验收](../2026-12-05-worker-and-fork-acceptance-988.md)

## 回执、历史和写失败

- 在同一归档中重用 call ID，上一轮的同名成功和本轮其他工具的回执都不能清除待核实状态。同批匹配的真实回执才可解除。普通分叉保留可读内容，副本没有原执行身份。
- 单独保存 `INTERRUPTED` 补洞、让本机执行异常替换补洞、以及只拒绝真实 worker 存档的原子重命名。三案重启后都保留待核实。成功回包已写入工具归档、随后索引更新被拒时，重新打开的索引先保留待核实，恢复扫描读到匹配的原件后才清除。损坏的旧档含对象型 `tool_calls` 或空数组元素时，仅该 worker 的记录显示不可用。
- 临时移走旧档再放回，先看到读取失败，再识别待核实操作。首次工具进入前拒写索引，实际进入次数为零。宽容的历史读和只读工具权限由原回归覆盖。
- 父任务在 Board 写入后停止跟踪，旧事实保留，迟到的评估没有引发新的父消息、派工或释放。回执或人工核对都不能让旧执行完成计划验收。[停止及来源归属](../../../companion/tests/worker-handback-provenance-988.test.ts) · [旧工具补洞](../../../companion/src/llm/tool-batch-heal.ts)

使用实际 MCP SDK 的内存传输，把成功回包、服务端正常返回工具错误、接收端写一个文件后主动断连三种情形依次送入 `McpClient`、生产派发和 adapter 使用的结果转换函数。三案各执行一次，前两案有回执，第三案保留宿主私有的缺回包标记。成功结果只有 `success/data`，两种失败都只有 `success/error`，协议对象没有附加 Symbol。WebSocket 的 15 秒案还走到了真实 adapter 的归档和终态。[MCP 派发](../../../companion/src/mcp/dispatch.ts) · [工具回执归属](../../../companion/tests/worker-effect-receipts-988.test.ts)

## 冷迁移与并发写入

实际构造 32、128 和 512 个旧 worker。初稿逐个改写全索引，仅 512 个小线程就产生 512 次原子替换、累计 200.33 MiB。独立双管理器反例还发现，按旧索引整表提交另一 worker 的回执会抹除刚发布的兄弟及其待核实状态。冻结树上，同样的三档样本各只替换一次索引，实际写量约 0.03、0.11、0.43 MiB。全部已清的样本再次启动，各为零次归档读取和零次索引替换。512 个混合样本中，只重读仍待核实及历史缺失的两项。重新执行相同的两个管理器交错操作，新兄弟及其待核实状态均保留。此双管理器反例按顺序交错两次提交。[批量迁移及写失败](../../../companion/tests/worker-effect-migration-988.test.ts)

## 复验命令

从仓库根目录执行 `source ~/.nvm/nvm.sh && nvm use`，使用 Node 22.23.4。以下命令从 `git archive` 导出的冻结提交独立编译。运行器为每个测试进程分配自己的临时资料目录。额外的跨进程回放在恢复夹具中保留原权限、运行和存储入口，加入一次经新批准的真实派发，直接清点接收端目录及两个执行身份。

在导出树的 `companion/` 下运行

```sh
node_modules/.bin/tsc -p tsconfig.test.json
node scripts/run-tests.mjs .test-dist/tests/{worker-effect-crash-988,worker-effect-migration-988,worker-effect-receipts-988,worker-handback-provenance-988,thread-empty-mutation-488,cooperation-plan,fleet-wait-runtime-714,worker-hard-deny-runtime,plan-readonly-327,tool-batch-heal,fleet-supervision,child-publication-988,mcp-edit-recovery-776,archive-stub-acceptance}.test.js
```

在导出树的 `chrome-extension/` 下运行

```sh
node_modules/.bin/tsc -p tsconfig.test.json
node scripts/run-tests.mjs .test-dist/tests/fleet-inspect-buffer.test.js
```

## Verdict

**APPROVE**，适用于上述提交的 worker 外部回执防重增量。独立回放证明，核实前新增外部操作为零，经核实和现有派工批准后可以执行新尝试，同时维持旧报告的归属约束。原生 Windows 验收、线上模型表现和真实用户试用另行计量。

VERDICT: APPROVE
