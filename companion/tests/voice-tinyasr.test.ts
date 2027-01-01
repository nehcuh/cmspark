import test from "node:test"
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { mkdtempSync, readFileSync, writeFileSync, rmSync, existsSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"

const dataDir = mkdtempSync(path.join(tmpdir(), "cmspark-tinyasr-"))
process.env.CMSPARK_DATA_DIR = dataDir
test.after(() => rmSync(dataDir, { recursive: true, force: true }))

import { getConfig } from "../src/config"
import { MEETING_PCM } from "../src/voice/meeting-pcm-contract"
import { isSttModelId, TINYASR_MODEL_IDS, TINYASR_PACKS, tinyAsrLanguage } from "../src/voice/local-stt-models"
import { SttSessionService } from "../src/voice/stt-session-service"
import { runTinyAsr, tinyAsrRuntimeReady } from "../src/voice/tinyasr-runner"
import { pcmSamples, wrapPcmS16leAsWav } from "../src/voice/pcm-wav"
import { deleteWhisperModel, downloadWhisperModel, probeWhisperModelDir } from "../src/voice/whisper-download"
import { handleVoiceModelMessage } from "../src/voice/whisper-handlers"
import { localSpeechFiles } from "../src/voice/whisper-manifest"
import { resolveSummonerSttModelId } from "../src/summoner/client"

const id = "tinyasr-zh"
const request = { sessionId: "sample-1", modelId: id, sampleRate: 16000, channels: 1, format: "pcm_s16le" as const }
const run = {
  root: dataDir, modelId: id, format: request.format, audio: Buffer.alloc(32000),
  timeoutMs: 30000, signal: new AbortController().signal,
} as const

test("TinyASR catalog is pinned, closed and single-language per session", () => {
  assert.equal(tinyAsrRuntimeReady(), true)
  assert.equal(tinyAsrRuntimeReady(dataDir), false)
  for (const value of ["tinyasr", "tinyasr-../zh", "zh", "__proto__", "toString", null]) {
    assert.equal(isSttModelId(value), false)
  }
  assert.equal(TINYASR_MODEL_IDS.length, 6)
  for (const key of TINYASR_MODEL_IDS) {
    assert.ok(isSttModelId(key))
    const pins = localSpeechFiles(key)
    assert.deepEqual(pins.map(p => p.name), [key.slice(8) + ".tzf.gz", "silero_vad.onnx.gz"])
    for (const pin of pins) {
      assert.match(pin.url, /^https:\/\/huggingface\.co\/TelegramMessenger\/TinyASR\/resolve\/[0-9a-f]{40}\/models\//)
      assert.ok(pin.url.endsWith("/" + pin.name))
      assert.ok(pin.size < 42_000_000)
    }
    for (const code of TINYASR_PACKS[key].languages) {
      assert.equal(tinyAsrLanguage(key, code.toUpperCase()), code)
      assert.equal(tinyAsrLanguage(key, "system", code), code)
    }
  }
  assert.equal(tinyAsrLanguage(id, "system", "en-GB"), "zh")
  assert.equal(tinyAsrLanguage(id, "en"), undefined)
  assert.equal(tinyAsrLanguage("tinyasr-fr-de", "de-DE"), "de")
  assert.equal(resolveSummonerSttModelId(id, ["medium"]), null)
  assert.equal(resolveSummonerSttModelId(id, ["medium", id]), id)
})

test("TinyASR rejects wrong WAV headers, unaligned and oversized audio before decoding", async () => {
  const pcm = Buffer.from([0, 2, 0, 4])
  const wav = wrapPcmS16leAsWav(pcm)
  assert.deepEqual(pcmSamples(wav, "wav"), pcm)
  for (const bytes of [wav.subarray(0, 20), wav.subarray(0, -1), wrapPcmS16leAsWav(pcm, 48000), wrapPcmS16leAsWav(pcm, 16000, 2)]) {
    assert.equal(pcmSamples(bytes, "wav"), undefined)
  }
  for (const audio of [Buffer.alloc(0), Buffer.alloc(3), Buffer.alloc(2_500_002)]) {
    await assert.rejects(runTinyAsr({ ...run, audio }), { code: "invalid_format" })
  }
  await assert.rejects(runTinyAsr({ ...run, language: "fr" }), { code: "model_language_mismatch" })
})

test("TinyASR uses the same budget, atomic download, deletion and integrity checks as Whisper", async () => {
  const rootDir = path.join(dataDir, "fixture")
  const content = Buffer.from("small fixture")
  const files = localSpeechFiles(id).map(file => ({
    ...file, size: content.length, sha256: createHash("sha256").update(content).digest("hex"),
  }))
  const manifest = { schemaVersion: 1 as const, models: { [id]: { files } } }
  let calls = 0
  const fetchImpl: typeof fetch = async () => { ++calls; return new Response(content) }
  const opts = { rootDir, manifest, fetchImpl }
  const status = () => probeWhisperModelDir(id, rootDir, manifest).status
  assert.equal(status(), "absent")
  await assert.rejects(downloadWhisperModel(id, { ...opts, signal: AbortSignal.abort() }))
  await assert.rejects(downloadWhisperModel(id, { ...opts, budgetMB: 1e-6 }))
  assert.equal(calls, 0)
  await downloadWhisperModel(id, opts)
  assert.equal(status(), "ready")
  assert.equal(probeWhisperModelDir(id, rootDir).status, "incomplete", "production pins still apply")
  await downloadWhisperModel(id, opts)
  assert.equal(calls, 2)
  writeFileSync(path.join(rootDir, id, files[1].name), Buffer.alloc(content.length))
  assert.equal(status(), "incomplete")
  await deleteWhisperModel(id, rootDir)
  assert.equal(status(), "absent")
})

test("No silent engine fallback, no temporary audio and abort/timeout stop the real worker", async () => {
  const service = new SttSessionService({ dataDir, whisperRoot: dataDir, resolveBinary: () => assert.fail("Whisper used") })
  for (const result of [service.start({ ...request, lang: "en" }, "me"), service.checkMeetingModelReady({ ...request, lang: "ja" })]) {
    assert.equal(result.ok ? "unexpected" : result.code, "model_language_mismatch")
  }
  assert.deepEqual(service.start(request, "me"), { ok: false, code: "model_missing", message: "model not ready" })
  await assert.rejects(runTinyAsr({ ...run, signal: AbortSignal.abort() }), { code: "aborted" })
  const ac = new AbortController()
  const inference = runTinyAsr({ ...run, signal: ac.signal })
  ac.abort()
  await assert.rejects(inference, { code: "aborted" })
  await assert.rejects(runTinyAsr({ ...run, timeoutMs: 1 }), { code: "infer_timeout" })
  await assert.rejects(runTinyAsr(run), { code: "infer_failed" })
  assert.equal(existsSync(path.join(dataDir, "tmp")), false)
})

// Opt-in. No test fetches models or sends audio to a remote service. Use only
// public/synthetic samples here, never live dictation or personal meetings.
const fixtures = process.env.CMSPARK_TINYASR_FIXTURES
test("TinyASR real packs, activation, partial, final, segmented meeting and corruption", {
  skip: !fixtures, timeout: 120_000,
}, async t => {
  const rootDir = path.join(dataDir, "models", "whisper")
  const fetchImpl: typeof fetch = async url => new Response(readFileSync(path.join(fixtures!, path.basename(String(url)))))
  const sample = (lang: string) => readFileSync(path.join(fixtures!, "sample-" + lang + ".wav"))
  const handler = (msg: object) => handleVoiceModelMessage({ ...msg, source: "settings" }, {
    origin: "chrome-extension://abcdefghijklmnopabcdefghijklmnop",
  }, { rootDir })
  const before = getConfig().voice?.localModelId
  const service = new SttSessionService({ dataDir, whisperRoot: rootDir, systemLocale: "de-DE",
    resolveBinary: () => assert.fail("unexpected Whisper binary lookup") })
  t.after(() => service.forceAbort())
  for (const modelId of TINYASR_MODEL_IDS) {
    await downloadWhisperModel(modelId, { rootDir, fetchImpl })
    assert.equal(probeWhisperModelDir(modelId, rootDir).status, "ready")
    for (const language of TINYASR_PACKS[modelId].languages) {
      const result = await runTinyAsr({ ...run, root: rootDir, modelId, language, format: "wav", audio: sample(language) })
      assert.ok(result.text.trim(), language)
      if (language === "zh") assert.match(result.text, /今天下午.*开会.*项目计划/)
      if (language === "en") assert.match(result.text, /meeting notes tomorrow morning/i)
      t.diagnostic(modelId + " " + language + " " + result.ms + "ms " + result.text)
    }
  }
  assert.equal(getConfig().voice?.localModelId, before)
  const active = await handler({ type: "voice.model.set_active", modelId: id })
  assert.equal(active.localModelId, id)
  assert.equal(active.autoFallbackToBrowser, false)
  assert.equal(active.models[id].downloadBytes, localSpeechFiles(id).reduce((n, file) => n + file.size, 0))
  const enabled = await handler({ type: "voice.model.set_engine", engine: "local", privacy_ack_v2: true })
  assert.equal(enabled.sttEngine, "local")
  assert.equal(enabled.localModelId, id)
  const silent = await runTinyAsr({ ...run, root: rootDir })
  assert.equal(silent.text, "")
  const pcm = pcmSamples(sample("zh"), "wav")!
  const sid = request.sessionId
  assert.equal(service.start({ ...request, lang: "system" }, "me").ok, true)
  assert.equal(service.chunk(sid, 0, pcm, "me").ok, true)
  const partial = await service.partial(sid, "me")
  assert.ok(partial.ok && partial.text?.includes("开会"))
  const final = await service.end(sid, 1, "me")
  assert.ok(final.ok && final.text?.includes("项目计划"))
  assert.equal(service.start({ ...request, lang: "zh-Hant", format: "wav" }, "me").ok, true)
  assert.equal(service.chunk(sid, 0, sample("zh"), "me").ok, true)
  const traditional = await service.end(sid, 1, "me")
  assert.ok(traditional.ok && traditional.text?.includes("開會"))
  const identity = { meeting_id: "mtg_tinyasr01", capture_id: "00000000-0000-4000-8000-000000000101", capture_epoch: 1 }
  const saved: string[] = []
  let done!: () => void
  const finished = new Promise<void>(resolve => { done = resolve })
  const capture = service.reserveMeetingCapture(identity, "me", {
    persist: (_, result) => { if (result.ok) saved.push(result.text ?? "") },
    checkpoint: () => {}, send: status => { if (["finished", "failed"].includes(status.phase)) done() },
  })!
  assert.ok(capture)
  assert.equal(service.prepareMeetingCapture({ ...request, sessionId: identity.capture_id }, "me", identity.capture_id, 1).ok, true)
  const block = Buffer.alloc(MEETING_PCM.segmentFrames * 2)
  pcm.copy(block)
  for (let segment = 0; segment < 2; segment++) {
    for (let offset = 0; offset < MEETING_PCM.segmentFrames; offset += MEETING_PCM.blockFrames) {
      const credit = capture.queue.credits()[0]!
      capture.append(credit.credit_id, credit.sample_offset, MEETING_PCM.blockFrames,
        block.subarray(offset * 2, (offset + MEETING_PCM.blockFrames) * 2))
    }
  }
  capture.seal(2 * MEETING_PCM.segmentFrames, "user_stop")
  await finished
  assert.equal(capture.status().phase, "finished")
  assert.equal(saved.length, 2)
  assert.ok(saved.every(text => text.includes("开会")))
  const file = path.join(rootDir, id, localSpeechFiles(id)[0].name)
  const corrupted = readFileSync(file)
  corrupted[corrupted.length - 1] ^= 1
  writeFileSync(file, corrupted)
  assert.equal(probeWhisperModelDir(id, rootDir).status, "incomplete")
  await assert.rejects(runTinyAsr({ ...run, root: rootDir }), { code: "infer_failed" })
  const removed = await handler({ type: "voice.model.delete", modelId: id })
  assert.equal(removed.models[id].status, "absent")
  assert.equal(removed.sttEngine, "local", "deletion must not switch to browser speech")
  assert.equal(removed.localModelId, id)
  assert.equal(removed.autoFallbackToBrowser, false)
})

test("pinned downloads retry initial connection loss, respect abort and never retry trust failures", async () => {
  const rootDir = path.join(dataDir, "connection")
  const body = Buffer.from("ok")
  const file = { ...localSpeechFiles(id)[0], sha256: createHash("sha256").update(body).digest("hex"), size: body.length }
  const manifest = { schemaVersion: 1 as const, models: { [id]: { files: [file] } } }
  const dropped = new TypeError("fetch failed", { cause: { code: "ECONNRESET" } })
  let calls = 0
  await assert.rejects(downloadWhisperModel(id, { rootDir, manifest, fetchImpl: async () => {
    ++calls
    throw new TypeError("untrusted", { cause: { code: "UNABLE_TO_VERIFY_LEAF_SIGNATURE" } })
  } }), { reason: "network-error" })
  assert.equal(calls, 1)
  const abort = new AbortController()
  await assert.rejects(downloadWhisperModel(id, { rootDir, manifest, signal: abort.signal, fetchImpl: async () => {
    ++calls
    setImmediate(() => abort.abort())
    throw dropped
  } }), { reason: "aborted" })
  assert.equal(calls, 2)
  await downloadWhisperModel(id, { rootDir, manifest, fetchImpl: async () => {
    if (++calls === 3) throw dropped
    return new Response(body)
  } })
  assert.equal(calls, 4)
  assert.equal(probeWhisperModelDir(id, rootDir, manifest).status, "ready")
})
