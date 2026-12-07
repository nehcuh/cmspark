import test, { after, before } from "node:test"
import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { ThreadManager as Manager } from "../src/threads/thread-manager"
import { THREAD_HISTORY_SELECT_ERROR } from "../src/threads/thread-history-select"

const dir = mkdtempSync(join(tmpdir(), "cmspark-select-history-"))
const previous = process.env.CMSPARK_DATA_DIR
let ThreadManager: typeof import("../src/threads/thread-manager").ThreadManager
let handleMessage: typeof import("../src/message-router").handleMessage
const services = {
  skillEngine: { listKnowledgeFolders: () => [], getActiveForThread: () => [], list: () => [] },
  historyStore: { query: async () => [], record: async () => 0 },
} as any

before(async () => {
  process.env.CMSPARK_DATA_DIR = dir
  await (await import("../src/config")).initDataDir()
  ThreadManager = (await import("../src/threads/thread-manager")).ThreadManager
  handleMessage = (await import("../src/message-router")).handleMessage
})
after(() => {
  if (previous === undefined) delete process.env.CMSPARK_DATA_DIR
  else process.env.CMSPARK_DATA_DIR = previous
  rmSync(dir, { recursive: true, force: true })
})

function openThread(alias: string) {
  const threadManager = new ThreadManager()
  const thread = threadManager.create(alias)
  return { threadManager, thread, file: join(dir, "threads", thread.id + ".json") }
}
function select(threadManager: Manager, threadId: string) {
  return handleMessage({ type: "thread.select", thread_id: threadId }, { ...services, threadManager })
}

test("thread.select returns an empty transcript for a normal empty conversation", async () => {
  const { threadManager, thread } = openThread("empty")
  const reply = await select(threadManager, thread.id)
  assert.equal(reply.type, "thread.messages")
  assert.deepEqual(reply.messages, [])
  assert.equal(reply.thread_id, thread.id)
  assert.equal(reply.run_status, "idle")
})

test("thread.select returns the saved transcript for a normal conversation", async () => {
  const { threadManager, thread } = openThread("kept")
  threadManager.addMessage(thread.id, { thread_id: thread.id, role: "user", content: "saved line" })
  const reply = await select(threadManager, thread.id)
  assert.equal(reply.type, "thread.messages")
  assert.equal(reply.messages.length, 1)
  assert.equal(reply.messages[0].content, "saved line")
  assert.equal(reply.messages[0].role, "user")
})

for (const kind of ["corrupt", "unreadable", "missing"] as const) {
  test("thread.select reports " + kind + " history instead of an empty transcript", async () => {
    const { threadManager, thread, file } = openThread(kind)
    threadManager.addMessage(thread.id, { thread_id: thread.id, role: "user", content: "must not vanish" })
    if (kind === "corrupt") writeFileSync(file, "{\"messages\":[")
    else if (kind === "unreadable") { rmSync(file); mkdirSync(file) }
    else renameSync(file, file + ".saved")
    const reply = await select(threadManager, thread.id)
    assert.equal(reply.type, "error")
    assert.equal(reply.request_type, "thread.select")
    assert.equal(reply.thread_id, thread.id)
    assert.equal(reply.error_code, "THREAD_HISTORY_" + kind.toUpperCase())
    assert.equal(reply.error, THREAD_HISTORY_SELECT_ERROR[kind])
    assert.equal(reply.messages, undefined)
    assert.deepEqual(threadManager.getMessages(thread.id), [], "other readers keep the empty fallback")
  })
}
