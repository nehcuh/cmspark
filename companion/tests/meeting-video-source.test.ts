import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import test from "node:test"
import vm from "node:vm"
import { SUMMONER_MEETING_MEDIA_JS } from "../src/summoner/meeting-media"
import { SUMMONER_MEETING_WORKFLOW_JS } from "../src/summoner/meeting-workflow"

function mediaContext(reply: (message: Record<string, string>) => Promise<unknown>) {
  const elements = new Map<string, any>()
  const context = vm.createContext({
    console, AbortController,
    $: (id: string) => {
      if (!elements.has(id)) elements.set(id, { textContent: "", hidden: false })
      return elements.get(id)
    },
    miniPlatform: "darwin", meetingContinuous: null,
    window: { webkit: { messageHandlers: { meetingVideo: { postMessage: reply } } } },
    paintMeetingVideoSource() {},
    meetingVideoSourceLabel(source: string) {
      return source === "monitor" ? "整个桌面（系统选屏）" : source === "window" ? "指定窗口" : "浏览器标签页"
    },
  })
  vm.runInContext(SUMMONER_MEETING_MEDIA_JS, context)
  return { context, elements }
}

test("Mini native video defaults to monitor, supports window and sends no preference with start/stop", async () => {
  const messages: Record<string, string>[] = []
  const { context } = mediaContext(async message => {
    messages.push(message)
    return { ok: true, surface: message.source }
  })
  context.meetingContinuous = context.s = { owner: "meeting-933", sid: crypto.randomUUID(), mode: "video", source: "monitor", surface: null, lost: false }
  await vm.runInContext('videoCommand(s,"choose")', context)
  assert.equal(context.s.surface, "monitor")
  assert.deepEqual({ ...messages[0] }, { action: "choose", meeting: "meeting-933", capture: context.s.sid, source: "monitor" })

  context.s.source = "window"
  await vm.runInContext('videoCommand(s,"choose")', context)
  assert.equal(context.s.surface, "window")
  assert.equal(messages[1].source, "window")

  await vm.runInContext('videoCommand(s,"start")', context)
  await vm.runInContext('videoCommand(s,"stop")', context)
  assert.equal("source" in messages[2], false)
  assert.equal("source" in messages[3], false)
})

test("Mini native cancellation, errors and mismatched filters never become an actual surface", async () => {
  for (const result of [
    () => Promise.reject(new Error("已取消选择会议画面")),
    () => Promise.resolve(null),
    () => Promise.resolve({ ok: true, surface: "window" }),
    () => Promise.resolve({ ok: true, surface: "browser" }),
    () => Promise.resolve({ ok: false, surface: "monitor" }),
  ]) {
    const { context } = mediaContext(result)
    context.meetingContinuous = context.s = { owner: "meeting-933", sid: crypto.randomUUID(), mode: "video", source: "monitor", surface: null, lost: false }
    await assert.rejects(vm.runInContext('videoCommand(s,"choose")', context))
    assert.equal(context.s.surface, null)
  }
})

test("Mini browser keeps explicit tab selection and Linux shared-audio confirmation wiring", async () => {
  const elements = new Map<string, any>()
  const calls: { label: string, options: any }[] = []
  const lifetime = new AbortController()
  const media = {
    surface: "browser", signal: lifetime.signal,
    close() { lifetime.abort("stop") },
  }
  const context = vm.createContext({
    console, AbortController,
    $: (id: string) => {
      if (!elements.has(id)) elements.set(id, { textContent: "", hidden: false })
      return elements.get(id)
    },
    miniPlatform: "linux", window: {}, meetingContinuous: null,
    paintMeetingVideoSource() {},
    meetingVideoSourceLabel(source: string) { return source === "browser" ? "浏览器标签页" : source },
    CMsparkMeetingPcm: {
      async openDesktopMeetingMedia(_signal: AbortSignal, _mic: boolean, options: any) {
        calls[calls.length - 1].options = options
        return media
      },
    },
  })
  vm.runInContext(SUMMONER_MEETING_MEDIA_JS, context)
  context.chooseMeetingSource = async (_s: unknown, label: string, activate: () => Promise<unknown>) => {
    calls.push({ label, options: undefined })
    return activate()
  }
  context.meetingContinuous = context.s = { owner: "meeting-933", sid: crypto.randomUUID(), mode: "video", source: "browser", surface: null, lost: false }
  await vm.runInContext('browserVideoCommand(s,"choose")', context)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].label, "选择浏览器标签页")
  assert.equal(calls[0].options.source, "browser")
  assert.equal(calls[0].options.allowTab, true)
  assert.equal(typeof calls[0].options.missingSharedAudio, "function")
  assert.equal(context.s.surface, "browser")
  assert.equal(context.s.desktop, media)
  context.meetingContinuous = null
  media.close()
})

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}

function videoSession(source: "monitor" | "window", sid: string) {
  return { owner: "meeting-933", sid, mode: "video", source, surface: null, lost: false, started: false, capture: null, reject() {} }
}

function videoLifecycleContext(reply: (message: Record<string, string>) => Promise<unknown>) {
  const fixture = mediaContext(reply)
  const { context, elements } = fixture
  vm.runInContext(SUMMONER_MEETING_WORKFLOW_JS, context)
  Object.assign(context, {
    setStatus() {}, stopRecClock() {}, setRecordingUi() {}, loadRecordingFiles: async () => {},
    lastMeetingId: "meeting-933", meetingId: "",
  })
  context.$("meetingRecordingMode").value = "video"
  const paints: (string | null)[] = []
  const paint = context.paintMeetingVideoSource
  context.paintMeetingVideoSource = () => {
    paints.push(context.meetingContinuous?.sid ?? null)
    paint()
  }
  const hintWrites: string[] = []
  const hint = context.$("meetingHint")
  let hintText = hint.textContent
  Object.defineProperty(hint, "textContent", {
    get: () => hintText,
    set: value => { hintText = value; hintWrites.push(value) },
  })
  return { context, elements, paints, hintWrites }
}

test("#933 late native monitor choose cannot repaint a replacement window session", async () => {
  const oldReply = deferred<unknown>()
  const { context, elements, paints, hintWrites } = videoLifecycleContext(async message => {
    if (message.action === "choose" && message.capture === "old-monitor") return oldReply.promise
    return { ok: true, surface: message.source }
  })
  context.previous = videoSession("monitor", "old-monitor")
  context.meetingContinuous = context.previous
  const pending = vm.runInContext('videoCommand(previous,"choose")', context)
  vm.runInContext('continuousMeetingLost(previous,new Error("old capture lost"))', context)
  assert.equal(context.previous.lost, true)
  // A lost video session releases its reserved selection before the page forgets it.
  await vm.runInContext("previous.videoStop", context)
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.equal(context.meetingContinuous, null)

  context.next = videoSession("window", "new-window")
  context.meetingContinuous = context.next
  await vm.runInContext('videoCommand(next,"choose")', context)
  const paintCount = paints.length, hintWriteCount = hintWrites.length
  oldReply.resolve({ ok: true, surface: "monitor" })
  await pending

  assert.equal(context.next.surface, "window")
  assert.equal(elements.get("meetingVideoSourceStatus").textContent, "实际画面来源：指定窗口")
  assert.equal(elements.get("meetingHint").textContent, "已确认实际来源：指定窗口，正在准备录制…")
  assert.equal(context.previous.surface, null)
  assert.equal(paints.length, paintCount, "late native receipt must not paint")
  assert.equal(hintWrites.length, hintWriteCount, "late native receipt must not write the hint")
})

test("#933 late browser monitor choose closes its media and cannot repaint a replacement window session", async () => {
  const oldReply = deferred<any>()
  const oldLifetime = new AbortController(), newLifetime = new AbortController()
  const oldCloses: (string | undefined)[] = []
  const oldMedia = { surface: "monitor", signal: oldLifetime.signal, close(reason?: string) { oldCloses.push(reason); oldLifetime.abort(reason) } }
  const newMedia = { surface: "window", signal: newLifetime.signal, close(reason?: string) { newLifetime.abort(reason) } }
  const { context, elements, paints, hintWrites } = videoLifecycleContext(async () => ({ ok: true }))
  context.window.webkit = undefined
  context.previous = videoSession("monitor", "old-monitor")
  context.next = videoSession("window", "new-window")
  context.chooseMeetingSource = (s: unknown) => s === context.previous ? oldReply.promise : Promise.resolve(newMedia)
  context.meetingContinuous = context.previous
  const pending = vm.runInContext('videoCommand(previous,"choose")', context)
  vm.runInContext('continuousMeetingLost(previous,new Error("old capture lost"))', context)

  context.meetingContinuous = context.next
  await vm.runInContext('videoCommand(next,"choose")', context)
  const paintCount = paints.length, hintWriteCount = hintWrites.length
  oldReply.resolve(oldMedia)
  await pending

  assert.equal(context.next.surface, "window")
  assert.equal(elements.get("meetingVideoSourceStatus").textContent, "实际画面来源：指定窗口")
  assert.equal(elements.get("meetingHint").textContent, "已确认实际来源：指定窗口，正在准备录制…")
  assert.equal(context.previous.surface, null)
  assert.equal(context.previous.desktop, undefined)
  assert.deepEqual(oldCloses, ["interrupted"])
  assert.equal(paints.length, paintCount, "late browser selection must not paint")
  assert.equal(hintWrites.length, hintWriteCount, "late browser selection must not write the hint")
  context.meetingContinuous = null
  newMedia.close("stop")
})

function workflowContext() {
  const elements = new Map<string, any>()
  const element = () => ({ value: "", textContent: "", hidden: false, disabled: false, innerHTML: "", appendChild() {} })
  const context = vm.createContext({
    $: (id: string) => { if (!elements.has(id)) elements.set(id, element()); return elements.get(id) },
    document: { createElement: element }, api: async () => ({}), setStatus() {}, AbortController, setTimeout, clearTimeout,
  })
  vm.runInContext(SUMMONER_MEETING_WORKFLOW_JS, context)
  return context
}

test("Mini source status distinguishes preference from actual surface and locks only during capture", () => {
  const context = workflowContext()
  vm.runInContext(`
    $("meetingRecordingMode").value="video";
    $("meetingVideoSource").value="monitor";
    meetingContinuous={mode:"video",source:"monitor",surface:null};
    paintMeetingVideoSource();
  `, context)
  assert.match(context.$("meetingVideoSourceStatus").textContent, /本次请求：整个桌面/)
  assert.doesNotMatch(context.$("meetingVideoSourceStatus").textContent, /实际画面来源/)
  assert.equal(context.$("meetingVideoSourceStatus").hidden, false)

  vm.runInContext('meetingContinuous.surface="window";paintMeetingVideoSource()', context)
  assert.match(context.$("meetingVideoSourceStatus").textContent, /实际画面来源：指定窗口/)
  assert.doesNotMatch(context.$("meetingVideoSourceStatus").textContent, /实际画面来源：整个桌面/)

  vm.runInContext("meetingControls(true)", context)
  assert.equal(context.$("meetingVideoSource").disabled, true)
  vm.runInContext("meetingControls(false)", context)
  assert.equal(context.$("meetingVideoSource").disabled, false)

  vm.runInContext('meetingContinuous=null;$("meetingRecordingMode").value="audio";paintMeetingVideoSource()', context)
  assert.equal(context.$("meetingVideoSourceWrap").hidden, true)
  assert.equal(context.$("meetingVideoSourceStatus").hidden, true)
})

test("Mini HTML keeps WAV as the default and monitor as the default video source", () => {
  const source = fs.readFileSync(path.resolve("src/summoner-web.ts"), "utf8")
  assert.match(source, /<select id="meetingRecordingMode"><option value="audio">录音（WAV）<\/option><option value="transcript">/)
  assert.match(source, /<select id="meetingVideoSource"><option value="monitor">整个桌面（默认，系统选屏）<\/option><option value="window">指定窗口<\/option>/)
  assert.match(source, /new Option\("浏览器标签页","browser"\)/)
})
