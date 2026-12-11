// #364 receipt. Counts, fixed markers and summaries only — never pixels, keys or paths.

/** Whole seconds after the chat marker was sent, as closed ranges. */
const RANGES = [[5, "LT5S"], [15, "5TO15S"], [30, "15TO30S"], [60, "30TO60S"], [120, "60TO120S"], [Infinity, "GE120S"]]
function rangeOf(ms) {
  const seconds = Math.max(0, ms) / 1000
  for (const [limit, name] of RANGES) if (seconds < limit) return name
  return RANGES[RANGES.length - 1][1]
}
const timed = (name, ms) => `${name}_AT_${rangeOf(ms)}`

/**
 * Lines the companion writes for one ordinary-chat window read, in the order
 * the code reaches them, in either admission path: the read admission of an
 * ordinary chat, or the general gate. A level with two names has two ways
 * onward, or an outcome that continued and one that did not; the first written
 * wins. A fourth element means the line counts only when it names this call's
 * own tool. A line says the code reached it. It is never an answer to a
 * dialog, a click, or a refusal.
 */
const LINES = [
  [0, "tool.start", "TOOL_START", true],
  [1, "computer.read.confirm_requested", "TASK_CONFIRM_REQUESTED"],
  [1, "security.confirmation.requested", "TASK_CONFIRM_REQUESTED", true],
  [2, "computer.read.token_issued", "TOKEN_ISSUED"],
  [2, "security.confirmation.approved", "TASK_ANSWER_APPROVED", true],
  [2, "security.confirmation.denied", "TASK_ANSWER_DENIED", true],
  [3, "computer.window.enumerated", "ENUM_RETURNED"],
  [4, "computer.uia.probed", "UIA_PROBED"],
  [4, "computer.uia.probe_failed", "UIA_PROBE_FAILED"],
  [5, "computer.uia.watch_started", "UIA_WATCH_STARTED"],
  [5, "computer.uia.watch_failed", "UIA_WATCH_FAILED"],
  [6, "computer.task.started", "TASK_STARTED"],
  [7, "computer.read.captured", "FRAME_CAPTURED"],
  [8, "computer.read.recognized", "FRAME_RECOGNIZED"],
  [9, "computer.desktop_image.confirm_requested", "FRAME_CONFIRM_REQUESTED"],
  [10, "computer.desktop_image.send", "FRAME_SEND_AUTHORIZED"],
]
/** The chat run was cancelled, superseded or lost its panel socket. */
const ABORTS = ["ws.close_aborted_llm", "chat.abort", "llm.thread_request_superseded", "ws.client_disconnected"]
/** The call threw past the tool's own result path. */
const EXCEPTIONS = ["llm.tool_execution_exception", "tool.exception"]
/** The error class named on the first line of the logged exception. */
const EXN_TYPES = [
  ["ComputerError", "EXN_TYPE_COMPUTER"], ["AbortError", "EXN_TYPE_ABORT"],
  ["TypeError", "EXN_TYPE_TYPE"], ["RangeError", "EXN_TYPE_RANGE"],
  ["ReferenceError", "EXN_TYPE_REFERENCE"], ["SyntaxError", "EXN_TYPE_SYNTAX"],
  ["Error", "EXN_TYPE_ERROR"],
]
/** The first-party module named by the throwing frame. Basenames from this list only. */
const EXN_SITES = [
  ["readonly-session", "EXN_SITE_READONLY_SESSION"], ["l2-admission", "EXN_SITE_L2_ADMISSION"],
  ["server", "EXN_SITE_SERVER"], ["companion-dispatch", "EXN_SITE_DISPATCH"],
  ["executor", "EXN_SITE_EXECUTOR"], ["win-adapters", "EXN_SITE_WIN_ADAPTERS"],
  ["security-confirmation", "EXN_SITE_CONFIRMATION"], ["security-policy", "EXN_SITE_SECURITY_POLICY"],
  ["powershell", "EXN_SITE_POWERSHELL"], ["estop", "EXN_SITE_ESTOP"], ["uia", "EXN_SITE_UIA"],
  ["evidence", "EXN_SITE_EVIDENCE"], ["main-model-vision", "EXN_SITE_MAIN_MODEL_VISION"],
  ["preview", "EXN_SITE_PREVIEW"], ["policy", "EXN_SITE_POLICY"], ["rate-limit", "EXN_SITE_RATE_LIMIT"],
  ["adapter", "EXN_SITE_ADAPTER"],
]

/** The chat loop's own grades of a failed call. The last two end the turn without asking the model again. */
const LEVELS = ["RECOVERABLE", "NON_RECOVERABLE", "SECURITY"]

/**
 * Only event names, the host_computer marker and time stamps are read. A
 * logged exception also lends its class name and throwing module; the call's
 * own finish lends its typed code or, without one, the class of its failure
 * text; a grade the chat loop gave this call's failure lends its level.
 * Everything else a line carries is dropped here, on the runner.
 */
function rowsAfter(logText, sinceMs) {
  const rows = []
  for (const line of String(logText ?? "").split("\n")) {
    let row
    try { row = JSON.parse(line) } catch { continue }
    const at = row && typeof row.ts === "string" ? Date.parse(row.ts) : NaN
    if (!row || typeof row !== "object" || !Number.isFinite(at) || at < sinceMs) continue
    const computer = row.data?.tool_name === "host_computer"
    const level = String(row.data?.error_level ?? "").toUpperCase()
    rows.push({ event: typeof row.event === "string" ? row.event : "", computer, at,
      text: EXCEPTIONS.includes(row.event) ? `${row.data?.error ?? ""}\n${row.data?.stack ?? ""}` : "",
      returned: computer && row.event === "tool.finish"
        ? { error: typeof row.data?.error === "string" ? row.data.error : "", code: TOOL_CLASSES.includes(row.data?.error_code) ? row.data.error_code : "" }
        : null,
      level: computer && row.event === "llm.error_classified" && LEVELS.includes(level) ? level : "" })
  }
  return rows
}

/** What the call returned, as its own finish line tells it: its typed code, else the class of its failure text. */
function resultClass({ error, code }) {
  return `TOOL_RESULT_${code || classifyToolFollowup(error) || "NO_ERROR"}`
}

/**
 * Which fixed failure the emergency-stop preflight reported, read from the
 * call's own finish text. The text itself, including any path or pid, is not
 * returned. Anything that is not that preflight's refusal is not classified.
 */
const ESTOP_WAIT = [
  ["estop marker seen then absent after wait and child still running, stdout silent, temp same", "ESTOP_WAIT_MARKER_LOST_RUNNING_STDOUT_SILENT_TEMP_SAME"],
  ["estop marker seen then absent after wait and child still running, stdout silent, temp differ", "ESTOP_WAIT_MARKER_LOST_RUNNING_STDOUT_SILENT_TEMP_DIFFER"],
  ["estop marker seen then absent after wait and child still running, stdout seen, temp same", "ESTOP_WAIT_MARKER_LOST_RUNNING_STDOUT_SEEN_TEMP_SAME"],
  ["estop marker seen then absent after wait and child still running, stdout seen, temp differ", "ESTOP_WAIT_MARKER_LOST_RUNNING_STDOUT_SEEN_TEMP_DIFFER"],
  ["estop marker absent after wait and child still running, stdout silent, temp same, startup dir absent", "ESTOP_WAIT_NO_MARKER_RUNNING_SILENT_SAME_DIR_ABSENT"],
  ["estop marker absent after wait and child still running, stdout silent, temp same, startup dir present", "ESTOP_WAIT_NO_MARKER_RUNNING_SILENT_SAME_DIR_PRESENT"],
  ["estop marker absent after wait and child still running, stdout silent, temp same", "ESTOP_WAIT_NO_MARKER_RUNNING_STDOUT_SILENT_TEMP_SAME"],
  ["estop marker absent after wait and child still running, stdout silent, temp differ", "ESTOP_WAIT_NO_MARKER_RUNNING_STDOUT_SILENT_TEMP_DIFFER"],
  ["estop marker absent after wait and child still running, stdout seen, temp same", "ESTOP_WAIT_NO_MARKER_RUNNING_STDOUT_SEEN_TEMP_SAME"],
  ["estop marker absent after wait and child still running, stdout seen, temp differ", "ESTOP_WAIT_NO_MARKER_RUNNING_STDOUT_SEEN_TEMP_DIFFER"],
  ["estop marker seen then absent after wait and child exited nonzero naming Add-Type", "ESTOP_WAIT_MARKER_LOST_EXIT_NONZERO_ADD_TYPE"],
  ["estop marker seen then absent after wait and child exited nonzero naming Join-Path", "ESTOP_WAIT_MARKER_LOST_EXIT_NONZERO_JOIN_PATH"],
  ["estop marker seen then absent after wait and child exited nonzero naming New-Item", "ESTOP_WAIT_MARKER_LOST_EXIT_NONZERO_NEW_ITEM"],
  ["estop marker seen then absent after wait and child exited nonzero with empty stderr", "ESTOP_WAIT_MARKER_LOST_EXIT_NONZERO_EMPTY"],
  ["estop marker seen then absent after wait and child exited nonzero with other stderr", "ESTOP_WAIT_MARKER_LOST_EXIT_NONZERO_OTHER"],
  ["estop marker seen then absent after wait and child still running", "ESTOP_WAIT_MARKER_LOST_RUNNING"],
  ["estop marker seen then absent after wait and child exited 0", "ESTOP_WAIT_MARKER_LOST_EXIT_0"],
  ["estop marker seen then absent after wait and child was not spawned", "ESTOP_WAIT_MARKER_LOST_NOT_SPAWNED"],
  ["estop marker seen then absent after wait and child spawn errored", "ESTOP_WAIT_MARKER_LOST_SPAWN_ERROR"],
  ["estop marker absent after wait and child exited nonzero naming Add-Type", "ESTOP_WAIT_NO_MARKER_EXIT_NONZERO_ADD_TYPE"],
  ["estop marker absent after wait and child exited nonzero naming Join-Path", "ESTOP_WAIT_NO_MARKER_EXIT_NONZERO_JOIN_PATH"],
  ["estop marker absent after wait and child exited nonzero naming New-Item", "ESTOP_WAIT_NO_MARKER_EXIT_NONZERO_NEW_ITEM"],
  ["estop marker absent after wait and child exited nonzero with empty stderr", "ESTOP_WAIT_NO_MARKER_EXIT_NONZERO_EMPTY"],
  ["estop marker absent after wait and child exited nonzero with other stderr", "ESTOP_WAIT_NO_MARKER_EXIT_NONZERO_OTHER"],
  ["estop marker absent after wait and child still running", "ESTOP_WAIT_NO_MARKER_RUNNING"],
  ["estop marker absent after wait and child exited 0", "ESTOP_WAIT_NO_MARKER_EXIT_0"],
  ["estop marker absent after wait and child was not spawned", "ESTOP_WAIT_NO_MARKER_NOT_SPAWNED"],
  ["estop marker absent after wait and child spawn errored", "ESTOP_WAIT_NO_MARKER_SPAWN_ERROR"],
  ["estop marker absent after wait and child lifecycle unknown", "ESTOP_WAIT_LIFECYCLE_UNKNOWN"],
]
const ESTOP_INIT = [
  ["computer-estop.ps1 not found", "ESTOP_SCRIPT_MISSING"],
  ["spawn failed:", "ESTOP_SPAWN_FAILED"],
  ["hotkey registration failed", "ESTOP_HOTKEY_FAILED"],
  ["ready file is corrupt", "ESTOP_READY_CORRUPT"],
  ["process not running", "ESTOP_PROCESS_DEAD"],
  ["heartbeat stale", "ESTOP_HEARTBEAT_STALE"],
  ...ESTOP_WAIT,
  ["ready file missing", "ESTOP_READY_MISSING"],
]
/**
 * One isolated fixture after a missing startup directory. The furthest closed
 * phase wins, and a directory seen on any sample outranks a phase that had not
 * reached creation. An unknown phase is not a result. No path is read.
 */
export function estopStartupFixtureCode({ phase = "", dirSeen = false } = {}) {
  if (dirSeen === true || phase === "DIR_CREATED") return "ESTOP_FIXTURE_DIR_EXISTED"
  if (phase === "BEFORE_DIR") return "ESTOP_FIXTURE_BEFORE_DIR"
  if (phase === "ENTERED") return "ESTOP_FIXTURE_ENTERED"
  if (phase === "NOT_ENTERED") return "ESTOP_FIXTURE_NOT_ENTERED"
  return ""
}
/**
 * The real helper script, launched once after a fixture had already created a
 * directory. The ready line outranks a directory, and a directory outranks an
 * exit that never created one. A value that is not a boolean is not a result.
 */
export function estopRealScriptCode({ stdoutSeen, dirSeen, exited } = {}) {
  if (stdoutSeen === true) return "ESTOP_REALSCRIPT_STDOUT_SEEN"
  if (dirSeen === true) return "ESTOP_REALSCRIPT_DIR_SILENT"
  if (exited === true) return "ESTOP_REALSCRIPT_EXITED_NO_DIR"
  if (stdoutSeen === false && dirSeen === false && exited === false) return "ESTOP_REALSCRIPT_NO_DIR_RUNNING"
  return ""
}
/**
 * The same helper and the same temp after a private temp already reached the
 * ready line. A directory that exists before this launch is late, not this
 * launch's. The ready line outranks a directory. A non-boolean is not a result.
 */
export function estopSameTempCode({ late, stdoutSeen, dirSeen, exited } = {}) {
  if (late === true) return "ESTOP_SAMETEMP_DIR_LATE"
  if (stdoutSeen === true) return "ESTOP_SAMETEMP_STDOUT_SEEN"
  if (dirSeen === true) return "ESTOP_SAMETEMP_DIR_SILENT"
  if (exited === true) return "ESTOP_SAMETEMP_EXITED_NO_DIR"
  if (late === false && stdoutSeen === false && dirSeen === false && exited === false) return "ESTOP_SAMETEMP_NO_DIR_RUNNING"
  return ""
}
const LATE_RANGES = [[5000, "LT5S"], [15000, "5TO15S"], [30000, "15TO30S"], [60000, "30TO60S"], [120000, "60TO120S"]]
function lateRange(ms) {
  if (!Number.isInteger(ms) || ms < 0) return ""
  return (LATE_RANGES.find(([limit]) => ms < limit) ?? [0, "GE120S"])[1]
}
/**
 * When the startup directory or a fresh ready file was first seen, counted
 * from the chat marker. A ready file outranks a directory. Anything that is
 * not a time is not a result.
 */
export function estopLateCode(readyAt = -1, dirAt = -1) {
  const ready = lateRange(readyAt)
  if (ready) return `ESTOP_READY_LATE_${ready}`
  const dir = lateRange(dirAt)
  return dir ? `ESTOP_DIR_LATE_${dir}` : ""
}

export function estopInitCode(text) {
  const body = typeof text === "string" ? text : ""
  if (!body.includes("emergency-stop unavailable")) return ""
  return (ESTOP_INIT.find(([needle]) => body.includes(needle)) ?? ["", "ESTOP_INIT_OTHER"])[1]
}

function exceptionCodes(row, sinceMs) {
  const [message = "", ...rest] = row.text.split("\n").map(part => part.trim())
  // A class is named only where a stack starts; the message alone names none.
  const head = rest.find(part => /^[A-Za-z][\w.]*: /.test(part)) ?? message
  const frame = rest.find(part => part.startsWith("at ")) ?? ""
  const file = /[\\/]([\w.-]+)\.(?:js|cjs|mjs|ts):\d+/.exec(frame)?.[1]
  return [
    timed("TOOL_EXCEPTION", row.at - sinceMs),
    (EXN_TYPES.find(([name]) => head.startsWith(`${name}:`)) ?? ["", "EXN_TYPE_OTHER"])[1],
    frame.includes("node:") ? "EXN_SITE_NODE" : (EXN_SITES.find(([name]) => name === file) ?? ["", "EXN_SITE_OTHER"])[1],
  ]
}

/**
 * How far the companion got on the chat marker sent at sinceMs, each with its
 * closed time: the earlier line that waited five seconds or more the longest,
 * the furthest line, tool.finish (the call returned a result to the adapter,
 * whatever that result was) and what it returned, the grade the chat loop
 * gave that failure, a logged exception, a cancelled or superseded run, then
 * LOG_LAST (the last line of any kind). Only this chat's own tool.start opens
 * the sequence. LOG_SILENT means the companion wrote no line since the marker.
 */
export function timeline(logText, sinceMs) {
  const rows = rowsAfter(logText, sinceMs)
  if (!rows.length) return ["LOG_SILENT"]
  let level = -1
  const reached = []
  for (const row of rows) {
    if (level < 0) {
      // Only this chat's own tool call opens the sequence.
      if (row.event === "tool.start" && row.computer) { level = 0; reached.push(["TOOL_START", row.at]) }
      continue
    }
    for (const [next, event, name, own] of LINES) {
      if (next > level && row.event === event && (!own || row.computer)) { level = next; reached.push([name, row.at]) }
    }
  }
  const codes = []
  if (!reached.length) codes.push("TOOL_START_ABSENT")
  else {
    let slowest = -1
    for (let index = 1; index < reached.length - 1; index++) {
      const wait = reached[index][1] - reached[index - 1][1]
      if (wait >= 5000 && (slowest < 0 || wait > reached[slowest][1] - reached[slowest - 1][1])) slowest = index
    }
    if (slowest > 0) codes.push(timed(reached[slowest][0], reached[slowest][1] - sinceMs))
    const last = reached[reached.length - 1]
    codes.push(timed(last[0], last[1] - sinceMs))
  }
  const finished = rows.find(row => row.returned)
  if (finished) {
    codes.push(timed("TOOL_FINISHED", finished.at - sinceMs), resultClass(finished.returned))
    const estop = estopInitCode(finished.returned.error)
    if (estop) codes.push(estop)
  }
  const graded = rows.find(row => row.level)
  if (graded) codes.push(`ERROR_LEVEL_${graded.level}`)
  const exception = rows.find(row => EXCEPTIONS.includes(row.event))
  if (exception) codes.push(...exceptionCodes(exception, sinceMs))
  const aborted = rows.find(row => ABORTS.includes(row.event))
  if (aborted) codes.push(timed("RUN_ABORTED", aborted.at - sinceMs))
  codes.push(timed("LOG_LAST", rows[rows.length - 1].at - sinceMs))
  return codes
}

const CRASH_LABELS = { uncaughtException: "COMPANION_CRASH_UNCAUGHT", unhandledRejection: "COMPANION_CRASH_REJECTION" }
/** Fixed kinds only. The message and the stack of a crash line never leave the runner. */
const CRASH_KINDS = [
  ["TypeError", "CRASH_KIND_TYPEERROR"], ["RangeError", "CRASH_KIND_RANGEERROR"],
  ["SyntaxError", "CRASH_KIND_SYNTAXERROR"], ["ReferenceError", "CRASH_KIND_REFERENCEERROR"],
  ["ENOENT", "CRASH_KIND_ENOENT"], ["EACCES", "CRASH_KIND_EACCES"], ["EPERM", "CRASH_KIND_EPERM"],
  ["ECONNREFUSED", "CRASH_KIND_ECONNREFUSED"], ["ECONNRESET", "CRASH_KIND_ECONNRESET"], ["ETIMEDOUT", "CRASH_KIND_ETIMEDOUT"],
  ["EPIPE", "CRASH_KIND_EPIPE"], ["EBADF", "CRASH_KIND_EBADF"], ["EMFILE", "CRASH_KIND_EMFILE"],
  ["ENOSPC", "CRASH_KIND_ENOSPC"], ["EBUSY", "CRASH_KIND_EBUSY"],
  ["maxBuffer length exceeded", "CRASH_KIND_MAXBUFFER"], ["heap out of memory", "CRASH_KIND_HEAP"],
]
/** The fatal label, when it happened, and a fixed kind of the last fatal exit since sinceMs. Nothing else. */
export function crashCodes(crashText, sinceMs) {
  let last = null
  for (const line of String(crashText ?? "").split("\n")) {
    const match = /^\[([^\]]+)\] (uncaughtException|unhandledRejection): (.*)\r?$/.exec(line)
    const at = match ? Date.parse(match[1]) : NaN
    if (match && Number.isFinite(at) && at >= sinceMs) last = { at, label: match[2], message: match[3] }
  }
  if (!last) return []
  const kind = CRASH_KINDS.find(([needle]) => last.message.includes(needle))
  return [timed(CRASH_LABELS[last.label], last.at - sinceMs), kind ? kind[1] : "CRASH_KIND_OTHER"]
}

const TIMED = ["FAILED", "TOOL_FINISHED", "TOOL_EXCEPTION", "RUN_ABORTED", "LOG_LAST", ...Object.values(CRASH_LABELS), ...LINES.map(line => line[2])]
/** When the script's own run failed, counted from the chat marker it was driving, as a closed time. */
export const failedAfter = ms => timed("FAILED", ms)

/**
 * What the companion's own lines establish for the chat marker sent at sinceMs,
 * whichever of them were worth a slot on the list. They only decide which of
 * the script's own sightings still say something new.
 */
export function companionFacts(logText, sinceMs) {
  const rows = rowsAfter(logText, sinceMs)
  return {
    toolStarted: rows.some(row => row.event === "tool.start" && row.computer),
    confirmRequested: rows.some(row => row.event === "computer.read.confirm_requested" || (row.event === "security.confirmation.requested" && row.computer)),
    toolFinished: rows.some(row => row.returned),
    toolThrew: rows.some(row => EXCEPTIONS.includes(row.event)),
    runAborted: rows.some(row => ABORTS.includes(row.event)),
    // The chat loop graded this call's failure as one that ends the turn.
    turnHalted: rows.some(row => row.level && row.level !== "RECOVERABLE"),
  }
}
/** Nothing established: no marker was sent, or no companion file could be read. */
export const NO_FACTS = Object.freeze({ toolStarted: false, confirmRequested: false, toolFinished: false, toolThrew: false, runAborted: false, turnHalted: false })

/**
 * What the script itself saw for the last chat marker, most telling first.
 * The counts are of message types that reached, or of answers that left, the
 * extension's own socket, of cards the script found, of clicks it made, and
 * of loop turns. A count says the script saw something. It does not say what
 * a dialog was asked, or that a click reached the companion, or what any
 * answer was. A companion line already on the list drops its redundant twin.
 */
export function sightings(counts, facts = NO_FACTS, extra = []) {
  const codes = []
  if (counts.confirmMismatch) codes.push("RX_CONFIRM_ORIGIN_MISMATCH")
  if (counts.nonceLocked) codes.push("RX_NONCE_LOCKED")
  else if (counts.nonceRetry) codes.push("RX_NONCE_RETRY")
  // An extension notice that a confirmation ran out of its 45 s is read before any card.
  if (counts.confirmExpired) codes.push("RX_CONFIRM_EXPIRED")
  if (counts.chatError && !facts.toolThrew && !facts.turnHalted) codes.push("RX_CHAT_ERROR")
  if (counts.chatAborted && !facts.runAborted) codes.push("RX_CHAT_ABORTED")
  if (counts.taskAllow) codes.push("TASK_ALLOW_CLICKED")
  else if (counts.taskCard) codes.push("TASK_CARD_SEEN")
  else if (facts.toolStarted) {
    codes.push("TASK_CARD_ABSENT")
    // What else there was to find while no card was found: no cockpit page; on
    // the side panel, a confirmation bar that did not name this call's tool, one
    // that named it without an allow button, or allow buttons outside any bar
    // of its own. Each says what was on a page, never why.
    if (!counts.cockpit) codes.push("COCKPIT_ABSENT")
    if (counts.panelCard && !counts.panelCardTool) codes.push("PANEL_CARD_OTHER")
    if (counts.panelCardTool && !counts.panelAllow) codes.push("PANEL_CARD_NO_ALLOW")
    if (counts.panelAllow && !counts.panelCardTool) codes.push("PANEL_ALLOW_OTHER")
    // And whether the side panel was in its chat view at all while no card was found.
    if (!counts.panelChat) codes.push("PANEL_NOT_CHAT")
    if (counts.panelSettings) codes.push("PANEL_SETTINGS_OPEN")
  }
  if (!counts.frames) codes.push("RX_FRAMES_ABSENT")
  else if (counts.confirmRequest) codes.push("RX_CONFIRM_SEEN")
  else if (facts.confirmRequested) codes.push("RX_CONFIRM_ABSENT")
  if (counts.frameCard) codes.push("FRAME_CARD_SEEN")
  codes.push(...extra)
  // An answer frame left the socket. Which answer it carried is not read.
  if (counts.answer) codes.push("TX_CONFIRM_ANSWERED")
  if (counts.toolResult && !facts.toolFinished) codes.push("RX_TOOL_RESULT")
  if (counts.toolStart && !facts.toolStarted) codes.push("RX_TOOL_START")
  if (counts.nonce) codes.push("NONCE_SEEN")
  if (counts.turns < 40) codes.push("CHAT_LOOP_SLOW")
  return codes
}

/**
 * OCR_ZH_ABSENT when the listed recognizer languages lack the one the Windows
 * read path asks for, nothing when they have it, UNKNOWN when the listing is
 * not a listing. Only that answer returns; the listing stays on the runner.
 */
export function ocrLanguageCode(stdout) {
  try {
    const languages = JSON.parse(String(stdout).trim()).languages
    if (!Array.isArray(languages)) return "OCR_LANG_UNKNOWN"
    return languages.some(tag => /^zh-hans(?:-|$)/i.test(String(tag))) ? "" : "OCR_ZH_ABSENT"
  } catch { return "OCR_LANG_UNKNOWN" }
}

/** How many codes one failed run's receipt keeps, the recognizer-language answer's place included. */
const CODE_ROOM = 9

/**
 * One failed run's reading, most telling first, so a short list keeps what
 * names the divergence: the stage, when the run failed counted from the
 * marker, the outcome class already read, the companion's fatal exit, throw
 * or cancelled run, a log that says nothing or a call that never began, the
 * companion's furthest line, a call that returned its result and what it
 * returned, what the script found of the task card and of the confirmations,
 * the grade the chat loop gave a failure, the slowest earlier line, then
 * everything else. The recognizer-language answer, when there is one, keeps
 * the last place: it says whether the frame step of a read can pass on this
 * runner at all.
 */
export function telling({ failure = "", when = "", own = [], companion = [], seen = [], ocr = [] }) {
  const all = companion.concat(seen)
  const take = pattern => all.filter(code => pattern.test(code))
  const first = pattern => take(pattern).slice(0, 1)
  // The timeline writes the slowest earlier line before the furthest one; the furthest is read first.
  const reached = companion.filter(code => /_AT_/.test(code) && !/^(TOOL_FINISHED|TOOL_EXCEPTION|RUN_ABORTED|LOG_LAST|COMPANION_)/.test(code))
  const rest = [...new Set([
    ...[failure, when, ...own].filter(Boolean),
    ...take(/^(COMPANION_|CRASH_KIND|TOOL_EXCEPTION|EXN_|RUN_ABORTED)/),
    ...first(/^(LOG_SILENT$|TOOL_START_ABSENT$)/),
    ...reached.slice(-1),
    ...first(/^TOOL_FINISHED_AT_/),
    ...take(/^TOOL_RESULT_/),
    ...take(/^ESTOP_/),
    ...first(/^TASK_(ALLOW_CLICKED|CARD_SEEN|CARD_ABSENT)$/),
    ...take(/^(COCKPIT_ABSENT|PANEL_)/),
    ...take(/^(RX_CONFIRM_ORIGIN_MISMATCH|RX_NONCE_|RX_CONFIRM_EXPIRED$)/),
    ...first(/^(RX_FRAMES_ABSENT|RX_CONFIRM_SEEN|RX_CONFIRM_ABSENT)$/),
    ...first(/^TX_CONFIRM_ANSWERED$/),
    ...take(/^(RX_CHAT_|ERROR_LEVEL_)/),
    ...reached.slice(0, -1),
    ...companion, ...seen,
  ])].filter(code => !ocr.includes(code))
  return ocr.length ? rest.slice(0, CODE_ROOM - 1).concat(ocr) : rest
}

/**
 * A failed run's whole reading. The companion's log text and crash text are
 * read here, on the runner, and only closed codes return. sinceMs is when the
 * chat marker was sent; without it nothing is claimed about the companion.
 */
export function failedReading({ failure = "", when = "", sinceMs = 0, counts = {}, own = [], ocr = [], logText = "", crashText = "", exited = false }) {
  const companion = []
  if (sinceMs) companion.push(...crashCodes(crashText, sinceMs), ...timeline(logText, sinceMs))
  // A bare exit is one that left no fatal line of its own.
  if (exited && crashCodes(crashText, 0).length === 0) companion.push("COMPANION_EXITED")
  const seen = sinceMs ? sightings(counts, companionFacts(logText, sinceMs)) : []
  return telling({ failure, when, own, companion, seen, ocr })
}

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

/**
 * Persistent-capability controls a device owner has to answer. The list is
 * closed: a biometric line for any other action is not this acceptance's gate.
 */
const GATE_ACTIONS = ["computer.set_enabled", "apps.set_coordinate_allowed"]
const GATE_METHODS = ["manual-nonce", "windows-hello"]
const GATE_OUTCOMES = ["APPROVED", "DENIED", "UNRESOLVED"]
const GATE_REASONS = ["TIMEOUT", "REFUSED", "DISCONNECT"]
/**
 * The surfaces this acceptance can really exercise. `real` and `notObserved`
 * are each run's own split of this list; neither is a standing claim.
 */
const SURFACES = ["settings-pairing", "owner-authorization", "ordinary-chat", "cockpit-confirmation", "window-capture"]

/**
 * The companion's own biometric lines, as counts, a method and a reason. The
 * challenge the owner types is never read, kept or returned; an action outside
 * the closed list and a line that is not JSON contribute nothing. sinceMs, when
 * given, keeps only lines at or after that moment.
 */
export function biometricReading(logText, { action = "", sinceMs = 0 } = {}) {
  const reading = { verified: 0, denied: 0, method: null, reason: null }
  const since = Number.isFinite(sinceMs) && sinceMs > 0 ? sinceMs : 0
  for (const line of String(logText ?? "").split(/\r?\n/)) {
    if (!line.includes('"apps.biometric.')) continue
    let row
    try { row = JSON.parse(line) } catch { continue }
    if (row?.event !== "apps.biometric.verified" && row?.event !== "apps.biometric.denied") continue
    const at = typeof row.ts === "string" ? Date.parse(row.ts) : NaN
    if (since && !(at >= since)) continue
    const data = row.data && typeof row.data === "object" ? row.data : {}
    if (!GATE_ACTIONS.includes(data.tool_name)) continue
    if (action && data.tool_name !== action) continue
    if (row.event === "apps.biometric.verified") {
      reading.verified += 1
      if (GATE_METHODS.includes(data.method)) reading.method = data.method
    } else {
      reading.denied += 1
      const reason = data.reason === "timeout" ? "TIMEOUT" : data.reason === "denied" || data.reason === "cancelled" ? "REFUSED" : data.reason === "disconnect" ? "DISCONNECT" : null
      if (reason) reading.reason = reason
    }
  }
  return reading
}

/**
 * A settle the device owner controls: the code expired unanswered, or the owner
 * refused. Anything else — a dropped channel, a control that never settled, a
 * gate error — is not an owner answer and fails the stage instead of stopping.
 */
export function ownerStopped({ outcome = "", reason = "" } = {}) {
  return outcome === "DENIED" && (reason === "TIMEOUT" || reason === "REFUSED")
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

/**
 * The tool text of the turn that the last marker user message starts. A tool
 * result answers the turn that produced it, and only that turn's card can be
 * still to come. The frame a user rejects fails closed, so its result reads
 * "no model observation" by design; a later turn that scanned the whole thread
 * would take that correct refusal for its own and fail before its own card
 * could appear. A request without the marker has no identifiable turn and
 * answers nothing. The text is returned to the caller; it is never printed.
 */
export function currentTurnToolText(messages, marker) {
  if (!Array.isArray(messages) || typeof marker !== "string" || !marker) return ""
  const text = message => {
    if (typeof message?.content === "string") return message.content
    if (!Array.isArray(message?.content)) return ""
    return message.content.map(part => typeof part?.text === "string" ? part.text : "").join("\n")
  }
  let start = -1
  for (let index = 0; index < messages.length; index += 1) {
    const message = messages[index]
    if (message?.role === "user" && text(message).includes(marker)) start = index + 1
  }
  if (start < 0) return ""
  return messages.slice(start).filter(message => message?.role === "tool").map(text).join("\n")
}

const CODES = [
  "DESKTOP_DENIED", "INTEGRITY_LEVEL_DENIED", "COMPUTER_WINDOW_ABSENT", "APP_NOT_WHITELISTED",
  "CAPTURE_FAILED", "BIOMETRIC_DENIED", "HELLO_UNAVAILABLE", "COMPUTER_DISABLED", "PORT_BUSY",
  "EXTENSION_NOT_LOADED", "CHROME_MISSING", "CFT_UNAVAILABLE", "SAVE_DISABLED", "COMPOSER_DISABLED", "TOOL_NOT_OFFERED",
  "APP_COORDINATE_DENIED", "APP_COORDINATE_STRUCTURAL", "COMPUTER_TASK_BUSY", "RATE_LIMITED", "DESKTOP_CONFIRMATION_UNAVAILABLE", "CONFIRM_MISSED", "HWND_NOT_OWNED", "HWND_DEAD",
  "OBSERVATION_OCCLUDED", "OBSERVATION_PARTIAL", "OBSERVATION_UNKNOWN", "NO_OBSERVATION", "INSPECT_ABSENT", "TOOL_TEXT_UNCLASSIFIED",
  "EMERGENCY_STOP_UNAVAILABLE", "EMERGENCY_STOP_LOST", "OCR_LANGUAGE_MISSING", "OCR_FAILED", "COMPUTER_INPUT_INVALID", "SECURITY_TOKEN_INVALID", "DESKTOP_SESSION_STALE", "TASK_ABORTED", "CONFIRMATION_UNAVAILABLE", "APP_WINDOW_NOT_FOUND", "APP_EXE_DRIFT",
  "OUT_OF_BOUNDS", "CLICK_OCCLUDED", "COMPANION_UI_CLICK_DENIED", "FOCUS_LOST", "FOREGROUND_RAISE_FAILED", "ELEMENT_NOT_FOUND", "STALE_SCREENSHOT", "DANGER_HARD_DENY", "DANGER_DENIED_BY_USER", "DIALOG_PAUSED_DENIED", "BUDGET_DENIED", "UNCROSS_DENIED", "TYPE_TEXT_NOT_CONFIRMED", "TYPE_TEXT_TOO_LONG", "TYPE_NO_EFFECT", "SEND_NO_EFFECT", "INJECT_FAILED", "EVIDENCE_ERROR", "L2_ADMISSION_TIMEOUT", "CU_FOCUS_LEASE_QUEUED",
  "THREW_UNCODED", "TOKEN_REQUIRED", "CONFIRM_DENIED", "CONFIRM_UNAVAILABLE", "CONFIRM_DISCONNECT", "CONFIRM_CANCELLED", "ADMISSION_CANCELLED", "BODY_SHRUNK",
  "PREVIEW_MISMATCH", "AUDIT_MISMATCH", "CONFIRM_NOT_RESTORED",
  "FIXTURE_HELPER_MISSING", "WINDOW_BUILD", "PANEL", "PAIRING", "MODEL", "COORDINATE", "APP",
  "CHAT_REJECT", "CHAT_ALLOW", "REVOKE", "TIMEOUT", "EVAL", "RECEIVER", "DAEMON", "BROWSER", "PREFLIGHT",
  "TOOL_START_ABSENT", "LOG_SILENT", "COMPANION_EXITED", ...TIMED.flatMap(name => RANGES.map(([, range]) => `${name}_AT_${range}`)),
  ...EXN_TYPES.map(([, type]) => type), "EXN_TYPE_OTHER", ...EXN_SITES.map(([, site]) => site), "EXN_SITE_NODE", "EXN_SITE_OTHER",
  ...CRASH_KINDS.map(([, kind]) => kind), "CRASH_KIND_OTHER",
  "RX_CHAT_ERROR", "RX_CHAT_ABORTED", "RX_FRAMES_ABSENT", "RX_CONFIRM_SEEN", "RX_CONFIRM_ABSENT", "RX_TOOL_START", "RX_TOOL_RESULT",
  "RX_CONFIRM_ORIGIN_MISMATCH", "RX_CONFIRM_EXPIRED", "RX_NONCE_RETRY", "RX_NONCE_LOCKED",
  "TASK_ALLOW_CLICKED", "TASK_CARD_SEEN", "TASK_CARD_ABSENT", "FRAME_CARD_SEEN", "TX_CONFIRM_ANSWERED", "NONCE_SEEN", "CHAT_LOOP_SLOW",
  "COCKPIT_ABSENT", "PANEL_CARD_OTHER", "PANEL_CARD_NO_ALLOW", "PANEL_ALLOW_OTHER", "PANEL_NOT_CHAT", "PANEL_SETTINGS_OPEN",
  ...LEVELS.map(level => `ERROR_LEVEL_${level}`),
  ...TOOL_CLASSES.map(code => `TOOL_RESULT_${code}`), "TOOL_RESULT_NO_ERROR",
  ...ESTOP_INIT.map(([, code]) => code), "ESTOP_INIT_OTHER",
  "ESTOP_FIXTURE_NOT_ENTERED", "ESTOP_FIXTURE_ENTERED", "ESTOP_FIXTURE_BEFORE_DIR", "ESTOP_FIXTURE_DIR_EXISTED",
  "ESTOP_REALSCRIPT_STDOUT_SEEN", "ESTOP_REALSCRIPT_DIR_SILENT", "ESTOP_REALSCRIPT_EXITED_NO_DIR", "ESTOP_REALSCRIPT_NO_DIR_RUNNING",
  "ESTOP_SAMETEMP_DIR_LATE", "ESTOP_SAMETEMP_STDOUT_SEEN", "ESTOP_SAMETEMP_DIR_SILENT", "ESTOP_SAMETEMP_EXITED_NO_DIR", "ESTOP_SAMETEMP_NO_DIR_RUNNING",
  "ESTOP_READY_LATE_LT5S", "ESTOP_READY_LATE_5TO15S", "ESTOP_READY_LATE_15TO30S", "ESTOP_READY_LATE_30TO60S", "ESTOP_READY_LATE_60TO120S", "ESTOP_READY_LATE_GE120S",
  "ESTOP_DIR_LATE_LT5S", "ESTOP_DIR_LATE_5TO15S", "ESTOP_DIR_LATE_15TO30S", "ESTOP_DIR_LATE_30TO60S", "ESTOP_DIR_LATE_60TO120S", "ESTOP_DIR_LATE_GE120S",
  "OCR_ZH_ABSENT", "OCR_LANG_UNKNOWN",
]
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
  const gate = facts.ownerGate && typeof facts.ownerGate === "object" ? facts.ownerGate : {}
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
    stop: facts.stop === "OWNER_GATE" ? "OWNER_GATE" : null,
    ownerGate: {
      requested: num(gate.requested),
      approved: num(gate.approved),
      denied: num(gate.denied),
      verified: num(gate.verified),
      method: GATE_METHODS.includes(gate.method) ? gate.method : null,
      outcome: GATE_OUTCOMES.includes(gate.outcome) ? gate.outcome : null,
      reason: GATE_REASONS.includes(gate.reason) ? gate.reason : null,
    },
    codes: Array.isArray(facts.codes) ? facts.codes.filter(code => CODES.includes(code)).slice(0, CODE_ROOM) : [],
    detail: scrub(facts.detail),
  }
  // What this run really exercised, and what it therefore did not. A run that
  // stopped at the device-owner control claims the settings and pairing it
  // reached; the chat, the per-frame confirmation and the window capture it
  // never saw are listed as not observed instead of being claimed by default.
  const exercised = {
    "settings-pairing": PAIRING.includes(facts.pairing),
    "owner-authorization": projected.ownerGate.outcome === "APPROVED" && Number.isInteger(projected.ownerGate.verified) && projected.ownerGate.verified > 0,
    "ordinary-chat": projected.counts.afterReject !== null,
    "cockpit-confirmation": projected.counts.before !== null || projected.counts.afterAllow !== null,
    "window-capture": Number.isInteger(projected.audit.afterAllow) && projected.audit.afterAllow > 0,
  }
  projected.real = SURFACES.filter(surface => exercised[surface])
  projected.notObserved = SURFACES.filter(surface => !exercised[surface])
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
    && projected.stop === null
    && projected.ownerGate.outcome === "APPROVED"
    && projected.ownerGate.denied === 0
    && projected.ownerGate.verified !== null && projected.ownerGate.verified > 0
    && projected.ownerGate.requested !== null && projected.ownerGate.requested >= 3
    && projected.ownerGate.approved === projected.ownerGate.requested
    && facts.skip !== true
  return projected
}
