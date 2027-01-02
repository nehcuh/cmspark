/**
 * Unit tests for ws/tool-forward.ts (C10-G extract).
 * Covers timeout resolution, dispatch not-connected, origin mismatch, rejectPending counts.
 */
import test from "node:test"
import assert from "node:assert/strict"
import {
  TOOL_EXECUTION_TIMEOUT_MS,
  BROWSER_DOWNLOAD_MAX_TIMEOUT_MS,
  resolveToolDispatchTimeoutMs,
  pendingToolCalls,
  handleToolResult,
  rejectPendingForThread,
  hasPendingForTab,
  rejectPendingForTab,
  dispatchToExtension,
  forwardToolToExtension,
  bindToolForwardRuntime,
  listPendingToolsForThread,
} from "../src/ws/tool-forward"

function mockWs(opts: { open?: boolean; id?: string } = {}): any {
  const open = opts.open !== false
  return {
    id: opts.id || "mock",
    readyState: open ? 1 : 3, // OPEN=1, CLOSED=3
    send: () => {},
  }
}

function clearPending(): void {
  for (const [id, p] of [...pendingToolCalls.entries()]) {
    clearTimeout(p.timer)
    pendingToolCalls.delete(id)
  }
}

test("task-tab ownership travels in the server frame, separate from model parameters", async () => {
  clearPending()
  bindToolForwardRuntime({ getTabUrlCache: () => new Map(), refreshTabUrlCache: () => {}, getThreadManager: () => undefined })
  const trusted = { thread_id: "actual-task", execution_id: "11111111-1111-4111-8111-111111111111" }
  let frame: any
  const ws = mockWs()
  ws.send = (body: string) => {
    frame = JSON.parse(body)
    queueMicrotask(() => handleToolResult({ tool_call_id: frame.tool_call_id, result: { success: true } }, ws))
  }
  await forwardToolToExtension({ toolCallId: "task-frame", toolName: "get_page_text", finalParams: { tabId: 7,
    task_context: { thread_id: "model-forged" } }, ws, taskContext: trusted, startedAt: Date.now(), logToolFinish: () => {} })
  assert.deepEqual(frame.task_context, trusted)
  assert.equal(frame.params.task_context.thread_id, "model-forged")
  await dispatchToExtension("image-phase", "analyze_image", { tabId: 7 }, ws,
    { threadId: trusted.thread_id, tabId: 7, taskContext: trusted })
  assert.deepEqual(frame.task_context, trusted, "image phase dispatch preserves the same task ownership")
})

test("two conversations can use the same model call ID without sharing results, retries or snapshot identity", async t => {
  clearPending()
  t.after(clearPending)
  bindToolForwardRuntime({ getTabUrlCache: () => new Map(), refreshTabUrlCache: () => {}, getThreadManager: () => undefined })
  const ws = mockWs(), frames: any[] = [], finished: string[] = []
  ws.send = (body: string) => frames.push(JSON.parse(body))
  const send = (thread: string) => forwardToolToExtension({
    toolCallId: "call_0", toolName: "get_page_text", finalParams: { tabId: thread === "daily" ? 12 : 24 },
    actingThreadId: thread, ws, startedAt: Date.now(), logToolFinish: id => finished.push(id),
    taskContext: { thread_id: thread, execution_id: "execution", ...(thread === "owned" ? { task_window: "one-use" } : {}) },
  })
  const daily = send("daily"), owned = send("owned")
  const [a, b] = frames.map(f => f.tool_call_id)
  assert.equal(a, "call_0", "ordinary recovery/logging keeps the model ID")
  assert.notEqual(a, b)
  for (const thread of ["daily", "owned"]) {
    assert.deepEqual(listPendingToolsForThread(thread), [{ tool_call_id: "call_0", tool_name: "get_page_text", status: "running" }])
  }
  const reply = (id: string, data: string, peer = ws) => handleToolResult({
    type: "tool.result", tool_call_id: id, result: { success: true, data },
  }, peer)
  reply(a, "daily")
  reply(b, "other peer", mockWs())
  assert.equal((await daily).data, "daily")
  assert.equal(pendingToolCalls.has(b), true)
  reply(b, "owned")
  assert.equal((await owned).data, "owned")
  const next = send("owned")
  const c = frames[2].tool_call_id
  assert.ok(c !== a && c !== b)
  reply(a, "old daily")
  reply(b, "old receipt")
  assert.equal(pendingToolCalls.has(c), true)
  // Even a different dispatcher echoing an old or live wire ID cannot take it over.
  const image = dispatchToExtension(c, "analyze_image", {}, ws)
  const d = frames[3].tool_call_id
  assert.notEqual(d, c)
  reply(d, "image")
  reply(c, "new receipt")
  assert.equal((await image).data, "image")
  assert.equal((await next).data, "new receipt")
  const late = dispatchToExtension(c, "analyze_image", {}, ws)
  const e = frames[4].tool_call_id
  assert.notEqual(e, c, "reserved wire IDs are not reusable even after settlement")
  reply(c, "late result")
  reply(e, "another image")
  assert.equal((await late).data, "another image")
  assert.deepEqual(finished, ["call_0", "call_0", "call_0"])
  assert.equal(pendingToolCalls.size, 0)
})

test("resolveToolDispatchTimeoutMs: browser_download default >= 65s", () => {
  const ms = resolveToolDispatchTimeoutMs("browser_download", {})
  assert.ok(ms >= 65_000)
  assert.ok(ms > TOOL_EXECUTION_TIMEOUT_MS)
})

test("resolveToolDispatchTimeoutMs: browser_download timeoutMs=120000 capped", () => {
  const ms = resolveToolDispatchTimeoutMs("browser_download", { timeoutMs: 120_000 })
  assert.ok(ms <= BROWSER_DOWNLOAD_MAX_TIMEOUT_MS + 5_000)
  assert.equal(ms, Math.min(BROWSER_DOWNLOAD_MAX_TIMEOUT_MS + 5_000, 120_000 + 5_000))
})

test("resolveToolDispatchTimeoutMs: other tools stay at TOOL_EXECUTION_TIMEOUT_MS", () => {
  assert.equal(resolveToolDispatchTimeoutMs("click", {}), TOOL_EXECUTION_TIMEOUT_MS)
  assert.equal(resolveToolDispatchTimeoutMs("navigate", { timeoutMs: 120_000 }), TOOL_EXECUTION_TIMEOUT_MS)
})

test("dispatchToExtension not connected → error", async () => {
  clearPending()
  const ws = mockWs({ open: false })
  const result = await dispatchToExtension("t-nc", "list_tabs", {}, ws)
  assert.equal(result.success, false)
  assert.match(result.error || "", /not connected/i)
  assert.equal(pendingToolCalls.has("t-nc"), false)
})

test("handleToolResult origin mismatch ignores wrong peer", () => {
  clearPending()
  const owner = mockWs({ id: "owner" })
  const other = mockWs({ id: "other" })
  let resolved: any = null
  pendingToolCalls.set("t-origin", {
    resolve: (v) => {
      resolved = v
    },
    reject: () => {},
    timer: setTimeout(() => {}, 60_000),
    originWs: owner,
    tool_name: "navigate",
  })
  handleToolResult({ tool_call_id: "t-origin", result: { success: true, data: 1 } }, other)
  assert.equal(resolved, null)
  assert.ok(pendingToolCalls.has("t-origin"))
  handleToolResult({ tool_call_id: "t-origin", result: { success: true, data: 1 } }, owner)
  assert.deepEqual(resolved, { success: true, data: 1 })
  assert.equal(pendingToolCalls.has("t-origin"), false)
})

test("listPendingToolsForThread is names/ids only — no originWs or extra keys", () => {
  clearPending()
  const owner = mockWs({ id: "owner" })
  pendingToolCalls.set("call_secret", {
    resolve: () => {},
    reject: () => {},
    timer: setTimeout(() => {}, 60_000),
    thread_id: "t-dto",
    tool_name: "evaluate",
    originWs: owner,
    tabId: 7,
  })
  const snap = listPendingToolsForThread("t-dto")
  assert.deepEqual(snap, [
    { tool_call_id: "call_secret", tool_name: "evaluate", status: "running" },
  ])
  assert.equal("originWs" in snap[0], false)
  assert.equal("tabId" in snap[0], false)
  clearPending()
})

test("rejectPendingForThread counts matching thread", () => {
  clearPending()
  let a: any = null
  let b: any = null
  let c: any = null
  pendingToolCalls.set("p1", {
    resolve: (v) => {
      a = v
    },
    reject: () => {},
    timer: setTimeout(() => {}, 60_000),
    thread_id: "w1",
    tabId: 1,
    tool_name: "click",
  })
  pendingToolCalls.set("p2", {
    resolve: (v) => {
      b = v
    },
    reject: () => {},
    timer: setTimeout(() => {}, 60_000),
    thread_id: "w1",
    tabId: 2,
    tool_name: "click",
  })
  pendingToolCalls.set("p3", {
    resolve: (v) => {
      c = v
    },
    reject: () => {},
    timer: setTimeout(() => {}, 60_000),
    thread_id: "w2",
    tabId: 3,
    tool_name: "click",
  })
  const n = rejectPendingForThread("w1", "worker_cancel:w1")
  assert.equal(n, 2)
  assert.equal(a?.success, false)
  assert.equal(b?.success, false)
  assert.equal(c, null)
  assert.ok(pendingToolCalls.has("p3"))
  assert.equal(hasPendingForTab(3, "w2"), true)
  assert.equal(hasPendingForTab(1, "w1"), false)
  const n2 = rejectPendingForTab(3, "w2", "lease_expire")
  assert.equal(n2, 1)
  assert.equal((c as any)?.error, "lease_expire")
  clearPending()
})

test("late tool.result does not re-enter a timed-out call", () => {
  clearPending()
  const owner = mockWs({ id: "owner" })
  let resolved = 0
  pendingToolCalls.set("t-late", {
    resolve: () => {
      resolved++
    },
    reject: () => {},
    timer: setTimeout(() => {}, 60_000),
    thread_id: "w1",
    tabId: 4,
    timedOutInFlight: true,
    originWs: owner,
    tool_name: "click",
  })
  handleToolResult(
    { tool_call_id: "t-late", result: { success: true, data: { url: "https://example.test" } } },
    owner,
  )
  assert.equal(resolved, 0)
  assert.equal(pendingToolCalls.has("t-late"), false)
})

test("rejectPendingForThread drops a tombstone without resolving it", () => {
  clearPending()
  let resolved = 0
  pendingToolCalls.set("t-tomb", {
    resolve: () => {
      resolved++
    },
    reject: () => {},
    timer: setTimeout(() => {}, 60_000),
    thread_id: "w1",
    tabId: 4,
    timedOutInFlight: true,
    tool_name: "click",
  })
  const n = rejectPendingForThread("w1", "worker_cancel:w1")
  assert.equal(n, 1)
  assert.equal(resolved, 0)
  assert.equal(pendingToolCalls.has("t-tomb"), false)
})

test("bindToolForwardRuntime is callable (smoke)", () => {
  bindToolForwardRuntime({
    getTabUrlCache: () => new Map(),
    refreshTabUrlCache: () => {},
    getThreadManager: () => null,
  })
})
