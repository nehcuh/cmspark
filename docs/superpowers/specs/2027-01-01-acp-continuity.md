# 编程助手的逐轮交接与接续

GitHub: [#1103](https://github.com/nehcuh/cmspark/issues/1103)

## 对照与取舍

核对 Rust 版 `42e5a4f` 的 `desktop/src/protocol/acp.rs`、`acp/permission.rs`、`store/acp_drafts`、`chrome-extension/src/sidepanel/components/CodingAgentPanel.tsx` 与安装版复盘。最值得移植的是逐轮归属、权限按工具编号关联、区分任务和外部进程，以及等待时能写下一条。保留这里的 ADR-025 执行边界。逐次启动需要批准，没有记住权限或后台自动发出的问题。保留 ADR-020 的 Composition 定位及 ADR-030 的单一实现。

| 原来的可观察问题 | 验收方式 |
|---|---|
| 按发送清空输入，重复、报错或断线后丢稿 | 跟踪接收方、草稿版本和请求标识。用户已改内容时，迟到的回执只能改变原提交。未确认送达不重发。 |
| 追问拼入至多 12,000 字旧结果后再截至 8,000 字 | 优先完整保留新问题。另开时旧结果只占剩余配额，明确标记来源与截断。超长新问题直接退回。 |
| 进程已回收却将另开拼接称为多轮 | 用户选择接续还是另开。前者协商 `loadSession`，重新检查实际连接、工作目录、会话与审批。旧消息回放不作为新答复，不隐式另开。 |
| 只看 RPC 是否返回，失败与结束混淆 | 区分受理、正常结束、截断、拒绝、取消、协议错误与实际进程释放。无效或不完整的结果不能交付可应用补丁。 |
| 权限选项固定，重复进度与私有思考混入时间线 | 只核对当前回合、当前工具、当前目录的单次请求。拒绝不明确、已撤销或过时的输入。不把思考正文和回放写入进度、报告或模型上下文。 |

## 范围和复查

- 复用 `AcpManager`、`transitionToClosed`、`protocol-session` 与 `acp.session.prompt`，不增加常驻子进程。并发限制仍按现有执行占位核对。原会话接续只对当前 Companion 内可核对的最后成功轮次开放。历史索引继续仅保留元数据，不保存外部会话句柄、目标、认证材料或正文。重启后需新开。
- 侧栏与完整工作区使用相同面板和回执规则。草稿与送达状态保存在面板范围，不提交到普通对话或供应商。确认台的授权与会话所有权不随草稿转移。原生单次会话保持桌面连接独占。
- 依据 [ACP v1 会话](https://agentclientprotocol.com/protocol/v1/session-setup)、[轮次](https://agentclientprotocol.com/protocol/v1/prompt-turn) 和 [工具授权](https://agentclientprotocol.com/protocol/v1/tool-calls)。用本机独立进程对端、故障注入、真实浏览器与既有 CLI、原生和会话隔离测试核对。不以受控对端代替商业助手的账号实测。

## 接续证据

复测使用本机 Kimi Code 2.12.0 与 OpenCode 2.5.1 的实际 ACP 客户端进程。它们读取测试专用的 [Kimi 配置](https://www.kimi.com/code/docs/en/kimi-code-cli/configuration/config-files)和 [OpenCode 本机服务配置](https://opencode.ai/docs/providers/)。隔离的 HOME、空白项目、回环网络、无商业模型，问题和答案用每次新生成的随机标识。测试不打开个人配置。

```sh
cd companion
./node_modules/.bin/tsc -p tsconfig.test.json
node scripts/test-acp-local-clients.mjs
```

Kimi 在旧的直接终止路径能恢复上一个问题，却缺失上一个回答。协商可加载会话的进程正常返回后先关闭 stdin，允许在已有退出时限内保存最后一项。原有强制终止和实际 close 约束保留。每次 `session/load` 必须核对回放中最新一问一答的指纹。若程序、运行环境、目录、对端、自述能力或历史对不上，追问不发出。不会退回普通 CLI。无认证时提示用户核对助手本身的登录。

在同一台 Mac 连续三次运行，两个程序均在第二次独立启动后的本机模型请求中包含第一问、第一答和第二问。仅第二答作为新结果交付。Kimi 每组发起两次本机模型请求，OpenCode 每组三次。此处只验证协议与历史保存，未检验云端模型质量。

## 面板、回执和确认

- 草稿按对话与原会话分开，未指向会话的新任务保留独立位置。页面内最多 64 份，单份正文上限 8,000 字。接收方、已提交原文、输入修订和选择修订保留在页面内存。服务回执必须匹配请求、所属对话、助手、追问方式和父会话。转发成功只进入等待状态，正式受理后才清空未改动的输入。取消、拒绝、失败或断线时可找回原稿。等待 120 秒后状态未知，核对后由用户决定是否重试。
- 索引保持最小化。`acp.session.inspect` 只允许从当前服务按所有者读取实时投影，不返回终端命令，不从过期历史构造会话。完整预览和正文不会传给历史索引。快捷确认栏无法展示原文时只允许拒绝或进入确认台。
- 读取授权绑定实际文件和回合。应用前复核批准的补丁、解析后的待写入内容、项目与所有者。文件列表不截断，空选择不能代表全部，预览超过 256 KiB 时提示拆分。模型发起的工具与手动入口共用预览。新文件必须仍然不存在。修改和删除要比对原文件、行数、路径、类型和变更指纹。批量操作先核对整组，再在每次写入前重查。外部写入与本机 IO 错误仍可能导致部分文件已写入，失败时返回已应用清单，不能假设整组可回滚。
- 目录选择回执只补充用户本次选择的目录。等待期间若草稿、助手、会话、附件、模式或勾选发生变化，保留草稿并等待下一次点击。对已有提案的启动也绑定本次操作与会话目录。验证命令在项目根目录执行。

```sh
nvm use
node scripts/version-lockstep.mjs --check
npm --prefix chrome-extension test
uv run --no-project --with playwright python chrome-extension/scripts/test-acp-continuity-ui.py
CMSPARK_TEST_BROWSER_CHANNEL=chrome uv run --no-project --with playwright python chrome-extension/scripts/test-coding-manual-entry-ui.py
uv run --no-project --with playwright python chrome-extension/scripts/test-workspace-ui.py
```
