import test from "node:test"
import assert from "node:assert/strict"
import { projectReceipt } from "../desktop-image-364-receipt.mjs"

const complete = {
  stage: "COMPLETE",
  head: "a".repeat(40),
  base: "b".repeat(40),
  run: "47888351131",
  attempt: "1",
  runner: "Windows",
  windowReady: true,
  counts: { before: 0, afterReject: 0, afterAllow: 1, afterRevoke: 1, afterRestored: 1 },
  audit: { afterReject: 0, afterAllow: 1, hostLoopback: true, pixels: false, key: false },
  previewMatch: true,
  retentionShown: true,
  targetShown: true,
  loopbackShown: true,
  confirmRestored: true,
  previewBytes: 1200,
  receivedBytes: 1200,
  model: { vision: 1, tool: 4, idle: 2 },
}

test("a complete ordinary-chat receipt is the only #364 pass", () => {
  const receipt = projectReceipt(complete)
  assert.equal(receipt.passed, true)
  assert.equal(receipt.counts.afterAllow, 1)
  assert.deepEqual(receipt.standins, ["loopback-model", "owned-wpf-window"])
})

test("skip, a green native stand-in, or a mismatched preview is not a pass", () => {
  assert.equal(projectReceipt({ ...complete, skip: true }).passed, false)
  assert.equal(projectReceipt({ ...complete, stage: "PANEL" }).passed, false)
  assert.equal(projectReceipt({ ...complete, previewMatch: false }).passed, false)
  assert.equal(projectReceipt({ ...complete, counts: { ...complete.counts, afterReject: 1 } }).passed, false)
  assert.equal(projectReceipt({ ...complete, confirmRestored: false }).passed, false)
  assert.equal(projectReceipt({ ...complete, windowReady: false }).passed, false)
  assert.equal(projectReceipt({ ...complete, audit: { ...complete.audit, pixels: true } }).passed, false)
})

test("receipt drops paths, keys and long hex", () => {
  const receipt = projectReceipt({
    ...complete,
    detail: "C:\\Owned\\ws_secret " + "ab".repeat(32) + " fixture-key-364",
    codes: ["DESKTOP_DENIED", "NOT_A_CODE"],
  })
  assert.equal(receipt.detail.includes("ws_secret"), false)
  assert.equal(receipt.detail.includes("fixture-key-364"), false)
  assert.equal(receipt.detail.includes("ab".repeat(32)), false)
  assert.deepEqual(receipt.codes, ["DESKTOP_DENIED"])
})
