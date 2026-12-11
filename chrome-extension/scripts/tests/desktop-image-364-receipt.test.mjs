import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import { biometricReading, classifyToolFollowup, companionFacts, crashCodes, currentTurnToolText, estopInitCode, estopLateCode, estopRealScriptCode, estopSameTempCode, estopStartupFixtureCode, failedAfter, failedReading, NO_FACTS, ocrLanguageCode, ownerStopped, projectReceipt, sightings, telling, timeline } from "../desktop-image-364-receipt.mjs"

const complete = {
  stage: "COMPLETE",
  head: "a".repeat(40),
  base: "b".repeat(40),
  run: "47888351131",
  attempt: "1",
  runner: "Windows",
  pairing: "SYNC",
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
  ownerGate: { requested: 3, approved: 3, denied: 0, verified: 3, method: "manual-nonce", outcome: "APPROVED", reason: null },
}

test("a complete ordinary-chat receipt is the only #364 pass", () => {
  const receipt = projectReceipt(complete)
  assert.equal(receipt.passed, true)
  assert.equal(receipt.counts.afterAllow, 1)
  assert.deepEqual(receipt.standins, ["loopback-model", "owned-wpf-window"])
  assert.deepEqual(receipt.real, ["settings-pairing", "owner-authorization", "ordinary-chat", "cockpit-confirmation", "window-capture"])
  assert.deepEqual(receipt.notObserved, [])
  assert.equal(receipt.stop, null)
})

test("a complete pass needs the device owner's own authorization, verified in the companion", () => {
  const missing = { ...complete }
  delete missing.ownerGate
  assert.equal(projectReceipt(missing).passed, false)
  assert.equal(projectReceipt({ ...complete, ownerGate: { ...complete.ownerGate, outcome: "DENIED" } }).passed, false)
  assert.equal(projectReceipt({ ...complete, ownerGate: { ...complete.ownerGate, outcome: "UNRESOLVED" } }).passed, false)
  assert.equal(projectReceipt({ ...complete, ownerGate: { ...complete.ownerGate, verified: 0 } }).passed, false)
  assert.equal(projectReceipt({ ...complete, ownerGate: { ...complete.ownerGate, denied: 1 } }).passed, false)
  assert.equal(projectReceipt({ ...complete, ownerGate: { ...complete.ownerGate, requested: 2, approved: 2 } }).passed, false)
  assert.equal(projectReceipt({ ...complete, stop: "OWNER_GATE" }).passed, false)
  // Every gate this acceptance requests has to be approved, not just one.
  assert.equal(projectReceipt({ ...complete, ownerGate: { ...complete.ownerGate, requested: 4, approved: 3 } }).passed, false)
})

test("a run that stopped at the device-owner control says what it did not observe", () => {
  const stopped = {
    stage: "COORDINATE",
    runner: "Windows",
    pairing: "SYNC",
    windowReady: true,
    window: complete.window,
    browser: complete.browser,
    stop: "OWNER_GATE",
    ownerGate: { requested: 1, approved: 0, denied: 1, verified: 0, method: "manual-nonce", outcome: "DENIED", reason: "TIMEOUT" },
  }
  const receipt = projectReceipt(stopped)
  assert.equal(receipt.passed, false)
  assert.equal(receipt.stage, "COORDINATE")
  assert.equal(receipt.stop, "OWNER_GATE")
  // Not read is null, never a zero the run did not observe.
  assert.deepEqual(receipt.counts, { before: null, afterReject: null, afterAllow: null, afterRevoke: null, afterRestored: null })
  assert.deepEqual(receipt.audit, { afterReject: null, afterAllow: null, hostLoopback: false, pixels: false, key: false })
  assert.deepEqual(receipt.real, ["settings-pairing"])
  assert.deepEqual(receipt.notObserved, ["owner-authorization", "ordinary-chat", "cockpit-confirmation", "window-capture"])
  assert.deepEqual(receipt.standins, ["loopback-model", "owned-wpf-window"])
  assert.deepEqual(receipt.ownerGate, { requested: 1, approved: 0, denied: 1, verified: 0, method: "manual-nonce", outcome: "DENIED", reason: "TIMEOUT" })
  // A stop before pairing claims nothing at all.
  assert.deepEqual(projectReceipt({ ...stopped, stage: "PAIRING", pairing: "FORM" }).real, ["settings-pairing"])
  assert.deepEqual(projectReceipt({ ...stopped, stage: "PREFLIGHT", pairing: null }).real, [])
})

test("the owner gate and the stop keep only closed tokens", () => {
  const leaked = projectReceipt({
    ...complete,
    stop: "C:\\Users\\runner\\stop",
    ownerGate: { requested: 1, approved: 0, denied: "C:\\Users\\runner", verified: 1, method: "C:\\Users\\runner\\code", outcome: "APPROVED", reason: "owned private reason" },
  })
  assert.deepEqual(leaked.ownerGate, { requested: 1, approved: 0, denied: null, verified: 1, method: null, outcome: "APPROVED", reason: null })
  assert.equal(leaked.stop, null)
  assert.equal(JSON.stringify(leaked).includes("Users"), false)
  assert.equal(JSON.stringify(leaked).includes("owned private"), false)
})

test("the companion's biometric lines are read as counts and a method, never as the code", () => {
  const at = offset => new Date(Date.parse("2026-12-09T17:00:00.000Z") + offset).toISOString()
  const log = [
    JSON.stringify({ ts: at(1000), level: "info", event: "apps.biometric.downgrade", data: { tool_name: "computer.set_enabled", reason: "windows_hello_unavailable" } }),
    JSON.stringify({ ts: at(1000), level: "warn", event: "apps.biometric.denied", data: { tool_name: "computer.set_enabled", method: "manual-nonce", reason: "timeout" } }),
    JSON.stringify({ ts: at(2000), level: "info", event: "apps.biometric.verified", data: { tool_name: "computer.set_enabled", method: "manual-nonce", nonce: "ABCDEF" } }),
    JSON.stringify({ ts: at(3000), level: "info", event: "apps.biometric.verified", data: { tool_name: "apps.set_coordinate_allowed", method: "windows-hello" } }),
    JSON.stringify({ ts: at(4000), level: "info", event: "apps.biometric.verified", data: { tool_name: "evaluate", method: "manual-nonce" } }),
    JSON.stringify({ ts: at(5000), level: "info", event: "apps.coordinate_enabled", data: { method: "manual-nonce" } }),
    "not json",
  ].join("\n")
  assert.deepEqual(biometricReading(log, { action: "computer.set_enabled" }), { verified: 1, denied: 1, method: "manual-nonce", reason: "TIMEOUT" })
  assert.deepEqual(biometricReading(log), { verified: 2, denied: 1, method: "windows-hello", reason: "TIMEOUT" })
  assert.deepEqual(biometricReading(log, { sinceMs: Date.parse(at(2000)) }), { verified: 2, denied: 0, method: "windows-hello", reason: null })
  assert.deepEqual(biometricReading(log, { action: "apps.set_coordinate_allowed" }), { verified: 1, denied: 0, method: "windows-hello", reason: null })
  assert.equal(JSON.stringify(biometricReading(log)).includes("ABCDEF"), false)
  assert.deepEqual(biometricReading("", {}), { verified: 0, denied: 0, method: null, reason: null })
  assert.deepEqual(biometricReading(undefined), { verified: 0, denied: 0, method: null, reason: null })
})

test("only the owner's own settle is the designed stop; a broken channel fails the stage", () => {
  assert.equal(ownerStopped({ outcome: "DENIED", reason: "TIMEOUT" }), true)
  assert.equal(ownerStopped({ outcome: "DENIED", reason: "REFUSED" }), true)
  assert.equal(ownerStopped({ outcome: "DENIED", reason: "DISCONNECT" }), false)
  assert.equal(ownerStopped({ outcome: "DENIED", reason: null }), false)
  assert.equal(ownerStopped({ outcome: "UNRESOLVED" }), false)
  assert.equal(ownerStopped({ outcome: "APPROVED" }), false)
  assert.equal(ownerStopped({}), false)
})

test("the acceptance waits at the device owner's controls and never answers them", () => {
  const acceptance = fs.readFileSync(new URL("../accept-desktop-image-364.mjs", import.meta.url), "utf8")
  // No reading of the challenge, no typing, no answer on the gate's behalf.
  for (const refused of ["Input.dispatchKeyEvent", "输入确认码", "nonce_response", "nonceChallenge", "ACDEFGHJKMNPQRTUVWXY34679", "NONCE_UNREADABLE"]) {
    assert.equal(acceptance.includes(refused), false, refused)
  }
  assert.equal(acceptance.includes("await requireOwnerGate("), true)
  assert.equal(acceptance.includes("biometricReading(companionFiles().logText"), true)
  assert.equal(acceptance.includes('facts.stop = "OWNER_GATE"'), true)
  assert.equal(acceptance.includes("code = stopped ? 3 : 1"), true)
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

test("a turn's refusal is read from that turn only, never from the turn before", () => {
  const rejected = "[host screenshot; untrusted content]\n[No model observation. Use describe for local window text.]"
  const marker = "CMSPARK_FIXTURE_WINDOW_364"
  const asked = turn => ({ role: "user", content: "请读取虚构记事本窗口 " + marker + (turn > 1 ? " #" + turn : "") })
  const called = turn => ({ role: "assistant", content: "", tool_calls: [{ id: "call_364_" + turn }] })
  const answered = text => ({ role: "tool", content: text })
  // The second turn starts and has no result yet: the first turn's correct
  // refusal (the user rejected that frame) is history, not this turn's answer.
  assert.equal(currentTurnToolText([{ role: "system", content: "s" }, asked(1), called(1), answered(rejected), asked(2)], marker), "")
  assert.equal(classifyToolFollowup(currentTurnToolText([asked(1), called(1), answered(rejected), asked(2)], marker)), "")
  // This turn's own refusal still reads, whatever the earlier turn said.
  const denied = JSON.stringify({ success: false, error: "User denied execution." })
  assert.equal(classifyToolFollowup(currentTurnToolText([asked(1), answered(rejected), asked(2), called(2), answered(denied)], marker)), "CONFIRM_DENIED")
  assert.equal(classifyToolFollowup(currentTurnToolText([asked(1), answered(rejected), asked(2), answered(rejected)], marker)), "NO_OBSERVATION")
  // Content-part messages are read the same way.
  const parts = [{ role: "user", content: [{ type: "text", text: "请读取虚构记事本窗口 " + marker }] },
    { role: "tool", content: [{ type: "text", text: denied }] }]
  assert.equal(classifyToolFollowup(currentTurnToolText(parts, marker)), "CONFIRM_DENIED")
  // A request with no marker (the picture call) has no turn to attribute.
  assert.equal(currentTurnToolText([answered(rejected)], marker), "")
  assert.equal(currentTurnToolText([asked(1), answered(rejected)], ""), "")
  assert.equal(currentTurnToolText("not an array", marker), "")
  assert.equal(currentTurnToolText(undefined, marker), "")
  // The acceptance script classifies through this turn scope and nothing else.
  const acceptance = fs.readFileSync(new URL("../accept-desktop-image-364.mjs", import.meta.url), "utf8")
  assert.equal(acceptance.includes("classifyToolFollowup(currentTurnToolText(messages, MARKER))"), true)
  // A sent turn leaves the composer empty, which disables the send button, so
  // its enabled state is not an idle signal. The finished turn is its title.
  assert.equal(acceptance.includes("const SEND_IDLE"), true)
  assert.equal(acceptance.includes("!send.disabled"), false)
  // A refused read ends the turn with a terminal chat.error, so the revoke
  // stage accepts that socket frame as the turn's end beside an idle composer.
  assert.equal(acceptance.includes("|| sight.chatError > 0"), true)
})

const SENT = Date.parse("2026-12-09T17:00:00.000Z")
const line = (offsetMs, event, data = {}) => JSON.stringify({ ts: new Date(SENT + offsetMs).toISOString(), level: "info", source: "companion", event, data })
const computer = { tool_name: "host_computer", tool_call_id: "call_364_1" }

test("the companion timeline reports the furthest line and the longest earlier wait, each as a closed time", () => {
  const log = [
    line(-1000, "computer.task.started", { taskId: "earlier" }),
    line(-500, "tool.start", computer),
    line(1000, "tool.start", { tool_name: "list_tabs", tool_call_id: "call_other" }),
    line(2000, "tool.start", computer),
    line(3000, "computer.read.confirm_requested"),
    line(8000, "computer.read.token_issued"),
    line(9000, "computer.window.enumerated", { windows: 1 }),
    line(40000, "computer.uia.probe_failed", { taskId: "owned", app: "win.app.owned", error: "OWNED_WINDOW_TITLE" }),
    line(41000, "computer.window.enumerated", { windows: 1 }),
    line(42000, "computer.task.started", { taskId: "owned", app: "win.app.owned", hwnd: 12345 }),
    line(90000, "computer.read.captured", { taskId: "owned", seq: 1, action: "screenshot" }),
    '{"ts":"2026-12-09T17:01:31.000Z","event":"tool.fin',
  ].join("\n")
  const codes = timeline(log, SENT)
  assert.deepEqual(codes, ["UIA_PROBE_FAILED_AT_30TO60S", "FRAME_CAPTURED_AT_60TO120S", "LOG_LAST_AT_60TO120S"])
  assert.equal(/OWNED|12345|win\.app/.test(JSON.stringify(codes)), false)
})

test("lines reached in under five seconds are reported only as the furthest one", () => {
  const log = [line(200, "tool.start", computer), line(500, "computer.read.confirm_requested"), line(1000, "computer.read.token_issued"),
    line(1500, "computer.window.enumerated"), line(2000, "computer.task.started"), line(3000, "computer.read.captured"),
    line(3500, "computer.read.recognized"), line(4000, "computer.desktop_image.confirm_requested")].join("\n")
  assert.deepEqual(timeline(log, SENT), ["FRAME_CONFIRM_REQUESTED_AT_LT5S", "LOG_LAST_AT_LT5S"])
})

test("only the chat's own tool call opens the sequence; a silent log is its own fact", () => {
  assert.deepEqual(timeline([line(-1000, "tool.start", computer), line(1000, "computer.task.started"), line(9000, "tool.finish", computer)].join("\n"), SENT),
    ["TOOL_START_ABSENT", "TOOL_FINISHED_AT_5TO15S", "TOOL_RESULT_NO_ERROR", "LOG_LAST_AT_5TO15S"])
  assert.deepEqual(timeline("", SENT), ["LOG_SILENT"])
  assert.deepEqual(timeline(line(-1, "tool.start", computer), SENT), ["LOG_SILENT"])
  assert.deepEqual(timeline("not json\n" + line(1000, "tool.start", computer), SENT), ["TOOL_START_AT_LT5S", "LOG_LAST_AT_LT5S"])
})

test("tool.finish is reported as a returned result and as what it returned; a time past the loop is its own range", () => {
  const log = [line(200, "tool.start", computer), line(600, "computer.read.confirm_requested"), line(125000, "computer.read.token_issued"),
    line(130000, "tool.finish", { ...computer, success: false, error: "User confirmation timed out." })].join("\n")
  assert.deepEqual(timeline(log, SENT), ["TOKEN_ISSUED_AT_GE120S", "TOOL_FINISHED_AT_GE120S", "TOOL_RESULT_CONFIRM_MISSED", "LOG_LAST_AT_GE120S"])
  assert.deepEqual(timeline(line(5000, "tool.start", computer), SENT), ["TOOL_START_AT_5TO15S", "LOG_LAST_AT_5TO15S"])
  // What the call returned is read from its own finish line only: the typed code when the line has one, else the class of its failure text.
  const finish = data => timeline([line(200, "tool.start", computer), line(1000, "computer.read.confirm_requested"), line(30000, "tool.finish", { ...computer, ...data })].join("\n"), SENT).slice(2, 3)
  assert.deepEqual(finish({ success: true, data_keys: ["task_id"] }), ["TOOL_RESULT_NO_ERROR"])
  assert.deepEqual(finish({ success: false, error: "computer: readonly subject is no longer current", error_code: "APP_NOT_WHITELISTED" }), ["TOOL_RESULT_APP_NOT_WHITELISTED"])
  // Without a typed code a sentence with no closed class is unclassified; the text itself never returns.
  assert.deepEqual(finish({ success: false, error: "computer: readonly subject is no longer current", data_keys: ["error_code"] }), ["TOOL_RESULT_TOOL_TEXT_UNCLASSIFIED"])
  assert.deepEqual(finish({ success: false, error: "host_computer error: owned private text" }), ["TOOL_RESULT_THREW_UNCODED"])
  // A code that is not one of the closed classes, or not shaped like a code, leaves the text to speak.
  assert.deepEqual(finish({ success: false, error: "computer: capture failed [CAPTURE_FAILED]", error_code: "PROPOSE_REQUIRED" }), ["TOOL_RESULT_CAPTURE_FAILED"])
  assert.deepEqual(finish({ success: false, error: "Desktop authorization ended", error_code: "owned private text" }), ["TOOL_RESULT_TOOL_TEXT_UNCLASSIFIED"])
  // Another tool's finish since the marker is not this call's.
  assert.deepEqual(timeline([line(200, "tool.start", computer), line(9000, "tool.finish", { tool_name: "list_tabs", tool_call_id: "call_other", error: "owned" })].join("\n"), SENT),
    ["TOOL_START_AT_LT5S", "LOG_LAST_AT_5TO15S"])
  // The grade the chat loop gave this call's failure, as its own level. Another tool's grade is not this call's.
  const graded = (error_level, who = computer) => timeline([line(200, "tool.start", computer), line(21000, "tool.finish", { ...computer, error: "owned" }),
    line(21100, "llm.error_classified", { ...who, error_level, error: "owned private text" })].join("\n"), SENT).slice(3, 5)
  assert.deepEqual(graded("non_recoverable"), ["ERROR_LEVEL_NON_RECOVERABLE", "LOG_LAST_AT_15TO30S"])
  assert.deepEqual(graded("Security"), ["ERROR_LEVEL_SECURITY", "LOG_LAST_AT_15TO30S"])
  assert.deepEqual(graded("recoverable"), ["ERROR_LEVEL_RECOVERABLE", "LOG_LAST_AT_15TO30S"])
  assert.deepEqual(graded("non_recoverable", { tool_name: "evaluate", tool_call_id: "call_other" }), ["LOG_LAST_AT_15TO30S"])
  assert.deepEqual(graded("fatal"), ["LOG_LAST_AT_15TO30S"])
})

test("a logged exception lends only its closed class and throwing module, never its message or stack", () => {
  const stack = "ComputerError: computer: readonly subject is no longer current\n    at ComputerReadConnection.assertCurrent (C:\\owned\\dist\\computer\\readonly-session.js:120:48)\n    at C:\\owned\\dist\\server.js:715:10"
  const codes = timeline([line(1000, "tool.start", computer), line(3000, "llm.tool_execution_exception", { ...computer, error: "computer: readonly subject is no longer current", stack })].join("\n"), SENT)
  assert.deepEqual(codes, ["TOOL_START_AT_LT5S", "TOOL_EXCEPTION_AT_LT5S", "EXN_TYPE_COMPUTER", "EXN_SITE_READONLY_SESSION", "LOG_LAST_AT_LT5S"])
  assert.equal(/readonly subject|owned|120:48|no longer/i.test(JSON.stringify(codes)), false)
  const plain = (error, logged) => timeline([line(1000, "tool.start", computer), line(2000, "tool.exception", { ...computer, error, stack: logged })].join("\n"), SENT).slice(1, 4)
  assert.deepEqual(plain("host_computer error: owned", ""), ["TOOL_EXCEPTION_AT_LT5S", "EXN_TYPE_OTHER", "EXN_SITE_OTHER"])
  assert.deepEqual(plain("x", "TypeError: owned\n    at new NodeError (node:internal/errors:500:15)\n    at C:\\owned\\dist\\executor.js:9:3"), ["TOOL_EXCEPTION_AT_LT5S", "EXN_TYPE_TYPE", "EXN_SITE_NODE"])
  assert.deepEqual(plain("x", "Error: owned\n    at C:\\owned\\dist\\companion-dispatch.js:2306:20"), ["TOOL_EXCEPTION_AT_LT5S", "EXN_TYPE_ERROR", "EXN_SITE_DISPATCH"])
  assert.deepEqual(plain("x", "Error: owned\n    at /owned/dist/vendor/private-module.js:1:1"), ["TOOL_EXCEPTION_AT_LT5S", "EXN_TYPE_ERROR", "EXN_SITE_OTHER"])
})

test("a cancelled or superseded run is reported when it happened; an earlier one is not this chat's", () => {
  const log = [line(-4000, "ws.close_aborted_llm"), line(1000, "tool.start", computer), line(1000, "computer.read.confirm_requested"), line(50000, "chat.abort")].join("\n")
  assert.deepEqual(timeline(log, SENT), ["TASK_CONFIRM_REQUESTED_AT_LT5S", "RUN_ABORTED_AT_30TO60S", "LOG_LAST_AT_30TO60S"])
  // A lost panel socket is a cancelled run too.
  assert.deepEqual(timeline([line(200, "tool.start", computer), line(300, "computer.read.confirm_requested"), line(40000, "ws.client_disconnected")].join("\n"), SENT),
    ["TASK_CONFIRM_REQUESTED_AT_LT5S", "RUN_ABORTED_AT_30TO60S", "LOG_LAST_AT_30TO60S"])
})

test("the general gate's lines are read like the read admission's, only when they name this call's own tool", () => {
  const gate = [line(200, "tool.start", computer), line(600, "security.confirmation.requested", computer), line(1500, "security.confirmation.approved", computer),
    line(2500, "computer.window.enumerated"), line(3000, "computer.task.started"), line(3500, "computer.read.captured"), line(3600, "computer.read.recognized"),
    line(4000, "computer.desktop_image.confirm_requested"), line(4500, "computer.desktop_image.send")].join("\n")
  assert.deepEqual(timeline(gate, SENT), ["FRAME_SEND_AUTHORIZED_AT_LT5S", "LOG_LAST_AT_LT5S"])
  // Another tool's confirmation since the marker is not this call's.
  const other = { tool_call_id: "call_other", tool_name: "evaluate" }
  assert.deepEqual(timeline([line(200, "tool.start", computer), line(300, "security.confirmation.requested", other), line(400, "security.confirmation.denied", other),
    line(500, "computer.window.enumerated")].join("\n"), SENT), ["ENUM_RETURNED_AT_LT5S", "LOG_LAST_AT_LT5S"])
  // The gate's own line that this call's confirmation resolved as denied is a line reached, at its time.
  assert.deepEqual(timeline([line(200, "tool.start", computer), line(70000, "security.confirmation.requested", computer), line(90000, "security.confirmation.denied", computer),
    line(90000, "tool.finish", { ...computer, success: false, error: "User denied execution." })].join("\n"), SENT),
    ["TASK_CONFIRM_REQUESTED_AT_60TO120S", "TASK_ANSWER_DENIED_AT_60TO120S", "TOOL_FINISHED_AT_60TO120S", "TOOL_RESULT_CONFIRM_DENIED", "LOG_LAST_AT_60TO120S"])
  // Two lines of one level: the first written names it.
  assert.deepEqual(timeline([line(200, "tool.start", computer), line(500, "computer.read.confirm_requested"), line(600, "security.confirmation.approved", computer),
    line(700, "computer.read.token_issued")].join("\n"), SENT), ["TASK_ANSWER_APPROVED_AT_LT5S", "LOG_LAST_AT_LT5S"])
})

test("a fatal exit reports its label, when it happened and a fixed kind; the message stays on the runner", () => {
  const ts = offset => new Date(SENT + offset).toISOString()
  assert.deepEqual(crashCodes("", SENT), [])
  assert.deepEqual(crashCodes(`[${ts(-1000)}] uncaughtException: TypeError: owned private text\r\n    at owned`, SENT), [])
  const crash = [`[${ts(2000)}] unhandledRejection: Error: spawn powershell ENOENT\r`,
    `[${ts(7000)}] uncaughtException: TypeError: Cannot read properties of undefined (reading 'ownedTitle')\n    at C:\\owned\\dist\\x.js:1:1`,
    `[${ts(9000)}] uncaughtException: owned private text`].join("\n")
  const codes = crashCodes(crash, SENT)
  // The last fatal line wins: nine seconds after the marker.
  assert.deepEqual(codes, ["COMPANION_CRASH_UNCAUGHT_AT_5TO15S", "CRASH_KIND_OTHER"])
  assert.equal(codes.join(" ").includes("owned"), false)
  assert.deepEqual(crashCodes(`[${ts(2000)}] unhandledRejection: Error: spawn powershell ENOENT\r`, SENT), ["COMPANION_CRASH_REJECTION_AT_LT5S", "CRASH_KIND_ENOENT"])
  assert.deepEqual(crashCodes(`[${ts(2000)}] uncaughtException: RangeError: owned`, SENT), ["COMPANION_CRASH_UNCAUGHT_AT_LT5S", "CRASH_KIND_RANGEERROR"])
})

test("codes stay a closed list of nine; nothing in codes can pass", () => {
  const codes = ["CHAT_REJECT", "FAILED_AT_GE120S", "TASK_CONFIRM_REQUESTED_AT_LT5S", "TOOL_FINISHED_AT_30TO60S", "TOOL_RESULT_CONFIRM_MISSED", "TASK_CARD_ABSENT",
    "COCKPIT_ABSENT", "RX_CONFIRM_SEEN", "ERROR_LEVEL_NON_RECOVERABLE", "LOG_LAST_AT_30TO60S", "RX_TOOL_RESULT"]
  const receipt = projectReceipt({ stage: "CHAT_REJECT", codes })
  assert.deepEqual(receipt.codes, codes.slice(0, 9))
  assert.equal(receipt.passed, false)
  const closed = ["TOOL_START_ABSENT", "LOG_SILENT", "COMPANION_EXITED", "EXN_SITE_NODE", "CRASH_KIND_OTHER", "RX_CHAT_ABORTED", "RX_FRAMES_ABSENT", "RX_CONFIRM_ABSENT",
    "RX_TOOL_START", "NONCE_SEEN", "CHAT_LOOP_SLOW", "OCR_LANG_UNKNOWN", "FRAME_RECOGNIZED_AT_5TO15S", "RUN_ABORTED_AT_GE120S", "TOOL_EXCEPTION_AT_60TO120S",
    "COMPANION_CRASH_REJECTION_AT_15TO30S", "RX_CONFIRM_ORIGIN_MISMATCH", "RX_CONFIRM_EXPIRED", "RX_NONCE_RETRY", "RX_NONCE_LOCKED", "RX_CHAT_ERROR", "EXN_TYPE_ABORT",
    "TASK_CARD_ABSENT", "TX_CONFIRM_ANSWERED", "TASK_ANSWER_DENIED_AT_LT5S", "TASK_ANSWER_APPROVED_AT_5TO15S", "FRAME_SEND_AUTHORIZED_AT_GE120S",
    "COCKPIT_ABSENT", "PANEL_CARD_OTHER", "PANEL_CARD_NO_ALLOW", "PANEL_ALLOW_OTHER", "PANEL_NOT_CHAT", "PANEL_SETTINGS_OPEN",
    "ERROR_LEVEL_RECOVERABLE", "ERROR_LEVEL_NON_RECOVERABLE", "ERROR_LEVEL_SECURITY",
    "TOOL_RESULT_NO_ERROR", "TOOL_RESULT_APP_NOT_WHITELISTED", "TOOL_RESULT_OCR_LANGUAGE_MISSING", "TOOL_RESULT_TOOL_TEXT_UNCLASSIFIED",
    "ESTOP_SCRIPT_MISSING", "ESTOP_SPAWN_FAILED", "ESTOP_HOTKEY_FAILED", "ESTOP_READY_CORRUPT", "ESTOP_PROCESS_DEAD", "ESTOP_HEARTBEAT_STALE", "ESTOP_READY_MISSING", "ESTOP_INIT_OTHER",
    "ESTOP_WAIT_MARKER_LOST_EXIT_NONZERO_ADD_TYPE", "ESTOP_WAIT_MARKER_LOST_EXIT_NONZERO_JOIN_PATH", "ESTOP_WAIT_MARKER_LOST_EXIT_NONZERO_NEW_ITEM",
    "ESTOP_WAIT_MARKER_LOST_EXIT_NONZERO_EMPTY", "ESTOP_WAIT_MARKER_LOST_EXIT_NONZERO_OTHER", "ESTOP_WAIT_MARKER_LOST_RUNNING", "ESTOP_WAIT_MARKER_LOST_EXIT_0",
    "ESTOP_WAIT_MARKER_LOST_NOT_SPAWNED", "ESTOP_WAIT_MARKER_LOST_SPAWN_ERROR", "ESTOP_WAIT_NO_MARKER_EXIT_NONZERO_ADD_TYPE", "ESTOP_WAIT_NO_MARKER_EXIT_NONZERO_JOIN_PATH",
    "ESTOP_WAIT_NO_MARKER_EXIT_NONZERO_NEW_ITEM", "ESTOP_WAIT_NO_MARKER_EXIT_NONZERO_EMPTY", "ESTOP_WAIT_NO_MARKER_EXIT_NONZERO_OTHER", "ESTOP_WAIT_NO_MARKER_RUNNING",
    "ESTOP_WAIT_NO_MARKER_EXIT_0", "ESTOP_WAIT_NO_MARKER_NOT_SPAWNED", "ESTOP_WAIT_NO_MARKER_SPAWN_ERROR", "ESTOP_WAIT_LIFECYCLE_UNKNOWN",
    "ESTOP_WAIT_MARKER_LOST_RUNNING_STDOUT_SILENT_TEMP_SAME", "ESTOP_WAIT_MARKER_LOST_RUNNING_STDOUT_SILENT_TEMP_DIFFER",
    "ESTOP_WAIT_MARKER_LOST_RUNNING_STDOUT_SEEN_TEMP_SAME", "ESTOP_WAIT_MARKER_LOST_RUNNING_STDOUT_SEEN_TEMP_DIFFER",
    "ESTOP_WAIT_NO_MARKER_RUNNING_STDOUT_SILENT_TEMP_SAME", "ESTOP_WAIT_NO_MARKER_RUNNING_STDOUT_SILENT_TEMP_DIFFER",
    "ESTOP_WAIT_NO_MARKER_RUNNING_STDOUT_SEEN_TEMP_SAME", "ESTOP_WAIT_NO_MARKER_RUNNING_STDOUT_SEEN_TEMP_DIFFER",
    "ESTOP_WAIT_NO_MARKER_RUNNING_SILENT_SAME_DIR_ABSENT", "ESTOP_WAIT_NO_MARKER_RUNNING_SILENT_SAME_DIR_PRESENT",
    "ESTOP_FIXTURE_NOT_ENTERED", "ESTOP_FIXTURE_ENTERED", "ESTOP_FIXTURE_BEFORE_DIR", "ESTOP_FIXTURE_DIR_EXISTED",
    "ESTOP_REALSCRIPT_STDOUT_SEEN", "ESTOP_REALSCRIPT_DIR_SILENT", "ESTOP_REALSCRIPT_EXITED_NO_DIR", "ESTOP_REALSCRIPT_NO_DIR_RUNNING",
    "ESTOP_SAMETEMP_DIR_LATE", "ESTOP_SAMETEMP_STDOUT_SEEN", "ESTOP_SAMETEMP_DIR_SILENT", "ESTOP_SAMETEMP_EXITED_NO_DIR", "ESTOP_SAMETEMP_NO_DIR_RUNNING",
    "ESTOP_READY_LATE_LT5S", "ESTOP_READY_LATE_5TO15S", "ESTOP_READY_LATE_15TO30S", "ESTOP_READY_LATE_30TO60S", "ESTOP_READY_LATE_60TO120S", "ESTOP_READY_LATE_GE120S",
    "ESTOP_DIR_LATE_LT5S", "ESTOP_DIR_LATE_5TO15S", "ESTOP_DIR_LATE_15TO30S", "ESTOP_DIR_LATE_30TO60S", "ESTOP_DIR_LATE_60TO120S", "ESTOP_DIR_LATE_GE120S"]
  for (const code of closed) assert.deepEqual(projectReceipt({ ...complete, codes: [code] }).codes, [code])
  assert.equal(projectReceipt({ ...complete, codes: ["NOT_A_CODE", "TASK_CONFIRM_REQUESTED_AT_5TO10S", "TOOL_EXCEPTION", "REACHED_TOOL_START", "RX_CONFIRM_REQUEST",
    "COMPANION_CRASH_UNCAUGHT", "EXN_SITE_VENDOR", "LOG_LAST", "TASK_CONFIRM_REQUESTED_AT_LT6S", "TOOL_RESULT", "TOOL_RESULT_NOT_A_CLASS", "TOOL_RESULT_lower",
    "ERROR_LEVEL", "ERROR_LEVEL_FATAL", "PANEL_TOOL_NAMED", "COCKPIT_PRESENT", "PANEL_CHAT", "PANEL_SETTINGS"] }).codes.length, 0)
})

const seen = (overrides = {}) => ({ frames: 120, confirmRequest: 1, toolStart: 1, toolResult: 0, chatError: 0, chatAborted: 0, taskCard: 3, taskAllow: 1, frameCard: 1, nonce: 0, turns: 150, answer: 0,
  confirmExpired: 0, confirmMismatch: 0, nonceRetry: 0, nonceLocked: 0, cockpit: 1, panelCard: 0, panelCardTool: 0, panelAllow: 0, panelChat: 1, panelSettings: 0, ...overrides })
const ran = (overrides = {}) => ({ toolStarted: true, confirmRequested: true, toolFinished: false, toolThrew: false, runAborted: false, turnHalted: false, ...overrides })

test("the companion's lines establish six facts for the marker's own chat, whichever lines were worth a slot", () => {
  const other = { tool_name: "list_tabs", tool_call_id: "call_other" }
  const log = [line(-500, "tool.start", computer), line(-500, "computer.read.confirm_requested"), line(200, "tool.start", other), line(300, "tool.finish", other),
    line(400, "tool.start", computer), line(500, "computer.read.confirm_requested"), line(600, "tool.finish", computer),
    line(700, "llm.tool_execution_exception", computer), line(800, "chat.abort")].join("\n")
  assert.deepEqual(companionFacts(log, SENT), ran({ toolFinished: true, toolThrew: true, runAborted: true }))
  // The general gate's request line counts for this call's tool only.
  const gate = [line(300, "security.confirmation.requested", { tool_name: "evaluate", tool_call_id: "call_x" }), line(400, "security.confirmation.requested", computer)]
  assert.equal(companionFacts([...gate, line(350, "security.confirmation.requested", { tool_name: "evaluate", tool_call_id: "call_x" })].join("\n"), SENT).confirmRequested, true)
  assert.equal(companionFacts(gate[0], SENT).confirmRequested, false)
  const before = [line(-500, "tool.start", computer), line(-400, "tool.finish", computer), line(-300, "chat.abort")].join("\n")
  assert.deepEqual(companionFacts(before, SENT), ran({ toolStarted: false, confirmRequested: false }))
  assert.deepEqual(companionFacts("", SENT), ran({ toolStarted: false, confirmRequested: false }))
  // A failed call graded so that the chat loop ends the turn is its own fact. A recoverable grade, or another tool's, is not a halt.
  const grades = [line(200, "tool.start", computer), line(46000, "tool.finish", { ...computer, error: "owned" })]
  const halted = { confirmRequested: false, toolFinished: true, turnHalted: true }
  assert.deepEqual(companionFacts([...grades, line(46100, "llm.error_classified", { ...computer, error_level: "non_recoverable", error: "owned" })].join("\n"), SENT), ran(halted))
  assert.deepEqual(companionFacts([...grades, line(46100, "llm.error_classified", { ...computer, error_level: "security", error: "owned" })].join("\n"), SENT), ran(halted))
  assert.deepEqual(companionFacts([...grades, line(46100, "llm.error_classified", { ...computer, error_level: "recoverable", error: "owned" })].join("\n"), SENT), ran({ confirmRequested: false, toolFinished: true }))
  assert.deepEqual(companionFacts([...grades, line(46100, "llm.error_classified", { ...other, error_level: "non_recoverable", error: "owned" })].join("\n"), SENT), ran({ confirmRequested: false, toolFinished: true }))
  assert.equal(/owned/.test(JSON.stringify(companionFacts([...grades, line(46100, "llm.error_classified", { ...computer, error_level: "non_recoverable", error: "owned" })].join("\n"), SENT))), false)
})

test("the script's sightings say what it saw; a companion line already read drops the sighting it explains", () => {
  // The task card was allowed, the socket carried a confirmation request, a frame card was found.
  assert.deepEqual(sightings(seen(), ran()), ["TASK_ALLOW_CLICKED", "RX_CONFIRM_SEEN", "FRAME_CARD_SEEN"])
  // The companion logged its request and frames arrived, yet none was a confirmation request: that absence is the finding.
  assert.deepEqual(sightings(seen({ confirmRequest: 0, taskAllow: 0, frameCard: 0 }), ran()), ["TASK_CARD_SEEN", "RX_CONFIRM_ABSENT"])
  // No card found once the call had begun. It says the script found none, not that none was shown.
  assert.deepEqual(sightings(seen({ taskCard: 0, taskAllow: 0, frameCard: 0 }), ran()), ["TASK_CARD_ABSENT", "RX_CONFIRM_SEEN"])
  assert.deepEqual(sightings(seen({ taskCard: 0, taskAllow: 0, frameCard: 0 }), ran({ toolStarted: false })), ["RX_CONFIRM_SEEN", "RX_TOOL_START"])
  // No frame observation at all: the absence is of the observation, never of a confirmation.
  assert.deepEqual(sightings(seen({ frames: 0, taskCard: 0, taskAllow: 0, frameCard: 0 }), ran()), ["TASK_CARD_ABSENT", "RX_FRAMES_ABSENT"])
  assert.deepEqual(sightings(seen({ frames: 0, confirmRequest: 0, frameCard: 0 }), ran()), ["TASK_ALLOW_CLICKED", "RX_FRAMES_ABSENT"])
  // A throw or a cancel the companion logged explains the frame; one it did not log keeps the script's own sighting.
  assert.deepEqual(sightings(seen({ chatError: 1, chatAborted: 1, frameCard: 0 }), ran({ toolThrew: true, runAborted: true })), ["TASK_ALLOW_CLICKED", "RX_CONFIRM_SEEN"])
  assert.deepEqual(sightings(seen({ chatError: 1, chatAborted: 1, frameCard: 0 }), ran()), ["RX_CHAT_ERROR", "RX_CHAT_ABORTED", "TASK_ALLOW_CLICKED", "RX_CONFIRM_SEEN"])
  // A grade the companion logged, one that ends the turn, explains the chat error as a throw does.
  assert.deepEqual(sightings(seen({ chatError: 1, frameCard: 0 }), ran({ turnHalted: true })), ["TASK_ALLOW_CLICKED", "RX_CONFIRM_SEEN"])
  // No card found, and what else there was: no cockpit page; a bar of another confirmation; allow buttons outside a bar of this call's own.
  const none = { taskCard: 0, taskAllow: 0, frameCard: 0 }
  assert.deepEqual(sightings(seen({ ...none, cockpit: 0, panelCard: 5, panelAllow: 3 }), ran()),
    ["TASK_CARD_ABSENT", "COCKPIT_ABSENT", "PANEL_CARD_OTHER", "PANEL_ALLOW_OTHER", "RX_CONFIRM_SEEN"])
  // A bar that named this call's tool without an allow button is its own page fact.
  assert.deepEqual(sightings(seen({ ...none, panelCard: 5, panelCardTool: 5 }), ran()), ["TASK_CARD_ABSENT", "PANEL_CARD_NO_ALLOW", "RX_CONFIRM_SEEN"])
  // The page census is taken only while no card was found, and says nothing about why.
  assert.deepEqual(sightings(seen({ cockpit: 0, panelCard: 5 }), ran()), ["TASK_ALLOW_CLICKED", "RX_CONFIRM_SEEN", "FRAME_CARD_SEEN"])
  assert.deepEqual(sightings(seen({ ...none, cockpit: 0, panelCard: 5 }), ran({ toolStarted: false })), ["RX_CONFIRM_SEEN", "RX_TOOL_START"])
  // The side panel was never in its chat view, and its settings were still open on some turns.
  assert.deepEqual(sightings(seen({ ...none, cockpit: 0, panelChat: 0, panelSettings: 4 }), ran()), ["TASK_CARD_ABSENT", "COCKPIT_ABSENT", "PANEL_NOT_CHAT", "PANEL_SETTINGS_OPEN", "RX_CONFIRM_SEEN"])
  // A result the socket carried that the companion never logged finishing.
  assert.deepEqual(sightings(seen({ toolResult: 1, frameCard: 0 }), ran()), ["TASK_ALLOW_CLICKED", "RX_CONFIRM_SEEN", "RX_TOOL_RESULT"])
  assert.deepEqual(sightings(seen({ toolResult: 1, frameCard: 0 }), ran({ toolFinished: true })), ["TASK_ALLOW_CLICKED", "RX_CONFIRM_SEEN"])
  // A locked nonce outranks its retries; a mismatch and an expired confirmation are each read before any card.
  assert.deepEqual(sightings(seen({ confirmMismatch: 1, nonceLocked: 1, nonceRetry: 3, confirmExpired: 2, nonce: 2, turns: 12, frameCard: 0 }), ran()),
    ["RX_CONFIRM_ORIGIN_MISMATCH", "RX_NONCE_LOCKED", "RX_CONFIRM_EXPIRED", "TASK_ALLOW_CLICKED", "RX_CONFIRM_SEEN", "NONCE_SEEN", "CHAT_LOOP_SLOW"])
  assert.deepEqual(sightings(seen({ nonceRetry: 1 }), ran()).slice(0, 1), ["RX_NONCE_RETRY"])
  assert.deepEqual(sightings(seen({ frameCard: 0 }), ran(), ["OCR_ZH_ABSENT"]), ["TASK_ALLOW_CLICKED", "RX_CONFIRM_SEEN", "OCR_ZH_ABSENT"])
  // Without the companion's lines nothing is assumed about them: a start the script saw is kept as its own sighting.
  assert.deepEqual(sightings(seen({ taskCard: 0, taskAllow: 0, frameCard: 0 }), NO_FACTS), ["RX_CONFIRM_SEEN", "RX_TOOL_START"])
  // An answer frame that left the socket is its own sighting, after the cards. It never says which answer.
  assert.deepEqual(sightings(seen({ frameCard: 0, answer: 2 }), ran()), ["TASK_ALLOW_CLICKED", "RX_CONFIRM_SEEN", "TX_CONFIRM_ANSWERED"])
  assert.deepEqual(sightings(seen({ frames: 0, taskCard: 0, taskAllow: 0, frameCard: 0, answer: 1 }), ran()), ["TASK_CARD_ABSENT", "RX_FRAMES_ABSENT", "TX_CONFIRM_ANSWERED"])
})

test("an emergency-stop refusal names which fixed init failure it was, and the path stays on the runner", () => {
  const wrap = reason => `host_computer refused: emergency-stop unavailable (${reason}). The computer-estop.ps1 helper must be running with a working hotkey.`
  assert.equal(estopInitCode(wrap("estop helper ready file missing (helper not running)")), "ESTOP_READY_MISSING")
  assert.equal(estopInitCode(wrap("estop helper ready file is corrupt")), "ESTOP_READY_CORRUPT")
  assert.equal(estopInitCode(wrap("estop helper reports hotkey registration failed")), "ESTOP_HOTKEY_FAILED")
  assert.equal(estopInitCode(wrap("estop helper process not running (pid 4242 dead; ready.json is a tombstone)")), "ESTOP_PROCESS_DEAD")
  assert.equal(estopInitCode(wrap("estop helper heartbeat stale (9000ms > 3000ms)")), "ESTOP_HEARTBEAT_STALE")
  assert.equal(estopInitCode(wrap("estop helper ready file missing (helper not running); computer-estop.ps1 not found at D:\\a\\_temp\\owned\\computer-estop.ps1")), "ESTOP_SCRIPT_MISSING")
  assert.equal(estopInitCode(wrap("spawn failed: ENOENT (script=D:\\a\\_temp\\owned\\computer-estop.ps1)")), "ESTOP_SPAWN_FAILED")
  assert.equal(estopInitCode(wrap("owned private reason")), "ESTOP_INIT_OTHER")
  // A missing marker now also names the wait and the child. The older missing sentence stays in the same refusal, and does not win.
  assert.equal(estopInitCode(wrap("estop helper ready file missing (helper not running); estop marker absent after wait and child still running")), "ESTOP_WAIT_NO_MARKER_RUNNING")
  assert.equal(estopInitCode(wrap("estop helper ready file missing (helper not running); estop marker absent after wait and child still running, stdout silent, temp same")), "ESTOP_WAIT_NO_MARKER_RUNNING_STDOUT_SILENT_TEMP_SAME")
  assert.equal(estopInitCode(wrap("estop helper ready file missing (helper not running); estop marker absent after wait and child still running, stdout silent, temp same, startup dir present")), "ESTOP_WAIT_NO_MARKER_RUNNING_SILENT_SAME_DIR_PRESENT")
  assert.equal(estopInitCode(wrap("estop helper ready file missing (helper not running); estop marker absent after wait and child still running, stdout silent, temp same, startup dir absent")), "ESTOP_WAIT_NO_MARKER_RUNNING_SILENT_SAME_DIR_ABSENT")
  assert.equal(estopStartupFixtureCode({ phase: "NOT_ENTERED", dirSeen: false }), "ESTOP_FIXTURE_NOT_ENTERED")
  assert.equal(estopStartupFixtureCode({ phase: "ENTERED", dirSeen: false }), "ESTOP_FIXTURE_ENTERED")
  assert.equal(estopStartupFixtureCode({ phase: "BEFORE_DIR", dirSeen: false }), "ESTOP_FIXTURE_BEFORE_DIR")
  assert.equal(estopStartupFixtureCode({ phase: "DIR_CREATED", dirSeen: false }), "ESTOP_FIXTURE_DIR_EXISTED")
  assert.equal(estopStartupFixtureCode({ phase: "ENTERED", dirSeen: true }), "ESTOP_FIXTURE_DIR_EXISTED")
  assert.equal(estopStartupFixtureCode({ phase: "D:\\Owned", dirSeen: false }), "")
  assert.equal(estopStartupFixtureCode({}), "")
  assert.equal(estopRealScriptCode({ stdoutSeen: true, dirSeen: true, exited: false }), "ESTOP_REALSCRIPT_STDOUT_SEEN")
  assert.equal(estopRealScriptCode({ stdoutSeen: false, dirSeen: true, exited: true }), "ESTOP_REALSCRIPT_DIR_SILENT")
  assert.equal(estopRealScriptCode({ stdoutSeen: false, dirSeen: false, exited: true }), "ESTOP_REALSCRIPT_EXITED_NO_DIR")
  assert.equal(estopRealScriptCode({ stdoutSeen: false, dirSeen: false, exited: false }), "ESTOP_REALSCRIPT_NO_DIR_RUNNING")
  assert.equal(estopRealScriptCode({ stdoutSeen: "D:\\Owned", dirSeen: false, exited: false }), "")
  assert.equal(estopRealScriptCode({}), "")
  assert.equal(estopSameTempCode({ late: true, stdoutSeen: false, dirSeen: true, exited: false }), "ESTOP_SAMETEMP_DIR_LATE")
  assert.equal(estopSameTempCode({ late: false, stdoutSeen: true, dirSeen: true, exited: false }), "ESTOP_SAMETEMP_STDOUT_SEEN")
  assert.equal(estopSameTempCode({ late: false, stdoutSeen: false, dirSeen: true, exited: true }), "ESTOP_SAMETEMP_DIR_SILENT")
  assert.equal(estopSameTempCode({ late: false, stdoutSeen: false, dirSeen: false, exited: true }), "ESTOP_SAMETEMP_EXITED_NO_DIR")
  assert.equal(estopSameTempCode({ late: false, stdoutSeen: false, dirSeen: false, exited: false }), "ESTOP_SAMETEMP_NO_DIR_RUNNING")
  assert.equal(estopSameTempCode({ late: "D:\\Owned", stdoutSeen: false, dirSeen: false, exited: false }), "")
  assert.equal(estopSameTempCode({}), "")
  assert.equal(estopLateCode(20000, 10000), "ESTOP_READY_LATE_15TO30S")
  assert.equal(estopLateCode(4999, -1), "ESTOP_READY_LATE_LT5S")
  assert.equal(estopLateCode(120000, 1000), "ESTOP_READY_LATE_GE120S")
  assert.equal(estopLateCode(-1, 45000), "ESTOP_DIR_LATE_30TO60S")
  assert.equal(estopLateCode(-1, -1), "")
  assert.equal(estopLateCode("D:\\Owned", -1), "")
  const kept = telling({ failure: "CHAT_REJECT", when: "FAILED_AT_GE120S", own: ["CHAT_REJECT", "ESTOP_DIR_LATE_30TO60S"], companion: ["TOKEN_ISSUED_AT_LT5S", "TOOL_FINISHED_AT_5TO15S", "TOOL_RESULT_EMERGENCY_STOP_UNAVAILABLE", "ESTOP_WAIT_NO_MARKER_RUNNING_SILENT_SAME_DIR_ABSENT"], seen: ["TASK_ALLOW_CLICKED", "RX_CONFIRM_SEEN"], ocr: ["OCR_ZH_ABSENT"] })
  assert.equal(kept.includes("ESTOP_DIR_LATE_30TO60S"), true)
  assert.equal(kept.includes("ESTOP_WAIT_NO_MARKER_RUNNING_SILENT_SAME_DIR_ABSENT"), true)
  assert.equal(kept.includes("D:"), false)
  assert.equal(estopInitCode(wrap("estop helper ready file missing (helper not running); estop marker absent after wait and child still running, stdout seen, temp differ")), "ESTOP_WAIT_NO_MARKER_RUNNING_STDOUT_SEEN_TEMP_DIFFER")
  assert.equal(estopInitCode(wrap("estop marker seen then absent after wait and child still running, stdout seen, temp same")), "ESTOP_WAIT_MARKER_LOST_RUNNING_STDOUT_SEEN_TEMP_SAME")
  assert.equal(estopInitCode(wrap("estop helper ready file missing (helper not running); estop marker seen then absent after wait and child exited 0")), "ESTOP_WAIT_MARKER_LOST_EXIT_0")
  assert.equal(estopInitCode(wrap("estop helper ready file missing (helper not running); estop marker absent after wait and child exited nonzero naming Add-Type")), "ESTOP_WAIT_NO_MARKER_EXIT_NONZERO_ADD_TYPE")
  assert.equal(estopInitCode(wrap("estop marker absent after wait and child lifecycle unknown")), "ESTOP_WAIT_LIFECYCLE_UNKNOWN")
  // The same words outside this refusal are not an init failure.
  assert.equal(estopInitCode("ready file missing"), "")
  assert.equal(estopInitCode("estop marker absent after wait and child still running"), "")
  const logged = [line(200, "tool.start", computer), line(8000, "tool.finish", { ...computer, success: false, error_code: "EMERGENCY_STOP_UNAVAILABLE",
    error: wrap("estop helper ready file missing (helper not running); computer-estop.ps1 not found at D:\\a\\_temp\\owned\\computer-estop.ps1") })]
  const codes = timeline(logged.join("\n"), SENT)
  assert.equal(codes.includes("TOOL_RESULT_EMERGENCY_STOP_UNAVAILABLE"), true)
  assert.equal(codes.includes("ESTOP_SCRIPT_MISSING"), true)
  assert.equal(/_temp|owned|4242|D:/.test(codes.join(" ")), false)
})

test("the recognizer-language answer is closed: absent, unknown, or nothing when installed; never the listing", () => {
  assert.equal(ocrLanguageCode('{"ok":true,"languages":["en-US"]}'), "OCR_ZH_ABSENT")
  assert.equal(ocrLanguageCode('{"ok":true,"languages":[]}\r\n'), "OCR_ZH_ABSENT")
  assert.equal(ocrLanguageCode('{"ok":true,"languages":["en-US","zh-Hans-CN"]}'), "")
  assert.equal(ocrLanguageCode('{"ok":true,"languages":["ZH-HANS"]}'), "")
  assert.equal(ocrLanguageCode('{"ok":true,"languages":"en-US"}'), "OCR_LANG_UNKNOWN")
  assert.equal(ocrLanguageCode(""), "OCR_LANG_UNKNOWN")
  assert.equal(ocrLanguageCode("OCRLANGMISSING: C:\\Owned\\zh-Hans"), "OCR_LANG_UNKNOWN")
  assert.equal(ocrLanguageCode(undefined), "OCR_LANG_UNKNOWN")
})

test("a failed run's reading is ordered by what names the divergence; the recognizer answer keeps the last slot", () => {
  const slow = ["ENUM_RETURNED_AT_30TO60S", "FRAME_RECOGNIZED_AT_60TO120S", "LOG_LAST_AT_60TO120S"]
  const cards = sightings(seen({ frameCard: 0 }), ran())
  assert.deepEqual(cards, ["TASK_ALLOW_CLICKED", "RX_CONFIRM_SEEN"])
  // A read that ran out of the loop: the stage, when the run failed counted from the marker, the furthest line, what the script saw, the slowest line, then the recognizer answer.
  const ranOut = { failure: "CHAT_REJECT", own: ["CHAT_REJECT"], companion: slow, seen: cards, ocr: ["OCR_ZH_ABSENT"] }
  assert.deepEqual(telling({ ...ranOut, when: failedAfter(120400) }),
    ["CHAT_REJECT", "FAILED_AT_GE120S", "FRAME_RECOGNIZED_AT_60TO120S", "TASK_ALLOW_CLICKED", "RX_CONFIRM_SEEN", "ENUM_RETURNED_AT_30TO60S", "LOG_LAST_AT_60TO120S", "OCR_ZH_ABSENT"])
  // Without an answer, and with no time of failure given, the slowest line and the last line of any kind keep the remaining places.
  assert.deepEqual(telling({ ...ranOut, ocr: [] }), ["CHAT_REJECT", "FRAME_RECOGNIZED_AT_60TO120S", "TASK_ALLOW_CLICKED", "RX_CONFIRM_SEEN", "ENUM_RETURNED_AT_30TO60S", "LOG_LAST_AT_60TO120S"])
  // A run that failed inside the loop says so by its time; the loop's own bound is 120 s.
  assert.equal(failedAfter(4300), "FAILED_AT_LT5S")
  assert.equal(failedAfter(9000), "FAILED_AT_5TO15S")
  assert.equal(failedAfter(119999), "FAILED_AT_60TO120S")
  assert.equal(failedAfter(120000), "FAILED_AT_GE120S")
  // A throw the companion logged comes before what the script saw of the cards, and explains the chat error.
  const threw = ["TASK_CONFIRM_REQUESTED_AT_LT5S", "TOOL_EXCEPTION_AT_LT5S", "EXN_TYPE_COMPUTER", "EXN_SITE_READONLY_SESSION", "LOG_LAST_AT_LT5S"]
  assert.deepEqual(telling({ failure: "REVOKE", when: failedAfter(3000), companion: threw, seen: ["TASK_CARD_ABSENT", "RX_CHAT_ERROR"] }),
    ["REVOKE", "FAILED_AT_LT5S", "TOOL_EXCEPTION_AT_LT5S", "EXN_TYPE_COMPUTER", "EXN_SITE_READONLY_SESSION", "TASK_CONFIRM_REQUESTED_AT_LT5S", "TASK_CARD_ABSENT", "RX_CHAT_ERROR", "LOG_LAST_AT_LT5S"])
  // A fatal exit and a cancelled run are read before any line; the outcome class keeps its place.
  const crashed = ["COMPANION_CRASH_UNCAUGHT_AT_5TO15S", "CRASH_KIND_ENOENT", "LOG_SILENT"]
  assert.deepEqual(telling({ failure: "CHAT_ALLOW", own: ["OCR_LANGUAGE_MISSING"], companion: crashed, seen: [], ocr: ["OCR_LANG_UNKNOWN"] }),
    ["CHAT_ALLOW", "OCR_LANGUAGE_MISSING", "COMPANION_CRASH_UNCAUGHT_AT_5TO15S", "CRASH_KIND_ENOENT", "LOG_SILENT", "OCR_LANG_UNKNOWN"])
  assert.deepEqual(telling({ failure: "CHAT_REJECT", companion: ["TASK_CONFIRM_REQUESTED_AT_LT5S", "RUN_ABORTED_AT_30TO60S", "LOG_LAST_AT_30TO60S"], seen: ["RX_CHAT_ABORTED", "NONCE_SEEN"] }),
    ["CHAT_REJECT", "RUN_ABORTED_AT_30TO60S", "TASK_CONFIRM_REQUESTED_AT_LT5S", "RX_CHAT_ABORTED", "LOG_LAST_AT_30TO60S", "NONCE_SEEN"])
  // A call that returned its result only after the loop: when it returned follows the line it reached.
  assert.deepEqual(telling({ failure: "CHAT_REJECT", when: failedAfter(120900), companion: ["FRAME_SEND_AUTHORIZED_AT_GE120S", "TOOL_FINISHED_AT_GE120S", "LOG_LAST_AT_GE120S"],
    seen: ["TASK_ALLOW_CLICKED", "RX_CONFIRM_SEEN"] }),
    ["CHAT_REJECT", "FAILED_AT_GE120S", "FRAME_SEND_AUTHORIZED_AT_GE120S", "TOOL_FINISHED_AT_GE120S", "TASK_ALLOW_CLICKED", "RX_CONFIRM_SEEN", "LOG_LAST_AT_GE120S"])
  // A call that returned a failure and ended the turn: the line it reached, when it returned and what, what the script found of the card,
  // then the grade the chat loop gave it. The last line of any kind loses its place to the recognizer answer.
  const missed = ["TASK_CONFIRM_REQUESTED_AT_LT5S", "TOOL_FINISHED_AT_30TO60S", "TOOL_RESULT_CONFIRM_MISSED", "ERROR_LEVEL_NON_RECOVERABLE", "LOG_LAST_AT_30TO60S"]
  assert.deepEqual(telling({ failure: "CHAT_REJECT", when: failedAfter(120400), companion: missed, seen: ["TASK_CARD_ABSENT", "COCKPIT_ABSENT", "RX_CONFIRM_SEEN"], ocr: ["OCR_ZH_ABSENT"] }),
    ["CHAT_REJECT", "FAILED_AT_GE120S", "TASK_CONFIRM_REQUESTED_AT_LT5S", "TOOL_FINISHED_AT_30TO60S", "TOOL_RESULT_CONFIRM_MISSED", "TASK_CARD_ABSENT", "COCKPIT_ABSENT", "RX_CONFIRM_SEEN", "OCR_ZH_ABSENT"])
  // A class the read already named is not displaced by the same answer twice.
  assert.deepEqual(telling({ failure: "OCR_LANGUAGE_MISSING", own: ["OCR_LANGUAGE_MISSING"], companion: [], seen: [], ocr: ["OCR_ZH_ABSENT"] }),
    ["OCR_LANGUAGE_MISSING", "OCR_ZH_ABSENT"])
  assert.deepEqual(projectReceipt({ stage: "CHAT_REJECT", codes: telling({ ...ranOut, when: failedAfter(120400) }) }).codes,
    ["CHAT_REJECT", "FAILED_AT_GE120S", "FRAME_RECOGNIZED_AT_60TO120S", "TASK_ALLOW_CLICKED", "RX_CONFIRM_SEEN", "ENUM_RETURNED_AT_30TO60S", "LOG_LAST_AT_60TO120S", "OCR_ZH_ABSENT"])
})

test("a failed run reads the companion's log and crash file into closed codes only, each run shape told apart", () => {
  const read = [line(200, "tool.start", computer), line(400, "computer.read.confirm_requested"), line(900, "computer.read.token_issued", { reused: false }),
    line(1500, "computer.window.enumerated", { taskId: "owned-task", windows: 1 }), line(2600, "computer.task.started", { taskId: "owned-task", app: "win.app.owned", hwnd: 12345, budget: 15 }),
    line(3800, "computer.read.captured", { taskId: "owned-task", seq: 1, action: "screenshot" }), line(5100, "computer.read.recognized", { taskId: "owned-task", seq: 1 }),
    line(90000, "ws.client_disconnected", { close_status: 1006, origin: "chrome-extension://owned" })]
  const log = read.join("\n")
  const quiet = { frames: 210, confirmRequest: 2, toolStart: 1, taskCard: 3, taskAllow: 1, turns: 210, cockpit: 1 }
  // The read reached its recognized frame, then the panel socket was lost. No recognizer answer here.
  const lost = failedReading({ failure: "CHAT_REJECT", when: failedAfter(120400), sinceMs: SENT, counts: quiet, own: ["CHAT_REJECT"], logText: log, crashText: "" })
  assert.deepEqual(lost, ["CHAT_REJECT", "FAILED_AT_GE120S", "RUN_ABORTED_AT_60TO120S", "FRAME_RECOGNIZED_AT_5TO15S", "TASK_ALLOW_CLICKED", "RX_CONFIRM_SEEN", "LOG_LAST_AT_60TO120S"])
  // With the recognizer answer the ninth place is its own.
  assert.deepEqual(failedReading({ failure: "CHAT_REJECT", when: failedAfter(120400), sinceMs: SENT, counts: quiet, own: [], ocr: ["OCR_ZH_ABSENT"], logText: log }),
    ["CHAT_REJECT", "FAILED_AT_GE120S", "RUN_ABORTED_AT_60TO120S", "FRAME_RECOGNIZED_AT_5TO15S", "TASK_ALLOW_CLICKED", "RX_CONFIRM_SEEN", "LOG_LAST_AT_60TO120S", "OCR_ZH_ABSENT"])
  // Nothing after the recognized frame: the loss is between that line and the per-frame request.
  const stalled = failedReading({ failure: "CHAT_REJECT", when: failedAfter(120400), sinceMs: SENT, counts: quiet, ocr: ["OCR_ZH_ABSENT"], logText: read.slice(0, 7).join("\n") })
  assert.deepEqual(stalled, ["CHAT_REJECT", "FAILED_AT_GE120S", "FRAME_RECOGNIZED_AT_5TO15S", "TASK_ALLOW_CLICKED", "RX_CONFIRM_SEEN", "LOG_LAST_AT_5TO15S", "OCR_ZH_ABSENT"])
  // The companion logged its request and the socket carried it, yet the script found no card, on a page with no cockpit and no bar of its own.
  const requested = [line(200, "tool.start", computer), line(300, "computer.read.confirm_requested")]
  const noCard = { frames: 80, confirmRequest: 1, toolStart: 1, taskCard: 0, taskAllow: 0, turns: 200, cockpit: 0, panelCard: 0, panelChat: 1 }
  assert.deepEqual(failedReading({ failure: "CHAT_REJECT", when: failedAfter(120400), sinceMs: SENT, counts: noCard, ocr: ["OCR_LANG_UNKNOWN"], logText: requested.join("\n") }),
    ["CHAT_REJECT", "FAILED_AT_GE120S", "TASK_CONFIRM_REQUESTED_AT_LT5S", "TASK_CARD_ABSENT", "COCKPIT_ABSENT", "RX_CONFIRM_SEEN", "LOG_LAST_AT_LT5S", "OCR_LANG_UNKNOWN"])
  // The side panel was not in its chat view, and its settings were open on some turns.
  assert.deepEqual(failedReading({ failure: "CHAT_REJECT", when: failedAfter(120400), sinceMs: SENT, counts: { ...noCard, panelChat: 0, panelSettings: 3 }, logText: requested.join("\n") }),
    ["CHAT_REJECT", "FAILED_AT_GE120S", "TASK_CONFIRM_REQUESTED_AT_LT5S", "TASK_CARD_ABSENT", "COCKPIT_ABSENT", "PANEL_NOT_CHAT", "PANEL_SETTINGS_OPEN", "RX_CONFIRM_SEEN", "LOG_LAST_AT_LT5S"])
  // A bar of another confirmation was on the side panel while no card of this call's was found.
  assert.deepEqual(failedReading({ failure: "CHAT_REJECT", when: failedAfter(120400), sinceMs: SENT, counts: { ...noCard, cockpit: 1, panelCard: 6, panelAllow: 6 }, logText: requested.join("\n") }),
    ["CHAT_REJECT", "FAILED_AT_GE120S", "TASK_CONFIRM_REQUESTED_AT_LT5S", "TASK_CARD_ABSENT", "PANEL_CARD_OTHER", "PANEL_ALLOW_OTHER", "RX_CONFIRM_SEEN", "LOG_LAST_AT_LT5S"])
  // The request ran out of its window: the call returned that failure, the chat loop graded it as one that ends the turn,
  // and the chat error the script saw is not told twice. The grade loses the ninth place to the recognizer answer.
  const missed = [line(200, "tool.start", computer), line(300, "computer.read.confirm_requested"),
    line(45400, "tool.finish", { ...computer, success: false, error: "computer: readonly human origin confirmation required" }),
    line(45500, "llm.error_classified", { ...computer, error_level: "non_recoverable", error: "owned private text" }), line(45600, "llm.chat_done", { thread_id: "owned" })]
  const waited = { frames: 60, confirmRequest: 1, toolStart: 1, taskCard: 0, taskAllow: 0, turns: 95, chatError: 1, cockpit: 1, panelChat: 1 }
  assert.deepEqual(failedReading({ failure: "CHAT_REJECT", when: failedAfter(120400), sinceMs: SENT, counts: waited, logText: missed.join("\n") }),
    ["CHAT_REJECT", "FAILED_AT_GE120S", "TASK_CONFIRM_REQUESTED_AT_LT5S", "TOOL_FINISHED_AT_30TO60S", "TOOL_RESULT_CONFIRM_MISSED", "TASK_CARD_ABSENT", "RX_CONFIRM_SEEN",
      "ERROR_LEVEL_NON_RECOVERABLE", "LOG_LAST_AT_30TO60S"])
  assert.deepEqual(failedReading({ failure: "CHAT_REJECT", when: failedAfter(120400), sinceMs: SENT, counts: waited, ocr: ["OCR_ZH_ABSENT"], logText: missed.join("\n") }),
    ["CHAT_REJECT", "FAILED_AT_GE120S", "TASK_CONFIRM_REQUESTED_AT_LT5S", "TOOL_FINISHED_AT_30TO60S", "TOOL_RESULT_CONFIRM_MISSED", "TASK_CARD_ABSENT", "RX_CONFIRM_SEEN",
      "ERROR_LEVEL_NON_RECOVERABLE", "OCR_ZH_ABSENT"])
  // The script allowed the task card and the socket carried the answer; the companion wrote no token line.
  const noToken = { ...noCard, cockpit: 1, taskCard: 4, taskAllow: 2, answer: 2 }
  assert.deepEqual(failedReading({ failure: "CHAT_REJECT", when: failedAfter(120400), sinceMs: SENT, counts: noToken, ocr: [], logText: requested.join("\n") }),
    ["CHAT_REJECT", "FAILED_AT_GE120S", "TASK_CONFIRM_REQUESTED_AT_LT5S", "TASK_ALLOW_CLICKED", "RX_CONFIRM_SEEN", "TX_CONFIRM_ANSWERED", "LOG_LAST_AT_LT5S"])
  // A throw past the result path.
  const stack = "ComputerError: owned private text\n    at ComputerReadConnection.assertCurrent (C:\\owned\\dist\\computer\\readonly-session.js:120:48)"
  const threw = failedReading({ failure: "REVOKE", when: failedAfter(3000), sinceMs: SENT, counts: { frames: 10, toolStart: 1, chatError: 1, turns: 9, cockpit: 1, panelChat: 1 },
    logText: [line(200, "tool.start", computer), line(2900, "llm.tool_execution_exception", { ...computer, error: "owned private text", stack })].join("\n") })
  assert.deepEqual(threw, ["REVOKE", "FAILED_AT_LT5S", "TOOL_EXCEPTION_AT_LT5S", "EXN_TYPE_COMPUTER", "EXN_SITE_READONLY_SESSION", "TOOL_START_AT_LT5S", "TASK_CARD_ABSENT",
    "LOG_LAST_AT_LT5S", "CHAT_LOOP_SLOW"])
  assert.deepEqual(projectReceipt({ stage: "REVOKE", codes: threw }).codes, threw)
  // A fatal exit: its label, when and kind; a silent log; no frame observation.
  const ts = offset => new Date(SENT + offset).toISOString()
  const crashed = failedReading({ failure: "CHAT_ALLOW", sinceMs: SENT, counts: {}, exited: true,
    logText: line(-500, "tool.start", computer), crashText: `[${ts(7000)}] uncaughtException: TypeError: owned private text\r\n    at owned` })
  assert.deepEqual(crashed, ["CHAT_ALLOW", "COMPANION_CRASH_UNCAUGHT_AT_5TO15S", "CRASH_KIND_TYPEERROR", "LOG_SILENT", "RX_FRAMES_ABSENT"])
  // An exit that left no fatal line of its own, and nothing claimed before any marker.
  assert.deepEqual(failedReading({ failure: "CHAT_REJECT", sinceMs: SENT, counts: { frames: 40, toolStart: 1, cockpit: 1, panelChat: 1 }, exited: true, logText: line(200, "tool.start", computer) }),
    ["CHAT_REJECT", "COMPANION_EXITED", "TOOL_START_AT_LT5S", "TASK_CARD_ABSENT", "LOG_LAST_AT_LT5S"])
  assert.deepEqual(failedReading({ failure: "PANEL", exited: true, logText: requested.join("\n") }), ["PANEL", "COMPANION_EXITED"])
  // Nothing read from the runner reaches the receipt beyond these codes.
  const receipt = projectReceipt({ stage: "REVOKE", codes: [...threw, ...crashed, ...lost] })
  assert.equal(/owned|private|readonly-session\.js|120:48|12345|win\.app|chrome-extension/i.test(JSON.stringify(receipt.codes)), false)
  assert.equal(/owned-task|owned private|readonly-session\.js|120:48|12345|win\.app|chrome-extension:\/\/|close_status/i.test(JSON.stringify(receipt)), false)
})
