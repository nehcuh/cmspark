import "./meeting-test-data-dir"
import test from "node:test"
import assert from "node:assert/strict"
import * as fs from "node:fs"
import * as path from "node:path"
import { DATA_DIR } from "../src/config"
import { handleMeetingMessage } from "../src/meeting/meeting-handlers"
import {
  buildMeetingKnowledgeDocument,
  KNOWLEDGE_EXPORT_PURPOSE,
  KNOWLEDGE_EXPORT_USE,
  knowledgeExportDescription,
  meetingKnowledgeExportPath,
} from "../src/meeting/meeting-knowledge-export"
import { expireMinutesConsentForTests } from "../src/meeting/minutes-consent"
import { createMeeting, deleteMeeting, loadMeeting, setMinutes, setTranscript, transcriptToText } from "../src/meeting/meeting-store"
import { writeMeetingVisualEvidence } from "../src/meeting/meeting-visual-store"
import { SkillEngine } from "../src/skills/skill-engine"
import { assertSummonerAllowed } from "../src/ws/summoner-acl"
import { SUMMONER_WEB_DISPATCH_ALLOW } from "../src/summoner-web"
import { validateWsMessage } from "../src/ws/validate"

const ctx = { origin: "chrome-extension://knowledgeexport", surface: "panel", peerId: "panel-1" }
const quote = "〔发布日尚未决定。〕"
const frameQuote = "〔画面:frame_a@61700ms｜预计周三发布〕"
const tldr = `发布日未定${quote}${"补充".repeat(80)}`

function srcFile(...parts: string[]): string {
  const candidates = [
    path.join(__dirname, "..", "src", ...parts),
    path.join(__dirname, "..", "..", "src", ...parts),
  ]
  return candidates.find(candidate => fs.existsSync(candidate)) || candidates[0]
}

function frame(meetingId: string) {
  return {
    meetingId, recordingId: "rec_knowledge", frameId: "frame_a", timeMs: 61700, width: 800, height: 600,
    mime: "image/png" as const, sha256: "ab".repeat(32), status: "completed" as const, model: "image-fixture",
    profileId: "profile_fixture", endpoint: "https://image.invalid/v1", analyzedAt: "2026-11-24T01:02:03.000Z",
    recognizedText: "预计周三发布", description: "表格数字为 7.21", uncertainties: ["最末一位可能是 1"],
  }
}

function seed(title = "知识沉淀专场") {
  const meeting = createMeeting({ title })
  setTranscript(meeting.id, [
    { t0: 65, text: "发布日尚未决定。", source: "stt" },
    { t0: 0, speaker: "主持人", text: "开始〔不要改〕", source: "user_edit" },
  ])
  writeMeetingVisualEvidence(meeting.id, frame(meeting.id))
  const saved = setMinutes(meeting.id, {
    tldr,
    decisions: [`周三上线${frameQuote}`],
    actions: ["核对数字〔不要改写〕"],
    risks: [`日期冲突${quote}`],
    raw_md: `### TL;DR\n${tldr}\n`,
    generated_at: "2026-11-24T00:00:00.000Z",
  })
  return saved!
}

const request = (type: string, meetingId: string, extra: Record<string, unknown> = {}, deps?: { knowledge?: unknown }) =>
  handleMeetingMessage({ type, v: 1, id: `req-${meetingId}`, meeting_id: meetingId, ...extra }, ctx, deps as never)

test("knowledge export markdown keeps timestamps, citations, sources and visual evidence", async () => {
  const meeting = seed()
  const engine = new SkillEngine()
  try {
    const loaded = loadMeeting(meeting.id)!
    const draft = buildMeetingKnowledgeDocument(loaded, [frame(meeting.id)])
    assert.match(draft.markdown, new RegExp(`name: "?会议：${meeting.title}`))
    assert.equal(draft.description, knowledgeExportDescription(tldr))
    assert.equal(draft.description.length, 150)
    assert.match(draft.markdown, /type: "?domain_knowledge/)
    assert.match(draft.markdown, /meeting/)
    assert.ok(draft.body.includes(quote) && draft.body.includes(frameQuote) && draft.body.includes("〔不要改〕") && draft.body.includes("〔不要改写〕"))
    assert.match(draft.body, /回链：meeting:/)
    assert.match(draft.body, /\[01:05\] 发布日尚未决定。 source:stt/)
    assert.match(draft.body, /\[00:00\] 主持人: 开始〔不要改〕 source:user_edit/)
    assert.match(draft.body, /\[01:01\] frameId:frame_a recognizedText:预计周三发布 description:表格数字为 7.21 uncertainties:最末一位可能是 1/)
    assert.equal(draft.transcriptChars, transcriptToText(loaded.transcript).length)
    assert.equal(draft.minutesChars, loaded.minutes!.raw_md.length)

    const prepared = await request("meeting.prepare_knowledge_export", meeting.id, {}, { knowledge: engine })
    assert.equal(prepared.type, "meeting.knowledge_export_prepared")
    assert.equal(prepared.material.transcript_chars, draft.transcriptChars)
    assert.equal(prepared.material.minutes_chars, draft.minutesChars)
    assert.equal(prepared.material.visual_frames, 1)
    assert.equal(prepared.material.enters_knowledge, true)
    assert.equal(prepared.material.knowledge_use, KNOWLEDGE_EXPORT_USE)
    assert.equal(KNOWLEDGE_EXPORT_PURPOSE, "knowledge_export")

    const missing = await request("meeting.export_knowledge", meeting.id, {}, { knowledge: engine })
    assert.equal(missing.code, "minutes_consent_required")
    const stale = await request("meeting.export_knowledge", meeting.id, { consent_token: "0".repeat(36) }, { knowledge: engine })
    assert.equal(stale.code, "minutes_consent_changed")
    assert.equal(fs.existsSync(meetingKnowledgeExportPath(meeting.id, DATA_DIR)), false)

    const exported = await request("meeting.export_knowledge", meeting.id, { consent_token: prepared.consent_token }, { knowledge: engine })
    assert.equal(exported.type, "meeting.knowledge_exported", JSON.stringify(exported))
    assert.equal(exported.doc_name, `会议：${meeting.title}`)
    assert.equal(exported.updated, false)
    const doc = engine.getKnowledge(exported.doc_id)
    assert.equal(doc?.title, exported.doc_name)
    assert.equal(doc?.type, "domain_knowledge")
    assert.ok(doc?.tags?.includes("meeting"))
    assert.equal(doc?.description, draft.description)
    assert.match(doc?.body || "", /\[01:05\]/)
    assert.match(doc?.body || "", /回链：meeting:/)
    assert.ok(doc?.body.includes(quote) && doc.body.includes(frameQuote))
    assert.match(doc?.body || "", /recognizedText:预计周三发布/)
    assert.match(doc?.body || "", /uncertainties:最末一位可能是 1/)
    const raw = engine.exportKnowledge(exported.doc_id).content
    assert.match(raw, /domain_knowledge/)
    assert.match(raw, /meeting/)
    const mapping = JSON.parse(fs.readFileSync(meetingKnowledgeExportPath(meeting.id, DATA_DIR), "utf8"))
    assert.equal(mapping.docId, exported.doc_id)
    assert.equal(mapping.docVersion, exported.doc_version)
    assert.equal(mapping.exportedAt, exported.exported_at)
    assert.equal(mapping.docVersion, engine.getKnowledgeVersion(exported.doc_id))

    const replay = await request("meeting.export_knowledge", meeting.id, { consent_token: prepared.consent_token }, { knowledge: engine })
    assert.equal(replay.code, "minutes_consent_changed")
    const beforeEdit = await request("meeting.prepare_knowledge_export", meeting.id, {}, { knowledge: engine })
    setTranscript(meeting.id, [{ t0: 90, text: "改期到周五。", source: "paste" }])
    const rejected = await request("meeting.export_knowledge", meeting.id, { consent_token: beforeEdit.consent_token }, { knowledge: engine })
    assert.equal(rejected.code, "minutes_consent_changed")
    const changed = await request("meeting.prepare_knowledge_export", meeting.id, {}, { knowledge: engine })
    const again = await request("meeting.export_knowledge", meeting.id, { consent_token: changed.consent_token }, { knowledge: engine })
    assert.equal(again.type, "meeting.knowledge_exported", JSON.stringify(again))
    assert.equal(again.doc_id, exported.doc_id)
    assert.equal(again.updated, true)
    assert.match(engine.getKnowledge(again.doc_id)?.body || "", /\[01:30\] 改期到周五。 source:paste/)
    assert.equal(engine.listKnowledge().filter(item => item.id === exported.doc_id || item.title === exported.doc_name).length, 1)

    engine.deleteKnowledge(exported.doc_id)
    assert.equal(engine.getKnowledge(exported.doc_id), undefined)
    const recreatedToken = await request("meeting.prepare_knowledge_export", meeting.id, {}, { knowledge: engine })
    const recreated = await request("meeting.export_knowledge", meeting.id, { consent_token: recreatedToken.consent_token }, { knowledge: engine })
    assert.equal(recreated.updated, false)
    assert.equal(recreated.doc_name, exported.doc_name)
    assert.ok(engine.getKnowledge(recreated.doc_id))
    engine.deleteKnowledge(recreated.doc_id)
  } finally {
    deleteMeeting(meeting.id)
  }
})

test("knowledge export rejects an expired consent without writing a document", async () => {
  const meeting = seed("过期沉淀")
  try {
    const prepared = await request("meeting.prepare_knowledge_export", meeting.id)
    assert.equal(expireMinutesConsentForTests(prepared.consent_token), true)
    const expired = await request("meeting.export_knowledge", meeting.id, { consent_token: prepared.consent_token })
    assert.equal(expired.code, "minutes_consent_changed")
    assert.match(expired.message, /minutes_consent_changed/)
    assert.equal(fs.existsSync(meetingKnowledgeExportPath(meeting.id, DATA_DIR)), false)
  } finally {
    deleteMeeting(meeting.id)
  }
})

test("a second knowledge export waits instead of creating another document", async () => {
  const meeting = seed("防重入沉淀")
  let release: () => void = () => {}
  const gate = new Promise<void>(resolve => { release = resolve })
  let imports = 0
  let updates = 0
  let doc: { id: string; title: string } | undefined
  const knowledge = {
    async importKnowledge() {
      imports += 1
      await gate
      doc = { id: "doc-inflight", title: "会议：防重入沉淀" }
      return { ...doc, folder: "" }
    },
    async updateKnowledge(id: string, patch: { title?: string }) {
      updates += 1
      return { id, title: patch.title || doc!.title }
    },
    async getKnowledge(id: string) {
      return doc && doc.id === id ? doc : undefined
    },
    getKnowledgeVersion() { return "version-1" },
  }
  try {
    const deps = { knowledge: knowledge as never }
    const firstToken = await request("meeting.prepare_knowledge_export", meeting.id, {}, deps)
    const secondToken = await request("meeting.prepare_knowledge_export", meeting.id, {}, deps)
    const first = request("meeting.export_knowledge", meeting.id, { consent_token: firstToken.consent_token }, deps)
    await new Promise(resolve => setImmediate(resolve))
    const busy = await request("meeting.export_knowledge", meeting.id, { consent_token: secondToken.consent_token }, deps)
    assert.equal(busy.code, "knowledge_export_busy")
    assert.equal(imports, 1)
    assert.equal(updates, 0)
    release()
    const finished = await first
    assert.equal(finished.doc_id, "doc-inflight")
    const updated = await request("meeting.export_knowledge", meeting.id, { consent_token: secondToken.consent_token }, deps)
    assert.equal(updated.doc_id, "doc-inflight")
    assert.equal(updated.updated, true)
    assert.equal(imports, 1)
    assert.equal(updates, 1)
  } finally {
    release()
    deleteMeeting(meeting.id)
  }
})

test("knowledge export messages stay on the meeting allowlists and validator", () => {
  for (const type of ["meeting.prepare_knowledge_export", "meeting.export_knowledge"]) {
    assert.equal(assertSummonerAllowed("summoner", type).ok, true, type)
    assert.equal(SUMMONER_WEB_DISPATCH_ALLOW.has(type), true, type)
  }
  const allow = fs.readFileSync(srcFile("ws", "summoner-acl.ts"), "utf8")
  const allowBlock = allow.slice(allow.indexOf("const SUMMONER_ALLOW"), allow.indexOf("export function assertSummonerAllowed"))
  assert.match(allowBlock, /meeting\.prepare_knowledge_export/)
  assert.match(allowBlock, /meeting\.export_knowledge/)
  const router = fs.readFileSync(srcFile("message-router.ts"), "utf8")
  assert.match(router, /case "meeting\.prepare_knowledge_export":/)
  assert.match(router, /case "meeting\.export_knowledge":/)
  assert.match(router, /knowledge: skillEngine/)
  const meetingId = "mtg_" + "ab".repeat(8)
  assert.equal(validateWsMessage({ type: "meeting.prepare_knowledge_export", v: 1, id: `meeting-rpc-${"a".repeat(36)}`, meeting_id: meetingId }).valid, true)
  assert.equal(validateWsMessage({ type: "meeting.export_knowledge", v: 1, meeting_id: meetingId, consent_token: "1".repeat(36) }).valid, true)
  assert.equal(validateWsMessage({ type: "meeting.prepare_knowledge_export", v: 2, meeting_id: meetingId }).valid, false)
  assert.equal(validateWsMessage({ type: "meeting.export_knowledge", v: 1, meeting_id: meetingId }).valid, false)
  assert.equal(validateWsMessage({ type: "meeting.prepare_knowledge_export", v: 1 }).valid, false)
  const summoner = handleMeetingMessage({ type: "meeting.prepare_knowledge_export", v: 1, meeting_id: "mtg_not_real_meeting" }, { origin: "cmspark-tray://local", surface: "summoner" })
  return summoner.then(result => assert.equal(result.code, "not_found"))
})
