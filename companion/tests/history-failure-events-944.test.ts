// #944 — 连续工具失败事件：生产写入关联、旧数据兼容与单事件脱敏导出。
//
// 缺口：operations 表只有 thread_id/tool_name/params/result_summary/error/
// success/duration_ms/created_at，没有 tool_call_id 与 execution_id，
// 「close_tab 连续 3 次失败」只能靠时间人工对齐；导出也只有原始行。
//
// 本文件钉住：
//   ① 生产写入带 tool_call_id / execution_id / run_id / worker_id / error_code / tab_id
//   ② 两个交错 worker 的失败各自成事件，互不串；一次取消/拒绝不会被标成可重试事件
//   ③ 迟到的旧 execution 行留在自己的事件里，不借用新 run 的终态
//   ④ 旧库（无关联列）迁移后仍可读，导出为 legacy_unattributed 且不带终态（fail-closed）
//   ⑤ 导出不含 params / result_summary，错误文本脱敏；单事件与 Markdown 可导出
import test, { after, before, beforeEach } from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const root = mkdtempSync(join(tmpdir(), "cmspark-failure-events-944-"))
const previousDataDir = process.env.CMSPARK_DATA_DIR
process.env.CMSPARK_DATA_DIR = root

// 动态 import 是必须的：CMSPARK_DATA_DIR 必须在 ../src/config 首次求值之前设好。
let HistoryStore: typeof import("../src/history/store").HistoryStore
let renderFailureEventsMarkdown: typeof import("../src/history/store").renderFailureEventsMarkdown
let stores: Array<InstanceType<typeof HistoryStore>> = []

before(async () => {
  await (await import("../src/config")).initDataDir()
  const mod = await import("../src/history/store")
  HistoryStore = mod.HistoryStore
  renderFailureEventsMarkdown = mod.renderFailureEventsMarkdown
})

after(() => {
  for (const store of stores) { try { store.close() } catch { /* already closed */ } }
  if (previousDataDir === undefined) delete process.env.CMSPARK_DATA_DIR
  else process.env.CMSPARK_DATA_DIR = previousDataDir
  rmSync(root, { recursive: true, force: true })
})

beforeEach(() => { stores = [] })

function newStore() {
  const store = new HistoryStore()
  stores.push(store)
  return store
}

let clock = 0
function at(offsetMs: number) {
  clock += offsetMs
  return new Date(Date.UTC(2026, 11, 7, 10, 0, 0) + clock).toISOString()
}

const SECRET_ERROR = "close_tab failed: Authorization: Bearer sk-live-ABCDEFGHIJKLMNOPQRSTUVWX; url=https://example.test/p?token=abcdef123456"

test("两个交错 worker 的连续失败各自成事件，且按 execution 归属", async () => {
  const store = newStore()
  // worker A：close_tab 连续三次失败（同一轮三次 tool_call）
  for (const call of ["call-a1", "call-a2", "call-a3"]) {
    await store.record({
      thread_id: "worker-a", tool_name: "close_tab", params: JSON.stringify({ tabId: 7, url: "https://example.test/p" }),
      result_summary: "", error: SECRET_ERROR, success: 0, duration_ms: 12, created_at: at(1000),
      tool_call_id: call, execution_id: "exec-a", run_id: "run-1", worker_id: "worker-a",
      error_code: "TAB_CLOSE_FAILED", tab_id: "7",
    })
  }
  // worker B：与 A 交错，同一工具、同一 run，不同 execution
  for (const call of ["call-b1", "call-b2"]) {
    await store.record({
      thread_id: "worker-b", tool_name: "close_tab", params: JSON.stringify({ tabId: 9 }),
      result_summary: "", error: "close_tab failed: tab already gone", success: 0, duration_ms: 8, created_at: at(500),
      tool_call_id: call, execution_id: "exec-b", run_id: "run-1", worker_id: "worker-b",
      error_code: "TAB_NOT_FOUND", tab_id: "9",
    })
  }

  const events = await store.exportFailureEvents({}, (threadId, executionId) => ({
    terminal: threadId === "worker-a" ? "timeout" : "error",
    current: true,
  }))
  assert.equal(events.length, 2, "两个 worker 的失败必须是两个事件")
  const a = events.find(e => e.worker_id === "worker-a")!
  const b = events.find(e => e.worker_id === "worker-b")!
  assert.equal(a.execution_id, "exec-a")
  assert.equal(a.attempt_count, 3)
  assert.deepEqual(a.attempts.map(x => x.tool_call_id), ["call-a1", "call-a2", "call-a3"])
  assert.equal(a.attribution, "correlated")
  assert.equal(a.final_terminal, "timeout")
  assert.equal(a.terminal_source, "current_execution")
  assert.equal(b.attempt_count, 2)
  assert.equal(b.final_terminal, "error")
  assert.equal(a.run_id, "run-1")
  assert.equal(b.execution_id, "exec-b")
})

test("一次成功结束连续失败；取消与安全拒绝不会被标成可重试事件", async () => {
  const store = newStore()
  await store.record({
    thread_id: "worker-c", tool_name: "close_tab", params: "{}", result_summary: "", error: "close_tab failed",
    success: 0, duration_ms: 5, created_at: at(1000), tool_call_id: "c1", execution_id: "exec-c",
    run_id: "run-2", worker_id: "worker-c", error_code: "TAB_CLOSE_FAILED", tab_id: "3",
  })
  await store.record({
    thread_id: "worker-c", tool_name: "close_tab", params: "{}", result_summary: "{}", error: null,
    success: 1, duration_ms: 5, created_at: at(1000), tool_call_id: "c2", execution_id: "exec-c",
    run_id: "run-2", worker_id: "worker-c", error_code: null, tab_id: "3",
  })
  await store.record({
    thread_id: "worker-c", tool_name: "host_computer", params: "{}", result_summary: "", error: "用户拒绝：需要确认",
    success: 0, duration_ms: 5, created_at: at(1000), tool_call_id: "c3", execution_id: "exec-c",
    run_id: "run-2", worker_id: "worker-c", error_code: "CONFIRMATION_DENIED", tab_id: null,
  })
  const events = await store.exportFailureEvents({ thread_id: "worker-c" }, () => ({ terminal: "aborted", current: true }))
  const closeTab = events.find(e => e.tool_name === "close_tab")!
  assert.equal(closeTab.attempt_count, 1, "成功之后的失败不能并入前一次连续失败")
  const denied = events.find(e => e.tool_name === "host_computer")!
  assert.equal(denied.last_error_code, "CONFIRMATION_DENIED")
  assert.equal(denied.attempt_count, 1)
  // 事件本身不携带任何「可重试」判定：重试仍由既有确认与 Attempt 预算决定。
  assert.equal("retryable" in denied, false)
  assert.equal("retry" in denied, false)
})

test("迟到的旧 execution 行留在自己的事件里，不借用新 run 的终态", async () => {
  const store = newStore()
  await store.record({
    thread_id: "worker-d", tool_name: "close_tab", params: "{}", result_summary: "", error: "old run failure",
    success: 0, duration_ms: 5, created_at: at(1000), tool_call_id: "d-old", execution_id: "exec-old",
    run_id: "run-3", worker_id: "worker-d", error_code: "TAB_CLOSE_FAILED", tab_id: "1",
  })
  await store.record({
    thread_id: "worker-d", tool_name: "close_tab", params: "{}", result_summary: "", error: "new run failure",
    success: 0, duration_ms: 5, created_at: at(1000), tool_call_id: "d-new", execution_id: "exec-new",
    run_id: "run-3", worker_id: "worker-d", error_code: "TAB_CLOSE_FAILED", tab_id: "1",
  })
  const events = await store.exportFailureEvents({ thread_id: "worker-d" }, (_threadId, executionId) => ({
    terminal: "error",
    current: executionId === "exec-new",
  }))
  const old = events.find(e => e.execution_id === "exec-old")!
  const fresh = events.find(e => e.execution_id === "exec-new")!
  assert.equal(old.attempt_count, 1, "旧 run 的迟到行不得并入新事件")
  assert.equal(old.final_terminal, null)
  assert.equal(old.terminal_source, "execution_superseded")
  assert.equal(fresh.final_terminal, "error")
  assert.equal(fresh.terminal_source, "current_execution")
})

test("旧库迁移后仍可读：未归属行标 legacy_unattributed 且不带终态", async () => {
  const store = newStore()
  // 模拟迁移前写入：没有关联列。
  await store.record({
    thread_id: "legacy-thread", tool_name: "close_tab", params: "{}", result_summary: "",
    error: "close_tab failed", success: 0, duration_ms: 4, created_at: at(1000),
  })
  const events = await store.exportFailureEvents({ thread_id: "legacy-thread" }, () => ({ terminal: "error", current: true }))
  assert.equal(events.length, 1)
  assert.equal(events[0].attribution, "legacy_unattributed")
  assert.equal(events[0].final_terminal, null, "旧数据不得被猜测归属")
  assert.equal(events[0].terminal_source, "unknown")
  assert.equal(events[0].attempt_count, 1)
})

test("导出不含 params / result_summary，错误文本脱敏；单事件与 Markdown 可导出", async () => {
  const store = newStore()
  await store.record({
    thread_id: "worker-e", tool_name: "close_tab",
    params: JSON.stringify({ tabId: 7, url: "https://params-only.test/p", cookie: "session=zzz" }),
    result_summary: JSON.stringify({ page_text: "机密正文不应出现在导出里" }),
    error: "close_tab failed: Authorization: Bearer sk-live-ABCDEFGHIJKLMNOPQRSTUVWX", success: 0, duration_ms: 6, created_at: at(1000),
    tool_call_id: "e1", execution_id: "exec-e", run_id: "run-4", worker_id: "worker-e",
    error_code: "TAB_CLOSE_FAILED", tab_id: "7",
  })
  const events = await store.exportFailureEvents({ thread_id: "worker-e" })
  assert.equal(events.length, 1)
  const serialized = JSON.stringify(events)
  assert.equal(serialized.includes("机密正文"), false, "result_summary 不得进入导出")
  assert.equal(serialized.includes("params-only.test"), false, "params 不得进入导出")
  assert.equal(serialized.includes("sk-live-ABCDEFGHIJKLMNOPQRSTUVWX"), false, "密钥形状必须脱敏")
  assert.equal(serialized.includes("session=zzz"), false, "params 里的凭据不得进入导出")
  assert.equal(events[0].evidence.params_included, false)
  assert.equal(events[0].evidence.result_summary_included, false)
  assert.equal(events[0].evidence.error_redacted, true)
  assert.equal(events[0].attempts[0].tab_id, "7")

  // 单事件导出
  const single = await store.exportFailureEvents({ thread_id: "worker-e", event_id: events[0].event_id })
  assert.equal(single.length, 1)
  assert.equal(single[0].event_id, events[0].event_id)
  assert.equal((await store.exportFailureEvents({ thread_id: "worker-e", event_id: "does-not-exist" })).length, 0)

  // 阈值
  assert.equal((await store.exportFailureEvents({ thread_id: "worker-e", min_attempts: 2 })).length, 0)

  const markdown = renderFailureEventsMarkdown(events)
  assert.ok(markdown.includes("schema_version: 1"))
  assert.ok(markdown.includes("证据边界"))
  assert.ok(markdown.includes(events[0].event_id))
  assert.equal(markdown.includes("机密正文"), false)
  assert.equal(markdown.includes("sk-live-ABCDEFGHIJKLMNOPQRSTUVWX"), false)
})

test("重开同一数据目录后事件仍可查，且关联列不丢", async () => {
  const first = newStore()
  await first.record({
    thread_id: "worker-f", tool_name: "close_tab", params: "{}", result_summary: "", error: "close_tab failed",
    success: 0, duration_ms: 5, created_at: at(1000), tool_call_id: "f1", execution_id: "exec-f",
    run_id: "run-5", worker_id: "worker-f", error_code: "TAB_CLOSE_FAILED", tab_id: "2",
  })
  first.flushNow()
  first.close()

  const reopened = newStore()
  const events = await reopened.exportFailureEvents({ thread_id: "worker-f" })
  assert.equal(events.length, 1)
  assert.equal(events[0].execution_id, "exec-f")
  assert.equal(events[0].attempts[0].tool_call_id, "f1")
  assert.equal(events[0].attribution, "correlated")
})
