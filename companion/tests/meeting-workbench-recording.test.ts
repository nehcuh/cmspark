import "./meeting-test-data-dir"
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import test from "node:test"
import { createMeeting, deleteMeeting } from "../src/meeting/meeting-store"
import { listMeetingRecordings, readRecordingSlice } from "../src/meeting/meeting-recordings"
import { acceptMeetingVideo, meetingVideoUpload } from "../src/summoner/meeting-video-upload"

// Load the same extension modules as the workbench. The Companion test build
// and the extension build have independent TypeScript roots.
const load = require("tsx/cjs/api").require
const extension = path.resolve("../chrome-extension/src")
const { createPanelMeetingCapture } = load(path.join(extension, "sidepanel/voice/meeting-panel-continuous.ts"), __filename)
const { recordScreenTracks } = load(path.join(extension, "sidepanel/voice/workbench-screen-capture.ts"), __filename)
const { recordingResponse } = load(path.join(extension, "background/meeting-recording-playback.ts"), __filename)

function signal() {
  let resolve!: () => void
  const promise = new Promise<void>(done => { resolve = done })
  return { resolve, promise }
}

for (const { first, tailBytes } of [
  { first: "PCM", tailBytes: 32 },
  { first: "MediaRecorder", tailBytes: 32 },
  { first: "PCM", tailBytes: 0 },
]) {
  test(`workbench publishes the complete playable WebM when ${first} finishes first with a late ${tailBytes}-byte tail`, async t => {
    const meeting = createMeeting({})
    t.after(() => { meetingVideoUpload.close(); deleteMeeting(meeting.id) })
    // FFmpeg-generated 32×32 black VP8 video and silent Opus audio (0.408 s).
    const webm = fs.readFileSync("tests/fixtures/meeting-stop-tail.webm")
    const split = webm.length - tailBytes
    const prefix = webm.subarray(0, split), tail = webm.subarray(split)
    const prefixWritten = signal(), videoFinished = signal(), panelEnded = signal()
    let identity: Record<string, any> = {}
    const errors: string[] = []
    const finishDurations: number[] = []
    const listeners = new Set<(msg: object) => void>()
    async function reply(frame: any) {
      if (frame.type.startsWith("meeting.video.")) {
        const response = acceptMeetingVideo(frame, () => ({ capture_ids: [identity.capture_id] }))
        if (frame.type === "meeting.video.append" && frame.offset === 0) prefixWritten.resolve()
        if (frame.type === "meeting.video.finish") {
          finishDurations.push(frame.elapsed_ms)
          videoFinished.resolve()
        }
        return response
      }
      switch (frame.type) {
        case "system.ping": return { type: "system.pong", meeting_pcm_contract: 1 }
        case "meeting.get": return { type: "meeting.get_result", meeting }
        case "meeting.start":
          identity = { meeting_id: meeting.id, capture_id: frame.capture_id, capture_epoch: 1, queue_contract: 1 }
          return { type: "meeting.started", meeting, continuous_capture: identity }
        case "voice.stt.start": return { ...identity, type: "voice.stt.partial", status: "receiving", credits: [], input_open: true }
        case "voice.stt.end":
          if (first === "MediaRecorder") await videoFinished.promise
          return { ...identity, type: "meeting.capture.status", phase: "finished", completion: { outcome: "complete" }, credits: [] }
        default: throw new Error("Unexpected frame " + frame.type)
      }
    }
    function replace(object: object, key: string, value: unknown) {
      const prior = Object.getOwnPropertyDescriptor(object, key)
      Object.defineProperty(object, key, { configurable: true, value })
      t.after(() => { if (prior) Object.defineProperty(object, key, prior); else Reflect.deleteProperty(object, key) })
    }
    replace(globalThis, "chrome", { runtime: {
      onMessage: { addListener: (fn: any) => listeners.add(fn), removeListener: (fn: any) => listeners.delete(fn) },
      sendMessage(frame: any, receipt: (value: object) => void) {
        receipt({ ok: true })
        void reply(frame).then(result => listeners.forEach(fn => fn({ ...result, id: frame.id })))
      },
    } })
    replace(navigator, "locks", { request: (_name: string, _opts: object, own: Function) => own({}) })
    // Match the encoded duration so the optional duration patch is byte-identical.
    let clock = 0
    replace(performance, "now", () => clock)
    const track = Object.assign(new EventTarget(), { readyState: "live", stop() { this.readyState = "ended" } })
    class Stream { getTracks() { return [track] } }
    replace(globalThis, "MediaStream", Stream)
    let recorder!: Recorder
    class Recorder {
      state = "inactive"
      mimeType = "video/webm"
      ondataavailable!: (event: { data: Blob }) => void
      onstop!: () => void
      constructor() { recorder = this }
      start() { this.state = "recording" }
      stop() { this.state = "inactive" }
    }
    replace(globalThis, "MediaRecorder", Recorder)
    const lifetime = new AbortController()
    const node = () => ({ connect() {}, disconnect() {} })
    class Context {
      state = "running"; destination = {}; sampleRate = 16000
      createGain() { return { ...node(), gain: { value: 1 } } }
      createMediaStreamSource() { return node() }
      createScriptProcessor() { return node() }
      async close() { this.state = "closed" }
    }
    const actor = createPanelMeetingCapture({
      meetingId: meeting.id, modelId: "medium", env: { AudioContext: Context },
      desktop: {
        select: async (_signal: AbortSignal, store: object) => ({
          audio: new Stream(), signal: lifetime.signal,
          startRecording(id: string, ready: () => void, frames: unknown, capture: string) {
            return recordScreenTracks([track], lifetime.signal, (phase: string) => {
              if (phase === "recording") ready()
            }, "synthetic", id, frames, capture, store)
          },
          close: (reason: string) => lifetime.abort(reason),
        }), report() {},
      },
      onStarted() {}, onStart() {}, onStatus() {}, onStopped() {},
      onError: (code: string) => errors.push(code), onEnd: panelEnded.resolve,
    })
    try {
      await actor.start()
      clock = 350
      recorder.ondataavailable({ data: new Blob([prefix]) })
      await prefixWritten.promise
      clock = 408
      const stopping = actor.stop()
      assert.equal(recorder.state, "inactive")
      if (first === "PCM") await stopping
      clock += 900 // Delivery runs after capture stopped; no packets were added in this interval.
      recorder.ondataavailable({ data: new Blob([tail]) })
      recorder.onstop()
      await stopping
      await panelEnded.promise
      assert.deepEqual(errors, [])
      assert.deepEqual(finishDurations, [408])
      assert.equal(track.readyState, "ended")
      const files = listMeetingRecordings(meeting.id)
      assert.deepEqual(files.map(f => [f.name, f.bytes]), [[identity.capture_id + ".webm", webm.length]])
      const query = new URLSearchParams({ meeting: meeting.id, file: files[0].name, size: String(files[0].bytes) })
      const response = await recordingResponse(new Request("https://fixture.invalid/?" + query),
        async (frame: Parameters<typeof readRecordingSlice>[0]) => ({ data: readRecordingSlice({ ...frame, v: 1 }) }))
      assert.equal(response.status, 200)
      assert.deepEqual(Buffer.from(await response.arrayBuffer()), webm)
    } finally { actor.destroy() }
  })
}
