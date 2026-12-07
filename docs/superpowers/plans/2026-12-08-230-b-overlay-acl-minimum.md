# #230 切片 B：浮窗（summoner）最小权限（overlay-acl）

状态：方案待 T3 双审，未实现。基线 `082a9d31cca6aa218aaa473c973627ffa158d017`。
相关：#230（父票，冻结项 overlay-acl）、#245 A3（Swift Capture 不派发 `summoner.mcp.toggle`）。

## 1. 现状（已核对代码）

`companion/src/ws/summoner-acl.ts`：`SUMMONER_ALLOW` 按握手 `surface === "summoner"` 限制方法；不在名单内返回 `{ error_code: "SUMMONER_ACL" }`。当前包含（节选）：`chat.create/steer/regenerate/abort`、`thread.list/select/create/update/delete/fork`、`history.query`、`thread.search/peek`、`composer.lease.*`、`voice.stt.*`、`meeting.*`、`mcp.list`、**`mcp.toggle_server`**、`pack.list`、**`pack.apply`**、`task_loop.arm`、`skill.list`、**`skill.activate`**、**`skill.deactivate`**、`knowledge.list/search/set_active`、`file.upload`、`companion.ui.rect`、`ui.command`、`thread.execution_policy.set`、`PROJECT_METHODS`、`system.ping`。

浮窗 HTTP 面 `companion/src/summoner-web.ts`：
- MCP 段只读；`/api/mcp/toggle` 返回 404（可见开关已藏）。
- `/api/skills/toggle`（约 1004–1015）→ `dispatchAllowed("skill.activate" | "skill.deactivate")`；「资料与工具 → 技能」按钮调用它（约 3112）。

已存在的约束（不得放宽）：
- `thread.execution_policy.set`：浮窗只能降级到 `plan_readonly`，升级必须走面板确认中心（`message-router.ts:3008–3015`）。
- `task_loop.arm`：浮窗需持有该线程的 composer lease，且 `user_gesture:true`（`message-router.ts:3101–3112`）。
- `pack.apply`：router 强制 `allowTrust=false` + overlay-eligible。
- `thread.update` / `thread.delete`：经 `applySummonerPayloadPolicy`（仅回收站、仅名称/标签/文件夹）。
- 浮窗无任何 `security.*` 方法：不能回答确认、不能改信任级。
- `mcp.toggle_server` 启用已停用的 stdio 服务器会走 `requireMcpStdioSpawnConfirm`（`message-router/handlers/mcp.ts:452–480`），即**会弹确认**；但方法本身对浮窗开放。

## 2. 仍承担的用户流程（不得破坏）

1. 托盘浮窗的语音输入、听写、会议创建与纪要。
2. 浮窗新建/选择/转向/中止对话，查看历史与知识。
3. 浮窗上传文件到当前线程。
4. 浮窗查看已连接 MCP 服务器、技能、pack（只读列表）。
5. 浮窗把执行策略**降级**为只读、武装任务循环（需 lease + 用户手势）。

## 3. 缺口

| 编号 | 缺口 | 受影响的人 |
| --- | --- | --- |
| B1 | `mcp.toggle_server` 对浮窗开放：浮窗可启用/停用 MCP 服务器；启用 stdio 会 spawn 进程（虽有确认，但授权面来自不可信 HTML） | 所有浮窗用户；能伪造浮窗请求的人 |
| B2 | `skill.activate` / `skill.deactivate` 对浮窗开放：浮窗可给当前对话挂/摘技能。诚实门是侧栏消息前导 `/技能名`（`skill-engine.ts` `pinSlashSkill`），不是浮窗 activate | 同上；`skill.activate` 只改 `active_skill_ids`，不写 `skill_selection_mode`（`message-router.ts:3467–3478`） |

## 4. 方案

**B1**：从 `SUMMONER_ALLOW` 移除 `mcp.toggle_server`。浮窗保留 `mcp.list`（只读）。可信路径 = 侧栏 MCP 设置（`McpPanel` / `McpServerForm`）。浮窗不新增任何 MCP 变更入口（禁止用浮窗开关掩盖 F-S-10）。

**B2**：从 `SUMMONER_ALLOW` 移除 `skill.activate` 与 `skill.deactivate`；删除 `/api/skills/toggle` 路由；浮窗「技能」段改为只读列表（`skill.list`），按钮换成说明文案「在侧栏输入 /技能名 启用」。可信路径 = 侧栏 `/技能名`。

**B3（拒绝可辨别）**：ACL 拒绝已带 `error_code: "SUMMONER_ACL"`；浮窗 UI 对该码显示「请在侧栏操作」，不显示通用失败。ACL 检查在 dispatch 之前，**拒绝时无任何部分效果**（断线/拒绝/撤销语义不变）。

**保持不变**：`chat.*`、`thread.*`（含 payload policy）、`composer.lease.*`、`voice.stt.*`、`meeting.*`、`history.query`、`knowledge.*`、`file.upload`、`ui.command`、`companion.ui.rect`、`pack.list`、`pack.apply`（仍强制 `allowTrust=false`）、`task_loop.arm`（仍需 lease + 手势）、`thread.execution_policy.set`（仍只能降级）、`mcp.list`、`skill.list`、`system.ping`、`PROJECT_METHODS`。

## 5. 不变量（回归必须钉住）

- 浮窗不能回答确认、不能改信任级、不能改 MCP 启用状态、不能挂技能。
- 浮窗不能升级执行策略；`task_loop.arm` 仍需 lease + `user_gesture`。
- `pack.apply` 仍 `allowTrust=false`；`thread.update/delete` 仍走 payload policy。
- ACL 拒绝零副作用；错误码可辨别。
- 侧栏与托盘（`surface !== "summoner"`）不受影响。

## 6. 待产品决定

- **D3**：浮窗 `chat.create` 仍可发送 `/技能名` 消息，从而经诚实门改 mode（评估结论：属 5a nit，可按不计划实施收掉）。若产品要求「不可信浮窗不得改 mode」，应另开新票，不算 #230 未完成。本方案不动这条。
- **D4**：浮窗「技能」段是否完全隐藏，还是保留只读列表 + 说明。本方案默认保留只读列表（浮窗仍需知道有哪些技能）。

## 7. 验收

- 浮窗（`surface: "summoner"`）调用 `mcp.toggle_server` / `skill.activate` / `skill.deactivate` → `SUMMONER_ACL`，配置与线程状态无变化。
- `/api/skills/toggle` → 404；浮窗技能段只读且有侧栏指引。
- 浮窗其余流程回归：语音、会议、对话创建/转向/中止、历史、知识、上传、执行策略降级、任务循环武装（lease + 手势）。
- 侧栏路径回归：MCP 启用/停用（含 stdio spawn 确认）、`/技能名` 挂技能、升级执行策略。
- 断线 / 拒绝用例：ACL 拒绝后浮窗可继续正常使用，无半应用状态。
