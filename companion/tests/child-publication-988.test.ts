import assert from "node:assert/strict"
import fs = require("node:fs")
import os = require("node:os")
import path = require("node:path")
import { fork as forkProcess, spawnSync } from "node:child_process"
import { once } from "node:events"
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

test("an explicit fork cutoff cannot widen when it expires, with either client generation", () => {
  assert.throws(() => manager.fork(sourceId, "trimmed-message"))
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

test("two processes use the profile owner lock when replaying and creating sibling forks", { timeout: 30000 }, async t => {
  const program = path.join(dir, "writer.cjs")
  fs.writeFileSync(program, `
    const { acquireLock, releaseLock } = require(process.argv[2])
    const { ThreadManager } = require(process.argv[3])
    const [lock, source, message, operation] = process.argv.slice(4)
    async function start() {
      if (!await acquireLock(lock)) {
        process.send({ acquired: false }, () => process.disconnect())
        return
      }
      process.once("message", () => { releaseLock(lock); process.disconnect() })
      const manager = new ThreadManager()
      manager.recoverPreparedThreads()
      const result = manager.fork(source, message, "branch", operation)
      process.send({ acquired: true, id: result.thread.id, replay: result.replay, count: manager.list().length })
    }
    start().catch(err => { console.error(err); process.exit(1) })
  `)
  const lock = process.platform === "win32" ? "\\\\.\\pipe\\cmspark-988-" + path.basename(dir) : path.join(dir, "owner.sock")
  const tmPath = require.resolve("../src/threads/thread-manager")
  const execArgv = tmPath.endsWith(".ts") ? ["--import", require.resolve("tsx")] : []
  async function writer(operation: string) {
    const proc = forkProcess(program, [require.resolve("../src/daemon"), tmPath, lock, sourceId, sourceMessage, operation],
      { execArgv, stdio: ["ignore", "ignore", "inherit", "ipc"] })
    t.after(() => { if (proc.exitCode === null && proc.signalCode === null) proc.kill() })
    const exit = once(proc, "exit")
    const info = await Promise.race([once(proc, "message").then(([msg]) => msg),
      exit.then(([code]) => { throw new Error("writer exited before receipt: " + code) })])
    async function release() {
      proc.send("release")
      const [code] = await exit
      assert.equal(code, 0)
    }
    return { info, release, exit }
  }
  const owner = await writer("original")
  assert.ok(owner.info.acquired)
  const busy = await writer("sibling")
  assert.deepEqual(busy.info, { acquired: false })
  await busy.exit
  await owner.release()
  const replay = await writer("original")
  assert.deepEqual(replay.info, { acquired: true, id: owner.info.id, replay: true, count: 2 })
  await replay.release()
  const sibling = await writer("sibling")
  assert.equal(sibling.info.count, 3)
  assert.notEqual(sibling.info.id, owner.info.id)
  await sibling.release()
  const rows = new ThreadManager().list()
  assert.deepEqual(rows.map(row => row.id).sort(), [sourceId, owner.info.id, sibling.info.id].sort())
})

test("an append to an unreadable history preserves the previous bytes and index", () => {
  const history = path.join(dir, "threads", sourceId + ".json"), index = path.join(dir, "threads", "index.json")
  const before = fs.readFileSync(index)
  fs.writeFileSync(history, "{incomplete")
  assert.throws(() => manager.addMessage(sourceId, { thread_id: sourceId, role: "user", content: "next" }))
  assert.equal(fs.readFileSync(history, "utf8"), "{incomplete")
  assert.deepEqual(fs.readFileSync(index), before)
})

test("failed transcript replacement at the history cap keeps the referenced image", t => {
  const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0])
  const msg = manager.addMessage(sourceId, { thread_id: sourceId, role: "user", content: "first",
    attachments: [{ kind: "image", name: "old.png", mime: "image/png", sha256: "aa", bytes: png.length }] })
  const sidecar = writeImageSidecar(sourceId, msg.id, 0, "image/png", png)!
  const image = path.join(dir, "threads", sourceId + ".files", sidecar.rel)
  const history = path.join(dir, "threads", sourceId + ".json")
  const tail = Array.from({ length: 999 }, (_, i) => ({ id: "s" + i, thread_id: sourceId, role: "user", content: "later", created_at: msg.created_at }))
  fs.writeFileSync(history, JSON.stringify({ messages: [msg, ...tail] }))
  const rename = fs.renameSync
  const failure = t.mock.method(fs, "renameSync", (from: fs.PathLike, to: fs.PathLike) => {
    if (String(to) === history) throw Object.assign(new Error("full"), { code: "ENOSPC" })
    rename(from, to)
  })
  const append = () => manager.addMessage(sourceId, { thread_id: sourceId, role: "user", content: "last" })
  assert.throws(append)
  assert.deepEqual(fs.readFileSync(image), png)
  assert.equal(manager.getMessages(sourceId)[0].id, msg.id)
  failure.mock.restore()
  append()
  assert.equal(fs.existsSync(image), false)
  assert.equal(manager.getMessages(sourceId)[0].id, "s0")
})
