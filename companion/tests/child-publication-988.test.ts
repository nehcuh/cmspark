import assert from "node:assert/strict"
import fs = require("node:fs")
import os = require("node:os")
import path = require("node:path")
import { spawnSync } from "node:child_process"
import { afterEach, beforeEach, test } from "node:test"
import { ThreadManager } from "../src/threads/thread-manager"
import { spawnWorkerThread } from "../src/orchestrator/spawn"
import { writeImageSidecar } from "../src/threads/image-sidecar"

let dir: string
let manager: ThreadManager
let sourceId: string
let sourceMessage: string
const previousDir = process.env.CMSPARK_DATA_DIR

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "cmspark-988-storage-"))
  process.env.CMSPARK_DATA_DIR = dir
  manager = new ThreadManager()
  sourceId = manager.create("source").id
  sourceMessage = manager.addMessage(sourceId, { thread_id: sourceId, role: "user", content: "original" }).id
})
afterEach(() => {
  if (previousDir === undefined) delete process.env.CMSPARK_DATA_DIR
  else process.env.CMSPARK_DATA_DIR = previousDir
  fs.rmSync(dir, { recursive: true, force: true })
})

function files() {
  return fs.readdirSync(path.join(dir, "threads")).sort()
}

test("one fork request survives a lost response; a new request makes a distinct copy", () => {
  const a = manager.fork(sourceId, sourceMessage, "first", "operation1")
  const reopened = new ThreadManager()
  const replay = reopened.fork(sourceId, sourceMessage, "first", "operation1")
  assert.equal(replay.replay, true)
  assert.equal(replay.thread.id, a.thread.id)
  assert.deepEqual(replay.messages, a.messages)
  assert.throws(() => reopened.fork(sourceId, "other-cut", "first", "operation1"))
  const b = reopened.fork(sourceId, sourceMessage, "first", "operation2")
  assert.notEqual(b.thread.id, a.thread.id)
  assert.equal(reopened.list().length, 3)
})

test("a correlated fork whose cutoff has expired never copies later messages", () => {
  assert.throws(() => manager.fork(sourceId, "trimmed-message", "fork", "current-click"))
  assert.equal(manager.list().length, 1)
})

test("unreadable source history cannot create an empty fork", () => {
  fs.writeFileSync(path.join(dir, "threads", sourceId + ".json"), "invalid")
  const before = files()
  assert.throws(() => manager.fork(sourceId, sourceMessage))
  assert.deepEqual(files(), before)
  assert.equal(new ThreadManager().list().length, 1)
})

for (const point of ["attachment", "history", "index"]) {
  test("fork failure publishing " + point + " leaves only the unchanged source", t => {
    const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0])
    const image = manager.addMessage(sourceId, { thread_id: sourceId, role: "user", content: "image",
      attachments: [{ kind: "image", name: "image", mime: "image/png", sha256: "aa", bytes: png.length }] })
    assert.ok(writeImageSidecar(sourceId, image.id, 0, "image/png", png))
    const before = files()
    const original = manager.getMessages(sourceId)
    const rename = fs.renameSync
    t.mock.method(fs, "renameSync", (from: fs.PathLike, to: fs.PathLike) => {
      const target = String(to)
      const inject = point === "attachment" ? target.endsWith(".png") :
        point === "index" ? path.basename(target) === "index.json" : target.endsWith(".json") && path.basename(target) !== "index.json"
      if (inject) throw Object.assign(new Error("test failure"), { code: "ENOSPC" })
      rename(from, to)
    })
    assert.throws(() => manager.fork(sourceId, image.id))
    assert.deepEqual(files(), before)
    assert.equal(manager.list().length, 1)
    assert.equal(new ThreadManager().list().length, 1)
    assert.deepEqual(manager.getMessages(sourceId), original)
  })
}

test("a worker history write failure cannot publish an orphan or promote its parent", t => {
  const before = files()
  const parent = structuredClone(manager.get(sourceId))
  const rename = fs.renameSync
  const fail = t.mock.method(fs, "renameSync", (from: fs.PathLike, to: fs.PathLike) => {
    if (String(to).endsWith(".json") && path.basename(String(to)) !== "index.json") {
      throw Object.assign(new Error("full"), { code: "ENOSPC" })
    }
    rename(from, to)
  })
  assert.throws(() => spawnWorkerThread(manager, {parentThreadId: sourceId, userConfirmed:true}))
  assert.deepEqual(manager.get(sourceId), parent)
  assert.deepEqual(files(), before)
  fail.mock.restore()
  const retry = spawnWorkerThread(manager, { parentThreadId: sourceId, userConfirmed: true })
  assert.ok(retry.ok)
  const reopened = new ThreadManager()
  assert.equal(reopened.list().length, 2)
  assert.equal(reopened.get(retry.worker.id)?.parent_thread_id, sourceId)
  assert.equal(reopened.get(sourceId)?.agent_role, "orchestrator")
})

test("a failed index read at boot can never authorize a later stale write", () => {
  const file = path.join(dir, "threads", "index.json")
  const original = fs.readFileSync(file)
  fs.writeFileSync(file, "{")
  const degraded = new ThreadManager()
  assert.deepEqual(degraded.list(), [])
  fs.writeFileSync(file, original)
  assert.throws(() => degraded.create("stale"))
  assert.deepEqual(degraded.list(), [])
  assert.deepEqual(fs.readFileSync(file), original)
  assert.equal(new ThreadManager().list().length, 1)
})

for (const stage of ["before", "after"]) {
  test("owner recovery after process exit " + stage + " publishing the fork index", () => {
    const child = `
      const fs = require("node:fs")
      const path = require("node:path")
      const { ThreadManager } = require(process.argv[1])
      const manager = new ThreadManager()
      const rename = fs.renameSync
      fs.renameSync = function(from, to) {
        if (path.basename(to) === "index.json") {
          if (process.argv[4] === "before") process.exit(83)
          rename(from,to)
          process.exit(84)
        }
        return rename(from,to)
      }
      manager.fork(process.argv[2], process.argv[3], "copy", "operation1")
    `
    const modulePath = require.resolve("../src/threads/thread-manager")
    const loader = modulePath.endsWith(".ts") ? ["--import", require.resolve("tsx")] : []
    const result = spawnSync(process.execPath, [...loader, "-e", child, modulePath, sourceId, sourceMessage, stage], {
      env: process.env, encoding: "utf8",
    })
    assert.equal(result.status, stage === "before" ? 83 : 84, result.stderr)
    assert.ok(files().some(file => file.startsWith(".creating-")))
    const reopened = new ThreadManager()
    reopened.recoverPreparedThreads()
    assert.equal(files().some(file => file.startsWith(".creating-") || file.includes(".tmp-")), false)
    assert.equal(reopened.list().length, stage === "before" ? 1 : 2)
    assert.equal(files().filter(f => f.endsWith(".json") && f !== "index.json").length, reopened.list().length)
    const copy = reopened.fork(sourceId, sourceMessage, "copy", "operation1")
    assert.equal(copy.replay, stage === "after")
    assert.equal(copy.messages[0].content, "original")
    assert.equal(reopened.list().length, 2)
  })
}


test("after an ambiguous index rename, committed child files stay readable", t => {
  const rename = fs.renameSync
  t.mock.method(fs, "renameSync", (from: fs.PathLike, to: fs.PathLike) => {
    rename(from, to)
    if (path.basename(String(to)) === "index.json") throw new Error("lost commit acknowledgement")
  })
  const child = manager.fork(sourceId, sourceMessage, "branch", "op")
  const reopened = new ThreadManager()
  assert.equal(reopened.fork(sourceId, sourceMessage, "branch", "op").thread.id, child.thread.id)
  assert.equal(reopened.getMessages(child.thread.id)[0].content, "original")
})

test("approved dispatch survives restart without duplicating a child for the same planned attempt", () => {
  const spawn = (tm: ThreadManager, task: string) => spawnWorkerThread(tm, {
    parentThreadId: sourceId, userConfirmed: true, dispatchIdentity: ["plan", "p", task, 1],
  })
  const first = spawn(manager, "A")
  assert.ok(first.ok)
  const reopened = new ThreadManager()
  const replay = spawn(reopened, "A")
  assert.ok(!replay.ok)
  assert.ok(replay.error.includes(first.worker.id))
  const sibling = spawn(reopened, "B")
  assert.ok(sibling.ok)
  assert.notEqual(sibling.worker.id, first.worker.id)
  assert.equal(reopened.list().length, 3)
})
