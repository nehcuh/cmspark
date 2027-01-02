import "./_config-router-setup"
import assert from "node:assert/strict"
import http from "node:http"
import test, { type TestContext } from "node:test"
import { createTextModelConfig, getConfig, initDataDir, saveConfig } from "../src/config"
import { probeLlmConnection, probeNativeVision } from "../src/llm/connection-test"
import { rememberNativeVisionProbe, resolveNativeVision, clearNativeVisionProbe } from "../src/llm/native-vision-probe-cache"
import { createProvider, type CanonicalChatMessage, type CanonicalStreamEvent, type StreamChatParams } from "../src/llm/provider"
import { LLM_PROTOCOLS, type LlmProtocol } from "../src/llm/protocol"
import { geminiInput, geminiUrl, liveGeminiParts } from "../src/llm/providers/gemini-convert"
import { buildRequestHeaders } from "../src/llm/providers/headers"
import { liveResponseItems } from "../src/llm/providers/openai-responses"

const key = "fixture-only"
interface Receipt { url: string; headers: http.IncomingHttpHeaders; body: any }
async function endpoint(t: TestContext, reply: (request: Receipt, res: http.ServerResponse, n: number) => void) {
  const receipts: Receipt[] = []
  const server = http.createServer(async (req, res) => {
    const buffers: Buffer[] = []
    for await (const chunk of req) buffers.push(chunk)
    const request = { url: req.url!, headers: req.headers, body: JSON.parse(Buffer.concat(buffers).toString("utf8")) }
    receipts.push(request)
    reply(request, res, receipts.length)
  })
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
  t.after(() => { server.closeAllConnections(); server.close() })
  const port = (server.address() as { port: number }).port
  return { base: `http://127.0.0.1:${port}/proxy/v1`, receipts }
}

function sendJson(res: http.ServerResponse, body: unknown, status = 200) {
  res.writeHead(status, { "Content-Type": "application/json" })
  res.end(JSON.stringify(body))
}
function sse(res: http.ServerResponse, frames: unknown[]) {
  res.writeHead(200, { "Content-Type": "text/event-stream" })
  const data = Buffer.from(": comment\r\n\r\n" + frames.map(frame => "data: " + JSON.stringify(frame)).join("\r\n\r\n") + "\r\n\r\n")
  for (let i = 0; i < data.length; i += 5) res.write(data.subarray(i, i + 5))
  res.end()
}

const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="
const messages: CanonicalChatMessage[] = [
  { role: "system", content: "system fixture" },
  { role: "user", content: [{ type: "text", text: "你好" }, { type: "image_url", image_url: { url: "data:image/png;base64," + png } }] },
]
const tools: StreamChatParams["tools"] = ["list_tabs", "fixture2"].map(name => ({ type: "function",
  function: { name, description: "test", parameters: { type: "object", properties: { n: { type: "integer" } } } } }))
const config = (base_url: string, protocol: LlmProtocol) => createTextModelConfig({ base_url, api_key: key, model_name: "model", protocol })
const geminiReply = { candidates: [{ content: { parts: [{ text: "OK" }] }, finishReason: "STOP" }],
  usageMetadata: { promptTokenCount: 200, cachedContentTokenCount: 100, candidatesTokenCount: 2, thoughtsTokenCount: 8, totalTokenCount: 210 } }
const responsesReply = { status: "completed", output: [{ type: "message", content: [{ type: "output_text", text: "OK" }] }],
  usage: { input_tokens: 200, input_tokens_details: { cached_tokens: 100 }, output_tokens: 10, output_tokens_details: { reasoning_tokens: 8 }, total_tokens: 210 } }
async function collect(stream: AsyncIterable<CanonicalStreamEvent>) {
  const events: CanonicalStreamEvent[] = []
  for await (const event of stream) events.push(event)
  return events
}

for (const { id, path } of LLM_PROTOCOLS) test(id + " non-streaming, connection and image probes use the same destination and schema", async t => {
  const { base, receipts } = await endpoint(t, (_, res) => sendJson(res, id === "gemini" ? geminiReply
    : id === "openai-responses" ? responsesReply : id === "anthropic"
      ? { content: [{ type: "text", text: "OK" }], stop_reason: "end_turn" }
      : { choices: [{ message: { content: "OK" }, finish_reason: "stop" }] }))
  const cfg = config(base, id)
  const provider = createProvider(cfg)
  let sends = 0
  const result = await provider.complete({ messages, max_tokens: 40, temperature: 0, beforeSend: () => { sends++ } })
  assert.equal(sends, 1)
  assert.equal(result.content, "OK")
  assert.equal((await probeLlmConnection(cfg)).ok, true)
  assert.equal(await probeNativeVision(cfg), true)
  assert.equal(receipts.length, 3)
  for (const { url, headers, body } of receipts) {
    assert.equal(url, "/proxy/v1" + path.replace("{model}", "model"))
    assert.equal(headers.authorization, id.startsWith("openai") ? "Bearer " + key : undefined)
    assert.equal(headers["x-goog-api-key"], id === "gemini" ? key : undefined)
    assert.equal(headers["x-api-key"], id === "anthropic" ? key : undefined)
    assert.ok(!JSON.stringify(body).includes(key))
  }
  const body = receipts[0].body
  if (id === "gemini" || id === "openai-responses") {
    assert.deepEqual(result.usage, { prompt_tokens: 200, completion_tokens: 10, reasoning_tokens: 8, cached_input_tokens: 100, total_tokens: 210 })
    assert.equal(body.messages, undefined)
    assert.match(JSON.stringify(receipts[2].body), /iVBOR/)
    await assert.rejects(provider.complete({ messages, beforeSend() { throw new Error("consent expired") } }), /consent expired/)
    assert.equal(receipts.length, 3)
  }
  if (id === "gemini") {
    assert.deepEqual(body.systemInstruction, { parts: [{ text: "system fixture" }] })
    assert.deepEqual(body.contents[0].parts[1].inlineData, { mimeType: "image/png", data: png })
    assert.deepEqual(body.generationConfig, { temperature: 0, maxOutputTokens: 40 })
  }
  if (id === "openai-responses") {
    assert.equal(body.input[1].content[1].type, "input_image")
    assert.equal(body.max_output_tokens, 40)
    assert.equal(body.store, false)
    assert.equal(body.temperature, 0)
    assert.equal(body.stream, false)
  }
})

test("Gemini parallel calls preserve signatures, provider ids and order without serializing hidden state", async t => {
  const first = [
    { thought: true, text: "hidden" },
    { functionCall: { name: "list_tabs", args: {}, id: "wire1" }, thoughtSignature: "opaque" },
    { functionCall: { name: "fixture2", args: { n: 8 } } },
  ]
  const { base, receipts } = await endpoint(t, (_, res, n) => sse(res, n === 1 ? [
    { candidates: [{ content: { parts: first } }] }, { candidates: [{ finishReason: "STOP" }] },
  ] : [{ candidates: [{ content: { parts: [{ text: "多字节" }] } }] }, geminiReply]))
  const provider = createProvider(config(base, "gemini"))
  const events = await collect(provider.streamChat({ messages, tools, promptCacheKey: "private" }))
  const calls = events.filter(ev => ev.type === "tool_call_delta")
  assert.deepEqual(calls.map(ev => ev.name), ["list_tabs", "fixture2"])
  assert.equal(calls[0].id, "wire1")
  assert.ok(calls[1].id)
  const done = events.find(ev => ev.type === "done")
  assert.deepEqual(done?.geminiParts, first)
  const assistant: CanonicalChatMessage = { role: "assistant", content: null, [liveGeminiParts]: done?.geminiParts,
    tool_calls: calls.map(c => ({ id: c.id!, type: "function", function: { name: c.name!, arguments: c.arguments! } })) }
  assert.doesNotMatch(JSON.stringify(assistant), /opaque|hidden/)
  const next = await collect(provider.streamChat({ tools, messages: [...messages, assistant,
    { role: "tool", tool_call_id: calls[1].id!, content: "second" },
    { role: "tool", tool_call_id: calls[0].id!, content: "first" }] }))
  assert.equal(receipts[0].url, "/proxy/v1/models/model:streamGenerateContent?alt=sse")
  assert.equal(receipts[0].body.tools[0].functionDeclarations[0].parametersJsonSchema.type, "object")
  assert.doesNotMatch(JSON.stringify(receipts[0].body), /private|reasoning_effort/)
  assert.deepEqual(receipts[1].body.contents[1].parts, first)
  assert.deepEqual(receipts[1].body.contents[2].parts, [
    { functionResponse: { id: "wire1", name: "list_tabs", response: { output: "first" } } },
    { functionResponse: { name: "fixture2", response: { output: "second" } } },
  ])
  assert.deepEqual(next.map(e => e.type), ["token", "token", "usage", "done"])
  assert.deepEqual(next[0], { type: "token", text: "多字节" })
})

test("Explicit Responses streams text without tools and replays typed tool outputs with encrypted reasoning", async t => {
  const fn = { type: "function_call", id: "fc_1", call_id: "call_1", name: "list_tabs", arguments: "{}" }
  const reasoning = { type: "reasoning", encrypted_content: "opaque", summary: [] }
  const { base, receipts } = await endpoint(t, (_, res, n) => sse(res, n === 2 ? [
    { type: "response.output_item.added", output_index: 1, item: fn },
    { type: "response.function_call_arguments.delta", output_index: 1, delta: "{" },
    { type: "response.completed", response: { ...responsesReply, output: [reasoning, fn] } },
  ] : [{ type: "response.completed", response: responsesReply }]))
  const provider = createProvider(config(base + "/responses", "openai-responses"))
  const plain = await collect(provider.streamChat({ messages, promptCacheKey: "private" }))
  assert.ok(plain.some(e => e.type === "token" && e.text === "OK"))
  assert.equal(receipts[0].body.tools, undefined)
  assert.equal(receipts[0].body.prompt_cache_key, undefined)
  const events = await collect(provider.streamChat({ messages, tools }))
  const args = events.filter(e => e.type === "tool_call_delta").map(e => e.arguments ?? "").join("")
  assert.equal(args, "{}")
  const assistant: CanonicalChatMessage = { role: "assistant",
    [liveResponseItems]: events.find(e => e.type === "done")?.responseItems,
    tool_calls: [{ id: "call_1", type: "function", function: { name: "list_tabs", arguments: args } }] }
  await collect(provider.streamChat({ messages: [...messages, assistant,
    { role: "tool", tool_call_id: "call_1", content: "result", name: "internal" }], tools }))
  assert.ok(receipts.every(r => r.url === "/proxy/v1/responses"))
  assert.deepEqual(receipts[2].body.input.slice(-3), [reasoning, fn,
    { type: "function_call_output", call_id: "call_1", output: "result" }])
  assert.doesNotMatch(JSON.stringify(assistant), /opaque/)
})

test("the real Gemini chat loop replays opaque parts only in memory and completes on the second model call", async t => {
  await initDataDir()
  const { chatCreate } = await import("../src/llm/adapter")
  const { ThreadManager } = await import("../src/threads/thread-manager")
  const { SkillEngine } = await import("../src/skills/skill-engine")
  const threadManager = new ThreadManager()
  const threadId = threadManager.create("gemini-native").id
  const skillEngine = new SkillEngine()
  skillEngine.bindThreadManager(threadManager)
  const parts = [{ functionCall: { name: "list_tabs", args: {} }, thoughtSignature: "signed-only-in-memory" }]
  const { base, receipts } = await endpoint(t, (_, res, n) => sse(res, n === 1
    ? [{ candidates: [{ content: { parts }, finishReason: "STOP" }] }] : [geminiReply]))
  const sent: unknown[] = []
  await chatCreate({
    threadId, threadManager, skillEngine, config: config(base, "gemini"), message: "list the tabs", skillIds: [],
    historyStore: { record: () => 0 } as any, sendToExtension: e => { sent.push(e) },
    executeTool: async () => ({ success: true, data: { tabs: [] } }),
  })
  assert.equal(receipts.length, 2)
  const contents = receipts[1].body.contents
  assert.deepEqual(contents.at(-2), { role: "model", parts })
  assert.equal(contents.at(-1).parts[0].functionResponse.name, "list_tabs")
  assert.doesNotMatch(JSON.stringify([threadManager.getMessages(threadId), sent]), /signed-only-in-memory/)
})

test("Gemini rejects blocked, unfinished, corrupted, and partial tool responses before dispatch", async t => {
  const tool = { functionCall: { name: "list_tabs", args: {} } }
  const cases = [
    { promptFeedback: { blockReason: "SAFETY" } },
    { candidates: [{ content: { parts: [tool] }, finishReason: "SAFETY" }] },
    { candidates: [{ content: { parts: [tool] } }] },
    { candidates: [{ content: { parts: [{ functionCall: { ...tool.functionCall, willContinue: true } }] }, finishReason: "STOP" }] },
    { error: { code: 500, message: "secret" } },
  ]
  const { base } = await endpoint(t, (_, res, n) => sse(res, [cases[n - 1]]))
  for (const _fixture of cases) {
    const seen: string[] = []
    await assert.rejects(async () => {
      for await (const e of createProvider(config(base, "gemini")).streamChat({ messages, tools })) seen.push(e.type)
    }, /Gemini/)
    assert.ok(!seen.includes("tool_call_delta") && !seen.includes("done"))
  }
})

for (const protocol of ["openai-responses", "gemini"] as const) {
  test(protocol + " preserves missing cache metrics, refuses redirects and distinguishes unsupported images", async t => {
    const { base, receipts } = await endpoint(t, (_, res, n) => {
      if (n === 1) return sendJson(res, protocol === "gemini" ? { ...geminiReply, usageMetadata: { promptTokenCount: 2 } }
        : { ...responsesReply, usage: { input_tokens: 2 } })
      if (n === 2) return sendJson(res, { error: { message: "image input is not supported" } }, 400)
      if (n === 3) return sendJson(res, { error: { message: "try again" } }, 429)
      res.writeHead(307, { Location: "/elsewhere" })
      res.end()
    })
    const cfg = config(base, protocol)
    const result = await createProvider(cfg).complete({ messages })
    assert.equal(result.usage?.cached_input_tokens, undefined)
    assert.equal(await probeNativeVision(cfg), false)
    assert.equal(await probeNativeVision(cfg), null)
    assert.equal((await probeLlmConnection(cfg)).ok, false)
    assert.equal(receipts.length, 4)
    const ctl = new AbortController()
    ctl.abort()
    await assert.rejects(createProvider(cfg).complete({ messages, signal: ctl.signal }))
    assert.equal(receipts.length, 4)
  })

  test(protocol + " reports token truncation for a one-shot and a stream", async t => {
    const result = protocol === "gemini" ? { candidates: [{ finishReason: "MAX_TOKENS" }] }
      : { output: [], status: "incomplete", incomplete_details: { reason: "max_output_tokens" } }
    const { base } = await endpoint(t, (_, res, n) => n === 1 ? sendJson(res, result)
      : sse(res, [protocol === "gemini" ? result : { type: "response.incomplete", response: result }]))
    const provider = createProvider(config(base, protocol))
    assert.equal((await provider.complete({ messages })).finish_reason, "max_output_tokens")
    assert.equal((await collect(provider.streamChat({ messages }))).find(e => e.type === "done")?.finish_reason, "max_output_tokens")
  })
}

test("endpoints, auth, format, image probes and persisted credentials fail closed", async () => {
  assert.throws(() => geminiUrl("https://host/v1beta", "../bad", false))
  assert.throws(() => geminiUrl("https://host?key=test", "valid", false))
  assert.equal(geminiUrl("https://host", "models/test", false), "https://host/v1beta/models/test:generateContent")
  assert.throws(() => geminiInput([{ role: "user", content: [{ type: "image_url", image_url: { url: "https://host" } }] }]))
  assert.throws(() => buildRequestHeaders({ baseUrl: "https://host", protocol: "gemini", apiKey: key, extra_headers: { "X-Goog-Api-Key": "other" } }))
  const base = "https://example.invalid/v1"
  const invalid = config(base, "other" as LlmProtocol)
  assert.throws(() => createProvider(invalid), /INVALID_LLM_PROTOCOL/)
  assert.throws(() => saveConfig({ llm: invalid }), /INVALID_LLM_PROTOCOL/)
  assert.equal((await probeLlmConnection(invalid)).ok, false)
  saveConfig({ llm: config(base, "gemini") }, { llmKey: true })
  assert.throws(() => saveConfig({ llm: { ...getConfig().llm, base_url: "https://other.invalid" } }), /API Key/)
  assert.equal(getConfig().llm.base_url, base)
  rememberNativeVisionProbe(base, "model", true, "gemini")
  assert.equal(resolveNativeVision({ baseUrl: base, modelName: "model", protocol: "gemini" }), true)
  assert.equal(resolveNativeVision({ baseUrl: base, modelName: "model", protocol: "openai-responses" }), false)
  clearNativeVisionProbe()
})

test("CLI applies a Gemini endpoint and non-sk key atomically. Invalid formats leave the original intact", async t => {
  const { runNonInteractiveSettingsCli } = await import("../src/settings-cli")
  const previous = process.env.CMSPARK_API_KEY
  process.env.CMSPARK_API_KEY = "fixture-Google-key"
  const logs: string[] = []
  t.mock.method(console, "log", (...args: unknown[]) => { logs.push(args.join(" ")) })
  t.mock.method(console, "error", (...args: unknown[]) => { logs.push(args.join(" ")) })
  try {
    const result = await runNonInteractiveSettingsCli(["--set", "protocol=gemini",
      "--set=base_url=https://example.invalid/alt", "--set", "model_name=test", "--set-stdin", "api_key"])
    assert.equal(result, true)
    const snapshot = structuredClone(getConfig().llm)
    assert.equal(snapshot.base_url, "https://example.invalid/alt")
    assert.equal(snapshot.api_key, "fixture-Google-key")
    assert.equal(snapshot.protocol, "gemini")
    assert.equal(await runNonInteractiveSettingsCli(["--set=model_name=no", "--set=protocol=unknown"]), false)
    assert.deepEqual(getConfig().llm, snapshot)
    assert.doesNotMatch(logs.join(" "), /fixture-Google-key/)
  } finally {
    if (previous === undefined) delete process.env.CMSPARK_API_KEY
    else process.env.CMSPARK_API_KEY = previous
  }
})

test("message overrides select a protocol without forwarding the old gateway headers", async () => {
  const { resolveEffectiveLlmConfig } = await import("../src/message-router/chat-entry")
  const global = { ...config("https://example.invalid/v1", "openai"), extra_headers: { "x-fixture": "private" } }
  const base_url = "https://other.invalid/v1"
  assert.throws(() => resolveEffectiveLlmConfig(global, { base_url }, { api_key: "***" }), /API Key/)
  assert.throws(() => resolveEffectiveLlmConfig(global, { protocol: "unknown" }), /INVALID_LLM_PROTOCOL/)
  const effective = resolveEffectiveLlmConfig(global, null, { api_key: "owned-key", base_url, protocol: "openai-responses" })
  assert.equal(effective.protocol, "openai-responses")
  assert.equal(effective.extra_headers, undefined)
})

test("Gemini preset, redirected aliases and 2.5 Lite use model-specific sampling and reasoning", async t => {
  // Exercise the official route without DNS, credentials or a cloud call.
  const dns = await import("node:dns")
  t.mock.method(dns.promises, "lookup", async () => [{ address: "192.0.2.10", family: 4 }])
  const calls: { url: string; body: any }[] = []
  t.mock.method(globalThis, "fetch", async (input: URL | string, init: RequestInit) => {
    calls.push({ url: String(input), body: JSON.parse(String(init.body)) })
    return Response.json(geminiReply)
  })
  const preset = LLM_PROTOCOLS.find(p => p.id === "gemini")!
  assert.equal(preset.model, "gemini-3.5-flash-lite")
  const provider = createProvider({ ...config(preset.base, "gemini"), model_name: preset.model })
  for (const model of [preset.model, "models/gemini-3.6-flash", "gemini-4-neon", "gemini-2.5-flash", "gemini-2.5-pro"]) {
    await provider.complete({ messages, model, temperature: 0.7, reasoning_effort: "medium", max_tokens: 1024 })
    const last = calls.at(-1)!
    assert.equal(last.url, preset.base + "/models/" + model.replace(/^models\//, "") + ":generateContent")
    assert.deepEqual(last.body.generationConfig, { thinkingConfig: { thinkingLevel: "MEDIUM" }, maxOutputTokens: 1024 })
  }
  await provider.complete({ messages, model: "gemini-2.5-flash-lite", temperature: 0, reasoning_effort: "medium", max_tokens: 8192 })
  assert.deepEqual(calls.at(-1)!.body.generationConfig, { temperature: 0, maxOutputTokens: 8192, thinkingConfig: { thinkingBudget: 2048 } })
  await provider.complete({ messages, omitDefaultReasoning: true, max_tokens: 1024 })
  assert.deepEqual(calls.at(-1)!.body.generationConfig, { maxOutputTokens: 1024 })
  const relay = createProvider({ ...config("https://example.invalid/v1", "gemini"), model_name: preset.model })
  await relay.complete({ messages, temperature: 0, reasoning_effort: "medium", max_tokens: 1024 })
  assert.deepEqual(calls.at(-1)!.body.generationConfig, { temperature: 0, maxOutputTokens: 1024 })
})

async function runWireTurn(base: string, protocol: LlmProtocol) {
  await initDataDir()
  const { chatCreate } = await import("../src/llm/adapter")
  const { ThreadManager } = await import("../src/threads/thread-manager")
  const { SkillEngine } = await import("../src/skills/skill-engine")
  const threadManager = new ThreadManager()
  const threadId = threadManager.create("terminal-" + protocol).id
  const skillEngine = new SkillEngine()
  skillEngine.bindThreadManager(threadManager)
  const sent: any[] = [], called: string[] = [], observed: unknown[] = []
  await chatCreate({
    threadId, threadManager, skillEngine, config: config(base, protocol), message: "inspect tabs", skillIds: [],
    historyStore: { record: () => 0 } as any, sendToExtension: e => sent.push(e),
    executeTool: async (_id, name, args) => { called.push(name); observed.push(args.observation_id); return { success: true, data: [] } },
  })
  return { called, observed, sent, history: threadManager.getMessages(threadId) }
}

for (const mode of ["valid", "invalid-utf8", "truncated-utf8", "truncated", "null", "missing", "wrong-type", "wrong-block", "no-delta", "no-event"]) {
  test("Anthropic never splices arguments across a damaged middle event: " + mode, async t => {
    const fragment = (value: unknown) => ({ type: "content_block_delta", index: 0,
      delta: { type: "input_json_delta", partial_json: value } })
    const { base, receipts } = await endpoint(t, (_, res, n) => {
      if (n > 1) return sse(res, [{ type: "content_block_start", index: 0, content_block: { type: "text", text: "done" } },
        { type: "message_delta", delta: { stop_reason: "end_turn" } }, { type: "message_stop" }])
      const middle = mode === "missing" ? fragment(undefined) : mode === "null" ? fragment(null)
        : mode === "wrong-type" ? fragment(2) : mode === "wrong-block" ? { ...fragment("2"), delta: { type: "text_delta", text: "2" } }
        : mode === "no-delta" ? { type: "content_block_delta", index: 0 } : mode === "no-event" ? {} : fragment("2")
      const frames = [
        { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "read", name: "browser_sources", input: {} } },
        fragment('{"observation_id":"p1'), middle, fragment('3"}'), { type: "content_block_stop", index: 0 },
        { type: "message_delta", delta: { stop_reason: "tool_use" } }, { type: "message_stop" },
      ]
      res.writeHead(200, { "Content-Type": "text/event-stream" })
      const body = Buffer.from(frames.map((frame, index) => {
        const data = JSON.stringify(frame)
        return "data: " + (mode === "truncated" && index === 2 ? data.slice(0, -1) : data) + "\n\n"
      }).join(""))
      if (mode === "invalid-utf8") {
        const offset = body.indexOf('"partial_json":"2"')
        assert.notEqual(offset, -1)
        body[offset + '"partial_json":"'.length] = 0xff
      }
      res.end(mode === "truncated-utf8" ? Buffer.concat([body, Buffer.from([0xe4])]) : body)
    })
    const result = await runWireTurn(base, "anthropic")
    assert.deepEqual(result.called, mode === "valid" ? ["browser_sources"] : [])
    assert.deepEqual(result.observed, mode === "valid" ? ["p123"] : [])
    assert.equal(receipts.length, mode === "valid" ? 2 : 1)
    assert.equal(result.sent.filter(e => e.type === "chat.error").length, mode === "valid" ? 0 : 1)
  })
}

function streamedFrames(res: http.ServerResponse, frames: unknown[], corrupt?: string) {
  res.writeHead(200, { "Content-Type": "text/event-stream" })
  const body = Buffer.from(frames.map(frame => "data: " + JSON.stringify(frame) + "\r\n\r\n").join(""))
  if (corrupt) {
    const index = body.indexOf(corrupt)
    assert.notEqual(index, -1)
    body[index + corrupt.indexOf("2")] = 0xff
  }
  for (let i = 0; i < body.length; i += 3) res.write(body.subarray(i, i + 3))
  res.end()
}

for (const mode of ["valid", "invalid-utf8", "no-index", "negative-index", "null-index", "fraction-index",
  "huge-index", "foreign-index", "null-args", "no-args", "no-function", "changed-id", "wrong-choice", "bad-type"]) {
  test("OpenAI Compatible cannot splice a damaged middle fragment: " + mode, async t => {
    const { base, receipts } = await endpoint(t, (_, res, n) => {
      if (n > 1) return sse(res, [{ choices: [{ index: 0, delta: { content: "完成" }, finish_reason: "stop" }] }])
      const middle: any = { index: 0, function: { arguments: "2" } }
      if (mode === "no-index") delete middle.index
      if (mode === "negative-index") middle.index = -1
      if (mode === "null-index") middle.index = null
      if (mode === "fraction-index") middle.index = 1.2
      if (mode === "huge-index") middle.index = Number.MAX_SAFE_INTEGER
      if (mode === "foreign-index") middle.index = 1
      if (mode === "null-args") middle.function.arguments = null
      if (mode === "no-args") delete middle.function.arguments
      if (mode === "no-function") delete middle.function
      if (mode === "changed-id") middle.id = "other"
      if (mode === "bad-type") middle.type = "other"
      const deltas = [
        { index: 0, type: "function", id: "read", function: { name: "browser_sources" } },
        { index: 0, function: { arguments: '{"observation_id":"p1' } },
        middle,
        { index: 0, function: { arguments: '3"}' } },
      ].map(tc => ({ choices: [{ index: mode === "wrong-choice" && tc === middle ? 1 : 0, delta: { tool_calls: [tc] } }] }))
      streamedFrames(res, [...deltas, { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] }],
        mode === "invalid-utf8" ? '"arguments":"2"' : undefined)
    })
    const result = await runWireTurn(base, "openai")
    assert.deepEqual(result.observed, mode === "valid" ? ["p123"] : [])
    assert.equal(receipts.length, mode === "valid" ? 2 : 1)
    assert.equal(result.sent.filter(e => e.type === "chat.error").length, mode === "valid" ? 0 : 1)
  })
}

for (const protocol of ["openai-responses", "gemini"] as const) {
  test(protocol + " rejects corrupt UTF-8 before parsing the final tool target", async t => {
    const { base, receipts } = await endpoint(t, (_, res, n) => {
      if (n > 1) return sse(res, [protocol === "gemini" ? geminiReply : { type: "response.completed", response: responsesReply }])
      const args = { observation_id: "p123" }, name = "browser_sources"
      const call = { type: "function_call", id: "fc_1", call_id: "call_1", name, arguments: JSON.stringify(args) }
      streamedFrames(res, [protocol === "gemini" ? { candidates: [{ content: { parts: [{ functionCall: { name, args } }] }, finishReason: "STOP" }] }
        : { type: "response.completed", response: { status: "completed", output: [call] } }], "p123")
    })
    const result = await runWireTurn(base, protocol)
    assert.deepEqual(result.called, [])
    assert.equal(receipts.length, 1)
    assert.equal(result.sent.filter(e => e.type === "chat.error").length, 1)
  })
}

for (const eol of ["\r", "\n", "\r\n"]) {
  test("SSE preserves mixed keep-alive lines and " + JSON.stringify(eol) + " delimiters across reads", async t => {
    const { readSse } = await import("../src/llm/providers/sse")
    const { base, receipts } = await endpoint(t, (_, res, n) => {
      if (n > 1) return sse(res, [{ choices: [{ index: 0, delta: { content: "好" }, finish_reason: "stop" }] }])
      const lines = ['{"observation_id":"p1', "2", '3"}'].map((part, i) => {
        const fn = { ...(i === 0 && { name: "browser_sources" }), arguments: part }
        const call = { index: 0, ...(i === 0 && { id: "q" }), function: fn }
        return (i === 1 ? ": keepalive\r" : "") + "data: " + JSON.stringify({ choices: [{ index: 0, delta: { tool_calls: [call] } }] })
      })
      lines.push('data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}')
      res.writeHead(200, { "Content-Type": "text/event-stream" })
      res.end(lines.join(eol + eol) + eol + eol)
    })
    const result = await runWireTurn(base, "openai")
    assert.deepEqual(result.observed, ["p123"])
    assert.equal(receipts.length, 2)
    const bytes = Buffer.from(["event: sample", "data: 第一", ": ok\rdata: 第二", "", "data: end"].join(eol))
    const records = []
    for await (const event of readSse((async function* () {
      for (const byte of bytes) yield Uint8Array.of(byte)
    })())) records.push(event)
    assert.deepEqual(records, [{ name: "sample", data: "第一\n第二" }, { name: undefined, data: "end" }])
  })
}

for (const mode of ["valid", "done-only", "added-target", "done-target", "incomplete-done",
  "done-id", "done-name", "done-call", "done-kind", "changed-final", "delta-after-done", "wrong-argument-name"]) {
  test("OpenAI Responses binds each received item snapshot before dispatch: " + mode, async t => {
    const { base, receipts } = await endpoint(t, (_, res, n) => {
      if (n > 1) return sse(res, [{ type: "response.completed", response: responsesReply }])
      const args = (value: string) => JSON.stringify({ observation_id: value })
      const item = { type: "function_call", id: "fc_1", call_id: "call_1", name: "browser_sources",
        status: "completed", arguments: args("p123") }
      const done = { ...item }
      if (mode === "done-target") done.arguments = args("p13")
      if (mode === "incomplete-done") done.status = "incomplete"
      if (mode === "done-id") done.id = "fc_2"
      if (mode === "done-name") done.name = "list_tabs"
      if (mode === "done-call") done.call_id = "call_2"
      if (mode === "done-kind") done.type = "message"
      const delta = { type: "response.function_call_arguments.delta", item_id: item.id, output_index: 0, delta: item.arguments }
      const fragments = [delta, { type: "response.function_call_arguments.done", item_id: item.id, output_index: 0,
        arguments: item.arguments, name: mode === "wrong-argument-name" ? "list_tabs" : item.name }]
      const final = mode === "changed-final" ? { ...item, arguments: args("p13") } : item
      sse(res, [
        ...(mode === "done-only" ? [] : [{ type: "response.output_item.added", output_index: 0, item: { ...item,
          arguments: mode === "added-target" ? args("p13") : "", status: "in_progress" } }]),
        ...(["valid", "incomplete-done", "wrong-argument-name"].includes(mode) ? fragments : []),
        { type: "response.output_item.done", output_index: 0, item: done },
        ...(mode === "delta-after-done" ? [delta] : []),
        { type: "response.completed", response: { status: "completed", output: [final] } },
      ])
    })
    const result = await runWireTurn(base, "openai-responses")
    const ok = mode === "valid" || mode === "done-only"
    assert.deepEqual(result.observed, ok ? ["p123"] : [])
    assert.equal(receipts.length, ok ? 2 : 1)
    assert.equal(result.sent.filter(e => e.type === "chat.error").length, ok ? 0 : 1)
  })
}

const toolDelta = { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: "read_a", type: "function",
  function: { name: "list_tabs", arguments: "{}" } }] } }] }
const responseTool = { type: "function_call", call_id: "read_a", name: "list_tabs", arguments: "{}" }
for (const [name, protocol, frames] of [
  ["missing finish", "openai", [toolDelta]],
  ["inconsistent finish", "openai", [toolDelta, { choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }]],
  ["arguments after block stop", "anthropic", [
    { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "read_a", name: "list_tabs", input: {} } },
    { type: "content_block_stop", index: 0 },
    { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: '{"n":42}' } },
    { type: "message_delta", delta: { stop_reason: "tool_use" } }, { type: "message_stop" },
  ]],
  ["arguments after message stop", "anthropic", [
    { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "read_a", name: "list_tabs", input: {} } },
    { type: "message_delta", delta: { stop_reason: "tool_use" } }, { type: "message_stop" },
    { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: '{"n":42}' } },
  ]],
  ["partial block", "anthropic", [
    { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "read_a", name: "list_tabs", input: {} } },
    { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: "{}" } },
  ]],
  ...["orphan", "different-item", "null", "changed-done"].map(mode => [
    "inconsistent " + mode, "openai-responses", [
      { type: "response.output_item.added", output_index: 0, item: { ...responseTool, id: "fc_1", arguments: "" } },
      { type: "response.function_call_arguments.delta", output_index: mode === "orphan" ? 1 : 0,
        item_id: mode === "different-item" ? "fc_2" : "fc_1", delta: mode === "null" ? null : "{" },
      { type: "response.function_call_arguments.done", output_index: 0, item_id: "fc_1", arguments: mode === "changed-done" ? "{ }" : "{}" },
      { type: "response.completed", response: { status: "completed", output: [{ ...responseTool, id: "fc_1" }] } },
    ],
  ] as const),
  ["missing nested status", "openai-responses", [{ type: "response.incomplete", response: { output: [responseTool] } }]],
  ["contradictory status", "openai-responses", [{ type: "response.incomplete", response: { status: "completed", output: [responseTool] } }]],
  ["incomplete item", "openai-responses", [{ type: "response.completed", response: { status: "completed", output: [{ ...responseTool, status: "incomplete" }] } }]],
] as const) test(protocol + " " + name + " never authorizes an assembled tool batch", async t => {
  const { base, receipts } = await endpoint(t, (_, res, n) => {
    if (n > 1) return sendJson(res, { error: { message: "unexpected retry" } }, 401)
    sse(res, [...frames])
  })
  const result = await runWireTurn(base, protocol)
  assert.deepEqual(result.called, [])
  assert.equal(receipts.length, 1)
  assert.equal(result.sent.some(e => e.type === "chat.error"), true)
  assert.equal(result.history.some(m => m.role === "tool"), false)
})

test("a Chat gateway with explicit finish_reason still works without a DONE sentinel", async t => {
  const { base, receipts } = await endpoint(t, (_, res, n) => sse(res, n === 1
    ? [toolDelta, { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] }]
    : [{ choices: [{ index: 0, delta: { content: "all done" }, finish_reason: "stop" }] }]))
  const result = await runWireTurn(base, "openai")
  assert.deepEqual(result.called, ["list_tabs"])
  assert.equal(receipts.length, 2)
})

for (const protocol of ["openai", "openai-responses", "anthropic"] as const)
  test(protocol + " never relays an echoed authentication header to logs or history", async t => {
    const { getLogFilePath } = await import("../src/logger")
    const fs = await import("node:fs")
    const file = getLogFilePath()
    const before = fs.existsSync(file) ? fs.statSync(file).size : 0
    const { base } = await endpoint(t, (req, res) => sendJson(res, {
      error: { message: "private-echo-" + (req.headers.authorization ?? req.headers["x-api-key"]) },
    }, 401))
    const result = await runWireTurn(base, protocol)
    assert.deepEqual(result.called, [])
    assert.ok(result.sent.some(e => e.type === "chat.error" && /API Key|401/.test(e.error)))
    assert.doesNotMatch(JSON.stringify(result), /private-echo-|fixture-only/)
    if (fs.existsSync(file)) assert.doesNotMatch(fs.readFileSync(file).subarray(before).toString(), /private-echo-|fixture-only/)
    await assert.rejects(createProvider(config(base, protocol)).complete({ messages }), error =>
      (error as any)?.status === 401 && !/private-echo-|fixture-only/.test(String(error) + JSON.stringify(error)))
  })

for (const protocol of ["anthropic", "gemini"] as const)
  test(protocol + " invalid successful JSON never reaches one-shot or image error text", async t => {
    const { base } = await endpoint(t, (req, res) => {
      const reflected = req.headers[protocol === "gemini" ? "x-goog-api-key" : "x-api-key"]
      assert.equal(reflected, key)
      res.writeHead(200, { "Content-Type": "application/json" })
      res.end(reflected + " malformed")
    })
    await assert.rejects(createProvider(config(base, protocol)).complete({ messages }), error =>
      String(error) === "Error: Model request failed" && !JSON.stringify(error).includes(key))
  })

test("Gemini usage snapshots keep matching reads and retire stale cache denominators", async t => {
  const { base } = await endpoint(t, (_, res, n) => sse(res, [
    { usageMetadata: { promptTokenCount: 100, cachedContentTokenCount: 80, thoughtsTokenCount: 5 } },
    { ...geminiReply, usageMetadata: { promptTokenCount: n === 1 ? 200 : 100, candidatesTokenCount: 1 } },
  ]))
  const provider = createProvider(config(base, "gemini"))
  for (const cached of [undefined, 80]) {
    const events = await collect(provider.streamChat({ messages }))
    const usage = events.find(event => event.type === "usage")
    assert.equal(usage?.cached_input_tokens, cached)
    assert.equal(usage?.reasoning_tokens, 5)
    assert.equal(usage?.completion_tokens, 6)
  }
})
