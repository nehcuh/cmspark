import { recognitionLanguage, transcriptionLocale, transcriptionText } from "./transcription-language"
import { isTinyAsrModelId, tinyAsrLanguage } from "./local-stt-models"
import { runTinyAsr, TinyAsrError } from "./tinyasr-runner"
// Local engines share the STT session, cancellation and meeting queue.
// Peer-bound max-1 session; model path allowlist; injectable runner/binary/probe.

import * as path from "node:path"

import {
  allWhisperSearchRoots,
  resolveWhisperArch,
  resolveWhisperBinary,
  resolveWhisperCliOnPath,
  type ResolveWhisperBinaryResult,
} from "./binary-resolve"
import { whisperPinResolveOpts } from "./whisper-binary-pins"
import {
  STT_INFER_MAX_MS,
  STT_MAX_RECORD_MS,
  STT_PARTIAL_INFER_MAX_MS,
  STT_PARTIAL_MIN_AUDIO_BYTES,
  STT_PARTIAL_MIN_INTERVAL_MS,
  STT_UPLOAD_IDLE_MS,
  isSttModelId,
  type SttModelId,
} from "./session-caps"
import { audioBodyForWhisper } from "./pcm-wav"
import {
  SttSessionCore,
  type SttSessionErrorCode,
  type SttSessionStart,
} from "./stt-session-core"
import {
  createSessionDir,
  gcOrphanSessions,
  removeSessionDir,
  sanitizeSessionId,
  writeSessionFile,
} from "./stt-tmp"
import { whisperModelDirName } from "./whisper-catalog"
import {
  probeWhisperModelDir,
  resolveWhisperRoot,
} from "./whisper-download"
import {
  getWhisperModelFiles,
  loadWhisperManifest,
  type WhisperManifest,
} from "./whisper-manifest"
import { MAC_METAL_CANDIDATE_PUBLISHED } from "./whisper-acceleration"
import {
  runWhisperTranscribe,
  WhisperRunnerError,
  type WhisperRunResult,
} from "./whisper-runner"
import { runWinSapiTranscribe, SAPI_HELPER_TIMEOUT_MS, WinSapiError } from "./win-sapi"
import { MeetingPcmCapture, type MeetingPcmCaptureDeps } from "./meeting-pcm-capture"
import { type CaptureIdentity } from "./meeting-pcm-contract"
import type { PcmSegment } from "./meeting-pcm-queue"

// --- result types -------------------------------------------------------------

export type SttServiceErrorCode =
  | SttSessionErrorCode
  | "model_missing"
  | "model_language_mismatch"
  | "tinyasr_runtime_missing"
  | "binary_missing"
  | "hash_fail"
  | "infer_timeout"
  | "empty_result"
  | "peer_mismatch"
  | "resource_conflict"
  | "infer_failed"
  | "binary_broken"
  | "oom"
  | "invalid_session_id"
  | "partial_skipped"
  | "partial_busy"
  | import("./external-asr-client").ExternalTranscribeCode
  | "external_configuration_changed"
  // #259 system engine (Windows SAPI)
  | "system_engine_failed"
  | "system_unavailable"
  | "system_lang_unsupported"

/** Runner fact for a missing verified CPU component. Not a user-facing string. */
export type SttCpuComponentDiagnostic = {
  runnerCode: "backend_unavailable"
  reason: string
}

export type SttServiceResult =
  | { ok: true; text?: string; ms?: number; modelId?: string }
  | {
      ok: false
      code: SttServiceErrorCode
      message: string
      diagnostic?: SttCpuComponentDiagnostic
    }

const CPU_COMPONENT_UNAVAILABLE_PREFIX = "verified CPU whisper binary unavailable"
const CPU_COMPONENT_UNAVAILABLE_MESSAGE =
  "独立的 CPU 听写组件不可用，请检查本机听写组件后重试"

/** Only the verified-CPU miss. Windows GPU uses a different unavailable sentence. */
function cpuComponentDiagnostic(error: unknown): SttCpuComponentDiagnostic | null {
  if (!(error instanceof WhisperRunnerError) || error.code !== "backend_unavailable") return null
  if (error.message === CPU_COMPONENT_UNAVAILABLE_PREFIX) {
    return { runnerCode: "backend_unavailable", reason: "unspecified" }
  }
  const tagged = `${CPU_COMPONENT_UNAVAILABLE_PREFIX}: `
  if (!error.message.startsWith(tagged)) return null
  const reason = error.message.slice(tagged.length)
  if (!/^[a-z0-9_]{1,64}$/.test(reason)) {
    return { runnerCode: "backend_unavailable", reason: "unspecified" }
  }
  return { runnerCode: "backend_unavailable", reason }
}

async function recordCpuComponentUnavailable(diagnostic: SttCpuComponentDiagnostic): Promise<void> {
  try {
    const { logger } = await import("../logger")
    logger.warn("voice.stt.cpu_component_unavailable", diagnostic)
  } catch {
    /* logger optional in tests */
  }
}

function cpuComponentUnavailableResult(
  code: "infer_failed" | "partial_skipped",
  diagnostic: SttCpuComponentDiagnostic,
): SttServiceResult {
  return { ok: false, code, message: CPU_COMPONENT_UNAVAILABLE_MESSAGE, diagnostic }
}

export type SttStartRequest = SttSessionStart & { lang?: string }

export type WhisperRunnerFn = (opts: {
  binaryPath: string
  modelPath: string
  audioPath: string
  lang?: string
  timeoutMs?: number
  signal?: AbortSignal
}) => Promise<WhisperRunResult>

export type ProbeModelFn = (
  modelId: SttModelId,
  rootDir?: string,
) => { status: "ready" | "absent" | "incomplete"; error?: string }

export type SttSessionServiceDeps = {
  systemLocale?: string
  /** Companion data dir (…/.cmspark-agent or test temp). */
  dataDir: string
  now?: () => number
  /** Override whisper runner (tests inject fake). */
  runWhisper?: WhisperRunnerFn
  /** Override binary resolve. */
  resolveBinary?: () => ResolveWhisperBinaryResult
  /** Override model readiness probe. */
  probeModel?: ProbeModelFn
  /** Override model path resolve (still should be under whisper root). */
  resolveModelPath?: (modelId: SttModelId) => string | null
  /** Whisper models root override. */
  whisperRoot?: string
  /** Companion package root for default binary search. */
  companionRoot?: string
  /** Manifest override (tests). */
  manifest?: WhisperManifest
  maxRecordMs?: number
  uploadIdleMs?: number
  inferMaxMs?: number
  lang?: string
  /** #259: override SAPI runner (tests inject fake). */
  runSapi?: typeof runWinSapiTranscribe
}

type BoundSession = {
  peerId: string
  sessionId: string
  lang?: string
  /** "" for system sessions (no whisper model involved). */
  modelId: SttModelId | ""
  engine: "local" | "system"
  format: "pcm_s16le" | "wav"
  abortController: AbortController
  recordTimer?: ReturnType<typeof setTimeout>
  idleTimer?: ReturnType<typeof setTimeout>
  sessionDir?: string
  /** True while final whisper child is running (end). */
  inferring: boolean
  /** M2: last partial hypothesis start (rate limit). */
  lastPartialAt?: number
  /** M2: in-flight partial abort (cancelled when a newer partial or end starts). */
  partialAbort?: AbortController
  partialInferring?: boolean
}

// --- service ------------------------------------------------------------------

export class SttSessionService {
  private readonly core: SttSessionCore
  private readonly deps: SttSessionServiceDeps
  private bound: BoundSession | null = null
  private continuous: MeetingPcmCapture | null = null

  constructor(deps: SttSessionServiceDeps) {
    if (!deps.dataDir) throw new Error("SttSessionService requires dataDir")
    this.deps = deps
    this.core = new SttSessionCore(deps.now ?? (() => Date.now()))
  }

  private runWhisper(opts: Parameters<WhisperRunnerFn>[0]): Promise<WhisperRunResult> {
    if (this.deps.runWhisper) return this.deps.runWhisper(opts)
    return runWhisperTranscribe({
      ...opts,
      acceleration: {
        dataDir: this.deps.dataDir,
        // MAC_METAL_CANDIDATE_PUBLISHED is the unpublished switch, not a saved
        // user choice. It stays false, so the default child is the CPU binary.
        // Publishing has to read an explicit saved choice. Turning this constant
        // on would try Metal for every Apple Silicon user.
        ...(MAC_METAL_CANDIDATE_PUBLISHED ? { explicitBackend: "metal" as const } : {}),
      },
    })
  }

  getActive(): ReturnType<SttSessionCore["getActive"]> {
    return this.core.getActive()
  }

  getBoundPeerId(): string | null {
    return this.continuous?.peerId ?? this.bound?.peerId ?? null
  }

  getMeetingCapture(): MeetingPcmCapture | null { return this.continuous }

  reserveMeetingCapture(identity: CaptureIdentity, peerId: string,
    deps: Pick<MeetingPcmCaptureDeps, "persist" | "checkpoint" | "send" | "recording">, speaker?: string,
    live?: { target: string; segmentFrames: number; transcribe?: (wav: Buffer, lang?: string) => Promise<SttServiceResult>; abort?: () => void }): MeetingPcmCapture | null {
    if (!peerId || this.continuous || this.bound || this.core.getActive()) return null
    const capture: MeetingPcmCapture = new MeetingPcmCapture(identity, peerId, {
      ...deps, now: this.deps.now,
      run: (segment, request) => live?.transcribe ? live.transcribe(segment.wav, request.lang) : this.runMeetingSegment(capture, segment, request),
      abortRun: () => {
        if (this.continuous !== capture) return
        // Keep the bound and protected reservation until the actual runner settles.
        live?.abort?.()
        this.bound?.abortController.abort()
      },
      retired: () => { if (this.continuous === capture) this.continuous = null },
    }, speaker, live?.target, live?.segmentFrames)
    this.continuous = capture
    return capture
  }

  prepareMeetingCapture(req: SttStartRequest, peerId: string, captureId: string, epoch: number): SttServiceResult {
    const capture = this.continuous
    if (!capture?.owns(peerId, captureId, epoch)) return { ok: false, code: "peer_mismatch", message: "capture not owned" }
    if (!capture.matchesRequest(req)) return { ok: false, code: "invalid_format", message: "capture model/engine request changed" }
    const ready = this.checkMeetingModelReady(req)
    if (!ready.ok) return ready
    capture.activate(req)
    return { ok: true }
  }

  checkMeetingModelReady(req: SttStartRequest): SttServiceResult {
    if (req.format !== "pcm_s16le" || req.sampleRate !== 16000 || req.channels !== 1 || req.maxMs !== undefined) {
      return { ok: false, code: "invalid_format", message: "q1 requires fixed PCM format" }
    }
    return req.engine === "system" ? { ok: true } : this.checkLocalModel(req)
  }

  private checkLocalModel(req: SttStartRequest): SttServiceResult {
    if (!isSttModelId(req.modelId)) return { ok: false, code: "invalid_model", message: "invalid model" }
    if (isTinyAsrModelId(req.modelId) && !tinyAsrLanguage(req.modelId, req.lang)) {
      return { ok: false, code: "model_language_mismatch", message: "请使用与听写语言相符的 TinyASR 语言包" }
    }
    const probe = this.deps.probeModel ?? ((id, root) => probeWhisperModelDir(id, root, this.deps.manifest))
    const p = probe(req.modelId, this.whisperRoot())
    if (p.error === "tinyasr-runtime-missing") {
      return { ok: false, code: "tinyasr_runtime_missing", message: "TinyASR 本地组件损坏或缺失，请重新安装 CMspark" }
    }
    if (p.status !== "ready") return { ok: false, code: "model_missing", message: "model not ready" }
    return { ok: true }
  }

  private async runMeetingSegment(capture: MeetingPcmCapture, segment: PcmSegment, request: SttStartRequest): Promise<SttServiceResult> {
    if (this.continuous !== capture) return { ok: false, code: "aborted", message: "capture retired" }
    const sessionId = `${capture.identity.capture_id}-${capture.identity.capture_epoch}-s${segment.index}`
    const start = this.startBound({ ...request, sessionId, format: "wav", maxMs: 8000 }, capture.peerId, capture)
    if (!start.ok) return start
    this.clearTimersOnly()
    const bound = this.bound!
    // The queue owns one immutable WAV. Do not concat PCM into the legacy core
    // and then wrap another copy; preserve the one-segment allocation bound.
    this.core.end(sessionId, 0)
    return this.transcribeAudio(segment.wav, bound)
  }

  /**
   * Start a new STT session bound to peerId.
   * Probes model readiness; rejects unsafe sessionId.
   */
  start(req: SttStartRequest, peerId: string): SttServiceResult {
    return this.startBound(req, peerId)
  }

  private startBound(req: SttStartRequest, peerId: string, owner?: MeetingPcmCapture): SttServiceResult {
    if (this.continuous && this.continuous !== owner) {
      return { ok: false, code: "resource_conflict", message: "continuous meeting owns STT slot" }
    }
    if (!peerId) {
      return { ok: false, code: "peer_mismatch", message: "peerId required" }
    }
    try {
      sanitizeSessionId(req.sessionId)
    } catch (e) {
      return {
        ok: false,
        code: "invalid_session_id",
        message: e instanceof Error ? e.message : "invalid sessionId",
      }
    }

    const engine = req.engine === "system" ? "system" : "local"
    if (engine === "local" && !isSttModelId(req.modelId)) {
      return { ok: false, code: "invalid_model", message: `unknown modelId: ${req.modelId}` }
    }

    // Claude N2: refuse start while prior final/partial still inferring
    if (this.bound?.inferring || this.bound?.partialInferring) {
      return {
        ok: false,
        code: "resource_conflict",
        message: "previous STT infer still in progress",
      }
    }

    const useSystem = engine === "local" && isTinyAsrModelId(req.modelId) && (!req.lang || req.lang === "auto")
    let lang = transcriptionLocale(useSystem ? "system" : req.lang, this.deps.systemLocale)
    if (engine === "local") {
      const ready = this.checkLocalModel(req)
      if (!ready.ok) return ready
      if (isTinyAsrModelId(req.modelId)) {
        // A system locale may be outside this pack. Preserve Chinese script
        // preferences when it matches, otherwise use the pack's first language.
        const code = tinyAsrLanguage(req.modelId, req.lang, lang)
        if (recognitionLanguage(lang) !== code) lang = code
      }
    }

    const r = this.core.start(req)
    if (!r.ok) return r

    // Drop any leftover bound from ended/aborted without peer
    this.clearTimersOnly()
    const ac = new AbortController()
    this.bound = {
      lang,
      peerId,
      sessionId: req.sessionId,
      modelId: engine === "system" ? "" : (req.modelId as SttModelId),
      engine,
      format: req.format,
      abortController: ac,
      inferring: false,
    }
    this.armRecordTimer()
    this.armIdleTimer()
    return { ok: true }
  }

  chunk(sessionId: string, seq: number, data: Buffer, peerId: string): SttServiceResult {
    if (this.continuous) return { ok: false, code: "resource_conflict", message: "protected continuous capture" }
    const peer = this.requirePeer(peerId, sessionId)
    if (!peer.ok) return peer
    const r = this.core.appendChunk(sessionId, seq, data)
    if (r.ok) this.armIdleTimer()
    return r
  }

  /**
   * M2 progressive hypothesis: snapshot receiving audio → local model → text, session stays open.
   * Rate-limited; skips when too little audio / final inferring / too soon.
   * Not decoder-token streaming — offline re-decode of cumulative audio so far.
   */
  async partial(sessionId: string, peerId: string): Promise<SttServiceResult> {
    if (this.continuous) return { ok: false, code: "partial_skipped", message: "continuous status only" }
    const peer = this.requirePeer(peerId, sessionId)
    if (!peer.ok) return peer
    const bound = this.bound!
    // #259: SAPI is batch — no progressive hypotheses for system sessions.
    if (bound.engine === "system") {
      return { ok: false, code: "partial_skipped", message: "system engine is batch (no partial)" }
    }
    // large-v3-turbo full load ~1.6GB and 30–90s even for short audio — progressive
    // re-decode would stack with final end() and freeze/kill the host on Windows SEA.
    // Hold-to-talk continuous still works; interim hypothesis is medium/small only.
    if (bound.modelId === "large-v3-turbo") {
      return {
        ok: false,
        code: "partial_skipped",
        message: "partial disabled for large-v3-turbo (final-only)",
      }
    }
    if (bound.inferring) {
      return { ok: false, code: "partial_busy", message: "final infer in progress" }
    }
    // F2 fix: do NOT cancel in-flight partial — return busy so client keeps waiting.
    // Cancelling every poll starved medium-model hypotheses (infer > poll gap).
    if (bound.partialInferring) {
      return { ok: false, code: "partial_busy", message: "partial already running" }
    }

    const now = (this.deps.now ?? Date.now)()
    if (
      bound.lastPartialAt != null &&
      now - bound.lastPartialAt < STT_PARTIAL_MIN_INTERVAL_MS
    ) {
      return { ok: false, code: "partial_skipped", message: "partial rate limited" }
    }

    const snap = this.core.snapshotAudio(sessionId)
    if (!snap.ok) return snap
    if (!("audio" in snap) || !snap.audio || snap.bytes < STT_PARTIAL_MIN_AUDIO_BYTES) {
      return { ok: false, code: "partial_skipped", message: "insufficient audio for partial" }
    }

    const pac = new AbortController()
    bound.partialAbort = pac
    bound.partialInferring = true
    bound.lastPartialAt = now

    let sessionDir: string | undefined
    try {
      if (isTinyAsrModelId(bound.modelId)) {
        const result = await runTinyAsr({
          root: this.whisperRoot(), modelId: bound.modelId, language: bound.lang,
          audio: snap.audio, format: bound.format, signal: pac.signal, timeoutMs: STT_PARTIAL_INFER_MAX_MS,
        })
        bound.partialInferring = false
        if (this.bound !== bound || bound.inferring || pac.signal.aborted) {
          return { ok: false, code: "partial_skipped", message: "session advanced" }
        }
        return { ok: true, ...result, text: transcriptionText(result.text, bound.lang), modelId: bound.modelId }
      }
      const binRes = this.resolveBinary()
      if (!binRes.ok) {
        bound.partialInferring = false
        const code =
          binRes.reason === "hash_mismatch" ? "hash_fail" : "binary_missing"
        return { ok: false, code, message: binRes.message }
      }
      const modelPath = this.resolveModelPath(bound.modelId as SttModelId)
      if (!modelPath) {
        bound.partialInferring = false
        return { ok: false, code: "model_missing", message: "model path not resolved" }
      }

      const { body, fileName } = audioBodyForWhisper(snap.audio, bound.format)
      // Short partial dir id — avoid sanitizeSessionId 128-char cap on long parent ids
      const partialDirId = `p${(now % 1e10).toString(36)}${Math.floor(Math.random() * 1e4).toString(36)}`
      sessionDir = await createSessionDir(partialDirId, this.deps.dataDir)
      const audioPath = await writeSessionFile(sessionDir, fileName, body)
      // F5: re-check final infer after IO gap
      if (this.bound?.inferring || this.bound?.sessionId !== sessionId) {
        try {
          pac.abort()
        } catch {
          /* */
        }
        await removeSessionDir(sessionDir).catch(() => {})
        sessionDir = undefined
        bound.partialInferring = false
        return { ok: false, code: "partial_skipped", message: "session advanced before run" }
      }
      const result = await this.runWhisper({
        binaryPath: binRes.path,
        modelPath,
        audioPath,
        lang: recognitionLanguage(bound.lang ?? this.deps.lang) ?? "zh",
        timeoutMs: STT_PARTIAL_INFER_MAX_MS,
        signal: pac.signal,
      })
      await removeSessionDir(sessionDir)
      sessionDir = undefined
      if (this.bound === bound) bound.partialInferring = false
      // Drop if session already ended/aborted or superseded
      if (this.bound?.sessionId !== sessionId || this.bound.inferring) {
        return { ok: false, code: "partial_skipped", message: "session advanced" }
      }
      return {
        ok: true,
        text: transcriptionText(result.text ?? "", bound.lang),
        ms: result.ms,
        modelId: bound.modelId,
      }
    } catch (e) {
      if (sessionDir) {
        try {
          await removeSessionDir(sessionDir)
        } catch {
          /* */
        }
      }
      if (this.bound === bound) bound.partialInferring = false
      if (
        pac.signal.aborted ||
        (e instanceof WhisperRunnerError && e.code === "aborted")
      ) {
        return { ok: false, code: "partial_skipped", message: "partial aborted" }
      }
      // Soft: partial timeouts/errors must not tear down the live session (F4)
      if (e instanceof WhisperRunnerError && e.code === "timeout") {
        return { ok: false, code: "partial_skipped", message: "partial timeout" }
      }
      const cpuDiagnostic = cpuComponentDiagnostic(e)
      if (cpuDiagnostic) {
        await recordCpuComponentUnavailable(cpuDiagnostic)
        return cpuComponentUnavailableResult("partial_skipped", cpuDiagnostic)
      }
      return {
        ok: false,
        code: "partial_skipped",
        message: e instanceof Error ? e.message : String(e),
      }
    }
  }

  /**
   * End session and transcribe the final buffer with the bound engine.
   */
  async end(sessionId: string, totalSeq: number, peerId: string): Promise<SttServiceResult> {
    if (this.continuous) return { ok: false, code: "resource_conflict", message: "protected continuous capture" }
    const peer = this.requirePeer(peerId, sessionId)
    if (!peer.ok) return peer

    // Stop upload timers; keep abortController for infer cancel
    this.clearTimersOnly()

    // Cancel in-flight partial before final
    if (this.bound?.partialAbort) {
      try {
        this.bound.partialAbort.abort()
      } catch {
        /* */
      }
    }

    const end = this.core.end(sessionId, totalSeq)
    if (!end.ok) {
      this.dropBound()
      return end
    }

    return this.transcribeAudio(end.audio!, this.bound!)
  }

  private async transcribeAudio(audio: Buffer, bound: BoundSession): Promise<SttServiceResult> {
    const sessionId = bound.sessionId
    const modelId = bound.modelId
    const format = bound.format
    const ac = bound.abortController
    bound.inferring = true

    let sessionDir: string | undefined
    try {
      if (ac.signal.aborted) {
        this.core.clearIfEnded()
        this.dropBound()
        return { ok: false, code: "aborted", message: "session aborted" }
      }

      // #259: system engine — SAPI helper, no whisper binary/model.
      if (bound.engine === "system") {
        sessionDir = await createSessionDir(sessionId, this.deps.dataDir)
        bound.sessionDir = sessionDir
        const { body, fileName } = audioBodyForWhisper(audio, format)
        const audioPath = await writeSessionFile(sessionDir, fileName, body)
        const runSapi = this.deps.runSapi ?? runWinSapiTranscribe
        const result = await runSapi({
          wavPath: audioPath,
          lang: transcriptionLocale(bound.lang ?? this.deps.lang) ?? "zh",
          timeoutMs: SAPI_HELPER_TIMEOUT_MS,
          signal: ac.signal,
        })
        await removeSessionDir(sessionDir)
        sessionDir = undefined
        this.core.clearIfEnded()
        if (this.bound === bound) this.dropBound()
        return { ok: true, text: transcriptionText(result.text, bound.lang), modelId: "" }
      }

      if (isTinyAsrModelId(modelId)) {
        const result = await runTinyAsr({
          root: this.whisperRoot(), modelId, language: bound.lang, audio, format, signal: ac.signal,
          timeoutMs: this.deps.inferMaxMs ?? STT_INFER_MAX_MS,
        })
        if (this.bound !== bound || ac.signal.aborted) return { ok: false, code: "aborted", message: "session aborted" }
        this.core.clearIfEnded()
        this.dropBound()
        return { ok: true, ...result, text: transcriptionText(result.text, bound.lang), modelId }
      }

      const binRes = this.resolveBinary()
      if (!binRes.ok) {
        this.core.clearIfEnded()
        this.dropBound()
        const code =
          binRes.reason === "hash_mismatch" ? "hash_fail" : "binary_missing"
        return { ok: false, code, message: binRes.message }
      }

      const modelPath = this.resolveModelPath(modelId as SttModelId)
      if (!modelPath) {
        this.core.clearIfEnded()
        this.dropBound()
        return { ok: false, code: "model_missing", message: "model path not resolved" }
      }

      sessionDir = await createSessionDir(sessionId, this.deps.dataDir)
      bound.sessionDir = sessionDir
      const { body, fileName } = audioBodyForWhisper(audio, format)
      const audioPath = await writeSessionFile(sessionDir, fileName, body)

      // large models need more wall time (CPU encode of long utterances)
      const baseTimeout = this.deps.inferMaxMs ?? STT_INFER_MAX_MS
      // large-v3-turbo: cold start loads ~1.6GB + Metal pipeline compile; 180s was
      // still too tight on first segments (user:「识别超时」). Prefer medium for meetings.
      const timeoutMs =
        modelId === "large-v3-turbo" ? Math.max(baseTimeout, 300_000) : baseTimeout
      try {
        const { logger } = await import("../logger")
        logger.info("voice.stt.infer.start", {
          modelId,
          binary: path.basename(binRes.path),
          audioBytes: body.length,
          timeoutMs,
        })
      } catch {
        /* logger optional in tests */
      }
      const result = await this.runWhisper({
        binaryPath: binRes.path,
        modelPath,
        audioPath,
        lang: recognitionLanguage(bound.lang ?? this.deps.lang) ?? "zh",
        timeoutMs,
        signal: ac.signal,
      })
      try {
        const { logger } = await import("../logger")
        logger.info("voice.stt.infer.ok", {
          modelId,
          ms: result.ms,
          textLen: (result.text ?? "").length,
        })
      } catch {
        /* */
      }

      await removeSessionDir(sessionDir)
      sessionDir = undefined
      this.core.clearIfEnded()
      // V2: a peer-level abort may have dropped this bound and a retry may have
      // bound a newer session while this infer was unwinding — never drop it.
      if (this.bound === bound) this.dropBound()

      return {
        ok: true,
        text: transcriptionText(result.text ?? "", bound.lang),
        ms: result.ms,
        modelId,
      }
    } catch (e) {
      if (sessionDir) {
        try {
          await removeSessionDir(sessionDir)
        } catch {
          /* best-effort */
        }
      }
      if (this.bound === bound) {
        this.core.clearIfEnded()
        this.dropBound()
      }
      const aborted =
        ac.signal.aborted ||
        (e instanceof WhisperRunnerError && e.code === "aborted") ||
        (e instanceof WinSapiError && e.code === "aborted")
      if (aborted) {
        return { ok: false, code: "aborted", message: "session aborted" }
      }
      if (e instanceof TinyAsrError) return { ok: false, code: e.code, message: e.message }
      if (e instanceof WinSapiError) {
        // #259: honest system-engine errors — never silently drop to browser.
        if (e.code === "system_lang_unsupported") {
          return { ok: false, code: "system_lang_unsupported", message: e.message }
        }
        if (e.code === "not_win32" || e.code === "unavailable") {
          return { ok: false, code: "system_unavailable", message: e.message }
        }
        return { ok: false, code: "system_engine_failed", message: e.message }
      }
      if (e instanceof WhisperRunnerError && e.code === "timeout") {
        return { ok: false, code: "infer_timeout", message: e.message }
      }
      const cpuDiagnostic = cpuComponentDiagnostic(e)
      if (cpuDiagnostic) {
        await recordCpuComponentUnavailable(cpuDiagnostic)
        return cpuComponentUnavailableResult("infer_failed", cpuDiagnostic)
      }
      const msg = e instanceof Error ? e.message : String(e)
      const lower = msg.toLowerCase()
      // Prefer binary_broken over oom when message is dyld/spawn/early-kill
      // (Pi nit: "killed early … OOM" historically mis-mapped to oom).
      if (
        /dyld|library not loaded|image not found|killed early|binary broken|spawn/i.test(
          lower,
        )
      ) {
        return { ok: false, code: "binary_broken", message: msg }
      }
      if (/\booms?\b|out of memory|enomem|cannot allocate/i.test(lower)) {
        return { ok: false, code: "oom", message: msg }
      }
      return { ok: false, code: "infer_failed", message: msg }
    }
  }

  abort(sessionId: string | undefined, peerId: string): SttServiceResult {
    if (this.continuous) return { ok: false, code: "peer_mismatch", message: "protected capture requires exact epoch" }
    if (this.bound) {
      if (this.bound.peerId !== peerId) {
        return { ok: false, code: "peer_mismatch", message: "peer does not own session" }
      }
      // V2: same peer + stale/mismatched sessionId still aborts the bound session
      // (peer-level abort). Conflict retry aborts the rejected sid while the
      // peer's previous session holds the max-1 slot — usually mid-infer, so the
      // 250ms-backoff retry could never win. peerId is the ownership boundary.
      const boundSid = this.bound.sessionId
      try {
        this.bound.abortController.abort()
      } catch {
        /* ignore */
      }
      // F6 / Claude N1: also kill in-flight progressive partial whisper
      try {
        this.bound.partialAbort?.abort()
      } catch {
        /* ignore */
      }
      if (this.bound.sessionDir) {
        void removeSessionDir(this.bound.sessionDir).catch(() => {})
      }
      this.clearTimersOnly()
      const r = this.core.abort(boundSid)
      this.dropBound()
      return r
    }
    this.clearTimersOnly()
    const r = this.core.abort(sessionId)
    this.dropBound()
    return r
  }

  /** Abort without peer check (WS close / shutdown / record-idle timeout). */
  forceAbort(): void {
    if (this.continuous) {
      this.continuous.fail("network_unknown")
      return
    }
    if (this.bound) {
      try {
        this.bound.abortController.abort()
      } catch {
        /* ignore */
      }
      try {
        this.bound.partialAbort?.abort()
      } catch {
        /* ignore */
      }
      if (this.bound.sessionDir) {
        void removeSessionDir(this.bound.sessionDir).catch(() => {})
      }
    }
    this.clearTimersOnly()
    this.core.abort()
    this.dropBound()
  }

  // --- internals --------------------------------------------------------------

  private whisperRoot(): string {
    if (this.deps.whisperRoot) return path.resolve(this.deps.whisperRoot)
    return resolveWhisperRoot({ dataDir: this.deps.dataDir })
  }

  private resolveBinary(): ResolveWhisperBinaryResult {
    if (this.deps.resolveBinary) return this.deps.resolveBinary()
    // Prefer explicit companionRoot; always also search SEA <exeDir>/bin (package.sh).
    const moduleRoot = this.deps.companionRoot ?? path.join(__dirname, "..", "..")
    // P1 CORR-08: include DATA_DIR / user install cache in binary search
    const roots = allWhisperSearchRoots({
      companionRoots: [moduleRoot],
      dataDir: this.deps.dataDir,
    })
    const warch = resolveWhisperArch()
    const pinOpts = whisperPinResolveOpts(warch)
    if (pinOpts.forceUnpinned) {
      console.warn(
        "[voice] CMSPARK_WHISPER_UNPINNED=1 — skipping cmspark-whisper SHA256 pin (dev only)",
      )
    }
    const packaged = resolveWhisperBinary({
      searchRoots: roots,
      expectedSha256: pinOpts.expectedSha256,
      allowUnpinned: pinOpts.allowUnpinned,
    })
    if (packaged.ok) return packaged
    // VOICE-01: no silent PATH fallback in production (ADR-023 L5).
    if (process.env.CMSPARK_WHISPER_PATH_FALLBACK === "1") {
      const pathCli = resolveWhisperCliOnPath()
      if (pathCli) {
        console.warn(
          "[voice] CMSPARK_WHISPER_PATH_FALLBACK=1 — using PATH whisper-cli (unpinned, dev only)",
        )
        return {
          ok: true,
          path: pathCli,
          arch: warch === "unsupported" ? "darwin-arm64" : warch,
          sha256: "path-fallback",
          pinned: false,
        }
      }
    }
    return packaged
  }

  /**
   * Model path only under resolveWhisperRoot + modelId + manifest basename.
   * Never accepts client-supplied paths.
   */
  private resolveModelPath(modelId: SttModelId): string | null {
    if (this.deps.resolveModelPath) {
      const p = this.deps.resolveModelPath(modelId)
      if (!p) return null
      // still enforce under whisper root
      const root = this.whisperRoot()
      const resolved = path.resolve(p)
      if (resolved !== path.resolve(root) && !resolved.startsWith(path.resolve(root) + path.sep)) {
        return null
      }
      return resolved
    }
    const root = this.whisperRoot()
    let files
    try {
      files = getWhisperModelFiles(modelId, this.deps.manifest ?? loadWhisperManifest())
    } catch {
      return null
    }
    const primary = files.find((f) => f.name.endsWith(".bin")) ?? files[0]
    if (!primary) return null
    // manifest schema already requires basename-only
    if (primary.name.includes("..") || primary.name.includes("/") || primary.name.includes("\\")) {
      return null
    }
    const modelPath = path.resolve(root, whisperModelDirName(modelId), primary.name)
    const rootResolved = path.resolve(root)
    if (!modelPath.startsWith(rootResolved + path.sep)) return null
    return modelPath
  }

  private requirePeer(peerId: string, sessionId: string): SttServiceResult {
    if (!this.bound) {
      // Let core produce session_unknown if needed — but bind missing means no peer
      const active = this.core.getActive()
      if (!active || active.sessionId !== sessionId) {
        return { ok: false, code: "session_unknown", message: "no matching session" }
      }
      return { ok: false, code: "peer_mismatch", message: "session has no peer binding" }
    }
    if (this.bound.peerId !== peerId) {
      return { ok: false, code: "peer_mismatch", message: "peer does not own session" }
    }
    if (this.bound.sessionId !== sessionId) {
      return { ok: false, code: "session_unknown", message: "session id mismatch" }
    }
    return { ok: true }
  }

  private armRecordTimer(): void {
    if (!this.bound) return
    if (this.bound.recordTimer) clearTimeout(this.bound.recordTimer)
    const maxMs = this.deps.maxRecordMs ?? STT_MAX_RECORD_MS
    this.bound.recordTimer = setTimeout(() => {
      this.forceAbort()
    }, maxMs)
    if (typeof (this.bound.recordTimer as any).unref === "function") {
      ;(this.bound.recordTimer as any).unref()
    }
  }

  private armIdleTimer(): void {
    if (!this.bound) return
    if (this.bound.idleTimer) clearTimeout(this.bound.idleTimer)
    // Idle only applies while receiving, not during infer
    if (this.bound.inferring) return
    const idleMs = this.deps.uploadIdleMs ?? STT_UPLOAD_IDLE_MS
    this.bound.idleTimer = setTimeout(() => {
      this.forceAbort()
    }, idleMs)
    if (typeof (this.bound.idleTimer as any).unref === "function") {
      ;(this.bound.idleTimer as any).unref()
    }
  }

  private clearTimersOnly(): void {
    if (this.bound?.recordTimer) {
      clearTimeout(this.bound.recordTimer)
      this.bound.recordTimer = undefined
    }
    if (this.bound?.idleTimer) {
      clearTimeout(this.bound.idleTimer)
      this.bound.idleTimer = undefined
    }
  }

  private dropBound(): void {
    this.clearTimersOnly()
    this.bound = null
  }
}

// --- process singleton --------------------------------------------------------

let singleton: SttSessionService | null = null

export function getSttSessionService(deps?: SttSessionServiceDeps): SttSessionService {
  if (!singleton) {
    if (!deps) {
      throw new Error("SttSessionService not initialized; pass deps on first call")
    }
    singleton = new SttSessionService(deps)
  }
  return singleton
}

export function resetSttSessionServiceForTests(): void {
  if (singleton) {
    try {
      singleton.forceAbort()
    } catch {
      /* ignore */
    }
  }
  singleton = null
}

/** Boot-time orphan GC (best-effort). Default max age 1h. */
export async function bootGcVoiceSttTmp(
  dataDir: string,
  maxAgeMs: number = 60 * 60 * 1000,
): Promise<number> {
  return gcOrphanSessions(dataDir, maxAgeMs)
}
