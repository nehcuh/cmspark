# 截图录待办：手动入口当场确认 + 活动图像输出上限默认 8000

GitHub: #1078

状态：已实现于 `fix/screenshot-todo-manual-entry-and-default-cap`（与本文件同 PR）。

## 1. 问题与边界

截图录待办的手动入口（Mini「截图 → 抽取待办」经票据落到工作台 `待办 → 截图录待办`）在 #911 已能选窗、粘贴或导入 PNG，但：

1. 首次使用、或处理目标变化后，必须先到「活动记录 → 设置应用与隐私」勾选授权；手动入口自己无法完成这一次确认，用户被绕回设置页。
2. 未单独设置「图像输出上限（Token）」时，截图抽取沿用图像识别的默认预算：复用路径取 `vision.max_tokens`（默认 1024），专用路径取 4000。长截图的待办清单容易被判截断；旧装机上泛用的 1024 也会压住待办抽取。

本设计只改这两处。它**不**打开后台采集、不授权后续自动上传、不改逐帧聊天授权、不改标题核验 / Mini 询问图片 / 截图翻译的预算，也不改 live `config.json`。

## 2. 处理目标与一次性确认

### 2.1 接收方身份

`activityModelTarget()` 增加 `receiver`（严格接收方指纹）：

- OCR 模式：`modelRecipient('ocr', getConfig().llm)`（与 `recognitionTarget` 相同）。
- 图像 / 本机 Qwen 模式：沿用现有目标 id（端点 + 模型 + 协议 + 网关认证的哈希）。

`recognitionTarget()` 改为返回 `activityModelTarget().receiver`，行为不变。线协议 `runtime` 新增：

| 字段 | 含义 |
| --- | --- |
| `model_receiver` | 当前接收方的人类可读标签（`model_target` 同义）；目标不可用时省略，不把原因当作接收方 |
| `model_receiver_id` | 严格接收方指纹（64 位十六进制），目标不可用时仍提供，便于 UI 说明将核对哪个目标 |
| `model_unavailable` | 目标不可用的具体原因（如未开启视觉分析、未填端点）；可用时省略 |
| `image_output_tokens_default` | 截图待办的活动图像输出上限默认值（十进制 8000） |

### 2.2 一次性确认协议

`activity.import` 与 `activity.analyze` 接受可选 `once: true`：

- `once` 必须是布尔字面量 `true`；必须同时带 `expected_model_target`，且该值必须是 64 位十六进制严格指纹（不接受 `ocr` 这类模式名）。
- 服务端要求 `expected_model_target === activityModelTarget(config).receiver`，且目标可用；否则 `MODEL_TARGET_CHANGED` / `MODEL_UNAVAILABLE`。
- `activity.analyze` 的 `once` 只接受 `origin === 'manual_import'` 的来源；其他来源返回 `INVALID_REQUEST`。
- 一次性授权只存在于该次作业的闭包里，**不写 `image_ai_enabled` / `ocr_ai_enabled` / `image_ai_consent` / `enabled`**。作业每次检查都会重新读取当前配置：接收方指纹变化、模式变化、目标不可用或作业被撤销时立即 `CANCELLED`，不发送、不写候选。
- 已持久授权（`canExtract()` 为真）时，请求行为与以前完全一致；UI 不展示确认面板。

### 2.3 入口交互（`ScreenshotTodoEntry`）

- 未授权且当前 Companion 提供 `model_receiver_id`：
  1. 点「识别待办」→ 面板展示「接收方：`runtime.model_target`」与「仅本次发送，不会授权后续上传」；不发送。
  2. 点「确认并识别待办」→ 以 `once: true` + `expected_model_target: model_receiver_id` 提交。
  3. 「取消」→ 清掉确认态，提示「已取消，截图未发送。」；预览保留，可重选或丢弃。
  4. 确认面板打开后接收方变化（`model_receiver_id` 改变）→ 清掉确认态，提示「处理目标已变化，本次未发送…」；再次点击重新展示新接收方。
- 未授权且 Companion 不返回 `model_receiver_id`（旧版）→ 明确提示更新 Companion 或前往活动记录授权，不假装已发送。
- `runtime.model_unavailable` 存在时（例如未开启「看图与截图」、未填端点）→ 预览与确认处显示「当前处理目标不可用：<原因>」与核对/保存处理目标的指引，不展示接收方，也不提供「确认并识别待办」；点击「识别待办」只给出同一原因，不发送。
- 已授权时保持原行为（直接提交，`expected_model_target` 仍为模式级 `model_target_id`，兼容旧 Companion）。

### 2.3.1 来源列表重试（`RecentActivitySources`）

失败或已保存的 `manual_import` 来源在「活动记录 → 最近的采集来源」保留入口，关闭并重新打开工作台后仍可从原行重试，无需重选文件或重新粘贴：

1. 点行内「重试识别」（`failed`）或「抽取待办」（`saved`）→ 在同一面板显示「接收方：`runtime.model_target`」与「仅本次重试，不会授权后续上传」；**0 个模型请求**。
2. 点「确认并重试」→ `activity.analyze` 带 `once: true` + `expected_model_target: model_receiver_id`；沿用该来源已保存的截图（同一 source id 与 sha256），只新增该来源的待确认候选，不新增来源。
3. 「取消」→ 清掉确认态，提示「已取消，本次未发送。」；来源仍为失败/已保存，持久配置不变。
4. 确认打开后接收方变化 → 清掉确认态，提示「处理目标已变化，本次未发送…」；目标变为不可用 → 同一提示，均不发送。
5. 未授权且 Companion 不返回 `model_receiver_id`（旧版）→ 提示更新 Companion 或前往应用与隐私设置授权；不假装已发送。
6. `runtime.model_unavailable` 存在 → 行内操作显示「当前处理目标不可用：<原因>」与核对指引，不提供「确认并重试」，不发送。
7. 自动/后台来源不受影响：未持久授权时不提供一次性重试；已授权时仍按原「抽取待办/重试识别」直接提交。

## 3. 活动图像输出上限

`ACTIVITY_IMAGE_OUTPUT_TOKENS_DEFAULT = 8000`（十进制）。`activityVisionConfig(config, app, fallbackMaxTokens?)` 的预算顺序：

1. `config.image_output_tokens`（>0）——显式活动设置，含显式 1024，优先。
2. `fallbackMaxTokens`——仅 `extractActivityImage` 传入 8000。
3. 现有模型配置（`vision.max_tokens` 或专用模型 / 4000）。

即：未设置、为 0 或清空时，截图待办两种图像路径都请求 8000；旧装机泛用的 `vision.max_tokens=1024` 不再压低它。标题核验与 Mini「询问图片」不传 fallback，维持原默认。适配器硬上限（Anthropic `computeMaxTokens` / 模型目录 / 本地 Gemma 2048 下限）继续生效。

活动设置「图像输出上限（Token）」的占位符改为展示默认 8000。

## 4. 验收

- 全新隔离数据、旧配置样本、虚构 PNG、本机模型替身，从正常入口（工作台「待办 → 截图录待办」与 Mini 票据同一组件）开始。
- 实际 HTTP 请求：默认 8000（复用 / 专用两种模式、旧 `vision.max_tokens=1024`）、显式 1024 → 1024、清空 / 0 → 8000、显式 64000 → 64000（模型无更硬目录上限时）。
- 一次性确认：首次确认生成候选、配置未持久化、第二次不带 `once` 被拒、错误指纹被拒、接收方变化 / 撤销时不提交、重试沿用原图、非手动来源拒绝。
- 标题核验与 Mini 询问图片预算不变。

## 5. 不在本设计

- 后台自动采集的开关、范围、逐帧聊天授权。
- 新的确认方言或持久授权类型。
- 改变标题核验 / 截图翻译 / 询问图片的默认输出预算。
- 修改任何 live 配置或读取现场应用目录、真实截图、凭据。
