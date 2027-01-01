import assert from "node:assert/strict"
import * as dns from "node:dns"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import type { LlmConfig } from "../src/config"

test("chat sends per-thread cache affinity only on supported destination/protocol pairs", async t => {
  const dataDir = mkdtempSync(join(tmpdir(), "cmspark-cache-affinity-"))
  const prev = process.env.CMSPARK_DATA_DIR
  process.env.CMSPARK_DATA_DIR = dataDir
  t.after(() => {
    if (prev === undefined) delete process.env.CMSPARK_DATA_DIR
    else process.env.CMSPARK_DATA_DIR = prev
    rmSync(dataDir, { recursive: true, force: true })
  })
  const { initDataDir } = await import("../src/config")
  await initDataDir()
  const { chatCreate } = await import("../src/llm/adapter")
  const { SkillEngine } = await import("../src/skills/skill-engine")
  const { ThreadManager } = await import("../src/threads/thread-manager")
  const { createProvider } = await import("../src/llm/provider")
  const threadManager = new ThreadManager()
  const first = threadManager.create("first")
  const second = threadManager.create("second")
  // A writable skill catalog is neither the packaged guard directory nor a
  // reason to let a skill replace system instructions.
  writeFileSync(join(dataDir, "builtin-skills", "security", "SKILL.md"), "---\nname: local-fixture\n---\nLOCAL_GUARD_MARKER")
  const skillEngine = new SkillEngine()
  skillEngine.bindThreadManager(threadManager)

  t.mock.method(dns.promises, "lookup", async (_: string, opts?: { all?: boolean }) =>
    opts?.all ? [{ address: "8.8.8.8", family: 4 }] : { address: "8.8.8.8", family: 4 })
  const requests: Array<{ body: Record<string, unknown>; headers: Headers }> = []
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const req = new Request(input, init)
    const body = JSON.parse(await req.text())
    requests.push({ body, headers: req.headers })
    if (new URL(req.url).pathname.endsWith("/responses")) {
      return new Response('event: response.completed\ndata: {"type":"response.completed","response":{"status":"completed","output":[{"type":"message","content":[{"type":"output_text","text":"OK"}]}]}}\n\n', {
        headers: { "Content-Type": "text/event-stream" },
      })
    }
    const messagesAPI = new URL(req.url).pathname.endsWith("/messages")
    if (body.stream === false) return Response.json({ content: [{ type: "text", text: "OK" }] })
    const frames = messagesAPI
      ? [{ type: "content_block_delta", delta: { type: "text_delta", text: "OK" } },
        { type: "message_delta", delta: { stop_reason: "end_turn" } }, { type: "message_stop" }]
      : [{ choices: [{ delta: { content: "OK" }, finish_reason: "stop" }] }]
    return new Response(frames.map(frame => `data: ${JSON.stringify(frame)}\n\n`).join(""), {
      headers: { "Content-Type": "text/event-stream" },
    })
  })
  const magpie: LlmConfig = { base_url: "http://127.0.0.1:3425/v1", model_name: "grok/grok-4.7",
    protocol: "openai", api_key: "fixture", temperature: 0, context_window: 128000 }
  async function chat(threadId: string, config: LlmConfig) {
    const before = requests.length
    await chatCreate({
      threadId, config, threadManager, skillEngine, message: "Hello", skillIds: [],
      historyStore: { record: () => 0 } as any, sendToExtension() {},
      executeTool: async () => assert.fail("No tool call expected"),
    })
    assert.equal(requests.length, before + 1)
    return requests[before]
  }
  const grok = { ...magpie, base_url: "https://api.x.ai/v1", model_name: "grok-4.7" }
  const initial = await chat(first.id, grok)
  const key = initial.headers.get("x-grok-conv-id")
  assert.match(String(key), /^[a-f0-9]{64}$/)
  assert.notEqual(key, first.id)
  assert.equal((await chat(first.id, grok)).headers.get("x-grok-conv-id"), key)
  const otherKey = (await chat(second.id, grok)).headers.get("x-grok-conv-id")
  assert.match(String(otherKey), /^[a-f0-9]{64}$/)
  assert.notEqual(otherKey, key)

  const openai = { ...magpie, base_url: "https://api.openai.com/v1/", model_name: "gpt-4.1" }
  const chatRequest = await chat(first.id, openai)
  assert.equal(chatRequest.body.prompt_cache_key, key)
  assert.ok(!chatRequest.headers.has("x-grok-conv-id"))
  const next = await chat(first.id, openai)
  const prefix = chatRequest.body.messages as unknown[]
  assert.ok(prefix.length > 1)
  assert.ok(Array.isArray(chatRequest.body.tools) && chatRequest.body.tools.length)
  assert.deepEqual(next.body.tools, chatRequest.body.tools, "schema order and details stay fixed between turns")
  assert.deepEqual((next.body.messages as unknown[]).slice(0, prefix.length), prefix,
    "the next turn starts with the complete previous input")
  const repeated = (body: typeof chatRequest.body) => JSON.stringify([body.tools, (body.messages as unknown[]).slice(0, prefix.length)])
  assert.equal(repeated(next.body) === repeated(chatRequest.body), true, "object key order is byte-stable too")
  t.diagnostic("Same-thread input repeated verbatim (tools and prior messages, bytes) " + Buffer.byteLength(repeated(next.body)))
  assert.equal((await chat(second.id, openai)).body.prompt_cache_key, otherKey)
  // The same thread can use the existing tool-driven Responses path.
  const responses = await chat(first.id, { ...openai, model_name: "gpt-6.1-terra" })
  assert.ok(Array.isArray(responses.body.input))
  assert.equal(responses.body.prompt_cache_key, key)
  const system = (chatRequest.body.messages as Array<{ content: string }>)[0].content
  assert.deepEqual(skillEngine.getSecuritySkills().map(g => g.name),
    ["instruction-hierarchy", "jailbreak-detection", "prompt-injection-defense"])
  assert.ok(!system.includes("LOCAL_GUARD_MARKER"))
  for (const guard of skillEngine.getSecuritySkills()) {
    assert.equal(system.split(guard.content).length, 2, "each guard must appear once")
    assert.ok(system.indexOf(guard.content) < system.lastIndexOf("SECURITY FOOTER"))
  }
  for (const base_url of ["https://api.openai.com/gateway/v1", "https://api.openai.com.example/v1", "https://relay.example/v1"]) {
    assert.equal((await chat(first.id, { ...openai, base_url })).body.prompt_cache_key, undefined)
  }

  for (const gateway of [magpie, { ...magpie, protocol: "anthropic" as const }, { ...grok, base_url: "https://relay.example/v1" }]) {
    const req = await chat(first.id, gateway)
    assert.equal(req.body.prompt_cache_key, undefined)
    assert.equal(req.body.cache_control, undefined)
    assert.equal(req.headers.has("x-session-affinity"), false)
    assert.equal(req.headers.has("x-grok-conv-id"), false)
  }

  const claude: LlmConfig = { ...magpie, base_url: "https://api.anthropic.com/v1", model_name: "claude-sonnet-4-6", protocol: "anthropic" }
  assert.deepEqual((await chat(first.id, claude)).body.cache_control, { type: "ephemeral" })
  await createProvider(claude).complete({ messages: [{ role: "user", content: "Title" }] })
  assert.equal(requests.at(-1)?.body.cache_control, undefined)
})
