import "./meeting-test-data-dir"
import test from "node:test"
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { createMeetingLiveService } from "../src/meeting/meeting-live"
import { appendTranscript, beginMeetingCapture, createMeeting, deleteMeeting, loadMeeting, setReference } from "../src/meeting/meeting-store"
import { handleMeetingMessage } from "../src/meeting/meeting-handlers"
import { generateMeetingMinutes } from "../src/meeting/meeting-minutes"
import { validateWsMessage } from "../src/ws/validate"
import { SkillEngine } from "../src/skills/skill-engine"

const llm = { base_url: "https://fixture.invalid", model_name: "fixture", api_key: "fixture", temperature: 0, context_window: 8000 }
const receiver = () => ({ llm, profileId: null, profileName: null })
const ctx = { origin: "cmspark-tray://local", surface: "summoner", peerId: "one" }

test("recording setup starts no inference, streams revisions grounded in previous turns, and cancels further sends", async t => {
  const { id } = createMeeting({})
  t.after(() => deleteMeeting(id))
  const inputs: any[] = [], corrections: Array<[string, string | undefined]> = [], deltas: any[] = []
  const service = createMeetingLiveService(receiver, () => ({
    complete: () => assert.fail(),
    async *streamChat(req) {
      assert.equal(req.rejectRedirects, true)
      inputs.push(JSON.parse(String(req.messages[1].content)))
      yield { type: "token", text: "发布" }
      assert.equal(deltas.at(-1).text, "发布")
      yield { type: "token", text: inputs.length === 1 ? "周五" : "推迟" }
    },
  }), async req => {
    corrections.push([req.raw, req.priorContext])
    return { ok: true, text: req.raw.replace("配森", "Python"), unchanged: false }
  })
  let token = ""
  const call = (action: string, peer = "one") => service.handle(id, { action, token, run: randomUUID() }, peer, event => deltas.push(event)) as Promise<any>
  const prep = await call("prepare")
  assert.equal(prep.model, "fixture"); assert.equal(prep.endpoint, "https://fixture.invalid/")
  assert.equal(prep.epoch, 1); token = prep.token
  assert.equal((await call("run")).type, "meeting.live.error")
  beginMeetingCapture(id, randomUUID(), 0)
  assert.equal((await call("run")).cursor, 0)
  assert.equal(corrections.length + inputs.length, 0)
  appendTranscript(id, { text: "配森周五发布", source: "stt", segment_id: "first" })
  assert.equal((await call("run", "other")).type, "meeting.live.error")
  assert.equal((await call("run")).draft, "发布周五")
  appendTranscript(id, { text: "更正，周五先不发", source: "stt", segment_id: "second" })
  assert.equal((await call("run")).draft, "发布推迟")
  assert.equal(inputs[1].previous_minutes, "发布周五")
  assert.match(corrections[1][1]!, /Python周五发布/)
  assert.equal(loadMeeting(id)?.original_transcript?.[0].text, "配森周五发布")
  await call("run"); assert.equal(inputs.length, 2)
  setReference(id, "刚添加的知识")
  appendTranscript(id, { text: "再讨论", source: "stt", segment_id: "third" })
  assert.equal((await call("run")).type, "meeting.live.error")
  setReference(id, "")
  await call("cancel"); assert.equal((await call("run")).type, "meeting.live.error")
  assert.equal(inputs.length, 2)
})

test("selected library knowledge and an uploaded skill survive reopening and reach the final generator after confirmation", async t => {
  const { id } = createMeeting({})
  t.after(() => deleteMeeting(id))
  const library = new SkillEngine(llm)
  const knowledge = library.importKnowledge("发布语言是 Python。", "项目术语")
  const material = (fields: object) => handleMeetingMessage({ type: "meeting.material", v: 1, id: "tray-1", meeting_id: id, ...fields }, ctx, { library })
  const catalog = await material({ action: "catalog" })
  assert.ok(catalog.catalog.some((row: any) => row.id === knowledge.id))
  const selected = await material({ action: "add", kind: "knowledge", doc_id: knowledge.id })
  assert.equal(selected.selected.length, 1)
  const upload = { action: "add", kind: "skill", file: { name: "评审.md", content: Buffer.from("突出尚待决定的问题。").toString("base64") } }
  await material(upload); await material(upload)
  assert.equal((await material({ action: "list" })).selected.length, 2)
  assert.equal(loadMeeting(id)?.materials?.length, 2)
  appendTranscript(id, { source: "stt", text: "本周四上午举行项目评审", segment_id: "one" })
  const message = { v: 1, meeting_id: id, id: "tray-2", include_visual: false }
  const deps = { getLlmConfig: () => llm, generate: (args: Parameters<typeof generateMeetingMinutes>[0]) =>
    generateMeetingMinutes({ ...args, extract: async request => {
      const data = JSON.parse(request.userContent)
      assert.match(data.reference_notes, /Python/)
      assert.match(data.skill_guidance, /尚待决定/)
      return JSON.stringify({ minutes_md: "### TL;DR\n- 本周四上午举行项目评审〔本周四上午举行项目评审〕", corrections: [], reference_supplements: [], conflicts: [] })
    } }) }
  const prep = await handleMeetingMessage({ ...message, type: "meeting.prepare_minutes" }, ctx, deps)
  assert.equal(prep.material.selected.length, 2)
  const generate = { ...message, type: "meeting.generate_minutes", consent_token: prep.consent_token }
  assert.equal((await handleMeetingMessage(generate, ctx, deps)).code, "material_confirmation_required")
  const final = await handleMeetingMessage({ ...generate, selected_confirmed: 2 }, ctx, deps)
  assert.equal(final.type, "meeting.minutes_result", JSON.stringify(final))
  assert.equal(final.minutes.stale, false)
  assert.equal((await material({ action: "remove", key: selected.selected[0].key })).stale, true)
  assert.equal(loadMeeting(id)?.minutes?.stale, true)
  assert.equal(validateWsMessage({ ...message, type: "meeting.live", action: "prepare", base_url: "https://other.invalid" }).valid, false)
})
