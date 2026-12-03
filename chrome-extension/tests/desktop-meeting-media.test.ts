import assert from "node:assert/strict"
import test from "node:test"
import { openDesktopMeetingMedia, DesktopMeetingCaptureError, desktopMeetingFailureCode, desktopMeetingSystemAudioNote } from "../src/sidepanel/voice/desktop-meeting-media"
import { recordingStore, type ScreenRecording } from "../src/sidepanel/voice/workbench-recording-store"
import type { FrameCaptureStatus } from "../src/sidepanel/voice/meeting-frame-sampler"

class Track extends EventTarget {
  readyState = "live"
  muted = false
  constructor(readonly kind: "audio" | "video", readonly origin: string) { super() }
  getSettings() { return { displaySurface: this.origin } }
  clone() { return new Track(this.kind, this.origin) }
  stop() { this.readyState = "ended" }
}
class Stream {
  constructor(private readonly tracks: Track[]) {}
  getTracks() { return this.tracks }
  getVideoTracks() { return this.tracks.filter(t => t.kind === "video") }
  getAudioTracks() { return this.tracks.filter(t => t.kind === "audio") }
}
function fixture(restore: Array<() => void>, options: { shared?: boolean, surface?: string, mic?: boolean } = {}) {
  function patch(object: object, name: string, value: unknown) {
    const descriptor = Object.getOwnPropertyDescriptor(object, name)
    Object.defineProperty(object, name, { configurable: true, value })
    restore.push(() => {
      if (descriptor) Object.defineProperty(object, name, descriptor)
      else Reflect.deleteProperty(object, name)
    })
  }
  const video = new Track("video", options.surface ?? "window")
  const shared = new Track("audio", "shared")
  const mic = new Track("audio", "mic")
  const mixed = new Track("audio", "mix")
  const display = new Stream(options.shared === false ? [video] : [video, shared])
  let micOpens = 0, pickerOpens = 0, closed = false
  const displayRequests: DisplayMediaStreamOptions[] = []
  const devices = {
    async getDisplayMedia(constraints?: DisplayMediaStreamOptions) { pickerOpens++; displayRequests.push(constraints ?? {}); return display },
    async getUserMedia() { micOpens++; return new Stream(options.mic === false ? [] : [mic]) },
  }
  patch(navigator, "mediaDevices", devices)
  patch(navigator, "locks", { request: (_key: string, _opts: any, run: Function) => run({}) })
  patch(globalThis, "MediaStream", Stream)
  const wiredInputs: Track[] = []
  const destination = { stream: new Stream([mixed]) }
  const gain = { gain: { value: 0 }, connect: (node: unknown) => assert.equal(node, destination) }
  class Context {
    state = "running"
    async close() { closed = true }
    createMediaStreamDestination() { return destination }
    createGain() { return gain }
    createMediaStreamSource(input: Stream) {
      return { connect: (node: unknown) => {
        assert.equal(node, gain)
        wiredInputs.push(...input.getAudioTracks())
      } }
    }
  }
  patch(globalThis, "AudioContext", Context)
  let recorderInput: Stream | undefined
  class Recorder {
    static isTypeSupported = () => true
    state = "inactive"
    mimeType = "video/webm"
    ondataavailable?: (event: { data: Blob }) => void
    onstop?: () => void
    constructor(input: Stream) { recorderInput = input }
    start() { this.state = "recording" }
    stop() {
      this.state = "inactive"
      queueMicrotask(() => {
        this.ondataavailable?.({ data: new Blob(["tail"]) })
        this.onstop?.()
      })
    }
  }
  patch(globalThis, "MediaRecorder", Recorder)
  const stored: ScreenRecording[] = []
  patch(recordingStore, "save", async (row: ScreenRecording) => { stored.push(row) })
  patch(recordingStore, "append", async (row: ScreenRecording, data: Blob) => ({
    ...row, chunks: row.chunks + 1, bytes: row.bytes + data.size,
  }))
  return { video, shared, mic, mixed, devices, stored, display, wiredInputs, gain, displayRequests,
    recorderInput: () => recorderInput, pickerOpens: () => pickerOpens, micOpens: () => micOpens, closed: () => closed }
}

async function rejects(promise: Promise<unknown>, expected: RegExp) {
  const reason = await promise.then(() => assert.fail("expected capture to reject"), error => error)
  assert.match(reason.message, expected)
}

async function rejectsCode(promise: Promise<unknown>, code: string) {
  const reason = await promise.then(() => assert.fail("expected capture to reject"), error => error)
  assert.ok(reason instanceof DesktopMeetingCaptureError, `expected a typed DesktopMeetingCaptureError, got: ${reason}`)
  assert.equal(reason.code, code)
  return reason
}

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>(done => { resolve = done })
  return { promise, resolve }
}

async function withClock(run: (tick: (ms: number) => void) => Promise<void>) {
  const pending: { at: number, fn: () => void, id: number }[] = []
  let now = 0, next = 1
  const originalSet = globalThis.setTimeout
  const originalClear = globalThis.clearTimeout
  globalThis.setTimeout = ((fn: TimerHandler, ms?: number) => {
    const id = next++
    pending.push({ at: now + (ms || 0), fn: () => { if (typeof fn === "function") fn() }, id })
    return id as unknown as ReturnType<typeof setTimeout>
  }) as typeof setTimeout
  globalThis.clearTimeout = ((id?: ReturnType<typeof setTimeout>) => {
    const index = pending.findIndex(item => item.id === (id as unknown as number))
    if (index >= 0) pending.splice(index, 1)
  }) as typeof clearTimeout
  try {
    await run(ms => {
      now += ms
      for (const item of pending.filter(entry => entry.at <= now).sort((a, b) => a.at - b.at)) {
        const index = pending.indexOf(item)
        if (index < 0) continue
        pending.splice(index, 1)
        item.fn()
      }
    })
  } finally {
    globalThis.setTimeout = originalSet
    globalThis.clearTimeout = originalClear
  }
}

function mediaTest(name: string, run: (restore: Array<() => void>) => Promise<void>) {
  test(name, async () => {
    const restore: Array<() => void> = []
    try { await run(restore) }
    finally { restore.reverse().forEach(reset => reset()) }
  })
}

mediaTest("desktop meeting records the selected external window and mix, and lets ASR stop its own track", async t => {
  const h = fixture(t)
  const opening = openDesktopMeetingMedia(new AbortController().signal)
  assert.equal(h.pickerOpens(), 1)
  const media = await opening
  const request = h.displayRequests[0].video as MediaTrackConstraints & { monitorTypeSurfaces?: string }
  assert.equal(request.displaySurface, "monitor")
  assert.equal(request.monitorTypeSurfaces, "include")
  assert.equal(media.surface, "window", "the actual picker result is not replaced by the monitor preference")
  assert.equal(media.audioSource, "shared+microphone")
  assert.deepEqual(h.wiredInputs, [h.shared, h.mic])
  assert.equal(h.gain.gain.value, 0.5)
  const [asr] = media.audio.getAudioTracks()
  assert.notStrictEqual(asr, h.mixed)
  const row = await media.startRecording("meeting-1", () => {
    assert.deepEqual(h.recorderInput()?.getTracks(), [h.video, h.mixed])
    asr.stop()
    assert.equal(h.mixed.readyState, "live")
    media.close("stop")
  })
  assert.equal(row.meetingId, "meeting-1")
  assert.equal(row.state, "complete")
  assert.equal(row.bytes, 4)
  assert.ok(h.closed())
  assert.ok([h.video, h.shared, h.mic, h.mixed, asr].every(track => track.readyState === "ended"))
})

mediaTest("listen-only records actual shared sound at unity gain and never requests a microphone", async t => {
  const h = fixture(t, { surface: "monitor" })
  const media = await openDesktopMeetingMedia(new AbortController().signal, false)
  assert.deepEqual(h.wiredInputs, [h.shared])
  assert.equal(h.gain.gain.value, 1)
  assert.equal(h.micOpens(), 0)
  assert.equal(media.surface, "monitor")
  const row = await media.startRecording("meeting-2", () => {
    h.shared.dispatchEvent(new Event("ended"))
    assert.equal(media.signal.aborted, true)
  })
  assert.equal(row.state, "partial")
  assert.match(row.detail, /断开/)
  assert.equal(row.bytes, 4)
  assert.equal(h.mic.readyState, "live")
})

mediaTest("an explicit window preference still includes monitor surfaces and reports the actual selection", async t => {
  const h = fixture(t, { surface: "window" })
  const media = await openDesktopMeetingMedia(new AbortController().signal, false, { source: "window" })
  const request = h.displayRequests[0].video as MediaTrackConstraints & { monitorTypeSurfaces?: string }
  assert.equal(request.displaySurface, "window")
  assert.equal(request.monitorTypeSurfaces, "include")
  assert.equal(media.surface, "window")
  media.close()
})

mediaTest("Mini browser tab selection remains explicit and exposes the actual browser surface", async t => {
  const h = fixture(t, { surface: "browser" })
  const media = await openDesktopMeetingMedia(new AbortController().signal, false, { source: "browser", allowTab: true })
  const request = h.displayRequests[0].video as MediaTrackConstraints & { monitorTypeSurfaces?: string }
  assert.equal(request.displaySurface, "browser")
  assert.equal(request.monitorTypeSurfaces, "include")
  assert.equal(media.surface, "browser")
  media.close()
})

mediaTest("an unavailable image sampler allows recording; revocation still flushes the final audio/video block", async t => {
  const h = fixture(t)
  const media = await openDesktopMeetingMedia(new AbortController().signal, false)
  let coverage: FrameCaptureStatus | undefined
  let mark: (() => void) | undefined
  // This environment has a recorder and the selected streams but no DOM canvas.
  const row = await media.startRecording("fixture-meeting", () => {
    assert.equal(coverage?.state, "unavailable")
    assert.equal(h.video.readyState, "live")
    mark?.()
    h.video.dispatchEvent(new Event("ended"))
  }, { report(value) { coverage = value }, bindMark(fn) { mark = fn } }, "fixture-capture")
  assert.equal(h.pickerOpens(), 1)
  assert.equal(h.micOpens(), 0)
  assert.equal(row.id, "fixture-capture")
  assert.equal(row.frameStatus?.state, "unavailable")
  assert.equal(row.frameStatus?.saved, 0)
  assert.equal(row.bytes, 4)
  assert.equal(row.state, "partial")
  assert.equal(h.video.readyState, "ended")
})

mediaTest("desktop without shared sound rejects before mic, recordings or ASR", async t => {
  const h = fixture(t, { shared: false })
  await rejects(openDesktopMeetingMedia(new AbortController().signal, false), /没有共享声音/)
  assert.equal(h.micOpens(), 0)
  assert.deepEqual(h.stored, [])
  assert.equal(h.video.readyState, "ended")
})

mediaTest("missing monitor audio still uses the explicit Linux computer-sound fallback", async t => {
  const h = fixture(t, { shared: false, surface: "monitor" })
  let confirmations = 0
  const media = await openDesktopMeetingMedia(new AbortController().signal, false, {
    missingSharedAudio: async () => { confirmations++; return new Stream([h.shared]) as unknown as MediaStream },
  })
  assert.equal(confirmations, 1)
  assert.equal(media.surface, "monitor")
  assert.deepEqual(h.wiredInputs, [h.shared])
  media.close()
})

mediaTest("mic requested but absent never switches to shared-only recording", async t => {
  const h = fixture(t, { mic: false })
  await rejects(openDesktopMeetingMedia(new AbortController().signal), /麦克风音轨/)
  assert.equal(h.micOpens(), 1)
  assert.deepEqual(h.stored, [])
  assert.equal(h.shared.readyState, "ended")
})

mediaTest("rejects a browser tab and releases both video and shared audio", async t => {
  const h = fixture(t, { surface: "browser" })
  await rejects(openDesktopMeetingMedia(new AbortController().signal), /窗口或整个屏幕/)
  assert.equal(h.micOpens(), 0)
  assert.equal(h.video.readyState, "ended")
  assert.equal(h.shared.readyState, "ended")
})

mediaTest("mute waits 3 seconds and is not permission revocation; unmute continues and ended stops immediately", async t => {
  await withClock(async tick => {
    const h = fixture(t)
    const media = await openDesktopMeetingMedia(new AbortController().signal)
    h.mic.muted = true
    h.mic.dispatchEvent(new Event("mute"))
    tick(2999)
    assert.equal(media.signal.aborted, false, "mute must not stop the meeting immediately")
    h.mic.muted = false
    h.mic.dispatchEvent(new Event("unmute"))
    tick(5000)
    assert.equal(media.signal.aborted, false, "unmute during the hold keeps the meeting")
    h.video.dispatchEvent(new Event("ended"))
    assert.equal(media.signal.aborted, true, "ended still stops immediately")
    await rejects(media.startRecording("old", () => assert.fail()), /无法再次开始/)
    assert.equal(h.video.readyState, "ended")
    assert.deepEqual(h.stored, [])
    assert.ok(media.signal.reason !== "permission_revoked")
  })
})

mediaTest("an invalid source preference is rejected before any system picker or device request", async t => {
  const h = fixture(t)
  await rejects(openDesktopMeetingMedia(new AbortController().signal, false, { source: "application" as "monitor" }), /不支持的会议画面来源/)
  assert.equal(h.pickerOpens(), 0)
  assert.equal(h.micOpens(), 0)
})

mediaTest("a denied system picker is an explicit start failure and never opens the microphone", async t => {
  const h = fixture(t)
  h.devices.getDisplayMedia = async () => { throw new DOMException("denied", "NotAllowedError") }
  await rejects(openDesktopMeetingMedia(new AbortController().signal), /未获共享画面、声音或麦克风权限/)
  assert.equal(h.micOpens(), 0)
  assert.deepEqual(h.stored, [])
})

mediaTest("cancelled desktop picker releases a later successful selection without opening mic", async t => {
  const h = fixture(t)
  let finish!: (stream: Stream) => void
  h.devices.getDisplayMedia = () => new Promise(resolve => { finish = resolve })
  const owner = new AbortController()
  const opening = openDesktopMeetingMedia(owner.signal)
  owner.abort()
  await rejects(opening, /中断/)
  finish(h.display)
  await Promise.resolve()
  assert.equal(h.video.readyState, "ended")
  assert.equal(h.shared.readyState, "ended")
  assert.equal(h.micOpens(), 0)
})

mediaTest("listen-only audioSource is honestly shared-only", async t => {
  const h = fixture(t, { surface: "monitor" })
  const media = await openDesktopMeetingMedia(new AbortController().signal, false)
  assert.equal(media.audioSource, "shared")
  media.close()
})

mediaTest("owner cancellation before the picker is typed cancel, not a generic selection failure", async t => {
  const h = fixture(t)
  const owner = new AbortController()
  owner.abort()
  const error = await rejectsCode(openDesktopMeetingMedia(owner.signal), "cancel")
  assert.equal(desktopMeetingFailureCode(error), "capture_cancelled")
  assert.equal(h.pickerOpens(), 0)
  assert.equal(h.micOpens(), 0)
})

mediaTest("an aborted picker request is typed cancel", async t => {
  const h = fixture(t)
  h.devices.getDisplayMedia = async () => { throw new DOMException("aborted", "AbortError") }
  const error = await rejectsCode(openDesktopMeetingMedia(new AbortController().signal), "cancel")
  assert.equal(desktopMeetingFailureCode(error), "capture_cancelled")
  assert.equal(h.micOpens(), 0)
})

mediaTest("a denied picker is typed denied and maps to desktop_permission_denied", async t => {
  const h = fixture(t)
  h.devices.getDisplayMedia = async () => { throw new DOMException("denied", "NotAllowedError") }
  const error = await rejectsCode(openDesktopMeetingMedia(new AbortController().signal), "denied")
  assert.equal(desktopMeetingFailureCode(error), "desktop_permission_denied")
  assert.equal(h.micOpens(), 0)
  assert.deepEqual(h.stored, [])
})

mediaTest("missing shared sound without any fallback is typed no_shared_audio", async t => {
  const h = fixture(t, { shared: false })
  const error = await rejectsCode(openDesktopMeetingMedia(new AbortController().signal, false), "no_shared_audio")
  assert.equal(desktopMeetingFailureCode(error), "desktop_no_shared_audio")
  assert.equal(h.micOpens(), 0)
  assert.equal(h.video.readyState, "ended")
  assert.deepEqual(h.stored, [])
})

mediaTest("a missing microphone track is typed no_media", async t => {
  const h = fixture(t, { mic: false })
  const error = await rejectsCode(openDesktopMeetingMedia(new AbortController().signal), "no_media")
  assert.equal(desktopMeetingFailureCode(error), "desktop_no_media")
  assert.equal(h.micOpens(), 1)
  assert.deepEqual(h.stored, [])
})

mediaTest("an unsupported source preference is typed no_media before any device request", async t => {
  const h = fixture(t)
  const error = await rejectsCode(openDesktopMeetingMedia(new AbortController().signal, false, { source: "application" as "monitor" }), "no_media")
  assert.equal(desktopMeetingFailureCode(error), "desktop_no_media")
  assert.equal(h.pickerOpens(), 0)
})

mediaTest("an already-ended selection is typed source_lost", async t => {
  const h = fixture(t)
  h.video.readyState = "ended"
  const error = await rejectsCode(openDesktopMeetingMedia(new AbortController().signal, false), "source_lost")
  assert.equal(desktopMeetingFailureCode(error), "desktop_source_lost")
  assert.match(error.message, /断开/)
})

mediaTest("source loss while waiting for the microphone aborts with a source_lost typed failure", async t => {
  await withClock(async tick => {
    const h = fixture(t)
    const micRequested = deferred()
    h.devices.getUserMedia = () => { micRequested.resolve(); return new Promise(() => {}) }
    const opening = openDesktopMeetingMedia(new AbortController().signal)
    await micRequested.promise
    h.shared.muted = true
    h.shared.dispatchEvent(new Event("mute"))
    tick(2999)
    h.shared.muted = true
    tick(1)
    const error = await rejectsCode(opening, "source_lost")
    assert.match(error.message, /暂停/)
    assert.equal(desktopMeetingFailureCode(error), "desktop_source_lost")
    assert.ok(error.code !== "permission_revoked")
    assert.equal(h.video.readyState, "ended")
  })
})

mediaTest("no shared sound: an explicit mic-only click records video plus exactly one microphone, honestly labelled", async t => {
  const h = fixture(t, { shared: false, surface: "monitor" })
  let offers = 0
  const media = await openDesktopMeetingMedia(new AbortController().signal, true, {
    microphoneFallback: async () => { offers++; return true },
  })
  assert.equal(offers, 1)
  assert.equal(h.pickerOpens(), 1, "the display picker is never reopened")
  assert.equal(h.micOpens(), 1, "exactly one getUserMedia — no double microphone open")
  assert.equal(media.audioSource, "microphone", "audioSource must not claim shared sound")
  assert.equal(media.surface, "monitor")
  assert.deepEqual(h.wiredInputs, [h.mic])
  assert.equal(h.gain.gain.value, 1)
  const row = await media.startRecording("meeting-fallback", () => {
    assert.deepEqual(h.recorderInput()?.getTracks(), [h.video, h.mixed])
    media.close("stop")
  })
  assert.equal(row.state, "complete")
  assert.ok([h.video, h.mic, h.mixed].every(track => track.readyState === "ended"))
})

mediaTest("an explicit mic-only click also governs when the mic checkbox was off — never a silent expansion", async t => {
  const h = fixture(t, { shared: false })
  const media = await openDesktopMeetingMedia(new AbortController().signal, false, {
    microphoneFallback: async () => true,
  })
  assert.equal(h.micOpens(), 1)
  assert.equal(media.audioSource, "microphone")
  assert.deepEqual(h.wiredInputs, [h.mic])
  media.close()
})

mediaTest("declining the mic-only fallback is typed cancel for re-selection and opens no microphone", async t => {
  const h = fixture(t, { shared: false })
  const error = await rejectsCode(openDesktopMeetingMedia(new AbortController().signal, true, {
    microphoneFallback: async () => false,
  }), "cancel")
  assert.equal(desktopMeetingFailureCode(error), "capture_cancelled")
  assert.equal(h.micOpens(), 0)
  assert.equal(h.video.readyState, "ended")
  assert.deepEqual(h.stored, [])
})

mediaTest("the fallback never opens a microphone before the user answers; a late click after cancellation stays inert", async t => {
  const h = fixture(t, { shared: false })
  const offered = deferred()
  let answer!: (accepted: boolean) => void
  const owner = new AbortController()
  const opening = openDesktopMeetingMedia(owner.signal, true, {
    microphoneFallback: () => new Promise<boolean>(resolve => { answer = resolve; offered.resolve() }),
  })
  await offered.promise
  assert.equal(h.micOpens(), 0, "no getUserMedia without a real answer")
  owner.abort()
  await rejectsCode(opening, "cancel")
  assert.equal(h.video.readyState, "ended")
  answer(true)
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.equal(h.micOpens(), 0, "a stale late click cannot open the microphone")
})

mediaTest("shared sound never triggers the mic-only fallback", async t => {
  const h = fixture(t)
  let offers = 0
  const media = await openDesktopMeetingMedia(new AbortController().signal, true, {
    microphoneFallback: async () => { offers++; return true },
  })
  assert.equal(offers, 0)
  assert.equal(media.audioSource, "shared+microphone")
  assert.equal(h.micOpens(), 1)
  media.close()
})

mediaTest("the Linux computer-sound fallback keeps priority over the mic-only offer", async t => {
  const h = fixture(t, { shared: false, surface: "monitor" })
  let offers = 0
  const media = await openDesktopMeetingMedia(new AbortController().signal, false, {
    missingSharedAudio: async () => new Stream([h.shared]) as unknown as MediaStream,
    microphoneFallback: async () => { offers++; return true },
  })
  assert.equal(offers, 0, "parec computer sound is not replaced by a microphone offer")
  assert.equal(media.audioSource, "shared")
  assert.deepEqual(h.wiredInputs, [h.shared])
  assert.equal(h.micOpens(), 0)
  media.close()
})

test("macOS system-audio note is explicit; other platforms keep the shared-audio guidance", () => {
  const note = desktopMeetingSystemAudioNote("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36")
  assert.ok(note, "macOS must carry an explicit no-system-audio note")
  assert.match(note!, /macOS/)
  assert.match(note!, /系统声音/)
  assert.match(note!, /仅画面\+我的麦克风/)
  assert.equal(desktopMeetingSystemAudioNote("Mozilla/5.0 (Windows NT 10.0; Win64; x64)"), null)
  assert.equal(desktopMeetingSystemAudioNote("Mozilla/5.0 (X11; Linux x86_64)"), null)
  assert.equal(desktopMeetingSystemAudioNote(undefined), null)
})

test("desktopMeetingFailureCode maps every typed cause and keeps unknown failures generic", () => {
  assert.equal(desktopMeetingFailureCode(new DesktopMeetingCaptureError("cancel", "x")), "capture_cancelled")
  assert.equal(desktopMeetingFailureCode(new DesktopMeetingCaptureError("denied", "x")), "desktop_permission_denied")
  assert.equal(desktopMeetingFailureCode(new DesktopMeetingCaptureError("no_shared_audio", "x")), "desktop_no_shared_audio")
  assert.equal(desktopMeetingFailureCode(new DesktopMeetingCaptureError("no_media", "x")), "desktop_no_media")
  assert.equal(desktopMeetingFailureCode(new DesktopMeetingCaptureError("source_lost", "x")), "desktop_source_lost")
  assert.equal(desktopMeetingFailureCode(new Error("capture_cancelled")), "capture_cancelled")
  assert.equal(desktopMeetingFailureCode(new Error("desktop_source_lost")), "desktop_source_lost")
  assert.equal(desktopMeetingFailureCode(new Error("其他失败")), "desktop_selection_failed")
  assert.equal(desktopMeetingFailureCode("boom"), "desktop_selection_failed")
})
