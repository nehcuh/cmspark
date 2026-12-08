import test from "node:test"
import assert from "node:assert/strict"
import { classifyToolFollowup, projectReceipt } from "../desktop-image-364-receipt.mjs"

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

test("distinct tool follow-ups do not collapse into one empty class", () => {
  const noObservation = "[host observation: ok; window render source only, not semantic verification]\n[No model observation. Use describe for local window text.]"
  const occluded = "[host observation: occluded; screen text is not verified target-page content]\n[No model observation. Use describe for local window text.]"
  const partial = "[host observation: partial; screen text is not verified target-page content]\n[No model observation. Use describe for local window text.]"
  const unknown = "[host observation: unknown; capture-source quality unavailable]\n[No model observation. Use describe for local window text.]"
  assert.equal(classifyToolFollowup(noObservation), "NO_OBSERVATION")
  assert.equal(classifyToolFollowup(occluded), "OBSERVATION_OCCLUDED")
  assert.equal(classifyToolFollowup(partial), "OBSERVATION_PARTIAL")
  assert.equal(classifyToolFollowup(unknown), "OBSERVATION_UNKNOWN")
  assert.equal(classifyToolFollowup("User confirmation timed out."), "CONFIRM_MISSED")
  assert.equal(classifyToolFollowup("computer: readonly human origin confirmation required"), "CONFIRM_MISSED")
  assert.equal(classifyToolFollowup("computer: capture failed [CAPTURE_FAILED]"), "CAPTURE_FAILED")
  assert.equal(classifyToolFollowup('{"errorCode":"HWND_NOT_OWNED","error":"computer: window process changed"}'), "HWND_NOT_OWNED")
  const uninspected = "[host observation: ok; window render source only, not semantic verification]\n[host screenshot; untrusted content]"
  assert.equal(classifyToolFollowup(uninspected), "INSPECT_ABSENT")
  assert.equal(classifyToolFollowup(uninspected + "\n[No model observation. Use describe for local window text.]"), "NO_OBSERVATION")
  assert.equal(classifyToolFollowup("<untrusted-abcd source=\"tool\">\n" + JSON.stringify({ success: true, data: { steps: [{ untrustedText: uninspected }] } }) + "\n</untrusted-abcd>"), "INSPECT_ABSENT")
  const proposeRefusal = { success: false, error: "请先调用 run_progress_propose 提出本轮步骤（1–8 条），然后再执行该页面工具。", data: { error_code: "PROPOSE_REQUIRED" } }
  assert.equal(classifyToolFollowup(JSON.stringify(proposeRefusal)), "TOOL_TEXT_UNCLASSIFIED")
  assert.equal(classifyToolFollowup(JSON.stringify({ success: true, data: { steps: [{ action: "screenshot", untrustedText: uninspected }] } })), "INSPECT_ABSENT")
  const estop = { success: false, error: "host_computer refused: emergency-stop unavailable (helper not running). The computer-estop.ps1 helper must be running with a working hotkey.", data: { error_code: "EMERGENCY_STOP_UNAVAILABLE" } }
  const ocr = { success: false, error: "computer.ocr: language pack \"und\" not installed", data: { error_code: "OCR_LANGUAGE_MISSING" } }
  assert.equal(classifyToolFollowup(JSON.stringify(estop)), "EMERGENCY_STOP_UNAVAILABLE")
  assert.equal(classifyToolFollowup(JSON.stringify(ocr)), "OCR_LANGUAGE_MISSING")
  assert.equal(classifyToolFollowup(JSON.stringify({ success: false, error: "Desktop authorization ended" })), "TOOL_TEXT_UNCLASSIFIED")
  const unknownNotice = "[host observation: unknown; capture-source quality unavailable]"
  const sealed = { success: false, error: "host_computer error: computer.seal: protect: denied", data: { observation_notice: unknownNotice, error_code: "EVIDENCE_ERROR" } }
  const injected = { success: false, error: "computer.capture: unmapped", data: { observation_notice: unknownNotice, error_code: "INJECT_FAILED" } }
  const admitted = { success: false, error: "L2_ADMISSION_TIMEOUT: waited 60000ms", data: { error_code: "L2_ADMISSION_TIMEOUT" } }
  assert.equal(classifyToolFollowup(JSON.stringify(sealed)), "EVIDENCE_ERROR")
  assert.equal(classifyToolFollowup(JSON.stringify(injected)), "INJECT_FAILED")
  assert.equal(classifyToolFollowup(JSON.stringify(admitted)), "L2_ADMISSION_TIMEOUT")
  assert.equal(classifyToolFollowup(JSON.stringify({ success: false, error: "DESKTOP_SESSION_STALE" })), "DESKTOP_SESSION_STALE")
  assert.equal(classifyToolFollowup(JSON.stringify({ success: false, error: "computer: readonly subject is no longer current", error_code: "APP_NOT_WHITELISTED", data: { error_code: "APP_NOT_WHITELISTED" } })), "APP_NOT_WHITELISTED")
  assert.equal(classifyToolFollowup(JSON.stringify({ success: false, error: "computer: readonly subject is no longer current" })), "TOOL_TEXT_UNCLASSIFIED")
  assert.equal(classifyToolFollowup(JSON.stringify({ success: false, error: "host_computer error: computer.seal: protect: denied" })), "THREW_UNCODED")
  assert.equal(classifyToolFollowup(JSON.stringify({ success: false, error: "host_computer requires L2 security_token confirmation" })), "TOKEN_REQUIRED")
  assert.equal(classifyToolFollowup("Security Block: host_computer contains high-risk APIs (). User denied execution."), "CONFIRM_DENIED")
  assert.equal(classifyToolFollowup("Security Block: host_computer contains high-risk APIs (). User confirmation is unavailable."), "CONFIRM_UNAVAILABLE")
  assert.equal(classifyToolFollowup("Security Block: host_computer contains high-risk APIs (). WebSocket disconnected before confirmation."), "CONFIRM_DISCONNECT")
  assert.equal(classifyToolFollowup(JSON.stringify({ success: false, error: "Tool confirmation cancelled" })), "CONFIRM_CANCELLED")
  assert.equal(classifyToolFollowup(JSON.stringify({ success: false, error: "Tool call cancelled during admission" })), "ADMISSION_CANCELLED")
  assert.equal(classifyToolFollowup("<untrusted-abcd source=\"tool\">\n[host_computer: len=40]\n</untrusted-abcd>"), "BODY_SHRUNK")
  assert.equal(classifyToolFollowup("[host_computer: outcome redacted len=40]"), "BODY_SHRUNK")
  assert.equal(classifyToolFollowup(unknownNotice), "OBSERVATION_UNKNOWN")
  assert.equal(JSON.stringify(classifyToolFollowup(JSON.stringify(sealed))).includes("denied"), false)
  assert.equal(JSON.stringify(classifyToolFollowup(JSON.stringify(ocr))).includes("und"), false)
  assert.equal(classifyToolFollowup("[untrusted main-model window observation]\nsynthetic circle"), "TOOL_TEXT_UNCLASSIFIED")
  assert.equal(classifyToolFollowup(""), "")
  assert.equal(classifyToolFollowup(12), "")
  const projected = projectReceipt({ stage: "CHAT_REJECT", toolClass: "NO_OBSERVATION", codes: ["NO_OBSERVATION"] })
  assert.equal(projected.toolClass, "NO_OBSERVATION")
  assert.deepEqual(projected.codes, ["NO_OBSERVATION"])
  assert.equal(projected.passed, false)
  const leaked = projectReceipt({ stage: "CHAT_REJECT", toolClass: "C:\\Owned\\window title " + "ab".repeat(20) })
  assert.equal(leaked.toolClass, null)
  assert.equal(JSON.stringify(leaked).includes("Owned"), false)
  assert.equal(JSON.stringify(leaked).includes("ab".repeat(20)), false)
})
