import test from "node:test"
import assert from "node:assert/strict"
import vm from "node:vm"
import { createMeetingContinuousCapture } from "../src/sidepanel/voice/meeting-continuous-capture"
import { MeetingPcmEncoder, ContinuousMeetingResampler } from "../src/sidepanel/voice/meeting-continuous-pcm"
import { MEETING_PCM_WORKLET_JS } from "../src/sidepanel/voice/meeting-pcm-worklet-generated"

const initial = Array.from({ length: 8 }, (_, i) => ({ credit_id: i + 1, sample_offset: i * 640, max_frames: 640 }))
function joined(values: Uint8Array[]) { const out = new Uint8Array(values.reduce((sum, value) => sum + value.length, 0)); let offset = 0; for (const value of values) { out.set(value, offset); offset += value.length }; return out }
const samples = (n: number) => Float32Array.from({ length: n }, (_, i) => ((i * 37) % 2000 - 1000) / 1000)
function encode(input: Float32Array, rate: number, cuts: number[]) {
  const blocks: any[] = [], seals: any[] = []
  const encoder = new MeetingPcmEncoder(b => blocks.push(b), (end, reason) => seals.push({ end, reason }))
  encoder.grant(initial)
  let offset = 0
  for (const cut of cuts) { encoder.push(input.subarray(offset, offset + cut), rate); offset += cut }
  encoder.push(input.subarray(offset), rate); encoder.seal("user_stop")
  return { blocks, seals, pcm: joined(blocks.map(b => b.pcm)) }
}

test("canonical resampler matches independent linear reference across callback cuts at 16/44.1/48k", () => {
  for (const rate of [16000, 44100, 48000]) {
    const input = samples(1201), out: number[] = []
    new ContinuousMeetingResampler().push(input, rate, value => { out.push(value); return true })
    const reference: number[] = []
    for (let k = 0; k * rate <= (input.length - 1) * 16000; k++) {
      const at = k * rate / 16000, lo = Math.floor(at), hi = Math.min(lo + 1, input.length - 1)
      reference.push(input[lo] + (at - lo) * (input[hi] - input[lo]))
    }
    assert.equal(out.length, reference.length)
    out.forEach((value, i) => assert.ok(Math.abs(value - reference[i]) < 1e-10))
    const whole = encode(input, rate, []), split = encode(input, rate, [1, 17, 128, 3, 257, 1])
    assert.deepEqual(split.pcm, whole.pcm); assert.deepEqual(split.seals, whole.seals)
    assert.equal(split.seals[0].end, reference.length)
  }
})

test("actual generated worklet runs canonical admission and preserves the same short-tail bytes", () => {
  let Processor: any
  const posted: any[] = []
  const sandbox: any = { sampleRate: 16000, currentFrame: 0, Uint8Array, Float32Array, DataView,
    AudioWorkletProcessor: class { port = { onmessage: null as any, postMessage: (m: any) => posted.push(m) } },
    registerProcessor(name: string, value: any) { assert.equal(name, "cmspark-meeting-pcm-q1"); Processor = value } }
  vm.runInNewContext(MEETING_PCM_WORKLET_JS, sandbox)
  const processor = new Processor(); processor.port.onmessage({ data: { type: "init", credits: initial } })
  assert.equal(posted[0].type, "ready")
  const input = samples(1376)
  for (let offset = 0; offset < input.length; offset += 128) {
    sandbox.currentFrame = offset
    assert.equal(processor.process([[input.subarray(offset, offset + 128)]]), true)
  }
  processor.port.onmessage({ data: { type: "seal", reason: "user_stop" } })
  assert.equal(processor.process([[samples(128)]]), false)
  const blocks = posted.filter(m => m.type === "block")
  assert.deepEqual(joined(blocks.map(b => b.pcm)), encode(input, 16000, []).pcm)
  assert.equal(posted.at(-1).end, 1376); assert.equal(blocks.at(-1).frame_count, 96)
})

function audioEnvironment(gum?: Promise<any>, rate = 16000) {
  let stops = 0, closes = 0, gumCalls = 0
  const track: any = { stop() { stops++ } }
  const stream = { getTracks: () => [track] }
  let processor: any, context: any
  class Context {
    sampleRate = rate; state = "running"; destination = {}; onstatechange: any = null
    constructor() { context = this }
    createMediaStreamSource() { return { connect() {}, disconnect() {} } }
    createGain() { return { gain: { value: 1 }, connect() {}, disconnect() {} } }
    createScriptProcessor() { processor = { onaudioprocess: null, connect() {}, disconnect() {} }; return processor }
    async close() { closes++; this.state = "closed" }
  }
  let playback = 0
  return { env: { navigator: { mediaDevices: { getUserMedia() { gumCalls++; return gum ?? Promise.resolve(stream) } } }, AudioContext: Context }, stream, track,
    push(input: Float32Array, playbackTime = playback, currentFrame?: number) {
      processor.onaudioprocess({ inputBuffer: { getChannelData: () => input }, playbackTime, ...(currentFrame === undefined ? {} : { currentFrame }) })
      playback = playbackTime + input.length / rate
    },
    get stops() { return stops }, get closes() { return closes }, get gumCalls() { return gumCalls }, get context() { return context } }
}
const identity = { queue_contract: 1, meeting_id: "owned-meeting", capture_id: "00000000-0000-4000-8000-000000000494", capture_epoch: 1 }
function status(phase = "capturing", extra: any = {}) { return { type: "meeting.capture.status", ...identity, phase, input_open: phase === "capturing", credits: [], ...extra } }

test("external meeting ASR encodes the provided desktop mix without opening another microphone", async () => {
  const audio = audioEnvironment(), wire: any[] = []
  const capture = createMeetingContinuousCapture({
    meetingId: identity.meeting_id, captureId: identity.capture_id, epoch: 1, modelId: "", engine: "meeting-external", env: audio.env,
    acquireAudio: async () => audio.stream as unknown as MediaStream,
    request: async m => {
      wire.push(m)
      if (m.type === "voice.stt.start") return status("capturing", { type: "voice.stt.partial", status: "receiving", credits: initial })
      if (m.type === "voice.stt.chunk") return status("capturing", { credit_id: m.credit_id, accepted_through: Number(m.sample_offset) + Number(m.frame_count) })
      return status("finished")
    },
  })
  try {
    await capture.start()
    assert.equal(audio.gumCalls, 0)
    assert.equal(wire[0].engine, "meeting-external")
    const input = samples(260)
    audio.push(input)
    await capture.stop()
    assert.equal(wire[1].type, "voice.stt.chunk")
    assert.deepEqual(Uint8Array.from(atob(wire[1].data), ch => ch.charCodeAt(0)), encode(input, 16000, []).pcm)
    assert.equal(wire[2].final_sample_end, 260)
  } finally { capture.destroy() }
})

test("actual ScriptProcessor stays open while earlier chunk ACK is delayed; Stop flushes all 1376 samples once", async () => {
  const audio = audioEnvironment(), wire: any[] = [], errors: string[] = []
  let release!: (ack: any) => void, ended = 0
  const capture = createMeetingContinuousCapture({ meetingId: identity.meeting_id, captureId: identity.capture_id, epoch: 1, modelId: "medium", env: audio.env,
    onError: c => errors.push(c), onEnd: () => ended++, request: async m => {
      wire.push(m)
      if (m.type === "voice.stt.start") return status("capturing", { type: "voice.stt.partial", status: "receiving", credits: initial })
      if (m.type === "voice.stt.chunk") {
        const ack = status("capturing", { credit_id: m.credit_id, accepted_through: Number(m.sample_offset) + Number(m.frame_count) })
        if (m.credit_id === 1) return new Promise(resolve => { release = resolve })
        return ack
      }
      return status(m.type === "voice.stt.abort" ? "finished" : "draining")
    } })
  try {
    await capture.start(); assert.equal(capture.backend, "scriptprocessor")
    const input = samples(1376)
    audio.push(input.subarray(0, 640)); assert.equal(audio.stops, 0)
    audio.push(input.subarray(640, 1280)); assert.equal(audio.stops, 0, "slow ACK/inference is not a microphone pause")
    audio.push(input.subarray(1280)); const stopping = capture.stop()
    assert.equal(audio.stops, 1)
    release(status("capturing", { credit_id: 1, accepted_through: 640 }))
    await stopping
    const chunks = wire.filter(m => m.type === "voice.stt.chunk")
    assert.deepEqual(chunks.map(m => [m.sample_offset, m.frame_count]), [[0, 640], [640, 640], [1280, 96]])
    assert.deepEqual(joined(chunks.map(m => Uint8Array.from(atob(m.data), char => char.charCodeAt(0)))), encode(input, 16000, []).pcm)
    assert.equal(wire.at(-1).type, "voice.stt.end"); assert.equal(wire.at(-1).final_sample_end, 1376)
    assert.equal(audio.closes, 1); assert.equal(audio.gumCalls, 1); assert.equal(ended, 0)
    capture.handleStatus(status("finished")); assert.equal(ended, 1)
    assert.deepEqual(errors, [])
  } finally { capture.destroy() }
})

test("only a terminal status for this capture supersedes a lost seal reply", async () => {
  for (const ownTerminal of [true, false]) {
    const audio = audioEnvironment(), errors: string[] = []
    let sealSent!: () => void, loseReply!: () => void, terminals = 0
    const pendingSeal = new Promise<void>(resolve => { sealSent = resolve })
    const capture = createMeetingContinuousCapture({
      meetingId: identity.meeting_id, captureId: identity.capture_id, epoch: 1, modelId: "medium", env: audio.env,
      onError: error => errors.push(error), onEnd: () => terminals++,
      request: async message => {
        if (message.type === "voice.stt.start") return status("capturing", { type: "voice.stt.partial", status: "receiving", credits: initial })
        if (message.type === "voice.stt.end") return new Promise((_, reject) => {
          loseReply = () => reject(new Error("channel closed"))
          sealSent()
        })
        return status("finished")
      },
    })
    try {
      await capture.start()
      const stopped = capture.stop()
      await pendingSeal
      capture.handleStatus(status("finished", { capture_epoch: ownTerminal ? 1 : 2 }))
      loseReply()
      await stopped
      assert.equal(terminals, ownTerminal ? 1 : 0)
      assert.deepEqual(errors, ownTerminal ? [] : ["network_unknown"])
    } finally { capture.destroy() }
  }
})

test("credit updates arriving before their HTTP acknowledgements keep recording through a burst", async () => {
  const audio = audioEnvironment(), chunks: any[] = [], errors: string[] = []
  const pending = new Map<number, () => void>()
  const next = initial.map(c => ({ ...c, credit_id: c.credit_id + 8, sample_offset: c.sample_offset + 8 * 640 }))
  const capture = createMeetingContinuousCapture({
    meetingId: identity.meeting_id, captureId: identity.capture_id, epoch: 1, modelId: "medium", env: audio.env,
    onError: e => errors.push(e),
    request: async m => {
      if (m.type === "voice.stt.start") return status("capturing", { type: "voice.stt.partial", status: "receiving", credits: initial })
      if (m.type !== "voice.stt.chunk") return status("finished")
      chunks.push(m)
      const id = Number(m.credit_id)
      return new Promise(resolve => pending.set(id, () => {
        pending.delete(id)
        resolve(status("capturing", { credit_id: id, accepted_through: Number(m.sample_offset) + Number(m.frame_count) }))
      }))
    },
  })
  try {
    await capture.start()
    const input = samples(16 * 640)
    audio.push(input.subarray(0, 8 * 640))
    assert.equal(pending.size, 8)
    // The status stream has seen all eight server accepts. Every HTTP response is still in flight.
    capture.handleStatus(status("capturing", { credits: next }))
    audio.push(input.subarray(8 * 640))
    assert.deepEqual(errors, [])
    assert.equal(audio.stops, 0)
    for (let id = 8; id >= 1; id--) {
      pending.get(id)!()
      await new Promise(resolve => setTimeout(resolve, 0))
      assert.equal(pending.size, 8)
    }
    for (const reply of [...pending.values()]) reply()
    await capture.stop()
    assert.deepEqual(chunks.map(m => m.credit_id), Array.from({ length: 16 }, (_, i) => i + 1))
    const bytes = joined(chunks.map(m => Uint8Array.from(atob(m.data), c => c.charCodeAt(0))))
    const expected = new Uint8Array(input.length * 2), view = new DataView(expected.buffer)
    input.forEach((x, i) => view.setInt16(2 * i, Math.round(x < 0 ? x * 32768 : x * 32767), true))
    assert.deepEqual(bytes, expected)
    assert.deepEqual(errors, [])
  } finally { capture.destroy() }
})

test("Cancel before permission resolution stops late tracks and never sends voice.start/chunk/end", async () => {
  let resolve!: (s: any) => void
  const audio = audioEnvironment(new Promise(r => { resolve = r })), wire: any[] = []
  const capture = createMeetingContinuousCapture({ meetingId: identity.meeting_id, captureId: identity.capture_id, epoch: 1, modelId: "medium", env: audio.env,
    request: async m => { wire.push(m); return status("finished") } })
  const start = capture.start(); await capture.abort(); resolve(audio.stream); await start
  assert.equal(audio.stops, 1); assert.equal(audio.closes, 1)
  assert.deepEqual(wire.map(m => m.type), ["voice.stt.abort"])
})

test("Stop during a delayed credit preserves the already captured partial tail", async () => {
  const audio = audioEnvironment(), messages: any[] = []
  let release!: () => void
  const capture = createMeetingContinuousCapture({
    meetingId: identity.meeting_id, captureId: identity.capture_id, epoch: 1, modelId: "medium", env: audio.env,
    request: async m => {
      messages.push(m)
      if (m.type === "voice.stt.start") return status("capturing", { type: "voice.stt.partial", status: "receiving", credits: initial })
      if (m.type !== "voice.stt.chunk") return status("finished")
      if (m.credit_id === 8) await new Promise<void>(resolve => { release = resolve })
      return status("capturing", { credit_id: m.credit_id, accepted_through: Number(m.sample_offset) + Number(m.frame_count),
        credits: m.credit_id === 8 ? [{ credit_id: 9, sample_offset: 5120, max_frames: 640 }] : [] })
    },
  })
  try {
    await capture.start()
    const input = samples(5120 + 127)
    audio.push(input)
    const stopping = capture.stop()
    release()
    await stopping
    assert.equal(messages.at(-1).type, "voice.stt.end")
    assert.equal(messages.at(-1).stop_reason, "user_stop")
    assert.equal(messages.at(-1).final_sample_end, input.length)
    assert.equal(messages.at(-2).frame_count, 127)
  } finally { capture.destroy() }
})

test("missing credit buffers two seconds before transport_backpressure and emits the prefix that fits", () => {
  const blocks: any[] = [], sealed: any[] = []
  const encoder = new MeetingPcmEncoder(b => blocks.push(b), (end, reason) => sealed.push({ end, reason }))
  encoder.grant(initial.slice(0, 1))
  encoder.push(samples(641), 16000)
  encoder.push(samples(999), 16000)
  assert.deepEqual(sealed, [], "an immediate missing credit must not seal")
  assert.equal(blocks.length, 1)
  assert.equal(blocks[0].frame_count, 640)
  const buffered = [...samples(641).subarray(640), ...samples(999)]
  encoder.grant([{ credit_id: 2, sample_offset: 640, max_frames: 640 }])
  assert.equal(blocks.length, 2)
  assert.equal(blocks[1].frame_count, 640)
  const fitted = new Uint8Array(640 * 2), view = new DataView(fitted.buffer)
  buffered.slice(0, 640).forEach((sample, i) => view.setInt16(i * 2, Math.round(sample < 0 ? sample * 32768 : sample * 32767), true))
  assert.deepEqual(blocks[1].pcm, fitted)
  const rest = 32000 - (buffered.length - 640)
  encoder.push(samples(rest), 16000)
  assert.deepEqual(sealed, [], "exactly two seconds of backlog does not seal")
  encoder.push(samples(1), 16000)
  assert.deepEqual(sealed, [{ end: 1280, reason: "transport_backpressure" }])
})

test("worklet keeps a short input hole and seals only a gap of at least one second", () => {
  let Processor: any
  const posted: any[] = []
  const sandbox: any = { sampleRate: 16000, currentFrame: 0, Uint8Array, Float32Array, DataView,
    AudioWorkletProcessor: class { port = { onmessage: null as any, postMessage: (m: any) => posted.push(m) } },
    registerProcessor(_name: string, value: any) { Processor = value } }
  vm.runInNewContext(MEETING_PCM_WORKLET_JS, sandbox)
  const processor = new Processor()
  processor.port.onmessage({ data: { type: "init", credits: initial } })
  assert.equal(processor.process([[samples(128)]]), true)
  sandbox.currentFrame = 128 + 100
  assert.equal(processor.process([[samples(64)]]), true, "a hole shorter than one second continues")
  assert.equal(posted.some(m => m.type === "sealed"), false)
  sandbox.currentFrame = 128 + 100 + 64 + 16000
  assert.equal(processor.process([[samples(16)]]), false)
  assert.equal(posted.at(-1).type, "sealed")
  assert.equal(posted.at(-1).reason, "input_gap")
  assert.equal(posted.at(-1).end, 128 + 100 + 64)
  const blocks = posted.filter(m => m.type === "block")
  assert.equal(blocks.reduce((sum: number, block: any) => sum + block.frame_count, 0), 128 + 100 + 64)
})

test("script processor uses the same short-hole and one-second gap rule when a frame cursor exists", async () => {
  const audio = audioEnvironment(), wire: any[] = []
  const capture = createMeetingContinuousCapture({ meetingId: identity.meeting_id, captureId: identity.capture_id, epoch: 1, modelId: "medium", env: audio.env, request: async m => {
    wire.push(m)
    if (m.type === "voice.stt.start") return status("capturing", { type: "voice.stt.partial", status: "receiving", credits: initial })
    if (m.type === "voice.stt.chunk") return status("capturing", { credit_id: m.credit_id, accepted_through: Number(m.sample_offset) + Number(m.frame_count) })
    return status("draining")
  } })
  try {
    await capture.start()
    audio.push(samples(128), 0, 0)
    audio.push(samples(64), 0, 128 + 40)
    assert.equal(audio.stops, 0, "a short hole must not end the capture")
    audio.push(samples(16), 0, 128 + 40 + 64 + 16000)
    await capture.stop()
    assert.equal(wire.at(-1).type, "voice.stt.end")
    assert.equal(wire.at(-1).stop_reason, "input_gap")
    assert.equal(wire.at(-1).final_sample_end, 128 + 40 + 64)
  } finally { capture.destroy() }
})

test("retiring and cleanup_pending end the capture even if failed has not arrived", async () => {
  for (const terminal of [{ phase: "retiring" }, { phase: "canceling", code: "cleanup_pending" }]) {
    const audio = audioEnvironment()
    let ends = 0
    const capture = createMeetingContinuousCapture({ meetingId: identity.meeting_id, captureId: identity.capture_id, epoch: 1, modelId: "medium", env: audio.env,
      onEnd: () => ends++, request: async m => m.type === "voice.stt.start"
        ? status("capturing", { type: "voice.stt.partial", status: "receiving", credits: initial })
        : status("draining") })
    try {
      await capture.start()
      capture.handleStatus(status(terminal.phase, { credits: [], ...(terminal.code ? { code: terminal.code } : {}) }))
      assert.equal(ends, 1)
    } finally { capture.destroy() }
  }
})

// Recorded native Chrome153 fallback: full1024-frame input callbacks at48k arrive
// about20ms apart while OUTPUT playbackTime jumps5.333ms. It is not an input cursor.
test("actual ScriptProcessor preserves identical valid PCM across the recorded native output timestamp jump", async () => {
  const audio = audioEnvironment(undefined, 48000), wire: any[] = []
  const capture = createMeetingContinuousCapture({ meetingId: identity.meeting_id, captureId: identity.capture_id, epoch: 1, modelId: "medium", env: audio.env, request: async m => {
    wire.push(m)
    if (m.type === "voice.stt.start") return status("capturing", { type: "voice.stt.partial", status: "receiving", credits: initial })
    if (m.type === "voice.stt.chunk") return status("capturing", { credit_id: m.credit_id, accepted_through: Number(m.sample_offset) + Number(m.frame_count) })
    return status("draining")
  } })
  try {
    await capture.start()
    const input = samples(2048)
    audio.push(input.subarray(0, 1024), 0.4533333333333333)
    audio.push(input.subarray(1024), 0.48)
    assert.equal(audio.stops, 0, "native output scheduling metadata cannot manufacture an input gap")
    await capture.stop()
    const chunks = wire.filter(m => m.type === "voice.stt.chunk")
    assert.deepEqual(joined(chunks.map(m => Uint8Array.from(atob(m.data), value => value.charCodeAt(0)))), encode(input, 48000, []).pcm)
    assert.equal(wire.at(-1).stop_reason, "user_stop")
    assert.equal(wire.at(-1).final_sample_end, encode(input, 48000, []).seals[0].end)
    assert.equal(audio.stops, 1); assert.equal(audio.closes, 1)
  } finally { capture.destroy() }
})

test("real track end/mute, context suspension and the original10s callback-idle guard still stop admission", async () => {
  const originalSet = globalThis.setTimeout, originalClear = globalThis.clearTimeout
  const idleTimers = new Map<number, () => void>(); let next = 10000000
  globalThis.setTimeout = ((handler: any, ms?: number, ...args: any[]) => {
    if (ms === 10000) { const id = ++next; idleTimers.set(id, () => handler(...args)); return id }
    return originalSet(handler, ms, ...args)
  }) as typeof setTimeout
  globalThis.clearTimeout = ((id: number | undefined) => { if (id !== undefined && idleTimers.has(id)) idleTimers.delete(id); else originalClear(id) }) as typeof clearTimeout
  try {
    for (const cause of ["mute", "ended", "suspended", "idle"] as const) {
      const audio = audioEnvironment(), wire: any[] = []
      const capture = createMeetingContinuousCapture({ meetingId: identity.meeting_id, captureId: identity.capture_id, epoch: 1, modelId: "medium", env: audio.env, request: async m => {
        wire.push(m)
        if (m.type === "voice.stt.start") return status("capturing", { type: "voice.stt.partial", status: "receiving", credits: initial })
        return status("draining")
      } })
      try {
        await capture.start(); assert.equal(audio.stops, 0)
        if (cause === "mute") audio.track.onmute()
        if (cause === "ended") audio.track.onended()
        if (cause === "suspended") { audio.context.state = "suspended"; audio.context.onstatechange() }
        if (cause === "idle") { assert.equal(idleTimers.size, 1, "actual timer remains exactly10000ms"); [...idleTimers.values()][0]() }
        await capture.stop()
        assert.equal(audio.stops, 1); assert.equal(audio.closes, 1)
        assert.equal(wire.at(-1).type, "voice.stt.end")
        assert.equal(wire.at(-1).stop_reason, cause === "ended" ? "permission_revoked" : cause === "suspended" ? "suspended" : "input_gap")
        assert.equal(wire.filter(m => m.type === "voice.stt.chunk").length, 0)
      } finally { capture.destroy() }
    }
  } finally { globalThis.setTimeout = originalSet; globalThis.clearTimeout = originalClear }
})

for (const delay of [500, 1500]) {
  test(`#878 microphone opens during ${delay}ms start ACK wait and forwards exact first samples`, async () => {
    const audio = audioEnvironment(), sent: any[] = []
    const capture = createMeetingContinuousCapture({ meetingId: identity.meeting_id, captureId: identity.capture_id, epoch: 1, modelId: "small", env: audio.env,
      request: async m => {
        sent.push(m)
        if (m.type === "voice.stt.start") {
          await new Promise(resolve => setTimeout(resolve, delay))
          return status("capturing", { type: "voice.stt.partial", status: "receiving", credits: initial })
        }
        if (m.type === "voice.stt.chunk") return status("capturing", { credit_id: m.credit_id, accepted_through: Number(m.sample_offset) + Number(m.frame_count),
          credits: [{ credit_id: Number(m.credit_id) + 8, sample_offset: (Number(m.credit_id) + 7) * 640, max_frames: 640 }] })
        return status("finished")
      } })
    try {
      const starting = capture.start()
      await new Promise(resolve => setTimeout(resolve, 2))
      const input = samples(delay * 16)
      audio.push(input)
      assert.equal(sent.filter(m => m.type === "voice.stt.chunk").length, 0)
      await starting
      await new Promise(resolve => setTimeout(resolve, 10))
      await capture.stop()
      const expected = new Uint8Array(input.length * 2)
      input.forEach((s, i) => new DataView(expected.buffer).setInt16(2 * i, Math.round(s < 0 ? s * 32768 : s * 32767), true))
      assert.deepEqual(joined(sent.filter(m => m.type === "voice.stt.chunk").map(m => Uint8Array.from(atob(m.data), c => c.charCodeAt(0)))), expected)
    } finally { capture.destroy() }
  })
}

test("#878 startup overflow drains exactly the two-second prefix and excludes all later samples", () => {
  const received: Uint8Array[] = [], reasons: string[] = []
  let stopped = 0
  const encoder = new MeetingPcmEncoder(b => received.push(b.pcm), (_, reason) => reasons.push(reason), () => stopped++)
  const input = samples(32127)
  encoder.push(input, 16000)
  assert.equal(stopped, 1)
  assert.equal(received.length, 0)
  encoder.push(samples(640), 16000)
  for (let i = 0; i < 50; i++) encoder.grant([{ credit_id: i + 1, sample_offset: i * 640, max_frames: 640 }])
  assert.deepEqual(reasons, ["startup_timeout"])
  const reference = new Uint8Array(64000), view = new DataView(reference.buffer)
  input.subarray(0, 32000).forEach((s, i) => view.setInt16(i * 2, Math.round(s < 0 ? s * 32768 : s * 32767), true))
  assert.deepEqual(joined(received), reference)
})

test("#878 a late start ACK after cancellation cannot send buffered audio", async () => {
  const audio = audioEnvironment(), wire: any[] = []
  let ready!: (s: unknown) => void, cancelled!: (s: unknown) => void
  const capture = createMeetingContinuousCapture({ meetingId: identity.meeting_id, captureId: identity.capture_id, epoch: 1, modelId: "small", env: audio.env,
    request: async m => {
      wire.push(m)
      if (m.type === "voice.stt.start") return new Promise(r => { ready = r })
      return new Promise(r => { cancelled = r })
    } })
  const starting = capture.start()
  await new Promise(resolve => setTimeout(resolve, 0))
  audio.push(samples(640))
  const aborting = capture.abort()
  ready(status("capturing", { type: "voice.stt.partial", status: "receiving", credits: initial }))
  await starting
  assert.deepEqual(wire.map(m => m.type), ["voice.stt.start", "voice.stt.abort"])
  cancelled(status("finished")); await aborting
})
