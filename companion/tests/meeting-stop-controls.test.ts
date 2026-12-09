/**
 * 会议停止控件可达性：整屏共享后「结束录制 / 结束并生成纪要」必须始终可见。
 * 1) meeting-actions 在 meeting-desk 滚动容器内 sticky bottom（背景/层级/边框）。
 * 2) meetingCancel 是明确的紧急停止文案，不与正常结束混淆；准备阶段可达。
 * 3) 工作流经窄投影 meetingWindow {action:"recording", on:Bool} 通知 macOS Mini 窗口；
 *    Chrome/Windows 无该 handler 时静默无操作。Swift 侧严格校验与关闭恢复见
 *    mini-meeting-video-macos.test.ts（swiftc 契约驱动）。
 */
import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import vm from "node:vm"
import { randomUUID } from "node:crypto"
import { SUMMONER_MEETING_WORKFLOW_JS } from "../src/summoner/meeting-workflow"
import { SUMMONER_MEETING_MEDIA_JS } from "../src/summoner/meeting-media"

const ROOT = path.resolve(__dirname, "..", "..")

function srcFile(...parts: string[]): string {
  const candidates = [
    path.join(ROOT, "src", ...parts),
    path.join(__dirname, "..", "src", ...parts),
  ]
  for (const p of candidates) {
    if (fs.existsSync(p)) return p
  }
  return candidates[0]
}

const pageSource = fs.readFileSync(srcFile("summoner-web.ts"), "utf8")

test("meeting-actions sticky bottom inside the scrolling meeting-desk keeps stop controls visible", () => {
  assert.match(pageSource, /\.meeting-desk\{overflow-y:auto\}/, "desk is the scroll container")
  const css = pageSource.slice(
    pageSource.indexOf(".meeting-actions{"),
    pageSource.indexOf(".meeting-actions button{"),
  )
  assert.match(css, /position:sticky/)
  assert.match(css, /bottom:0/)
  assert.match(css, /background:var\(--paper\)/, "opaque background so transcript never shows through")
  assert.match(css, /border-top:1px solid var\(--line\)/)
  const zIndex = Number(css.match(/z-index:(\d+)/)?.[1])
  assert.ok(Number.isInteger(zIndex) && zIndex > 0, "explicit layer above scrolling content")
  assert.ok(zIndex < 6, "stays below the privacy/confirm sheet (z-index:6) so confirmation still covers it")
  assert.match(pageSource, /\.privacy-sheet\{[^}]*z-index:6/)

  // The bar lives inside the desk and carries all three controls.
  const desk = pageSource.indexOf('id="meetingDesk"')
  const actions = pageSource.indexOf('<div class="meeting-actions">')
  const confirm = pageSource.indexOf('id="meetingMinutesConfirm"')
  assert.ok(desk >= 0 && desk < actions && actions < confirm)
  const bar = pageSource.slice(actions, confirm)
  for (const id of ["meetingRec", "meetingCancel", "meetingMinutesBtn"]) {
    assert.ok(bar.includes(`id="${id}"`), `${id} must sit in the sticky bar`)
  }
})

test("stop wording stays explicit; meetingCancel is an emergency stop, not a normal end", () => {
  assert.match(pageSource, /id="meetingRec" aria-pressed="false">开始录制</)
  assert.match(pageSource, /id="meetingMinutesBtn" hidden>生成会议纪要</)
  assert.match(pageSource, /id="meetingCancel" hidden[^>]*>紧急停止（放弃未处理音频）</)
  assert.doesNotMatch(pageSource, />取消未处理音频</)
  const recordingUi = pageSource.slice(
    pageSource.indexOf("function setRecordingUi"),
    pageSource.indexOf("function selectMeetingView"),
  )
  assert.match(recordingUi, /结束录制/)
  assert.match(recordingUi, /结束并生成纪要/)
  assert.match(recordingUi, /生成会议纪要/)

  // Preparation phase: cancel is revealed before the system picker/ready handshake and is
  // never disabled by meetingControls, so a stuck preparation can always be abandoned.
  const begin = SUMMONER_MEETING_WORKFLOW_JS.slice(
    SUMMONER_MEETING_WORKFLOW_JS.indexOf("async function beginContinuousMeeting"),
    SUMMONER_MEETING_WORKFLOW_JS.indexOf("function requestMeetingConsent"),
  )
  const reveal = begin.indexOf('$("meetingCancel").hidden=false')
  assert.ok(reveal >= 0 && reveal < begin.indexOf("正在准备连续录制…"))
  const controls = SUMMONER_MEETING_WORKFLOW_JS.slice(
    SUMMONER_MEETING_WORKFLOW_JS.indexOf("function meetingControls"),
    SUMMONER_MEETING_WORKFLOW_JS.indexOf("function applyMeetingMaterials"),
  )
  assert.doesNotMatch(controls, /meetingCancel/)
})

function projectionContext(windowValue?: unknown) {
  const messages: any[] = []
  const elements = new Map<string, any>()
  const context = vm.createContext({
    $: (id: string) => {
      if (!elements.has(id)) elements.set(id, { value: "", textContent: "", hidden: false, disabled: false })
      return elements.get(id)
    },
    setStatus() {},
    ...(windowValue === undefined ? {} : { window: windowValue }),
  })
  vm.runInContext(SUMMONER_MEETING_WORKFLOW_JS, context)
  return { context, messages }
}

test("meetingWindowRecording posts exactly {action:\"recording\", on:Bool} and coerces non-booleans to false", () => {
  const messages: any[] = []
  const { context } = projectionContext({
    webkit: { messageHandlers: { meetingWindow: { postMessage: (m: any) => { messages.push({ ...m }) } } } },
  })
  vm.runInContext("meetingWindowRecording(true);meetingWindowRecording(false);meetingWindowRecording(1);meetingWindowRecording(undefined)", context)
  assert.deepEqual(messages, [
    { action: "recording", on: true },
    { action: "recording", on: false },
    { action: "recording", on: false },
    { action: "recording", on: false },
  ])
  for (const m of messages) {
    assert.deepEqual(Object.keys(m).sort(), ["action", "on"])
    assert.equal(typeof m.on, "boolean")
  }
})

test("projection is a silent no-op on Chrome/Windows and never throws", () => {
  for (const windowValue of [undefined, {}, { webkit: {} }, { webkit: { messageHandlers: {} } }]) {
    const { context } = projectionContext(windowValue)
    assert.doesNotThrow(() => vm.runInContext("meetingWindowRecording(true);meetingWindowRecording(false)", context))
  }
  const { context } = projectionContext({
    webkit: { messageHandlers: { meetingWindow: { postMessage: () => { throw new Error("bridge gone") } } } },
  })
  assert.doesNotThrow(() => vm.runInContext("meetingWindowRecording(true)", context))
})

/** Drives the real beginContinuousMeeting workflow with fake capture, media and HTTP APIs. */
function lifecycleContext(video = false) {
  const OWNER = "mtg_stopcontrols"
  const messages: any[] = [], nativeActions: any[] = []
  const elements = new Map<string, any>()
  let epoch = 0, micOpens = 0, micStops = 0, contextCloses = 0
  let callbacks: any = null
  const micTrack = { stop: () => { micStops++ }, onended: null }
  const mic = { getTracks: () => [micTrack], getAudioTracks: () => [micTrack] }
  const destination = { stream: { getTracks: () => [] } }
  class FakeAudioContext {
    currentTime = 0
    createMediaStreamDestination() { return destination }
    createMediaStreamSource() { return { connect() {} } }
    async resume() {}
    async close() { contextCloses++ }
  }
  const capture = {
    start: async () => { if (video) await callbacks.acquireAudio(); callbacks.onStart() },
    stop: async () => {
      if (video) {
        callbacks.onStopped()
        callbacks.onEnd({ committed_end: 0, completion: { outcome: "complete" }, code: "ok" })
      }
    },
    abort: () => Promise.resolve(),
    destroy: () => {},
    handleStatus: () => {},
  }
  const api = async (url: string, options?: any) => {
    if (url.startsWith("/api/meeting?id=")) {
      return { meeting: { id: OWNER, capture_epoch: epoch, privacy: { audio_retained: false }, original_transcript: [] } }
    }
    if (url === "/api/meeting/start") {
      const body = JSON.parse(options.body)
      epoch += 1
      return {
        type: "meeting.started",
        meeting: { id: OWNER, original_transcript: [] },
        continuous_capture: { capture_id: body.capture_id, meeting_id: OWNER, queue_contract: 1, capture_epoch: epoch },
      }
    }
    if (url === "/api/meeting/end") return { meeting: { id: OWNER } }
    if (url.startsWith("/api/meeting/recordings?")) return { recordings: [] }
    throw new Error("unexpected API call: " + url)
  }
  const messageHandlers: any = { meetingWindow: { postMessage: (m: any) => { messages.push({ ...m }) } } }
  if (video) messageHandlers.meetingVideo = { postMessage: async (message: any) => {
    nativeActions.push(message)
    if (message.action === "choose") return { ok: true, surface: message.source }
    if (message.action === "start") return true
    if (message.action === "stop" && nativeActions.filter(m => m.action === "stop").length === 1) {
      throw new Error("视频停止超时；系统尚未确认停止")
    }
    return true
  } }
  const context = vm.createContext({
    $: (id: string) => {
      if (!elements.has(id)) elements.set(id, {
        value: "", textContent: "", hidden: false, disabled: false, innerHTML: "",
        appendChild() {}, replaceChildren() {},
      })
      return elements.get(id)
    },
    document: { currentScript: null, createElement: () => ({ textContent: "", appendChild() {} }), querySelectorAll: () => [] },
    window: { webkit: { messageHandlers } },
    navigator: { mediaDevices: { getUserMedia: async () => { micOpens++; return mic } } },
    AudioContext: FakeAudioContext,
    api, AbortController, setTimeout, clearTimeout, setStatus() {},
    crypto: { randomUUID },
    meetingAck: true, voiceAck: true, summonerVoice: null,
    meetingId: "", lastMeetingId: OWNER,
    voiceSettings: { sttEngine: "local", localModelId: "medium" },
    loadVoiceSettings: async () => true,
    showMeetingDesk() {}, setRecordingUi() {}, startRecClock() {}, stopRecClock() {},
    loadRecordingFiles: async () => {}, loadMeetingHistory() {},
    CMsparkMeetingPcm: {
      createMeetingContinuousCapture: (options: any) => { callbacks = options; return capture },
      meetingSourceRangeLabel: () => "",
      meetingCaptureErrorMessage: (code: string) => String(code),
      meetingCaptureStopLabel: (code: string) => String(code),
    },
  })
  vm.runInContext(video ? SUMMONER_MEETING_MEDIA_JS + SUMMONER_MEETING_WORKFLOW_JS : SUMMONER_MEETING_WORKFLOW_JS, context)
  context.$("meetingRecordingMode").value = video ? "video" : "audio"
  if (video) context.$("meetingVideoSource").value = "monitor"
  const recHandler = pageSource.indexOf('$("meetingRec").onclick=function(){')
  const recHandlerEnd = pageSource.indexOf("\n  };", recHandler) + 5
  assert.ok(recHandler >= 0 && recHandlerEnd > recHandler)
  vm.runInContext(pageSource.slice(recHandler, recHandlerEnd), context)
  return { context, messages, nativeActions, callbacks: () => callbacks, counts: () => ({ micOpens, micStops, contextCloses }) }
}

test("onStart projects recording true; onStopped and onEnd project false through the real workflow", async () => {
  const { context, messages, callbacks } = lifecycleContext()
  await vm.runInContext("beginContinuousMeeting()", context)
  assert.deepEqual(messages, [{ action: "recording", on: true }])
  assert.equal(context.meetingContinuous.started, true)

  callbacks().onStopped()
  assert.deepEqual(messages.at(-1), { action: "recording", on: false })

  const session = context.meetingContinuous
  callbacks().onEnd({ committed_end: 0, completion: { outcome: "complete" }, code: "ok" })
  await session.done
  assert.deepEqual(messages.at(-1), { action: "recording", on: false })
  assert.deepEqual(messages.map(m => m.on), [true, false, false])
  assert.equal(context.meetingContinuous, null)
})

test("normal Mini video end retries an unconfirmed native stop once and restarts with balanced resources", async () => {
  const { context, nativeActions, counts } = lifecycleContext(true)
  const settle = async (predicate: () => boolean) => {
    for (let turn = 0; turn < 200 && !predicate(); turn++) await new Promise(resolve => setTimeout(resolve, 0))
    assert.ok(predicate(), "normal meeting button workflow did not settle: " + JSON.stringify({
      failure: context.meetingFailure?.message, hint: context.$("meetingHint").textContent,
      actions: nativeActions.map(m => m.action), counts: counts(),
    }))
  }
  context.$("meetingRec").onclick()
  await settle(() => context.meetingContinuous?.started === true)
  assert.deepEqual(counts(), { micOpens: 1, micStops: 0, contextCloses: 0 })
  assert.deepEqual(nativeActions.map(m => m.action), ["choose", "start"])

  context.$("meetingRec").onclick()
  await settle(() => context.meetingContinuous === null && !context.meetingEnding)
  assert.deepEqual(nativeActions.map(m => m.action), ["choose", "start", "stop", "stop"])
  assert.deepEqual(counts(), { micOpens: 1, micStops: 1, contextCloses: 1 })
  assert.equal(context.meetingFailure, null, "a confirmed retry clears only the recovered stop error")
  assert.equal(context.$("meetingHint").textContent, "已结束 · 可生成纪要")

  context.$("meetingRec").onclick()
  await settle(() => context.meetingContinuous?.started === true)
  context.$("meetingRec").onclick()
  await settle(() => context.meetingContinuous === null && !context.meetingEnding)
  assert.deepEqual(nativeActions.map(m => m.action), ["choose", "start", "stop", "stop", "choose", "start", "stop"])
  assert.deepEqual(counts(), { micOpens: 2, micStops: 2, contextCloses: 2 })
})

test("video disconnect uses the same bounded native stop retry and releases its microphone once", async () => {
  const { context, nativeActions, counts } = lifecycleContext(true)
  context.$("meetingRec").onclick()
  for (let turn = 0; turn < 200 && context.meetingContinuous?.started !== true; turn++) {
    await new Promise(resolve => setTimeout(resolve, 0))
  }
  assert.equal(context.meetingContinuous?.started, true)
  vm.runInContext('continuousMeetingLost(meetingContinuous,new Error("synthetic disconnect"))', context)
  for (let turn = 0; turn < 200 && nativeActions.filter(m => m.action === "stop").length < 2; turn++) {
    await new Promise(resolve => setTimeout(resolve, 0))
  }
  assert.deepEqual(nativeActions.map(m => m.action), ["choose", "start", "stop", "stop"])
  assert.deepEqual(counts(), { micOpens: 1, micStops: 1, contextCloses: 1 })
  assert.equal(context.meetingContinuous, null)
  assert.equal(context.meetingFailure.message, "synthetic disconnect")
})

test("continuousMeetingLost projects false so a lost capture never leaves the window floating", async () => {
  const { context, messages } = lifecycleContext()
  await vm.runInContext("beginContinuousMeeting()", context)
  assert.deepEqual(messages, [{ action: "recording", on: true }])
  vm.runInContext('continuousMeetingLost(meetingContinuous,new Error("连接中断"))', context)
  assert.deepEqual(messages, [{ action: "recording", on: true }, { action: "recording", on: false }])
  assert.equal(context.meetingContinuous, null)
})

test("the emergency stop click projects recording false immediately, before abort settles", async () => {
  const { context, messages } = lifecycleContext()
  await vm.runInContext("beginContinuousMeeting()", context)
  assert.deepEqual(messages, [{ action: "recording", on: true }])
  // Synchronous click: the window must stop floating right away, not after the
  // abort/drain round-trip (which can lag or fail on a dying connection).
  vm.runInContext('$("meetingCancel").onclick()', context)
  assert.deepEqual(messages, [{ action: "recording", on: true }, { action: "recording", on: false }])
  assert.equal(context.meetingContinuous.active, false)
})

test("confirmMeetingMinutes resets the scrolling desk so the confirmation sheet is visible", async () => {
  const elements = new Map<string, any>()
  const context = vm.createContext({
    $: (id: string) => {
      if (!elements.has(id)) elements.set(id, {
        value: "", textContent: "", hidden: false, disabled: false, focus() {},
        scrollTop: id === "meetingDesk" ? 500 : 0,
      })
      return elements.get(id)
    },
    window: {},
  })
  vm.runInContext(SUMMONER_MEETING_WORKFLOW_JS, context)
  const prepared = {
    type: "meeting.minutes_prepared", consent_token: "token",
    target: { model_name: "m", base_url: "http://127.0.0.1" },
    material: { transcript_chars: 12, reference_chars: 0 },
  }
  const pending = vm.runInContext(`confirmMeetingMinutes(${JSON.stringify(prepared)})`, context)
  assert.equal(elements.get("meetingMinutesConfirm").hidden, false)
  assert.equal(elements.get("meetingDesk").scrollTop, 0, "a scrolled-down desk must return to the top")
  elements.get("meetingMinutesCancel").onclick()
  assert.equal(await pending, false)
  assert.equal(elements.get("meetingMinutesConfirm").hidden, true)
})

test("MiniMeetingWindow wires the strict projection and restores .normal on close/terminate/reload", () => {
  const tray = fs.readFileSync(srcFile("tray", "Tray.swift"), "utf8")
  assert.match(tray, /windowLevel\.install\(on: config\)/)
  assert.match(tray, /windowLevel\.page = view/)
  assert.match(tray, /windowLevel\.window = panel/)
  assert.match(tray, /windowLevel\.port = port/)

  const meeting = tray.slice(tray.indexOf("private final class MiniMeetingWindow"), tray.indexOf("private let miniMeetingWindow"))
  assert.match(meeting, /private var closeWatchdog: DispatchWorkItem\?/)
  assert.match(meeting, /private var pendingOpen: Int\?/)
  assert.match(meeting, /if closing \{\s*pendingOpen = port\s*return\s*\}/)
  const watchdog = meeting.match(/DispatchQueue\.main\.asyncAfter\(deadline: \.now\(\) \+ ([0-9.]+), execute: watchdog\)/)
  assert.ok(watchdog, "meeting close must arm a watchdog")
  assert.equal(Number(watchdog![1]), 1.8)
  assert.match(meeting, /let watchdog = DispatchWorkItem \{ \[weak self\] in self\?\.finishClose\(target\) \}/)
  assert.match(meeting, /private func finishClose\(_ target: NSWindow\) \{\s*guard window === target else \{ return \}\s*closeWatchdog\?\.cancel\(\)/)
  const finishBody = meeting.slice(meeting.indexOf("private func finishClose"))
  const resetAt = finishBody.indexOf("windowLevel.reset()")
  const closeAt = finishBody.indexOf("target.close()")
  assert.ok(resetAt >= 0 && closeAt > resetAt, "close restores .normal before the window goes away")
  assert.match(finishBody, /closing = false/)
  assert.match(finishBody, /if let reopen \{ show\(port: reopen\) \}/)

  const terminate = meeting.slice(
    meeting.indexOf("func webViewWebContentProcessDidTerminate"),
    meeting.indexOf("func windowShouldClose"),
  )
  assert.match(terminate, /finishClose\(target\)/)
  assert.match(terminate, /pendingOpen = port/, "a dead content process reopens through the same teardown")
  assert.match(terminate, /windowLevel\.reset\(\)/)

  const reload = tray.slice(tray.indexOf("if address != url"), tray.indexOf("window?.deminiaturize"))
  assert.match(reload, /windowLevel\.reset\(\)/)
  // The recorder outlives the page (meeting-stop-recovery.test.ts drives the page side and
  // mini-meeting-video-macos.test.ts the Swift side; these pin the two call orders).
  assert.match(reload, /if let page \{ files\.publishPending\(to: page\.configuration\.userContentController\) \}\s*page\?\.load\(URLRequest\(url: url\)\)/,
    "a document loads against the recorder as it is now, never an earlier capture")
  assert.match(finishBody, /files\.page = nil\s*files\.close\(\)/, "a closing page is detached before its stop is requested")

  const swift = fs.readFileSync(srcFile("tray", "MiniMeetingVideo.swift"), "utf8")
  assert.match(swift, /userContentController\.add\(self, contentWorld: \.page, name: "meetingWindow"\)/)
  assert.match(swift, /Set\(fields\.keys\) == \["action", "on"\]/)
  assert.match(swift, /action == "recording"/)
  assert.match(swift, /CFGetTypeID\(on\) == CFBooleanGetTypeID\(\)/)
  assert.match(swift, /recording \? \.floating : \.normal/)
  assert.match(swift, /didSet \{ if #available\(macOS 15, \*\) \{ \(video as\? MiniMeetingVideo\)\?\.page = page \} \}/,
    "a late receipt follows the page that owns the meeting")
  assert.match(swift, /let miniMeetingVideoStopTimeout: TimeInterval = 1\.8/, "the native stop deadline is unchanged")
  const systemStop = swift.slice(swift.indexOf("fileprivate func systemStopped"), swift.indexOf("private func finish(_ failure"))
  assert.match(systemStop, /streamStopped = true/)
  assert.match(systemStop, /if fileFinished \|\| recordingFailure != nil \{ finish\(recordingFailure\); return \}/,
    "a system stop settles a movie whose terminal state is already known, without another completion")
})