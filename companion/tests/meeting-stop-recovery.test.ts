/** Production meeting entries with fictional media, API receipts and native stop stand-ins. */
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
const wait = (ms = 0) => new Promise(resolve => setTimeout(resolve, ms))
async function until(predicate: () => boolean, label: string, turns = 2600) {
  for (let turn = 0; turn < turns; turn++) { if (predicate()) return; await wait(5) }
  throw new Error("fixture deadline: " + label)
}

type Mode = "recover" | "unconfirmed" | "always" | "drainFail" | "saveFailed" | "writer" | "slowDrain" | "prolonged"
function harness(mode: Mode, pending?: { meeting: string; capture: string; error?: string; stopped?: string }) {
  const OWNER = "mtg_fictional"
  const elements = new Map<string, any>()
  const nativeActions: any[] = [], projections: boolean[] = [], ended: string[] = []
  const terminal = new Map<string, string>()
  let owner: string | null = pending?.capture ?? null, file = "unopened", released = false, endDown = false
  let micOpens = 0, micStops = 0, mixStops = 0, contexts = 0, contextCloses = 0
  const $ = (id: string) => {
    if (!elements.has(id)) elements.set(id, {
      value: "", textContent: "", hidden: ["meetingMinutes", "meetingRetry", "meetingCancel"].includes(id), disabled: false,
      selectedOptions: [{ textContent: "fictional" }], checked: true,
      classList: { add() {}, remove() {}, toggle() {} }, setAttribute(key: string, value: any) { this[key] = value },
      replaceChildren() {}, appendChild() {},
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
  const api = async (url: string, options: any = {}) => {
    const body = options.body ? JSON.parse(options.body) : {}, meeting = { id: OWNER, capture_epoch: 1, original_transcript: [], privacy: { audio_retained: false } }
    if (url.startsWith("/api/meeting?id=")) return { meeting }
    if (url === "/api/meeting/start") return {
      type: "meeting.started", meeting,
      continuous_capture: { capture_id: body.capture_id, meeting_id: OWNER, queue_contract: 1, capture_epoch: 1 },
    }
    if (url === "/api/meeting/end") { if (endDown) throw new Error("fictional server offline"); ended.push(OWNER); return { meeting } }
    if (url === "/api/meeting/reference") return { meeting: { ...meeting, reference_notes: body.reference_notes, reference_name: body.reference_name } }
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
        owner = message.capture; return { ok: true, surface: message.source }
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
  if (pending) window.__cmsparkMeetingVideoPending = { ...pending }
  const context = vm.createContext({
    $, api, AbortController, AudioContext: FictionalAudioContext, crypto: { randomUUID }, setTimeout, clearTimeout, setInterval, clearInterval,
    document: { currentScript: null, querySelectorAll: () => [], createElement: () => ({}) },
    navigator: { mediaDevices: { getUserMedia: async () => {
      micOpens++; const track = { stop() { micStops++ } }
      return { getTracks: () => [track], getAudioTracks: () => [track] }
    } } },
    window, lastMeetingId: OWNER, meetingId: "", meetingAck: true, voiceAck: true, summonerVoice: null,
    voiceSettings: { sttEngine: "local", localModelId: "medium" }, loadVoiceSettings: async () => true,
    miniPlatform: "macos", setStatus() {}, showMeetingDesk() {}, selectMeetingView() {}, setMeetingUi() {},
    renderMeetingEvidence() {}, startRecClock() {}, stopRecClock() {}, loadMeetingHistory() {}, paintTranscript() {},
  })
  vm.runInContext(MEETING_PCM_BROWSER_JS + SUMMONER_MEETING_MEDIA_JS + SUMMONER_MEETING_WORKFLOW_JS + recordingUi + recordHandler + closeHandler, context)
  return {
    context, $, nativeActions, projections, ended,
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
