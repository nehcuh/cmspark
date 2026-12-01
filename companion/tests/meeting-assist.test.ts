import "./meeting-test-data-dir"
import test from "node:test"
import assert from "node:assert/strict"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { handleMeetingAssist } from "../src/meeting/meeting-assist"
import { handleMeetingMessage } from "../src/meeting/meeting-handlers"
import { validMeetingAssistMessage } from "../src/meeting/meeting-assist-schema"
import { applyTranscriptEdits } from "../src/meeting/meeting-minutes-edit"
import { appendTranscript, createMeeting, loadMeeting, setMinutes, transcriptToText, type MeetingSession } from "../src/meeting/meeting-store"
import type { llmExtract } from "../src/llm/llm-extract"

const owner = { origin: "chrome-extension://meetingfixture", peerId: "one", surface: "panel" }
const model = { base_url: "http://127.0.0.1:11434/v1", api_key: "unused", model_name: "test", temperature: 0.3 }
const meeting = (): MeetingSession => ({
  id: "mtg_assist_test", title: "Fixture", started_at: "2026-01-02", status: "done",
  privacy: { stt_engine: "local", audio_retained: false },
  transcript: [{ speaker: "SimSpark", text: "🎙 SimSpark 成本。", source: "stt", t0: 0 }, { text: "SimSpark 发布。", source: "stt", t0: 65 }],
  original_transcript: [{ speaker: "SimSpark", text: "🎙 SimSpark 成本。", source: "stt", t0: 0 }, { text: "SimSpark 发布。", source: "stt", t0: 65 }],
  minutes: { revision: "a".repeat(64), generated_at: "2026-01-02", raw_md: "SimSpark 概要。〔🎙 SimSpark 成本。〕\n发布 SimSpark。〔画面:SimSpark@65000ms｜SimSpark〕\n![SimSpark](slides(v2)/SimSpark.png)" },
})
const ask = (m: MeetingSession) => ({ type: "meeting.prepare_assist", v: 1, id: "request-1", meeting_id: m.id,
  mode: "ask", prompt: "约定了什么？" })
const deps = (response: Record<string, unknown> | unknown[], check?: (input: Parameters<typeof llmExtract>[0]) => void) => ({
  getLlmConfig: () => model,
  extract: async (input: Parameters<typeof llmExtract>[0]) => { check?.(input); return JSON.stringify(response) },
})

async function exchange(m: MeetingSession, request: ReturnType<typeof ask> & { context_id?: string }, d: ReturnType<typeof deps>) {
  const prepared = await handleMeetingAssist(request, m, owner, d)
  assert.ok("consent_token" in prepared, JSON.stringify(prepared))
  const reply = await handleMeetingAssist({ ...request, type: "meeting.assist", consent_token: prepared.consent_token }, m, owner, d)
  return reply
}

test("a global terminology preview protects literal quotes, frame identifiers, links and speaker labels; saving optional transcript edits reproduces the preview", async () => {
  const m = meeting()
  const original = structuredClone(m)
  const result = await exchange(m, { ...ask(m), mode: "edit", prompt: "全文把 SimSpark 换成 CMspark" },
    deps({ edits: [{ before: "SimSpark", after: "CMspark", all: true }] }))
  assert.ok("proposed_md" in result, JSON.stringify(result))
  assert.equal(result.proposed_md, "CMspark 概要。〔🎙 SimSpark 成本。〕\n发布 CMspark。〔画面:SimSpark@65000ms｜SimSpark〕\n![SimSpark](slides(v2)/SimSpark.png)")
  assert.equal(result.expected_revision, m.minutes!.revision)
  assert.deepEqual(result.edits, [{ before: "SimSpark", after: "CMspark", count: 2 }])
  let transcriptPreview = result.expected_transcript
  for (const match of result.matches.filter(item => item.scope === "transcript").reverse()) {
    assert.equal(transcriptPreview.slice(match.start, match.end), match.before)
    transcriptPreview = transcriptPreview.slice(0, match.start) + match.after + transcriptPreview.slice(match.end)
  }
  assert.equal(transcriptPreview, "SimSpark: 🎙 CMspark 成本。\nCMspark 发布。")
  assert.equal(transcriptPreview, transcriptToText(applyTranscriptEdits(m.transcript, result.transcript_edits)))
  assert.deepEqual(m, original)
})

test("ambiguous, overlapping or quote-rewriting edits never yield an applicable proposal", async () => {
  const m = meeting()
  for (const edits of [
    [{ before: "SimSpark", after: "CMspark", all: false }],
    [{ before: "SimSpark", after: "CMspark", all: true }],
    [{ before: "SimSpark 概要", after: "CMspark 开发" }, { before: "概要", after: "新版" }],
    [{ before: "🎙 SimSpark 成本。", after: "🎙 CMspark 成本。" }],
    [{ before: "概要", after: "新增〔捏造的引文〕" }],
  ]) {
    const invalid = await exchange(m, { ...ask(m), mode: "edit", prompt: "把第一页的 SimSpark 改为 CMspark" }, deps({ edits }))
    assert.ok("code" in invalid)
    assert.equal(invalid.code, "invalid_assist_result")
  }
  const one = await exchange(m, { ...ask(m), mode: "edit", prompt: "把标题的概要改成预算评估" },
    deps({ edits: [{ before: "概要", after: "预算评估" }] }))
  assert.ok("proposed_md" in one)
  assert.equal(one.matches.length, 1)
  assert.deepEqual(one.transcript_edits, [])
})

test("verified real-provider variants retain the user's literal spelling, do not duplicate hits, and support evidence-checked bare claim arrays", async () => {
  const m = meeting()
  for (const [prompt, edits] of [
    ["把纪要中所有 SimSpark 全部改为 CMspark。", [{ before: "SimSpark 概要。〔🎙 SimSpark 成本。〕", after: "CMSpark 概要。〔🎙 CMSpark 成本。〕" }]],
    ["Replace all SimSpark mentions with CMspark", Array(2).fill({ before: "SimSpark", after: "CMspark", all: true })],
  ] as const) {
    const result = await exchange(m, { ...ask(m), mode: "edit", prompt }, deps({ edits }))
    assert.ok("proposed_md" in result)
    assert.deepEqual(result.edits, [{ before: "SimSpark", after: "CMspark", count: 2 }])
  }
  const ambiguous = await exchange(m, { ...ask(m), mode: "edit", prompt: "不要全部更改，只改开头的 SimSpark 为 CMspark。" },
    deps({ edits: [{ before: "SimSpark", after: "CMspark", all: true }] }))
  assert.ok("code" in ambiguous && ambiguous.code === "invalid_assist_result")
  const q = await exchange(m, ask(m), deps([{ text: "讨论发布", quote: "SimSpark 发布。", source: "transcript" }]))
  assert.ok("answer" in q && q.answer === "讨论发布")
  assert.deepEqual(q.citations, [{ quote: "SimSpark 发布。", source: "transcript", turn_index: 1, time_seconds: 65 }])
})

test("answers include only grounded claims, unique original timestamps and prior turns belonging to this meeting and peer", async () => {
  const m = meeting()
  const first = await exchange(m, ask(m), deps({ claims: [
    { text: "讨论了发布。", source: "transcript", quote: "SimSpark 发布。" },
    { text: "提及产品。", source: "transcript", quote: "SimSpark" },
    { text: "纪要含概要。", source: "minutes", quote: "SimSpark 概要。" },
    { text: "已批准。", source: "transcript", quote: "已批准" },
  ] }, input => {
    assert.deepEqual(JSON.parse(input.userContent).history, [])
    assert.equal(input.config.rejectRedirects, true)
  }))
  assert.ok("context_id" in first)
  assert.equal(first.answer, "讨论了发布。\n提及产品。\n纪要含概要。")
  assert.deepEqual(first.citations.map(item => [item.turn_index, item.time_seconds]), [[1, 65], [null, undefined], [null, undefined]])
  const request = { ...ask(m), prompt: "谁负责？", context_id: first.context_id }
  const second = await exchange(m, request, deps({ claims: [] }, input => {
    assert.deepEqual(JSON.parse(input.userContent).history, [{ question: ask(m).prompt, answer: first.answer }])
  }))
  assert.ok("answer" in second && second.answer.includes("没有足够依据"))
  const another = { ...m, id: "mtg_another_test" }
  for (const [session, peer] of [[another, owner], [m, { ...owner, peerId: "two" }]] as const) {
    const denied = await handleMeetingAssist({ ...request, meeting_id: session.id }, session, peer, deps({}))
    assert.ok("code" in denied && denied.code === "assist_context_expired")
  }
})

test("one-use confirmation binds intent, exact text, revision and endpoint before model invocation", async () => {
  const m = meeting()
  const request = ask(m)
  let calls = 0
  const d = deps({ claims: [] }, () => calls++)
  const prepare = async () => {
    const p = await handleMeetingAssist(request, m, owner, d)
    assert.ok("consent_token" in p)
    assert.deepEqual(p.material, { minutes_chars: m.minutes!.raw_md.length, transcript_chars: transcriptToText(m.transcript).length,
      history_turns: 0, prompt_chars: request.prompt.length })
    return { ...request, type: "meeting.assist", consent_token: p.consent_token }
  }
  for (const mutate of ["prompt", "mode", "revision", "endpoint", "transcript"]) {
    const payload = await prepare(), copy = structuredClone(m)
    const settings = { ...model }
    if (mutate === "prompt") payload.prompt += "改变"
    if (mutate === "mode") payload.mode = "edit"
    if (mutate === "revision") copy.minutes!.revision = "b".repeat(64)
    if (mutate === "endpoint") settings.base_url = "http://127.0.0.1:9000/v1"
    if (mutate === "transcript") copy.transcript[0].text += "新"
    const result = await handleMeetingAssist(payload, copy, owner, { ...d, getLlmConfig: () => settings })
    assert.ok("code" in result && result.code === "assist_consent_changed", mutate)
  }
  assert.equal(calls, 0)
  const once = await prepare()
  assert.equal((await handleMeetingAssist(once, m, owner, d)).type, "meeting.assist_result")
  assert.equal((await handleMeetingAssist(once, m, owner, d)).type, "meeting.error")
  assert.equal(calls, 1)
  assert.equal(validMeetingAssistMessage({ ...request, v: 2 }), false)
  assert.equal(validMeetingAssistMessage({ ...request, prompt: " " }), false)
  assert.equal(validMeetingAssistMessage({ ...request, context_id: "broken" }), false)
})

test("registered meeting handler invokes the local provider, previews edits, saves on explicit request and reopens", async t => {
  const seen: Record<string, unknown>[] = []
  const server = createServer(async (req, res) => {
    assert.equal(req.url, "/v1/chat/completions")
    let body = ""
    for await (const chunk of req) body += chunk.toString()
    const payload = JSON.parse(body)
    assert.equal(payload.model, model.model_name)
    const content = JSON.parse(payload.messages[1].content)
    seen.push(content)
    const reply = seen.length === 1
      ? { edits: [{ before: "SimSpark", after: "CMspark", all: true }] }
      : { claims: [{ text: "发布名称是 CMspark。", source: "transcript", quote: "CMspark 发布。" }] }
    res.writeHead(200, { "content-type": "application/json" })
    res.end(JSON.stringify({ id: "local-completion", object: "chat.completion", model: model.model_name,
      choices: [{ index: 0, message: { role: "assistant", content: JSON.stringify(reply) }, finish_reason: "stop" }] }))
  })
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
  t.after(() => new Promise<void>((resolve, reject) => server.close(err => err ? reject(err) : resolve())))
  const origin = { ...owner, isCurrentSession: () => true }
  const current = createMeeting({ title: "会议助手集成夹具" })
  const fake = meeting()
  for (const line of fake.transcript) appendTranscript(current.id, line)
  const seed = setMinutes(current.id, fake.minutes!)!
  const config = { ...model, base_url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1` }
  const request = { ...ask(seed), mode: "edit", prompt: "把全文的 SimSpark 统一改为 CMspark。" }
  const d = { getLlmConfig: () => config }
  const denied = await handleMeetingMessage(request, { ...origin, isCurrentSession: () => false }, d)
  assert.equal(denied.code, "origin_denied")
  const ready = await handleMeetingMessage(request, origin, d)
  assert.equal(ready.type, "meeting.assist_prepared")
  const preview = await handleMeetingMessage({ ...request, type: "meeting.assist", consent_token: ready.consent_token }, origin, d)
  assert.equal(preview.type, "meeting.assist_result", JSON.stringify(preview))
  assert.equal(loadMeeting(current.id)?.minutes?.raw_md, fake.minutes!.raw_md)
  const saved = await handleMeetingMessage({ type: "meeting.save_minutes", v: 1, id: "save-123", meeting_id: current.id,
    expected_revision: preview.expected_revision, markdown: preview.proposed_md, expected_transcript: preview.expected_transcript,
    transcript_edits: preview.transcript_edits }, origin)
  assert.equal(saved.type, "meeting.updated")
  const reopened = await handleMeetingMessage({ type: "meeting.get", v: 1, id: "reopen-123", meeting_id: current.id }, origin)
  assert.equal(reopened.meeting.minutes.raw_md, preview.proposed_md)
  assert.equal(reopened.meeting.transcript[1].text, "CMspark 发布。")
  assert.deepEqual(reopened.meeting.original_transcript, fake.original_transcript)
  const followup = { ...ask(seed), prompt: "更正后的名称是什么？", context_id: preview.context_id }
  const prepared = await handleMeetingMessage(followup, origin, d)
  const answer = await handleMeetingMessage({ ...followup, type: "meeting.assist", consent_token: prepared.consent_token }, origin, d)
  assert.equal(answer.answer, "发布名称是 CMspark。")
  assert.equal(seen.length, 2)
  assert.equal(seen[1].minutes, preview.proposed_md)
  assert.equal(seen[1].transcript, transcriptToText(reopened.meeting.transcript))
})
