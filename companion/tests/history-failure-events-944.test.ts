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
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const root = mkdtempSync(join(tmpdir(), "cmspark-failure-events-944-"))
const previousDataDir = process.env.CMSPARK_DATA_DIR
process.env.CMSPARK_DATA_DIR = root

// 动态 import 是必须的：CMSPARK_DATA_DIR 必须在 ../src/config 首次求值之前设好。
let HistoryStore: typeof import("../src/history/store").HistoryStore
let HistoryUnreadableError: typeof import("../src/history/store").HistoryUnreadableError
let renderFailureEventsMarkdown: typeof import("../src/history/store").renderFailureEventsMarkdown
let isKnownDiagnosticCode: typeof import("../src/history/diagnostic-codes").isKnownDiagnosticCode
let stores: Array<InstanceType<typeof HistoryStore>> = []

before(async () => {
  await (await import("../src/config")).initDataDir()
  const mod = await import("../src/history/store")
  HistoryStore = mod.HistoryStore
  HistoryUnreadableError = mod.HistoryUnreadableError
  renderFailureEventsMarkdown = mod.renderFailureEventsMarkdown
  isKnownDiagnosticCode = (await import("../src/history/diagnostic-codes")).isKnownDiagnosticCode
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
      error_code: "NOT_FOUND", tab_id: "7",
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
    run_id: "run-2", worker_id: "worker-c", error_code: "NOT_FOUND", tab_id: "3",
  })
  await store.record({
    thread_id: "worker-c", tool_name: "close_tab", params: "{}", result_summary: "{}", error: null,
    success: 1, duration_ms: 5, created_at: at(1000), tool_call_id: "c2", execution_id: "exec-c",
    run_id: "run-2", worker_id: "worker-c", error_code: null, tab_id: "3",
  })
  await store.record({
    thread_id: "worker-c", tool_name: "host_computer", params: "{}", result_summary: "",
    // 真实形态：拒绝通常只有文本，没有稳定错误码。
    error: "Security Block: host_computer was denied by user",
    success: 0, duration_ms: 5, created_at: at(1000), tool_call_id: "c3", execution_id: "exec-c",
    run_id: "run-2", worker_id: "worker-c", error_code: null, tab_id: null,
  })
  const events = await store.exportFailureEvents({ thread_id: "worker-c" }, () => ({ terminal: "aborted", current: true }))
  const closeTab = events.find(e => e.tool_name === "close_tab")!
  assert.equal(closeTab.attempt_count, 1, "成功之后的失败不能并入前一次连续失败")
  const denied = events.find(e => e.tool_name === "host_computer")!
  assert.equal(denied.last_error_code, null, "拒绝没有稳定错误码时不得编造")
  assert.equal(denied.attempt_count, 1)
  // #944：拒绝是独立结果，不是可重试的连续失败。
  assert.equal(denied.outcome, "denied")
  assert.equal(denied.auto_retry, false)
})

test("迟到的旧 execution 行留在自己的事件里，不借用新 run 的终态", async () => {
  const store = newStore()
  await store.record({
    thread_id: "worker-d", tool_name: "close_tab", params: "{}", result_summary: "", error: "old run failure",
    success: 0, duration_ms: 5, created_at: at(1000), tool_call_id: "d-old", execution_id: "exec-old",
    run_id: "run-3", worker_id: "worker-d", error_code: "NOT_FOUND", tab_id: "1",
  })
  await store.record({
    thread_id: "worker-d", tool_name: "close_tab", params: "{}", result_summary: "", error: "new run failure",
    success: 0, duration_ms: 5, created_at: at(1000), tool_call_id: "d-new", execution_id: "exec-new",
    run_id: "run-3", worker_id: "worker-d", error_code: "NOT_FOUND", tab_id: "1",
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
    error_code: "NOT_FOUND", tab_id: "7",
  })
  const events = await store.exportFailureEvents({ thread_id: "worker-e" })
  assert.equal(events.length, 1)
  const serialized = JSON.stringify(events)
  assert.equal(serialized.includes("机密正文"), false, "result_summary 不得进入导出")
  assert.equal(serialized.includes("params-only.test"), false, "params 不得进入导出")
  assert.equal(serialized.includes("sk-live-ABCDEFGHIJKLMNOPQRSTUVWX"), false, "密钥形状必须脱敏")
  assert.equal(serialized.includes("session=zzz"), false, "params 里的凭据不得进入导出")
  // #944：导出不得携带任何错误原文——会话值与页面正文都可能出现在错误文本里。
  assert.equal(serialized.includes("close_tab failed"), false, "错误原文不得进入导出")
  assert.equal("error" in events[0].attempts[0], false)
  assert.equal("last_error" in events[0], false)
  assert.equal(events[0].evidence.params_included, false)
  assert.equal(events[0].evidence.result_summary_included, false)
  assert.equal(events[0].evidence.error_text_included, false)
  assert.equal(events[0].attempts[0].tab_id, "7")
  assert.ok(events[0].attempts[0].error_fingerprint?.startsWith("sha256="))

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
  assert.equal(markdown.includes("close_tab failed"), false, "Markdown 同样不得含错误原文")
  assert.ok(markdown.includes("sha256="))
})

test("重开同一数据目录后事件仍可查，且关联列不丢", async () => {
  const first = newStore()
  await first.record({
    thread_id: "worker-f", tool_name: "close_tab", params: "{}", result_summary: "", error: "close_tab failed",
    success: 0, duration_ms: 5, created_at: at(1000), tool_call_id: "f1", execution_id: "exec-f",
    run_id: "run-5", worker_id: "worker-f", error_code: "NOT_FOUND", tab_id: "2",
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


test("#944 用户拒绝与取消是独立结果，不并入连续失败", async () => {
  const store = newStore()
  const base = {
    thread_id: "worker-g", tool_name: "close_tab", params: "{}", result_summary: "",
    success: 0, duration_ms: 5, execution_id: "exec-g", run_id: "run-6", worker_id: "worker-g", tab_id: "4",
  }
  await store.record({ ...base, error: "close_tab failed: tab busy", error_code: "NOT_FOUND",
    tool_call_id: "g1", created_at: at(1000) })
  await store.record({ ...base, error: "用户拒绝：需要确认", error_code: "CONFIRMATION_DENIED",
    tool_call_id: "g2", created_at: at(1000) })
  await store.record({ ...base, error: "任务已停止", error_code: "TASK_ABORTED",
    tool_call_id: "g3", created_at: at(1000) })
  await store.record({ ...base, error: "close_tab failed: tab busy", error_code: "NOT_FOUND",
    tool_call_id: "g4", created_at: at(1000) })

  const events = await store.exportFailureEvents({ thread_id: "worker-g" })
  const failed = events.filter(e => e.outcome === "failed")
  const denied = events.filter(e => e.outcome === "denied")
  const cancelled = events.filter(e => e.outcome === "cancelled")
  assert.equal(failed.length, 1, "普通失败仍是一条连续失败事件")
  assert.equal(failed[0].attempt_count, 2, "拒绝与取消不得并入失败序列")
  assert.deepEqual(failed[0].attempts.map(a => a.tool_call_id), ["g1", "g4"])
  assert.equal(denied.length, 1)
  assert.equal(denied[0].attempts[0].tool_call_id, "g2")
  assert.equal(cancelled.length, 1)
  assert.equal(cancelled[0].attempts[0].tool_call_id, "g3")
  for (const event of [...denied, ...cancelled]) {
    assert.equal(event.auto_retry, false)
    assert.equal(event.outcome === "denied" ? "denied" : "cancelled", event.outcome)
  }
  // 三类事件的 event_id 互不相同
  assert.equal(new Set(events.map(e => e.event_id)).size, 3)
})

test("#944 导出不含会话值与页面正文，错误只留闭集错误码与指纹", async () => {
  const store = newStore()
  const sessionValue = "fixture-only"
  const pageText = "账户余额 12345.67 元"
  await store.record({
    thread_id: "worker-h", tool_name: "get_page_text", params: "{}", result_summary: "",
    error: `读取失败：cookie session=${sessionValue}；页面正文：${pageText}`,
    success: 0, duration_ms: 7, created_at: at(1000),
    tool_call_id: "h1", execution_id: "exec-h", run_id: "run-7", worker_id: "worker-h",
    // 故意给一个含会话值的未知「错误码」：它必须被已知诊断码闭集挡掉。
    error_code: `TABFAILED${sessionValue}`, tab_id: "5",
  })
  const events = await store.exportFailureEvents({ thread_id: "worker-h" })
  const serialized = JSON.stringify(events)
  assert.equal(serialized.includes(sessionValue), false, "会话值不得进入导出")
  assert.equal(serialized.includes(pageText), false, "页面正文不得进入导出")
  assert.equal(events[0].attempts[0].error_code, null, "未知码不得作为明文导出")
  assert.equal(events[0].attempts[0].error_code_known, false)
  assert.ok(events[0].attempts[0].error_code_fingerprint?.startsWith("sha256="))
  assert.ok(events[0].attempts[0].error_fingerprint?.startsWith("sha256="))
  // 用户可理解的分类仍保留。
  assert.equal(typeof events[0].failure_class, "string")
  assert.equal(events[0].attempts[0].failure_class, events[0].failure_class)
  const markdown = renderFailureEventsMarkdown(events)
  assert.equal(markdown.includes(sessionValue), false)
  assert.equal(markdown.includes(pageText), false)
})

test("#944 损坏的 history.db 保留原字节并返回可见读取失败", async () => {
  const corruptRoot = mkdtempSync(join(tmpdir(), "cmspark-history-corrupt-944-"))
  const previous = process.env.CMSPARK_DATA_DIR
  process.env.CMSPARK_DATA_DIR = corruptRoot
  try {
    const dbPath = join(corruptRoot, "history.db")
    const original = Buffer.from("not a sqlite database — 虚构损坏字节", "utf8")
    writeFileSync(dbPath, original)
    const store = new HistoryStore()
    stores.push(store)
    await store.waitReady()
    assert.equal(store.isUnreadable, true, "损坏文件必须被识别为不可读")
    await assert.rejects(store.query({}), (error: unknown) => error instanceof HistoryUnreadableError)
    await assert.rejects(store.exportOperations({}), (error: unknown) => error instanceof HistoryUnreadableError)
    await assert.rejects(store.exportFailureEvents({}), (error: unknown) => error instanceof HistoryUnreadableError)
    // 写入必须被拒绝，且不得覆盖原文件。
    assert.equal(await store.record({
      thread_id: "t", tool_name: "close_tab", params: "{}", result_summary: "", error: "x",
      success: 0, duration_ms: 1, created_at: at(1000),
    }), 0)
    store.flushNow()
    store.close()
    assert.deepEqual(readFileSync(dbPath), original, "损坏库的原字节必须保留")
  } finally {
    if (previous === undefined) delete process.env.CMSPARK_DATA_DIR
    else process.env.CMSPARK_DATA_DIR = previous
    rmSync(corruptRoot, { recursive: true, force: true })
  }
})


test("#944 未知诊断码不以明文导出（JSON 与 Markdown 两个正常出口）", async () => {
  const store = newStore()
  const marker = "ZZUNKNOWNMARKER42"
  await store.record({
    thread_id: "worker-i", tool_name: "close_tab", params: "{}", result_summary: "",
    error: "close_tab failed", success: 0, duration_ms: 3, created_at: at(1000),
    tool_call_id: "i1", execution_id: "exec-i", run_id: "run-8", worker_id: "worker-i",
    error_code: marker, tab_id: "6",
  })
  await store.record({
    thread_id: "worker-i", tool_name: "close_tab", params: "{}", result_summary: "",
    error: "close_tab failed", success: 0, duration_ms: 3, created_at: at(1000),
    tool_call_id: "i2", execution_id: "exec-i", run_id: "run-8", worker_id: "worker-i",
    error_code: "NOT_FOUND", tab_id: "6",
  })
  const events = await store.exportFailureEvents({ thread_id: "worker-i" })
  const serialized = JSON.stringify(events)
  const markdown = renderFailureEventsMarkdown(events)
  assert.equal(serialized.includes(marker), false, "未知码不得出现在 JSON 出口")
  assert.equal(markdown.includes(marker), false, "未知码不得出现在 Markdown 出口")
  const unknown = events[0].attempts.find(a => a.tool_call_id === "i1")!
  assert.equal(unknown.error_code, null)
  assert.equal(unknown.error_code_known, false)
  assert.ok(unknown.error_code_fingerprint?.startsWith("sha256="))
  const known = events[0].attempts.find(a => a.tool_call_id === "i2")!
  assert.equal(known.error_code, "NOT_FOUND")
  assert.equal(known.error_code_known, true)
  // 分类仍然可用：已知码按闭集规则归类，未知码归 unknown。
  assert.notEqual(known.failure_class, "unknown")
  assert.equal(unknown.failure_class, "unknown")
})

test("#944 源码里的字面量错误码都在已知诊断码闭集内", () => {
  const roots = ["src", "../chrome-extension/src"]
  const found = new Set<string>()
  for (const root of roots) {
    const dir = join(process.cwd(), root)
    if (!existsSync(dir)) continue
    const stack = [dir]
    while (stack.length) {
      const current = stack.pop()!
      for (const entry of readdirSync(current, { withFileTypes: true })) {
        const full = join(current, entry.name)
        if (entry.isDirectory()) { stack.push(full); continue }
        if (!/\.(ts|tsx)$/.test(entry.name)) continue
        const text = readFileSync(full, "utf8")
        for (const match of text.matchAll(/error_code:\s*"([A-Za-z0-9_.:-]+)"/g)) found.add(match[1])
      }
    }
  }
  assert.ok(found.size > 100, `扫描到的字面量错误码过少（${found.size}），扫描可能失效`)
  const missing = [...found].filter(code => !isKnownDiagnosticCode(code)).sort()
  assert.deepEqual(missing, [], "新增字面量错误码时必须同步 companion/src/history/diagnostic-codes.ts")
})


test("#944 时间范围导出只给诊断列：不含 params / result / 错误原文，未知码只留指纹", async () => {
  const store = newStore()
  await store.waitReady()
  await store.record({
    thread_id: "thread-export", tool_name: "close_tab",
    params: JSON.stringify({ cookie: "session=abcdef123456" }),
    result_summary: "页面正文：虚构的机密段落",
    error: SECRET_ERROR, success: 0, duration_ms: 7, created_at: at(1000),
    tool_call_id: "call-export-1", execution_id: "exec-export", run_id: "run-export",
    worker_id: "worker-export", error_code: "NOT_FOUND", tab_id: "42",
  })
  await store.record({
    thread_id: "thread-export", tool_name: "get_page_text",
    params: "{}", result_summary: "", error: "boom", success: 0, duration_ms: 3, created_at: at(2000),
    tool_call_id: "call-export-2", execution_id: "exec-export", error_code: "ZZUNKNOWNMARKER42", tab_id: null,
  })
  await store.record({
    thread_id: "thread-export", tool_name: "list_tabs",
    params: "{}", result_summary: "ok", error: null, success: 1, duration_ms: 1, created_at: at(3000),
    tool_call_id: "call-export-3", execution_id: "exec-export", error_code: null, tab_id: null,
  })
  // 旧库行：没有关联列。
  await store.record({
    thread_id: "thread-legacy", tool_name: "close_tab", params: "{}", result_summary: "",
    error: "legacy failure", success: 0, duration_ms: 2, created_at: at(4000),
  })

  const rows = await store.exportOperations({ thread_id: "thread-export" })
  assert.equal(rows.length, 3)
  const serialized = JSON.stringify(rows)
  assert.equal(serialized.includes("abcdef123456"), false, "params 里的秘密不得导出")
  assert.equal(serialized.includes("虚构的机密段落"), false, "result_summary 的正文不得导出")
  assert.equal(serialized.includes("Bearer"), false, "错误原文不得导出")
  for (const row of rows) {
    assert.equal("params" in row, false)
    assert.equal("result_summary" in row, false)
    assert.equal("error" in row, false)
  }
  const known = rows.find(row => row.tool_call_id === "call-export-1")!
  assert.equal(known.error_code, "NOT_FOUND")
  assert.equal(known.error_code_known, true)
  assert.equal(known.failure_class, "not_found")
  assert.equal(known.stage, "execution")
  assert.equal(known.attribution, "correlated")
  assert.match(known.error_fingerprint ?? "", /^sha256=[0-9a-f]+:len=\d+$/)

  const unknown = rows.find(row => row.tool_call_id === "call-export-2")!
  assert.equal(unknown.error_code, null, "未知码不得作为明文导出")
  assert.equal(unknown.error_code_known, false)
  assert.match(unknown.error_code_fingerprint ?? "", new RegExp(`^sha256=[0-9a-f]+:len=${"ZZUNKNOWNMARKER42".length}$`))
  assert.equal(serialized.includes("ZZUNKNOWNMARKER42"), false)

  const ok = rows.find(row => row.tool_call_id === "call-export-3")!
  assert.equal(ok.outcome, "ok")
  assert.equal(ok.failure_class, null)
  assert.equal(ok.stage, null)

  const legacy = (await store.exportOperations({ thread_id: "thread-legacy" }))[0]
  assert.equal(legacy.attribution, "legacy_unattributed", "旧库行不得猜归属")
  assert.equal(legacy.execution_id, null)
})

test("#944 时间范围 Markdown 带 schema_version 与证据边界，且不含原文", async () => {
  const store = newStore()
  await store.waitReady()
  await store.record({
    thread_id: "thread-md", tool_name: "close_tab",
    params: JSON.stringify({ cookie: "session=abcdef123456" }),
    result_summary: "页面正文：虚构的机密段落", error: SECRET_ERROR,
    success: 0, duration_ms: 5, created_at: at(1000),
    tool_call_id: "call-md", execution_id: "exec-md", error_code: "L2_ADMISSION_TIMEOUT", tab_id: "7",
  })
  const envelope = await store.exportOperationsEnvelope({ thread_id: "thread-md", format: "markdown" })
  assert.equal(envelope.schema_version, 1)
  assert.equal(envelope.format, "markdown")
  assert.equal(envelope.evidence.params_included, false)
  assert.equal(envelope.evidence.result_summary_included, false)
  assert.equal(envelope.evidence.error_text_included, false)
  assert.equal(envelope.evidence.error_fingerprint_only, true)
  const markdown = envelope.markdown ?? ""
  assert.match(markdown, /schema_version: 1/)
  assert.match(markdown, /证据边界/)
  assert.match(markdown, /close_tab/)
  assert.match(markdown, /L2_ADMISSION_TIMEOUT/)
  assert.match(markdown, /confirmation/, "确认阶段必须出现在 Markdown 里")
  assert.equal(markdown.includes("abcdef123456"), false)
  assert.equal(markdown.includes("虚构的机密段落"), false)
  assert.equal(markdown.includes("Bearer"), false)
})

test("#944 确认阶段的失败不与执行阶段的失败聚成一串", async () => {
  const store = newStore()
  await store.waitReady()
  await store.record({
    thread_id: "thread-stage", tool_name: "host_write", params: "{}", result_summary: "",
    error: "确认超时：45 秒内没有批准", success: 0, duration_ms: 45000, created_at: at(1000),
    tool_call_id: "call-stage-1", execution_id: "exec-stage", error_code: "L2_ADMISSION_TIMEOUT", tab_id: null,
  })
  await store.record({
    thread_id: "thread-stage", tool_name: "host_write", params: "{}", result_summary: "",
    error: "write failed", success: 0, duration_ms: 12, created_at: at(2000),
    tool_call_id: "call-stage-2", execution_id: "exec-stage", error_code: "NOT_FOUND", tab_id: null,
  })
  await store.record({
    thread_id: "thread-stage", tool_name: "host_write", params: "{}", result_summary: "",
    error: "write failed again", success: 0, duration_ms: 11, created_at: at(3000),
    tool_call_id: "call-stage-3", execution_id: "exec-stage", error_code: "NOT_FOUND", tab_id: null,
  })

  const events = await store.exportFailureEvents({ thread_id: "thread-stage" })
  assert.equal(events.length, 2, "确认阶段与执行阶段必须是两个事件")
  const confirmation = events.find(event => event.stage === "confirmation")!
  const execution = events.find(event => event.stage === "execution")!
  assert.equal(confirmation.attempt_count, 1)
  assert.equal(execution.attempt_count, 2)
  assert.equal(confirmation.event_id === execution.event_id, false)
  assert.equal(confirmation.auto_retry, false)
  assert.equal(execution.auto_retry, false)
  // 确认阶段的尝试不得被算进执行阶段的连续失败里。
  assert.equal(execution.attempts.every(attempt => attempt.stage === "execution"), true)
  assert.equal(confirmation.attempts.every(attempt => attempt.stage === "confirmation"), true)
})

test("#944 拒绝属于确认阶段，且不进入可重试失败串", async () => {
  const store = newStore()
  await store.waitReady()
  await store.record({
    thread_id: "thread-deny", tool_name: "host_computer", params: "{}", result_summary: "",
    error: "Security Block: host_computer was denied by user", success: 0, duration_ms: 4, created_at: at(1000),
    tool_call_id: "call-deny-1", execution_id: "exec-deny", error_code: null, tab_id: null,
  })
  await store.record({
    thread_id: "thread-deny", tool_name: "host_computer", params: "{}", result_summary: "",
    error: "execution failed", success: 0, duration_ms: 6, created_at: at(2000),
    tool_call_id: "call-deny-2", execution_id: "exec-deny", error_code: "NOT_FOUND", tab_id: null,
  })

  const events = await store.exportFailureEvents({ thread_id: "thread-deny" })
  const denied = events.find(event => event.outcome === "denied")!
  const failed = events.find(event => event.outcome === "failed")!
  assert.equal(denied.stage, "confirmation", "用户拒绝时工具没有执行")
  assert.equal(denied.auto_retry, false)
  assert.equal(denied.attempt_count, 1, "拒绝不得并入失败串")
  assert.equal(failed.attempt_count, 1)
  assert.equal(failed.stage, "execution")
})

test("#944 只有文案、没有已知错误码的确认通道失败也是确认阶段，且不并入执行失败串", async () => {
  const store = newStore()
  await store.waitReady()
  // 真实生产者文案（src/security.ts、src/tool/*-admission.ts、src/mcp/dispatch.ts），
  // 库内 error_code 为空或未知，因此只能靠文案判阶段。
  const confirmationTexts = [
    "Security Block: host_write contains high-risk APIs (fs.write). WebSocket disconnected before confirmation.",
    "Tool confirmation cancelled",
    "MCP confirmation cancelled",
    'Security Block: create_tab to "http://127.0.0.1:23412/task-page.html" was timeout.',
    'Security Block: create_tab to "http://127.0.0.1:23412/task-page.html" was unavailable.',
    "Security Block: analyze_image needs to read an untrusted image source (example.test) which requires confirmation, but the WebSocket is not connected.",
    "MCP 工具需要批准。请打开 Chrome 让确认台出现后批准；召唤器不能点允许或拒绝。",
  ]
  let n = 0
  for (const error of confirmationTexts) {
    await store.record({
      thread_id: "thread-confirm-text", tool_name: "host_write", params: "{}", result_summary: "",
      error, success: 0, duration_ms: 45, created_at: at(1000),
      tool_call_id: `call-confirm-${++n}`, execution_id: "exec-confirm-text", error_code: null, tab_id: null,
    })
  }
  // 同一 thread / execution / tool 上的真实执行失败。
  for (const i of [1, 2]) {
    await store.record({
      thread_id: "thread-confirm-text", tool_name: "host_write", params: "{}", result_summary: "",
      error: "write failed", success: 0, duration_ms: 12, created_at: at(1000),
      tool_call_id: `call-exec-${i}`, execution_id: "exec-confirm-text", error_code: "NOT_FOUND", tab_id: null,
    })
  }

  const events = await store.exportFailureEvents({ thread_id: "thread-confirm-text" })
  const confirmationEvents = events.filter(event => event.stage === "confirmation")
  const execution = events.find(event => event.stage === "execution")!
  assert.ok(confirmationEvents.length >= 1, "确认通道失败必须自成事件")
  // 事件按 outcome 区分（拒绝 / 取消 / 失败），但确认阶段的一行都不得落进执行串。
  const confirmationAttempts = confirmationEvents.reduce((sum, event) => sum + event.attempt_count, 0)
  assert.equal(confirmationAttempts, confirmationTexts.length, "确认期失败不得与执行失败合并")
  assert.equal(confirmationEvents.every(event => event.auto_retry === false), true)
  assert.equal(execution.attempt_count, 2, "执行失败串只含真正的工具失败")
  assert.equal(execution.attempts.every(attempt => attempt.stage === "execution"), true)
  assert.equal(confirmationEvents.every(event => event.attempts.every(a => a.stage === "confirmation")), true)
  assert.equal(confirmationEvents.every(event => event.event_id !== execution.event_id), true)
  const outcomes = new Set(confirmationEvents.map(event => event.outcome))
  assert.equal(outcomes.has("cancelled"), true, "确认期取消仍是可辨别的取消")
  // 确认期文案本身不得被导出。
  const markdown = renderFailureEventsMarkdown(confirmationEvents)
  assert.equal(markdown.includes("127.0.0.1"), false)
  assert.equal(markdown.includes("WebSocket disconnected"), false)
})

test("#944 非确认通道的拦截仍是执行阶段", async () => {
  const store = newStore()
  await store.waitReady()
  // 策略拦截（协议不允许）不经过确认通道：阶段必须留在 execution。
  await store.record({
    thread_id: "thread-policy", tool_name: "create_tab", params: "{}", result_summary: "",
    error: "Security Block: create_tab to file: scheme is not allowed. Only http/https URLs are permitted.",
    success: 0, duration_ms: 3, created_at: at(1000),
    tool_call_id: "call-policy-1", execution_id: "exec-policy", error_code: null, tab_id: null,
  })
  const events = await store.exportFailureEvents({ thread_id: "thread-policy" })
  assert.equal(events.length, 1)
  assert.equal(events[0].stage, "execution")
})

test("#944 history.query 给出面板展开视图要用的安全字段，导出仍不含原文与未知码", async () => {
  const store = newStore()
  const FICTIONAL_BODY = "FICTIONAL-ERROR-BODY-9f3a: 页面正文 <p>虚构会话值</p>"
  const FICTIONAL_CODE = "FICTIONAL_CODE_9f3a"
  await store.record({
    thread_id: "worker-q", tool_name: "close_tab", params: JSON.stringify({ tabId: 11 }),
    result_summary: "", error: FICTIONAL_BODY, success: 0, duration_ms: 4, created_at: at(1000),
    tool_call_id: "q1", execution_id: "exec-q", run_id: "run-q", worker_id: "worker-q",
    error_code: FICTIONAL_CODE, tab_id: "11",
  })
  await store.record({
    thread_id: "worker-q", tool_name: "close_tab", params: JSON.stringify({ tabId: 12 }),
    result_summary: "", error: "close_tab failed: tab already gone", success: 0, duration_ms: 4, created_at: at(1000),
    tool_call_id: "q2", execution_id: "exec-q", run_id: "run-q", worker_id: "worker-q",
    error_code: "NOT_FOUND", tab_id: "12",
  })

  const rows = await store.query({ thread_id: "worker-q" })
  assert.equal(rows.length, 2)
  const unknown = rows.find(r => r.tool_call_id === "q1")!
  const known = rows.find(r => r.tool_call_id === "q2")!
  // 行结构不变（既有调用方仍读 error / error_code），但面板只渲染安全字段：
  // 未知码标成未known并给指纹，错误正文只给指纹。
  assert.equal(unknown.error_code_known, false, "未知诊断码不得被当成已知码渲染")
  assert.match(String(unknown.error_fingerprint), /^sha256=[0-9a-f]+:len=\d+$/)
  assert.match(String(unknown.error_code_fingerprint), /^sha256=[0-9a-f]+:len=\d+$/)
  assert.equal(unknown.error_fingerprint!.endsWith(`:len=${FICTIONAL_BODY.length}`), true)
  assert.equal(unknown.error_code_fingerprint!.endsWith(`:len=${FICTIONAL_CODE.length}`), true)
  // 已知码照常可用；关联列与 params 不变。
  assert.equal(known.error_code, "NOT_FOUND")
  assert.equal(known.error_code_known, true)
  assert.equal(known.error_code_fingerprint, null)
  assert.equal(known.execution_id, "exec-q")
  assert.equal(JSON.parse(known.params).tabId, 12)
  // 成功行没有错误，指纹为空。
  const okRows = await store.query({ thread_id: "worker-q", tool_name: "create_tab" })
  assert.equal(okRows.length, 0)

  // 同一批数据走两个导出出口，同样不得出现。
  const events = await store.exportFailureEvents({ thread_id: "worker-q" })
  const markdown = renderFailureEventsMarkdown(events)
  const envelope = await store.exportOperationsEnvelope({ thread_id: "worker-q" })
  for (const payload of [JSON.stringify(events), markdown, JSON.stringify(envelope)]) {
    assert.equal(payload.includes("FICTIONAL-ERROR-BODY-9f3a"), false)
    assert.equal(payload.includes("FICTIONAL_CODE_9f3a"), false)
  }
})

test("#944 同一执行先确认超时再确认前断线：每次尝试可分辨，事件标为 mixed", async () => {
  const store = newStore()
  await store.record({
    thread_id: "worker-m", tool_name: "close_tab", params: "{}", result_summary: "",
    error: "Tool confirmation timed out", success: 0, duration_ms: 5, created_at: at(1000),
    tool_call_id: "m1", execution_id: "exec-m", run_id: "run-m", worker_id: "worker-m",
    error_code: null, tab_id: "5",
  })
  await store.record({
    thread_id: "worker-m", tool_name: "close_tab", params: "{}", result_summary: "",
    error: "WebSocket disconnected before confirmation.", success: 0, duration_ms: 5, created_at: at(1000),
    tool_call_id: "m2", execution_id: "exec-m", run_id: "run-m", worker_id: "worker-m",
    error_code: null, tab_id: "5",
  })
  const events = await store.exportFailureEvents({ thread_id: "worker-m" })
  assert.equal(events.length, 1, "同一执行、同一阶段仍是同一个事件")
  const event = events[0]
  assert.equal(event.stage, "confirmation")
  assert.equal(event.attempt_count, 2)
  assert.deepEqual(event.attempts.map(a => a.failure_class), ["timeout", "network"], "每次尝试必须能分辨超时与断线")
  assert.equal(event.failure_class, "mixed", "混合串不能整串硬标成单一分类")
  // 命中的文案本身仍然不导出。
  const markdown = renderFailureEventsMarkdown(events)
  assert.equal(markdown.includes("disconnected before confirmation"), false)
  assert.equal(markdown.includes("timed out"), false)
})

test("#944 单一次确认超时 / 单一次确认前断线保持各自分类；已知码优先于文案", async () => {
  const store = newStore()
  await store.record({
    thread_id: "worker-t", tool_name: "close_tab", params: "{}", result_summary: "",
    error: "Tool confirmation timed out", success: 0, duration_ms: 5, created_at: at(1000),
    tool_call_id: "t1", execution_id: "exec-t", error_code: null, tab_id: "1",
  })
  await store.record({
    thread_id: "worker-n", tool_name: "close_tab", params: "{}", result_summary: "",
    error: "WebSocket disconnected before confirmation.", success: 0, duration_ms: 5, created_at: at(1000),
    tool_call_id: "n1", execution_id: "exec-n", error_code: null, tab_id: "2",
  })
  // 已知码仍按码分类：文案里的 timeout 不能把一个已知码改判成超时。
  await store.record({
    thread_id: "worker-k", tool_name: "close_tab", params: "{}", result_summary: "",
    error: "Tool confirmation timed out", success: 0, duration_ms: 5, created_at: at(1000),
    tool_call_id: "k1", execution_id: "exec-k", error_code: "TAB_LOCKED", tab_id: "3",
  })
  const byThread = new Map((await store.exportFailureEvents({})).map(e => [e.thread_id, e]))
  assert.equal(byThread.get("worker-t")!.failure_class, "timeout")
  assert.equal(byThread.get("worker-n")!.failure_class, "network")
  // 已知码优先决定分类；阶段仍由 companion 自己的确认文案作证（classifyStage 的既有语义）。
  assert.equal(byThread.get("worker-k")!.failure_class, "busy")
  assert.equal(byThread.get("worker-k")!.stage, "confirmation")
})

test("#944 工具名筛选对失败事件同样生效：混合工具、无匹配、清空恢复，且先筛后截", async () => {
  const store = newStore()
  // 混合工具：同一线程里 navigate 与 close_tab 各有连续失败。
  for (const call of ["n1", "n2"]) {
    await store.record({
      thread_id: "worker-tool", tool_name: "navigate", params: "{}", result_summary: "",
      error: "navigate failed: target gone", success: 0, duration_ms: 5, created_at: at(1000),
      tool_call_id: call, execution_id: "exec-tool", run_id: "run-tool", worker_id: "worker-tool",
      error_code: "NOT_FOUND", tab_id: "1",
    })
  }
  for (const call of ["c1", "c2"]) {
    await store.record({
      thread_id: "worker-tool", tool_name: "close_tab", params: "{}", result_summary: "",
      error: "close_tab failed: tab already gone", success: 0, duration_ms: 5, created_at: at(1000),
      tool_call_id: call, execution_id: "exec-tool", run_id: "run-tool", worker_id: "worker-tool",
      error_code: "NOT_FOUND", tab_id: "2",
    })
  }
  // 名字里自带下划线的工具：用来证明 _ 是字面量而不是通配符。
  await store.record({
    thread_id: "worker-tool", tool_name: "nav_gate", params: "{}", result_summary: "",
    error: "nav_gate failed", success: 0, duration_ms: 5, created_at: at(1000),
    tool_call_id: "g1", execution_id: "exec-tool", run_id: "run-tool", worker_id: "worker-tool",
    error_code: "NOT_FOUND", tab_id: "3",
  })

  const all = await store.exportFailureEvents({ thread_id: "worker-tool" })
  assert.deepEqual(all.map(e => e.tool_name).sort(), ["close_tab", "nav_gate", "navigate"], "清空筛选时三个工具的事件都在")

  const filtered = await store.exportFailureEvents({ thread_id: "worker-tool", tool_name: "navig" })
  assert.deepEqual(filtered.map(e => e.tool_name), ["navigate"], "工具名筛选必须收窄失败事件")
  assert.equal(filtered[0].attempt_count, 2, "同一工具的连续失败仍聚成一串")
  assert.deepEqual(filtered[0].attempts.map(a => a.tool_call_id), ["n1", "n2"])

  // 大小写不敏感，与面板的子串语义一致。
  assert.deepEqual((await store.exportFailureEvents({ thread_id: "worker-tool", tool_name: "NAVIG" })).map(e => e.tool_name), ["navigate"])

  // 无匹配：空列表，而不是「没筛」。
  assert.equal((await store.exportFailureEvents({ thread_id: "worker-tool", tool_name: "no-such-tool" })).length, 0)

  // 清空（只有空白）恢复全部。
  assert.equal((await store.exportFailureEvents({ thread_id: "worker-tool", tool_name: "   " })).length, 3)

  // 字面量子串：% 与 _ 不得当通配符，但真正的下划线仍按字面量匹配。
  assert.equal((await store.exportFailureEvents({ thread_id: "worker-tool", tool_name: "%" })).length, 0)
  assert.equal((await store.exportFailureEvents({ thread_id: "worker-tool", tool_name: "navigat_" })).length, 0, "_ 不得通配 navigate")
  assert.deepEqual((await store.exportFailureEvents({ thread_id: "worker-tool", tool_name: "nav_gate" })).map(e => e.tool_name), ["nav_gate"])

  // 先筛后截：limit 不得把匹配事件截掉。
  const limited = await store.exportFailureEvents({ thread_id: "worker-tool", tool_name: "close", limit: 1 })
  assert.deepEqual(limited.map(e => e.tool_name), ["close_tab"])

  // 与线程范围组合。
  assert.equal((await store.exportFailureEvents({ thread_id: "worker-other", tool_name: "navig" })).length, 0)
})
