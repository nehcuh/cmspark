# #230 切片 B：浮窗（summoner）最小权限（overlay-acl）

状态：方案待 T3 双审，未实现。基线 `082a9d31cca6aa218aaa473c973627ffa158d017`（本轮复核在 `origin/main` 上重验）。
相关：#230（父票，冻结项 overlay-acl）、#245 A3（Swift Capture 不派发 `summoner.mcp.toggle`）、#230 评论 [7488333584](https://github.com/nehcuh/cmspark/issues/230#issuecomment-7488333584)（浮窗与侧栏的 `/技能名` 使用同一显式选择规则）。
修订：本版按两份独立评审（`msg_c2adb61425f9`、`msg_fb7e97b6af70`）逐条处置——把「管理动作」与「用户显式输入 `/技能名`」分开，§5 不变量与 D3 不再互相矛盾；浮窗列表保留只读并给侧栏入口。

## 1. 现状（已核对代码）

`companion/src/ws/summoner-acl.ts`：`SUMMONER_ALLOW` 按握手 `surface === "summoner"` 限制方法；不在名单内返回 `{ error_code: "SUMMONER_ACL" }`（发生在业务效果之前）。当前包含（节选）：`chat.create/steer/regenerate/abort`、`thread.list/select/create/update/delete/fork`、`history.query`、`thread.search/peek`、`composer.lease.*`、`voice.stt.*`、`meeting.*`、`mcp.list`、**`mcp.toggle_server`**、`pack.list`、**`pack.apply`**、`task_loop.arm`、`skill.list`、**`skill.activate`**、**`skill.deactivate`**、`knowledge.list/search/set_active`、`file.upload`、`companion.ui.rect`、`ui.command`、`thread.execution_policy.set`、`PROJECT_METHODS`、`system.ping`。

浮窗 HTTP 面 `companion/src/summoner-web.ts`：
- MCP 段只读；`/api/mcp/toggle` 返回 404（可见开关已藏）。
- `/api/skills/toggle`（约 1004–1018）→ `dispatchAllowed("skill.activate" | "skill.deactivate")`；「资料与工具 → 技能」按钮调用它（约 3112）。

已存在的约束（不得放宽）：
- `thread.execution_policy.set`：浮窗只能降级到 `plan_readonly`，升级必须走面板确认中心（`message-router.ts:3008–3015`）。
- `task_loop.arm`：浮窗需持有该线程的 composer lease，且 `user_gesture:true`（`message-router.ts:3101–3112`）。
- `pack.apply`：router 强制 `allowTrust=false` + overlay-eligible。
- `thread.update` / `thread.delete`：经 `applySummonerPayloadPolicy`（仅回收站、仅名称/标签/文件夹）。
- 浮窗无任何 `security.*` 方法：不能回答确认、不能改信任级、不能撤销。
- `mcp.toggle_server` 启用已停用的 stdio 服务器会走 `requireMcpStdioSpawnConfirm`（`message-router/handlers/mcp.ts:452–480`），即**会弹确认**；但方法本身对浮窗开放。
- 用户显式输入 `/技能名` 走诚实门 `pinSlashSkill`（`skill-engine.ts`），**会写 `skill_selection_mode`**；`skill.activate` 本身只改 `active_skill_ids`，不写这个字段（`message-router.ts:3467–3478`）。

## 2. 仍承担的用户流程（不得破坏）

1. 托盘浮窗的语音输入、听写、会议创建与纪要。
2. 浮窗新建/选择/转向/中止对话，查看历史与知识。
3. 浮窗上传文件到当前线程。
4. 浮窗**只读查看**已连接 MCP 服务器、技能、pack。
5. 浮窗把执行策略**降级**为只读、武装任务循环（需 lease + 用户手势）。
6. 浮窗里用户显式输入 `/技能名` 选择技能——与侧栏同一扇诚实门，原票已明确的选择行为。

## 3. 缺口

| 编号 | 缺口 | 受影响的人 |
| --- | --- | --- |
| B1 | `mcp.toggle_server` 对浮窗开放：浮窗可启用/停用 MCP 服务器；启用 stdio 会 spawn 进程（虽有确认，但授权面来自不可信 HTML） | 所有浮窗用户；能伪造浮窗请求的人 |
| B2 | `skill.activate` / `skill.deactivate` 对浮窗开放：浮窗可**以管理动作**给当前对话挂/摘技能。诚实门是用户显式输入 `/技能名`，不是浮窗的 activate | 同上 |

## 4. 方案

**B1**：从 `SUMMONER_ALLOW` 移除 `mcp.toggle_server`。浮窗保留 `mcp.list`（只读）。可信路径 = 侧栏 MCP 设置（`McpPanel` / `McpServerForm`），stdio spawn 确认留在可信侧栏，不移交给浮窗。浮窗不新增任何 MCP 变更入口（禁止用浮窗开关掩盖 F-S-10）。

**B2**：从 `SUMMONER_ALLOW` 移除 `skill.activate` 与 `skill.deactivate`；删除 `/api/skills/toggle` 路由；浮窗「技能」段改为**只读列表**（`skill.list`）并给出侧栏入口说明（「在侧栏输入 /技能名 启用」）。可信路径 = 侧栏 `/技能名`。

**B3（管理动作 vs 用户显式输入）**：本切片只移除**管理动作**（`skill.activate` / `skill.deactivate` 与隐藏的管理按钮 / HTTP 路由），**保留**用户显式输入 `/技能名` 的现有选择行为——浮窗与侧栏同一扇诚实门，`#230` 评论 7488333584 已明确这条规则。`/技能名` 只改当前对话的技能模式，不授予 MCP 信任，不碰三旗。

**B4（拒绝可辨别）**：ACL 拒绝已带 `error_code: "SUMMONER_ACL"`；浮窗 UI 对该码显示「请在侧栏操作」，不显示通用失败。ACL 检查在 dispatch 之前，**拒绝时无任何部分效果**（断线 / 拒绝 / 撤销语义不变）。

**保持不变**：`chat.*`、`thread.*`（含 payload policy）、`composer.lease.*`、`voice.stt.*`、`meeting.*`、`history.query`、`knowledge.*`、`file.upload`、`ui.command`、`companion.ui.rect`、`pack.list`、`pack.apply`（仍强制 `allowTrust=false`）、`task_loop.arm`（仍需 lease + 手势）、`thread.execution_policy.set`（仍只能降级）、`mcp.list`、`skill.list`、`system.ping`、`PROJECT_METHODS`。

## 5. 不变量（回归必须钉住）

- 浮窗**不得通过 `skill.activate` / `skill.deactivate` 或隐藏的管理按钮挂/摘技能**（管理动作）；**用户显式输入 `/技能名` 的选择仍按现有规则允许**（与侧栏同一规则）。
- 浮窗不能回答确认、不能改信任级、不能撤销、不能改 MCP 启用状态。
- 浮窗不能升级执行策略；`task_loop.arm` 仍需 lease + `user_gesture`。
- `pack.apply` 仍 `allowTrust=false`；`thread.update/delete` 仍走 payload policy。
- ACL 拒绝零副作用；错误码可辨别。
- 侧栏与托盘（`surface !== "summoner"`）不受影响。
- 即使将来单独立项收紧三旗，确认仍回到扩展；**不得因此把 MCP 开关加回浮窗**。

## 6. 决定

- **D3（保留，本切片不动）**：浮窗 `chat.create` 仍可发送 `/技能名` 经诚实门改 mode——这是原票已明确的选择行为，与「移除管理动作」不冲突（§4 B3、§5）。若产品要求「不可信浮窗不得改 mode」，须另开新票，并先改 #230 已公开的选择规则。
- **D4**：浮窗「技能」段保留**只读列表 + 侧栏入口说明**（浮窗仍需知道有哪些技能），不做完全隐藏。

## 7. 验收

- 浮窗（`surface: "summoner"`）调用 `mcp.toggle_server` / `skill.activate` / `skill.deactivate` → `SUMMONER_ACL`，配置与线程状态**无变化**（零效果）。
- `/api/skills/toggle` → 404；浮窗技能段只读且有侧栏指引。
- **合法 slash 选择不被误伤**：浮窗 `chat.create` 发送 `/技能名` 仍按现有规则改 mode 并挂上该技能。
- 浮窗其余流程回归：语音、会议、对话创建/转向/中止、历史、知识、上传、执行策略降级、任务循环武装（lease + 手势）。
- 侧栏路径回归：MCP 启用/停用（含 stdio spawn 确认）、`/技能名` 挂技能、升级执行策略。
- 断线 / 拒绝用例：ACL 拒绝后浮窗可继续正常使用，无半应用状态。
