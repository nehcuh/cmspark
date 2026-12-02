import * as fs from "node:fs"
import * as path from "node:path"
import * as yaml from "js-yaml"
import { DATA_DIR } from "../config"
import { atomicWriteJSON } from "../io"
import type { SkillEngine } from "../skills/skill-engine"
import { isSafeMeetingId, meetingDir, resolveMeetingDir } from "./meeting-paths"
import { consumeMinutesConsent, minutesConsentFingerprint, prepareMinutesConsent } from "./minutes-consent"
import { MeetingVisualEvidenceUnavailableError, readMeetingVisualEvidence, type MeetingVisualEvidence } from "./meeting-visual-evidence"
import { loadMeeting, transcriptToText, type MeetingSession, type TranscriptLine } from "./meeting-store"

function resolveExportMeetingId(msg: any): string {
  const candidates = [msg?.meeting_id, msg?.id]
  for (const raw of candidates) {
    if (typeof raw !== "string" || !raw) continue
    if (/^tray-\d+$/.test(raw)) continue
    if (!isSafeMeetingId(raw)) continue
    return raw
  }
  return ""
}

/** Separate from minutes generation so a minutes job cannot block or be blocked by export. */
const knowledgeExportInFlight = new Set<string>()

export const KNOWLEDGE_EXPORT_PURPOSE = "knowledge_export"
export const KNOWLEDGE_EXPORT_USE = "将写入本机知识库，并被后续对话检索使用"

export type MeetingKnowledgeStore = Pick<SkillEngine, "importKnowledge" | "updateKnowledge" | "getKnowledge" | "getKnowledgeVersion">

type ExportContext = { origin?: string; surface?: string; peerId?: string }
type ExportDeps = { knowledge?: MeetingKnowledgeStore }

export function knowledgeExportClock(totalSeconds: number): string {
  const total = Math.floor(totalSeconds)
  const mm = Math.floor(total / 60)
  const ss = total % 60
  return `[${String(mm).padStart(2, "0")}:${String(ss).padStart(2, "0")}]`
}

export function knowledgeExportDescription(tldr: string): string {
  return tldr.replace(/\s+/g, " ").trim().slice(0, 150)
}

function transcriptStamp(line: TranscriptLine): string {
  return typeof line.t0 === "number" && Number.isFinite(line.t0) && line.t0 >= 0 ? `${knowledgeExportClock(line.t0)} ` : ""
}

function transcriptLine(line: TranscriptLine): string {
  const speaker = line.speaker ? `${line.speaker}: ` : ""
  return `${transcriptStamp(line)}${speaker}${line.text} source:${line.source}`
}

function visualLine(frame: MeetingVisualEvidence): string {
  return `${knowledgeExportClock(frame.timeMs / 1000)} frameId:${frame.frameId} recognizedText:${frame.recognizedText} description:${frame.description} uncertainties:${frame.uncertainties.join("；")}`
}

function bulletList(items: string[] | undefined): string {
  return (items ?? []).filter(item => item.trim()).map(item => `- ${item}`).join("\n")
}

/** Fingerprint binds the meeting, transcript, minutes revision, visual sha list, and export purpose. */
export function knowledgeExportFingerprint(meeting: MeetingSession, evidence: readonly MeetingVisualEvidence[]): string {
  return minutesConsentFingerprint([
    meeting.id,
    meeting.transcript,
    meeting.minutes?.revision ?? null,
    evidence.map(frame => [frame.sha256, frame.frameId, frame.timeMs, frame.recognizedText, frame.description, frame.uncertainties]),
    KNOWLEDGE_EXPORT_PURPOSE,
  ])
}

export function buildMeetingKnowledgeDocument(meeting: MeetingSession, evidence: readonly MeetingVisualEvidence[]) {
  const title = `会议：${meeting.title.trim() || "未命名会议"}`
  const tldr = meeting.minutes?.tldr ?? ""
  const description = knowledgeExportDescription(tldr)
  const recorded = meeting.ended_at ? `${meeting.started_at} – ${meeting.ended_at}` : meeting.started_at
  const body = [
    "## 来源",
    "",
    `会议 id：${meeting.id}`,
    `录制时间：${recorded}`,
    "本条由会议沉淀，写入本机知识库，并被后续对话检索使用。",
    `回链：meeting:${meeting.id}`,
    "",
    "## TL;DR",
    "",
    tldr,
    "",
    "## 决议",
    "",
    bulletList(meeting.minutes?.decisions),
    "",
    "## 待办",
    "",
    bulletList(meeting.minutes?.actions),
    "",
    "## 风险",
    "",
    bulletList(meeting.minutes?.risks),
    "",
    "## 转写",
    "",
    meeting.transcript.map(transcriptLine).join("\n"),
    "",
    "## 画面证据",
    "",
    evidence.map(visualLine).join("\n"),
    "",
  ].join("\n")
  const frontmatter = yaml.dump({
    name: title,
    description,
    type: "domain_knowledge",
    tags: ["meeting"],
  }, { lineWidth: -1, noRefs: true, quotingType: '"' })
  return {
    title,
    description,
    body,
    markdown: `---\n${frontmatter}---\n\n${body}`,
    transcriptChars: transcriptToText(meeting.transcript).length,
    minutesChars: meeting.minutes?.raw_md.length ?? 0,
    visualFrames: evidence.length,
  }
}

function fail(msg: any, code: string, message: string, meetingId = "") {
  return {
    type: "meeting.error",
    v: 1,
    id: msg?.id,
    ...(meetingId ? { meeting_id: meetingId } : {}),
    code,
    message: `${message}（${code}）`,
  }
}

function readExportMapping(id: string): { docId: string } | null {
  const dir = resolveMeetingDir(id, DATA_DIR)
  if (!dir) return null
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(dir, "knowledge-export.json"), "utf8")) as { docId?: unknown }
    return raw && typeof raw.docId === "string" && raw.docId ? { docId: raw.docId } : null
  } catch {
    return null
  }
}

function writeExportMapping(id: string, record: { docId: string; docVersion: string; exportedAt: string }) {
  const dir = resolveMeetingDir(id, DATA_DIR)
  if (!dir) throw new Error("invalid meeting id")
  atomicWriteJSON(path.join(dir, "knowledge-export.json"), record)
}

async function commitKnowledgeExport(id: string, draft: ReturnType<typeof buildMeetingKnowledgeDocument>, knowledge: MeetingKnowledgeStore) {
  const prior = readExportMapping(id)
  const existing = prior ? await knowledge.getKnowledge(prior.docId) : undefined
  const overrides = {
    title: draft.title,
    tags: ["meeting"],
    ...(draft.description ? { description: draft.description } : {}),
  }
  const saved = existing
    ? await knowledge.updateKnowledge(prior!.docId, { ...overrides, description: draft.description, body: draft.body })
    : await knowledge.importKnowledge(draft.markdown, undefined, undefined, overrides)
  const docVersion = (await knowledge.getKnowledgeVersion(saved.id)) || ""
  if (!docVersion) throw new Error("knowledge version missing")
  const exportedAt = new Date().toISOString()
  writeExportMapping(id, { docId: saved.id, docVersion, exportedAt })
  return {
    doc_id: saved.id,
    doc_name: saved.title,
    doc_version: docVersion,
    exported_at: exportedAt,
    updated: !!existing,
  }
}

export async function handleMeetingKnowledgeExport(msg: any, ctx: ExportContext = {}, deps: ExportDeps = {}) {
  const type = msg?.type
  const preparing = type === "meeting.prepare_knowledge_export"
  const id = resolveExportMeetingId(msg)
  if (msg?.v !== 1) return fail(msg, "invalid_message", "会议沉淀请求无效")
  if (!id) return fail(msg, "not_found", "未找到这场会议")
  if (!preparing && knowledgeExportInFlight.has(id)) return fail(msg, "knowledge_export_busy", "该会议正在沉淀到知识库，请等待当前结果", id)
  let exporting = false
  try {
    const meeting = loadMeeting(id)
    if (!meeting) return fail(msg, "not_found", "未找到这场会议", id)
    if (!transcriptToText(meeting.transcript)) return fail(msg, "empty_transcript", "没有可沉淀的转写", id)
    if (!meeting.minutes?.raw_md?.trim()) return fail(msg, "minutes_required", "请先生成会议纪要", id)
    const evidence = readMeetingVisualEvidence(meeting.id)
    const draft = buildMeetingKnowledgeDocument(meeting, evidence)
    const owner = JSON.stringify([KNOWLEDGE_EXPORT_PURPOSE, ctx.origin, ctx.surface, ctx.peerId])
    const fingerprint = knowledgeExportFingerprint(meeting, evidence)
    if (preparing) {
      return {
        type: "meeting.knowledge_export_prepared",
        v: 1,
        id: msg.id,
        meeting_id: id,
        consent_token: prepareMinutesConsent(owner, fingerprint),
        material: {
          transcript_chars: draft.transcriptChars,
          minutes_chars: draft.minutesChars,
          visual_frames: draft.visualFrames,
          enters_knowledge: true,
          knowledge_use: KNOWLEDGE_EXPORT_USE,
        },
      }
    }
    if (typeof msg.consent_token !== "string" || !msg.consent_token) return fail(msg, "minutes_consent_required", "请确认后再沉淀到知识库", id)
    if (knowledgeExportInFlight.has(id)) return fail(msg, "knowledge_export_busy", "该会议正在沉淀到知识库，请等待当前结果", id)
    exporting = true
    knowledgeExportInFlight.add(id)
    if (!consumeMinutesConsent(msg.consent_token, owner, fingerprint)) return fail(msg, "minutes_consent_changed", "会议材料已变化，请重新核对并确认", id)
    if (!deps.knowledge) return fail(msg, "knowledge_unavailable", "知识库尚未就绪", id)
    const saved = await commitKnowledgeExport(id, draft, deps.knowledge)
    return { type: "meeting.knowledge_exported", v: 1, id: msg.id, meeting_id: id, ...saved }
  } catch (cause) {
    if (cause instanceof MeetingVisualEvidenceUnavailableError) return fail(msg, cause.code, cause.message, id)
    return fail(msg, "knowledge_export_failed", "沉淀到知识库失败，会议原文仍保留", id)
  } finally {
    if (exporting) knowledgeExportInFlight.delete(id)
  }
}

export function meetingKnowledgeExportPath(id: string, dataDir = DATA_DIR): string {
  return path.join(meetingDir(id, dataDir), "knowledge-export.json")
}
