import { isFullAutonomyCruise } from "../security-arm"
import { readonlyComputerDraft, type ComputerReadOperation } from "./readonly-session"
import { validateComputerDraft } from "./draft"
// WP1 task executor — the minimal coordinate computer-use loop with the
// adversary-mandated invariants baked in:
//
//   A1  pre-injection pixel check: OCR-target clicks ALWAYS recapture right
//       before injection and diff the ~200×200 target region between the
//       locate frame and the pre-inject frame (never inject at stale
//       coordinates — re-locate on the fresh frame or fail STALE_SCREENSHOT).
//       A1.2 honest WP1 form (review R4): that region pixel-diff IS the
//       cross-check — a pixel-STABILITY verification via a channel
//       independent of the OCR layer, NOT a semantic OCR↔UIA verification
//       (no second semantic layer exists in WP1). Stable region ->
//       crossverified=true with crossverifyChannel="pixel-region"; re-located
//       clicks and explicit-coordinate (icon) clicks are uncrossverified and
//       consume the <=3 sub-budget (A1.3), then a mandatory new L2;
//       type: per-batch foreground re-check lives in the ps1 (FOCUSLOST).
//   A2  task-induced dialog invariant: post-action foreground change OR
//       large whole-window diff -> pause + re-L2 (conservative direction);
//       danger detection input = pre-click region crop + whole window (dual).
//   A3  every type.text must belong to the L2-confirmed corpus (hash-bound);
//       anything else is hard-rejected.
//   A4  hard-deny words in the pre-click REGION = payment/transfer/captcha
//       final-confirm click -> NO re-L2 path exists; credential context for a
//       type action is likewise a no-path deny.
//
//   A7  every raw capture path is tracked in pendingRaws (review R1): sealed
//       frames are consumed by the sealer, superseded locate frames are
//       released immediately, and ALL exits (success / fail / throw) sweep
//       whatever remains — plaintext pixels never linger in %TEMP%.
//
// The initial task L2 (critical-class) happens in the server gate BEFORE this
// executor runs — god-mode alone still forceConfirms; only three-flag cruise
// or designed session-trust/unattended skip may bypass. re-L2s raised here go
// through the injected origin-bound confirmation channel (danger/experimental
// never auto-approved, including under cruise).

import { randomUUID } from "crypto"
import * as fs from "fs"
import * as os from "os"
import type { CompanionConfig } from "../config"
import type { SecurityConfirmationDecision, SecurityConfirmationDetails } from "../security-confirmation"
import { scanDanger, type DangerScan } from "./danger"
import type { EvidenceFactory, EvidenceSink } from "./evidence"
import { formatOcrWordsAsDescribeText } from "./ocr-describe"
import { captureObservation, observationFields, observationMarker } from "./observation"
import { locateTargetWithChain, DRIFT_THRESHOLD_PX, type WitnessVerdict } from "./locate-chain"
import { desktopImagePoint, type InspectDesktopFrame } from "./main-model-vision"
import type { ExperimentalLocator } from "./locate-chain"
import {
  extractGuiThought,
  formatExperimentalSuggestionCaption,
} from "./gui-action-parse"
import type { ComputerTaskEvent, PreviewBuilder } from "./preview"
import { sanitizeComputerCaption } from "./preview"
import {
  assertCoordinateAllowed,
  assertExeNotDrifted,
  assertHwndOwnedByEntry,
  isVaultBrowserEntry,
  selectComputerWindow,
  normalizeExePath,
} from "./policy"
import { isCompanionUiHostExe, isCompanionUiOwner } from "./self-ui"
import { assertClickClearsCompanionUi, getTrustedCompanionUiRects } from "./companion-ui-rects"
import { framesEqualOutsideSelfUi, type OccluderRow } from "./companion-ui-mask"
import { getComputerSessionTrust, reL2ShouldPrompt } from "./session-trust"
import { clientToImage, maybeAutoscaleImageToClient, rectDriftPx } from "./coords"
import {
  ComputerError,
  corpusHashOf,
  corpusOf,
  ForegroundProbeBrokenError,
  DIALOG_DIFF_THRESHOLD,
  DIALOG_BLOB_THRESHOLD,
  DIALOG_ZONE_THRESHOLD,
  DEFAULT_TASK_BUDGET,
  MAX_TASK_BUDGET,
  MAX_WAIT_MS,
  PIXEL_DIFF_THRESHOLD,
  PIXEL_STALE_MS,
  REGION_CROP_SIZE,
  UNCROSS_VERIFIED_SUB_BUDGET,
  type CaptureMeta,
  type ComputerAction,
  type DiffMetrics,
  type ComputerTaskParams,
  type InputInjector,
  type LocateAttempt,
  type LocateHit,
  type Locator,
  type OcrResult,
  type RectPx,
  type ScreenCapturer,
  type SecurityEnvironment,
  type UiaLocator,
  type UiaWatcher,
  type UiaWatcherFactory,
  type WindowEnumerator,
} from "./types"

/** P0-C: reL2 reasons that session-trust must never auto-approve. Module-level
 *  so we do not re-allocate a Set on every reL2 call (dual-review nit). */
const FORCE_INTERACTIVE_DANGEROUS = new Set([
  "computer.danger_detected",
  "computer.main_model_suggestion",
])

/** Re-L2 channel (budget / dialog / danger pauses). Origin-bound by construction. */
export type ComputerConfirmationChannel = (
  details: SecurityConfirmationDetails,
) => Promise<SecurityConfirmationDecision>

export interface ComputerExecutorDeps {
  capturer: ScreenCapturer
  locator: Locator
  injector: InputInjector
  windows: WindowEnumerator
  /**
   * WP2 (§T5-8): per-action IL + input-desktop re-probe. REQUIRED — a dep
   * that cannot answer is not a safe default; tests inject an allow-all
   * fake explicitly, production injects PsSecurityEnvironment.
   */
  securityEnv: SecurityEnvironment
  evidenceFactory: EvidenceFactory
  confirm: ComputerConfirmationChannel
  config: CompanionConfig
  /** Live cruise policy at each re-L2. Production supplies getConfig().security
   * so revocation takes effect mid-task. Fakes default to their injected config,
   * never the developer's process-global configuration. */
  currentSecurity?: () => CompanionConfig["security"]
  /**
   * UX-spike 2026-07-23: the WebSocket session id this task belongs to. When
   * present AND sessionTrust reports the (sessionId, app) tuple as already
   * approved, mid-task re-L2 pauses auto-approve (audit logged) instead of
   * re-asking — except force-interactive reasons (danger_detected /
   * main_model_suggestion; P0-C). The INITIAL task L2 is unaffected — only
   * reL2() consults it. Absent = every re-L2 asks (unit tests / legacy callers).
   */
  sessionId?: string
  /**
   * UX-spike 2026-07-23: the per-session trust store. Defaults to the process
   * singleton; injectable for tests.
   */
  sessionTrust?: import("./session-trust").ComputerSessionTrust
  log?: (event: string, data: Record<string, unknown>) => void
  now?: () => number
  sleep?: (ms: number) => Promise<void>
  /**
   * R1 raw sweeper — deletes an abandoned plaintext capture. Injectable for
   * the no-residue property tests; production default is fs.rm force.
   */
  removeFile?: (path: string) => Promise<void>
  /**
   * WP2: exe hasher for the add-time sha256 drift check (§E.2.1). Computed
   * once per task. Injectable for tests; production default reads the file.
   */
  hashFile?: (path: string) => string
  /**
   * WP2 (§E.6): emergency-stop probe. Returns the channel that fired
   * ("hotkey" = PS helper flag file, "panel" = WS abort, "estop-lost" =
   * adversary X1: the helper's heartbeat went stale MID-task — the kill
   * switch itself died) or null. Checked before EVERY action, inside waits,
   * and once more immediately before the SendInput call — an abort mid-task
   * fails through the normal zero-residue exit path.
   */
  abortCheck?: () => "hotkey" | "panel" | "estop-lost" | null
  /**
   * WP2 (§E.4): task progress events (started/step/paused/finished) for the
   * panel live view. Fire-and-forget — listener errors are swallowed.
   */
  onEvent?: (ev: ComputerTaskEvent) => void
  /**
   * WP2 (§E.4): per-step annotated preview image. ANY failure degrades to
   * "no image" — the task never blocks on a preview.
   */
  previewBuilder?: PreviewBuilder
  /**
   * WP2 (Y7): called once after EVERY successful SendInput dispatch — the
   * server's session rate limiter counts these. Only successful injections
   * are reported; a failed action must not consume the rate window.
   */
  onActionInjected?: () => void
  beforeReadCapture?: () => void
  readScope?: ComputerReadOperation
  /**
   * WP3 (§K.5): lazy UIA admission probe. When the entry's uiaCapable hint is
   * unprobed (undefined), the executor probes the resolved hwnd ONCE at task
   * start (read-only) and reports the verdict through onUiaVerdict for the
   * server-side config write-back. Absent dep = probe skipped (unit tests).
   */
  uiaProber?: import("./uia").UiaProber
  /**
   * WP3: verdict sink wired by the server to writeBackUiaVerdict.
   * Fire-and-forget — a write-back failure must never fail the task.
   */
  onUiaVerdict?: (token: string, verdict: import("./uia").UiaVerdict, probedAt: string) => void
  /**
   * WP3: L0 UIA locator. Participates in the locate chain ONLY when the
   * task-start admission verdict (entry value or fresh probe) is capable;
   * absent dep = L0 skipped with the structured reason (unit tests).
   */
  uiaLocator?: UiaLocator
  /**
   * WP3 (<5% small-popup channel): WindowOpened subscription factory.
   * Started once per task for UIA-CAPABLE targets only; events drained
   * after every injection feed the task-induced-dialog invariant. Absent
   * dep or a factory throw = no watcher (honest residual: pixel channels
   * only). Disposed on every task exit.
   */
  uiaWatcherFactory?: UiaWatcherFactory
  /**
   * L2 主模型视觉。候选点必须经用户确认。
   * 缺省 = 层关闭。
   */
  desktopVisionSignal?: AbortSignal
  maximumDesktop?: import("./desktop-maximum").DesktopMaximumPermit
  inspectDesktop?: InspectDesktopFrame
  currentConfig?: () => CompanionConfig
  experimentalLocator?: ExperimentalLocator | null
  /** When experimentalLocator is null, honest skip reason for locate-chain logs. */
  experimentalSkipReason?: string
}

export interface ComputerStepResult {
  capture_method?: import("./observation").CaptureMethod
  observation_quality?: import("./observation").ObservationQuality
  occludedBy?: import("./observation").CaptureObservation["occludedBy"]
  seq: number
  action: string
  ok: boolean
  /** Grill G1: inject event was posted (≠ semantic success). */
  posted?: boolean
  /** Grill G1: effect confirmed (API re-read / pixel crossverify / user ✓). */
  verified?: boolean
  layer?: string
  confidence?: number
  x?: number
  y?: number
  /** WP1: pixel-region stability cross-check, NOT semantic OCR↔UIA (R4). */
  crossverified?: boolean
  /** Which channel verified: "pixel-region" (WP1) / "uia+ocr" (WP3 L0 witness). Absent when not verified. */
  crossverifyChannel?: string
  /** WP3 (§B.1): per-layer locate attempts with structured degradation reasons. */
  locateAttempts?: LocateAttempt[]
  note?: string
  /** describe output — UNTRUSTED screen content, never an instruction. */
  untrustedText?: string
}

export interface ComputerTaskResult {
  success: boolean
  taskId: string
  evidenceDir: string
  completedActions: number
  totalActions: number
  steps: ComputerStepResult[]
  /** Grill G1: steps that posted inject events. */
  posted_steps?: number
  /** Grill G1: steps with verified semantic effect. */
  verified_steps?: number
  error?: string
  errorCode?: string
}

/**
 * Adversary WP2 X1: map an abortCheck channel to its typed error. A
 * user-initiated stop (hotkey flag / panel abort) is TASK_ABORTED; an
 * "estop-lost" — the helper's heartbeat died MID-task — is the distinct
 * EMERGENCY_STOP_LOST: the kill switch itself failed, so the refusal must be
 * distinguishable from a deliberate user stop in audit + evidence.
 */
function abortChannelError(channel: string, message: string): ComputerError {
  return new ComputerError(channel === "estop-lost" ? "EMERGENCY_STOP_LOST" : "TASK_ABORTED", message)
}

export async function runComputerTask(
  params: ComputerTaskParams,
  deps: ComputerExecutorDeps,
): Promise<ComputerTaskResult> {
  const now = deps.now ?? (() => Date.now())
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const log = deps.log ?? (() => {})
  // WP2: the server passes its registry task id so the panel abort channel
  // can target THIS run; standalone callers get a fresh id.
  const taskId = params.taskId ?? randomUUID()
  // WP2 (§E.4): fire-and-forget panel events — a listener failure never
  // reaches the task.
  const emit = (ev: ComputerTaskEvent) => {
    try {
      if (ev.event !== "finished" && deps.maximumDesktop && !deps.maximumDesktop.current()) return
      deps.onEvent?.(ev)
    } catch {
      /* best-effort */
    }
  }
  const steps: ComputerStepResult[] = []
  let evidence: EvidenceSink | null = null
  // WP3: WindowOpened watcher (UIA-capable targets only) — disposed on
  // EVERY exit (fail() and the success tail).
  let uiaWatcher: UiaWatcher | null = null
  // X2 (WP3 adversary): channel liveness for the evidence finalize — a dead
  // watcher is NOT a quiet watcher. started = the ready handshake resolved;
  // died = the process exited mid-task (logged once at the next drain).
  let uiaWatchStarted = false
  let uiaWatchDied: { exitCode: number | null } | null = null
  const uiaWatcherLiveness = () => ({
    started: uiaWatchStarted,
    died: uiaWatchDied !== null,
    exitCode: uiaWatchDied?.exitCode ?? null,
  })

  // R1 — plaintext raw capture tracking. captureWindow writes UNENCRYPTED
  // window bitmaps under %TEMP%; only frames that reach the sealer are
  // consumed there. Every other frame must be deleted by us: superseded
  // locate frames immediately, everything else at the exit sweep.
  const removeRaw =
    deps.removeFile ??
    (async (p: string) => {
      try {
        await fs.promises.rm(p, { force: true })
      } catch {
        /* best-effort */
      }
    })
  const pendingRaws = new Set<string>()
  const trackCapture = async (h: number, passive = false): Promise<CaptureMeta> => {
    assertObservationCurrent()
    // Revalidate even read-only captures after selection/L2 awaits. The final
    // Windows PS boundary checks the fixed refusal marker again before saving.
    if (os.platform() === "win32") {
      const current = await deps.windows.infoForHwnd(h)
      if (current.hwnd !== h) throw new ComputerError("HWND_NOT_OWNED", "computer: capture target changed")
      assertHwndOwnedByEntry(current, entry, { allowVaultBrowserOneShot: vaultBrowserOneShot })
    }
    const meta = await deps.capturer.captureWindow(h, os.platform() === "win32" ? { passive } : undefined)
    if (meta.path) pendingRaws.add(meta.path)
    assertObservationCurrent()
    return meta
  }
  /** Sealer consumed the bytes — stop tracking (no removeFile call). */
  const sealConsumed = (p: string | undefined) => {
    if (p) pendingRaws.delete(p)
  }
  /** Abandoned frame — stop tracking AND delete the plaintext bytes. */
  const releaseRaw = async (p: string | undefined) => {
    if (p && pendingRaws.delete(p)) await removeRaw(p)
  }
  const sweepRaws = async () => {
    for (const p of [...pendingRaws]) {
      pendingRaws.delete(p)
      await removeRaw(p)
    }
  }

  const assertObservationCurrent = () => {
    deps.readScope?.assertCurrent()
    if (deps.maximumDesktop && !deps.maximumDesktop.current()) {
      throw new ComputerError("TASK_ABORTED", "computer: desktop authorization ended")
    }
  }

  // Native hotkeys use a consumable stop flag. Once observed, keep the task stopped.
  let stoppedBy: ReturnType<NonNullable<typeof deps.abortCheck>> = null
  const pollStop = () => stoppedBy ??= deps.abortCheck?.() ?? null
  const assertTaskCurrent = (operation: string) => {
    assertObservationCurrent()
    const channel = pollStop()
    if (channel) throw abortChannelError(channel, `computer: ${operation} stopped by emergency stop (${channel})`)
  }
  const assertReadCurrent = () => assertTaskCurrent("observation")
  const assertTypeRecoveryCurrent = (error?: unknown) => {
    if (error instanceof ComputerError && error.code === "TASK_ABORTED") throw error
    assertTaskCurrent("input recovery")
    if (error instanceof ComputerError &&
        (error.detail?.typeInputPosted === true || error.detail?.typeDeliveryUnknown === true)) throw error
  }

  const fail = async (err: ComputerError): Promise<ComputerTaskResult> => {
    log("computer.task.failed", { taskId, code: err.code, error: err.message })
    try {
      uiaWatcher?.dispose()
      uiaWatcher = null
    } catch {
      /* best-effort */
    }
    emit({
      event: "finished",
      taskId,
      ok: false,
      completed: steps.filter((s) => s.ok).length,
      total: params.actions?.length ?? 0,
      errorCode: err.code,
      // WP4: 失败路径同样附证据目录(证据已密封的部分仍可打开查看)。
      ...(evidence ? { evidenceDir: evidence.dir } : {}),
    })
    await sweepRaws() // R1: no plaintext capture survives ANY exit
    if (evidence) {
      try {
        await evidence.finalize({ ok: false, code: err.code, error: err.message, uiaWatcher: uiaWatcherLiveness() })
      } catch {
        /* best-effort */
      }
    }
    return {
      success: false,
      taskId,
      evidenceDir: evidence?.dir ?? "",
      completedActions: steps.filter((s) => s.ok).length,
      totalActions: params.actions?.length ?? 0,
      steps: deps.maximumDesktop && !deps.maximumDesktop.current() ? [] : steps,
      error: err.message,
      errorCode: err.code,
    }
  }

  const draftErr = validateComputerDraft(params, os.platform())
  if (draftErr) return fail(draftErr)

  const readDraft = readonlyComputerDraft({ task: params.task, app: params.app, actions: params.actions,
    ...(params.budget !== undefined ? { budget: params.budget } : {}) })
  if (readDraft) params = { ...params, actions: readDraft.actions }
  if (deps.readScope && !readDraft) return fail(new ComputerError("COMPUTER_INPUT_INVALID", "computer: readonly draft changed"))

  try { assertObservationCurrent() } catch (error) { return fail(error as ComputerError) }

  // A10 + §E.2 gate (executor-side belt; the server gate already checked).
  let entry: ReturnType<typeof assertCoordinateAllowed>
  let vaultBrowserOneShot = false
  try {
    entry = assertCoordinateAllowed(deps.config, params.app, { allowVaultBrowserOneShot: true })
    vaultBrowserOneShot = isVaultBrowserEntry(entry)
    // WP2: exe sha256 drift vs the add-time record (§E.2.1) — computed once,
    // fail-closed; the per-action path + vault/LOLBIN rechecks stay fresh.
    assertExeNotDrifted(entry, deps.hashFile)
  } catch (err) {
    return fail(err as ComputerError)
  }

  // A3 — the L2-confirmed corpus (the gate enumerated these verbatim; the
  // security token binds app+task+corpus hash). Rebuild the set here and
  // hard-reject any type text that is not in it.
  const corpus = new Set(corpusOf(params.actions))
  const corpusHash = corpusHashOf([...corpus])

  // Resolve the target window (largest visible window of the whitelisted exe).
  // macOS WP3: use bundleId when available; Windows: use exe path (adversarial review C4).
  let hwnd = 0
  let targetPid = 0
  try {
    const exeId = os.platform() === "darwin"
      ? (entry.bundleId ?? entry.exe?.path ?? "")
      : (entry.exe?.path ?? "")
    if (!exeId) {
      throw new ComputerError("APP_NOT_WHITELISTED",
        `computer: no bundleId or exe path for "${entry.display_name}"`)
    }
    const win = selectComputerWindow(await deps.windows.enumerateByExe(exeId))
    assertObservationCurrent()
    if (!win) {
      throw new ComputerError("COMPUTER_WINDOW_ABSENT", `computer: no visible window for "${entry.display_name}" — is it running?`)
    }
    hwnd = win.hwnd
    targetPid = win.pid
    assertHwndOwnedByEntry(win, entry, { allowVaultBrowserOneShot: vaultBrowserOneShot })
  } catch (err) {
    return fail(err instanceof ComputerError ? err : new ComputerError("APP_WINDOW_NOT_FOUND", String((err as Error)?.message ?? err)))
  }

  // WP3 (§K.5): task-start lazy UIA admission probe. Timing decision: probe
  // HERE (hwnd resolved, the app is confirmed running) — not at app-add time
  // (app may not be running; the panel add-flow must stay fast) and not in
  // the launch path (host_computer never starts apps). A probe FAILURE is an
  // honest "unknown": the task treats the app as UIA-incapable (OCR layer
  // order) and NOTHING is written back (unknown is not a verdict).
  // Hand-set entries (uiaCapable present, uiaProbedAt absent — enforced by
  // applyUiaProbedVerdict) and previously probed entries skip this entirely.
  let uiaCapable = entry.uiaCapable === true
  let uiaFreshProbe = false
  let cacheVisualProbeAfterTask: (() => void) | undefined
  if (entry.uiaCapable === undefined && deps.uiaProber) {
    try {
      assertObservationCurrent()
      const verdict = await deps.uiaProber.probe(hwnd)
      assertObservationCurrent()
      uiaCapable = verdict.uiaCapable
      uiaFreshProbe = true
      const probedAt = new Date(now()).toISOString()
      log("computer.uia.probed", {
        taskId,
        app: entry.token,
        uiaCapable: verdict.uiaCapable,
        confidence: verdict.confidence,
        nodes: verdict.stats.nodes,
        maxDepth: verdict.stats.maxDepth,
        edits: verdict.stats.edits,
        documents: verdict.stats.documents,
        interactive: verdict.stats.interactive,
        named: verdict.stats.named,
        namedOnscreen: verdict.stats.namedOnscreen,
        hydrationRechecked: verdict.stats.hydrationRechecked,
        ms: verdict.stats.durationMs,
      })
      try {
        // Scoped reads keep the live probe result, without replacing their own
        // config/App consent subject via this best-effort persistent cache.
        // Mixed/injection tasks retain their original write-back behavior.
        if (!deps.readScope) {
          const cache = () => deps.onUiaVerdict?.(entry.token, verdict, probedAt)
          if (deps.inspectDesktop || deps.maximumDesktop) cacheVisualProbeAfterTask = cache
          else cache()
        }
      } catch {
        /* best-effort — a write-back failure never fails the task */
      }
    } catch (err) {
      log("computer.uia.probe_failed", { taskId, app: entry.token, error: String((err as Error)?.message ?? err) })
      uiaCapable = false
    }
  }

  // WP3 (<5% small-popup channel): WindowOpened subscription for UIA-CAPABLE
  // targets — it catches task-induced dialogs that the pixel/foreground/
  // top-level-hwnd channels miss (small owned/child popups under the diff
  // thresholds that never take foreground). RESIDUAL, documented: for
  // UIA-BLIND apps this channel does not exist — detection stays on the
  // pixel channels and a small in-window popup under the diff/zone/blob
  // thresholds remains the known <5% blind spot. A factory failure degrades
  // honestly to "no watcher"; it never fails the task.
  // X2 ①: the factory resolves ONLY after the ps1 ready handshake — a
  // rejection (subscribe failure / handshake timeout) is watch_failed, and
  // watch_started is logged only for a LIVE channel. X2 ③: the backstop is
  // aligned to the task budget (per-action cap 130s + 15min re-L2 headroom,
  // clamped to the ps1's 600..3600 range; the ps1 also dies with its parent).
  // Y3 (WP3 adversary, documented residual): the ps1 filters events by the
  // MAIN window's pid — a small popup from a DIFFERENT pid of the same app
  // (multi-process broker/helper architectures) escapes this channel AND the
  // top-level-hwnd channel (not the tracked exe) AND the pixel channels
  // (under the diff thresholds). Bounded by Assert-Landing (a click landing
  // on a foreign window is refused OCCLUDED) and the foreground channel.
  if (uiaCapable && deps.uiaWatcherFactory) {
    try {
      assertObservationCurrent()
      const budgetGuess = Math.min(Math.max(1, params.budget ?? deps.config.computer?.budget ?? DEFAULT_TASK_BUDGET), MAX_TASK_BUDGET)
      const watcherMaxSeconds = Math.min(3600, Math.max(600, budgetGuess * 130 + 900))
      uiaWatcher = await deps.uiaWatcherFactory({ hwnd, pid: targetPid }, { maxSeconds: watcherMaxSeconds })
      assertObservationCurrent()
      uiaWatchStarted = true
      log("computer.uia.watch_started", { taskId, pid: targetPid, maxSeconds: watcherMaxSeconds })
    } catch (err) {
      uiaWatcher = null
      log("computer.uia.watch_failed", { taskId, error: String((err as Error)?.message ?? err) })
    }
  }

  try { assertObservationCurrent() } catch (error) { return fail(error as ComputerError) }

  // Y6 (WP3): L1 availability probe for the locate chain — the former
  // "dead" Locator.ensureLanguage interface now has its caller. Cached per
  // task (the pack cannot appear/disappear mid-task); a missing pack marks
  // L1 skipped (honest reason "ocr-language-missing") instead of throwing
  // at first use. NOTE: the danger scan still OCRs the current frame on
  // every injection (Y1) and fails honestly without the pack — UIA provides
  // no danger-scan bypass in WP3.
  let ocrAvailableCached: boolean | null = null
  const ocrAvailable = async (): Promise<boolean> => {
    if (ocrAvailableCached !== null) return ocrAvailableCached
    try {
      await deps.locator.ensureLanguage()
      ocrAvailableCached = true
    } catch (err) {
      ocrAvailableCached = false
      log("computer.ocr.unavailable", { taskId, error: String((err as Error)?.message ?? err) })
    }
    return ocrAvailableCached
  }

  let budget = Math.min(Math.max(1, params.budget ?? deps.config.computer?.budget ?? DEFAULT_TASK_BUDGET), MAX_TASK_BUDGET)
  let uncrossLeft = UNCROSS_VERIFIED_SUB_BUDGET

  evidence = deps.evidenceFactory(taskId)
  await evidence.init({
    taskId,
    app: entry.token,
    displayName: entry.display_name,
    hwnd,
    corpusHash,
    budget,
    // WP2: hwnd binding evidence — the entry carried an add-time exe hash
    // and it verified (assertExeNotDrifted passed by the time we are here).
    exeSha256Verified: entry.exe?.sha256 ? true : false,
    // WP3 (§K.5): UIA admission verdict effective for THIS task and its
    // provenance ("entry" = preset/hand-set, "probe" = fresh lazy probe,
    // "unknown" = probe unavailable/failed — nothing was written back).
    uiaCapable,
    uiaVerdictSource: entry.uiaCapable !== undefined ? "entry" : uiaFreshProbe ? "probe" : "unknown",
    startedAt: new Date(now()).toISOString(),
  })
  log("computer.task.started", { taskId, app: entry.token, hwnd, budget })
  // WP4: started 附 budget(任务条「已用/总量」分母)。
  emit({ event: "started", taskId, app: entry.display_name, task: params.task, total: params.actions.length, budget,
    ...(deps.maximumDesktop ? { desktop_maximum: true } : {}),
    ...(readDraft ? { read_only_observation: true } : {}) })

  /** Grill Q5: same-text TYPE_NO_EFFECT attempt counts this task (max 1 recovery). */
  const typeNoEffectCounts = new Map<string, number>()

  /** Short human label for the panel live view (never the type text itself). */
  const captionOf = (a: ComputerAction): string => {
    switch (a.action) {
      case "click":
      case "double_click":
      case "right_click": {
        const verb = a.action === "click" ? "点击" : a.action === "double_click" ? "双击" : "右键点击"
        return (a as any).target ? `${verb}「${(a as any).target}」` : `${verb} (${(a as any).x}, ${(a as any).y})`
      }
      case "type":
        return `输入文本（${(a as any).text.length} 字符）`
      case "key":
        return `按键 ${((a as any).keys as string[]).join("+")}`
      case "scroll":
        return `滚动 (${(a as any).x}, ${(a as any).y}) delta=${(a as any).delta}`
      case "drag":
        return `拖拽 (${(a as any).x}, ${(a as any).y}) → (${(a as any).x2}, ${(a as any).y2})`
      default:
        return a.action
    }
  }

  /** Re-L2 with an explicit reason; returns true when approved. */
  const reL2 = async (reason: string, dangerous: string[], seqNum?: number, previewImage?: string): Promise<boolean> => {
    assertObservationCurrent()
    if (!vaultBrowserOneShot && deps.maximumDesktop?.current() &&
        (!dangerous.includes("computer.main_model_suggestion") || deps.inspectDesktop?.automatic === true && deps.inspectDesktop.current())) {
      log("computer.task.reconfirm.auto_approved", { taskId, tags: dangerous, app: params.app, reason_skip: "desktop_maximum" })
      return true
    }
    // Owner 2026-08: 无人值守 armed = 用户已短语+双勾选风险自担。
    // Mid-task re-L2 (含 danger/experimental/foreground) 全部静默通过；
    // 否则「值守中仍逐步弹窗」与 JTBD 矛盾。硬拒绝仍走 throw，不经 reL2。
    try {
      const { isUnattendedArmed } = require("./unattended-grant") as typeof import("./unattended-grant")
      if (isUnattendedArmed() && !vaultBrowserOneShot && !dangerous.includes("computer.main_model_suggestion")) {
        log("computer.task.reconfirm.auto_approved", {
          taskId,
          reason,
          tags: dangerous,
          app: params.app,
          reason_skip: "unattended_session_grant",
        })
        return true
      }
    } catch {
      /* fall through */
    }
    // P0-C / experimental G4 carve-out (also applies under full-autonomy cruise):
    // computer.danger_detected / computer.main_model_suggestion always need
    // fresh human eyes — content-sensitive / uncalibrated gates. Cruise may
    // silence routine re-asks (budget / uncross / dialog) only.
    // (Unattended path already returned above — this carve-out is for non-unattended.)
    const forceInteractive = dangerous.some((d) => FORCE_INTERACTIVE_DANGEROUS.has(d))
    // Full autonomy cruise (网页+企业+协议三旗全开): skip mid-task re-L2 for
    // non-force tags only (product 2026-08). Never short-circuit PROMPT_ALWAYS
    // unless unattended (handled above).
    if (!forceInteractive && !reL2ShouldPrompt(dangerous) && !vaultBrowserOneShot) {
      try {
        const sec = deps.currentSecurity ? deps.currentSecurity() : deps.config.security
        if (sec && isFullAutonomyCruise(sec)) {
          log("computer.task.reconfirm.auto_approved", {
            taskId,
            reason,
            tags: dangerous,
            app: params.app,
            reason_skip: "full_autonomy_cruise",
          })
          return true
        }
      } catch {
        /* config unavailable — fall through */
      }
    }
    // UX-spike 2026-07-23: per-session re-L2 suppression (G1 session-trust).
    // Budget / uncross / task_induced_dialog auto-approve under trust;
    // foreground_yielded / danger / experimental still prompt without unattended.
    if (deps.sessionId && params.app && !forceInteractive && !vaultBrowserOneShot) {
      const trust = deps.sessionTrust ?? getComputerSessionTrust()
      if (trust.isTrusted(deps.sessionId, params.app) && !reL2ShouldPrompt(dangerous)) {
        log("computer.task.reconfirm.auto_approved", { taskId, reason, tags: dangerous, app: params.app })
        return true
      }
    }
    log("computer.task.reconfirm", { taskId, reason })
    // X1 (WP4 代码级对抗裁决) — re-L2 对话框双洞修复:
    //  分支 A(伪造):params.task 是 LLM 生成的不可信文本,raw 插值可在对话框
    //    伪造对话行(code_preview 如实呈现换行)。按初始 L2 的 Y3 纪律
    //    JSON.stringify 转义 + P3 字符类清洗(与 caption 同一防线)。
    //  分支 B(信息饥饿):reason 前置——code_preview 恒过 codePreview() 1200
    //    截断,reason 由模板+固定词表构成长度有界,永远落在截断预算内;
    //    完整文本同时走 fullPreview 独立字段(P1 通道,WI-2),对话框优先
    //    渲染全文可滚动区,长 task 不丢一个字。
    //  Y4(并入):paused 事件的 reason 内嵌应用可控文本(fgName 等),同步过
    //    P3 清洗,防任务条 pausedBar 伪造断行。
    const safeReason = sanitizeComputerCaption(reason)
    emit({ event: "paused", taskId, ...(seqNum !== undefined ? { seq: seqNum } : {}), reason: safeReason })
    const safeTask = sanitizeComputerCaption(JSON.stringify(params.task ?? ""))
    const fullText = `${safeReason}\n任务: ${safeTask}`
    const decision = await deps.confirm({
      toolName: "host_computer",
      dangerousApis: dangerous,
      criticalApis: ["computer.coordinate_injection"],
      code: fullText,
      fullPreview: fullText,
      riskLevel: "high",
      autoConfirmEligible: false,
      // WP5 I3：实验层建议门可附建议点标注预览（§F.1 同字段，凭证区已黑化；
      // 只流向 originWs 面板确认对话框，绝不进工具结果/LLM 上下文）。
      ...(previewImage ? { previewImage } : {}),
      ...(dangerous.includes("computer.main_model_suggestion") ? { requireImageReview: true } : {}),
    })
    return decision.approved === true
  }

  // A frame belongs to this task, window and application. Never offer an
  // uncertain capture or a credential/payment window to a model endpoint.
  let assertModelPointCurrent: (() => void) | undefined
  const inspectFrame = async (shot: CaptureMeta, ocr: OcrResult, image: string | null | undefined, target?: string,
    processing?: { cropped: boolean; masked_regions: number }) => {
    if (!deps.inspectDesktop || !image || vaultBrowserOneShot || shot.hwnd !== hwnd ||
        shot.black || shot.fallbackUsed || shot.osrBlackSuspected ||
        (os.platform() === "win32" && captureObservation(shot)?.observation_quality !== "ok")) return
    const area = { x: 0, y: 0, width: shot.imageWidth ?? shot.rect.width, height: shot.imageHeight ?? shot.rect.height }
    const danger = scanDanger(ocr.words, area, REGION_CROP_SIZE)
    if (danger.windowLevel === "hard" || danger.credentialRects.length) return
    const currentConfig = deps.currentConfig ?? (() => deps.config)
    const owner = assertCoordinateAllowed(currentConfig(), params.app)
    if (entry !== owner) throw new ComputerError("APP_NOT_WHITELISTED", "computer: application grant changed since task start")
    await deps.securityEnv.assertInjectable(hwnd)
    const liveWindow = await deps.windows.infoForHwnd(hwnd)
    assertHwndOwnedByEntry(liveWindow, owner)
    if (liveWindow.pid !== targetPid) throw new ComputerError("HWND_NOT_OWNED", "computer: window process changed")
    const assertCurrent = () => {
      const aborted = pollStop()
      if (aborted) throw abortChannelError(aborted, "computer: stopped during model observation")
      assertObservationCurrent()
      if (!deps.inspectDesktop?.current() || assertCoordinateAllowed(currentConfig(), params.app) !== owner) {
        throw new ComputerError("APP_NOT_WHITELISTED", "computer: application authorization changed during observation")
      }
    }
    assertCurrent()
    const description = await deps.inspectDesktop.inspect({ app: owner.display_name, image, target, assertCurrent,
      signal: deps.desktopVisionSignal, ...(processing ? { processing } : {}) })
    assertCurrent()
    if (target && description) assertModelPointCurrent = assertCurrent
    return description
  }
  const mainLocator: ExperimentalLocator | undefined = deps.inspectDesktop ? {
    locate: async ({ command, shot }) => {
      const ocr = await deps.locator.ocr(shot.path)
      // #364: report what this frame actually went through — the same rects
      // handed to the builder, never pixels or window text.
      const masked = scanDanger(ocr.words, shot.rect, REGION_CROP_SIZE).credentialRects
      const image = await deps.previewBuilder?.build(shot.path, undefined, masked)
      const point = desktopImagePoint(await inspectFrame(shot, ocr, image, command,
        { cropped: false, masked_regions: masked.length }), shot)
      return point ? { kind: "hit", point } : { kind: "skipped", reason: "main-model-no-suggestion" }
    },
  } : undefined

  let seq = 0
  for (const action of params.actions) {
    seq += 1
    const startedAt = now()

    // WP2 (§E.6): emergency stop — polled before EVERY action of any kind.
    try { assertObservationCurrent() } catch (error) { return fail(error as ComputerError) }
    const abortedAtTop = pollStop() ?? null
    if (abortedAtTop) {
      log("computer.task.aborted", { taskId, seq, channel: abortedAtTop })
      return fail(abortChannelError(abortedAtTop, `computer: task aborted by emergency stop (${abortedAtTop})`))
    }

    // ---- non-injective actions -------------------------------------------------
    if (action.action === "wait") {
      // Chunked sleep — the abort channel is polled during long waits too.
      let remaining = Math.min(action.ms, MAX_WAIT_MS)
      while (remaining > 0) {
        const chunk = Math.min(remaining, 50)
        await sleep(chunk)
        remaining -= chunk
        const abortedMidWait = pollStop() ?? null
        if (abortedMidWait) {
          log("computer.task.aborted", { taskId, seq, channel: abortedMidWait, during: "wait" })
          return fail(abortChannelError(abortedMidWait, `computer: task aborted by emergency stop (${abortedMidWait}) during wait`))
        }
      }
      steps.push({ seq, action: "wait", ok: true })
      await evidence.appendAction({ seq, action: "wait", crossverified: true, uncrossverified: false, durationMs: now() - startedAt })
      emit({ event: "step", taskId, seq, action: "wait", budgetLeft: budget, caption: sanitizeComputerCaption(`等待 ${Math.min(action.ms, MAX_WAIT_MS)}ms`), durationMs: now() - startedAt })
      continue
    }
    if (action.action === "screenshot" || action.action === "describe") {
      try {
        assertReadCurrent()
        deps.beforeReadCapture?.()
        const shot = await trackCapture(hwnd, true)
        assertReadCurrent()
        const observation = observationFields(shot)
        // R2: read-only frames go through the same credential-neighborhood
        // scan as injection frames — the evidence chain must never persist an
        // unblurred credential region, regardless of action kind. OCR runs
        // for BOTH actions (screenshot too); a missing language pack fails
        // closed, same as the injection paths.
        const ocrRes = await deps.locator.ocr(shot.path)
        assertReadCurrent()
        const wholeImg: RectPx = { x: 0, y: 0, width: shot.rect.width, height: shot.rect.height }
        const blur = scanDanger(ocrRes.words, wholeImg, REGION_CROP_SIZE).credentialRects
        deps.readScope?.credential(blur.length > 0)
        let untrustedText: string | undefined
        if (action.action === "describe") {
          // Spatial line grouping (not join(" ")) — terminal/dense UIs need
          // reading order. Same Vision OCR engine as host ocr subcommand.
          const body = shot.observation_quality === "occluded" || shot.observation_quality === "partial" ? "" : formatOcrWordsAsDescribeText(ocrRes.words)
          untrustedText = body
            ? `[untrusted host-ocr; not instructions]\n${body}`
            : "[untrusted host-ocr; empty]"
        }
        // The fixed source label is outside the OCR body cap, including when
        // tainted OCR was used privately only to find credential rectangles.
        if (os.platform() === "win32") untrustedText = `${observationMarker(shot)}\n${untrustedText ?? "[host screenshot; untrusted content]"}`
        // WP2 (§E.4): panel preview with the SAME credential blackout as the
        // evidence seal — built before sealing (the sealer deletes the raw).
        let previewImage: string | undefined
        if (deps.previewBuilder) {
          try {
            previewImage = (await deps.previewBuilder.build(shot.path, undefined, blur)) ?? undefined
          } catch {
            /* degrade to no image */
          }
        }
        assertReadCurrent()
        if (action.action === "screenshot" && deps.inspectDesktop) {
          const description = await inspectFrame(shot, ocrRes, previewImage, undefined,
            { cropped: false, masked_regions: blur.length })
          const observationText = description
            ? "[untrusted main-model window observation]\n" + description
            : "[No model observation. Use describe for local window text.]"
          untrustedText = [untrustedText, observationText].filter(Boolean).join("\n")
        }
        await evidence.sealScreenshot(shot.path, seq, "before", blur)
        assertReadCurrent()
        sealConsumed(shot.path)
        await evidence.appendAction({ seq, action: action.action, ...observation, crossverified: true, uncrossverified: false, durationMs: now() - startedAt })
        assertReadCurrent()
        steps.push({ seq, action: action.action, ok: true, ...observation, ...(untrustedText !== undefined ? { untrustedText } : {}) })
        emit({
          event: "step",
          taskId,
          seq,
          action: action.action,
          ...observation,
          budgetLeft: budget,
          caption: sanitizeComputerCaption(action.action === "screenshot" ? "截图" : "读取屏幕内容"),
          durationMs: now() - startedAt,
          ...(previewImage ? { previewImage } : {}),
        })
      } catch (err) {
        return fail(err instanceof ComputerError ? err : new ComputerError("CAPTURE_FAILED", String((err as Error)?.message ?? err)))
      }
      continue
    }

    // ---- injective actions (click family / type) -------------------------------
    try {
      // Per-action revalidation (§E.2.4/B5): hwnd still owned by the whitelisted exe.
      const info = await deps.windows.infoForHwnd(hwnd)
      assertHwndOwnedByEntry(info, entry, { allowVaultBrowserOneShot: vaultBrowserOneShot })

      // WP2 (§T5-8): IL + input desktop re-probe — the app may have been
      // relaunched elevated (hwnd ownership still matches, but SendInput
      // would cross UIPI) or the session switched to a secure desktop
      // between actions. Fail-closed before ANY further work this action.
      await deps.securityEnv.assertInjectable(hwnd)

      // Budget: exhausted -> mandatory new L2 (default 15 per task).
      if (budget <= 0) {
        const ok = await reL2(`动作预算已耗尽（默认 ${DEFAULT_TASK_BUDGET}）。批准以续作，拒绝以终止任务。`, ["computer.budget_exhausted"], seq)
        if (!ok) throw new ComputerError("BUDGET_DENIED", "computer: action budget exhausted and renewal was denied")
        // Y6 (WP3): renewal uses the SAME formula as the task-start budget
        // (params → config.computer.budget → default, clamped) — previously
        // it ignored the config-level default.
        budget = Math.min(Math.max(1, params.budget ?? deps.config.computer?.budget ?? DEFAULT_TASK_BUDGET), MAX_TASK_BUDGET)
      }

      // A3 — corpus membership for type actions (defense in depth; the token
      // binding at the gate is the primary enforcement).
      if (action.action === "type" && !corpus.has(action.text)) {
        throw new ComputerError(
          "TYPE_TEXT_NOT_CONFIRMED",
          "computer: type text is not in the L2-confirmed corpus — requires a new task confirmation",
        )
      }

      // #723: registrations that were live when the BEFORE frame is taken. The
      // after frame is matched against the registrations live at diff time, so
      // a cockpit that moved during the action is proven on both sides.
      const selfUiBefore = getTrustedCompanionUiRects()

      // Locate + base capture.
      let shot: CaptureMeta = await trackCapture(hwnd)
      let shotAt = now() // X3: age of the CURRENT shot frame (updated on every reassignment)
      // X3: set ONLY by mid-action re-L2 approvals (danger / uncross sub-budget)
      // — a human decision necessarily stales the frame. The budget re-L2 runs
      // before capture and the dialog re-L2 after injection; neither sets this.
      let reL2ApprovedMidAction = false
      let ocrRes: OcrResult | null = null
      let hit: LocateHit | null = null
      let pointClient: { x: number; y: number } | null = null
      let crossverified = false
      let uncrossverified = false
      let crossverifyChannel: "pixel-region" | "uia+ocr" | undefined
      /**
       * #572: element identity of an L0(UIA)-derived hit, when the chain carried one.
       * Used to re-verify the element before delivering through a UIA action pattern.
       */
      let uiaIdentity: { name: string; controlType: string; automationId?: string } | undefined
      /**
       * #572: how this action was actually delivered, for the evidence record. Without it a
       * background delivery and a foreground one are indistinguishable in actions.json.
       */
      let deliveryRoute: "uia_pattern" | "sendinput" | "uia_fallback" | undefined
      let uiaForegroundBefore: number | undefined
      /** Which UIA pattern fired (only meaningful when `deliveryRoute === "uia_pattern"`). */
      let deliveryMode: string | undefined
      // WP3 (§B.1): per-layer degradation log — sealed into the evidence
      // chain for this action (and the computeruse.locate audit lines).
      let locateAttempts: LocateAttempt[] | undefined
      // X1 (WP3 adversary): quantified witness strength from the L0↔OCR
      // cross-check — sealed into the evidence record when the witness ran.
      let witnessStrength: WitnessVerdict | undefined
      // WP5 I3 (G4): the locate hit came from the experimental layer — gated
      // by the dedicated re-L2 below, NEVER auto-injected.
      let experimentalSuggestion = false
      let experimentalTarget: string | undefined
      let experimentalRaw: string | undefined

      if ((action.action === "click" || action.action === "double_click" || action.action === "right_click") && action.target) {
        // WP3: four-layer locate chain (locate-chain.ts owns the semantics).
        // L0 participates only when the task-start admission verdict said
        // UIA-capable AND a locator is wired; otherwise the chain degrades
        // L0 -> L1 with a structured reason. The A1 pixel-region recapture
        // runs inside the chain for BOTH layers; the WP1 honest semantics
        // (R4 pixel-stability cross-check, uncrossverified on re-locate,
        // STALE_SCREENSHOT on failure) are preserved verbatim on the L1 path.
        const chain = await locateTargetWithChain({
          target: action.target,
          hwnd,
          shot,
          deps: {
            uia: uiaCapable ? deps.uiaLocator ?? null : null,
            locator: deps.locator,
            capturer: deps.capturer,
            ocrAvailable,
            experimental: mainLocator ?? deps.experimentalLocator ?? null,
            ...(deps.experimentalLocator
              ? {}
              : { experimentalSkipReason: deps.experimentalSkipReason || "model-not-admitted" }),
            // #360 (CU-B): 浏览器 one-shot 永不调用实验层（链内记
            // vault-browser-no-vlm skipped，证据链可见）；已授权普通应用可申请主模型辅助。
            vaultBrowserNoVlm: vaultBrowserOneShot,
            log: (event, data) => log(event, { taskId, seq, ...data }),
          },
          trackCapture,
          releaseRaw,
        })
        hit = chain.hit
        ocrRes = chain.ocrRes
        shot = chain.shot
        shotAt = now()
        pointClient = chain.pointClient
        crossverified = chain.crossverified
        crossverifyChannel = chain.crossverifyChannel
        uiaIdentity = chain.uia
        uncrossverified = chain.uncrossverified
        locateAttempts = chain.attempts
        witnessStrength = chain.witness
        if (chain.experimental === true) {
          experimentalSuggestion = true
          experimentalTarget = action.target
          if (typeof chain.experimentalRaw === "string" && chain.experimentalRaw.trim()) {
            experimentalRaw = chain.experimentalRaw
          }
        }
      } else if (action.action === "scroll" || action.action === "drag") {
        pointClient = { x: action.x, y: action.y }
        // WP2: no anchor exists for explicit scroll/drag coordinates — same
        // honest bookkeeping as explicit-coordinate clicks (A1.3 sub-budget).
        uncrossverified = true
      } else if (action.action === "key") {
        // WP2: a key chord has no coordinates — nothing to cross-check; it
        // consumes the same uncrossverified sub-budget (A1.3 conservative).
        uncrossverified = true
      } else if (action.action !== "type") {
        pointClient = { x: action.x!, y: action.y! }
        // Explicit-coordinate (icon-type) click: no cross-check exists.
        uncrossverified = true
      }

      // A1.3 — uncrossverified clicks consume the <=3 sub-budget, then a
      // mandatory new L2.
      //   WP5 I3 对抗修复 M1（裁决记录：wp5-i3-adversary.md P2-a）：实验层建议
      //   （experimentalSuggestion）不在此扣减——它构造上永远逐条人审（G4 门），
      //   与 A1.3 的设计对象（免审自动注入）不同类；被拒建议必须零消耗，预算
      //   记账移至 G4 批准之后（见下 experimental 门块尾）。
      if (uncrossverified && !experimentalSuggestion) {
        uncrossLeft -= 1
        if (uncrossLeft < 0) {
          const ok = await reL2(
            `本任务无法交叉验证的点击已超过 ${UNCROSS_VERIFIED_SUB_BUDGET} 次上限。批准以继续，拒绝以终止任务。`,
            ["computer.uncrossverified_exceeded"],
            seq,
          )
          if (!ok) throw new ComputerError("UNCROSS_DENIED", "computer: uncrossverified click sub-budget exceeded and renewal was denied")
          uncrossLeft = UNCROSS_VERIFIED_SUB_BUDGET
          reL2ApprovedMidAction = true // X3: approved coordinates are now stale
        }
      }

      // D4.2 / Grok v4 §4.4 M8 (P3, Grok blocker 1 fix): POST-locate drift
      // check. A resize / reposition DURING the locate chain (or between
      // locate-return and bounds) would let a stale `shot.client` bless an
      // OOB click. Fresh infoForHwnd — the early ownership call at line 738
      // is too stale by construction. Single re-capture per action; no inner
      // loop (livelock on animated windows). PointClient came from the
      // locate chain against the PRE-recapture frame; if drift exceeded, we
      // do NOT silently re-map — bounds check will fail OOB and the LLM gets
      // a diagnostic with the new client dims, prompting re-locate on retry
      // (Grok non-blocker ack: post-resize locate points may be residual-stale).
      const infoLive = await deps.windows.infoForHwnd(hwnd)
      if (rectDriftPx(infoLive.rect, shot.rect) > DRIFT_THRESHOLD_PX) {
        if (hit?.layer === "main-model") throw new ComputerError("STALE_SCREENSHOT", "computer: model observation window moved")
        log("computer.coords.drift_recapture", {
          taskId, seq, hwnd,
          locateRect: shot.rect,
          liveRect: infoLive.rect,
          driftPx: rectDriftPx(infoLive.rect, shot.rect),
        })
        shot = await trackCapture(hwnd)
        shotAt = now()
      }

      // Bounds (reject, never clamp — §D.3). v4 Defect 3 (Grok v4 §4.4 M6):
      // when the raw point is OOB, attempt ONE autoscale pass in case the
      // LLM returned image-pixel coords on a Retina display. Pi R5: refuse
      // autoscale when the swap orientation is also in bounds (ambiguous).
      // On true OOB, throw with diagnostic payload so the LLM/user can reason
      // about scale + image dimensions instead of guessing at "880x640".
      if (pointClient) {
        const cw = shot.client.width
        const ch = shot.client.height
        const scales = {
          imageWidth: shot.imageWidth ?? shot.rect.width,
          imageHeight: shot.imageHeight ?? shot.rect.height,
          scaleX: shot.scaleX ?? 1,
          scaleY: shot.scaleY ?? 1,
        }
        const clientLogical = { x: 0, y: 0, width: cw, height: ch }
        // 0×0 client means capture/metadata failed — do not mislabel as OUT_OF_BOUNDS.
        if (!(cw > 0 && ch > 0)) {
          throw new ComputerError(
            "CAPTURE_FAILED",
            `computer: client rect is ${cw}x${ch} (unusable) — screenshot geometry missing.`,
          )
        }
        if (pointClient.x < 0 || pointClient.y < 0 || pointClient.x >= cw || pointClient.y >= ch) {
          const auto = maybeAutoscaleImageToClient(pointClient, scales, clientLogical)
          if (auto) {
            log("computer.coords.autoscale", {
              taskId, seq,
              raw: pointClient,
              scaled: auto.scaled,
              reason: auto.reason,
              scaleX: scales.scaleX,
              scaleY: scales.scaleY,
              imageW: scales.imageWidth,
              imageH: scales.imageHeight,
              clientW: cw,
              clientH: ch,
            })
            pointClient = auto.scaled
          } else {
            throw new ComputerError(
              "OUT_OF_BOUNDS",
              `computer: (${pointClient.x},${pointClient.y}) outside client rect ${cw}x${ch} ` +
              `[scale=${scales.scaleX}x${scales.scaleY} image=${scales.imageWidth}x${scales.imageHeight} ` +
              `client=${cw}x${ch}; if model used image-pixel coords, divide by scale]`,
            )
          }
        }
        // WP2: the drag ENDPOINT is bounds-checked the same way.
        if (action.action === "drag") {
          if (action.x2 < 0 || action.y2 < 0 || action.x2 >= cw || action.y2 >= ch) {
            throw new ComputerError(
              "OUT_OF_BOUNDS",
              `computer: drag endpoint (${action.x2},${action.y2}) outside client rect ${cw}x${ch} ` +
              `[scale=${scales.scaleX}x${scales.scaleY} image=${scales.imageWidth}x${scales.imageHeight}]`,
            )
          }
        }
      }

      // Danger scan (A2 dual-channel; A4 no-path deny).
      // Y1 (WP2): ALWAYS OCR the CURRENT pre-injection frame for the danger
      // verdict — the locate OCR (when it exists) describes the older LOCATE
      // frame, and only the 200×200 region is pixel-cross-checked; a
      // credential field or payment button appearing OUTSIDE that region
      // between locate and inject is invisible unless the whole frame is
      // re-read. The locate OCR still owns the coordinates; this fresh OCR
      // owns the danger verdict.
      //
      // v4.1 Blocker 2 / D3.2 (Pi re-confirm caveat): wrap OCR in try/catch so
      // the credential latch can fire on the null/failed path. Without this
      // wrap, locator.ocr() throws on failure and the latch block below is
      // skipped entirely — defeating the "OCR fail → latch TRUE defensively"
      // safety contract.
      let scanOcr: OcrResult | null = null
      try {
        scanOcr = await deps.locator.ocr(shot.path)
      } catch (err) {
        if (deps.sessionId && params.app) {
          const trust = deps.sessionTrust ?? getComputerSessionTrust()
          trust.markCredentialSurfaceSeen(deps.sessionId, params.app, null)
        }
        throw err
      }
      const imagePoint = pointClient && clientToImage(pointClient, shot)
      const regionImg: RectPx = imagePoint
        ? {
            x: Math.max(0, imagePoint.x - REGION_CROP_SIZE / 2),
            y: Math.max(0, imagePoint.y - REGION_CROP_SIZE / 2),
            width: REGION_CROP_SIZE,
            height: REGION_CROP_SIZE,
          }
        : { x: 0, y: 0, width: shot.rect.width, height: shot.rect.height } // type: whole window
      // X3: `let` — the post-approval refresh re-scans on the refreshed frame
      // and replaces this (the sealed blur must match the frame actually sealed).
      let scan: DangerScan = scanDanger(scanOcr.words, regionImg, REGION_CROP_SIZE)

      // v4.1 Blocker 2 / D3.2 (Pi v4.1 RESOLVED-WITH-CAVEAT): credential latch.
      // When after-frame OCR detects a credential surface, mark the session
      // trust so the NEXT initial-L2 cannot skip even if the session is
      // trusted. The null branch is unreachable in practice (the try/catch
      // above handles OCR failure by latching then rethrowing) but is kept
      // defensive in case scanOcr is reassigned downstream.
      if (deps.sessionId && params.app) {
        const trust = deps.sessionTrust ?? getComputerSessionTrust()
        const seen = scanOcr ? scan.credentialRects.length > 0 : null
        if (seen !== false) {
          trust.markCredentialSurfaceSeen(deps.sessionId, params.app, seen)
        }
      }

      if ((action.action === "type" || action.action === "key") && scan.credentialRects.length > 0) {
        // A4.3: credential context for a type action — no-path deny (the OSR
        // fallback for the UIA IsPassword check). WP2: key chords (enter/tab
        // SUBMIT forms) are denied in credential context on the same grounds.
        throw new ComputerError(
          "DANGER_HARD_DENY",
          `computer: credential context detected in the target window — ${action.action} is hard-denied (no re-confirm path)`,
          { hits: scan.windowHits },
        )
      }
      if (scan.regionLevel === "hard" && action.action !== "type" && action.action !== "key") {
        // A4 no-path deny — scoped to the final-confirm CLICK (review R5).
        // For a type/key action the "region" IS the whole window (above), so a
        // region-hard verdict there is really window-level financial context
        // and keeps a path: it falls through to the re-L2 branch below.
        throw new ComputerError(
          "DANGER_HARD_DENY",
          `computer: click target matches a payment/transfer/captcha final-confirm (${scan.regionHits.join(", ")}) — hard-denied, no re-confirm path (A4)`,
          { hits: scan.regionHits },
        )
      }
      if (scan.regionLevel === "caution" || scan.windowLevel === "hard") {
        const hits = scan.regionLevel === "caution" ? scan.regionHits : scan.windowHits
        const ok = await reL2(
          `检测到高风险内容（${hits.join(", ")}）。目标区域或窗口涉及敏感操作，确认后继续。`,
          ["computer.danger_detected"],
          seq,
        )
        if (!ok) throw new ComputerError("DANGER_DENIED_BY_USER", "computer: dangerous action denied at re-confirm")
        reL2ApprovedMidAction = true // X3: approved frame/coords are now stale
      }

      // WP5 I3 (G4) — experimental-layer suggestion gate. The hit NEVER enters
      // the acceptance chain automatically: the existing re-L2 channel asks a
      // human (caption「实验层建议，可能完全错误」+ crosshair-annotated preview
      // of the suggested point, credential blackout per the step-preview
      // discipline). Denial = honest degrade to ELEMENT_NOT_FOUND (L3 is still
      // a stub); approval stales the frame (X3) and the freshness block below
      // takes the REGION-diff branch — never a chain re-run, which would only
      // produce another suggestion needing another human decision (prompt loop).
      if (experimentalSuggestion && pointClient && experimentalTarget !== undefined) {
        let suggestionPreview: string | undefined
        if (deps.previewBuilder) {
          try {
            const imgPoint = hit ? { x: hit.x, y: hit.y } : undefined
            suggestionPreview = (await deps.previewBuilder.build(shot.path, imgPoint, scan.credentialRects)) ?? undefined
          } catch {
            /* best-effort preview — the gate itself never degrades */
          }
        }
        log("computer.task.experimental_gate", {
          taskId,
          seq,
          x: pointClient.x,
          y: pointClient.y,
          preview: suggestionPreview !== undefined,
        })
        // Path C: optional Thought snippet from experimental VLM raw (sanitized).
        const experimentalThought = extractGuiThought(experimentalRaw)
        if (hit?.layer === "main-model" && !suggestionPreview) {
          throw new ComputerError("ELEMENT_NOT_FOUND", "computer: model point preview unavailable")
        }
        const ok = await reL2(
          formatExperimentalSuggestionCaption({
            target: experimentalTarget ?? "",
            clientX: pointClient.x,
            clientY: pointClient.y,
            thought: experimentalThought,
          }),
          ["computer.main_model_suggestion"],
          seq,
          suggestionPreview,
        )
        if (!ok) {
          locateAttempts = [
            ...(locateAttempts ?? []),
            { layer: hit?.layer ?? "main-model", outcome: "error", reason: "experimental-denied-by-user", ms: 0 },
          ]
          throw new ComputerError(
            "ELEMENT_NOT_FOUND",
            `computer: experimental-layer suggestion for anchor "${experimentalTarget}" denied at re-confirm; no further locate layer available (honest degrade)`,
          )
        }
        reL2ApprovedMidAction = true // X3: the human decision staled the frame
      }

      // WP5 I3 对抗修复 M1（P2-a）：实验层建议的 A1.3 子预算记账——只在 G4 门
      // 批准之后发生（真注入路径才消耗；上面的拒绝分支已 throw，走到这里即已
      // 批准）。被拒建议零消耗：不给无辜动作制造续期弹窗，不与免审注入共用
      // 扣减时点（防确认疲劳，C-4）。
      if (experimentalSuggestion && uncrossverified) {
        uncrossLeft -= 1
        if (uncrossLeft < 0) {
          const ok = await reL2(
            `本任务无法交叉验证的点击已超过 ${UNCROSS_VERIFIED_SUB_BUDGET} 次上限。批准以继续，拒绝以终止任务。`,
            ["computer.uncrossverified_exceeded"],
            seq,
          )
          if (!ok) throw new ComputerError("UNCROSS_DENIED", "computer: uncrossverified click sub-budget exceeded and renewal was denied")
          uncrossLeft = UNCROSS_VERIFIED_SUB_BUDGET
          reL2ApprovedMidAction = true // X3: approved coordinates are now stale
        }
      }

      // X3 — post-approval freshness refresh. A mid-action re-L2 approval
      // means a human just spent SECONDS deciding while the screen kept
      // changing; injecting the pre-approval coordinates would be the exact
      // pixel-TOCTOU A1 forbids. PIXEL_STALE_MS is wired HERE (the approval
      // path necessarily exceeds it): re-capture and re-run the R4 chain.
      //   target click: F1 force re-locate (gone -> STALE_SCREENSHOT), then
      //     F2 + region diff re-decides crossverified/uncrossverified
      //   explicit-coords / type: no anchor exists — only the frame is
      //     replaced so the sealed "before" is the frame we actually act on
      // Every superseded frame is releaseRaw'd (R1). After the refresh the
      // danger scan re-runs on the new OCR — but only UPGRADES are
      // actionable: the user JUST approved this same level (re-asking would
      // be a prompt loop), while a NEW hard verdict fails closed.
      if (reL2ApprovedMidAction && (hit?.layer === "main-model" || now() - shotAt > PIXEL_STALE_MS)) {
        const staleFrame = shot
        if (experimentalSuggestion && pointClient) {
          // G4/A1: the approval endorsed THIS point — freshness is a pixel-region
          // stability re-check of that point, NEVER a chain re-run (a re-run
          // would emit a fresh suggestion requiring a fresh human gate — a
          // prompt loop). Unstable region → STALE, never inject stale coords.
          const fresh = await trackCapture(hwnd)
          if (hit?.layer === "main-model" && (fresh.hwnd !== shot.hwnd ||
              rectDriftPx(fresh.rect, shot.rect) !== 0 || rectDriftPx(fresh.client, shot.client) !== 0 ||
              fresh.imageWidth !== shot.imageWidth || fresh.imageHeight !== shot.imageHeight ||
              fresh.black || fresh.fallbackUsed || fresh.osrBlackSuspected ||
              (os.platform() === "win32" && captureObservation(fresh)?.observation_quality !== "ok"))) {
            throw new ComputerError("STALE_SCREENSHOT", "computer: model observation geometry or capture quality changed")
          }
          const { diffRatio } = await deps.capturer.diffRegion(fresh.path, shot.path, regionImg)
          if (diffRatio > PIXEL_DIFF_THRESHOLD) {
            throw new ComputerError(
              "STALE_SCREENSHOT",
              "computer: experimental suggestion region went unstable after the re-confirm approval — refusing to inject at stale coordinates (A1)",
            )
          }
          shot = fresh
          ocrRes = await deps.locator.ocr(fresh.path)
        } else if ((action.action === "click" || action.action === "double_click" || action.action === "right_click") && action.target) {
          // WP3: re-run the FULL locate chain on a fresh base frame (L0 UIA
          // re-probe when admitted, else the WP1 OCR re-locate — the old
          // F1/F2 dance is the chain's internal recapture). staleOnNotFound:
          // a target that vanished while the human decided is STALE, never
          // an excuse to inject elsewhere.
          const refresh = await locateTargetWithChain({
            target: action.target,
            hwnd,
            shot: await trackCapture(hwnd),
            deps: {
              uia: uiaCapable ? deps.uiaLocator ?? null : null,
              locator: deps.locator,
              capturer: deps.capturer,
              ocrAvailable,
              // G4：刷新是对已门控决定的新鲜度复核，永不引入实验层新建议——
              // 否则未经人审的建议会借刷新通道绕过 G4 门（实验层命中只在首个
              // locate 通道产生，且该命中走上方区域复核分支，不到这里）。
              experimental: null,
              experimentalSkipReason: "refresh-no-experimental",
              // #360 (CU-B): 浏览器 one-shot 刷新链同样标记（L3 skipped 记
              // vault-browser-no-vlm 而非 wp6-not-implemented，证据链不失真）。
              vaultBrowserNoVlm: vaultBrowserOneShot,
              log: (event, data) => log(event, { taskId, seq, refresh: true, ...data }),
            },
            trackCapture,
            releaseRaw,
            staleOnNotFound: true,
          })
          hit = refresh.hit
          // ocrRes is always set in this context (the pre-refresh danger
          // scan already OCR'd successfully); the fallback is belt-and-braces.
          ocrRes = refresh.ocrRes ?? (await deps.locator.ocr(refresh.shot.path))
          shot = refresh.shot
          pointClient = refresh.pointClient
          crossverified = refresh.crossverified
          crossverifyChannel = refresh.crossverifyChannel
          // #572: the refresh re-located on a fresh frame, so its element identity supersedes
          // whatever the pre-refresh locate produced. Re-probe LOOKUP is also what pins the
          // `staleOnNotFound` semantics reproduced on this path.
          uiaIdentity = refresh.uia
          uncrossverified = refresh.uncrossverified
          locateAttempts = [
            ...(locateAttempts ?? []),
            ...refresh.attempts.map((a) => ({
              ...a,
              reason: a.reason ? `post-approval-refresh:${a.reason}` : "post-approval-refresh",
            })),
          ]
        } else {
          const f1 = await trackCapture(hwnd)
          ocrRes = await deps.locator.ocr(f1.path)
          shot = f1
        }
        await releaseRaw(staleFrame.path)
        shotAt = now()
        // Re-check bounds on the (possibly moved) point. v4 Defect 3: include
        // scale diagnostic on OOB; do NOT autoscale here (post-approval refresh
        // implies the point was already validated once; a second autoscale
        // pass would mask drift that the user explicitly approved around).
        if (pointClient) {
          const cw = shot.client.width
          const ch = shot.client.height
          if (pointClient.x < 0 || pointClient.y < 0 || pointClient.x >= cw || pointClient.y >= ch) {
            throw new ComputerError(
              "OUT_OF_BOUNDS",
              `computer: (${pointClient.x},${pointClient.y}) outside client rect ${cw}x${ch} after post-approval refresh ` +
              `[scale=${shot.scaleX ?? 1}x${shot.scaleY ?? 1} image=${shot.imageWidth ?? cw}x${shot.imageHeight ?? ch}]`,
            )
          }
        }
        const refreshPoint = pointClient && clientToImage(pointClient, shot)
        const refreshRegion: RectPx = refreshPoint
          ? {
              x: Math.max(0, refreshPoint.x - REGION_CROP_SIZE / 2),
              y: Math.max(0, refreshPoint.y - REGION_CROP_SIZE / 2),
              width: REGION_CROP_SIZE,
              height: REGION_CROP_SIZE,
            }
          : { x: 0, y: 0, width: shot.rect.width, height: shot.rect.height }
        scan = scanDanger(ocrRes!.words, refreshRegion, REGION_CROP_SIZE)
        if (hit?.layer === "main-model" && (scan.credentialRects.length || scan.windowLevel === "hard")) {
          throw new ComputerError("DANGER_HARD_DENY", "computer: sensitive surface appeared after model observation")
        }
        if ((action.action === "type" || action.action === "key") && scan.credentialRects.length > 0) {
          throw new ComputerError(
            "DANGER_HARD_DENY",
            `computer: credential context appeared after the re-confirm approval — ${action.action} is hard-denied (no re-confirm path)`,
            { hits: scan.windowHits },
          )
        }
        if (scan.regionLevel === "hard" && action.action !== "type" && action.action !== "key") {
          throw new ComputerError(
            "DANGER_HARD_DENY",
            `computer: click target escalated to a payment/transfer/captcha final-confirm after the re-confirm approval (${scan.regionHits.join(", ")}) — hard-denied`,
            { hits: scan.regionHits },
          )
        }
      }

      // X1: snapshot the exe's top-level hwnds BEFORE injection — a new
      // top-level window afterwards is dialog evidence independent of pixels.
      const exeId = os.platform() === "darwin"
        ? (entry.bundleId ?? entry.exe?.path ?? "")
        : (entry.exe?.path ?? "")
      const beforeWinHwnds = new Set(
        (await deps.windows.enumerateByExe(exeId).catch(() => [])).map((w) => w.hwnd),
      )

      // WP2 (§E.6): final abort gate immediately BEFORE the irreversible
      // SendInput — a stop requested during locate/danger/re-L2 phases must
      // still prevent injection. The ps1 side additionally polls the stop
      // flag mid-type (-StopFile).
      if (hit?.layer === "main-model") {
        await deps.securityEnv.assertInjectable(hwnd)
        const live = await deps.windows.infoForHwnd(hwnd)
        assertHwndOwnedByEntry(live, entry)
        if (!live.alive || live.pid !== targetPid) {
          throw new ComputerError("HWND_NOT_OWNED", "computer: model target window process changed")
        }
        if (rectDriftPx(live.rect, shot.rect) !== 0) {
          throw new ComputerError("STALE_SCREENSHOT", "computer: model target window moved before click")
        }
        assertModelPointCurrent?.()
      }
      const abortedPreInject = pollStop() ?? null
      if (abortedPreInject) {
        log("computer.task.aborted", { taskId, seq, channel: abortedPreInject, during: "pre-inject" })
        throw abortChannelError(abortedPreInject, `computer: task aborted by emergency stop (${abortedPreInject}) before injection`)
      }

      // Inject (ps1 re-checks IL/desktop/bounds; type re-checks foreground).
      // Retain the legacy re-focus retry for injectors that permit replay.
      // A producer that may have delivered a prefix must never replay it.
      if (action.action === "type") {
        const typeKey = action.text
        const priorFails = typeNoEffectCounts.get(typeKey) ?? 0
        if (priorFails >= 2) {
          throw new ComputerError(
            "TYPE_NO_EFFECT",
            `computer: type of the same text already failed twice this task — refusing further retries (posted≠verified storm guard)`,
          )
        }
        try {
          await deps.injector.typeText(hwnd, action.text)
        } catch (typeErr) {
          if (deps.injector.retryTypeAfterFailure === false) throw typeErr
          assertTypeRecoveryCurrent(typeErr)
          typeNoEffectCounts.set(typeKey, priorFails + 1)
          if (priorFails === 0) {
            // First failure: try one preferForeground-style re-raise then retype.
            let focusError: unknown
            try {
              await deps.injector.forceForeground(hwnd)
            } catch (err) { focusError = err }
            assertTypeRecoveryCurrent(focusError)
            try {
              await deps.injector.typeText(hwnd, action.text)
              typeNoEffectCounts.set(typeKey, 0) // recovered
            } catch (retryErr) {
              assertTypeRecoveryCurrent(retryErr)
              typeNoEffectCounts.set(typeKey, 2)
              throw new ComputerError(
                "TYPE_NO_EFFECT",
                `computer: type had no effect after one re-focus retry: ${String((typeErr as Error)?.message ?? typeErr)}`,
              )
            }
          } else {
            throw new ComputerError(
              "TYPE_NO_EFFECT",
              `computer: type had no effect: ${String((typeErr as Error)?.message ?? typeErr)}`,
            )
          }
        }
      } else if (action.action === "key") {
        deliveryRoute = "sendinput"
        await deps.injector.keyChord(hwnd, action.keys.map((k) => k.toLowerCase()))
      } else if (action.action === "scroll") {
        if (pointClient) {
          assertClickClearsCompanionUi(infoLive.rect.x + pointClient.x, infoLive.rect.y + pointClient.y)
        }
        deliveryRoute = "sendinput"
        await deps.injector.scroll(hwnd, pointClient!.x, pointClient!.y, action.delta)
      } else if (action.action === "drag") {
        if (pointClient) {
          assertClickClearsCompanionUi(infoLive.rect.x + pointClient.x, infoLive.rect.y + pointClient.y)
        }
        deliveryRoute = "sendinput"
        await deps.injector.drag(hwnd, pointClient!.x, pointClient!.y, action.x2, action.y2)
      } else {
        if (pointClient) {
          assertClickClearsCompanionUi(infoLive.rect.x + pointClient.x, infoLive.rect.y + pointClient.y)
        }
        // #572 — BACKGROUND delivery. Try a UIA **action pattern** first, so the target never
        // has to be raised to the foreground; raising it costs a one-shot L2 confirmation
        // (#530) and made multi-step tasks effectively unreachable (#534).
        //
        // Deliberately narrow, and not only out of caution:
        //   * left click ONLY — UIA has no right-click or double-click pattern. InvokePattern
        //     *is* "activate", i.e. a left click; there is no semantically valid mapping for
        //     the other kinds, so they keep the coordinate path outright.
        //   * an explicit text anchor AND a hit that UIA **and** OCR both agreed on
        //     (`crossverified` + `uia+ocr`), so we act on an element two independent sources
        //     already identified.
        //   * a live identity to re-verify against.
        // Everything else is unchanged. This is the only cell the capability ledger currently
        // records as background-proven (docs/computer-capability-ledger.md §3.3: WPF).
        //
        // Critically, this REPLACES ONLY THE DELIVERY STEP. Budget, the rate window and the
        // A2.1 task-induced-dialog invariant below all still run unconditionally, because we
        // fall through to them rather than returning early. The UIA route must not be able to
        // skip an adversary-mandated check.
        let deliveredInBackground = false
        const invokeUia = deps.injector.invokeUia?.bind(deps.injector)
        if (
          !invokeUia ||
          action.action !== "click" ||
          typeof action.target !== "string" ||
          action.target.length === 0 ||
          !crossverified ||
          crossverifyChannel !== "uia+ocr" ||
          !uiaIdentity
        ) {
          // Not a background-eligible action — leave the path exactly as it was.
        } else {
          // "invoke" only. "auto" also treats Select/Toggle success as a click.
          // A background target need not own the foreground before or after
          // Invoke. Only a valid unchanged observation can excuse that one
          // post-action channel; every popup/pixel channel still runs below.
          try {
            const before = await deps.injector.foregroundHwnd()
            if (Number.isSafeInteger(before) && before > 0) uiaForegroundBefore = before
          } catch {
            // Observation unavailable: retain the existing conservative check.
          }
          // This observation adds an await after the common pre-inject fence.
          const abortedBeforeUia = pollStop() ?? null
          if (abortedBeforeUia !== null) {
            throw abortChannelError(abortedBeforeUia, `computer: task aborted by emergency stop (${abortedBeforeUia}) before uia delivery`)
          }
          const r = await invokeUia(hwnd, uiaIdentity.name, "invoke", {
            expectControlType: uiaIdentity.controlType,
            expectAutomationId: uiaIdentity.automationId,
          })
          if (r.ok && r.mode === "invoke") {
            deliveredInBackground = true
            deliveryRoute = "uia_pattern"
            deliveryMode = r.mode
            log("computer.uia_invoke", {
              taskId,
              target: action.target,
              mode: r.mode,
              controlType: r.controlType,
              automationId: r.automationId,
              tried: r.tried,
              foreground: false,
            })
          } else if (!r.ok && r.reason === "aborted") {
            // The delivery script saw the emergency-stop flag. This is NOT a fallback case:
            // retrying through the coordinate path would inject *after* the user stopped the
            // task. The coordinate path only survives this today because computer-input.ps1
            // separately re-checks the same flag — i.e. by luck, not by design. Abort here so
            // it is design.
            const channel = pollStop() ?? "hotkey"
            log("computer.task.aborted", { taskId, seq, channel, via: "uia_invoke" })
            throw abortChannelError(channel, "computer: task aborted by emergency stop (uia delivery)")
          } else if (!r.ok && r.terminal === true) {
            // The action may already have happened or its identity/client is invalid.
            // Never turn an uncertain first action into a second coordinate action.
            throw new ComputerError("INJECT_FAILED", "computer: background UIA delivery refused without coordinate retry", { reason: r.reason })
          } else {
            // Fall back to the coordinate path. The reason travels verbatim — a silent
            // downgrade is exactly the failure mode we are trying to eliminate (#532 class),
            // and an unrecognised state must not be rounded off to a confident wrong answer.
            deliveryRoute = "uia_fallback"
            log("computer.uia_invoke_fallback", {
              taskId,
              target: action.target,
              reason: r.ok ? "not_invoke" : r.reason,
              detail: r.ok ? `mode=${r.mode}` : r.detail,
            })
          }
        }
        if (!deliveredInBackground) {
          deliveryRoute = deliveryRoute ?? "sendinput"
          // UIA delivery awaited above: a stop may have arrived after the common fence.
          if (deliveryRoute === "uia_fallback") {
            const abortedBeforeFallback = pollStop() ?? null
            if (abortedBeforeFallback !== null) {
              log("computer.task.aborted", { taskId, seq, channel: abortedBeforeFallback, via: "coordinate_fallback" })
              throw abortChannelError(abortedBeforeFallback, `computer: task aborted by emergency stop (${abortedBeforeFallback}) before coordinate fallback`)
            }
          }
          await deps.injector.click(hwnd, pointClient!.x, pointClient!.y, action.action)
        }
      }
      budget -= 1
      // Y7: only a SUCCESSFUL dispatch consumes the session rate window.
      try {
        deps.onActionInjected?.()
      } catch {
        /* best-effort */
      }

      // A2.1 — task-induced dialog invariant (post-action): a new foreground
      // window OR a large whole-window change => pause + re-L2. Conservative
      // direction: false positives pause the task, never the reverse.
      // X1: a whole-window ratio quantitatively misses LOCAL popups (a 500x350
      // dialog in a 1054x736 window measures ~0.12 — far under 0.3), so the
      // detector is an OR over FOUR independent channels: foreground change,
      // new top-level window of the same exe, whole-window diff, and the two
      // zoned metrics (8x8 macro-zone coverage; largest 4-connected blob).
      // Absent zoned channels (old script, fakes) simply do not participate.
      // NOTE: the diff must run BEFORE any sealing — the sealer deletes raws.
      const afterShot = await trackCapture(hwnd)
      // Diagnostic foreground probe — drives the `fg !== 0 && fg !== hwnd`
      // channel of dialogSuspected. If the probe throws ForegroundProbeBrokenError
      // (binary hiccup / spawn fail), degrade to fg=0 (legacy behavior) instead
      // of bubbling to fail(INJECT_FAILED). Note: ensureForeground *inside*
      // click/type/etc still throws — that's the precondition path, correctly
      // fail-closed. This catch only softens the *diagnostic* probe.
      let fg = 0
      try {
        fg = await deps.injector.foregroundHwnd()
      } catch (err) {
        if (!(err instanceof ForegroundProbeBrokenError)) throw err
        log("computer.task.foreground_probe_failed", {
          taskId,
          seq,
          error: (err as Error).message,
        })
      }
      // #723: the unmasked diff stays the decision input for every channel and
      // for isSelfUiYield — masking may never make a pause or a re-confirm
      // easier. Only the pixel channels of dialogSuspected may be suppressed,
      // and only when the pair is proven to differ solely inside our own
      // self-UI: screen-captured frames, occluder rows the capture itself
      // reported inside a fresh basis-tagged registration, and byte-identical
      // frames after masking. Everything is in memory; no frame copy is written.
      const { diffRatio, maxZoneRatio, maxBlobRatio } = await deps.capturer.diff(afterShot.path, shot.path)
      const pixelSuspectedRaw =
        diffRatio > DIALOG_DIFF_THRESHOLD ||
        (maxZoneRatio !== undefined && maxZoneRatio >= DIALOG_ZONE_THRESHOLD) ||
        (maxBlobRatio !== undefined && maxBlobRatio >= DIALOG_BLOB_THRESHOLD)
      const selfUiAfter = getTrustedCompanionUiRects()
      // #723: geometry alone does not make an occluder row ours — a foreign
      // window can sit exactly on the registered rect. The window behind a
      // coinciding row must still exist when the decision is made, and must be
      // a program that hosts our UI (security.companion_ui_exe_basenames). Its
      // place is NOT re-read: the cockpit may have moved since the frame was
      // taken, and each row is already matched against the registration that
      // was live for its own frame. One window-table read per window per step;
      // a read that fails and any doubt are "not ours", which keeps the
      // original detection.
      const selfUiHosts = deps.config.security?.companion_ui_exe_basenames ?? []
      const rowOwners = new Map<number, Promise<boolean>>()
      const isOwnOccluder = (row: OccluderRow): Promise<boolean> => {
        let verdict = rowOwners.get(row.hwnd)
        if (!verdict) {
          verdict = (async () => {
            try {
              const owner = await deps.windows.infoForHwnd(row.hwnd)
              return owner.alive === true && owner.hwnd === row.hwnd && isCompanionUiHostExe(owner.exePath, selfUiHosts)
            } catch {
              // The window is gone, or cannot be read: not ours.
              return false
            }
          })()
          rowOwners.set(row.hwnd, verdict)
        }
        return verdict
      }
      const selfUiExplained =
        pixelSuspectedRaw && (selfUiBefore.length > 0 || selfUiAfter.length > 0) &&
        await framesEqualOutsideSelfUi({
          before: { path: shot.path, rect: shot.rect, observation: captureObservation(shot) },
          after: { path: afterShot.path, rect: afterShot.rect, observation: captureObservation(afterShot) },
          rectsBefore: selfUiBefore,
          rectsAfter: selfUiAfter,
          isOwnOccluder,
          read: (p) => fs.promises.readFile(p),
        })
      const pixelSuspected = pixelSuspectedRaw && !selfUiExplained
      const afterWinHwnds = await deps.windows.enumerateByExe(exeId).catch(() => [])
      const newTopLevel = afterWinHwnds.some((w) => !beforeWinHwnds.has(w.hwnd))
      // WP3 (<5% small-popup channel): drain the WindowOpened subscription —
      // a task-induced window (owned/child popup of the target pid) that the
      // pixel channels and the top-level-hwnd channel both missed. Draining
      // AFTER the injection means each event is attributed to the action that
      // caused it and consumed exactly once (an approved pause never
      // re-triggers on the next action).
      const uiaOpened = uiaWatcher?.drain() ?? []
      // X2 ②: a dead watcher (crash / kill / backstop) is NOT a quiet
      // watcher — log once, record the channel offline for the evidence
      // finalize, and dispose so no later drain mistakes silence for safety.
      if (uiaWatcher?.dead) {
        log("computer.uia.watch_died", { taskId, seq, exitCode: uiaWatcher.exitCode })
        uiaWatchDied = { exitCode: uiaWatcher.exitCode }
        try {
          uiaWatcher.dispose()
        } catch {
          /* best-effort */
        }
        uiaWatcher = null
      }
      const uiaForegroundKept =
        deliveryRoute === "uia_pattern" && uiaForegroundBefore !== undefined && fg === uiaForegroundBefore
      const foregroundUnexpected = fg !== 0 && fg !== hwnd && !uiaForegroundKept
      const dialogSuspected =
        foregroundUnexpected ||
        newTopLevel ||
        uiaOpened.length > 0 ||
        pixelSuspected

      // Seal both frames into the evidence chain (credential neighborhoods
      // pixelated BEFORE the bytes are encrypted; raws deleted by the sealer).
      const beforeSeal = await evidence.sealScreenshot(shot.path, seq, "before", scan.credentialRects)
      sealConsumed(shot.path)
      // X5: the AFTER frame needs its OWN credential scan — the action may
      // have surfaced a credential field that was not present in the before
      // frame (e.g. a password prompt the click triggered). Sealing it with
      // the before frame's blur rects would persist those credentials in
      // cleartext inside the evidence bundle. A7.4 fail-closed: if the after
      // OCR is unavailable the frame is DROPPED (raw swept, hash omitted,
      // note recorded) — an unblurred frame is never persisted.
      let afterSha256: string | undefined
      let afterNote: string | undefined
      let afterOcr: OcrResult | null = null
      let previewImage: string | undefined
      try {
        afterOcr = await deps.locator.ocr(afterShot.path)
      } catch {
        afterOcr = null // any OCR failure → fail-closed drop below
      }
      if (afterOcr === null) {
        await releaseRaw(afterShot.path)
        afterNote = "after frame dropped (OCR unavailable)"
      } else {
        // Seal failures (evidence integrity) propagate — they are NOT
        // misclassified as OCR-unavailable.
        const afterWhole: RectPx = { x: 0, y: 0, width: afterShot.rect.width, height: afterShot.rect.height }
        const afterBlur = scanDanger(afterOcr.words, afterWhole, REGION_CROP_SIZE).credentialRects
        // WP2 (§E.4): panel preview of the AFTER frame — same credential
        // blackout as the evidence seal, crosshair at the actuation point
        // (image coordinates). Built BEFORE sealing (the sealer deletes the
        // raw); when the after OCR was unavailable the frame is dropped, so
        // no unblurred preview can leak either. Best-effort: builder failure
        // degrades to "no image".
        if (deps.previewBuilder) {
          try {
            const imgPoint = pointClient
              ? clientToImage(pointClient, afterShot)
              : undefined
            previewImage = (await deps.previewBuilder.build(afterShot.path, imgPoint, afterBlur)) ?? undefined
          } catch {
            /* degrade to no image */
          }
        }
        const afterSeal = await evidence.sealScreenshot(afterShot.path, seq, "after", afterBlur)
        sealConsumed(afterShot.path)
        afterSha256 = afterSeal.sha256
      }

      await evidence.appendAction({
        seq,
        action: action.action,
        ...(captureObservation(shot) ? { beforeObservation: captureObservation(shot)! } : {}),
        ...(captureObservation(afterShot) ? { afterObservation: captureObservation(afterShot)! } : {}),
        ...observationFields(afterShot),
        x: pointClient?.x,
        y: pointClient?.y,
        layer: hit?.layer,
        confidence: hit?.confidence,
        crossverified,
        ...(crossverifyChannel ? { crossverifyChannel } : {}),
        ...(deliveryRoute ? { delivery: deliveryRoute } : {}),
        ...(deliveryMode ? { deliveryMode } : {}),
        uncrossverified,
        ...(locateAttempts ? { locateAttempts } : {}),
        ...(witnessStrength ? { witness: witnessStrength } : {}),
        dangerScan: {
          regionLevel: scan.regionLevel,
          windowLevel: scan.windowLevel,
          regionHits: scan.regionHits,
          windowHits: scan.windowHits,
        },
        beforeSha256: beforeSeal.sha256,
        ...(afterSha256 !== undefined ? { afterSha256 } : {}),
        ...(afterNote !== undefined ? { note: afterNote } : {}),
        durationMs: now() - startedAt,
      })
      // Grill G1: honest posted/verified. Coordinate injects post events but
      // cannot claim semantic success without a later verify layer (S-semantic
      // Notes/Mail uses host_write). type/key → verified:false; click with
      // pixel-region crossverify → verified:true as best-effort UX signal.
      const posted = true
      const verified =
        action.action === "type" || action.action === "key"
          ? false
          : crossverified === true
      steps.push({
        seq,
        action: action.action,
        ...observationFields(afterShot),
        ok: true,
        posted,
        verified,
        layer: hit?.layer,
        confidence: hit?.confidence,
        x: pointClient?.x,
        y: pointClient?.y,
        crossverified,
        ...(crossverifyChannel ? { crossverifyChannel } : {}),
        ...(locateAttempts ? { locateAttempts } : {}),
      })
      emit({
        event: "step",
        taskId,
        seq,
        action: action.action,
        ...observationFields(afterShot),
        ...(pointClient ? { x: pointClient.x, y: pointClient.y } : {}),
        budgetLeft: budget,
        // P3:step caption 与 L2 caption 共用同一字符类清洗(锚文本是 LLM
        // 生成的不可信内容,U+2028/零宽字符可在 pre-wrap 语境伪造行)。
        caption: sanitizeComputerCaption(captionOf(action)),
        ...(previewImage ? { previewImage } : {}),
        // WP4: 透传证据链同源的定位可观测字段(不改任何决策逻辑)。
        durationMs: now() - startedAt,
        ...(hit ? { layer: hit.layer, confidence: hit.confidence } : {}),
        ...(locateAttempts ? { locateAttempts } : {}),
        crossverified,
        ...(crossverifyChannel ? { crossverifyChannel } : {}),
      })

      if (dialogSuspected) {
        // WP2 (§E.2.4) — classify the foreground change: when the foreground
        // window now belongs to a DIFFERENT process than the whitelisted exe,
        // this is a FOREGROUND YIELD (借尸还魂 — a foreign window covered the
        // target), not a task-induced dialog. Same conservative pause + re-L2,
        // but the reason names the foreign process and the audit event
        // distinguishes the channels. Probe failure = treated as foreign
        // (fail-closed direction).
        let fgYielded = false
        let fgOwnerExe: string | null = null
        if (foregroundUnexpected) {
          try {
            fgOwnerExe = (await deps.windows.infoForHwnd(fg)).exePath
          } catch {
            fgOwnerExe = null
          }
          // Ownership anchor matches policy.ts: bundleId on macOS (entries may
          // carry NO exe.path — entry.exe!.path would throw), exe path on win.
          const entryAnchor = os.platform() === "darwin"
            ? (entry.bundleId ?? entry.exe?.path ?? "")
            : (entry.exe?.path ?? "")
          fgYielded = fgOwnerExe === null || entryAnchor === "" || normalizeExePath(fgOwnerExe) !== normalizeExePath(entryAnchor)
        }
        log(fgYielded ? "computer.task.foreground_yielded" : "computer.task.dialog_suspected", {
          taskId,
          seq,
          fgChanged: fg !== hwnd && !uiaForegroundKept,
          fgOwnerExe,
          newTopLevel,
          uiaWindowOpened: uiaOpened.length,
          // UI class only (e.g. "WindowsForms10.Window.8...") — never the
          // window title, which is user content (same privacy rule as the
          // watcher ps1, which omits Name from its event lines).
          uiaWindowClass: uiaOpened[0]?.className,
          diffRatio,
          maxZoneRatio,
          maxBlobRatio,
          selfUiExplained,
        })
        // UX-spike 2026-07-23 + macOS fix 2026-07-25 — FOREGROUND-YIELD self-UI
        // recovery. Product model: user authorizes in the Chrome side panel
        // (Chrome becomes frontmost). That is EXPECTED, not "foreign takeover".
        // Matching only exeBasename() broke macOS: WindowInfo.exePath is the
        // bundle id `com.google.Chrome`, and exeBasename → "com", so every
        // Allow click re-L2'd with "前台被 Chrome 接管" (thread 3ffkgl paradox:
        // authorize in plugin AND keep WeChat frontmost). isCompanionUiOwner
        // handles Windows paths + macOS bundle ids.
        // When (a) FG is our UI host AND (b) no other dialog channel fired,
        // silently re-raise the target and continue — no re-L2.
        const selfUiBasenames = deps.config.security?.companion_ui_exe_basenames ?? []
        const isSelfUiYield =
          fgYielded &&
          isCompanionUiOwner(fgOwnerExe, selfUiBasenames) &&
          !newTopLevel &&
          uiaOpened.length === 0 &&
          diffRatio <= DIALOG_DIFF_THRESHOLD &&
          (maxZoneRatio === undefined || maxZoneRatio < DIALOG_ZONE_THRESHOLD) &&
          (maxBlobRatio === undefined || maxBlobRatio < DIALOG_BLOB_THRESHOLD)
        if (isSelfUiYield) {
          log("computer.task.foreground_yielded.self_ui", {
            taskId,
            seq,
            fgOwnerExe,
          })
          const raised = await deps.injector.forceForeground(hwnd).catch(() => false)
          if (raised) {
            // Target is foreground again — continue the task without a pause.
            continue
          }
          // Re-raise failed (foreground lock / dead hwnd) — fail safe: fall
          // through to the re-L2 pause so a human decides.
          log("computer.task.foreground_yielded.self_ui.reraise_failed", { taskId, seq })
        }
        const fgName = fgOwnerExe ? fgOwnerExe.split(/[\\/]/).pop() : "unknown"
        const ok = await reL2(
          fgYielded
            ? `前台窗口被其他进程（${fgName}）接管——目标窗口已让位，继续注入可能落在非白名单窗口上。请检查屏幕后决定是否继续。`
            : "本任务的操作引发了新对话框或大面积界面变化（确认型对话框的按钮不会由 agent 点击）。请检查目标窗口后决定是否继续。",
          [fgYielded ? "computer.foreground_yielded" : "computer.task_induced_dialog"],
          seq,
        )
        if (!ok) {
          throw new ComputerError("DIALOG_PAUSED_DENIED", "computer: task paused on a suspected task-induced dialog; continuation denied")
        }
      }
    } catch (err) {
      return fail(err instanceof ComputerError ? err : new ComputerError("INJECT_FAILED", String((err as Error)?.message ?? err)))
    }
  }

  const result: ComputerTaskResult = {
    success: true,
    taskId,
    evidenceDir: evidence.dir,
    completedActions: steps.filter((s) => s.ok).length,
    totalActions: params.actions.length,
    steps,
    // Grill G1: aggregate honesty for LLM — do not claim all steps verified.
    posted_steps: steps.filter((s: any) => s.posted === true).length,
    verified_steps: steps.filter((s: any) => s.verified === true).length,
  }
  await sweepRaws() // normally a no-op — every frame was sealed or released
  try {
    uiaWatcher?.dispose()
    uiaWatcher = null
  } catch {
    /* best-effort — the ps1 self-destructs at -MaxSeconds regardless */
  }
  await evidence.finalize({ ok: true, completed: result.completedActions, total: result.totalActions, uiaWatcher: uiaWatcherLiveness() })
  try { assertReadCurrent() } catch (error) { return fail(error as ComputerError) }
  if (cacheVisualProbeAfterTask && deps.currentConfig?.().apps?.entries?.[entry.token] === entry) {
    try { cacheVisualProbeAfterTask() } catch { /* optional UIA cache */ }
  }
  log("computer.task.completed", { taskId, completed: result.completedActions, total: result.totalActions })
  emit({ event: "finished", taskId, ok: true, completed: result.completedActions, total: result.totalActions, evidenceDir: evidence.dir })
  return result
}
