/**
 * Meeting minutes Mtg0/Mtg1 store + generate + handlers.
 *
 * Import order matters: meeting-test-data-dir must run before config/DATA_DIR
 * (ESM hoists imports ahead of any body-level env assignment).
 */
import "./meeting-test-data-dir"
import test from "node:test"
import assert from "node:assert/strict"
import * as fs from "fs"
import * as path from "path"

import { DATA_DIR } from "../src/config"
import {
  createMeeting,
  loadMeeting,
  setTranscript,
  setMinutes,
  listMeetings,
  transcriptToText,
  startMeetingRecording,
  endMeetingRecording,
  meetingAudioDir,
  deleteMeetingAudio,
} from "../src/meeting/meeting-store"
import { generateMeetingMinutes } from "../src/meeting/meeting-minutes"
import { groundDefaultMinutes } from "../src/meeting/minutes-evidence"
import {
  buildMinutesSystemPrompt,
  MEETING_MINUTES_MAX_TEMPLATE_CHARS,
  MEETING_MINUTES_SYSTEM_PROMPT,
  MEETING_MINUTES_TIMEOUT_MS,
} from "../src/meeting/minutes-prompt"
import { handleMeetingMessage } from "../src/meeting/meeting-handlers"
import { getLogFilePath } from "../src/logger"
import { generateFixtureMinutes } from "./meeting-minutes-test-helper"
import { MEETING_TEST_DATA_DIR } from "./meeting-test-data-dir"

/** Same root handlers use (config.DATA_DIR after env bootstrap). */
const DATA = DATA_DIR
assert.equal(
  DATA,
  MEETING_TEST_DATA_DIR,
  "DATA_DIR must match CMSPARK_DATA_DIR bootstrap (import order)",
)
const EXT = "chrome-extension://abcdefghijklmnopqrstuvwxyz"

function fixtureConfig() {
  return { base_url: "http://127.0.0.1:1234/v1", api_key: "sk-fixture-secret", model_name: "test", temperature: 0 }
}

/** Log lines for one minutes event, as written to the isolated test data dir. */
function minutesLogLines(event: string): Record<string, any>[] {
  return fs.readFileSync(getLogFilePath(), "utf8").split("\n")
    .filter((line) => line.includes(`"event":"${event}"`))
    .map((line) => JSON.parse(line))
}

test("minutes LLM budget is no longer at the measured boundary", () => {
  // Real incident: 2-minute meeting, 524-char transcript, local proxy at reasoning_effort=high,
  // minimal request 2.5s but generateMeetingMinutes took 89.6s — 90_000 failed at the edge.
  assert.equal(MEETING_MINUTES_TIMEOUT_MS, 180_000)
  assert.ok(MEETING_MINUTES_TIMEOUT_MS > 90_000 * 1.5, "budget must leave headroom above the measured 89.6s")
  assert.ok(MEETING_MINUTES_TIMEOUT_MS <= 5 * 60_000, "still bounded, never an infinite wait")
})

test("the minutes job passes its full budget to the extraction call", async () => {
  let seenTimeout: number | undefined
  const result = await generateMeetingMinutes({
    transcriptText: "讨论具体发布日期。",
    config: fixtureConfig(),
    extract: async ({ timeout }) => {
      seenTimeout = timeout
      return "### TL;DR\n- 讨论发布日期 〔讨论具体发布日期。〕\n### 决议\n无明确记录\n### 待办\n无明确记录\n### 风险 / 开放问题\n无明确记录"
    },
  })
  assert.ok(result.ok)
  assert.equal(seenTimeout, MEETING_MINUTES_TIMEOUT_MS)
})

test("LLM 408, timeout and AbortError recommend transcript-only generation or less visual material", async () => {
  const failures = [
    Object.assign(new Error("upstream rejected"), { status: 408 }),
    new Error("Request Timeout"),
    Object.assign(new Error("aborted"), { name: "AbortError" }),
    // Real OpenAI SDK v6 shape: the constructor is APIUserAbortError but `.name` is "Error".
    Object.assign(new Error("Request was aborted."), { name: "Error", constructor: { name: "APIUserAbortError" } }),
    Object.assign(new Error("deadline exceeded"), { name: "TimeoutError" }),
    Object.assign(new Error("Request timed out."), { name: "APIConnectionTimeoutError" }),
    Object.assign(new Error("fetch failed"), { cause: { code: "ETIMEDOUT" } }),
  ]
  for (const failure of failures) {
    const result = await generateMeetingMinutes({
      transcriptText: "讨论发布日期。",
      config: fixtureConfig(),
      extract: async () => { throw failure },
    })
    assert.equal(result.ok, false)
    if (!result.ok) {
      assert.equal(result.code, "llm_timeout")
      assert.match(result.message, /仅转写生成/)
      assert.match(result.message, /减少画面材料/)
      assert.match(result.message, /原始转写已保留/)
      assert.match(result.message, /可能需要 1–3 分钟/)
    }
  }
})

test("gateway 502/503/504 report llm_unavailable with the HTTP status and no endpoint, key or body", async () => {
  for (const status of [502, 503, 504]) {
    const failure = Object.assign(
      new Error(`HTTP ${status}: upstream http://127.0.0.1:1234/v1 rejected sk-fixture-secret for transcript 讨论发布日期`),
      { status },
    )
    const result = await generateMeetingMinutes({
      transcriptText: "讨论发布日期。",
      config: fixtureConfig(),
      extract: async () => { throw failure },
    })
    assert.equal(result.ok, false)
    if (!result.ok) {
      assert.equal(result.code, "llm_unavailable")
      assert.equal(result.message, `模型服务暂时不可用（HTTP ${status}），请稍后重试或检查本地模型代理`)
      assert.doesNotMatch(result.message, /127\.0\.0\.1|sk-fixture|讨论发布日期|upstream|\/v1/)
    }
  }
  // A 504 whose body says "timed out" is still the service being unavailable, not our budget.
  const gatewayTimeout = await generateMeetingMinutes({
    transcriptText: "讨论发布日期。",
    config: fixtureConfig(),
    extract: async () => { throw Object.assign(new Error("upstream request timed out"), { status: 504 }) },
  })
  assert.equal(gatewayTimeout.ok, false)
  if (!gatewayTimeout.ok) assert.equal(gatewayTimeout.code, "llm_unavailable")
  // 5xx outside the gateway set keeps the generic llm_error copy.
  const other = await generateMeetingMinutes({
    transcriptText: "讨论发布日期。",
    config: fixtureConfig(),
    extract: async () => { throw Object.assign(new Error("boom"), { status: 500 }) },
  })
  assert.equal(other.ok, false)
  if (!other.ok) assert.equal(other.code, "llm_error")
})

test("minutes failures log duration_ms, status and input_len — never material", async () => {
  const transcript = "讨论配森发布，张三负责写文档。"
  const cases = [
    { failure: Object.assign(new Error("Request timed out."), { status: 408 }), event: "meeting.minutes.llm_failed", reason: "timeout", status: 408 },
    { failure: Object.assign(new Error("502 Bad Gateway http://127.0.0.1:1234/v1"), { status: 502 }), event: "meeting.minutes.llm_failed", reason: "unavailable", status: 502 },
  ]
  for (const item of cases) {
    const before = minutesLogLines(item.event).length
    const result = await generateMeetingMinutes({
      transcriptText: transcript,
      config: fixtureConfig(),
      extract: async () => { await new Promise((resolve) => setTimeout(resolve, 5)); throw item.failure },
    })
    assert.equal(result.ok, false)
    const entry = minutesLogLines(item.event)[before]
    assert.ok(entry, `${item.event} must be logged`)
    assert.equal(entry.level, "warn")
    assert.equal(entry.data.reason, item.reason)
    assert.equal(entry.data.status, item.status)
    assert.equal(entry.data.input_len, transcript.length)
    assert.equal(typeof entry.data.duration_ms, "number")
    assert.ok(entry.data.duration_ms >= 4 && entry.data.duration_ms < 5_000)
    assert.deepEqual(Object.keys(entry.data).sort(), ["duration_ms", "input_len", "reason", "status"])
  }
  // A caller cancel stays `aborted` and is logged separately from model timeouts.
  const controller = new AbortController()
  const before = minutesLogLines("meeting.minutes.aborted").length
  const cancelled = await generateMeetingMinutes({
    transcriptText: transcript,
    config: fixtureConfig(),
    signal: controller.signal,
    extract: async () => { controller.abort(); throw Object.assign(new Error("This operation was aborted"), { name: "AbortError" }) },
  })
  assert.deepEqual(cancelled, { ok: false, code: "aborted", message: "aborted" })
  const aborted = minutesLogLines("meeting.minutes.aborted")[before]
  assert.ok(aborted, "a user cancel must be distinguishable from llm_timeout in the log")
  assert.deepEqual(Object.keys(aborted.data).sort(), ["duration_ms", "input_len"])
})

test("a successful generation logs its duration and sizes without material", async () => {
  const transcript = "There are three stages. Morgan will review the drawings."
  const before = minutesLogLines("meeting.minutes.ok").length
  const result = await generateMeetingMinutes({
    transcriptText: transcript,
    config: fixtureConfig(),
    extract: async () => "### TL;DR\n- 共三个阶段 〔There are three stages.〕\n### 决议\n无明确记录\n### 待办\n- [ ] Morgan 审图 〔Morgan will review the drawings.〕\n### 风险 / 开放问题\n无明确记录",
  })
  assert.ok(result.ok)
  const entry = minutesLogLines("meeting.minutes.ok")[before]
  assert.ok(entry)
  assert.equal(entry.data.input_len, transcript.length)
  assert.equal(entry.data.output_len, result.ok ? result.minutes.raw_md.length : -1)
  assert.equal(typeof entry.data.duration_ms, "number")
  assert.ok(entry.data.duration_ms < 5_000)
  assert.doesNotMatch(JSON.stringify(entry), /There are three stages/)
})

test("default minutes keep grounded synthesis and omit invented or uncited claims", () => {
  const raw = "There are three stages. Morgan will review the drawings."
  const md = groundDefaultMinutes("### TL;DR\n- 共三个阶段〔There are three stages.〕\n### 决议\n- 分为草案、原型、测试。\n### 待办\n- [ ] Morgan 审图〔Morgan will review the drawings.〕\n- [ ] 明天完成〔tomorrow〕\n### 风险 / 开放问题\n无明确记录", raw)
  assert.ok(md)
  assert.match(md, /共三个阶段/)
  assert.match(md, /Morgan 审图/)
  assert.doesNotMatch(md, /原型|明天完成/)
  assert.match(md, /2 条概括/)
  const legacy = groundDefaultMinutes("### TL;DR\nThere are three stages.", raw)
  assert.ok(legacy)
  assert.match(legacy, /- There are three stages\./)
  assert.doesNotMatch(legacy, /未返回/)
  assert.match(groundDefaultMinutes('### TL;DR\n- 概括〔"There are three stages."〕', raw) ?? "", /- 概括/)
  assert.equal(groundDefaultMinutes("### TL;DR\n- fabricated summary", raw), undefined)
})

test("a citation shorter than eight code points cannot carry a claim", () => {
  const sentence = "我们决定下周发布产品。"
  const shortEmoji = "😀".repeat(4)
  const longEmoji = "😀".repeat(8)
  assert.equal(shortEmoji.length, 8, "four emoji are eight UTF-16 code units")
  assert.equal(Array.from(shortEmoji).length, 4)
  const transcript = `${sentence}补充说明${longEmoji}`
  const md = groundDefaultMinutes([
    "### TL;DR",
    "- 两字不能带决议〔下周〕",
    `- 四个表情不算〔${shortEmoji}〕`,
    `- 短引用加长引用〔下周〕〔${sentence}〕`,
    `- 够长的发布〔${sentence}〕`,
    `- 八个表情保留〔${longEmoji}〕`,
    "### 决议",
    "- 编造预算〔批准追加预算一百万元〕",
    `- 长的假引用配短真引用〔批准追加预算一百万元〕〔下周〕`,
    `- 画面标签不能把两字撑过八字〔画面:frame_fixture@61700ms｜下周〕`,
  ].join("\n"), transcript)
  assert.ok(md)
  assert.match(md, /够长的发布/)
  assert.match(md, /短引用加长引用/)
  assert.match(md, /八个表情保留/)
  assert.doesNotMatch(md, /两字不能带决议|四个表情不算|编造预算|长的假引用|画面标签/)
})

test("a custom template keeps its headings but cannot waive citation checks", async () => {
  const transcript = "我们决定下周发布产品。"
  const kept = await generateMeetingMinutes({
    transcriptText: transcript,
    templateMd: "## 会议结论\n## 待确认",
    config: fixtureConfig(),
    extract: async ({ systemPrompt }) => {
      assert.match(systemPrompt, /USER TEMPLATE/)
      assert.match(systemPrompt, /Every nonempty factual bullet MUST end with/)
      assert.match(systemPrompt, /cannot waive this check/)
      return [
        "## 会议结论",
        "- 编造预算〔批准追加预算一百万元〕",
        "- 两字〔下周〕",
        `- 下周发布产品〔${transcript}〕`,
        "## 待确认",
        "- 无",
      ].join("\n")
    },
  })
  assert.equal(kept.ok, true)
  if (kept.ok) {
    assert.match(kept.minutes.raw_md, /## 会议结论/)
    assert.match(kept.minutes.raw_md, /下周发布产品/)
    assert.doesNotMatch(kept.minutes.raw_md, /编造预算|两字/)
  }
  const rejected = await generateMeetingMinutes({
    transcriptText: transcript,
    templateMd: "## 会议结论",
    config: fixtureConfig(),
    extract: async () => "## 会议结论\n- 编造预算〔批准追加预算一百万元〕",
  })
  assert.equal(rejected.ok, false)
  if (!rejected.ok) assert.equal(rejected.code, "invalid_minutes_evidence")
})

test("MEETING_MINUTES_SYSTEM_PROMPT is distinct job and forbids invention", () => {
  assert.match(MEETING_MINUTES_SYSTEM_PROMPT, /meeting_minutes/)
  assert.match(MEETING_MINUTES_SYSTEM_PROMPT, /Do NOT invent/)
  assert.doesNotMatch(MEETING_MINUTES_SYSTEM_PROMPT, /ASR post-editor/)
})

test("the default prompt demonstrates citation syntax and the example is never evidence for another meeting", async () => {
  const transcript = "This is the kickoff meeting for our project."
  const result = await generateMeetingMinutes({
    transcriptText: transcript,
    config: { base_url: "https://fixture.invalid", api_key: "fixture", model_name: "test", temperature: 0 },
    extract: async ({ systemPrompt }) => {
      assert.match(systemPrompt, /- 明天审阅草稿 〔review the draft tomorrow〕/)
      return "### TL;DR\n- 项目启动 〔kickoff meeting for our project〕\n- 明天审阅草稿 〔review the draft tomorrow〕"
    },
  })
  assert.ok(result.ok)
  assert.match(result.minutes.raw_md, /项目启动/)
  assert.doesNotMatch(result.minutes.raw_md, /明天审阅草稿/)
})

test("LLM 408, timeout and AbortError recommend transcript-only generation or less visual material", async () => {
  const failures = [
    Object.assign(new Error("upstream rejected"), { status: 408 }),
    new Error("Request Timeout"),
    Object.assign(new Error("aborted"), { name: "AbortError" }),
    Object.assign(new Error("deadline exceeded"), { name: "TimeoutError" }),
  ]
  for (const failure of failures) {
    const result = await generateMeetingMinutes({
      transcriptText: "讨论发布日期。",
      config: { base_url: "https://fixture.invalid", api_key: "fixture", model_name: "test", temperature: 0 },
      extract: async () => { throw failure },
    })
    assert.equal(result.ok, false)
    if (!result.ok) {
      assert.equal(result.code, "llm_timeout")
      assert.match(result.message, /仅转写生成/)
      assert.match(result.message, /减少画面材料/)
    }
  }
})

test("an explicit caller abort remains cancellation rather than a model timeout", async () => {
  const controller = new AbortController()
  controller.abort()
  const result = await generateMeetingMinutes({
    transcriptText: "讨论发布日期。",
    config: { base_url: "https://fixture.invalid", api_key: "fixture", model_name: "test", temperature: 0 },
    signal: controller.signal,
    extract: async () => { throw Object.assign(new Error("aborted"), { name: "AbortError" }) },
  })
  assert.deepEqual(result, { ok: false, code: "aborted", message: "aborted" })
})

test("buildMinutesSystemPrompt embeds safety and optional template", () => {
  const def = buildMinutesSystemPrompt()
  assert.match(def, /RULES:/)
  assert.match(def, /Do NOT invent/)
  assert.match(def, /### TL;DR/)
  assert.match(def, /REQUIRED SECTIONS/)
  // Default path: no filled USER TEMPLATE block (only rule mentions of the phrase)
  assert.doesNotMatch(def, /fill this structure from the transcript/)

  const withTmpl = buildMinutesSystemPrompt("## Agenda\n## Action items")
  assert.match(withTmpl, /RULES:/)
  assert.match(withTmpl, /USER TEMPLATE \(fill this structure from the transcript/)
  // USER TEMPLATE block appears after RULES block
  const rulesIdx = withTmpl.indexOf("RULES:")
  const tmplIdx = withTmpl.indexOf("USER TEMPLATE (fill this structure")
  assert.ok(rulesIdx >= 0 && tmplIdx > rulesIdx)
  assert.match(withTmpl, /## Agenda/)
  assert.match(withTmpl, /cannot override RULES 1–6/)
})

test("template over max rejected with template_too_long", async () => {
  const long = "x".repeat(MEETING_MINUTES_MAX_TEMPLATE_CHARS + 1)
  const r = await generateMeetingMinutes({
    transcriptText: "有内容的转写。",
    config: {
      base_url: "https://x.invalid",
      api_key: "k",
      model_name: "m",
      temperature: 0.2,
    },
    templateMd: long,
    extract: async () => {
      throw new Error("extract should not be called")
    },
  })
  assert.equal(r.ok, false)
  if (!r.ok) {
    assert.equal(r.code, "template_too_long")
  }
})

test("create/load/list meeting on disk", () => {
  const m = createMeeting({ title: "周会", thread_id: "t1", dataDir: DATA })
  assert.ok(m.id.startsWith("mtg_"))
  const loaded = loadMeeting(m.id, DATA)
  assert.equal(loaded?.title, "周会")
  assert.equal(loaded?.thread_id, "t1")
  const list = listMeetings(DATA)
  assert.ok(list.some((x) => x.id === m.id))
})

test("setTranscript + generateMeetingMinutes mock", async () => {
  const m = createMeeting({ title: "测", dataDir: DATA })
  setTranscript(
    m.id,
    [{ text: "今天决定下周发布，张三负责写文档。", source: "paste" }],
    DATA,
  )
  const text = transcriptToText(loadMeeting(m.id, DATA)!.transcript)
  const r = await generateMeetingMinutes({
    transcriptText: text,
    config: {
      base_url: "https://x.invalid",
      api_key: "k",
      model_name: "m",
      temperature: 0.5,
    },
    extract: async () => `### TL;DR
下周发布。

### 决议
- 下周发布

### 待办
- [ ] 写文档（张三）〔张三负责写文档。〕

### 风险 / 开放问题
- 无
`,
  })
  assert.equal(r.ok, true)
  if (r.ok) {
    assert.match(r.minutes.raw_md, /TL;DR/)
    assert.ok((r.minutes.actions || []).length >= 1)
    setMinutes(m.id, r.minutes, DATA)
    const again = loadMeeting(m.id, DATA)
    assert.equal(again?.status, "done")
    assert.ok(fs.existsSync(path.join(DATA, "meetings", m.id, "minutes.md")))
  }
})

test("handler origin denied", async () => {
  const res = await handleMeetingMessage(
    { type: "meeting.create", v: 1 },
    { origin: "cmspark-tray://local" },
  )
  assert.equal(res.code, "origin_denied")
})

test("unsupported regeneration returns a recoverable error and preserves the previous minutes", async () => {
  const meeting = createMeeting({ title: "证据核对", dataDir: DATA })
  const original = "本周完成文档。"
  setTranscript(meeting.id, [{ text: original, source: "paste" }], DATA)
  setMinutes(meeting.id, { raw_md: "### TL;DR\n本周完成文档。", generated_at: new Date().toISOString() }, DATA)
  const previous = loadMeeting(meeting.id, DATA)?.minutes
  const response = await generateFixtureMinutes({ type: "meeting.generate_minutes", id: meeting.id }, { origin: EXT }, {
    getLlmConfig: () => ({ base_url: "https://fixture.invalid", api_key: "key", model_name: "test", temperature: 0 }),
    generate: params => generateMeetingMinutes({ ...params, extract: async () => "### 待办\n- [ ] 下周交付原型。〔下周交付〕" }),
  })
  assert.equal(response.code, "invalid_minutes_evidence")
  assert.deepEqual(loadMeeting(meeting.id, DATA)?.minutes, previous)
})

test("handler generate ephemeral paste", async () => {
  const res = await generateFixtureMinutes(
    {
      type: "meeting.generate_minutes",
      v: 1,
      text: "会议决定采用方案 A，李四跟进。",
    },
    { origin: EXT },
    {
      getLlmConfig: () => ({
        base_url: "https://x",
        api_key: "k",
        model_name: "m",
        temperature: 0.2,
      }),
      generate: async () => ({
        ok: true as const,
        minutes: {
          raw_md: "### TL;DR\nok\n\n### 决议\n- A\n\n### 待办\n- [ ] 跟进\n\n### 风险 / 开放问题\n- 无",
          generated_at: new Date().toISOString(),
          tldr: "ok",
          decisions: ["A"],
          actions: ["跟进"],
          risks: ["无"],
        },
      }),
    },
  )
  assert.equal(res.type, "meeting.minutes_result")
  assert.equal(res.meeting, null)
  assert.match(res.minutes.raw_md, /TL;DR/)
})

test("handler create + set_transcript + generate", async () => {
  const created = await handleMeetingMessage(
    { type: "meeting.create", v: 1, title: "产品会" },
    { origin: EXT },
  )
  assert.equal(created.type, "meeting.created")
  const id = created.meeting.id
  await handleMeetingMessage(
    {
      type: "meeting.set_transcript",
      v: 1,
      id,
      text: "决定延期两周。\n无负责人。",
      source: "paste",
    },
    { origin: EXT },
  )
  const gen = await generateFixtureMinutes(
    { type: "meeting.generate_minutes", v: 1, id },
    { origin: EXT },
    {
      getLlmConfig: () => ({
        base_url: "https://x",
        api_key: "k",
        model_name: "m",
        temperature: 0.2,
      }),
      generate: async ({ transcriptText }) => {
        assert.match(transcriptText, /延期/)
        return {
          ok: true as const,
          minutes: {
            raw_md: "### TL;DR\n延期\n\n### 决议\n- 延期两周\n\n### 待办\n- [ ] 未指定\n\n### 风险 / 开放问题\n- 无",
            generated_at: new Date().toISOString(),
          },
        }
      },
    },
  )
  assert.equal(gen.type, "meeting.minutes_result")
  assert.equal(gen.meeting.status, "done")
})

test("start requires privacy_ack_v1", async () => {
  const res = await handleMeetingMessage(
    { type: "meeting.start", v: 1, title: "无 ack" },
    { origin: EXT },
  )
  assert.equal(res.code, "need_privacy_ack")
})

test("meeting.start invokes clearSttSessions", async () => {
  let cleared = 0
  const r = await handleMeetingMessage(
    { type: "meeting.start", v: 1, privacy_ack_v1: true, title: "t" },
    { origin: EXT, peerId: "p1" },
    { clearSttSessions: () => { cleared += 1 } },
  )
  assert.equal(r.type, "meeting.started")
  assert.equal(cleared, 1)
})

test("start/end live capture + default delete audio", async () => {
  const started = await handleMeetingMessage(
    {
      type: "meeting.start",
      v: 1,
      title: "录制会",
      privacy_ack_v1: true,
      audio_retained: false,
    },
    { origin: EXT },
  )
  assert.equal(started.type, "meeting.started")
  assert.equal(started.meeting.status, "recording")
  assert.equal(started.meeting.privacy.stt_engine, "local")
  const id = started.meeting.id as string

  // Simulate residual durable audio under meetings/<id>/audio
  const audioDir = meetingAudioDir(id, DATA)!
  fs.mkdirSync(audioDir, { recursive: true, mode: 0o700 })
  fs.writeFileSync(path.join(audioDir, "seg0.wav"), Buffer.from("fake"), { mode: 0o600 })
  assert.ok(fs.existsSync(path.join(audioDir, "seg0.wav")))

  await handleMeetingMessage(
    {
      type: "meeting.append_transcript",
      v: 1,
      id,
      text: "第一段本机转写内容。",
      source: "stt",
    },
    { origin: EXT },
  )

  const ended = await handleMeetingMessage(
    { type: "meeting.end", v: 1, id },
    { origin: EXT },
  )
  assert.equal(ended.type, "meeting.ended")
  assert.equal(ended.meeting.status, "ready")
  assert.equal(ended.audio_deleted, true)
  assert.equal(fs.existsSync(path.join(audioDir, "seg0.wav")), false)
})

test("endMeetingRecording retains audio when opt-in", () => {
  const m = createMeeting({ title: "保留音频", dataDir: DATA })
  startMeetingRecording(m.id, { audio_retained: true, retain_days: 3 }, DATA)
  const audioDir = meetingAudioDir(m.id, DATA)!
  fs.mkdirSync(audioDir, { recursive: true })
  fs.writeFileSync(path.join(audioDir, "keep.wav"), "x")
  const r = endMeetingRecording(m.id, DATA)
  assert.ok(r)
  assert.equal(r!.audioDeleted, false)
  assert.ok(fs.existsSync(path.join(audioDir, "keep.wav")))
  // cleanup
  deleteMeetingAudio(m.id, DATA)
})
