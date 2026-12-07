# #230 切片 A：入站 `mcp__*` 的确认策略（F-S-10）

状态：方案待 T3 双审，未实现。基线 `082a9d31cca6aa218aaa473c973627ffa158d017`（本轮复核在 `origin/main` 上重验，下述行号以该基线为准）。
相关：#230（父票，冻结项 F-S-10）、L8 `a04c0385` / `01d60cd6`（确认表面重绑）。
修订：本版按两份独立评审（`msg_c2adb61425f9`、`msg_fb7e97b6af70`）逐条处置——A2 改为准确记载现状、不收紧三旗；A1 的撤销范围限定在当前已认证会话；A3 删除（与第 2 节第 5 条冲突）；D1 记录本切片范围。

## 1. 现状（已核对代码）

`companion/src/mcp/dispatch.ts`：

- `executeMcpTool`（约 301–420）：有效信任级 = 破坏性工具名强制 `manual`，否则取配置；`needsConfirm = manual || (first-use && !cache.isApproved)`。能力闸 `forceMcpConfirm`（关键能力，含数据外带与未知能力）**不受信任级影响**。
- 三旗全开（`companion/src/security-arm.ts` `isFullAutonomyCruise`：`auto_approve_dangerous` + `auto_approve_enterprise_tools` + `allow_all_schemes`）时，`needsConfirm || forceMcpConfirm` 一律不弹确认，只写 `mcp.confirm.waived`（`server` / `tool` / `trust_level` / `session` / `capabilities` / `force_confirm_would_have` / `needs_confirm_would_have` / `reason`，**不含参数正文**）。旁边的注释写明：用户已选择最大残余风险，不再留第二条静默拒绝路径。
- `executeMcpMetaTool`（约 885–908，`mcp_read_resource` / `mcp_get_prompt`）：**已有强制确认门**——`forceMetaConfirm = CRITICAL_MCP_META_TOOLS.has(toolName)`（`companion/src/security.ts:586-588` = `mcp_read_resource` / `mcp_get_prompt`），`needsConfirm = forceMetaConfirm || manual || (first-use && !cache.isApproved)`。三旗同样豁免并写 `mcp.meta.confirm.waived`。**元工具不是「没有能力闸」**：它今天每次都要确认，豁免条件与普通工具的关键能力相同。
- 确认通道：`confirmChannel(ws, signal)`。L8 之后浮窗来源的确认重绑到扩展；通道失败返回 `Security Block: …`，**不执行**。拒绝、取消与 `signal.aborted` 都在 `cache.approve` 之前返回，**不写缓存**。
- 缓存 `companion/src/mcp/confirm-cache.ts`：按 `sessionId` 隔离（不跨会话）；单工具授权 TTL 1 小时、至多 10 次调用；另有 `trustedServers`（会话内整服信任）**无 TTL、无上限**。已有方法与实际调用方：
  - `revoke(key)`：删该会话的 `server/tool` 授权，**并同时删掉该会话对该服务器的整服信任**（`perServer.delete(key.serverName)`）。
  - `clearSession(sessionId)`：清该会话全部授权与整服信任；`server.ts:1264-1269` 的 `clearMcpSession(ws)` 在连接关闭时调用，**会话 id 由 `mcpSessionByWs.get(ws)` 从连接派生**——这正是本方案撤销方法要沿用的口径。
  - `clearServer(serverName)`：**跨所有会话**清除该服务器的授权与整服信任；`mcp/manager.ts:426-429` 的 `revokeAuthorization(name)` 在授权被撤销（配置 / 客户端 / 合同变更）时调用，并同时推进授权 epoch——重连会得到新的授权身份。
  - `pruneStaleSessions(active)`：`ws/lifecycle.ts:1706` 约 5 分钟周期清已不在活跃集的会话。
  - **没有任何面向用户的撤销入口**（无消息方法、无面板 UI）。

信任级设置在可信表面：`chrome-extension/src/sidepanel/components/McpServerForm.tsx`（`trusted` 需额外 `confirmTrusted` 勾选），面板只读展示 `McpPanel.tsx:239`。

浮窗不能回答确认：`companion/src/ws/summoner-acl.ts` 的 `SUMMONER_ALLOW` 不含任何 `security.*`。

## 2. 仍承担的用户流程（不得破坏）

1. 侧栏对话里模型调用已配置 MCP 服务器的工具。
2. 用户在侧栏设置信任级（manual / first-use / trusted）。
3. 需要确认时，确认出现在扩展侧栏 / cockpit；无扩展时失败且不执行。
4. 用户拒绝 → 本次不执行；用户取消 / 断线 → 不执行、不缓存。
5. **三旗全开（最大残余风险）下免确认执行，只留不含正文的日志**——这是已对用户明示的契约，本切片不改。

## 3. 缺口（本切片要修的）

| 编号 | 缺口 | 受影响的人 | 现状替代 |
| --- | --- | --- | --- |
| A1 | 会话内已授予的首次使用授权、以及整服信任，**用户无法从可信表面撤销**；且现有 `revoke()` 会连带清掉该会话对该服务器的整服信任，`clearServer()` 是跨会话的，都不能直接当作用户撤销 | 授权后改变主意、发现提示注入的用户 | 结束会话或改服务器配置才能清空 |
| A2 | 元工具与普通工具的**分类/审计文案**没有把「读资源 / 取 prompt」标成外带类（能力闸本身已存在，见 §1） | 事后核对「哪次无确认调用读了资源」的人 | 只能看 `mcp.meta.confirm.waived` 的 tool 名 |
| A4 | `trusted` 且非关键、且未弹确认的调用**完全无记录** | 同上 | 无 |

已删除的原 A3（「三旗豁免不区分执行/写入与读取/外带」）：这是已对用户明示的契约本身，不是本切片的缺口；处置见 §6 D1。

## 4. 方案

**A1 撤销（必须做）**——新增一个只能从可信表面调用的方法（暂名 `mcp.confirm.revoke`）：

- **会话由当前已认证的 WS 连接派生**。请求里出现 `session` / `session_id` 一律**报错拒绝**，不做静默忽略，更不允许指定别的会话；也**不得**调用跨会话清理（`clearServer(serverName)`、`clearSession`、`pruneStaleSessions` 一律不用）。
- 两种范围：
  - 单工具授权：对该派生会话调用 `cache.revoke({ sessionId, serverName, toolName, identity })`。**按现有更严语义验收**：撤销一个工具时，该会话对该服务器的整服信任同时被清掉，不写成「只撤一个工具」。
  - 整服信任：新增**仅当前会话**的清除（如 `clearServerForSession(sessionId, serverName)`），不复用全局 `clearServer`。
- 保留 `authorizationIdentity` 绑定：撤销 / 重建之后不得复用旧身份（cacheKey 继续带 `identity`）。
- 面板在 MCP 服务器行上给出「撤销本会话授权」；新方法**不得**进入 `SUMMONER_ALLOW`。
- 拒绝 / 断线 / 撤销语义不变：撤销只影响当前会话，不安排任何下一次。

**A2 元工具（准确记载 + 审计标注，不收紧）**

- **不新增第二套能力分类**：元工具继续用 `CRITICAL_MCP_META_TOOLS` + `forceMetaConfirm` 这条既有强制门。
- 只要求非三旗路径与审计文案把「读资源 / 取 prompt」标成外带类，与普通工具同一套分类口径。
- **三旗豁免保持不动**（见 §6 D1）。

**A4 `trusted` 无确认审计（建议做，成本低）**

`trusted` 且非关键、且未弹确认的调用写一条 `mcp.call.trusted_no_confirm`：只含 `server`、`tool`、`trust_level`、`capabilities`、`session`。**不得写入参数、资源 URI 或 prompt 正文**；现有 `mcp.confirm.waived` / `mcp.meta.confirm.waived` 同样不得写。确认卡上给用户看的截断预览可以保留（那是给人看的，不是审计事件）。

## 5. 不变量（回归必须钉住）

- 确认通道失败 = `Security Block`，**零执行**；拒绝 / 取消 / 断线都不写缓存、不安排下一次。
- 浮窗（summoner）不能回答确认、不能改信任级、**不能撤销**。
- 破坏性工具名强制 `manual`；能力闸不受信任级影响；元工具的强制确认门保持。
- 首次使用缓存按会话隔离；单工具授权保留 TTL 1 小时 / 10 次上限；整服信任仍无 TTL（本切片不加）。
- **本切片不改变三旗对用户明示的契约**：不新增静默批准、不扩大授权范围、不引入新的会话级外带授权。
- 撤销只影响当前已认证会话；跨会话状态一律不动。
- 不新增 overlay MCP 管理（禁止用浮窗开关掩盖 F-S-10）。

## 6. 决定

- **D1（本切片范围：保持现状，即原选项 i）**：三旗继续豁免元工具与关键能力确认，只留不含正文的 waived 日志。理由：这是已对用户明示的最大残余风险承诺，改它超出这次修复。
  - 原选项 ii（只豁免执行/写入、读取/外带仍确认）：**本切片不做**——会让已明示接受最大残余风险的用户重新看到读确认，并直接改掉 §2 第 5 条。
  - 原选项 iii（会话级可撤销的外带授权）：**本切片不做**——那是一种新的会话级外带授权，要另写 TTL、撤销与断线，超出这条冻结项。
  - 若将来真要让读操作在三旗下仍确认：必须先改用户可见的三旗句子与 `dispatch.ts` 那段注释，再单独立项。
  - 现状矩阵（供产品判断，不改）：`manual` 每次确认；`first-use` 会话内首次确认（TTL 1 小时 / 10 次）；`trusted` 非关键不确认、关键能力仍确认；元工具（读资源 / 取 prompt）无论信任级都强制确认；三旗齐 → 以上全部豁免，只留不含正文的 waived 日志。
- **D2**：整服信任是否加 TTL——本方案默认**不加**，只补撤销。

## 7. 验收

- 虚构 MCP 服务器（回环 stdio）四组：manual 工具、first-use 首次与缓存命中、trusted 非关键、关键能力；每组在三旗关 / 开下各跑一次。
  - 三旗齐：读资源与关键写都**不弹卡**，各留一条不含参数与 URI 的 waived。
  - 三旗缺任一：两者都弹卡；拒绝、断线、通道失败都是零执行、零缓存。
- 撤销用例：
  - 会话由当前连接派生；请求带 `session` / `session_id` → 报错且**无任何清理**。
  - 单工具撤销 → 该会话对该工具的授权与对该服务器的整服信任同时消失（按更严语义断言）。
  - 整服撤销 → 只影响当前会话；用两个会话夹具证明另一会话的授权与整服信任仍在。
  - 撤销后重建授权身份 → 不复用旧 `identity`。
  - 浮窗调用撤销 → 被拒（不在 `SUMMONER_ALLOW`）。
- 审计用例：`mcp.call.trusted_no_confirm` 与既有 waived 事件都不含参数、资源 URI、prompt 正文。
- 无扩展环境：确认失败 → `Security Block`、零执行。
- 回归：现有 `companion/tests/` 中 MCP 确认相关用例全绿。
