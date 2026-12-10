/** Production meeting entries with fictional media, API receipts and native stop stand-ins. */
import { MEETING_TEST_DATA_DIR } from "./meeting-test-data-dir"
import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import vm from "node:vm"
import { randomUUID } from "node:crypto"
import { MEETING_PCM_BROWSER_JS } from "../src/summoner/meeting-continuous-generated"
import { SUMMONER_MEETING_WORKFLOW_JS } from "../src/summoner/meeting-workflow"
import { SUMMONER_MEETING_MEDIA_JS } from "../src/summoner/meeting-media"

const ROOT = path.resolve(__dirname, "..", "..")
const pagePath = [path.join(ROOT, "src", "summoner-web.ts"), path.join(__dirname, "..", "src", "summoner-web.ts")]
  .find(candidate => fs.existsSync(candidate))!
const pageSource = fs.readFileSync(pagePath, "utf8")
const sourceSlice = (startMarker: string, endMarker: string) => {
  const start = pageSource.indexOf(startMarker), end = pageSource.indexOf(endMarker, start)
  assert.ok(start >= 0 && end > start)
  return pageSource.slice(start, end)
}
const recordingUi = sourceSlice("  function setRecordingUi(on){", "  function selectMeetingView(")
const recordHandler = sourceSlice('  $("meetingRec").onclick=function(){', '  $("meetingHistToggle").onclick')
const closeHandler = sourceSlice("  window.finishMiniMeeting = async function(){", '  $("meetingStart").onclick')
const pageHideHandler = sourceSlice('  window.addEventListener("pagehide", function(){', "  function statusFromEvent(d){")
// What a history-list item runs for the meeting it names: the page's own open of a saved meeting.
const pastMeetingHandler = sourceSlice("  function openPastMeeting(id){", "  function paintDiarized(d){")
// The page's PCM helpers, which a recording import reads from the scope around the workflow.
const pcmHelpers = sourceSlice("  var STT_RATE=16000;", "  var STT_DICTATION_MS") + sourceSlice("  function floatToS16(input){", "  function teardownStt(){")
const wait = (ms = 0) => new Promise(resolve => setTimeout(resolve, ms))
async function until(predicate: () => boolean, label: string, turns = 2600) {
  for (let turn = 0; turn < turns; turn++) { if (predicate()) return; await wait(5) }
  throw new Error("fixture deadline: " + label)
}
/** A close answers true or false. One that never answers is a failed test, not a stalled run:
 *  its heartbeat keeps the process alive, so the runner would not notice. */
async function answered(promise: Promise<unknown>, label: string, ms = 20000) {
  let timer: NodeJS.Timeout | undefined
  const deadline = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("fixture deadline: " + label)), ms) })
  try { return await Promise.race([promise, deadline]) } finally { clearTimeout(timer) }
}
// Timers a page asked for and never cleared. A close that is still waiting keeps its
// heartbeat, and with it the test process alive after a failed test, so the test files that
// run after this one would never start. They are cleared once each test is over.
const liveTimers = new Set<NodeJS.Timeout>()
const pageTimer = (make: any) => (...args: any[]) => { const handle = make(...args); liveTimers.add(handle); return handle }
test.afterEach(() => { for (const handle of liveTimers) { clearTimeout(handle); clearInterval(handle) } liveTimers.clear() })

type Mode = "recover" | "unconfirmed" | "always" | "drainFail" | "saveFailed" | "writer" | "slowDrain" | "prolonged"
type HarnessOptions = {
  /** A newly opened page has not selected a meeting yet. */
  fresh?: boolean
  /** Holds preparation at the production await for voice settings. */
  settings?: (capture: string) => Promise<boolean>
  /** Holds the native selection answer, like a system picker the user has not answered. */
  choose?: () => Promise<unknown>
  /** No native bridge: the generated browser desktop opener owns the source instead. */
  browser?: boolean
  /** Real meeting handlers, so a close writes into a real fictional meeting store. */
  read?: (id: string) => any
  reference?: (body: any) => any
  end?: (body: any) => any
  /** Minutes consent sheet reply; generating minutes itself stays an unexpected request. */
  prepare?: (body: any) => any
  importReference?: (body: any) => any
  /** A recording import's final reply from the transcriber, where a hold stands between them. */
  sttEnd?: (body: any) => any
}
function harness(mode: Mode, pending?: { meeting: string; capture: string; error?: string; stopped?: string }, options: HarnessOptions = {}) {
  const OWNER = "mtg_fictional"
  const elements = new Map<string, any>()
  const nativeActions: any[] = [], projections: boolean[] = [], ended: string[] = [], apiCalls: string[] = []
  const terminal = new Map<string, string>()
  let owner: string | null = pending?.capture ?? null, file = "unopened", released = false, endDown = false
  let micOpens = 0, micStops = 0, mixStops = 0, contexts = 0, contextCloses = 0
  // The heartbeat a close sends while it waits, which the native window's close watchdog reads.
  let heartbeats = 0
  const appended: any[] = []
  const $ = (id: string) => {
    if (!elements.has(id)) elements.set(id, {
      value: "", textContent: "", hidden: ["meetingMinutes", "meetingRetry", "meetingCancel"].includes(id), disabled: false,
      selectedOptions: [{ textContent: "fictional" }], checked: true,
      classList: { add() {}, remove() {}, toggle() {} }, setAttribute(key: string, value: any) { this[key] = value },
      replaceChildren() {}, appendChild() {}, focus() {},
    })
    return elements.get(id)
  }
  $("meetingRecordingMode").value = "video"; $("meetingVideoSource").value = "monitor"
  const connection = () => ({ connect() {}, disconnect() {} })
  class FictionalAudioContext {
    currentTime = 0; sampleRate = 16000; destination = {}
    constructor() { contexts++ }
    // A recording import decodes its file into one fictional second of silence.
    async decodeAudioData() { return { length: 16000, duration: 1, sampleRate: 16000, numberOfChannels: 1, getChannelData: () => new Float32Array(16000) } }
    createGain() { return { ...connection(), gain: { value: 0 } } }
    createMediaStreamSource() { return connection() }
    createScriptProcessor() { return connection() }
    createMediaStreamDestination() {
      const track = { stop() { mixStops++ } }
      return { stream: { getTracks: () => [track] } }
    }
    async resume() {} async close() { contextCloses++ }
  }
  const api = async (url: string, init: any = {}) => {
    apiCalls.push(url)
    const body = init.body ? JSON.parse(init.body) : {}, meeting = { id: OWNER, capture_epoch: 1, original_transcript: [], privacy: { audio_retained: false } }
    if (url.startsWith("/api/meeting?id=")) {
      const id = decodeURIComponent(url.slice("/api/meeting?id=".length))
      return options.read ? options.read(id) : { meeting: { ...meeting, id } }
    }
    if (url === "/api/meeting/start") return {
      type: "meeting.started", meeting,
      continuous_capture: { capture_id: body.capture_id, meeting_id: OWNER, queue_contract: 1, capture_epoch: 1 },
    }
    if (url === "/api/meeting/end") {
      if (endDown) throw new Error("fictional server offline")
      ended.push(body.id || OWNER)
      return options.end ? options.end(body) : { meeting }
    }
    if (url === "/api/meeting/reference") return options.reference ? options.reference(body) :
      { meeting: { ...meeting, reference_notes: body.reference_notes, reference_name: body.reference_name } }
    if (url === "/api/meeting/reference/import") return options.importReference ? options.importReference(body) :
      { reference: { name: "fictional.txt", text: "imported fictional notes" } }
    if (url === "/api/meeting/minutes/prepare") return options.prepare ? options.prepare(body) :
      { type: "meeting.minutes_prepared", consent_token: "fictional-consent", target: { model_name: "fictional", base_url: "fictional" }, material: { transcript_chars: 7 } }
    if (url.startsWith("/api/meeting/recordings?")) return { recordings: [] }
    // A transcript line of a recording import, as the store answers the append of it.
    if (url === "/api/meeting/append") {
      appended.push(body)
      return { meeting: { ...meeting, id: body.id, original_transcript: [{ segment_id: body.segment_id, text: body.text, source: "stt" }] } }
    }
    const status = { queue_contract: 1, capture_id: body.sessionId, meeting_id: OWNER, capture_epoch: 1, credits: [], committed_end: 0,
      server_received_end: 0, processed_end: 0, inflight_segment: null, saved_text_segments: 0, eta_seconds: null }
    if (url === "/api/stt/start") return { ...status, type: "voice.stt.partial", input_open: true, status: "receiving" }
    if (url === "/api/stt/chunk") return { ...status, type: "voice.stt.partial", input_open: true, status: "receiving" }
    if (url === "/api/stt/end" && options.sttEnd) return options.sttEnd(body)
    if (mode === "slowDrain" && url === "/api/stt/end") await wait(3950)
    if (mode === "drainFail" && url === "/api/stt/end") throw new Error("fictional drain failure")
    if (url === "/api/stt/end" || url === "/api/stt/abort") return {
      ...status, type: "meeting.capture.status", phase: "finished",
      completion: { outcome: url.endsWith("/abort") ? "cancelled" : "complete" },
      code: mode === "saveFailed" && url === "/api/stt/end" ? "save_failed" : "ok",
    }
    throw new Error("unexpected fictional API: " + url)
  }
  const messageHandlers: any = {
    meetingWindow: { postMessage: (message: any) => projections.push(message.on) },
    miniMeeting: { postMessage(message: any) { if (message?.action === "heartbeat") heartbeats++ } },
    meetingVideo: { postMessage: async (message: any) => {
      nativeActions.push(message)
      if (message.action === "choose") {
        if (owner) throw new Error("另一场视频正在录制或保存")
        // The recorder reserves this capture before the picker is answered.
        owner = message.capture
        if (options.choose) await options.choose()
        return { ok: true, surface: message.source }
      }
      if (message.action === "start") { file = "hidden"; return true }
      if (message.action === "stop") {
        const permanent = terminal.get(message.capture)
        if (permanent) return { stopped: true, error: permanent }
        if (owner !== message.capture) return true
        const count = nativeActions.filter(row => row.action === "stop" && row.capture === message.capture).length
        if (mode === "writer") {
          owner = null; file = "discarded"
          const reason = "视频保存失败：fictional writer failure"; terminal.set(message.capture, reason)
          return { stopped: true, error: reason }
        }
        const unconfirmed = mode === "always" || mode === "drainFail" || mode === "saveFailed" || mode === "slowDrain" ||
          (mode === "unconfirmed" && count <= 2) || (mode === "prolonged" && count <= 4) || (mode === "recover" && !pending && count === 1)
        if (!released && unconfirmed) throw new Error("视频停止超时；系统尚未确认停止，请再次结束录制或关闭会议窗口")
        owner = null; file = "published"; return true
      }
      throw new Error("unexpected fictional native action: " + message.action)
    } },
  }
  const window: any = { webkit: { messageHandlers } }
  if (options.browser) delete messageHandlers.meetingVideo
  if (pending) window.__cmsparkMeetingVideoPending = { ...pending }
  const context = vm.createContext({
    $, api, AbortController, uint8ToB64: (bytes: Uint8Array) => Buffer.from(bytes).toString("base64"),
    AudioContext: FictionalAudioContext, crypto: { randomUUID }, setTimeout: pageTimer(setTimeout), clearTimeout, setInterval: pageTimer(setInterval), clearInterval,
    document: { currentScript: null, querySelectorAll: () => [], createElement: () => ({}) },
    navigator: { mediaDevices: { getUserMedia: async () => {
      micOpens++; const track = { stop() { micStops++ } }
      return { getTracks: () => [track], getAudioTracks: () => [track] }
    } } },
    window, lastMeetingId: options.fresh ? "" : OWNER, meetingId: "", meetingAck: true, voiceAck: true, summonerVoice: null,
    voiceSettings: { sttEngine: "local", localModelId: "medium" }, loadVoiceSettings: options.settings ?? (async () => true),
    miniPlatform: "macos", setStatus() {}, showMeetingDesk() {}, selectMeetingView() {}, setMeetingUi() {},
    renderMeetingEvidence() {}, startRecClock() {}, stopRecClock() {}, loadMeetingHistory() {}, paintTranscript() {}, appendMeetingLive() {},
    loadRecordingFiles() {}, showMeetingHistory() {}, displayMeetingMinutes() {},
  })
  vm.runInContext(MEETING_PCM_BROWSER_JS + SUMMONER_MEETING_MEDIA_JS + SUMMONER_MEETING_WORKFLOW_JS + recordingUi + recordHandler + closeHandler + pastMeetingHandler, context)
  return {
    context, $, nativeActions, projections, ended, apiCalls, appended,
    // The system confirms later stops, or reports a permanent movie failure late.
    release() { released = true },
    takeServerDown() { endDown = true },
    fail(capture: string, reason: string) { terminal.set(capture, reason); owner = null; file = "discarded" },
    get owner() { return owner }, get file() { return file },
    counts: () => ({ micOpens, micStops, mixStops, contexts, contextCloses }),
    heartbeats: () => heartbeats,
    stops: (capture: string) => nativeActions.filter(row => row.action === "stop" && row.capture === capture).length,
    snapshot: () => ({
      session: context.meetingContinuous?.sid ?? null, meetingId: context.meetingId, ending: context.meetingEnding !== null,
      hint: $("meetingHint").textContent, status: $("meetingWorkflowStatus").textContent,
      error: context.meetingFailure?.message ?? null, pressed: $("meetingRec")["aria-pressed"],
      disabled: $("meetingRec").disabled, retryHidden: $("meetingRetry").hidden, cancelHidden: $("meetingCancel").hidden,
      floated: projections.at(-1), file, owner,
    }),
  }
}

// Settled by observable state only, so the same test can run against a source tree
// that lacks the recovery helpers and fail on behaviour rather than on a missing name.
const stopSettled = (h: ReturnType<typeof harness>) => !h.context.meetingEnding &&
  (!h.context.meetingContinuous || !!h.context.meetingContinuous.videoStopError)
const released = (h: ReturnType<typeof harness>) => !h.context.meetingContinuous && !h.context.meetingEnding
const late = (h: ReturnType<typeof harness>, capture: string, reason: string) => vm.runInContext(
  `window.miniMeetingVideoEnded(${JSON.stringify(capture)},${JSON.stringify(reason)})`, h.context)
async function begin(h: ReturnType<typeof harness>) {
  h.$("meetingRec").onclick()
  await until(() => h.context.meetingContinuous?.started === true, "fictional recording starts")
  return h.context.meetingContinuous.sid as string
}
async function stop(h: ReturnType<typeof harness>, role: "normal" | "emergency" | "disconnect") {
  if (role === "normal") h.$("meetingRec").onclick()
  else if (role === "emergency") h.$("meetingCancel").onclick()
  else vm.runInContext("noteMeetingSseError()", h.context)
  await until(() => stopSettled(h), role + " stop settles")
}

// A delayed confirmation must end the way an on-time one would: only an explicit
// "end recording" ends the meeting; an emergency stop or a lost connection does not.
const outcomes = {
  normal: { explicit: 1, late: 1, text: /已结束/ },
  emergency: { explicit: 0, late: 0, text: /录制提前停止或取消/ },
  disconnect: { explicit: 0, late: 0, text: /连接中断/ },
} as const

for (const role of ["normal", "emergency", "disconnect"] as const) {
  test(`two unconfirmed native stops keep the original ${role} capture retryable and visible`, async () => {
    const h = harness("unconfirmed"), capture = await begin(h)
    await stop(h, role)
    const retained = h.snapshot()
    assert.equal(retained.session, capture); assert.equal(retained.meetingId, "mtg_fictional")
    assert.equal(retained.owner, capture); assert.equal(retained.file, "hidden")
    assert.equal(retained.pressed, "true"); assert.equal(retained.floated, true); assert.equal(retained.disabled, false)
    assert.equal(retained.retryHidden, false); assert.equal(retained.cancelHidden, false)
    assert.match(retained.hint + retained.status, /尚未确认停止/)
    assert.equal(h.stops(capture), 2); assert.equal(h.ended.length, 0)

    h.$("meetingRec").onclick()
    await until(() => released(h), "original capture retry finishes")
    assert.equal(h.stops(capture), 3, "retry addresses the old ID, not a new choose")
    assert.equal(h.nativeActions.filter(row => row.action === "choose").length, 1)
    assert.equal(h.owner, null); assert.equal(h.file, "published")
    assert.equal(h.ended.length, outcomes[role].explicit); assert.match(h.snapshot().hint, outcomes[role].text)
    assert.equal(h.snapshot().floated, false); assert.equal(h.snapshot().pressed, "false")
    assert.equal(h.counts().micOpens, 1); assert.equal(h.counts().micStops, 1); assert.equal(h.counts().contextCloses, h.counts().contexts)
  })

  test(`a late confirmed receipt after an unconfirmed ${role} stop ends like an on-time one`, async () => {
    const h = harness("unconfirmed"), capture = await begin(h)
    await stop(h, role)
    assert.equal(h.snapshot().session, capture, "the page still owns the unconfirmed capture")
    assert.equal(h.stops(capture), 2, "no late drain added attempts before the native callback")
    late(h, capture, ""); late(h, capture, "")
    await until(() => released(h), "late confirmed receipt finishes the retained session")
    assert.equal(h.stops(capture), 3, "one reconciling stop for the original ID, duplicates are fenced")
    assert.equal(h.ended.length, outcomes[role].late)
    assert.equal(h.owner, null); assert.equal(h.file, "published"); assert.equal(h.snapshot().floated, false)
    assert.match(h.snapshot().hint + h.snapshot().status, outcomes[role].text)
  })
}

test("a slow drain shares one bounded stop cycle instead of adding another retry", async () => {
  const h = harness("slowDrain"), capture = await begin(h)
  h.$("meetingRec").onclick()
  await stop(h, "normal")
  assert.equal(h.stops(capture), 2, "onStopped and late onEnd must join the same cycle")
  assert.equal(h.snapshot().session, capture)
  assert.match(h.snapshot().status, /尚未确认停止/)
})

test("a disconnected video-only session can retry several failed cycles before a confirmed stop", async () => {
  const h = harness("prolonged"), capture = await begin(h)
  await stop(h, "disconnect")
  assert.equal(h.stops(capture), 2)
  h.$("meetingRec").onclick()
  await until(() => stopSettled(h), "second failed disconnect retry")
  assert.equal(h.stops(capture), 4); assert.equal(h.snapshot().session, capture)
  h.$("meetingRec").onclick()
  await until(() => released(h), "confirmed stop after repeated failures")
  assert.equal(h.stops(capture), 5); assert.equal(h.ended.length, 0); assert.match(h.snapshot().hint, /连接中断/)
})

test("a late permanent failure replaces the unconfirmed state and stays visible", async () => {
  const h = harness("unconfirmed"), capture = await begin(h)
  await stop(h, "normal")
  assert.match(h.snapshot().hint, /视频停止超时/)
  const reason = "视频保存失败：fictional late failure"
  h.fail(capture, reason)
  late(h, capture, reason); late(h, capture, reason)
  await until(() => released(h), "late permanent failure settles")
  assert.equal(h.stops(capture), 3, "a terminal failure is confirmed once and not retried into success")
  assert.equal(h.file, "discarded"); assert.equal(h.owner, null)
  assert.match(h.snapshot().hint + h.snapshot().status, /视频保存失败：fictional late failure/)
  assert.doesNotMatch(h.snapshot().hint + h.snapshot().status, /转写已保存|可生成纪要|视频停止超时/)
  assert.equal(h.ended.length, 0)
})

test("a movie write failure during recording stays visible while its stop is still unconfirmed", async () => {
  const h = harness("always"), capture = await begin(h)
  const reason = "视频保存失败：fictional mid-recording failure"
  late(h, capture, reason)
  await until(() => stopSettled(h), "stop after the write failure settles")
  const kept = h.snapshot()
  assert.equal(kept.session, capture); assert.equal(kept.owner, capture); assert.equal(kept.file, "hidden")
  assert.match(kept.hint, /视频保存失败：fictional mid-recording failure/); assert.match(kept.hint + kept.status, /尚未确认停止/)
  assert.equal(h.ended.length, 0)
  h.fail(capture, reason)
  late(h, capture, reason)
  await until(() => released(h), "the failed movie is confirmed stopped")
  assert.equal(h.file, "discarded"); assert.equal(h.owner, null); assert.equal(h.ended.length, 0)
  assert.match(h.snapshot().hint + h.snapshot().status, /视频保存失败：fictional mid-recording failure/)
  assert.doesNotMatch(h.snapshot().hint + h.snapshot().status, /转写已保存|可生成纪要/)
})

test("a permanent movie write failure and discard stay visible instead of becoming success", async () => {
  const h = harness("writer"), capture = await begin(h)
  h.$("meetingRec").onclick()
  await until(() => released(h), "permanent write failure settles")
  assert.equal(h.stops(capture), 1, "a confirmed terminal failure is not retried into success")
  assert.equal(h.file, "discarded"); assert.equal(h.owner, null)
  assert.match(h.snapshot().hint + h.snapshot().status, /视频保存失败：fictional writer failure/)
  assert.doesNotMatch(h.snapshot().hint + h.snapshot().status, /转写已保存|可生成纪要/)
  assert.equal(h.snapshot().floated, false)
})

test("a reopened page restores the original capture and can stop it without opening media", async () => {
  const capture = randomUUID(), h = harness("recover", { meeting: "mtg_fictional", capture })
  assert.equal(h.context.meetingContinuous.sid, capture); assert.equal(h.context.meetingId, "mtg_fictional")
  assert.equal(h.snapshot().pressed, "true"); assert.equal(h.snapshot().retryHidden, false)
  assert.match(h.snapshot().hint + h.snapshot().status, /视频停止未确认/)
  h.$("meetingRec").onclick()
  await until(() => released(h), "reopened capture stops")
  assert.equal(h.stops(capture), 1); assert.equal(h.ended.length, 1)
  assert.deepEqual(h.counts(), { micOpens: 0, micStops: 0, mixStops: 0, contexts: 0, contextCloses: 0 })
})

test("a late receipt on a reopened page ends the retained capture without opening media", async () => {
  const capture = randomUUID(), h = harness("recover", { meeting: "mtg_fictional", capture })
  late(h, capture, "")
  await until(() => released(h), "reopened capture stops on its late receipt")
  assert.equal(h.stops(capture), 1); assert.equal(h.ended.length, 1)
  assert.equal(h.owner, null); assert.equal(h.file, "published")
  assert.deepEqual(h.counts(), { micOpens: 0, micStops: 0, mixStops: 0, contexts: 0, contextCloses: 0 })
})

test("a permanent error survives a page reopen as a visible non-recording state", () => {
  const h = harness("writer", { meeting: "mtg_fictional", capture: randomUUID(), error: "视频保存失败：fictional writer failure", stopped: "true" })
  assert.equal(h.context.meetingContinuous, null); assert.equal(h.context.meetingId, "")
  assert.match(h.snapshot().hint + h.snapshot().status, /视频保存失败：fictional writer failure/)
})

test("closing the page during an unconfirmed stop ends the meeting and keeps the original capture retryable", async () => {
  const h = harness("always"), capture = await begin(h)
  await stop(h, "normal")
  const before = h.stops(capture)
  assert.equal(await h.context.window.finishMiniMeeting(), true)
  assert.equal(h.ended.length, 1, "the meeting ends; only the native video stop stays open")
  assert.equal(h.stops(capture), before + 2, "closing requests the same capture once more")
  const kept = h.snapshot()
  assert.equal(kept.session, capture); assert.equal(kept.owner, capture); assert.equal(kept.file, "hidden")
  assert.match(kept.hint + kept.status, /尚未确认停止/)
  assert.equal(kept.pressed, "true"); assert.equal(kept.retryHidden, false); assert.equal(kept.cancelHidden, false); assert.equal(kept.disabled, false)
  h.release()
  h.$("meetingRec").onclick()
  await until(() => released(h), "original capture stops after a deferred close")
  assert.equal(h.stops(capture), before + 3); assert.equal(h.file, "published")
  assert.equal(h.ended.length, 1, "the close already ended the meeting; the confirmed stop does not end it again")
})

test("closing after an unconfirmed emergency stop ends the meeting and keeps the original capture", async () => {
  const h = harness("always"), capture = await begin(h)
  await stop(h, "emergency")
  const before = h.stops(capture)
  assert.equal(await h.context.window.finishMiniMeeting(), true)
  assert.equal(h.ended.length, 1, "closing ends the meeting, as it does after a confirmed emergency stop")
  assert.equal(h.stops(capture), before + 2)
  assert.equal(h.snapshot().session, capture); assert.equal(h.owner, capture); assert.equal(h.file, "hidden")
  assert.match(h.snapshot().hint, /视频停止超时/); assert.match(h.snapshot().hint, /录制提前停止或取消/)
})

test("closing is refused while this page's own capture has not settled", async () => {
  const h = harness("saveFailed"), capture = await begin(h)
  h.$("meetingRec").onclick()
  await until(() => stopSettled(h), "unsettled stop settles")
  const settled = h.snapshot()
  assert.match(settled.hint + settled.status, /尚未确认停止/); assert.match(settled.hint, /录制文件或转写未能保存/)
  assert.equal(await h.context.window.finishMiniMeeting(), false)
  assert.equal(h.stops(capture), 4, "one explicit stop and one close each request the same capture twice")
  assert.equal(h.ended.length, 0, "an unsettled page capture never ends the meeting")
  assert.equal(h.snapshot().session, capture); assert.equal(h.owner, capture); assert.equal(h.file, "hidden")
})

test("closing after a lost connection waits for no server and keeps the original capture", async () => {
  const h = harness("always"), capture = await begin(h)
  await stop(h, "disconnect")
  const before = h.stops(capture)
  h.takeServerDown()
  assert.equal(await h.context.window.finishMiniMeeting(), true)
  assert.equal(h.stops(capture), before + 2, "closing requests the same capture once more")
  assert.equal(h.ended.length, 0, "a lost session never ends the meeting")
  const kept = h.snapshot()
  assert.equal(kept.session, capture); assert.equal(kept.owner, capture); assert.equal(kept.file, "hidden")
  assert.match(kept.hint + kept.status, /连接中断/)
  h.release()
  h.$("meetingRec").onclick()
  await until(() => released(h), "lost capture stops on an explicit retry")
  assert.equal(h.stops(capture), before + 3); assert.equal(h.file, "published"); assert.equal(h.ended.length, 0)
  assert.match(h.snapshot().hint + h.snapshot().status, /连接中断/)
})

test("a failed drain keeps its own reason beside the unconfirmed stop and still allows closing", async () => {
  const h = harness("drainFail"), capture = await begin(h)
  h.$("meetingRec").onclick()
  await until(() => stopSettled(h), "failed drain settles")
  const settled = h.snapshot()
  assert.equal(settled.session, capture)
  assert.match(settled.hint, /视频停止超时/); assert.match(settled.hint, /未确认的音频范围不能视为完整/)
  assert.equal(await h.context.window.finishMiniMeeting(), true)
  // The explicit stop, the lost capture and the close are three separate requests;
  // each gets one bounded cycle of two, always for the original capture.
  assert.equal(h.stops(capture), 6)
  assert.equal(h.ended.length, 0)
  assert.equal(h.snapshot().session, capture); assert.equal(h.owner, capture)
})

test("cancelling after the native source is confirmed but before the controller exists releases that selection", async () => {
  let entered = false, answer!: (ready: boolean) => void
  const settings = new Promise<boolean>(resolve => { answer = resolve })
  const h = harness("recover", undefined, { settings: async () => { entered = true; return settings } })
  // A capture that never reached start has no stream: the real recorder confirms at once.
  h.release()
  h.$("meetingRec").onclick()
  await until(() => entered, "preparation waits for voice settings with the source already chosen")
  const s = h.context.meetingContinuous, original = s.sid
  assert.equal(s.capture, null, "the PCM controller does not exist yet")
  assert.equal(h.owner, original, "the native selection is already reserved")
  h.$("meetingCancel").onclick()
  await wait(20); answer(true)
  await until(() => released(h), "cancelled preparation settles")
  assert.equal(h.stops(original), 1, "the cancelled session stops its own selection once")
  assert.equal(h.owner, null, "the selection is released")
  assert.equal(h.context.meetingContinuous, null)
  assert.equal(h.apiCalls.filter(url => url === "/api/meeting/start").length, 0, "nothing was started")
  assert.match(h.snapshot().status, /开始已取消/)
  const second = await begin(h)
  assert.notEqual(second, original, "a new recording may select a source again")
  h.$("meetingRec").onclick()
  await until(() => released(h), "the second recording ends")
})

test("cancelling while the system selection is unanswered releases it and never starts a recording", async () => {
  let answer!: () => void
  const picked = new Promise<void>(resolve => { answer = resolve })
  const h = harness("recover", undefined, { choose: () => picked })
  h.release()
  h.$("meetingRec").onclick()
  await until(() => h.nativeActions.some(row => row.action === "choose"), "selection requested")
  const original = h.context.meetingContinuous.sid
  assert.equal(h.owner, original)
  h.$("meetingCancel").onclick()
  await until(() => released(h), "cancel settles before the picker answers")
  answer() // the system picker answers after the page already cancelled
  await wait(20)
  assert.equal(h.stops(original), 1, "the reserved selection is stopped even without a stream")
  assert.equal(h.owner, null)
  assert.equal(h.context.meetingContinuous, null)
  assert.equal(h.apiCalls.filter(url => url === "/api/meeting/start").length, 0, "the late answer starts nothing")
  const second = await begin(h)
  assert.notEqual(second, original)
  h.$("meetingRec").onclick()
  await until(() => released(h), "the second recording ends")
})

/** The generated desktop opener on fictional devices: display, shared audio, microphone,
 *  the movie mix and its transcription clone — five tracks, one context, one source lock. */
function fictionalDesktopDevices(h: ReturnType<typeof harness>) {
  const tracks: any[] = []
  let contextCloses = 0, lockHeld = false, displayRequests = 0
  class Track extends EventTarget {
    readyState = "live"; stops = 0
    constructor(public kind: string, public label: string) { super(); tracks.push(this) }
    getSettings() { return this.kind === "video" ? { displaySurface: "monitor" } : {} }
    stop() { this.stops++; this.readyState = "ended" }
    clone() { return new Track(this.kind, "mix-for-transcription") }
  }
  class Stream {
    constructor(public tracks: any[]) {}
    getTracks() { return this.tracks }
    getAudioTracks() { return this.tracks.filter(track => track.kind === "audio") }
    getVideoTracks() { return this.tracks.filter(track => track.kind === "video") }
  }
  const graph = () => ({ connect() {}, disconnect() {} })
  h.context.MediaStream = Stream
  h.context.MediaRecorder = class { static isTypeSupported() { return true } }
  h.context.BroadcastChannel = class { close() {} }
  h.context.navigator.locks = {
    request: async (name: string, _options: any, callback: any) => {
      lockHeld = true; await callback({ name }); lockHeld = false
    },
  }
  h.context.navigator.mediaDevices = {
    getDisplayMedia: async () => { displayRequests++; return new Stream([new Track("video", "display"), new Track("audio", "shared-audio")]) },
    getUserMedia: async () => new Stream([new Track("audio", "microphone")]),
  }
  h.context.AudioContext = class {
    state = "running"
    async close() { contextCloses++ }
    createGain() { return { ...graph(), gain: { value: 0 } } }
    createMediaStreamSource() { return graph() }
    createMediaStreamDestination() { return { stream: new Stream([new Track("audio", "movie-mix")]) } }
  }
  return { tracks, counts: () => ({ contextCloses, lockHeld, displayRequests }) }
}

test("cancelling browser preparation stops all five fictional tracks, closes the mix and releases the source lock", async () => {
  let entered = false, answer!: (ready: boolean) => void
  const settings = new Promise<boolean>(resolve => { answer = resolve })
  const h = harness("recover", undefined, { browser: true, settings: async () => { entered = true; return settings } })
  const devices = fictionalDesktopDevices(h)
  h.$("meetingRec").onclick()
  await until(() => typeof h.$("meetingChooseSource").onclick === "function", "the source choice is offered")
  h.$("meetingChooseSource").onclick()
  await until(() => entered, "the source is confirmed before the PCM controller exists")
  const s = h.context.meetingContinuous
  assert.ok(s.desktop && !s.capture, "the desktop opener already owns the media")
  assert.equal(devices.tracks.length, 5)
  h.$("meetingCancel").onclick()
  await wait(20); answer(true)
  await until(() => released(h), "cancelled browser preparation settles")
  assert.deepEqual(devices.tracks.map(track => ({ label: track.label, state: track.readyState, stops: track.stops })), [
    { label: "display", state: "ended", stops: 1 },
    { label: "shared-audio", state: "ended", stops: 1 },
    { label: "microphone", state: "ended", stops: 1 },
    { label: "movie-mix", state: "ended", stops: 1 },
    { label: "mix-for-transcription", state: "ended", stops: 1 },
  ])
  assert.equal(devices.counts().contextCloses, 1, "the mixing context is closed once")
  assert.equal(devices.counts().lockHeld, false, "the source lock is released")
  assert.equal(s.desktopOwner.signal.aborted, true)
  assert.equal(s.desktop.signal.aborted, true)
  assert.equal(h.context.meetingContinuous, null)
  assert.match(h.snapshot().status, /开始已取消/)
})

test("cancelling before a browser source is chosen dismisses the chooser without opening devices", async () => {
  const h = harness("recover", undefined, { browser: true })
  const devices = fictionalDesktopDevices(h)
  h.$("meetingRec").onclick()
  await until(() => typeof h.$("meetingChooseSource").onclick === "function", "the source choice is offered")
  h.$("meetingCancel").onclick()
  await until(() => released(h), "cancel settles")
  await wait(20)
  assert.equal(h.$("meetingChooseSource").hidden, true, "the abandoned chooser is dismissed")
  assert.equal(h.$("meetingChooseSource").onclick, null)
  assert.equal(devices.counts().displayRequests, 0, "no device was opened for a cancelled session")
  assert.equal(devices.tracks.length, 0)
  assert.equal(h.apiCalls.filter(url => url === "/api/meeting/start").length, 0)
})

test("a settled video stop hides the retry control again and restores its legacy label", async () => {
  const h = harness("unconfirmed"), capture = await begin(h)
  await stop(h, "normal")
  assert.equal(h.snapshot().retryHidden, false)
  h.release()
  h.$("meetingRetry").onclick()
  await until(() => released(h), "the explicit retry settles")
  assert.equal(h.snapshot().retryHidden, true, "no retry control is left for a settled stop")
  assert.equal(h.$("meetingRetry").textContent, "重试保存 / 继续录制")
  assert.equal(h.ended.length, 1)
  assert.match(h.snapshot().hint, /已结束/)
})

test("closing a restored page keeps stored reference notes and file name, and an edit still saves", async () => {
  // The product's own meeting store and handlers, on fictional meetings only. The page
  // runs the production close entry; the reference file is read before and after it.
  const store = await import("../src/meeting/meeting-store")
  const { handleMeetingMessage } = await import("../src/meeting/meeting-handlers")
  const origin = { origin: "cmspark-tray://local", surface: "summoner" } as any
  const call = (type: string, body: any) => handleMeetingMessage({ type, v: 1, ...body }, origin,
    { sttService: { getMeetingCapture: () => null } } as any)
  for (const kind of ["terminal", "pending"] as const) {
    for (const materials of ["read", "unknown"] as const) {
      const meeting = store.createMeeting({ title: "entirely synthetic test meeting" })
      const seeded = await call("meeting.set_reference", {
        id: meeting.id, reference_notes: "fictional meeting decision 247", reference_name: "fictional-input.txt",
      })
      assert.equal(seeded.type, "meeting.updated")
      await call("meeting.end", { id: meeting.id })
      const referenceFile = path.join(MEETING_TEST_DATA_DIR, "meetings", meeting.id, "reference.json")
      const readReference = () => JSON.parse(fs.readFileSync(referenceFile, "utf8"))
      const before = readReference()
      assert.equal(before.notes, "fictional meeting decision 247")
      assert.equal(before.name, "fictional-input.txt")
      const label = kind + " restore with " + materials + " materials"
      const h = harness("recover", {
        meeting: meeting.id, capture: randomUUID(),
        ...(kind === "terminal" ? { stopped: "true", error: "视频保存失败：fictional" } : {}),
      }, {
        fresh: true,
        read: materials === "read" ? (id: string) => call("meeting.get", { id }) : undefined,
        reference: (body: any) => call("meeting.set_reference", body),
        end: (body: any) => call("meeting.end", body),
      })
      if (materials === "read") {
        // Bounded so the disk check below, not this read, decides an unedited close.
        await until(() => h.$("meetingReferenceNotes").value === before.notes, label + " reads the stored notes", 400).catch(() => {})
      } else {
        await wait(20)
      }
      assert.equal(await h.context.window.finishMiniMeeting(), true, label + " closes")
      assert.deepEqual(readReference(), before, label + ": an unedited close changes nothing on disk")
      if (materials === "read") {
        assert.equal(h.$("meetingReferenceNotes").value, before.notes, label + " shows the stored notes")
        assert.equal(h.context.meetingReferenceName, "fictional-input.txt")
      } else {
        assert.equal(h.$("meetingReferenceNotes").value, "", "a reply without reference fields is not an empty reference")
        assert.equal(h.apiCalls.filter(url => url === "/api/meeting/reference").length, 0, label + " writes nothing blindly")
        // Minutes generation saves the form first, so it needs the same protection:
        // an unread form must not become this meeting's empty stored reference.
        await h.context.requestMeetingMinutes()
        assert.match(h.$("meetingHint").textContent, /尚未读取该会议的参考材料/, label + " refuses to generate from an unread form")
        assert.equal(h.apiCalls.filter(url => url === "/api/meeting/reference").length, 0, label + ": minutes writes nothing blindly")
        assert.deepEqual(readReference(), before, label + ": minutes generation changes nothing on disk")
      }
      if (kind === "terminal" && materials === "read") {
        h.$("meetingReferenceNotes").value = before.notes + "\nedited after restore"
        h.$("meetingReferenceNotes").oninput()
        assert.equal(await h.context.window.finishMiniMeeting(), true)
        assert.equal(readReference().notes, before.notes + "\nedited after restore", "a normal edit still saves")
        assert.equal(readReference().name, "fictional-input.txt")
      }
    }
  }
})

/** The product's meeting store and handlers on fictional meetings only. */
async function realMeetingFixture() {
  const store = await import("../src/meeting/meeting-store")
  const { handleMeetingMessage } = await import("../src/meeting/meeting-handlers")
  const origin = { origin: "cmspark-tray://local", surface: "summoner" } as any
  const call = (type: string, body: any) => handleMeetingMessage({ type, v: 1, ...body }, origin,
    { sttService: { getMeetingCapture: () => null } } as any)
  /** A stored reference behind a reopened page whose capture already finished with a failure. */
  const restored = async (options: HarnessOptions = {}) => {
    const meeting = store.createMeeting({ title: "entirely synthetic test meeting" })
    assert.equal((await call("meeting.set_reference", {
      id: meeting.id, reference_notes: "fictional meeting decision 247", reference_name: "fictional-input.txt",
    })).type, "meeting.updated")
    await call("meeting.end", { id: meeting.id })
    const file = path.join(MEETING_TEST_DATA_DIR, "meetings", meeting.id, "reference.json")
    const writes: any[] = []
    const h = harness("recover", { meeting: meeting.id, capture: randomUUID(), stopped: "true", error: "视频保存失败：fictional" }, {
      fresh: true,
      read: (id: string) => call("meeting.get", { id }),
      reference: (body: any) => { writes.push(body); return call("meeting.set_reference", body) },
      end: (body: any) => call("meeting.end", body),
      ...options,
    })
    return { id: meeting.id, h, writes, appended: h.appended, disk: () => JSON.parse(fs.readFileSync(file, "utf8")) }
  }
  return { call, restored, store }
}

const plain = (body: any) => JSON.parse(JSON.stringify(body))
const stored = (notes: string, name: string) => ({ notes, name, materials: [] })
const NOTE_ONLY = (id: string) => [{ id, reference_partial: true, reference_notes: "fictional new annotation" }]

test("an unedited reopened page leaves a reference that another writer updated untouched", async () => {
  const { call, restored } = await realMeetingFixture()
  const { id, h, writes, disk } = await restored()
  await until(() => h.$("meetingReferenceNotes").value === "fictional meeting decision 247", "reopened page shows the stored notes")
  assert.equal(h.$("meetingReferenceName").textContent, "fictional-input.txt")
  // Another writer, for example the sidebar, replaces both fields after this page read them.
  await call("meeting.set_reference", { id, reference_notes: "fictional updated decision 248", reference_name: "fictional-updated.txt" })
  h.$("meetingReferenceSave").onclick()
  await until(() => !h.context.meetingWorkBusy, "explicit save settles")
  assert.deepEqual(writes, [], "saving an unedited form writes nothing")
  assert.equal(await h.context.window.finishMiniMeeting(), true)
  assert.deepEqual(writes, [], "closing an unedited form writes nothing")
  assert.deepEqual(disk(), stored("fictional updated decision 248", "fictional-updated.txt"))
  // An edit is written, alone: the other writer's file name is kept.
  h.$("meetingReferenceNotes").value = "fictional new annotation"; h.$("meetingReferenceNotes").oninput()
  assert.equal(await h.context.window.finishMiniMeeting(), true)
  assert.deepEqual(writes.map(plain), NOTE_ONLY(id))
  assert.deepEqual(disk(), stored("fictional new annotation", "fictional-updated.txt"))
})

test("an edited note is saved alone and keeps the stored file name however the reopen read ended", async () => {
  const { call, restored } = await realMeetingFixture()
  for (const read of ["finished", "pending", "failed"] as const) {
    for (const action of ["close", "minutes"] as const) {
      let release!: () => void
      const gate = new Promise<void>(resolve => { release = resolve })
      const { id, h, writes, disk } = await restored({ read: async (meeting: string) => {
        if (read === "failed") throw new Error("fictional read unavailable")
        if (read === "pending") await gate
        return call("meeting.get", { id: meeting })
      } })
      const label = read + " read, " + action
      await wait(20)
      assert.equal(h.$("meetingReferenceNotes").value, read === "finished" ? "fictional meeting decision 247" : "", label + ": the form shows what was read")
      h.$("meetingReferenceNotes").value = "fictional new annotation"; h.$("meetingReferenceNotes").oninput()
      if (read === "pending") { release(); await wait(20) }
      if (action === "minutes") {
        const request = h.context.requestMeetingMinutes()
        await until(() => !!h.$("meetingMinutesCancel").onclick, label + ": minutes ask before sending")
        h.$("meetingMinutesCancel").onclick()
        await request
        assert.match(h.$("meetingWorkflowStatus").textContent, /已取消发送会议材料/, label)
      } else assert.equal(await h.context.window.finishMiniMeeting(), true, label)
      assert.deepEqual(writes.map(plain), NOTE_ONLY(id), label)
      assert.deepEqual(disk(), stored("fictional new annotation", "fictional-input.txt"), label)
      assert.equal(h.apiCalls.filter(url => url === "/api/meeting/minutes").length, 0, label + ": no model is called")
    }
  }
})

test("a reply to a read that began before the save does not put older notes back into the form", async () => {
  const { call, restored } = await realMeetingFixture()
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const { id, h, writes, disk } = await restored({ read: async (meeting: string) => { await gate; return call("meeting.get", { id: meeting }) } })
  await wait(20)
  h.$("meetingReferenceNotes").value = "fictional new annotation"; h.$("meetingReferenceNotes").oninput()
  assert.equal(await h.context.window.finishMiniMeeting(), true, "closing saves the note while the read is still pending")
  assert.deepEqual(disk(), stored("fictional new annotation", "fictional-input.txt"))
  release(); await wait(30)
  assert.equal(h.$("meetingReferenceNotes").value, "fictional new annotation", "the older reply does not bring back the notes it was started for")
  assert.equal(h.$("meetingReferenceName").textContent, "fictional-input.txt", "the stored file name is still shown")
  assert.equal(await h.context.window.finishMiniMeeting(), true)
  assert.deepEqual(writes.map(plain), NOTE_ONLY(id), "nothing further is written")
  assert.deepEqual(disk(), stored("fictional new annotation", "fictional-input.txt"))
})

test("a later refresh keeps an unsaved note, takes the server's file name and shows another meeting's reference", () => {
  const h = harness("recover")
  const apply = (meeting: string, referenceNotes: string, referenceName: string) => vm.runInContext(
    `applyMeetingReference({id:${JSON.stringify(meeting)},reference_notes:${JSON.stringify(referenceNotes)},reference_name:${JSON.stringify(referenceName)}})`, h.context)
  const shown = () => [h.$("meetingReferenceNotes").value, h.$("meetingReferenceName").textContent]
  const edited = () => vm.runInContext("meetingReferenceEdited()", h.context)
  apply("mtg_fictional", "fictional stored notes", "fictional-stored.txt")
  assert.deepEqual(shown(), ["fictional stored notes", "fictional-stored.txt"]); assert.equal(edited(), false)
  h.$("meetingReferenceNotes").value = "fictional typed note"; h.$("meetingReferenceNotes").oninput()
  // Another writer replaces both fields; the next transcript refresh shows what the server has.
  apply("mtg_fictional", "fictional newer notes", "fictional-newer.txt")
  assert.deepEqual(shown(), ["fictional typed note", "fictional-newer.txt"], "an unsaved edit is kept and the file name follows the server")
  assert.equal(h.context.meetingMaterialDirty, true); assert.equal(edited(), true)
  // Back at the last saved text there is nothing left to write.
  h.$("meetingReferenceNotes").value = "fictional stored notes"; h.$("meetingReferenceNotes").oninput()
  assert.equal(edited(), false)
  // Selecting another meeting shows that meeting's reference, not this one's.
  apply("mtg_another", "another meeting notes", "another.txt")
  assert.deepEqual(shown(), ["another meeting notes", "another.txt"]); assert.equal(edited(), false)
})

test("an emptied form is not an edit of reference fields this page never read", async () => {
  const { restored } = await realMeetingFixture()
  const { h, writes, disk } = await restored({ read: async () => { throw new Error("fictional read unavailable") } })
  await wait(20)
  h.$("meetingReferenceNotes").value = "x"; h.$("meetingReferenceNotes").oninput()
  h.$("meetingReferenceNotes").value = ""; h.$("meetingReferenceNotes").oninput()
  assert.equal(vm.runInContext("meetingReferenceEdited()", h.context), false, "typing and deleting leaves an unknown stored note untouched")
  assert.equal(await h.context.window.finishMiniMeeting(), true)
  await h.context.requestMeetingMinutes()
  assert.match(h.$("meetingHint").textContent, /尚未读取该会议的参考材料/)
  assert.deepEqual(writes, [], "nothing is written over content this page never saw")
  assert.deepEqual(disk(), stored("fictional meeting decision 247", "fictional-input.txt"))
})

test("an imported reference file still saves its name and notes together", async () => {
  const writes: any[] = []
  const h = harness("recover", undefined, { reference: (body: any) => {
    writes.push(body); return { meeting: { id: body.id, reference_notes: body.reference_notes, reference_name: body.reference_name } }
  } })
  await h.$("meetingReferenceFile").onchange.call({
    files: [{ name: "fictional.txt", type: "text/plain", size: 16, arrayBuffer: async () => new ArrayBuffer(16) }], value: "",
  })
  assert.deepEqual(writes.map(plain), [{ id: "mtg_fictional", reference_partial: true, reference_notes: "imported fictional notes", reference_name: "fictional.txt" }])
})

test("a reopened page ends the meeting once after two timed-out stops and a confirmed original capture", async () => {
  const { call, store } = await realMeetingFixture()
  for (const confirm of ["explicit retry", "late receipt"] as const) {
    // The product's store on a fictional meeting that is still recording.
    const meeting = store.createMeeting({ title: "entirely synthetic reopened page" })
    store.startMeetingRecording(meeting.id)
    const capture = randomUUID(), ends: any[] = []
    const h = harness("unconfirmed", { meeting: meeting.id, capture }, {
      fresh: true, read: (id: string) => call("meeting.get", { id }),
      end: (body: any) => { ends.push(body); return call("meeting.end", body) },
    })
    h.$("meetingRetry").onclick()
    await until(() => stopSettled(h), "two timed-out stops on the reopened page")
    assert.equal(h.stops(capture), 2); assert.equal(h.snapshot().session, capture)
    assert.match(h.snapshot().hint, /视频停止超时/)
    assert.doesNotMatch(h.snapshot().hint, /原录制尚未确认停止/, "the notice shown before any stop was attempted is not an earlier failure")
    assert.equal(h.context.meetingContinuous.failureBeforeVideoStop, undefined)
    assert.equal(store.loadMeeting(meeting.id)!.status, "recording")
    h.release()
    if (confirm === "explicit retry") h.$("meetingRetry").onclick()
    else { late(h, capture, ""); late(h, capture, "") }
    await until(() => released(h), "the confirmed original capture ends the reopened meeting")
    assert.equal(h.stops(capture), 3, "every stop addresses the original capture")
    assert.deepEqual(ends.map(plain).map(body => body.id), [meeting.id], "ended once: neither never nor twice")
    assert.equal(store.loadMeeting(meeting.id)!.status, "ready", confirm)
    const done = h.snapshot()
    assert.equal(done.hint, "已结束 · 可生成纪要"); assert.equal(done.status, "录制已结束，转写已保存"); assert.equal(done.error, null)
    assert.equal(done.retryHidden, true); assert.equal(done.pressed, "false"); assert.equal(done.session, null)
    assert.equal(h.file, "published"); assert.equal(h.owner, null)
  }
})

test("a meeting ended by a close that deferred its video stop is not ended a second time", async () => {
  for (const page of ["same", "reopened"] as const) {
    const ends: string[] = []
    const end = (body: any) => { ends.push(body.id); return { meeting: { id: body.id } } }
    const first = harness("always", undefined, { end })
    const capture = await begin(first)
    await stop(first, "normal")
    assert.equal(await first.context.window.finishMiniMeeting(), true)
    assert.deepEqual(ends, ["mtg_fictional"], page + ": closing ends the meeting once")
    if (page === "same") {
      first.release(); first.$("meetingRec").onclick()
      await until(() => released(first), "the deferred capture stops on the same page")
    } else {
      // The next page restores the same capture; its first read finds the meeting no longer
      // recording, whether it is only ended or already has its minutes. A second end would
      // reset a finished meeting, so the read's answer is taken for both.
      for (const status of ["ready", "done"]) {
        const next = harness("unconfirmed", { meeting: "mtg_fictional", capture }, {
          fresh: true, end, read: () => ({ meeting: { id: "mtg_fictional", status } }),
        })
        await wait(20)
        next.$("meetingRetry").onclick()
        await until(() => stopSettled(next), "two timed-out stops on the reopened page")
        next.release(); next.$("meetingRetry").onclick()
        await until(() => released(next), "the deferred capture stops on the reopened page")
        assert.equal(next.stops(capture), 3)
        assert.match(next.snapshot().hint, /已结束/)
        assert.deepEqual(ends, ["mtg_fictional"], page + " (" + status + "): the confirmed stop does not end the meeting again")
      }
    }
    assert.deepEqual(ends, ["mtg_fictional"], page + ": the confirmed stop does not end the meeting again")
  }
})

/** The page's own unload handler on a harness page, with the beacon it sends captured.
 *  `deliver` receives each beacon body the way its server route would. */
function unloading(h: ReturnType<typeof harness>, deliver?: (body: any) => unknown) {
  const beacons: { url: string; body: any }[] = [], handlers: Record<string, () => void> = {}, sent: unknown[] = []
  let leases = 0
  class FictionalBlob { parts: any[]; constructor(parts: any[]) { this.parts = parts } }
  Object.assign(h.context, { sttLive: false, Blob: FictionalBlob, url: (path: string) => path, releaseLease() { leases++ } })
  h.context.summonerVoice = { cancel() {} }
  h.context.navigator.sendBeacon = (url: string, body: FictionalBlob) => {
    const value = JSON.parse(body.parts[0])
    beacons.push({ url, body: value })
    if (deliver) sent.push(deliver(value))
    return true
  }
  h.context.window.addEventListener = (type: string, handler: () => void) => { handlers[type] = handler }
  vm.runInContext(pageHideHandler, h.context)
  return { beacons, hide() { handlers.pagehide() }, settled: () => Promise.all(sent), leases: () => leases }
}

test("a transcript refresh that began before a save does not put older notes back into the form", async () => {
  let release!: () => void, armed = false
  const gate = new Promise<void>(resolve => { release = resolve })
  let served = "fictional meeting decision 247"
  const reads: string[] = []
  const meeting = (id: string, notes: string) => ({ meeting: { id, capture_epoch: 1, reference_notes: notes, reference_name: "fictional-input.txt" } })
  const h = harness("recover", undefined, {
    read: async (id: string) => {
      const notes = served; reads.push(notes)
      if (armed) await gate
      return meeting(id, notes)
    },
    reference: (body: any) => { served = body.reference_notes; return meeting(body.id, body.reference_notes) },
  })
  // Each refresh commits one more segment, as the capture's own status events do.
  let tick = 0
  const refresh = () => vm.runInContext(`continuousMeetingStatus(meetingContinuous,{committed_end:${++tick}})`, h.context)
  await begin(h)
  refresh()
  await until(() => h.$("meetingReferenceNotes").value === "fictional meeting decision 247", "a refresh shows the stored notes")
  h.$("meetingReferenceNotes").value = "fictional new annotation"; h.$("meetingReferenceNotes").oninput()
  // A refresh during recording keeps what the user typed and has not saved yet.
  const before = reads.length
  refresh()
  await until(() => reads.length > before, "the refresh is read")
  await wait(20)
  assert.equal(h.$("meetingReferenceNotes").value, "fictional new annotation", "an unsaved edit is kept")
  assert.equal(h.context.meetingContinuous?.lost, false, "the fictional capture is still recording")
  // The next refresh is answered from before the save; the user saves while it is in flight.
  armed = true; refresh()
  await until(() => reads.length > before + 1, "the held refresh is read")
  h.$("meetingReferenceSave").onclick()
  await until(() => !h.context.meetingWorkBusy, "the explicit save settles")
  assert.match(h.$("meetingWorkflowStatus").textContent, /参考笔记已保存/)
  release(); await wait(40)
  assert.equal(h.$("meetingReferenceNotes").value, "fictional new annotation", "the older refresh does not bring back the notes it was started for")
  assert.equal(h.$("meetingReferenceName").textContent, "fictional-input.txt")
  assert.equal(vm.runInContext("meetingReferenceEdited()", h.context), false, "nothing is left to write")
})

test("a save whose receipt does not confirm the field it saved keeps that edit unsaved", async () => {
  const h = harness("recover", undefined, { reference: async (body: any) => ({
    meeting: { id: body.id, reference_notes: "fictional other value", reference_name: "fictional-other.txt" },
  }) })
  vm.runInContext('applyMeetingReference({id:"mtg_fictional",reference_notes:"fictional stored notes",reference_name:"fictional-stored.txt"})', h.context)
  h.$("meetingReferenceNotes").value = "fictional new annotation"; h.$("meetingReferenceNotes").oninput()
  h.$("meetingReferenceSave").onclick()
  await until(() => !h.context.meetingWorkBusy, "the save settles")
  assert.match(h.$("meetingWorkflowStatus").textContent, /参考笔记保存回执不匹配/)
  assert.equal(h.$("meetingReferenceNotes").value, "fictional new annotation", "the typed text is kept")
  assert.equal(vm.runInContext("meetingReferenceDirty('notes')", h.context), true, "the edit still counts as unsaved")
  assert.equal(h.$("meetingReferenceName").textContent, "fictional-stored.txt", "a receipt that disagrees changes nothing else")
})

test("an edit made while its save is in flight stays unsaved and is written by the next save", async () => {
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const writes: any[] = []
  const h = harness("recover", undefined, { reference: async (body: any) => {
    writes.push(body)
    if (writes.length === 1) await gate
    return { meeting: { id: body.id, reference_notes: body.reference_notes, reference_name: "fictional-input.txt" } }
  } })
  h.$("meetingReferenceNotes").value = "fictional first draft"; h.$("meetingReferenceNotes").oninput()
  h.$("meetingReferenceSave").onclick()
  await until(() => writes.length === 1, "the first save is in flight")
  h.$("meetingReferenceNotes").value = "fictional second draft"; h.$("meetingReferenceNotes").oninput()
  release()
  await until(() => !h.context.meetingWorkBusy, "the first save settles")
  assert.equal(h.$("meetingReferenceNotes").value, "fictional second draft", "the later edit is kept")
  assert.equal(vm.runInContext("meetingReferenceDirty('notes')", h.context), true, "the later edit still counts as unsaved")
  h.$("meetingReferenceSave").onclick()
  await until(() => !h.context.meetingWorkBusy, "the second save settles")
  assert.deepEqual(writes.map(plain).map(body => body.reference_notes), ["fictional first draft", "fictional second draft"])
  assert.equal(vm.runInContext("meetingReferenceEdited()", h.context), false)
})

test("a reply that carries one reference field fills that field and leaves the other unknown", async () => {
  const { restored } = await realMeetingFixture()
  const { h, writes, disk } = await restored({
    read: async (meeting: string) => ({ meeting: { id: meeting, reference_name: "fictional-only-name.txt" } }),
  })
  await wait(20)
  assert.equal(h.$("meetingReferenceName").textContent, "fictional-only-name.txt")
  assert.equal(h.$("meetingReferenceNotes").value, "")
  assert.equal(await h.context.window.finishMiniMeeting(), true)
  assert.deepEqual(writes, [], "nothing is written over notes this page never read")
  assert.deepEqual(disk(), stored("fictional meeting decision 247", "fictional-input.txt"))
})

const NEWER = stored("fictional updated decision 248", "fictional-updated.txt")
const NEWER_FIELDS = { reference_notes: NEWER.notes, reference_name: NEWER.name }
const shown = (h: ReturnType<typeof harness>) => [h.$("meetingReferenceNotes").value, h.$("meetingReferenceName").textContent]
const type = (h: ReturnType<typeof harness>, text: string) => { h.$("meetingReferenceNotes").value = text; h.$("meetingReferenceNotes").oninput() }
/** What a history-list item runs: the page's own open of a saved meeting. */
const openFromHistory = (h: ReturnType<typeof harness>, id: string) => vm.runInContext(`openPastMeeting(${JSON.stringify(id)})`, h.context)

/** A reopened page whose first read is answered at once and delivered only after `release()`.
 *  `before` runs ahead of the server's first snapshot, `after` between that snapshot and
 *  the delivery, like another writer that stored something in the meantime. */
async function overlappingReads(before?: (id: string) => Promise<unknown>, after?: (id: string) => Promise<unknown>) {
  const { call, store, restored } = await realMeetingFixture()
  let release!: () => void, answer!: () => void, first = true
  const gate = new Promise<void>(resolve => { release = resolve })
  const held = new Promise<void>(resolve => { answer = resolve })
  const page = await restored({ read: async (id: string) => {
    if (!first) return call("meeting.get", { id })
    first = false
    if (before) await before(id)
    const reply = await call("meeting.get", { id })
    await call("meeting.set_reference", { id, ...NEWER_FIELDS })
    if (after) await after(id)
    answer()
    await gate
    return reply
  } })
  await held
  return { ...page, call, store, release }
}

test("a late restore reply does not undo a newer history read of the same meeting; the visible note is what gets saved", async () => {
  // The sequence of the independent review: the restore read takes its snapshot (247) and is
  // not delivered; another entry stores 248 and a new file name; the same meeting is opened
  // from the history list, whose later read is delivered first; then the first reply arrives.
  const { store } = await realMeetingFixture()
  const { id, h, writes, disk, release } = await overlappingReads(
    async id => { store.appendTranscript(id, { text: "fictional line one", source: "stt", segment_id: "fictional-segment-1" }) },
    async id => { store.appendTranscript(id, { text: "fictional line two", source: "stt", segment_id: "fictional-segment-2" }) },
  )
  openFromHistory(h, id)
  await until(() => !h.context.meetingWorkBusy, "the history read settles")
  assert.deepEqual(shown(h), ["fictional updated decision 248", "fictional-updated.txt"], "the later read is shown")
  release(); await wait(30)
  assert.deepEqual(shown(h), ["fictional updated decision 248", "fictional-updated.txt"], "the older reply does not replace the newer read")
  assert.equal(h.$("meetingOriginalText").textContent, "fictional line one\nfictional line two", "nor the rest of that read's view")
  assert.deepEqual(writes, [], "nothing is written by either read")
  // The user appends to the visible note and saves it.
  h.$("meetingReferenceNotes").value += " plus fictional annotation"; h.$("meetingReferenceNotes").oninput()
  h.$("meetingReferenceSave").onclick()
  await until(() => !h.context.meetingWorkBusy, "the explicit save settles")
  assert.deepEqual(writes.map(plain), [{ id, reference_partial: true, reference_notes: "fictional updated decision 248 plus fictional annotation" }],
    "one write: the edited note alone, never the whole form")
  assert.deepEqual(disk(), stored("fictional updated decision 248 plus fictional annotation", "fictional-updated.txt"), "the newer note and file name are what the append lands on")
})

test("a restore reply that arrives before a later history read is shown first and replaced by that read", async () => {
  // The other normal order: no reply is late.
  const { call, restored } = await realMeetingFixture()
  const { id, h, writes, disk } = await restored()
  await until(() => shown(h)[0] === "fictional meeting decision 247", "the restore read is shown")
  await call("meeting.set_reference", { id, ...NEWER_FIELDS })
  openFromHistory(h, id)
  await until(() => !h.context.meetingWorkBusy, "the history read settles")
  assert.deepEqual(shown(h), ["fictional updated decision 248", "fictional-updated.txt"], "the later read replaces the earlier one")
  h.$("meetingReferenceNotes").value += " plus fictional annotation"; h.$("meetingReferenceNotes").oninput()
  h.$("meetingReferenceSave").onclick()
  await until(() => !h.context.meetingWorkBusy, "the explicit save settles")
  assert.deepEqual(writes.map(plain), [{ id, reference_partial: true, reference_notes: "fictional updated decision 248 plus fictional annotation" }])
  assert.deepEqual(disk(), stored("fictional updated decision 248 plus fictional annotation", "fictional-updated.txt"))
})

test("a late restore reply leaves an unedited form on the newer values, and nothing is written", async () => {
  const { id, h, writes, disk, release } = await overlappingReads()
  openFromHistory(h, id)
  await until(() => !h.context.meetingWorkBusy, "the history read settles")
  release(); await wait(30)
  assert.deepEqual(shown(h), ["fictional updated decision 248", "fictional-updated.txt"], "the form still shows the newer values")
  h.$("meetingReferenceSave").onclick()
  await until(() => !h.context.meetingWorkBusy, "the explicit save settles")
  assert.equal(await h.context.window.finishMiniMeeting(), true)
  assert.deepEqual(writes, [], "an unedited form writes nothing: not on save, not on close")
  assert.deepEqual(disk(), NEWER, "another writer's values stay stored")
  assert.deepEqual(shown(h), ["fictional updated decision 248", "fictional-updated.txt"])
})

test("a late restore reply keeps an unsaved note and the newer file name; the next save writes the note alone", async () => {
  const { id, h, writes, disk, release } = await overlappingReads()
  openFromHistory(h, id)
  await until(() => !h.context.meetingWorkBusy, "the history read settles")
  // The user types while the older reply is still on its way.
  type(h, "fictional typed note")
  release(); await wait(30)
  assert.deepEqual(shown(h), ["fictional typed note", "fictional-updated.txt"], "the older reply changes neither the edit nor the newer file name")
  h.$("meetingReferenceSave").onclick()
  await until(() => !h.context.meetingWorkBusy, "the explicit save settles")
  assert.deepEqual(writes.map(plain), [{ id, reference_partial: true, reference_notes: "fictional typed note" }])
  assert.deepEqual(disk(), stored("fictional typed note", "fictional-updated.txt"))
})

test("a late restore reply does not undo the meeting read made before generating minutes", async () => {
  // The form is still unknown and unedited, so generating minutes reads the meeting as it is now.
  const { id, h, writes, disk, release } = await overlappingReads()
  const request = h.context.requestMeetingMinutes()
  await until(() => !!h.$("meetingMinutesCancel").onclick, "minutes ask before anything is sent")
  h.$("meetingMinutesCancel").onclick()
  await request
  assert.deepEqual(shown(h), ["fictional updated decision 248", "fictional-updated.txt"], "the newer read is shown")
  release(); await wait(30)
  assert.deepEqual(shown(h), ["fictional updated decision 248", "fictional-updated.txt"], "the older reply does not replace it")
  assert.deepEqual(writes, [])
  assert.deepEqual(disk(), NEWER)
  assert.equal(h.apiCalls.filter(url => url === "/api/meeting/minutes").length, 0, "no model is called")
})

test("a late restore reply does not undo the transcript refresh of a recording started meanwhile", async () => {
  // The same late reply meets the other read a page makes of its meeting. A recording that
  // starts while the restore read is still on its way refreshes the transcript, and that
  // refresh is delivered first.
  let notes = "fictional meeting decision 247", name = "fictional-input.txt", first = true
  let release!: () => void, taken!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const snapshot = new Promise<void>(resolve => { taken = resolve })
  const writes: any[] = []
  // A page reopened after its capture stopped: nothing is held and the meeting is selected.
  const h = harness("recover", { meeting: "mtg_fictional", capture: "" }, {
    fresh: true,
    read: async (id: string) => {
      const reply = { meeting: { id, capture_epoch: 1, reference_notes: notes, reference_name: name } }
      if (!first) return reply
      first = false
      // Another entry stores newer materials before this reply is delivered.
      notes = NEWER.notes; name = NEWER.name
      taken()
      await gate
      return reply
    },
    reference: (body: any) => {
      writes.push(body); notes = body.reference_notes
      return { meeting: { id: body.id, reference_notes: notes, reference_name: name } }
    },
  })
  await snapshot
  await begin(h)
  // The capture's own status event asks for the transcript to be refreshed. That refresh is
  // allowed to settle before the old reply comes: a refresh reply landing after it would hide
  // what the old reply did, on a page that applies both.
  vm.runInContext("continuousMeetingStatus(meetingContinuous,{committed_end:1})", h.context)
  await until(() => shown(h)[0] === NEWER.notes && !h.context.meetingContinuous.syncing, "the refresh is delivered and settled")
  release(); await wait(30)
  assert.deepEqual(shown(h), [NEWER.notes, NEWER.name], "the older reply does not replace the newer read")
  assert.equal(h.context.meetingContinuous?.lost, false, "the fictional recording is unaffected")
  assert.equal(h.context.meetingContinuous.syncing, null, "no later refresh has corrected the form")
  h.$("meetingReferenceNotes").value += " plus fictional annotation"; h.$("meetingReferenceNotes").oninput()
  h.$("meetingReferenceSave").onclick()
  await until(() => !h.context.meetingWorkBusy, "the explicit save settles")
  assert.deepEqual(writes.map(plain), [{ id: "mtg_fictional", reference_partial: true, reference_notes: "fictional updated decision 248 plus fictional annotation" }],
    "one write: the note as shown, with what was appended to it")
  assert.deepEqual([notes, name], ["fictional updated decision 248 plus fictional annotation", NEWER.name])
})

/** A reopened page whose reference writes record their bodies; `reply` may hold or fail a receipt. */
async function closingPage(reply?: (body: any, call: (type: string, body: any) => Promise<any>, writes: any[]) => Promise<any>) {
  const { call, restored } = await realMeetingFixture()
  const writes: any[] = []
  const page = await restored({ reference: async (body: any) => {
    writes.push(body)
    return reply ? reply(body, call, writes) : call("meeting.set_reference", body)
  } })
  await until(() => page.h.$("meetingReferenceNotes").value === "fictional meeting decision 247", "the stored notes are shown")
  return { ...page, call, writes }
}

test("a draft typed while the closing save is in flight is stored before the page unloads", async () => {
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  // Only the receipt of the first save is late; the store itself answers at once.
  const { id, call, h, writes, disk } = await closingPage(async (body, call, writes) => {
    const reply = await call("meeting.set_reference", body)
    if (writes.length === 1) await gate
    return reply
  })
  type(h, "fictional first draft")
  const closing = h.context.window.finishMiniMeeting()
  await until(() => writes.length === 1, "the first draft is being saved")
  assert.equal(h.$("meetingReferenceNotes").disabled, false, "the close does not lock the note while it waits")
  type(h, "fictional second draft")
  release()
  assert.equal(await answered(closing, "the closing save answers"), true)
  assert.deepEqual(writes.map(plain).map(body => body.reference_notes), ["fictional first draft", "fictional second draft"],
    "the next round stores the draft typed during the first save, the note alone")
  assert.deepEqual(disk(), stored("fictional second draft", "fictional-input.txt"), "the page unloads with nothing typed left unstored")
  assert.equal(h.$("meetingReferenceNotes").disabled, true, "a page about to unload takes no further input")
  vm.runInContext("meetingControls(false)", h.context)
  assert.equal(h.$("meetingReferenceNotes").disabled, true, "and no later repaint reopens it")
  // The unload that follows the close stores nothing further.
  const page = unloading(h, (body: any) => call("meeting.end", body))
  page.hide(); page.hide()
  await page.settled()
  assert.deepEqual(page.beacons, [])
  assert.equal(writes.length, 2)
  assert.deepEqual(disk(), stored("fictional second draft", "fictional-input.txt"))
})

test("a note still being edited after the last closing save keeps the window open, and a later close stores it", async () => {
  const receipts: (() => void)[] = []
  // Receipts are held only while the first close is under way.
  let held = true
  const { h, writes, disk } = await closingPage(async (body, call) => {
    const reply = await call("meeting.set_reference", body)
    if (held) await new Promise<void>(resolve => { receipts.push(resolve) })
    return reply
  })
  const rounds: number = h.context.MEETING_CLOSE_SAVE_ROUNDS ?? 5
  type(h, "fictional draft 1")
  let settled = false
  const closing = h.context.window.finishMiniMeeting().then((value: boolean) => { settled = true; return value })
  const drafts = (count: number) => Array.from({ length: count }, (_, index) => "fictional draft " + (index + 1))
  for (let round = 1; round < rounds; round++) {
    // Save `round` has reached the store and is waiting for its receipt.
    await until(() => (writes.length >= round && receipts.length >= round) || settled, "save " + round + " is in flight")
    if (settled) break
    // The user goes on typing while each receipt is pending.
    type(h, "fictional draft " + (round + 1))
    receipts[round - 1]()
  }
  if (!settled) {
    await until(() => (writes.length >= rounds && receipts.length >= rounds) || settled, "the last save is in flight")
    type(h, "fictional draft " + (rounds + 1))
    for (const receipt of receipts) receipt()
  }
  assert.equal(await answered(closing, "the bounded closing saves answer"), false, "the close gives up instead of unloading an edited note")
  assert.match(h.$("meetingWorkflowStatus").textContent, /参考笔记仍在修改，已取消关闭/, "the reason stays visible")
  assert.equal(h.$("meetingReferenceNotes").disabled, false, "the window stays usable")
  assert.equal(h.$("meetingReferenceNotes").value, "fictional draft " + (rounds + 1), "the unstored draft is still in the form")
  assert.deepEqual(writes.map(plain).map(body => body.reference_notes), drafts(rounds))
  assert.deepEqual(disk(), stored("fictional draft " + rounds, "fictional-input.txt"))
  // Closing again, with no further typing, stores that draft and only then lets the page unload.
  held = false
  assert.equal(await h.context.window.finishMiniMeeting(), true)
  assert.deepEqual(writes.map(plain).map(body => body.reference_notes), [...drafts(rounds), "fictional draft " + (rounds + 1)])
  assert.deepEqual(disk(), stored("fictional draft " + (rounds + 1), "fictional-input.txt"))
  assert.equal(h.$("meetingReferenceNotes").disabled, true)
})

test("a closing save that fails keeps the window open with the reason visible and the later draft in the form", async () => {
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const { id, h, writes, disk } = await closingPage(async (body, call, writes) => {
    if (writes.length === 2) throw new Error("fictional reference storage unavailable")
    const reply = await call("meeting.set_reference", body)
    await gate
    return reply
  })
  type(h, "fictional first draft")
  const closing = h.context.window.finishMiniMeeting()
  await until(() => writes.length === 1, "the first draft is being saved")
  type(h, "fictional second draft")
  release()
  assert.equal(await answered(closing, "the failing closing save answers"), false, "a draft that could not be stored does not leave with the page")
  assert.match(h.$("meetingWorkflowStatus").textContent, /fictional reference storage unavailable/)
  assert.equal(h.$("meetingReferenceNotes").disabled, false)
  assert.equal(h.$("meetingReferenceNotes").value, "fictional second draft", "the draft is still in the form")
  const DRAFT = (order: string) => ({ id, reference_partial: true, reference_notes: "fictional " + order + " draft" })
  assert.deepEqual(writes.map(plain), [DRAFT("first"), DRAFT("second")])
  assert.deepEqual(disk(), stored("fictional first draft", "fictional-input.txt"))
  // The retry has its chance: nothing more is typed and the close succeeds.
  assert.equal(await h.context.window.finishMiniMeeting(), true)
  assert.deepEqual(disk(), stored("fictional second draft", "fictional-input.txt"))
  assert.deepEqual(writes.map(plain), [DRAFT("first"), DRAFT("second"), DRAFT("second")])
})

// A reference file and a close. The independent review's fictional inputs: a stored
// `fictional meeting decision 247` / `fictional-input.txt`, a typed first draft, and the
// selected UTF-8 file `fictional-selected.txt` holding `fictional imported decision 249`.
const IMPORTED = "fictional imported decision 249"
/** The selected file as the page's file input hands it over; the product's own parser reads it. */
function selectedFile() {
  const bytes = Buffer.from(IMPORTED, "utf8")
  return { name: "fictional-selected.txt", type: "text/plain", size: bytes.length,
    arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer }
}
const IMPORTED_WRITE = (id: string) => ({ id, reference_partial: true, reference_notes: IMPORTED, reference_name: "fictional-selected.txt" })
/** The page's own entry, as a chooser answers it: the button opens the file input and the
 *  input's change carries the file. `importing` settles once the page has settled after it. */
function selectReference(h: ReturnType<typeof harness>, file = selectedFile()) {
  let opened = 0
  h.$("meetingReferenceFile").click = () => { opened++ }
  h.$("meetingReferenceImport").onclick()
  return { opened, importing: h.$("meetingReferenceFile").onchange.call({ files: [file], value: "" }) }
}
/** The store's write of the reference cannot reach the disk: its file is replaced by a
 *  directory of the same name, so the store's own atomic write fails where it renames.
 *  `restore` puts back what was stored, unchanged. */
function unwritableReference(id: string) {
  const file = path.join(MEETING_TEST_DATA_DIR, "meetings", id, "reference.json")
  const storedBytes = fs.readFileSync(file)
  fs.rmSync(file); fs.mkdirSync(file)
  return () => { fs.rmSync(file, { recursive: true }); fs.writeFileSync(file, storedBytes, { mode: 0o600 }) }
}
/** A reopened page on the product's real store and real parser. `writes` is every reference
 *  write the page sends, `results` what the store answered each and `parses` what its parser
 *  answered each file; the hooks stand between a request and the store the way the review's
 *  HTTP server held its receipts. */
async function importPage(route: {
  write?: (body: any, call: (type: string, body: any) => Promise<any>, writes: any[]) => Promise<any>
  parse?: (body: any, call: (type: string, body: any) => Promise<any>) => Promise<any>
  settings?: () => Promise<boolean>
  sttEnd?: (body: any) => any
} = {}) {
  const { call, restored } = await realMeetingFixture()
  const writes: any[] = [], results: any[] = [], parses: any[] = []
  const page = await restored({
    reference: async (body: any) => {
      writes.push(body)
      const reply = await (route.write ? route.write(body, call, writes) : call("meeting.set_reference", body))
      results.push(reply.code === undefined ? { type: reply.type } : { type: reply.type, code: reply.code })
      return reply
    },
    importReference: async (body: any) => {
      const reply = await (route.parse ? route.parse(body, call) : call("meeting.import_reference", body))
      parses.push({ file: body.file.name, ...(reply.code === undefined ? { type: reply.type } : { type: reply.type, code: reply.code }) })
      return reply
    },
    settings: route.settings, sttEnd: route.sttEnd,
  })
  await until(() => page.h.$("meetingReferenceNotes").value === "fictional meeting decision 247", "the stored notes are shown")
  return { ...page, call, writes, results, parses }
}
/** The same stored meeting opened by a later page, as after the window was reopened. */
async function reopenedPage(call: (type: string, body: any) => Promise<any>, id: string, notes: string) {
  const h = harness("recover", { meeting: id, capture: randomUUID(), stopped: "true", error: "视频保存失败：fictional" }, {
    fresh: true, read: (meeting: string) => call("meeting.get", { id: meeting }),
  })
  await until(() => h.$("meetingReferenceNotes").value === notes, "a later page shows the stored notes")
  return h
}

test("a reference file selected while a close waits for its save is parsed and stored before the page unloads", async () => {
  // The independent review's order: the first draft is on the store's disk and its receipt is
  // still on its way when the user selects a file. The parser has read the file, but its reply
  // would come later than that receipt.
  let receipt!: () => void, deliver!: () => void, parsed!: () => void
  const receiptHeld = new Promise<void>(resolve => { receipt = resolve })
  const parseHeld = new Promise<void>(resolve => { deliver = resolve })
  const parsing = new Promise<void>(resolve => { parsed = resolve })
  let reads = 0
  const { id, call, h, writes, results, disk } = await importPage({
    write: async (body, call, writes) => {
      const reply = await call("meeting.set_reference", body)
      if (writes.length === 1) await receiptHeld
      return reply
    },
    parse: async (body, call) => { reads++; const reply = await call("meeting.import_reference", body); parsed(); await parseHeld; return reply },
  })
  const file = selectedFile()
  type(h, "fictional draft 1")
  let settled = false
  const closing = h.context.window.finishMiniMeeting().then((value: boolean) => { settled = true; return value })
  await until(() => writes.length === 1, "the first draft is on the store's disk, its receipt held")
  assert.equal(h.$("meetingReferenceImport").disabled, false, "the page takes a file while the close waits")
  const { opened, importing } = selectReference(h, file)
  assert.equal(opened, 1, "the import button opens the file input")
  await parsing
  assert.equal(reads, 1, "the parser read the selected file")
  receipt()
  await until(() => vm.runInContext("meetingReferenceDirty('notes')", h.context) === false || settled, "the first draft's receipt reaches the page")
  await wait(40)
  const answeredWhileParsing = settled
  // A page that was already granted its close has unloaded: a reply sent to it now arrives nowhere.
  if (!settled) deliver()
  const closed = await answered(closing, "the close answers")
  assert.equal(Buffer.from(await file.arrayBuffer()).toString("utf8"), IMPORTED, "the selected file is still the user's own file, whichever way the close went")
  assert.deepEqual(writes.map(plain), [
    { id, reference_partial: true, reference_notes: "fictional draft 1" }, IMPORTED_WRITE(id),
  ], answeredWhileParsing
    ? "the close was granted while the file was still being parsed, so its text and name were never written to the meeting (writes " + writes.length + ", stored " + JSON.stringify(disk()) + ")"
    : "the page that accepted the file stored it")
  assert.equal(closed, true, "the close is granted")
  assert.equal(answeredWhileParsing, false, "only after the file was parsed and its reply stored")
  assert.deepEqual(results, [{ type: "meeting.updated" }, { type: "meeting.updated" }], "both writes are the store's own confirmations")
  assert.equal(h.$("meetingReferenceName").textContent, "fictional-selected.txt")
  assert.equal(h.$("meetingReferenceImport").disabled, true, "a page about to unload takes no further file")
  // The unload that follows the granted close stores nothing more.
  const page = unloading(h, (body: any) => call("meeting.end", body))
  page.hide(); page.hide()
  await page.settled()
  assert.deepEqual(page.beacons, [])
  assert.equal(writes.length, 2)
  assert.deepEqual(disk(), stored(IMPORTED, "fictional-selected.txt"), "the meeting's own material holds the file's text and name")
  assert.equal(h.context.meetingReferenceImport, null, "the import had finished before the page froze")
  await importing
  // What a reopened window shows is the stored reference, not what the closed page last displayed.
  const again = await reopenedPage(call, id, IMPORTED)
  assert.deepEqual(shown(again), [IMPORTED, "fictional-selected.txt"], "a later page shows the imported text and its file name")
})

test("a reference file parsed at once while a close waits is stored, and the page keeps showing its name", async () => {
  // The control for the late order: the parse answers before the first draft's receipt does.
  let receipt!: () => void
  const held = new Promise<void>(resolve => { receipt = resolve })
  const { id, h, writes, results, disk } = await importPage({
    write: async (body, call, writes) => {
      const reply = await call("meeting.set_reference", body)
      if (writes.length === 1) await held
      return reply
    },
  })
  type(h, "fictional draft 1")
  let settled = false
  const closing = h.context.window.finishMiniMeeting().then((value: boolean) => { settled = true; return value })
  await until(() => writes.length === 1, "the first draft is on the store's disk, its receipt held")
  const { importing } = selectReference(h)
  await until(() => h.$("meetingReferenceNotes").value === IMPORTED, "the imported text is in the form")
  assert.equal(settled, false, "the close is still waiting for its own save")
  const writtenBeforeTheReceipt = writes.length
  receipt()
  assert.equal(await answered(closing, "the close answers"), true)
  await importing
  assert.deepEqual(writes.map(plain), [{ id, reference_partial: true, reference_notes: "fictional draft 1" }, IMPORTED_WRITE(id)])
  assert.deepEqual(results, [{ type: "meeting.updated" }, { type: "meeting.updated" }])
  assert.deepEqual(disk(), stored(IMPORTED, "fictional-selected.txt"))
  // The first draft's late receipt carries the file name that was stored before the import.
  assert.equal(h.$("meetingReferenceName").textContent, "fictional-selected.txt", "a late receipt does not put the old file name back into the page")
  assert.equal(writtenBeforeTheReceipt, 1, "one reference write is in flight at a time: the file's own write follows the closing save")
  assert.equal(h.$("meetingReferenceNotes").value, IMPORTED)
  assert.equal(h.$("meetingReferenceNotes").disabled, true)
  assert.equal(h.$("meetingReferenceImport").disabled, true)
})

test("a close asked while an accepted reference file is still being parsed waits for it, then unloads with the file stored", async () => {
  // The other order: the file is selected first and the close is asked while the parser's
  // reply is still on its way.
  let deliver!: () => void, parsed!: () => void
  const parseHeld = new Promise<void>(resolve => { deliver = resolve })
  const parsing = new Promise<void>(resolve => { parsed = resolve })
  const { id, h, writes, disk } = await importPage({
    parse: async (body, call) => { const reply = await call("meeting.import_reference", body); parsed(); await parseHeld; return reply },
  })
  type(h, "fictional draft 1")
  const { opened, importing } = selectReference(h)
  assert.equal(opened, 1)
  await parsing
  assert.equal(h.$("meetingReferenceNotes").value, "fictional draft 1", "the parser has read the file; the page has not received it yet")
  let settled = false, reason = ""
  const closing = h.context.window.finishMiniMeeting().then((value: boolean) => { settled = true; reason = h.$("meetingWorkflowStatus").textContent; return value })
  await wait(40)
  const answeredWhileParsing = settled
  deliver()
  const closed = await answered(closing, "the close answers")
  assert.equal(closed, true, answeredWhileParsing
    ? "the close was refused while the accepted file was still being parsed (" + reason + ")"
    : "the close is granted after the accepted file is stored")
  assert.equal(answeredWhileParsing, false, "the close does not answer while the accepted file is unfinished")
  await importing
  // An import replaces the note, as every import does: the file is the one write.
  assert.deepEqual(writes.map(plain), [IMPORTED_WRITE(id)])
  assert.deepEqual(disk(), stored(IMPORTED, "fictional-selected.txt"))
  assert.deepEqual(shown(h), [IMPORTED, "fictional-selected.txt"])
  assert.equal(h.$("meetingReferenceNotes").disabled, true, "the page is frozen behind the granted close")
  assert.equal(h.$("meetingReferenceImport").disabled, true)
})

test("a reference file whose real write fails during a close keeps the window open with the reason, and the next close stores it", async () => {
  // The review's fault: a write of the imported text cannot reach the disk. The first draft's
  // receipt is late, so the file is selected while the close waits for it.
  let receipt!: () => void, unwritable = true
  const held = new Promise<void>(resolve => { receipt = resolve })
  const { id, h, writes, results, disk } = await importPage({
    write: async (body, call, writes) => {
      if (!unwritable || !String(body.reference_notes).includes("imported decision")) {
        const reply = await call("meeting.set_reference", body)
        if (writes.length === 1) await held
        return reply
      }
      const restore = unwritableReference(body.id)
      try { return await call("meeting.set_reference", body) } finally { restore() }
    },
  })
  type(h, "fictional draft 1")
  const closing = h.context.window.finishMiniMeeting()
  await until(() => writes.length === 1, "the first draft is on the store's disk, its receipt held")
  const { importing } = selectReference(h)
  await until(() => h.$("meetingReferenceNotes").value === IMPORTED, "the imported text is in the form")
  receipt()
  assert.equal(await answered(closing, "the close answers"), false, "a file that could not be stored does not leave with the page")
  await importing
  assert.deepEqual(results, [
    { type: "meeting.updated" }, { type: "meeting.error", code: "reference_save_failed" },
  ], "the store's own refusal of the imported write; the close sends no second attempt on its own")
  assert.match(h.$("meetingWorkflowStatus").textContent, /参考笔记保存失败，原稿仍在面板中，请重试/, "the reason stays visible")
  assert.deepEqual(shown(h), [IMPORTED, "fictional-selected.txt"], "the imported text and name are still in the form")
  assert.equal(h.$("meetingReferenceNotes").disabled, false, "the window stays usable")
  assert.equal(h.$("meetingReferenceImport").disabled, false)
  assert.deepEqual(disk(), stored("fictional draft 1", "fictional-input.txt"), "the earlier draft is still what the meeting holds")
  // The store takes writes again. The retry is the user's: a later close stores the text that stayed in the form.
  unwritable = false
  assert.equal(await h.context.window.finishMiniMeeting(), true)
  assert.deepEqual(writes.map(plain).at(-1), { id, reference_partial: true, reference_notes: IMPORTED, reference_name: "fictional-selected.txt" })
  assert.deepEqual(disk(), stored(IMPORTED, "fictional-selected.txt"))
  assert.equal(writes.length, 3)
})

test("a close asked during an import whose real write fails is refused with that failure as its reason", async () => {
  let deliver!: () => void, parsed!: () => void, unwritable = true
  const parseHeld = new Promise<void>(resolve => { deliver = resolve })
  const parsing = new Promise<void>(resolve => { parsed = resolve })
  const { h, writes, disk } = await importPage({
    parse: async (body, call) => { const reply = await call("meeting.import_reference", body); parsed(); await parseHeld; return reply },
    write: async (body, call) => {
      if (!unwritable || !String(body.reference_notes).includes("imported decision")) return call("meeting.set_reference", body)
      const restore = unwritableReference(body.id)
      try { return await call("meeting.set_reference", body) } finally { restore() }
    },
  })
  type(h, "fictional draft 1")
  const { importing } = selectReference(h)
  await parsing
  let reason = ""
  const closing = h.context.window.finishMiniMeeting().then((value: boolean) => { reason = h.$("meetingWorkflowStatus").textContent; return value })
  deliver()
  assert.equal(await answered(closing, "the close answers"), false, "the file is not stored, so the page does not unload")
  await importing
  assert.match(reason, /参考笔记保存失败，原稿仍在面板中，请重试/, "what the page says when it refuses the close")
  assert.deepEqual(writes.map(plain), [IMPORTED_WRITE(writes[0].id)], "one write, the file's, and it failed")
  assert.deepEqual(disk(), stored("fictional meeting decision 247", "fictional-input.txt"), "nothing replaced the stored reference")
  assert.deepEqual(shown(h), [IMPORTED, "fictional-selected.txt"], "the imported text is still in the form to be saved again")
  assert.equal(h.$("meetingReferenceNotes").disabled, false)
  unwritable = false
  assert.equal(await h.context.window.finishMiniMeeting(), true)
  assert.deepEqual(disk(), stored(IMPORTED, "fictional-selected.txt"))
})

test("a page frozen by a granted close takes no reference file on either entry and says so", async () => {
  let receipt!: () => void
  const held = new Promise<void>(resolve => { receipt = resolve })
  const { h, writes, disk } = await importPage({
    write: async (body, call) => { const reply = await call("meeting.set_reference", body); await held; return reply },
  })
  type(h, "fictional draft 1")
  const closing = h.context.window.finishMiniMeeting()
  await until(() => writes.length === 1, "the first draft is being saved")
  receipt()
  assert.equal(await answered(closing, "the close answers"), true)
  assert.equal(h.$("meetingReferenceImport").disabled, true, "the import button is disabled as soon as the close is granted")
  let opened = 0
  h.$("meetingReferenceFile").click = () => { opened++ }
  h.$("meetingReferenceImport").onclick()
  assert.equal(opened, 0, "the import button opens no file chooser once the close is granted")
  assert.match(h.$("meetingWorkflowStatus").textContent, /窗口正在关闭，没有导入所选文件/)
  // A file that reaches the input anyway, from a chooser opened before the close was granted.
  await h.$("meetingReferenceFile").onchange.call({ files: [selectedFile()], value: "" })
  assert.equal(h.apiCalls.filter(url => url === "/api/meeting/reference/import").length, 0, "it is not sent to the parser")
  assert.match(h.$("meetingWorkflowStatus").textContent, /窗口正在关闭，没有导入所选文件/, "the reason is shown for this entry too")
  assert.equal(h.$("meetingReferenceNotes").value, "fictional draft 1")
  assert.equal(writes.length, 1)
  assert.deepEqual(disk(), stored("fictional draft 1", "fictional-input.txt"))
  vm.runInContext("meetingControls(false)", h.context)
  assert.equal(h.$("meetingReferenceImport").disabled, true, "and no later repaint reopens it")
})

test("a file still being parsed after the last closing save keeps the window open, and its own import stores it", async () => {
  const receipts: (() => void)[] = []
  let held = true
  let deliver!: () => void, parsed!: () => void
  const parseHeld = new Promise<void>(resolve => { deliver = resolve })
  const parsing = new Promise<void>(resolve => { parsed = resolve })
  const { h, writes, disk } = await importPage({
    write: async (body, call) => {
      const reply = await call("meeting.set_reference", body)
      if (held) await new Promise<void>(resolve => { receipts.push(resolve) })
      return reply
    },
    parse: async (body, call) => { const reply = await call("meeting.import_reference", body); parsed(); await parseHeld; return reply },
  })
  const rounds: number = h.context.MEETING_CLOSE_SAVE_ROUNDS ?? 5
  type(h, "fictional draft 1")
  let settled = false
  const closing = h.context.window.finishMiniMeeting().then((value: boolean) => { settled = true; return value })
  const drafts = (count: number) => Array.from({ length: count }, (_, index) => "fictional draft " + (index + 1))
  for (let round = 1; round < rounds; round++) {
    await until(() => (writes.length >= round && receipts.length >= round) || settled, "save " + round + " is in flight")
    if (settled) break
    type(h, "fictional draft " + (round + 1))
    receipts[round - 1]()
  }
  // The last save is in flight: the user types one more draft and selects a file.
  await until(() => (writes.length >= rounds && receipts.length >= rounds) || settled, "the last save is in flight")
  type(h, "fictional draft " + (rounds + 1))
  const { importing } = selectReference(h)
  await parsing
  for (const release of receipts) release()
  assert.equal(await answered(closing, "the bounded closing saves answer"), false, "the close gives up instead of unloading with a file unfinished")
  assert.match(h.$("meetingWorkflowStatus").textContent, /参考笔记仍在导入，已取消关闭/, "the reason names the import")
  assert.equal(h.$("meetingReferenceNotes").value, "fictional draft " + (rounds + 1), "the form is as the user left it")
  assert.deepEqual(writes.map(plain).map(body => body.reference_notes), drafts(rounds))
  held = false
  deliver()
  await importing
  // The import the page had accepted finishes on its own, and replaces the note as every import does.
  assert.deepEqual(disk(), stored(IMPORTED, "fictional-selected.txt"), "the accepted file is stored although the close was refused")
  assert.equal(await h.context.window.finishMiniMeeting(), true)
  assert.deepEqual(disk(), stored(IMPORTED, "fictional-selected.txt"))
})

// The independent review's sixth round: the other file the user may choose while a close
// waits. `fictional-invalid.txt` holds two bytes, FF FE, which are no UTF-8 text. The
// product's own parser refuses it and says why; nothing of it reaches the meeting, and the
// user's file is never changed.
const INVALID_BYTES = Buffer.from([0xff, 0xfe])
/** That file as the page's file input hands it over. */
function invalidFile() {
  return { name: "fictional-invalid.txt", type: "text/plain", size: INVALID_BYTES.length,
    arrayBuffer: async () => INVALID_BYTES.buffer.slice(INVALID_BYTES.byteOffset, INVALID_BYTES.byteOffset + INVALID_BYTES.byteLength) as ArrayBuffer }
}
const REFUSED = { file: "fictional-invalid.txt", type: "meeting.error", code: "reference_parse_failed" }
const PARSED = { file: "fictional-selected.txt", type: "meeting.reference_imported" }
const UTF8_REASON = "文本文件需使用 UTF-8 编码"
const DRAFT_1 = (id: string) => ({ id, reference_partial: true, reference_notes: "fictional draft 1" })
type ImportPage = Awaited<ReturnType<typeof importPage>>
/** After a close was refused over the failed file: why the page says it stayed, that the
 *  window which asked can still take a file and input, that the file put nothing into the
 *  form, and that the meeting holds the draft alone. */
function stayedForTheFile(page: ImportPage, reason: string, id: string) {
  const { h, writes, results, parses, disk } = page
  assert.equal(reason, UTF8_REASON, "the page says why it did not close")
  assert.equal(h.$("meetingReferenceImport").disabled, false, "the import entry is usable in the window that asked to close")
  assert.equal(h.$("meetingReferenceNotes").disabled, false, "and so is the note")
  assert.deepEqual(shown(h), ["fictional draft 1", "fictional-input.txt"], "the failed file put nothing into the form")
  assert.deepEqual(parses, [REFUSED], "the parser refused the file once")
  assert.deepEqual(writes.map(plain), [DRAFT_1(id)], "the draft alone was written, before the file was chosen")
  assert.deepEqual(results, [{ type: "meeting.updated" }], "and the store confirmed that one write")
  assert.deepEqual(disk(), stored("fictional draft 1", "fictional-input.txt"), "the meeting holds the draft and the earlier file name")
}
/** The valid file chosen in the window that stayed: its text and name are written by its own
 *  import, a later close is granted and writes nothing more, and a reopened page shows it. */
async function validFileStoredInTheWindow(page: ImportPage, id: string) {
  const { call, h, writes, results, parses, disk } = page
  const again = selectReference(h)
  assert.equal(again.opened, 1, "the import button opens the file input")
  await again.importing
  assert.deepEqual(parses, [REFUSED, PARSED], "the parser read the valid file after the invalid one")
  assert.deepEqual(writes.map(plain), [DRAFT_1(id), IMPORTED_WRITE(id)], "the valid file's text and name are written together, by its own import")
  assert.deepEqual(results, [{ type: "meeting.updated" }, { type: "meeting.updated" }], "and the store confirmed both writes")
  assert.deepEqual(disk(), stored(IMPORTED, "fictional-selected.txt"))
  assert.equal(h.$("meetingReferenceImport").disabled, false)
  assert.equal(await h.context.window.finishMiniMeeting(), true, "a later close is granted")
  assert.equal(writes.length, 2, "the form is as stored, so that close writes nothing")
  assert.equal(h.$("meetingReferenceNotes").disabled, true, "that close froze the page as every granted close does")
  // The unload that follows it sends nothing and changes nothing.
  const unload = unloading(h, (body: any) => call("meeting.end", body))
  unload.hide(); unload.hide()
  await unload.settled()
  assert.deepEqual(unload.beacons, [])
  assert.deepEqual(disk(), stored(IMPORTED, "fictional-selected.txt"))
  const reopened = await reopenedPage(call, id, IMPORTED)
  assert.deepEqual(shown(reopened), [IMPORTED, "fictional-selected.txt"], "a reopened page shows the text and the file name")
}

for (const fails of ["before", "after"] as const) {
  test(`a reference file that fails ${fails} the first draft's receipt fails the close that was waiting for it, and the same window takes a valid file`, async () => {
    // The review's two orders. The first draft is on the store's disk while its receipt is held,
    // and the user chooses the invalid file in that time. The parser's reply comes before the
    // draft's receipt (at once), or after it (the review held it back two seconds).
    let receipt!: () => void, deliver!: () => void, parsed!: () => void
    const receiptHeld = new Promise<void>(resolve => { receipt = resolve })
    const parseHeld = new Promise<void>(resolve => { deliver = resolve })
    const parsing = new Promise<void>(resolve => { parsed = resolve })
    const page = await importPage({
      write: async (body, call, writes) => {
        const reply = await call("meeting.set_reference", body)
        if (writes.length === 1) await receiptHeld
        return reply
      },
      parse: async (body, call) => {
        const reply = await call("meeting.import_reference", body)
        parsed()
        if (fails === "after") await parseHeld
        return reply
      },
    })
    const { id, h, writes, parses, disk } = page
    assert.equal(h.context.MEETING_CLOSE_SAVE_ROUNDS, 5, "the close keeps its five saving rounds")
    type(h, "fictional draft 1")
    let settled = false, reason = ""
    const closing = h.context.window.finishMiniMeeting().then((value: boolean) => { settled = true; reason = h.$("meetingWorkflowStatus").textContent; return value })
    await until(() => writes.length === 1, "the first draft is on the store's disk, its receipt held")
    assert.equal(h.$("meetingReferenceImport").disabled, false, "the page takes a file while the close waits")
    const file = invalidFile()
    const { opened, importing } = selectReference(h, file)
    assert.equal(opened, 1, "the import button opens the file input")
    // The parser has read the file; in the first order its reply reaches the page at once.
    await parsing
    if (fails === "before") {
      await importing
      assert.deepEqual(parses, [REFUSED], "the product's parser refuses the file, once")
      assert.equal(h.context.meetingReferenceImport, null, "the refused import is over: nothing of that file is in flight any more")
      assert.equal(h.$("meetingWorkflowStatus").textContent, UTF8_REASON, "its reason is shown while the draft's receipt is still on its way")
    }
    assert.equal(settled, false, "the close is still waiting for its own save")
    await until(() => h.heartbeats() >= 1, "the waiting close keeps its heartbeat")
    const beats = h.heartbeats()
    receipt()
    if (fails === "after") {
      await until(() => vm.runInContext("meetingReferenceDirty('notes')", h.context) === false || settled, "the first draft's receipt reaches the page")
      assert.equal(settled, false, "the close does not answer while the accepted file is still being parsed")
      deliver()
    }
    const closed = await answered(closing, "the close answers")
    if (fails === "after") await importing
    assert.deepEqual(parses, [REFUSED], "the product's parser refuses the file, once")
    assert.equal(closed, false, closed
      ? "the close was granted over the accepted file's failure, so the page would have unloaded and the user would have had to reopen the meeting to choose again (writes " +
        JSON.stringify(writes.map(plain)) + ", parser " + JSON.stringify(parses) + ", stored " + JSON.stringify(disk()) + ")"
      : "the page does not unload over an accepted file that failed")
    await wait(450)
    assert.equal(h.heartbeats(), beats, "the heartbeat ended with the answered close")
    stayedForTheFile(page, reason, id)
    assert.deepEqual([...Buffer.from(await file.arrayBuffer())], [0xff, 0xfe], "the file is still the user's own, unchanged")
    await validFileStoredInTheWindow(page, id)
  })
}

test("a reference file's failure refuses the close it happened in, and no close asked after it", async () => {
  let receipt!: () => void
  const held = new Promise<void>(resolve => { receipt = resolve })
  const page = await importPage({
    write: async (body, call, writes) => {
      const reply = await call("meeting.set_reference", body)
      if (writes.length === 1) await held
      return reply
    },
  })
  const { id, call, h, writes, parses, disk } = page
  type(h, "fictional draft 1")
  let reason = ""
  const closing = h.context.window.finishMiniMeeting().then((value: boolean) => { reason = h.$("meetingWorkflowStatus").textContent; return value })
  await until(() => writes.length === 1, "the first draft is on the store's disk, its receipt held")
  await selectReference(h, invalidFile()).importing
  receipt()
  assert.equal(await answered(closing, "the close answers"), false, "the page does not unload over an accepted file that failed")
  stayedForTheFile(page, reason, id)
  // The user does not choose again and asks to close once more. That is an ordinary close:
  // the failure belonged to the close that was waiting when it happened.
  assert.equal(await h.context.window.finishMiniMeeting(), true, "the next close is not refused for the earlier failure")
  assert.equal(h.$("meetingReferenceNotes").disabled, true, "that close froze the page as every granted close does")
  assert.deepEqual(writes.map(plain), [DRAFT_1(id)], "nothing more was written: the form is as stored")
  assert.deepEqual(parses, [REFUSED], "and the parser was not asked again")
  const unload = unloading(h, (body: any) => call("meeting.end", body))
  unload.hide(); unload.hide()
  await unload.settled()
  assert.deepEqual(unload.beacons, [])
  assert.deepEqual(disk(), stored("fictional draft 1", "fictional-input.txt"), "the meeting holds the draft and the earlier file name")
  const reopened = await reopenedPage(call, id, "fictional draft 1")
  assert.deepEqual(shown(reopened), ["fictional draft 1", "fictional-input.txt"])
})

test("a reference file that failed while no close was waiting refuses no close asked after it", async () => {
  const page = await importPage()
  const { id, h, writes, parses, disk } = page
  // The failure is seen in a window nobody is closing.
  await selectReference(h, invalidFile()).importing
  assert.equal(h.$("meetingWorkflowStatus").textContent, UTF8_REASON)
  assert.deepEqual(parses, [REFUSED])
  type(h, "fictional draft 1")
  assert.equal(await h.context.window.finishMiniMeeting(), true, "the reason was seen with the window open, so a later close is not refused for it")
  assert.deepEqual(writes.map(plain), [DRAFT_1(id)], "the draft typed since is what that close stores")
  assert.deepEqual(parses, [REFUSED])
  assert.deepEqual(disk(), stored("fictional draft 1", "fictional-input.txt"))
})

test("a valid file chosen in the same close after a failed one is not refused for that failure once it is stored", async () => {
  let receipt!: () => void
  const held = new Promise<void>(resolve => { receipt = resolve })
  const page = await importPage({
    write: async (body, call, writes) => {
      const reply = await call("meeting.set_reference", body)
      if (writes.length === 1) await held
      return reply
    },
  })
  const { id, call, h, writes, results, parses, disk } = page
  type(h, "fictional draft 1")
  let settled = false
  const closing = h.context.window.finishMiniMeeting().then((value: boolean) => { settled = true; return value })
  await until(() => writes.length === 1, "the first draft is on the store's disk, its receipt held")
  await selectReference(h, invalidFile()).importing
  assert.equal(h.$("meetingWorkflowStatus").textContent, UTF8_REASON, "the first file's failure is shown")
  // Before the close comes round, the user chooses a valid file.
  const again = selectReference(h)
  assert.equal(again.opened, 1, "the import button still opens the file input")
  assert.equal(settled, false, "the close is still waiting for its own save")
  receipt()
  assert.equal(await answered(closing, "the close answers"), true, "the file chosen last is stored, so the close has nothing left to refuse")
  await again.importing
  assert.deepEqual(parses, [REFUSED, PARSED])
  assert.deepEqual(writes.map(plain), [DRAFT_1(id), IMPORTED_WRITE(id)])
  assert.deepEqual(results, [{ type: "meeting.updated" }, { type: "meeting.updated" }])
  assert.match(h.$("meetingWorkflowStatus").textContent, /参考笔记已保存/, "the page ends on the last file's result, not on the earlier failure")
  assert.deepEqual(disk(), stored(IMPORTED, "fictional-selected.txt"))
  const reopened = await reopenedPage(call, id, IMPORTED)
  assert.deepEqual(shown(reopened), [IMPORTED, "fictional-selected.txt"])
})

test("a valid file chosen while a close waits, after an earlier failure of another file, does not make that close refuse", async () => {
  let receipt!: () => void
  const held = new Promise<void>(resolve => { receipt = resolve })
  const page = await importPage({
    write: async (body, call, writes) => {
      const reply = await call("meeting.set_reference", body)
      if (writes.length === 1) await held
      return reply
    },
  })
  const { id, h, writes, parses, disk } = page
  // An earlier failure, seen while no close was waiting.
  await selectReference(h, invalidFile()).importing
  assert.equal(h.$("meetingWorkflowStatus").textContent, UTF8_REASON)
  type(h, "fictional draft 1")
  let settled = false
  const closing = h.context.window.finishMiniMeeting().then((value: boolean) => { settled = true; return value })
  await until(() => writes.length === 1, "the first draft is on the store's disk, its receipt held")
  const { importing } = selectReference(h)
  assert.equal(settled, false, "the close is still waiting for its own save")
  receipt()
  assert.equal(await answered(closing, "the close answers"), true, "the close answers for the file it waited for, which is stored; the earlier failure is not its own")
  await importing
  assert.deepEqual(parses, [REFUSED, PARSED])
  assert.deepEqual(writes.map(plain), [DRAFT_1(id), IMPORTED_WRITE(id)])
  assert.deepEqual(disk(), stored(IMPORTED, "fictional-selected.txt"))
})

test("a close asked while an accepted file is still being parsed is refused when that file fails, after an earlier failure too", async () => {
  // The other order for the same file: it is chosen first and the close is asked while the
  // parser's reply is still on its way. An earlier failure of the same file was seen before.
  let reads = 0, deliver!: () => void, parsed!: () => void
  const parseHeld = new Promise<void>(resolve => { deliver = resolve })
  const parsing = new Promise<void>(resolve => { parsed = resolve })
  const page = await importPage({
    parse: async (body, call) => {
      const reply = await call("meeting.import_reference", body)
      if (++reads === 2) { parsed(); await parseHeld }
      return reply
    },
  })
  const { call, h, writes, parses, disk } = page
  await selectReference(h, invalidFile()).importing
  assert.deepEqual(parses, [REFUSED], "the first choice failed while no close was waiting")
  const { importing } = selectReference(h, invalidFile())
  await parsing
  assert.deepEqual(shown(h), ["fictional meeting decision 247", "fictional-input.txt"], "the parser has read the file; the page has not received its reply yet")
  let reason = ""
  const closing = h.context.window.finishMiniMeeting().then((value: boolean) => { reason = h.$("meetingWorkflowStatus").textContent; return value })
  await wait(40)
  deliver()
  assert.equal(await answered(closing, "the close answers"), false, "the page does not unload over the accepted file's failure")
  await importing
  assert.equal(reason, UTF8_REASON, "the page says why it did not close")
  assert.equal(h.$("meetingReferenceImport").disabled, false, "the window which asked can take a file")
  assert.equal(h.$("meetingReferenceNotes").disabled, false)
  assert.deepEqual(parses, [REFUSED, REFUSED], "the parser refused the file both times")
  assert.deepEqual(writes, [], "nothing was typed, so nothing was written")
  assert.deepEqual(disk(), stored("fictional meeting decision 247", "fictional-input.txt"), "the meeting is as it was")
  // The valid file in the window that stayed.
  const again = selectReference(h)
  assert.equal(again.opened, 1)
  await again.importing
  assert.deepEqual(parses, [REFUSED, REFUSED, PARSED])
  assert.deepEqual(writes.map(plain), [IMPORTED_WRITE(page.id)], "the import replaces the note, as every import does: the file is the one write")
  assert.deepEqual(disk(), stored(IMPORTED, "fictional-selected.txt"))
  assert.equal(await h.context.window.finishMiniMeeting(), true, "a later close is granted")
  assert.deepEqual(disk(), stored(IMPORTED, "fictional-selected.txt"))
  const reopened = await reopenedPage(call, page.id, IMPORTED)
  assert.deepEqual(shown(reopened), [IMPORTED, "fictional-selected.txt"])
})

test("a reference file that fails during the last closing save refuses that close with the file's own reason, and the next close stores the last draft", async () => {
  // The same fast failure in the last of the five saving rounds: the form is still being
  // edited when the round limit is reached, and the file has failed as well.
  const receipts: (() => void)[] = []
  let held = true
  const { id, h, writes, parses, disk } = await importPage({
    write: async (body, call) => {
      const reply = await call("meeting.set_reference", body)
      if (held) await new Promise<void>(resolve => { receipts.push(resolve) })
      return reply
    },
  })
  const rounds: number = h.context.MEETING_CLOSE_SAVE_ROUNDS ?? 5
  type(h, "fictional draft 1")
  let settled = false, reason = ""
  const closing = h.context.window.finishMiniMeeting().then((value: boolean) => { settled = true; reason = h.$("meetingWorkflowStatus").textContent; return value })
  const drafts = (count: number) => Array.from({ length: count }, (_, index) => "fictional draft " + (index + 1))
  for (let round = 1; round < rounds; round++) {
    await until(() => (writes.length >= round && receipts.length >= round) || settled, "save " + round + " is in flight")
    if (settled) break
    type(h, "fictional draft " + (round + 1))
    receipts[round - 1]()
  }
  // The last save is in flight: the user types one more draft and chooses the invalid file, which
  // the parser refuses at once, before the last receipt.
  await until(() => (writes.length >= rounds && receipts.length >= rounds) || settled, "the last save is in flight")
  type(h, "fictional draft " + (rounds + 1))
  await selectReference(h, invalidFile()).importing
  for (const release of receipts) release()
  assert.equal(await answered(closing, "the bounded closing saves answer"), false, "the close gives up instead of unloading with the failed file unseen")
  assert.equal(reason, UTF8_REASON, "the page names the file that failed, not only the editing")
  assert.equal(h.$("meetingReferenceNotes").value, "fictional draft " + (rounds + 1), "the form is as the user left it")
  assert.equal(h.$("meetingReferenceNotes").disabled, false, "the window stays usable")
  assert.deepEqual(writes.map(plain).map(body => body.reference_notes), drafts(rounds), "the five rounds each stored their draft, and the file wrote nothing")
  assert.deepEqual(parses, [REFUSED])
  // The failure refused the close it happened in. The store answers at once again, and a later
  // close is an ordinary one that stores the last draft.
  held = false
  assert.equal(await h.context.window.finishMiniMeeting(), true, "the next close is not refused for the earlier failure")
  assert.deepEqual(writes.map(plain).at(-1), { id, reference_partial: true, reference_notes: "fictional draft " + (rounds + 1) })
  assert.equal(writes.length, rounds + 1, "it took one round of its own")
  assert.deepEqual(disk(), stored("fictional draft " + (rounds + 1), "fictional-input.txt"))
})

// The page's other import entry, on a fictional recording file. The browser decodes it into one
// silent second; what the transcriber makes of it is the fixture's to say.
const RECORDING_BYTES = 32044
function recordingFile() {
  return { name: "fictional-recording.wav", type: "audio/wav", size: RECORDING_BYTES,
    arrayBuffer: async () => new ArrayBuffer(RECORDING_BYTES) }
}
/** The recording entry, as a chooser answers it: the button opens the file input and the
 *  input's change carries the file. `importing` settles once the page has settled after it. */
function selectRecording(h: ReturnType<typeof harness>) {
  vm.runInContext(pcmHelpers, h.context)
  h.context.window.AudioContext = h.context.AudioContext
  let opened = 0
  h.$("meetingAudioFile").click = () => { opened++ }
  h.$("meetingAudioImport").onclick()
  return { opened, importing: h.$("meetingAudioFile").onchange.call({ files: [recordingFile()], value: "" }) }
}
const TRANSCRIBED = "fictional imported line 250"

test("a recording file accepted while a close waits cancels that close, finishes in the window, and a later close succeeds", async () => {
  // The review's order on the other entry: the first draft's receipt is held and a recording is
  // selected while the close waits for it. Transcribing is long, so the close is not held open
  // until it is done: it is cancelled with the reason, and the window stays for the import.
  let receipt!: () => void, decode!: (ready: boolean) => void, transcribing!: () => void, answer!: () => void
  const held = new Promise<void>(resolve => { receipt = resolve })
  const decoding = new Promise<boolean>(resolve => { decode = resolve })
  const reached = new Promise<void>(resolve => { transcribing = resolve })
  const reply = new Promise<void>(resolve => { answer = resolve })
  const { id, h, writes, appended, disk } = await importPage({
    write: async (body, call, writes) => {
      const reply = await call("meeting.set_reference", body)
      if (writes.length === 1) await held
      return reply
    },
    settings: () => decoding,
    sttEnd: async (body: any) => { transcribing(); await reply; return { type: "voice.stt.result", sessionId: body.sessionId, text: TRANSCRIBED } },
  })
  type(h, "fictional draft 1")
  let settled = false, reason = "", hint = ""
  const closing = h.context.window.finishMiniMeeting().then((value: boolean) => {
    settled = true; reason = h.$("meetingWorkflowStatus").textContent; hint = h.$("meetingHint").textContent; return value
  })
  await until(() => writes.length === 1, "the first draft is on the store's disk, its receipt held")
  assert.equal(h.$("meetingAudioImport").disabled, false, "the page takes a recording file while the close waits")
  const { opened, importing } = selectRecording(h)
  assert.equal(opened, 1, "the import button opens the file input")
  receipt()
  const closed = await answered(closing, "the close answers")
  assert.equal(closed, false, settled && closed
    ? "the close was granted while the accepted recording was still being imported, so the page would have unloaded under it"
    : "the close is cancelled, not granted over an unfinished import")
  assert.match(reason, /录音仍在导入，已取消关闭；请等待导入完成后再关闭窗口/, "what the page says when it cancels the close")
  assert.equal(hint, "录音仍在导入，已取消关闭；请等待导入完成后再关闭窗口", "the reason also stays in the hint, which the import's progress does not overwrite")
  // The other order for the same entry: asked while the import is still transcribing.
  decode(true)
  await reached
  assert.equal(h.apiCalls.filter(url => url === "/api/stt/end").length, 1, "the transcriber has the recording's audio and its reply is held")
  assert.equal(await h.context.window.finishMiniMeeting(), false, "a close asked while an accepted recording is still transcribing is refused too")
  assert.match(h.$("meetingWorkflowStatus").textContent, /请等待当前会议操作完成/)
  answer()
  await importing
  assert.deepEqual(appended.map((line: any) => ({ id: line.id, text: line.text })), [{ id, text: TRANSCRIBED }], "the import stored its transcript line in the meeting")
  assert.match(h.$("meetingWorkflowStatus").textContent, /录音转写已保存/, "and said so")
  assert.equal(h.$("meetingHint").textContent, "录音已导入")
  assert.equal(h.apiCalls.filter(url => url === "/api/stt/abort").length, 0, "neither close interrupted the import")
  assert.equal(Buffer.from(await recordingFile().arrayBuffer()).byteLength, RECORDING_BYTES, "the recording is still the user's own file; what the meeting holds is the line the import stored")
  // Neither cancelled nor refused close froze the page: once the import has settled, the page
  // takes input again.
  assert.equal(h.$("meetingAudioImport").disabled, false)
  assert.equal(h.$("meetingReferenceImport").disabled, false)
  assert.equal(h.$("meetingReferenceNotes").disabled, false)
  // The draft was written once. The import's own save found nothing left to store.
  assert.deepEqual(writes.map(plain), [{ id, reference_partial: true, reference_notes: "fictional draft 1" }])
  assert.deepEqual(disk(), stored("fictional draft 1", "fictional-input.txt"))
  assert.equal(await h.context.window.finishMiniMeeting(), true, "with the import finished, the close is granted")
  assert.equal(h.$("meetingReferenceNotes").disabled, true, "the page is frozen behind the granted close")
  assert.deepEqual(disk(), stored("fictional draft 1", "fictional-input.txt"))
})

test("a recording file that fails while a close waits cancels the close with its failure, and that failure cancels no later close", async () => {
  let receipt!: () => void
  const held = new Promise<void>(resolve => { receipt = resolve })
  const { id, h, writes, appended, disk } = await importPage({
    write: async (body, call, writes) => {
      const reply = await call("meeting.set_reference", body)
      if (writes.length === 1) await held
      return reply
    },
  })
  type(h, "fictional draft 1")
  let settled = false, reason = ""
  const closing = h.context.window.finishMiniMeeting().then((value: boolean) => {
    settled = true; reason = h.$("meetingWorkflowStatus").textContent; return value
  })
  await until(() => writes.length === 1, "the first draft is on the store's disk, its receipt held")
  // The note is put back to its stored text while that receipt is on its way, so the import has
  // nothing to wait the page's save out for. This page has no local transcriber: the import
  // reports at once and stores nothing, before the close comes round to look for it.
  type(h, "fictional meeting decision 247")
  h.context.voiceSettings.sttEngine = "browser"
  await selectRecording(h).importing
  assert.match(h.$("meetingWorkflowStatus").textContent, /启用本机转写/, "the import's own report")
  receipt()
  assert.equal(await answered(closing, "the close answers"), false, settled
    ? "the close was granted after the accepted recording had failed, and the page would have unloaded with that failure unseen"
    : "the page does not unload with the import's failure unseen")
  assert.match(reason, /请在侧栏设置 → 输入与语音中启用本机转写并下载组件和模型/, "the cancelled close shows the import's own failure")
  assert.equal(h.$("meetingReferenceNotes").disabled, false, "the window stays usable")
  assert.equal(h.$("meetingAudioImport").disabled, false)
  assert.equal(h.apiCalls.filter(url => url.startsWith("/api/stt/")).length, 0, "nothing reached the transcriber")
  assert.deepEqual(appended, [], "the meeting holds no transcript of the recording")
  assert.deepEqual(disk(), stored("fictional draft 1", "fictional-input.txt"), "the draft is what the meeting holds")
  assert.equal(h.$("meetingReferenceNotes").value, "fictional meeting decision 247", "and the note in the form is still to be saved")
  // That failure belonged to the close that was waiting when it happened.
  assert.equal(await h.context.window.finishMiniMeeting(), true, "a later close is not cancelled again by the earlier failure")
  assert.deepEqual(writes.map(plain), [
    { id, reference_partial: true, reference_notes: "fictional draft 1" }, { id, reference_partial: true, reference_notes: "fictional meeting decision 247" },
  ], "it stores the note the form still held")
  assert.deepEqual(disk(), stored("fictional meeting decision 247", "fictional-input.txt"))
})

test("a page frozen by a granted close takes no recording file on either entry and says so", async () => {
  let receipt!: () => void
  const held = new Promise<void>(resolve => { receipt = resolve })
  const { h, writes, disk } = await importPage({
    write: async (body, call) => { const reply = await call("meeting.set_reference", body); await held; return reply },
  })
  type(h, "fictional draft 1")
  const closing = h.context.window.finishMiniMeeting()
  await until(() => writes.length === 1, "the first draft is being saved")
  receipt()
  assert.equal(await answered(closing, "the close answers"), true)
  assert.equal(h.$("meetingAudioImport").disabled, true, "the recording import button is disabled as soon as the close is granted")
  let opened = 0
  h.$("meetingAudioFile").click = () => { opened++ }
  h.$("meetingAudioImport").onclick()
  assert.equal(opened, 0, "the recording import button opens no file chooser once the close is granted")
  assert.match(h.$("meetingWorkflowStatus").textContent, /窗口正在关闭，没有导入所选文件/)
  // A recording that reaches the input anyway, from a chooser opened before the close was granted.
  vm.runInContext(pcmHelpers, h.context)
  h.context.window.AudioContext = h.context.AudioContext
  await h.$("meetingAudioFile").onchange.call({ files: [recordingFile()], value: "" })
  assert.equal(h.apiCalls.filter(url => url.startsWith("/api/stt/")).length, 0, "it is not sent to the transcriber")
  assert.equal(h.counts().contexts, 0, "and not even decoded")
  assert.match(h.$("meetingWorkflowStatus").textContent, /窗口正在关闭，没有导入所选文件/, "the reason is shown for this entry too")
  assert.equal(h.$("meetingReferenceNotes").value, "fictional draft 1")
  assert.equal(writes.length, 1)
  assert.deepEqual(disk(), stored("fictional draft 1", "fictional-input.txt"))
  vm.runInContext("meetingControls(false)", h.context)
  assert.equal(h.$("meetingAudioImport").disabled, true, "and no later repaint reopens it")
})

test("a connection lost while the end waits for its read leaves the meeting to the lost-connection rule", async () => {
  let answer!: (meeting: any) => void
  const reading = new Promise<any>(resolve => { answer = resolve })
  const ends: string[] = []
  const h = harness("recover", { meeting: "mtg_fictional", capture: randomUUID() }, {
    fresh: true, read: () => reading, end: (body: any) => { ends.push(body.id); return { meeting: { id: body.id } } },
  })
  await wait(20)
  h.$("meetingRetry").onclick()
  await wait(40)
  assert.equal(h.nativeActions.filter(row => row.action === "stop").length, 1, "the original capture stopped and was confirmed")
  assert.equal(h.context.meetingContinuous.lost, false)
  vm.runInContext("continuousMeetingLost(meetingContinuous,new Error('fictional lost connection'))", h.context)
  await until(() => !h.context.meetingContinuous, "the lost page releases its capture once the native stop confirms")
  assert.equal(!!h.context.meetingEnding, true, "the end is still waiting for its read")
  answer({ meeting: { id: "mtg_fictional", status: "recording" } })
  await until(() => !h.context.meetingEnding, "the end that waited for the read settles")
  assert.deepEqual(ends, [], "a page that lost its connection does not end the meeting afterwards")
  assert.match(h.snapshot().hint, /采集已停止/)
})

test("unloading the meeting page never ends a meeting a second time", async () => {
  // A close that left only the video stop unconfirmed already ended the meeting.
  const closed = harness("always"), capture = await begin(closed)
  await stop(closed, "normal")
  assert.equal(await closed.context.window.finishMiniMeeting(), true)
  assert.equal(closed.ended.length, 1)
  const closedUnload = unloading(closed)
  closedUnload.hide(); closedUnload.hide()
  assert.equal(closedUnload.beacons.length, 0, "the unload after that close sends no second end")
  assert.equal(closedUnload.leases(), 2, "the unload still releases the page's lease")
  // The same page, after a later retry confirmed its deferred capture.
  closed.release(); closed.$("meetingRec").onclick()
  await until(() => released(closed), "the deferred capture stops on the same page")
  closedUnload.hide()
  assert.equal(closedUnload.beacons.length, 0, "nothing is ended again after the retry")
  // The next page restores that capture; its first read finds the meeting no longer recording.
  const next = harness("unconfirmed", { meeting: "mtg_fictional", capture }, {
    fresh: true, read: () => ({ meeting: { id: "mtg_fictional", status: "ready" } }),
  })
  await wait(20)
  next.$("meetingRetry").onclick()
  await until(() => stopSettled(next), "two timed-out stops on the reopened page")
  next.release(); next.$("meetingRetry").onclick()
  await until(() => released(next), "the deferred capture stops on the reopened page")
  const nextUnload = unloading(next)
  nextUnload.hide()
  assert.equal(nextUnload.beacons.length, 0, "a meeting an earlier page ended is not ended by an unload")
  assert.equal(next.ended.length, 0)
  // A page torn down while it still records still ends the meeting from its unload.
  const live = harness("recover")
  await begin(live)
  const liveUnload = unloading(live)
  liveUnload.hide()
  assert.deepEqual(liveUnload.beacons, [{ url: "/api/meeting/end", body: { id: "mtg_fictional" } }])
  // So does a page whose close could not end the meeting and did not defer it to a stop.
  const refused = harness("saveFailed"), kept = await begin(refused)
  await stop(refused, "normal")
  assert.equal(await refused.context.window.finishMiniMeeting(), false)
  assert.equal(refused.ended.length, 0)
  const refusedStops = refused.stops(kept)
  const refusedUnload = unloading(refused)
  refusedUnload.hide()
  assert.deepEqual(refusedUnload.beacons.map(row => row.body), [{ id: "mtg_fictional" }])
  assert.equal(refused.stops(kept), refusedStops, "the unload itself addresses no capture")
})

/** A fictional meeting stored as already ended: `ready`, or `done` with its minutes. */
async function endedMeeting(status: "ready" | "done") {
  const { call, store } = await realMeetingFixture()
  const meeting = store.createMeeting({ title: "entirely synthetic reopened page" })
  store.setReference(meeting.id, "fictional meeting decision 247", "fictional-input.txt")
  store.endMeetingRecording(meeting.id)
  if (status === "done") store.setMinutes(meeting.id, { raw_md: "Fictional minutes 247", generated_at: "2026-12-01T00:00:00Z" } as never)
  const ended = () => { const now = store.loadMeeting(meeting.id)!; return { status: now.status, ended_at: now.ended_at } }
  const before = ended()
  assert.equal(before.status, status)
  return { call, store, id: meeting.id, before, ended }
}

test("unloading a reopened page whose read already found the meeting ended sends no end", async () => {
  for (const [status, stops] of [["ready", "none"], ["done", "none"], ["done", "timed out"], ["done", "confirmed"]] as const) {
    const label = status + "/" + stops
    const { call, id, before, ended } = await endedMeeting(status)
    const capture = randomUUID(), ends: any[] = []
    const h = harness("unconfirmed", { meeting: id, capture }, {
      fresh: true, read: (meeting: string) => call("meeting.get", { id: meeting }),
      end: (body: any) => { ends.push(body); return call("meeting.end", body) },
    })
    await until(() => h.$("meetingReferenceNotes").value === "fictional meeting decision 247", label + ": the restore read is shown")
    if (stops !== "none") { h.$("meetingRetry").onclick(); await until(() => stopSettled(h), label + ": two timed-out stops") }
    if (stops === "confirmed") { h.release(); h.$("meetingRetry").onclick(); await until(() => released(h), label + ": the confirmed stop settles") }
    // The page is torn down without a close. What its unload beacon sends reaches the store.
    const page = unloading(h, (body: any) => call("meeting.end", body))
    page.hide(); page.hide()
    await page.settled()
    assert.deepEqual(page.beacons, [], label + ": the unload ends no meeting that was already ended")
    assert.deepEqual(ends, [], label + ": nor does the page itself")
    assert.deepEqual(ended(), before, label + ": the stored status and end time are the earlier ones")
  }
})

test("a reopened page whose read did not say its meeting ended still ends it from its unload", async () => {
  // Boundaries that stay. A reply without a status, a failed read, a read still pending (the
  // page gives up on it at its 15 s deadline) or a meeting that still records tells the page
  // nothing that would spare the end.
  for (const read of ["no status", "failed", "still pending", "recording"] as const) {
    const { call, id, store, ended } = await endedMeeting("done")
    if (read === "recording") store.startMeetingRecording(id)
    let answered = false, pending!: (error: Error) => void
    const h = harness("unconfirmed", { meeting: id, capture: randomUUID() }, { fresh: true, read: async (meeting: string) => {
      if (read === "failed") { answered = true; throw new Error("fictional read unavailable") }
      if (read === "still pending") return new Promise<{ meeting: any }>((_resolve, reject) => { pending = reject })
      const reply = await call("meeting.get", { id: meeting })
      if (read === "no status") delete (reply.meeting as any).status
      answered = true
      return reply
    } })
    if (read !== "still pending") await until(() => answered, read + ": the restore read is answered")
    await wait(30)
    const page = unloading(h, (body: any) => call("meeting.end", body))
    page.hide()
    await page.settled()
    assert.deepEqual(page.beacons, [{ url: "/api/meeting/end", body: { id } }], read + ": the unload still ends the meeting")
    assert.equal(ended().status, "ready", read + ": the server's end is not idempotent, which is why a known end is not sent twice")
    if (read === "still pending") pending(Object.assign(new Error("fictional deadline"), { name: "AbortError" }))
    assert.equal(store.loadMeeting(id)!.minutes?.raw_md, "Fictional minutes 247", read + ": the minutes themselves are not removed")
  }
})

test("a reopened page whose read gives up before its stop is confirmed still ends the meeting once", async () => {
  // A boundary that stays: the read keeps its 15 s deadline. When that passes without an
  // answer the page knows of no earlier end and sends its own, which the server applies
  // again: a meeting that was done goes back to ready, with a new end time.
  const { call, id, before, ended } = await endedMeeting("done")
  let requested!: () => void, giveUp!: (error: Error) => void
  const issued = new Promise<void>(resolve => { requested = resolve })
  const ends: any[] = [], capture = randomUUID()
  const h = harness("unconfirmed", { meeting: id, capture }, {
    fresh: true, read: () => { requested(); return new Promise<never>((_resolve, reject) => { giveUp = reject }) },
    end: (body: any) => { ends.push(body); return call("meeting.end", body) },
  })
  await issued
  h.release(); h.$("meetingRetry").onclick()
  await until(() => h.stops(capture) === 1, "the original capture is confirmed stopped")
  await wait(20)
  assert.equal(!!h.context.meetingEnding, true, "the end still waits for the read that may say the meeting is already ended")
  assert.deepEqual(ends, [])
  giveUp(Object.assign(new Error("fictional deadline"), { name: "AbortError" }))
  await until(() => released(h), "the page ends the meeting and lets go of its capture")
  assert.deepEqual(ends.map((body: any) => body.id), [id], "one end: this page could not know the meeting was already ended")
  assert.equal(ended().status, "ready", "the server's end is not idempotent: done goes back to ready")
  assert.notEqual(ended().ended_at, before.ended_at)
  const page = unloading(h, (body: any) => call("meeting.end", body))
  page.hide(); page.hide()
  await page.settled()
  assert.deepEqual(page.beacons, [], "and the unload after that end sends none")
  assert.deepEqual(ends.map((body: any) => body.id), [id])
})

test("a reopened page that still records ends its meeting once at the confirmed stop and not again at its unload", async () => {
  const { call, store } = await realMeetingFixture()
  const meeting = store.createMeeting({ title: "entirely synthetic reopened page" })
  store.startMeetingRecording(meeting.id)
  const capture = randomUUID(), ends: string[] = []
  let answered = false
  const h = harness("unconfirmed", { meeting: meeting.id, capture }, {
    fresh: true, read: async (id: string) => { const reply = await call("meeting.get", { id }); answered = true; return reply },
    end: (body: any) => { ends.push(body.id); return call("meeting.end", body) },
  })
  await until(() => answered, "the restore read finds the meeting recording")
  h.$("meetingRetry").onclick()
  await until(() => stopSettled(h), "two timed-out stops")
  h.release(); h.$("meetingRetry").onclick()
  await until(() => released(h), "the confirmed original capture ends the meeting")
  assert.deepEqual(ends, [meeting.id], "ended once, by the confirmed stop")
  assert.equal(store.loadMeeting(meeting.id)!.status, "ready")
  const page = unloading(h, (body: any) => call("meeting.end", body))
  page.hide(); page.hide()
  await page.settled()
  assert.deepEqual(page.beacons, [], "the unload after that end sends no second one")
  assert.deepEqual(ends, [meeting.id])
})

test("closing a reopened page whose read found the meeting ended ends it no further, before or after its unload", async () => {
  for (const status of ["ready", "done"] as const) {
    const { call, id, before, ended } = await endedMeeting(status)
    const capture = randomUUID(), ends: any[] = []
    const h = harness("always", { meeting: id, capture }, {
      fresh: true, read: (meeting: string) => call("meeting.get", { id: meeting }),
      end: (body: any) => { ends.push(body); return call("meeting.end", body) },
    })
    await until(() => h.$("meetingReferenceNotes").value === "fictional meeting decision 247", status + ": the restore read is shown")
    // Closing leaves only the video stop unconfirmed, and that capture stays with the recorder:
    // one stop cycle, its attempt and the single bounded retry that belongs to it.
    assert.equal(await h.context.window.finishMiniMeeting(), true)
    assert.equal(h.stops(capture), 2)
    assert.equal(h.snapshot().owner, capture, status + ": the original capture stays retryable")
    const page = unloading(h, (body: any) => call("meeting.end", body))
    page.hide(); page.hide()
    await page.settled()
    assert.deepEqual(ends, [], status + ": a meeting an earlier page ended is not ended by the close")
    assert.deepEqual(page.beacons, [], status + ": nor by the unload after it")
    assert.deepEqual(ended(), before, status + ": the stored status and end time are the earlier ones")
  }
})

test("a reopened page waits for its first read before ending", async () => {
  let answer!: (meeting: any) => void
  const reading = new Promise<any>(resolve => { answer = resolve })
  const ends: string[] = [], capture = randomUUID()
  const h = harness("recover", { meeting: "mtg_fictional", capture }, {
    fresh: true, read: () => reading, end: (body: any) => { ends.push(body.id); return { meeting: { id: body.id } } },
  })
  await wait(20)
  h.$("meetingRetry").onclick()
  await wait(40)
  assert.equal(h.stops(capture), 1, "the original capture was stopped and confirmed")
  assert.equal(h.snapshot().session, capture, "the page keeps the capture until it knows whether the meeting still records")
  assert.deepEqual(ends, [], "the end waits for the read that tells whether an earlier page already ended the meeting")
  answer({ meeting: { id: "mtg_fictional", status: "ready" } })
  await until(() => released(h), "the reopened page finishes after its read")
  assert.deepEqual(ends, [], "a meeting an earlier page ended is not ended again")
  assert.match(h.snapshot().hint, /已结束/)
})

test("a reopened page with a known movie failure still reports it and never ends the meeting", async () => {
  const reason = "视频保存失败：fictional writer failure"
  const h = harness("unconfirmed", { meeting: "mtg_fictional", capture: randomUUID(), error: reason }, { fresh: true })
  const capture = h.context.meetingContinuous.sid
  assert.equal(h.context.meetingContinuous.videoError.message, reason)
  h.$("meetingRetry").onclick()
  await until(() => stopSettled(h), "two timed-out stops on a page that knows the movie failure")
  assert.equal(h.context.meetingContinuous.failureBeforeVideoStop.message, reason, "a failure the page knows remains the reason the meeting cannot end")
  h.fail(capture, reason); h.release()
  h.$("meetingRetry").onclick()
  await until(() => released(h), "the failed movie is confirmed stopped")
  assert.equal(h.stops(capture), 3); assert.equal(h.ended.length, 0)
  assert.match(h.snapshot().hint + h.snapshot().status, /视频保存失败：fictional writer failure/)
  assert.doesNotMatch(h.snapshot().hint + h.snapshot().status, /已结束|转写已保存/)
})
