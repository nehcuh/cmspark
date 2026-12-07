import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import vm from "node:vm"
import ts from "typescript"
import { TaskBrowserTabs, readBrowserSources } from "../src/business-evidence/task-pages"
import { captureLocalPageResult } from "../src/business-evidence/executor"
import type { CanonicalStreamEvent } from "../src/llm/provider"

const wire = () => JSON.parse(fs.readFileSync(path.join(__dirname, "../../tests/fixtures/task-tabs-848.json"), "utf8"))
const executionId = () => wire().context.execution_id as string
const successorId = "22222222-2222-4222-8222-222222222222"
const chatRoot = fs.mkdtempSync(path.join(os.tmpdir(), "cmspark-tab-cleanup-939-chat-"))
process.env.CMSPARK_DATA_DIR = chatRoot
process.env.HOME = chatRoot

test.after(() => fs.rmSync(chatRoot, { recursive: true, force: true }))

type TaskGuard = {
  created(tabId: number, owner: { thread_id: string; execution_id: string }): string
  adopt(tabId: number): void
  close(tabId: number, value: unknown, owner: { thread_id: string; execution_id: string } | undefined): Promise<{ success: boolean; data?: { reason?: string } }>
}

function realGuard(): {
  TaskTabs: new (deps: any) => TaskGuard
  browserSiteTarget: (tabId: number, url: string | undefined) => Promise<{ navigation_key: string } | undefined>
} {
  const dir = path.join(__dirname, "../../../chrome-extension/src/background")
  const voiceDir = path.join(__dirname, "../../../chrome-extension/src/sidepanel/voice")
  const options = { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }
  const targetCode = ts.transpileModule(fs.readFileSync(path.join(dir, "browser-site-target.ts"), "utf8"), { ...options, fileName: "browser-site-target.ts" }).outputText
  const guardCode = ts.transpileModule(fs.readFileSync(path.join(voiceDir, "desktop-capture-guard.ts"), "utf8"), { ...options, fileName: "desktop-capture-guard.ts" }).outputText
  const tabsCode = ts.transpileModule(fs.readFileSync(path.join(dir, "task-tabs.ts"), "utf8"), { ...options, fileName: "task-tabs.ts" }).outputText
  const targetExports: Record<string, any> = {}
  const guardExports: Record<string, any> = {}
  const intrinsics = { crypto: globalThis.crypto, URL, TextEncoder, Uint8Array, console }
  vm.runInNewContext(targetCode, { exports: targetExports, ...intrinsics })
  vm.runInNewContext(guardCode, { exports: guardExports, ...intrinsics })
  const tabsExports: Record<string, any> = {}
  vm.runInNewContext(tabsCode, {
    exports: tabsExports,
    require: (id: string) => {
      if (id === "./browser-site-target") return targetExports
      if (id === "../sidepanel/voice/desktop-capture-guard") return guardExports
      throw new Error("unexpected import " + id)
    },
    ...intrinsics,
  })
  return { TaskTabs: tabsExports.TaskTabs, browserSiteTarget: targetExports.browserSiteTarget }
}

function targetFor(navigationKey: string, tabId = 7) {
  return { kind: "browser", tab_id: tabId, url: "https://example.test/source", origin: "https://example.test",
    hostname: "example.test", path: "/source", navigation_key: navigationKey }
}

async function captured(opts: {
  tabId?: number
  ownerExecution?: string
  closeExecution?: string
  current?: () => boolean
  sameExecution?: () => boolean
  mutate?: (guard: TaskGuard, tab: { active: boolean; pinned: boolean; audible: boolean }) => void
  restart?: boolean
  edited?: boolean
  busy?: boolean
}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cmspark-tab-cleanup-939-"))
  const scope = { kind: "chat" as const, threadId: "task-one" }
  const tabId = opts.tabId ?? 7
  const owner = { thread_id: scope.threadId, execution_id: opts.ownerExecution ?? executionId() }
  const closeOwner = { ...owner, execution_id: opts.closeExecution ?? owner.execution_id }
  const loaded = realGuard()
  const tab = { id: tabId, url: "https://example.test/source", active: false, pinned: false, audible: false }
  let removed = 0
  const guard = new loaded.TaskTabs({
    tab: async () => ({ ...tab }),
    remove: async () => { removed++ },
    edited: async () => opts.edited === true,
    busy: () => opts.busy === true,
  })
  const token = guard.created(tabId, owner)
  const navigation = await loaded.browserSiteTarget(tabId, tab.url)
  assert.ok(navigation)
  opts.mutate?.(guard, tab)
  const read = structuredClone(wire().read)
  read.data.provenance.target = targetFor(navigation.navigation_key, tabId)
  const create = { success: true, data: { id: tabId, title: "Synthetic source",
    task_tab: { token, target: targetFor(navigation.navigation_key, tabId) } } }
  let closeSignal: AbortSignal | undefined
  let closePayload: any
  const closingGuard = opts.restart ? new loaded.TaskTabs({
    tab: async () => ({ ...tab }), remove: async () => { removed++ }, edited: async () => false, busy: () => false,
  }) : guard
  const lifecycle = new TaskBrowserTabs({
    dataDir: root, threadId: scope.threadId, executionId: owner.execution_id,
    current: opts.current ?? (() => true), sameExecution: opts.sameExecution,
    execute: async (id, name, params, signal) => {
      if (name === "create_tab") {
        if (params.keep_open === true) return { success: true, data: { id: tabId, title: "Kept" } }
        return structuredClone(create)
      }
      if (name === "get_page_text") return captureLocalPageResult(root, scope, id, name, structuredClone(read))
      if (name === "close_tab") {
        closeSignal = signal
        closePayload = params.__task_tab_cleanup
        return closingGuard.close(params.tabId, params.__task_tab_cleanup, closeOwner)
      }
      return { success: true }
    },
  })
  return { root, scope, lifecycle, removed: () => removed, closeSignal: () => closeSignal, closePayload: () => closePayload,
    cleanup: () => fs.rmSync(root, { recursive: true, force: true }) }
}

test("failure, cancel and round_limit each close one captured owned background tab", async () => {
  for (const mode of ["failure", "cancel", "round_limit"] as const) {
    let live = true
    const aborted = AbortSignal.abort()
    const run = await captured({ current: () => live, sameExecution: () => true })
    try {
      const created = await run.lifecycle.execute("create", "create_tab", { url: "https://example.test/source", active: false })
      assert.equal(created.data.task_tab, undefined)
      await run.lifecycle.execute("read", "get_page_text", { tabId: 7 })
      if (mode === "cancel") {
        live = false
        const explicit = await run.lifecycle.execute("explicit", "close_tab", { tabId: 7 }, aborted)
        assert.equal(explicit.success, false)
        assert.equal(explicit.data.reason, "RUN_NO_LONGER_CURRENT")
        assert.equal(run.removed(), 0, "an aborted explicit call is not the automatic attempt")
      }
      assert.deepEqual(await run.lifecycle.finish(false), { closed: 1, retained: 0 }, mode)
      assert.equal(run.removed(), 1, mode)
      assert.equal(run.closeSignal(), undefined, mode)
      assert.equal(run.closePayload().automatic, true, mode)
      const source = readBrowserSources(run.root, run.scope).data.sources[0]
      assert.equal(source.state, "closed", mode)
      assert.equal(source.execution_id, executionId(), mode)
      assert.equal(source.evidence.length, 1, mode)
      assert.equal(readBrowserSources(run.root, run.scope, source.observation_ids[0]).data.observation.content, wire().read.data.text)
    } finally { run.cleanup() }
  }
})

test("foreground, adopted, pinned, audible, edited, keep_open, in-flight and other workers stay open", async () => {
  const bridge = fs.readFileSync(path.join(__dirname, "../../../chrome-extension/src/background/browser-bridge.ts"), "utf8")
  assert.match(bridge, /busy:\s*id\s*=>\s*this\.downloadBusyTabs\.has\(id\)/)
  const cases = [
    { kind: "foreground", mutate: (_guard: any, tab: any) => { tab.active = true }, reason: "FOREGROUND_TAB" },
    { kind: "pinned", mutate: (_guard: any, tab: any) => { tab.pinned = true }, reason: "PINNED_OR_AUDIBLE" },
    { kind: "audible", mutate: (_guard: any, tab: any) => { tab.audible = true }, reason: "PINNED_OR_AUDIBLE" },
    { kind: "adopted", mutate: (guard: any) => guard.adopt(7), reason: "USER_OR_OTHER_TASK_ADOPTED" },
    { kind: "edited", edited: true, reason: "EDITED_FORM" },
    { kind: "in-flight-download", busy: true, reason: "OPERATION_IN_FLIGHT" },
    { kind: "restart", restart: true, reason: "NOT_OWNED" },
    { kind: "other-worker", closeExecution: successorId, reason: "NOT_OWNED" },
  ] as const
  for (const item of cases) {
    const run = await captured(item)
    try {
      await run.lifecycle.execute("create", "create_tab", { url: "https://example.test/source", active: false })
      await run.lifecycle.execute("read", "get_page_text", { tabId: 7 })
      assert.deepEqual(await run.lifecycle.finish(false), { closed: 0, retained: 1 }, item.kind)
      assert.equal(run.removed(), 0, item.kind)
      const source = readBrowserSources(run.root, run.scope).data.sources[0]
      assert.equal(source.state, "retained", item.kind)
      assert.equal(source.reason, item.reason, item.kind)
      assert.equal(source.closed_at, undefined, item.kind)
    } finally { run.cleanup() }
  }

  const kept = await captured({})
  try {
    await kept.lifecycle.execute("kept", "create_tab", { url: "https://example.test/source", active: false, keep_open: true })
    await kept.lifecycle.execute("user", "get_page_text", { tabId: 99 })
    await kept.lifecycle.execute("unread", "create_tab", { url: "https://example.test/unread", active: false })
    assert.deepEqual(await kept.lifecycle.finish(false), { closed: 0, retained: 1 })
    assert.equal(kept.removed(), 0)
    const sources = readBrowserSources(kept.root, kept.scope).data.sources
    assert.equal(sources.length, 1)
    assert.equal(sources[0].state, "retained")
    assert.equal(sources[0].reason, "NO_SAVED_CURRENT_EVIDENCE")
  } finally { kept.cleanup() }
})

test("a late close from the old execution does not remove the successor's tab", async () => {
  const predecessor = await captured({ sameExecution: () => false, current: () => true })
  const successor = await captured({ tabId: 8, ownerExecution: successorId })
  try {
    await predecessor.lifecycle.execute("create", "create_tab", { url: "https://example.test/source", active: false })
    await predecessor.lifecycle.execute("read", "get_page_text", { tabId: 7 })
    assert.deepEqual(await predecessor.lifecycle.finish(false), { closed: 0, retained: 0 })
    assert.equal(predecessor.removed(), 0)
    assert.equal(readBrowserSources(predecessor.root, predecessor.scope).data.sources[0].state, "open")

    await successor.lifecycle.execute("create", "create_tab", { url: "https://example.test/source", active: false })
    await successor.lifecycle.execute("read", "get_page_text", { tabId: 8 })
    assert.deepEqual(await successor.lifecycle.finish(false), { closed: 1, retained: 0 })
    assert.equal(successor.removed(), 1)
    assert.equal(predecessor.removed(), 0, "the predecessor's finish still has not closed anything")
    assert.equal(readBrowserSources(successor.root, successor.scope).data.sources[0].tab_id, 8)
    assert.equal(readBrowserSources(successor.root, successor.scope).data.sources[0].state, "closed")
  } finally { predecessor.cleanup(); successor.cleanup() }

  let owned = true
  const flipping = await captured({
    sameExecution: () => {
      const sources = readBrowserSources(flipping.root, flipping.scope)
      return owned && !sources.data?.sources?.some((source: { state: string }) => source.state === "closing")
    },
  })
  try {
    await flipping.lifecycle.execute("create", "create_tab", { url: "https://example.test/source", active: false })
    await flipping.lifecycle.execute("read", "get_page_text", { tabId: 7 })
    owned = false
    assert.deepEqual(await flipping.lifecycle.finish(false), { closed: 0, retained: 0 })
    assert.equal(flipping.removed(), 0)
    assert.equal(readBrowserSources(flipping.root, flipping.scope).data.sources[0].state, "open")
  } finally { flipping.cleanup() }

  const raced = await captured({
    sameExecution: () => {
      const sources = readBrowserSources(raced.root, raced.scope)
      return !sources.data?.sources?.some((source: { state: string }) => source.state === "closing")
    },
  })
  try {
    await raced.lifecycle.execute("create", "create_tab", { url: "https://example.test/source", active: false })
    await raced.lifecycle.execute("read", "get_page_text", { tabId: 7 })
    assert.deepEqual(await raced.lifecycle.finish(false), { closed: 0, retained: 1 })
    assert.equal(raced.removed(), 0)
    const source = readBrowserSources(raced.root, raced.scope).data.sources[0]
    assert.equal(source.state, "retained")
    assert.equal(source.reason, "RUN_NO_LONGER_CURRENT")
  } finally { raced.cleanup() }
})

type ChatMode = "failure" | "cancel" | "round_limit" | "successor" | "timeout"

async function runChat(mode: ChatMode) {
  const { initDataDir } = await import("../src/config")
  await initDataDir()
  const { chatCreate, claimRunTerminalEpoch } = await import("../src/llm/adapter")
  const { ThreadManager } = await import("../src/threads/thread-manager")
  const { SkillEngine } = await import("../src/skills/skill-engine")
  const { OpenAIProvider } = await import("../src/llm/providers/openai")
  const { captureLocalPageResult: capture } = await import("../src/business-evidence/executor")
  const { readBrowserSources: read } = await import("../src/business-evidence/task-pages")
  const originalStream = OpenAIProvider.prototype.streamChat
  const originalComplete = OpenAIProvider.prototype.complete
  const tm = new ThreadManager()
  const thread = tm.create("cleanup-" + mode)
  tm.update(thread.id, { agent_role: "worker", parent_thread_id: "synthetic-parent" })
  const controller = new AbortController()
  const fixture = wire()
  let round = 0, closed = 0, closeSignal: AbortSignal | undefined
  OpenAIProvider.prototype.complete = async () => ({ content: "source" })
  OpenAIProvider.prototype.streamChat = async function* (): AsyncIterable<CanonicalStreamEvent> {
    round++
    if (round === 1) {
      yield { type: "tool_call_delta", index: 0, id: "call-1", name: "create_tab",
        arguments: JSON.stringify({ url: "https://example.test/source", active: false }) }
      yield { type: "done", finish_reason: "tool_calls" }
      return
    }
    if (round === 2) {
      yield { type: "tool_call_delta", index: 0, id: "call-2", name: "get_page_text", arguments: JSON.stringify({ tabId: 7 }) }
      yield { type: "done", finish_reason: "tool_calls" }
      return
    }
    if (mode === "cancel") {
      controller.abort()
      const error = new Error("aborted")
      error.name = "AbortError"
      throw error
    }
    if (mode === "successor") {
      claimRunTerminalEpoch(thread.id)
      tm.update(thread.id, { last_run_execution_id: successorId })
      yield { type: "token", text: "successor owns the thread" }
      yield { type: "done", finish_reason: "stop" }
      return
    }
    if (mode === "failure") {
      yield { type: "tool_call_delta", index: 0, id: "call-3", name: "list_tabs", arguments: "{}" }
      yield { type: "done", finish_reason: "tool_calls" }
      return
    }
    if (mode === "timeout") {
      // #939: every attempt after the capture times out, so the whole streak is
      // a deadline ending and the run must settle as `timeout`.
      throw Object.assign(new Error("Request timed out."), { name: "APIConnectionTimeoutError" })
    }
    yield { type: "tool_call_delta", index: 0, id: "call-" + round, name: "list_tabs", arguments: "{}" }
    yield { type: "done", finish_reason: "tool_calls" }
  }
  const scope = { kind: "chat" as const, threadId: thread.id }
  try {
    const running = chatCreate({
      threadId: thread.id, message: "读取这个来源", skillIds: [], signal: controller.signal,
      config: { base_url: "http://localhost:9999", api_key: "fixture", model_name: "fixture", temperature: 0, context_window: 32000, context_compaction: "off" },
      threadManager: tm, skillEngine: new SkillEngine(), historyStore: { record: async () => 0 } as any,
      sendToExtension: () => {}, executeTool: async (id, name, args, signal) => {
        if (name === "create_tab") return structuredClone(fixture.create)
        if (name === "get_page_text") return capture(chatRoot, scope, id, name, structuredClone(fixture.read))
        if (name === "list_tabs") {
          if (mode === "failure") throw new Error("injected failure after capture")
          return { success: true, data: { tabs: [] } }
        }
        if (name === "close_tab") {
          closeSignal = signal
          assert.equal(args.__task_tab_cleanup.automatic, true)
          assert.equal(read(chatRoot, scope).data.sources[0].state, "closing")
          closed++
          return structuredClone(fixture.close)
        }
        throw new Error("unexpected executor " + name)
      },
    })
    if (mode === "cancel") await assert.rejects(running, (error: any) => error?.name === "AbortError")
    else await running
    return { closed, closeSignal, terminal: tm.get(thread.id)?.last_run_terminal, sources: read(chatRoot, scope).data.sources }
  } finally {
    OpenAIProvider.prototype.streamChat = originalStream
    OpenAIProvider.prototype.complete = originalComplete
  }
}

test("adapter finalization closes a captured background tab after failure, cancel and round_limit", async () => {
  for (const mode of ["failure", "cancel", "round_limit"] as const) {
    const result = await runChat(mode)
    assert.equal(result.closed, 1, mode)
    assert.equal(result.closeSignal, undefined, mode)
    assert.equal(result.sources[0].state, "closed", mode)
    assert.equal(result.sources[0].evidence.length, 1, mode)
    assert.equal(result.terminal, mode === "failure" ? "error" : mode === "cancel" ? "aborted" : "round_limit", mode)
  }
})

test("#939 adapter finalization closes the captured background tab exactly once after a timeout terminal", async () => {
  const result = await runChat("timeout")
  assert.equal(result.terminal, "timeout")
  assert.equal(result.closed, 1, "超时终态同样只尝试一次任务自有页清理")
  assert.equal(result.closeSignal, undefined, "自动清理不携带调用方的取消信号")
  assert.equal(result.sources[0].state, "closed", "真实 ACK 后才写 closed")
  assert.equal(result.sources[0].evidence.length, 1)
  assert.equal(result.sources[0].tab_id, 7)
})

test("adapter finalization does not let a superseded execution close the successor's tab", async () => {
  const result = await runChat("successor")
  assert.equal(result.closed, 0)
  assert.equal(result.sources[0].state, "open")
  assert.equal(result.sources[0].tab_id, 7)
})
