# 实施计划：截图录待办手动确认 + 8000 默认预算

GitHub: #1078

Spec: [2026-12-10-screenshot-todo-manual-confirm-and-output-cap.md](../specs/2026-12-10-screenshot-todo-manual-confirm-and-output-cap.md)

## 批次

1. **测试先行（Companion）** — `companion/tests/activity-manual-confirm-1078.test.ts`
   - 输出上限矩阵：默认 8000（复用 / 专用，旧 `vision.max_tokens=1024`）、显式 1024、显式 64000、清空 / 0 → 8000，全部核实际 HTTP `max_tokens`。
   - 标题核验 / 询问图片路径的 `activityVisionConfig` 不传 fallback，仍取模型配置。
   - 一次性确认：首次 import / analyze 成功且配置未写入；不带 `once` 被拒；错误指纹被拒；非手动来源被拒；接收方变化 / 撤销时作业 `CANCELLED` 且无候选；重试沿用原图。
   - 线协议校验正负例；`runtime.model_receiver_id` / `image_output_tokens_default`。
2. **测试先行（扩展 UI）** — 抽出 `chrome-extension/tests/helpers/activity-ui-753.ts`（原 `activity-bulk-753-ui.test.ts` 内的真实组件 harness），新增 `chrome-extension/tests/activity-screenshot-entry-1078-ui.test.ts`
   - 工作台入口首次确认：点「识别待办」→ 展示接收方 → 确认 → `once` + 严格指纹；配置未授权。
   - Mini 票据入口（`#todos/capture/mini/<uuid>`）claim 后走同一确认。
   - 已授权入口保持直接提交（无 `once`）。
   - 取消 / 接收方变化清掉确认态且不发送；旧 Companion 缺字段时明确提示。
   - 失败的手动来源重试同样确认。
   - 设置占位符展示默认 8000。
3. **实现（Companion）**
   - `types.ts`：runtime 三字段。
   - `model-config.ts`：`ACTIVITY_IMAGE_OUTPUT_TOKENS_DEFAULT`、`activityModelTarget().receiver`、`recognitionTarget` 复用、`activityVisionConfig` fallback 参数。
   - `validation.ts`：`once` 与严格 `expected_model_target`。
   - `model-extract.ts`：一次性 permit 闭包 + 传 8000 fallback。
   - `service.ts`：`extractionAllowed()`，`importImage` / `analyze` / `recognize` / `extractSource` 贯穿 grant，`state()` 暴露新字段。
4. **实现（扩展）**
   - `ScreenshotTodoEntry.tsx`：确认面板、取消 / 目标变化提示、一次性 import 与重试、旧 Companion 提示。
   - `PersonalWorkspace.tsx`：上限占位符使用 `runtime.image_output_tokens_default`。
   - `activity-request.ts`：wire 类型补字段。
5. **更新既有被钉测试** — `companion/tests/vision-activity-822.test.ts` 的 Gemma 预算表 `[['none', 2048], ['none', 4096]]` → `[['none', 8000], ['none', 4096]]`（旧 `vision.max_tokens=1024` 不再压低活动抽取）。
6. **负例证明** — 新 Companion 测试在 `origin/main` 源码上失败（缺少 `once` 与 8000），在实现后通过。
7. **文档** — `docs/personal-workspace.md`（手动入口、上限文本、授权段）、`docs/TESTING.md`、`CHANGELOG.md [Unreleased]`。
8. **端到端复核** — 复用 `/private/tmp/cmspark-invest-sto` 的虚构 PNG、本机模型替身与浏览器驱动，隔离 HOME / `CMSPARK_DATA_DIR`，核实际 HTTP 预算与候选；保留原调查材料不动。

## 验证命令

```bash
export PATH=/Users/huchen/.nvm/versions/node/v22.23.4/bin:$PATH
cd companion && npx tsc -p tsconfig.test.json && node scripts/run-tests.mjs -- <new test>
cd chrome-extension && npx tsc -p tsconfig.test.json && node scripts/run-tests.mjs -- <new test>
```

（最终按仓库脚本跑相关子集；全量基线的原生夹具限制单独记录。）

## 回滚

- 两处改动互相独立：回滚 `ACTIVITY_IMAGE_OUTPUT_TOKENS_DEFAULT` 只影响预算；回滚 `once` 只需移除协议字段、服务端 grant 与入口确认态。配置格式未变，无需迁移。
