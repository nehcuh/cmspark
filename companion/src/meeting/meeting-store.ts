/**
 * MeetingSession disk store — ~/.cmspark-agent/meetings/<id>/
 * SoT: 2026-08-07-meeting-minutes-design.md
 */

import { atomicWriteJSON, atomicWriteText } from "../io"
import * as fs from "fs"
import * as path from "path"
import * as crypto from "crypto"
import { DATA_DIR } from "../config"
import { ensureMeetingsRoot, meetingDir, resolveMeetingDir } from "./meeting-paths"
import { logger } from "../logger"
import { MEETING_MINUTES_MAX_INPUT_CHARS } from "./minutes-prompt"
import { VISUAL_EVIDENCE_FILENAME, MeetingVisualEvidenceUnavailableError, readMeetingVisualEvidence, type MeetingVisualEvidence } from "./meeting-visual-evidence"
import { visualMinutesMaterial, visualSourceList } from "./minutes-evidence"
import type { CaptureStatus } from "../voice/meeting-pcm-contract"
import { applyTranscriptEdits, checkEditedCitations, MinutesEditError, type MinutesEdit } from "./meeting-minutes-edit"
import { parseLooseSections } from "./minutes-sections"

export type MeetingCaptureSummary = {
  capture_epoch: number; last_capture_id: string; phase: string; outcome: string | null;
  server_received_end: number; committed_end: number; known_unprocessed_end: number | null;
  reason: string | null; code?: string | null; sticky_incomplete: boolean;
}

export type TranscriptSource = "stt" | "user_edit" | "paste" | "asr_refiner"

export type TranscriptLine = {
  /** Stable client segment key for safe retry; scoped to one meeting. */
  segment_id?: string
  t0?: number
  t1?: number
  speaker?: string
  text: string
  source: TranscriptSource
}

export type MeetingMinutes = {
  tldr?: string
  decisions?: string[]
  actions?: string[]
  risks?: string[]
  raw_md: string
  generated_at: string
  revision?: string
  edited_at?: string
  source_fingerprint?: string
  source_transcript?: string
  visual_sources?: ReturnType<typeof visualSourceList>
  /** Explicit transcript-only generation must not become stale when unused frames change. */
  include_visual?: boolean
  /** sha256 of the client template used for this generation; null = default prompt.
   * Persisted so any surface can tell whether the current template matches the saved minutes. */
  template_sha256?: string | null
  stale?: boolean
  corrected_transcript?: string
  corrections?: Array<{ original: string; replacement: string; reference_excerpt: string; reason: string }>
  reference_supplements?: Array<{ reference_excerpt: string; reason: string }>
  conflicts?: Array<{ transcript_excerpt: string; reference_excerpt: string; reason: string }>
}

export type MeetingStatus =
  | "draft"
  | "recording"
  | "ready"
  | "generating"
  | "done"
  | "error"

export type MeetingDiarizeMeta = {
  method: "audio_cluster" | "text_gap" | "embedding"
  k: number
  at: string
  /** legacy methods stay true; embedding false since diarize-eval gate PASS (#260) */
  experimental: boolean
}

export type MeetingMeta = {
  id: string
  thread_id?: string | null
  title: string
  started_at: string
  ended_at?: string | null
  status: MeetingStatus
  privacy: {
    stt_engine: "local" | "external" | "none"
    audio_retained: boolean
    retain_until?: string | null
  }
  /** Mtg3: last auto-diarize run (anonymous labels only). */
  diarize?: MeetingDiarizeMeta | null
  error?: string | null
  capture_epoch?: number
  capture_summary?: MeetingCaptureSummary
  capture_ids?: string[]
}

import type { MeetingMaterial } from "./meeting-materials"

export type MeetingSession = MeetingMeta & {
  transcript: TranscriptLine[]
  visual_evidence_unavailable?: true
  /** Original ASR utterances; editing/generation never rewrites this archive. */
  original_transcript?: TranscriptLine[]
  materials?: MeetingMaterial[]
  reference_notes?: string
  reference_name?: string
  minutes?: MeetingMinutes | null
}

export class MeetingTranscriptLimitError extends Error {
  constructor() { super("转写或原始识别存档已达 200000 字上限，请新建会议继续") }
}

export class MeetingTranscriptSegmentCollisionError extends Error {
  constructor() { super("同一转写段标识对应不同内容，请保留当前稿并核对") }
}

/** Fixed source-range disclosure, never renderer authority or an ASR accuracy claim. */
export function meetingCaptureSourceNotice(summary?: MeetingCaptureSummary, visualCount = 0): string {
  const materials = visualCount ? `本纪要使用已保存文字及 ${visualCount} 张选定画面的识别结果。` : "本纪要仅基于已保存文字。"
  if (!summary || !Number.isSafeInteger(summary.committed_end) || summary.committed_end < 0) return "采集范围未知；" + materials
  const seconds = (summary.committed_end / 16000).toFixed(3)
  if (summary.sticky_incomplete) return `采集曾提前停止或取消，范围不完整；本次已保存前缀到 ${seconds} 秒，${materials}`
  if (summary.outcome === "complete") return `已采集前缀已处理并保存到 ${seconds} 秒；此状态不独立证明物理麦克风连续，${materials}`
  return `采集边界尚未完整确认；本次已保存前缀到 ${seconds} 秒，${materials}`
}

/** Material identity, independent of recording status and generated artifacts. */
export function meetingSourceFingerprint(transcript: string, referenceNotes = "", referenceName = "", evidence: readonly MeetingVisualEvidence[] = [], materials: readonly MeetingMaterial[] = []): string {
  const parts: unknown[] = [transcript.trim(), referenceNotes.trim(), referenceName.trim()]
  if (materials.length) parts.push(materials.map(item => [item.kind, item.name, item.text]))
  if (evidence.length) parts.push(visualSourceList(evidence), visualMinutesMaterial(evidence, false),
    evidence.map(frame => [frame.meetingId, frame.profileId, frame.endpoint, frame.width, frame.height, frame.mime, frame.status]))
  return crypto.createHash("sha256").update(JSON.stringify(parts)).digest("hex")
}

function reconcileMinutesSource(session: MeetingSession, dataDir: string, includeVisual: boolean): boolean {
  let hasVisualMaterial = !!session.minutes?.visual_sources?.length
  if (!includeVisual) {
    // A transcript-only request must not read or validate an unused evidence sidecar.
    // Legacy/visual minutes keep their persisted state; only explicitly text-only
    // results are reconciled against the material selection that produced them.
    if (session.minutes?.include_visual === false) {
      const fingerprint = meetingSourceFingerprint(transcriptToText(session.transcript), session.reference_notes, session.reference_name, [], session.materials)
      session.minutes.stale = session.minutes.source_fingerprint !== fingerprint
    }
  } else {
    try {
      const evidence = readMeetingVisualEvidence(session.id, dataDir)
      delete session.visual_evidence_unavailable
      hasVisualMaterial ||= evidence.length > 0
      if (!session.minutes) return hasVisualMaterial
      const fingerprint = meetingSourceFingerprint(transcriptToText(session.transcript), session.reference_notes, session.reference_name, evidence, session.materials)
      session.minutes.stale = session.minutes.source_fingerprint !== fingerprint
    } catch (cause) {
      if (!(cause instanceof MeetingVisualEvidenceUnavailableError)) throw cause
      session.visual_evidence_unavailable = true
      hasVisualMaterial = true
      if (session.minutes) session.minutes.stale = true
    }
  }
  if (session.minutes?.stale && session.status === "done") session.status = "ready"
  return hasVisualMaterial
}

function readJson<T>(filePath: string): T | null {
  try {
    if (!fs.existsSync(filePath)) return null
    return JSON.parse(fs.readFileSync(filePath, "utf8")) as T
  } catch {
    return null
  }
}

/** Hard cap on retained meeting sessions (P2 disk bound). */
export const MAX_MEETINGS = 100

const deletionListeners = new Map<string, Set<() => void>>()
export function watchMeetingDeletion(id: string, dataDir: string, callback: () => void): () => void {
  const key = meetingDir(id, dataDir)
  const listeners = deletionListeners.get(key) ?? new Set()
  listeners.add(callback)
  deletionListeners.set(key, listeners)
  return () => {
    listeners.delete(callback)
    if (!listeners.size) deletionListeners.delete(key)
  }
}

/** Remove the entire meeting, including its visual evidence, and retire any active extraction. */
export function deleteMeeting(id: string, dataDir = DATA_DIR): boolean {
  const dir = resolveMeetingDir(id, dataDir)
  if (!dir || !fs.existsSync(dir)) return false
  try {
    fs.rmSync(dir, { recursive: true, force: true })
    for (const notify of deletionListeners.get(meetingDir(id, dataDir)) ?? []) notify()
    logger.info("meeting.deleted", { id })
    return true
  } catch (e: any) {
    logger.warn("meeting.delete_failed", { id, error: e?.message || String(e) })
    return false
  }
}

/**
 * If meeting count exceeds MAX_MEETINGS, delete oldest non-recording sessions first.
 * Never deletes status=recording (active capture).
 */
export function enforceMeetingCap(dataDir = DATA_DIR): { deleted: string[] } {
  const all = listMeetings(dataDir)
  if (all.length < MAX_MEETINGS) return { deleted: [] }
  const over = all.length - MAX_MEETINGS + 1 // make room for one more create
  // listMeetings sorts newest first — drop from the end (oldest)
  const candidates = [...all]
    .reverse()
    .filter((m) => m.status !== "recording")
  const deleted: string[] = []
  for (const m of candidates) {
    if (deleted.length >= over) break
    if (deleteMeeting(m.id, dataDir)) deleted.push(m.id)
  }
  if (deleted.length) {
    logger.info("meeting.cap_enforced", { deleted: deleted.length, max: MAX_MEETINGS })
  }
  return { deleted }
}

/**
 * P1 CORR-09 & G-015: boot reconcile — stuck `recording` or `generating` from a
 * dead process never finishes (neither live STT nor in-flight LLM generation
 * can survive process death). Demote both back to `ready` on restart.
 */
export function reconcileStaleRecordings(dataDir = DATA_DIR): { demoted: string[] } {
  const demoted: string[] = []
  for (const m of listMeetings(dataDir)) {
    if (m.status !== "recording" && m.status !== "generating") continue
    try {
      const full = loadMeeting(m.id, dataDir)
      if (!full || (full.status !== "recording" && full.status !== "generating")) continue
      const wasRecording = full.status === "recording"
      full.status = "ready"
      if (wasRecording) {
        full.ended_at = full.ended_at || new Date().toISOString()
        if (full.capture_summary && full.capture_summary.phase !== "finished") {
          full.capture_summary = { ...full.capture_summary, phase: "failed", outcome: "interrupted",
            reason: full.capture_summary.reason ?? "network_unknown", sticky_incomplete: true }
        }
      }
      saveMeeting(full, dataDir)
      demoted.push(m.id)
      logger.info(wasRecording ? "meeting.recording_reconciled" : "meeting.generating_reconciled", { id: m.id })
    } catch (e: any) {
      logger.warn("meeting.recording_reconcile_failed", {
        id: m.id,
        error: e?.message || String(e),
      })
    }
  }
  return { demoted }
}

export function createMeeting(opts: {
  title?: string
  thread_id?: string | null
  dataDir?: string
  /** Ids removed to enforce MAX_MEETINGS. Callers notify the extension; the store does not. */
  onEvicted?: (ids: string[]) => void
}): MeetingSession {
  const dataDir = opts.dataDir ?? DATA_DIR
  const evicted = enforceMeetingCap(dataDir).deleted
  if (evicted.length) opts.onEvicted?.(evicted)
  const id = `mtg_${crypto.randomBytes(8).toString("hex")}`
  const now = new Date().toISOString()
  const session: MeetingSession = {
    id,
    thread_id: opts.thread_id ?? null,
    title: (opts.title && opts.title.trim()) || `会议 ${now.slice(0, 16).replace("T", " ")}`,
    started_at: now,
    ended_at: null,
    status: "draft",
    privacy: {
      stt_engine: "none",
      audio_retained: false,
      retain_until: null,
    },
    diarize: null,
    transcript: [],
    minutes: null,
    error: null,
  }
  saveMeeting(session, dataDir)
  return session
}

export function saveMeeting(session: MeetingSession, dataDir = DATA_DIR, includeVisual?: boolean): void {
  if (transcriptToText(session.transcript).length > MEETING_MINUTES_MAX_INPUT_CHARS ||
      transcriptToText(session.original_transcript || []).length > MEETING_MINUTES_MAX_INPUT_CHARS) {
    throw new MeetingTranscriptLimitError()
  }
  const dir = resolveMeetingDir(session.id, dataDir)
  if (!dir) throw new Error("invalid meeting id")
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  reconcileMinutesSource(session, dataDir, includeVisual ?? (session.minutes?.include_visual !== false))
  const meta: MeetingMeta = {
    id: session.id,
    thread_id: session.thread_id,
    title: session.title,
    started_at: session.started_at,
    ended_at: session.ended_at,
    status: session.status,
    privacy: session.privacy,
    diarize: session.diarize ?? null,
    error: session.error ?? null,
    capture_epoch: session.capture_epoch,
    capture_summary: session.capture_summary,
    capture_ids: session.capture_ids,
  }
  atomicWriteJSON(path.join(dir, "transcript.json"), session.transcript)
  atomicWriteJSON(path.join(dir, "original-transcript.json"), session.original_transcript || [])
  atomicWriteJSON(path.join(dir, "reference.json"), { notes: session.reference_notes || "", name: session.reference_name || "", materials: session.materials || [] })
  atomicWriteJSON(path.join(dir, "meta.json"), meta)
  if (session.minutes) {
    atomicWriteJSON(path.join(dir, "minutes.json"), session.minutes)
    atomicWriteText(path.join(dir, "minutes.md"), session.minutes.raw_md || "")
  }
}

/** Begin metadata is one atomic meta write after the original global slot was reserved. */
export function beginMeetingCapture(id: string, captureId: string, expectedEpoch: number, dataDir = DATA_DIR, liveEngine?: "local" | "external"): MeetingSession | null {
  const s = loadMeeting(id, dataDir)
  if (!s || (s.capture_epoch ?? 0) !== expectedEpoch || s.status === "recording") return null
  const dir = resolveMeetingDir(id, dataDir)
  if (!dir) return null
  const { transcript: _transcript, original_transcript: _original, reference_notes: _notes,
    reference_name: _name, materials: _materials, minutes: _minutes, visual_evidence_unavailable: _visual, ...meta } = s
  if (liveEngine) meta.privacy = { ...meta.privacy, stt_engine: liveEngine }
  meta.capture_epoch = expectedEpoch + 1
  meta.capture_ids = [...new Set([...(s.capture_ids ?? []), ...(s.capture_summary ? [s.capture_summary.last_capture_id] : []), captureId])]
  meta.capture_summary = { capture_epoch: meta.capture_epoch, last_capture_id: captureId,
    phase: "starting", outcome: null, server_received_end: 0, committed_end: 0,
    known_unprocessed_end: null, reason: null, sticky_incomplete: s.capture_summary?.sticky_incomplete ?? false }
  meta.status = "recording"; meta.ended_at = null; meta.error = null
  atomicWriteJSON(path.join(dir, "meta.json"), meta)
  return { ...s, ...meta }
}

/** Only the owning lease checkpoints its bounded latest summary; never per PCM block. */
export function checkpointMeetingCapture(status: CaptureStatus, dataDir = DATA_DIR): void {
  const s = loadMeeting(status.meeting_id, dataDir)
  if (!s || s.capture_epoch !== status.capture_epoch || s.capture_summary?.last_capture_id !== status.capture_id) throw new Error("stale_capture")
  const dir = resolveMeetingDir(s.id, dataDir)!
  const { transcript: _transcript, original_transcript: _original, reference_notes: _notes,
    reference_name: _name, materials: _materials, minutes: _minutes, visual_evidence_unavailable: _visual, ...meta } = s
  const terminal = status.phase === "finished" || status.phase === "failed"
  const received = Math.max(s.capture_summary.server_received_end, status.server_received_end)
  const committed = Math.max(s.capture_summary.committed_end, status.committed_end)
  const reason = s.capture_summary.reason ?? status.stop_reason ?? null
  const code = status.code ?? s.capture_summary.code ?? null
  meta.capture_summary = { capture_epoch: status.capture_epoch, last_capture_id: status.capture_id,
    phase: status.phase, outcome: status.completion.outcome,
    server_received_end: received, committed_end: committed,
    known_unprocessed_end: received > committed ? received : null,
    reason, ...(code ? { code } : {}),
    sticky_incomplete: s.capture_summary.sticky_incomplete ||
      (status.stop_reason !== null && status.stop_reason !== "user_stop") ||
      code === "capture_flush_timeout" || code === "network_unknown" ||
      status.completion.outcome === "failed" || status.completion.outcome === "interrupted" || status.completion.outcome === "cancelled" }
  if (terminal) { meta.status = "ready"; meta.ended_at = new Date().toISOString() }
  atomicWriteJSON(path.join(dir, "meta.json"), meta)
}

export function loadMeeting(id: string, dataDir = DATA_DIR, cache?: "meeting-read" | "evidence-change", includeVisual?: boolean): MeetingSession | null {
  const dir = resolveMeetingDir(id, dataDir)
  if (!dir || !fs.existsSync(path.join(dir, "meta.json"))) return null
  recoverMinutesEdit(dir)
  const meta = readJson<MeetingMeta>(path.join(dir, "meta.json"))
  if (!meta) return null
  const transcript =
    readJson<TranscriptLine[]>(path.join(dir, "transcript.json")) ||
    readJson<TranscriptLine[]>(path.join(dir, "transcript.jsonl")) ||
    []
  const minutes = readJson<MeetingMinutes>(path.join(dir, "minutes.json"))
  if (minutes && !minutes.revision) {
    minutes.revision = crypto.createHash("sha256").update(JSON.stringify([minutes.raw_md, minutes.generated_at, minutes.source_fingerprint])).digest("hex")
  }
  const reference = readJson<{ notes?: unknown; name?: unknown; materials?: MeetingMaterial[] }>(path.join(dir, "reference.json"))
  const original = readJson<TranscriptLine[]>(path.join(dir, "original-transcript.json"))
  const session: MeetingSession = {
    ...meta,
    transcript: Array.isArray(transcript) ? transcript : [],
    // Legacy sessions can only recover lines still explicitly marked as raw STT.
    original_transcript: Array.isArray(original) ? original : Array.isArray(transcript) ? transcript.filter(line => line.source === "stt") : [],
    reference_notes: typeof reference?.notes === "string" ? reference.notes : "",
    reference_name: typeof reference?.name === "string" ? reference.name : "",
    materials: Array.isArray(reference?.materials) ? reference.materials : [],
    minutes: minutes || null,
  }
  const previouslyStale = minutes?.stale
  const hasVisualMaterial = reconcileMinutesSource(session, dataDir, includeVisual ?? (session.minutes?.include_visual !== false))
  if (cache && minutes && (minutes.stale !== previouslyStale || meta.status !== session.status) &&
      (hasVisualMaterial || cache === "evidence-change" || fs.existsSync(path.join(dir, VISUAL_EVIDENCE_FILENAME)))) {
    // The sidecar is authoritative. Retry interrupted cache writes without hiding the raw meeting.
    try {
      if (minutes.stale !== previouslyStale) atomicWriteJSON(path.join(dir, "minutes.json"), minutes)
      if (meta.status !== session.status) atomicWriteJSON(path.join(dir, "meta.json"), { ...meta, status: session.status })
    } catch { logger.warn("meeting.visual_minutes_status_deferred", { id }) }
  }
  return session
}

export function listMeetings(dataDir = DATA_DIR): MeetingMeta[] {
  const root = ensureMeetingsRoot(dataDir)
  const out: MeetingMeta[] = []
  for (const name of fs.readdirSync(root)) {
    recoverMinutesEdit(path.join(root, name))
    const meta = readJson<MeetingMeta>(path.join(root, name, "meta.json"))
    if (!meta?.id) continue
    // A previous cache update may have failed after the evidence file committed.
    if (meta.status === "done" && fs.existsSync(path.join(root, name, VISUAL_EVIDENCE_FILENAME))) {
      meta.status = loadMeeting(meta.id, dataDir, "meeting-read")?.status ?? meta.status
    }
    out.push(meta)
  }
  out.sort((a, b) => (a.started_at < b.started_at ? 1 : -1))
  return out
}

/** Keep history's metadata-only list in sync when the independent evidence file changes. */
export function refreshVisualMinutesStatus(id: string, dataDir = DATA_DIR): void {
  const dir = resolveMeetingDir(id, dataDir)
  if (dir && fs.existsSync(path.join(dir, "minutes.json"))) loadMeeting(id, dataDir, "evidence-change")
}

export function setTranscript(
  id: string,
  lines: TranscriptLine[],
  dataDir = DATA_DIR,
): MeetingSession | null {
  const s = loadMeeting(id, dataDir)
  if (!s) return null
  s.transcript = lines
  // The first bulk STT import initializes raw evidence. Later merged/editor
  // snapshots cannot replace it; live/import utterances arrive through append.
  if (!s.original_transcript?.length) s.original_transcript = lines.filter(line => line.source === "stt").map(line => ({ ...line }))
  if (s.status === "draft" || s.status === "error") s.status = "ready"
  saveMeeting(s, dataDir)
  return s
}

export function setReference(id: string, notes: string, name = "", dataDir = DATA_DIR): MeetingSession | null {
  const session = loadMeeting(id, dataDir)
  if (!session) return null
  session.reference_notes = notes
  session.reference_name = name
  saveMeeting(session, dataDir)
  return session
}

export function appendTranscript(
  id: string,
  line: TranscriptLine,
  dataDir = DATA_DIR,
): MeetingSession | null {
  const s = loadMeeting(id, dataDir)
  if (!s) return null
  if (line.segment_id) {
    // Original STT archive survives replacement of the editable transcript.
    // Replayed ACKs with a complete archive are read-only, including at its cap.
    const archived = (s.original_transcript || []).find(item => item.segment_id === line.segment_id)
    const existing = archived || s.transcript.find(item => item.segment_id === line.segment_id)
    if (existing) {
      if (existing.text !== line.text || existing.source !== line.source || (existing.speaker || "") !== (line.speaker || "") ||
          (/^[0-9a-f-]{36}-\d+-s\d+$/i.test(line.segment_id) && (existing.t0 !== line.t0 || existing.t1 !== line.t1))) {
        throw new MeetingTranscriptSegmentCollisionError()
      }
      if (!archived && existing.source === "stt") {
        // transcript.json may have committed before the raw archive write failed.
        // Repair the missing archive entry while leaving the editable draft intact.
        s.original_transcript = [...(s.original_transcript || []), { ...existing }]
        saveMeeting(s, dataDir)
      }
      return s
    }
  }
  s.transcript = [...s.transcript, line]
  if (line.source === "stt") s.original_transcript = [...(s.original_transcript || []), { ...line }]
  if (s.status === "draft") s.status = "recording"
  saveMeeting(s, dataDir)
  return s
}

/** Replace full transcript line list (Mtg2 speaker edits / silence-cut). */
export function replaceTranscript(
  id: string,
  lines: TranscriptLine[],
  dataDir = DATA_DIR,
): MeetingSession | null {
  const s = loadMeeting(id, dataDir)
  if (!s) return null
  s.transcript = Array.isArray(lines) ? lines : []
  if (s.transcript.length > 0 && (s.status === "draft" || s.status === "error")) {
    s.status = "ready"
  }
  saveMeeting(s, dataDir)
  return s
}

/** Persist diarize meta + optional new transcript lines. */
export function setDiarizeResult(
  id: string,
  lines: TranscriptLine[],
  diarize: MeetingDiarizeMeta,
  dataDir = DATA_DIR,
): MeetingSession | null {
  const s = loadMeeting(id, dataDir)
  if (!s) return null
  s.transcript = lines
  s.diarize = diarize
  if (s.status === "draft" || s.status === "error") s.status = "ready"
  saveMeeting(s, dataDir)
  return s
}

// One atomic intent records both edited documents. All meeting readers finish an
// interrupted commit before exposing either document or accepting another write.
type MinutesCommit = {
  minutes: MeetingMinutes
  transcript?: TranscriptLine[]
  original?: TranscriptLine[]
  status: MeetingStatus
  ended_at?: string | null
}

function recoverMinutesEdit(dir: string): void {
  const file = path.join(dir, "minutes-edit.pending.json")
  if (!fs.existsSync(file)) return
  const edit: MinutesCommit = JSON.parse(fs.readFileSync(file, "utf8"))
  const meta = readJson<MeetingMeta>(path.join(dir, "meta.json"))
  if (!meta || !edit.minutes?.revision) throw new Error("Cannot recover meeting minutes")
  if (edit.original) atomicWriteJSON(path.join(dir, "original-transcript.json"), edit.original)
  if (edit.transcript) atomicWriteJSON(path.join(dir, "transcript.json"), edit.transcript)
  atomicWriteJSON(path.join(dir, "minutes.json"), edit.minutes)
  atomicWriteText(path.join(dir, "minutes.md"), edit.minutes.raw_md)
  atomicWriteJSON(path.join(dir, "meta.json"), { ...meta, status: edit.status, ended_at: edit.ended_at, error: null })
  fs.unlinkSync(file)
}

function commitMinutes(session: MeetingSession, dataDir: string, transcriptChanged: boolean): void {
  const dir = resolveMeetingDir(session.id, dataDir)!
  const minutes = session.minutes!
  reconcileMinutesSource(session, dataDir, minutes.include_visual !== false)
  const edit: MinutesCommit = { minutes, status: session.status, ended_at: session.ended_at }
  if (transcriptChanged) {
    if (transcriptToText(session.transcript).length > MEETING_MINUTES_MAX_INPUT_CHARS) throw new MeetingTranscriptLimitError()
    edit.transcript = session.transcript
    if (!fs.existsSync(path.join(dir, "original-transcript.json"))) edit.original = session.original_transcript
  }
  atomicWriteJSON(path.join(dir, "minutes-edit.pending.json"), edit)
  recoverMinutesEdit(dir)
}

export function editMeetingMinutes(id: string, request: MinutesEdit, dataDir = DATA_DIR): MeetingSession {
  const session = loadMeeting(id, dataDir)
  if (!session?.minutes) throw new MinutesEditError("not_found", "找不到这份会议纪要，请重新打开会议")
  const minutes = session.minutes
  const edits = request.transcript_edits ?? []
  const revision = crypto.createHash("sha256").update(JSON.stringify([
    request.expected_revision, request.markdown, edits.map(edit => [edit.before, edit.after]), edits.length ? request.expected_transcript : null,
  ])).digest("hex")
  if (minutes.revision === revision) return session // a lost acknowledgement for this exact change
  if (request.expected_revision !== minutes.revision) throw new MinutesEditError("minutes_revision_conflict", "纪要已有新版本，请保留当前草稿并重新核对")
  if (session.status === "recording") throw new MinutesEditError("recording", "请先结束录制，再校订纪要")
  checkEditedCitations(request.markdown, minutes.raw_md, session.original_transcript ?? [])
  if (edits.length) {
    if (transcriptToText(session.transcript) !== request.expected_transcript) throw new MinutesEditError("transcript_changed", "转写已修改，请重新预览后应用")
    session.transcript = applyTranscriptEdits(session.transcript, edits)
  }
  if (!edits.length && minutes.raw_md === request.markdown) return session
  session.minutes = { ...minutes, ...parseLooseSections(request.markdown), raw_md: request.markdown, revision, edited_at: new Date().toISOString() }
  session.status = "done"
  session.error = null
  commitMinutes(session, dataDir, !!edits.length)
  return session
}

export function setMinutes(
  id: string,
  minutes: MeetingMinutes,
  dataDir = DATA_DIR,
): MeetingSession | null {
  const s = loadMeeting(id, dataDir, undefined, minutes.include_visual !== false)
  if (!s) return null
  // Do not replace an earlier result if the sidecar became unreadable during inference.
  if (s.visual_evidence_unavailable) readMeetingVisualEvidence(id, dataDir)
  s.minutes = {
    ...minutes,
    revision: crypto.randomBytes(32).toString("hex"),
    source_fingerprint: minutes.source_fingerprint ?? meetingSourceFingerprint(transcriptToText(s.transcript), s.reference_notes, s.reference_name, [], s.materials),
    source_transcript: minutes.source_transcript ?? transcriptToText(s.transcript),
  }
  s.status = "done"
  s.ended_at = s.ended_at || new Date().toISOString()
  s.error = null
  commitMinutes(s, dataDir, false)
  return s
}

export function setMeetingStatus(
  id: string,
  status: MeetingStatus,
  error?: string | null,
  dataDir = DATA_DIR,
  includeVisual?: boolean,
): MeetingSession | null {
  const s = loadMeeting(id, dataDir, undefined, includeVisual)
  if (!s) return null
  s.status = status
  if (error !== undefined) s.error = error
  if (status === "done" || status === "ready") {
    s.ended_at = s.ended_at || new Date().toISOString()
  }
  saveMeeting(s, dataDir, includeVisual)
  return s
}

/**
 * Mark meeting as live capture (Mtg1).
 * Sets status=recording, stt_engine=local, optional audio retain.
 */
export function startMeetingRecording(
  id: string,
  opts: { audio_retained?: boolean; retain_days?: number } = {},
  dataDir = DATA_DIR,
): MeetingSession | null {
  const s = loadMeeting(id, dataDir)
  if (!s) return null
  if (s.status === "recording") return s
  s.status = "recording"
  s.error = null
  s.ended_at = null
  s.privacy = {
    ...s.privacy,
    stt_engine: "local",
    audio_retained: opts.audio_retained === true,
    retain_until: null,
  }
  if (s.privacy.audio_retained) {
    const days = Math.min(7, Math.max(1, Math.floor(opts.retain_days ?? 7)))
    const until = new Date(Date.now() + days * 24 * 60 * 60 * 1000)
    s.privacy.retain_until = until.toISOString()
  }
  // Ensure audio/ exists only when retain requested (optional durable bucket).
  if (s.privacy.audio_retained) {
    const dir = resolveMeetingDir(id, dataDir)
    if (dir) {
      try {
        fs.mkdirSync(path.join(dir, "audio"), { recursive: true, mode: 0o700 })
      } catch {
        /* */
      }
    }
  }
  saveMeeting(s, dataDir)
  return s
}

/**
 * End live capture: status=ready, default delete audio/ when not retained.
 */
export function endMeetingRecording(
  id: string,
  dataDir = DATA_DIR,
): { session: MeetingSession; audioDeleted: boolean } | null {
  const s = loadMeeting(id, dataDir)
  if (!s) return null
  s.status = "ready"
  s.ended_at = new Date().toISOString()
  s.error = null
  saveMeeting(s, dataDir)
  let audioDeleted = false
  if (!s.privacy.audio_retained) {
    audioDeleted = deleteMeetingAudio(id, dataDir)
  }
  const again = loadMeeting(id, dataDir)
  return { session: again || s, audioDeleted }
}

/**
 * Best-effort delete audio/ after end (default policy).
 * Returns true when policy is satisfied: dir removed **or already absent**.
 * Does not distinguish "bytes deleted" vs "never existed" — callers should not
 * treat true as proof of residual content removal.
 */
export function deleteMeetingAudio(id: string, dataDir = DATA_DIR): boolean {
  const dir = resolveMeetingDir(id, dataDir)
  if (!dir) return false
  const audio = path.join(dir, "audio")
  try {
    if (fs.existsSync(audio)) {
      fs.rmSync(audio, { recursive: true, force: true })
      return true
    }
    return true
  } catch (e) {
    logger.warn("meeting.audio_delete_failed", {
      id,
      err: e instanceof Error ? e.message : String(e),
    })
    return false
  }
}

/** Test / diagnostics: path to meeting audio dir (contained). */
export function meetingAudioDir(id: string, dataDir = DATA_DIR): string | null {
  const dir = resolveMeetingDir(id, dataDir)
  if (!dir) return null
  return path.join(dir, "audio")
}

/**
 * P1 Meeting: purge audio/ when retain_until is past wall clock.
 * Clears audio_retained + retain_until after successful delete.
 * Returns count of meetings whose audio was GC'd.
 */
export function gcExpiredMeetingAudio(
  dataDir = DATA_DIR,
  now: Date = new Date(),
): { purged: number; scanned: number } {
  const metas = listMeetings(dataDir)
  let purged = 0
  let scanned = 0
  const nowMs = now.getTime()
  for (const m of metas) {
    if (!m.privacy?.audio_retained) continue
    const until = m.privacy.retain_until
    if (!until || typeof until !== "string") continue
    scanned++
    const t = Date.parse(until)
    if (!Number.isFinite(t) || t > nowMs) continue
    const ok = deleteMeetingAudio(m.id, dataDir)
    if (!ok) continue
    const full = loadMeeting(m.id, dataDir)
    if (full) {
      full.privacy = {
        ...full.privacy,
        audio_retained: false,
        retain_until: null,
      }
      saveMeeting(full, dataDir)
    }
    purged++
    logger.info("meeting.audio_gc", { id: m.id, retain_until: until })
  }
  return { purged, scanned }
}

export function transcriptToText(lines: TranscriptLine[]): string {
  return lines
    .map((l) => {
      const sp = l.speaker ? `${l.speaker}: ` : ""
      return `${sp}${l.text}`
    })
    .join("\n")
    .trim()
}

export type SavedTranslation = { id: string; version: string; language: string; text: string; model: string }

export function readMeetingTranslations(id: string, dataDir = DATA_DIR): SavedTranslation[] {
  const dir = resolveMeetingDir(id, dataDir)
  const saved = dir && readJson<SavedTranslation[]>(path.join(dir, "translations.json"))
  return Array.isArray(saved) ? saved.filter(item => item && typeof item.id === "string" &&
    typeof item.version === "string" && typeof item.text === "string" && typeof item.language === "string") : []
}

export function writeMeetingTranslations(id: string, entries: SavedTranslation[], dataDir = DATA_DIR): void {
  const dir = resolveMeetingDir(id, dataDir)
  if (!dir || !fs.existsSync(path.join(dir, "meta.json"))) throw new Error("meeting not found")
  atomicWriteJSON(path.join(dir, "translations.json"), entries)
}
