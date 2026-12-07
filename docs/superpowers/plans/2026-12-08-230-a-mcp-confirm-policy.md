# #230 切片 A：入站 `mcp__*` 的确认策略（F-S-10）

状态：方案待 T3 双审，未实现。基线 `082a9d31cca6aa218aaa473c973627ffa158d017`。
相关：#230（父票，冻结项 F-S-10）、#908/#909（不相关，仅桌面视觉）、L8 `a04c0385` / `01d60cd6`（确认表面重绑）。

## 1. 现状（已核对代码）

`companion/src/mcp/dispatch.ts`：

- `executeMcpTool`（约 301–420）：有效信任级 = 破坏性工具名强制 `manual`，否则取配置；`needsConfirm = manual || (first-use && !cache.isApproved)`。能力闸 `forceMcpConfirm`（关键能力，含数据外带与未知能力）**不受信任级影响**。
- 三旗全开（`companion/src/security-arm.ts` `isFullAutonomyCruise`：`auto_approve_dangerous` + `auto_approve_enterprise_tools` + `allow_all_schemes`）时，`needsConfirm || forceMcpConfirm` 一律不弹确认，只写 `mcp.confirm.waived`（含 `force_confirm_would_have`、`needs_confirm_would_have`、`trust_level`、`capabilities`）。
- `executeMcpMetaTool`（约 890–915，`mcp_read_resource` / `mcp_get_prompt`）：`needsConfirm = forceMetaConfirm || manual || first-use 未缓存`；三旗同样豁免，写 `mcp.meta.confirm.waived`。**元工具没有自己的能力闸**。
- 确认通道：`confirmChannel(ws, signal)`。L8 之后浮窗来源的确认重绑到扩展；通道失败返回 `Security Block: …`，**不执行**。
- 缓存 `companion/src/mcp/confirm-cache.ts`：按 `sessionId` 隔离（不跨会话）；单工具授权 TTL 1 小时、至多 10 次调用；另有 `trustedServers`（会话内整服信任）**无 TTL、无上限**。已有 `revoke(key)` / `clearSession` / `clearServer` / `pruneStaleSessions`。

撤销与断线的现有落点：`server.ts:1266` 会话结束 `clearSession`；`mcp/manager.ts:429` 服务器变更 `clearServer`；`ws/lifecycle.ts:1706` 清理陈旧会话。**没有任何面向用户的撤销入口**（无消息方法、无面板 UI）。

信任级设置在可信表面：`chrome-extension/src/sidepanel/components/McpServerForm.tsx`（`trusted` 需额外 `confirmTrusted` 勾选），面板只读展示 `McpPanel.tsx:239`。

浮窗不能回答确认：`companion/src/ws/summoner-acl.ts` 的 `SUMMONER_ALLOW` 不含任何 `security.*`。

## 2. 仍承担的用户流程（不得破坏）

1. 侧栏对话里模型调用已配置 MCP 服务器的工具。
2. 用户在侧栏设置信任级（manual / first-use / trusted）。
3. 需要确认时，确认出现在扩展侧栏 / cockpit；无扩展时失败且不执行。
4. 用户拒绝 → 本次不执行；用户取消 / 断线 → 不执行、不缓存。
5. 三旗全开（最大残余风险）下的免确认执行，日志可查。

## 3. 缺口（本切片要修的实质缺陷）

| 编号 | 缺口 | 受影响的人 | 现状替代 |
| --- | --- | --- | --- |
| A1 | 会话内已授予的首次使用授权、以及整服信任，**用户无法从可信表面撤销** | 授权后改变主意、发现提示注入的用户 | 结束会话或改服务器配置才能清空 |
| A2 | 元工具（读资源 / 取 prompt）在三旗下被豁免，且**没有能力闸** | 开了三旗的用户：资源内容可被读出外带，只有日志 | 关闭三旗；或把服务器设为 manual |
| A3 | 三旗豁免不区分「执行/写入」与「读取/外带」能力 | 同上 | 同上 |
| A4 | `trusted` + 非关键调用完全无记录 | 事后要核对「哪个服务器在无确认下读了什么」的人 | 无 |

## 4. 方案选项

**A1 撤销**（必须做，无产品分歧）
新增一个只能从可信表面调用的方法（如 `mcp.confirm.revoke`，参数 `server`、可选 `tool`、`session`），在 `assertSummonerAllowed` 之外由 `surface !== "summoner"` 强制；调用 `cache.revoke(key)` 或 `cache.clearServer(server)`；面板在 MCP 服务器行上给出「撤销本会话授权」。拒绝/断线语义不变。整服信任仍无 TTL/上限（保持原语义），但从此可撤销。

**A2 元工具能力闸**（必须做）
元工具复用与工具相同的能力闸：资源读取 / prompt 读取按「数据外带」关键能力处理，`forceMetaConfirm` 不再是唯一来源；因此 `manual` / `first-use` 之外，关键能力的元工具在三旗下也弹确认。**这是对三旗语义的收紧**，需产品确认（见 §6 D1）。

**A3 三旗豁免范围**（产品决定，见 D1）
选项 i：保持现状（豁免一切）。选项 ii：豁免只覆盖执行/写入类能力，读取/外带类关键能力仍弹确认。选项 iii：保持豁免，但在三旗开启时对每个服务器第一次外带类调用弹一次「本会话允许外带」的可撤销授权。默认建议 ii（最小惊讶、可解释），代价是开三旗的用户会重新看到读取类确认。

**A4 trusted 无确认审计**（建议做，成本低）
`trusted` 且非关键、且未弹确认的调用写一条 `mcp.call.trusted_no_confirm`（server、tool、trust_level、capabilities、session），不含参数正文。与既有 `mcp.confirm.waived` 同级。

## 5. 不变量（回归必须钉住）

- 确认通道失败 = `Security Block`，**零执行**。
- 拒绝 / 取消 / 断线都不写缓存、不安排下一次。
- 浮窗（summoner）不能回答确认、不能改信任级、不能撤销。
- 破坏性工具名强制 `manual`；能力闸不受信任级影响。
- 首次使用缓存按会话隔离；单工具授权保留 TTL 1 小时 / 10 次上限。
- 不新增 overlay MCP 管理（禁止用浮窗开关掩盖 F-S-10）。

## 6. 待产品决定

- **D1**：三旗是否继续豁免读取/外带类关键能力与元工具？选 i / ii / iii。影响：开三旗的用户是否重新看到读取确认。
- **D2**：整服信任（无 TTL/上限）是否加 TTL？本方案默认**不加**，只补撤销。

## 7. 验收

- 虚构 MCP 服务器（回环 stdio）四组用例：manual 工具、first-use 首次与缓存命中、trusted 非关键、关键能力；每组在三旗关 / 开下各跑一次，记录是否弹确认与日志事件。
- 撤销用例：first-use 授权后撤销 → 下一次调用重新弹确认；整服信任后撤销 → 重新弹确认。
- 拒绝 / 取消 / 断线用例：零执行、零缓存写入。
- 无扩展环境：确认失败 → `Security Block`、零执行。
- 回归：现有 `companion/tests/` 中 MCP 确认相关用例全绿。
