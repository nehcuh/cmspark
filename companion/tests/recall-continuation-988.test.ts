import test from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { CanonicalChatMessage, CanonicalToolDefinition } from "../src/llm/provider"
import { compactMessagesTurnSafe } from "../src/llm/context-budget"
import { fitCurrentArchiveRead, isCurrentArchiveRead } from "../src/llm/recall-continuation"

test("only a bounded, successful native read in the current thread qualifies", () => {
  const hit = { message_id: "origin", excerpt: "synthetic archive excerpt" }
  const result = { success: true, data: { thread_id: "here", hits: [hit] } }
  assert.ok(isCurrentArchiveRead("thread_recall", result, "here"))
  assert.equal(isCurrentArchiveRead("thread_recall", { ...result, success: false }, "here"), false)
  assert.equal(isCurrentArchiveRead("thread_recall", { success: true, data: { thread_id: "here", hits: [] } }, "here"), false)
  assert.equal(isCurrentArchiveRead("mcp__local__thread_recall", result, "here"), false)
  assert.equal(isCurrentArchiveRead("thread_recall", result, "elsewhere"), false)
  for (const hits of [[{ ...hit, excerpt: "x".repeat(601) }], Array(13).fill(hit), [{ excerpt: "unattributed" }]]) {
    assert.equal(isCurrentArchiveRead("thread_recall", { success: true, data: { thread_id: "here", hits } }, "here"), false)
  }
})

test("try the full catalog first, keep the exact wrapper, respect a genuinely insufficient window", () => {
  const live = { role: "tool" as const, tool_call_id: "r", name: "thread_recall", content: "<untrusted-r>\n" + "测试".repeat(70) + "\n</untrusted-r>" }
  const messages: CanonicalChatMessage[] = [{ role: "user", content: "回查归档" },
    { role: "assistant", tool_calls: [{ type: "function", id: "r", function: { name: "thread_recall", arguments: "{}" } }] }, live]
  const ordinary = compactMessagesTurnSafe(messages, 40, { phase: "mid_loop" })
  assert.ok(ordinary.shrunk)
  const schema = (name: string, description = ""): CanonicalToolDefinition => ({
    type: "function", function: { name, description, parameters: { type: "object" } },
  })
  const recall = schema("thread_recall"), full = [recall, schema("list_tabs")]
  assert.equal(fitCurrentArchiveRead(messages, ordinary, live, full, 8192, 1024)?.recallOnly, false)
  const huge = [recall, schema("read_scope", "多".repeat(8000))]
  const trimmed = fitCurrentArchiveRead(messages, ordinary, live, huge, 8192, 1024)
  assert.equal(trimmed?.recallOnly, true)
  assert.deepEqual(trimmed?.compact.messages.at(-1), live)
  assert.equal(fitCurrentArchiveRead(messages, ordinary, live, huge, 256, 256), undefined)
  assert.equal(fitCurrentArchiveRead(messages, ordinary, live, [schema("mcp__other__thread_recall")], 8192, 1024), undefined)
})

test("chatCreate returns real source evidence on the next model wire and restores the catalog on a new request", async t => {
  const data = mkdtempSync(join(tmpdir(), "cmspark-archive-continuation-"))
  const previous = process.env.CMSPARK_DATA_DIR
  process.env.CMSPARK_DATA_DIR = data
  t.after(() => {
    if (previous === undefined) delete process.env.CMSPARK_DATA_DIR
    else process.env.CMSPARK_DATA_DIR = previous
    rmSync(data, { recursive: true, force: true })
  })
  const { initDataDir } = await import("../src/config")
  await initDataDir()
  const { seedThreadManagerForTests, createToolExecutor } = await import("../src/server")
  const { OpenAIProvider } = await import("../src/llm/providers/openai")
  const { chatCreate } = await import("../src/llm/adapter")
  const { SkillEngine } = await import("../src/skills/skill-engine")
  const { estimateMessagesTokens, estimateTokens } = await import("../src/llm/context-budget")
  const tm = seedThreadManagerForTests(), thread = tm.create("archive wire"), se = new SkillEngine()
  const quote = "冰蓝校样采用四孔。", key = "OWNED988"
  const source = tm.addMessage(thread.id, { thread_id: thread.id, role: "user", content: "纸样 ".repeat(1800) + key + quote })
  const seen: Array<{ names: string[], body: string, total: number, output: number }> = []
  const window = 24576
  let request = "hit"
  const executed: string[] = []
  const native = createToolExecutor({ send() {} } as any)
  t.mock.method(OpenAIProvider.prototype, "streamChat", async function* (p: any) {
    const last = p.messages.at(-1)
    seen.push({ names: p.tools.map((t: CanonicalToolDefinition) => t.function.name),
      body: last.role === "tool" ? last.content : "", output: p.max_tokens, total: estimateMessagesTokens(p.messages) + estimateTokens(JSON.stringify(p.tools)) + p.max_tokens })
    if (request === "restricted" && last.role === "tool" && p.tools.length === 1) {
      yield { type: "tool_call_delta", index: 0, id: "outside-subset", name: "list_tabs", arguments: "{}" }
      yield { type: "done", finish_reason: "tool_calls" }
    } else if (last.role !== "tool" && request !== "fresh") {
      yield { type: "tool_call_delta", index: 0, id: "owned-" + request, name: "thread_recall", arguments: JSON.stringify({ query: request === "miss" ? "MISSING988" : key }) }
      yield { type: "done", finish_reason: "tool_calls" }
    } else { yield { type: "token", text: "收到" }; yield { type: "done", finish_reason: "stop" } }
  })
  const errors: string[] = []
  const ask = (text: string, contextWindow = window, compaction: "auto" | "off" = "auto") => chatCreate({ threadId: thread.id, message: text, skillIds: [], config: {
    protocol: "openai", api_key: "owned", base_url: "http://127.0.0.1:9/v1", model_name: "owned", context_window: contextWindow, max_tokens: 4096,
    context_compaction: compaction, context_compaction_m2: false, temperature: 0,
  }, threadManager: tm, skillEngine: se, historyStore: { record() {} } as any, sendToExtension: msg => { if (msg.type === "chat.error") errors.push(String(msg.error)) },
    executeTool: (...args) => { executed.push(args[1]); return native(...args) } })
  await ask("取回原始纸样")
  assert.ok(seen[0].names.length > 1)
  assert.ok(seen[0].total <= window && seen[0].output > 0 && seen[0].output < 4096)
  assert.equal(seen[1].output, 4096)
  assert.deepEqual(seen[1].names, ["thread_recall"])
  assert.ok(seen[1].body.includes(source.id) && seen[1].body.includes(quote))
  assert.match(seen[1].body, /^<untrusted-/)
  assert.ok(seen[1].total <= window)
  const toolRow = tm.getMessages(thread.id).find(m => m.role === "tool")
  assert.ok(toolRow && !JSON.stringify(toolRow).includes(quote))
  request = "fresh"; await ask("独立的下一轮"); assert.deepEqual(seen.at(-1)!.names, seen[0].names)
  request = "miss"; await ask("再查一份不存在的纸样")
  assert.deepEqual(seen.at(-1)!.names, seen[0].names)
  const beforeRestricted = seen.length
  request = "restricted"; await ask("再次回查原始纸样")
  assert.equal(executed.includes("list_tabs"), false)
  assert.deepEqual(seen[beforeRestricted + 1].names, ["thread_recall"])

  request = "hit"
  await ask("宽窗回查", 512_000)
  assert.deepEqual(seen.at(-1)!.names, seen[0].names)
  assert.equal(seen.at(-1)!.output, 4096)
  assert.ok(seen.at(-1)!.body.includes(source.id))
  const callsBeforeOverflow = seen.length
  request = "fresh"
  await ask("大".repeat(25000), 16000, "off")
  assert.equal(seen.length, callsBeforeOverflow)
  assert.match(errors.at(-1) || "", /上下文|context/)

})
