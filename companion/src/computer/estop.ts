import { logger } from "../logger"
// Emergency-stop preflight + flag paths (WP2, plan §E.6).
//
// Three abort channels:
//   1. PS resident hotkey helper (computer-estop.ps1, Ctrl+Alt+End) writes
//      %TEMP%/cmspark-computer/estop.flag on press — the executor's abortCheck
//      polls for the file, and computer-input.ps1 checks it mid-type
//      (-StopFile) so a long type batch stops between characters.
//   2. Panel WS abort (computer.task.abort) — the server's task registry,
//      polled by the same abortCheck.
//   3. Budget exhaustion — already in-executor (BUDGET_DENIED re-L2).
//
// Preflight (fail-closed): a computer task may ONLY start while the hotkey
// helper is alive — ready.json must parse, hotkeyOk must be true, and the
// heartbeat must be fresher than ESTOP_HEARTBEAT_MAX_AGE_MS. Otherwise the
// server refuses with EMERGENCY_STOP_UNAVAILABLE: an injection loop with no
// working kill switch must never start.

import { spawn } from "child_process"
import * as fs from "fs"
import * as os from "os"
import * as path from "path"
import { resolveWinScript } from "../host-use/win/powershell"
import { computerTempDir } from "./win-adapters"

/** fs surface the preflight needs (injectable for unit tests). */
export interface EstopFsLike {
  readFileSync(p: string, enc: "utf8"): string
  existsSync(p: string): boolean
  rmSync(p: string, opts?: { force?: boolean }): unknown
}

/** Optional process liveness probe (injectable for tests). */
export type EstopProcessAlive = (pid: number) => boolean

export interface EstopReadyFile {
  pid?: number
  hotkeyOk?: boolean
  /** epoch ms of the helper's last heartbeat write. */
  heartbeat?: number
}

export interface EstopStatus {
  ok: boolean
  reason?: string
  ready?: EstopReadyFile
}

export interface EstopCheckDeps {
  fs?: EstopFsLike
  now?: () => number
  /** Override the cmspark-computer temp dir (tests). */
  dir?: string
  maxAgeMs?: number
  /** Return true if the helper PID is still a live process. */
  isProcessAlive?: EstopProcessAlive
}

export const ESTOP_HEARTBEAT_MAX_AGE_MS = 3000

export function estopReadyPath(dir?: string): string {
  return path.join(dir ?? computerTempDir(), "estop-ready.json")
}

export function estopFlagPath(dir?: string): string {
  return path.join(dir ?? computerTempDir(), "estop.flag")
}

function fsOf(deps: EstopCheckDeps): EstopFsLike {
  return deps.fs ?? (fs as unknown as EstopFsLike)
}

function defaultIsProcessAlive(pid: number): boolean {
  if (!Number.isFinite(pid) || pid <= 0) return false
  try {
    // signal 0 = existence check; throws ESRCH if gone (Windows too on Node)
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

/** Remove ready.json tombstone left by a killed helper (finally may not run). */
export function clearEstopReady(deps: EstopCheckDeps = {}): void {
  try {
    fsOf(deps).rmSync(estopReadyPath(deps.dir), { force: true })
  } catch {
    /* best-effort */
  }
}

/** One-shot readiness check — never throws (a broken helper = NOT ready). */
export function checkEstopReady(deps: EstopCheckDeps = {}): EstopStatus {
  const f = fsOf(deps)
  const now = deps.now ?? (() => Date.now())
  const maxAge = deps.maxAgeMs ?? ESTOP_HEARTBEAT_MAX_AGE_MS
  const isAlive = deps.isProcessAlive ?? defaultIsProcessAlive
  let raw: string
  try {
    raw = f.readFileSync(estopReadyPath(deps.dir), "utf8")
  } catch {
    return { ok: false, reason: "estop helper ready file missing (helper not running)" }
  }
  let ready: EstopReadyFile
  try {
    ready = JSON.parse(raw) as EstopReadyFile
  } catch {
    return { ok: false, reason: "estop helper ready file is corrupt" }
  }
  if (ready.hotkeyOk !== true) {
    return { ok: false, reason: "estop helper reports hotkey registration failed", ready }
  }
  // Dead PID + leftover ready.json (kill -9 / taskkill) is the common "stale
  // for days" failure mode — surface it explicitly before age math.
  if (typeof ready.pid === "number" && !isAlive(ready.pid)) {
    return {
      ok: false,
      reason: `estop helper process not running (pid ${ready.pid} dead; ready.json is a tombstone)`,
      ready,
    }
  }
  const hb = typeof ready.heartbeat === "number" ? ready.heartbeat : 0
  const age = now() - hb
  if (age > maxAge) {
    return { ok: false, reason: `estop helper heartbeat stale (${age}ms > ${maxAge}ms)`, ready }
  }
  return { ok: true, ready }
}

/** Hotkey flag present = Ctrl+Alt+End was pressed since the last clear. */
export function consumeEstopFlag(deps: EstopCheckDeps = {}): boolean {
  try {
    return fsOf(deps).existsSync(estopFlagPath(deps.dir))
  } catch {
    return false
  }
}

/**
 * Clear the flag at task start — a STALE press (before this task) must never
 * abort a fresh run. The flag file's mere existence is the signal, so the
 * helper re-creates it on every press.
 */
export function clearEstopFlag(deps: EstopCheckDeps = {}): void {
  try {
    fsOf(deps).rmSync(estopFlagPath(deps.dir), { force: true })
  } catch {
    /* best-effort */
  }
}

/** The input and UIA scripts poll this same file before posting and during typing. */
export function requestEstopFlag(dir?: string): void {
  try { fs.writeFileSync(estopFlagPath(dir), "", { flag: "wx", mode: 0o600 }) }
  catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EEXIST") {
      logger.warn("computer.estop.flag_write_failed", { code: (err as NodeJS.ErrnoException).code })
    }
  }
}

/** Last spawn diagnostic (script missing / spawn error) for ensureEstopHelper reason. */
let lastSpawnDiag: string | undefined

export function getLastEstopSpawnDiag(): string | undefined {
  return lastSpawnDiag
}

/**
 * Closed lifecycle of the last helper this process spawned. The stderr text is
 * held only until it is reduced to a class; it is never logged and never put
 * on a refusal. A pid and a numeric exit code are not part of this report.
 */
export type EstopChildLife = "not-spawned" | "running" | "exit0" | "exit-nonzero" | "spawn-error"
export type EstopStdout = "silent" | "seen"
export type EstopTempAgreement = "same" | "differ"
export interface EstopChildObservation {
  life: EstopChildLife
  /** Present only for an injected observation. Production drops this before the refusal is built. */
  stderr?: string
  /** Injected. Production uses whether any helper in this wait wrote stdout, without keeping the bytes. */
  stdout?: EstopStdout
  /** Injected. Production compares the temp dir with TEMP and TMP and returns only same or differ. */
  temp?: EstopTempAgreement
  /** Injected. Production only checks whether the startup directory exists. */
  startupDir?: EstopStartupDir
}
export type EstopStartupDir = "present" | "absent"
interface EstopChildReport {
  life: EstopChildLife
  stderr: string
}
let childToken: object | null = null
let childReport: EstopChildReport = { life: "not-spawned", stderr: "" }
/** Any helper in the current wait wrote stdout. The bytes are not kept: the ready line names paths. */
let waitStdout = false
const STDERR_CAP = 2048

/** Consume one stdout chunk and remember only that it existed. */
export function observeEstopStdout(_chunk: Buffer | string): void {
  waitStdout = true
}

export function estopWaitStdout(): EstopStdout {
  return waitStdout ? "seen" : "silent"
}

/** Closed comparison. The directories themselves are not returned. */
export function estopTempAgreementOf(dir: string, temp: string | undefined, tmp: string | undefined, foldCase: boolean): EstopTempAgreement {
  const norm = (value: string | undefined) => {
    const text = typeof value === "string" ? value.replace(/[\\/]+$/, "") : ""
    return foldCase ? text.toLowerCase() : text
  }
  const agreed = [norm(dir), norm(temp), norm(tmp)]
  if (agreed.some(value => !value)) return "differ"
  return agreed[0] === agreed[1] && agreed[0] === agreed[2] ? "same" : "differ"
}

export function estopTempAgreement(): EstopTempAgreement {
  return estopTempAgreementOf(os.tmpdir(), process.env.TEMP, process.env.TMP, process.platform === "win32")
}

/** Whether the helper's startup directory exists. The path is not returned. */
export function estopStartupDirNow(): EstopStartupDir {
  try {
    return fs.existsSync(computerTempDir()) ? "present" : "absent"
  } catch {
    return "absent"
  }
}

export type EstopStderrClass = "add-type" | "join-path" | "new-item" | "empty" | "other"

/** Which fixed statement a helper's stderr names. The text is not returned. */
export function estopStderrClass(text: string): EstopStderrClass {
  const body = typeof text === "string" ? text : ""
  if (!body.trim()) return "empty"
  if (body.includes("Add-Type")) return "add-type"
  if (body.includes("Join-Path")) return "join-path"
  if (body.includes("New-Item")) return "new-item"
  return "other"
}

export function reduceEstopChild(
  report: EstopChildReport,
  event: { type: "stderr"; text: string } | { type: "exit"; code: number | null } | { type: "error" },
): EstopChildReport {
  if (event.type === "stderr") {
    if (report.stderr.length >= STDERR_CAP) return report
    return { ...report, stderr: (report.stderr + event.text).slice(0, STDERR_CAP) }
  }
  if (event.type === "exit") return { life: event.code === 0 ? "exit0" : "exit-nonzero", stderr: report.stderr }
  return { life: "spawn-error", stderr: report.stderr }
}

const ABSENCE_PHRASE: Record<string, string> = {
  "absent|running|silent|same|dir-absent": "estop marker absent after wait and child still running, stdout silent, temp same, startup dir absent",
  "absent|running|silent|same|dir-present": "estop marker absent after wait and child still running, stdout silent, temp same, startup dir present",
  "absent|running|silent|same": "estop marker absent after wait and child still running, stdout silent, temp same",
  "absent|running|silent|differ": "estop marker absent after wait and child still running, stdout silent, temp differ",
  "absent|running|seen|same": "estop marker absent after wait and child still running, stdout seen, temp same",
  "absent|running|seen|differ": "estop marker absent after wait and child still running, stdout seen, temp differ",
  "absent|running": "estop marker absent after wait and child still running",
  "absent|exit0": "estop marker absent after wait and child exited 0",
  "absent|not-spawned": "estop marker absent after wait and child was not spawned",
  "absent|spawn-error": "estop marker absent after wait and child spawn errored",
  "absent|exit-nonzero|add-type": "estop marker absent after wait and child exited nonzero naming Add-Type",
  "absent|exit-nonzero|join-path": "estop marker absent after wait and child exited nonzero naming Join-Path",
  "absent|exit-nonzero|new-item": "estop marker absent after wait and child exited nonzero naming New-Item",
  "absent|exit-nonzero|empty": "estop marker absent after wait and child exited nonzero with empty stderr",
  "absent|exit-nonzero|other": "estop marker absent after wait and child exited nonzero with other stderr",
  "lost|running|silent|same": "estop marker seen then absent after wait and child still running, stdout silent, temp same",
  "lost|running|silent|differ": "estop marker seen then absent after wait and child still running, stdout silent, temp differ",
  "lost|running|seen|same": "estop marker seen then absent after wait and child still running, stdout seen, temp same",
  "lost|running|seen|differ": "estop marker seen then absent after wait and child still running, stdout seen, temp differ",
  "lost|running": "estop marker seen then absent after wait and child still running",
  "lost|exit0": "estop marker seen then absent after wait and child exited 0",
  "lost|not-spawned": "estop marker seen then absent after wait and child was not spawned",
  "lost|spawn-error": "estop marker seen then absent after wait and child spawn errored",
  "lost|exit-nonzero|add-type": "estop marker seen then absent after wait and child exited nonzero naming Add-Type",
  "lost|exit-nonzero|join-path": "estop marker seen then absent after wait and child exited nonzero naming Join-Path",
  "lost|exit-nonzero|new-item": "estop marker seen then absent after wait and child exited nonzero naming New-Item",
  "lost|exit-nonzero|empty": "estop marker seen then absent after wait and child exited nonzero with empty stderr",
  "lost|exit-nonzero|other": "estop marker seen then absent after wait and child exited nonzero with other stderr",
}
const LIFECYCLE_UNKNOWN = "estop marker absent after wait and child lifecycle unknown"

/** Fixed sentence for a wait that ended with no marker. It never contains the stderr text. */
export function estopAbsencePhrase(markerSeen: boolean, observation: EstopChildObservation): string {
  const marker = markerSeen ? "lost" : "absent"
  if (observation.life === "running") {
    const stdout = observation.stdout === "seen" || observation.stdout === "silent" ? observation.stdout : estopWaitStdout()
    const temp = observation.temp === "same" || observation.temp === "differ" ? observation.temp : estopTempAgreement()
    // Temps agree and the ready line was never written. One fact: whether startup
    // created its directory. Stderr text is not part of this phrase.
    if (!markerSeen && stdout === "silent" && temp === "same") {
      const dir = observation.startupDir === "present" || observation.startupDir === "absent" ? observation.startupDir : estopStartupDirNow()
      return ABSENCE_PHRASE[`absent|running|silent|same|dir-${dir}`] ?? LIFECYCLE_UNKNOWN
    }
    return ABSENCE_PHRASE[`${marker}|running|${stdout}|${temp}`] ?? LIFECYCLE_UNKNOWN
  }
  const key = observation.life === "exit-nonzero"
    ? `${marker}|exit-nonzero|${estopStderrClass(observation.stderr ?? "")}`
    : `${marker}|${observation.life}`
  return ABSENCE_PHRASE[key] ?? LIFECYCLE_UNKNOWN
}

/**
 * Production spawn: powershell running computer-estop.ps1.
 *
 * Windows note: `detached: true` makes `powershell -File computer-estop.ps1`
 * exit immediately (code 1) with no ready.json — verified 2026-07-28. Keep the
 * helper as a normal child (stdio ignored, windowsHide) so Add-Type + the
 * heartbeat loop actually run. unref() still lets the event loop idle; helper
 * lifetime tracks the companion process (desired for kill-switch co-lifetime).
 */
export function spawnEstopHelper(scriptPath: string = resolveWinScript("computer-estop.ps1")): void {
  lastSpawnDiag = undefined
  const token = {}
  childToken = token
  childReport = { life: "not-spawned", stderr: "" }
  if (!fs.existsSync(scriptPath)) {
    // Packaged SEA without host-scripts-win/ next to the exe is the common
    // "ready file missing" root cause — surface the path, not only ENOENT later.
    lastSpawnDiag = `computer-estop.ps1 not found at ${scriptPath} (stage host-scripts-win next to cmspark-agent.exe)`
    console.error(`[estop] ${lastSpawnDiag}`)
    return
  }
  const ps = process.env.SystemRoot
    ? path.join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
    : "powershell.exe"
  // stdout is piped only to learn whether the helper got as far as its ready
  // line. That line names paths, so the bytes are discarded. stderr is reduced
  // to a fixed statement and dropped, never logged. A second spawn in the same
  // wait must not clear stdout: the first helper may speak after it.
  const child = spawn(ps, ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", scriptPath], {
    detached: false,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  })
  childReport = { life: "running", stderr: "" }
  child.stdout?.on("data", (chunk: Buffer | string) => { observeEstopStdout(chunk) })
  child.stderr?.on("data", (chunk: Buffer | string) => {
    if (childToken !== token) return
    const text = typeof chunk === "string" ? chunk : chunk.toString("utf8")
    childReport = reduceEstopChild(childReport, { type: "stderr", text })
  })
  // Spawn failure (e.g. powershell.exe missing) is delivered ASYNCHRONOUSLY as
  // an 'error' event — the try/catch in ensureEstopHelper cannot see it, and
  // an unhandled 'error' on a ChildProcess becomes an uncaughtException that
  // kills the whole daemon (crash.log 2026-07-21). Swallow it here: the
  // preflight's ready-file polling already surfaces "helper never came up" as
  // a fail-closed EMERGENCY_STOP_UNAVAILABLE refusal.
  child.on("error", (err) => {
    lastSpawnDiag = `spawn failed: ${err.message} (script=${scriptPath})`
    console.error(`[estop] ${lastSpawnDiag}`)
    if (childToken !== token) return
    childReport = reduceEstopChild(childReport, { type: "error" })
  })
  child.on("exit", (code) => {
    if (childToken !== token) return
    childReport = reduceEstopChild(childReport, { type: "exit", code })
  })
  child.unref()
}

/**
 * Arm the Windows helper when the companion starts listening. A cold start can
 * outlast the request's existing wait, so this does not wait and does not
 * change that wait. A helper that is already ready is left alone. Any other
 * platform does nothing, and a spawn failure stays on the request preflight.
 */
export function warmEstopHelper(deps: { platform?: string, ready?: () => boolean, spawn?: () => void } = {}): void {
  // A fixture that counts every process spawn can set this. The request preflight still runs.
  if (process.env.CMSPARK_ESTOP_WARM === "0") return
  if ((deps.platform ?? process.platform) !== "win32") return
  const ready = deps.ready ?? (() => checkEstopReady().ok)
  const spawn = deps.spawn ?? (() => spawnEstopHelper())
  try {
    if (ready()) return
    spawn()
  } catch {
    /* the request preflight still fails closed */
  }
}

export interface EnsureEstopDeps extends EstopCheckDeps {
  /** Injectable for tests; production default spawns the ps1 helper. */
  spawnHelper?: () => void
  /**
   * Injectable lifecycle of the helper under test. Production reads the last
   * spawned child. Either way, only a closed phrase is attached to a refusal.
   */
  childObservation?: () => EstopChildObservation
  sleep?: (ms: number) => Promise<void>
  attempts?: number
  intervalMs?: number
}

/**
 * Preflight gate: if the helper is not ready, spawn it and poll until its
 * first heartbeat lands. Returns the last status — callers refuse the task
 * on !ok (EMERGENCY_STOP_UNAVAILABLE).
 *
 * Critical: a dead helper often leaves estop-ready.json behind (taskkill
 * skips the ps1 `finally` cleanup). Without clearing that tombstone, spawn
 * + poll keeps reading the same multi-day-stale heartbeat and never recovers.
 */
export async function ensureEstopHelper(deps: EnsureEstopDeps = {}): Promise<EstopStatus> {
  waitStdout = false
  const first = checkEstopReady(deps)
  if (first.ok) return first
  // Drop tombstone / corrupt ready so the next Write-Heartbeat is the only file.
  clearEstopReady(deps)
  const spawnHelper = deps.spawnHelper ?? (() => spawnEstopHelper())
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  // ~8 * 350ms ≈ 2.8s was tight when powershell cold-starts Add-Type; give more.
  const attempts = deps.attempts ?? 20
  const intervalMs = deps.intervalMs ?? 400
  try {
    spawnHelper()
  } catch {
    /* fall through to polling — an instance may already be starting */
  }
  let last = first
  // A marker counts as produced only after a spawn, and only when a poll could
  // read something other than a missing file. The pre-spawn tombstone does not.
  let markerSeen = false
  const note = (status: EstopStatus): EstopStatus => {
    if (status.ok || !String(status.reason ?? "").includes("ready file missing")) markerSeen = true
    return status
  }
  for (let i = 0; i < attempts; i++) {
    await sleep(intervalMs)
    last = note(checkEstopReady(deps))
    if (last.ok) return last
  }
  // Last-ditch: one more spawn if still missing (first spawn may have raced
  // with a dying shell that re-deleted ready.json in its finally).
  if (!last.ok) {
    try {
      clearEstopReady(deps)
      spawnHelper()
    } catch {
      /* ignore */
    }
    for (let i = 0; i < 10; i++) {
      await sleep(intervalMs)
      last = note(checkEstopReady(deps))
      if (last.ok) return last
    }
  }
  // Attach spawn diag so "script not found" is not masked as ready-file-missing.
  // An injected observation is the lifecycle under test; a diag left by another
  // spawn in this process must not replace it.
  if (!last.ok && lastSpawnDiag && !deps.childObservation) {
    return { ...last, reason: `${last.reason ?? "estop helper not ready"}; ${lastSpawnDiag}` }
  }
  // The wait ended with no marker. Name whether one was read during the wait
  // and the last child's closed lifecycle. This does not make the preflight pass.
  if (!last.ok && String(last.reason ?? "").includes("ready file missing")) {
    const observed = deps.childObservation?.() ?? { life: childReport.life, stderr: childReport.stderr }
    childReport = { life: childReport.life, stderr: "" }
    return { ...last, reason: `${last.reason}; ${estopAbsencePhrase(markerSeen, observed)}` }
  }
  return last
}

/**
 * In-flight watchdog (adversary WP2 X1 / §E.6). The takeoff preflight checks
 * helper health ONCE; the server's abortCheck polls THIS during the task
 * (before every action, inside waits, immediately before SendInput). Returns
 * true when the helper is unhealthy — ready file missing/corrupt, hotkey
 * lost, or heartbeat older than maxAgeMs — because a dead helper means the
 * Ctrl+Alt+End hotkey silently stops working: an injection loop whose kill
 * switch died must fail CLOSED and abort (EMERGENCY_STOP_LOST).
 *
 * Documented residual: a disk failure that stalls the heartbeat WRITE also
 * trips this — the abort direction is fail-closed, which is acceptable.
 */
export function estopHeartbeatLost(deps: EstopCheckDeps = {}): boolean {
  return !checkEstopReady(deps).ok
}
