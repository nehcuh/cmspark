// #364: a tool call that throws past its own result path still ends the turn
// with a persisted failed row. The side panel closes a tool row only on its
// result frame, and derives its busy state from running rows — so without that
// frame the composer never returns after the terminal chat.error.
import test from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

test("a tool exception reports the failed call before the terminal error", async t => {
  const data = mkdtempSync(join(tmpdir(), "cmspark-tool-exception-364-"))
  const previous = process.env.CMSPARK_DATA_DIR
  process.env.CMSPARK_DATA_DIR = data
  t.after(() => {
    if (previous === undefined) delete process.env.CMSPARK_DATA_DIR
    else process.env.CMSPARK_DATA_DIR = previous
    rmSync(data, { recursive: true, force: true })
  })
  const { initDataDir } = await import("../src/config")
  await initDataDir()
  const { seedThreadManagerForTests } = await import("../src/server")
  const { OpenAIProvider } = await import("../src/llm/providers/openai")
  const { chatCreate } = await import("../src/llm/adapter")
  const { SkillEngine } = await import("../src/skills/skill-engine")
  const tm = seedThreadManagerForTests(), thread = tm.create("tool exception")
  const calls: string[] = []
  t.mock.method(OpenAIProvider.prototype, "streamChat", async function* () {
    calls.push("model")
    yield { type: "tool_call_delta", index: 0, id: "call-364-read", name: "list_tabs", arguments: "{}" }
    yield { type: "done", finish_reason: "tool_calls" }
  })
  const frames: Array<{ type: string, tool_call_id?: string, thread_id?: string, result?: { success?: boolean, error?: string } }> = []
  await chatCreate({
    threadId: thread.id, message: "读取虚构记事本窗口", skillIds: [],
    config: {
      protocol: "openai", api_key: "owned", base_url: "http://127.0.0.1:9/v1", model_name: "owned",
      context_window: 32768, max_tokens: 4096, context_compaction: "off", context_compaction_m2: false, temperature: 0,
    },
    threadManager: tm, skillEngine: new SkillEngine(), historyStore: { record() {} } as any,
    sendToExtension: msg => { frames.push(msg as any) },
    executeTool: async () => { throw new Error("computer: readonly subject is no longer current") },
  })
  const result = frames.findIndex(frame => frame.type === "tool.result" && frame.tool_call_id === "call-364-read")
  const error = frames.findIndex(frame => frame.type === "chat.error")
  assert.ok(result >= 0, "the failed call is reported to the extension")
  assert.ok(error > result, "the terminal error follows the call's result")
  const reported = frames[result]
  assert.equal(reported.thread_id, thread.id)
  assert.equal(reported.result?.success, false)
  assert.match(String(reported.result?.error), /no longer current/)
  const rows = tm.getMessages(thread.id)
  const row = rows.find(message => message.role === "tool")
  assert.ok(row, "the thread keeps the failed row the frame mirrors")
  assert.equal(JSON.stringify(row).includes("no longer current"), true)
})
