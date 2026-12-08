/**
 * Path B M1 Task 6 — local-stt-adapter unit tests (mock send / onMessage).
 * Does not require real gUM; injects capture via module surface + WS mocks.
 */
import test from "node:test"
import assert from "node:assert/strict"
import {
  createLocalSttAdapter,
  uint8ToBase64,
} from "../src/sidepanel/voice/local-stt-adapter"
import { createSttAdapter } from "../src/sidepanel/voice/stt-engine"
import { splitIntoChunks } from "../src/sidepanel/voice/pcm-encode"
import { LOCAL_STT_MAX_CHUNK_RAW_BYTES } from "../src/sidepanel/voice/local-stt-detect"

// --- pure helpers -------------------------------------------------------------

test("uint8ToBase64 round-trips ASCII", () => {
  const u8 = new Uint8Array([72, 105]) // Hi
  const b64 = uint8ToBase64(u8)
  assert.equal(b64, "SGk=")
  // decode base64 without Node Buffer (tsconfig.tests has no @types/node)
  const bin = atob(b64)
  assert.equal(bin, "Hi")
})

test("splitIntoChunks used for voice.stt.chunk size", () => {
  const data = new Uint8Array(LOCAL_STT_MAX_CHUNK_RAW_BYTES + 10)
  data.fill(1)
  const chunks = splitIntoChunks(data, LOCAL_STT_MAX_CHUNK_RAW_BYTES)
  assert.equal(chunks.length, 2)
  assert.equal(chunks[0]!.length, LOCAL_STT_MAX_CHUNK_RAW_BYTES)
  assert.equal(chunks[1]!.length, 10)
})

// --- adapter with mocked capture ----------------------------------------------

test("local adapter: abort after start sends voice.stt.abort and fires onError/onEnd", async () => {
  const sent: any[] = []
  let errCount = 0
  let endCount = 0
  const adapter = createLocalSttAdapter(
    {
      onStart: () => {},
      onResult: () => {},
      onError: (code) => {
        errCount++
        assert.equal(code, "aborted")
      },
      onEnd: () => {
        endCount++
      },
    },
    {
      send: (msg) => sent.push(msg),
      onMessage: () => () => {},
      modelId: "medium",
      startCapture: async () => ({
        stop: async () => new Uint8Array([1, 2, 3]),
        abort: () => {},
      }),
    },
  )

  adapter.start({ sessionId: "sess-abort", modelId: "small", lang: "zh-CN" })
  await new Promise((r) => setTimeout(r, 15))
  adapter.abort()
  assert.equal(errCount, 1)
  assert.equal(endCount, 1)
  assert.ok(sent.some((m) => m.type === "voice.stt.abort" && m.sessionId === "sess-abort"))
  adapter.destroy()
})

test("local adapter: voice.stt.error maps to onError + onEnd", async () => {
  const inbox: { emit?: (m: any) => void } = {}
  const events: string[] = []
  const adapter = createLocalSttAdapter(
    {
      onStart: () => events.push("start"),
      onResult: () => events.push("result"),
      onError: (c) => events.push(`error:${c}`),
      onEnd: () => events.push("end"),
    },
    {
      send: () => {},
      onMessage: (h) => {
        inbox.emit = h
        return () => {
          inbox.emit = undefined
        }
      },
      modelId: "medium",
      startCapture: async () => ({
        stop: async () => new Uint8Array([9, 9]),
        abort: () => {},
      }),
    },
  )

  adapter.start({ sessionId: "err-1", modelId: "medium" })
  await new Promise((r) => setTimeout(r, 15))
  inbox.emit?.({
    type: "voice.stt.error",
    v: 1,
    sessionId: "err-1",
    code: "infer_timeout",
    message: "timeout",
  })
  await new Promise((r) => setTimeout(r, 5))

  assert.ok(events.includes("error:infer_timeout"))
  assert.ok(events.includes("end"))
  assert.ok(!events.includes("result"))
  adapter.destroy()
})

test("createSttAdapter factory: browser null without SpeechRecognition; local needs deps", () => {
  const handlers = {
    onStart: () => {},
    onResult: () => {},
    onError: () => {},
    onEnd: () => {},
  }
  // Node has no SpeechRecognition
  const browser = createSttAdapter("browser", { handlers })
  assert.equal(browser, null)

  const localMissing = createSttAdapter("local", { handlers })
  assert.equal(localMissing, null)

  const local = createSttAdapter("local", {
    handlers,
    local: {
      send: () => {},
      onMessage: () => () => {},
      modelId: "medium",
    },
  })
  assert.ok(local)
  assert.equal(typeof local!.start, "function")
  assert.equal(typeof local!.stop, "function")
  assert.equal(typeof local!.abort, "function")
  assert.equal(typeof local!.destroy, "function")
  local!.destroy()
})

test("local adapter: missing sessionId on start → session_busy error", () => {
  const events: string[] = []
  const adapter = createLocalSttAdapter(
    {
      onStart: () => events.push("start"),
      onResult: () => {},
      onError: (c) => events.push(`error:${c}`),
      onEnd: () => events.push("end"),
    },
    {
      send: () => {},
      onMessage: () => () => {},
      modelId: "medium",
    },
  )
  // start with bare lang string (no sessionId)
  adapter.start("zh-CN")
  assert.ok(events.includes("error:session_busy"))
  assert.ok(events.includes("end"))
  adapter.destroy()
})

test("external adapter start omits the local 45s maxMs and privacy_ack_v2", async () => {
  const sent: Array<Record<string, unknown>> = []
  const adapter = createLocalSttAdapter(
    {
      onStart: () => {},
      onResult: () => {},
      onError: () => {},
      onEnd: () => {},
    },
    {
      send: (msg) => sent.push(msg),
      onMessage: () => () => {},
      engineKind: "external",
      readExternalPrivacyAck: async () => true,
      pendingTimeoutMs: 190_000,
      startCapture: async () => ({
        stop: async () => {
          const wav = new Uint8Array(48)
          wav[0] = 0x52
          wav[1] = 0x49
          wav[2] = 0x46
          wav[3] = 0x46
          return wav
        },
        abort: () => {},
      }),
    },
  )
  adapter.start({ sessionId: "ext-ui", lang: "en-US", hardCapMs: 120_000, externalTarget: { isCurrent: () => true } })
  await new Promise((r) => setTimeout(r, 20))
  adapter.stop()
  await new Promise((r) => setTimeout(r, 20))
  const start = sent.find((m) => m.type === "voice.stt.start")
  assert.ok(start)
  assert.equal(start!.engine, "external")
  assert.equal(start!.lang, "en")
  assert.equal(start!.privacy_ack_external_v1, true)
  assert.equal("external_target_identity" in start!, false, "older Companion destination verified locally")
  assert.equal("maxMs" in start!, false)
  assert.equal("privacy_ack_v2" in start!, false)
  assert.equal("modelId" in start!, false)
  const chunk = sent.find((m) => m.type === "voice.stt.chunk")
  assert.equal(typeof chunk?.data, "string")
  assert.equal(atob(String(chunk?.data)).length, 4)
  adapter.destroy()
})

test("external recording does not open capture or send when the latest grant is missing", async () => {
  const sent: Array<Record<string, unknown>> = []
  const errors: string[] = []
  let captures = 0
  let ended!: () => void
  const finished = new Promise<void>((resolve) => { ended = resolve })
  const adapter = createLocalSttAdapter(
    { onStart() {}, onResult() {}, onError: (code) => errors.push(code), onEnd: ended },
    {
      send: (msg) => sent.push(msg),
      onMessage: () => () => {},
      engineKind: "external",
      readExternalPrivacyAck: async () => false,
      startCapture: async () => {
        captures += 1
        return { stop: async () => new Uint8Array(), abort() {} }
      },
    },
  )
  adapter.start({ sessionId: "ext-no-ack", lang: "zh-CN", externalTarget: { isCurrent: () => true } })
  await finished
  adapter.destroy()
  assert.deepEqual(errors, ["need_privacy_ack"])
  assert.equal(captures, 0)
  assert.deepEqual(sent, [])
})

test("revoking the external grant before upload sends no audio", async () => {
  let granted = true
  const sent: Array<Record<string, unknown>> = []
  const errors: string[] = []
  let started!: () => void
  let ended!: () => void
  const recording = new Promise<void>((resolve) => { started = resolve })
  const finished = new Promise<void>((resolve) => { ended = resolve })
  const adapter = createLocalSttAdapter(
    { onStart: started, onResult() {}, onError: (code) => errors.push(code), onEnd: ended },
    {
      send: (msg) => sent.push(msg),
      onMessage: () => () => {},
      engineKind: "external",
      readExternalPrivacyAck: async () => granted,
      startCapture: async () => ({ stop: async () => Uint8Array.of(1, 2, 3, 4), abort() {} }),
    },
  )
  adapter.start({ sessionId: "ext-revoke", externalTarget: { isCurrent: () => true } })
  await recording
  granted = false
  adapter.stop()
  await finished
  adapter.destroy()
  assert.deepEqual(errors, ["need_privacy_ack"])
  assert.deepEqual(sent.filter((msg) => msg.type === "voice.stt.start" || msg.type === "voice.stt.chunk" || msg.type === "voice.stt.end"), [])
})

test("cancel during external recording says audio was not sent", async () => {
  const sent: Array<Record<string, unknown>> = []
  const errors: string[] = []
  let started!: () => void
  const recording = new Promise<void>((resolve) => { started = resolve })
  const adapter = createLocalSttAdapter(
    { onStart: started, onResult() {}, onError: (code) => errors.push(code), onEnd() {} },
    {
      send: (msg) => sent.push(msg),
      onMessage: () => () => {},
      engineKind: "external",
      readExternalPrivacyAck: async () => true,
      startCapture: async () => ({ stop: async () => Uint8Array.of(1, 2), abort() {} }),
    },
  )
  adapter.start({ sessionId: "ext-rec-cancel", externalTarget: { isCurrent: () => true } })
  await recording
  adapter.abort()
  adapter.destroy()
  assert.deepEqual(errors, ["aborted"])
  assert.deepEqual(sent.filter((msg) => msg.type === "voice.stt.start" || msg.type === "voice.stt.chunk" || msg.type === "voice.stt.end"), [])
})

test("cancel after external end says audio may have arrived and drops a late result", async () => {
  const sent: Array<Record<string, unknown>> = []
  const errors: string[] = []
  const results: string[] = []
  let onWs: (msg: Record<string, unknown>) => void = () => {}
  let started!: () => void
  const recording = new Promise<void>((resolve) => { started = resolve })
  const adapter = createLocalSttAdapter(
    {
      onStart: started,
      onEnd() {},
      onError: (code) => errors.push(code),
      onResult: (result) => results.push(result.finalChunk),
    },
    {
      send: (msg) => sent.push(msg),
      onMessage: (handler) => { onWs = handler; return () => {} },
      engineKind: "external",
      readExternalPrivacyAck: async () => true,
      startCapture: async () => ({
        stop: async () => {
          const wav = new Uint8Array(48)
          wav[0] = 0x52
          wav[1] = 0x49
          wav[2] = 0x46
          wav[3] = 0x46
          return wav
        },
        abort() {},
      }),
    },
  )
  adapter.start({ sessionId: "ext-sent-cancel", externalTarget: { isCurrent: () => true } })
  await recording
  adapter.stop()
  for (let i = 0; i < 20 && !sent.some((msg) => msg.type === "voice.stt.end"); i += 1) await Promise.resolve()
  const end = sent.find((msg) => msg.type === "voice.stt.end")
  assert.ok(end)
  adapter.abort()
  onWs({ type: "voice.stt.result", sessionId: end!.sessionId, text: "迟到" })
  adapter.destroy()
  assert.deepEqual(results, [])
  assert.ok(errors.includes("external_cancel_sent"))
  assert.equal(errors.includes("aborted"), false)
})

for (const change of ["during recording", "during busy retry", "server rejected", "no change"] as const) {
  test(`external chat recording keeps the recipient chosen at capture start: ${change}`, async () => {
    const first = "a".repeat(64)
    const second = "b".repeat(64)
    let current = first
    const sent: Array<Record<string, unknown>> = []
    const errors: string[] = []
    const results: string[] = []
    let onWs: (msg: Record<string, unknown>) => void = () => {}
    let started!: () => void
    let ended!: () => void
    const recording = new Promise<void>(resolve => { started = resolve })
    const finished = new Promise<void>(resolve => { ended = resolve })
    const adapter = createSttAdapter("external", {
      handlers: { onStart: started, onEnd: ended, onError: code => errors.push(code), onResult: result => results.push(result.finalChunk) },
      local: {
        onMessage: handler => { onWs = handler; return () => {} },
        readExternalPrivacyAck: async () => true,
        startCapture: async () => ({ stop: async () => Uint8Array.of(3, 4), abort() {} }),
        pendingTimeoutMs: 1_000,
        send: msg => {
          sent.push(msg)
          if (msg.type === "voice.stt.abort" && change === "during busy retry") current = second
          if (msg.type !== "voice.stt.end") return
          const { sessionId } = msg
          if (sessionId === "captured") {
            const code = change === "server rejected" ? "external_configuration_changed" : "session_busy"
            onWs({ type: "voice.stt.error", sessionId, code })
          } else {
            onWs({ type: "voice.stt.result", sessionId, text: "test" })
          }
        },
      },
    })!
    adapter.start({ sessionId: "captured", externalTarget: { identity: first, isCurrent: () => current === first } })
    await recording
    if (change === "during recording") current = second
    adapter.stop()
    await finished
    adapter.destroy()
    const starts = sent.filter(msg => msg.type === "voice.stt.start")
    const uploads = sent.filter(msg => msg.type === "voice.stt.chunk")
    const attempts = change === "during recording" ? 0 : change === "no change" ? 2 : 1
    assert.deepEqual(starts.map(msg => msg.external_target_identity), Array(attempts).fill(first))
    assert.equal(uploads.length, attempts)
    assert.deepEqual(errors, change === "no change" ? [] : ["external_configuration_changed"])
    assert.deepEqual(results, change === "no change" ? ["test"] : [])
  })
}

function wait(ms = 30) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

test("classic and external chat capture report a missing device once and do not open another", async () => {
  const originalChrome = (globalThis as { chrome?: unknown }).chrome
  let writes = 0
  ;(globalThis as { chrome?: unknown }).chrome = {
    storage: { local: { set: async () => { writes += 1 } } },
  }
  try {
    for (const engineKind of [undefined, "external"] as const) {
      const errors: string[] = []
      let opens = 0
      const adapter = createLocalSttAdapter(
        {
          onStart() {},
          onResult() {},
          onError(code) { errors.push(code) },
          onEnd() {},
        },
        {
          send() {},
          onMessage: () => () => {},
          modelId: "small",
          ...(engineKind ? { engineKind, readExternalPrivacyAck: async () => true } : {}),
          startCapture: async () => {
            opens += 1
            throw new DOMException("", "OverconstrainedError")
          },
        },
      )
      adapter.start({
        sessionId: engineKind ?? "local",
        modelId: "small",
        ...(engineKind ? { externalTarget: { isCurrent: () => true } } : {}),
      })
      await wait()
      adapter.destroy()
      assert.deepEqual(errors, ["microphone-missing"])
      assert.equal(opens, 1)
    }
    assert.equal(writes, 0)
  } finally {
    ;(globalThis as { chrome?: unknown }).chrome = originalChrome
  }
})

test("streaming and continuous capture distinguish authorization from a missing device", async () => {
  const streaming: string[] = []
  let streamOpens = 0
  const stream = createLocalSttAdapter(
    {
      onStart() {},
      onResult() {},
      onError(code) { streaming.push(code) },
      onEnd() {},
    },
    {
      send() {},
      onMessage: () => () => {},
      modelId: "small",
      startPcmStreamCapture: async () => {
        streamOpens += 1
        throw new DOMException("", "NotAllowedError")
      },
    },
  )
  stream.start({ sessionId: "stream", modelId: "small", mode: "continuous", streamPartial: true, segmentMs: 200 })
  await wait()
  stream.destroy()
  assert.deepEqual(streaming, ["not-allowed"])
  assert.equal(streamOpens, 1)

  const continuous: string[] = []
  let segmentOpens = 0
  const segments = createLocalSttAdapter(
    {
      onStart() {},
      onResult() {},
      onError(code) { continuous.push(code) },
      onEnd() {},
    },
    {
      send() {},
      onMessage: () => () => {},
      modelId: "small",
      startCapture: async () => {
        segmentOpens += 1
        throw new DOMException("", "NotFoundError")
      },
    },
  )
  segments.start({ sessionId: "segments", modelId: "small", mode: "continuous", segmentMs: 200 })
  await wait()
  segments.destroy()
  assert.deepEqual(continuous, ["microphone-missing"])
  assert.equal(segmentOpens, 1)
})

test("a busy device while stopping classic capture stays an occupation error", async () => {
  const errors: string[] = []
  const adapter = createLocalSttAdapter(
    {
      onStart() {},
      onResult() {},
      onError(code) { errors.push(code) },
      onEnd() {},
    },
    {
      send() {},
      onMessage: () => () => {},
      modelId: "small",
      startCapture: async () => ({
        stop: async () => { throw new DOMException("", "NotReadableError") },
        abort() {},
      }),
    },
  )
  adapter.start({ sessionId: "stop-busy", modelId: "small" })
  await wait()
  adapter.stop()
  await wait()
  assert.deepEqual(errors, ["microphone-busy"])
  adapter.destroy()
})
