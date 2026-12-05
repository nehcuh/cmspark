import test from "node:test"
import assert from "node:assert/strict"
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { generateMeetingMinutes } from "../src/meeting/meeting-minutes"
import { groundDefaultVisualMinutes } from "../src/meeting/minutes-evidence"
import {
  createMeeting,
  loadMeeting,
  reconcileStaleRecordings,
  saveMeeting,
  setMinutes,
  setTranscript,
} from "../src/meeting/meeting-store"
import { handleMeetingMessage, mergeEditedTranscriptLines } from "../src/meeting/meeting-handlers"
import type { MeetingVisualEvidence } from "../src/meeting/meeting-visual-evidence"

function repoPath(...parts: string[]): string {
  const cwd = process.cwd()
  const direct = path.join(cwd, ...parts)
  if (fs.existsSync(direct)) return direct
  return path.join(cwd, "..", ...parts)
}

const fixtureConfig = (overrides: Record<string, unknown> = {}) => ({
  base_url: "https://fixture.invalid",
  api_key: "fixture",
  model_name: "test-model",
  temperature: 0,
  ...overrides,
})

const fixtureFrame: MeetingVisualEvidence = {
  meetingId: "mtg_fixture",
  recordingId: "rec_1",
  frameId: "frame_1",
  timeMs: 12000,
  width: 1280,
  height: 720,
  mime: "image/jpeg",
  sha256: "a".repeat(64),
  model: "vision-test",
  endpoint: "https://fixture.invalid/v1",
  profileId: "default",
  status: "completed",
  analyzedAt: "2026-12-04T00:00:00.000Z",
  recognizedText: "发布计划：周五上线",
  description: "看板展示发布计划",
  uncertainties: [],
}

test("G-015: reconcileStaleRecordings demotes stuck generating meetings to ready on restart", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cmspark-073-"))
  try {
    const m = createMeeting({ title: "卡死生成恢复", dataDir: dir })
    const loaded = loadMeeting(m.id, dir)!
    loaded.status = "generating"
    saveMeeting(loaded, dir)
    const { demoted } = reconcileStaleRecordings(dir)
    assert.deepEqual(demoted, [m.id])
    assert.equal(loadMeeting(m.id, dir)?.status, "ready")
    assert.deepEqual(reconcileStaleRecordings(dir).demoted, [])
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test("G-016: pure transcript exceeding context_window returns context_too_small before calling LLM", async () => {
  let called = 0
  const result = await generateMeetingMinutes({
    transcriptText: "我们讨论了下个季度的研发与上线安排。".repeat(40),
    config: fixtureConfig({ context_window: 300 }),
    extract: async () => {
      called += 1
      return "### TL;DR\n- 不应调用"
    },
  })
  assert.equal(called, 0)
  assert.equal(result.ok, false)
  if (!result.ok) assert.equal(result.code, "context_too_small")
})

test("G-016: reference-aided minutes citing verified corrected transcript succeeds while fabricated claims still fail", async () => {
  const raw = "我们决定在服务层使用配森和拉斯构建任务。"
  const notes = "技术栈确认：使用 Python 和 Rust 构建核心任务。"
  const okRes = await generateMeetingMinutes({
    transcriptText: raw,
    referenceNotes: notes,
    config: fixtureConfig(),
    extract: async () =>
      JSON.stringify({
        minutes_md: "### TL;DR\n- 服务层采用 Python 和 Rust〔我们决定在服务层使用Python和Rust构建任务。〕",
        corrections: [
          { original: "配森", replacement: "Python", reference_excerpt: "使用 Python 和 Rust", reason: "ASR 同音误写" },
          { original: "拉斯", replacement: "Rust", reference_excerpt: "使用 Python 和 Rust", reason: "ASR 同音误写" },
        ],
        reference_supplements: [],
        conflicts: [],
      }),
  })
  assert.equal(okRes.ok, true)
  if (okRes.ok) {
    assert.match(okRes.minutes.raw_md, /Python 和 Rust/)
  }

  const badRes = await generateMeetingMinutes({
    transcriptText: raw,
    referenceNotes: notes,
    config: fixtureConfig(),
    extract: async () =>
      JSON.stringify({
        minutes_md: "### 决议\n- 追加预算一百万〔批准追加预算一百万元整〕",
        corrections: [],
        reference_supplements: [],
        conflicts: [],
      }),
  })
  assert.equal(badRes.ok, false)
  if (!badRes.ok) assert.equal(badRes.code, "invalid_minutes_evidence")
})

test("G-017: groundDefaultVisualMinutes tolerates null optional frame fields and quote-wrapped transcriptQuote", () => {
  const transcript = "今天确定周五上线核心模块，大家确认无异议。"
  const output = JSON.stringify({
    tldr: [
      {
        claim: "确认周五上线核心模块",
        transcriptQuote: "“今天确定周五上线核心模块”",
        frameNumber: null,
        frameQuote: null,
      },
    ],
    decisions: [],
    actions: [],
    risks: [
      {
        claim: "需关注上线窗口",
        transcriptQuote: "今天确定周五上线核心模块",
        frameNumber: null,
        frameQuote: "",
      },
    ],
    screen: [
      {
        claim: "看板显示周五上线",
        frameNumber: 1,
        frameQuote: "发布计划：周五上线",
      },
    ],
  })
  const md = groundDefaultVisualMinutes(output, transcript, [fixtureFrame])
  assert.ok(md, "null optional frameNumber/frameQuote on tldr/risks must not drop valid items")
  assert.match(md, /确认周五上线核心模块/)
  assert.match(md, /需关注上线窗口/)
  assert.match(md, /看板显示周五上线/)
})

test("G-018: mergeEditedTranscriptLines preserves unchanged STT speaker/t0/t1/segment_id metadata", () => {
  const existing = [
    { text: "第一句原文", speaker: "张三", t0: 100, t1: 2000, segment_id: "seg_000001", source: "stt" as const },
    { text: "第二句待改", speaker: "李四", t0: 2100, t1: 4000, segment_id: "seg_000002", source: "stt" as const },
  ]
  const merged = mergeEditedTranscriptLines(existing, "张三: 第一句原文\n第二句已手工修改")
  assert.equal(merged.length, 2)
  assert.deepEqual(merged[0], existing[0])
  assert.deepEqual(merged[1], { text: "第二句已手工修改", source: "user_edit" })
})

test("G-015/G-018: failed regeneration on meeting with prior minutes keeps status ready (not error)", async () => {
  const m = createMeeting({ title: "保留旧纪要" })
  const text = "我们决定周五上线，测试全部通过。"
  setTranscript(m.id, [{ text, source: "stt" }])
  setMinutes(m.id, { raw_md: "### TL;DR\n- 旧纪要", generated_at: "2026-12-04T00:00:00.000Z" })
  const ctx = { origin: "chrome-extension://abcdefghijklmnopqrstuvwxyz" }
  const deps = {
    getLlmConfig: () => fixtureConfig(),
    generate: async () => ({ ok: false as const, code: "llm_timeout", message: "timeout" }),
  }
  const prep = await handleMeetingMessage({ type: "meeting.prepare_minutes", id: m.id, text }, ctx, deps)
  assert.equal(prep.type, "meeting.minutes_prepared")
  const gen = await handleMeetingMessage({
    type: "meeting.generate_minutes",
    id: m.id,
    text,
    consent_token: prep.consent_token,
  }, ctx, deps)
  assert.equal(gen.type, "meeting.error")
  assert.equal(loadMeeting(m.id)?.status, "ready")
  assert.equal(loadMeeting(m.id)?.minutes?.raw_md, "### TL;DR\n- 旧纪要")
})

function validateMinutesRecoveryArchitecture(meetingPanelSrc: string, meetingMinutesSrc: string, meetingStoreSrc: string): string[] {
  const errs: string[] = []
  const watchdogIdx = meetingPanelSrc.lastIndexOf("MEETING_MINUTES_WATCHDOG_MS")
  const watchdogBlock = watchdogIdx >= 0 ? meetingPanelSrc.slice(Math.max(0, watchdogIdx - 1400), watchdogIdx + 80) : ""
  if (!watchdogBlock.includes("minutesRequestRef.current = null")) {
    errs.push("MeetingPanel watchdog must clear minutesRequestRef.current = null on timeout")
  }
  if (!watchdogBlock.includes("persistenceRef.current.request(") || !watchdogBlock.includes('"meeting.get_result"') || !watchdogBlock.includes("applySavedMeeting(") || !watchdogBlock.includes("baselineRevision")) {
    errs.push("MeetingPanel watchdog must reconcile only fresh saved minutes via persistenceRef.current.request(..., 'meeting.get', 'meeting.get_result') and applySavedMeeting")
  }
  if (/if\s*\(\s*referenceNotes\s*\|\|\s*evidence\.length\s*\)\s*\{\s*\n?\s*const contextWindow/.test(meetingMinutesSrc)) {
    errs.push("meeting-minutes context_window check must also cover pure transcripts")
  }
  const reconcileIdx = meetingStoreSrc.indexOf("export function reconcileStaleRecordings")
  const reconcileBlock = reconcileIdx >= 0 ? meetingStoreSrc.slice(reconcileIdx, reconcileIdx + 700) : ""
  if (!reconcileBlock.includes('"generating"')) {
    errs.push("reconcileStaleRecordings must also recover stuck generating meetings")
  }
  return errs
}

test("Batch 073 Architecture Guard + Deletion Test negative checks", () => {
  const panelSrc = fs.readFileSync(repoPath("chrome-extension/src/sidepanel/components/MeetingPanel.tsx"), "utf8")
  const minutesSrc = fs.readFileSync(repoPath("companion/src/meeting/meeting-minutes.ts"), "utf8")
  const storeSrc = fs.readFileSync(repoPath("companion/src/meeting/meeting-store.ts"), "utf8")
  assert.deepEqual(validateMinutesRecoveryArchitecture(panelSrc, minutesSrc, storeSrc), [])

  // Negative 1: omitting minutesRequestRef.current = null in watchdog must fail
  assert.ok(
    validateMinutesRecoveryArchitecture(
      panelSrc.replace(/minutesRequestRef\.current = null\r?\n(\s*)setPendingGenerate\(false\)/, "$1setPendingGenerate(false)"),
      minutesSrc,
      storeSrc,
    ).length > 0,
  )
  // Negative 2: guarding contextWindow only for referenceNotes || evidence.length must fail
  assert.ok(validateMinutesRecoveryArchitecture(panelSrc, minutesSrc.replace("const contextWindow =", "if (referenceNotes || evidence.length) { const contextWindow ="), storeSrc).length > 0)
  // Negative 3: dropping generating recovery from reconcileStaleRecordings must fail
  assert.ok(validateMinutesRecoveryArchitecture(panelSrc, minutesSrc, storeSrc.replaceAll('"generating"', '"recording"')).length > 0)
})
