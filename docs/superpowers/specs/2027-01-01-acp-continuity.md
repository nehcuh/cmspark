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
