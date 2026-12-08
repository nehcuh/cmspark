import "./meeting-test-data-dir"
import assert from "node:assert/strict"
import { once } from "node:events"
import fs from "node:fs"
import http from "node:http"
import type { AddressInfo } from "node:net"
import path from "node:path"
import test from "node:test"
import { clearConfigCache, getConfig, getConfigDir, getConfigRevision, saveConfig, type CompanionConfig } from "../src/config"
import { analyzeImage } from "../src/llm/vision-pipeline"
import { remoteModelCapability } from "../src/llm/reasoning-effort"
import { OpenAIProvider } from "../src/llm/providers/openai"
import { AnthropicProvider } from "../src/llm/providers/anthropic"
import { handleConfigFamily } from "../src/message-router/handlers/config"
import { createTranslationService } from "../src/meeting/meeting-translation"
import { createMiniTranslations } from "../src/mini/translation-service"
import {
  effectiveTranslationLayoutTimeout,
  probeLoopbackModelCapability,
  probeLoopbackTranslationModels,
} from "../src/model-center"

const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="
const sampleText = "注意：Payment failed，请重试。订单号 A-1042。"
const validTextReply = JSON.stringify({
  version: 1,
  detected: "mixed",
  blocks: [{
    type: "paragraph",
    text: [
      { s: "注意：", lang: "简体中文" },
      { s: "Payment failed", lang: "English", t: "支付失败" },
      { s: "，请重试。订单号 ", lang: "简体中文" },
      { s: "A-1042。", lang: "neutral" },
    ],
  }],
})
const validLayoutReply = JSON.stringify({
  version: 2,
  detected: "mixed",
  blocks: [{
    type: "paragraph",
    text: { s: sampleText, edits: [{ s: "Payment failed", t: "支付失败" }] },
  }],
})

const change = (action: object, revision = getConfigRevision()) =>
  handleConfigFamily("model.center.save", { id: "translation-req", config_revision: revision, action })
const read = () => handleConfigFamily("model.center.get", { id: "translation-req" })

async function startFixtureServer(handler: http.RequestListener) {
  const server = http.createServer(handler)
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  const port = (server.address() as AddressInfo).port
  return {
    server,
    base: `http://127.0.0.1:${port}/v1`,
    close: () => new Promise<void>(resolve => {
      server.closeAllConnections()
      server.close(() => resolve())
    }),
  }
}

async function readJsonBody(req: http.IncomingMessage): Promise<any> {
  const chunks: Buffer[] = []
  for await (const chunk of req) chunks.push(chunk as Buffer)
  return chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {}
}

test("two-tier follow uses main chat model while preserving legacy minutes inherit until explicit migration", async t => {
  const chatCalls: any[] = []
  const minutesCalls: any[] = []
  const chatServer = await startFixtureServer(async (req, res) => {
    chatCalls.push(await readJsonBody(req))
    res.setHeader("Content-Type", "application/json")
    res.end(JSON.stringify({ choices: [{ message: { content: "from-chat" }, finish_reason: "stop" }] }))
  })
  const minutesServer = await startFixtureServer(async (req, res) => {
    minutesCalls.push(await readJsonBody(req))
    res.setHeader("Content-Type", "application/json")
    res.end(JSON.stringify({ choices: [{ message: { content: "from-minutes" }, finish_reason: "stop" }] }))
  })
  t.after(async () => { await Promise.all([chatServer.close(), minutesServer.close()]) })

  await handleConfigFamily("config.set", {
    config: { llm: { protocol: "openai", base_url: chatServer.base, model_name: "main-chat-model", api_key: "fixture-chat-key" } },
  })
  const created = await change({
    kind: "create",
    name: "Minutes Profile",
    provider: { protocol: "openai", base_url: minutesServer.base, model_name: "minutes-only-model", api_key: "fixture-minutes-key" },
  })
  const minutesProfile = created.model_center.profiles.find((p: any) => p.name === "Minutes Profile")
  await change({ kind: "bind", scope: "meeting_minutes", profile_id: minutesProfile.id })

  // Simulate legacy config: translation absent (or mode="inherit" without inherit_target) while meeting_minutes_profile_id is set.
  saveConfig({
    model_center: {
      ...getConfig().model_center!,
      translation: { mode: "inherit", profile_id: null, local: null, custom: null },
    },
  })
  clearConfigCache()

  const legacyState = await read()
  assert.equal(legacyState.model_center.main_model.model_name, "main-chat-model")
  assert.equal(legacyState.model_center.translation.mode, "inherit")
  assert.equal(legacyState.model_center.translation.legacy_inherit_minutes, true)
  assert.equal(legacyState.model_center.translation.inherit_target, "meeting_minutes")

  // Before explicit migration, both display and actual HTTP delivery stay on the legacy minutes receiver.
  const mini = createMiniTranslations()
  const legacyTarget: any = await mini.handle({ id: "t1", document_id: "doc", op: "translation_target", mode: "text" }, "peer", () => true)
  assert.match(legacyTarget.target.label, /Minutes Profile/)
  assert.match(legacyTarget.target.label, /minutes-only-model/)

  const service = createTranslationService()
  const prep1: any = await service.handle({ type: "meeting.translation.prepare", v: 1, id: "p1", language: "English", text: "你好" }, "peer")
  assert.equal(prep1.model, "minutes-only-model")
  const run1: any = await service.handle({ type: "meeting.translation.run", v: 1, id: "p1", language: "English", text: "你好", token: prep1.token }, "peer")
  assert.equal(run1.text, "from-minutes")
  assert.equal(minutesCalls.length, 1)
  assert.equal(chatCalls.length, 0)

  // Updating only layout_timeout_ms while keeping inherit_target="meeting_minutes" must not silently switch the text receiver.
  await change({ kind: "set_translation", mode: "inherit", inherit_target: "meeting_minutes", layout_timeout_ms: 90_000 })
  const prepStillLegacy: any = await service.handle({ type: "meeting.translation.prepare", v: 1, id: "p1b", language: "English", text: "你好" }, "peer")
  assert.equal(prepStillLegacy.model, "minutes-only-model")

  // Explicitly migrating to "跟随主对话模型" writes inherit_target="chat" and routes to the real main chat model despite meeting_minutes_profile_id.
  const migrated = await change({ kind: "set_translation", mode: "inherit", inherit_target: "chat" })
  assert.equal(migrated.model_center.translation.legacy_inherit_minutes, false)
  assert.equal(migrated.model_center.translation.inherit_target, "chat")
  assert.equal(migrated.model_center.translation.layout_timeout_ms, 90_000)

  const newTarget: any = await mini.handle({ id: "t2", document_id: "doc", op: "translation_target", mode: "text" }, "peer", () => true)
  assert.match(newTarget.target.label, /main-chat-model/)
  assert.ok(!newTarget.target.label.includes("minutes-only-model"))

  const prep2: any = await service.handle({ type: "meeting.translation.prepare", v: 1, id: "p2", language: "English", text: "你好" }, "peer")
  assert.equal(prep2.model, "main-chat-model")
  const run2: any = await service.handle({ type: "meeting.translation.run", v: 1, id: "p2", language: "English", text: "你好", token: prep2.token }, "peer")
  assert.equal(run2.text, "from-chat")
  assert.equal(chatCalls.length, 1)
  assert.equal(minutesCalls.length, 1)

  // Explicitly binding the saved profile preserves its reference semantics.
  const bound = await change({ kind: "set_translation", mode: "profile", profile_id: minutesProfile.id })
  assert.equal(bound.model_center.translation.mode, "profile")
  assert.equal(bound.model_center.translation.profile_id, minutesProfile.id)
  const prep3: any = await service.handle({ type: "meeting.translation.prepare", v: 1, id: "p3", language: "English", text: "你好" }, "peer")
  assert.equal(prep3.model, "minutes-only-model")
})

test("requirement 1: layout screenshot receiver selects local multimodal vs vision, blocks text-only local models, and never fails over silently", async t => {
  const visionCalls: any[] = []
  const localCalls: any[] = []
  let failVision = false
  let failLocal = false

  const visionServer = await startFixtureServer(async (req, res) => {
    const body = await readJsonBody(req)
    visionCalls.push(body)
    res.setHeader("Content-Type", "application/json")
    if (failVision) { res.writeHead(500); res.end(JSON.stringify({ error: "vision down" })); return }
    res.end(JSON.stringify({ choices: [{ message: { content: validLayoutReply }, finish_reason: "stop" }] }))
  })

  const localServer = await startFixtureServer(async (req, res) => {
    res.setHeader("Content-Type", "application/json")
    if (req.url === "/api/tags") {
      res.end(JSON.stringify({ models: [{ name: "local-vl-model" }, { name: "local-text-only" }, { name: "llava-actually-text" }] }))
      return
    }
    if (req.url === "/api/show") {
      const body = await readJsonBody(req)
      if (body.model === "local-vl-model") {
        res.end(JSON.stringify({ capabilities: ["completion", "vision", "thinking"] }))
      } else {
        // Even a deceptive name like llava-actually-text is blocked when the server proves no vision capability.
        res.end(JSON.stringify({ capabilities: ["completion"] }))
      }
      return
    }
    if (req.url === "/v1/models") {
      res.end(JSON.stringify({ data: [{ id: "local-vl-model" }, { id: "local-text-only" }, { id: "llava-actually-text" }] }))
      return
    }
    const body = await readJsonBody(req)
    localCalls.push(body)
    if (failLocal) { res.writeHead(500); res.end(JSON.stringify({ error: "local down" })); return }
    res.end(JSON.stringify({ choices: [{ message: { content: validLayoutReply }, finish_reason: "stop" }] }))
  })
  t.after(async () => { await Promise.all([visionServer.close(), localServer.close()]) })

  // Case A: ONLY local multimodal service configured (config.vision.enabled = false).
  await handleConfigFamily("config.set", {
    config: {
      vision: { enabled: false, reuse_main_model: false, base_url: visionServer.base, model_name: "cloud-vision", api_key: "fixture-v-key", timeout_ms: 30_000 },
    },
  })

  // Text-only local models (including deceptive name) are rejected when saving layout_receiver="local".
  assert.equal((await change({
    kind: "set_translation", mode: "local", base_url: localServer.base, model_name: "local-text-only", layout_receiver: "local",
  })).error, "MODEL_VISION_UNSUPPORTED")
  assert.equal((await change({
    kind: "set_translation", mode: "local", base_url: localServer.base, model_name: "llava-actually-text", layout_receiver: "local",
  })).error, "MODEL_VISION_UNSUPPORTED")

  // Multimodal local model succeeds and can run Mini layout translation even with config.vision disabled.
  const savedLocal = await change({
    kind: "set_translation", mode: "local", base_url: localServer.base, model_name: "local-vl-model", layout_receiver: "local",
  })
  assert.equal(savedLocal.model_center.translation.layout_receiver, "local")

  const mini = createMiniTranslations()
  const call = (op: string, fields: object) => mini.handle({ id: "req-" + op, document_id: "doc-1", op, ...fields }, "peer", () => true) as Promise<any>
  const localTarget = (await call("translation_target", { mode: "layout" })).target
  assert.equal(localTarget.unavailable, undefined)
  assert.match(localTarget.label, /本地多模态模型/)
  assert.match(localTarget.label, /local-vl-model/)

  const localRun = await call("translation_run", {
    mode: "layout", source_language: "English", language: "简体中文", image_base64: png, expected_target: localTarget.id,
  })
  assert.equal(localRun.ok, true, JSON.stringify(localRun))
  assert.equal(localCalls.length, 1)
  assert.equal(visionCalls.length, 0)
  assert.equal(localCalls[0].model, "local-vl-model")
  assert.equal(localCalls[0].temperature, undefined)
  assert.equal(localCalls[0].reasoning_effort, undefined)

  // Case B: Enable vision too, then fail local -> MUST NOT silently fall back to visionServer.
  await handleConfigFamily("config.set", { config: { vision: { enabled: true } } })
  failLocal = true
  const failedLocal = await call("translation_run", {
    mode: "layout", source_language: "English", language: "简体中文", image_base64: png, expected_target: localTarget.id,
  })
  assert.equal(failedLocal.ok, false)
  assert.equal(visionCalls.length, 0)
  failLocal = false

  // Case C: Switch layout_receiver back to vision and fail vision -> MUST NOT silently fall back to localServer.
  await change({
    kind: "set_translation", mode: "local", base_url: localServer.base, model_name: "local-vl-model", layout_receiver: "vision",
  })
  const visionTarget = (await call("translation_target", { mode: "layout" })).target
  assert.match(visionTarget.label, /cloud-vision/)
  const localCountBefore = localCalls.length
  failVision = true
  const failedVision = await call("translation_run", {
    mode: "layout", source_language: "English", language: "简体中文", image_base64: png, expected_target: visionTarget.id,
  })
  assert.equal(failedVision.ok, false)
  assert.equal(localCalls.length, localCountBefore)
  failVision = false

  // Case D: Even if config.json is hand-edited to point layout_receiver="local" at a text-only local model, runtime refuses to send image to either endpoint.
  const disk = path.join(getConfigDir(), "config.json")
  const raw = JSON.parse(fs.readFileSync(disk, "utf8"))
  raw.model_center.translation = {
    mode: "local",
    profile_id: null,
    local: { base_url: localServer.base, model_name: "local-text-only" },
    custom: null,
    layout_receiver: "local",
  }
  fs.writeFileSync(disk, JSON.stringify(raw))
  clearConfigCache()
  const blockedTarget = (await call("translation_target", { mode: "layout" })).target
  assert.ok(blockedTarget.unavailable)
  assert.match(blockedTarget.unavailable, /不支持图像输入/)
  const visionCountBefore = visionCalls.length
  const localCountBeforeTextOnly = localCalls.length
  const blockedRun = await call("translation_run", {
    mode: "layout", source_language: "English", language: "简体中文", image_base64: png, expected_target: blockedTarget.id,
  })
  assert.equal(blockedRun.ok, false)
  assert.equal(visionCalls.length, visionCountBefore)
  assert.equal(localCalls.length, localCountBeforeTextOnly)
})

test("requirement 2 & handoff: local and remote temperature/reasoning honor verified capabilities, preserve 0, omit defaults, and never leak across models", async t => {
  const localPayloads: any[] = []
  const localServer = await startFixtureServer(async (req, res) => {
    res.setHeader("Content-Type", "application/json")
    if (req.url === "/v1/models") {
      res.end(JSON.stringify({
        data: [
          { id: "levels-vl", capabilities: ["vision"], reasoning_efforts: ["none", "low", "medium", "high"], reasoning_parameter: "reasoning_effort" },
          { id: "toggle-enable-thinking", capabilities: ["thinking"], thinking_parameter: "enable_thinking" },
          { id: "plain-unknown" },
        ],
      }))
      return
    }
    if (req.url === "/api/tags" || req.url === "/api/v0/models" || req.url === "/api/v1/models" || req.url === "/props") {
      res.writeHead(404); res.end(); return
    }
    const body = await readJsonBody(req)
    localPayloads.push(body)
    const isImage = Array.isArray(body.messages?.[0]?.content)
    res.end(JSON.stringify({
      choices: [{ message: { content: isImage ? validLayoutReply : validTextReply }, finish_reason: "stop" }],
    }))
  })
  t.after(() => localServer.close())

  // Probe verifies each model's exact capabilities honestly.
  const probed = await probeLoopbackTranslationModels(localServer.base)
  assert.equal(probed.capabilities["levels-vl"].vision, "supported")
  assert.equal(probed.capabilities["levels-vl"].reasoning_mode, "levels")
  assert.deepEqual(probed.capabilities["levels-vl"].reasoning_levels, ["none", "low", "medium", "high"])
  assert.equal(probed.capabilities["toggle-enable-thinking"].vision, "unsupported")
  assert.equal(probed.capabilities["toggle-enable-thinking"].reasoning_mode, "toggle")
  assert.deepEqual(probed.capabilities["toggle-enable-thinking"].reasoning_levels, ["none", "high"])
  assert.equal(probed.capabilities["toggle-enable-thinking"].reasoning_wire, "enable_thinking")
  assert.equal(probed.capabilities["plain-unknown"].reasoning_mode, "unknown")
  assert.deepEqual(probed.capabilities["plain-unknown"].reasoning_levels, [])
  assert.equal(probed.capabilities["plain-unknown"].reasoning_wire, "none")

  // Keep main chat settings distinct to verify translation tuning never pollutes main chat.
  await handleConfigFamily("config.set", {
    config: { llm: { protocol: "openai", base_url: localServer.base, model_name: "main-untouched", api_key: "fixture-main", temperature: 0.7, reasoning_effort: "medium" } },
  })

  const mini = createMiniTranslations()
  const runText = async () => {
    const target = (await mini.handle({ id: "t", document_id: "d", op: "translation_target", mode: "text" }, "peer", () => true) as any).target
    return mini.handle({
      id: "r", document_id: "d", op: "translation_run", mode: "text",
      source_language: "English", language: "简体中文", text: sampleText, expected_target: target.id,
    }, "peer", () => true) as Promise<any>
  }
  const runLayout = async () => {
    const target = (await mini.handle({ id: "tl", document_id: "d", op: "translation_target", mode: "layout" }, "peer", () => true) as any).target
    return mini.handle({
      id: "rl", document_id: "d", op: "translation_run", mode: "layout",
      source_language: "English", language: "简体中文", image_base64: png, expected_target: target.id,
    }, "peer", () => true) as Promise<any>
  }

  // 1) Local levels-vl with "使用模型默认" omits both temperature and reasoning_effort on wire.
  await change({ kind: "set_translation", mode: "local", base_url: localServer.base, model_name: "levels-vl", layout_receiver: "local" })
  assert.equal((await runText()).ok, true)
  assert.equal("temperature" in localPayloads.at(-1), false)
  assert.equal("reasoning_effort" in localPayloads.at(-1), false)
  assert.equal("enable_thinking" in localPayloads.at(-1), false)

  // 2) Explicit temperature=0 and reasoning_effort="high" are preserved and sent on BOTH text & local layout calls.
  const savedZero = await change({
    kind: "set_translation", mode: "local", base_url: localServer.base, model_name: "levels-vl",
    temperature: 0, reasoning_effort: "high", layout_receiver: "local",
  })
  assert.equal(savedZero.model_center.translation.local.temperature, 0)
  assert.equal(savedZero.model_center.translation.local.reasoning_effort, "high")
  assert.equal((await runText()).ok, true)
  assert.equal(localPayloads.at(-1).temperature, 0)
  assert.equal(localPayloads.at(-1).reasoning_effort, "high")
  assert.equal((await runLayout()).ok, true)
  assert.equal(localPayloads.at(-1).temperature, 0)
  assert.equal(localPayloads.at(-1).reasoning_effort, "high")

  // 3) Explicit temperature=0.9 is NOT clamped to 0.3!
  await change({
    kind: "set_translation", mode: "local", base_url: localServer.base, model_name: "levels-vl",
    temperature: 0.9, reasoning_effort: "medium", layout_receiver: "local",
  })
  assert.equal((await runText()).ok, true)
  assert.equal(localPayloads.at(-1).temperature, 0.9)
  assert.equal(localPayloads.at(-1).reasoning_effort, "medium")

  // 4) Toggle-only local model rejects "medium", accepts "none"/"high" and sends enable_thinking boolean!
  assert.equal((await change({
    kind: "set_translation", mode: "local", base_url: localServer.base, model_name: "toggle-enable-thinking",
    reasoning_effort: "medium",
  })).error, "MODEL_REASONING_UNSUPPORTED")
  await change({
    kind: "set_translation", mode: "local", base_url: localServer.base, model_name: "toggle-enable-thinking",
    reasoning_effort: "none",
  })
  assert.equal((await runText()).ok, true)
  assert.equal(localPayloads.at(-1).enable_thinking, false)
  assert.equal("reasoning_effort" in localPayloads.at(-1), false)
  await change({
    kind: "set_translation", mode: "local", base_url: localServer.base, model_name: "toggle-enable-thinking",
    reasoning_effort: "high",
  })
  assert.equal((await runText()).ok, true)
  assert.equal(localPayloads.at(-1).enable_thinking, true)

  // 5) Unknown local model rejects any reasoning_effort and sends NO reasoning parameter on wire!
  assert.equal((await change({
    kind: "set_translation", mode: "local", base_url: localServer.base, model_name: "plain-unknown",
    reasoning_effort: "low",
  })).error, "MODEL_REASONING_UNSUPPORTED")
  await change({
    kind: "set_translation", mode: "local", base_url: localServer.base, model_name: "plain-unknown",
  })
  assert.equal((await runText()).ok, true)
  assert.equal("reasoning_effort" in localPayloads.at(-1), false)
  assert.equal("thinking" in localPayloads.at(-1), false)
  assert.equal("enable_thinking" in localPayloads.at(-1), false)
  assert.equal("temperature" in localPayloads.at(-1), false)

  // 6) Remote custom model: explicit temperature 0 & 0.9, keep_saved_key on same endpoint, reject incompatible params, never pollute main chat!
  assert.equal(remoteModelCapability("openai", "https://open.bigmodel.cn/api/paas/v4", "glm-5.1").reasoning_mode, "toggle")
  assert.equal(remoteModelCapability("openai", "https://api.openai.com/v1", "gpt-5.4").temperature_supported, false)
  assert.equal(remoteModelCapability("anthropic", "https://api.anthropic.com/v1", "claude-opus-4-7").temperature_supported, false)

  assert.equal((await change({
    kind: "set_translation", mode: "custom",
    provider: { protocol: "openai", base_url: "https://api.openai.com/v1", model_name: "gpt-5.4", api_key: "fixture-k", temperature: 0.4 },
  })).error, "MODEL_TEMPERATURE_UNSUPPORTED")
  assert.equal((await change({
    kind: "set_translation", mode: "custom",
    provider: { protocol: "openai", base_url: "https://open.bigmodel.cn/api/paas/v4", model_name: "glm-5.1", api_key: "fixture-k", reasoning_effort: "medium" },
  })).error, "MODEL_REASONING_UNSUPPORTED")

  const savedCustom = await change({
    kind: "set_translation", mode: "custom",
    provider: { protocol: "openai", base_url: localServer.base, model_name: "custom-remote-model", api_key: "fixture-custom-key", temperature: 0 },
  })
  assert.equal(savedCustom.model_center.translation.custom.temperature, 0)
  assert.equal((await runText()).ok, true)
  assert.equal(localPayloads.at(-1).temperature, 0)
  assert.equal("reasoning_effort" in localPayloads.at(-1), false)

  // Parameter-only edit keeps saved key when protocol & base_url are unchanged, and refuses to reuse key on a different host!
  const updatedCustom = await change({
    kind: "set_translation", mode: "custom",
    provider: { protocol: "openai", base_url: localServer.base, model_name: "custom-remote-model", keep_saved_key: true, temperature: 0.9 },
  })
  assert.equal(updatedCustom.model_center.translation.custom.temperature, 0.9)
  assert.equal((await runText()).ok, true)
  assert.equal(localPayloads.at(-1).temperature, 0.9)

  assert.equal((await change({
    kind: "set_translation", mode: "custom",
    provider: { protocol: "openai", base_url: "https://other-host.invalid/v1", model_name: "custom-remote-model", keep_saved_key: true },
  })).error, "MODEL_NOT_CONFIGURED")

  // Verify wire serialization for documented toggle-only OpenAI (GLM-5.1) and Anthropic (Claude 4.7) with omitDefaultTemperature / omitDefaultReasoning.
  const sentWire: any[] = []
  const origFetch = globalThis.fetch
  t.after(() => { globalThis.fetch = origFetch })
  const dns = await import("node:dns")
  const origLookup = dns.promises.lookup
  ;(dns.promises as any).lookup = async () => [{ address: "93.184.216.34", family: 4 }]
  t.after(() => { (dns.promises as any).lookup = origLookup })
  globalThis.fetch = (async (_url: any, init: any) => {
    sentWire.push(JSON.parse(String(init.body)))
    return new Response(JSON.stringify({
      choices: [{ message: { content: "ok" }, finish_reason: "stop" }],
      content: [{ type: "text", text: "ok" }],
      stop_reason: "end_turn",
    }), { status: 200, headers: { "Content-Type": "application/json" } })
  }) as typeof fetch

  const glm = new OpenAIProvider({
    base_url: "https://open.bigmodel.cn/api/paas/v4", api_key: "fixture", model_name: "glm-5.1",
    temperature: 0.7, reasoning_effort: "medium", context_window: 100_000, protocol: "openai",
  })
  await glm.complete({ messages: [{ role: "user", content: "hi" }], omitDefaultTemperature: true, omitDefaultReasoning: true })
  assert.equal("temperature" in sentWire.at(-1), false)
  assert.equal("thinking" in sentWire.at(-1), false)
  await glm.complete({ messages: [{ role: "user", content: "hi" }], temperature: 0, reasoning_effort: "none", omitDefaultTemperature: true, omitDefaultReasoning: true })
  assert.equal(sentWire.at(-1).temperature, 0)
  assert.deepEqual(sentWire.at(-1).thinking, { type: "disabled" })

  const claude = new AnthropicProvider({
    base_url: "https://api.anthropic.com/v1", api_key: "fixture", model_name: "claude-opus-4-7",
    temperature: 0.7, reasoning_effort: "medium", context_window: 100_000, protocol: "anthropic",
  })
  await claude.complete({ messages: [{ role: "user", content: "hi" }], omitDefaultTemperature: true, omitDefaultReasoning: true })
  assert.equal("temperature" in sentWire.at(-1), false)
  assert.equal("thinking" in sentWire.at(-1), false)
  assert.equal("output_config" in sentWire.at(-1), false)
  await claude.complete({ messages: [{ role: "user", content: "hi" }], reasoning_effort: "high", omitDefaultTemperature: true, omitDefaultReasoning: true })
  assert.equal("temperature" in sentWire.at(-1), false)
  assert.deepEqual(sentWire.at(-1).output_config, { effort: "high" })

  // Main chat config remained completely untouched throughout!
  assert.equal(getConfig().llm.model_name, "main-untouched")
  assert.equal(getConfig().llm.temperature, 0.7)
  assert.equal(getConfig().llm.reasoning_effort, "medium")
})

test("vl-notemp rejects temperature=0 on save, strips stale disk/switched params on send, and inherit/profile align display with actual HTTP payload", async t => {
  const localPayloads: any[] = []
  const localServer = await startFixtureServer(async (req, res) => {
    res.setHeader("Content-Type", "application/json")
    if (req.url === "/v1/models") {
      res.end(JSON.stringify({
        data: [
          { id: "vl-notemp", capabilities: ["vision"], supports_temperature: false },
          { id: "vl-temp-ok", capabilities: ["vision"], supports_temperature: true },
        ],
      }))
      return
    }
    if (req.url?.startsWith("/api/") || req.url === "/props") { res.writeHead(404); res.end(); return }
    const body = await readJsonBody(req)
    localPayloads.push(body)
    const isImage = Array.isArray(body.messages?.[0]?.content)
    res.end(JSON.stringify({
      choices: [{ message: { content: isImage ? validLayoutReply : validTextReply }, finish_reason: "stop" }],
    }))
  })
  t.after(() => localServer.close())

  // 1) First-round counterexample: vl-notemp probes temperature_supported=false -> saving temperature=0 with layout_receiver=vision MUST reject!
  const cap = await probeLoopbackModelCapability(localServer.base, "vl-notemp")
  assert.equal(cap.temperature_supported, false)
  assert.equal(cap.vision, "supported")
  assert.equal((await change({
    kind: "set_translation",
    mode: "local",
    base_url: localServer.base,
    model_name: "vl-notemp",
    temperature: 0,
    reasoning_effort: null,
    layout_receiver: "vision",
  })).error, "MODEL_TEMPERATURE_UNSUPPORTED")

  // Saving vl-notemp with default (null) temperature succeeds and omits temperature on wire.
  const savedNoTemp = await change({
    kind: "set_translation",
    mode: "local",
    base_url: localServer.base,
    model_name: "vl-notemp",
    temperature: null,
    reasoning_effort: null,
    layout_receiver: "vision",
  })
  assert.equal(savedNoTemp.type, "model.center.state")
  assert.equal(savedNoTemp.model_center.translation.local.temperature, null)

  // Supported local model still preserves explicit temperature=0 and omits when default.
  const savedTempOk = await change({
    kind: "set_translation",
    mode: "local",
    base_url: localServer.base,
    model_name: "vl-temp-ok",
    temperature: 0,
    reasoning_effort: null,
    layout_receiver: "local",
  })
  assert.equal(savedTempOk.model_center.translation.local.temperature, 0)

  const mini = createMiniTranslations()
  const runText = async () => {
    const target = (await mini.handle({ id: "t-nt", document_id: "d-nt", op: "translation_target", mode: "text" }, "peer", () => true) as any).target
    return mini.handle({
      id: "r-nt", document_id: "d-nt", op: "translation_run", mode: "text",
      source_language: "English", language: "简体中文", text: sampleText, expected_target: target.id,
    }, "peer", () => true) as Promise<any>
  }
  const runLayout = async () => {
    const target = (await mini.handle({ id: "tl-nt", document_id: "d-nt", op: "translation_target", mode: "layout" }, "peer", () => true) as any).target
    return mini.handle({
      id: "rl-nt", document_id: "d-nt", op: "translation_run", mode: "layout",
      source_language: "English", language: "简体中文", image_base_url: undefined, image_base64: png, expected_target: target.id,
    }, "peer", () => true) as Promise<any>
  }
  assert.equal((await runText()).ok, true)
  assert.equal(localPayloads.at(-1).temperature, 0)

  // 2) Stale/legacy disk entry for vl-notemp carrying residual temperature=0 & reasoning_effort="high" MUST omit both on final HTTP send (text AND layout)!
  const disk = path.join(getConfigDir(), "config.json")
  const raw = JSON.parse(fs.readFileSync(disk, "utf8"))
  raw.model_center.translation = {
    mode: "local",
    profile_id: null,
    local: { base_url: localServer.base, model_name: "vl-notemp", temperature: 0, reasoning_effort: "high", reasoning_wire: "reasoning_effort" },
    custom: null,
    layout_receiver: "local",
  }
  fs.writeFileSync(disk, JSON.stringify(raw))
  clearConfigCache()

  assert.equal((await runText()).ok, true)
  assert.equal(localPayloads.at(-1).model, "vl-notemp")
  assert.equal("temperature" in localPayloads.at(-1), false)
  assert.equal("reasoning_effort" in localPayloads.at(-1), false)

  const layoutTarget = (await mini.handle({ id: "tl-stale", document_id: "d-nt", op: "translation_target", mode: "layout" }, "peer", () => true) as any).target
  const layoutRes: any = await mini.handle({
    id: "rl-stale", document_id: "d-nt", op: "translation_run", mode: "layout",
    source_language: "English", language: "简体中文", image_base64: png, expected_target: layoutTarget.id,
  }, "peer", () => true)
  assert.equal(layoutRes.ok, true)
  assert.equal(localPayloads.at(-1).model, "vl-notemp")
  assert.equal("temperature" in localPayloads.at(-1), false)
  assert.equal("reasoning_effort" in localPayloads.at(-1), false)

  // 3) Explicit "跟随主对话模型" & "从已保存的配置中选择": display (translation_params), storage (main chat untouched), and final HTTP payload match 100%!
  await handleConfigFamily("config.set", {
    config: {
      llm: {
        protocol: "openai",
        base_url: localServer.base,
        model_name: "main-temp09-high",
        api_key: "fixture-main-key",
        temperature: 0.9,
        reasoning_effort: "high",
        auxiliary_reasoning_effort: "low",
      },
    },
  })
  const inheritedState = await change({ kind: "set_translation", mode: "inherit", inherit_target: "chat" })
  const mainParams = inheritedState.model_center.translation.main_translation_params
  assert.equal(mainParams.temperature, 0.3)
  assert.equal(mainParams.temperature_capped_from, 0.9)
  assert.equal(mainParams.reasoning_effort, null)
  assert.equal(mainParams.reasoning_source, "omitted_unknown")

  assert.equal((await runText()).ok, true)
  assert.equal(localPayloads.at(-1).model, "main-temp09-high")
  assert.equal(localPayloads.at(-1).temperature, 0.3)
  assert.equal("reasoning_effort" in localPayloads.at(-1), false)

  // Saved profile with temperature=0.9 / unknown model also aligns display & wire, without mutating main chat settings!
  const savedProfileState = await change({
    kind: "save_current",
    name: "SavedTemp09",
  })
  const prof = savedProfileState.model_center.profiles.find((p: any) => p.name === "SavedTemp09")
  const boundProfile = await change({ kind: "set_translation", mode: "profile", profile_id: prof.id })
  const profParams = boundProfile.model_center.translation.profile_translation_params[prof.id]
  assert.equal(profParams.temperature, 0.3)
  assert.equal(profParams.temperature_capped_from, 0.9)
  assert.equal(profParams.reasoning_effort, null)
  assert.equal(profParams.reasoning_source, "omitted_unknown")

  assert.equal((await runText()).ok, true)
  assert.equal(localPayloads.at(-1).temperature, 0.3)
  assert.equal("reasoning_effort" in localPayloads.at(-1), false)

  // Main chat settings remain completely untouched (temperature=0.9, reasoning_effort="high").
  assert.equal(getConfig().llm.temperature, 0.9)
  assert.equal(getConfig().llm.reasoning_effort, "high")
})

test("requirement 3: independent screenshot translation timeout works for vision and local multimodal without coupling to general vision timeout", async t => {
  let delayMs = 260
  const delayedServer = await startFixtureServer(async (req, res) => {
    res.setHeader("Content-Type", "application/json")
    if (req.url === "/v1/models") {
      res.end(JSON.stringify({ data: [{ id: "delayed-vl", capabilities: ["vision"] }] }))
      return
    }
    if (req.url?.startsWith("/api/") || req.url === "/props") { res.writeHead(404); res.end(); return }
    await readJsonBody(req)
    await new Promise(resolve => setTimeout(resolve, delayMs))
    if (res.writableEnded || res.destroyed) return
    res.end(JSON.stringify({ choices: [{ message: { content: validLayoutReply }, finish_reason: "stop" }] }))
  })
  t.after(() => delayedServer.close())

  // 1) Persistence & mutual independence between config.vision.timeout_ms and model_center.translation.layout_timeout_ms.
  await handleConfigFamily("config.set", { config: { vision_timeout_ms: 45_000 } })
  let state = await read()
  assert.equal(state.model_center.translation.layout_timeout_ms, null)
  assert.equal(state.model_center.translation.effective_layout_timeout_ms, 45_000)
  assert.equal(state.model_center.translation.inherited_vision_timeout_ms, 45_000)

  // Range validation for layout_timeout_ms (10s..300s).
  assert.equal((await change({ kind: "set_translation", mode: "inherit", layout_timeout_ms: 5_000 })).error, "INVALID_MODEL_CENTER_ACTION")
  assert.equal((await change({ kind: "set_translation", mode: "inherit", layout_timeout_ms: 301_000 })).error, "INVALID_MODEL_CENTER_ACTION")

  // Setting independent screenshot translation timeout does not alter general vision timeout.
  state = await change({ kind: "set_translation", mode: "inherit", layout_timeout_ms: 120_000 })
  assert.equal(state.model_center.translation.layout_timeout_ms, 120_000)
  assert.equal(state.model_center.translation.effective_layout_timeout_ms, 120_000)
  assert.equal(getConfig().vision?.timeout_ms, 45_000)

  // Updating general vision timeout afterwards does not overwrite independent screenshot translation timeout.
  await handleConfigFamily("config.set", { config: { vision_timeout_ms: 20_000 } })
  state = await read()
  assert.equal(getConfig().vision?.timeout_ms, 20_000)
  assert.equal(state.model_center.translation.layout_timeout_ms, 120_000)
  assert.equal(state.model_center.translation.effective_layout_timeout_ms, 120_000)
  assert.equal(state.model_center.translation.inherited_vision_timeout_ms, 20_000)

  // Clearing layout_timeout_ms (null) restores inheriting general vision timeout.
  state = await change({ kind: "set_translation", mode: "inherit", layout_timeout_ms: null })
  assert.equal(state.model_center.translation.layout_timeout_ms, null)
  assert.equal(state.model_center.translation.effective_layout_timeout_ms, 20_000)

  // 2) Real controlled-delay verification:
  //    General vision timeout = 120ms (times out on 260ms delay),
  //    Screenshot translation timeout = 600ms (succeeds on 260ms delay for BOTH vision and local multimodal!).
  const app: CompanionConfig = {
    ...getConfig(),
    vision: {
      ...getConfig().vision!,
      enabled: true,
      reuse_main_model: false,
      base_url: delayedServer.base,
      model_name: "delayed-vl",
      api_key: "fixture-v",
      protocol: "openai",
      timeout_ms: 120,
      fallback: "error",
      cache_ttl_seconds: 0,
    },
    model_center: {
      profiles: [],
      chat_profile_id: null,
      meeting_minutes_profile_id: null,
      translation: {
        mode: "local",
        profile_id: null,
        local: { base_url: delayedServer.base, model_name: "delayed-vl" },
        custom: null,
        layout_receiver: "vision",
        layout_timeout_ms: 600,
      },
    },
  }
  assert.equal(effectiveTranslationLayoutTimeout(app).timeout_ms, 600)

  // General vision call respects config.vision.timeout_ms (120ms) and fails on 260ms delay.
  await assert.rejects(
    analyzeImage({ base64: png, width: 1, height: 1, title: "general", url: "" }, app.vision!),
    /Vision analysis failed/,
  )

  // Mini layout translation (vision receiver) uses layout_timeout_ms (600ms) and SUCCEEDS on 260ms delay!
  const mini = createMiniTranslations(undefined, () => app, undefined, undefined, probeLoopbackModelCapability)
  let seq = 0
  const call = (op: string, fields: object) => mini.handle({ id: `t-${op}-${++seq}`, document_id: "doc-to", op, ...fields }, "peer", () => true) as Promise<any>
  const tVision = (await call("translation_target", { mode: "layout" })).target
  assert.equal(tVision.timeout_ms, 600)
  const okVision = await call("translation_run", {
    mode: "layout", source_language: "English", language: "简体中文", image_base64: png, expected_target: tVision.id,
  })
  assert.equal(okVision.ok, true, JSON.stringify(okVision))

  // Mini layout translation (local multimodal receiver) ALSO uses layout_timeout_ms (600ms) and SUCCEEDS!
  app.model_center!.translation!.layout_receiver = "local"
  const tLocal = (await call("translation_target", { mode: "layout" })).target
  assert.equal(tLocal.timeout_ms, 600)
  const okLocal = await call("translation_run", {
    mode: "layout", source_language: "English", language: "简体中文", image_base64: png, expected_target: tLocal.id,
  })
  assert.equal(okLocal.ok, true, JSON.stringify(okLocal))

  // Reverse: general vision timeout = 600ms (succeeds), screenshot translation timeout = 120ms (times out with explicit retry/settings guidance!).
  app.vision!.timeout_ms = 600
  app.model_center!.translation!.layout_timeout_ms = 120
  const generalOk = await analyzeImage({ base64: png, width: 1, height: 1, title: "general-ok", url: "" }, app.vision!)
  assert.ok(generalOk.description.includes("Payment failed"))

  const timedOutLocal = await call("translation_run", {
    mode: "layout", source_language: "English", language: "简体中文", image_base64: png, expected_target: tLocal.id,
  })
  assert.equal(timedOutLocal.ok, false)
  assert.equal(timedOutLocal.error_code, "timeout")
  assert.equal(timedOutLocal.timeout_ms, 120)
  assert.match(timedOutLocal.error, /时限/)
  assert.match(timedOutLocal.error, /翻译/)
  assert.match(timedOutLocal.error, /截图翻译超时/)
})

test("reopen echo & capability changes: timeout-only save (live/offline), replaced server model fail-closed, and model default omission", async t => {
  const payloads: any[] = []
  let serverMode: "live" | "replaced" = "live"
  let activeServer: { base: string; close: () => Promise<void> } | null = null
  const startMockLocal = (port?: number) => startFixtureServer(async (req, res) => {
    res.setHeader("Content-Type", "application/json")
    if (req.url === "/v1/models") {
      if (serverMode === "live") {
        res.end(JSON.stringify({
          data: [{
            id: "vl-levels",
            capabilities: ["vision", "reasoning"],
            reasoning_efforts: ["none", "low", "medium", "high"],
            supports_temperature: true,
          }],
        }))
      } else {
        // Server replaced the model with a text-only, no-temperature, no-reasoning model!
        res.end(JSON.stringify({
          data: [{
            id: "vl-levels",
            capabilities: [],
            supports_reasoning: false,
            supports_temperature: false,
          }],
        }))
      }
      return
    }
    if (req.url?.startsWith("/api/") || req.url === "/props") { res.writeHead(404); res.end(); return }
    const body = await readJsonBody(req)
    payloads.push(body)
    const isImage = Array.isArray(body.messages?.[1]?.content)
    res.end(JSON.stringify({ choices: [{ message: { content: isImage ? validLayoutReply : validTextReply }, finish_reason: "stop" }] }))
  })
  activeServer = await startMockLocal()
  const baseUrl = activeServer.base
  t.after(async () => { if (activeServer) await activeServer.close() })

  // 1) Save vl-levels with explicit temperature=0, reasoning_effort='high', layout_receiver='local', layout_timeout_ms=120_000.
  const saved = await change({
    kind: "set_translation",
    mode: "local",
    base_url: baseUrl,
    model_name: "vl-levels",
    temperature: 0,
    reasoning_effort: "high",
    reasoning_wire: "reasoning_effort",
    layout_receiver: "local",
    layout_timeout_ms: 120_000,
  })
  assert.equal(saved.model_center.translation.local.temperature, 0)
  assert.equal(saved.model_center.translation.local.reasoning_effort, "high")
  assert.equal(saved.model_center.translation.local.reasoning_wire, "reasoning_effort")
  assert.equal(saved.model_center.translation.layout_receiver, "local")
  assert.equal(saved.model_center.translation.layout_timeout_ms, 120_000)

  // 2) Timeout-only update while live server supports vl-levels preserves 0/high/local and sends exact wire fields on BOTH text & layout!
  const timeoutOnlyLive = await change({
    kind: "set_translation",
    mode: "local",
    base_url: baseUrl,
    model_name: "vl-levels",
    temperature: 0,
    reasoning_effort: "high",
    reasoning_wire: "reasoning_effort",
    layout_receiver: "local",
    layout_timeout_ms: 90_000,
  })
  assert.equal(timeoutOnlyLive.model_center.translation.local.temperature, 0)
  assert.equal(timeoutOnlyLive.model_center.translation.local.reasoning_effort, "high")
  assert.equal(timeoutOnlyLive.model_center.translation.layout_timeout_ms, 90_000)

  const mini = createMiniTranslations()
  const runText = async () => {
    const target = (await mini.handle({ id: "rt-1", document_id: "d-echo", op: "translation_target", mode: "text" }, "peer", () => true) as any).target
    return mini.handle({
      id: "rt-2", document_id: "d-echo", op: "translation_run", mode: "text",
      source_language: "English", language: "简体中文", text: sampleText, expected_target: target.id,
    }, "peer", () => true) as Promise<any>
  }
  const runLayout = async () => {
    const target = (await mini.handle({ id: "rl-1", document_id: "d-echo", op: "translation_target", mode: "layout" }, "peer", () => true) as any).target
    return mini.handle({
      id: "rl-2", document_id: "d-echo", op: "translation_run", mode: "layout",
      source_language: "English", language: "简体中文", image_base64: png, expected_target: target.id,
    }, "peer", () => true) as Promise<any>
  }

  assert.equal((await runText()).ok, true)
  assert.equal(payloads.at(-1).temperature, 0)
  assert.equal(payloads.at(-1).reasoning_effort, "high")

  assert.equal((await runLayout()).ok, true)
  assert.equal(payloads.at(-1).temperature, 0)
  assert.equal(payloads.at(-1).reasoning_effort, "high")

  // 3) Replaced model on live server:
  //    (a) Re-saving timeout with stale incompatible 0/high/local is REJECTED fail-closed;
  //    (b) Even BEFORE user re-saves, actual text HTTP omits temperature & reasoning_effort and layout screenshot sends 0 requests!
  serverMode = "replaced"
  const replacedSave = await change({
    kind: "set_translation",
    mode: "local",
    base_url: baseUrl,
    model_name: "vl-levels",
    temperature: 0,
    reasoning_effort: "high",
    reasoning_wire: "reasoning_effort",
    layout_receiver: "local",
    layout_timeout_ms: 80_000,
  })
  assert.equal(replacedSave.error, "MODEL_VISION_UNSUPPORTED")
  const replacedSaveNoVision = await change({
    kind: "set_translation",
    mode: "local",
    base_url: baseUrl,
    model_name: "vl-levels",
    temperature: 0,
    reasoning_effort: "high",
    reasoning_wire: "reasoning_effort",
    layout_receiver: "vision",
    layout_timeout_ms: 80_000,
  })
  assert.equal(replacedSaveNoVision.error, "MODEL_TEMPERATURE_UNSUPPORTED")
  const replacedSaveNoTemp = await change({
    kind: "set_translation",
    mode: "local",
    base_url: baseUrl,
    model_name: "vl-levels",
    temperature: null,
    reasoning_effort: "high",
    reasoning_wire: "reasoning_effort",
    layout_receiver: "vision",
    layout_timeout_ms: 80_000,
  })
  assert.equal(replacedSaveNoTemp.error, "MODEL_REASONING_UNSUPPORTED")

  // Before re-saving, real HTTP traffic is still protected fail-closed!
  assert.equal((await runText()).ok, true)
  assert.equal("temperature" in payloads.at(-1), false)
  assert.equal("reasoning_effort" in payloads.at(-1), false)

  const beforeLayoutCount = payloads.length
  const blockedLayout = await runLayout()
  assert.equal(blockedLayout.ok, false)
  assert.equal(payloads.length, beforeLayoutCount)

  // 4) Model default on live server: switching vl-levels back to temperature=null, reasoning_effort=null persists null/null
  //    and actual text & layout HTTP payloads OMIT both temperature and reasoning_effort!
  serverMode = "live"
  const modelDefaultSaved = await change({
    kind: "set_translation",
    mode: "local",
    base_url: baseUrl,
    model_name: "vl-levels",
    temperature: null,
    reasoning_effort: null,
    reasoning_wire: null,
    layout_receiver: "local",
    layout_timeout_ms: 90_000,
  })
  assert.equal(modelDefaultSaved.model_center.translation.local.temperature, null)
  assert.equal(modelDefaultSaved.model_center.translation.local.reasoning_effort, null)
  assert.equal(modelDefaultSaved.model_center.translation.local.reasoning_wire, null)

  assert.equal((await runText()).ok, true)
  assert.equal("temperature" in payloads.at(-1), false)
  assert.equal("reasoning_effort" in payloads.at(-1), false)

  assert.equal((await runLayout()).ok, true)
  assert.equal("temperature" in payloads.at(-1), false)
  assert.equal("reasoning_effort" in payloads.at(-1), false)

  // 5) Restore 0/high/local while live, then shut down local server (offline/unreachable):
  //    Timeout-only save preserves saved 0/high/local, while changing to a NEW unproven effort ('low') is still rejected!
  await change({
    kind: "set_translation",
    mode: "local",
    base_url: baseUrl,
    model_name: "vl-levels",
    temperature: 0,
    reasoning_effort: "high",
    reasoning_wire: "reasoning_effort",
    layout_receiver: "local",
    layout_timeout_ms: 90_000,
  })
  await activeServer.close()
  activeServer = null

  const offlineTimeoutSave = await change({
    kind: "set_translation",
    mode: "local",
    base_url: baseUrl,
    model_name: "vl-levels",
    temperature: 0,
    reasoning_effort: "high",
    reasoning_wire: "reasoning_effort",
    layout_receiver: "local",
    layout_timeout_ms: 105_000,
  })
  assert.equal(offlineTimeoutSave.model_center.translation.local.temperature, 0)
  assert.equal(offlineTimeoutSave.model_center.translation.local.reasoning_effort, "high")
  assert.equal(offlineTimeoutSave.model_center.translation.local.reasoning_wire, "reasoning_effort")
  assert.equal(offlineTimeoutSave.model_center.translation.layout_receiver, "local")
  assert.equal(offlineTimeoutSave.model_center.translation.layout_timeout_ms, 105_000)

  const offlineNewEffort = await change({
    kind: "set_translation",
    mode: "local",
    base_url: baseUrl,
    model_name: "vl-levels",
    temperature: 0,
    reasoning_effort: "low",
    reasoning_wire: "reasoning_effort",
    layout_receiver: "local",
    layout_timeout_ms: 105_000,
  })
  assert.equal(offlineNewEffort.error, "MODEL_REASONING_UNSUPPORTED")
})
