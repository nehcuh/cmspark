// In-process observer for the independent non-author acceptance of PR #1082 (#723).
//
// Loaded ONLY into the isolated companion of a disposable hosted session
// (`node --import`), over the same built product that session verified.
//   - records the self-UI registration frames that really pass over the
//     companion's WebSocket (numeric rect fields only) and the handshake /
//     connection events by name;
//   - READS the product's own registry; it never registers a rect itself;
//   - exposes the product's real executor, capturer, enumerator, ownership
//     check and click guard to the driver over a token-protected loopback
//     control socket.
// It never answers a confirmation with "approve", never injects input (the
// input methods of the injector are a recorder that drives the fictional
// target through a command file), and never keeps a frame, OCR text, window
// title or secret. Task results are reduced to codes, counts and booleans
// before they leave the process.
import { createRequire } from "node:module"
import http from "node:http"
import fs from "node:fs"
import path from "node:path"
import os from "node:os"
import crypto from "node:crypto"

const COMPANION_ROOT = process.env.IND1082_COMPANION_ROOT || ""
const INFO_FILE = process.env.IND1082_HARNESS_INFO || ""
const HARNESS_DIR = process.env.IND1082_HARNESS_DIR || ""
const DRIVER_ORIGIN = process.env.IND1082_DRIVER_ORIGIN || ""
const DRIVER_TOKEN = process.env.IND1082_DRIVER_TOKEN || ""
if (![COMPANION_ROOT, INFO_FILE, HARNESS_DIR].every(p => path.isAbsolute(p || ""))) throw new Error("IND1082_HARNESS_ENV")
if (!/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(DRIVER_ORIGIN)) throw new Error("IND1082_HARNESS_ENV")

const req = createRequire(path.join(COMPANION_ROOT, "package.json"))
const startedAt = Date.now()
const clock = () => Date.now() - startedAt
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const dist = rel => req(path.join(COMPANION_ROOT, "dist", rel))

const S = {
  frames: [],
  connections: [],
  nodeWrites: { raw: 0, diffregion: 0, selfui: 0, other: 0 },
  tempEvents: { raw: 0, diffregion: 0, selfui: 0, other: 0 },
  tempNames: new Set(),
  tempWatchErrors: 0,
  tasks: [],
  captures: [],
}
const SURFACES = new Set(["overlay", "hud", "tray", "pairing", "mini", "cockpit"])
const HANDSHAKE_SURFACES = new Set(["panel", "tray", "summoner", "desktop"])
const OUT_EVENTS = new Set(["auth.ok", "auth.failed", "connected", "auth.challenge"])
const TOKEN = "ind1082"

// ---- file accounting --------------------------------------------------------
const classify = name =>
  /^cap-\d+-[0-9a-f]{12}\.png$/.test(name) ? "raw" : /^diffregion-[ab]-\d+-[0-9a-f]{12}\.png$/.test(name) ? "diffregion" : name.includes(".selfui-") ? "selfui" : "other"
const normalize = name => name.replace(/-\d+-[0-9a-f]{12}\.png$/, "-<pid>-<hex>.png").replace(/\d+/g, "#")
const TEMP_PREFIX = os.tmpdir().toLowerCase()
function tempClass(target) {
  try {
    const s = String(target)
    return s.toLowerCase().startsWith(TEMP_PREFIX) ? classify(path.basename(s)) : null
  } catch { return null }
}
function wrapFs() {
  const sync = name => {
    const real = fs[name]
    fs[name] = function (target, ...rest) { const c = tempClass(target); if (c) S.nodeWrites[c] += 1; return real.call(fs, target, ...rest) }
  }
  sync("writeFileSync")
  sync("appendFileSync")
  const realStream = fs.createWriteStream
  fs.createWriteStream = function (target, ...rest) { const c = tempClass(target); if (c) S.nodeWrites[c] += 1; return realStream.call(fs, target, ...rest) }
  const realPromise = fs.promises.writeFile
  fs.promises.writeFile = function (target, data, ...rest) { const c = tempClass(target); if (c) S.nodeWrites[c] += 1; return realPromise.call(fs.promises, target, data, ...rest) }
}
try { wrapFs() } catch { /* accounting only */ }

const CAPTURE_DIR = path.join(os.tmpdir(), "cmspark-computer")
try { fs.mkdirSync(CAPTURE_DIR, { recursive: true }) } catch { /* owned temp */ }
try {
  const watcher = fs.watch(CAPTURE_DIR, { persistent: false }, (kind, filename) => {
    const name = String(filename || "")
    const c = classify(name)
    if (c === "other" && !/\.png$/i.test(name)) return
    S.tempEvents[c] += 1
    if (S.tempNames.size < 64) S.tempNames.add(normalize(name))
  })
  watcher.on("error", () => { S.tempWatchErrors += 1 })
} catch { S.tempWatchErrors += 1 }

/** Files by class in the capture temp dir and by extension in the evidence dir. */
function census() {
  const out = { captureTemp: { raw: 0, diffregion: 0, selfui: 0, other: 0 }, evidenceFiles: {} }
  try {
    for (const name of fs.readdirSync(CAPTURE_DIR)) { const c = classify(name); out.captureTemp[c] = (out.captureTemp[c] || 0) + 1 }
  } catch { /* absent */ }
  const dataDir = process.env.CMSPARK_DATA_DIR
  if (dataDir) {
    const walk = dir => {
      let names = []
      try { names = fs.readdirSync(dir, { withFileTypes: true }) } catch { return }
      for (const entry of names) {
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) walk(full)
        else {
          const key = entry.name.endsWith(".png.sealed") ? ".png.sealed" : entry.name.endsWith(".sealed") ? ".other.sealed" : path.extname(entry.name) || "(none)"
          out.evidenceFiles[key] = (out.evidenceFiles[key] || 0) + 1
        }
      }
    }
    walk(path.join(dataDir, "computer-evidence"))
  }
  return out
}

// ---- WebSocket observation --------------------------------------------------
const ws = req("ws")
const WSP = ws.WebSocket.prototype
const realEmit = WSP.emit
const frameText = data => Buffer.isBuffer(data) ? data.toString("utf8") : data instanceof ArrayBuffer ? Buffer.from(data).toString("utf8") : typeof data === "string" ? data : ""
const parse = data => {
  if (typeof data !== "string" || data.length > 65536 || data[0] !== "{") return null
  try { const msg = JSON.parse(data); return msg && typeof msg === "object" ? msg : null } catch { return null }
}
function rectRow(msg, dir) {
  const row = { dir, at: clock(), surface: SURFACES.has(msg.surface) ? msg.surface : "other" }
  if (msg.hidden === true) row.hidden = true
  else {
    for (const key of ["x", "y", "width", "height"]) if (typeof msg[key] === "number" && Number.isFinite(msg[key])) row[key] = msg[key]
    if (typeof msg.scale === "number" && Number.isFinite(msg.scale)) row.scale = msg.scale
  }
  return row
}
function observe(msg, dir) {
  if (!msg || typeof msg.type !== "string") return
  if (msg.type === "companion.ui.rect") S.frames.push(rectRow(msg, dir))
  else if (dir === "in" && msg.type === "auth.handshake") S.connections.push({ at: clock(), ev: "handshake", surface: HANDSHAKE_SURFACES.has(msg.surface) ? msg.surface : "unstamped" })
  else if (dir === "out" && OUT_EVENTS.has(msg.type)) S.connections.push({ at: clock(), ev: "out:" + msg.type })
}
WSP.emit = function (event, ...args) {
  try {
    if (event === "message") observe(parse(frameText(args[0])), "in")
    else if (event === "close") S.connections.push({ at: clock(), ev: "close", code: typeof args[0] === "number" ? args[0] : null })
  } catch { /* observation must never break the product */ }
  return realEmit.call(this, event, ...args)
}
const realSend = WSP.send
WSP.send = function (data, ...rest) {
  try { observe(parse(data), "out") } catch { /* observation must never break the product */ }
  return realSend.call(this, data, ...rest)
}

// ---- product accessors (read-only unless a task is explicitly requested) ---
const lastRectFrame = () => S.frames.length ? S.frames[S.frames.length - 1] : null
const trustedKey = () => {
  try {
    return dist("computer/companion-ui-rects.js").getTrustedCompanionUiRects().map(r => `${r.surface}:${r.x},${r.y},${r.width},${r.height}`).sort().join("|")
  } catch { return "unavailable" }
}
const trustedRows = () => {
  try { return dist("computer/companion-ui-rects.js").getTrustedCompanionUiRects().map(r => ({ surface: r.surface, x: r.x, y: r.y, width: r.width, height: r.height, scale: typeof r.scale === "number" ? r.scale : null })) } catch { return null }
}
const codeOf = error => {
  const code = error?.code ?? error?.errorCode
  return typeof code === "string" && /^[A-Z0-9_]{3,48}$/.test(code) ? code : typeof error?.message === "string" && /^IND1082_[A-Z_]+$/.test(error.message) ? error.message : "OTHER"
}
/** The product's own fixed PowerShell failure prefix (CAPTUREFAILED, OCCLUDED,
 * ...). The free-text detail after the colon can name windows or paths, so it
 * is never read. */
const PS_PREFIX = /^[A-Z][A-Z0-9_]{3,}(?=:)/m
const psClass = error => {
  const given = error?.detail?.psPrefix
  if (typeof given === "string" && /^[A-Z][A-Z0-9_]{3,}$/.test(given)) return given
  const m = PS_PREFIX.exec(`${error?.stderr ?? ""}\n${error?.stdout ?? ""}`)
  return m ? m[0] : null
}
const countHits = (text, needles) => (Array.isArray(needles) ? needles : []).reduce((n, s) => n + (typeof s === "string" && s.length >= 4 && text.includes(s) ? 1 : 0), 0)
// Text that only the driver's own foreign window / same-process popup shows.
const FOREIGN_NEEDLES = ["NOTICE", "DECISION"]

let forcedVariant = null
/** The same single-line substitution the author's acceptance helper uses: the real
 * PrintWindow call stays, its result is discarded, so the product's own BitBlt
 * fallback runs. Only the capture script is swapped; diff/crop/seal stay real. */
function forcedCaptureScript() {
  if (forcedVariant) return forcedVariant
  const powershell = dist("host-use/win/powershell.js")
  const original = powershell.resolveWinScript("computer-capture.ps1")
  const source = fs.readFileSync(original, "utf8")
  const anchor = "$printed = [CapW32]::PrintWindow($hwndPtr, $hdc, 2)"
  const forced = anchor + "; $printed = $false # TEST_ONLY_IND1082_AFTER_REAL_PRINTWINDOW"
  if (source.split(anchor).length !== 2 || source.includes("TEST_ONLY_IND1082")) throw new Error("IND1082_CAPTURE_ANCHOR")
  const variantText = source.replace(anchor, forced)
  if (variantText.replace(forced, anchor) !== source) throw new Error("IND1082_CAPTURE_INVERSE")
  const file = path.join(HARNESS_DIR, "forced-computer-capture.ps1")
  fs.writeFileSync(file, variantText, { mode: 0o600 })
  const sha = text => crypto.createHash("sha256").update(text).digest("hex")
  forcedVariant = { file, receipt: { originalSha256: sha(source), variantSha256: sha(variantText), changedLines: 1, inverseRestoresOriginal: true, location: "driver-owned directory outside the product tree" } }
  return forcedVariant
}
/** Window roles of the task that is running; set by runTask, read per frame. */
let frameIds = { cockpitHwnd: 0, foreignHwnd: 0, targetHwnd: 0 }
function makeCapturer(forced) {
  const adapters = dist("computer/win-adapters.js")
  const powershell = dist("host-use/win/powershell.js")
  let capturer
  if (forced) {
    const variant = forcedCaptureScript()
    capturer = new adapters.PsScreenCapturer((file, args, opts) => powershell.runPs(path.basename(String(file)) === "computer-capture.ps1" ? variant.file : file, args, opts))
  } else capturer = new adapters.PsScreenCapturer()
  const timing = { captureMs: [], diffs: [], meta: null, frames: [] }
  const realCapture = capturer.captureWindow.bind(capturer)
  capturer.captureWindow = async (hwnd, options) => {
    const t = Date.now()
    try {
      const meta = await realCapture(hwnd, options)
      timing.meta = { rect: meta.rect, client: meta.client }
      // Every frame the task took, in order: its source label, how many
      // capture-reported occluder rows carried each role (never a class), and
      // how many of those rows the product's own matcher counts as self-UI
      // against the registrations that are live at this moment.
      const ids = { ...frameIds, targetHwnd: hwnd }
      const roles = { cockpit: 0, foreign: 0, modal: 0, other: 0 }
      for (const row of Array.isArray(meta.occludedBy) ? meta.occludedBy : []) {
        if (row.hwnd === ids.cockpitHwnd) roles.cockpit += 1
        else if (row.hwnd === ids.foreignHwnd) roles.foreign += 1
        else if (typeof row.className === "string" && row.className.startsWith("CmsparkIndependent1082Target")) roles.modal += 1
        else roles.other += 1
      }
      let maskedRows = null
      try {
        const observation = dist("computer/observation.js").captureObservation(meta)
        maskedRows = dist("computer/companion-ui-mask.js").selfUiOccluderRows(observation, trustedRows() || []).length
      } catch { maskedRows = null }
      timing.frames.push({ passive: options?.passive === true, method: meta.capture_method ?? null, quality: meta.observation_quality ?? null, rows: (meta.occludedBy || []).length, ...roles, maskedRows })
      return meta
    } finally { timing.captureMs.push(Date.now() - t) }
  }
  const realDiff = capturer.diff.bind(capturer)
  capturer.diff = async (a, b, crop) => {
    const m = await realDiff(a, b, crop)
    timing.diffs.push({ pair: [classify(path.basename(a)), classify(path.basename(b))].join("/"), ratio: Number(m.diffRatio), zone: m.maxZoneRatio === undefined ? null : Number(m.maxZoneRatio), blob: m.maxBlobRatio === undefined ? null : Number(m.maxBlobRatio) })
    return m
  }
  return { capturer, timing }
}
const rowsOf = (observation, ids) => (Array.isArray(observation?.occludedBy) ? observation.occludedBy : []).map(row => ({
  x: row.rect.x, y: row.rect.y, width: row.rect.width, height: row.rect.height,
  className: typeof row.className === "string" && /^[A-Za-z0-9_ .-]{1,64}$/.test(row.className) ? row.className : null,
  isCockpit: row.hwnd === ids.cockpitHwnd, isForeign: row.hwnd === ids.foreignHwnd, isTarget: row.hwnd === ids.targetHwnd,
}))

function state(prune) {
  const last = lastRectFrame()
  let registry = null
  if (prune) registry = trustedRows()
  // Registry rows are physical pixels on the product head under test (x * scale); the wire frame is CSS pixels.
  // Probe both conventions so the receipt shows which one the registry of the build under test uses.
  let guardProbe = null, guardProbeCss = null
  const lastIn = S.frames.filter(row => row.dir === "in" && !row.hidden && ["x", "y", "width", "height"].every(key => typeof row[key] === "number")).at(-1) ?? null
  if (lastIn) {
    const cx = lastIn.x + lastIn.width / 2, cy = lastIn.y + lastIn.height / 2, s = typeof lastIn.scale === "number" ? lastIn.scale : 1
    try { guardProbe = dist("computer/companion-ui-rects.js").screenPointHitsCompanionUi(Math.round(cx * s), Math.round(cy * s)) } catch { guardProbe = "error" }
    try { guardProbeCss = dist("computer/companion-ui-rects.js").screenPointHitsCompanionUi(Math.round(cx), Math.round(cy)) } catch { guardProbeCss = "error" }
  }
  const since = typeof S.markAt === "number" ? S.markAt : 0
  return {
    now: clock(), pid: process.pid,
    frames: S.frames.length, lastFrame: last ?? null, lastFrameAt: last ? last.at : null,
    // Rows after the driver's last mark: numeric registration fields only.
    framesSince: S.frames.filter(row => row.at >= since).slice(-120),
    // Connection events by name for the whole life of this companion process
    // (at: ms since it started); the stage windows are cut from these.
    connectionsSince: S.connections.filter(row => row.at >= since).slice(-200),
    registry, guardProbe, guardProbeCss,
    connections: S.connections.slice(-400),
    nodeWrites: { ...S.nodeWrites }, tempEvents: { ...S.tempEvents }, tempWatchErrors: S.tempWatchErrors, tempNames: [...S.tempNames],
    registryModulesLoaded: Object.keys(req.cache || {}).filter(k => /[\\/]companion-ui-rects\.js$/.test(k)).length,
    tasks: S.tasks.length, captures: S.captures.length, census: census(),
  }
}

// ---- a real executor run with the product's own Windows adapters -----------
async function runTask(input) {
  const id = /^[A-Za-z0-9_-]{1,24}$/.test(String(input.id || "")) ? String(input.id) : "task"
  const hwnd = Number(input.hwnd)
  if (!Number.isSafeInteger(hwnd) || hwnd <= 0 || !Array.isArray(input.actions) || input.actions.length === 0) return { id, ok: false, error: "IND1082_TASK_INPUT" }
  const forced = input.forced === true
  const ids = { cockpitHwnd: Number(input.cockpitHwnd) || 0, foreignHwnd: Number(input.foreignHwnd) || 0, targetHwnd: hwnd }
  const markers = Array.isArray(input.markers) ? input.markers.slice(0, 8) : []
  const needles = Array.isArray(input.needles) ? input.needles.filter(n => typeof n === "string").slice(0, 48) : []
  const hit = { x: Math.round(Number(input.hit?.x) || 60), y: Math.round(Number(input.hit?.y) || 60) }
  const command = typeof input.commandFile === "string" && path.isAbsolute(input.commandFile) ? input.commandFile : ""
  const ack = typeof input.ackFile === "string" && path.isAbsolute(input.ackFile) ? input.ackFile : ""
  const targetCommand = typeof input.targetCommand === "string" && /^[a-z:-\d,]{1,40}$/.test(input.targetCommand) ? input.targetCommand : ""
  const hook = input.hook && typeof input.hook === "object" ? input.hook : null

  const started = Date.now()
  const before = census()
  const counters = { confirms: 0, clicks: 0, realClicksOk: 0, realClickRefused: 0, forceForeground: 0, commands: 0, hooks: 0 }
  const realRefusals = []
  const events = {}
  const yields = { selfUi: 0, reraiseFailed: 0 }
  // One row per pause the executor raises: channels as booleans/counts, never
  // the executable path or the window class/text it observed.
  const suspicions = []
  const ocr = { calls: 0, words: 0, markerHits: 0, foreignNeedleHits: 0 }
  const hookOut = { ms: 0, error: null, reply: null, registration: null }
  const own = (value, max) => typeof value === "number" && Number.isFinite(value) ? Math.round(value * Math.pow(10, 4)) / Math.pow(10, 4) : null
  try {
    const executor = dist("computer/executor.js")
    const adapters = dist("computer/win-adapters.js")
    const evidence = dist("computer/evidence.js")
    const powershell = dist("host-use/win/powershell.js")
    const windows = new adapters.PsWindowEnumerator()
    const info = await windows.infoForHwnd(hwnd)
    if (!info.alive || !info.exePath) return { id, ok: false, error: "IND1082_TARGET_UNAVAILABLE" }
    // Mirrors the shape of the author's acceptance config: the path the product's
    // own enumerator reported, so the ownership check runs against the real exe.
    // `uiaCapable` only lets the product's own UIA window-opened watcher take
    // part (no UIA locator is wired, so locate stays OCR-only).
    const entryFor = exePath => ({
      token: "win.app.ind1082", kind: "gui", display_name: "Ledger Posting Board 1082", source: "user", policy: "manual", enabled: true,
      added_at: "2026-12-12T00:00:00.000Z", exe: { path: exePath, signer: "CN=Test", user_writable_dir: false }, coordinateAllowed: true,
      uiaCapable: true,
    })
    // The security section is the running Companion's own (the product's
    // dispatcher passes `config: getConfig()`). It carries the list of
    // executables that host the product's own UI, without which the executor
    // never recovers a foreground change to that UI and asks again instead.
    // Every hosted run before this harness revision left the section out and
    // read such a pause (48926282587): a harness artefact, not the product.
    // The two product switches that could let a re-confirmation pass by
    // itself must be off, so every confirmation stays the harness's "denied".
    const loaded = dist("config.js").getConfig()
    const security = loaded?.security
    if (!security || !Array.isArray(security.companion_ui_exe_basenames)) throw new Error("IND1082_SECURITY_SECTION_MISSING")
    if (dist("security-arm.js").isFullAutonomyCruise(security) === true || dist("computer/unattended-grant.js").isUnattendedArmed() === true) throw new Error("IND1082_CONFIRMATIONS_NOT_MANUAL")
    const securityFacts = {
      fromCompanionConfig: true, companionUiExeBasenames: security.companion_ui_exe_basenames.length,
      chromeHostListed: security.companion_ui_exe_basenames.includes("chrome"), fullAutonomyCruise: false, unattendedArmed: false,
    }
    const config = { apps: { enabled: true, entries: { "win.app.ind1082": entryFor(info.exePath) } }, computer: { coordinateEnabled: true }, security }

    const { capturer, timing } = makeCapturer(forced)
    frameIds = { ...ids }
    const realLocator = new adapters.PsLocator(powershell.runPs, "en-US")
    const locator = {
      ensureLanguage: () => realLocator.ensureLanguage(),
      ocr: async imagePath => {
        const result = await realLocator.ocr(imagePath)
        ocr.calls += 1
        const words = Array.isArray(result?.words) ? result.words : []
        ocr.words += words.length
        ocr.markerHits = countHits(words.map(w => w?.text ?? "").join(" "), markers)
        ocr.foreignNeedleHits = countHits(words.map(w => w?.text ?? "").join(" "), FOREIGN_NEEDLES)
        return result
      },
      // Locate is not under test: the point is fixed so the frame pair is.
      locate: () => ({ layer: "ocr", confidence: 1, x: hit.x, y: hit.y, bbox: { x: hit.x - 10, y: hit.y - 10, width: 20, height: 20 }, matchedText: "IND1082FIXED" }),
    }
    const realInjector = new adapters.PsInputInjector()
    const baseline = trustedKey()
    const commandToTarget = async value => {
      if (!command || !ack || !value) return
      try { fs.rmSync(ack, { force: true }) } catch { /* absent */ }
      fs.writeFileSync(command, value)
      counters.commands += 1
      const end = Date.now() + 15000
      while (!fs.existsSync(ack)) {
        if (Date.now() > end) throw new Error("IND1082_COMMAND_ACK_TIMEOUT")
        await sleep(40)
      }
    }
    const callDriverHook = async () => {
      if (!hook?.path) return
      counters.hooks += 1
      const t = Date.now()
      try {
        // keepTopmost: the driver's own arrangement for this task (the cockpit stays in front for the rest of the task).
        const response = await fetch(`${DRIVER_ORIGIN}${hook.path}`, { method: "POST", headers: { "content-type": "application/json", "x-ind1082-token": DRIVER_TOKEN }, body: JSON.stringify({ task: id, keepTopmost: hook.keepTopmost === true }), signal: AbortSignal.timeout(25000) })
        hookOut.reply = response.ok ? await response.json() : null
        hookOut.error = response.ok ? null : `IND1082_HOOK_${response.status}`
      } catch (error) { hookOut.error = codeOf(error) }
      hookOut.ms = Date.now() - t
    }
    const waitRegistration = async (timeoutMs) => {
      const end = Date.now() + timeoutMs
      const t = Date.now()
      while (Date.now() < end) {
        const key = trustedKey()
        if (key !== baseline) return { changed: true, ms: Date.now() - t }
        await sleep(40)
      }
      return { changed: false, ms: Date.now() - t }
    }
    // "real" hands the click to the product's own input script, whose landing
    // check refuses anything that is not the fictional target; it is requested
    // only for points computed to land on that target.
    const realClicks = input.injectorMode === "real"
    const noInput = async () => { throw new Error("IND1082_NO_INPUT") }
    const injector = {
      click: async (h, x, y, kind) => {
        counters.clicks += 1
        if (realClicks) {
          try { await realInjector.click(h, x, y, kind); counters.realClicksOk += 1 } catch (error) { counters.realClickRefused += 1; realRefusals.push(psClass(error) || codeOf(error)); throw error }
        }
        if (targetCommand) await commandToTarget(targetCommand)
        if (hook?.path) {
          await callDriverHook()
          if (hookOut.reply?.waitFor === "registration-change") hookOut.registration = await waitRegistration(Math.min(10000, Number(hook.reply?.waitMs) || 6000))
        }
      },
      typeText: noInput, keyChord: noInput, scroll: noInput, drag: noInput,
      probeWindow: h => realInjector.probeWindow(h),
      foregroundHwnd: () => realInjector.foregroundHwnd(),
      forceForeground: async h => { counters.forceForeground += 1; return realInjector.forceForeground(h) },
    }
    const numBox = value => value && [value.x, value.y, value.width, value.height].every(n => typeof n === "number" && Number.isFinite(n)) ? { x: value.x, y: value.y, width: value.width, height: value.height } : null
    // The click guard probes window-origin + client point; real input lands at
    // client-origin + client point (the client area sits inside the window
    // image at `client.x/y`). Both bases are recorded as numbers.
    const result = await executor.runComputerTask({ task: "Independent 1082 fictional ledger", app: "win.app.ind1082", actions: input.actions }, {
      capturer, locator, injector, windows,
      securityEnv: new adapters.PsSecurityEnvironment(),
      evidenceFactory: taskId => new evidence.ComputerEvidence(taskId, new adapters.PsEvidenceSealer()),
      uiaWatcherFactory: (target, opts) => adapters.startUiaWindowWatcher(target, opts),
      // Every re-L2 ask is denied: a pause is observable as DIALOG_PAUSED_DENIED.
      confirm: async () => { counters.confirms += 1; return { confirmationId: `ind1082-${counters.confirms}`, approved: false, reason: "denied" } },
      config,
      currentSecurity: () => dist("config.js").getConfig().security,
      log: (event, data) => {
        if (typeof event !== "string") return
        events[event] = (events[event] || 0) + 1
        if (event === "computer.task.foreground_yielded.self_ui") yields.selfUi += 1
        if (event === "computer.task.foreground_yielded.self_ui.reraise_failed") yields.reraiseFailed += 1
        if ((event === "computer.task.dialog_suspected" || event === "computer.task.foreground_yielded") && data && typeof data === "object" && suspicions.length < 16) {
          const owner = typeof data.fgOwnerExe === "string" ? data.fgOwnerExe.toLowerCase() : ""
          suspicions.push({
            seq: own(data.seq), kind: event === "computer.task.foreground_yielded" ? "yield" : "dialog",
            selfUiExplained: data.selfUiExplained === true, fgChanged: data.fgChanged === true,
            diffRatio: own(data.diffRatio), maxZoneRatio: own(data.maxZoneRatio), maxBlobRatio: own(data.maxBlobRatio),
            newTopLevel: Array.isArray(data.newTopLevel) ? data.newTopLevel.length : data.newTopLevel === true ? 1 : 0,
            uiaWindowOpened: Array.isArray(data.uiaWindowOpened) ? data.uiaWindowOpened.length : data.uiaWindowOpened === true ? 1 : 0,
            fgOwnerClass: !owner ? null : owner === String(info.exePath || "").toLowerCase() ? "target" : /\\chrome\.exe$/.test(owner) ? "chrome" : "other",
          })
        }
      },
    })
    const steps = (Array.isArray(result.steps) ? result.steps : []).map(step => {
      const text = typeof step.untrustedText === "string" ? step.untrustedText : ""
      const label = /\[host observation: (ok|occluded|partial);/.exec(text)
      return {
        action: String(step.action), ok: step.ok === true, posted: step.posted === true, verified: step.verified === true,
        capture_method: step.capture_method ?? null, observation_quality: step.observation_quality ?? null,
        rows: rowsOf(step, ids),
        untrustedChars: text.length, markerHits: countHits(text, markers), needleHits: countHits(text, needles), foreignNeedleHits: countHits(text, FOREIGN_NEEDLES),
        qualityLabel: label ? label[1] : null,
      }
    })
    const out = {
      id, ok: true, forced, ms: Date.now() - started,
      guardBasis: { window: numBox(info.rect), clientInImage: numBox(timing.meta?.client), guardPointMinusLanding: timing.meta?.client ? { x: -timing.meta.client.x, y: -timing.meta.client.y } : null },
      success: result.success === true, errorCode: result.errorCode ? codeOf({ code: result.errorCode }) : result.success ? null : "OTHER",
      completedActions: result.completedActions, totalActions: result.totalActions,
      steps, confirms: counters.confirms, clicks: counters.clicks, forceForeground: counters.forceForeground, commands: counters.commands,
      realClicksOk: counters.realClicksOk, realClickRefused: counters.realClickRefused,
      hooks: counters.hooks, hook: hookOut, diffs: timing.diffs, frames: timing.frames, captureMs: timing.captureMs, ocr, events, yields, suspicions, realRefusals, security: securityFacts,
      trustedBefore: baseline.split("|").filter(Boolean).length, trustedAfter: trustedRows(),
      registryAtStart: baseline === "unavailable" ? "unavailable" : baseline.split("|").filter(Boolean).length,
      census: { before, after: census() },
    }
    S.tasks.push(out)
    return out
  } catch (error) {
    const out = { id, ok: false, forced, ms: Date.now() - started, threw: codeOf(error), psClass: psClass(error), counters, events, yields, suspicions, ocr, hook: hookOut, census: { before, after: census() } }
    S.tasks.push(out)
    return out
  }
}

async function capture(input) {
  const hwnd = Number(input.hwnd)
  const forced = input.forced === true
  const ids = { cockpitHwnd: Number(input.cockpitHwnd) || 0, foreignHwnd: Number(input.foreignHwnd) || 0, targetHwnd: hwnd }
  const started = Date.now()
  const before = census()
  try {
    const { capturer, timing } = makeCapturer(forced)
    const meta = await capturer.captureWindow(hwnd)
    const out = {
      ok: true, forced, ms: Date.now() - started, captureMs: timing.captureMs,
      method: meta.capture_method ?? null, quality: meta.observation_quality ?? null, fallbackUsed: meta.fallbackUsed === true,
      rect: meta.rect, client: meta.client, dpi: meta.dpi, rows: rowsOf(meta, ids),
      fileClass: classify(path.basename(String(meta.path || ""))),
    }
    try { fs.rmSync(meta.path, { force: true }) } catch { /* owned temp */ }
    out.deleted = !fs.existsSync(meta.path)
    out.census = { before, after: census() }
    S.captures.push(out)
    return out
  } catch (error) {
    const out = { ok: false, forced, ms: Date.now() - started, code: codeOf(error), psClass: psClass(error), census: { before, after: census() } }
    S.captures.push(out)
    return out
  }
}

async function ownership(input) {
  const hwnd = Number(input.hwnd)
  const cockpitHwnd = Number(input.cockpitHwnd) || 0
  try {
    const adapters = dist("computer/win-adapters.js")
    const policy = dist("computer/policy.js")
    const windows = new adapters.PsWindowEnumerator()
    const info = await windows.infoForHwnd(hwnd)
    const entryFor = exePath => ({ token: "win.app.ind1082", kind: "gui", display_name: "Ledger Posting Board 1082", source: "user", policy: "manual", enabled: true, added_at: "2026-12-12T00:00:00.000Z", exe: { path: exePath, signer: "CN=Test", user_writable_dir: false }, coordinateAllowed: true })
    const attempt = fn => { try { fn(); return { ok: true, code: null } } catch (error) { return { ok: false, code: codeOf(error) } } }
    const target = attempt(() => policy.assertHwndOwnedByEntry(info, entryFor(info.exePath || "")))
    // A foreign entry (a path that is not the target's binary) must refuse the target.
    const foreignEntry = attempt(() => policy.assertHwndOwnedByEntry(info, entryFor(path.join(os.tmpdir(), "not-the-target-1082.exe"))))
    let cockpit = { ok: null, code: null }
    if (cockpitHwnd) {
      const cockpitInfo = await windows.infoForHwnd(cockpitHwnd)
      cockpit = attempt(() => policy.assertHwndOwnedByEntry(cockpitInfo, entryFor(cockpitInfo.exePath || "")))
    }
    return { ok: true, targetAlive: info.alive === true, targetOwned: target.ok, targetCode: target.code, foreignEntryRefused: !foreignEntry.ok, foreignEntryCode: foreignEntry.code, realCockpitRefused: cockpit.ok === null ? null : !cockpit.ok, realCockpitCode: cockpit.code }
  } catch (error) { return { ok: false, code: codeOf(error), psClass: psClass(error) } }
}

async function guard(input) {
  const rects = dist("computer/companion-ui-rects.js")
  const results = []
  for (const point of Array.isArray(input.points) ? input.points.slice(0, 24) : []) {
    const x = Math.round(Number(point?.x)), y = Math.round(Number(point?.y))
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue
    let hit = null
    try { hit = rects.screenPointHitsCompanionUi(x, y) } catch { hit = "error" }
    let denied = false, code = null
    try { rects.assertClickClearsCompanionUi(x, y) } catch (error) { denied = true; code = codeOf(error) }
    results.push({ label: typeof point.label === "string" && /^[a-z_]{1,32}$/.test(point.label) ? point.label : "point", x, y, hit: typeof hit === "string" ? hit : null, denied, code })
  }
  return { results }
}

// ---- control socket ---------------------------------------------------------
const server = http.createServer((request, response) => {
  handle(request, response).catch(() => { if (!response.headersSent) { response.writeHead(500, { "content-type": "application/json" }); response.end(JSON.stringify({ error: "IND1082_HARNESS" })) } })
})
server.on("error", () => { process.exitCode = 1 })
const send = (response, status, body) => { response.writeHead(status, { "content-type": "application/json" }); response.end(JSON.stringify(body)) }
const authorized = request => {
  const given = String(request.headers["x-ind1082-token"] || "")
  const a = Buffer.from(given), b = Buffer.from(TOKEN)
  return a.length === b.length && crypto.timingSafeEqual(a, b)
}
async function readJson(request) {
  const chunks = []
  let size = 0
  for await (const piece of request) {
    size += piece.length
    if (size > 1024 * 1024) throw new Error("IND1082_BODY")
    chunks.push(piece)
  }
  return chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {}
}
async function handle(request, response) {
  const url = new URL(request.url || "/", "http://127.0.0.1")
  const route = `${request.method} ${url.pathname}`
  if (route === "GET /health") return send(response, 200, { ok: true, now: clock() })
  if (!authorized(request)) return send(response, 403, { error: "IND1082_TOKEN" })
  if (route === "GET /state") return send(response, 200, state(url.searchParams.get("prune") === "1"))
  if (route === "POST /mark") { S.framesMark = S.frames.length; S.markAt = clock(); return send(response, 200, { now: clock(), frames: S.frames.length, marked: S.framesMark }) }
  // The four probes are async: their answer is awaited, or the socket would answer "{}".
  if (route === "POST /guard") return send(response, 200, await guard(await readJson(request)))
  if (route === "POST /ownership") return send(response, 200, await ownership(await readJson(request)))
  if (route === "POST /capture") return send(response, 200, await capture(await readJson(request)))
  if (route === "POST /task") return send(response, 200, await runTask(await readJson(request)))
  if (route === "GET /variant") return send(response, 200, forcedVariant ? forcedVariant.receipt : null)
  return send(response, 404, { error: "IND1082_ROUTE" })
}
server.listen(0, "127.0.0.1", () => {
  const address = server.address()
  const pending = `${INFO_FILE}.pending`
  fs.writeFileSync(pending, JSON.stringify({ port: address.port, token: TOKEN, pid: process.pid }), { mode: 0o600 })
  fs.renameSync(pending, INFO_FILE)
})
