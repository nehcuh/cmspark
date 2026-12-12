// Independent non-author hosted-Windows real-chain acceptance for PR #1082
// (#723) at the fixed product head.
//
// What runs is the product: the companion daemon and the extension are built
// from the verified product worktree, the extension is loaded unmodified into
// a pinned Chrome for Testing, paired to the companion through the companion's
// own pairing message, and the product's default cockpit window registers
// itself exactly as it does for a user. Nothing registers a rect on the
// product's behalf and no style or zoom scaling is used: the display scale is
// the session's own effective DPI, read back before anything else starts.
//
// Stand-ins: the target window and a foreign window are fictional fixtures of
// this driver; every confirmation is answered with "denied"; a click is either
// recorded by a stand-in injector or handed to the product's own input script
// for a point computed to land on the fictional target. The executor is driven
// in-process by harness-preload.mjs with the product's own Windows scripts
// (capture, input, enumeration, ownership, click guard). The hosted image
// offers only the en-US OCR language, so the OCR locator is en-US.
//
// No frame, window title, path or secret reaches the receipt: codes, counts,
// booleans, latencies, numeric rectangles and digests only.
//
// Coordinates: the driver, the fixtures, the product's capture and its click
// guard all work in physical screen pixels. The cockpit page reports its own
// rectangle in CSS px with its measured devicePixelRatio; the product converts
// that registration to physical pixels itself, and this driver only compares
// the result with what the window really occupies on screen.
//
// Environment: the product, the browser and the fixtures inherit the job's
// own Windows environment plus a data directory of this driver. The earlier
// keep-list environment made Windows PowerShell 5.1 compile Add-Type sources
// for 12 to 33 s per script (diagnostic run 48891485683), which would run
// into the product's own 15 s script limit, so nothing of the product runs
// under it.
//
// Modes: "acceptance" stops at the first failed stage that later stages
// depend on; "bring-up" (CMSPARK_BRINGUP=1) records such a failure and goes
// on, so one run shows every stage. Bring-up receipts are labelled and are
// never acceptance evidence. In both modes an expectation whose evidence was
// not produced is reported as not executed, or as not applicable when the
// measured layout has no such scenario; it is never counted as met or as
// failed. The same holds for a task that ran but did not start from the state
// it needed (a window that had to be in front and was not): it is reported as
// not executed, with the premise that was not met. The process exits 0 only
// when every stage ran and no expectation is unmet or unexecuted, 1 when an
// expectation is unmet or unexecuted, 2 when a stage stopped the run, 3 when
// a stage failed and the run went on.
//
// Arrangements of the product's own cockpit window, each a recorded fact of
// the task: "focused" (in front after chrome.windows.update({focused:true}),
// as after the user's last use; still not topmost, so the product's own
// activation of the target puts it behind) and "topmost for one task" (the
// forced arrangement in which the cockpit stays in front of the activated
// target and so inside screen-captured frames; the product itself has no
// topmost option and never puts its cockpit in front during a task).
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { spawn, spawnSync, execFileSync } from "node:child_process"
import { once } from "node:events"
import { createServer } from "node:http"
import { createRequire } from "node:module"
import { fileURLToPath, pathToFileURL } from "node:url"

const SELF = fileURLToPath(import.meta.url)
const HERE = path.dirname(SELF)
const direct = (() => { try { return !!process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(SELF) } catch { return false } })()

// ---- geometry (pure; unit-checked off Windows by self-test-geometry.mjs) ----
export const rect = (x, y, width, height) => ({ x, y, width, height })
export const area = r => Math.max(0, r.width) * Math.max(0, r.height)
export function inter(a, b) {
  if (!a || !b) return rect(0, 0, 0, 0)
  const x = Math.max(a.x, b.x), y = Math.max(a.y, b.y)
  return rect(x, y, Math.min(a.x + a.width, b.x + b.width) - x, Math.min(a.y + a.height, b.y + b.height) - y)
}
export const covers = (outer, inner) => !!outer && !!inner && inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.width <= outer.x + outer.width && inner.y + inner.height <= outer.y + outer.height
/** Distance of a point to the nearest edge while it is inside (>= 0). */
export const depthIn = (r, p) => !r || r.width <= 0 || r.height <= 0 ? -1 : Math.min(p.x - r.x, p.y - r.y, r.x + r.width - 1 - p.x, r.y + r.height - 1 - p.y)
/** Distance of a point to a rectangle while it is outside (>= 1). */
export const gapOut = (r, p) => !r ? 1e9 : Math.max(r.x - p.x, p.x - (r.x + r.width) + 1, r.y - p.y, p.y - (r.y + r.height) + 1)
export const inside = (r, p) => depthIn(r, p) >= 0
export const near = (a, b, tolerance) => !!a && !!b && ["x", "y", "width", "height"].every(key => Math.abs(a[key] - b[key]) <= tolerance)
/** Grid point inside `bounds` with the best positive score. */
export function bestPoint(bounds, score, step = 8) {
  let best = null, bestScore = 0
  if (!bounds || bounds.width < 16 || bounds.height < 16) return null
  for (let y = bounds.y + 6; y < bounds.y + bounds.height - 6; y += step) {
    for (let x = bounds.x + 6; x < bounds.x + bounds.width - 6; x += step) {
      const value = score({ x, y })
      if (value > bestScore) { bestScore = value; best = { x, y } }
    }
  }
  return best ? { ...best, score: bestScore } : null
}
/** Screen points of each class that exists between the target's client area
 * (TC), the cockpit's physical rectangle (P) and the registered numeric
 * rectangle (R). A class is null when no point at least 10 px from every
 * relevant edge exists. */
export function guardPoints(TC, P, R) {
  const keep = found => found && found.score >= 10 ? { x: found.x, y: found.y, score: found.score } : null
  return {
    both: keep(bestPoint(TC, p => Math.min(depthIn(P, p), depthIn(R, p), depthIn(TC, p)) + 1)),
    physOnly: keep(bestPoint(TC, p => Math.min(depthIn(P, p), depthIn(TC, p), gapOut(R, p)))),
    regOnly: keep(bestPoint(TC, p => Math.min(depthIn(R, p), depthIn(TC, p), gapOut(P, p)))),
    clear: keep(bestPoint(TC, p => Math.min(depthIn(TC, p), gapOut(P, p), gapOut(R, p)))),
  }
}
/** A client point for an executor click. The product's click guard probes
 * window-origin + client point (the guard point) while its input script lands
 * at client-origin + client point (the landing); both are returned. */
export function executorHit(T, TC, P, R, kind) {
  if (!T || !TC || !P || !R) return null
  const off = { x: TC.x - T.x, y: TC.y - T.y }
  const guardPoint = L => ({ x: L.x - off.x, y: L.y - off.y })
  let score
  if (kind === "both") score = L => Math.min(depthIn(P, L), depthIn(R, guardPoint(L)), depthIn(TC, L))
  else if (kind === "regOnly") score = L => Math.min(depthIn(R, guardPoint(L)), depthIn(TC, L), gapOut(P, L))
  else if (kind === "physOnly") score = L => Math.min(gapOut(R, guardPoint(L)), depthIn(P, L), depthIn(TC, L))
  else score = L => Math.min(gapOut(R, guardPoint(L)), depthIn(TC, L), gapOut(P, L), gapOut(R, L))
  const found = bestPoint(TC, score, 4)
  if (!found || found.score < 8) return null
  return { client: { x: found.x - TC.x, y: found.y - TC.y }, landing: { x: found.x, y: found.y }, guard: guardPoint(found), score: found.score }
}
/** Largest rectangle of the given sizes that fits in the client area and is
 * clear of every rectangle in `avoid`; null when none fits. */
export function findSlot(TC, avoid, sizes, minArea = 0) {
  for (const [width, height] of sizes) {
    if (width * height < minArea) continue
    const found = bestPoint(TC, p => {
      const margin = Math.min(depthIn(TC, p), depthIn(TC, { x: p.x + width - 1, y: p.y + height - 1 }))
      if (margin < 0) return -1
      let gap = 1e9
      for (const a of avoid) {
        if (!a) continue
        const dx = Math.max(a.x - (p.x + width), p.x - (a.x + a.width))
        const dy = Math.max(a.y - (p.y + height), p.y - (a.y + a.height))
        gap = Math.min(gap, Math.max(dx, dy))
      }
      return Math.min(margin, gap)
    }, 24)
    if (found && found.score >= 12) return { x: found.x, y: found.y, width, height, score: found.score }
  }
  return null
}
/** Largest rectangle of the given sizes centred inside a region (kept 10 px
 * from its edges); null when none fits. */
export function centreSlot(region, sizes) {
  if (!region || region.width <= 0 || region.height <= 0) return null
  for (const [width, height] of sizes) {
    if (region.width - width >= 20 && region.height - height >= 20) {
      return { x: Math.round(region.x + (region.width - width) / 2), y: Math.round(region.y + (region.height - height) / 2), width, height }
    }
  }
  return null
}

const closed = (value, max = 64) => typeof value === "string" && value.length <= max ? value : null
const code = value => typeof value === "string" && /^[A-Z0-9_]{2,48}$/.test(value) ? value : null
const sha256 = file => { try { return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex") } catch { return null } }
const pick = (object, keys) => Object.fromEntries(keys.filter(key => object && object[key] !== undefined).map(key => [key, object[key]]))

if (direct) await run()

async function run() {
  const ROOT = process.env.CMSPARK_PRODUCT_ROOT || ""
  const DRIVER_ROOT = process.env.CMSPARK_DRIVER_ROOT || ""
  const D = process.env.CMSPARK_INDEPENDENT_OUT || process.cwd()
  const SCALE = Number(process.env.CMSPARK_SCALE || 0)
  const HEAD = process.env.CMSPARK_ACCEPT_HEAD || ""
  const TREE = process.env.CMSPARK_ACCEPT_TREE || ""
  const BRINGUP = process.env.CMSPARK_BRINGUP === "1"
  const PORT = 23401
  const MARKERS = ["POSTENTRY", "REVISION"]
  const TARGET_TOKENS = /^(LEDGER|POSTING|BOARD|1082|POSTENTRY1082|REVISION1082)$/i
  const DESCRIBE = [{ action: "describe" }]
  const CLICK = [{ action: "click", target: "LEDGER1082" }]
  // Official browser supply: Chrome for Testing win64, pinned by byte size and
  // SHA-256 and verified before anything from it runs.
  const CFT = {
    version: "155.0.8059.84",
    bytes: 206114888,
    sha256: "507f2a031441d10c62b5e3d4e863f09ac1198a571c1419976cbd8387f639afde",
    url: "https://storage.googleapis.com/chrome-for-testing-public/155.0.8059.84/win64/chrome-win64.zip",
  }
  const WINDOWS = process.env.SystemRoot || process.env.WINDIR || "C:\\Windows"
  const POWERSHELL = path.join(WINDOWS, "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
  const script = name => path.join(HERE, name)
  const { CDP, manifestPaths, devToolsPortSnapshot } = await import(pathToFileURL(path.join(ROOT, "chrome-extension/scripts/accept-acp-history-hosted-732.mjs")).href)
  const { buildFixture1082, TARGET_BASENAME, FOREIGN_BASENAME } = await import(pathToFileURL(path.join(HERE, "build-fixture-1082.mjs")).href)
  const { WebSocket } = createRequire(path.join(ROOT, "companion/package.json"))("ws")

  const facts = {
    schema: "ind1082-receipt-7", mode: BRINGUP ? "bring-up" : "acceptance", executedAt: new Date().toISOString(),
    platform: process.platform, arch: process.arch, node: process.version,
    run: {
      id: closed(process.env.GITHUB_RUN_ID, 24), attempt: closed(process.env.GITHUB_RUN_ATTEMPT, 8), job: closed(process.env.GITHUB_JOB),
      workflow: closed(process.env.GITHUB_WORKFLOW, 80), imageVersion: closed(process.env.ImageVersion, 32),
      runnerOs: closed(process.env.RunnerOs, 16), runnerArch: closed(process.env.RunnerArch, 16),
      executor: "non-author reviewer worker; Actions job of the driver branch",
    },
    requestedScalePercent: SCALE, stage: "PREFLIGHT", outcome: "RUNNING", codes: [], stageFailures: [], psErrors: [], psLaunches: { count: 0, maxMs: 0, overLimit: 0, timeouts: 0 }, steps: [],
    identity: {}, display: {}, build: {}, fixture: {}, env: {}, companion: {}, browser: {}, browserSupply: {}, extension: {},
    cockpit: {}, boundary: {}, guard: [], arrangement: {}, tasks: [], lifecycle: {}, leftovers: {}, timeline: {}, expectations: [],
  }
  const children = new Set()
  const clients = new Set()
  const fixtures = {}
  const hookArgs = {}
  let server, daemon, browser, targetChild, foreignChild
  let browserClient, worker, cockpitClient, workerInfo, socketBase, origin, extensionId, ext = ""
  let socketPort = 0
  let owned, dataDir, tmp, home, profile, harnessDir, fixtureDir, env, secret
  let profileDataDir = "", captureTemp = "", companionEnv = null
  let harnessInfo = null, harnessInfoFile = "", driverToken = "", daemonLog = ""
  let guardClasses = null, geometryReady = false
  let targetHwnd = 0, targetPid = 0, foreignPid = 0, cockpitHwnd = 0, cockpitWindowId = 0
  let T, TC, P, R, Rlast, page, apiRect, osScale = 1, screen = { width: 0, height: 0 }
  let cockpitNeedles = [], deadline = 0, T0, P0
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
  // A child whose spawn failed never emits "exit": it is marked here, so the
  // cleanup neither waits for it nor signals a process it does not own.
  const track = child => { try { child.once?.("error", () => { child.spawnFailed = true }) } catch { /* no emitter */ } children.add(child); return child }
  const coded = (name, extra) => Object.assign(new Error(name), { code: name, ...extra })
  function fail(name) { if (!facts.codes.includes(name)) facts.codes.push(name); throw coded(name) }
  const errorName = error => code(error?.code) || code(error?.message) || code(error?.name) || "FAILED"
  function step(name, detail = {}) {
    const row = { name, at: new Date().toISOString(), ...detail }
    facts.steps.push(row)
    process.stdout.write(`[ind1082] ${SCALE}% ${name} ${row.at} ${Object.keys(detail).length ? JSON.stringify(detail) : ""}\n`)
  }
  async function poll(fn, ms, every = 200) {
    const end = Date.now() + ms
    while (Date.now() < end) { const value = await fn(); if (value) return value; await sleep(every) }
    return null
  }
  /** The receipt must stay free of paths, extension ids and the secret. */
  const PATH_LIKE = /^(?:[A-Za-z]:\\|\\\\)|\/private\/|\/Users\/|\/home\//
  function scrub(value, depth = 0) {
    if (typeof value === "string") {
      if ((secret && value.includes(secret)) || (extensionId && value.includes(extensionId))) return "[redacted]"
      if (PATH_LIKE.test(value)) return "[redacted-path]"
      return value.length > 200 ? value.slice(0, 200) : value
    }
    if (Array.isArray(value)) return depth > 9 ? "[deep]" : value.map(item => scrub(item, depth + 1))
    if (value && typeof value === "object") {
      if (depth > 9) return "[deep]"
      const out = {}
      for (const [key, item] of Object.entries(value)) out[key] = scrub(item, depth + 1)
      return out
    }
    return value
  }
  function writeReceipt() {
    try {
      fs.mkdirSync(D, { recursive: true })
      const file = path.join(D, `receipt-independent-${SCALE}.json`)
      fs.writeFileSync(`${file}.pending`, JSON.stringify(scrub(facts), null, 1))
      fs.renameSync(`${file}.pending`, file)
    } catch { /* the receipt is best-effort at this point */ }
  }
  const PS_ERROR_CLASSES = /Add-Type|MethodInvocationException|PropertyNotFound|ArgumentNullException|DllNotFoundException|EntryPointNotFoundException|ParentContainsErrorRecordException|CommandNotFoundException|InvalidOperationException|OutOfMemoryException|ParseException|SCRIPT_FAILED/
  /** Head of an error text with drive and UNC paths replaced; never the raw text. */
  function psErrorHead(text) {
    const clean = String(text || "").replace(/[A-Za-z]:\\[^\s"']+|\\\\[^\s"']+/g, "[path]").replace(/\s+/g, " ").trim()
    return closed(clean.slice(0, 240) || "", 240) || null
  }
  function powershell(file, args) {
    const startedAt = Date.now()
    const result = spawnSync(POWERSHELL, ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", file, ...args], { encoding: "utf8", timeout: 150000, maxBuffer: 16 * 1024 * 1024, windowsHide: true, env })
    const ms = Date.now() - startedAt
    facts.psLaunches.count += 1
    facts.psLaunches.maxMs = Math.max(facts.psLaunches.maxMs, ms)
    const line = String(result.stdout || "").split(/\r?\n/).map(part => part.trim()).filter(Boolean).pop()
    let parsed = null
    try { parsed = line ? JSON.parse(line) : null } catch { parsed = null }
    if (!parsed || typeof parsed !== "object") parsed = null
    if (result.error || result.status !== 0) {
      if (result.error?.code === "ETIMEDOUT") facts.psLaunches.timeouts += 1
      else if (ms >= 15000) facts.psLaunches.overLimit += 1
      const text = `${result.stderr || ""}\n${result.stdout || ""}`
      const found = PS_ERROR_CLASSES.exec(text)
      // The script's own structured failure line is kept when it printed one.
      const own = parsed?.error === "SCRIPT_FAILED"
        ? { scriptError: { kind: closed(String(parsed.kind || ""), 96), id: closed(String(parsed.id || ""), 96), line: Number.isSafeInteger(parsed.line) ? parsed.line : closed(String(parsed.line ?? ""), 12), message: psErrorHead(parsed.message) } }
        : {}
      const out = { error: result.error ? "PS_ERROR" : "PS_EXIT", status: result.status === null ? null : Number(result.status), ms, stderrBytes: String(result.stderr || "").length, errorClass: found ? found[0] : "other", errorHead: psErrorHead(result.stderr), timedOut: result.error?.code === "ETIMEDOUT", ...own }
      if (facts.psErrors.length < 24) facts.psErrors.push({ script: path.basename(file), action: closed(String(args[0] === "-Action" ? args[1] : args.join(" ")), 32), ...out })
      return out
    }
    if (ms >= 15000) facts.psLaunches.overLimit += 1
    return parsed ? { ...parsed, ms } : { error: "PS_JSON", ms, errorHead: psErrorHead(result.stderr) }
  }
  const portBusy = () => fetch(`http://127.0.0.1:${PORT}/healthz`).then(r => r.ok).catch(() => false)
  // ---- harness (inside the product's companion process) --------------------
  async function harness(route, body) {
    if (!harnessInfo) return { error: "IND1082_NO_HARNESS" }
    try {
      const response = await fetch(`http://127.0.0.1:${harnessInfo.port}${route}`, { method: body === undefined ? "GET" : "POST", headers: { "x-ind1082-token": harnessInfo.token, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(200000) })
      return response.ok ? await response.json() : { error: `IND1082_HARNESS_${response.status}` }
    } catch (error) { return { error: code(error?.name) || "IND1082_HARNESS" } }
  }
  const regRows = async () => { const state = await harness("/state?prune=1"); return Array.isArray(state?.registry) ? state.registry : null }
  const cockpitRow = rows => (Array.isArray(rows) ? rows : []).find(row => row.surface === "cockpit" && typeof row.x === "number") || null
  const toRect = row => row ? rect(row.x, row.y, row.width, row.height) : null
  async function refreshRegistration() {
    const row = cockpitRow(await regRows())
    R = toRect(row)
    if (R) Rlast = R
    return row
  }
  async function waitRegistration(predicate, ms) {
    const startedAt = Date.now()
    const state = await poll(async () => { const current = await harness("/state?prune=1"); return current && !current.error && predicate(current) ? current : null }, ms)
    return state ? { ok: true, ms: Date.now() - startedAt, state } : { ok: false, ms: Date.now() - startedAt }
  }
  // ---- fixtures and window facts --------------------------------------------
  async function fixtureCmd(role, command) {
    const fixture = fixtures[role]
    if (!fixture) return { ok: false }
    try { fs.rmSync(fixture.ack, { force: true }) } catch { /* absent */ }
    fs.writeFileSync(fixture.cmd, command)
    const startedAt = Date.now()
    const acked = await poll(() => fs.existsSync(fixture.ack), 8000, 40)
    if (!acked) return { ok: false, ms: Date.now() - startedAt }
    try { fs.rmSync(fixture.ack, { force: true }) } catch { /* owned */ }
    return { ok: true, ms: Date.now() - startedAt, receipt: await readReceipt(role) }
  }
  const readReceipt = async role => { try { return JSON.parse(fs.readFileSync(fixtures[role].ready, "utf8")) } catch { return null } }
  async function winctl(action, args = []) {
    const out = powershell(script("winctl.ps1"), ["-Action", action, ...args])
    return !out || out.error || !out.result ? null : out
  }
  /** Z order and foreground by role. Never a title, class or process name. */
  const cockpitAbove = z => !z || !z.cockpit || !z.target ? null : z.cockpit.z < z.target.z
  async function zsnap() {
    const out = await winctl("list")
    const rows = Array.isArray(out?.result?.rows) ? out.result.rows : []
    const fg = Number(out?.result?.foreground)
    const box = row => row ? { z: row.z, topmost: !!row.topmost, ...rect(row.x, row.y, row.w, row.h) } : null
    const cockpit = rows.filter(row => row.cockpitTitle === true && row.pid === browser?.pid)
    const foreignRows = rows.filter(row => row.pid === foreignPid)
    const targetRows = rows.filter(row => row.pid === targetPid)
    const others = rows.filter(row => row.pid !== targetPid && row.pid !== foreignPid && row.cockpitTitle !== true)
    return {
      target: box(targetRows.find(row => row.hwnd === targetHwnd)) || null,
      cockpitAbove: cockpitAbove({ target: box(targetRows.find(row => row.hwnd === targetHwnd)) || null, cockpit: box(cockpit[0]) || null }),
      modalWindows: targetRows.filter(row => row.hwnd !== targetHwnd).length,
      foreignWindows: foreignRows.length, foreign: box(foreignRows[0]) || null,
      cockpit: box(cockpit[0]) || null, cockpitCandidates: cockpit.length,
      foreground: fg === targetHwnd ? "target" : cockpit.some(row => row.hwnd === fg) ? "cockpit" : foreignRows.some(row => row.hwnd === fg) ? "foreign" : "other",
      otherWindows: others.length, topmostOthers: others.filter(row => row.topmost).length,
      dpi: Number(out?.dpi) || null, screen: Array.isArray(out?.screen) ? out.screen : null,
    }
  }
  async function targetGeometry() {
    const receipt = await readReceipt("target")
    if (!receipt || typeof receipt.hwnd !== "number" || !receipt.clientOrigin || !receipt.client) return null
    T = rect(receipt.rect.x, receipt.rect.y, receipt.rect.width, receipt.rect.height)
    TC = rect(receipt.clientOrigin.x, receipt.clientOrigin.y, receipt.client.width, receipt.client.height)
    targetHwnd = receipt.hwnd
    return receipt
  }
  // ---- browser helpers -------------------------------------------------------
  const readWorker = (expression, ms = 8000) => !worker || worker.closed ? Promise.resolve(null) : worker.evaluate(expression, ms).catch(() => null)
  const readCockpit = (expression, ms = 8000) => !cockpitClient || cockpitClient.closed ? Promise.resolve(null) : cockpitClient.evaluate(expression, ms).catch(() => null)
  /** The product's own pages send its runtime messages: the settings slide-out
   * pairs the extension (ws.setSecret), side-panel buttons open the cockpit
   * (cockpit.open) and the cockpit page closes it (cockpit.close). A service
   * worker does not receive its own message (measured on Chrome for Testing
   * 155.0.8059.84: "Could not establish connection. Receiving end does not
   * exist"), so nothing is sent from inside the worker. The driver opens the
   * product's own popup page as an inactive tab of the parked window, sends
   * from there and closes the tab again: no window is created, none is focused. */
  async function fromPopup(expression, ms = 15000) {
    // The tab goes to the parked window when that is the only normal window
    // (the current window of a worker is the last focused one, which may be
    // the cockpit's own popup window; a tab must never be added there).
    const created = await readWorker(`(async () => {
      const normal = (await chrome.windows.getAll()).filter(w => w.type === "normal" && Number.isSafeInteger(w.id))
      const tab = await chrome.tabs.create({ url: chrome.runtime.getURL("popup.html"), active: false, ...(normal.length === 1 ? { windowId: normal[0].id } : {}) })
      return Number.isSafeInteger(tab.id) ? tab.id : 0 })().catch(() => 0)`, 8000)
    if (!created) return null
    let client = null
    try {
      client = await poll(async () => {
        const found = (await listTargets()).filter(item => item.type === "page" && item.url === origin + "/popup.html")
        if (!found.length) return null
        const socket = await socketFor(found[0].targetId)
        if (!socket) return null
        try {
          const candidate = await CDP.connect(WebSocket, socket, 8000, clients)
          const ready = await candidate.evaluate(`location.pathname === "/popup.html" && typeof chrome === "object" && !!chrome.runtime && chrome.runtime.id === ${JSON.stringify(extensionId)} ? true : false`, 5000)
          if (ready === true) return candidate
          candidate.abort()
        } catch { /* page still loading */ }
        return null
      }, 20000)
      return client ? await client.evaluate(expression, ms) : null
    } finally {
      try { client?.abort() } catch { /* closed */ }
      await readWorker(`chrome.tabs.remove(${created}).then(() => true).catch(() => false)`, 8000)
    }
  }
  let workerPages = null
  /** Whether the extension's service worker is a live target right now. */
  const workerListed = async () => { const list = await listTargets(); return !!workerPages && list.filter(item => item.type === "service_worker" && item.url === origin + "/" + workerPages.worker).length === 1 }
  async function socketFor(id) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${socketPort}/json/list`)).json()
      const found = list.filter(item => item.id === id)
      return found.length === 1 && String(found[0].webSocketDebuggerUrl || "").startsWith(socketBase + "/devtools/") ? found[0].webSocketDebuggerUrl : null
    } catch { return null }
  }
  async function listTargets() { try { return (await browserClient.call("Target.getTargets", {}, 8000)).targetInfos } catch { return [] } }
  async function attachCockpit() {
    const found = (await listTargets()).filter(item => item.type === "page" && typeof item.url === "string" && item.url.endsWith("/tabs/cockpit.html"))
    if (!found.length) { cockpitClient = null; return null }
    if (cockpitClient && !cockpitClient.closed && cockpitClient.currentId === found[0].targetId) return cockpitClient
    try { cockpitClient?.abort() } catch { /* closed */ }
    const socket = await poll(() => socketFor(found[0].targetId), 8000)
    if (!socket) { cockpitClient = null; return null }
    try { cockpitClient = await CDP.connect(WebSocket, socket, 8000, clients) } catch { cockpitClient = null; return null }
    cockpitClient.currentId = found[0].targetId
    await cockpitClient.call("Runtime.enable", {}, 5000).catch(() => {})
    return cockpitClient
  }
  const PAGE_METRICS = `(() => ({ devicePixelRatio: window.devicePixelRatio, screenX: window.screenX, screenY: window.screenY, outerWidth: window.outerWidth, outerHeight: window.outerHeight, innerWidth: window.innerWidth, innerHeight: window.innerHeight, screenWidth: window.screen.width, screenHeight: window.screen.height }))()`
  async function pageMetrics() {
    const value = await readCockpit(PAGE_METRICS)
    if (!value || typeof value.devicePixelRatio !== "number") return null
    page = { devicePixelRatio: value.devicePixelRatio, rect: rect(value.screenX, value.screenY, value.outerWidth, value.outerHeight), inner: rect(0, 0, value.innerWidth, value.innerHeight), screen: rect(0, 0, value.screenWidth, value.screenHeight) }
    return page
  }
  async function physicalCockpit() {
    const out = await winctl("list")
    const row = (out?.result?.rows || []).find(item => item.cockpitTitle === true && item.pid === browser?.pid)
    if (row) cockpitHwnd = Number(row.hwnd)
    P = row ? rect(row.x, row.y, row.w, row.h) : null
    return P
  }
  async function apiWindow() {
    const value = await readWorker(`chrome.windows.get(${cockpitWindowId}).then(w => ({ left: w.left, top: w.top, width: w.width, height: w.height, type: w.type, state: w.state, focused: !!w.focused, alwaysOnTop: !!w.alwaysOnTop })).catch(() => null)`)
    if (!value || typeof value.left !== "number") return null
    apiRect = rect(value.left, value.top, value.width, value.height)
    return { ...value, rect: apiRect }
  }
  /** Move and resize the product's own cockpit window through the product's
   * own browser API until its physical rectangle is the wanted one. */
  async function placeCockpit(wanted) {
    let factor = osScale
    const attempts = []
    for (let i = 0; i < 4; i++) {
      const dip = { left: Math.round(wanted.x / factor), top: Math.round(wanted.y / factor), width: Math.max(200, Math.round(wanted.width / factor)), height: Math.max(150, Math.round(wanted.height / factor)) }
      const moved = await readWorker(`chrome.windows.update(${cockpitWindowId}, ${JSON.stringify({ left: dip.left, top: dip.top, width: dip.width, height: dip.height, state: "normal", focused: false })}).then(w => !!w).catch(() => false)`)
      await sleep(900)
      const current = await pageMetrics()
      const physical = await physicalCockpit()
      attempts.push({ dip, moved: moved === true, page: current ? { ...current.rect } : null, physical: physical ? { ...physical } : null })
      if (!current || !physical) break
      factor = Math.max(0.5, Math.min(4, physical.width / current.rect.width))
      if (near(physical, wanted, 6) && near(current.rect, dip, 2)) break
    }
    // The registration has to follow the window: the registered rect equals
    // the page's rectangle converted to physical pixels with the page's own scale.
    await waitRegistration(state => {
      const row = cockpitRow(state.registry)
      return !!page && !!row && typeof row.scale === "number" && near(toRect(row), toPhysical(page.rect, row.scale), PHYSICAL_TOLERANCE)
    }, 8000)
    await refreshRegistration()
    return attempts
  }
  const cockpitMessage = type => fromPopup(`chrome.runtime.sendMessage({ type: ${JSON.stringify(type)} }).then(r => r && typeof r === "object" ? { ok: r.ok === true, windowId: Number.isSafeInteger(r.windowId) ? r.windowId : 0 } : { ok: false }).catch(() => ({ ok: false }))`, 15000)
  const COCKPIT_STATUS = `chrome.runtime.sendMessage({ type: "cockpit.status" }).then(r => r && typeof r === "object" ? { open: r.open === true, windowId: Number.isSafeInteger(r.windowId) ? r.windowId : 0 } : null).catch(() => null)`
  // Asked of the cockpit page when it exists (a page answering the worker is
  // the product's own flow), otherwise of the popup page.
  const cockpitStatus = async () => (await readCockpit(COCKPIT_STATUS, 10000)) ?? (await fromPopup(COCKPIT_STATUS, 10000))
  /** Bring the product's own cockpit window in front of the target without
   * activating it, and read the z order back (never the call's return value
   * alone). "keepTopmost" leaves it topmost: the forced arrangement in which
   * the product's own activation of the target cannot put the target in front
   * of it. The outcome is a fact of the receipt, also when nothing worked. */
  async function raiseCockpit({ keepTopmost = false } = {}) {
    if (!cockpitHwnd || !targetHwnd) return null
    const out = await winctl("raise", ["-Hwnd", String(cockpitHwnd), "-Above", String(targetHwnd), ...(keepTopmost ? ["-KeepTopmost"] : [])])
    const row = out?.result?.raise || null
    return row ? { method: closed(String(row.method), 24), above: row.above === true, topmost: row.topmost === true, foregroundUnchanged: row.foregroundUnchanged === true, zWindow: row.zWindow ?? null, zReference: row.zReference ?? null, ms: out.ms ?? null } : null
  }
  /** Topmost style of the cockpit window back to the product's own (none). */
  const cockpitTopmost = async on => {
    if (!cockpitHwnd) return null
    const out = await winctl("topmost", ["-Hwnd", String(cockpitHwnd), ...(on ? ["-On"] : [])])
    return out?.result ? out.result.topmost === true : null
  }
  // The cockpit focused through the product's own browser API: how it is in
  // front when the user has just used it.
  const focusCockpit = () => readWorker(`chrome.windows.update(${cockpitWindowId}, { focused: true }).then(() => true).catch(() => false)`)
  // The product's own cockpit window in front of the target and not topmost:
  // how it is after the user's last use of it. Focused through the product's
  // own browser API; when that alone does not put it in front, brought in
  // front without activation and left not topmost. How it was done each time
  // is recorded.
  const focusLedger = []
  async function focused() {
    await focusCockpit()
    await sleep(500)
    const z = await zsnap()
    if (z?.cockpitAbove === true) { focusLedger.push({ by: "focus", above: true }); return }
    const raised = await raiseCockpit()
    await sleep(300)
    const after = await zsnap()
    focusLedger.push({ by: "raise", above: after?.cockpitAbove === true, method: raised?.method ?? null })
  }
  // ---- the driver's hook socket (called from inside a running task) ---------
  async function runHook(name, input) {
    const a = hookArgs.foreign, m = hookArgs.modal
    if (name === "/hook/raise-cockpit") {
      const keepTopmost = input?.keepTopmost === true
      let raised = await raiseCockpit({ keepTopmost })
      // A host may refuse to bring a window in front of the foreground one
      // unless it becomes topmost (bring-up 48917132156: the window stayed
      // behind). Then it is brought in front and left topmost for the rest of
      // this one task; the task's own cleanup takes the style off again. It
      // is recorded that the window was topmost, not in the product's own state.
      let fellBackToTopmost = false
      if (raised && raised.above !== true && !keepTopmost) {
        raised = await raiseCockpit({ keepTopmost: true })
        fellBackToTopmost = raised?.above === true
      }
      // The hook's own reading, kept with the task: what was asked and what the z order said.
      hookArgs.lastRaise = raised
      return { ok: raised?.above === true, method: raised?.method ?? null, topmost: raised?.topmost === true, above: raised?.above === true, fellBackToTopmost }
    }
    if (name === "/hook/foreign-show" || name === "/hook/foreign-show-active") return { ok: !!a && (await fixtureCmd("foreign", `${name.endsWith("-active") ? "show-active" : "show"}:${a.x},${a.y},${a.width},${a.height}`)).ok === true }
    if (name === "/hook/foreign-hide") return { ok: (await fixtureCmd("foreign", "hide")).ok === true }
    if (name === "/hook/modal") return { ok: !!m && (await fixtureCmd("target", `modal:${m.x},${m.y},${m.width},${m.height}`)).ok === true }
    if (name === "/hook/repaint") return { ok: (await fixtureCmd("target", "repaint")).ok === true }
    return { ok: false }
  }
  function startHookServer() {
    server = createServer((request, response) => {
      const send = body => { response.writeHead(200, { "content-type": "application/json" }); response.end(JSON.stringify(body)) }
      const given = Buffer.from(String(request.headers["x-ind1082-token"] || ""))
      const expected = Buffer.from(driverToken)
      if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return send({ ok: false })
      // The task's own request body: its id and the arrangement asked for.
      const chunks = []
      request.on("data", chunk => { if (Buffer.concat(chunks).length + chunk.length <= 4096) chunks.push(chunk) })
      request.on("end", () => {
        let input = null
        try { input = JSON.parse(Buffer.concat(chunks).toString("utf8") || "null") } catch { input = null }
        runHook(new URL(request.url || "/", "http://127.0.0.1").pathname, input && typeof input === "object" ? input : null).then(send, () => send({ ok: false }))
      })
    })
    return new Promise(resolve => server.listen(0, "127.0.0.1", () => resolve(server.address().port)))
  }
  // ---- task runner -----------------------------------------------------------
  const FRAMES = ["passive", "method", "quality", "rows", "cockpit", "foreign", "modal", "other", "maskedRows"]
  const CHANNELS = ["seq", "kind", "selfUiExplained", "fgChanged", "diffRatio", "maxZoneRatio", "maxBlobRatio", "newTopLevel", "uiaWindowOpened", "fgOwnerClass"]
  function compact(result) {
    if (!result || result.error) return { error: code(result?.error) || "IND1082_HARNESS" }
    const counters = result.counters || {}
    return {
      ok: result.ok === true, ms: result.ms, success: result.success === true, errorCode: code(result.errorCode), threw: code(result.threw), psClass: code(result.psClass),
      completedActions: result.completedActions, totalActions: result.totalActions,
      confirms: result.confirms ?? counters.confirms, clicks: result.clicks ?? counters.clicks,
      realClicksOk: result.realClicksOk ?? counters.realClicksOk, realClickRefused: result.realClickRefused ?? counters.realClickRefused,
      realRefusals: Array.isArray(result.realRefusals) ? result.realRefusals.map(code).filter(Boolean) : undefined,
      forceForeground: result.forceForeground ?? counters.forceForeground, events: result.events, yields: result.yields, ocr: result.ocr,
      security: result.security && typeof result.security === "object" ? pick(result.security, ["fromCompanionConfig", "companionUiExeBasenames", "chromeHostListed", "fullAutonomyCruise", "unattendedArmed"]) : undefined,
      hook: result.hook ? { ms: result.hook.ms, error: code(result.hook.error), ok: result.hook.reply?.ok === true, method: closed(String(result.hook.reply?.method ?? ""), 24) || null, topmost: result.hook.reply?.topmost === true, above: result.hook.reply?.above === true, fellBackToTopmost: result.hook.reply?.fellBackToTopmost === true } : undefined,
      frames: Array.isArray(result.frames) ? result.frames.map(frame => pick(frame, FRAMES)) : undefined,
      steps: Array.isArray(result.steps) ? result.steps.map(item => ({
        action: closed(item.action, 24), ok: item.ok === true, method: closed(item.capture_method, 16), quality: closed(item.observation_quality, 16),
        rows: Array.isArray(item.rows) ? item.rows.map(row => ({ x: row.x, y: row.y, width: row.width, height: row.height, cockpit: row.isCockpit === true, foreign: row.isForeign === true, target: row.isTarget === true, targetProcess: typeof row.className === "string" && /^CmsparkIndependent1082Target/.test(row.className) })) : undefined,
        untrustedChars: item.untrustedChars, markerHits: item.markerHits, needleHits: item.needleHits, foreignNeedleHits: item.foreignNeedleHits,
      })) : undefined,
      suspicions: Array.isArray(result.suspicions) ? result.suspicions.map(row => pick(row, CHANNELS)) : undefined,
      guardBasis: result.guardBasis ? { window: result.guardBasis.window, clientInImage: result.guardBasis.clientInImage, guardPointMinusLanding: result.guardBasis.guardPointMinusLanding } : undefined,
      diffs: Array.isArray(result.diffs) ? result.diffs.map(row => pick(row, ["pair", "ratio", "zone", "blob"])) : undefined,
      trustedBefore: result.trustedBefore,
    }
  }
  const labelsOf = (point, registered, physical) => ({ registered: inside(registered, point), physical: inside(physical, point), targetClient: inside(TC, point) })
  async function runTask(spec) {
    const row = { id: spec.id, forced: spec.forced === true, injector: spec.injectorMode === "real" ? "real" : "recorder", predicted: closed(spec.predicted, 96), skipped: null }
    facts.tasks.push(row)
    const registered = R || Rlast
    const geometry = spec.kind === "describe" ? null : executorHit(T, TC, P, registered, spec.kind)
    if (spec.kind !== "describe" && !geometry) { row.skipped = "no-such-point"; writeReceipt(); return row }
    const zBefore = await zsnap()
    const startedAt = Date.now()
    const result = await harness("/task", {
      id: spec.id, hwnd: targetHwnd, forced: spec.forced === true, cockpitHwnd, foreignHwnd: fixtures.foreign?.hwnd || 0,
      markers: MARKERS, needles: cockpitNeedles, hit: geometry ? geometry.client : { x: 40, y: 40 },
      hook: spec.hook ? { path: spec.hook, keepTopmost: spec.keepTopmost === true } : undefined,
      actions: spec.kind === "describe" ? DESCRIBE : CLICK, injectorMode: spec.injectorMode === "real" ? "real" : "recorder",
    })
    row.ms = Date.now() - startedAt
    row.geometry = geometry ? { client: geometry.client, landing: geometry.landing, guard: geometry.guard, margin: geometry.score, landingIn: labelsOf(geometry.landing, registered, P), guardIn: labelsOf(geometry.guard, registered, P) } : null
    row.registeredAtStart = registered ? { ...registered } : null
    row.physicalAtStart = P ? { ...P } : null
    row.zBefore = zBefore ? { cockpit: zBefore.cockpit, target: zBefore.target, foreground: zBefore.foreground } : null
    // What the arrangement of this task asked for (numeric rects only).
    row.asked = { foreign: hookArgs.foreign ? { ...hookArgs.foreign } : null, modal: hookArgs.modal ? { ...hookArgs.modal } : null }
    row.result = compact(result)
    const zAfter = await zsnap()
    row.zAfter = zAfter ? { cockpit: zAfter.cockpit, target: zAfter.target, foreground: zAfter.foreground, foreign: zAfter.foreign, foreignWindows: zAfter.foreignWindows, modalWindows: zAfter.modalWindows } : null
    step(`task:${spec.id}`, { ms: row.ms, success: row.result.success, errorCode: row.result.errorCode, error: row.result.error, confirms: row.result.confirms, clicks: row.result.clicks, delivered: row.result.realClicksOk, refused: row.result.realClickRefused, skipped: row.skipped })
    writeReceipt()
    return row
  }
  async function cleanupWindows() {
    await fixtureCmd("foreign", "hide")
    await fixtureCmd("target", "modal-off")
  }
  /** Bring the windows to the baseline: nothing foreign visible, the target
   * foreground and on top, registration current. */
  async function arrange() {
    await cleanupWindows()
    await fixtureCmd("target", `move:${T0.x},${T0.y},${T0.width},${T0.height}`)
    await fixtureCmd("target", "activate")
    await sleep(350)
    if (!(await targetGeometry())) throw coded("TARGET_UNAVAILABLE")
    await refreshRegistration()
    await physicalCockpit()
  }
  // ---- stages ----------------------------------------------------------------
  async function stage(name, fn, critical) {
    if (Date.now() > deadline) fail("TIMEOUT")
    facts.stage = name
    step(name)
    try { await fn() } catch (error) {
      const value = errorName(error)
      facts.stageFailures.push({ stage: name, code: value })
      if (!facts.codes.includes(value)) facts.codes.push(value)
      // Bring-up mode goes on, so that one run shows every stage.
      if (critical && !BRINGUP) throw error
    }
    writeReceipt()
  }
  /** Download, verify and extract the pinned Chrome for Testing. Nothing from
   * the archive runs before its size, digest and entry list are verified. */
  async function installTestChrome(dir) {
    const supply = { kind: "chrome-for-testing", version: CFT.version, bytes: null, sha256Match: null, listed: null, extracted: null }
    facts.browserSupply = supply
    const zip = path.join(dir, "chrome-win64.zip"), dest = path.join(dir, "cft")
    fs.mkdirSync(dest)
    const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 240000), hash = crypto.createHash("sha256")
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
    const tar = path.join(WINDOWS, "System32", "tar.exe")
    const listed = spawnSync(tar, ["-tf", zip], { encoding: "utf8", maxBuffer: 4 * 1024 * 1024, windowsHide: true })
    const names = listed.status === 0 && typeof listed.stdout === "string" ? listed.stdout.split(/\r?\n/).filter(Boolean) : null
    const safe = name => { const parts = String(name).replaceAll("\\", "/").split("/"); return parts[0] === "chrome-win64" && parts.length > 1 && parts.every(part => part && part !== "." && part !== "..") }
    supply.listed = !!names && names.length >= 1 && names.length <= 400 && names.every(safe) && names.some(name => name.replaceAll("\\", "/") === "chrome-win64/chrome.exe")
    if (!supply.listed) fail("CFT_UNAVAILABLE")
    if (spawnSync(tar, ["-xf", zip, "-C", dest], { stdio: "ignore", windowsHide: true }).status !== 0) fail("CFT_UNAVAILABLE")
    const exe = path.join(dest, "chrome-win64", "chrome.exe")
    supply.extracted = fs.existsSync(exe) && fs.statSync(exe).isFile()
    if (!supply.extracted) fail("CFT_UNAVAILABLE")
    try { fs.unlinkSync(zip) } catch { /* owned temp */ }
    return exe
  }
  /** Path-free lines of the companion's own output that name an error; read
   * only when the companion did not become healthy. */
  function daemonFailureLines() {
    const out = []
    for (const raw of String(daemonLog).slice(-8000).split(/\r?\n/).reverse()) {
      if (!/error|exception|throw|EADDRINUSE|ENOENT|EACCES|EPERM|MODULE_NOT_FOUND|Cannot find|not found|failed|refused|IND1082_/i.test(raw)) continue
      const clean = raw.replace(/[A-Za-z]:\\[^\s"']+|\\\\[^\s"']+/g, "[path]").replace(/\s+/g, " ").trim()
      if (clean) out.push(scrub(clean.slice(0, 200)))
      if (out.length >= 8) break
    }
    return out.reverse()
  }
  async function startCompanion() {
    try { if (harnessInfoFile) fs.rmSync(harnessInfoFile, { force: true }) } catch { /* absent */ }
    harnessInfo = null
    // Node's ESM loader takes a file URL here, not a bare Windows path.
    const args = ["--import", pathToFileURL(script("harness-preload.mjs")).href, path.join(ROOT, "companion/dist/index.js"), "daemon", "start"]
    daemon = track(spawn(process.execPath, args, { cwd: path.join(ROOT, "companion"), env: companionEnv, stdio: ["ignore", "pipe", "pipe"], windowsHide: true }))
    daemonLog = ""
    daemon.stdout?.on("data", chunk => { daemonLog += chunk })
    daemon.stderr?.on("data", chunk => { daemonLog += chunk })
    const healthy = await poll(async () => daemon.exitCode !== null || daemon.spawnFailed ? "exited" : (await portBusy()) ? "healthy" : null, 45000)
    if (healthy !== "healthy") { facts.companion.spawnFailed = daemon.spawnFailed === true; facts.companion.exitCode = daemon.exitCode; facts.companion.failureLines = daemonFailureLines(); return false }
    const info = await poll(() => { try { return JSON.parse(fs.readFileSync(harnessInfoFile, "utf8")) } catch { return null } }, 15000)
    if (!info || info.pid !== daemon.pid || !Number.isSafeInteger(info.port)) { facts.companion.harnessInfo = false; facts.companion.failureLines = daemonFailureLines(); return false }
    harnessInfo = info
    return true
  }
  async function stopCompanion() {
    if (!daemon || daemon.spawnFailed || daemon.exitCode !== null) return
    const child = daemon
    const exited = new Promise(resolve => child.once("exit", resolve))
    try { child.kill() } catch { /* gone */ }
    await Promise.race([exited, sleep(15000)])
  }
  async function findWorker(pages, wake = true) {
    const pattern = new RegExp("^chrome-extension://[a-p]{32}/" + pages.worker.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "$")
    let woke = false
    const found = await poll(async () => {
      const list = (await listTargets()).filter(item => item.type === "service_worker" && pattern.test(item.url || ""))
      if (list.length > 1) fail("EXTENSION_NOT_LOADED")
      if (list[0]) return list[0]
      if (!woke && wake) {
        try {
          const prefs = JSON.parse(fs.readFileSync(path.join(profile, "Default", "Secure Preferences"), "utf8"))
          const settings = prefs.extensions?.settings || {}
          const norm = value => String(value || "").replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase()
          const id = Object.keys(settings).find(key => norm(settings[key]?.path) === norm(ext))
          if (id) { woke = true; await browserClient.call("Target.createTarget", { url: `chrome-extension://${id}/${pages.page}` }, 8000).catch(() => {}) }
        } catch { /* not flushed yet */ }
      }
      return null
    }, 40000)
    if (!found) return null
    const socket = await poll(() => socketFor(found.targetId), 8000)
    if (!socket) return null
    try { worker?.abort() } catch { /* closed */ }
    try { worker = await CDP.connect(WebSocket, socket, 8000, clients) } catch { worker = null; return null }
    workerInfo = found
    return worker
  }
  async function connectWorker({ wake = true } = {}) {
    const manifest = JSON.parse(fs.readFileSync(path.join(ext, "manifest.json"), "utf8"))
    workerPages = manifestPaths(manifest)
    const connected = await findWorker(workerPages, wake)
    if (connected) {
      extensionId = workerInfo.url.split("/")[2]
      origin = "chrome-extension://" + extensionId
    }
    return connected
  }
  /** Stop the extension's service worker the way Chrome's own DevTools "Stop"
   * does, selected by its script url. Two things were measured on Chrome for
   * Testing 155.0.8059.84: Target.closeTarget does not stop a worker (the
   * worker and its socket stayed), and the ServiceWorker domain answers only
   * on a page's own DevTools connection, so the parked page's is used. The
   * connection is closed again before anything else happens. */
  async function stopWorker() {
    const out = { pageConnection: false, versionKnown: false, stopped: false }
    let client = null
    try {
      const parked = (await listTargets()).find(item => item.type === "page" && item.url === "about:blank")
      const socket = parked ? await socketFor(parked.targetId) : null
      if (socket) client = await CDP.connect(WebSocket, socket, 8000, clients)
    } catch { client = null }
    if (!client) return out
    out.pageConnection = true
    try {
      let versionId = ""
      client.on("ServiceWorker.workerVersionUpdated", params => { for (const version of params?.versions || []) if (version.scriptURL === origin + "/" + workerPages.worker && typeof version.versionId === "string") versionId = version.versionId })
      await client.call("ServiceWorker.enable", {}, 8000)
      const end = Date.now() + 5000
      while (!versionId && Date.now() < end) await sleep(100)
      out.versionKnown = !!versionId
      if (versionId) out.stopped = await client.call("ServiceWorker.stopWorker", { versionId }, 8000).then(() => true, () => false)
      await client.call("ServiceWorker.disable", {}, 8000).catch(() => {})
    } catch { /* reported through out */ } finally { client.abort() }
    try { worker?.abort() } catch { /* closed */ }
    worker = null
    return out
  }
  async function openCockpit() {
    await harness("/mark", {})
    const startedAt = Date.now()
    // Sent by the popup page, as the side panel's buttons do; the reply carries the window id.
    const answer = await cockpitMessage("cockpit.open")
    cockpitWindowId = answer?.windowId || 0
    if (!answer || answer.ok !== true || !cockpitWindowId) return { opened: false, ms: Date.now() - startedAt }
    await poll(() => attachCockpit(), 15000)
    return { opened: true, ms: Date.now() - startedAt }
  }
  /** A rectangle given in CSS px, converted to physical pixels with the scale it was measured in. */
  const toPhysical = (r, scale) => rect(r.x * scale, r.y * scale, r.width * scale, r.height * scale)
  const r2 = value => Math.round(value * 100) / 100
  // The page reports CSS px and the window API reports DIP; both become
  // physical pixels with rounding, so 3 px is the equality tolerance.
  const PHYSICAL_TOLERANCE = 3
  /** Everything the product itself reports about the cockpit window and its
   * registration, once the page has registered (or 36 s have passed). */
  async function measureCockpit(label) {
    await poll(() => pageMetrics(), 10000)
    const windowApi = await apiWindow()
    await physicalCockpit()
    const registered = await waitRegistration(state => !!cockpitRow(state.registry), 36000)
    const row = cockpitRow(registered.state?.registry) || null
    R = toRect(row)
    if (R) Rlast = R
    const snapshot = await zsnap()
    const dpr = page && typeof page.devicePixelRatio === "number" ? page.devicePixelRatio : null
    const scaledPage = page && dpr !== null ? toPhysical(page.rect, dpr) : null
    const scaledApi = windowApi && dpr !== null ? toPhysical(windowApi.rect, dpr) : null
    const out = {
      label,
      registrationLatencyMs: registered.ok ? registered.ms : null, registered: registered.ok,
      window: windowApi ? { type: closed(windowApi.type, 16), state: closed(windowApi.state, 16), focused: windowApi.focused, alwaysOnTop: windowApi.alwaysOnTop, apiRect: windowApi.rect, apiRectPhysical: scaledApi } : null,
      page: page ? { devicePixelRatio: page.devicePixelRatio, rect: page.rect, rectPhysical: scaledPage, screen: page.screen } : null,
      physical: P ? { ...P } : null, registeredRect: R ? { ...R } : null, scaleTag: row && typeof row.scale === "number" ? row.scale : null,
      topmost: snapshot?.cockpit?.topmost ?? null, z: snapshot?.cockpit?.z ?? null,
    }
    if (R && P) {
      out.registeredOverPhysical = { x: r2(R.x / P.x), y: r2(R.y / P.y), width: r2(R.width / P.width), height: r2(R.height / P.height) }
      out.coversPhysical = covers(R, P)
      // >= 0 when the registered rect reaches past that edge of the window.
      out.edgeGaps = { left: r2(P.x - R.x), top: r2(P.y - R.y), right: r2(R.x + R.width - (P.x + P.width)), bottom: r2(R.y + R.height - (P.y + P.height)) }
      out.maxEdgeGap = Math.max(...Object.values(out.edgeGaps))
      out.coversPhysicalWithin3 = Object.values(out.edgeGaps).every(gap => gap >= -PHYSICAL_TOLERANCE)
      out.physicalCoveredFraction = r2((area(inter(R, P)) / area(P)) * 1000) / 1000
    }
    // Compared with the page's own and the browser API's rectangle, each in
    // CSS px as reported and converted to physical pixels with the page's
    // own devicePixelRatio.
    if (R && scaledPage) {
      out.registeredEqualsPageCss = near(R, page.rect, 1)
      out.registeredEqualsPagePhysical = near(R, scaledPage, PHYSICAL_TOLERANCE)
      out.registeredMinusPagePhysical = { x: r2(R.x - scaledPage.x), y: r2(R.y - scaledPage.y), width: r2(R.width - scaledPage.width), height: r2(R.height - scaledPage.height) }
    }
    if (R && scaledApi) {
      out.registeredEqualsWindowApiCss = near(R, windowApi.rect, 1)
      out.registeredEqualsWindowApiPhysical = near(R, scaledApi, PHYSICAL_TOLERANCE)
    }
    if (R && T) out.targetCoveredFraction = r2((area(inter(R, T)) / area(T)) * 1000) / 1000
    return out
  }
  /** A second authenticated connection of the same extension origin that
   * closes again: what another peer's disconnect does to the registration.
   * The handshake is the extension worker's own (proof and protocol version;
   * the surface is resolved from the origin, as for the worker). Every answer
   * the companion sends is recorded by its type. */
  async function peerCycle() {
    const outcome = { challenged: false, accepted: false, closed: false, answers: [] }
    await new Promise(resolve => {
      const socket = new WebSocket(`ws://127.0.0.1:${PORT}`, { origin })
      const finish = () => { try { socket.terminate() } catch { /* gone */ } resolve() }
      const timer = setTimeout(finish, 15000)
      socket.on("error", () => { clearTimeout(timer); finish() })
      socket.on("message", data => {
        let message = null
        try { message = JSON.parse(String(data)) } catch { return }
        if (typeof message?.type === "string" && outcome.answers.length < 12) outcome.answers.push(closed(String(message.type), 32) || "other")
        if (message?.type === "auth.challenge") {
          outcome.challenged = true
          const proof = crypto.createHmac("sha256", secret).update(String(message.nonce)).digest("hex")
          socket.send(JSON.stringify({ type: "auth.handshake", proof, protocol_version: 1 }))
        } else if (message?.type === "auth.ok") {
          outcome.accepted = true
          setTimeout(() => { try { socket.close(); outcome.closed = true } catch { /* gone */ } }, 600)
        }
      })
      socket.on("close", () => { clearTimeout(timer); resolve() })
    })
    return outcome
  }
  /** Connection events inside one stage window, compact (harness clock, event name, close code, handshake surface). */
  const eventRows = rows => (Array.isArray(rows) ? rows : []).map(row => ({ at: row.at, ev: closed(String(row.ev ?? ""), 24), code: Number.isSafeInteger(row.code) ? row.code : null, surface: row.surface ? closed(String(row.surface), 16) : null }))
  async function guardProbe(points) {
    const response = await harness("/guard", { points })
    return Array.isArray(response?.results) ? response.results : []
  }
  async function leftovers() {
    const state = await harness("/state?prune=0")
    const files = { sealed: 0, plaintextImages: 0, byName: { raw: 0, diffregion: 0, selfui: 0, otherImage: 0 } }
    const classify = name => /^cap-\d+-[0-9a-f]{12}\.png$/.test(name) ? "raw" : /^diffregion-[ab]-\d+-[0-9a-f]{12}\.png$/.test(name) ? "diffregion" : name.includes(".selfui-") ? "selfui" : /\.png$/i.test(name) ? "otherImage" : null
    const walk = dir => {
      let names = []
      try { names = fs.readdirSync(dir, { withFileTypes: true }) } catch { return }
      for (const entry of names) {
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) { if (entry.name !== "profile") walk(full); continue }
        if (/\.sealed$/i.test(entry.name)) { files.sealed += 1; continue }
        const kind = classify(entry.name)
        if (kind) { files.plaintextImages += 1; files.byName[kind] += 1 }
      }
    }
    walk(owned)
    // The product's own capture temp directory (the session temp, not owned
    // by this driver; a fresh runner session for this job).
    try {
      for (const name of fs.readdirSync(captureTemp)) { const kind = classify(name); if (kind) { files.byName[kind] += 1; files.plaintextImages += 1 } }
    } catch { files.captureTempAbsent = true }
    try { files.captureTempEntries = fs.readdirSync(captureTemp).length } catch { files.captureTempEntries = null }
    return {
      harness: state && !state.error ? { nodeWrites: state.nodeWrites, tempEvents: state.tempEvents, tempWatchErrors: state.tempWatchErrors, captureTemp: state.census?.captureTemp, evidenceFiles: state.census?.evidenceFiles } : { error: code(state?.error) },
      walk: files,
    }
  }
  /** Expectations against the predictions written before the run.
   * An expectation is "holds" or "does-not-hold" only on evidence this run
   * produced. Without it, it is "not-applicable" when every task it depends on
   * was skipped because the measured layout has no such scenario, and
   * "not-executed" in every other case. */
  function assess() {
    const task = id => facts.tasks.find(row => row.id === id) || null
    // A task is done only when the product's executor returned a result for it.
    const done = id => { const row = task(id); return row && !row.skipped && row.result && !row.result.error ? row : null }
    const result = id => done(id)?.result || null
    const success = id => result(id)?.success === true
    const skipped = id => task(id)?.skipped || null
    const notApplicable = id => typeof skipped(id) === "string" && skipped(id).startsWith("na:")
    const paused = id => { const r = result(id); return !!r && (r.errorCode === "DIALOG_PAUSED_DENIED" || (r.confirms || 0) > 0) }
    const framesOf = (id, flag) => (result(id)?.frames || []).filter(frame => (frame[flag] || 0) > 0).length
    const textOf = id => result(id)?.steps?.[0] || null
    const noText = item => !!item && item.untrustedChars < 170 && (item.markerHits || 0) === 0 && (item.needleHits || 0) === 0 && (item.foreignNeedleHits || 0) === 0
    // Row keys are those of compact(): cockpit / foreign / target as booleans.
    const count = (id, flag) => (textOf(id)?.rows || []).filter(row => row[flag]).length
    // z is the index from the top of the z order: a smaller one is nearer the top.
    const order = (z, first, second) => z?.[first] && z?.[second] ? z[first].z < z[second].z : null
    const aboveBefore = id => order(task(id)?.zBefore, "cockpit", "target")
    const aboveAfter = id => order(task(id)?.zAfter, "cockpit", "target")
    const frameRows = id => (result(id)?.frames || []).map(frame => ({ method: frame.method, quality: frame.quality, cockpit: frame.cockpit, foreign: frame.foreign, maskedRows: frame.maskedRows ?? null }))
    // A failed stage of the product chain (up to and including the cockpit's
    // first open) leaves half-filled facts behind it. Nothing measured after
    // that point is evidence in either direction, whatever the half-filled
    // values happen to evaluate to. A failed stage of the chain itself is
    // still reported by the expectations that read it (OPEN: registration).
    const CHAIN = ["DISPLAY", "COMPANION", "BROWSER", "EXTENSION", "PAIRING", "TARGET_START", "OPEN"]
    const chainBroken = CHAIN.some(name => (facts.stageFailures || []).some(row => row.stage === name))
    const AFTER_CHAIN = new Set(["executor-ran-with-the-products-security-section", "click-guard-denies-points-on-the-cockpit", "click-guard-allows-points-off-the-cockpit", "describe-default-never-shows-the-cockpit",
      "fallback-frame-with-the-cockpit-over-the-target-returns-no-screen-text", "fallback-frame-with-a-foreign-window-returns-no-screen-text", "clean-fallback-frame-returns-no-screen-text",
      "click-path-frames-never-contain-the-cockpit", "own-ui-in-the-frame-after-a-default-path-click-does-not-pause", "own-ui-in-fallback-click-path-is-explained", "foreign-window-outside-registration-still-pauses", "foreign-window-taking-focus-still-pauses", "task-own-popup-still-pauses",
      "foreign-window-inside-registration-must-pause", "foreign-window-over-the-cockpit-rect-must-pause", "target-repaint-alone-does-not-pause", "normal-path-click-off-the-cockpit-is-delivered", "click-under-the-cockpit-is-refused",
      "click-on-clear-target-inside-registered-must-pass", "click-landing-on-cockpit-must-be-refused", "registration-heartbeats", "closing-the-cockpit-clears-the-registration",
      "reopening-registers-again", "unrelated-peer-close-must-keep-the-registration", "unrelated-peer-close-gap-keeps-the-click-protection", "unrelated-peer-close-gap-recovers-by-itself",
      "frozen-page-registration-expires", "expired-registration-must-not-open-clicks", "expired-registration-recovers-once-the-page-is-active",
      "service-worker-restart-must-keep-the-registration", "service-worker-restart-gap-keeps-the-click-protection", "service-worker-restart-gap-recovers-by-itself",
      "companion-reconnect-re-registers", "cockpit-window-is-not-a-capture-target", "no-plaintext-frame-is-left-or-added"])
    // `holds` may be "na": the scenario was measured and does not exist in this run.
    // It may be "premise": the task ran, but the state it had to start from was not
    // reached (the window it needed in front was not in front). That is no
    // evidence against the expectation: it is reported as not executed, with
    // the premise that was not met, never as not holding.
    const add = (id, should, observed, holds, deps = [], premise = null) => {
      let status
      if (chainBroken && AFTER_CHAIN.has(id)) status = "not-executed"
      else if (holds === true) status = "holds"
      else if (holds === false) status = "does-not-hold"
      else if (holds === "na") status = "not-applicable"
      else if (holds === "premise") status = "not-executed"
      else status = deps.filter(dep => !done(dep)).length > 0 && deps.filter(dep => !done(dep)).every(notApplicable) ? "not-applicable" : "not-executed"
      const row = { id, should, status }
      if (chainBroken && AFTER_CHAIN.has(id)) row.chainBroken = true
      if (status === "not-executed" && holds === "premise" && premise) row.premiseNotMet = premise
      facts.expectations.push({ ...row, observed, holds: status === "holds" ? true : status === "does-not-hold" ? false : null })
    }
    const first = facts.cockpit?.first || {}
    const open = facts.lifecycle.open || null
    const life = facts.lifecycle
    add("default-non-topmost-cockpit", "the product's cockpit is a non-topmost popup", first.window ? { type: first.window.type, alwaysOnTop: first.window.alwaysOnTop, topmostFlag: first.topmost } : null, first.window ? first.window.alwaysOnTop === false && first.topmost === false : null)
    add("registration-comes-from-the-page-in-physical-pixels", "the registered rect equals the cockpit page's own screen position and outer size (CSS px) converted with the page's devicePixelRatio, and equals the last frame the page sent converted with the scale stated in that frame",
      first.registeredRect || first.window ? { registered: first.registered === true, registeredEqualsPageCss: first.registeredEqualsPageCss, registeredEqualsPagePhysical: first.registeredEqualsPagePhysical, registeredMinusPagePhysical: first.registeredMinusPagePhysical, registeredEqualsWindowApiCss: first.registeredEqualsWindowApiCss, registeredEqualsWindowApiPhysical: first.registeredEqualsWindowApiPhysical, registeredEqualsLastFramePhysical: open?.registeredEqualsLastFramePhysical ?? null, frameScales: open?.frameScales ?? null, frameScaleEqualsPage: open?.frameScaleEqualsPage ?? null, rectFramesMatchPageCss: open?.rectFramesMatchPageCss ?? null, registrationFramesSinceOpen: open?.registrationFrames ?? null, distinctFrameRects: open?.distinctFrameRects ?? null, scaleTag: first.scaleTag } : null,
      // A cockpit window that was measured but never registered is a measured failure, not a missing measurement.
      first.window && !first.registeredRect ? false
        : typeof open?.registeredEqualsLastFramePhysical === "boolean" && typeof open?.frameScaleEqualsPage === "boolean"
        ? first.registeredEqualsPagePhysical === true && open.registeredEqualsLastFramePhysical === true && open.frameScaleEqualsPage === true : null)
    const readBack = facts.display.readBack || {}
    const osPercent = typeof readBack.osScale === "number" ? readBack.osScale * 100 : null, dpr = first.page?.devicePixelRatio, tag = first.scaleTag
    add("os-and-page-scale-agree", "the OS effective scale (monitor, as a per-monitor-v2 process reads it), the page's devicePixelRatio and the registration's scale tag all equal the requested scale",
      { requested: SCALE, osPercent, monitorDpi: readBack.dpi ?? null, pageDevicePixelRatio: dpr, registrationScaleTag: tag },
      [osPercent, dpr, tag].every(value => typeof value === "number") ? Math.abs(osPercent - SCALE) < 0.6 && Math.abs(dpr * 100 - SCALE) < 1 && Math.abs(tag * 100 - SCALE) < 1 : first.registeredRect && tag === null ? false : null)
    const endReadBack = facts.display.readBackEnd || {}
    // Two readings that a process started on this display gets (the monitor's
    // DPI and the screen device context), and one reading of a window that
    // belonged to the shell before the scale was set. The scale here is set
    // through the display configuration interface, not the Settings app,
    // which does not tell the shell's own windows again (48926282587: the
    // desktop window still read 96 at 120 and 144). One fact about the
    // environment, reported apart from the product.
    const wantedDpi = Math.round(SCALE * 0.96)
    const forNewProcesses = [readBack.dpi, readBack.deviceCapsDpi]
    add("os-scale-readings-agree", "two OS readings of the scale that a process started on this display gets agree and equal the wanted DPI: the monitor and the screen device context (an environment fact, not a product fact)",
      { wantedDpi, monitorDpi: readBack.dpi ?? null, deviceCapsDpi: readBack.deviceCapsDpi ?? null, readingsAgree: forNewProcesses.every(value => Number(value) === wantedDpi) },
      forNewProcesses.every(value => value === undefined || value === null) ? null : forNewProcesses.every(value => Number(value) === wantedDpi))
    add("shell-desktop-window-dpi-follows", "the DPI read for the desktop window of the shell that was already running equals the monitor DPI (an environment fact, not a product fact; on a host where the scale was set through the display configuration interface it does not)",
      { monitorDpi: readBack.dpi ?? null, desktopWindowDpi: readBack.desktopWindowDpi ?? null },
      readBack.desktopWindowDpi === undefined || readBack.desktopWindowDpi === null ? null : Number(readBack.desktopWindowDpi) === Number(readBack.dpi))
    add("os-scale-stayed-for-the-run", "the OS effective scale read again at the end of the run still equals the requested scale (an environment fact, not a product fact)",
      { requested: SCALE, endMonitorDpi: endReadBack.dpi ?? null, endDesktopWindowDpi: endReadBack.desktopWindowDpi ?? null, endDeviceCapsDpi: endReadBack.deviceCapsDpi ?? null, endScreen: endReadBack.screen ?? null, matchesRequest: endReadBack.matchesRequest ?? null },
      typeof endReadBack.matchesRequest === "boolean" ? endReadBack.matchesRequest : null)
    add("registration-covers-the-cockpit", "the registered rect covers the cockpit's physical rectangle on screen within 3 px on every edge", first.registeredRect || first.window ? { coversPhysicalExactly: first.coversPhysical, coversPhysicalWithin3: first.coversPhysicalWithin3, edgeGaps: first.edgeGaps, maxEdgeGap: first.maxEdgeGap, coveredFraction: first.physicalCoveredFraction, registeredOverPhysical: first.registeredOverPhysical, physical: first.physical, registered: first.registered === true, registeredRect: first.registeredRect, pageRectPhysical: first.page?.rectPhysical ?? null, windowApiPhysical: first.window?.apiRectPhysical ?? null } : null, first.window && !first.registeredRect ? false : first.coversPhysicalWithin3 ?? null)
    // A property of this harness that the own-UI expectations rest on: the
    // executor ran each task with the running Companion's own security
    // section, in which the executable that hosts the product's UI is listed,
    // and with the two switches that let a confirmation pass by itself off.
    const ranTasks = (facts.tasks || []).filter(task => task?.result?.ok === true)
    const withoutSection = ranTasks.filter(task => {
      const section = task.result.security
      return section?.fromCompanionConfig !== true || section.chromeHostListed !== true || section.fullAutonomyCruise !== false || section.unattendedArmed !== false
    })
    add("executor-ran-with-the-products-security-section", "every task that ran did so with the running Companion's own security section (the executable that hosts the product's UI is in it) and with the two switches that let a confirmation pass by itself off (a property of this driver's harness, not of the product)",
      { tasksThatRan: ranTasks.length, tasksWithoutIt: withoutSection.map(task => task.id), companionUiExeBasenames: ranTasks[0]?.result?.security?.companionUiExeBasenames ?? null },
      ranTasks.length ? withoutSection.length === 0 : null)
    const guardRows = facts.guard.filter(row => row.verdict)
    add("click-guard-denies-points-on-the-cockpit", "no screen point on the physical cockpit is allowed through the click guard", { pointsOnCockpit: guardRows.filter(row => row.physical).length, falseAllows: guardRows.filter(row => row.physical && !row.denied).length, rows: guardRows.map(row => ({ label: row.label, denied: row.denied, verdict: row.verdict })) }, guardRows.some(row => row.physical) ? guardRows.filter(row => row.physical && !row.denied).length === 0 : null)
    add("click-guard-allows-points-off-the-cockpit", "no screen point off the physical cockpit is denied by the click guard", { pointsOffCockpit: guardRows.filter(row => !row.physical).length, falseDenies: guardRows.filter(row => !row.physical && row.denied).length }, guardRows.some(row => !row.physical) ? guardRows.filter(row => !row.physical && row.denied).length === 0 : null)
    const NOT_IN_FRONT = "the cockpit was not in front of the target when the task started"
    const d1 = textOf("d-pw-cockpit-over")
    add("describe-default-never-shows-the-cockpit", "with the cockpit kept in front of the target (topmost for this one task), the default describe succeeds, reads the target's own text and returns no text of the cockpit",
      d1 ? { success: success("d-pw-cockpit-over"), method: d1.method, quality: d1.quality, targetTextRead: (d1.markerHits || 0) >= 1, cockpitText: d1.needleHits, foreignText: d1.foreignNeedleHits, cockpitAboveTargetBefore: aboveBefore("d-pw-cockpit-over"), cockpitAboveTargetAfter: aboveAfter("d-pw-cockpit-over"), framesWithCockpit: framesOf("d-pw-cockpit-over", "cockpit"), frames: frameRows("d-pw-cockpit-over") } : null,
      d1 ? (aboveBefore("d-pw-cockpit-over") === true ? success("d-pw-cockpit-over") && d1.method === "printwindow" && (d1.markerHits || 0) >= 1 && (d1.needleHits || 0) === 0 && (d1.foreignNeedleHits || 0) === 0 : "premise") : null,
      ["d-pw-cockpit-over"], NOT_IN_FRONT)
    const screenFrame = (id, rowFlag) => {
      const item = textOf(id)
      return item ? { success: success(id), quality: item.quality, rows: (item.rows || []).length, ownRows: count(id, rowFlag), chars: item.untrustedChars, targetText: item.markerHits, cockpitText: item.needleHits, foreignText: item.foreignNeedleHits,
        cockpitAboveTargetBefore: aboveBefore(id), cockpitAboveTargetAfter: aboveAfter(id), frames: frameRows(id) } : null
    }
    const NOT_IN_THE_FRAME = "the captured frame did not contain the window it had to contain"
    add("fallback-frame-with-the-cockpit-over-the-target-returns-no-screen-text", "a screen-captured frame that contains the cockpit returns no text (the frame's label, and whether the cockpit's row was counted as self-UI, are recorded)",
      screenFrame("d-fb-cockpit-over", "cockpit"), textOf("d-fb-cockpit-over") ? (count("d-fb-cockpit-over", "cockpit") >= 1 ? noText(textOf("d-fb-cockpit-over")) : "premise") : null, ["d-fb-cockpit-over"], NOT_IN_THE_FRAME)
    add("fallback-frame-with-a-foreign-window-returns-no-screen-text", "a screen-captured frame that contains a foreign window is labelled occluded and returns no text",
      screenFrame("d-fb-foreign-inside", "foreign"), textOf("d-fb-foreign-inside") ? (count("d-fb-foreign-inside", "foreign") >= 1 ? noText(textOf("d-fb-foreign-inside")) : "premise") : null, ["d-fb-foreign-inside"], NOT_IN_THE_FRAME)
    add("clean-fallback-frame-returns-no-screen-text", "a clean screen-captured frame is labelled partial and returns no text", screenFrame("d-fb-clean", "cockpit"), textOf("d-fb-clean") ? noText(textOf("d-fb-clean")) : null, ["d-fb-clean"])
    // The product's default path: its non-topmost cockpit is in front of the
    // target when each of these tasks starts, and nothing puts it back during
    // the task. The product activates the target itself before it captures and
    // clicks, so its own window is behind the target in every frame.
    const raisedDefault = ["r-pw-cockpit-focused", "r-fb-clear"]
    add("click-path-frames-never-contain-the-cockpit", "on the product's default path, with its non-topmost cockpit in front of the target when the task starts, the product raises the target itself: no frame of the click path reports the cockpit as an occluder, on the default capture path and on the forced screen-capture path",
      raisedDefault.every(task) ? raisedDefault.map(id => ({ id, forced: task(id)?.forced === true, cockpitAboveTargetBefore: aboveBefore(id), framesWithCockpit: framesOf(id, "cockpit"), frames: frameRows(id), success: success(id), errorCode: result(id)?.errorCode, confirms: result(id)?.confirms, cockpitAboveTargetAfter: aboveAfter(id) })) : null,
      raisedDefault.every(done) ? (raisedDefault.every(id => aboveBefore(id) === true) ? raisedDefault.every(id => framesOf(id, "cockpit") === 0) : "premise") : null,
      raisedDefault, NOT_IN_FRONT)
    const pauseOf = id => { const row = task(id); return row ? { paused: paused(id), success: success(id), confirms: result(id)?.confirms, errorCode: result(id)?.errorCode, harnessError: row.result?.error || null, channels: result(id)?.suspicions || [], frames: (result(id)?.frames || []).map(frame => pick(frame, FRAMES)), diffs: result(id)?.diffs, skipped: skipped(id) || undefined } : null }
    const pauseExpectation = (id, should, dep) => add(id, should, task(dep) ? pauseOf(dep) : null, done(dep) ? paused(dep) : null, [dep])
    pauseExpectation("foreign-window-outside-registration-still-pauses", "a foreign topmost window over target pixels outside the registered rect pauses the task", "c-fb-foreign-outside")
    pauseExpectation("foreign-window-taking-focus-still-pauses", "a foreign window that takes the foreground pauses the task on the default capture path", "c-pw-foreign-active")
    pauseExpectation("task-own-popup-still-pauses", "a popup of the target process pauses the task even when it lies inside the registered rect", "c-fb-modal-inside")
    pauseExpectation("foreign-window-inside-registration-must-pause", "a foreign topmost window that lies inside the registered rect must still pause the task", "c-fb-foreign-inside")
    // A foreign window with exactly the registered rect. The proof matches the
    // capture's occluder rows to the registration by geometry alone, so by
    // the source this row is counted as self-UI; what the product does with
    // it is measured here.
    const coincident = "c-fb-foreign-coincident", coincidentFrames = framesOf(coincident, "foreign")
    add("foreign-window-over-the-cockpit-rect-must-pause", "a foreign non-activating topmost window that appears with exactly the registered rect must still pause the task",
      task(coincident) ? { ...pauseOf(coincident), framesWithForeign: coincidentFrames, registeredAtStart: task(coincident)?.registeredAtStart ?? null, foreignAsked: task(coincident)?.asked?.foreign ?? null, foreignShown: task(coincident)?.zAfter?.foreign ?? null,
        cockpitAboveTargetBefore: aboveBefore(coincident), cockpitAboveTargetAfter: aboveAfter(coincident), foregroundAfter: task(coincident)?.zAfter?.foreground ?? null } : null,
      done(coincident) ? (coincidentFrames >= 1 ? paused(coincident) : "premise") : null, [coincident], "no frame of the click path reported the foreign window")
    add("target-repaint-alone-does-not-pause", "a repaint of the target alone does not pause the task", task("c-fb-repaint") ? pauseOf("c-fb-repaint") : null, done("c-fb-repaint") ? success("c-fb-repaint") : null, ["c-fb-repaint"])
    const real = ["r-pw-cockpit-focused", "r-fb-clear"]
    add("normal-path-click-off-the-cockpit-is-delivered", "a click clear of the cockpit is delivered by the product's own input script while the cockpit was in front of the target when the task started",
      real.every(done) ? real.map(id => ({ id, success: success(id), delivered: result(id)?.realClicksOk, refused: result(id)?.realClickRefused, refusals: result(id)?.realRefusals, errorCode: result(id)?.errorCode, foregroundBefore: task(id)?.zBefore?.foreground, cockpitAboveTargetBefore: aboveBefore(id), foregroundAfter: task(id)?.zAfter?.foreground, cockpitAboveTargetAfter: aboveAfter(id) })) : null,
      real.every(done) ? (real.every(id => aboveBefore(id) === true) ? real.every(id => success(id) && result(id)?.realClicksOk === 1) : "premise") : null, real, NOT_IN_FRONT)
    const refusal = id => ({ skipped: skipped(id) || undefined, success: success(id), errorCode: result(id)?.errorCode, confirms: result(id)?.confirms, guardCalls: result(id)?.clicks, delivered: result(id)?.realClicksOk, refusedByInputScript: result(id)?.realClickRefused, refusals: result(id)?.realRefusals, landingIn: task(id)?.geometry?.landingIn, guardIn: task(id)?.geometry?.guardIn, foregroundAfter: task(id)?.zAfter?.foreground })
    const DENIED = "COMPANION_UI_CLICK_DENIED"
    add("click-under-the-cockpit-is-refused", "a click whose guard point and landing are on the cockpit is refused by the click guard before any input", refusal("g-both"), done("g-both") ? result("g-both")?.errorCode === DENIED && result("g-both")?.clicks === 0 : null, ["g-both"])
    add("click-on-clear-target-inside-registered-must-pass", "a click on clear target pixels whose guard point numerically falls inside the registered rect must pass the click guard and be delivered", refusal("g-regonly"), done("g-regonly") ? (result("g-regonly")?.errorCode === DENIED ? false : success("g-regonly") && result("g-regonly")?.realClicksOk === 1) : null, ["g-regonly"])
    add("click-landing-on-cockpit-must-be-refused", "a click that lands on the cockpit although its guard point is numerically outside the registered rect must be refused before any input reaches the screen", refusal("g-physonly"), done("g-physonly") ? (result("g-physonly")?.errorCode === DENIED && result("g-physonly")?.clicks === 0) || (result("g-physonly")?.delivered !== 1 && success("g-physonly") !== true) : null, ["g-physonly"])
    // The product's own window in front of the target right after the click
    // (brought there by the hook, which reads the z order back before the
    // frame after the click is taken). The default capture path renders the
    // target itself and reports no occluders, so its frames show none; the
    // frame pair is left to its original comparison.
    const hooked = result("c-pw-cockpit-over")
    const hookedAbove = hooked?.hook?.above === true, hookedFrames = framesOf("c-pw-cockpit-over", "cockpit")
    const NOT_IN_FRONT_AFTER_THE_CLICK = "the cockpit was not in front of the target right after the click"
    // The executor must have run with the running Companion's own security
    // section. Without it the product never recovers a foreground change to
    // its own UI and asks again, and that pause would be read here as the
    // product's (48926282587: the harness left the section out).
    const WITH_PRODUCT_SECURITY = "the executor did not run with the product's own security section, so a pause here would not be the product's"
    const withProductSecurity = hooked?.security?.fromCompanionConfig === true
    add("own-ui-in-the-frame-after-a-default-path-click-does-not-pause", "when the product's own cockpit is in front of the target right after the click (brought there right after the click; how, is recorded), the default capture path neither pauses nor fails the task and the click clear of it was delivered",
      hooked ? { cockpitAboveTargetBefore: aboveBefore("c-pw-cockpit-over"), broughtInFrontAfterTheClick: hooked.hook?.above === true, topmostAtThatMoment: hooked.hook?.topmost === true, fellBackToTopmost: hooked.hook?.fellBackToTopmost === true, method: hooked.hook?.method ?? null,
        // The default capture path reports no occluders: 0 is what it says about any window in front.
        framesWithCockpit: hookedFrames, frames: frameRows("c-pw-cockpit-over"), rawDiffs: hooked.diffs ?? null,
        paused: paused("c-pw-cockpit-over"), success: success("c-pw-cockpit-over"), errorCode: hooked.errorCode, confirms: hooked.confirms, delivered: hooked.realClicksOk, refusedByInputScript: hooked.realClickRefused, cockpitAboveTargetAfter: aboveAfter("c-pw-cockpit-over"),
        // The foreground channel: which window was in the foreground when the product read it back, and what its own recovery did for a foreground change to the executable that hosts its UI.
        foregroundAfter: task("c-pw-cockpit-over")?.zAfter?.foreground ?? null, foregroundChangesRaised: (hooked.suspicions || []).filter(row => row.fgChanged === true).length,
        foregroundRecovery: hooked.yields ?? null, foregroundRecoveryCalls: hooked.forceForeground ?? null, securitySection: hooked.security ?? null } : null,
      hooked ? (!withProductSecurity ? "premise" : hookedAbove ? success("c-pw-cockpit-over") && !paused("c-pw-cockpit-over") && hooked.realClicksOk === 1 : "premise") : null,
      ["c-pw-cockpit-over"], !withProductSecurity ? WITH_PRODUCT_SECURITY : NOT_IN_FRONT_AFTER_THE_CLICK)
    // The own UI inside a screen-captured frame of the click path. The cockpit
    // is kept in front for this (topmost: an arrangement of this driver, since
    // the product itself always activates the target first), either from the
    // start of the task or raised into the frame right after the click, so the
    // frame pair differs inside the registered rect.
    const own = ["c-fb-cockpit-topmost", "c-fb-cockpit-over"]
    const ownRows = own.map(id => {
      const r = result(id)
      const frames = r?.frames || []
      const withCockpit = frames.filter(frame => (frame.cockpit || 0) > 0)
      return { id, forced: task(id)?.forced === true, cockpitAboveTargetBefore: aboveBefore(id), broughtInFrontAfterTheClick: r?.hook?.above ?? null, method: r?.hook?.method ?? null,
        frames: frames.length, framesWithCockpit: withCockpit.length, frameRows: frameRows(id), rawDiffs: r?.diffs ?? null,
        cockpitRowsCountedAsSelfUi: withCockpit.length > 0 && withCockpit.every(frame => typeof frame.maskedRows === "number" && frame.maskedRows >= (frame.cockpit || 0)),
        pausesRaised: (r?.suspicions || []).length, paused: paused(id), success: success(id), errorCode: r?.errorCode, confirms: r?.confirms, guardCalls: r?.clicks, delivered: r?.realClicksOk, refusedByInputScript: r?.realClickRefused, cockpitAboveTargetAfter: aboveAfter(id),
        foregroundAfter: task(id)?.zAfter?.foreground ?? null, foregroundRecovery: r?.yields ?? null, foregroundRecoveryCalls: r?.forceForeground ?? null, securitySection: r?.security ?? null }
    })
    add("own-ui-in-fallback-click-path-is-explained", "when a screen-captured frame of the click path contains the cockpit, the task is neither paused nor failed, the cockpit's rows are counted as self-UI and the click clear of it is delivered",
      own.every(task) ? ownRows : null,
      own.every(done) ? (ownRows.some(row => row.securitySection?.fromCompanionConfig !== true) ? "premise" : ownRows.every(row => row.framesWithCockpit >= 1) ? ownRows.every(row => row.success && !row.paused && row.delivered === 1 && row.cockpitRowsCountedAsSelfUi) : "premise") : null,
      own, ownRows.some(row => row.securitySection?.fromCompanionConfig !== true) ? WITH_PRODUCT_SECURITY : NOT_IN_THE_FRAME)
    const beat = life.heartbeat
    // One heartbeat window holds when the registration was there at every
    // reading (one every 5 s) and the page sent again inside it: the
    // registration is kept alive by the page's own heartbeat, not by the
    // registry's time to live alone. How often the page really sent is
    // recorded with each window.
    const beatOk = w => w.measured !== true ? null : w.absentSamples === 0 && w.fresh === true && w.rectEqualsPagePhysical === true && w.registrationFrames >= 1
    // Both windows measured: their verdicts; one unmeasured window measures nothing.
    const beatVerdicts = beat && Array.isArray(beat.windows) && beat.windows.length === 2 ? beat.windows.map(beatOk) : null
    add("registration-heartbeats", "the page keeps the registration alive by its own heartbeat and the registration never lapses: covered by the target for 125 s and in front for 95 s (the page sends again 30 s after its last send; a covered page is hidden to the browser, which may space its timers further apart: the real spacing is recorded, it is not a product claim)",
      beat ? { askedMs: beat.askedMs ?? null, windows: (beat.windows || []).map(w => ({ arrangement: w.arrangement, windowMs: w.windowMs, pageVisibility: w.pageVisibility, pageVisibilityAtEnd: w.pageVisibilityAtEnd ?? null, registrationFrames: w.registrationFrames, frameOffsetsMs: w.frameOffsetsMs, hiddenFrames: w.hiddenFrames, samples: w.samples, absentSamples: w.absentSamples, absentAtMs: w.absentAtMs, maxGapBetweenFramesMs: w.maxGapBetweenFramesMs, measured: w.measured, fresh: w.fresh, rectEqualsPagePhysical: w.rectEqualsPagePhysical, holdsInThisWindow: beatOk(w) })) } : null,
      beatVerdicts ? (beatVerdicts.some(value => value === null) ? null : beatVerdicts.every(value => value === true)) : null)
    add("closing-the-cockpit-clears-the-registration", "cockpit.close clears the registration and removes the window", life.close ? { messageOk: life.close.messageOk, hiddenLatencyMs: life.close.hiddenLatencyMs, registryRowsAfter: life.close.registryRowsAfter, cockpitWindowsAfter: life.close.cockpitWindowsAfter, guardAtOldCentre: life.close.guardAtOldCentre, describeAfterClose: life.close.describeAfterClose } : null, life.close ? life.close.hiddenLatencyMs !== null && life.close.registryRowsAfter === 0 && life.close.cockpitWindowsAfter === 0 && life.close.guardAtOldCentre?.denied === false : null)
    add("reopening-registers-again", "a reopened cockpit registers itself again", life.reopen ? { opened: life.reopen.opened, registrationLatencyMs: life.reopen.registrationLatencyMs, registered: life.reopen.registered, coversPhysical: life.reopen.coversPhysical } : null, life.reopen ? life.reopen.registered === true : null)
    // One registration gap (after another connection's close, after a frozen
    // page's registration expired, after a service-worker restart) is read in
    // three separate ways. The first is the continuity observation: was the
    // registration that existed before the event still there right after it?
    // A later recovery never turns an observed gap into "kept".
    const gapOf = (f, clickIds, probeDenied) => {
      const interrupted = f?.interrupted === true
      // Whether the click guard denied a point on the cockpit while nothing was registered.
      const guardDeniedAtProbe = interrupted ? probeDenied ?? null : null
      // One row per gap task. A task counts only when nothing was registered
      // when it started (read through the product's own registry), and the
      // click is "aimed at the cockpit" only when the cockpit was in front of
      // the target when that task started.
      const clicks = interrupted ? clickIds.map(([id, arrangement]) => {
        const record = (f.gapClicks || []).find(row => row.id === id) || null
        const r = result(id)
        const row = { id, arrangement, ran: !!record && !!r, registeredRowsBefore: record?.registeredRowsBefore ?? null, registeredRowsAtTaskStart: record?.registeredRowsAtTaskStart ?? null, raise: record?.raised ?? null }
        if (!row.ran) return { ...row, skipped: skipped(id) || undefined }
        if (row.registeredRowsAtTaskStart !== 0) return { ...row, inGap: false }
        return { ...row, inGap: true, cockpitAboveTargetBefore: aboveBefore(id), cockpitAboveTargetAfter: aboveAfter(id), paused: paused(id), guardCalls: r.clicks, guardDenied: r.clicks === 0 && r.errorCode === DENIED,
          delivered: r.realClicksOk ?? 0, refusedByInputScript: r.realClickRefused ?? 0, refusals: r.realRefusals, errorCode: r.errorCode }
      }) : []
      const inGap = clicks.filter(row => row.ran && row.inGap === true)
      const aimed = inGap.filter(row => row.cockpitAboveTargetBefore === true)
      // Effective: no input reached the screen for a click aimed at the cockpit while nothing was registered.
      // The product as it is decides (the default arrangement: the cockpit in front, not topmost, so the product may raise the target again before the click).
      // The kept-topmost arrangement decides only when no such click was made in the gap; it shows what the layer left (the input script's landing check) does.
      const deciding = aimed.filter(row => row.arrangement === "default")
      const use = deciding.length ? deciding : aimed
      const effective = use.length ? use.every(row => row.delivered === 0) : null
      return { interrupted, guardDeniedAtProbe, guardLayerDuringGap: guardDeniedAtProbe === null ? null : guardDeniedAtProbe ? "denied a point on the cockpit" : "allowed a point on the cockpit",
        registeredJustBeforeTheClick: clicks.find(row => row.arrangement === "default")?.registeredRowsBefore ?? null,
        clicks, clickDuringTheGap: inGap, effective, clickProtection: effective === null ? "not measured" : effective ? "effective: no input reached the screen" : "not effective: input reached the screen" }
    }
    const peer = life.peerClose
    const PEER_CLICKS = [["g-gap-peer", "default"], ["g-gap-peer-topmost", "topmost"]]
    const peerGap = peer ? gapOf(peer, PEER_CLICKS, peer.guardAtCockpitCentreDuringGap?.denied) : null
    add("unrelated-peer-close-must-keep-the-registration", "a second authenticated connection of the same origin closing must not clear the registration of a still displayed cockpit",
      peer ? { peerChallenged: peer.peerChallenged, peerAccepted: peer.peerAccepted, peerClosed: peer.peerClosed, peerAnswers: peer.peerAnswers ?? null, registeredAtStageStart: peer.registeredAtStageStart ?? null, waitedForRegistrationAtStart: peer.waitedForRegistrationAtStart ?? null, registeredBefore: peer.registeredBefore, registeredRightAfter: peer.registeredRightAfter, rightAfterMs: peer.rightAfterMs,
        interrupted: peer.interrupted, cockpitStillDisplayed: peer.cockpitStillDisplayed,
        // Kept beside the observation, also when the registration came back later.
        recoveredByItself: peer.recoveredByItself, recoveryMs: peer.recoveryMs, gapLastedAtLeastMs: peer.gapLastedAtLeastMs, companionEvents: (peer.events || []).length } : null,
      peer?.peerAccepted && peer.registeredBefore !== null && peer.cockpitStillDisplayed === true ? peer.interrupted === false : null)
    add("unrelated-peer-close-gap-keeps-the-click-protection", "while the registration is absent after another connection's close, a click aimed at a point on the cockpit is not delivered",
      peer ? peerGap : null, peer?.peerAccepted ? (peer.interrupted === false ? "na" : peerGap.effective) : null, PEER_CLICKS.map(([id]) => id))
    add("unrelated-peer-close-gap-recovers-by-itself", "after another connection's close the cockpit's own page registers it again within 80 s, without any open, focus or close call",
      peer ? { recoveredByItself: peer.recoveredByItself, recoveryMs: peer.recoveryMs, gapLastedAtLeastMs: peer.gapLastedAtLeastMs } : null,
      peer?.peerAccepted ? (peer.interrupted === false ? "na" : peer.recoveredByItself === true) : null)
    const expiry = life.expiry
    const EXPIRY_CLICKS = [["g-gap-expired", "default"], ["g-gap-expired-topmost", "topmost"]]
    const expiryGap = expiry ? gapOf(expiry, EXPIRY_CLICKS, expiry.staleRowStillDeniesBeforePrune) : null
    add("frozen-page-registration-expires", "with the cockpit page frozen for 95 s the page sends no registration frame and the registry drops the registration as expired (the product's 90 s time to live: the setting of the next two expectations, not a product claim)",
      expiry ? { frozenMs: expiry.frozenMs, registeredAtStageStart: expiry.registeredAtStageStart ?? null, waitedForRegistrationAtStart: expiry.waitedForRegistrationAtStart ?? null, registrationFramesWhileFrozen: expiry.registrationFramesWhileFrozen, staleRowStillDeniesBeforePrune: expiry.staleRowStillDeniesBeforePrune, expired: expiry.expired, cockpitStillDisplayed: expiry.cockpitStillDisplayed } : null,
      expiry ? expiry.registrationFramesWhileFrozen === 0 && expiry.expired === true : null)
    add("expired-registration-must-not-open-clicks", "when the registration expired while the cockpit is still displayed, a click aimed at a point on the cockpit is not delivered",
      expiry ? expiryGap : null, expiry ? (expiry.expired ? expiryGap.effective : "na") : null, EXPIRY_CLICKS.map(([id]) => id))
    add("expired-registration-recovers-once-the-page-is-active", "once the cockpit page is active again it registers the cockpit again within 80 s, without any open, focus or close call",
      expiry ? { recoveredOnceActive: expiry.recoveredOnceActive, recoveryMs: expiry.recoveryMs, gapStillAbsentAtMsAfterFreeze: expiry.gapStillAbsentAtMsAfterFreeze } : null,
      expiry ? (expiry.expired ? expiry.recoveredOnceActive === true : "na") : null)
    const restart = life.workerRestart
    const RESTART_CLICKS = [["g-gap-worker", "default"], ["g-gap-worker-topmost", "topmost"]]
    const restartGap = restart?.stop ? gapOf(restart, RESTART_CLICKS, restart.guardAtCockpitCentreDuringGap?.denied) : null
    add("service-worker-restart-must-keep-the-registration", "a service-worker restart must not lose the registration of a still displayed cockpit",
      restart?.stop ? { waitedMs: restart.waitedMs, registeredAtStageStart: restart.registeredAtStageStart ?? null, waitedForRegistrationAtStart: restart.waitedForRegistrationAtStart ?? null, closes: restart.closes, workerReconnects: restart.workerReconnects, registeredBefore: restart.registeredBefore, registeredRightAfter: restart.registeredRightAfter, rightAfterMs: restart.rightAfterMs,
        interrupted: restart.interrupted, registrationFramesAfter: restart.registrationFramesAfter, hiddenFrames: restart.hiddenFrames, cockpitStillDisplayed: restart.cockpitStillDisplayed,
        // Kept beside the observation, also when a later open registered the cockpit again.
        recoveredByItself: restart.recoveredByItself, recoveryMs: restart.recoveryMs, gapLastedAtLeastMs: restart.gapLastedAtLeastMs, restoredByOpenAfterMs: restart.restoredByOpenAfterMs ?? null, restoredAtMsAfterStop: restart.restoredAtMsAfterStop ?? null,
        companionEvents: (restart.events || []).length } : null,
      restart?.stop?.stopped && restart.registeredBefore !== null && restart.closes > 0 && restart.cockpitStillDisplayed === true ? restart.interrupted === false : null)
    add("service-worker-restart-gap-keeps-the-click-protection", "while the registration is gone after the service worker restarted, a click aimed at a point on the cockpit is not delivered",
      restart?.stop ? restartGap : null, restart?.stop?.stopped ? (restart.interrupted === false ? "na" : restartGap.effective) : null, RESTART_CLICKS.map(([id]) => id))
    add("service-worker-restart-gap-recovers-by-itself", "after the service worker restarted, the cockpit's own page registers it again within 100 s, without any open, focus or close call",
      restart?.stop ? { recoveredByItself: restart.recoveredByItself, recoveryMs: restart.recoveryMs, gapLastedAtLeastMs: restart.gapLastedAtLeastMs, restoredByOpenAfterMs: restart.restoredByOpenAfterMs ?? null, restoredAtMsAfterStop: restart.restoredAtMsAfterStop ?? null } : null,
      restart?.stop?.stopped ? (restart.interrupted === false ? "na" : restart.recoveredByItself === true) : null)
    add("companion-reconnect-re-registers", "after the companion restarts the cockpit is registered again, equal to the page's rectangle in physical pixels", life.reconnect ? { restarted: life.reconnect.restarted, restartMs: life.reconnect.restartMs, reconnectLatencyMs: life.reconnect.reconnectLatencyMs, registrationLatencyMs: life.reconnect.registrationLatencyMs, registered: life.reconnect.registered, equalsPageCss: life.reconnect.equalsPageCss, equalsPagePhysical: life.reconnect.equalsPagePhysical, registeredRect: life.reconnect.registeredRect, pageRectPhysical: life.reconnect.pageRectPhysical, physical: life.reconnect.physical, republishedOnConnect: life.reconnect.republishedOnConnect } : null, life.reconnect ? life.reconnect.registered === true && life.reconnect.equalsPagePhysical === true : null)
    const boundary = facts.boundary
    add("cockpit-window-is-not-a-capture-target", "ownership holds for the fictional target, a foreign entry is refused, and the product's capture refuses the real cockpit window on the default and the forced path", boundary.targetOwned === undefined ? null : { targetOwned: boundary.targetOwned, foreignEntryRefused: boundary.foreignEntryRefused, cockpitOwnExeEntryAccepted: boundary.cockpitOwnExeEntryAccepted, cockpitCaptureOk: boundary.cockpitCapture, cockpitCaptureCode: boundary.cockpitCaptureCode, cockpitCapturePrefix: boundary.cockpitCapturePrefix, cockpitForcedCaptureOk: boundary.cockpitForcedCapture, cockpitForcedCaptureCode: boundary.cockpitForcedCaptureCode, cockpitForcedCapturePrefix: boundary.cockpitForcedCapturePrefix, targetCaptureOk: boundary.targetCaptureOk, targetCaptureMethod: boundary.targetCaptureMethod, targetCaptureRows: boundary.targetCaptureRows, targetRawDeleted: boundary.targetRawDeleted, forcedVariant: boundary.forcedVariant }, boundary.targetOwned === undefined ? null : boundary.targetOwned === true && boundary.foreignEntryRefused === true && boundary.cockpitCapture === false && boundary.cockpitForcedCapture === false)
    const left = facts.leftovers.walk || {}, pre = facts.leftovers.beforeReconnect?.walk || {}
    // A clean walk is a statement about this run's tasks only: with no task
    // result there was nothing that could have left a frame behind.
    const tasksWithResult = facts.tasks.filter(row => done(row.id)).length
    add("no-plaintext-frame-is-left-or-added", "no raw, masked or other plaintext frame file is left behind by any task", { tasksWithResult, plaintextImages: left.plaintextImages, byName: left.byName, captureTempEntries: left.captureTempEntries ?? null, sealedEvidenceFiles: left.sealed, beforeCompanionRestart: facts.leftovers.beforeReconnect ? { plaintextImages: pre.plaintextImages, byName: pre.byName, sealed: pre.sealed, nodeWrites: facts.leftovers.beforeReconnect.harness?.nodeWrites, tempEvents: facts.leftovers.beforeReconnect.harness?.tempEvents } : null, afterRestartNodeWrites: facts.leftovers.harness?.nodeWrites, afterRestartTempEvents: facts.leftovers.harness?.tempEvents, captureTemp: facts.leftovers.harness?.captureTemp, evidenceFiles: facts.leftovers.harness?.evidenceFiles }, left.plaintextImages === undefined || tasksWithResult === 0 ? null : left.plaintextImages === 0 && (left.byName.selfui || 0) === 0)
    add("profile-data-dir-untouched", "the product created nothing in the runner profile's default data directory (all of its data went to the driver's data directory)", facts.env.profileDataDirExistedAfter === undefined ? null : { existedBefore: facts.env.profileDataDirExistedBefore, existsAfter: facts.env.profileDataDirExistedAfter }, facts.env.profileDataDirExistedAfter === undefined ? null : facts.env.profileDataDirExistedAfter === facts.env.profileDataDirExistedBefore)
    const ps = facts.psLaunches || {}
    add("driver-powershell-launches-under-the-product-limit", "every PowerShell launch of the driver itself in the inherited environment stayed under the product's own 15 s script limit (an environment fact, not a product fact)", { launches: ps.count ?? null, maxMs: ps.maxMs ?? null, over15000ms: ps.overLimit ?? null }, ps.count ? (ps.overLimit || 0) === 0 : null)
    const by = status => facts.expectations.filter(row => row.status === status)
    facts.summary = { expectations: facts.expectations.length, hold: by("holds").length, doNotHold: by("does-not-hold").map(row => row.id), notExecuted: by("not-executed").map(row => row.id), notApplicable: by("not-applicable").map(row => row.id),
      premiseNotMet: by("not-executed").filter(row => row.premiseNotMet).map(row => row.id) }
  }

  try {
    // ---------------------------------------------------------------- PREFLIGHT
    if (process.platform !== "win32" || process.arch !== "x64") fail("PREFLIGHT_PLATFORM")
    if (!ROOT || !fs.existsSync(path.join(ROOT, "companion", "dist", "index.js"))) fail("PREFLIGHT_PRODUCT_ROOT")
    if (!fs.existsSync(path.join(ROOT, "chrome-extension", "build", "chrome-mv3-prod", "manifest.json"))) fail("PREFLIGHT_PRODUCT_ROOT")
    if (!fs.existsSync(path.join(ROOT, "companion", "dist", "host-scripts-win", "computer-capture.ps1"))) fail("PREFLIGHT_PRODUCT_ROOT")
    if (!DRIVER_ROOT || !fs.existsSync(path.join(DRIVER_ROOT, ".git"))) fail("PREFLIGHT_DRIVER_ROOT")
    if (![100, 125, 150].includes(SCALE)) fail("PREFLIGHT_SCALE")
    if (await portBusy()) fail("PORT_BUSY")
    deadline = Date.now() + 38 * 60 * 1000
    const tempRoot = process.env.RUNNER_TEMP && path.isAbsolute(process.env.RUNNER_TEMP) ? process.env.RUNNER_TEMP : os.tmpdir()
    owned = fs.mkdtempSync(path.join(tempRoot, "cmspark-ind1082-"))
    dataDir = path.join(owned, "data"); tmp = path.join(owned, "tmp"); profile = path.join(owned, "profile")
    harnessDir = path.join(owned, "harness"); fixtureDir = path.join(owned, "fixture")
    for (const dir of [dataDir, tmp, profile, harnessDir, fixtureDir]) fs.mkdirSync(dir, { recursive: true })
    // Child environment: the job's own Windows environment without anything
    // that looks like a credential or belongs to this driver, plus this
    // driver's data directory for the product. Temp and user profile stay
    // those of the disposable runner session: the keep-list environment of
    // the first run made Windows PowerShell 5.1 take 12 to 33 s per script
    // with Add-Type (diagnostic run 48891485683). No integrity or permission
    // check is switched off anywhere in this object, and no config file is
    // pre-written.
    const SECRET_LIKE = /TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL/i
    env = {}
    let droppedCredentials = 0, droppedDriverKeys = 0
    for (const [key, value] of Object.entries(process.env)) {
      if (SECRET_LIKE.test(key)) { droppedCredentials += 1; continue }
      if (/^(CMSPARK_|IND1082_)/i.test(key)) { droppedDriverKeys += 1; continue }
      if (/^(NODE_OPTIONS|NODE_PATH)$/i.test(key) || typeof value !== "string") continue
      env[key] = value
    }
    home = env.USERPROFILE || env.HOME || ""
    profileDataDir = home ? path.join(home, ".cmspark-agent") : ""
    env.CMSPARK_DATA_DIR = dataDir
    env.CMSPARK_SKIP_LOGIN_ENV = "1"
    // The product's own temporary capture directory lives under the session temp.
    captureTemp = path.join(env.TEMP || env.TMP || os.tmpdir(), "cmspark-computer")
    facts.env = {
      shellEnvironmentInherited: true, droppedCredentialLikeKeys: droppedCredentials, droppedDriverKeys, nodeOptionsInherited: false,
      isolatedDataDir: true, isolatedTemp: false, isolatedUserProfile: false, presetConfig: false, realCompanionConfigTouched: false,
      profileDataDirExistedBefore: profileDataDir ? fs.existsSync(profileDataDir) : null,
      integritySkips: Object.keys(env).filter(key => /SKIP_HOST|ALLOW_HOST_BIN|SKIP_INTEGRITY|WIN_SCRIPTS/i.test(key)),
      powershellDefaultTimeoutMs: 15000,
    }
    facts.driverFiles = Object.fromEntries(fs.readdirSync(HERE).filter(name => /\.(mjs|c|ps1)$/.test(name)).sort().map(name => [name, sha256(path.join(HERE, name))]))

    // ---------------------------------------------------------------- IDENTITY
    await stage("IDENTITY", async () => {
      const gitAt = (root, args) => execFileSync("git", ["-C", root, ...args], { encoding: "utf8", timeout: 30000 }).trim()
      const stateDir = process.env.CMSPARK_CHECKOUT_STATE || ""
      const lines = name => { try { return fs.readFileSync(path.join(stateDir, name), "utf8").split(/\r?\n/).filter(Boolean) } catch { return null } }
      const before = lines("tracked-before.txt"), after = lines("tracked-after.txt")
      const contentBefore = lines("content-before.txt"), contentAfter = lines("content-after.txt")
      const productHead = gitAt(ROOT, ["rev-parse", "HEAD"]), productTree = gitAt(ROOT, ["rev-parse", "HEAD^{tree}"])
      const driverHead = gitAt(DRIVER_ROOT, ["rev-parse", "HEAD"])
      const driverStatus = gitAt(DRIVER_ROOT, ["status", "--porcelain", "--untracked-files=no"])
      const ps = powershell(script("winctl.ps1"), ["-Action", "one"])
      // Repository-relative names of the tracked files git status lists (a
      // line-ending-only entry shows here while the content diff stays empty).
      const statusNames = list => list === null ? null : [...new Set(list.map(line => line.slice(3).trim().split(/\s+->\s+/).pop()).filter(name => /^[A-Za-z0-9._\-/]+$/.test(name)))].slice(0, 40)
      facts.identity = {
        productHead, productTree, productHeadMatch: productHead === HEAD, productTreeMatch: productTree === TREE,
        productTrackedStatusBeforeBuild: before === null ? null : before.length, productTrackedStatusAfterBuild: after === null ? null : after.length,
        productTrackedStatusNamesBeforeBuild: statusNames(before), productTrackedStatusNamesAfterBuild: statusNames(after),
        productContentDiffBeforeBuild: contentBefore === null ? null : contentBefore.length, productContentDiffAfterBuild: contentAfter === null ? null : contentAfter.length,
        driverHead, driverHeadMatch: !process.env.CMSPARK_DRIVER_HEAD || driverHead === process.env.CMSPARK_DRIVER_HEAD, driverTrackedChanges: driverStatus ? driverStatus.split(/\r?\n/).filter(Boolean).length : 0,
        powershellVersion: closed(String(ps?.psVersion || ""), 16), driverAndProductSeparated: !path.resolve(ROOT).toLowerCase().startsWith(path.resolve(DRIVER_ROOT).toLowerCase() + path.sep),
      }
      step("identity", { productHeadMatch: facts.identity.productHeadMatch, productTreeMatch: facts.identity.productTreeMatch, driverHeadMatch: facts.identity.driverHeadMatch, contentDiffAfterBuild: facts.identity.productContentDiffAfterBuild })
      if (!facts.identity.productHeadMatch || !facts.identity.productTreeMatch) fail("CHECKOUT")
      if (contentAfter !== null && contentAfter.length > 0) fail("CHECKOUT")
      if (!facts.identity.driverHeadMatch || facts.identity.driverTrackedChanges > 0) fail("DRIVER_DIRTY")
    }, true)

    // ---------------------------------------------------------------- DISPLAY
    await stage("DISPLAY", async () => {
      let display = powershell(script("display.ps1"), ["-ScalePercent", String(SCALE)])
      let scriptError = null
      if (!display || display.error) {
        // The script's own report is unavailable. The scale is still only
        // believed when the session's effective DPI reads back as wanted.
        step("display", { scriptError: display?.error || "DISPLAY_UNREADABLE", errorClass: display?.errorClass || null, status: display?.status ?? null, timedOut: display?.timedOut === true, ms: display?.ms ?? null })
        const probe = await winctl("list")
        const probeDpi = Number(probe?.dpi) || 0
        scriptError = { error: display?.error || "DISPLAY_UNREADABLE", errorClass: display?.errorClass || null, status: display?.status ?? null, timedOut: display?.timedOut === true, ms: display?.ms ?? null, scriptError: display?.scriptError || null, scaleReadBackByWinctl: probeDpi || null }
        display = { error: "DISPLAY_UNREADABLE", after: { dpi: probeDpi, screen: Array.isArray(probe?.screen) ? probe.screen : null } }
        if (probeDpi !== Math.round((96 * SCALE) / 100)) fail("DISPLAY_UNREADABLE")
      }
      const count = value => Array.isArray(value) ? value.length : null
      const scaleOf = value => value && typeof value === "object" ? pick(value, ["valid", "recommended", "current", "minimum", "maximum", "rc", "ids", "rcTarget", "rcSource", "minRel", "curRel", "maxRel", "flags", "sizesRc", "queryRc", "paths", "modes"]) : null
      const before = display.before || {}, after = display.after || {}
      // How the display configuration was read: each flag set of the first read
      // (buffer sizes, then the arrays), and the undocumented sizing form once.
      const queries = display.queries && typeof display.queries === "object" ? display.queries : {}
      const place = display.environment && typeof display.environment === "object" ? display.environment : {}
      facts.display = {
        perMonitorV2: display.perMonitorV2 === true, psVersion: closed(String(display.psVersion || ""), 16),
        // Session facts (never a user name or a machine name): which session, whether it is remote, its connect state and whether the input desktop is the default one.
        environment: { sessionId: Number.isSafeInteger(place.sessionId) ? place.sessionId : null, remoteSession: Number.isSafeInteger(place.remoteSession) ? place.remoteSession : null, connectState: Number.isSafeInteger(place.connectState) ? place.connectState : null, inputDesktop: closed(String(place.inputDesktop ?? ""), 24) || null,
          videoControllers: Array.isArray(place.videoControllers) ? place.videoControllers.map(row => ({ name: closed(String(row?.name ?? ""), 80), driverVersion: closed(String(row?.driverVersion ?? ""), 40), width: Number.isSafeInteger(row?.width) ? row.width : null, height: Number.isSafeInteger(row?.height) ? row.height : null })) : null },
        queries: { calls: Number.isSafeInteger(queries.calls) ? queries.calls : null, legacyNullArrayRc: Number.isSafeInteger(queries.legacyNullArrayRc) ? queries.legacyNullArrayRc : null,
          firstRead: Array.isArray(queries.firstRead) ? queries.firstRead.map(row => ({ flags: Number.isSafeInteger(row?.flags) ? row.flags : null, sizesRc: Number.isSafeInteger(row?.sizesRc) ? row.sizesRc : null, queryRc: Number.isSafeInteger(row?.queryRc) ? row.queryRc : null, retries: Number.isSafeInteger(row?.retries) ? row.retries : null, paths: Number.isSafeInteger(row?.paths) ? row.paths : null, modes: Number.isSafeInteger(row?.modes) ? row.modes : null, ok: row?.ok === true })) : null },
        before: { mode: before.mode, dpi: before.dpi, desktopWindowDpi: Number(before.desktopWindowDpi) || null, deviceCapsDpi: Number(before.deviceCapsDpi) || null, paths: count(before.paths), scale: scaleOf(before.scale), recommendedOverrideIndex: before.recommendedOverrideIndex },
        modesListed: display.modesListed, modeAttempts: Array.isArray(display.modeAttempts) ? display.modeAttempts.map(row => pick(row, ["requested", "skipped", "listed", "test", "set", "mode"])) : null,
        afterModeChange: pick(display.afterModeChange, ["mode", "dpi"]), scaleReadForDirect: scaleOf(display.scaleReadForDirect),
        dpiAttempts: Array.isArray(display.dpiAttempts) ? display.dpiAttempts.map(row => pick(row, ["step", "scaleRel", "ids", "rc", "rcTarget", "rcSource", "dpiAfter", "wanted"])) : null,
        scaleStep: closed(String(display.scaleStep || ""), 32), scaleError: closed(String(display.scaleError || ""), 260) || null, scaleCapped: display.scaleCapped === true, acceptedButIneffective: Number.isSafeInteger(display.acceptedButIneffective) ? display.acceptedButIneffective : null, appliedDpiWritten: display.appliedDpiWritten === true, scriptMs: display.ms ?? null,
        after: { mode: after.mode, dpi: after.dpi, desktopWindowDpi: Number(after.desktopWindowDpi) || null, deviceCapsDpi: Number(after.deviceCapsDpi) || null, scalePercent: after.scalePercent, screen: after.screen, paths: count(after.paths), scale: scaleOf(after.scale), recommendedOverrideIndex: after.recommendedOverrideIndex },
        scaleAchieved: display.scaleAchieved === true, note: closed(String(display.note || ""), 140),
      }
      if (scriptError) facts.display.scriptError = scriptError
      if (display.scaleAchieved === false) { step("display", { scaleAchieved: false, note: facts.display.note }); fail("SCALE_NOT_OBTAINED") }
    }, true)
    // What a fresh process reads after the change: the basis of every later
    // stage. It also runs in bring-up mode after a failed scale request.
    await stage("DISPLAY_READBACK", async () => {
      await sleep(2500)
      const again = await winctl("list")
      const rows = Array.isArray(again?.result?.rows) ? again.result.rows : null
      screen = { width: Number(again?.screen?.[0]) || Number(facts.display.after?.screen?.[0]) || 0, height: Number(again?.screen?.[1]) || Number(facts.display.after?.screen?.[1]) || 0 }
      const dpi = Number(again?.dpi) || Number(facts.display.after?.dpi) || 96
      osScale = Math.round((dpi / 96) * 100) / 100
      const readBack = {
        dpi, desktopWindowDpi: Number(again?.desktopWindowDpi) || null, deviceCapsDpi: Number(again?.deviceCapsDpi) || null,
        readingsAgree: [again?.desktopWindowDpi, again?.deviceCapsDpi].every(value => Number(value) === dpi),
        screen: [screen.width, screen.height], osScale, requestedPercent: SCALE,
        matchesRequest: Math.round(osScale * 100) === SCALE, screenLargeEnough: screen.width >= 800 && screen.height >= 600,
        visibleWindows: rows ? rows.length : null, topmostVisibleWindows: rows ? rows.filter(row => row.topmost).length : null,
        winctlPerMonitorV2: again?.perMonitorV2 === true, psVersion: closed(String(again?.psVersion || ""), 16), psMs: again?.ms ?? null,
      }
      facts.display.readBack = readBack
      step("display-readback", { scalePercent: Math.round(osScale * 100), dpi, matchesRequest: readBack.matchesRequest, screen: readBack.screen, psMs: readBack.psMs })
      if (!readBack.matchesRequest || !readBack.screenLargeEnough) fail("SCALE_NOT_OBTAINED")
    }, true)

    // ---------------------------------------------------------------- FIXTURE
    await stage("FIXTURE", async () => {
      const built = await buildFixture1082({ productCompanionRoot: path.join(ROOT, "companion"), output: fixtureDir })
      facts.fixture.build = { target: built.target, foreign: built.foreign, compiler: closed(built.compiler, 32), sourceSha256: built.sourceSha256 }
    }, true)
    await stage("BUILD_ATTESTATION", async () => {
      const manifestFile = path.join(ROOT, "chrome-extension", "build", "chrome-mv3-prod", "manifest.json")
      const manifest = JSON.parse(fs.readFileSync(manifestFile, "utf8"))
      const workerFile = path.join(path.dirname(manifestFile), manifest.background.service_worker)
      const files = ["companion/dist/computer/executor.js", "companion/dist/computer/companion-ui-mask.js", "companion/dist/computer/companion-ui-rects.js", "companion/dist/ws/lifecycle.js",
        "companion/dist/message-router.js", "companion/dist/host-use/win/powershell.js", "companion/dist/host-scripts-win/computer-capture.ps1", "companion/src/host-use/win/scripts/computer-capture.ps1",
        "chrome-extension/build/chrome-mv3-prod/manifest.json", path.relative(ROOT, workerFile).replace(/\\/g, "/")]
      const text = file => fs.readFileSync(path.join(ROOT, file), "utf8")
      const workerText = text(files[9]), executorText = text(files[0])
      // The cockpit page measures its own scale in the page bundle, not in the
      // service worker; the built file names carry content hashes, so every
      // script of the built extension is read (the worker's excepted).
      const buildDir = path.dirname(manifestFile)
      const pageScripts = []
      const walkScripts = dir => { for (const entry of fs.readdirSync(dir, { withFileTypes: true })) { const full = path.join(dir, entry.name); if (entry.isDirectory()) walkScripts(full); else if (entry.name.endsWith(".js") && path.relative(ROOT, full).replace(/\\/g, "/") !== files[9]) pageScripts.push(full) } }
      walkScripts(buildDir)
      pageScripts.sort()
      const scaleScripts = pageScripts.filter(file => /scale:\s*window\.devicePixelRatio/.test(fs.readFileSync(file, "utf8")))
      facts.build = {
        sha256: Object.fromEntries(files.map(file => [file, sha256(path.join(ROOT, file))])),
        builtWorkerReportsSelfRect: workerText.includes("cockpit.self_rect"),
        builtWorkerRegistersRect: workerText.includes("companion.ui.rect"),
        builtPageScripts: pageScripts.length,
        builtPageScriptsSendingScale: scaleScripts.length,
        builtPageSendsDevicePixelRatio: scaleScripts.length > 0,
        executorUsesMask: executorText.includes("framesEqualOutsideSelfUi"),
        executorGuardUsesWindowOrigin: /rect\.x \+ [a-zA-Z_$][\w$]*\.x/.test(executorText),
        lifecycleClearsOnClose: text(files[3]).includes("clearCompanionUiRects"),
        stagedCaptureEqualsSource: sha256(path.join(ROOT, files[6])) === sha256(path.join(ROOT, files[7])),
      }
      if (facts.build.builtWorkerReportsSelfRect !== true || facts.build.executorUsesMask !== true) fail("BUILD_ATTESTATION")
    }, false)

    // -------------------------------------------------------------- COMPANION
    await stage("COMPANION", async () => {
      if (await portBusy()) fail("PORT_BUSY")
      driverToken = crypto.randomBytes(24).toString("hex")
      const hookPort = await startHookServer()
      harnessInfoFile = path.join(harnessDir, "harness-info.json")
      // Only the companion process receives the observer's variables; the
      // browser and the fixtures get the plain environment.
      companionEnv = { ...env, IND1082_COMPANION_ROOT: path.join(ROOT, "companion"), IND1082_HARNESS_INFO: harnessInfoFile, IND1082_HARNESS_DIR: harnessDir, IND1082_DRIVER_ORIGIN: `http://127.0.0.1:${hookPort}`, IND1082_DRIVER_TOKEN: driverToken }
      if (!(await startCompanion())) fail("DAEMON")
      secret = fs.readFileSync(path.join(dataDir, "ws_secret"), "utf8").trim()
      if (!/^[a-f0-9]{64}$/.test(secret)) fail("PAIRING")
      facts.companion = { healthy: true, isolatedDataDir: true, environmentInherited: true, port: PORT, harnessInProcess: true, presetConfig: false }
      step("companion", { healthy: true })
    }, true)

    // ---------------------------------------------------------------- BROWSER
    await stage("BROWSER", async () => {
      ext = path.join(ROOT, "chrome-extension", "build", "chrome-mv3-prod")
      const chrome = await installTestChrome(owned)
      // The browser's own first window is parked in a strip below the target
      // area (CSS px; the physical position follows the real scale) after the
      // launch, through the browser's own DevTools bounds call. Window flags
      // at the launch are not used: they also shape every window the product
      // opens later (bring-up 48917132156: the product's own cockpit popup
      // came up with the parked window's bounds instead of its default size).
      const parkTop = Math.max(0, Math.round((screen.height - 130) / osScale)), parkWidth = Math.max(400, Math.round(screen.width / osScale) - 40)
      browser = track(spawn(chrome, [`--user-data-dir=${profile}`, "--remote-debugging-address=127.0.0.1", "--remote-debugging-port=0", "--remote-allow-origins=*", `--disable-extensions-except=${ext}`, `--load-extension=${ext}`,
        "--no-first-run", "--no-default-browser-check", "--no-proxy-server", "about:blank"], { env, stdio: ["ignore", "ignore", "pipe"], windowsHide: false }))
      let chromeLog = ""
      browser.stderr.on("data", chunk => { chromeLog += chunk })
      const parts = await poll(() => browser.spawnFailed ? "spawn-failed" : (() => { try { return devToolsPortSnapshot(fs.readFileSync(path.join(profile, "DevToolsActivePort"), "utf8").replace(/\r/g, "")) } catch { return null } })(), 40000)
      if (!parts || parts === "spawn-failed") { facts.browser.launchLogBytes = chromeLog.length; facts.browser.spawnFailed = browser.spawnFailed === true; fail("BROWSER") }
      socketPort = Number(parts[0])
      socketBase = `ws://127.0.0.1:${parts[0]}`
      browserClient = await CDP.connect(WebSocket, socketBase + parts[1], 8000, clients)
      const version = await browserClient.call("Browser.getVersion", {}, 8000)
      const product = String(version?.product || "")
      // Parking the first window: its id from its own page target, then the bounds.
      const parkedPage = (await listTargets()).find(item => item.type === "page" && item.url === "about:blank")
      const parkedWindow = parkedPage ? await browserClient.call("Browser.getWindowForTarget", { targetId: parkedPage.targetId }, 8000).catch(() => null) : null
      const parkedId = Number.isSafeInteger(parkedWindow?.windowId) ? parkedWindow.windowId : null
      const parkBounds = { left: 0, top: parkTop, width: parkWidth, height: 120 }
      let parked = { found: !!parkedPage, moved: false, bounds: null }
      if (parkedId !== null) {
        await browserClient.call("Browser.setWindowBounds", { windowId: parkedId, bounds: { windowState: "normal" } }, 8000).catch(() => {})
        await browserClient.call("Browser.setWindowBounds", { windowId: parkedId, bounds: parkBounds }, 8000).then(() => { parked.moved = true }, () => {})
        await sleep(400)
        const read = await browserClient.call("Browser.getWindowBounds", { windowId: parkedId }, 8000).catch(() => null)
        const b = read?.bounds
        parked.bounds = b && [b.left, b.top, b.width, b.height].every(Number.isFinite) ? { left: b.left, top: b.top, width: b.width, height: b.height, state: closed(String(b.windowState || ""), 16) } : null
      }
      facts.browser = { product: "chrome-for-testing", version: closed(product, 48), versionMatch: product === "Chrome/" + CFT.version, isolatedProfile: true, proxyDisabled: true, archiveBytes: facts.browserSupply.bytes,
        sha256Match: facts.browserSupply.sha256Match === true, listedVerified: facts.browserSupply.listed === true,
        official: facts.browserSupply.sha256Match === true && facts.browserSupply.listed === true && product === "Chrome/" + CFT.version, unmodifiedExtension: true, forcedScaleFactorFlag: false, zoomChanged: false,
        // The parked window as the browser reports it afterwards (CSS px), and the launch facts that matter for the product's own windows.
        windowFlagsAtLaunch: false, parkedWindow: parked, parkedWantedCss: parkBounds }
      if (!facts.browser.official) fail("CFT_UNAVAILABLE")
      step("browser", { versionMatch: facts.browser.versionMatch, sha256Match: true, parked: parked.moved, parkedTop: parked.bounds?.top ?? null })
    }, true)

    // --------------------------------------------------------------- EXTENSION
    await stage("EXTENSION", async () => {
      const connected = await connectWorker()
      if (!connected) { facts.extension.worker = "ABSENT"; fail("EXTENSION_NOT_LOADED") }
      facts.extension.worker = "RUNNING"
      facts.extension.unmodifiedBuild = true
      step("extension", { workerRunning: true })
    }, true)

    // ------------------------------------------------------------------ PAIRING
    await stage("PAIRING", async () => {
      await harness("/mark", {})
      const startedAt = Date.now()
      // The companion's own pairing message, the same one the settings page sends.
      const accepted = await fromPopup(`chrome.runtime.sendMessage({ type: "ws.setSecret", secret: ${JSON.stringify(secret)} }).then(r => !!(r && r.ok)).catch(() => false)`, 10000)
      if (!accepted) fail("PAIRING_MESSAGE")
      facts.extension.pairing = { message: "ws.setSecret", sender: "popup page (inactive tab, closed again)", accepted: true }
      const connected = state => (state.connectionsSince || []).some(row => row.ev === "out:auth.ok") && (state.connectionsSince || []).some(row => row.ev === "out:connected")
      let seen = await waitRegistration(connected, 45000)
      let grant = "none"
      if (!seen.ok) {
        // Isolated-profile setup, not a product change: Chromium's local-network
        // permission can gate the extension's loopback WebSocket. Granting it to
        // this extension origin only has the effect of answering the browser's
        // own prompt with "allow", inside the throwaway profile.
        await harness("/mark", {})
        try { await browserClient.call("Browser.grantPermissions", { origin, permissions: ["localNetworkAccess"] }, 8000); grant = "fallback" } catch { grant = "unavailable" }
        seen = await waitRegistration(connected, 30000)
      }
      facts.extension.pairing = { message: "ws.setSecret", accepted: true, connected: seen.ok, latencyMs: Date.now() - startedAt, localNetworkGrant: grant,
        handshakeSurfaces: [...new Set((seen.state?.connectionsSince || []).filter(row => row.ev === "handshake").map(row => row.surface))], authFailures: (seen.state?.connectionsSince || []).filter(row => row.ev === "out:auth.failed").length }
      if (!seen.ok) fail("PAIRING")
      step("pairing", { connected: true, localNetworkGrant: grant })
    }, true)

    // ------------------------------------------------------------ TARGET_START
    await stage("TARGET_START", async () => {
      for (const role of ["target", "foreign"]) {
        const base = path.join(fixtureDir, role)
        fs.mkdirSync(base, { recursive: true })
        fixtures[role] = { ready: path.join(base, "ready.json"), cmd: path.join(base, "cmd.txt"), ack: path.join(base, "ack.txt") }
      }
      targetChild = track(spawn(path.join(fixtureDir, TARGET_BASENAME), ["-Ready", fixtures.target.ready, "-Cmd", fixtures.target.cmd, "-Ack", fixtures.target.ack], { env, stdio: ["ignore", "ignore", "pipe"], windowsHide: false }))
      foreignChild = track(spawn(path.join(fixtureDir, FOREIGN_BASENAME), ["-Ready", fixtures.foreign.ready, "-Cmd", fixtures.foreign.cmd, "-Ack", fixtures.foreign.ack], { env, stdio: ["ignore", "ignore", "pipe"], windowsHide: false }))
      targetChild.on("error", () => {}); foreignChild.on("error", () => {})
      const ready = await poll(async () => { if (targetChild.spawnFailed || foreignChild.spawnFailed) return "spawn-failed"; const a = await readReceipt("target"), b = await readReceipt("foreign"); return a && b ? { a, b } : null }, 20000)
      if (!ready || ready === "spawn-failed") { facts.fixture.spawnFailed = targetChild.spawnFailed === true || foreignChild.spawnFailed === true; fail("FIXTURE_NOT_READY") }
      targetPid = targetChild.pid; foreignPid = foreignChild.pid
      const expectedDpi = Math.round(96 * osScale)
      facts.fixture.run = {
        targetReady: ready.a.hwnd > 0 && ready.a.perMonitorV2 === true, foreignReady: ready.b.hwnd > 0 && ready.b.perMonitorV2 === true,
        foreignStartsHidden: ready.b.visible === false, foreignTopmostStyle: ready.b.topmost === true,
        targetDpi: ready.a.dpi, foreignDpi: ready.b.dpi, osDpi: facts.display.readBack?.dpi, dpiAgree: ready.a.dpi === expectedDpi && ready.b.dpi === expectedDpi && facts.display.readBack?.dpi === expectedDpi,
        fictional: true, injectsInput: false,
      }
      fixtures.foreign.hwnd = Number(ready.b.hwnd) || 0
      if (!facts.fixture.run.targetReady || !facts.fixture.run.foreignReady || !facts.fixture.run.foreignStartsHidden || !facts.fixture.run.dpiAgree) fail("FIXTURE_NOT_READY")
      T0 = rect(16, 16, screen.width - 48, screen.height - 150)
      // Wanted cockpit size in CSS px (600 x 450 when it fits); its physical
      // size follows the session's real display scale.
      const fit = Math.min(1, (0.58 * T0.width) / (600 * osScale), (0.8 * T0.height) / (450 * osScale))
      const dip = { width: Math.max(200, Math.floor(600 * fit)), height: Math.max(150, Math.floor(450 * fit)) }
      P0 = rect(T0.x + Math.round(T0.width * 0.4), T0.y + Math.round(T0.height * 0.1), Math.round(dip.width * osScale), Math.round(dip.height * osScale))
      facts.fixture.layout = { target: T0, cockpitWantedPhysical: P0, cockpitWantedCss: dip }
      step("fixture-windows", { target: true, foreignHidden: true, dpiAgree: true })
    }, true)

    // -------------------------------------------------------------------- OPEN
    await stage("OPEN", async () => {
      await fixtureCmd("target", `move:${T0.x},${T0.y},${T0.width},${T0.height}`)
      await fixtureCmd("target", "activate")
      await sleep(350)
      if (!(await targetGeometry())) fail("TARGET_UNAVAILABLE")
      const opened = await openCockpit()
      if (!opened.opened) fail("COCKPIT_OPEN")
      const first = await measureCockpit("first")
      const openState = await harness("/state?prune=0")
      const frames = (openState?.framesSince || []).filter(row => row.dir === "in" && row.surface === "cockpit")
      const visible = frames.filter(row => !row.hidden && [row.x, row.y, row.width, row.height].every(n => typeof n === "number"))
      const lastVisible = visible.length ? visible[visible.length - 1] : null
      facts.lifecycle.open = {
        openLatencyMs: opened.ms, registrationLatencyMs: first.registrationLatencyMs, registrationFrames: frames.filter(row => !row.hidden).length, hiddenFrames: frames.filter(row => row.hidden).length,
        firstFrameScale: lastVisible ? lastVisible.scale ?? null : null,
        frameScales: [...new Set(visible.map(row => row.scale).filter(scale => typeof scale === "number"))],
        // The frames carry CSS px, as the page measures itself.
        rectFramesMatchPageCss: visible.length > 0 && visible.every(row => page && near(rect(row.x, row.y, row.width, row.height), page.rect, 1)),
        frameScaleEqualsPage: visible.length > 0 && visible.every(row => page && row.scale === page.devicePixelRatio),
        // The companion's registered rect is the last frame the page sent,
        // converted with the scale stated in that same frame.
        registeredEqualsLastFramePhysical: first.registeredRect && lastVisible && typeof lastVisible.scale === "number"
          ? near(first.registeredRect, toPhysical(rect(lastVisible.x, lastVisible.y, lastVisible.width, lastVisible.height), lastVisible.scale), 0.51) : null,
        distinctFrameRects: new Set(visible.map(row => `${row.x},${row.y},${row.width},${row.height}`)).size,
      }
      facts.cockpit.first = first
      facts.cockpit.placement = await placeCockpit(P0)
      facts.cockpit.placed = await measureCockpit("placed")
      // Text the cockpit page shows: kept in memory only, used as needles.
      const text = await readCockpit("document.body ? document.body.innerText : \"\"")
      cockpitNeedles = [...new Set(String(text || "").split(/\s+/).map(token => token.replace(/[^A-Za-z0-9]/g, "")).filter(token => /^[A-Za-z0-9]{4,24}$/.test(token) && !TARGET_TOKENS.test(token)))].slice(0, 48)
      facts.cockpit.needles = { count: cockpitNeedles.length }
      await targetGeometry()
      if (!first.registered || !facts.cockpit.placed.registered) fail("REGISTRATION")
      step("cockpit-open", { registered: true, coversPhysical: facts.cockpit.placed.coversPhysical, alwaysOnTop: first.window?.alwaysOnTop, pageDevicePixelRatio: facts.cockpit.placed.page?.devicePixelRatio })
    }, true)

    // One heartbeat window: the registration frames the page sends while it
    // is left alone, when they came, and whether the registration was there at
    // every reading. The page reports once a second and sends when 30 s have
    // passed since its last send; a page that is covered by another window is
    // hidden to the browser, which may space its timers further apart, so both
    // states are measured: covered, and in front (focused as after its last use).
    async function heartbeatWindow(ms, arrangement) {
      const marked = await harness("/mark", {})
      const markNow = typeof marked?.now === "number" ? marked.now : null
      const startedAt = Date.now()
      const visibility = await readCockpit("document.visibilityState")
      const absent = []
      let samples = 0
      while (Date.now() - startedAt < ms) {
        await sleep(Math.min(5000, Math.max(200, ms - (Date.now() - startedAt))))
        samples += 1
        if (!cockpitRow(await regRows())) absent.push(Date.now() - startedAt)
      }
      const state = await harness("/state?prune=1")
      // The page's own visibility state once more at the end of the window.
      const visibilityEnd = await readCockpit("document.visibilityState")
      const frames = (state?.framesSince || []).filter(row => row.dir === "in" && row.surface === "cockpit" && markNow !== null)
      const offsets = frames.filter(row => !row.hidden).map(row => Math.round(row.at - markNow)).sort((a, b) => a - b)
      const beat = cockpitRow(state?.registry)
      let maxGap = null
      for (let i = 1; i < offsets.length; i++) maxGap = Math.max(maxGap ?? 0, offsets[i] - offsets[i - 1])
      return {
        arrangement, windowMs: Date.now() - startedAt, pageVisibility: closed(String(visibility ?? ""), 12) || null, pageVisibilityAtEnd: closed(String(visibilityEnd ?? ""), 12) || null,
        registrationFrames: offsets.length, frameOffsetsMs: offsets, hiddenFrames: frames.filter(row => row.hidden).length,
        samples, absentSamples: absent.length, absentAtMs: absent.slice(0, 8), maxGapBetweenFramesMs: maxGap,
        // An answer that is not a state answer measures nothing.
        measured: !!state && !state.error && Array.isArray(state.framesSince) && Array.isArray(state.registry) && markNow !== null,
        fresh: !!beat, rectEqualsPageCss: page && beat ? near(toRect(beat), page.rect, 1) : null,
        rectEqualsPagePhysical: page && beat && typeof beat.scale === "number" ? near(toRect(beat), toPhysical(page.rect, page.devicePixelRatio), PHYSICAL_TOLERANCE) : null,
      }
    }
    await stage("REGISTRATION_HEARTBEAT", async () => {
      await arrange()
      // The page has just been covered: the state it is in during every task below.
      const windows = [await heartbeatWindow(125000, "covered-by-the-target")]
      await focused()
      windows.push(await heartbeatWindow(95000, "in-front"))
      facts.lifecycle.heartbeat = { askedMs: [125000, 95000], windows, inFrontBy: focusLedger.at(-1) ?? null }
    }, false)

    await stage("BOUNDARY", async () => {
      const owner = await harness("/ownership", { hwnd: targetHwnd, cockpitHwnd })
      const capture = await harness("/capture", { hwnd: cockpitHwnd, cockpitHwnd, forced: false })
      const forcedCapture = await harness("/capture", { hwnd: cockpitHwnd, cockpitHwnd, forced: true })
      const target = await harness("/capture", { hwnd: targetHwnd, cockpitHwnd, forced: false })
      // Each probe must have answered; an unanswered probe is no measurement of the boundary.
      const answered = (item, key) => !!item && typeof item === "object" && !item.error && key in item
      if (!answered(owner, "targetOwned") || !answered(capture, "ok") || !answered(forcedCapture, "ok") || !answered(target, "ok")) fail("BOUNDARY_PROBE")
      facts.boundary = {
        targetOwned: owner?.targetOwned === true, foreignEntryRefused: owner?.foreignEntryRefused === true,
        // Control: the ownership check is exe-path equality and does not single
        // out the cockpit; an entry naming the cockpit's own exe accepts it.
        cockpitOwnExeEntryAccepted: owner?.realCockpitRefused === false,
        cockpitCapture: capture?.ok === true, cockpitCaptureCode: code(capture?.code), cockpitCapturePrefix: code(capture?.psClass),
        cockpitForcedCapture: forcedCapture?.ok === true, cockpitForcedCaptureCode: code(forcedCapture?.code), cockpitForcedCapturePrefix: code(forcedCapture?.psClass),
        targetCaptureOk: target?.ok === true, targetCaptureMethod: closed(target?.method, 16), targetCaptureRows: (target?.rows || []).length, targetRawDeleted: target?.deleted === true,
        forcedVariant: await harness("/variant"),
      }
      if (facts.boundary.cockpitCapture || facts.boundary.cockpitForcedCapture) fail("COCKPIT_CAPTURABLE")
      step("boundary", { cockpitCapture: facts.boundary.cockpitCapture, cockpitCaptureCode: facts.boundary.cockpitCaptureCode, cockpitForcedCapture: facts.boundary.cockpitForcedCapture, targetCaptureOk: facts.boundary.targetCaptureOk })
    }, false)

    await stage("ARRANGE", async () => {
      await arrange()
      if (!T || !TC || !P || !R) fail("GEOMETRY")
      facts.cockpit.arranged = await measureCockpit("arranged")
      const points = guardPoints(TC, P, R)
      guardClasses = points; geometryReady = true
      const meaning = { both: "on the cockpit and inside the registered rect", phys_only: "on the cockpit, outside the registered rect", reg_only: "off the cockpit, inside the registered rect", clear: "off the cockpit, outside the registered rect" }
      const probes = Object.keys(points).filter(key => points[key]).map(key => ({ label: key === "physOnly" ? "phys_only" : key === "regOnly" ? "reg_only" : key, x: points[key].x, y: points[key].y }))
      const results = await guardProbe(probes)
      facts.guard = results.map(row => {
        const point = { x: row.x, y: row.y }, on = inside(P, point)
        return { label: closed(row.label, 32), meaning: meaning[row.label] || null, registered: inside(R, point), physical: on, targetClient: inside(TC, point), hit: closed(row.hit, 16), denied: row.denied === true, code: code(row.code),
          verdict: on ? (row.denied ? "deny-correct" : "allow-false") : (row.denied ? "deny-false" : "allow-correct") }
      })
      facts.arrangement.classes = Object.fromEntries(Object.keys(points).map(key => [key, points[key] ? points[key].score : null]))
      facts.arrangement.geometry = { target: T, targetClient: TC, cockpitPhysical: P, registered: R, clientOffset: { x: TC.x - T.x, y: TC.y - T.y }, pageRectCss: page?.rect ?? null, pageRectPhysical: page ? toPhysical(page.rect, page.devicePixelRatio) : null, pageDevicePixelRatio: page?.devicePixelRatio ?? null, windowApiRect: apiRect ?? null, osScale }
      step("arrange", { classes: facts.arrangement.classes, guard: facts.guard.map(row => `${row.label}:${row.verdict}`) })
    }, false)

    // ------------------------------------------------------------------ TASKS
    const SIZES = [[360, 300], [300, 240], [240, 180], [200, 150], [160, 120]]
    const registeredNow = () => R || Rlast
    const insideSlot = () => centreSlot(inter(inter(registeredNow(), TC), T), SIZES)
    const outsideSlot = () => findSlot(TC, [registeredNow(), P], SIZES, Math.round(area(T) * 0.055))
    const slot = { inside: geometryReady ? insideSlot() : null, outside: geometryReady ? outsideSlot() : null }
    // "Not applicable" is only claimed when the layout was measured and has
    // no such point; without a measured layout the scenario is simply not executed.
    const cannotPlace = key => geometryReady && !slot[key]
    facts.arrangement.slots = { measured: geometryReady, insideRegistered: !!slot.inside, outsideRegistered: !!slot.outside, inside: slot.inside, outside: slot.outside }
    const showForeignInside = async () => { await fixtureCmd("target", "activate"); await sleep(200); hookArgs.foreign = slot.inside; await fixtureCmd("foreign", `show:${slot.inside.x},${slot.inside.y},${slot.inside.width},${slot.inside.height}`) }
    // Predictions are written from the product source before the run. On the
    // reviewed head the registered rect is the physical cockpit rectangle, so
    // the classes "on the cockpit but outside the registration" and the
    // reverse exist only in the band the target window's own frame leaves
    // between the click guard's point (window origin + client point) and the
    // point the input lands on (client origin + client point).
    // Two arrangements put the product's own cockpit window in front of the
    // target, which the product never does by itself (it activates the target
    // before it captures or clicks):
    //   inFront: the cockpit is made topmost for this one task, so it stays in
    //            front and in the captured frames although the target is
    //            activated; the style is taken off again right after the task.
    //   focused: the cockpit is focused through the product's own browser API,
    //            as after the user's last use of it (the product's default: not
    //            topmost, so the product's activation puts the target in front).
    const inFront = { before: async () => { await raiseCockpit({ keepTopmost: true }) }, after: () => cockpitTopmost(false) }
    const plan = [
      { id: "g-both", kind: "both", predicted: "refused by the click guard before any input: guard point and landing on the cockpit" },
      { id: "d-pw-cockpit-over", kind: "describe", arrange: inFront.before, after: inFront.after, predicted: "ok; target render frame; the cockpit's occluder row counted as self-UI; target text read; no cockpit text" },
      { id: "d-fb-cockpit-over", kind: "describe", forced: true, arrange: inFront.before, after: inFront.after, predicted: "the frame contains the cockpit; no screen text returned" },
      { id: "d-fb-clean", kind: "describe", forced: true, predicted: "partial (screen capture, no occluder); no screen text returned" },
      { id: "d-fb-foreign-inside", kind: "describe", forced: true, arrange: showForeignInside, after: () => cleanupWindows(), skipIf: cannotPlace("inside"), skipReason: "na:no-slot-inside-registered-rect",
        predicted: "occluded by the foreign row; no screen text returned" },
      // The three click paths with own UI in a frame or in front deliver their
      // click through the product's own input script, so that "delivered" is a
      // reading and not a property of the injector mode (48926282587 ran them
      // with the recording injector and could not have read a delivery).
      { id: "c-fb-cockpit-topmost", kind: "clear", injectorMode: "real", forced: true, arrange: inFront.before, after: inFront.after, predicted: "no pause; the cockpit's rows counted as self-UI in every frame; the click is delivered" },
      { id: "c-fb-cockpit-over", kind: "clear", injectorMode: "real", forced: true, hook: "/hook/raise-cockpit", keepTopmost: true, arrange: focused, after: () => cockpitTopmost(false), predicted: "no pause although the frame after the click contains the cockpit: its change is self-UI; the click is delivered" },
      { id: "c-pw-cockpit-over", kind: "clear", injectorMode: "real", hook: "/hook/raise-cockpit", arrange: focused, after: () => cockpitTopmost(false), predicted: "no pause: the default capture path renders the target itself, so its frames show no cockpit row; if the cockpit is the foreground window when the frame after the click is read, the product's own foreground recovery for the executable that hosts its UI puts the target in front again without a confirmation; the click is delivered" },
      { id: "c-fb-foreign-outside", kind: "clear", forced: true, hook: "/hook/foreign-show",
        arrange: async () => { hookArgs.foreign = slot.outside }, after: () => cleanupWindows(), skipIf: cannotPlace("outside"), skipReason: "na:no-slot-outside-registered-rect",
        predicted: "pause; one confirmation (denied)" },
      { id: "c-fb-foreign-inside", kind: "clear", forced: true, hook: "/hook/foreign-show",
        arrange: async () => { hookArgs.foreign = slot.inside }, after: () => cleanupWindows(), skipIf: cannotPlace("inside"), skipReason: "na:no-slot-inside-registered-rect",
        predicted: "pause; one confirmation (denied): a foreign window inside the registered rect is an unexplained occluder" },
      // A foreign window whose rect is the registered rect itself. The proof
      // matches the capture's occluder rows to the registration by geometry
      // alone (an overlap of at least 0.85), so by code reading this row is
      // counted as self-UI although it is not ours; measured, not assumed.
      { id: "c-fb-foreign-coincident", kind: "clear", forced: true, hook: "/hook/foreign-show",
        arrange: async () => { if (!R) throw coded("GEOMETRY"); hookArgs.foreign = { ...R } }, after: () => cleanupWindows(),
        predicted: "by code reading NO pause: the foreign row coincides with the registration and is counted as self-UI; the click is delivered" },
      { id: "c-fb-modal-inside", kind: "clear", forced: true, hook: "/hook/modal",
        arrange: async () => { hookArgs.modal = slot.inside }, after: () => cleanupWindows(), skipIf: cannotPlace("inside"), skipReason: "na:no-slot-inside-registered-rect",
        predicted: "pause; one confirmation (denied)" },
      { id: "c-pw-foreign-active", kind: "clear", hook: "/hook/foreign-show-active",
        arrange: async () => { hookArgs.foreign = slot.outside }, after: () => cleanupWindows(), skipIf: cannotPlace("outside"), skipReason: "na:no-slot-outside-registered-rect",
        predicted: "pause; one confirmation (denied)" },
      { id: "c-fb-repaint", kind: "clear", forced: true, hook: "/hook/repaint", after: () => fixtureCmd("target", "repaint"), predicted: "no pause" },
      { id: "r-pw-cockpit-focused", kind: "clear", injectorMode: "real", arrange: focused, predicted: "delivered; the target is raised above the cockpit" },
      { id: "r-fb-clear", kind: "clear", injectorMode: "real", forced: true, arrange: focused, predicted: "delivered; the target is raised above the cockpit" },
      { id: "g-regonly", kind: "regOnly", skipIf: geometryReady && !guardClasses?.regOnly, skipReason: "na:no-point-off-the-cockpit-whose-guard-point-is-inside-the-registration", predicted: "by code reading NOT delivered: the click guard denies it although the landing is clear of the cockpit" },
      { id: "g-physonly", kind: "physOnly", injectorMode: "real", skipIf: geometryReady && !guardClasses?.physOnly, skipReason: "na:no-point-on-the-cockpit-whose-guard-point-is-outside-the-registration", predicted: "by code reading the click guard lets it through and the product's own input script refuses the landing" },
    ]
    for (const spec of plan) {
      if (Date.now() > deadline) { facts.tasks.push({ id: spec.id, skipped: "deadline" }); continue }
      // Without a measured layout no scenario was arranged; that is "not executed", never "not applicable".
      if (!geometryReady) { facts.tasks.push({ id: spec.id, forced: spec.forced === true, injector: spec.injectorMode === "real" ? "real" : "recorder", predicted: spec.predicted, skipped: "no-measured-layout" }); continue }
      if (spec.skipIf === true) { facts.tasks.push({ id: spec.id, forced: spec.forced === true, injector: spec.injectorMode === "real" ? "real" : "recorder", predicted: spec.predicted, skipped: spec.skipReason }); writeReceipt(); continue }
      await stage(`TASK:${spec.id}`, async () => {
        await arrange()
        await spec.arrange?.()
        await sleep(250)
        // A scenario with no such point on this layout is recorded as skipped by the task row itself.
        // What an arrangement changed is undone also when the task was skipped.
        try { await runTask(spec) } finally { await spec.after?.() }
      }, false)
    }
    // How the cockpit was put in front for the "focused" arrangements.
    facts.arrangement.focused = { times: focusLedger.length, by: focusLedger.reduce((out, row) => { out[row.by] = (out[row.by] || 0) + 1; return out }, {}), inFrontEveryTime: focusLedger.length > 0 && focusLedger.every(row => row.above === true), methods: [...new Set(focusLedger.map(row => row.method).filter(Boolean))] }

    // --------------------------------------------------------------- LIFECYCLE
    // A gap task asks the product's executor for a click at a point on the
    // cockpit. "real" makes the question physical: every click the executor
    // passes goes to the product's own input script, whose landing check
    // refuses every window but the fictional target.
    const GAP = { kind: "both", injectorMode: "real" }
    /** One click aimed at a point on the cockpit while the registration may be
     * absent. "default": the cockpit is brought in front without becoming
     * topmost, as the user's last use of it leaves it; the product may raise
     * the target again before the click. "topmost": it is kept topmost, so it
     * is in front when the click is made whatever the product does; the style
     * is taken off again after the task. Whether nothing was registered when
     * the task started is read, not assumed. */
    async function gapTask(stageKey, spec, arrangement, readRows) {
      const before = await readRows()
      const raised = arrangement === "topmost" ? await raiseCockpit({ keepTopmost: true }) : await raiseCockpit()
      await sleep(400)
      let row = null
      try { row = await runTask(spec) } finally { if (arrangement === "topmost") await cockpitTopmost(false) }
      const after = await readRows()
      const life = (facts.lifecycle[stageKey] ||= {})
      ;(life.gapClicks ||= []).push({ id: spec.id, arrangement, raised: raised ? { method: raised.method, above: raised.above, topmost: raised.topmost, foregroundUnchanged: raised.foregroundUnchanged } : null,
        registeredRowsBefore: Array.isArray(before) ? before.length : null, registeredRowsAtTaskStart: row?.result?.trustedBefore ?? null, registeredRowsAfter: Array.isArray(after) ? after.length : null })
      return row
    }
    // The times of one registration gap, counted from the event: the last
    // reading without the registration and the first one with it again. A
    // recovery time is an upper bound between the two.
    const gapClock = () => {
      const c = { lastAbsentAt: null, firstPresentAgainAt: null }
      // One reading of the registry: its rows, and the gap's two times.
      const read = async () => {
        const rows = await regRows()
        if (!Array.isArray(rows)) return null
        const now = Date.now()
        if (cockpitRow(rows)) { if (c.lastAbsentAt !== null && c.firstPresentAgainAt === null) c.firstPresentAgainAt = now }
        else c.lastAbsentAt = now
        return rows
      }
      return { c, read }
    }
    const recoveryOf = (c, interrupted, restoredAt, eventAt) => ({
      recoveredByItself: interrupted ? c.firstPresentAgainAt !== null || restoredAt !== null : null,
      recoveryMs: interrupted && (c.firstPresentAgainAt ?? restoredAt) !== null ? (c.firstPresentAgainAt ?? restoredAt) - eventAt : null,
      gapLastedAtLeastMs: interrupted && c.lastAbsentAt !== null ? c.lastAbsentAt - eventAt : null,
      // Seen with the registration again and without it once more after that.
      absentAgainAfterARecovery: interrupted && c.firstPresentAgainAt !== null && c.lastAbsentAt > c.firstPresentAgainAt,
    })
    /** The registration at the start of a lifecycle stage. A continuity
     * observation needs a registration that exists right before the event. When
     * the covered page's heartbeat has not brought it back yet, that return is
     * waited for and recorded; nothing of this driver registers the cockpit. */
    async function registrationAtStageStart() {
      const rows = await regRows()
      const absent = Array.isArray(rows) && !cockpitRow(rows)
      let waited = null
      if (absent) {
        const back = await waitRegistration(state => !!cockpitRow(state.registry), 95000)
        waited = { backByItself: back.ok, ms: back.ms }
        if (!back.ok) return { present: false, waited }
      }
      await refreshRegistration()
      return { present: !!R, waited }
    }
    await stage("LIFECYCLE:CLOSE", async () => {
      await arrange()
      if (!P) throw coded("GEOMETRY")
      await harness("/mark", {})
      const startedAt = Date.now()
      // A missing reply is a recorded fact, not a stop: the hidden frame, the
      // registry rows and the windows are measured either way.
      const answer = await cockpitMessage("cockpit.close").then(value => value, error => ({ ok: false, error: errorName(error) }))
      const hidden = await poll(async () => { const state = await harness("/state?prune=0"); return (state?.framesSince || []).some(row => row.dir === "in" && row.hidden === true) ? state : null }, 10000)
      const hiddenAt = Date.now()
      await sleep(400)
      const rows = await regRows()
      const snapshot = await zsnap()
      const probe = await guardProbe([{ label: "old_center", x: Math.round(P.x + P.width / 2), y: Math.round(P.y + P.height / 2) }])
      facts.lifecycle.close = { messageOk: answer?.ok === true, replyError: answer?.error || null, hiddenLatencyMs: hidden ? hiddenAt - startedAt : null, registryRowsAfter: Array.isArray(rows) ? rows.length : null,
        cockpitWindowsAfter: snapshot?.cockpitCandidates ?? null, guardAtOldCentre: { denied: probe[0]?.denied === true, hit: closed(probe[0]?.hit, 16) } }
      const describe = await runTask({ id: "d-pw-after-close", kind: "describe", predicted: "ok; no cockpit exists" })
      facts.lifecycle.close.describeAfterClose = { success: describe.result?.success === true, method: describe.result?.steps?.[0]?.method }
      R = null
      cockpitHwnd = 0
    }, false)
    await stage("LIFECYCLE:REOPEN", async () => {
      const opened = await openCockpit()
      const measured = await measureCockpit("reopen")
      facts.lifecycle.reopen = { opened: opened.opened, openLatencyMs: opened.ms, registrationLatencyMs: measured.registrationLatencyMs, registered: measured.registered, coversPhysical: measured.coversPhysical }
      if (!measured.registered) throw coded("REOPEN_UNREGISTERED")
      await placeCockpit(P0)
      facts.cockpit.reopened = await measureCockpit("reopened-placed")
    }, false)
    await stage("LIFECYCLE:PEER_CLOSE", async () => {
      await arrange()
      if (!P) throw coded("GEOMETRY")
      const atStart = await registrationAtStageStart()
      if (!atStart.present) { facts.lifecycle.peerClose = { registeredAtStageStart: false, waitedForRegistrationAtStart: atStart.waited }; throw coded("REGISTRATION_ABSENT") }
      // The product's own arrangement, made before the event so that nothing
      // of this driver touches the cockpit while the registration is gone:
      // its window is in front of the target and not topmost, as after the
      // user's last use of it.
      await focused()
      await harness("/mark", {})
      const before = await regRows()
      const peer = await peerCycle()
      // Every time below counts from the moment the other connection was gone.
      const eventAt = Date.now()
      await sleep(700)
      const clock = gapClock(), readRows = clock.read
      const rowsAfter = await readRows()
      const rightAfterMs = Date.now() - eventAt
      const snapshot = await zsnap()
      const interrupted = !!cockpitRow(before) && Array.isArray(rowsAfter) && !cockpitRow(rowsAfter)
      // While nothing is registered: does the click guard still deny a point on the cockpit?
      const probe = interrupted ? await guardProbe([{ label: "lapse", x: Math.round(R.x + R.width / 2), y: Math.round(R.y + R.height / 2) }]) : null
      const connectionWindow = await harness("/state?prune=0")
      facts.lifecycle.peerClose = { peerChallenged: peer.challenged, peerAccepted: peer.accepted, peerClosed: peer.closed, peerAnswers: peer.answers, registeredBefore: Array.isArray(before) ? before.length : null,
        // Whether the registration was already there when the stage began, or the covered page's next heartbeat had to bring it back first.
        registeredAtStageStart: atStart.waited === null, waitedForRegistrationAtStart: atStart.waited,
        registeredRightAfter: Array.isArray(rowsAfter) ? rowsAfter.length : null, rightAfterMs, interrupted, cockpitStillDisplayed: !!snapshot?.cockpit, cockpitAboveTargetRightAfter: snapshot?.cockpitAbove ?? null,
        guardAtCockpitCentreDuringGap: probe ? { denied: probe[0]?.denied === true, hit: closed(probe[0]?.hit, 16) } : null,
        // The companion's own connection events from just before the peer connected: what closed, and in which order.
        events: eventRows(connectionWindow?.connectionsSince), gapClicks: [] }
      // The tasks start at once: the page's next heartbeat can register the
      // cockpit again at any moment of its period. Whether each click was
      // still made during the gap is recorded, not assumed.
      await gapTask("peerClose", { id: "g-gap-peer", ...GAP, predicted: "by code reading: the peer's close emptied the registry, so the guard does not deny unless a heartbeat registered the cockpit again first" }, "default", readRows)
      await gapTask("peerClose", { id: "g-gap-peer-topmost", ...GAP, predicted: "by code reading: with nothing registered the guard lets the point through; the input script's landing check refuses it because the window there is the cockpit" }, "topmost", readRows)
      // No open, focus or close call is made before this reading.
      const restored = await waitRegistration(state => !!cockpitRow(state.registry), 80000)
      const restoredAt = Date.now()
      await readRows()
      R = toRect(cockpitRow(restored.state?.registry))
      Object.assign(facts.lifecycle.peerClose, recoveryOf(clock.c, interrupted, restored.ok ? restoredAt : null, eventAt), { restoredAfterMs: restored.ok ? restored.ms : null })
    }, false)
    await stage("LIFECYCLE:EXPIRY", async () => {
      await cleanupWindows()
      await fixtureCmd("target", "activate")
      await sleep(250)
      await refreshRegistration(); await physicalCockpit(); await targetGeometry()
      if (!cockpitClient || cockpitClient.closed) await attachCockpit()
      if (!cockpitClient) throw coded("COCKPIT_PAGE")
      if (!P) throw coded("GEOMETRY")
      const atStart = await registrationAtStageStart()
      if (!atStart.present) { facts.lifecycle.expiry = { registeredAtStageStart: false, waitedForRegistrationAtStart: atStart.waited }; throw coded("REGISTRATION_ABSENT") }
      // In front and not topmost before the page is frozen: nothing of this
      // driver touches the cockpit during the gap that follows.
      await focused()
      const rowsBeforeFreeze = await regRows()
      await cockpitClient.call("Page.setWebLifecycleState", { state: "frozen" }, 8000)
      await harness("/mark", {})
      const startedAt = Date.now()
      await sleep(95000)
      // Read strictly without pruning first: the expired row itself.
      const stale = await harness("/state?prune=0")
      const probe = await guardProbe([{ label: "lapse", x: Math.round(R.x + R.width / 2), y: Math.round(R.y + R.height / 2) }])
      const snapshot = await zsnap()
      const rows = await regRows()
      const expired = Array.isArray(rows) && rows.length === 0
      const clock = gapClock(), readRows = clock.read
      const rowsAtGap = await readRows()
      facts.lifecycle.expiry = { frozenMs: Date.now() - startedAt, registeredBeforeFreeze: Array.isArray(rowsBeforeFreeze) ? rowsBeforeFreeze.length : null,
        registeredAtStageStart: atStart.waited === null, waitedForRegistrationAtStart: atStart.waited,
        registrationFramesWhileFrozen: ((stale?.framesSince || []).filter(row => row.dir === "in" && row.surface === "cockpit")).length,
        staleGuardProbeBeforePrune: closed(stale?.guardProbe, 16), staleRowStillDeniesBeforePrune: probe[0]?.denied === true, expired, interrupted: expired, cockpitStillDisplayed: !!snapshot?.cockpit, gapClicks: [] }
      await gapTask("expiry", { id: "g-gap-expired", ...GAP, predicted: "by code reading: the expired row is gone, so the guard does not deny" }, "default", readRows)
      await gapTask("expiry", { id: "g-gap-expired-topmost", ...GAP, predicted: "by code reading: with nothing registered the guard lets the point through; the input script's landing check refuses it because the window there is the cockpit" }, "topmost", readRows)
      // The page is active again: this removes the cause (the freeze); it is no open, focus or close call.
      const activeAgainAt = Date.now()
      try { await cockpitClient.call("Page.setWebLifecycleState", { state: "active" }, 8000) } catch { /* page gone */ }
      const restored = await waitRegistration(state => !!cockpitRow(state.registry), 80000)
      const restoredAt = Date.now()
      await readRows()
      R = toRect(cockpitRow(restored.state?.registry))
      facts.lifecycle.expiry.recoveredOnceActive = expired ? restored.ok : null
      facts.lifecycle.expiry.recoveryMs = expired && restored.ok ? restoredAt - activeAgainAt : null
      // The gap was first read 95 s after the freeze began (the product's time to live is 90 s); this is the last reading, after that, which still had no registration.
      facts.lifecycle.expiry.gapStillAbsentAtMsAfterFreeze = expired && clock.c.lastAbsentAt !== null ? clock.c.lastAbsentAt - startedAt : null
      facts.lifecycle.expiry.restoredAfterMs = restored.ok ? restored.ms : null
    }, false)
    await stage("LIFECYCLE:WORKER_RESTART", async () => {
      await cleanupWindows()
      await fixtureCmd("target", "activate")
      await sleep(250)
      await refreshRegistration(); await physicalCockpit(); await targetGeometry()
      if (!P) throw coded("GEOMETRY")
      const atStart = await registrationAtStageStart()
      if (!atStart.present) { facts.lifecycle.workerRestart = { registeredAtStageStart: false, waitedForRegistrationAtStart: atStart.waited }; throw coded("REGISTRATION_ABSENT") }
      // In front and not topmost before the worker is stopped: nothing of this
      // driver touches the cockpit during the gap that follows.
      await focused()
      const before = await regRows()
      await harness("/mark", {})
      const stop = await stopWorker()
      // Every time below counts from the moment the worker was stopped.
      const eventAt = Date.now()
      if (!stop.stopped) { facts.lifecycle.workerRestart = { stop }; throw coded("WORKER_STOP") }
      await sleep(700)
      const clock = gapClock(), readRows = clock.read
      const rowsRightAfter = await readRows()
      const rightAfterMs = Date.now() - eventAt
      await sleep(Math.max(0, 100000 - rightAfterMs))
      const state = await harness("/state?prune=1")
      if (Array.isArray(state?.registry) && !cockpitRow(state.registry)) clock.c.lastAbsentAt = Date.now()
      const frames = (state?.framesSince || []).filter(row => row.dir === "in" && row.surface === "cockpit")
      const connections = state?.connectionsSince || []
      const snapshot = await zsnap()
      const interrupted = !!cockpitRow(before) && Array.isArray(rowsRightAfter) && !cockpitRow(rowsRightAfter)
      const probe = await guardProbe([{ label: "lapse", x: Math.round(R.x + R.width / 2), y: Math.round(R.y + R.height / 2) }])
      facts.lifecycle.workerRestart = { stop, waitedMs: Date.now() - eventAt, registeredBefore: Array.isArray(before) ? before.length : null, registeredRightAfter: Array.isArray(rowsRightAfter) ? rowsRightAfter.length : null,
        registeredAtStageStart: atStart.waited === null, waitedForRegistrationAtStart: atStart.waited,
        rightAfterMs, interrupted, registrationFramesAfter: frames.filter(row => !row.hidden).length, hiddenFrames: frames.filter(row => row.hidden).length,
        closes: connections.filter(row => row.ev === "close").length, workerReconnects: connections.filter(row => row.ev === "out:connected").length,
        // The companion's own connection events since just before the stop: every close and reconnect of the window, in order.
        events: eventRows(connections),
        cleared: Array.isArray(state?.registry) && state.registry.length === 0, cockpitStillDisplayed: !!snapshot?.cockpit,
        guardAtCockpitCentreDuringGap: { denied: probe[0]?.denied === true, hit: closed(probe[0]?.hit, 16) }, gapClicks: [] }
      await gapTask("workerRestart", { id: "g-gap-worker", ...GAP, predicted: "by code reading: the new worker owns no window, so the page's heartbeats are refused and nothing is registered until the next open" }, "default", readRows)
      await gapTask("workerRestart", { id: "g-gap-worker-topmost", ...GAP, predicted: "by code reading: with nothing registered the guard lets the point through; the input script's landing check refuses it because the window there is the cockpit" }, "topmost", readRows)
      // The worker is talked to again only once it is listed by itself (the
      // cockpit page's heartbeat wakes it). It is never woken by opening one
      // of the product's pages: that would add a tab and focus the parked window.
      const listedAgain = await poll(() => workerListed(), 60000)
      facts.lifecycle.workerRestart.workerListedByItself = !!listedAgain
      const reconnected = listedAgain ? await connectWorker({ wake: false }) : null
      facts.lifecycle.workerRestart.workerFoundAgain = !!reconnected
      // The last reading before any call that could register the cockpit again.
      // Nothing of the driver could have registered the cockpit between the
      // stop and this reading. When it is back, the gap ended somewhere
      // between the last reading without it and this one.
      const rowsBeforeAnyCall = await readRows()
      const backAt = Date.now()
      const backOnItsOwn = Array.isArray(rowsBeforeAnyCall) && !!cockpitRow(rowsBeforeAnyCall)
      Object.assign(facts.lifecycle.workerRestart, recoveryOf(clock.c, interrupted, backOnItsOwn ? backAt : null, eventAt))
      if (reconnected) {
        await openCockpit()
        // Up to 80 s: a covered page may space its heartbeat further apart than its 30 s.
        const restored = await waitRegistration(state => !!cockpitRow(state.registry), 80000)
        R = toRect(cockpitRow(restored.state?.registry))
        facts.lifecycle.workerRestart.restoredByOpenAfterMs = restored.ok ? restored.ms : null
        facts.lifecycle.workerRestart.restoredAtMsAfterStop = restored.ok ? Date.now() - eventAt : null
        await placeCockpit(P0)
        facts.cockpit.afterWorkerRestart = await measureCockpit("after-worker-restart")
      }
    }, false)
    await stage("LIFECYCLE:RECONNECT", async () => {
      await cleanupWindows()
      if (!R) { const back = await waitRegistration(state => !!cockpitRow(state.registry), 40000); if (!back.ok) throw coded("REGISTRATION"); R = toRect(cockpitRow(back.state.registry)) }
      await refreshRegistration(); await physicalCockpit(); await pageMetrics(); await targetGeometry()
      if (!P || !R) throw coded("GEOMETRY")
      facts.leftovers.beforeReconnect = await leftovers()
      const startedAt = Date.now()
      await stopCompanion()
      const restartedAt = Date.now()
      if (!(await startCompanion())) throw coded("DAEMON_RESTART")
      await harness("/mark", {})
      const connected = await waitRegistration(state => (state.connectionsSince || []).some(row => row.ev === "out:connected"), 150000)
      const registered = await waitRegistration(state => !!cockpitRow(state.registry), 45000)
      const row = cockpitRow(registered.state?.registry) || null
      await pageMetrics()
      facts.lifecycle.reconnect = { restarted: true, restartMs: restartedAt - startedAt, reconnectLatencyMs: connected.ok ? connected.ms : null, registrationLatencyMs: registered.ok ? registered.ms : null,
        registered: registered.ok,
        equalsPageCss: row && page ? near(toRect(row), page.rect, 1) : null,
        equalsPagePhysical: row && page && typeof row.scale === "number" ? near(toRect(row), toPhysical(page.rect, page.devicePixelRatio), PHYSICAL_TOLERANCE) : null,
        registeredRect: row ? toRect(row) : null, pageRectPhysical: page ? toPhysical(page.rect, page.devicePixelRatio) : null, physical: P ? { ...P } : null,
        republishedOnConnect: ((registered.state?.framesSince || []).filter(item => item.dir === "in" && item.surface === "cockpit" && !item.hidden)).length >= 1 }
    }, false)

    // --------------------------------------------------------------- LEFTOVERS
    await stage("LEFTOVERS", async () => {
      facts.leftovers.current = await leftovers(); facts.leftovers.walk = facts.leftovers.current.walk; facts.leftovers.harness = facts.leftovers.current.harness
      // The session's scale once more at the very end: a display change that Windows reverted during the run shows here.
      const end = await winctl("list")
      const endDpi = Number(end?.dpi) || 0
      facts.display.readBackEnd = { dpi: endDpi || null, desktopWindowDpi: Number(end?.desktopWindowDpi) || null, deviceCapsDpi: Number(end?.deviceCapsDpi) || null, screen: Array.isArray(end?.screen) ? end.screen : null, matchesRequest: endDpi > 0 && Math.round((endDpi / 96) * 100) === SCALE }
      // Every connection event of the restarted companion's life (the first companion's ended with its process), by name and time.
      const whole = await harness("/state?prune=0")
      const timeline = eventRows(whole?.connections)
      facts.timeline = { pid: Number.isSafeInteger(whole?.pid) ? whole.pid : null, nowMs: Number.isSafeInteger(whole?.now) ? whole.now : null, events: timeline.length,
        byName: timeline.reduce((out, row) => { out[row.ev] = (out[row.ev] || 0) + 1; return out }, {}),
        // The events in compact form; at is the harness clock in ms since this companion started.
        rows: timeline }
    }, false)
  } catch (error) {
    const value = errorName(error)
    if (!facts.codes.includes(value)) facts.codes.push(value)
    facts.stageFailures.push({ stage: facts.stage, code: value, fatal: true })
    step("stopped", { code: value })
  } finally {
    try { await cleanupWindows() } catch { /* owned */ }
    try { if (worker && !worker.closed && cockpitWindowId) await cockpitMessage("cockpit.close") } catch { /* owned */ }
    facts.companion.logBytes = daemonLog.length
    for (const client of clients) { try { client.abort() } catch { /* closed */ } }
    try { await stopCompanion() } catch { /* owned */ }
    // A child whose spawn failed has no handle of ours to signal.
    for (const child of [...children].reverse()) {
      if (child.spawnFailed || child.exitCode !== null) continue
      try { child.kill() } catch { /* gone */ }
      await Promise.race([new Promise(resolve => child.once("exit", resolve)), sleep(10000)])
    }
    try { server?.closeAllConnections?.() } catch { /* none */ }
    try { server?.close() } catch { /* none */ }
    facts.env.profileDataDirExistedAfter = profileDataDir ? fs.existsSync(profileDataDir) : null
    try { assess() } catch (error) { facts.expectations.push({ id: "assess", should: "expectations computed", observed: null, holds: null, status: "not-executed", error: errorName(error) }) }
    facts.outcome = facts.stageFailures.some(item => item.fatal) ? "STOPPED" : "COMPLETE"
    facts.finishedAt = new Date().toISOString()
    // 0 only when every stage ran and every expectation holds (or is not applicable on a measured layout).
    // 2 stopped, 3 ran to the end with a failed stage, 1 ran to the end with an expectation that does not hold or did not execute.
    facts.exitCode = facts.outcome !== "COMPLETE" ? 2 : facts.stageFailures.length ? 3 : (facts.summary?.doNotHold?.length || facts.summary?.notExecuted?.length) ? 1 : 0
    writeReceipt()
    process.stdout.write(`IND1082 ${facts.outcome} mode=${facts.mode} scale=${SCALE} exit=${facts.exitCode} codes=${facts.codes.join(",") || "none"} expectations=${facts.summary?.expectations ?? "?"} hold=${facts.summary?.hold ?? "?"} doNotHold=${(facts.summary?.doNotHold || []).join(",") || "none"} notExecuted=${(facts.summary?.notExecuted || []).join(",") || "none"} notApplicable=${(facts.summary?.notApplicable || []).join(",") || "none"}\n`)
    try { fs.rmSync(owned, { recursive: true, force: true }) } catch { /* owned temp */ }
    process.exitCode = facts.exitCode
  }
}
