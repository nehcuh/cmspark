// #939 — 独立的超时终态。
//
// 缺口：run 只能落 completed(null) / aborted / security_halt / circuit_breaker /
// round_limit / error。超时（deadline 到期、连续超时）此前与普通错误混在一起，
// 用户与父任务无法区分「出错」与「超时」，也无法据此判断是否值得重试。
//
// 本文件钉住四件事：
//   ① 超时结束落 `timeout`，且走与其它终态相同的收尾（任务 tab 清理一次、落盘）
//   ② 取消（AbortError / signal.aborted）仍是 `aborted`，绝不被改写成 timeout
//   ③ 非超时的连续失败仍是 `circuit_breaker`；安全拒绝/权限拒绝不会被标成 timeout
//   ④ timeout 不触发任何自动重试（loop kernel 不自动续跑）
import test, { after, before, beforeEach } from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const root = mkdtempSync(join(tmpdir(), "cmspark-timeout-terminal-939-"))
const previousDataDir = process.env.CMSPARK_DATA_DIR
process.env.CMSPARK_DATA_DIR = root

// 动态 import 是必须的：CMSPARK_DATA_DIR 必须在 ../src/config 首次求值之前设好，
// 静态 import 会把 config 的初始化提前到本文件的 env 赋值之前。
let ThreadManager: typeof import("../src/threads/thread-manager").ThreadManager
let SkillEngine: typeof import("../src/skills/skill-engine").SkillEngine
let chatCreate: typeof import("../src/llm/adapter").chatCreate
let Provider: typeof import("../src/llm/providers/openai").OpenAIProvider
let TaskBrowserTabs: typeof import("../src/business-evidence/task-pages").TaskBrowserTabs
let transport: typeof import("../src/llm/transport-error")
let kernel: typeof import("../src/loop/loop-kernel")
let originalStream: InstanceType<typeof Provider>["streamChat"]
let originalFinish: InstanceType<typeof TaskBrowserTabs>["finish"]

before(async () => {
  await (await import("../src/config")).initDataDir()
  ThreadManager = (await import("../src/threads/thread-manager")).ThreadManager
  SkillEngine = (await import("../src/skills/skill-engine")).SkillEngine
  chatCreate = (await import("../src/llm/adapter")).chatCreate
  Provider = (await import("../src/llm/providers/openai")).OpenAIProvider
  TaskBrowserTabs = (await import("../src/business-evidence/task-pages")).TaskBrowserTabs
  transport = await import("../src/llm/transport-error")
  kernel = await import("../src/loop/loop-kernel")
  originalStream = Provider.prototype.streamChat
  originalFinish = TaskBrowserTabs.prototype.finish
})

after(() => {
  if (originalStream) Provider.prototype.streamChat = originalStream
  if (originalFinish) TaskBrowserTabs.prototype.finish = originalFinish
  if (previousDataDir === undefined) delete process.env.CMSPARK_DATA_DIR
  else process.env.CMSPARK_DATA_DIR = previousDataDir
  rmSync(root, { recursive: true, force: true })
})

beforeEach(() => {
  if (originalStream) Provider.prototype.streamChat = originalStream
  if (originalFinish) TaskBrowserTabs.prototype.finish = originalFinish
})

let seq = 0
function params(tm: InstanceType<typeof ThreadManager>, threadId: string, extra: Record<string, unknown> = {}) {
  const base = {
    threadId,
    message: "run",
    skillIds: [],
    config: {
      base_url: "http://localhost:9999",
      api_key: "fixture",
      model_name: "fixture-model",
      temperature: 0,
      context_window: 8000,
      context_compaction: "off" as const,
    },
    threadManager: tm,
    skillEngine: new SkillEngine(),
    historyStore: { record: () => 0 },
    sendToExtension: () => {},
    executeTool: async () => ({ success: true }),
    ...extra,
  }
  // historyStore 只提供 record：本用例不落操作历史，其余字段由 chatCreate 自己使用。
  return base as unknown as Parameters<typeof chatCreate>[0]
}

function fixture() {
  const tm = new ThreadManager()
  const thread = tm.create(`timeout-939-${++seq}`)
  return { tm, thread }
}

function throwOnStream(error: unknown) {
  Provider.prototype.streamChat = async function* () { throw error }
}

test("连续超时结束落 timeout 终态，并按其它终态同样清理一次任务 tab", async () => {
  const { tm, thread } = fixture()
  let finishes = 0
  TaskBrowserTabs.prototype.finish = async function (successful?: boolean) {
    finishes++
    return originalFinish.call(this, successful)
  }
  throwOnStream(Object.assign(new Error("Request timed out."), { name: "APIConnectionTimeoutError" }))
  const runStats = { toolCalls: 0, closingTurnToolCalls: 0, totalTokens: 0, terminal: null as string | null }
  await chatCreate(params(tm, thread.id, { runStats }))
  assert.equal(runStats.terminal, "timeout")
  const saved = tm.get(thread.id)!
  assert.equal(saved.last_run_terminal, "timeout")
  assert.ok(saved.last_run_ended_at, "超时也必须落结束时间")
  assert.equal(saved.last_run_settled_execution_id, saved.last_run_execution_id)
  assert.equal(finishes, 1, "超时终态同样只清理一次任务 tab")
})

test("非超时的连续传输失败仍是 circuit_breaker，不会被改写成 timeout", async () => {
  const { tm, thread } = fixture()
  throwOnStream(new Error("Premature close"))
  const runStats = { toolCalls: 0, closingTurnToolCalls: 0, totalTokens: 0, terminal: null as string | null }
  await chatCreate(params(tm, thread.id, { runStats }))
  assert.equal(runStats.terminal, "circuit_breaker")
  assert.equal(tm.get(thread.id)?.last_run_terminal, "circuit_breaker")
})

test("混合失败序列仍是 circuit_breaker，只有全超时序列才是 timeout", async () => {
  const { tm, thread } = fixture()
  let call = 0
  Provider.prototype.streamChat = async function* () {
    call++
    // 4 次传输失败 + 1 次超时：超时不是这一整段失败的原因。
    if (call === 5) throw Object.assign(new Error("Request timed out."), { name: "APIConnectionTimeoutError" })
    throw new Error("Premature close")
  }
  const runStats = { toolCalls: 0, closingTurnToolCalls: 0, totalTokens: 0, terminal: null as string | null }
  await chatCreate(params(tm, thread.id, { runStats }))
  assert.equal(runStats.terminal, "circuit_breaker")
  assert.equal(tm.get(thread.id)?.last_run_terminal, "circuit_breaker")
})

test("结构化 EACCES 的路径含 timeout 时，连续失败不得落 timeout", async () => {
  const { tm, thread } = fixture()
  throwOnStream(Object.assign(new Error("EACCES: permission denied, open '/tmp/timeout-lock/history.db'"), { code: "EACCES" }))
  const runStats = { toolCalls: 0, closingTurnToolCalls: 0, totalTokens: 0, terminal: null as string | null }
  await chatCreate(params(tm, thread.id, { runStats }))
  assert.notEqual(runStats.terminal, "timeout", "权限失败不能被写成超时")
  assert.equal(runStats.terminal, "circuit_breaker")
  assert.equal(tm.get(thread.id)?.last_run_terminal, "circuit_breaker")
})

test("含 timeout 字样的 AbortError 仍是取消，不得落 timeout", async () => {
  const { tm, thread } = fixture()
  throwOnStream(Object.assign(new Error("The operation was aborted: timeout"), { name: "AbortError" }))
  const runStats = { toolCalls: 0, closingTurnToolCalls: 0, totalTokens: 0, terminal: null as string | null }
  await assert.rejects(chatCreate(params(tm, thread.id, { runStats })))
  assert.equal(runStats.terminal, "aborted", "取消身份优先于文案")
  assert.equal(tm.get(thread.id)?.last_run_terminal, "aborted")
})

test("已取消的 run 仍是 aborted，超时判定不得覆盖取消语义", async () => {
  const { tm, thread } = fixture()
  const controller = new AbortController()
  controller.abort()
  const runStats = { toolCalls: 0, closingTurnToolCalls: 0, totalTokens: 0, terminal: null as string | null }
  await assert.rejects(chatCreate(params(tm, thread.id, { runStats, signal: controller.signal })))
  assert.equal(runStats.terminal, "aborted")
  assert.equal(tm.get(thread.id)?.last_run_terminal, "aborted")
})

test("abort 异常即使文案含 timeout 也保持 cancelled（用户停止优先）", async () => {
  const { tm, thread } = fixture()
  throwOnStream(Object.assign(new Error("aborted after request timeout"), { name: "AbortError" }))
  const runStats = { toolCalls: 0, closingTurnToolCalls: 0, totalTokens: 0, terminal: null as string | null }
  await assert.rejects(chatCreate(params(tm, thread.id, { runStats })))
  assert.equal(runStats.terminal, "aborted", "AbortError 永远不是 timeout")
})

test("isTimeoutFailure 只认超时证据，安全拒绝与取消都不算", () => {
  assert.equal(transport.isTimeoutFailure(Object.assign(new Error("x"), { name: "TimeoutError" })), true)
  assert.equal(transport.isTimeoutFailure(Object.assign(new Error("x"), { code: "UND_ERR_HEADERS_TIMEOUT" })), true)
  assert.equal(transport.isTimeoutFailure(new Error("子任务等待超时")), true)
  assert.equal(transport.isTimeoutFailure(Object.assign(new Error("fetch failed"), {
    cause: Object.assign(new Error("Headers Timeout Error"), { code: "UND_ERR_HEADERS_TIMEOUT" }),
  })), true)
  assert.equal(transport.isTimeoutFailure(Object.assign(new Error("The operation was aborted"), { name: "AbortError" })), false)
  assert.equal(transport.isTimeoutFailure(new Error("用户拒绝：需要确认")), false)
  assert.equal(transport.isTimeoutFailure(Object.assign(new Error("denied"), { code: "CONFIRMATION_DENIED" })), false)
  assert.equal(transport.isTimeoutFailure(undefined), false)
  const cyclic: Record<string, unknown> = { name: "Error" }
  cyclic.cause = cyclic
  assert.equal(transport.isTimeoutFailure(cyclic), false, "cause 环不得死循环")
})

test("timeout 不触发自动续跑（loop kernel 停在 paused 事件）", () => {
  const events: Array<Record<string, unknown>> = []
  const { tm, thread } = fixture()
  tm.update(thread.id, {
    loop_state: {
      status: "active", armed_by: "explicit_command", armed_at: new Date().toISOString(),
      started_at_ms: Date.now(), wall_clock_ms: 30 * 60_000, runs_used: 1, tokens_used: 0, run_tokens: [],
    },
  })
  kernel.onLoopRunFinished({
    threadManager: tm,
    threadId: thread.id,
    stats: { toolCalls: 3, closingTurnToolCalls: 0, totalTokens: 0, terminal: "timeout" },
    audit: (event: Record<string, unknown>) => { events.push(event) },
  } as Parameters<typeof kernel.onLoopRunFinished>[0])
  assert.equal(events.length, 1)
  assert.equal(events[0].type, "task_loop.paused")
  assert.equal(events[0].reason, "timeout")
  assert.equal(tm.get(thread.id)?.loop_state?.status, "active", "循环仍处于 armed 状态，等待用户显式续跑")
})

test("code-only 取消（ABORT_ERR / ERR_CANCELED）落 aborted，不得重试成 circuit_breaker", async () => {
  for (const code of ["ABORT_ERR", "ERR_CANCELED"]) {
    const { tm, thread } = fixture()
    throwOnStream(Object.assign(new Error("The operation was aborted"), { code }))
    const runStats = { toolCalls: 0, closingTurnToolCalls: 0, totalTokens: 0, terminal: null as string | null }
    await assert.rejects(chatCreate(params(tm, thread.id, { runStats })))
    assert.equal(runStats.terminal, "aborted", `${code} 必须按取消收口`)
    assert.equal(tm.get(thread.id)?.last_run_terminal, "aborted")
  }
})

test("文件操作文案含 timeout 的连续失败仍是 circuit_breaker，不得落 timeout", async () => {
  for (const message of [
    "failed to read timeout.lock",
    "failed to read /tmp/超时备份/config",
  ]) {
    const { tm, thread } = fixture()
    throwOnStream(new Error(message))
    const runStats = { toolCalls: 0, closingTurnToolCalls: 0, totalTokens: 0, terminal: null as string | null }
    await chatCreate(params(tm, thread.id, { runStats }))
    assert.equal(runStats.terminal, "circuit_breaker", `${message} 不是期限`)
    assert.equal(tm.get(thread.id)?.last_run_terminal, "circuit_breaker")
  }
})
