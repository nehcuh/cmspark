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
  browser: { spawned: true, alive: true, exitCode: null, portReady: true, product: "chrome-for-testing", versionMatch: true },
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

test("window diagnostics keep only fixed compiler and phase tokens", () => {
  const leaked = projectReceipt({
    ...complete,
    window: {
      compiler: "C:\\Owned\\csc.exe",
      spawned: 1,
      alive: "yes",
      exitCode: 99999,
      ready: "CONTENT_RENDERED",
      readyMark: "C:\\Owned\\ready.json",
      phase: "CMspark Activity title",
    },
  })
  assert.deepEqual(leaked.window, { compiler: null, spawned: false, alive: null, exitCode: null, ready: false, readyMark: null, phase: null })
  assert.equal(JSON.stringify(leaked.window).includes("Owned"), false)
  assert.equal(JSON.stringify(leaked.window).includes("title"), false)
  const classified = projectReceipt({
    stage: "WINDOW",
    windowReady: false,
    window: { compiler: "COMPILE", spawned: false, alive: false, exitCode: 1, ready: false, readyMark: "ABSENT", phase: "SETUP" },
  })
  assert.equal(classified.passed, false)
  assert.deepEqual(classified.window, { compiler: "COMPILE", spawned: false, alive: false, exitCode: 1, ready: false, readyMark: "ABSENT", phase: "SETUP" })
})

test("extension diagnostics keep install, page and background in a closed set", () => {
  const leaked = projectReceipt({
    ...complete,
    extension: { installed: "yes", page: "C:\\Owned\\sidepanel.html", worker: "chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/worker.js", reason: 13 },
  })
  assert.deepEqual(leaked.extension, { installed: null, page: null, worker: null, reason: null })
  assert.equal(JSON.stringify(leaked.extension).includes("Owned"), false)
  assert.equal(JSON.stringify(leaked.extension).includes("chrome-extension"), false)
  const registered = projectReceipt({
    stage: "BROWSER",
    extension: { installed: true, page: "OPEN", worker: "REGISTER_FAILED", reason: "POLICY" },
  })
  assert.equal(registered.passed, false)
  assert.deepEqual(registered.extension, { installed: true, page: "OPEN", worker: "REGISTER_FAILED", reason: "POLICY" })
})

test("browser diagnostics keep only fixed process markers", () => {
  const leaked = projectReceipt({
    ...complete,
    browser: { spawned: 1, alive: "yes", exitCode: 99999, portReady: "C:\\Users\\runner\\profile", product: "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe", versionMatch: "155.0.8059.84", supply: "C:\\Users\\runner\\chrome-win64.zip" },
  })
  assert.deepEqual(leaked.browser, { spawned: false, alive: null, exitCode: null, portReady: false, product: null, versionMatch: false, supply: null })
  assert.equal(JSON.stringify(leaked.browser).includes("Users"), false)
  assert.equal(JSON.stringify(leaked.browser).includes("Program"), false)
  assert.equal(JSON.stringify(leaked.browser).includes("155"), false)
  const closed = projectReceipt({
    stage: "BROWSER",
    windowReady: true,
    browser: { spawned: true, alive: false, exitCode: 1, portReady: false, supply: "HASH" },
  })
  assert.equal(closed.passed, false)
  assert.deepEqual(closed.browser, { spawned: true, alive: false, exitCode: 1, portReady: false, product: null, versionMatch: false, supply: "HASH" })
  assert.equal(projectReceipt({ ...complete, browser: { ...complete.browser, product: "Google Chrome" } }).passed, false)
  assert.equal(projectReceipt({ ...complete, browser: { ...complete.browser, versionMatch: false } }).passed, false)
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
  const leaked = projectReceipt({ ...complete, pairing: "C:\\Users\\runner\\ws_secret" })
  assert.equal(leaked.pairing, null)
  assert.equal(JSON.stringify(leaked).includes("Users"), false)
  assert.equal(projectReceipt({ ...complete, pairing: "EMPTY" }).pairing, "EMPTY")
  const gate = projectReceipt({ ...complete, gate: "C:\\Users\\runner\\devtools" })
  assert.equal(gate.gate, null)
  assert.equal(JSON.stringify(gate).includes("devtools"), false)
  assert.equal(projectReceipt({ ...complete, gate: "TAB" }).gate, "TAB")
})
