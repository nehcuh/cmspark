// Path B M0 Task 4 — voice.model.* handlers + WS validation fence

import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"

// DATA_DIR is fixed at config module load — must set before any src import.
process.env.CMSPARK_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "cmspark-voice-handlers-test-"))
delete process.env.DEEPSEEK_API_KEY
delete process.env.CMSPARK_API_KEY

import test from "node:test"
import assert from "node:assert/strict"

import { validateWsMessage } from "../src/server"
import {
  handleVoiceModelMessage as handleVoiceModelMessageRaw,
  _resetVoiceModelHandlersForTests,
} from "../src/voice/whisper-handlers"
import { clearConfigCache, getConfig, saveConfig, setVoiceFields } from "../src/config"
import type { WhisperModelId } from "../src/voice/whisper-catalog"

const TEST_DATA_DIR = process.env.CMSPARK_DATA_DIR!
const EXT_CTX = { origin: "chrome-extension://abcdefghijklmnopqrstuvwxyz" }

/** P1 origin fence: unit tests inject chrome-extension origin by default. */
function handleVoiceModelMessage(
  msg: any,
  ctxOrDeps?: any,
  maybeDeps?: any,
): ReturnType<typeof handleVoiceModelMessageRaw> {
  // Call shapes in this file: (msg) | (msg, deps) | (msg, ctx, deps)
  if (maybeDeps !== undefined) {
    return handleVoiceModelMessageRaw(msg, { ...EXT_CTX, ...ctxOrDeps }, maybeDeps)
  }
  // Heuristic: deps have downloadImpl/listReady/probe/buildState — not broadcast-only
  if (
    ctxOrDeps &&
    (ctxOrDeps.downloadImpl ||
      ctxOrDeps.listReady ||
      ctxOrDeps.probe ||
      ctxOrDeps.buildState ||
      ctxOrDeps.deleteImpl ||
      ctxOrDeps.rootDir)
  ) {
    return handleVoiceModelMessageRaw(msg, EXT_CTX, ctxOrDeps)
  }
  return handleVoiceModelMessageRaw(msg, { ...EXT_CTX, ...(ctxOrDeps || {}) })
}

function resetVoiceConfig(voice: Record<string, unknown> = {}) {
  _resetVoiceModelHandlersForTests()
  clearConfigCache()
  try {
    fs.rmSync(path.join(TEST_DATA_DIR, "config.json"))
  } catch {
    /* ignore */
  }
  saveConfig({
    voice: {
      sttEngine: "browser",
      localModelId: "medium",
      modelDiskBudgetMB: 4096,
      ...voice,
    },
  } as any)
  clearConfigCache()
}

const flush = () => new Promise((r) => setImmediate(r))

// --- validateWsMessage (layer 1) ----------------------------------------------

test("validateWsMessage: get_state always valid", () => {
  assert.equal(validateWsMessage({ type: "voice.model.get_state" }).valid, true)
})

test("validateWsMessage: mutators require source:settings", () => {
  assert.equal(
    validateWsMessage({ type: "voice.model.download", modelId: "medium" }).valid,
    false,
  )
  assert.equal(
    validateWsMessage({ type: "voice.model.download", modelId: "medium", source: "settings" })
      .valid,
    true,
  )
  assert.equal(
    validateWsMessage({ type: "voice.model.cancel", modelId: "medium" }).valid,
    false,
  )
  assert.equal(
    validateWsMessage({ type: "voice.model.delete", modelId: "medium", source: "settings" }).valid,
    true,
  )
  assert.equal(
    validateWsMessage({ type: "voice.model.set_active", modelId: "medium" }).valid,
    false,
  )
  assert.equal(
    validateWsMessage({ type: "voice.model.set_engine", engine: "local" }).valid,
    false,
  )
  assert.equal(
    validateWsMessage({ type: "voice.model.set_engine", engine: "local", source: "settings" })
      .valid,
    true,
  )
  assert.equal(
    validateWsMessage({ type: "voice.model.set_engine", engine: "cloud", source: "settings" })
      .valid,
    false,
  )
})

test("validateWsMessage: invalid modelId rejected", () => {
  assert.equal(
    validateWsMessage({
      type: "voice.model.download",
      modelId: "tiny",
      source: "settings",
    }).valid,
    false,
  )
})

test("binary download validation permits CUDA, Vulkan, and the unpublished Metal candidate", () => {
  const msg = { type: "voice.binary.download", source: "settings" }
  assert.equal(validateWsMessage(msg).valid, true)
  assert.equal(validateWsMessage({ ...msg, backend: "cuda" }).valid, true)
  assert.equal(validateWsMessage({ ...msg, backend: "vulkan" }).valid, true)
  assert.equal(validateWsMessage({ ...msg, backend: "metal" }).valid, true)
  for (const backend of ["cpu", "DML", null, { arch: "win-x64-cuda" }]) {
    assert.equal(validateWsMessage({ ...msg, backend }).valid, false)
  }
})

test("binary cancel validation accepts only CPU, CUDA, Vulkan or a legacy omission", () => {
  const msg = { type: "voice.binary.cancel", source: "settings" }
  assert.equal(validateWsMessage(msg).valid, true)
  for (const backend of ["cpu", "cuda", "vulkan"]) {
    assert.equal(validateWsMessage({ ...msg, backend }).valid, true)
  }
  for (const backend of ["DML", null, { arch: "win-x64-cuda" }]) {
    assert.equal(validateWsMessage({ ...msg, backend }).valid, false)
  }
})

test("binary cancel belt rejects an invalid backend", async () => {
  const result = await handleVoiceModelMessageRaw(
    { type: "voice.binary.cancel", source: "settings", backend: "win-x64-cuda" }, EXT_CTX,
  )
  assert.equal(result.code, "INVALID_BACKEND")
})

test("Metal download is refused before any installer runs", async () => {
  const result = await handleVoiceModelMessageRaw(
    { type: "voice.binary.download", source: "settings", backend: "metal" },
    EXT_CTX,
    { downloadBinaryImpl: async () => { assert.fail("unpublished Metal candidate reached the installer") } },
  )
  assert.equal(result.code, "CANDIDATE_UNPUBLISHED")
  assert.match(result.error, /尚未随公开包发布/)
})

test("binary download belt rejects invalid backends and GPU requests on unsupported platforms", async () => {
  const msg = { type: "voice.binary.download", source: "settings" }
  const deps = {
    platform: "linux" as const,
    downloadBinaryImpl: async () => { assert.fail("invalid request reached the downloader") },
  }
  const invalid = await handleVoiceModelMessageRaw({ ...msg, backend: "win-x64-cuda" }, EXT_CTX, deps)
  assert.equal(invalid.code, "INVALID_BACKEND")
  const unsupported = await handleVoiceModelMessageRaw({ ...msg, backend: "cuda" }, EXT_CTX, deps)
  assert.equal(unsupported.code, "UNSUPPORTED_BACKEND")
})

test("Vulkan install accepts matching cancellation and ignores stale CUDA and legacy CPU cancellation", { timeout: 5_000 }, async (t) => {
  resetVoiceConfig()
  t.after(_resetVoiceModelHandlersForTests)
  const messages: any[] = []
  const ctx = { ...EXT_CTX, broadcast: (msg: unknown) => messages.push(msg) }
  let finish!: () => void
  let abortCount = 0
  const finished = new Promise<void>((resolve) => { finish = resolve })
  const response = await handleVoiceModelMessageRaw({
    type: "voice.binary.download", source: "settings", backend: "vulkan",
    arch: "win-x64-cuda", destDir: "ignore",
  }, ctx, {
    platform: "win32",
    arch: "x64",
    downloadBinaryImpl: async (opts) => {
      assert.equal(opts?.arch, "win-x64-vulkan")
      assert.equal(opts?.destDir, path.join(TEST_DATA_DIR, "bin", "whisper", "win-x64", "vulkan"))
      opts?.onProgress?.({ phase: "download", totalBytes: 100, receivedBytes: 25 })
      await new Promise<void>((resolve) => opts?.signal?.addEventListener("abort", () => {
        abortCount++
        resolve()
      }, { once: true }))
      finish()
      return { primaryPath: "fixture", destDir: opts?.destDir ?? "", arch: "win-x64-vulkan", version: "fixture" }
    },
  })
  assert.equal(response.status, "started")
  assert.equal(response.backend, "vulkan")
  assert.equal(messages.find((msg) => msg.type === "voice.binary.progress")?.backend, "vulkan")
  const cancelRequest = { type: "voice.binary.cancel", source: "settings" }
  const staleGpu = await handleVoiceModelMessageRaw({ ...cancelRequest, backend: "cuda" }, ctx)
  assert.deepEqual(staleGpu, { type: "voice.binary.cancel.result", ok: true, status: "not-running", backend: "cuda" })
  const legacyCpu = await handleVoiceModelMessageRaw(cancelRequest, ctx)
  assert.deepEqual(legacyCpu, { type: "voice.binary.cancel.result", ok: true, status: "not-running", backend: "cpu" })
  assert.equal(abortCount, 0)
  const cancel = await handleVoiceModelMessageRaw({ ...cancelRequest, backend: "vulkan" }, ctx)
  assert.deepEqual(cancel, { type: "voice.binary.cancel.result", ok: true, status: "cancelling", backend: "vulkan" })
  await finished
  assert.equal(abortCount, 1)
})

// --- handler belt (layer 2) ---------------------------------------------------

test("belt: set_engine missing source → INVALID_SOURCE", async () => {
  resetVoiceConfig()
  const r = await handleVoiceModelMessage({ type: "voice.model.set_engine", engine: "browser" })
  assert.equal(r.type, "error")
  assert.equal(r.family, "voice.model")
  assert.equal(r.code, "INVALID_SOURCE")
})

test("belt: download missing source → INVALID_SOURCE", async () => {
  resetVoiceConfig()
  const r = await handleVoiceModelMessage({ type: "voice.model.download", modelId: "medium" })
  assert.equal(r.type, "error")
  assert.equal(r.code, "INVALID_SOURCE")
})

// --- get_state shape ----------------------------------------------------------

test("get_state: shape includes models/binary/budget/whisperRoot", async () => {
  resetVoiceConfig()
  const r = await handleVoiceModelMessage({ type: "voice.model.get_state" })
  assert.equal(r.type, "voice.model.state")
  assert.equal(r.sttEngine, "browser")
  assert.equal(r.localModelId, "medium")
  assert.ok(["small", "medium"].includes(r.recommendedModelId))
  assert.ok(r.models)
  assert.ok(r.models.small)
  assert.ok(r.models.medium)
  assert.ok(r.models["large-v3-turbo"])
  assert.equal(r.models.medium.status, "absent")
  assert.equal(r.lastDownloadError, null)
  assert.ok(r.binary)
  assert.ok(
    r.binary.status === "ready" ||
      r.binary.status === "not_found" ||
      r.binary.status === "hash_mismatch" ||
      r.binary.status === "unsupported_arch",
  )
  assert.equal(typeof r.diskBudgetMB, "number")
  assert.equal(typeof r.diskUsedMB, "number")
  assert.equal(typeof r.whisperRoot, "string")
  assert.ok(r.whisperRoot.includes("whisper") || r.whisperRoot.length > 0)
  if (process.platform === "darwin" && process.arch === "arm64") {
    assert.deepEqual(r.metalCandidate, {
      candidate: true, published: false, selected: false, reason: "unpublished",
    })
  } else {
    assert.equal(r.metalCandidate, undefined)
  }
})

// --- set_engine gates ---------------------------------------------------------

test("set_engine local with no ready model → NO_READY_MODEL, zero config write", async () => {
  resetVoiceConfig({ sttEngine: "browser", localModelId: "medium" })
  const before = getConfig().voice?.sttEngine
  assert.equal(before, "browser")

  const r = await handleVoiceModelMessage(
    { type: "voice.model.set_engine", engine: "local", source: "settings", privacy_ack_v2: true },
    {},
    {
      listReady: () => [],
      probe: () => ({ status: "absent" }),
    },
  )
  assert.equal(r.type, "error")
  assert.equal(r.code, "NO_READY_MODEL")
  assert.equal(getConfig().voice?.sttEngine, "browser")
})

test("saving and enabling external chat ASR commits both fields only with consent and valid credentials", async () => {
  resetVoiceConfig({ sttEngine: "local" })
  const request = {
    type: "voice.external.set", source: "settings", style: "openai", model: "fixture-asr",
    baseUrl: "https://asr.example.test/v1", apiKey: "fixture-external-key",
  }
  const saved = await handleVoiceModelMessage(request)
  assert.equal(saved.sttEngine, "local")
  assert.equal(saved.external.model, "fixture-asr")
  const before = getConfig().voice
  const rejected = { ...request, enable: true, model: "changed" }
  assert.equal(validateWsMessage(rejected).valid, false)
  assert.equal((await handleVoiceModelMessage(rejected)).type, "error")
  assert.deepEqual(getConfig().voice, before)
  assert.equal((await handleVoiceModelMessage({ ...rejected, privacy_ack_external_v1: true, apiKey: "" })).type, "error")
  assert.deepEqual(getConfig().voice, before)
  const accepted = { ...rejected, privacy_ack_external_v1: true }
  assert.equal(validateWsMessage(accepted).valid, true)
  const receipt = await handleVoiceModelMessage(accepted)
  assert.equal(receipt.sttEngine, "external")
  assert.equal(receipt.external.model, "changed")
  assert.equal(receipt.external.keyConfigured, true)
  clearConfigCache()
  assert.equal(getConfig().voice?.sttEngine, "external")
  assert.equal(getConfig().voice?.external?.model, "changed")
})

test("chat ASR binds saved credentials to the canonical endpoint for both save actions", async () => {
  const sameRoute = "https://ASR.example.test:443/v1/audio/transcriptions/"
  const endpoint = "https://asr.example.test/v1"
  for (const activation of [{}, { enable: true, privacy_ack_external_v1: true }]) {
    resetVoiceConfig({ sttEngine: "local" })
    const save = (patch: object) => handleVoiceModelMessage({ type: "voice.external.set", source: "settings", ...patch })
    await save({ style: "openai", baseUrl: endpoint, model: "first", apiKey: "first-key" })
    const alias = await save({ baseUrl: sameRoute, model: "edited", apiKey: "***", ...activation })
    assert.equal(alias.type, "voice.model.state")
    const before = getConfig().voice
    assert.equal(before?.external?.apiKey, "first-key")
    for (const patch of [
      { baseUrl: "https://other.example.test/v1" }, { baseUrl: "https://asr.example.test/other", apiKey: "***" },
      { style: "deepseek", baseUrl: endpoint, apiKey: " *** " }, { apiKey: "   " },
    ]) {
      const result = await save({ ...patch, ...activation })
      assert.equal(result.type, "error")
      assert.match(result.error, /密钥/)
      clearConfigCache()
      assert.deepEqual(getConfig().voice, before)
    }
    const changed = await save({ style: "deepseek", baseUrl: endpoint, apiKey: "new-key", ...activation })
    assert.equal(changed.type, "voice.model.state")
    assert.equal(changed.sttEngine, activation.enable ? "external" : "local")
    assert.equal(getConfig().voice?.external?.apiKey, "new-key")
  }
})

test("set_engine browser always allowed", async () => {
  resetVoiceConfig({ sttEngine: "local", localModelId: "medium" })
  // Force local on disk without ready models (config can be in this state after delete)
  setVoiceFields({ sttEngine: "local" })
  const r = await handleVoiceModelMessage({
    type: "voice.model.set_engine",
    engine: "browser",
    source: "settings",
  })
  assert.equal(r.type, "voice.model.state")
  assert.equal(r.sttEngine, "browser")
  assert.equal(getConfig().voice?.sttEngine, "browser")
})

test("set_engine local with ready model → writes local", async () => {
  resetVoiceConfig({ sttEngine: "browser", localModelId: "medium" })
  const r = await handleVoiceModelMessage(
    { type: "voice.model.set_engine", engine: "local", source: "settings", privacy_ack_v2: true },
    {},
    {
      listReady: () => ["medium"] as WhisperModelId[],
      probe: (id: string) => (id === "medium" ? { status: "ready" } : { status: "absent" }),
      buildState: async () =>
        ({
          type: "voice.model.state",
          sttEngine: "local",
          localModelId: "medium",
          recommendedModelId: "medium",
          models: { medium: { status: "ready" } },
          binary: { status: "not_found" },
          diskBudgetMB: 4096,
          diskUsedMB: 0,
          whisperRoot: "/tmp/w",
        }) as any,
    },
  )
  assert.notEqual(r.type, "error")
  assert.equal(getConfig().voice?.sttEngine, "local")
  assert.equal(getConfig().voice?.localModelId, "medium")
})

// --- set_active ---------------------------------------------------------------

test("set_active incomplete → MODEL_NOT_READY, zero write", async () => {
  resetVoiceConfig({ localModelId: "medium" })
  const r = await handleVoiceModelMessage(
    { type: "voice.model.set_active", modelId: "small", source: "settings" },
    {},
    {
      probe: () => ({ status: "incomplete" }),
    },
  )
  assert.equal(r.type, "error")
  assert.equal(r.code, "MODEL_NOT_READY")
  assert.equal(getConfig().voice?.localModelId, "medium")
})

test("set_active ready → writes localModelId", async () => {
  resetVoiceConfig({ localModelId: "medium" })
  const r = await handleVoiceModelMessage(
    { type: "voice.model.set_active", modelId: "small", source: "settings" },
    {},
    {
      probe: (id: string) => (id === "small" ? { status: "ready" } : { status: "absent" }),
      buildState: async () =>
        ({
          type: "voice.model.state",
          sttEngine: "browser",
          localModelId: "small",
          recommendedModelId: "medium",
          models: { small: { status: "ready" } },
          binary: { status: "not_found" },
          diskBudgetMB: 4096,
          diskUsedMB: 0,
          whisperRoot: "/tmp/w",
        }) as any,
    },
  )
  assert.equal(r.type, "voice.model.state")
  assert.equal(getConfig().voice?.localModelId, "small")
})

// --- download mutex / mock ----------------------------------------------------

test("download: started + progress broadcast with mock downloadImpl", async () => {
  resetVoiceConfig()
  const broadcasts: any[] = []
  let release!: () => void
  const pending = new Promise<void>((res) => {
    release = res
  })

  const r = await handleVoiceModelMessage(
    { type: "voice.model.download", modelId: "medium", source: "settings" },
    { broadcast: (d: any) => broadcasts.push(d) },
    {
      probe: () => ({ status: "absent" }),
      downloadImpl: async (_id: string, opts: any) => {
        opts?.onProgress?.({
          modelId: "medium",
          file: "ggml-medium.bin",
          receivedBytes: 100,
          totalBytes: 1000,
        })
        await pending
      },
      buildState: async (opts: any) =>
        ({
          type: "voice.model.state",
          sttEngine: "browser",
          localModelId: "medium",
          recommendedModelId: "medium",
          models: {
            medium: {
              status: opts?.downloadingModelIds
                ? [...opts.downloadingModelIds].includes("medium")
                  ? "downloading"
                  : "absent"
                : "absent",
            },
          },
          binary: { status: "not_found" },
          diskBudgetMB: 4096,
          diskUsedMB: 0,
          whisperRoot: "/tmp/w",
        }) as any,
    },
  )
  assert.equal(r.status, "started")
  await flush()
  assert.ok(broadcasts.some((b) => b.type === "voice.model.state"))
  assert.ok(
    broadcasts.some(
      (b) => b.type === "voice.model.progress" && b.modelId === "medium" && b.file === "ggml-medium.bin",
    ),
  )
  release()
  for (let i = 0; i < 8; i++) await flush()
})

test("download fail: get_state hydrates lastDownloadError; success clears", async () => {
  resetVoiceConfig()
  const broadcasts: any[] = []
  await handleVoiceModelMessage(
    { type: "voice.model.download", modelId: "medium", source: "settings" },
    { broadcast: (d: any) => broadcasts.push(d) },
    {
      probe: () => ({ status: "absent" }),
      downloadImpl: async () => {
        throw new Error("HTTP 403 huggingface.co")
      },
      buildState: async () =>
        ({
          type: "voice.model.state",
          sttEngine: "browser",
          localModelId: "medium",
          recommendedModelId: "medium",
          models: { medium: { status: "absent" } },
          binary: { status: "not_found" },
          diskBudgetMB: 4096,
          diskUsedMB: 0,
          whisperRoot: "/tmp/w",
        }) as any,
    },
  )
  for (let i = 0; i < 12; i++) await flush()
  const failedState = broadcasts.find(
    (b) => b.type === "voice.model.state" && b.lastDownloadError,
  )
  assert.ok(failedState)
  assert.match(String(failedState.lastDownloadError), /HTTP 403/)
  const hydrated = await handleVoiceModelMessage({ type: "voice.model.get_state" })
  assert.match(String(hydrated.lastDownloadError), /HTTP 403/)

  await handleVoiceModelMessage(
    { type: "voice.model.download", modelId: "medium", source: "settings" },
    { broadcast: () => {} },
    {
      probe: () => ({ status: "absent" }),
      downloadImpl: async () => {},
      buildState: async () =>
        ({
          type: "voice.model.state",
          sttEngine: "browser",
          localModelId: "medium",
          recommendedModelId: "medium",
          models: { medium: { status: "ready" } },
          binary: { status: "not_found" },
          diskBudgetMB: 4096,
          diskUsedMB: 0,
          whisperRoot: "/tmp/w",
        }) as any,
    },
  )
  for (let i = 0; i < 12; i++) await flush()
  const afterOk = await handleVoiceModelMessage({ type: "voice.model.get_state" })
  assert.equal(afterOk.lastDownloadError, null)
})

test("download refused while delete in progress", async () => {
  resetVoiceConfig()
  let releaseDelete!: () => void
  const deleteGate = new Promise<void>((res) => {
    releaseDelete = res
  })

  // Start a slow delete in the background via concurrent call
  const deleteP = handleVoiceModelMessage(
    { type: "voice.model.delete", modelId: "small", source: "settings" },
    {},
    {
      deleteImpl: async () => {
        await deleteGate
      },
      buildState: async () =>
        ({
          type: "voice.model.state",
          sttEngine: "browser",
          localModelId: "medium",
          recommendedModelId: "medium",
          models: {},
          binary: { status: "not_found" },
          diskBudgetMB: 4096,
          diskUsedMB: 0,
          whisperRoot: "/tmp/w",
        }) as any,
    },
  )
  await flush()

  const dl = await handleVoiceModelMessage(
    { type: "voice.model.download", modelId: "medium", source: "settings" },
    {},
    {
      probe: () => ({ status: "absent" }),
      downloadImpl: async () => {
        throw new Error("should not run")
      },
    },
  )
  assert.equal(dl.type, "error")
  assert.equal(dl.code, "DELETE_IN_PROGRESS")

  releaseDelete()
  await deleteP
  _resetVoiceModelHandlersForTests()
})

// --- delete forces browser when active local ----------------------------------

test("delete active model while engine=local → force browser", async () => {
  resetVoiceConfig({ sttEngine: "local", localModelId: "medium" })
  const r = await handleVoiceModelMessage(
    { type: "voice.model.delete", modelId: "medium", source: "settings" },
    {},
    {
      deleteImpl: async () => {
        /* ok */
      },
      buildState: async () =>
        ({
          type: "voice.model.state",
          sttEngine: getConfig().voice?.sttEngine ?? "browser",
          localModelId: "medium",
          recommendedModelId: "medium",
          models: { medium: { status: "absent" } },
          binary: { status: "not_found" },
          diskBudgetMB: 4096,
          diskUsedMB: 0,
          whisperRoot: "/tmp/w",
        }) as any,
    },
  )
  assert.notEqual(r.type, "error")
  assert.equal(getConfig().voice?.sttEngine, "browser")
})

// --- download does not write localModelId (#884) --------------------------------

function stateEchoBuildState(): (opts?: any) => Promise<any> {
  return async () =>
    ({
      type: "voice.model.state",
      sttEngine: getConfig().voice?.sttEngine ?? "browser",
      localModelId: getConfig().voice?.localModelId ?? "medium",
      recommendedModelId: "medium",
      models: {},
      binary: { status: "not_found" },
      diskBudgetMB: 4096,
      diskUsedMB: 0,
      whisperRoot: "/tmp/w",
    }) as any
}

test("download completion does not replace localModelId when the configured model is not ready", async () => {
  resetVoiceConfig({ sttEngine: "browser", localModelId: "medium" })
  const r = await handleVoiceModelMessage(
    { type: "voice.model.download", modelId: "small", source: "settings" },
    { broadcast: () => {} },
    {
      probe: () => ({ status: "absent" }),
      downloadImpl: async () => {
        /* success */
      },
      buildState: stateEchoBuildState(),
    },
  )
  assert.equal(r.status, "started")
  for (let i = 0; i < 8; i++) await flush()
  assert.equal(getConfig().voice?.localModelId, "medium")
  assert.equal(getConfig().voice?.sttEngine, "browser")
})

test("download completion keeps localModelId when configured active model is ready", async () => {
  resetVoiceConfig({ sttEngine: "local", localModelId: "medium" })
  const r = await handleVoiceModelMessage(
    { type: "voice.model.download", modelId: "small", source: "settings" },
    { broadcast: () => {} },
    {
      probe: (id: string) => (id === "medium" ? { status: "ready" } : { status: "absent" }),
      downloadImpl: async () => {
        /* success */
      },
      buildState: stateEchoBuildState(),
    },
  )
  assert.equal(r.status, "started")
  for (let i = 0; i < 8; i++) await flush()
  assert.equal(getConfig().voice?.localModelId, "medium")
  assert.equal(getConfig().voice?.sttEngine, "local")
})

test("download already-ready path does not replace the current model", async () => {
  resetVoiceConfig({ sttEngine: "browser", localModelId: "large-v3-turbo" })
  const r = await handleVoiceModelMessage(
    { type: "voice.model.download", modelId: "small", source: "settings" },
    { broadcast: () => {} },
    {
      probe: (id: string) => (id === "small" ? { status: "ready" } : { status: "absent" }),
      downloadImpl: async () => {
        throw new Error("should not run (already ready)")
      },
      buildState: stateEchoBuildState(),
    },
  )
  assert.equal(r.download, "already-ready")
  assert.equal(getConfig().voice?.localModelId, "large-v3-turbo")
  assert.equal(getConfig().voice?.sttEngine, "browser")
})

// --- #884: get_state keeps the user's model across reopen, absence, re-download ---

test("get_state does not replace localModelId when it is absent and another model is ready", async () => {
  resetVoiceConfig({ sttEngine: "local", localModelId: "medium" })
  const r = await handleVoiceModelMessage(
    { type: "voice.model.get_state" },
    {},
    {
      probe: (id: string) => (id === "medium" ? { status: "absent" } : { status: "ready" }),
      listReady: () => ["large-v3-turbo", "small"] as WhisperModelId[],
      buildState: stateEchoBuildState(),
    },
  )
  assert.equal(r.type, "voice.model.state")
  assert.equal(getConfig().voice?.localModelId, "medium")
  assert.equal(getConfig().voice?.localModelAutoCorrectedFrom, undefined)
  assert.equal(getConfig().voice?.sttEngine, "local")
})

test("get_state reopen keeps a ready explicit model", async () => {
  resetVoiceConfig({ sttEngine: "local", localModelId: "large-v3-turbo" })
  const deps = {
    probe: (id: string) => (id === "large-v3-turbo" ? { status: "ready" as const } : { status: "ready" as const }),
    listReady: () => ["small", "medium", "large-v3-turbo"] as WhisperModelId[],
    buildState: stateEchoBuildState(),
  }
  const first = await handleVoiceModelMessage({ type: "voice.model.get_state" }, {}, deps)
  const second = await handleVoiceModelMessage({ type: "voice.model.get_state" }, {}, deps)
  assert.equal(first.type, "voice.model.state")
  assert.equal(second.type, "voice.model.state")
  assert.equal(getConfig().voice?.localModelId, "large-v3-turbo")
  assert.equal(getConfig().voice?.localModelAutoCorrectedFrom, undefined)
})

test("get_state does not correct when engine=browser", async () => {
  resetVoiceConfig({ sttEngine: "browser", localModelId: "large-v3-turbo" })
  const r = await handleVoiceModelMessage(
    { type: "voice.model.get_state" },
    {},
    {
      probe: () => ({ status: "absent" }),
      listReady: () => ["small"] as WhisperModelId[],
      buildState: stateEchoBuildState(),
    },
  )
  assert.equal(r.type, "voice.model.state")
  assert.equal(getConfig().voice?.localModelId, "large-v3-turbo")
})

test("get_state leaves config when no ready model exists", async () => {
  resetVoiceConfig({ sttEngine: "local", localModelId: "medium" })
  const r = await handleVoiceModelMessage(
    { type: "voice.model.get_state" },
    {},
    {
      probe: () => ({ status: "absent" }),
      listReady: () => [] as WhisperModelId[],
      buildState: stateEchoBuildState(),
    },
  )
  assert.equal(r.type, "voice.model.state")
  assert.equal(getConfig().voice?.localModelId, "medium")
})

// --- A2 restore: stashed explicit preference is never lost -----------------------

test("get_state does not stash or replace an explicit model that is absent", async () => {
  resetVoiceConfig({ sttEngine: "local", localModelId: "large-v3-turbo" })
  const r = await handleVoiceModelMessage(
    { type: "voice.model.get_state" },
    {},
    {
      probe: (id: string) => (id === "large-v3-turbo" ? { status: "absent" } : { status: "ready" }),
      listReady: () => ["small"] as WhisperModelId[],
      buildState: stateEchoBuildState(),
    },
  )
  assert.equal(r.type, "voice.model.state")
  assert.equal(getConfig().voice?.localModelId, "large-v3-turbo")
  assert.equal(getConfig().voice?.localModelAutoCorrectedFrom, undefined)
})

test("get_state leaves an unrestored stash in place while that model is absent", async () => {
  resetVoiceConfig({
    sttEngine: "local",
    localModelId: "medium",
    localModelAutoCorrectedFrom: "large-v3-turbo",
  })
  const r = await handleVoiceModelMessage(
    { type: "voice.model.get_state" },
    {},
    {
      probe: (id: string) => (id === "small" ? { status: "ready" } : { status: "absent" }),
      listReady: () => ["small"] as WhisperModelId[],
      buildState: stateEchoBuildState(),
    },
  )
  assert.equal(r.type, "voice.model.state")
  assert.equal(getConfig().voice?.localModelId, "medium")
  assert.equal(getConfig().voice?.localModelAutoCorrectedFrom, "large-v3-turbo")
})

test("re-download of the selected absent model keeps that model id", async () => {
  resetVoiceConfig({ sttEngine: "local", localModelId: "large-v3-turbo" })
  let largeReady = false
  const deps = {
    probe: (id: string) => {
      if (id === "large-v3-turbo") return largeReady ? { status: "ready" as const } : { status: "absent" as const }
      return { status: "ready" as const }
    },
    listReady: () => (largeReady ? ["small", "large-v3-turbo"] : ["small"]) as WhisperModelId[],
    downloadImpl: async () => {
      largeReady = true
    },
    buildState: stateEchoBuildState(),
  }
  const before = await handleVoiceModelMessage({ type: "voice.model.get_state" }, {}, deps)
  assert.equal(before.type, "voice.model.state")
  assert.equal(getConfig().voice?.localModelId, "large-v3-turbo")
  const started = await handleVoiceModelMessage(
    { type: "voice.model.download", modelId: "large-v3-turbo", source: "settings" },
    { broadcast: () => {} },
    deps,
  )
  assert.equal(started.status, "started")
  for (let i = 0; i < 8; i++) await flush()
  const after = await handleVoiceModelMessage({ type: "voice.model.get_state" }, {}, deps)
  assert.equal(after.type, "voice.model.state")
  assert.equal(getConfig().voice?.localModelId, "large-v3-turbo")
  assert.equal(getConfig().voice?.localModelAutoCorrectedFrom, undefined)
  assert.equal(getConfig().voice?.sttEngine, "local")
})

test("get_state does not restore a ready stash when the current model cannot run", async () => {
  resetVoiceConfig({
    sttEngine: "local",
    localModelId: "small",
    localModelAutoCorrectedFrom: "large-v3-turbo",
  })
  const r = await handleVoiceModelMessage(
    { type: "voice.model.get_state" },
    {},
    {
      probe: (id: string) => (id === "small" ? { status: "absent" } : { status: "ready" }),
      listReady: () => ["medium", "large-v3-turbo"] as WhisperModelId[],
      buildState: stateEchoBuildState(),
    },
  )
  assert.equal(r.type, "voice.model.state")
  assert.equal(getConfig().voice?.localModelId, "small")
  clearConfigCache()
  assert.equal(getConfig().voice?.localModelAutoCorrectedFrom, "large-v3-turbo")
})

test("download completion does not restore while stashed model still probes absent", async () => {
  resetVoiceConfig({
    sttEngine: "local",
    localModelId: "small",
    localModelAutoCorrectedFrom: "large-v3-turbo",
  })
  const r = await handleVoiceModelMessage(
    { type: "voice.model.download", modelId: "large-v3-turbo", source: "settings" },
    { broadcast: () => {} },
    {
      probe: (id: string) => (id === "large-v3-turbo" ? { status: "absent" } : { status: "ready" }),
      downloadImpl: async () => {
        /* success — probe is ready-bound per id below at completion time */
      },
      buildState: stateEchoBuildState(),
    },
  )
  assert.equal(r.status, "started")
  for (let i = 0; i < 8; i++) await flush()
  // Probe still reports the stashed model absent at completion → no restore;
  // correction and stash are kept for a later ready event.
  assert.equal(getConfig().voice?.localModelId, "small")
  assert.equal(getConfig().voice?.localModelAutoCorrectedFrom, "large-v3-turbo")
})

test("download completion of a ready stash keeps the current ready model", async () => {
  resetVoiceConfig({
    sttEngine: "local",
    localModelId: "small",
    localModelAutoCorrectedFrom: "large-v3-turbo",
  })
  let largeReady = false
  const r = await handleVoiceModelMessage(
    { type: "voice.model.download", modelId: "large-v3-turbo", source: "settings" },
    { broadcast: () => {} },
    {
      probe: (id: string) => {
        if (id === "large-v3-turbo") return largeReady ? { status: "ready" } : { status: "absent" }
        return { status: "ready" }
      },
      downloadImpl: async () => {
        largeReady = true
      },
      buildState: stateEchoBuildState(),
    },
  )
  assert.equal(r.status, "started")
  for (let i = 0; i < 8; i++) await flush()
  assert.equal(getConfig().voice?.localModelId, "small")
  assert.equal(getConfig().voice?.localModelAutoCorrectedFrom, "large-v3-turbo")
  assert.equal(getConfig().voice?.sttEngine, "local")
})

test("download completion does not restore a ready stash when the current model cannot run", async () => {
  resetVoiceConfig({
    sttEngine: "local",
    localModelId: "small",
    localModelAutoCorrectedFrom: "large-v3-turbo",
  })
  let largeReady = false
  const r = await handleVoiceModelMessage(
    { type: "voice.model.download", modelId: "large-v3-turbo", source: "settings" },
    { broadcast: () => {} },
    {
      probe: (id: string) => {
        if (id === "large-v3-turbo") return largeReady ? { status: "ready" } : { status: "absent" }
        return { status: "absent" }
      },
      downloadImpl: async () => {
        largeReady = true
      },
      buildState: stateEchoBuildState(),
    },
  )
  assert.equal(r.status, "started")
  for (let i = 0; i < 8; i++) await flush()
  assert.equal(getConfig().voice?.localModelId, "small")
  assert.equal(getConfig().voice?.localModelAutoCorrectedFrom, "large-v3-turbo")
})

test("set_active is a fresh explicit choice → clears the stash", async () => {
  resetVoiceConfig({
    sttEngine: "local",
    localModelId: "small",
    localModelAutoCorrectedFrom: "large-v3-turbo",
  })
  const r = await handleVoiceModelMessage(
    { type: "voice.model.set_active", modelId: "medium", source: "settings" },
    {},
    {
      probe: () => ({ status: "ready" }),
      buildState: stateEchoBuildState(),
    },
  )
  assert.equal(r.type, "voice.model.state")
  assert.equal(getConfig().voice?.localModelId, "medium")
  assert.equal(getConfig().voice?.localModelAutoCorrectedFrom, undefined)
})

test("delete of the stashed model clears the stash", async () => {
  resetVoiceConfig({
    sttEngine: "local",
    localModelId: "small",
    localModelAutoCorrectedFrom: "large-v3-turbo",
  })
  const r = await handleVoiceModelMessage(
    { type: "voice.model.delete", modelId: "large-v3-turbo", source: "settings" },
    { broadcast: () => {} },
    {
      deleteImpl: async () => {
        /* success */
      },
      probe: () => ({ status: "ready" }),
      buildState: stateEchoBuildState(),
    },
  )
  assert.equal(r.deleted, true)
  assert.equal(getConfig().voice?.localModelAutoCorrectedFrom, undefined)
  // Deleted model was not the active one → engine untouched
  assert.equal(getConfig().voice?.sttEngine, "local")
})

test("set_engine local does not replace an absent explicit model with medium", async () => {
  resetVoiceConfig({ sttEngine: "browser", localModelId: "large-v3-turbo" })
  const r = await handleVoiceModelMessage(
    { type: "voice.model.set_engine", engine: "local", privacy_ack_v2: true, source: "settings" },
    {},
    {
      probe: (id: string) => (id === "large-v3-turbo" ? { status: "absent" } : { status: "ready" }),
      listReady: () => ["medium", "small"] as WhisperModelId[],
      buildState: stateEchoBuildState(),
    },
  )
  assert.equal(r.type, "error")
  assert.equal(r.code, "SELECTED_MODEL_NOT_READY")
  assert.equal(r.modelId, "large-v3-turbo")
  assert.equal(getConfig().voice?.sttEngine, "browser")
  assert.equal(getConfig().voice?.localModelId, "large-v3-turbo")
  assert.equal(getConfig().voice?.localModelAutoCorrectedFrom, undefined)
})

test("set_engine local keeps a ready current model and the older stash", async () => {
  resetVoiceConfig({
    sttEngine: "browser",
    localModelId: "small",
    localModelAutoCorrectedFrom: "large-v3-turbo",
  })
  const r = await handleVoiceModelMessage(
    { type: "voice.model.set_engine", engine: "local", privacy_ack_v2: true, source: "settings" },
    {},
    {
      probe: () => ({ status: "ready" }),
      listReady: () => ["medium", "small", "large-v3-turbo"] as WhisperModelId[],
      buildState: stateEchoBuildState(),
    },
  )
  assert.equal(r.type, "voice.model.state")
  assert.equal(getConfig().voice?.sttEngine, "local")
  assert.equal(getConfig().voice?.localModelId, "small")
  assert.equal(getConfig().voice?.localModelAutoCorrectedFrom, "large-v3-turbo")
})

test("set_engine local keeps a ready medium or large-v3-turbo selection", async () => {
  for (const modelId of ["medium", "large-v3-turbo"] as const) {
    resetVoiceConfig({ sttEngine: "browser", localModelId: modelId })
    const r = await handleVoiceModelMessage(
      { type: "voice.model.set_engine", engine: "local", privacy_ack_v2: true, source: "settings" },
      {},
      {
        probe: () => ({ status: "ready" }),
        listReady: () => ["small", "medium", "large-v3-turbo"] as WhisperModelId[],
        buildState: stateEchoBuildState(),
      },
    )
    assert.equal(r.type, "voice.model.state")
    assert.equal(getConfig().voice?.sttEngine, "local")
    assert.equal(getConfig().voice?.localModelId, modelId)
    assert.equal(getConfig().voice?.localModelAutoCorrectedFrom, undefined)
  }
})

test("set_engine local does not restore a ready stash when the current model cannot run", async () => {
  resetVoiceConfig({
    sttEngine: "browser",
    localModelId: "small",
    localModelAutoCorrectedFrom: "large-v3-turbo",
  })
  const r = await handleVoiceModelMessage(
    { type: "voice.model.set_engine", engine: "local", privacy_ack_v2: true, source: "settings" },
    {},
    {
      probe: (id: string) => (id === "small" ? { status: "absent" } : { status: "ready" }),
      listReady: () => ["medium", "large-v3-turbo"] as WhisperModelId[],
      buildState: stateEchoBuildState(),
    },
  )
  assert.equal(r.type, "error")
  assert.equal(r.code, "SELECTED_MODEL_NOT_READY")
  assert.equal(r.modelId, "small")
  assert.equal(getConfig().voice?.sttEngine, "browser")
  assert.equal(getConfig().voice?.localModelId, "small")
  assert.equal(getConfig().voice?.localModelAutoCorrectedFrom, "large-v3-turbo")
})

test("get_state keeps a ready current model when the older stash is also ready", async () => {
  resetVoiceConfig({
    sttEngine: "local",
    localModelId: "small",
    localModelAutoCorrectedFrom: "large-v3-turbo",
  })
  const r = await handleVoiceModelMessage(
    { type: "voice.model.get_state" },
    {},
    {
      probe: () => ({ status: "ready" }),
      listReady: () => ["small", "medium", "large-v3-turbo"] as WhisperModelId[],
      buildState: stateEchoBuildState(),
    },
  )
  assert.equal(r.type, "voice.model.state")
  assert.equal(getConfig().voice?.localModelId, "small")
  assert.equal(getConfig().voice?.localModelAutoCorrectedFrom, "large-v3-turbo")
  assert.equal(getConfig().voice?.sttEngine, "local")
})

test("set_engine local with no ready model → zero write, existing stash preserved", async () => {
  resetVoiceConfig({
    sttEngine: "browser",
    localModelId: "small",
    localModelAutoCorrectedFrom: "large-v3-turbo",
  })
  const r = await handleVoiceModelMessage(
    { type: "voice.model.set_engine", engine: "local", privacy_ack_v2: true, source: "settings" },
    {},
    {
      probe: () => ({ status: "absent" }),
      listReady: () => [] as WhisperModelId[],
      buildState: stateEchoBuildState(),
    },
  )
  assert.equal(r.type, "error")
  assert.equal(r.code, "NO_READY_MODEL")
  assert.equal(getConfig().voice?.sttEngine, "browser")
  assert.equal(getConfig().voice?.localModelId, "small")
  assert.equal(getConfig().voice?.localModelAutoCorrectedFrom, "large-v3-turbo")
})

test("get_state steady state: stash pending, current active ready → no correction, stash kept", async () => {
  resetVoiceConfig({
    sttEngine: "local",
    localModelId: "small",
    localModelAutoCorrectedFrom: "large-v3-turbo",
  })
  const r = await handleVoiceModelMessage(
    { type: "voice.model.get_state" },
    {},
    {
      probe: (id: string) => (id === "large-v3-turbo" ? { status: "absent" } : { status: "ready" }),
      listReady: () => ["small", "medium"] as WhisperModelId[],
      buildState: stateEchoBuildState(),
    },
  )
  assert.equal(r.type, "voice.model.state")
  assert.equal(getConfig().voice?.localModelId, "small")
  assert.equal(getConfig().voice?.localModelAutoCorrectedFrom, "large-v3-turbo")
})

test("download of a non-stashed model while stash exists: A1 keeps the stash", async () => {
  resetVoiceConfig({
    sttEngine: "local",
    localModelId: "small",
    localModelAutoCorrectedFrom: "large-v3-turbo",
  })
  const r = await handleVoiceModelMessage(
    { type: "voice.model.download", modelId: "medium", source: "settings" },
    { broadcast: () => {} },
    {
      probe: (id: string) => {
        if (id === "large-v3-turbo") return { status: "absent" }
        if (id === "small") return { status: "ready" }
        return { status: "absent" }
      },
      downloadImpl: async () => {
        /* success */
      },
      buildState: stateEchoBuildState(),
    },
  )
  assert.equal(r.status, "started")
  for (let i = 0; i < 8; i++) await flush()
  // Active (small) already ready → A1 no-op; stash untouched
  assert.equal(getConfig().voice?.localModelId, "small")
  assert.equal(getConfig().voice?.localModelAutoCorrectedFrom, "large-v3-turbo")
})

test("delete of active AND stashed model: single write forces browser + clears stash", async () => {
  resetVoiceConfig({
    sttEngine: "local",
    localModelId: "large-v3-turbo",
    localModelAutoCorrectedFrom: "large-v3-turbo",
  })
  const r = await handleVoiceModelMessage(
    { type: "voice.model.delete", modelId: "large-v3-turbo", source: "settings" },
    { broadcast: () => {} },
    {
      deleteImpl: async () => {
        /* success */
      },
      probe: () => ({ status: "absent" }),
      buildState: stateEchoBuildState(),
    },
  )
  assert.equal(r.deleted, true)
  assert.equal(getConfig().voice?.sttEngine, "browser")
  clearConfigCache()
  assert.equal(getConfig().voice?.localModelAutoCorrectedFrom, undefined)
})

test("#884 fictional config: open, download, refuse, cancel, explicit select, reopen", async () => {
  resetVoiceConfig({ sttEngine: "browser", localModelId: "large-v3-turbo" })
  const snap = () => ({
    engine: getConfig().voice?.sttEngine,
    id: getConfig().voice?.localModelId,
    stash: getConfig().voice?.localModelAutoCorrectedFrom,
  })
  const unchanged = { engine: "browser", id: "large-v3-turbo", stash: undefined }
  let smallReady = false
  let mediumReady = true
  const deps = {
    probe: (id: string) => {
      if (id === "small") return { status: smallReady ? "ready" as const : "absent" as const }
      if (id === "medium") return { status: mediumReady ? "ready" as const : "absent" as const }
      return { status: "absent" as const }
    },
    listReady: () => {
      const ids: WhisperModelId[] = []
      if (smallReady) ids.push("small")
      if (mediumReady) ids.push("medium")
      return ids
    },
    downloadImpl: async (modelId: string, opts?: { signal?: AbortSignal }) => {
      if (modelId === "small") {
        smallReady = true
        return
      }
      await new Promise<void>((_resolve, reject) => {
        const stop = () => reject(new Error("aborted"))
        if (opts?.signal?.aborted) return stop()
        opts?.signal?.addEventListener("abort", stop, { once: true })
      })
    },
    buildState: stateEchoBuildState(),
  }

  const opened = await handleVoiceModelMessage({ type: "voice.model.get_state" }, {}, deps)
  assert.equal(opened.type, "voice.model.state")
  assert.deepEqual(snap(), unchanged)

  const downloaded = await handleVoiceModelMessage(
    { type: "voice.model.download", modelId: "small", source: "settings" },
    { broadcast: () => {} },
    deps,
  )
  assert.equal(downloaded.status, "started")
  for (let i = 0; i < 8; i++) await flush()
  assert.equal(smallReady, true)
  assert.deepEqual(snap(), unchanged)

  const refused = await handleVoiceModelMessage(
    { type: "voice.model.set_engine", engine: "local", privacy_ack_v2: true, source: "settings" },
    {},
    deps,
  )
  assert.equal(refused.code, "SELECTED_MODEL_NOT_READY")
  assert.equal(refused.modelId, "large-v3-turbo")
  assert.deepEqual(snap(), unchanged)

  const noAck = await handleVoiceModelMessage(
    { type: "voice.model.set_engine", engine: "local", source: "settings" },
    {},
    deps,
  )
  assert.equal(noAck.code, "NEED_PRIVACY_ACK")
  assert.deepEqual(snap(), unchanged)

  mediumReady = false
  const hanging = await handleVoiceModelMessage(
    { type: "voice.model.download", modelId: "medium", source: "settings" },
    { broadcast: () => {} },
    deps,
  )
  assert.equal(hanging.status, "started")
  const cancelled = await handleVoiceModelMessage(
    { type: "voice.model.cancel", modelId: "medium", source: "settings" },
    { broadcast: () => {} },
    deps,
  )
  assert.equal(cancelled.status, "cancelling")
  for (let i = 0; i < 8; i++) await flush()
  assert.deepEqual(snap(), unchanged)

  mediumReady = true
  const picked = await handleVoiceModelMessage(
    { type: "voice.model.set_active", modelId: "medium", source: "settings" },
    {},
    deps,
  )
  assert.equal(picked.type, "voice.model.state")
  assert.deepEqual(snap(), { engine: "browser", id: "medium", stash: undefined })

  clearConfigCache()
  const reopened = await handleVoiceModelMessage({ type: "voice.model.get_state" }, {}, deps)
  assert.equal(reopened.type, "voice.model.state")
  assert.deepEqual(snap(), { engine: "browser", id: "medium", stash: undefined })

  const enabled = await handleVoiceModelMessage(
    { type: "voice.model.set_engine", engine: "local", privacy_ack_v2: true, source: "settings" },
    {},
    deps,
  )
  assert.equal(enabled.type, "voice.model.state")
  assert.deepEqual(snap(), { engine: "local", id: "medium", stash: undefined })
})

test("validateWsMessage: set_prefs fence + field shapes", () => {
  assert.equal(
    validateWsMessage({ type: "voice.model.set_prefs", autoFallbackToBrowser: false }).valid,
    false,
  )
  assert.equal(
    validateWsMessage({
      type: "voice.model.set_prefs",
      source: "settings",
      autoFallbackToBrowser: false,
    }).valid,
    true,
  )
  assert.equal(
    validateWsMessage({
      type: "voice.model.set_prefs",
      source: "settings",
      modelDownloadEndpoint: "https://hf-mirror.com",
    }).valid,
    true,
  )
  assert.equal(
    validateWsMessage({
      type: "voice.model.set_prefs",
      source: "settings",
      modelDownloadEndpoint: 42,
    }).valid,
    false,
  )
  assert.equal(
    validateWsMessage({ type: "voice.model.set_prefs", source: "settings" }).valid,
    false,
  )
})

test("belt: set_prefs missing source → INVALID_SOURCE", async () => {
  resetVoiceConfig()
  const r = await handleVoiceModelMessage({
    type: "voice.model.set_prefs",
    autoFallbackToBrowser: true,
  })
  assert.equal(r.type, "error")
  assert.equal(r.code, "INVALID_SOURCE")
})

test("set_prefs persists autoFallbackToBrowser + normalized endpoint", async () => {
  resetVoiceConfig()
  const r = await handleVoiceModelMessage({
    type: "voice.model.set_prefs",
    source: "settings",
    autoFallbackToBrowser: false,
    modelDownloadEndpoint: "https://hf-mirror.com/some/path/",
  })
  assert.equal(r.type, "voice.model.state")
  assert.equal(r.autoFallbackToBrowser, false)
  assert.equal(r.modelDownloadEndpoint, "https://hf-mirror.com")
  const v = getConfig().voice
  assert.equal(v?.autoFallbackToBrowser, false)
  assert.equal(v?.modelDownloadEndpoint, "https://hf-mirror.com")
})

test("set_prefs default state exposes autoFallbackToBrowser=true, endpoint empty", async () => {
  resetVoiceConfig()
  const r = await handleVoiceModelMessage({ type: "voice.model.get_state" })
  assert.equal(r.autoFallbackToBrowser, true)
  assert.equal(r.modelDownloadEndpoint, "")
})

test("set_prefs rejects non-https endpoint (fail-closed, zero write)", async () => {
  resetVoiceConfig()
  const r = await handleVoiceModelMessage({
    type: "voice.model.set_prefs",
    source: "settings",
    modelDownloadEndpoint: "http://hf-mirror.com",
  })
  assert.equal(r.type, "error")
  assert.equal(r.code, "INVALID_ENDPOINT")
  assert.notEqual(getConfig().voice?.modelDownloadEndpoint, "http://hf-mirror.com")
})
