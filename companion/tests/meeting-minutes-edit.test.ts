import "./meeting-test-data-dir"
import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { DATA_DIR } from "../src/config"
import { handleMeetingMessage } from "../src/meeting/meeting-handlers"
import { createMeeting, loadMeeting, setMinutes, setTranscript, transcriptToText } from "../src/meeting/meeting-store"
import { validateWsMessage } from "../src/ws/validate"
import { handleMessage } from "../src/message-router"
import { prepareFixtureMinutes } from "./meeting-minutes-test-helper"

const ctx = { origin: "chrome-extension://meetings", surface: "panel", peerId: "workbench", isCurrentSession: () => true }
const llm = { base_url: "https://fixture.invalid", model_name: "fixture", api_key: "fixture", temperature: 0 }
function fixture() {
  const { id } = createMeeting({})
  const first = { text: "SimSpark 开会。SimSpark 发布。", t0: 1, t1: 5, source: "stt" as const, segment_id: "utterance1", speaker: "主持" }
  const second = { ...first, segment_id: "utterance2", t0: 6, t1: 12, text: "SimSpark 的预算待定。" }
  setTranscript(id, [first, second])
  const initial = setMinutes(id, { raw_md: "### 决议\n- SimSpark 发布〔SimSpark 发布〕", decisions: ["SimSpark 发布"], generated_at: "2026-12-01T01:02:03.000Z" })!
  const edit = {
    type: "meeting.save_minutes", v: 1, id: "test-save", meeting_id: id, expected_revision: initial.minutes!.revision!,
    markdown: "### 决议\n- CMspark 发布〔SimSpark 发布〕", expected_transcript: transcriptToText(initial.transcript),
    transcript_edits: [{ before: "SimSpark", after: "CMspark" }],
  }
  return { id, first, second, initial, edit }
}

test("save updates the document, indexed turns and Markdown copy together; retry and competing editor preserve the accepted version", async () => {
  const { id, first, second, edit } = fixture()
  assert.equal(validateWsMessage(edit).valid, true)
  const response = await handleMeetingMessage(edit, ctx)
  assert.equal(response.type, "meeting.updated", JSON.stringify(response))
  assert.equal(response.id, edit.id)
  const saved = loadMeeting(id)!
  assert.deepEqual(saved.original_transcript, [first, second])
  assert.deepEqual(saved.transcript, [first, second].map(line => ({ ...line, source: "user_edit", text: line.text.replaceAll("SimSpark", "CMspark") })))
  assert.deepEqual(saved.minutes!.decisions, ["CMspark 发布〔SimSpark 发布〕"])
  assert.equal(saved.minutes!.stale, true)
  assert.equal(saved.minutes!.generated_at, "2026-12-01T01:02:03.000Z")
  assert.ok(saved.minutes!.edited_at)
  assert.equal(saved.minutes!.raw_md, edit.markdown)
  assert.equal(fs.readFileSync(path.join(DATA_DIR, "meetings", id, "minutes.md"), "utf8"), edit.markdown)
  assert.equal((await handleMeetingMessage(edit, ctx)).meeting.minutes.revision, saved.minutes!.revision)
  assert.equal((await handleMeetingMessage({ ...edit, markdown: "旧窗口的覆盖" }, ctx)).code, "minutes_revision_conflict")
})

test("recovers both parts of an interrupted edit before retry or reopen", async () => {
  const { id, edit } = fixture()
  const dir = path.join(DATA_DIR, "meetings", id)
  const projection = path.join(dir, "minutes.md")
  fs.renameSync(projection, projection + ".original")
  fs.mkdirSync(projection)
  try {
    assert.equal((await handleMeetingMessage(edit, ctx)).type, "meeting.error")
    assert.ok(fs.existsSync(path.join(dir, "minutes-edit.pending.json")))
    assert.throws(() => loadMeeting(id), "readers cannot observe half of this edit")
  } finally { fs.rmdirSync(projection) }
  const recovered = loadMeeting(id)!
  assert.equal(recovered.minutes!.raw_md, edit.markdown)
  assert.match(transcriptToText(recovered.transcript), /CMspark/)
  assert.equal(fs.readFileSync(projection, "utf8"), edit.markdown)
  assert.equal((await handleMeetingMessage(edit, ctx)).meeting.minutes.revision, recovered.minutes!.revision)
})

test("workspace save reaches the production router with the authenticated peer and new requests share the owned-document relay", async () => {
  const { id, edit } = fixture()
  const services = { threadManager: {}, skillEngine: {}, historyStore: {} } as any
  const saved = await handleMessage(edit, services, { ...ctx, panelId: ctx.peerId } as any)
  assert.equal(saved.type, "meeting.updated")
  assert.equal(saved.meeting.id, id)
  const source = fs.readFileSync(path.resolve("../chrome-extension/src/background/index.ts"), "utf8")
  for (const type of ["meeting.save_minutes", "meeting.prepare_assist", "meeting.assist"]) {
    const start = source.indexOf(`case "${type}":`)
    assert.ok(start >= 0)
    assert.match(source.slice(start, source.indexOf("return", start)), /sendResponse\(forwardWorkspaceRequest\(message, sender, chrome.runtime.id, wsClient\)\)/)
  }
})

test("legacy minutes acquire a stable baseline; stale material, new unverified citations and inactive panels cannot change either draft", async () => {
  const { id, edit, initial } = fixture()
  const file = path.join(DATA_DIR, "meetings", id, "minutes.json")
  const legacy = JSON.parse(fs.readFileSync(file, "utf8"))
  delete legacy.revision
  fs.writeFileSync(file, JSON.stringify(legacy))
  edit.expected_revision = loadMeeting(id)!.minutes!.revision!
  assert.equal(loadMeeting(id)!.minutes!.revision, edit.expected_revision)
  assert.equal(validateWsMessage({ ...edit, expected_transcript: undefined }).valid, false)
  for (const frame of [
    { ...edit, expected_transcript: "older transcript" },
    { ...edit, markdown: "伪引文〔原话中没有〕" },
    { ...edit, markdown: "伪图注〔画面:frame_one@10ms｜未核实摘录〕" },
    { ...edit, transcript_edits: [{ before: "SimSpark", after: "A" }, { before: "Spark", after: "B" }] },
  ]) assert.equal((await handleMeetingMessage(frame, ctx)).type, "meeting.error")
  assert.equal((await handleMeetingMessage(edit, { ...ctx, isCurrentSession: () => false })).code, "origin_denied")
  assert.equal((await handleMeetingMessage(edit, { ...ctx, surface: "summoner", origin: "cmspark-tray://local" })).code, "origin_denied")
  assert.equal(loadMeeting(id)!.minutes!.raw_md, initial.minutes!.raw_md)
  assert.deepEqual(loadMeeting(id)!.transcript, initial.transcript)
})

test("an edit during model inference wins and regeneration of an edited draft must name that revision", async () => {
  const { id, edit } = fixture()
  let release!: () => void
  const running = new Promise<void>(resolve => { release = resolve })
  const deps = { getLlmConfig: () => llm, generate: async () => {
    await running
    return { ok: true as const, minutes: { raw_md: "新的生成稿", generated_at: "2026-12-01T12:00:00Z" } }
  } }
  const request = { v: 1, id, include_visual: false }
  const generated = handleMeetingMessage(await prepareFixtureMinutes(request, ctx, deps), ctx, deps)
  const editResult = await handleMeetingMessage(edit, ctx)
  assert.equal(editResult.type, "meeting.updated")
  release()
  assert.equal((await generated).code, "minutes_revision_conflict")
  assert.equal(loadMeeting(id)!.minutes!.raw_md, edit.markdown)
  assert.equal((await handleMeetingMessage({ ...request, type: "meeting.prepare_minutes" }, ctx, deps)).code, "minutes_revision_conflict")
  const prepared = await prepareFixtureMinutes({ ...request, expected_revision: editResult.meeting.minutes.revision }, ctx, deps)
  const latest = await handleMeetingMessage(prepared, ctx, deps)
  assert.equal(latest.type, "meeting.minutes_result")
  assert.equal(latest.minutes.edited_at, undefined)
})

test("generation cannot write stale materials before revision consent, including a previously empty minutes slot", async () => {
  const { id, initial, edit } = fixture()
  const accepted = (await handleMeetingMessage(edit, ctx)).meeting
  for (const expected_revision of [null, initial.minutes!.revision]) {
    for (const request of [
      { type: "meeting.set_transcript", text: "SimSpark 旧稿", silence_cut: false },
      { type: "meeting.set_reference", reference_notes: "陈旧笔记", reference_name: "" },
      { type: "meeting.prepare_minutes", text: "SimSpark 旧稿" },
    ]) {
      const message = { ...request, v: 1, id, expected_revision }
      assert.ok(validateWsMessage(message).valid)
      assert.equal((await handleMeetingMessage(message, ctx)).code, "minutes_revision_conflict")
    }
  }
  const same = await handleMeetingMessage({ v: 1, id, type: "meeting.set_transcript", text: transcriptToText(accepted.transcript),
    silence_cut: false, expected_revision: accepted.minutes.revision }, ctx)
  assert.deepEqual(same.meeting.transcript, accepted.transcript)
  const mismatch = await handleMeetingMessage({ v: 1, id, type: "meeting.prepare_minutes", text: "旧材料",
    expected_revision: accepted.minutes.revision }, ctx)
  assert.equal(mismatch.code, "minutes_material_conflict")
  const after = loadMeeting(id)!
  assert.deepEqual(after.transcript, accepted.transcript)
  assert.equal(after.reference_notes, accepted.reference_notes)
})
