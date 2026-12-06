import assert from "node:assert/strict"
import test from "node:test"
import { mountPanel } from "./helpers/mount-sidepanel"

const forked = {
  type: "thread.forked",
  thread: { id: "branch-A", alias: "Branch A", created_at: "t", updated_at: "t" },
  messages: [{ id: "branch-message", thread_id: "branch-A", role: "user", content: "Forked A", created_at: "t" }],
}

function panelWithThreads() {
  const panel = mountPanel()
  panel.receive({ type: "thread.list", list_scope: "active", threads: ["A", "B"].map(id => ({
    id, alias: id, created_at: "t", updated_at: "t", pinned_tabs: [], active_skill_ids: [],
  })) })
  return panel
}

test("an owned A fork receipt selects and hydrates the branch exactly once", () => {
  const panel = panelWithThreads()
  panel.select("A")
  panel.fork("A", "operation-A")
  assert.deepEqual(panel.state().pendingThreadFork, {
    operationId: "operation-A", sourceThread: "A", selectionRevision: panel.state().activeThreadSelectionRevision,
  })
  assert.deepEqual(panel.requests.at(-1), { type: "thread.fork", thread_id: "A", operation_id: "operation-A", message_id: "A-message" })

  panel.receive(forked)

  assert.equal(panel.state().activeThreadId, "branch-A")
  assert.deepEqual(panel.state().messages.map(message => message.content), ["Forked A"])
  assert.equal(panel.state().pendingThreadFork, null)
  panel.receive({ ...forked, messages: [{ ...forked.messages[0], content: "Late duplicate" }] })
  assert.equal(panel.state().activeThreadId, "branch-A")
  assert.deepEqual(panel.state().messages.map(message => message.content), ["Forked A"])
})

test("a late A fork receipt cannot replace the already selected B transcript", () => {
  const panel = panelWithThreads()
  panel.select("A")
  panel.receive({ type: "thread.messages", thread_id: "A", messages: [
    { id: "msg-A", thread_id: "A", role: "user", content: "A before fork", created_at: "t" },
  ] })
  panel.fork("A", "operation-A")
  panel.select("B")
  panel.receive({ type: "thread.messages", thread_id: "B", messages: [
    { id: "msg-B", thread_id: "B", role: "user", content: "Keep B", created_at: "t" },
  ] })
  panel.receive({ type: "chat.token", thread_id: "B", content: "B streaming" })

  panel.receive(forked)

  assert.equal(panel.state().activeThreadId, "B")
  assert.deepEqual(panel.state().messages.map(message => message.content), ["Keep B"])
  assert.equal(panel.state().streamingContent, "B streaming")
  assert.equal(panel.state().threads.some(thread => thread.id === "branch-A"), true)
  assert.equal(panel.state().pendingThreadFork, null)
})

test("fork ownership is fenced even when the switch to B has not rendered yet", () => {
  const panel = panelWithThreads()
  panel.select("A")
  panel.fork("A", "operation-A")
  panel.select("B", false)
  panel.receive({ type: "thread.messages", thread_id: "B", messages: [
    { id: "msg-B", thread_id: "B", role: "user", content: "Queued B", created_at: "t" },
  ] })
  panel.receive({ type: "chat.token", thread_id: "B", content: "B still streaming" })

  panel.receive(forked)

  assert.equal(panel.state().activeThreadId, "B")
  assert.deepEqual(panel.state().messages.map(message => message.content), ["Queued B"])
  assert.equal(panel.state().streamingContent, "B still streaming")
})

test("switching away and back to A invalidates the old fork selection grant", () => {
  const panel = panelWithThreads()
  panel.select("A")
  panel.fork("A", "operation-A")
  panel.select("B")
  panel.select("A")

  panel.receive(forked)

  assert.equal(panel.state().activeThreadId, "A")
  assert.deepEqual(panel.state().messages, [])
  assert.equal(panel.state().threads.some(thread => thread.id === "branch-A"), true)
})

test("another fork receipt on the same source cannot consume the pending operation", () => {
  const panel = panelWithThreads()
  panel.select("A")
  panel.fork("A", "first")
  panel.fork("A", "second")
  panel.receive({ ...forked, operation_id: "first" })
  assert.equal(panel.state().activeThreadId, "A")
  assert.equal(panel.state().pendingThreadFork?.operationId, "second")
  panel.receive({ ...forked, operation_id: "second" })
  assert.equal(panel.state().activeThreadId, "branch-A")
})

test("only the requesting panel can surface a fork error in its source conversation", () => {
  const panel = panelWithThreads()
  panel.select("A")
  panel.fork("A", "latest")
  const error = { type: "error", request_type: "thread.fork", error: "无法创建分支", operation_id: "old" }
  panel.receive(error)
  assert.equal(panel.state().pendingThreadFork?.operationId, "latest")
  assert.deepEqual(panel.state().messages, [])
  panel.receive({ ...error, operation_id: "latest" })
  assert.equal(panel.state().pendingThreadFork, null)
  assert.equal(panel.state().messages.at(-1)?.thread_id, "A")
  assert.equal(panel.state().messages.at(-1)?.content, "无法创建分支")
})
