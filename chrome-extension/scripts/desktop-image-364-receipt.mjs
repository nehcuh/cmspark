// #364 receipt. Counts, fixed markers and summaries only — never pixels, keys or paths.
const CODES = [
  "DESKTOP_DENIED", "INTEGRITY_LEVEL_DENIED", "COMPUTER_WINDOW_ABSENT", "APP_NOT_WHITELISTED",
  "CAPTURE_FAILED", "BIOMETRIC_DENIED", "HELLO_UNAVAILABLE", "COMPUTER_DISABLED", "PORT_BUSY",
  "EXTENSION_NOT_LOADED", "CHROME_MISSING", "CFT_UNAVAILABLE", "SAVE_DISABLED", "COMPOSER_DISABLED", "TOOL_NOT_OFFERED",
  "APP_COORDINATE_DENIED", "APP_COORDINATE_STRUCTURAL", "COMPUTER_TASK_BUSY", "RATE_LIMITED", "DESKTOP_CONFIRMATION_UNAVAILABLE", "CONFIRM_MISSED", "HWND_NOT_OWNED", "HWND_DEAD",
  "OBSERVATION_OCCLUDED", "OBSERVATION_PARTIAL", "OBSERVATION_UNKNOWN", "NO_OBSERVATION", "INSPECT_ABSENT", "TOOL_TEXT_UNCLASSIFIED",
  "EMERGENCY_STOP_UNAVAILABLE", "EMERGENCY_STOP_LOST", "OCR_LANGUAGE_MISSING", "OCR_FAILED", "COMPUTER_INPUT_INVALID", "SECURITY_TOKEN_INVALID", "DESKTOP_SESSION_STALE", "TASK_ABORTED", "CONFIRMATION_UNAVAILABLE", "APP_WINDOW_NOT_FOUND", "APP_EXE_DRIFT",
  "OUT_OF_BOUNDS", "CLICK_OCCLUDED", "COMPANION_UI_CLICK_DENIED", "FOCUS_LOST", "FOREGROUND_RAISE_FAILED", "ELEMENT_NOT_FOUND", "STALE_SCREENSHOT", "DANGER_HARD_DENY", "DANGER_DENIED_BY_USER", "DIALOG_PAUSED_DENIED", "BUDGET_DENIED", "UNCROSS_DENIED", "TYPE_TEXT_NOT_CONFIRMED", "TYPE_TEXT_TOO_LONG", "TYPE_NO_EFFECT", "SEND_NO_EFFECT", "INJECT_FAILED", "EVIDENCE_ERROR", "L2_ADMISSION_TIMEOUT", "CU_FOCUS_LEASE_QUEUED",
  "THREW_UNCODED", "TOKEN_REQUIRED", "CONFIRM_DENIED", "CONFIRM_UNAVAILABLE", "CONFIRM_DISCONNECT", "CONFIRM_CANCELLED", "ADMISSION_CANCELLED", "BODY_SHRUNK",
  "NONCE_UNREADABLE", "PREVIEW_MISMATCH", "AUDIT_MISMATCH", "CONFIRM_NOT_RESTORED",
  "FIXTURE_HELPER_MISSING", "WINDOW_BUILD", "PANEL", "PAIRING", "MODEL", "COORDINATE", "APP",
  "CHAT_REJECT", "CHAT_ALLOW", "REVOKE", "TIMEOUT", "EVAL", "RECEIVER", "DAEMON", "BROWSER", "PREFLIGHT",
]

function scrub(value) {
  return String(value ?? "")
    .replace(/[a-f0-9]{32,}/gi, "[redacted]")
    .replace(/fixture-key-364/g, "[key]")
    .replace(/[A-Za-z]:\\[^\s"]+/g, "[path]")
    .replace(/\/(?:[\w.-]+\/)+[\w.-]+/g, "[path]")
    .slice(0, 160)
}

function sha(value) {
  return typeof value === "string" && /^[a-f0-9]{40}$/.test(value) ? value : null
}

function num(value) {
  return Number.isInteger(value) && value >= 0 && value < 1000 ? value : null
}

const COMPILERS = ["UNAVAILABLE", "REFERENCE", "BINARY", "REUSE", "COMPILE", "TIMEOUT"]
const PHASES = ["SETUP", "SHOW_DIALOG", "CONTENT_RENDERED", "CONTROL", "UNKNOWN"]
const EXTENSION_PAGES = ["OPEN", "FAILED"]
const EXTENSION_WORKERS = ["RUNNING", "STARTED", "ABSENT", "REGISTER_FAILED", "MISSING"]
const EXTENSION_REASONS = ["USER", "PERMISSIONS", "RELOAD", "REQUIREMENT", "WIPEOUT", "SYNC", "NOT_VERIFIED", "GREYLIST", "CORRUPTED", "REMOTE", "EXTERNAL", "POLICY_UPDATE", "CUSTODIAN", "POLICY", "REINSTALL", "OTHER"]
const BROWSER_SUPPLY = ["HTTP", "SIZE", "HASH", "LIST", "EXTRACT", "VERSION"]
const TOOL_CLASSES = ["CONFIRM_MISSED", "OBSERVATION_OCCLUDED", "OBSERVATION_PARTIAL", "OBSERVATION_UNKNOWN", "NO_OBSERVATION", "INSPECT_ABSENT", "TOOL_TEXT_UNCLASSIFIED",
  "DESKTOP_DENIED", "INTEGRITY_LEVEL_DENIED", "COMPUTER_WINDOW_ABSENT", "APP_NOT_WHITELISTED", "CAPTURE_FAILED", "BIOMETRIC_DENIED", "HELLO_UNAVAILABLE", "COMPUTER_DISABLED",
  "APP_COORDINATE_DENIED", "APP_COORDINATE_STRUCTURAL", "COMPUTER_TASK_BUSY", "RATE_LIMITED", "DESKTOP_CONFIRMATION_UNAVAILABLE", "HWND_NOT_OWNED", "HWND_DEAD",
  "EMERGENCY_STOP_UNAVAILABLE", "EMERGENCY_STOP_LOST", "OCR_LANGUAGE_MISSING", "OCR_FAILED", "COMPUTER_INPUT_INVALID", "SECURITY_TOKEN_INVALID", "DESKTOP_SESSION_STALE", "TASK_ABORTED", "CONFIRMATION_UNAVAILABLE", "APP_WINDOW_NOT_FOUND", "APP_EXE_DRIFT",
  "OUT_OF_BOUNDS", "CLICK_OCCLUDED", "COMPANION_UI_CLICK_DENIED", "FOCUS_LOST", "FOREGROUND_RAISE_FAILED", "ELEMENT_NOT_FOUND", "STALE_SCREENSHOT", "DANGER_HARD_DENY", "DANGER_DENIED_BY_USER", "DIALOG_PAUSED_DENIED", "BUDGET_DENIED", "UNCROSS_DENIED", "TYPE_TEXT_NOT_CONFIRMED", "TYPE_TEXT_TOO_LONG", "TYPE_NO_EFFECT", "SEND_NO_EFFECT", "INJECT_FAILED", "EVIDENCE_ERROR", "L2_ADMISSION_TIMEOUT", "CU_FOCUS_LEASE_QUEUED",
  "THREW_UNCODED", "TOKEN_REQUIRED", "CONFIRM_DENIED", "CONFIRM_UNAVAILABLE", "CONFIRM_DISCONNECT", "CONFIRM_CANCELLED", "ADMISSION_CANCELLED", "BODY_SHRUNK"]
const OBSERVATION_MARK = {
  "[host observation: occluded;": "OBSERVATION_OCCLUDED",
  "[host observation: partial;": "OBSERVATION_PARTIAL",
  "[host observation: unknown;": "OBSERVATION_UNKNOWN",
}

function quotedCode(body, key) {
  const match = body.match(new RegExp(`"${key}"\\s*:\\s*"([A-Z][A-Z0-9_]{0,48})"`))
  return match && TOOL_CLASSES.includes(match[1]) ? match[1] : ""
}

/** Closed class of a tool-role follow-up. The text itself is never returned. */
export function classifyToolFollowup(text) {
  const body = typeof text === "string" ? text : ""
  if (!body) return ""
  if (body.includes("User confirmation timed out.") || body.includes("readonly human origin confirmation required")) return "CONFIRM_MISSED"
  // A typed code is the failure reason. The Windows failure envelope also
  // adds an unknown observation notice when no frame was stored; that notice
  // must not hide the code. A sentence-only error still falls through.
  const coded = quotedCode(body, "error_code") || quotedCode(body, "errorCode") || quotedCode(body, "error")
  if (coded) return coded
  for (const mark of Object.keys(OBSERVATION_MARK)) {
    if (body.includes(mark)) return OBSERVATION_MARK[mark]
  }
  if (body.includes("[No model observation. Use describe for local window text.]")) return "NO_OBSERVATION"
  // Windows screenshot without inspectDesktop. The no-observation sentence is
  // appended only after the inspector is attached, so this sentence alone is
  // a different branch from a missed per-frame confirmation.
  if (body.includes("[host screenshot; untrusted content]")) return "INSPECT_ABSENT"
  // Returns that never carry a closed code or an observation marker. The
  // success screenshot and the Windows typed failure both have a marker, so
  // these prefixes are earlier branches. The text after the prefix is not a class.
  const uncoded = [
    ["host_computer error:", "THREW_UNCODED"],
    ["host_computer requires L2 security_token confirmation", "TOKEN_REQUIRED"],
    ["User denied execution.", "CONFIRM_DENIED"],
    ["User confirmation is unavailable.", "CONFIRM_UNAVAILABLE"],
    ["WebSocket disconnected before confirmation.", "CONFIRM_DISCONNECT"],
    ["Tool confirmation cancelled", "CONFIRM_CANCELLED"],
    ["Tool call cancelled during admission", "ADMISSION_CANCELLED"],
    ["[host_computer: len=", "BODY_SHRUNK"],
    ["[host_computer: outcome redacted len=", "BODY_SHRUNK"],
  ].find(([prefix]) => body.includes(prefix))
  if (uncoded) return uncoded[1]
  const code = TOOL_CLASSES.find(item => item !== "CONFIRM_MISSED" && item !== "NO_OBSERVATION" && item !== "TOOL_TEXT_UNCLASSIFIED" && !item.startsWith("OBSERVATION_") && body.includes(item))
  return code || "TOOL_TEXT_UNCLASSIFIED"
}
const PAIRING = ["FORM", "VALUE", "SUBMIT", "EMPTY", "REJECTED", "PAIRED", "CONNECTED", "SYNC"]
const GATES = ["SOCKET", "TAB", "TARGET"]
function projectExtension(value = {}) {
  const source = value && typeof value === "object" ? value : {}
  return {
    installed: source.installed === true ? true : source.installed === false ? false : null,
    page: EXTENSION_PAGES.includes(source.page) ? source.page : null,
    worker: EXTENSION_WORKERS.includes(source.worker) ? source.worker : null,
    reason: EXTENSION_REASONS.includes(source.reason) ? source.reason : null,
  }
}
function projectBrowser(value = {}) {
  const source = value && typeof value === "object" ? value : {}
  return {
    spawned: source.spawned === true,
    alive: source.alive === true ? true : source.alive === false ? false : null,
    exitCode: Number.isInteger(source.exitCode) && source.exitCode >= 0 && source.exitCode <= 255 ? source.exitCode : null,
    portReady: source.portReady === true,
    product: source.product === "chrome-for-testing" ? "chrome-for-testing" : null,
    versionMatch: source.versionMatch === true,
    supply: BROWSER_SUPPLY.includes(source.supply) ? source.supply : null,
  }
}
function projectWindow(value = {}) {
  const source = value && typeof value === "object" ? value : {}
  return {
    compiler: COMPILERS.includes(source.compiler) ? source.compiler : null,
    spawned: source.spawned === true,
    alive: source.alive === true ? true : source.alive === false ? false : null,
    exitCode: Number.isInteger(source.exitCode) && source.exitCode >= 0 && source.exitCode <= 255 ? source.exitCode : null,
    ready: source.ready === true,
    readyMark: ["ABSENT", "PARSE", "PID", "MATCH"].includes(source.readyMark) ? source.readyMark : null,
    phase: PHASES.includes(source.phase) ? source.phase : null,
  }
}

export function projectReceipt(facts = {}) {
  const counts = facts.counts ?? {}
  const audit = facts.audit ?? {}
  const model = facts.model ?? {}
  const projected = {
    schema: 1,
    issue: 364,
    stage: typeof facts.stage === "string" && /^[A-Z0-9_]{1,40}$/.test(facts.stage) ? facts.stage : "PREFLIGHT",
    head: sha(facts.head),
    base: sha(facts.base),
    run: typeof facts.run === "string" && /^[0-9]{1,12}$/.test(facts.run) ? facts.run : null,
    attempt: typeof facts.attempt === "string" && /^[0-9]{1,3}$/.test(facts.attempt) ? facts.attempt : null,
    runner: facts.runner === "Windows" ? "Windows" : null,
    windowReady: facts.windowReady === true,
    window: projectWindow(facts.window),
    browser: projectBrowser(facts.browser),
    extension: projectExtension(facts.extension),
    pairing: PAIRING.includes(facts.pairing) ? facts.pairing : null,
    gate: GATES.includes(facts.gate) ? facts.gate : null,
    counts: {
      before: num(counts.before),
      afterReject: num(counts.afterReject),
      afterAllow: num(counts.afterAllow),
      afterRevoke: num(counts.afterRevoke),
      afterRestored: num(counts.afterRestored),
    },
    audit: {
      afterReject: num(audit.afterReject),
      afterAllow: num(audit.afterAllow),
      hostLoopback: audit.hostLoopback === true,
      pixels: audit.pixels === true,
      key: audit.key === true,
    },
    previewMatch: facts.previewMatch === true,
    retentionShown: facts.retentionShown === true,
    targetShown: facts.targetShown === true,
    loopbackShown: facts.loopbackShown === true,
    confirmRestored: facts.confirmRestored === true,
    previewBytes: num(facts.previewBytes),
    receivedBytes: num(facts.receivedBytes),
    model: {
      vision: num(model.vision),
      tool: num(model.tool),
      idle: num(model.idle),
      follow: num(model.follow),
    },
    toolClass: TOOL_CLASSES.includes(facts.toolClass) ? facts.toolClass : null,
    standins: ["loopback-model", "owned-wpf-window"],
    real: ["settings-pairing", "ordinary-chat", "cockpit-confirmation", "window-capture"],
    codes: Array.isArray(facts.codes) ? facts.codes.filter(code => CODES.includes(code)).slice(0, 6) : [],
    detail: scrub(facts.detail),
  }
  projected.passed = projected.stage === "COMPLETE"
    && projected.counts.before === 0
    && projected.counts.afterReject === 0
    && projected.counts.afterAllow === 1
    && projected.counts.afterRevoke === 1
    && projected.counts.afterRestored === 1
    && projected.audit.afterReject === 0
    && projected.audit.afterAllow === 1
    && projected.audit.hostLoopback === true
    && projected.audit.pixels === false
    && projected.audit.key === false
    && projected.previewMatch === true
    && projected.retentionShown === true
    && projected.targetShown === true
    && projected.loopbackShown === true
    && projected.confirmRestored === true
    && projected.windowReady === true
    && projected.browser.product === "chrome-for-testing"
    && projected.browser.versionMatch === true
    && facts.skip !== true
  return projected
}
