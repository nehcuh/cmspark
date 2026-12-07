import test from "node:test"
import assert from "node:assert/strict"
import { agentReducer, initialState, type AgentState } from "../src/sidepanel/store/agentStore"
import { historySelectThreadId, threadHistoryFailure, threadHistoryRequest, threadHistoryRequestId } from "../src/utils/thread-history"
import type { Message } from "../src/sidepanel/types"

/** Same branches as useWebSocket thread.messages / error, and the chips ChatView renders. */
function applySelectionReply(state: AgentState, reply: Record<string, unknown>): AgentState {
  if (reply.type === "error") {
    const failure = threadHistoryFailure(reply)
    if (!failure) throw new Error("a thread.select error must stay on the history path")
    return agentReducer(state, { type: "HYDRATE_FAILED", threadId: failure.threadId, retryable: failure.retryable, recovery: failure.recovery, ...(failure.uncorrelated ? { uncorrelated: failure.uncorrelated } : {}) })
  }
  assert.equal(reply.type, "thread.messages")
  return agentReducer(state, {
    type: "SET_MESSAGES",
    threadId: String(reply.thread_id),
    messages: reply.messages as Message[],
  })
}

function viewing(content: string): AgentState {
  const selected = agentReducer(initialState, { type: "SET_ACTIVE_THREAD", threadId: "A" })
  return agentReducer(selected, {
    type: "SET_MESSAGES",
    threadId: "A",
    messages: [{ id: "m1", thread_id: "A", role: "user", content, created_at: "t" }],
  })
}

function visible(state: AgentState) {
  const processingLabel = state.processingStatus
  return {
    messages: state.messages.map(message => message.content),
    status: processingLabel,
    emptyState: state.messages.length === 0 && !state.hydrating && !processingLabel,
    historyLoadStatus: state.historyLoadStatus,
  }
}

test("a damaged history error keeps the open transcript and shows the recovery hint", () => {
  const before = viewing("already on screen")
  const reply = {
    type: "error",
    request_type: "thread.select",
    thread_id: "A",
    error_code: "THREAD_HISTORY_CORRUPT",
    error: "对话记录已损坏，无法打开。请改用其他对话；请勿删除本机数据目录。",
  }
  const next = applySelectionReply(before, reply)
  const shown = visible(next)
  assert.deepEqual(shown.messages, ["already on screen"])
  assert.equal(shown.status, reply.error)
  assert.equal(shown.emptyState, false)
  assert.equal(shown.historyLoadStatus, "failed")
  assert.equal(next.hydrating, false)
  assert.deepEqual(next.messagesByThreadId.A?.map(message => message.content), ["already on screen"])
  const restored = applySelectionReply(next, {
    type: "thread.messages",
    thread_id: "A",
    messages: [{ id: "m9", thread_id: "A", role: "user", content: "restored", created_at: "t9" }],
  })
  assert.equal(visible(restored).status, null)
  assert.deepEqual(visible(restored).messages, ["restored"])
})

test("an unreadable history error is not retried into a blank transcript", () => {
  const before = viewing("kept")
  const reply = {
    type: "error",
    request_type: "thread.select",
    thread_id: "A",
    error_code: "THREAD_HISTORY_UNREADABLE",
    error: "对话记录暂时无法读取。请稍后重试，或重启 Companion 后再打开。",
  }
  const once = applySelectionReply(before, reply)
  assert.equal(once.historyLoadStatus, "failed")
  assert.deepEqual(once.messages.map(message => message.content), ["kept"])
  assert.equal(visible(once).status, reply.error)
})

test("a normal empty transcript replaces the view and a normal body is shown", () => {
  const before = viewing("stale cache")
  const empty = applySelectionReply(before, { type: "thread.messages", thread_id: "A", messages: [] })
  assert.deepEqual(visible(empty), { messages: [], status: null, emptyState: true, historyLoadStatus: "ready" })
  const body = applySelectionReply(empty, {
    type: "thread.messages",
    thread_id: "A",
    messages: [{ id: "m2", thread_id: "A", role: "user", content: "saved line", created_at: "t2" }],
  })
  assert.deepEqual(visible(body).messages, ["saved line"])
  assert.equal(visible(body).emptyState, false)
  assert.equal(visible(body).status, null)
})

test("a versioned history request id names the thread and is forwarded intact", () => {
  assert.equal(historySelectThreadId("thread-select:A:attempt-1"), "A")
  assert.equal(historySelectThreadId("thread-select:A"), "A")
  assert.equal(threadHistoryRequest("A", "thread-select:A:attempt-1").id, "thread-select:A:attempt-1")
  assert.equal(threadHistoryRequest("A").id, "thread-select:A")
  assert.equal(threadHistoryRequest("A", "thread-select:B:1").id, "thread-select:A")
  const failure = threadHistoryFailure({ id: "thread-select:A:attempt-1", error: "Thread not found: A" })
  assert.equal(failure?.threadId, "A")
})

test("the request id stays unique per call on a host without crypto.randomUUID", () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "crypto")
  // The hosted-history closure has no crypto at all; nothing is kept between calls.
  Object.defineProperty(globalThis, "crypto", { value: {}, configurable: true, writable: true })
  try {
    const ids = Array.from({ length: 64 }, () => threadHistoryRequestId("A"))
    assert.equal(new Set(ids).size, ids.length)
    for (const id of ids) assert.equal(historySelectThreadId(id), "A")
  } finally {
    if (original) Object.defineProperty(globalThis, "crypto", original)
    else delete (globalThis as { crypto?: unknown }).crypto
  }
})

test("a history failure for another thread does not replace the open transcript", () => {
  const before = viewing("open")
  const failure = threadHistoryFailure({
    type: "error", request_type: "thread.select", thread_id: "B",
    error_code: "THREAD_HISTORY_MISSING", error: "对话记录文件缺失。请改用其他对话。",
  })!
  const next = agentReducer(before, { type: "HYDRATE_FAILED", ...failure })
  assert.equal(next, before)
})
