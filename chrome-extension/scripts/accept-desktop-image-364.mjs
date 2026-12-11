// #364 hosted Windows acceptance.
// Visible settings, pairing, ordinary side-panel chat, and the cockpit
// confirmation. The model and the target window are fixtures. Pixels and keys
// stay on the runner; the receipt keeps counts and fixed judgments only.
// The persistent-capability controls (global coordinate switch, an app's
// coordinate bit) belong to the device owner: this script waits for the
// product's own settled result and never answers them. Unattended, it stops
// there (exit 3) and the receipt lists what was not observed.
import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { spawn, spawnSync } from "node:child_process"
import { once } from "node:events"
import { createServer } from "node:http"
import { createRequire } from "node:module"
import { fileURLToPath } from "node:url"
import { biometricReading, classifyToolFollowup, currentTurnToolText, estopLateCode, failedAfter, failedReading, ocrLanguageCode, ownerStopped, projectReceipt } from "./desktop-image-364-receipt.mjs"
import { CDP, openNativePanel, devToolsPortSnapshot, manifestPaths, loadedExpression } from "./accept-acp-history-hosted-732.mjs"
import { PIN } from "./cft-linux-supplier-732.mjs"

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..")
const MARKER = "CMSPARK_FIXTURE_WINDOW_364"
const APP_NAME = "Synthetic Pad"
const MODEL_NAME = "vision-fixture"
const FIXTURE_KEY = "fixture-key-364"
const PORT = 23401
const STDERR_CODES = ["DESKTOP_DENIED", "INTEGRITY_LEVEL_DENIED", "COMPUTER_WINDOW_ABSENT", "APP_NOT_WHITELISTED", "CAPTURE_FAILED", "BIOMETRIC_DENIED", "HELLO_UNAVAILABLE", "COMPUTER_DISABLED", "APP_COORDINATE_DENIED", "APP_COORDINATE_STRUCTURAL", "COMPUTER_TASK_BUSY", "RATE_LIMITED", "DESKTOP_CONFIRMATION_UNAVAILABLE", "CONFIRM_MISSED", "HWND_NOT_OWNED", "HWND_DEAD", "OBSERVATION_OCCLUDED", "OBSERVATION_PARTIAL", "OBSERVATION_UNKNOWN", "NO_OBSERVATION", "INSPECT_ABSENT", "TOOL_TEXT_UNCLASSIFIED", "EMERGENCY_STOP_UNAVAILABLE", "EMERGENCY_STOP_LOST", "OCR_LANGUAGE_MISSING", "OCR_FAILED", "COMPUTER_INPUT_INVALID", "SECURITY_TOKEN_INVALID", "DESKTOP_SESSION_STALE", "TASK_ABORTED", "CONFIRMATION_UNAVAILABLE", "APP_WINDOW_NOT_FOUND", "APP_EXE_DRIFT", "OUT_OF_BOUNDS", "CLICK_OCCLUDED", "COMPANION_UI_CLICK_DENIED", "FOCUS_LOST", "FOREGROUND_RAISE_FAILED", "ELEMENT_NOT_FOUND", "STALE_SCREENSHOT", "DANGER_HARD_DENY", "DANGER_DENIED_BY_USER", "DIALOG_PAUSED_DENIED", "BUDGET_DENIED", "UNCROSS_DENIED", "TYPE_TEXT_NOT_CONFIRMED", "TYPE_TEXT_TOO_LONG", "TYPE_NO_EFFECT", "SEND_NO_EFFECT", "INJECT_FAILED", "EVIDENCE_ERROR", "L2_ADMISSION_TIMEOUT", "CU_FOCUS_LEASE_QUEUED", "THREW_UNCODED", "TOKEN_REQUIRED", "CONFIRM_DENIED", "CONFIRM_UNAVAILABLE", "CONFIRM_DISCONNECT", "CONFIRM_CANCELLED", "ADMISSION_CANCELLED", "BODY_SHRUNK"]
const FAIL_CODES = [...STDERR_CODES, "PORT_BUSY", "CHROME_MISSING", "CFT_UNAVAILABLE", "EXTENSION_NOT_LOADED", "SAVE_DISABLED", "COMPOSER_DISABLED", "TOOL_NOT_OFFERED", "PREVIEW_MISMATCH", "AUDIT_MISMATCH", "CONFIRM_NOT_RESTORED", "FIXTURE_HELPER_MISSING", "WINDOW_BUILD", "PANEL", "PAIRING", "MODEL", "COORDINATE", "APP", "CHAT_REJECT", "CHAT_ALLOW", "REVOKE", "TIMEOUT", "EVAL", "RECEIVER", "DAEMON", "BROWSER", "PREFLIGHT"]
const CFT_VERSION = "155.0.8059.84"
const CFT_HOST = "https://storage.googleapis.com/chrome-for-testing-public/"
const CFT = {
  version: CFT_VERSION,
  bytes: 206114888,
  sha256: "507f2a031441d10c62b5e3d4e863f09ac1198a571c1419976cbd8387f639afde",
  source: CFT_HOST + CFT_VERSION + "/win64/chrome-win64.zip",
}

const facts = {
  stage: "PREFLIGHT",
  head: process.env.CMSPARK_ACCEPT_HEAD || "",
  base: process.env.CMSPARK_ACCEPT_BASE || "",
  run: process.env.CMSPARK_ACCEPT_RUN || "",
  attempt: process.env.CMSPARK_ACCEPT_ATTEMPT || "",
  runner: process.env.RUNNER_OS || "",
  windowReady: false,
  counts: {},
  audit: {},
  model: { vision: 0, tool: 0, idle: 0, follow: 0 },
  codes: [],
  detail: "",
  window: { compiler: null, spawned: false, alive: null, exitCode: null, ready: false, readyMark: null, phase: null },
  browser: { spawned: false, alive: null, exitCode: null, portReady: false, product: null, versionMatch: false, supply: null },
  extension: { installed: null, page: null, worker: null, reason: null },
  pairing: null,
  gate: null,
  // The device-owner controls this run met: how many were requested and
  // approved, what the companion's own biometric lines say, and how the last
  // one settled. A run that stops at one records it here instead of approving.
  ownerGate: { requested: 0, approved: 0, denied: 0, verified: 0, method: null, outcome: null, reason: null },
  stop: null,
}
const children = new Set()
const clients = new Set()
const sockets = new Set()
const stderrBuckets = []
let server
let deadline = 0
let blocked = ""
let ownedDataDir = ""
let ownedEnv = null
let daemonChild
/** When the last chat marker was sent. The companion's log is read against this moment. */
let chatSentAt = 0
/**
 * What this script itself saw for the last chat marker: message types that
 * reached, or left, the extension's own socket, cards it found, clicks it
 * made, loop turns. Only the first type field of a frame is read and no
 * payload is kept. A count says the script saw something. It does not say
 * what a dialog was asked, that a click reached the companion, or what any
 * answer was.
 */
const sight = {}
const SIGHTS = ["frames", "confirmRequest", "toolStart", "toolResult", "chatError", "chatAborted", "taskCard", "taskAllow", "frameCard", "nonce", "turns", "answer",
  "confirmExpired", "confirmMismatch", "nonceRetry", "nonceLocked", "cockpit", "panelCard", "panelCardTool", "panelAllow", "panelChat", "panelSettings"]
function resetSight() {
  for (const key of SIGHTS) sight[key] = 0
}
resetSight()
/** Frame types this script counts, and the count each one feeds. */
const FRAME_TYPES = {
  "security.confirmation.request": "confirmRequest", "tool.start": "toolStart", "tool.result": "toolResult",
  "chat.error": "chatError", "chat.aborted": "chatAborted",
  "security.confirmation.expired": "confirmExpired", "security.confirmation.origin_mismatch_or_unknown": "confirmMismatch",
  "security.confirmation.nonce_retry": "nonceRetry", "security.confirmation.nonce_locked": "nonceLocked",
}
/** The first type field is taken as the frame's own. Nothing after it is read. */
function frameType(params) {
  return /"type"\s*:\s*"([a-z._]+)"/.exec(String(params?.response?.payloadData ?? "").slice(0, 512))?.[1] ?? ""
}

function watchFrames(worker) {
  worker.call("Network.enable", {}, 8000).catch(() => {})
  worker.on("Network.webSocketFrameReceived", params => {
    if (!chatSentAt) return
    sight.frames += 1
    const type = frameType(params)
    const key = Object.hasOwn(FRAME_TYPES, type) ? FRAME_TYPES[type] : ""
    if (key) sight[key] += 1
  })
  worker.on("Network.webSocketFrameSent", params => {
    // Only that an answer frame left the socket is counted. Which answer is not read.
    if (chatSentAt && frameType(params) === "security.confirmation.response") sight.answer += 1
  })
}

/**
 * The companion's own isolated log and crash file, read here on the runner and
 * never kept, printed or uploaded. Only the fixed reading the receipt module
 * makes of them returns. A stage line says the companion code reached it,
 * never that a dialog was shown, answered or refused.
 */
function companionFiles() {
  const files = { logText: "", crashText: "", exited: !!(daemonChild && (daemonChild.exitCode !== null || daemonChild.signalCode !== null)) }
  if (!ownedDataDir) return files
  const dir = path.join(ownedDataDir, "logs")
  try {
    for (const name of fs.readdirSync(dir).sort()) {
      if (!/^companion-.*\.log$/.test(name)) continue
      files.logText += fs.readFileSync(path.join(dir, name), "utf8") + "\n"
    }
  } catch { /* no log was written */ }
  try { files.crashText = fs.readFileSync(path.join(dir, "crash.log"), "utf8") } catch { /* no crash file */ }
  return files
}

/**
 * The 120 s loop and its failure stand. After a chat marker has failed this
 * only waits, up to one confirmation window (60 s) and without touching any
 * control, for the companion to finish the call and the fixture to see the
 * follow-up, so that a late fixed line is read instead of guessed. Nothing
 * read here can pass a stage.
 */
async function settleTail() {
  const end = Date.now() + 60000
  let settledAt = 0
  while (Date.now() < end) {
    const { logText, crashText, exited } = companionFiles()
    if (!settledAt && failedReading({ sinceMs: chatSentAt, logText, crashText, exited }).some(code => /^(TOOL_FINISHED|TOOL_EXCEPTION|RUN_ABORTED|COMPANION_)/.test(code))) settledAt = Date.now()
    if (facts.model.follow > 0 || (settledAt && Date.now() - settledAt > 5000)) return
    await sleep(500)
  }
}

/**
 * After a chat marker has failed, lists the runner's recognizer languages once,
 * with the companion's own script and the companion's own environment: the
 * frame step of a read asks for one of them. The listing is reduced to one
 * closed answer at once and is not kept. A probe that cannot run is UNKNOWN;
 * it never fails a stage, and a passing run never asks.
 */
async function probeOcrLanguage(env) {
  try {
    const { resolvePowerShellExe, resolveWinScript } = createRequire(path.join(ROOT, "companion/package.json"))(path.join(ROOT, "companion/dist/host-use/win/powershell.js"))
    const out = await new Promise((resolve, reject) => {
      const child = spawn(resolvePowerShellExe(), ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", resolveWinScript("computer-ocr.ps1"), "-ListLanguages"], { env, stdio: ["ignore", "pipe", "ignore"], windowsHide: true })
      const timer = setTimeout(() => { try { child.kill() } catch { /* already gone */ } reject(new Error("OWNED_TIMEOUT")) }, 20000)
      let text = ""
      child.stdout.on("data", chunk => { text += chunk; if (text.length > 65536) { try { child.kill() } catch { /* already gone */ } } })
      child.on("error", error => { clearTimeout(timer); reject(error) })
      child.on("close", code => { clearTimeout(timer); code === 0 ? resolve(text) : reject(new Error("OWNED_EXIT")) })
    })
    return ocrLanguageCode(out)
  } catch { return "OCR_LANG_UNKNOWN" }
}
/** First time, after the chat marker, that the helper's directory or a fresh ready file was seen. Not a path. */
let estopDirAt = -1
let estopReadyAt = -1
function noteEstopStartup() {
  if (estopReadyAt >= 0 || !ownedEnv || typeof ownedEnv.TEMP !== "string" || !ownedEnv.TEMP || !chatSentAt) return
  const elapsed = Date.now() - chatSentAt
  const dir = path.join(ownedEnv.TEMP, "cmspark-computer")
  try {
    if (estopDirAt < 0 && fs.existsSync(dir)) estopDirAt = elapsed
  } catch { /* this sample says nothing */ }
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(dir, "estop-ready.json"), "utf8"))
    if (parsed && parsed.hotkeyOk === true && typeof parsed.heartbeat === "number" && Date.now() - parsed.heartbeat < 3000) estopReadyAt = elapsed
  } catch { /* not ready yet */ }
}
/** OCR_ZH_ABSENT or OCR_LANG_UNKNOWN once probed after a failure, else nothing: whether the language the read path asks for is installed. */
let ocrCodes = []
/** When the run failed, counted from the chat marker it was driving. Negative until then. */
let failedAfterMs = -1

function fail(code) {
  const error = new Error(code)
  error.code = code
  throw error
}
const PHASES = ["SETUP", "SHOW_DIALOG", "CONTENT_RENDERED", "CONTROL"]
function compileCode(error) {
  const message = typeof error?.message === "string" ? error.message : ""
  const compilerUnavailable = ["OWNED", "ACTIVITY", "COMPILER", "UNAVAILABLE"].join("_")
  if (message === compilerUnavailable || error?.code === "ENOENT") return "UNAVAILABLE"
  if (message.startsWith("OWNED_ACTIVITY_REFERENCE_MISSING")) return "REFERENCE"
  if (message === "OWNED_ACTIVITY_BINARY_MISSING") return "BINARY"
  if (message === "OWNED_ACTIVITY_BUILD_REUSE_REFUSED") return "REUSE"
  const name = typeof error?.name === "string" ? error.name : ""
  if (name === "TimeoutError" || name === "AbortError" || error?.code === "ABORT_ERR" || error?.code === "ETIMEDOUT" || error?.signal === "SIGTERM" || error?.signal === "SIGKILL") return "TIMEOUT"
  return "COMPILE"
}
function noteWindow(child, dir, ready) {
  let phase = null
  try {
    const value = JSON.parse(fs.readFileSync(path.join(dir, "phase.json"), "utf8")).phase
    phase = PHASES.includes(value) ? value : "UNKNOWN"
  } catch { phase = null }
  if (child.__364fault === true) facts.window.spawned = false
  facts.window.alive = child.__364fault !== true && child.exitCode === null && child.signalCode === null
  facts.window.exitCode = Number.isInteger(child.exitCode) && child.exitCode >= 0 && child.exitCode <= 255 ? child.exitCode : null
  facts.window.phase = phase
  facts.window.ready = ready === true
}
function readReady(dir) {
  let text
  try { text = fs.readFileSync(path.join(dir, "ready.json"), "utf8") }
  catch (error) { return { state: error && error.code === "ENOENT" ? "ABSENT" : "PARSE", parsed: null } }
  try {
    const parsed = JSON.parse(text)
    return parsed && typeof parsed === "object" ? { state: "PRESENT", parsed } : { state: "PARSE", parsed: null }
  } catch { return { state: "PARSE", parsed: null } }
}
const BROWSER_ENV_KEYS = ["USERPROFILE", "HOMEDRIVE", "HOMEPATH", "APPDATA", "LOCALAPPDATA", "ProgramFiles", "ProgramFiles(x86)", "ProgramW6432", "CommonProgramFiles", "CommonProgramFiles(x86)", "CommonProgramW6432", "OS", "PROCESSOR_ARCHITECTURE", "NUMBER_OF_PROCESSORS", "LANG", "HOME", "LOGONSERVER", "SYSTEMDRIVE", "USERDOMAIN", "USERNAME"]
function browserEnv(base) {
  const env = { ...base }
  for (const key of BROWSER_ENV_KEYS) {
    if (typeof env[key] === "string" && env[key]) continue
    const actual = Object.keys(process.env).find(name => name.toLowerCase() === key.toLowerCase())
    if (actual && typeof process.env[actual] === "string" && process.env[actual]) env[key] = process.env[actual]
  }
  return env
}
const DISABLE_REASONS = { 1: "USER", 2: "PERMISSIONS", 4: "RELOAD", 8: "REQUIREMENT", 16: "WIPEOUT", 32: "SYNC", 64: "NOT_VERIFIED", 128: "GREYLIST", 256: "CORRUPTED", 512: "REMOTE", 1024: "EXTERNAL", 2048: "POLICY_UPDATE", 4096: "CUSTODIAN", 8192: "POLICY", 65536: "REINSTALL" }
function reasonToken(reasons) {
  const list = Array.isArray(reasons) ? reasons : Number.isInteger(reasons) && reasons > 0 ? [reasons] : []
  const value = list.find(item => Number.isInteger(item) && item > 0 && item <= 1048576 && (item & (item - 1)) === 0)
  if (!list.length) return null
  return value ? DISABLE_REASONS[value] || "OTHER" : "OTHER"
}
function samePath(left, right) {
  if (typeof left !== "string" || typeof right !== "string") return false
  const norm = value => value.replace(/\//g, "\\").replace(/\\+$/, "").toLowerCase()
  return norm(left) === norm(right)
}
function readExtensionInstall(profile, extensionDir) {
  let saw = false
  for (const name of ["Default/Preferences", "Default/Secure Preferences"]) {
    let json
    try { json = JSON.parse(fs.readFileSync(path.join(profile, name), "utf8")) } catch { continue }
    saw = true
    const settings = json && json.extensions && json.extensions.settings
    if (!settings || typeof settings !== "object") continue
    for (const [id, entry] of Object.entries(settings)) {
      if (!entry || typeof entry !== "object" || !samePath(entry.path, extensionDir)) continue
      return { saw: true, installed: true, id: /^[a-p]{32}$/.test(id) ? id : null, reason: reasonToken(entry.disable_reasons) }
    }
  }
  return { saw, installed: saw ? false : null, id: null, reason: null }
}
function noteBrowser(child, portReady) {
  if (child.__364fault === true) facts.browser.spawned = false
  facts.browser.alive = child.__364fault !== true && child.exitCode === null && child.signalCode === null
  facts.browser.exitCode = Number.isInteger(child.exitCode) && child.exitCode >= 0 && child.exitCode <= 255 ? child.exitCode : null
  facts.browser.portReady = portReady === true
}
function refuseSupply(token) {
  facts.browser.supply = token
  fail("CFT_UNAVAILABLE")
}
function cftEntry(name) {
  if (typeof name !== "string" || !name || name.includes("\0") || name.includes(":")) return false
  const slash = name.replaceAll("\\", "/")
  const parts = slash.split("/")
  return parts[0] === "chrome-win64" && parts.length > 1 && parts.every(part => part && part !== "." && part !== "..")
}
async function installTestChrome(dir) {
  if (PIN.kind !== "chrome-for-testing" || PIN.version !== CFT.version || PIN.source !== CFT_HOST + CFT.version + "/linux64/chrome-linux64.zip") refuseSupply("HTTP")
  const zip = path.join(dir, "chrome-win64.zip")
  const dest = path.join(dir, "cft")
  fs.mkdirSync(dest)
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 120000)
  const hash = crypto.createHash("sha256")
  let seen = 0
  const file = fs.createWriteStream(zip, { flags: "wx" })
  try {
    const response = await fetch(CFT.source, { signal: controller.signal, redirect: "error" })
    if (!response.ok || !response.body) refuseSupply("HTTP")
    if (response.headers.get("content-length") !== String(CFT.bytes)) refuseSupply("SIZE")
    for await (const chunk of response.body) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      seen += buf.length
      if (seen > CFT.bytes) refuseSupply("SIZE")
      hash.update(buf)
      if (!file.write(buf)) await once(file, "drain")
    }
    if (seen !== CFT.bytes) refuseSupply("SIZE")
    if (hash.digest("hex") !== CFT.sha256) refuseSupply("HASH")
  } catch (error) {
    if (error?.code !== "CFT_UNAVAILABLE") refuseSupply("HTTP")
    throw error
  } finally {
    clearTimeout(timer)
    controller.abort()
    await new Promise(resolve => { file.on("error", resolve); file.end(resolve) })
  }
  const tar = path.join(process.env.SystemRoot || process.env.WINDIR || "", "System32", "tar.exe")
  const listed = spawnSync(tar, ["-tf", zip], { encoding: "utf8", maxBuffer: 1024 * 1024, windowsHide: true })
  const names = listed.status === 0 && typeof listed.stdout === "string" ? listed.stdout.split(/\r?\n/).filter(Boolean) : null
  if (!names || names.length < 1 || names.length > 400 || !names.every(cftEntry) || !names.some(name => name.replaceAll("\\", "/") === "chrome-win64/chrome.exe")) refuseSupply("LIST")
  if (spawnSync(tar, ["-xf", zip, "-C", dest], { stdio: "ignore", windowsHide: true }).status !== 0) refuseSupply("EXTRACT")
  const exe = path.join(dest, "chrome-win64", "chrome.exe")
  let stat
  try { stat = fs.statSync(exe) } catch { refuseSupply("EXTRACT") }
  if (!stat.isFile()) refuseSupply("EXTRACT")
  try { fs.unlinkSync(zip) } catch { /* owned temp */ }
  return exe
}
function sha256(value) {
  return crypto.createHash("sha256").update(value).digest("hex")
}
function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}
function track(child) {
  children.add(child)
  child.on("error", () => {})
  return child
}
function drain(stream, keep) {
  if (!stream) return
  const bucket = keep ? [] : null
  if (bucket) stderrBuckets.push(bucket)
  stream.on("data", chunk => {
    if (!bucket || bucket.reduce((sum, part) => sum + part.length, 0) >= 8192) return
    bucket.push(chunk.subarray(0, 8192))
  })
  stream.on("error", () => {})
}
function scanCodes() {
  const text = Buffer.concat(stderrBuckets.flat()).toString("utf8")
  return STDERR_CODES.filter(code => text.includes(code))
}
function killOwned(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return
  const pid = child.pid
  if (Number.isInteger(pid) && pid > 0) spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" })
  try { child.kill() } catch { /* already gone */ }
}
async function poll(fn, ms) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (Date.now() > deadline) fail("TIMEOUT")
    const value = await fn()
    if (value) return value
    await sleep(200)
  }
  return null
}
async function read(view, expression, ms = 8000) {
  if (!view || view.closed) return null
  try {
    const result = await view.call("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true, userGesture: true }, ms)
    if (result.exceptionDetails) return null
    return result.result?.value
  } catch { return null }
}
function clickExpression(predicate) {
  return `(() => {
    const visible = el => !!el && !el.closest("[hidden]") && el.getAttribute("aria-disabled") !== "true"
    const found = [...document.querySelectorAll("button, [role=menuitem]")].find(el => visible(el) && !el.disabled && (${predicate}))
    if (!found) return false
    found.click()
    return true
  })()`
}
const ASSIGN = `const assign = (input, value) => {
  const proto = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : input instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype
  const previous = input.value
  const setter = Object.getOwnPropertyDescriptor(proto, "value")
  if (!setter || !setter.set) return false
  setter.set.call(input, value)
  if (input._valueTracker) input._valueTracker.setValue(previous)
  input.dispatchEvent(new Event(input instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }))
  return input.value === value
}`
function setFieldExpression(rootSelector, labelText, value) {
  return `(() => {
    ${ASSIGN}
    const root = document.querySelector(${JSON.stringify(rootSelector)})
    if (!root) return false
    const label = [...root.querySelectorAll("label")].find(item => item.textContent.includes(${JSON.stringify(labelText)}))
    const field = label && label.parentElement
    const input = field && [...field.querySelectorAll("input")].find(item => item.type !== "checkbox" && item.type !== "radio")
    if (!input) return false
    return assign(input, ${JSON.stringify(value)})
  })()`
}

function messageText(message) {
  if (!message || typeof message !== "object") return ""
  if (typeof message.content === "string") return message.content
  if (!Array.isArray(message.content)) return ""
  return message.content.map(part => typeof part?.text === "string" ? part.text : "").join("\n")
}
function findImage(value, seen = new Set()) {
  if (!value || typeof value !== "object" || seen.has(value)) return ""
  seen.add(value)
  const url = value.image_url && typeof value.image_url === "object" ? value.image_url.url : ""
  if (typeof url === "string" && url.startsWith("data:image/")) return url
  for (const child of Object.values(value)) {
    if (child && typeof child === "object") {
      const found = findImage(child, seen)
      if (found) return found
    }
  }
  return ""
}
function appTokenFrom(messages) {
  const text = messages.map(messageText).join("\n")
  const at = text.indexOf(APP_NAME)
  if (at < 0) return ""
  const match = text.slice(Math.max(0, at - 80), at).match(/win\.app\.[a-z0-9][a-z0-9_-]{1,31}/)
  return match ? match[0] : ""
}
function offersTool(body) {
  return Array.isArray(body.tools) && body.tools.some(tool => tool?.function?.name === "host_computer" || tool?.name === "host_computer")
}
function decide(body) {
  const image = findImage(body)
  if (image) return { kind: "vision", image }
  const messages = Array.isArray(body.messages) ? body.messages : []
  const markers = messages.filter(message => message?.role === "user" && messageText(message).includes(MARKER)).length
  const toolMessages = messages.filter(message => message?.role === "tool").length
  if (markers > toolMessages) {
    // Skill rerank and other extracts quote the user text and send no tools array.
    // Only a chat completion that advertises tools can be missing host_computer.
    if (!Array.isArray(body.tools)) return { kind: "idle" }
    if (!offersTool(body)) return { kind: "tool-absent" }
    const token = appTokenFrom(messages)
    if (!token) return { kind: "missing-token" }
    return { kind: "tool", token, id: "call_364_" + (toolMessages + 1) }
  }
  if (markers > 0) return { kind: "close" }
  return { kind: "idle" }
}
function refusalFrom(messages) {
  // Only this turn's tool result: the rejected frame of the turn before reads
  // "no model observation" because the image was never sent, and that refusal
  // is what the reject stage asks for. Reading the whole thread would fail the
  // allow turn on it before the allow turn's own card could appear.
  return classifyToolFollowup(currentTurnToolText(messages, MARKER))
}
function sse(chunks) {
  return chunks.map(chunk => "data: " + JSON.stringify(chunk) + "\n\n").join("") + "data: [DONE]\n\n"
}
function chunk(delta, finish) {
  return { id: "chatcmpl-364", object: "chat.completion.chunk", created: 1, model: MODEL_NAME, choices: [{ index: 0, delta, finish_reason: finish }] }
}

async function startReceiver() {
  const received = []
  server = createServer(async (req, res) => {
    const remote = req.socket.remoteAddress
    if (remote !== "127.0.0.1" && remote !== "::ffff:127.0.0.1") { res.statusCode = 403; res.end(); return }
    if (req.method !== "POST") { res.statusCode = 405; res.end(); return }
    const chunks = []
    let size = 0
    for await (const piece of req) {
      size += piece.length
      if (size > 8 * 1024 * 1024) { res.statusCode = 413; res.end(); return }
      chunks.push(piece)
    }
    let body
    try { body = JSON.parse(Buffer.concat(chunks).toString()) } catch { res.statusCode = 400; res.end(); return }
    const decision = decide(body)
    const messages = Array.isArray(body.messages) ? body.messages : []
    if (messages.some(message => message?.role === "tool")) facts.model.follow += 1
    const refusal = refusalFrom(messages)
    if (refusal) {
      facts.toolClass = refusal
      // A later successful observation is unclassified on purpose. Only the
      // reject stage treats that as the missed per-frame reason.
      if (refusal !== "TOOL_TEXT_UNCLASSIFIED" || facts.stage === "CHAT_REJECT") blocked = refusal
    }
    if (decision.kind === "vision") {
      received.push({ digest: sha256(decision.image), bytes: decision.image.length })
      facts.model.vision += 1
      res.setHeader("Content-Type", "application/json")
      res.end(JSON.stringify({ id: "chatcmpl-364", object: "chat.completion", created: 1, model: MODEL_NAME, choices: [{ index: 0, message: { role: "assistant", content: "synthetic circle" }, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }))
      return
    }
    if (decision.kind === "tool-absent") blocked = "TOOL_NOT_OFFERED"
    else if (decision.kind === "missing-token") blocked = "APP_NOT_WHITELISTED"
    if (decision.kind === "tool") facts.model.tool += 1
    else facts.model.idle += 1
    const args = decision.kind === "tool"
      ? JSON.stringify({ task: "读取虚构记事本", app: decision.token, actions: [{ action: "screenshot" }] })
      : ""
    const content = decision.kind === "close" ? "已结束本轮虚构窗口查看" : "fixture-idle"
    const chunksOut = decision.kind === "tool"
      ? [chunk({ role: "assistant", tool_calls: [{ index: 0, id: decision.id, type: "function", function: { name: "host_computer", arguments: args } }] }, null), chunk({}, "tool_calls")]
      : [chunk({ role: "assistant", content }, null), chunk({}, "stop")]
    if (body.stream === true) {
      res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" })
      res.end(sse(chunksOut))
    } else {
      res.setHeader("Content-Type", "application/json")
      res.end(JSON.stringify({ id: "chatcmpl-364", object: "chat.completion", created: 1, model: MODEL_NAME, choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }] }))
    }
  })
  server.on("connection", socket => { sockets.add(socket); socket.on("close", () => sockets.delete(socket)) })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  const address = server.address()
  if (!address || address.address !== "127.0.0.1") fail("RECEIVER")
  return { port: address.port, received }
}

function childEnv(dataDir, temp) {
  return {
    PATH: process.env.PATH || process.env.Path || "",
    Path: process.env.Path || process.env.PATH || "",
    SystemRoot: process.env.SystemRoot || "C:\\Windows",
    WINDIR: process.env.WINDIR || "C:\\Windows",
    COMSPEC: process.env.COMSPEC || "C:\\Windows\\System32\\cmd.exe",
    PATHEXT: process.env.PATHEXT || ".COM;.EXE;.BAT;.CMD",
    TEMP: temp,
    TMP: temp,
    CMSPARK_DATA_DIR: dataDir,
    CMSPARK_SKIP_LOGIN_ENV: "1",
  }
}

function readAudit(dataDir, port) {
  const file = path.join(dataDir, "logs", "companion-" + new Date().toISOString().slice(0, 10) + ".log")
  let text = ""
  try { text = fs.readFileSync(file, "utf8") } catch { text = "" }
  const sends = []
  for (const line of text.split("\n")) {
    if (!line.includes('"computer.desktop_image.send"')) continue
    try {
      const row = JSON.parse(line)
      if (row.event === "computer.desktop_image.send") sends.push(row.data || {})
    } catch { /* a torn final line is not a send */ }
  }
  const blob = JSON.stringify(sends)
  return {
    count: sends.length,
    hostLoopback: sends.length > 0 && sends.every(row => row.endpoint_host === "127.0.0.1:" + port),
    pixels: blob.includes("data:image") || blob.includes("cGl4ZWxz"),
    key: blob.includes(FIXTURE_KEY),
  }
}

// A finished turn shows the send button again. The button is disabled while the
// composer is empty — which it always is right after a send — so its enabled
// state cannot say the turn ended. Its title can: a running computer task, a
// busy thread and a dropped connection each replace "发送" with their own text.
const SEND_IDLE = `(() => !!document.querySelector('button[title="发送"]'))()`

const READ_CONFIRM = `(() => {
  const text = document.body ? document.body.innerText : ""
  const raised = text.match(/确认抬升 · ([^\\s·]+)/)
  const img = document.querySelector('img[alt="标注截图"]')
  const nonce = [...document.querySelectorAll("input")].find(item => item.maxLength === 6 && !item.closest("[hidden]"))
  const allow = [...document.querySelectorAll("button")].filter(item => item.textContent.trim() === "允许" && !item.closest("[hidden]"))
  const bars = [...document.querySelectorAll("[data-minimal-confirm]")].filter(item => !item.closest("[hidden]"))
  const home = document.querySelector(".cm-settings-home")
  return { tool: raised ? raised[1] : "", nonce: !!nonce, retention: text.includes("不承诺对方不留存"), target: text.includes(${JSON.stringify(APP_NAME)}), loopback: text.includes("127.0.0.1"), image: !!(img && img.complete && img.naturalWidth > 0), allowEnabled: allow.some(item => !item.disabled),
    allow: allow.length, card: bars.length, cardTool: bars.some(item => (item.innerText || "").includes("host_computer")),
    chat: !!document.querySelector('textarea[aria-label="消息内容"]'), settings: !!(home && !home.hidden) }
})()`

async function attachCockpit(worker, WebSocket, targets, targetSocket) {
  const list = await targets().catch(() => [])
  const found = list.filter(target => target.type === "page" && typeof target.url === "string" && target.url.endsWith("/tabs/cockpit.html"))
  if (found.length === 0) return null
  const currentId = attachCockpit.current?.id
  const chosen = found.find(target => target.targetId === currentId) || found[0]
  if (attachCockpit.current?.id === chosen.targetId && attachCockpit.current.client && !attachCockpit.current.client.closed) return attachCockpit.current.client
  const client = await CDP.connect(WebSocket, await targetSocket(chosen.targetId), 8000, clients)
  await client.call("Runtime.enable", {}, 5000)
  attachCockpit.current = { id: chosen.targetId, client }
  return client
}

async function parkWindows(worker) {
  await read(worker, `chrome.windows.getAll({populate:true}).then(rows => Promise.all(rows.map(row => {
    if (row.type === "normal") return chrome.windows.update(row.id, { left: 0, top: 430, width: 1000, height: 320, focused: false, state: "normal" })
    const cockpit = (row.tabs || []).some(tab => (tab.url || "").endsWith("/tabs/cockpit.html"))
    return cockpit ? chrome.windows.update(row.id, { left: 0, top: 430, width: 640, height: 280, focused: false, state: "normal" }) : null
  })).then(() => true))`)
  await sleep(300)
}

// A persistent capability — the global coordinate switch, an app's coordinate
// bit — is the device owner's to grant. The script never reads the challenge,
// never types it and never answers that confirmation: an authorized operator
// answers it in the confirm center through the product's own flow (Windows
// Hello, or the code typed by hand). The script only waits, bounded, for the
// product's own settled state: the panel's switch, and the companion's closed
// biometric lines. An unattended job therefore stops here instead of approving.
// The bound covers a Hello attempt that runs to its own 60 s limit before the
// manual code is offered, and that code's own confirmation window.
const OWNER_SETTLED_MS = 180000
const OWNER_ACTION = { global: "computer.set_enabled", app: "apps.set_coordinate_allowed", chat: "" }

async function awaitOwnerGate(panel, expect) {
  const startedAt = Date.now()
  while (Date.now() < startedAt + OWNER_SETTLED_MS) {
    if (Date.now() > deadline) fail("TIMEOUT")
    const done = expect === "chat" ? false : await read(panel, expect === "global"
      ? `(() => { const label=[...document.querySelectorAll("label")].find(item => item.textContent.includes("坐标操作") && item.querySelector('input[type=checkbox]')); return !!(label && label.querySelector("input").checked) })()`
      : `!!document.querySelector('[title="已允许 agent 在此应用窗口内执行坐标操作"]')`)
    const reading = biometricReading(companionFiles().logText, { action: OWNER_ACTION[expect], sinceMs: startedAt })
    if (reading.verified > 0 && (expect === "chat" || done)) {
      return { outcome: "APPROVED", verified: reading.verified, denied: reading.denied, method: reading.method, reason: null }
    }
    if (reading.denied > 0 && reading.verified === 0 && !done) {
      return { outcome: "DENIED", verified: 0, denied: reading.denied, method: reading.method, reason: reading.reason }
    }
    await sleep(250)
  }
  // Either the control never engaged or it engaged and never settled: both are
  // this stage's failure, never the designed owner stop.
  return { outcome: "UNRESOLVED", verified: 0, denied: 0, method: null, reason: null }
}

async function requireOwnerGate(panel, expect) {
  const gate = await awaitOwnerGate(panel, expect)
  const before = facts.ownerGate
  facts.ownerGate = {
    requested: before.requested + 1,
    approved: before.approved + (gate.outcome === "APPROVED" ? 1 : 0),
    denied: before.denied + (gate.outcome === "APPROVED" ? 0 : 1),
    verified: before.verified + gate.verified,
    method: gate.method ?? before.method,
    outcome: gate.outcome,
    reason: gate.reason,
  }
  if (gate.outcome === "APPROVED") return
  // Only a settle the owner controls is the designed stop: the code expired, or
  // the owner refused. A dropped channel or a control that never settled is not
  // an owner answer, so it fails this stage instead.
  if (!ownerStopped(gate)) fail(facts.stage)
  facts.stop = "OWNER_GATE"
  const error = new Error("OWNER_GATE")
  error.code = "OWNER_GATE"
  error.stop = true
  throw error
}

async function previewDigest(view) {
  return read(view, `(() => {
    const img = document.querySelector('img[alt="标注截图"]')
    if (!img || !img.complete || !img.naturalWidth || !img.src.startsWith("data:image/jpeg;base64,")) return null
    const bytes = new TextEncoder().encode(img.src)
    return crypto.subtle.digest("SHA-256", bytes).then(buf => ({ digest: [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, "0")).join(""), bytes: img.src.length, retention: document.body.innerText.includes("不承诺对方不留存"), target: document.body.innerText.includes(${JSON.stringify(APP_NAME)}), loopback: document.body.innerText.includes("127.0.0.1"), image: true }))
  })()`, 8000)
}

async function main() {
  if (process.env.GITHUB_ACTIONS !== "true" || process.env.RUNNER_OS !== "Windows" || process.env.RUNNER_ENVIRONMENT !== "github-hosted" || process.platform !== "win32" || process.versions.node.split(".")[0] !== "22") fail("PREFLIGHT")
  const tempRoot = process.env.RUNNER_TEMP
  if (!tempRoot || !path.isAbsolute(tempRoot)) fail("PREFLIGHT")
  deadline = Date.now() + 18 * 60 * 1000
  const owned = fs.mkdtempSync(path.join(tempRoot, "cmspark-364-"))
  const dataDir = path.join(owned, "data")
  const temp = path.join(owned, "tmp")
  fs.mkdirSync(dataDir, { recursive: true })
  fs.mkdirSync(temp, { recursive: true })
  ownedDataDir = dataDir
  const env = childEnv(dataDir, temp)
  ownedEnv = env
  const require = createRequire(path.join(ROOT, "companion/package.json"))
  const { WebSocket } = require("ws")

  facts.stage = "RECEIVER"
  const receiver = await startReceiver()
  const baseUrl = "http://127.0.0.1:" + receiver.port + "/v1"

  facts.stage = "DAEMON"
  if (await fetch("http://127.0.0.1:" + PORT + "/healthz").then(response => response.ok).catch(() => false)) fail("PORT_BUSY")
  const daemon = track(spawn(process.execPath, [path.join(ROOT, "companion/dist/index.js"), "daemon", "start"], { cwd: path.join(ROOT, "companion"), env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true }))
  daemonChild = daemon
  drain(daemon.stdout, false)
  drain(daemon.stderr, true)
  const healthy = await poll(async () => {
    if (daemon.exitCode !== null) fail("DAEMON")
    return fetch("http://127.0.0.1:" + PORT + "/healthz").then(response => response.ok).catch(() => false)
  }, 20000)
  if (!healthy) fail("DAEMON")
  const secret = fs.readFileSync(path.join(dataDir, "ws_secret"), "utf8").trim()
  if (!/^[a-f0-9]{64}$/.test(secret)) fail("PAIRING")

  facts.stage = "WINDOW"
  const windowDir = path.join(owned, "window")
  fs.mkdirSync(windowDir)
  const helper = path.join(ROOT, "companion/.test-dist/tests/helpers/activity-native-fixture-758.js")
  if (!fs.existsSync(helper)) fail("FIXTURE_HELPER_MISSING")
  const previous = process.cwd()
  process.chdir(path.join(ROOT, "companion"))
  let exe
  try { exe = await require(helper).buildOwnedWpf758(windowDir, AbortSignal.timeout(20000)) }
  catch (error) {
    facts.window.compiler = compileCode(error)
    fail("WINDOW_BUILD")
  } finally { process.chdir(previous) }
  let windowChild
  try { windowChild = track(spawn(exe, [windowDir], { stdio: ["ignore", "ignore", "pipe"], windowsHide: false })) }
  catch { fail("WINDOW_BUILD") }
  windowChild.on("error", () => { windowChild.__364fault = true })
  facts.window.spawned = Number.isInteger(windowChild.pid) && windowChild.pid > 0
  facts.window.alive = true
  drain(windowChild.stderr, true)
  const ready = await poll(() => {
    noteWindow(windowChild, windowDir, false)
    const looked = readReady(windowDir)
    return looked.state === "PRESENT" ? looked.parsed : null
  }, 15000)
  const looked = readReady(windowDir)
  const matched = !!(ready && ready.pid === windowChild.pid)
  facts.window.readyMark = matched ? "MATCH" : looked.state === "PRESENT" ? "PID" : looked.state
  noteWindow(windowChild, windowDir, matched)
  if (!matched) fail("WINDOW_BUILD")
  facts.windowReady = true

  facts.stage = "BROWSER"
  const chrome = await installTestChrome(owned)
  facts.browser.product = "chrome-for-testing"
  const built = path.join(ROOT, "chrome-extension/build/chrome-mv3-prod")
  const manifest = JSON.parse(fs.readFileSync(path.join(built, "manifest.json"), "utf8"))
  const pages = manifestPaths(manifest)
  let bundleOk = false
  try { bundleOk = fs.statSync(path.join(built, pages.worker)).isFile() && fs.statSync(path.join(built, pages.page)).isFile() } catch { bundleOk = false }
  if (!bundleOk) {
    facts.extension.worker = "MISSING"
    fail("EXTENSION_NOT_LOADED")
  }
  const extension = path.join(owned, "extension")
  const profile = path.join(owned, "profile")
  fs.mkdirSync(profile)
  fs.cpSync(built, extension, { recursive: true, dereference: false })
  const browser = track(spawn(chrome, [
    "--user-data-dir=" + profile,
    "--remote-debugging-address=127.0.0.1",
    "--remote-debugging-port=0",
    "--remote-allow-origins=*",
    "--disable-extensions-except=" + extension,
    "--load-extension=" + extension,
    "--no-first-run",
    "--no-default-browser-check",
    "--window-position=0,430",
    "--window-size=1000,320",
    "about:blank",
  ], { env: browserEnv(env), stdio: ["ignore", "ignore", "pipe"], windowsHide: false }))
  browser.on("error", () => { browser.__364fault = true })
  facts.browser.spawned = Number.isInteger(browser.pid) && browser.pid > 0
  facts.browser.alive = true
  drain(browser.stderr, true)
  const portFile = path.join(profile, "DevToolsActivePort")
  const parts = await poll(() => {
    noteBrowser(browser, false)
    try { return devToolsPortSnapshot(fs.readFileSync(portFile, "utf8").replace(/\r/g, "")) } catch { return null }
  }, 20000)
  noteBrowser(browser, !!parts)
  if (!parts) fail("EXTENSION_NOT_LOADED")
  const socketBase = "ws://127.0.0.1:" + parts[0]
  const browserClient = await CDP.connect(WebSocket, socketBase + parts[1], 8000, clients)
  let observed = ""
  try {
    const version = await browserClient.call("Browser.getVersion", {}, 8000)
    observed = version && typeof version.product === "string" ? version.product : ""
  } catch { observed = "" }
  facts.browser.versionMatch = observed === "Chrome/" + CFT.version
  if (!facts.browser.versionMatch) refuseSupply("VERSION")
  const targets = () => browserClient.call("Target.getTargets", {}, 8000).then(result => result.targetInfos)
  const targetSocket = async id => {
    const list = await (await fetch("http://127.0.0.1:" + parts[0] + "/json/list")).json()
    const matches = list.filter(target => target.id === id)
    if (matches.length !== 1 || typeof matches[0].webSocketDebuggerUrl !== "string" || !matches[0].webSocketDebuggerUrl.startsWith(socketBase + "/devtools/")) fail("BROWSER")
    return matches[0].webSocketDebuggerUrl
  }
  let woke = false
  const workerInfo = await poll(async () => {
    const infos = await targets()
    const list = infos.filter(target => target.type === "service_worker" && new RegExp("^chrome-extension://[a-p]{32}/" + pages.worker.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "$").test(target.url))
    if (list.length > 1) fail("EXTENSION_NOT_LOADED")
    if (list[0]) {
      facts.extension.worker = woke ? "STARTED" : "RUNNING"
      return list[0]
    }
    const install = readExtensionInstall(profile, extension)
    if (install.saw) {
      facts.extension.installed = install.installed
      if (install.reason) {
        facts.extension.reason = install.reason
        facts.extension.worker = "REGISTER_FAILED"
      }
    }
    if (!woke && install.installed && install.id && !install.reason) {
      woke = true
      const pageUrl = "chrome-extension://" + install.id + "/" + pages.page
      try { await browserClient.call("Target.createTarget", { url: pageUrl }, 8000) }
      catch { facts.extension.page = "FAILED" }
    }
    if (install.id && infos.some(target => target.type === "page" && target.url === "chrome-extension://" + install.id + "/" + pages.page)) facts.extension.page = "OPEN"
    return null
  }, 20000)
  if (!workerInfo) {
    if (!facts.extension.worker) facts.extension.worker = "ABSENT"
    fail("EXTENSION_NOT_LOADED")
  }
  const origin = "chrome-extension://" + workerInfo.url.split("/")[2]
  const pageUrl = origin + "/" + pages.page
  const socketFor = async id => {
    try {
      const list = await (await fetch("http://127.0.0.1:" + parts[0] + "/json/list")).json()
      const matches = list.filter(target => target.id === id)
      if (matches.length !== 1 || typeof matches[0].webSocketDebuggerUrl !== "string" || !matches[0].webSocketDebuggerUrl.startsWith(socketBase + "/devtools/")) return null
      return matches[0].webSocketDebuggerUrl
    } catch { return null }
  }
  facts.gate = "SOCKET"
  const workerSocket = await poll(() => socketFor(workerInfo.targetId), 8000)
  if (!workerSocket) fail("BROWSER")
  const worker = await CDP.connect(WebSocket, workerSocket, 8000, clients)
  watchFrames(worker)
  facts.gate = "TAB"
  const tab = await poll(() => read(worker, "chrome.tabs.create({url:'about:blank',active:true}).then(t=>Number.isSafeInteger(t.id)?t.id:null)").then(id => Number.isSafeInteger(id) ? id : null), 8000)
  if (!Number.isSafeInteger(tab)) fail("BROWSER")
  const loaded = await read(worker, loadedExpression(tab, pageUrl, 20000, "navigate"), 20000)
  if (!loaded) fail("EXTENSION_NOT_LOADED")
  facts.gate = "TARGET"
  const pairingId = await poll(() => read(worker, `chrome.debugger.getTargets().then(ts=>{const m=ts.filter(t=>t.tabId===${tab});if(m.length!==1)return null;return m[0].id})`).then(id => typeof id === "string" ? id : null), 8000)
  if (typeof pairingId !== "string") fail("BROWSER")
  const pairingSocket = await poll(() => socketFor(pairingId), 8000)
  if (!pairingSocket) fail("BROWSER")
  facts.gate = null
  const pairingView = await CDP.connect(WebSocket, pairingSocket, 8000, clients)
  const before = await targets()
  facts.stage = "PANEL"
  const panelDeadline = Date.now() + 55000
  const panel = await openNativePanel({
    worker, pairingView, tab, url: pageUrl, before, targets, targetSocket,
    connect: (url, ms = 8000) => CDP.connect(WebSocket, url, ms, clients),
    poll: (fn, ms) => poll(fn, ms),
    remaining: () => {
      const left = Math.min(55000, panelDeadline - Date.now(), deadline - Date.now())
      if (left <= 0) fail("TIMEOUT")
      return left
    },
    nonce: crypto.randomBytes(16).toString("hex"),
  })

  const click = async predicate => {
    const clicked = await poll(() => read(panel, clickExpression(predicate)).then(value => value || null), 8000)
    if (!clicked) fail(facts.stage)
  }
  const waitText = async text => {
    const found = await poll(() => read(panel, `document.body && document.body.innerText.includes(${JSON.stringify(text)})`).then(value => value || null), 20000)
    if (!found) fail(facts.stage)
  }
  const settingsHome = async () => {
    for (let i = 0; i < 4; i++) {
      if (await read(panel, `(() => { const home = document.querySelector(".cm-settings-home"); return !!(home && !home.hidden) })()`)) return
      const back = await read(panel, clickExpression(`el.classList.contains("cm-settings-back")`))
      if (!back) break
      await sleep(200)
    }
    fail(facts.stage)
  }

  facts.stage = "PAIRING"
  await click(`el.getAttribute("aria-label")==="更多工具与设置"`)
  await click(`el.getAttribute("role")==="menuitem" && el.textContent.trim()==="设置"`)
  const pairingVisible = `!!document.querySelector('[data-settings-destination="connection-pairing"]:not([hidden]) input[placeholder*="ws-secret"]')`
  if (!await poll(() => read(panel, pairingVisible).then(value => value || null), 3000)) {
    if (await read(panel, `(() => { const home = document.querySelector(".cm-settings-home"); return !!(home && !home.hidden) })()`)) {
      await click(`el.getAttribute("aria-label")==="连接与维护"`)
    }
    await click(`el.getAttribute("aria-label")==="配对 Companion"`)
  }
  if (!await read(panel, pairingVisible)) fail("PAIRING")
  facts.pairing = "FORM"
  const typed = await read(panel, `(() => {
    ${ASSIGN}
    const input = document.querySelector('[data-settings-destination="connection-pairing"]:not([hidden]) input[placeholder*="ws-secret"]')
    if (!input) return false
    return assign(input, ${JSON.stringify(secret)}) && input.value.length === 64
  })()`)
  if (!typed) fail("PAIRING")
  facts.pairing = "VALUE"
  await click(`el.textContent.trim()==="配对"`)
  facts.pairing = "SUBMIT"
  const pairingMark = `(() => {
    const text = document.body && document.body.innerText || ""
    if (text.includes("已配对")) return "PAIRED"
    if (text.includes("请粘贴") || text.includes("密钥不能为空")) return "EMPTY"
    if (text.includes("配对失败")) return "REJECTED"
    return ""
  })()`
  const paired = await poll(async () => {
    const mark = await read(panel, pairingMark)
    if (mark === "PAIRED" || mark === "EMPTY" || mark === "REJECTED") { facts.pairing = mark; return mark === "PAIRED" ? true : null }
    return null
  }, 20000)
  if (!paired) fail("PAIRING")
  if (!await poll(() => read(panel, `!!document.querySelector('[aria-label="已连接"]')`).then(value => value || null), 20000)) fail("PAIRING")
  facts.pairing = "CONNECTED"
  // The footer sentence is only rendered for a later config.updated broadcast
  // whose source is companion. The first snapshot is the config.get reply and
  // has no source, so a fresh pair never shows that sentence. The visible
  // result is a revision (the missing-revision warning goes away) and a save
  // button.
  if (!await poll(() => read(panel, `(() => {
    const text = document.body && document.body.innerText || ""
    if (text.includes("当前 Companion 未提供配置版本") || text.includes("配置版本无法确认")) return null
    return document.querySelector("button.cm-settings-save") ? true : null
  })()`).then(value => value || null), 20000)) fail("PAIRING")
  facts.pairing = "SYNC"

  facts.stage = "MODEL"
  await settingsHome()
  await click(`el.getAttribute("aria-label")==="模型与服务"`)
  await click(`el.getAttribute("aria-label")==="对话模型"`)
  const drafted = await poll(async () => {
    const urlOk = await read(panel, setFieldExpression('[data-settings-destination="model-chat"]:not([hidden])', "服务地址", baseUrl))
    const keyOk = urlOk && await read(panel, setFieldExpression('[data-settings-destination="model-chat"]:not([hidden])', "API Key", FIXTURE_KEY))
    const nameOk = keyOk && await read(panel, setFieldExpression('[data-settings-destination="model-chat"]:not([hidden])', "模型名称", MODEL_NAME))
    const visionOk = nameOk && await read(panel, `(() => {
      const root = document.querySelector('[data-settings-destination="model-chat"]:not([hidden])')
      const label = root && [...root.querySelectorAll("label")].find(item => item.textContent.trim() === "主模型看图")
      ${ASSIGN}
      const select = label && label.parentElement && label.parentElement.querySelector("select")
      if (!select) return false
      return assign(select, "on")
    })()`)
    return visionOk || null
  }, 10000)
  if (!drafted) fail("MODEL")
  await click(`el.classList.contains("cm-settings-back")`)
  await click(`el.getAttribute("aria-label")==="看图与截图"`)
  const visionOn = await read(panel, `(() => {
    const root = document.querySelector('[data-settings-destination="model-vision"]:not([hidden])')
    const label = root && [...root.querySelectorAll("label")].find(item => item.textContent.includes("启用截图视觉分析"))
    const box = label && label.querySelector('input[type=checkbox]')
    if (!box || box.disabled) return false
    if (!box.checked) box.click()
    return box.checked
  })()`)
  if (!visionOn) fail("MODEL")
  await click(`el.classList.contains("cm-settings-save") && !el.disabled`)
  await waitText("对话设置已保存")
  await waitText(MODEL_NAME)

  facts.stage = "COORDINATE"
  await settingsHome()
  await click(`el.getAttribute("aria-label")==="工具与集成"`)
  await click(`el.getAttribute("aria-label")==="桌面操作"`)
  await click(`el.textContent.trim()==="打开应用面板"`)
  const globalClicked = await poll(() => read(panel, `(() => {
    const label = [...document.querySelectorAll("label")].find(item => item.textContent.includes("坐标操作") && item.querySelector('input[type=checkbox]'))
    const box = label && label.querySelector("input")
    if (!box || box.disabled || box.checked) return false
    box.click()
    return true
  })()`).then(value => value || null), 10000)
  if (!globalClicked) fail("COORDINATE")
  const cockpitOf = () => attachCockpit(worker, WebSocket, targets, targetSocket)
  await requireOwnerGate(panel, "global")

  facts.stage = "APP"
  await click(`el.textContent.includes("添加应用")`)
  await click(`el.textContent.includes("手动粘贴路径")`)
  const added = await read(panel, `(() => {
    const pathInput = [...document.querySelectorAll("input")].find(item => item.placeholder && item.placeholder.includes("app.exe") && !item.closest("[hidden]"))
    const nameInput = [...document.querySelectorAll("input")].find(item => item.placeholder && item.placeholder.includes("显示名称") && !item.closest("[hidden]"))
    ${ASSIGN}
    if (!pathInput || !nameInput) return false
    if (!assign(pathInput, ${JSON.stringify(exe)})) return false
    if (!assign(nameInput, ${JSON.stringify(APP_NAME)})) return false
    return pathInput.value.length > 0 && nameInput.value === ${JSON.stringify(APP_NAME)}
  })()`)
  if (!added) fail("APP")
  await click(`el.textContent.trim()==="添加"`)
  await waitText(APP_NAME)
  await read(panel, clickExpression(`el.textContent.trim()==="知道了"`))
  await click(`el.getAttribute("title")==="更多操作"`)
  await click(`el.textContent.includes("允许坐标操作") && !el.textContent.includes("✓")`)
  await requireOwnerGate(panel, "app")
  await click(`el.getAttribute("aria-label")==="收起面板"`)
  if (await read(panel, `!!document.querySelector('button[aria-label="关闭设置"]:not([disabled])')`)) await click(`el.getAttribute("aria-label")==="关闭设置"`)

  const composerReady = async () => {
    const selected = await read(panel, `(() => {
      const visible = el => !!el && !el.closest("[hidden]") && !el.disabled && el.getAttribute("aria-disabled") !== "true"
      const start = [...document.querySelectorAll("button.cm-first-conversation")].find(visible)
      if (start) { start.click(); return false }
      const input = document.querySelector('textarea[aria-label="消息内容"]')
      return !!(input && !input.disabled)
    })()`)
    return selected ? true : null
  }

  facts.stage = "CHAT_REJECT"
  if (!await poll(composerReady, 15000)) fail("COMPOSER_DISABLED")
  const rejected = await sendAndConfirm(panel, worker, WebSocket, targets, targetSocket, receiver, "reject")
  facts.retentionShown = rejected.retention
  facts.targetShown = rejected.target
  facts.loopbackShown = rejected.loopback
  facts.counts.afterReject = receiver.received.length
  facts.audit.afterReject = readAudit(dataDir, receiver.port).count
  if (!rejected.retention || !rejected.target || !rejected.loopback || !rejected.image) fail("CHAT_REJECT")
  if (receiver.received.length !== 0 || facts.audit.afterReject !== 0) fail("AUDIT_MISMATCH")

  facts.stage = "CHAT_ALLOW"
  const allowed = await sendAndConfirm(panel, worker, WebSocket, targets, targetSocket, receiver, "allow")
  const audit = readAudit(dataDir, receiver.port)
  facts.counts.afterAllow = receiver.received.length
  facts.audit.afterAllow = audit.count
  facts.audit.hostLoopback = audit.hostLoopback
  facts.audit.pixels = audit.pixels
  facts.audit.key = audit.key
  facts.previewMatch = allowed.digest === receiver.received[0]?.digest
  facts.previewBytes = allowed.bytes
  facts.receivedBytes = receiver.received[0]?.bytes ?? null
  if (!allowed.retention || !allowed.image || !facts.previewMatch) fail("PREVIEW_MISMATCH")
  if (receiver.received.length !== 1 || audit.count !== 1 || !audit.hostLoopback || audit.pixels || audit.key) fail("AUDIT_MISMATCH")
  if (!await poll(() => read(panel, SEND_IDLE).then(value => value || null), 30000)) fail("CHAT_ALLOW")

  facts.stage = "REVOKE"
  await openApps(panel, click, settingsHome)
  const unchecked = await read(panel, `(() => {
    const label = [...document.querySelectorAll("label")].find(item => item.textContent.includes("坐标操作") && item.querySelector('input[type=checkbox]:checked'))
    const box = label && label.querySelector("input")
    if (!box) return false
    box.click()
    return true
  })()`)
  if (!unchecked) fail("REVOKE")
  const disabled = await poll(() => read(panel, `(() => { const label=[...document.querySelectorAll("label")].find(item => item.textContent.includes("坐标操作") && item.querySelector("input")); return !!(label && !label.querySelector("input").checked) })()`).then(value => value || null), 10000)
  if (!disabled) fail("REVOKE")
  await click(`el.getAttribute("aria-label")==="收起面板"`)
  const mark = facts.model.tool + facts.model.idle
  blocked = ""
  await sendMarker(panel)
  const quiet = await poll(async () => {
    const cockpit = await attachCockpit(worker, WebSocket, targets, targetSocket)
    const image = await read(cockpit, READ_CONFIRM)
    if (image?.retention || image?.tool === "computer.share_window_image") fail("REVOKE")
    const panelState = await read(panel, READ_CONFIRM)
    // Counts of what was on the pages this turn, so a quiet that never came
    // names the page state instead of saying nothing.
    if (cockpit) sight.cockpit += 1
    if (panelState?.card) sight.panelCard += 1
    if (panelState?.cardTool) sight.panelCardTool += 1
    if (panelState?.allow) sight.panelAllow += 1
    if (panelState?.chat) sight.panelChat += 1
    if (panelState?.settings) sight.panelSettings += 1
    if (panelState?.retention || panelState?.tool === "computer.share_window_image") sight.frameCard += 1
    // A refused read ends the turn with a terminal chat.error: the companion's
    // own end-of-turn frame, seen on the socket, is as good as an idle composer.
    // The panel's idle state stays the other signal; both leave the frame and
    // receiver checks above untouched.
    const ended = (await read(panel, SEND_IDLE)) || sight.chatError > 0
    return ended && facts.model.tool + facts.model.idle > mark && facts.model.vision === 1 ? true : null
  }, 40000)
  if (!quiet || receiver.received.length !== 1) fail("REVOKE")
  facts.counts.afterRevoke = receiver.received.length

  facts.stage = "CONFIRM_RESTORED"
  await openApps(panel, click, settingsHome)
  const rechecked = await read(panel, `(() => {
    const label = [...document.querySelectorAll("label")].find(item => item.textContent.includes("坐标操作") && item.querySelector('input[type=checkbox]'))
    const box = label && label.querySelector("input")
    if (!box || box.disabled || box.checked) return false
    box.click()
    return true
  })()`)
  if (!rechecked) fail("CONFIRM_NOT_RESTORED")
  await requireOwnerGate(panel, "global")
  await click(`el.getAttribute("aria-label")==="收起面板"`)
  const restored = await sendAndConfirm(panel, worker, WebSocket, targets, targetSocket, receiver, "reject")
  facts.confirmRestored = restored.retention === true && restored.image === true && receiver.received.length === 1
  facts.counts.afterRestored = receiver.received.length
  if (!facts.confirmRestored) fail("CONFIRM_NOT_RESTORED")
  facts.stage = "COMPLETE"
}

async function openApps(panel, click, settingsHome) {
  await click(`el.getAttribute("aria-label")==="更多工具与设置"`)
  await click(`el.getAttribute("role")==="menuitem" && el.textContent.trim()==="设置"`)
  await settingsHome()
  await click(`el.getAttribute("aria-label")==="工具与集成"`)
  await click(`el.getAttribute("aria-label")==="桌面操作"`)
  await click(`el.textContent.trim()==="打开应用面板"`)
}

async function sendMarker(panel) {
  if (blocked && facts.stage !== "REVOKE") fail(blocked)
  const typed = await read(panel, `(() => {
    const visible = el => !!el && !el.closest("[hidden]") && !el.disabled && el.getAttribute("aria-disabled") !== "true"
    if ([...document.querySelectorAll("button.cm-first-conversation")].some(visible)) return false
    ${ASSIGN}
    const input = document.querySelector('textarea[aria-label="消息内容"]')
    if (!input || input.disabled) return false
    if (!assign(input, ${JSON.stringify("请读取虚构记事本窗口 " + MARKER)})) return false
    return input.value.includes(${JSON.stringify(MARKER)})
  })()`)
  if (!typed) fail("COMPOSER_DISABLED")
  chatSentAt = Date.now()
  resetSight()
  const sent = await read(panel, clickExpression(`el.getAttribute("title")==="发送" && !el.disabled`))
  if (!sent) fail("COMPOSER_DISABLED")
}

async function sendAndConfirm(panel, worker, WebSocket, targets, targetSocket, receiver, decision) {
  const seen = receiver.received.length
  blocked = ""
  await sendMarker(panel)
  estopDirAt = -1
  estopReadyAt = -1
  const end = Date.now() + 120000
  while (Date.now() < end) {
    noteEstopStartup()
    if (Date.now() > deadline) fail("TIMEOUT")
    if (blocked && facts.stage !== "REVOKE") fail(blocked)
    sight.turns += 1
    const cockpit = await attachCockpit(worker, WebSocket, targets, targetSocket)
    const state = cockpit ? await read(cockpit, READ_CONFIRM) : null
    const panelState = await read(panel, READ_CONFIRM)
    // What else was on the pages this turn: a cockpit page, the side panel's confirmation bars and allow buttons. Counts only.
    if (cockpit) sight.cockpit += 1
    if (panelState?.card) sight.panelCard += 1
    if (panelState?.cardTool) sight.panelCardTool += 1
    if (panelState?.allow) sight.panelAllow += 1
    if (panelState?.chat) sight.panelChat += 1
    if (panelState?.settings) sight.panelSettings += 1
    if (state?.nonce && cockpit) {
      sight.nonce += 1
      await requireOwnerGate(panel, "chat")
      continue
    }
    if (state && (state.retention || state.tool === "computer.share_window_image")) {
      sight.frameCard += 1
      const preview = await previewDigest(cockpit)
      if (!preview?.image || !state.allowEnabled) { await sleep(200); continue }
      if (decision === "reject" && facts.counts.before === undefined) {
        facts.counts.before = receiver.received.length
        if (facts.counts.before !== seen) fail("AUDIT_MISMATCH")
      }
      const button = decision === "allow" ? "允许" : "拒绝"
      const clicked = await read(cockpit, clickExpression(`el.textContent.trim()===${JSON.stringify(button)}`))
      if (!clicked) fail(facts.stage)
      if (decision === "allow") {
        const arrived = await poll(() => Promise.resolve(receiver.received.length > seen ? true : null), 20000)
        if (!arrived) fail("AUDIT_MISMATCH")
      } else {
        await poll(() => read(panel, SEND_IDLE).then(value => value || null), 30000)
      }
      return preview
    }
    const panelCard = await read(panel, `(() => {
      const near = (el, needle) => {
        let node = el
        for (let i = 0; i < 8 && node; i += 1) {
          if ((node.innerText || "").includes(needle)) return true
          node = node.parentElement
        }
        return false
      }
      const buttons = [...document.querySelectorAll("button")].filter(el => !el.closest("[hidden]") && el.textContent.trim() === "允许")
      const image = buttons.find(el => near(el, "computer.share_window_image"))
      const task = buttons.find(el => near(el, "host_computer") && !near(el, "computer.share_window_image"))
      const chosen = image || task
      if (!chosen) return null
      return { tool: image ? "image" : "task", allowEnabled: !chosen.disabled }
    })()`)
    const cockpitTask = state?.tool === "host_computer" && state.allowEnabled
    if (!cockpitTask && panelCard && !panelCard.allowEnabled) {
      sight.taskCard += 1
      await read(panel, clickExpression(`el.textContent.trim()==="确认台"`))
      await sleep(300)
      continue
    }
    if (!cockpitTask && panelCard?.tool === "task" && panelCard.allowEnabled) {
      sight.taskCard += 1
      const clicked = await read(panel, `(() => {
        const near = (el, needle) => {
          let node = el
          for (let i = 0; i < 8 && node; i += 1) {
            if ((node.innerText || "").includes(needle)) return true
            node = node.parentElement
          }
          return false
        }
        const allow = [...document.querySelectorAll("button")].find(el => !el.closest("[hidden]") && !el.disabled && el.textContent.trim() === "允许" && near(el, "host_computer") && !near(el, "computer.share_window_image"))
        if (!allow) return false
        allow.click()
        return true
      })()`)
      if (!clicked) fail(facts.stage)
      sight.taskAllow += 1
      await sleep(250)
      continue
    }
    const task = (state?.tool === "host_computer" && state.allowEnabled && state) || (panelState?.tool === "host_computer" && panelState.allowEnabled && panelState)
    if (task) {
      sight.taskCard += 1
      await parkWindows(worker)
      if (cockpit) {
        await read(cockpit, `(() => { const label=[...document.querySelectorAll("label")].find(item => item.textContent.includes("本会话自动同意")); const box=label && label.querySelector('input[type=checkbox]'); if (box && box.checked) box.click(); return true })()`)
      }
      const where = state?.allowEnabled ? cockpit : panel
      const clicked = await read(where, clickExpression(`el.textContent.trim()==="允许"`))
      if (!clicked) fail(facts.stage)
      sight.taskAllow += 1
      await sleep(250)
      continue
    }
    await sleep(250)
  }
  fail(facts.stage)
}

// Exit codes: 0 the acceptance completed and passed; 3 it stopped at a
// device-owner control that was shown and settled as not granted (the receipt
// records the rest as not observed); 1 any other failure. A stop is never a
// pass: the receipt's stage is not COMPLETE and its `passed` is false.
let direct = false
try { direct = !!process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url)) } catch { direct = false }
if (direct) {
  let code = 1
  let stopped = false
  try {
    await main()
    code = facts.stage === "COMPLETE" ? 0 : 1
  } catch (error) {
    stopped = error?.stop === true
    facts.detail = stopped ? "OWNER_GATE" : FAIL_CODES.includes(error?.code) ? error.code : (error?.message === "OWNED_ACCEPTANCE_REFUSED" && FAIL_CODES.includes(facts.stage) ? facts.stage : "FAILED")
    if (chatSentAt) failedAfterMs = Date.now() - chatSentAt
    if (!stopped && FAIL_CODES.includes(facts.detail)) facts.codes.push(facts.detail)
    code = stopped ? 3 : 1
    // The stage has already failed. Read the companion, ask the recognizer once,
    // and report when the helper's directory or ready file was first seen.
    // None of these changes the refusal.
    if (!stopped && chatSentAt && facts.detail !== "TIMEOUT") {
      try { await settleTail() } catch { /* observation only */ }
      try { ocrCodes = [await probeOcrLanguage(ownedEnv)].filter(Boolean) } catch { /* a probe that cannot run says nothing */ }
      try {
        noteEstopStartup()
        const preview = failedReading({ failure: FAIL_CODES.includes(facts.detail) ? facts.detail : "", when: failedAfterMs >= 0 ? failedAfter(failedAfterMs) : "", sinceMs: chatSentAt, counts: sight, own: facts.codes, ocr: ocrCodes, ...companionFiles() })
        if (preview.includes("ESTOP_WAIT_NO_MARKER_RUNNING_SILENT_SAME_DIR_ABSENT")) {
          const late = estopLateCode(estopReadyAt, estopDirAt)
          if (late) facts.codes.push(late)
        }
      } catch { /* the sample never changes the refusal */ }
    }
  } finally {
    const failure = !stopped && FAIL_CODES.includes(facts.detail) ? facts.detail : ""
    // A passing receipt stays what it was. Only a failed run carries the reading;
    // a stop at the device-owner control carries its own record instead.
    const reading = code === 0 || stopped ? [] : failedReading({ failure, when: failedAfterMs >= 0 ? failedAfter(failedAfterMs) : "", sinceMs: chatSentAt, counts: sight, own: facts.codes, ocr: ocrCodes,
      ...companionFiles() })
    facts.codes = stopped ? [] : [...new Set([...reading, ...scanCodes()])]
    for (const client of clients) try { client.abort() } catch { /* already closed */ }
    for (const socket of sockets) try { socket.destroy() } catch { /* already closed */ }
    if (server) server.close()
    for (const child of [...children].reverse()) killOwned(child)
    process.stdout.write(JSON.stringify(projectReceipt(facts)) + "\n")
  }
  process.exitCode = code
}
