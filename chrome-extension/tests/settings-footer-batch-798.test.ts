import test from "node:test"
import assert from "node:assert/strict"
import {
  classifyFooterFailure,
  createFooterBatch,
  footerBatchHasIssue,
  footerItemStatusLabel,
  resolveFooterBatchItemDisplay,
  setFooterBatchItem,
  skipRemainingFooterBatchItems,
} from "../src/sidepanel/utils/settings-footer-batch"

test("#798 footer batch: partial success + failure keeps prior saved item and skips remaining", () => {
  let batch = createFooterBatch("b1", ["config", "external", "voicePrefs", "config"])
  assert.deepEqual(batch.items.map(i => i.lane), ["config", "external", "voicePrefs"])
  assert.equal(footerBatchHasIssue(batch), false)

  batch = setFooterBatchItem(batch, "config", "saved")!
  batch = setFooterBatchItem(batch, "external", "failed", "fixture external refused")!
  batch = skipRemainingFooterBatchItems(batch, "前序项未保存，未提交，草稿已保留")!

  assert.equal(footerBatchHasIssue(batch), true)
  assert.deepEqual(
    batch.items.map(i => ({ lane: i.lane, status: i.status, detail: i.detail })),
    [
      { lane: "config", status: "saved", detail: undefined },
      { lane: "external", status: "failed", detail: "fixture external refused" },
      { lane: "voicePrefs", status: "skipped", detail: "前序项未保存，未提交，草稿已保留" },
    ],
  )
})

test("#798 footer batch: classifyFooterFailure separates unknown/timeout/disconnect from explicit refusal", () => {
  assert.equal(classifyFooterFailure("等待配置保存回执超时"), "unknown")
  assert.equal(classifyFooterFailure("环境变量保存结果未知，草稿已保留，请核对后重试。"), "unknown")
  assert.equal(classifyFooterFailure("未确认配置结果。"), "unknown")
  assert.equal(classifyFooterFailure("无法核对会议转写设置，请检查 Companion 连接。"), "unknown")
  assert.equal(classifyFooterFailure("连接已断开，外部转写配置保存结果未知，草稿已保留。"), "unknown")

  assert.equal(classifyFooterFailure("fixture external refused"), "failed")
  assert.equal(classifyFooterFailure("模型配置已在别处更改，请核对后重试。"), "failed")
  assert.equal(classifyFooterFailure("请返回文本模型配置，填写完整且有效的模型信息。"), "failed")
  assert.equal(classifyFooterFailure(undefined), "failed")
})

test("#798 footer batch: resolveFooterBatchItemDisplay never leaks live error onto saved/skipped items", () => {
  const batch = skipRemainingFooterBatchItems(
    setFooterBatchItem(
      setFooterBatchItem(createFooterBatch("b2", ["external", "minutes", "voicePrefs"]), "external", "saved"),
      "minutes",
      "failed",
    ),
    "前序项未保存，未提交，草稿已保留",
  )!

  // Saved item must NOT inherit another lane's live error
  const extDisplay = resolveFooterBatchItemDisplay(batch.items[0], "later voice error")
  assert.deepEqual(extDisplay, { status: "saved", detail: undefined })

  // Failed subcomponent lane picks up live error and upgrades to unknown when text indicates unconfirmed/timeout
  const minDisplay = resolveFooterBatchItemDisplay(batch.items[1], "未确认配置结果。")
  assert.deepEqual(minDisplay, { status: "unknown", detail: "未确认配置结果。" })

  // Skipped item preserves its skip detail and does not inherit live errors
  const prefsDisplay = resolveFooterBatchItemDisplay(batch.items[2], "unrelated live error")
  assert.deepEqual(prefsDisplay, { status: "skipped", detail: "前序项未保存，未提交，草稿已保留" })
})

test("#798 footer batch: distinct user-facing Chinese labels for all 5 states", () => {
  const labels = [
    footerItemStatusLabel("pending"),
    footerItemStatusLabel("saved"),
    footerItemStatusLabel("failed"),
    footerItemStatusLabel("unknown"),
    footerItemStatusLabel("skipped"),
  ]
  assert.equal(new Set(labels).size, 5)
  assert.match(footerItemStatusLabel("saved"), /已保存/)
  assert.match(footerItemStatusLabel("failed"), /未保存.*草稿已保留/)
  assert.match(footerItemStatusLabel("unknown"), /结果未知.*草稿已保留/)
  assert.match(footerItemStatusLabel("skipped"), /未提交.*草稿已保留/)
})
