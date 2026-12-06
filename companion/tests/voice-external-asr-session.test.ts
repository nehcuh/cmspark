import assert from "node:assert/strict"
import { existsSync, readFileSync, readdirSync, statSync, truncateSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { externalStateView, type VoiceExternalConfig } from "../src/voice/external-asr-config"
import { createExternalAsrSession } from "../src/voice/external-asr-session"

const external = {
  style: "deepseek" as const,
  baseUrl: "",
  model: "whisper-1",
  apiKey: "secret",
  maxDurationMs: 120000,
  maxBytes: 8388608,
  requestTimeoutMs: 180000,
}

function session(fetchImpl: (...args: any[]) => any, now: () => number) {
  return createExternalAsrSession({
    now,
    fetchImpl,
    config: () => ({ sttEngine: "external", external }),
  })
}

test("chat recording target remains bound before upload and across DNS, including for older clients", async () => {
  const first: VoiceExternalConfig = { ...external, style: "openai", baseUrl: "https://first.example.test/v1", model: "fixture-asr" }
  const replacement = { ...first, baseUrl: "https://next.example.test/v1", apiKey: "new-service-key" }
  let config = { sttEngine: "external" as const, external: first }
  const capturedIdentity = externalStateView(config).targetIdentity
  assert.match(capturedIdentity, /^[0-9a-f]{64}$/)
  const posts: string[] = []
  let changeDuringDns = false
  const service = createExternalAsrSession({
    now: () => 0,
    config: () => config,
    lookup: async () => {
      if (changeDuringDns) config = { ...config, external: replacement }
      return [{ address: "1.1.1.1", family: 4 }]
    },
    fetchImpl: async (url) => {
      posts.push(url)
      return { status: 200, json: async () => ({ text: "test" }) }
    },
  })
  const sessionId = "target-bound"
  const start = { sessionId, privacyAckExternalV1: true, targetIdentity: capturedIdentity }
  config = { ...config, external: replacement }
  assert.deepEqual(service.start(start), { ok: false, code: "external_configuration_changed" })

  // Older extensions begin their server session without a browser-side identity.
  // The server still freezes their target before accepting any audio.
  config = { ...config, external: first }
  assert.equal(service.start({ sessionId, privacyAckExternalV1: true }).ok, true)
  service.chunk({ sessionId, seq: 0, pcm: Uint8Array.of(1, 2) })
  config = { ...config, external: { ...first, apiKey: "different-account" } }
  const stopped = { ok: false, sent: false, code: "external_configuration_changed" }
  assert.deepEqual(await service.end(sessionId, 1), stopped)
  assert.equal(service.owns(sessionId), false)

  config = { ...config, external: first }
  assert.equal(service.start(start).ok, true)
  service.chunk({ sessionId, seq: 0, pcm: Uint8Array.of(1, 2) })
  changeDuringDns = true
  assert.deepEqual(await service.end(sessionId, 1), stopped)
  assert.deepEqual(posts, [])

  changeDuringDns = false
  config = { ...config, external: { ...first, baseUrl: "https://FIRST.example.test:443/v1/audio/transcriptions/" } }
  assert.equal(service.start(start).ok, true)
  service.chunk({ sessionId, seq: 0, pcm: Uint8Array.of(1, 2) })
  assert.deepEqual(await service.end(sessionId, 1), { ok: true, sent: true, text: "test" })
  assert.deepEqual(posts, ["https://first.example.test/v1/audio/transcriptions"])
})

test("abort before end does not fetch", async () => {
  let calls = 0
  const s = session(async () => { calls += 1; return { status: 200, json: async () => ({ text: "x" }) } }, () => 0)
  assert.equal(s.start({ sessionId: "s", privacyAckExternalV1: true }).ok, true)
  s.chunk({ sessionId: "s", seq: 0, pcm: Uint8Array.of(0, 0) })
  const aborted = s.abort("s")
  assert.equal(aborted.sent, false)
  assert.equal(calls, 0)
})

test("15000ms without a chunk does not upload", async () => {
  let calls = 0
  let t = 0
  const s = session(async () => { calls += 1; return { status: 200, json: async () => ({ text: "x" }) } }, () => t)
  s.start({ sessionId: "s", privacyAckExternalV1: true })
  s.chunk({ sessionId: "s", seq: 0, pcm: Uint8Array.of(0, 0) })
  t = 15000
  const ended = await s.end("s", 1)
  assert.equal(ended.sent, false)
  assert.equal(calls, 0)
})

test("3840044 bytes are accepted and posted once", async () => {
  let calls = 0
  let posted = 0
  const s = session(async (_url: string, init: { body: FormData }) => {
    calls += 1
    const file = init.body.get("file") as Blob
    posted = file.size
    return { status: 200, json: async () => ({ text: "好" }) }
  }, () => 0)
  s.start({ sessionId: "s", privacyAckExternalV1: true })
  const pcm = 120 * 32000
  const chunk = 256 * 1024
  let seq = 0
  for (let off = 0; off < pcm; off += chunk) {
    const n = Math.min(chunk, pcm - off)
    const part = s.chunk({ sessionId: "s", seq, pcm: new Uint8Array(n) })
    assert.equal(part.ok, true)
    assert.ok(n <= chunk)
    seq += 1
  }
  const ended = await s.end("s", seq)
  assert.equal(calls, 1)
  assert.equal(posted, 44 + pcm)
  assert.equal(posted, 3840044)
  assert.equal(ended.ok && ended.text, "好")
})

test("ordered multi-chunk audio is assembled in seq order and posted once", async () => {
  let calls = 0
  let posted: Buffer | undefined
  const s = session(async (_url: string, init: { body: FormData }) => {
    calls += 1
    posted = Buffer.from(await (init.body.get("file") as Blob).arrayBuffer())
    return { status: 200, json: async () => ({ text: "顺" }) }
  }, () => 0)
  assert.equal(s.start({ sessionId: "ordered-1", privacyAckExternalV1: true }).ok, true)
  const parts = [Uint8Array.of(1, 2), Uint8Array.of(3, 4), Uint8Array.of(5, 6)]
  for (const [seq, pcm] of parts.entries()) {
    assert.deepEqual(s.chunk({ sessionId: "ordered-1", seq, pcm }), { ok: true })
  }
  assert.deepEqual(readFileSync(pcmPathFor("ordered-1")), Buffer.from([1, 2, 3, 4, 5, 6]))
  const ended = await s.end("ordered-1", parts.length)
  assert.equal(ended.ok && ended.text, "顺")
  assert.equal(calls, 1)
  assert.deepEqual(posted?.subarray(44), Buffer.from([1, 2, 3, 4, 5, 6]))
})

test("chunks start at seq 0 and a skipped seq is a gap that writes nothing", async () => {
  let calls = 0
  let posted: Buffer | undefined
  const s = session(async (_url: string, init: { body: FormData }) => {
    calls += 1
    posted = Buffer.from(await (init.body.get("file") as Blob).arrayBuffer())
    return { status: 200, json: async () => ({ text: "补" }) }
  }, () => 0)
  assert.equal(s.start({ sessionId: "seq-gap-1", privacyAckExternalV1: true }).ok, true)
  const pcmPath = pcmPathFor("seq-gap-1")
  // The first chunk must be seq 0.
  assert.deepEqual(s.chunk({ sessionId: "seq-gap-1", seq: 1, pcm: Uint8Array.of(9, 9) }), { ok: false, code: "seq_gap" })
  assert.deepEqual(s.chunk({ sessionId: "seq-gap-1", seq: -1, pcm: Uint8Array.of(9, 9) }), { ok: false, code: "seq_gap" })
  assert.deepEqual(s.chunk({ sessionId: "seq-gap-1", seq: 0.5, pcm: Uint8Array.of(9, 9) }), { ok: false, code: "seq_gap" })
  assert.equal(statSync(pcmPath).size, 0)
  assert.deepEqual(s.chunk({ sessionId: "seq-gap-1", seq: 0, pcm: Uint8Array.of(1, 2) }), { ok: true })
  // A chunk ahead of the expected seq is rejected; the expected seq still works afterwards.
  assert.deepEqual(s.chunk({ sessionId: "seq-gap-1", seq: 2, pcm: Uint8Array.of(9, 9) }), { ok: false, code: "seq_gap" })
  assert.deepEqual(readFileSync(pcmPath), Buffer.from([1, 2]))
  assert.deepEqual(s.chunk({ sessionId: "seq-gap-1", seq: 1, pcm: Uint8Array.of(3, 4) }), { ok: true })
  assert.deepEqual(s.chunk({ sessionId: "seq-gap-1", seq: 2, pcm: Uint8Array.of(5, 6) }), { ok: true })
  assert.deepEqual(readFileSync(pcmPath), Buffer.from([1, 2, 3, 4, 5, 6]))
  const ended = await s.end("seq-gap-1", 3)
  assert.equal(ended.ok && ended.text, "补")
  assert.equal(calls, 1)
  assert.deepEqual(posted?.subarray(44), Buffer.from([1, 2, 3, 4, 5, 6]))
})

test("a duplicate seq is rejected and cannot overwrite or extend accepted audio", async () => {
  let calls = 0
  let posted: Buffer | undefined
  const s = session(async (_url: string, init: { body: FormData }) => {
    calls += 1
    posted = Buffer.from(await (init.body.get("file") as Blob).arrayBuffer())
    return { status: 200, json: async () => ({ text: "一" }) }
  }, () => 0)
  assert.equal(s.start({ sessionId: "seq-duplicate-1", privacyAckExternalV1: true }).ok, true)
  const pcmPath = pcmPathFor("seq-duplicate-1")
  assert.deepEqual(s.chunk({ sessionId: "seq-duplicate-1", seq: 0, pcm: Uint8Array.of(1, 2) }), { ok: true })
  assert.deepEqual(s.chunk({ sessionId: "seq-duplicate-1", seq: 1, pcm: Uint8Array.of(3, 4) }), { ok: true })
  // Re-sending an accepted seq (same or different bytes) is rejected and writes nothing.
  assert.deepEqual(s.chunk({ sessionId: "seq-duplicate-1", seq: 0, pcm: Uint8Array.of(1, 2) }), { ok: false, code: "seq_duplicate" })
  assert.deepEqual(s.chunk({ sessionId: "seq-duplicate-1", seq: 1, pcm: Uint8Array.of(9, 9, 9, 9) }), { ok: false, code: "seq_duplicate" })
  assert.deepEqual(readFileSync(pcmPath), Buffer.from([1, 2, 3, 4]))
  // The rejected duplicates do not count: totalSeq is the number of accepted chunks.
  assert.deepEqual(s.chunk({ sessionId: "seq-duplicate-1", seq: 2, pcm: Uint8Array.of(5, 6) }), { ok: true })
  const ended = await s.end("seq-duplicate-1", 3)
  assert.equal(ended.ok && ended.text, "一")
  assert.equal(calls, 1)
  assert.deepEqual(posted?.subarray(44), Buffer.from([1, 2, 3, 4, 5, 6]))
})

test("end rejects a totalSeq that differs from the accepted chunk count before reading or uploading", async () => {
  let calls = 0
  let reads = 0
  const s = createExternalAsrSession({
    now: () => 0,
    config: () => ({ sttEngine: "external", external }),
    readFile: (path) => { reads += 1; return readFileSync(path) },
    fetchImpl: async () => {
      calls += 1
      return { status: 200, json: async () => ({ text: "不该上传" }) }
    },
  })
  assert.equal(s.start({ sessionId: "total-seq-1", privacyAckExternalV1: true }).ok, true)
  assert.deepEqual(s.chunk({ sessionId: "total-seq-1", seq: 0, pcm: Uint8Array.of(1, 2) }), { ok: true })
  assert.deepEqual(s.chunk({ sessionId: "total-seq-1", seq: 1, pcm: Uint8Array.of(3, 4) }), { ok: true })
  const pcmPath = pcmPathFor("total-seq-1")
  // Too low: the client claims fewer chunks than were accepted.
  assert.deepEqual(await s.end("total-seq-1", 1), { ok: false, sent: false, code: "total_seq_mismatch" })
  assert.equal(calls, 0)
  assert.equal(reads, 0)
  assert.equal(s.owns("total-seq-1"), false)
  assert.equal(existsSync(pcmPath), false)
  // Too high: the client claims a chunk that never arrived.
  assert.equal(s.start({ sessionId: "total-seq-2", privacyAckExternalV1: true }).ok, true)
  assert.deepEqual(s.chunk({ sessionId: "total-seq-2", seq: 0, pcm: Uint8Array.of(1, 2) }), { ok: true })
  const pcmPath2 = pcmPathFor("total-seq-2")
  assert.deepEqual(await s.end("total-seq-2", 2), { ok: false, sent: false, code: "total_seq_mismatch" })
  assert.equal(calls, 0)
  assert.equal(reads, 0)
  assert.equal(s.owns("total-seq-2"), false)
  assert.equal(existsSync(pcmPath2), false)
})

test("after a budget stop, later chunks are acknowledged without writing and still count toward totalSeq", async () => {
  let calls = 0
  let posted: Buffer | undefined
  const capped = { ...external, maxDurationMs: 1000, maxBytes: 8_388_608 }
  const s = createExternalAsrSession({
    now: () => 0,
    config: () => ({ sttEngine: "external", external: capped }),
    fetchImpl: async (_url: string, init: { body: FormData }) => {
      calls += 1
      posted = Buffer.from(await (init.body.get("file") as Blob).arrayBuffer())
      return { status: 200, json: async () => ({ text: "界" }) }
    },
  })
  assert.equal(s.start({ sessionId: "stopped-1", privacyAckExternalV1: true }).ok, true)
  const pcmPath = pcmPathFor("stopped-1")
  assert.deepEqual(s.chunk({ sessionId: "stopped-1", seq: 0, pcm: new Uint8Array(40_000) }), { ok: true, stopped: true })
  assert.equal(statSync(pcmPath).size, 32_000)
  // The sender keeps streaming until its window closes; those chunks are acknowledged, dropped and counted.
  assert.deepEqual(s.chunk({ sessionId: "stopped-1", seq: 1, pcm: new Uint8Array(8_000) }), { ok: true, stopped: true })
  assert.deepEqual(s.chunk({ sessionId: "stopped-1", seq: 2, pcm: new Uint8Array(8_000) }), { ok: true, stopped: true })
  // Ordering is still enforced after the stop.
  assert.deepEqual(s.chunk({ sessionId: "stopped-1", seq: 1, pcm: new Uint8Array(8_000) }), { ok: false, code: "seq_duplicate" })
  assert.deepEqual(s.chunk({ sessionId: "stopped-1", seq: 4, pcm: new Uint8Array(8_000) }), { ok: false, code: "seq_gap" })
  assert.equal(statSync(pcmPath).size, 32_000)
  // totalSeq counts every acknowledged chunk (3), not only the chunk whose bytes were kept.
  const ended = await s.end("stopped-1", 3)
  assert.equal(ended.ok && ended.text, "界")
  assert.equal(calls, 1)
  assert.equal(posted?.length, 44 + 32_000)
  // A totalSeq that ignores the acknowledged post-stop chunks is still a mismatch and uploads nothing.
  assert.equal(s.start({ sessionId: "stopped-2", privacyAckExternalV1: true }).ok, true)
  assert.deepEqual(s.chunk({ sessionId: "stopped-2", seq: 0, pcm: new Uint8Array(40_000) }), { ok: true, stopped: true })
  assert.deepEqual(s.chunk({ sessionId: "stopped-2", seq: 1, pcm: new Uint8Array(8_000) }), { ok: true, stopped: true })
  assert.deepEqual(await s.end("stopped-2", 1), { ok: false, sent: false, code: "total_seq_mismatch" })
  assert.equal(calls, 1)
})

test("chunks assemble more than 10MiB without one websocket payload", async () => {
  let calls = 0
  let posted = 0
  const wide = { ...external, maxBytes: 33554432, maxDurationMs: null }
  const s = createExternalAsrSession({
    now: () => 0,
    config: () => ({ sttEngine: "external", external: wide }),
    fetchImpl: async (_url: string, init: { body: FormData }) => {
      calls += 1
      posted = (init.body.get("file") as Blob).size
      return { status: 200, json: async () => ({ text: "长" }) }
    },
  })
  s.start({ sessionId: "s", privacyAckExternalV1: true })
  const chunk = 256 * 1024
  const total = 10 * 1024 * 1024 + chunk
  let seq = 0
  for (let off = 0; off < total; off += chunk) {
    const part = s.chunk({ sessionId: "s", seq, pcm: new Uint8Array(chunk) })
    assert.equal(part.ok, true)
    seq += 1
  }
  assert.ok(seq > 1)
  assert.equal((await s.end("s", seq)).ok, true)
  assert.equal(calls, 1)
  assert.equal(posted, 44 + total)
  assert.ok(posted > 10 * 1024 * 1024)
  s.start({ sessionId: "next", privacyAckExternalV1: true })
  const tooBig = s.chunk({ sessionId: "next", seq: 0, pcm: new Uint8Array(chunk + 1) })
  assert.equal(tooBig.ok, false)
  assert.equal(calls, 1)
})

test("abort during post drops late text, and partialRequest does not fetch", async () => {
  let calls = 0
  const s = createExternalAsrSession({
    now: () => 0,
    config: () => ({ sttEngine: "external", external }),
    fetchImpl: (_url: string, init: { signal: AbortSignal }) => new Promise((resolve) => {
      calls += 1
      init.signal.addEventListener("abort", () => resolve({ status: 200, json: async () => ({ text: "late" }) }))
    }),
  })
  s.start({ sessionId: "s", privacyAckExternalV1: true })
  s.chunk({ sessionId: "s", seq: 0, pcm: Uint8Array.of(0, 0) })
  const pending = s.end("s", 1)
  s.abort("s")
  const ended = await pending
  assert.equal(ended.ok, false)
  assert.equal(ended.code, "aborted")
  assert.notEqual(ended.text, "late")
  calls = 0
  const s2 = session(async () => { calls += 1; return { status: 200, json: async () => ({ text: "x" }) } }, () => 0)
  s2.start({ sessionId: "p", privacyAckExternalV1: true })
  assert.equal(s2.partialRequest("p").fetched, false)
  assert.equal(calls, 0)
})

function pcmPathFor(sessionId: string): string {
  const dirs = readdirSync(tmpdir())
    .filter((name) => name.startsWith(`cmspark-external-asr-${sessionId}-`))
    .map((name) => ({ name, mtime: statSync(join(tmpdir(), name)).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime)
  assert.ok(dirs.length >= 1)
  return join(tmpdir(), dirs[0]!.name, "audio.pcm")
}

test("second start is session_busy and the first buffer stays", async () => {
  let posted = 0
  const s = session(async (_url: string, init: { body: FormData }) => {
    posted = (init.body.get("file") as Blob).size
    return { status: 200, json: async () => ({ text: "留" }) }
  }, () => 0)
  assert.equal(s.start({ sessionId: "first", privacyAckExternalV1: true }).ok, true)
  assert.equal(s.chunk({ sessionId: "first", seq: 0, pcm: Uint8Array.of(9, 9, 9, 9) }).ok, true)
  const again = s.start({ sessionId: "second", privacyAckExternalV1: true })
  assert.equal(again.ok, false)
  assert.equal(again.code, "session_busy")
  assert.equal(s.owns("first"), true)
  assert.equal(s.owns("second"), false)
  const ended = await s.end("first", 1)
  assert.equal(ended.ok && ended.text, "留")
  assert.equal(posted, 48)
})

test("a chunk that crosses the cap keeps the aligned prefix and later chunks do not grow it", async () => {
  let posted = 0
  let calls = 0
  const capped = { ...external, maxDurationMs: 1000, maxBytes: 8_388_608 }
  const s = createExternalAsrSession({
    now: () => 0,
    config: () => ({ sttEngine: "external", external: capped }),
    fetchImpl: async (_url: string, init: { body: FormData }) => {
      calls += 1
      posted = (init.body.get("file") as Blob).size
      return { status: 200, json: async () => ({ text: "界" }) }
    },
  })
  assert.equal(s.start({ sessionId: "cross-1", privacyAckExternalV1: true }).ok, true)
  const crossing = s.chunk({ sessionId: "cross-1", seq: 0, pcm: new Uint8Array(40_000) })
  assert.deepEqual(crossing, { ok: true, stopped: true })
  assert.equal(statSync(pcmPathFor("cross-1")).size, 32_000)
  const extra = s.chunk({ sessionId: "cross-1", seq: 1, pcm: new Uint8Array(8_000) })
  assert.deepEqual(extra, { ok: true, stopped: true })
  assert.equal(statSync(pcmPathFor("cross-1")).size, 32_000)
  // Both chunks were acknowledged, so the sender's totalSeq is 2.
  const ended = await s.end("cross-1", 2)
  assert.equal(ended.ok && ended.text, "界")
  assert.equal(calls, 1)
  assert.equal(posted, 44 + 32_000)
})

test("continued chunks cannot save past the byte cap", async () => {
  let posted = 0
  const wideOpen = { ...external, style: "openai" as const, maxDurationMs: null, maxBytes: 30_044, model: "gpt-transcribe" }
  const s = createExternalAsrSession({
    now: () => 0,
    config: () => ({ sttEngine: "external", external: wideOpen }),
    fetchImpl: async (_url: string, init: { body: FormData }) => {
      posted = (init.body.get("file") as Blob).size
      return { status: 200, json: async () => ({ text: "停" }) }
    },
  })
  s.start({ sessionId: "malicious-1", privacyAckExternalV1: true })
  for (let seq = 0; seq < 5; seq += 1) {
    const part = s.chunk({ sessionId: "malicious-1", seq, pcm: new Uint8Array(256 * 1024) })
    assert.equal(part.ok, true)
  }
  assert.equal(statSync(pcmPathFor("malicious-1")).size, 30_000)
  const ended = await s.end("malicious-1", 5)
  assert.equal(ended.ok && ended.text, "停")
  assert.equal(posted, 44 + 30_000)
})

test("a file already over the save cap is not read or fetched", async () => {
  let calls = 0
  let reads = 0
  const capped = { ...external, maxDurationMs: null, maxBytes: 30_044 }
  const s = createExternalAsrSession({
    now: () => 0,
    config: () => ({ sttEngine: "external", external: capped }),
    readFile: () => {
      reads += 1
      throw new Error("oversized pcm was read")
    },
    fetchImpl: async () => {
      calls += 1
      return { status: 200, json: async () => ({ text: "大" }) }
    },
  })
  s.start({ sessionId: "over-1", privacyAckExternalV1: true })
  s.chunk({ sessionId: "over-1", seq: 0, pcm: new Uint8Array(1_000) })
  truncateSync(pcmPathFor("over-1"), 100_000)
  const ended = await s.end("over-1", 1)
  assert.equal(ended.ok, false)
  assert.equal(ended.code, "external_too_large")
  assert.equal(calls, 0)
  assert.equal(reads, 0)
})
