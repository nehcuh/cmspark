import test from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

test("a restarted chat rebuilds memory only from retained, readable source messages", async t => {
  const dir = mkdtempSync(join(tmpdir(), "cmspark-summary-source-"))
  const previous = process.env.CMSPARK_DATA_DIR
  process.env.CMSPARK_DATA_DIR = dir
  t.after(() => {
    if (previous === undefined) delete process.env.CMSPARK_DATA_DIR
    else process.env.CMSPARK_DATA_DIR = previous
    rmSync(dir, { recursive: true, force: true })
  })
  const { initDataDir } = await import("../src/config")
  await initDataDir()
  const { ThreadManager } = await import("../src/threads/thread-manager")
  const { SkillEngine } = await import("../src/skills/skill-engine")
  const { chatCreate } = await import("../src/llm/adapter")
  const { OpenAIProvider } = await import("../src/llm/providers/openai")
  const { sanitizeRuntimeContextBudget } = await import("../src/threads/runtime-context-budget")
  const sourceText = "独立装订原件乙", derived = "工作记忆的校样编号瓦蓝"
  const se = new SkillEngine()
  let prior: boolean[] = [], frames: string[] = [], duringExtract: (() => void) | undefined
  let useProse = false
  t.mock.method(require("../src/llm/llm-extract"), "llmExtract", async (args: {userContent: string}) => {
    const text = args.userContent
    prior.push(text.split("NEW_DROPPED_TRANSCRIPT:")[0].includes(derived))
    duringExtract?.()
    if (useProse) return text.includes("PRIOR_HANDOFF_JSON") ? "{}" : derived + " api_key=fixture_key_988_abcdef"
    return JSON.stringify({goals: [text.includes(sourceText) ? derived : "新校样"], decisions: [], constraints: [], artifacts: [], open_todos: []})
  })
  t.mock.method(OpenAIProvider.prototype, "streamChat", async function* (args: {messages: unknown[]}) {
    frames.push(JSON.stringify(args.messages))
    yield {type: "token", text: "收到。"}
    yield {type: "done", finish_reason: "stop"}
  })
  const tm = new ThreadManager()
  const ask = (manager: typeof tm, id: string) => chatCreate({
    threadId: id, message: "继续核对", skillIds: [], threadManager: manager, skillEngine: se,
    config: {protocol: "openai", api_key: "fixture", base_url: "http://127.0.0.1:9/v1", model_name: "fixture",
      context_window: 16384, max_tokens: 3000, context_compaction: "auto", temperature: 0},
    historyStore: {record() {}} as any, sendToExtension() {}, executeTool: async () => { throw Error("unexpected tool") },
  })
  function fill(id: string) {
    for (let i = 0; i < 12; i++) tm.addMessage(id, {thread_id: id, role: i % 2 ? "assistant" : "user", content: "常规纸样装订记录。".repeat(550)})
  }
  for (const variant of ["keep", "edit", "delete", "external-edit", "legacy", "trash", "unreadable", "evict", "fork"]) {
    const {id} = tm.create("校样")
    tm.update(id, {tool_whitelist: ["thread_recall"]})
    const source = tm.addMessage(id, {thread_id: id, role: "user", content: sourceText})
    fill(id)
    prior = []; frames = []
    await ask(tm, id)
    const meta = tm.get(id)!.runtime_context_budget!
    assert.ok(meta.source && meta.handoff?.goals.includes(derived), variant)
    assert.ok(frames.some(row => row.includes(derived)), variant)
    let target = id
    const path = join(dir, "threads", id + ".json")
    if (variant === "edit") tm.updateMessage(id, source.id, {content: "独立装订原件甲"})
    if (variant === "delete") { assert.ok(tm.deleteMessagesFrom(id, source.id)); fill(id) }
    if (variant === "external-edit") {
      const rows = readFileSync(path, "utf8")
      writeFileSync(path, rows.replace(sourceText, "独立装订原件甲"))
    }
    if (variant === "legacy") {
      const legacy = {...meta}
      delete legacy.source
      tm.update(id, {runtime_context_budget: legacy})
    }
    if (variant === "trash" || variant === "unreadable") {
      const bytes = readFileSync(path)
      if (variant === "trash") tm.trash(id)
      else writeFileSync(path, "{")
      prior = []; frames = []
      await ask(tm, id).catch(() => {})
      assert.equal(prior.length + frames.length, 0, variant)
      if (variant === "trash") tm.restore(id)
      else writeFileSync(path, bytes)
    }
    if (variant === "evict") {
      const data = JSON.parse(readFileSync(path, "utf8"))
      while (data.messages.length < 1000) data.messages.push({...source, id: "pad" + data.messages.length, content: "纸样"})
      writeFileSync(path, JSON.stringify(data))
      tm.addMessage(id, {thread_id: id, role: "user", content: "追加后清理"})
      assert.equal(tm.getMessages(id).some(row => row.id === source.id), false)
    }
    if (variant === "fork") target = tm.fork(id, tm.getMessages(id).at(-1)!.id).thread.id
    prior = []; frames = []
    await ask(new ThreadManager(), target)
    assert.ok(prior.length && frames.length, variant)
    assert.equal(prior.some(Boolean), false, variant)
    assert.equal(frames.some(row => row.includes(derived)), ["keep", "trash", "unreadable", "legacy", "fork"].includes(variant), variant)
  }

  for (const prose of [false, true]) {
    const {id} = tm.create("抽取期间编辑")
    tm.update(id, {tool_whitelist: ["thread_recall"]})
    const source = tm.addMessage(id, {thread_id: id, role: "user", content: sourceText})
    fill(id); frames = []; useProse = prose
    duringExtract = () => {
      // For M2, let the first H1 attempt fail before editing during the prose response.
      if (prose) { duringExtract = () => { tm.updateMessage(id, source.id, {content: "已更正"}) }; return }
      tm.updateMessage(id, source.id, {content: "已更正"})
    }
    await ask(tm, id)
    assert.ok(frames.length)
    assert.equal(frames.some(frame => frame.includes(derived)), false)
    assert.equal(tm.get(id)?.runtime_context_budget?.mode, "m1")
    duringExtract = undefined
  }
  assert.ok(!sanitizeRuntimeContextBudget({mode: "m2", rolling_summary: "api_key=fixture_key_988_abcdef"})?.rolling_summary?.includes("fixture_key_988"))
})

test("unchanged compacted prefixes avoid a model call, extension is incremental, and edits or recipients invalidate reuse", async t => {
  const dir = mkdtempSync(join(tmpdir(), "cmspark-summary-reuse-"))
  const previous = process.env.CMSPARK_DATA_DIR
  process.env.CMSPARK_DATA_DIR = dir
  t.after(() => {
    if (previous === undefined) delete process.env.CMSPARK_DATA_DIR
    else process.env.CMSPARK_DATA_DIR = previous
    rmSync(dir, { recursive: true, force: true })
  })
  const { initDataDir } = await import("../src/config")
  await initDataDir()
  const { ThreadManager } = await import("../src/threads/thread-manager")
  const { SkillEngine } = await import("../src/skills/skill-engine")
  const { chatCreate } = await import("../src/llm/adapter")
  const { OpenAIProvider } = await import("../src/llm/providers/openai")
  const tm = new ThreadManager(), engine = new SkillEngine()
  const { id } = tm.create("working memory reuse")
  tm.update(id, { tool_whitelist: ["thread_recall"] })
  const source = tm.addMessage(id, { thread_id: id, role: "user", content: "SOURCE_MARKER original requirement" })
  const grow = (marker: string) => {
    tm.addMessage(id, { thread_id: id, role: "assistant", content: marker + "压缩数据".repeat(2800) })
  }
  grow("FIRST CHUNK")
  const extracts: string[] = [], frames: string[] = [], events: any[] = []
  t.mock.method(require("../src/llm/llm-extract"), "llmExtract", async (args: { userContent: string }) => {
    extracts.push(args.userContent)
    return JSON.stringify({ goals: ["Remember-" + extracts.length] })
  })
  t.mock.method(OpenAIProvider.prototype, "streamChat", async function* (args: { messages: unknown[] }) {
    frames.push(JSON.stringify(args.messages))
    yield { type: "token", text: "done" }
    yield { type: "done", finish_reason: "stop" }
  })
  const ask = (api_key = "fixture-a", threadManager = tm, base_url = "http://127.0.0.1:9/v1") => chatCreate({
    threadId: id, message: "continue", skillIds: [], threadManager, skillEngine: engine,
    config: { protocol: "openai", api_key, base_url, model_name: "fixture",
      context_window: 16384, max_tokens: 3000, context_compaction: "auto", temperature: 0 },
    historyStore: { record() {} } as any, sendToExtension(msg) { if (msg.type === "thread.context_compacted") events.push(msg) },
    executeTool: async () => { throw Error("unexpected tool") },
  })
  await ask()
  assert.equal(extracts.length, 1)
  assert.ok(extracts[0].includes("SOURCE_MARKER"))
  await ask()
  assert.equal(extracts.length, 1, "exact prefix reuse must not contact the extractor")
  assert.match(frames[1], /Remember-1/)
  assert.equal(events.at(-1)?.summary_reuse, "exact")
  grow("SECOND CHUNK")
  await ask()
  assert.equal(extracts.length, 2)
  assert.match(extracts[1], /Remember-1/)
  assert.match(extracts[1], /SECOND CHUNK/)
  assert.doesNotMatch(extracts[1], /SOURCE_MARKER|FIRST CHUNK/)
  assert.equal(events.at(-1)?.summary_reuse, "incremental")
  await ask("fixture-b")
  assert.equal(extracts.length, 3)
  assert.match(extracts[2], /SOURCE_MARKER/)
  assert.doesNotMatch(extracts[2], /Remember-2/)
  tm.update(id, { tool_whitelist: ["thread_recall", "list_tabs"] })
  await ask("fixture-b")
  assert.equal(extracts.length, 4)
  assert.doesNotMatch(extracts[3], /Remember-3/)
  tm.updateMessage(id, source.id, { content: "CORRECTED" })
  await ask("fixture-b")
  assert.equal(extracts.length, 5)
  assert.match(extracts[4], /CORRECTED/)
  assert.doesNotMatch(extracts[4], /Remember-4|SOURCE_MARKER/)
  assert.doesNotMatch(JSON.stringify(tm.get(id)), /fixture-b|summary_scope|lastSummary/)
  const mirror = tm.getLiveMirror(id)
  tm.clearLiveMirror(id)
  assert.equal((mirror as any)?.lastSummary, undefined)
  await ask("fixture-c", tm, "http://127.0.0.1:9/other")
  assert.match(extracts[5], /CORRECTED/)
  assert.doesNotMatch(extracts[5], /Remember-/)
  await ask("fixture-d", new ThreadManager(), "http://127.0.0.1:9/next")
  assert.match(extracts[6], /CORRECTED/)
  assert.doesNotMatch(extracts[6], /Remember-/)
})
