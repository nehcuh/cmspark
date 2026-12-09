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
const wait = (ms = 0) => new Promise(resolve => setTimeout(resolve, ms))
async function until(predicate: () => boolean, label: string, turns = 2600) {
  for (let turn = 0; turn < turns; turn++) { if (predicate()) return; await wait(5) }
  throw new Error("fixture deadline: " + label)
}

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
}
function harness(mode: Mode, pending?: { meeting: string; capture: string; error?: string; stopped?: string }, options: HarnessOptions = {}) {
  const OWNER = "mtg_fictional"
  const elements = new Map<string, any>()
  const nativeActions: any[] = [], projections: boolean[] = [], ended: string[] = [], apiCalls: string[] = []
  const terminal = new Map<string, string>()
  let owner: string | null = pending?.capture ?? null, file = "unopened", released = false, endDown = false
  let micOpens = 0, micStops = 0, mixStops = 0, contexts = 0, contextCloses = 0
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
    const status = { queue_contract: 1, capture_id: body.sessionId, meeting_id: OWNER, capture_epoch: 1, credits: [], committed_end: 0,
      server_received_end: 0, processed_end: 0, inflight_segment: null, saved_text_segments: 0, eta_seconds: null }
    if (url === "/api/stt/start") return { ...status, type: "voice.stt.partial", input_open: true, status: "receiving" }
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
    miniMeeting: { postMessage() {} },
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
    AudioContext: FictionalAudioContext, crypto: { randomUUID }, setTimeout, clearTimeout, setInterval, clearInterval,
    document: { currentScript: null, querySelectorAll: () => [], createElement: () => ({}) },
    navigator: { mediaDevices: { getUserMedia: async () => {
      micOpens++; const track = { stop() { micStops++ } }
      return { getTracks: () => [track], getAudioTracks: () => [track] }
    } } },
    window, lastMeetingId: options.fresh ? "" : OWNER, meetingId: "", meetingAck: true, voiceAck: true, summonerVoice: null,
    voiceSettings: { sttEngine: "local", localModelId: "medium" }, loadVoiceSettings: options.settings ?? (async () => true),
    miniPlatform: "macos", setStatus() {}, showMeetingDesk() {}, selectMeetingView() {}, setMeetingUi() {},
    renderMeetingEvidence() {}, startRecClock() {}, stopRecClock() {}, loadMeetingHistory() {}, paintTranscript() {},
  })
  vm.runInContext(MEETING_PCM_BROWSER_JS + SUMMONER_MEETING_MEDIA_JS + SUMMONER_MEETING_WORKFLOW_JS + recordingUi + recordHandler + closeHandler, context)
  return {
    context, $, nativeActions, projections, ended, apiCalls,
    // The system confirms later stops, or reports a permanent movie failure late.
    release() { released = true },
    takeServerDown() { endDown = true },
    fail(capture: string, reason: string) { terminal.set(capture, reason); owner = null; file = "discarded" },
    get owner() { return owner }, get file() { return file },
    counts: () => ({ micOpens, micStops, mixStops, contexts, contextCloses }),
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
    return { id: meeting.id, h, writes, disk: () => JSON.parse(fs.readFileSync(file, "utf8")) }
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

/** The page's own unload handler on a harness page, with the beacon it sends captured. */
function unloading(h: ReturnType<typeof harness>) {
  const beacons: { url: string; body: any }[] = [], handlers: Record<string, () => void> = {}
  let leases = 0
  class FictionalBlob { parts: any[]; constructor(parts: any[]) { this.parts = parts } }
  Object.assign(h.context, { sttLive: false, Blob: FictionalBlob, url: (path: string) => path, releaseLease() { leases++ } })
  h.context.summonerVoice = { cancel() {} }
  h.context.navigator.sendBeacon = (url: string, body: FictionalBlob) => {
    beacons.push({ url, body: JSON.parse(body.parts[0]) }); return true
  }
  h.context.window.addEventListener = (type: string, handler: () => void) => { handlers[type] = handler }
  vm.runInContext(pageHideHandler, h.context)
  return { beacons, hide() { handlers.pagehide() }, leases: () => leases }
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
