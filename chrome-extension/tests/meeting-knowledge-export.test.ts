import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { createMeetingPersistence } from "../src/sidepanel/voice/meeting-close"
import {
  knowledgeExportConfirmLines,
  knowledgeExportErrorText,
  knowledgeExportSuccessText,
  meetingKnowledgeExportDisabled,
  readExportedKnowledge,
  readPreparedKnowledgeExport,
} from "../src/sidepanel/voice/meeting-knowledge-export"

const meetingId = "mtg_knowledge_export_fixture"

function harness() {
  const listeners = new Set<(message: any) => void>()
  const sent: any[] = []
  const persistence = createMeetingPersistence({
    subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener) } },
    send: (message, callback) => { sent.push(message); callback({ ok: true }) },
  })
  const emit = (message: any) => { for (const listener of [...listeners]) listener(message) }
  return { persistence, sent, emit }
}

test("knowledge export button stays disabled without minutes or transcript", () => {
  assert.equal(meetingKnowledgeExportDisabled({ minutes: false, transcript: true, connected: true }), true)
  assert.equal(meetingKnowledgeExportDisabled({ minutes: true, transcript: false, connected: true }), true)
  assert.equal(meetingKnowledgeExportDisabled({ minutes: true, transcript: true, busy: true, connected: true }), true)
  assert.equal(meetingKnowledgeExportDisabled({ minutes: true, transcript: true, connected: false }), true)
  assert.equal(meetingKnowledgeExportDisabled({ minutes: true, transcript: true, connected: true }), false)
})

test("confirmation lists counts and local retrieval, and errors keep their code", () => {
  assert.deepEqual(knowledgeExportConfirmLines({
    transcript_chars: 12, minutes_chars: 34, visual_frames: 2, enters_knowledge: true,
    knowledge_use: "将写入本机知识库，并被后续对话检索使用",
  }), [
    "转写 12 字",
    "纪要 34 字",
    "画面 2 帧",
    "将写入本机知识库，并被后续对话检索使用",
  ])
  assert.match(knowledgeExportErrorText("minutes_consent_changed", "会议材料已变化"), /minutes_consent_changed/)
  assert.match(knowledgeExportErrorText("minutes_consent_required"), /minutes_consent_required/)
  assert.match(knowledgeExportErrorText("knowledge_export_failed"), /knowledge_export_failed/)
  assert.equal(knowledgeExportSuccessText("会议：周会"), "已沉淀到知识库：会议：周会")
})

function assertThrows(run: () => void, pattern: RegExp) {
  try {
    run()
  } catch (cause) {
    assert.ok(cause instanceof Error && pattern.test(cause.message))
    return
  }
  assert.ok(false, "expected throw")
}

test("malformed knowledge export receipts are rejected", () => {
  assertThrows(() => readPreparedKnowledgeExport({ consent_token: "short", material: {} }), /核对/)
  const prepared = readPreparedKnowledgeExport({
    consent_token: "1".repeat(36),
    material: { transcript_chars: 1, minutes_chars: 2, visual_frames: 0, enters_knowledge: true, knowledge_use: "将写入本机知识库，并被后续对话检索使用" },
  })
  assert.equal(prepared.material.visual_frames, 0)
  assert.equal(readExportedKnowledge({ doc_id: "k-1", doc_name: "会议：周会", doc_version: "abc", exported_at: "2026-01-01T00:00:00.000Z" }).doc_name, "会议：周会")
})

test("side panel prepares, confirms, then exports the same meeting", async () => {
  const h = harness()
  const preparing = h.persistence.prepareKnowledgeExport(meetingId)
  const sent = h.sent[0]
  assert.equal(sent.type, "meeting.prepare_knowledge_export")
  assert.equal(sent.v, 1)
  assert.equal(sent.meeting_id, meetingId)
  h.emit({ id: "other", type: "meeting.knowledge_export_prepared" })
  assert.equal(h.sent.length, 1)
  h.emit({
    id: sent.id, type: "meeting.knowledge_export_prepared", meeting_id: meetingId, consent_token: "2".repeat(36),
    material: { transcript_chars: 8, minutes_chars: 16, visual_frames: 1, enters_knowledge: true, knowledge_use: "将写入本机知识库，并被后续对话检索使用" },
  })
  const prepared = await preparing
  const exporting = h.persistence.exportKnowledge(meetingId, prepared.consent_token)
  assert.equal(h.sent[1].type, "meeting.export_knowledge")
  assert.equal(h.sent[1].consent_token, prepared.consent_token)
  assert.equal(h.sent[1].meeting_id, meetingId)
  h.emit({ id: h.sent[1].id, type: "meeting.error", code: "minutes_consent_changed", message: "会议材料已变化，请重新核对并确认（minutes_consent_changed）" })
  const cause = await exporting.then(() => null, error => error) as (Error & { code?: string }) | null
  if (!(cause instanceof Error)) assert.equal(String(cause), "Error")
  else {
    assert.equal(cause.code, "minutes_consent_changed")
    assert.match(cause.message, /minutes_consent_changed/)
  }
})

test("meeting panel and background whitelist expose knowledge export", () => {
  const panel = readFileSync(join(process.cwd(), "src/sidepanel/components/MeetingPanel.tsx"), "utf8")
  const minutes = panel.slice(panel.indexOf("data-testid=\"meeting-knowledge-export\""), panel.indexOf("data-testid=\"meeting-knowledge-confirm\"") + 800)
  assert.match(minutes, /沉淀到知识库/)
  assert.match(minutes, /meetingKnowledgeExportDisabled\(/)
  assert.match(minutes, /!!minutesMd/)
  assert.match(minutes, /!!transcript\.trim\(\)/)
  assert.match(minutes, /确认沉淀到知识库/)
  assert.match(minutes, /knowledgeExportConfirmLines\(/)
  assert.match(panel, /knowledgeExportErrorText\(/)
  assert.match(panel, /knowledgeExportSuccessText\(/)
  assert.match(panel, /prepareKnowledgeExport\(/)
  assert.match(panel, /exportKnowledge\(/)
  const background = readFileSync(join(process.cwd(), "src/background/index.ts"), "utf8")
  const forward = background.slice(background.indexOf("case \"meeting.prepare_minutes\""), background.indexOf("case \"overlay.shell.open\""))
  assert.match(forward, /case "meeting\.prepare_knowledge_export":/)
  assert.match(forward, /case "meeting\.export_knowledge":/)
})
