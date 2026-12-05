import test from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

test("a restarted chat only reuses memory backed by retained, readable source messages", async t => {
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
    assert.equal(prior.some(Boolean), ["keep", "trash", "unreadable"].includes(variant), variant)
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
