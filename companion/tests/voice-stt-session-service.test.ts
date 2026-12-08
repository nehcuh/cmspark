// Path B M1 Task 3 — stt-session-service with fake runner + temp dirs

import test from "node:test"
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"

import {
  SttSessionService,
  bootGcVoiceSttTmp,
  getSttSessionService,
  resetSttSessionServiceForTests,
} from "../src/voice/stt-session-service"
import { voiceSttTmpRoot } from "../src/voice/stt-tmp"
import type { WhisperManifest } from "../src/voice/whisper-manifest"
import { MAC_METAL_CANDIDATE_PUBLISHED } from "../src/voice/whisper-acceleration"
import { WhisperRunnerError } from "../src/voice/whisper-runner"

const CPU_COMPONENT_UNAVAILABLE_COPY =
  "独立的 CPU 听写组件不可用，请检查本机听写组件后重试"

function sha256(buf: Buffer): string {
  return createHash("sha256").update(buf).digest("hex")
}

function tempDataDir(): string {
  return mkdtempSync(path.join(tmpdir(), "cmspark-stt-svc-"))
}

const MODEL_BYTES = Buffer.from("fake-ggml-small-weights")

function testManifest(): WhisperManifest {
  return {
    schemaVersion: 1,
    models: {
      small: {
        files: [
          {
            name: "ggml-small.bin",
            url: "https://models.cmspark.invalid/ggml-small.bin",
            sha256: sha256(MODEL_BYTES),
            size: MODEL_BYTES.byteLength,
          },
        ],
      },
      medium: {
        files: [
          {
            name: "ggml-medium.bin",
            url: "https://models.cmspark.invalid/ggml-medium.bin",
            sha256: sha256(MODEL_BYTES),
            size: MODEL_BYTES.byteLength,
          },
        ],
      },
      "large-v3-turbo": {
        files: [
          {
            name: "ggml-large-v3-turbo.bin",
            url: "https://models.cmspark.invalid/ggml-large-v3-turbo.bin",
            sha256: sha256(MODEL_BYTES),
            size: MODEL_BYTES.byteLength,
          },
        ],
      },
    },
  }
}

function plantReadyModel(whisperRoot: string, modelId = "small"): string {
  const dir = path.join(whisperRoot, modelId)
  mkdirSync(dir, { recursive: true })
  const modelPath = path.join(dir, `ggml-${modelId === "large-v3-turbo" ? "large-v3-turbo" : modelId}.bin`)
  // for small: ggml-small.bin
  const name = modelId === "large-v3-turbo" ? "ggml-large-v3-turbo.bin" : `ggml-${modelId}.bin`
  const p = path.join(dir, name)
  writeFileSync(p, MODEL_BYTES)
  return p
}

function makeService(opts: {
  dataDir: string
  whisperRoot: string
  runWhisper?: SttSessionService extends never ? never : ConstructorParameters<typeof SttSessionService>[0]["runWhisper"]
  resolveBinary?: ConstructorParameters<typeof SttSessionService>[0]["resolveBinary"]
  uploadIdleMs?: number
  maxRecordMs?: number
  inferMaxMs?: number
}): SttSessionService {
  const manifest = testManifest()
  return new SttSessionService({
    dataDir: opts.dataDir,
    whisperRoot: opts.whisperRoot,
    manifest,
    probeModel: (id) => {
      const p = path.join(opts.whisperRoot, id, id === "large-v3-turbo" ? "ggml-large-v3-turbo.bin" : `ggml-${id}.bin`)
      if (existsSync(p)) return { status: "ready" }
      return { status: "absent" }
    },
    resolveBinary:
      opts.resolveBinary ??
      (() => ({
        ok: true as const,
        path: "/fake/cmspark-whisper",
        arch: "darwin-arm64" as const,
        sha256: "a".repeat(64),
        pinned: false,
      })),
    runWhisper:
      opts.runWhisper ??
      (async () => ({ text: "你好世界", ms: 12 })),
    uploadIdleMs: opts.uploadIdleMs,
    maxRecordMs: opts.maxRecordMs,
    inferMaxMs: opts.inferMaxMs,
  })
}

// Observe the fake runner's actual entry, not an elapsed wall-clock guess.
// If end settles before entering, retain that failure instead of waiting forever.
function runnerEntryBarrier() {
  let entered!: () => void
  const entry = new Promise<void>(resolve => { entered = resolve })
  return { entered, wait: (end: Promise<unknown>) => Promise.race([
    entry, end.then(() => { throw new Error("expected fake runner entry before end settled") }),
  ]) }
}

test("happy path: start chunk end returns text and cleans tmp", async () => {
  const dataDir = tempDataDir()
  const whisperRoot = path.join(dataDir, "models", "whisper")
  plantReadyModel(whisperRoot, "small")

  let runnerCalls = 0
  let seenAudioPath = ""
  let seenModelPath = ""
  const svc = makeService({
    dataDir,
    whisperRoot,
    runWhisper: async (o) => {
      runnerCalls += 1
      seenAudioPath = o.audioPath
      seenModelPath = o.modelPath
      assert.ok(existsSync(o.audioPath), "audio must exist during run")
      assert.equal(o.binaryPath, "/fake/cmspark-whisper")
      return { text: "hello fixture", ms: 42 }
    },
  })

  const start = svc.start(
    {
      sessionId: "sess1",
      modelId: "small",
      format: "pcm_s16le",
      sampleRate: 16000,
      channels: 1,
    },
    "peer-A",
  )
  assert.equal(start.ok, true)
  assert.equal(svc.chunk("sess1", 0, Buffer.from("pcm-bytes"), "peer-A").ok, true)
  assert.equal(svc.chunk("sess1", 1, Buffer.from("-more"), "peer-A").ok, true)

  const end = await svc.end("sess1", 2, "peer-A")
  assert.equal(end.ok, true)
  if (end.ok) {
    assert.equal(end.text, "hello fixture")
    assert.equal(end.ms, 42)
    assert.equal(end.modelId, "small")
  }
  assert.equal(runnerCalls, 1)
  assert.ok(seenModelPath.includes(path.join("small", "ggml-small.bin")))
  // tmp cleaned after end
  assert.equal(existsSync(seenAudioPath), false)
  assert.equal(svc.getActive(), null)
})

test("peer mismatch rejects chunk/end/abort from other peer", async () => {
  const dataDir = tempDataDir()
  const whisperRoot = path.join(dataDir, "models", "whisper")
  plantReadyModel(whisperRoot)

  const svc = makeService({ dataDir, whisperRoot })
  assert.equal(
    svc.start(
      {
        sessionId: "s",
        modelId: "small",
        format: "wav",
        sampleRate: 16000,
        channels: 1,
      },
      "owner",
    ).ok,
    true,
  )
  const chunk = svc.chunk("s", 0, Buffer.from("x"), "intruder")
  assert.equal(chunk.ok, false)
  if (!chunk.ok) assert.equal(chunk.code, "peer_mismatch")

  const end = await svc.end("s", 0, "intruder")
  assert.equal(end.ok, false)
  if (!end.ok) assert.equal(end.code, "peer_mismatch")

  const abort = svc.abort("s", "intruder")
  assert.equal(abort.ok, false)
  if (!abort.ok) assert.equal(abort.code, "peer_mismatch")
})

test("model_missing when probe not ready", () => {
  const dataDir = tempDataDir()
  const whisperRoot = path.join(dataDir, "models", "whisper")
  mkdirSync(whisperRoot, { recursive: true })
  // no planted model
  const svc = makeService({ dataDir, whisperRoot })
  const r = svc.start(
    {
      sessionId: "s",
      modelId: "small",
      format: "wav",
      sampleRate: 16000,
      channels: 1,
    },
    "p",
  )
  assert.equal(r.ok, false)
  if (!r.ok) assert.equal(r.code, "model_missing")
})

test("binary_missing / hash_fail from resolveBinary", async () => {
  const dataDir = tempDataDir()
  const whisperRoot = path.join(dataDir, "models", "whisper")
  plantReadyModel(whisperRoot)

  const missing = makeService({
    dataDir,
    whisperRoot,
    resolveBinary: () => ({
      ok: false,
      reason: "not_found",
      arch: "darwin-arm64",
      message: "not found",
    }),
  })
  missing.start(
    {
      sessionId: "s1",
      modelId: "small",
      format: "wav",
      sampleRate: 16000,
      channels: 1,
    },
    "p",
  )
  missing.chunk("s1", 0, Buffer.from("a"), "p")
  const e1 = await missing.end("s1", 1, "p")
  assert.equal(e1.ok, false)
  if (!e1.ok) assert.equal(e1.code, "binary_missing")

  const hash = makeService({
    dataDir,
    whisperRoot,
    resolveBinary: () => ({
      ok: false,
      reason: "hash_mismatch",
      arch: "darwin-arm64",
      message: "bad hash",
    }),
  })
  hash.start(
    {
      sessionId: "s2",
      modelId: "small",
      format: "wav",
      sampleRate: 16000,
      channels: 1,
    },
    "p",
  )
  hash.chunk("s2", 0, Buffer.from("a"), "p")
  const e2 = await hash.end("s2", 1, "p")
  assert.equal(e2.ok, false)
  if (!e2.ok) assert.equal(e2.code, "hash_fail")
})

test("infer_timeout maps from runner", async () => {
  const dataDir = tempDataDir()
  const whisperRoot = path.join(dataDir, "models", "whisper")
  plantReadyModel(whisperRoot)
  const svc = makeService({
    dataDir,
    whisperRoot,
    runWhisper: async () => {
      throw new WhisperRunnerError("timeout", "whisper timed out after 1ms")
    },
  })
  svc.start(
    {
      sessionId: "s",
      modelId: "small",
      format: "pcm_s16le",
      sampleRate: 16000,
      channels: 1,
    },
    "p",
  )
  svc.chunk("s", 0, Buffer.from("x"), "p")
  const end = await svc.end("s", 1, "p")
  assert.equal(end.ok, false)
  if (!end.ok) assert.equal(end.code, "infer_timeout")
})

test("abort during infer cancels and cleans tmp", async () => {
  const runnerEntry = runnerEntryBarrier()
  const dataDir = tempDataDir()
  const whisperRoot = path.join(dataDir, "models", "whisper")
  plantReadyModel(whisperRoot)

  let audioPathDuring = ""
  const svc = makeService({
    dataDir,
    whisperRoot,
    runWhisper: async (o) => {
      audioPathDuring = o.audioPath
      // simulate abort via signal
      return await new Promise((_resolve, reject) => {
        o.signal?.addEventListener("abort", () => {
          reject(new WhisperRunnerError("aborted", "whisper aborted"))
        })
        runnerEntry.entered()
        // if never aborted, hang until test timeout — abort will fire
      })
    },
  })

  svc.start(
    {
      sessionId: "ab1",
      modelId: "small",
      format: "wav",
      sampleRate: 16000,
      channels: 1,
    },
    "p",
  )
  svc.chunk("ab1", 0, Buffer.from("zz"), "p")

  const endP = svc.end("ab1", 1, "p")
  await runnerEntry.wait(endP)
  const ab = svc.abort("ab1", "p")
  assert.equal(ab.ok, true)

  const end = await endP
  assert.equal(end.ok, false)
  if (!end.ok) assert.equal(end.code, "aborted")
  // tmp should be gone
  if (audioPathDuring) {
    assert.equal(existsSync(audioPathDuring), false)
  }
})

test("session_busy and invalid_session_id", () => {
  const dataDir = tempDataDir()
  const whisperRoot = path.join(dataDir, "models", "whisper")
  plantReadyModel(whisperRoot)
  const svc = makeService({ dataDir, whisperRoot })

  assert.equal(
    svc.start(
      {
        sessionId: "a",
        modelId: "small",
        format: "wav",
        sampleRate: 16000,
        channels: 1,
      },
      "p",
    ).ok,
    true,
  )
  const busy = svc.start(
    {
      sessionId: "b",
      modelId: "small",
      format: "wav",
      sampleRate: 16000,
      channels: 1,
    },
    "p",
  )
  assert.equal(busy.ok, false)
  if (!busy.ok) assert.equal(busy.code, "session_busy")

  svc.forceAbort()
  const bad = svc.start(
    {
      sessionId: "../evil",
      modelId: "small",
      format: "wav",
      sampleRate: 16000,
      channels: 1,
    },
    "p",
  )
  assert.equal(bad.ok, false)
  if (!bad.ok) assert.equal(bad.code, "invalid_session_id")
})

test("idle timer force-aborts receiving session", async () => {
  const dataDir = tempDataDir()
  const whisperRoot = path.join(dataDir, "models", "whisper")
  plantReadyModel(whisperRoot)
  const svc = makeService({ dataDir, whisperRoot, uploadIdleMs: 40 })
  assert.equal(
    svc.start(
      {
        sessionId: "idle1",
        modelId: "small",
        format: "wav",
        sampleRate: 16000,
        channels: 1,
      },
      "p",
    ).ok,
    true,
  )
  await new Promise((r) => setTimeout(r, 80))
  assert.equal(svc.getActive(), null)
  const chunk = svc.chunk("idle1", 0, Buffer.from("x"), "p")
  assert.equal(chunk.ok, false)
})

test("singleton get/reset for tests", () => {
  resetSttSessionServiceForTests()
  const dataDir = tempDataDir()
  const whisperRoot = path.join(dataDir, "models", "whisper")
  plantReadyModel(whisperRoot)
  const a = getSttSessionService({
    dataDir,
    whisperRoot,
    probeModel: () => ({ status: "ready" }),
    resolveBinary: () => ({
      ok: true,
      path: "/x",
      arch: "darwin-arm64",
      sha256: "b".repeat(64),
      pinned: false,
    }),
    runWhisper: async () => ({ text: "t", ms: 1 }),
  })
  const b = getSttSessionService()
  assert.equal(a, b)
  resetSttSessionServiceForTests()
})

test("bootGcVoiceSttTmp is callable", async () => {
  const dataDir = tempDataDir()
  const n = await bootGcVoiceSttTmp(dataDir, 1000)
  assert.equal(n, 0)
  // ensure root path shape
  assert.ok(voiceSttTmpRoot(dataDir).endsWith(path.join("tmp", "voice-stt")))
})

test("resolveModelPath reject escape via custom resolver", async () => {
  const dataDir = tempDataDir()
  const whisperRoot = path.join(dataDir, "models", "whisper")
  plantReadyModel(whisperRoot)
  const svc = new SttSessionService({
    dataDir,
    whisperRoot,
    probeModel: () => ({ status: "ready" }),
    resolveBinary: () => ({
      ok: true,
      path: "/x",
      arch: "darwin-arm64",
      sha256: "c".repeat(64),
      pinned: false,
    }),
    resolveModelPath: () => "/etc/passwd",
    runWhisper: async () => ({ text: "nope", ms: 1 }),
  })
  svc.start(
    {
      sessionId: "esc",
      modelId: "small",
      format: "wav",
      sampleRate: 16000,
      channels: 1,
    },
    "p",
  )
  svc.chunk("esc", 0, Buffer.from("a"), "p")
  const end = await svc.end("esc", 1, "p")
  assert.equal(end.ok, false)
  if (!end.ok) assert.equal(end.code, "model_missing")
})

test("end maps generic runner errors to infer_failed not resource_conflict", async () => {
  const dataDir = tempDataDir()
  const whisperRoot = path.join(dataDir, "models", "whisper")
  plantReadyModel(whisperRoot)
  const svc = makeService({
    dataDir,
    whisperRoot,
    runWhisper: async () => {
      // Generic whisper decode failure (not dyld/spawn → binary_broken)
      throw new Error("whisper decode failed: invalid mel spectrogram")
    },
  })
  assert.equal(
    svc.start(
      {
        sessionId: "e1",
        modelId: "small",
        format: "wav",
        sampleRate: 16000,
        channels: 1,
      },
      "p",
    ).ok,
    true,
  )
  svc.chunk("e1", 0, Buffer.from("RIFF...."), "p")
  const end = await svc.end("e1", 1, "p")
  assert.equal(end.ok, false)
  if (!end.ok) {
    assert.equal(end.code, "infer_failed")
    assert.match(end.message, /decode|mel/i)
  }
})

async function endRunnerError(sessionId: string, error: Error) {
  const dataDir = tempDataDir()
  const whisperRoot = path.join(dataDir, "models", "whisper")
  plantReadyModel(whisperRoot)
  const svc = makeService({
    dataDir,
    whisperRoot,
    runWhisper: async () => {
      throw error
    },
  })
  assert.equal(
    svc.start(
      {
        sessionId,
        modelId: "small",
        format: "wav",
        sampleRate: 16000,
        channels: 1,
      },
      "p",
    ).ok,
    true,
  )
  svc.chunk(sessionId, 0, Buffer.from("RIFF...."), "p")
  const previous = process.env.CMSPARK_DATA_DIR
  process.env.CMSPARK_DATA_DIR = dataDir
  let end: Awaited<ReturnType<SttSessionService["end"]>>
  try {
    end = await svc.end(sessionId, 1, "p")
  } finally {
    if (previous === undefined) delete process.env.CMSPARK_DATA_DIR
    else process.env.CMSPARK_DATA_DIR = previous
  }
  return { dataDir, end }
}

function cpuUnavailableLog(dataDir: string): string {
  const logsDir = path.join(dataDir, "logs")
  if (!existsSync(logsDir)) return ""
  return readdirSync(logsDir)
    .map((name) => readFileSync(path.join(logsDir, name), "utf8"))
    .join("\n")
}

test("end keeps a qualified CPU miss as infer_failed without the English reason", async () => {
  assert.equal(MAC_METAL_CANDIDATE_PUBLISHED, false)
  const seen = await endRunnerError(
    "cpu-missing",
    new WhisperRunnerError(
      "backend_unavailable",
      "verified CPU whisper binary unavailable: not_found",
    ),
  )
  assert.equal(seen.end.ok, false)
  if (!seen.end.ok) {
    assert.equal(seen.end.code, "infer_failed")
    assert.equal(seen.end.message, CPU_COMPONENT_UNAVAILABLE_COPY)
    assert.equal(seen.end.diagnostic?.runnerCode, "backend_unavailable")
    assert.equal(seen.end.diagnostic?.reason, "not_found")
    assert.doesNotMatch(seen.end.message, /verified|not_found|hash_mismatch|unavailable/i)
  }
  assert.equal(existsSync(path.join(seen.dataDir, "config.json")), false)
  const log = cpuUnavailableLog(seen.dataDir)
  assert.match(log, /voice\.stt\.cpu_component_unavailable/)
  assert.match(log, /"runnerCode":"backend_unavailable"/)
  assert.match(log, /"reason":"not_found"/)
  assert.doesNotMatch(log, /verified CPU/)

  const bare = await endRunnerError(
    "cpu-bare",
    new WhisperRunnerError("backend_unavailable", "verified CPU whisper binary unavailable"),
  )
  assert.equal(bare.end.ok, false)
  if (!bare.end.ok) {
    assert.equal(bare.end.code, "infer_failed")
    assert.equal(bare.end.message, CPU_COMPONENT_UNAVAILABLE_COPY)
    assert.equal(bare.end.diagnostic?.reason, "unspecified")
  }
})

test("end does not relabel a non-CPU backend miss as the CPU component", async () => {
  const seen = await endRunnerError(
    "cuda-miss",
    new WhisperRunnerError("backend_unavailable", "verified Whisper cuda runtime unavailable"),
  )
  assert.equal(seen.end.ok, false)
  if (!seen.end.ok) {
    assert.equal(seen.end.code, "infer_failed")
    assert.equal(seen.end.message, "verified Whisper cuda runtime unavailable")
    assert.equal(seen.end.diagnostic, undefined)
  }
})

test("partial CPU component miss stays partial_skipped and keeps the session", async () => {
  const dataDir = tempDataDir()
  const whisperRoot = path.join(dataDir, "models", "whisper")
  plantReadyModel(whisperRoot)
  let calls = 0
  const svc = makeService({
    dataDir,
    whisperRoot,
    runWhisper: async () => {
      calls += 1
      if (calls === 1) {
        throw new WhisperRunnerError(
          "backend_unavailable",
          "verified CPU whisper binary unavailable: hash_mismatch",
        )
      }
      return { text: "仍在听", ms: 3 }
    },
  })
  assert.equal(
    svc.start(
      {
        sessionId: "cpu-partial",
        modelId: "small",
        format: "pcm_s16le",
        sampleRate: 16000,
        channels: 1,
      },
      "p",
    ).ok,
    true,
  )
  const pcm = Buffer.alloc(Math.ceil(16_000 * 2 * 0.9))
  assert.equal(svc.chunk("cpu-partial", 0, pcm, "p").ok, true)
  const partial = await svc.partial("cpu-partial", "p")
  assert.equal(partial.ok, false)
  if (!partial.ok) {
    assert.equal(partial.code, "partial_skipped")
    assert.equal(partial.message, CPU_COMPONENT_UNAVAILABLE_COPY)
    assert.equal(partial.diagnostic?.runnerCode, "backend_unavailable")
    assert.equal(partial.diagnostic?.reason, "hash_mismatch")
    assert.doesNotMatch(partial.message, /verified|hash_mismatch|unavailable/i)
  }
  assert.equal(svc.getActive()?.phase, "receiving")
  assert.equal(svc.getActive()?.modelId, "small")
  const end = await svc.end("cpu-partial", 1, "p")
  assert.equal(end.ok, true)
  if (end.ok) assert.equal(end.text, "仍在听")
  assert.equal(existsSync(path.join(dataDir, "config.json")), false)
})

test("end maps dyld/spawn runner errors to binary_broken", async () => {
  const dataDir = tempDataDir()
  const whisperRoot = path.join(dataDir, "models", "whisper")
  plantReadyModel(whisperRoot)
  const svc = makeService({
    dataDir,
    whisperRoot,
    runWhisper: async () => {
      throw new Error("dyld: library not loaded: libwhisper.dylib")
    },
  })
  assert.equal(
    svc.start(
      {
        sessionId: "e-bin",
        modelId: "small",
        format: "wav",
        sampleRate: 16000,
        channels: 1,
      },
      "p",
    ).ok,
    true,
  )
  svc.chunk("e-bin", 0, Buffer.from("RIFF...."), "p")
  const end = await svc.end("e-bin", 1, "p")
  assert.equal(end.ok, false)
  if (!end.ok) {
    assert.equal(end.code, "binary_broken")
    assert.match(end.message, /dyld|library/i)
  }
})

test("end maps early SIGKILL spawn_error to binary_broken not oom", async () => {
  // Dual-review Pi nit: message must not trip oom via incidental "OOM" substring;
  // runner uses "killed early … binary broken / SIGKILL" without OOM word.
  const dataDir = tempDataDir()
  const whisperRoot = path.join(dataDir, "models", "whisper")
  plantReadyModel(whisperRoot)
  const svc = makeService({
    dataDir,
    whisperRoot,
    runWhisper: async () => {
      throw new Error("whisper killed early (dyld missing libs / binary broken / SIGKILL)")
    },
  })
  assert.equal(
    svc.start(
      {
        sessionId: "e-kill",
        modelId: "small",
        format: "wav",
        sampleRate: 16000,
        channels: 1,
      },
      "p",
    ).ok,
    true,
  )
  svc.chunk("e-kill", 0, Buffer.from("RIFF...."), "p")
  const end = await svc.end("e-kill", 1, "p")
  assert.equal(end.ok, false)
  if (!end.ok) {
    assert.equal(end.code, "binary_broken")
    assert.notEqual(end.code, "oom")
  }
})

test("end maps OOM-like runner errors to oom", async () => {
  const dataDir = tempDataDir()
  const whisperRoot = path.join(dataDir, "models", "whisper")
  plantReadyModel(whisperRoot)
  const svc = makeService({
    dataDir,
    whisperRoot,
    runWhisper: async () => {
      throw new Error("out of memory: cannot allocate buffer")
    },
  })
  assert.equal(
    svc.start(
      {
        sessionId: "e-oom",
        modelId: "small",
        format: "wav",
        sampleRate: 16000,
        channels: 1,
      },
      "p",
    ).ok,
    true,
  )
  svc.chunk("e-oom", 0, Buffer.from("RIFF...."), "p")
  const end = await svc.end("e-oom", 1, "p")
  assert.equal(end.ok, false)
  if (!end.ok) {
    assert.equal(end.code, "oom")
    assert.match(end.message, /out of memory|cannot allocate/i)
  }
})

test("forceAbort clears inferring so a new start can proceed", async () => {
  const runnerEntry = runnerEntryBarrier()
  const dataDir = tempDataDir()
  const whisperRoot = path.join(dataDir, "models", "whisper")
  plantReadyModel(whisperRoot)
  let release!: () => void
  const gate = new Promise<void>((r) => {
    release = r
  })
  const svc = makeService({
    dataDir,
    whisperRoot,
    runWhisper: async ({ signal }) => {
      runnerEntry.entered()
      await gate
      if (signal?.aborted) {
        throw new WhisperRunnerError("aborted", "aborted")
      }
      return { text: "hi", ms: 1 }
    },
  })
  assert.ok(
    svc.start(
      {
        sessionId: "old",
        modelId: "small",
        format: "wav",
        sampleRate: 16000,
        channels: 1,
      },
      "peerA",
    ).ok,
  )
  svc.chunk("old", 0, Buffer.from("x"), "peerA")
  const endP = svc.end("old", 1, "peerA")
  await runnerEntry.wait(endP)
  const blocked = svc.start(
    {
      sessionId: "new",
      modelId: "small",
      format: "wav",
      sampleRate: 16000,
      channels: 1,
    },
    "peerA",
  )
  assert.equal(blocked.ok, false)
  if (!blocked.ok) assert.equal(blocked.code, "resource_conflict")

  svc.forceAbort()
  release()
  await endP

  const ok = svc.start(
    {
      sessionId: "new2",
      modelId: "small",
      format: "wav",
      sampleRate: 16000,
      channels: 1,
    },
    "peerA",
  )
  assert.equal(ok.ok, true)
})

test("V2: abort with stale sessionId from same peer frees the bound slot", async () => {
  const dataDir = tempDataDir()
  const whisperRoot = path.join(dataDir, "models", "whisper")
  plantReadyModel(whisperRoot)
  const svc = makeService({ dataDir, whisperRoot })

  assert.equal(
    svc.start(
      {
        sessionId: "old",
        modelId: "small",
        format: "wav",
        sampleRate: 16000,
        channels: 1,
      },
      "peerA",
    ).ok,
    true,
  )
  // Conflict-retry shape: the rejected sid never existed, the holder is bound.
  const ab = svc.abort("old-r1", "peerA")
  assert.equal(ab.ok, true)
  assert.equal(svc.getActive(), null)
  assert.equal(svc.getBoundPeerId(), null)
  const ok = svc.start(
    {
      sessionId: "new",
      modelId: "small",
      format: "wav",
      sampleRate: 16000,
      channels: 1,
    },
    "peerA",
  )
  assert.equal(ok.ok, true)
  svc.forceAbort()
})

test("V2: peer-level abort cancels in-flight infer; late end() must not drop the retry session", async () => {
  const runnerEntry = runnerEntryBarrier()
  const dataDir = tempDataDir()
  const whisperRoot = path.join(dataDir, "models", "whisper")
  plantReadyModel(whisperRoot)
  let release!: () => void
  const gate = new Promise<void>((r) => {
    release = r
  })
  const svc = makeService({
    dataDir,
    whisperRoot,
    runWhisper: async ({ signal }) => {
      runnerEntry.entered()
      await gate
      if (signal?.aborted) {
        throw new WhisperRunnerError("aborted", "aborted")
      }
      return { text: "retry-text", ms: 1 }
    },
  })
  assert.ok(
    svc.start(
      {
        sessionId: "old",
        modelId: "small",
        format: "wav",
        sampleRate: 16000,
        channels: 1,
      },
      "peerA",
    ).ok,
  )
  svc.chunk("old", 0, Buffer.from("x"), "peerA")
  const endP = svc.end("old", 1, "peerA")
  await runnerEntry.wait(endP)

  // Holder is mid-infer → retry start conflicts (adapter-side resource_conflict)
  const blocked = svc.start(
    {
      sessionId: "old-r1",
      modelId: "small",
      format: "wav",
      sampleRate: 16000,
      channels: 1,
    },
    "peerA",
  )
  assert.equal(blocked.ok, false)
  if (!blocked.ok) assert.equal(blocked.code, "resource_conflict")

  // Adapter aborts its rejected sid; same peer → frees the holder mid-infer
  const ab = svc.abort("old-r1", "peerA")
  assert.equal(ab.ok, true)

  // Retry start binds a new session BEFORE the old infer finishes unwinding
  const retry = svc.start(
    {
      sessionId: "old-r1",
      modelId: "small",
      format: "wav",
      sampleRate: 16000,
      channels: 1,
    },
    "peerA",
  )
  assert.equal(retry.ok, true)

  release()
  const oldEnd = await endP
  assert.equal(oldEnd.ok, false)
  if (!oldEnd.ok) assert.equal(oldEnd.code, "aborted")

  // The late end() of the aborted holder must not have dropped the retry binding
  assert.equal(svc.getBoundPeerId(), "peerA")
  assert.equal(svc.chunk("old-r1", 0, Buffer.from("y"), "peerA").ok, true)
  const retryEnd = await svc.end("old-r1", 1, "peerA")
  assert.equal(retryEnd.ok, true)
  if (retryEnd.ok) assert.equal(retryEnd.text, "retry-text")
})
