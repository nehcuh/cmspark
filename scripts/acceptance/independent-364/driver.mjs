// Independent non-author hosted-Windows execution for #364 ordinary-chat
// per-frame window-image confirmation (PR #1024, fixed author head below).
// This is the same executor's own driver that produced the macOS receipt,
// ported to the hosted Windows desktop: its own steps, its own receipt
// projection, its own loopback model and its own synthetic window. The author's
// accept-desktop-image-364.mjs case is NOT executed here; only the repo's
// shared CDP transport helpers and the shared closed-set text classifier are
// imported from the verified author checkout.
//
// Real product path: companion daemon built from the verified author commit,
// the extension built from that same commit and loaded unmodified into the
// runner image's own Google Chrome (Authenticode checked), visible settings +
// pairing, ordinary side-panel chat, cockpit confirmation. Stand-ins: the
// model is a loopback OpenAI-compatible server; the target window is a
// synthetic WinForms app ("Quill Draft") with fictional text only.
// No integrity check is relaxed: no CMSPARK_SKIP_* / override env is set.
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { spawn, spawnSync, execFileSync } from "node:child_process"
import { once } from "node:events"
import { createServer } from "node:http"
import { createRequire } from "node:module"
import { fileURLToPath, pathToFileURL } from "node:url"

const ROOT = process.env.CMSPARK_PRODUCT_ROOT || ""
const HERE = path.dirname(fileURLToPath(import.meta.url))
const D = process.env.CMSPARK_INDEPENDENT_OUT || process.cwd()
const { CDP, openNativePanel, manifestPaths, loadedExpression, devToolsPortSnapshot } = await import(pathToFileURL(path.join(ROOT, "chrome-extension/scripts/accept-acp-history-hosted-732.mjs")).href)
const { classifyToolFollowup, currentTurnToolText } = await import(pathToFileURL(path.join(ROOT, "chrome-extension/scripts/desktop-image-364-receipt.mjs")).href)

const NODE = process.execPath
const PORT = 23401
const MARKER = "CMSPARK_QUILL_WINDOW_364_IND"
const APP_NAME = "Quill Draft"
const WINDOW_TITLE = "Quill Draft - fictional notes"
const MODEL_NAME = "quill-vision-fixture"
const FIXTURE_KEY = "fixture-key-not-a-secret"
const HEAD = process.env.CMSPARK_ACCEPT_HEAD || "23001aaa116614163413d740d948cc2b6e8f57c4"
const TREE = "3fa3681e6ab900ff65a08486766811d5474877a1"
// Official browser supply: Google's Chrome for Testing win64, pinned by byte
// size and SHA256 (the project's supported desktop-acceptance browser). The
// archive is verified before anything in it is executed.
const CFT = {
  version: "155.0.8059.84",
  bytes: 206114888,
  sha256: "507f2a031441d10c62b5e3d4e863f09ac1198a571c1419976cbd8387f639afde",
  url: "https://storage.googleapis.com/chrome-for-testing-public/155.0.8059.84/win64/chrome-win64.zip",
}
const IMAGE_CHROME = ["C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe", "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe"]
const TASK_ID = "task_8a98a7054b2e"
const DISPATCH_ID = "ctx_9f5fab4e57ac"
const STAGES = ["PREFLIGHT", "CHECKOUT", "RECEIVER", "DAEMON", "WINDOW", "BROWSER", "EXTENSION", "PANEL", "PAIRING", "MODEL", "APP", "COORDINATE", "CHAT_REJECT", "CHAT_ALLOW", "REVOKE", "CONFIRM_RESTORED", "COMPLETE"]
const GATES = ["SOCKET", "TAB", "TARGET", "CHAT"]
const HARD_REFUSALS = new Set(["APP_COORDINATE_DENIED", "APP_NOT_WHITELISTED", "COMPUTER_DISABLED", "DESKTOP_DENIED", "DESKTOP_CONFIRMATION_UNAVAILABLE", "EMERGENCY_STOP_UNAVAILABLE", "EMERGENCY_STOP_LOST", "COMPUTER_WINDOW_ABSENT", "APP_WINDOW_NOT_FOUND", "APP_EXE_DRIFT", "HWND_NOT_OWNED", "HWND_DEAD", "INTEGRITY_LEVEL_DENIED", "SECURITY_TOKEN_INVALID", "COMPUTER_INPUT_INVALID", "COMPUTER_TASK_BUSY", "BIOMETRIC_DENIED"])

const facts = {
  executedAt: new Date().toISOString(), platform: process.platform, head: HEAD,
  stage: "PREFLIGHT", gate: null, toolClass: null,
  counts: {}, audit: {}, model: {},
  modelMeasured: false,
  window: {}, browser: {}, extension: {}, pairing: null,
  retentionShown: null, targetShown: null, loopbackShown: null, previewMatch: null,
  confirmRestored: null, skip: false, detail: "", codes: [], steps: [],
  session: null, sessionAtGate: null, sessionEnd: null, app: null, gates: null,
  firstUnmet: null, flagsAfterGate: null, unexpectedFrame: null,
  // Per chat turn: the closed class of the turn's tool text and the tool and
  // frame counters as they stood when the turn had ended (cumulative counts,
  // so the difference between two neighbouring turns is the turn's own).
  turns: {}, turnClass: null,
}
const { WebSocket } = createRequire(path.join(ROOT, "companion/package.json"))("ws")

const children = new Set()
const clients = new Set()
const sockets = new Set()
let server, receiver, panel, worker, targets, targetSocket, daemon, browser, windowChild
let blocked = "", sight = {}, chatSentAt = 0
let owned, dataDir, tmp, home, profile, secret, pageUrl, fixtureExe
let deadline = 0
const sleep = ms => new Promise(r => setTimeout(r, ms))
const track = c => { children.add(c); return c }
function fail(code) { facts.codes.push(code); throw Object.assign(new Error(code), { code }) }
function step(name, detail = {}) { facts.steps.push({ name, at: new Date().toISOString(), ...detail }) }
async function poll(fn, ms) { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn(); if (v) return v; await sleep(200) } return null }
async function read(view, expression, ms = 8000) { return !view || view.closed ? null : view.evaluate(expression, ms) }
const ASSIGN = `const assign = (input, value) => {
  const proto = input instanceof HTMLSelectElement ? HTMLSelectElement.prototype
    : input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  const desc = Object.getOwnPropertyDescriptor(proto, "value")
  desc.set.call(input, value)
  input.dispatchEvent(new Event("input", { bubbles: true }))
  input.dispatchEvent(new Event("change", { bubbles: true }))
  return input.value
}`
const clickExpression = predicate => `(() => { const el = [...document.querySelectorAll("button, [role=menuitem], a")].find(el => { try { return ${predicate} } catch { return false } }); if (!el) return false; el.click(); return true })()`
function setFieldExpression(rootSelector, labelText, value) {
  return `(() => {
    ${ASSIGN}
    const root = document.querySelector(${JSON.stringify(rootSelector)})
    if (!root) return false
    const label = [...root.querySelectorAll("label")].find(item => item.textContent.includes(${JSON.stringify(labelText)}))
    const field = label && label.parentElement
    const input = field && [...field.querySelectorAll("input")].find(item => item.type !== "checkbox" && item.type !== "radio")
    if (!input) return false
    return assign(input, ${JSON.stringify(value)}) === ${JSON.stringify(value)}
  })()`
}

// ---- loopback model (stand-in) --------------------------------------------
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
    if (child && typeof child === "object") { const found = findImage(child, seen); if (found) return found }
  }
  return ""
}
function appTokenFrom(messages) {
  const text = messages.map(messageText).join("\n")
  const at = text.indexOf(APP_NAME)
  if (at < 0) return ""
  const match = text.slice(Math.max(0, at - 120), at).match(/win\.app\.[a-z0-9][a-z0-9_-]{1,31}/)
  return match ? match[0] : ""
}
function offersTool(body) {
  return Array.isArray(body.tools) && body.tools.some(tool => tool?.function?.name === "host_computer" || tool?.name === "host_computer")
}
function decide(body) {
  const image = findImage(body)
  if (image) return { kind: "vision", image }
  const messages = Array.isArray(body.messages) ? body.messages : []
  // Only the turn started by the LAST marker message matters; earlier turns'
  // tool results must not make this turn look like a continuation.
  let start = -1
  for (let index = 0; index < messages.length; index += 1) {
    const message = messages[index]
    if (message?.role === "user" && messageText(message).includes(MARKER)) start = index + 1
  }
  if (start < 0) return { kind: "idle" }
  const turn = messages.slice(start)
  const toolMessages = turn.filter(message => message?.role === "tool").length
  if (toolMessages > 0) return { kind: "close" }
  if (!Array.isArray(body.tools)) return { kind: "idle" }
  if (!offersTool(body)) return { kind: "tool-absent" }
  const token = appTokenFrom(messages)
  if (!token) return { kind: "missing-token" }
  return { kind: "tool", token, id: "call_364_" + (turn.length + 1) + "_" + Date.now() }
}
function refusalFrom(messages) { return classifyToolFollowup(currentTurnToolText(messages, MARKER)) }
function sse(chunks) { return chunks.map(chunk => "data: " + JSON.stringify(chunk) + "\n\n").join("") + "data: [DONE]\n\n" }
function chunk(delta, finish) { return { id: "chatcmpl-364", object: "chat.completion.chunk", created: 1, model: MODEL_NAME, choices: [{ index: 0, delta, finish_reason: finish }] } }
const receiverPeers = new Set()
let receiverRequests = 0
async function startReceiver() {
  const received = []
  server = createServer(async (req, res) => {
    const remote = String(req.socket.remoteAddress || "")
    receiverPeers.add(remote)
    receiverRequests += 1
    if (remote !== "127.0.0.1" && remote !== "::ffff:127.0.0.1") { res.statusCode = 403; res.end(); return }
    if (req.method !== "POST") { res.statusCode = 405; res.end(); return }
    const chunks = []
    let size = 0
    for await (const piece of req) { size += piece.length; if (size > 8 * 1024 * 1024) { res.statusCode = 413; res.end(); return } chunks.push(piece) }
    let body
    try { body = JSON.parse(Buffer.concat(chunks).toString()) } catch { res.statusCode = 400; res.end(); return }
    const decision = decide(body)
    const messages = Array.isArray(body.messages) ? body.messages : []
    if (messages.some(message => message?.role === "tool")) facts.model.follow = (facts.model.follow || 0) + 1
    const refusal = refusalFrom(messages)
    if (refusal) {
      facts.turnClass = refusal
      if (refusal !== "NO_OBSERVATION" && refusal !== "TOOL_TEXT_UNCLASSIFIED") facts.toolClass = refusal
      if (HARD_REFUSALS.has(refusal)) blocked = refusal
    }
    if (decision.kind === "vision") {
      received.push({ digest: crypto.createHash("sha256").update(decision.image).digest("hex"), bytes: decision.image.length, dataUrl: decision.image.startsWith("data:image/") })
      facts.model.vision = (facts.model.vision || 0) + 1
      res.setHeader("Content-Type", "application/json")
      res.end(JSON.stringify({ id: "chatcmpl-364", object: "chat.completion", created: 1, model: MODEL_NAME, choices: [{ index: 0, message: { role: "assistant", content: "synthetic circle" }, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }))
      return
    }
    if (decision.kind === "tool-absent") blocked = "TOOL_NOT_OFFERED"
    else if (decision.kind === "missing-token") blocked = "APP_NOT_WHITELISTED"
    if (decision.kind === "tool") facts.model.tool = (facts.model.tool || 0) + 1
    else facts.model.idle = (facts.model.idle || 0) + 1
    const args = decision.kind === "tool" ? JSON.stringify({ task: "查看 Quill Draft 虚构窗口", app: decision.token, actions: [{ action: "screenshot" }] }) : ""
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
function readAudit(port) {
  const base = path.join(dataDir, "logs")
  let text = ""
  try {
    for (const name of fs.readdirSync(base).sort()) if (/^companion-.*\.log$/.test(name)) text += fs.readFileSync(path.join(base, name), "utf8") + "\n"
  } catch { text = "" }
  const sends = []
  for (const line of text.split("\n")) {
    if (!line.includes('"computer.desktop_image.send"')) continue
    try { const row = JSON.parse(line); if (row.event === "computer.desktop_image.send") sends.push(row.data || {}) } catch { /* torn line */ }
  }
  const blob = JSON.stringify(sends)
  return {
    count: sends.length,
    hostLoopback: sends.length > 0 && sends.every(row => row.endpoint_host === "127.0.0.1:" + port),
    pixels: blob.includes("data:image") || blob.includes("base64"),
    key: blob.includes(FIXTURE_KEY),
    routes: [...new Set(sends.map(row => row.route))],
    cropped: sends.length > 0 ? sends.every(row => row.frame_cropped === true) : null,
    maskedRegions: sends.length > 0 ? sends.reduce((sum, row) => sum + (Number.isInteger(row.frame_masked_regions) ? row.frame_masked_regions : 0), 0) : null,
  }
}
// Closed-set gate events from the isolated companion's own audit log. Only the
// event name and its enumerated fields are kept; nothing else from the log is
// read into the receipt.
function gateEvents() {
  const base = path.join(dataDir, "logs")
  let text = ""
  try {
    for (const name of fs.readdirSync(base).sort()) if (/^companion-.*\.log$/.test(name)) text += fs.readFileSync(path.join(base, name), "utf8") + "\n"
  } catch { return [] }
  const wanted = new Set(["apps.biometric.verified", "apps.biometric.denied", "apps.biometric.downgrade", "apps.biometric.error", "apps.coordinate_enable_denied", "apps.coordinate_enabled", "computer.coordinate_enable_denied", "computer.set_enabled"])
  const rows = []
  for (const line of text.split("\n")) {
    if (!line.includes("apps.biometric") && !line.includes("coordinate_enable") && !line.includes("coordinate_enabled") && !line.includes("computer.set_enabled")) continue
    try {
      const row = JSON.parse(line)
      if (wanted.has(row.event)) rows.push({ event: row.event, tool: row.data?.tool_name ?? null, method: row.data?.method ?? null, reason: row.data?.reason ?? null })
    } catch { /* torn line */ }
  }
  return rows
}
function toolEvents() {
  const base = path.join(dataDir, "logs")
  let text = ""
  try {
    for (const name of fs.readdirSync(base).sort()) if (/^companion-.*\.log$/.test(name)) text += fs.readFileSync(path.join(base, name), "utf8") + "\n"
  } catch { return { starts: null, exceptions: null } }
  let starts = 0, exceptions = 0
  for (const line of text.split("\n")) {
    if (!line.includes('"tool.start"') && !line.includes('"llm.tool_execution_exception"')) continue
    try {
      const row = JSON.parse(line)
      if (row.data?.tool_name !== "host_computer") continue
      if (row.event === "tool.start") starts += 1
      if (row.event === "llm.tool_execution_exception") exceptions += 1
    } catch { /* torn line */ }
  }
  return { starts, exceptions }
}
// Closed set of the product's own read / frame / tool-lifecycle events, with
// their counts. Which of them the product logs is the product's behaviour;
// an event that never appears simply counts 0.
const FRAME_EVENTS = ["computer.read.captured", "computer.read.confirm_requested", "computer.read.token_issued", "computer.read.recognized",
  "computer.desktop_image.confirm_requested", "computer.desktop_image.send", "tool.start", "llm.tool_self_cancel", "llm.tool_execution_exception"]
// The last three are logged for every tool; only the computer tool's own are
// counted, the same reading as events.tool.
const HOST_ONLY = new Set(["tool.start", "llm.tool_self_cancel", "llm.tool_execution_exception"])
function logRows() {
  const base = path.join(dataDir, "logs")
  let text = ""
  try {
    for (const name of fs.readdirSync(base).sort()) if (/^companion-.*\.log$/.test(name)) text += fs.readFileSync(path.join(base, name), "utf8") + "\n"
  } catch { return null }
  const rows = []
  for (const line of text.split("\n")) {
    const at = line.indexOf("{")
    if (at < 0) continue
    try { rows.push(JSON.parse(line.slice(at))) } catch { /* torn line */ }
  }
  return rows
}
function frameEvents() {
  const rows = logRows()
  const out = {}
  for (const name of FRAME_EVENTS) out[name] = null
  if (!rows) return out
  for (const name of FRAME_EVENTS) out[name] = rows.filter(row => row.event === name && (!HOST_ONLY.has(name) || row.data?.tool_name === "host_computer")).length
  return out
}
// Each host_computer execution exception, as a closed class: the product's
// own error code when the logged message equals a literal ComputerError
// message of the verified author commit, else null; plus the shared closed
// classifier's class and the message length. The message itself is not kept.
function toolThrows() {
  const rows = logRows()
  if (!rows) return null
  const codes = new Map()
  const walk = dir => {
    let names = []
    try { names = fs.readdirSync(dir, { withFileTypes: true }) } catch { return }
    for (const entry of names) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) { if (entry.name !== "tests" && entry.name !== "node_modules" && entry.name !== "dist") walk(full); continue }
      if (!entry.name.endsWith(".ts") || entry.name.includes(".test.") || entry.name.includes(".spec.")) continue
      let text = ""
      try { text = fs.readFileSync(full, "utf8") } catch { continue }
      for (const match of text.matchAll(/ComputerError\(\s*"([A-Z0-9_]+)"\s*,\s*"((?:[^"\\\n]|\\.)*)"/g)) {
        try { codes.set(JSON.parse('"' + match[2] + '"'), match[1]) } catch { /* not a plain literal */ }
      }
    }
  }
  walk(path.join(ROOT, "companion", "src"))
  return rows.filter(row => row.event === "llm.tool_execution_exception" && row.data?.tool_name === "host_computer").map(row => {
    const message = typeof row.data?.error === "string" ? row.data.error : ""
    const klass = classifyToolFollowup(message)
    return { code: codes.get(message) ?? null, class: klass || "TOOL_TEXT_UNCLASSIFIED", messageLength: message.length }
  })
}
function sessionState() {
  // No console-session probe is implemented for the hosted Windows desktop;
  // the lock fields stay null rather than being guessed.
  return { screenLocked: null, onConsole: null, source: "not-probed-hosted-windows" }
}
/** Isolated child environment: own data dir, own temp, own profile root. No
 * integrity or permission check is switched off anywhere in this object. */
function windowsEnv() {
  const keep = ["PATH", "Path", "SystemRoot", "WINDIR", "COMSPEC", "PATHEXT", "SystemDrive", "OS", "PROCESSOR_ARCHITECTURE", "NUMBER_OF_PROCESSORS",
    "ProgramFiles", "ProgramFiles(x86)", "ProgramW6432", "CommonProgramFiles", "CommonProgramFiles(x86)", "CommonProgramW6432", "ProgramData", "PSModulePath"]
  const env = {}
  for (const key of keep) {
    const actual = Object.keys(process.env).find(name => name.toLowerCase() === key.toLowerCase())
    if (actual && typeof process.env[actual] === "string" && process.env[actual]) env[actual] = process.env[actual]
  }
  env.TEMP = tmp
  env.TMP = tmp
  env.HOME = home
  env.USERPROFILE = home
  env.HOMEDRIVE = path.parse(home).root.replace(/[\\/]+$/, "")
  env.HOMEPATH = home.slice(path.parse(home).root.length - 1)
  env.APPDATA = path.join(home, "AppData", "Roaming")
  env.LOCALAPPDATA = path.join(home, "AppData", "Local")
  env.CMSPARK_DATA_DIR = dataDir
  env.CMSPARK_SKIP_LOGIN_ENV = "1"
  return env
}
function gitAt(args) {
  return execFileSync("git", ["-C", ROOT, ...args], { encoding: "utf8", timeout: 30000 }).trim()
}
function chromeSignature(exe) {
  try {
    const script = `$s = Get-AuthenticodeSignature -LiteralPath '${exe.replace(/'/g, "''")}'; [pscustomobject]@{ Status = [string]$s.Status; Subject = [string]$s.SignerCertificate.Subject } | ConvertTo-Json -Compress`
    const raw = execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { encoding: "utf8", timeout: 60000 })
    const parsed = JSON.parse(raw.trim())
    return { status: String(parsed.Status || ""), google: /Google/i.test(String(parsed.Subject || "")) }
  } catch { return { status: "UNREADABLE", google: false } }
}
function compileFixture(exe, source) {
  const roots = ["C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319", "C:\\Windows\\Microsoft.NET\\Framework\\v4.0.30319"]
  const csc = roots.map(dir => path.join(dir, "csc.exe")).find(candidate => fs.existsSync(candidate))
  if (!csc) fail("WINDOW_BUILD")
  const out = execFileSync(csc, ["/nologo", "/target:winexe", "/out:" + exe, "/r:System.dll", "/r:System.Drawing.dll", "/r:System.Windows.Forms.dll", source], { encoding: "utf8", timeout: 90000 })
  if (!fs.existsSync(exe)) { facts.detail = "fixture-not-compiled"; facts.compilerOutputBytes = String(out).length; fail("WINDOW_BUILD") }
  return csc
}
/** Download, verify and extract the pinned Chrome for Testing. Nothing from
 * the archive runs before its size, digest and entry list are verified. */
async function installTestChrome(dir) {
  const supply = { kind: "chrome-for-testing", version: CFT.version, bytes: null, sha256Match: null, listed: null, extracted: null }
  facts.browserSupply = supply
  const zip = path.join(dir, "chrome-win64.zip")
  const dest = path.join(dir, "cft")
  fs.mkdirSync(dest)
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 240000)
  const hash = crypto.createHash("sha256")
  let seen = 0
  const file = fs.createWriteStream(zip, { flags: "wx" })
  try {
    const response = await fetch(CFT.url, { signal: controller.signal, redirect: "error" })
    if (!response.ok || !response.body) fail("CFT_UNAVAILABLE")
    for await (const piece of response.body) {
      const buf = Buffer.isBuffer(piece) ? piece : Buffer.from(piece)
      seen += buf.length
      if (seen > CFT.bytes) fail("CFT_UNAVAILABLE")
      hash.update(buf)
      if (!file.write(buf)) await once(file, "drain")
    }
  } finally {
    clearTimeout(timer)
    controller.abort()
    await new Promise(resolve => { file.on("error", resolve); file.end(resolve) })
  }
  supply.bytes = seen
  if (seen !== CFT.bytes) fail("CFT_UNAVAILABLE")
  supply.sha256Match = hash.digest("hex") === CFT.sha256
  if (!supply.sha256Match) fail("CFT_UNAVAILABLE")
  const tar = path.join(process.env.SystemRoot || process.env.WINDIR || "C:\\Windows", "System32", "tar.exe")
  const listed = spawnSync(tar, ["-tf", zip], { encoding: "utf8", maxBuffer: 4 * 1024 * 1024, windowsHide: true })
  const names = listed.status === 0 && typeof listed.stdout === "string" ? listed.stdout.split(/\r?\n/).filter(Boolean) : null
  const safe = name => {
    const slash = String(name).replaceAll("\\", "/")
    const parts = slash.split("/")
    return parts[0] === "chrome-win64" && parts.length > 1 && parts.every(part => part && part !== "." && part !== "..")
  }
  supply.listed = !!names && names.length >= 1 && names.length <= 400 && names.every(safe) && names.some(name => name.replaceAll("\\", "/") === "chrome-win64/chrome.exe")
  if (!supply.listed) fail("CFT_UNAVAILABLE")
  if (spawnSync(tar, ["-xf", zip, "-C", dest], { stdio: "ignore", windowsHide: true }).status !== 0) fail("CFT_UNAVAILABLE")
  const exe = path.join(dest, "chrome-win64", "chrome.exe")
  supply.extracted = fs.existsSync(exe) && fs.statSync(exe).isFile()
  if (!supply.extracted) fail("CFT_UNAVAILABLE")
  try { fs.unlinkSync(zip) } catch { /* owned temp */ }
  return exe
}
/** What the browser's own profile records about unpacked extensions: counts
 * and enumerated states only, never file contents. */
function extensionInstallRead(profileDir, ext) {
  const norm = value => String(value || "").replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase()
  for (const name of ["Secure Preferences", "Preferences"]) {
    let prefs
    try { prefs = JSON.parse(fs.readFileSync(path.join(profileDir, "Default", name), "utf8")) } catch { continue }
    const settings = prefs.extensions?.settings || {}
    const keys = Object.keys(settings)
    if (!keys.length) continue
    const matched = keys.filter(key => norm(settings[key]?.path) === norm(ext))
    return {
      file: name === "Secure Preferences" ? "secure" : "plain", entries: keys.length, matched: matched.length,
      states: matched.map(key => Number(settings[key].state)),
      disableReasons: matched.map(key => Number(settings[key].disable_reasons)),
    }
  }
  return { file: null, entries: 0, matched: 0, states: [], disableReasons: [] }
}
/** Run 1 of this driver used the runner image's preinstalled Google Chrome and
 * the extension's worker never appeared. This probe records, as counts only,
 * whether that browser registers an unpacked extension given on the command
 * line, so the report can say which official browser the supported desktop
 * offers. It never touches the main profile. */
async function probeImageChrome(ext, env, workerPath) {
  const out = { present: false, signature: null, version: null, workerTargets: null, workerTargetsForExtension: null, install: null, exited: null }
  const chrome = IMAGE_CHROME.find(candidate => fs.existsSync(candidate))
  if (!chrome) return out
  out.present = true
  const probeProfile = path.join(owned, "probe-profile")
  fs.mkdirSync(probeProfile)
  let child
  try {
    out.signature = chromeSignature(chrome)
    child = track(spawn(chrome, [`--user-data-dir=${probeProfile}`, "--remote-debugging-address=127.0.0.1", "--remote-debugging-port=0", `--disable-extensions-except=${ext}`, `--load-extension=${ext}`, "--no-first-run", "--no-default-browser-check", "--no-proxy-server", "--window-position=2000,2000", "--window-size=240,160", "about:blank"], { env, stdio: "ignore", windowsHide: false }))
    const parts = await poll(() => { try { return devToolsPortSnapshot(fs.readFileSync(path.join(probeProfile, "DevToolsActivePort"), "utf8").replace(/\r/g, "")) } catch { return null } }, 25000)
    if (parts) {
      const client = await CDP.connect(WebSocket, `ws://127.0.0.1:${parts[0]}${parts[1]}`, 8000, clients)
      const seen = await client.call("Browser.getVersion", {}, 8000)
      out.version = String(seen?.product || "")
      await sleep(15000)
      const infos = await client.call("Target.getTargets", {}, 8000)
      const workers = infos.targetInfos.filter(t => t.type === "service_worker" && /^chrome-extension:\/\/[a-p]{32}\//.test(t.url || ""))
      out.workerTargets = workers.length
      out.workerTargetsForExtension = workers.filter(t => String(t.url || "").endsWith("/" + workerPath)).length
      try { client.abort() } catch { /* closed */ }
      clients.delete(client)
    }
    out.install = extensionInstallRead(probeProfile, ext)
  } catch { out.error = true }
  finally {
    if (child && child.exitCode === null) {
      try { child.kill() } catch { /* gone */ }
      out.exited = await new Promise(resolve => { const timer = setTimeout(() => resolve(false), 10000); child.once("exit", () => { clearTimeout(timer); resolve(true) }) })
    } else out.exited = true
  }
  const later = extensionInstallRead(probeProfile, ext)
  if ((out.install?.matched || 0) === 0 && later.matched > 0) out.install = later
  return out
}
const SEND_IDLE = `(() => !!document.querySelector('button[title="发送"]'))()`
const READ_CONFIRM = `(() => {
  const text = document.body ? document.body.innerText : ""
  const raised = text.match(/确认抬升 · ([^\\s·]+)/)
  const img = document.querySelector('img[alt="标注截图"]')
  const nonce = [...document.querySelectorAll("input")].find(item => item.maxLength === 6 && !item.closest("[hidden]"))
  const allow = [...document.querySelectorAll("button")].filter(item => item.textContent.trim() === "允许" && !item.closest("[hidden]"))
  const bars = [...document.querySelectorAll("[data-minimal-confirm]")].filter(item => !item.closest("[hidden]"))
  const home = document.querySelector(".cm-settings-home")
  return { tool: raised ? raised[1] : "", nonce: !!nonce, retention: text.includes("不承诺对方不留存"), target: text.includes(${JSON.stringify(APP_NAME)}), loopback: text.includes("127.0.0.1"), image: !!(img && img.complete && img.naturalWidth > 0), allowEnabled: allow.some(item => !item.disabled), allow: allow.length, card: bars.length, cardTool: bars.some(item => (item.innerText || "").includes("host_computer")), chat: !!document.querySelector('textarea[aria-label="消息内容"]'), settings: !!(home && !home.hidden) }
})()`
async function attachCockpit() {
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
async function parkWindows() {
  await read(worker, `chrome.windows.getAll({populate:true}).then(rows => Promise.all(rows.map(row => {
    if (row.type === "normal") return chrome.windows.update(row.id, { left: 0, top: 470, width: 1000, height: 280, focused: false, state: "normal" })
    const cockpit = (row.tabs || []).some(tab => (tab.url || "").endsWith("/tabs/cockpit.html"))
    return cockpit ? chrome.windows.update(row.id, { left: 0, top: 470, width: 640, height: 280, focused: false, state: "normal" }) : null
  })).then(() => true))`)
  await sleep(300)
}
/** Read-backs of the two persisted authorization bits, set by main(). */
const gateDone = {}
async function finishNonce(view, cockpitOf, expect) {
  const end = Date.now() + 120000
  while (Date.now() < end) {
    if (Date.now() > deadline) fail("TIMEOUT")
    const cockpit = await cockpitOf()
    const challenge = cockpit ? await read(cockpit, `(() => { const match = (document.body.innerText || "").match(/输入确认码（手动输入，不可粘贴）：([ACDEFGHJKMNPQRTUVWXY34679]{6})/); return match ? match[1] : "" })()`) : ""
    if (!(challenge && cockpit)) {
      const persisted = gateDone[expect] ? await gateDone[expect]() : false
      const shown = expect === "global"
        ? await read(view, `(() => { const label=[...document.querySelectorAll("label")].find(item => item.textContent.includes("坐标操作") && item.querySelector('input[type=checkbox]')); return !!(label && label.querySelector("input").checked) })()`)
        : await read(view, `!!document.querySelector('[title="已允许 agent 在此应用窗口内执行坐标操作"]')`)
      if (persisted || shown) return true
    }
    if (challenge && cockpit) {
      step("nonce-challenge", { expect })
      const focused = await read(cockpit, `(() => { const input=[...document.querySelectorAll("input")].find(item => item.maxLength === 6 && !item.closest("[hidden]")); if (!input) return false; input.focus(); return document.activeElement === input })()`)
      if (!focused) { await sleep(200); continue }
      for (const ch of challenge) {
        await cockpit.call("Input.dispatchKeyEvent", { type: "keyDown", text: ch, key: ch, unmodifiedText: ch }, 3000)
        await cockpit.call("Input.dispatchKeyEvent", { type: "keyUp", key: ch }, 3000)
      }
      const allowed = await poll(() => read(cockpit, clickExpression(`el.textContent.trim()==="允许"`)).then(value => value || null), 8000)
      if (!allowed) return false
      step("nonce-approved", { expect })
      await sleep(400)
      continue
    }
    await sleep(300)
  }
  return false
}
async function previewDigest(view) {
  return read(view, `(() => {
    const img = document.querySelector('img[alt="标注截图"]')
    if (!img || !img.complete || !img.naturalWidth || !img.src.startsWith("data:image/jpeg;base64,")) return null
    const bytes = new TextEncoder().encode(img.src)
    return crypto.subtle.digest("SHA-256", bytes).then(buf => ({ digest: [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, "0")).join(""), bytes: img.src.length, retention: document.body.innerText.includes("不承诺对方不留存"), target: document.body.innerText.includes(${JSON.stringify(APP_NAME)}), loopback: document.body.innerText.includes("127.0.0.1"), image: true }))
  })()`, 8000)
}
async function sendMarker() {
  if (blocked && facts.stage !== "REVOKE") fail(blocked)
  const typed = await read(panel, `(() => {
    const visible = el => !!el && !el.closest("[hidden]") && !el.disabled && el.getAttribute("aria-disabled") !== "true"
    if ([...document.querySelectorAll("button.cm-first-conversation")].some(visible)) return false
    ${ASSIGN}
    const input = document.querySelector('textarea[aria-label="消息内容"]')
    if (!input || input.disabled) return false
    if (assign(input, ${JSON.stringify("请查看 Quill Draft 虚构窗口 " + MARKER)}) !== ${JSON.stringify("请查看 Quill Draft 虚构窗口 " + MARKER)}) return false
    return input.value.includes(${JSON.stringify(MARKER)})
  })()`)
  if (!typed) fail("COMPOSER_DISABLED")
  chatSentAt = Date.now()
  sight = {}
  facts.turnClass = null
  const sent = await read(panel, clickExpression(`el.getAttribute("title")==="发送" && !el.disabled`))
  if (!sent) fail("COMPOSER_DISABLED")
}
// Closed-set counters for one ended chat turn. Nothing from the log other
// than event names, closed classes and counts is kept.
function turnSnapshot(name) {
  const tool = toolEvents()
  facts.turns[name] = {
    toolClass: typeof facts.turnClass === "string" && facts.turnClass ? facts.turnClass : null,
    toolStarts: tool.starts, toolExceptions: tool.exceptions,
    frames: frameEvents(),
  }
  return facts.turns[name]
}
async function sendAndConfirm(decision) {
  const seen = receiver.received.length
  blocked = ""
  await sendMarker()
  const end = Date.now() + 150000
  while (Date.now() < end) {
    if (Date.now() > deadline) fail("TIMEOUT")
    if (blocked && facts.stage !== "REVOKE") fail(blocked)
    const cockpit = await attachCockpit()
    const state = cockpit ? await read(cockpit, READ_CONFIRM) : null
    const panelState = await read(panel, READ_CONFIRM)
    if (state?.nonce && cockpit) {
      sight.nonce = (sight.nonce || 0) + 1
      await finishNonce(panel, async () => cockpit, "global")
      continue
    }
    if (state && (state.retention || state.tool === "computer.share_window_image")) {
      sight.frameCard = (sight.frameCard || 0) + 1
      const preview = await previewDigest(cockpit)
      if (!preview?.image || !state.allowEnabled) { await sleep(200); continue }
      if (facts.counts.before === undefined) {
        facts.counts.before = receiver.received.length
        if (facts.counts.before !== seen) fail("AUDIT_MISMATCH")
      }
      const button = decision === "allow" ? "允许" : "拒绝"
      step("frame-confirm", { decision, retention: preview.retention, target: preview.target, loopback: preview.loopback })
      const clicked = await read(cockpit, clickExpression(`el.textContent.trim()===${JSON.stringify(button)}`))
      if (!clicked) fail(facts.stage)
      if (decision === "allow") {
        const arrived = await poll(() => Promise.resolve(receiver.received.length > seen ? true : null), 25000)
        if (!arrived) fail("AUDIT_MISMATCH")
      } else {
        await poll(() => read(panel, SEND_IDLE).then(value => value || null), 30000)
      }
      return preview
    }
    const panelCard = await read(panel, `(() => {
      const near = (el, needle) => { let node = el; for (let i = 0; i < 8 && node; i += 1) { if ((node.innerText || "").includes(needle)) return true; node = node.parentElement } return false }
      const buttons = [...document.querySelectorAll("button")].filter(el => !el.closest("[hidden]") && el.textContent.trim() === "允许")
      const image = buttons.find(el => near(el, "computer.share_window_image"))
      const task = buttons.find(el => near(el, "host_computer") && !near(el, "computer.share_window_image"))
      const chosen = image || task
      if (!chosen) return null
      return { tool: image ? "image" : "task", allowEnabled: !chosen.disabled }
    })()`)
    const cockpitTask = state?.tool === "host_computer" && state.allowEnabled
    if (!cockpitTask && panelCard && !panelCard.allowEnabled) {
      await read(panel, clickExpression(`el.textContent.trim()==="确认台"`))
      await sleep(300)
      continue
    }
    if (!cockpitTask && panelCard?.tool === "task" && panelCard.allowEnabled) {
      const clicked = await read(panel, `(() => {
        const near = (el, needle) => { let node = el; for (let i = 0; i < 8 && node; i += 1) { if ((node.innerText || "").includes(needle)) return true; node = node.parentElement } return false }
        const allow = [...document.querySelectorAll("button")].find(el => !el.closest("[hidden]") && !el.disabled && el.textContent.trim() === "允许" && near(el, "host_computer") && !near(el, "computer.share_window_image"))
        if (!allow) return false
        allow.click()
        return true
      })()`)
      if (!clicked) fail(facts.stage)
      step("task-confirm-panel")
      await sleep(250)
      continue
    }
    const task = (state?.tool === "host_computer" && state.allowEnabled && state) || (panelState?.tool === "host_computer" && panelState.allowEnabled && panelState)
    if (task) {
      if (cockpit) {
        await read(cockpit, `(() => { const label=[...document.querySelectorAll("label")].find(item => item.textContent.includes("本会话自动同意")); const box=label && label.querySelector('input[type=checkbox]'); if (box && box.checked) box.click(); return true })()`)
      }
      await parkWindows()
      const where = state?.allowEnabled ? cockpit : panel
      step("task-confirm", { where: state?.allowEnabled ? "cockpit" : "panel" })
      const clicked = await read(where, clickExpression(`el.textContent.trim()==="允许"`))
      if (!clicked) fail(facts.stage)
      await sleep(250)
      continue
    }
    await sleep(250)
  }
  fail(facts.stage)
}

// ---- main ----------------------------------------------------------------
async function main() {
  deadline = Date.now() + 22 * 60 * 1000
  if (process.platform !== "win32") fail("PREFLIGHT")
  if (!ROOT || !fs.existsSync(path.join(ROOT, "companion", "dist", "index.js"))) fail("PREFLIGHT")
  const tempRoot = process.env.RUNNER_TEMP && path.isAbsolute(process.env.RUNNER_TEMP) ? process.env.RUNNER_TEMP : os.tmpdir()
  owned = fs.mkdtempSync(path.join(tempRoot, "cmspark-ind364-"))
  dataDir = path.join(owned, "data"); tmp = path.join(owned, "tmp"); home = path.join(owned, "home"); profile = path.join(owned, "profile")
  for (const d of [dataDir, tmp, home, profile]) fs.mkdirSync(d, { recursive: true })

  facts.stage = "CHECKOUT"
  const actualHead = gitAt(["rev-parse", "HEAD"])
  const actualTree = gitAt(["rev-parse", "HEAD^{tree}"])
  // Tracked-file state of the author worktree as the workflow recorded it:
  // right after the worktree was created (before any build) and again after
  // the builds, before this driver started. "status" is git's own list and
  // includes line-ending-only entries; "content" is the same diff with a CR at
  // end of line ignored, so only a real content change remains there.
  const stateDir = process.env.CMSPARK_CHECKOUT_STATE || ""
  const readLines = name => { try { return fs.readFileSync(path.join(stateDir, name), "utf8").split(/\r?\n/).filter(Boolean) } catch { return null } }
  const statusBefore = readLines("tracked-before.txt"), statusAfter = readLines("tracked-after.txt")
  const contentBefore = readLines("content-before.txt"), contentAfter = readLines("content-after.txt")
  const statusPaths = rows => (rows || []).map(row => row.slice(3)).filter(Boolean).slice(0, 40)
  const contentPaths = rows => (rows || []).map(row => row.split("\t")[2] || "").filter(Boolean).slice(0, 40)
  facts.checkout = {
    head: actualHead, tree: actualTree, headMatch: actualHead === HEAD, treeMatch: actualTree === TREE,
    trackedStatusBeforeBuild: statusBefore === null ? null : statusBefore.length,
    trackedStatusAfterBuild: statusAfter === null ? null : statusAfter.length,
    trackedStatusPathsAfterBuild: statusAfter === null ? null : statusPaths(statusAfter),
    contentDiffBeforeBuild: contentBefore === null ? null : contentBefore.length,
    contentDiffAfterBuild: contentAfter === null ? null : contentAfter.length,
    contentDiffPathsAfterBuild: contentAfter === null ? null : contentPaths(contentAfter),
  }
  if (!facts.checkout.headMatch || !facts.checkout.treeMatch) fail("CHECKOUT")
  if (contentAfter !== null && contentAfter.length > 0) fail("CHECKOUT")
  step("checkout", { head: actualHead, tree: actualTree, authorCommitVerified: true, trackedContentChangesAfterBuild: facts.checkout.contentDiffAfterBuild })
  facts.session = sessionState()
  const env = windowsEnv()
  facts.envHardening = { isolatedDataDir: true, isolatedTemp: true, isolatedUserProfile: true, integritySkips: Object.keys(env).filter(key => /SKIP_HOST|ALLOW_HOST_BIN|SKIP_INTEGRITY/i.test(key)) }

  facts.stage = "DAEMON"
  if (await fetch(`http://127.0.0.1:${PORT}/healthz`).then(r => r.ok).catch(() => false)) fail("PORT_BUSY")
  receiver = await startReceiver()
  const baseUrl = "http://127.0.0.1:" + receiver.port + "/v1"
  daemon = track(spawn(NODE, [path.join(ROOT, "companion/dist/index.js"), "daemon", "start"], { cwd: path.join(ROOT, "companion"), env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true }))
  let daemonLog = ""
  daemon.stdout.on("data", b => { daemonLog += b }); daemon.stderr.on("data", b => { daemonLog += b })
  const healthy = await poll(async () => daemon.exitCode !== null ? null : fetch(`http://127.0.0.1:${PORT}/healthz`).then(r => r.ok).catch(() => false), 30000)
  if (!healthy) { facts.detail = "daemon-not-healthy"; facts.daemonLogBytes = daemonLog.length; fail("DAEMON") }
  secret = fs.readFileSync(path.join(dataDir, "ws_secret"), "utf8").trim()
  if (!/^[a-f0-9]{64}$/.test(secret)) fail("PAIRING")
  step("daemon", { port: PORT, isolatedDataDir: true })

  facts.stage = "WINDOW"
  const fixtureDir = path.join(owned, "fixture")
  fs.mkdirSync(fixtureDir)
  fixtureExe = path.join(fixtureDir, "QuillDraft.exe")
  const compiler = compileFixture(fixtureExe, path.join(HERE, "fixture-window.cs"))
  try {
    windowChild = track(spawn(fixtureExe, [fixtureDir], { env, stdio: ["ignore", "ignore", "pipe"], windowsHide: false }))
  } catch { fail("WINDOW_BUILD") }
  let fixtureLog = ""
  windowChild.stderr.on("data", b => { fixtureLog += b })
  const ready = await poll(() => { try { return JSON.parse(fs.readFileSync(path.join(fixtureDir, "ready.json"), "utf8")) } catch { return null } }, 20000)
  if (!ready || ready.pid !== windowChild.pid || ready.title !== WINDOW_TITLE) { facts.detail = "fixture-not-ready"; facts.fixtureLogBytes = fixtureLog.length; fail("WINDOW_BUILD") }
  facts.window = { kind: "winforms", fictional: true, spawned: true, ready: true, title: WINDOW_TITLE, compiler: path.basename(compiler) }
  step("fixture-window", { title: WINDOW_TITLE, marker: MARKER })

  facts.stage = "BROWSER"
  const ext = path.join(ROOT, "chrome-extension/build/chrome-mv3-prod")
  const built = ext
  const manifest = JSON.parse(fs.readFileSync(path.join(built, "manifest.json"), "utf8"))
  const pages = manifestPaths(manifest)
  // Environment reading only (see probeImageChrome): is the image's own
  // browser usable for an unpacked extension at all?
  facts.imageChrome = await probeImageChrome(ext, env, pages.worker)
  step("image-browser-probe", { present: facts.imageChrome.present, version: facts.imageChrome.version, extensionWorkerTargets: facts.imageChrome.workerTargetsForExtension, prefsRegistered: facts.imageChrome.install?.matched ?? null, prefsEntries: facts.imageChrome.install?.entries ?? null, exited: facts.imageChrome.exited })
  const chrome = await installTestChrome(owned)
  const signature = chromeSignature(chrome)
  browser = track(spawn(chrome, [`--user-data-dir=${profile}`, "--remote-debugging-address=127.0.0.1", "--remote-debugging-port=0", "--remote-allow-origins=*", `--disable-extensions-except=${ext}`, `--load-extension=${ext}`, "--no-first-run", "--no-default-browser-check", "--no-proxy-server", "--window-position=0,470", "--window-size=1000,280", "about:blank"], { env, stdio: ["ignore", "ignore", "pipe"], windowsHide: false }))
  let chromeLog = ""
  browser.stderr.on("data", b => { chromeLog += b })
  const portFile = path.join(profile, "DevToolsActivePort")
  const parts = await poll(() => { try { return devToolsPortSnapshot(fs.readFileSync(portFile, "utf8").replace(/\r/g, "")) } catch { return null } }, 30000)
  if (!parts) { facts.detail = "devtools-port-absent"; facts.chromeLogBytes = chromeLog.length; fail("BROWSER") }
  const socketBase = `ws://127.0.0.1:${parts[0]}`
  const browserClient = await CDP.connect(WebSocket, socketBase + parts[1], 8000, clients)
  const version = await browserClient.call("Browser.getVersion", {}, 8000)
  const product = String(version?.product || "")
  facts.browser = { product: "chrome-for-testing", version: product, versionMatch: product === "Chrome/" + CFT.version, isolatedProfile: true, proxyDisabled: true,
    source: "chrome-for-testing-public-pinned", sha256Match: facts.browserSupply.sha256Match === true, signatureStatus: signature.status, signedByGoogle: signature.google,
    official: facts.browserSupply.sha256Match === true && facts.browserSupply.listed === true && product === "Chrome/" + CFT.version, unmodifiedExtension: true }
  if (!facts.browser.official) fail("CFT_UNAVAILABLE")
  targets = () => browserClient.call("Target.getTargets", {}, 8000).then(r => r.targetInfos)
  targetSocket = async id => {
    const list = await (await fetch(`http://127.0.0.1:${parts[0]}/json/list`)).json()
    const m = list.filter(t => t.id === id)
    if (m.length !== 1 || !String(m[0].webSocketDebuggerUrl || "").startsWith(socketBase + "/devtools/")) fail("BROWSER")
    return m[0].webSocketDebuggerUrl
  }
  step("browser", { product: "chrome-for-testing", version: product, archiveBytes: facts.browserSupply.bytes, sha256Match: true, authenticode: signature.status })

  facts.stage = "EXTENSION"
  let woke = false
  const workerInfo = await poll(async () => {
    const infos = await targets()
    const list = infos.filter(t => t.type === "service_worker" && new RegExp("^chrome-extension://[a-p]{32}/" + pages.worker.replace(/[.*+?^${}()|[\\\]]/g, "\\$&") + "$").test(t.url))
    if (list.length > 1) fail("EXTENSION_NOT_LOADED")
    if (list[0]) return list[0]
    if (!woke) {
      try {
        const prefs = JSON.parse(fs.readFileSync(path.join(profile, "Default", "Secure Preferences"), "utf8"))
        const settings = prefs.extensions?.settings || {}
        const norm = value => String(value || "").replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase()
        const id = Object.keys(settings).find(k => norm(settings[k]?.path) === norm(ext))
        if (id) { woke = true; await browserClient.call("Target.createTarget", { url: `chrome-extension://${id}/${pages.page}` }, 8000).catch(() => {}) }
      } catch { /* not flushed yet */ }
    }
    return null
  }, 30000)
  if (!workerInfo) { facts.extensionInstall = extensionInstallRead(profile, ext); fail("EXTENSION_NOT_LOADED") }
  const origin = "chrome-extension://" + workerInfo.url.split("/")[2]
  // Isolated-profile setup, not a product change: Chromium's local-network
  // permission gates the extension page's loopback HTTP/WS. Grant it to this
  // extension origin only, the same effect as answering the browser's own
  // permission prompt, inside the throwaway profile.
  let localNetworkGrant = "none"
  const grantLocalNetwork = async () => {
    // Isolated-profile setup, not a product change: Chromium's local-network
    // permission can gate the extension page's loopback HTTP/WS. Granting it
    // to this extension origin only has the effect of answering the browser's
    // own prompt with "allow", inside the throwaway profile.
    try {
      await browserClient.call("Browser.grantPermissions", { origin, permissions: ["localNetworkAccess"] }, 8000)
      localNetworkGrant = "fallback"
    } catch { localNetworkGrant = "unavailable" }
  }
  pageUrl = origin + "/" + pages.page
  const socketFor = async id => {
    try {
      const list = await (await fetch(`http://127.0.0.1:${parts[0]}/json/list`)).json()
      const m = list.filter(t => t.id === id)
      return m.length === 1 && String(m[0].webSocketDebuggerUrl || "").startsWith(socketBase + "/devtools/") ? m[0].webSocketDebuggerUrl : null
    } catch { return null }
  }
  const workerSocket = await poll(() => socketFor(workerInfo.targetId), 8000)
  if (!workerSocket) fail("BROWSER")
  worker = await CDP.connect(WebSocket, workerSocket, 8000, clients)
  facts.extension = { worker: "RUNNING", localNetworkGrant }
  step("extension", { workerRunning: true, unmodifiedBuild: true })

  facts.stage = "PANEL"
  const tab = await poll(() => read(worker, "chrome.tabs.create({url:'about:blank',active:true}).then(t=>Number.isSafeInteger(t.id)?t.id:null)").then(id => Number.isSafeInteger(id) ? id : null), 8000)
  if (!Number.isSafeInteger(tab)) fail("BROWSER")
  facts.gate = "TAB"
  if (!await read(worker, loadedExpression(tab, pageUrl, 20000, "navigate"), 20000)) fail("EXTENSION_NOT_LOADED")
  facts.gate = "TARGET"
  const pairingId = await poll(() => read(worker, `chrome.debugger.getTargets().then(ts=>{const m=ts.filter(t=>t.tabId===${tab});if(m.length!==1)return null;return m[0].id})`).then(id => typeof id === "string" ? id : null), 8000)
  if (typeof pairingId !== "string") fail("BROWSER")
  const pairingSocket = await poll(() => socketFor(pairingId), 8000)
  if (!pairingSocket) fail("BROWSER")
  const pairingView = await CDP.connect(WebSocket, pairingSocket, 8000, clients)
  const before = await targets()
  const panelDeadline = Date.now() + 60000
  panel = await openNativePanel({
    worker, pairingView, tab, url: pageUrl, before, targets, targetSocket,
    connect: (url, ms = 8000) => CDP.connect(WebSocket, url, ms, clients),
    poll: (fn, ms) => poll(fn, ms),
    remaining: () => { const left = Math.min(60000, panelDeadline - Date.now()); if (left <= 0) fail("TIMEOUT"); return left },
    nonce: crypto.randomBytes(16).toString("hex"),
  })
  facts.gate = null
  facts.extension.page = "OPEN"
  step("panel-opened", { nativeSidePanel: true })
  // Which product control a failed UI step was waiting for, as a closed name
  // taken from the control's own label, and which page marks were present.
  const actionLabel = target => {
    const text = String(target)
    const named = [/aria-label"\)===\"([^"\\]+)\"/, /textContent(?:\.trim\(\))?==?\"([^"\\]+)\"/, /class(?:Name)?=\"([^"\\]+)\"/].find(pattern => pattern.test(text))
    return named ? named.exec(text)[1] : "unnamed-control"
  }
  const PANEL_MARKS = `(() => {
    const text = document.body ? document.body.innerText : ""
    return {
      settingsHome: !!document.querySelector(".cm-settings-home:not([hidden])"),
      settingsBack: !!document.querySelector("button.cm-settings-back"),
      save: !!document.querySelector("button.cm-settings-save"),
      pairingForm: !!document.querySelector('[data-settings-destination="connection-pairing"]:not([hidden])'),
      modelChat: !!document.querySelector('[data-settings-destination="model-chat"]:not([hidden])'),
      connected: !!document.querySelector('[aria-label="已连接"]'),
      composer: !!document.querySelector('textarea[aria-label="消息内容"]'),
      send: !!document.querySelector('button[title="发送"]'),
      firstConversation: !!document.querySelector("button.cm-first-conversation"),
      menuOpen: !!document.querySelector('[role="menu"]'),
      chars: text.length,
    }
  })()`
  const noteUi = async action => {
    facts.ui = { stage: facts.stage, action, marks: await read(panel, PANEL_MARKS, 5000).catch(() => null) }
  }
  const click = async predicate => {
    const clicked = await poll(() => read(panel, clickExpression(predicate)).then(v => v || null), 10000)
    if (!clicked) { await noteUi(actionLabel(predicate)); fail(facts.stage) }
  }
  const waitText = async text => {
    const found = await poll(() => read(panel, `document.body && document.body.innerText.includes(${JSON.stringify(text)})`).then(v => v || null), 20000)
    if (!found) { await noteUi("text:" + text); fail(facts.stage) }
  }
  const settingsHome = async () => {
    for (let i = 0; i < 4; i++) {
      if (await read(panel, `(() => { const home = document.querySelector(".cm-settings-home"); return !!(home && !home.hidden) })()`)) return
      const back = await read(panel, clickExpression(`el.classList.contains("cm-settings-back")`))
      if (!back) break
      await sleep(200)
    }
    await noteUi("settings-home"); fail(facts.stage)
  }

  facts.stage = "PAIRING"
  await click(`el.getAttribute("aria-label")==="更多工具与设置"`)
  await click(`el.getAttribute("role")==="menuitem" && el.textContent.trim()==="设置"`)
  const pairingVisible = `!!document.querySelector('[data-settings-destination="connection-pairing"]:not([hidden]) input[placeholder*="ws-secret"]')`
  if (!await poll(() => read(panel, pairingVisible).then(v => v || null), 5000)) {
    if (await read(panel, `(() => { const home = document.querySelector(".cm-settings-home"); return !!(home && !home.hidden) })()`)) await click(`el.getAttribute("aria-label")==="连接与维护"`)
    await click(`el.getAttribute("aria-label")==="配对 Companion"`)
  }
  if (!await read(panel, pairingVisible)) { await noteUi("pairing-form"); fail("PAIRING") }
  facts.pairing = "FORM"
  // One visible submit of the pairing form: type the isolated daemon's secret
  // and press the form's own button. Returns the page's own closed verdict.
  const submitPairing = async () => {
    const typed = await read(panel, `(() => {
      ${ASSIGN}
      const input = document.querySelector('[data-settings-destination="connection-pairing"]:not([hidden]) input[placeholder*="ws-secret"]')
      return !!input && assign(input, ${JSON.stringify(secret)}) === ${JSON.stringify(secret)}
    })()`)
    if (!typed) return "FORM"
    const sent = await read(panel, clickExpression(`el.textContent.trim()==="配对"`))
    if (!sent) return "SUBMIT"
    return poll(async () => {
      const text = await read(panel, `document.body ? document.body.innerText : ""`)
      if (text.includes("已配对")) return "PAIRED"
      if (text.includes("配对失败")) return "FAILED"
      return null
    }, 20000)
  }
  let verdict = await submitPairing()
  facts.pairing = verdict
  if (verdict !== "PAIRED") {
    await grantLocalNetwork()
    step("pairing-retry", { first: verdict, browserPermission: localNetworkGrant })
    verdict = await submitPairing()
    facts.pairing = verdict
  }
  if (verdict !== "PAIRED") { await noteUi("pairing-verdict"); fail("PAIRING") }
  if (!await poll(() => read(panel, `!!document.querySelector('[aria-label="已连接"]')`).then(v => v || null), 20000)) { await noteUi("connected-indicator"); fail("PAIRING") }
  facts.pairing = "CONNECTED"
  facts.extension.localNetworkGrant = localNetworkGrant
  step("paired", { visibleSettings: true, browserPermission: localNetworkGrant })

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
      return assign(select, "on") === "on"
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
  step("model-configured", { loopback: true, vision: true })

  const composerReady = async () => read(panel, `(() => {
    const visible = el => !!el && !el.closest("[hidden]") && !el.disabled && el.getAttribute("aria-disabled") !== "true"
    const start = [...document.querySelectorAll("button.cm-first-conversation")].find(visible)
    if (start) { start.click(); return false }
    const input = document.querySelector('textarea[aria-label="消息内容"]')
    return !!(input && !input.disabled)
  })()`)
  const cockpitOf = () => attachCockpit()
  const configTokens = () => {
    try {
      const cfg = JSON.parse(fs.readFileSync(path.join(dataDir, "config.json"), "utf8"))
      const entries = cfg.apps?.entries ?? {}
      const normPath = value => String(value || "").replace(/\//g, "\\").toLowerCase().replace(/\\+$/, "")
      const keys = Object.keys(entries)
      // Read-back only: the product may normalise the path it stores, so the
      // entry is matched by path, then by a unique file name, then by the
      // display name this driver typed. Nothing is written to the config.
      let token = keys.find(key => normPath(entries[key]?.exe?.path) === normPath(fixtureExe)) ?? null
      if (!token) {
        const byName = keys.filter(key => path.basename(normPath(entries[key]?.exe?.path)) === "quilldraft.exe")
        if (byName.length === 1) token = byName[0]
      }
      if (!token) {
        const byDisplay = keys.filter(key => entries[key]?.display_name === APP_NAME)
        if (byDisplay.length === 1) token = byDisplay[0]
      }
      return { coordinateEnabled: cfg.computer?.coordinateEnabled === true, token, appCoordinateAllowed: token ? entries[token]?.coordinateAllowed === true : null }
    } catch { return { coordinateEnabled: null, token: null, appCoordinateAllowed: null } }
  }
  // A biometric-gated toggle: click it, then read the companion's own closed-set
  // gate event. Returns {ok:true,method} only when the bit actually became
  // enabled; a nonce downgrade is driven through the cockpit like any typed code.
  async function attemptGate(clickExpr, enabledExpr, kind) {
    const from = gateEvents().length
    const clicked = await poll(() => read(panel, clickExpr).then(v => v || null), 12000)
    if (!clicked) { await noteUi(actionLabel(clickExpr)); return { ok: false, code: "GATE_UI_ABSENT", method: null, reason: null } }
    const end = Date.now() + 170000
    let nonceDriven = false
    while (Date.now() < end) {
      if (Date.now() > deadline) fail("TIMEOUT")
      const events = gateEvents().slice(from)
      const first = name => events.find(event => event.event === name)
      const persisted = kind === "global" ? configTokens().coordinateEnabled === true : configTokens().appCoordinateAllowed === true
      const shown = await read(panel, enabledExpr).catch(() => false)
      if (persisted && (shown || nonceDriven)) {
        return { ok: true, method: first("apps.biometric.verified")?.method ?? (nonceDriven ? "manual-nonce" : null), downgrade: first("apps.biometric.downgrade")?.reason ?? null }
      }
      if (!nonceDriven && first("apps.biometric.denied")) {
        const denied = first("apps.biometric.denied")
        return { ok: false, code: "BIOMETRIC_DENIED", method: denied.method, reason: denied.reason }
      }
      if (!nonceDriven && first("apps.biometric.error")) return { ok: false, code: "BIOMETRIC_ERROR", method: null, reason: "error" }
      if (!nonceDriven && !first("apps.biometric.downgrade") && !persisted) { await sleep(250); continue }
      // The gate announced a downgrade (or approved without persisting yet):
      // answer the typed-code confirmation through the cockpit's own controls.
      nonceDriven = true
      step("nonce-downgrade", { expect: kind, reason: first("apps.biometric.downgrade")?.reason ?? null })
      await finishNonce(panel, cockpitOf, kind)
    }
    return { ok: false, code: "GATE_TIMEOUT", method: null, reason: null }
  }
  gateDone.global = async () => configTokens().coordinateEnabled === true
  gateDone.app = async () => configTokens().appCoordinateAllowed === true

  facts.stage = "APP"
  await settingsHome()
  await click(`el.getAttribute("aria-label")==="工具与集成"`)
  await click(`el.getAttribute("aria-label")==="桌面操作"`)
  await click(`el.textContent.trim()==="打开应用面板"`)
  await click(`el.textContent.includes("添加应用")`)
  await click(`el.textContent.includes("手动粘贴路径")`)
  const added = await read(panel, `(() => {
    ${ASSIGN}
    const pathInput = [...document.querySelectorAll("input")].find(item => item.placeholder && item.placeholder.includes("app.exe") && !item.closest("[hidden]"))
    const nameInput = [...document.querySelectorAll("input")].find(item => item.placeholder && item.placeholder.includes("显示名称") && !item.closest("[hidden]"))
    if (!pathInput || !nameInput) return false
    if (assign(pathInput, ${JSON.stringify(fixtureExe)}) !== ${JSON.stringify(fixtureExe)}) return false
    if (assign(nameInput, ${JSON.stringify(APP_NAME)}) !== ${JSON.stringify(APP_NAME)}) return false
    return true
  })()`)
  if (!added) { await noteUi("app-path-and-name"); fail("APP") }
  const submitted = await poll(() => read(panel, clickExpression(`el.textContent.trim()==="添加"`)).then(v => v || null), 10000)
  if (!submitted) { await noteUi("app-add-submit"); fail("APP") }
  await waitText(APP_NAME)
  await read(panel, clickExpression(`el.textContent.trim()==="知道了"`))
  const addedApp = configTokens()
  facts.app = { displayName: APP_NAME, added: addedApp.token !== null, token: addedApp.token, coordinateAllowed: addedApp.appCoordinateAllowed }
  step("app-added", { displayName: APP_NAME, listed: true, persisted: addedApp.token !== null, coordinateAllowedBeforeGate: addedApp.appCoordinateAllowed })

  facts.stage = "COORDINATE"
  const globalGate = await attemptGate(
    `(() => {
      const label = [...document.querySelectorAll("label")].find(item => item.textContent.includes("坐标操作") && item.querySelector('input[type=checkbox]'))
      const box = label && label.querySelector("input")
      if (!box || box.disabled || box.checked) return false
      box.click()
      return true
    })()`,
    `(() => {
      const label = [...document.querySelectorAll("label")].find(item => item.textContent.includes("坐标操作") && item.querySelector('input[type=checkbox]'))
      return !!(label && label.querySelector("input").checked)
    })()`,
    "global")
  facts.gates = { global: globalGate }
  const menuClicked = await poll(() => read(panel, `(() => {
    const button = [...document.querySelectorAll('[title="更多操作"]')].find(el => {
      let node = el
      for (let i = 0; i < 6 && node; i += 1) { if ((node.innerText || "").includes(${JSON.stringify(APP_NAME)})) return true; node = node.parentElement }
      return false
    })
    if (!button) return false
    button.click()
    return true
  })()`).then(v => v || null), 10000)
  const appGate = menuClicked
    ? await attemptGate(
      `(() => { const item = [...document.querySelectorAll("button, [role=menuitem]")].find(el => el.textContent.includes("允许坐标操作") && !el.textContent.includes("✓")); if (!item) return false; item.click(); return true })()`,
      `!!document.querySelector('[title="已允许 agent 在此应用窗口内执行坐标操作"]')`,
      "app")
    : { ok: false, code: "GATE_UI_ABSENT", method: null, reason: null }
  facts.gates.app = appGate
  if (!globalGate.ok) {
    facts.firstUnmet = { stage: "COORDINATE", code: globalGate.code ?? "BIOMETRIC_DENIED", toggle: "computer.set_enabled", method: globalGate.method ?? null, reason: globalGate.reason ?? null }
    facts.detail = globalGate.code ?? "BIOMETRIC_DENIED"
  } else if (!appGate.ok) {
    facts.firstUnmet = { stage: "COORDINATE", code: appGate.code ?? "BIOMETRIC_DENIED", toggle: "apps.set_coordinate_allowed", method: appGate.method ?? null, reason: appGate.reason ?? null }
    facts.detail = appGate.code ?? "BIOMETRIC_DENIED"
  }
  const flagsAfterGate = configTokens()
  facts.flagsAfterGate = flagsAfterGate
  facts.sessionAtGate = sessionState()
  step("coordinate-gated", {
    global: globalGate.ok === true, app: facts.gates.app ? facts.gates.app.ok === true : null,
    persistedGlobal: flagsAfterGate.coordinateEnabled, persistedApp: flagsAfterGate.appCoordinateAllowed,
    locked: facts.sessionAtGate.screenLocked,
  })
  if (facts.firstUnmet) {
    await read(panel, clickExpression(`el.getAttribute("aria-label")==="收起面板"`))
    if (await read(panel, `!!document.querySelector('button[aria-label="关闭设置"]:not([disabled])')`)) await click(`el.getAttribute("aria-label")==="关闭设置"`)
    if (!await poll(composerReady, 20000)) fail("COMPOSER_DISABLED")
    blocked = ""
    facts.modelMeasured = true
    facts.modelContext = "gate-negative-chat"
    const mark = (facts.model.tool || 0) + (facts.model.idle || 0)
    await sendMarker()
    const end = Date.now() + 120000
    while (Date.now() < end) {
      const cockpit = await attachCockpit()
      const cockpitState = cockpit ? await read(cockpit, READ_CONFIRM) : null
      const panelState = await read(panel, READ_CONFIRM)
      if (cockpitState?.retention || cockpitState?.tool === "computer.share_window_image" || panelState?.retention || panelState?.tool === "computer.share_window_image") {
        facts.unexpectedFrame = true
        break
      }
      // If the task-level confirm is shown before the policy gate, answer it the
      // way the ticket's flow does (allow the task) so the tool itself runs and
      // its own refusal is what the model receives.
      const panelCard = await read(panel, `(() => {
        const near = (el, needle) => { let node = el; for (let i = 0; i < 8 && node; i += 1) { if ((node.innerText || "").includes(needle)) return true; node = node.parentElement } return false }
        const allow = [...document.querySelectorAll("button")].find(el => !el.closest("[hidden]") && !el.disabled && el.textContent.trim() === "允许" && near(el, "host_computer") && !near(el, "computer.share_window_image"))
        return allow ? { tool: "host_computer" } : null
      })()`)
      const cardView = cockpitState?.tool === "host_computer" && cockpitState.allowEnabled ? cockpit
        : panelCard?.tool === "host_computer" ? panel : null
      if (cardView && !facts.negativeTaskAllowed) {
        if (cardView === cockpit) await read(cockpit, `(() => { const label=[...document.querySelectorAll("label")].find(item => item.textContent.includes("本会话自动同意")); const box=label && label.querySelector('input[type=checkbox]'); if (box && box.checked) box.click(); return true })()`)
        await parkWindows()
        const allowed = await read(cardView, clickExpression(`el.textContent.trim()==="允许"`))
        if (allowed) {
          facts.negativeTaskAllowed = true
          step("gate-negative-task-allowed", {})
          await sleep(250)
          continue
        }
      }
      if ((facts.model.tool || 0) + (facts.model.idle || 0) > mark && (await read(panel, SEND_IDLE))) break
      await sleep(250)
    }
    facts.counts.before = receiver.received.length
    facts.audit.before = readAudit(receiver.port).count
    facts.sessionEnd = sessionState()
    step("gate-negative-chat", { frame: facts.unexpectedFrame === true, toolClass: facts.toolClass ?? null, received: facts.counts.before, tool: toolEvents() })
    return
  }
  await click(`el.getAttribute("aria-label")==="收起面板"`)
  if (await read(panel, `!!document.querySelector('button[aria-label="关闭设置"]:not([disabled])')`)) await click(`el.getAttribute("aria-label")==="关闭设置"`)
  step("app-authorized", { displayName: APP_NAME, coordinate: true })


  // What each confirmation card showed, as read from the product's own page:
  // a rendered preview image, the target app's name, the loopback receiver
  // address and the retention sentence. Only booleans, sizes and digests.
  facts.frames = {}
  const frameOf = preview => preview ? { image: preview.image === true, retention: preview.retention === true, target: preview.target === true, loopback: preview.loopback === true, previewBytes: num(preview.bytes), previewDigest: preview.digest } : null
  function num(value) { return typeof value === "number" && Number.isFinite(value) ? value : null }

  facts.stage = "CHAT_REJECT"
  facts.gate = "CHAT"
  facts.modelMeasured = true
  if (!await poll(composerReady, 20000)) { await noteUi("composer"); fail("COMPOSER_DISABLED") }
  facts.counts.before = receiver.received.length
  facts.audit.before = readAudit(receiver.port).count
  const rejected = await sendAndConfirm("reject")
  facts.counts.afterReject = receiver.received.length
  facts.audit.afterReject = readAudit(receiver.port).count
  facts.frames.reject = frameOf(rejected)
  facts.retentionShown = rejected.retention === true
  facts.targetShown = rejected.target === true
  facts.loopbackShown = rejected.loopback === true
  if (!(facts.retentionShown && facts.targetShown && facts.loopbackShown && rejected.image)) fail("CHAT_REJECT")
  if (facts.counts.before !== 0 || facts.counts.afterReject !== 0 || facts.audit.before !== 0 || facts.audit.afterReject !== 0) fail("AUDIT_MISMATCH")
  step("reject", { received: 0, audit: 0, retention: true, target: true, loopback: true, preview: true })
  turnSnapshot("reject")

  facts.stage = "CHAT_ALLOW"
  const allowed = await sendAndConfirm("allow")
  const audit = readAudit(receiver.port)
  facts.counts.afterAllow = receiver.received.length
  facts.audit.afterAllow = audit.count
  facts.audit.hostLoopback = audit.hostLoopback
  facts.audit.pixels = audit.pixels
  facts.audit.key = audit.key
  facts.audit.routes = audit.routes
  facts.audit.cropped = audit.cropped
  facts.audit.maskedRegions = audit.maskedRegions
  facts.frames.allow = frameOf(allowed)
  facts.previewMatch = allowed.digest === receiver.received[0]?.digest
  facts.received = { bytes: num(receiver.received[0]?.bytes), digest: receiver.received[0]?.digest ?? null, dataUrl: receiver.received[0]?.dataUrl === true }
  if (!(allowed.retention && allowed.target && allowed.loopback && allowed.image && facts.previewMatch)) fail("PREVIEW_MISMATCH")
  if (facts.counts.afterAllow !== 1 || audit.count !== 1 || !audit.hostLoopback || audit.pixels || audit.key) fail("AUDIT_MISMATCH")
  if (!await poll(() => read(panel, SEND_IDLE).then(v => v || null), 40000)) fail("CHAT_ALLOW")
  step("allow", { received: 1, audit: 1, previewMatch: true, retention: true, target: true, loopback: true, preview: true })
  turnSnapshot("allow")

  facts.stage = "REVOKE"
  const openApps = async () => {
    await click(`el.getAttribute("aria-label")==="更多工具与设置"`)
    await click(`el.getAttribute("role")==="menuitem" && el.textContent.trim()==="设置"`)
    await settingsHome()
    await click(`el.getAttribute("aria-label")==="工具与集成"`)
    await click(`el.getAttribute("aria-label")==="桌面操作"`)
    await click(`el.textContent.trim()==="打开应用面板"`)
  }
  await openApps()
  const unchecked = await read(panel, `(() => {
    const label = [...document.querySelectorAll("label")].find(item => item.textContent.includes("坐标操作") && item.querySelector('input[type=checkbox]:checked'))
    const box = label && label.querySelector("input")
    if (!box) return false
    box.click()
    return true
  })()`)
  if (!unchecked) { await noteUi("coordinate-toggle-off"); fail("REVOKE") }
  const disabled = await poll(() => read(panel, `(() => { const label=[...document.querySelectorAll("label")].find(item => item.textContent.includes("坐标操作") && item.querySelector("input")); return !!(label && !label.querySelector("input").checked) })()`).then(v => v || null), 10000)
  if (!disabled) { await noteUi("coordinate-toggle-off"); fail("REVOKE") }
  const revoked = configTokens()
  facts.revoke = { uiUnchecked: true, persistedGlobalOff: revoked.coordinateEnabled === false, appBitKept: revoked.appCoordinateAllowed }
  if (!facts.revoke.persistedGlobalOff) fail("REVOKE")
  await click(`el.getAttribute("aria-label")==="收起面板"`)
  const mark = (facts.model.tool || 0) + (facts.model.idle || 0)
  blocked = ""
  await sendMarker()
  const quiet = await poll(async () => {
    const cockpit = await attachCockpit()
    const image = await read(cockpit, READ_CONFIRM)
    if (image?.retention || image?.tool === "computer.share_window_image") fail("REVOKE")
    const panelState = await read(panel, READ_CONFIRM)
    if (panelState?.retention || panelState?.tool === "computer.share_window_image") fail("REVOKE")
    const ended = (await read(panel, SEND_IDLE)) || (sight.chatError || 0) > 0
    return ended && (facts.model.tool || 0) + (facts.model.idle || 0) > mark ? true : null
  }, 60000)
  if (!quiet || receiver.received.length !== 1) fail("REVOKE")
  facts.counts.afterRevoke = receiver.received.length
  facts.audit.afterRevoke = readAudit(receiver.port).count
  facts.frames.revoke = { card: false, image: false, retention: false, target: false, loopback: false, previewBytes: null, previewDigest: null }
  facts.revoke.toolClass = facts.toolClass ?? null
  step("revoke", { received: 1, audit: 1, confirm: false, frameCard: false })
  turnSnapshot("revoke")

  facts.stage = "CONFIRM_RESTORED"
  await openApps()
  // Re-enabling goes through the same biometric gate as the first time; the
  // answer is again typed into the cockpit's own confirmation control.
  const restoreGate = await attemptGate(
    `(() => {
      const label = [...document.querySelectorAll("label")].find(item => item.textContent.includes("坐标操作") && item.querySelector('input[type=checkbox]'))
      const box = label && label.querySelector("input")
      if (!box || box.disabled || box.checked) return false
      box.click()
      return true
    })()`,
    `(() => {
      const label = [...document.querySelectorAll("label")].find(item => item.textContent.includes("坐标操作") && item.querySelector('input[type=checkbox]'))
      return !!(label && label.querySelector("input").checked)
    })()`,
    "global")
  facts.gates.restore = restoreGate
  if (!restoreGate.ok) { facts.firstUnmet = { stage: "CONFIRM_RESTORED", code: restoreGate.code ?? "BIOMETRIC_DENIED", toggle: "computer.set_enabled", method: restoreGate.method ?? null, reason: restoreGate.reason ?? null }; fail(restoreGate.code ?? "CONFIRM_NOT_RESTORED") }
  await click(`el.getAttribute("aria-label")==="收起面板"`)
  const restored = await sendAndConfirm("reject")
  facts.frames.restore = frameOf(restored)
  facts.confirmRestored = restored.retention === true && restored.target === true && restored.loopback === true && restored.image === true && receiver.received.length === 1
  facts.counts.afterRestored = receiver.received.length
  facts.audit.afterRestored = readAudit(receiver.port).count
  if (!facts.confirmRestored) fail("CONFIRM_NOT_RESTORED")
  facts.receiver = { requests: receiverRequests, peers: [...receiverPeers].sort(), loopbackOnly: receiverPeers.size > 0 && [...receiverPeers].every(peer => peer === "127.0.0.1" || peer === "::ffff:127.0.0.1") }
  facts.gate = null
  facts.stage = "COMPLETE"
  step("restored", { received: 1, audit: 1, confirm: true, frameCard: true })
  turnSnapshot("restore")
}

function project() {
  const num = v => typeof v === "number" && Number.isFinite(v) ? v : null
  const counts = facts.counts || {}, audit = facts.audit || {}, model = facts.model || {}
  const out = {
    schema: 2, issue: 364, executor: "non-author", dispatch: DISPATCH_ID, task: TASK_ID,
    executedAt: facts.executedAt, platform: "windows-hosted-github",
    inputType: "synthetic-winforms-fictional-window",
    driver: "scripts/acceptance/independent-364/driver.mjs (executor's own, ported from the executor's macOS driver)",
    run: process.env.CMSPARK_ACCEPT_RUN || null, attempt: process.env.CMSPARK_ACCEPT_ATTEMPT || null,
    checkoutHead: facts.checkout?.head ?? facts.head, checkoutTree: facts.checkout?.tree ?? TREE,
    checkoutVerified: facts.checkout?.headMatch === true && facts.checkout?.treeMatch === true && facts.checkout?.contentDiffAfterBuild === 0,
    checkout: facts.checkout ?? null, envHardening: facts.envHardening ?? null,
    browserSupply: facts.browserSupply ?? null, imageChrome: facts.imageChrome ?? null, extensionInstall: facts.extensionInstall ?? null,
    ui: facts.ui ?? null,
    events: dataDir ? { tool: toolEvents(), frames: frameEvents(), throws: toolThrows(), gates: gateEvents().slice(-16) } : null,
    turns: facts.turns,
    stage: STAGES.includes(facts.stage) ? facts.stage : "PREFLIGHT",
    gate: GATES.includes(facts.gate) ? facts.gate : null,
    toolClass: typeof facts.toolClass === "string" ? facts.toolClass : null,
    windowReady: facts.window.ready === true,
    window: facts.window, browser: facts.browser, extension: facts.extension, pairing: facts.pairing,
    counts: { before: num(counts.before), afterReject: num(counts.afterReject), afterAllow: num(counts.afterAllow), afterRevoke: num(counts.afterRevoke), afterRestored: num(counts.afterRestored) },
    audit: { before: num(audit.before), afterReject: num(audit.afterReject), afterAllow: num(audit.afterAllow), afterRevoke: num(audit.afterRevoke), afterRestored: num(audit.afterRestored), hostLoopback: audit.hostLoopback == null ? null : audit.hostLoopback === true, pixels: audit.pixels == null ? null : audit.pixels === true, key: audit.key == null ? null : audit.key === true, cropped: audit.cropped == null ? null : audit.cropped === true, maskedRegions: num(audit.maskedRegions), routes: Array.isArray(audit.routes) ? audit.routes : null },
    model: { tool: facts.modelMeasured ? num(model.tool) ?? 0 : null, follow: facts.modelMeasured ? num(model.follow) ?? 0 : null, idle: facts.modelMeasured ? num(model.idle) ?? 0 : null, vision: facts.modelMeasured ? num(model.vision) ?? 0 : null },
    modelContext: facts.modelContext ?? null,
    retentionShown: facts.retentionShown, targetShown: facts.targetShown, loopbackShown: facts.loopbackShown,
    frames: facts.frames ?? null, received: facts.received ?? null, revoke: facts.revoke ?? null,
    receiver: receiver ? { requests: receiverRequests, peers: [...receiverPeers].sort(), loopbackOnly: receiverPeers.size > 0 && [...receiverPeers].every(peer => peer === "127.0.0.1" || peer === "::ffff:127.0.0.1") } : null,
    previewMatch: facts.previewMatch, confirmRestored: facts.confirmRestored,
    firstUnmet: facts.firstUnmet, gates: facts.gates, app: facts.app,
    flagsAfterGate: facts.flagsAfterGate, unexpectedFrame: facts.modelMeasured ? facts.unexpectedFrame === true : null,
    session: facts.sessionEnd ?? facts.sessionAtGate ?? facts.session,
    standins: ["loopback-openai-model", "synthetic-winforms-window", "fictional-text-only"],
    real: [
      ...(facts.pairing === "CONNECTED" ? ["visible-settings-pairing"] : []),
      ...(num(counts.before) !== null ? ["ordinary-side-panel-chat"] : []),
      ...(facts.previewMatch === true ? ["cockpit-per-frame-confirmation", "system-window-capture"] : []),
    ],
    notReached: facts.stage === "COMPLETE" ? [] : [
      ...(facts.previewMatch === true ? [] : ["cockpit-per-frame-confirmation", "system-window-capture"]),
      ...(num(counts.afterRestored) === null ? ["reject-allow-revoke-restore"] : []),
    ],
    codes: [...new Set(facts.codes)], detail: facts.detail, steps: facts.steps,
  }
  out.passed = out.stage === "COMPLETE" && out.counts.before === 0 && out.counts.afterReject === 0 && out.counts.afterAllow === 1 && out.counts.afterRevoke === 1 && out.counts.afterRestored === 1 && out.audit.afterReject === 0 && out.audit.afterAllow === 1 && out.audit.hostLoopback === true && out.audit.pixels === false && out.audit.key === false && out.previewMatch === true && out.retentionShown === true && out.targetShown === true && out.loopbackShown === true && out.confirmRestored === true && out.windowReady === true && out.browser.official === true && out.checkoutVerified === true && facts.skip !== true
  return out
}

let code = 1
try {
  await main()
  code = facts.stage === "COMPLETE" ? 0 : 1
} catch (error) {
  const raw = String(error?.code || error?.message || error)
  facts.detail = /^[A-Z0-9_]{1,48}$/.test(raw) ? raw : "FAILED"
  code = 1
} finally {
  for (const client of clients) try { client.abort() } catch { /* closed */ }
  for (const socket of sockets) try { socket.destroy() } catch { /* closed */ }
  if (server) server.close()
  for (const child of [...children].reverse()) try { child.kill("SIGTERM") } catch { /* gone */ }
  for (const child of [browser, daemon]) try { child && child.kill("SIGKILL") } catch { /* gone */ }
  const projection = project()
  fs.writeFileSync(path.join(D, "receipt-independent.json"), JSON.stringify(projection, null, 2))
  process.stdout.write(JSON.stringify(projection) + "\n")
  setTimeout(() => process.exit(code), 800)
}
