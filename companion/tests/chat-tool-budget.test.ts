import test from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

test("small windows expose only fitting definitions, then recheck permissions between requests and calls", async t => {
  const data = mkdtempSync(join(tmpdir(), "cmspark-small-window-"))
  const previous = process.env.CMSPARK_DATA_DIR
  process.env.CMSPARK_DATA_DIR = data
  t.after(() => {
    if (previous === undefined) delete process.env.CMSPARK_DATA_DIR
    else process.env.CMSPARK_DATA_DIR = previous
    rmSync(data, { recursive: true, force: true })
  })
  const { initDataDir } = await import("../src/config")
  await initDataDir()
  const { ThreadManager } = await import("../src/threads/thread-manager")
  const { SkillEngine } = await import("../src/skills/skill-engine")
  const { OpenAIProvider } = await import("../src/llm/providers/openai")
  const { getMcpManager } = await import("../src/mcp")
  const { chatCreate } = await import("../src/llm/adapter")
  const { estimateTokens, estimateMessagesTokens } = await import("../src/llm/context-budget")
  const tm = new ThreadManager(), se = new SkillEngine()
  se.bindThreadManager(tm)
  const catalog = (name: string) => ({ type: "function", function: { name, description: "calendar data",
    parameters: { type: "object", properties: {}, required: [] } } })
  const calendar = "mcp__local__calendar"
  const sensitive = "mcp__other__calendar"
  const mcp = getMcpManager()
  t.mock.method(mcp, "getAggregatedToolsForServers", (ids: Set<string>) =>
    ids.has("local") ? [catalog(calendar)] : [])
  t.mock.method(mcp, "getAggregatedTools", () => [catalog(calendar), catalog(sensitive)])
  const seen: { names: string[]; bytes: number; last: string; total: number; output: number }[] = []
  const executed: string[] = [], errors: string[] = []
  const load = "cmspark_load_tools"
  let replies: Array<() => [string, unknown][]> = []
  t.mock.method(OpenAIProvider.prototype, "streamChat", async function* (p: any) {
    seen.push({ names: p.tools.map((t: any) => t.function.name), last: p.messages.at(-1).content,
      bytes: Buffer.byteLength(JSON.stringify(p.tools)), output: p.max_tokens,
      total: estimateMessagesTokens(p.messages) + estimateTokens(JSON.stringify(p.tools)) + p.max_tokens })
    const tools = replies.shift()?.() ?? []
    for (const [index, [name, params]] of tools.entries())
      yield { type: "tool_call_delta", index, id: "c" + seen.length + index, name, arguments: JSON.stringify(params) }
    if (!tools.length) yield { type: "token", text: "done" }
    yield { type: "done", finish_reason: tools.length ? "tool_calls" : "stop" }
  })
  const makeThread = () => {
    const thread = tm.create("research")
    tm.update(thread.id, { mcp_selection_mode: "manual", active_mcp_server_ids: ["local"] })
    return thread.id
  }
  const run = (threadId: string, context_window = 16000, context_compaction: "auto" | "off" = "auto") => chatCreate({
    threadId, message: "查本地日历", skillIds: [], config: { base_url: "http://127.0.0.1:9/v1",
      protocol: "openai", api_key: "fixture", model_name: "fixture", temperature: 0, context_window,
      context_compaction, context_compaction_m2: false, max_tokens: 2048 },
    threadManager: tm, skillEngine: se, historyStore: { record() {} } as any,
    sendToExtension: row => { if (row.type === "chat.error") errors.push(row.error) },
    executeTool: async (_id, name) => {
      executed.push(name)
      tm.update(threadId, { active_mcp_server_ids: [], tool_whitelist: ["list_tabs"] })
      return { success: true, data: "booked" }
    },
  })
  const owner = makeThread()
  replies = [
    () => [[load, { names: [sensitive] }]],
    () => [[load, { query: "calendar" }]],
    () => [[load, { names: [calendar, "get_element_info"] }]],
    () => [[calendar, {}]],
  ]
  await run(owner)
  assert.deepEqual(errors, [])
  assert.equal(seen.length, 5)
  assert.ok(seen[0].names.includes(load))
  assert.ok(seen[0].names.includes("thread_recall"))
  assert.ok(!seen[0].names.includes(calendar))
  assert.doesNotMatch(seen[1].last, /mcp__other__calendar/)
  assert.match(seen[2].last, /mcp__local__calendar/)
  assert.doesNotMatch(seen[2].last, /mcp__other__calendar/)
  assert.ok(seen[3].names.includes(calendar))
  assert.ok(seen[3].names.includes("get_element_info"))
  assert.ok(!seen.some(x => x.names.includes(sensitive)))
  assert.deepEqual(seen[4].names, ["list_tabs"])
  assert.deepEqual(executed, [calendar])
  assert.ok(seen.every(s => s.total <= 16000 && s.output > 0))
  const first = seen[0]
  await run(makeThread(), 128000)
  const wide = seen.at(-1)!
  assert.ok(wide.names.includes(calendar))
  assert.ok(!wide.names.includes(load))
  assert.ok(first.bytes * 2 < wide.bytes)
  t.diagnostic(`Opening catalog bytes: full ${wide.bytes}, small-window ${first.bytes}`)
  // Authorization failures must remain terminal. A local load changes only
  // the next model step, and revocation during a stream takes priority.
  replies = [() => [[load, { names: [calendar] }], [calendar, {}]]]
  await run(makeThread())
  assert.equal(errors.length, 1)
  assert.match(errors[0], /TOOL_NOT_OFFERED/)
  const revoke = makeThread()
  replies = [() => [[load, { names: [calendar] }]], () => {
    tm.update(revoke, { active_mcp_server_ids: [] })
    return [[calendar, {}]]
  }]
  await run(revoke)
  assert.equal(errors.length, 2)
  assert.match(errors[1], /TOOL_NOT_OFFERED/)
  assert.deepEqual(executed, [calendar])
  const before = seen.length
  await run(makeThread(), 16000, "off")
  assert.equal(seen.length, before)
  assert.match(errors.at(-1) || "", /上下文|context/)
})

test("selection limits reject oversized catalogs without mutating the declaration or masking execution blocks", async () => {
  const { LOAD_TOOLS, ToolWindow } = await import("../src/llm/tool-window")
  const { classifyError } = await import("../src/security")
  const tools = ["get_page_text", "get_cookies", "host_computer"].map((name, i) => ({
    type: "function" as const, function: { name, description: i === 2 ? "x".repeat(80_000) : "read",
      parameters: { type: "object" as const, properties: {}, required: [] } },
  }))
  const window = ToolWindow.forRequest(tools, 16000, 3000)!
  const names = () => window.visible(tools).map(t => t.function.name)
  assert.deepEqual(names(), ["get_page_text", LOAD_TOOLS])
  assert.equal(window.load(tools, { names: ["get_cookies"] }).success, true)
  assert.deepEqual(names(), ["get_page_text", "get_cookies", LOAD_TOOLS])
  for (const names of [[], ["host_computer"], ["unknown"], ["get_cookies", 12], Array(5).fill("get_page_text")]) {
    assert.equal(window.load(tools, { names }).success, false)
  }
  assert.deepEqual(names(), ["get_page_text", "get_cookies", LOAD_TOOLS])
  assert.deepEqual(window.visible(tools.slice(0, 1)).map(t => t.function.name), ["get_page_text", LOAD_TOOLS])
  assert.equal(ToolWindow.forRequest(tools, 128000, 3000), undefined)
  assert.equal(classifyError("", { toolName: LOAD_TOOLS, error_code: "TOOL_SELECTION_INVALID" }), "recoverable")
  for (const code of ["TOOL_NOT_OFFERED", "GRANT_DENIED", "PLAN_READONLY_BLOCKED"]) {
    assert.equal(classifyError("", { toolName: LOAD_TOOLS, error_code: code }), "non_recoverable")
  }
  assert.equal(classifyError("", { toolName: "host_computer", error_code: "TOOL_SELECTION_INVALID" }), "non_recoverable")
})
