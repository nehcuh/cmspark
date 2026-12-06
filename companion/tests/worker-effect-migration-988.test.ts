import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import test, { type TestContext } from "node:test"
import { ThreadManager } from "../src/threads/thread-manager"
import { recoverWorkerEffects, type WorkerEffects } from "../src/orchestrator/worker-effects"

function oldWorkers(t: TestContext, size: number) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cmspark-worker-migration-"))
  const previousDir = process.env.CMSPARK_DATA_DIR
  process.env.CMSPARK_DATA_DIR = dir
  t.after(() => {
    if (previousDir === undefined) delete process.env.CMSPARK_DATA_DIR
    else process.env.CMSPARK_DATA_DIR = previousDir
    fs.rmSync(dir, { recursive: true, force: true })
  })
  const seed = new ThreadManager().create("legacy-worker")
  const file = path.join(dir, "threads", "index.json")
  const rows = Array.from({ length: size }, (_, i) => {
    const id = "legacy-" + i
    const epoch = "execution-" + i
    const messages = i === 0 ? [{ id: "assistant-before-crash", role: "assistant", thread_id: id, content: "",
      created_at: seed.created_at, execution_id: epoch, execution_thread_id: id,
      tool_calls: [{ id: "call-before-crash", type: "function", function: { name: "host_write", arguments: "{}" } }] }] : []
    if (i !== 1) fs.writeFileSync(path.join(dir, "threads", id + ".json"), JSON.stringify({ messages }))
    return { ...seed, id, agent_role: "worker", parent_thread_id: "owner", orchestrator_run_id: "run",
      last_run_execution_id: epoch, ...(i === 2 ? { trashed_at: seed.created_at } : {}) }
  })
  fs.writeFileSync(file, JSON.stringify({ threads: rows }))
  return { tm: new ThreadManager(), file }
}

test("512 legacy workers migrate with one durable index write; restarting reads only unresolved histories", t => {
  const { tm, file } = oldWorkers(t, 512)
  const reads = t.mock.method(tm, "readThreadHistory")
  const renames: number[] = []
  const rename = fs.renameSync
  t.mock.method(fs, "renameSync", (from: fs.PathLike, to: fs.PathLike) => {
    if (String(to) === file) renames.push(fs.statSync(from).size)
    return rename(from, to)
  })
  recoverWorkerEffects(tm)
  assert.equal(reads.mock.callCount(), 512)
  assert.deepEqual(renames, [fs.statSync(file).size])
  const reopened = new ThreadManager(), warmReads = t.mock.method(reopened, "readThreadHistory")
  const workers = reopened.list({ include_trashed: true })
  assert.equal(workers.filter(w => w.worker_effects?.status === "clear").length, 510)
  assert.equal(reopened.get("legacy-2")!.worker_effects?.status, "clear")
  assert.deepEqual(reopened.get("legacy-0")!.worker_effects, { thread_id: "legacy-0", execution_id: "execution-0",
    status: "check_external", calls: [{ assistant_id: "assistant-before-crash", call_id: "call-before-crash", tool: "host_write" }] })
  assert.equal(reopened.get("legacy-1")!.worker_effects?.status, "history_unavailable")
  recoverWorkerEffects(reopened)
  assert.deepEqual(warmReads.mock.calls.map(call => call.arguments[0]).sort(), ["legacy-0", "legacy-1"])
  assert.equal(renames.length, 1)
  t.diagnostic(`512 workers: cold ${reads.mock.callCount()} transcript reads, 1 index write / ${renames[0]} bytes; warm ${warmReads.mock.callCount()} reads, 0 writes`)
})

test("a failed index replacement leaves every migration entry unpublished and a retry recovers them together", t => {
  const { tm, file } = oldWorkers(t, 5)
  const prior = fs.readFileSync(file)
  const refs = tm.list({ include_trashed: true })
  const rename = fs.renameSync
  const fault = t.mock.method(fs, "renameSync", (from: fs.PathLike, to: fs.PathLike) => {
    if (String(to) === file) throw Object.assign(Error("simulated index write failure"), { code: "ENOSPC" })
    return rename(from, to)
  })
  assert.throws(() => recoverWorkerEffects(tm), /simulated index write failure/)
  assert.deepEqual(fs.readFileSync(file), prior)
  assert.ok(refs.every(row => !row.worker_effects && !tm.get(row.id)?.worker_effects))
  fault.mock.restore()
  recoverWorkerEffects(tm)
  assert.ok(refs.every(row => row.worker_effects && tm.get(row.id)?.worker_effects))
  assert.ok(new ThreadManager().list({ include_trashed: true }).every(row => row.worker_effects))
})

test("one stale execution or receipt rejects the entire migration, including corrections for earlier rows", t => {
  const { tm, file } = oldWorkers(t, 4)
  const updates: WorkerEffects[] = [0, 3].map(i => ({ thread_id: "legacy-" + i, execution_id: "execution-" + i, status: "clear", calls: [] }))
  const peer = new ThreadManager()
  peer.update("legacy-3", { last_run_execution_id: "replacement" })
  const disk = fs.readFileSync(file)
  assert.throws(() => tm.setWorkerEffectsBatch(updates), /changed on disk/)
  assert.deepEqual(fs.readFileSync(file), disk)
  assert.equal(tm.get("legacy-0")!.worker_effects, undefined)
  const fresh = new ThreadManager()
  peer.setWorkerEffects("legacy-3", { ...updates[1], execution_id: "replacement", status: "history_unavailable" })
  assert.throws(() => fresh.setWorkerEffectsBatch([updates[0], { ...updates[1], execution_id: "replacement" }]), /changed on disk/)
  assert.equal(new ThreadManager().get("legacy-3")!.worker_effects?.status, "history_unavailable")
  assert.equal(new ThreadManager().get("legacy-0")!.worker_effects, undefined)
})

test("a receipt-only update preserves a peer's new held sibling, metadata, and deletion", t => {
  const { tm } = oldWorkers(t, 4)
  const peer = new ThreadManager()
  peer.create("new sibling", "peer-worker")
  peer.update("peer-worker", { agent_role: "worker", parent_thread_id: "owner", orchestrator_run_id: "run", last_run_execution_id: "peer-E" })
  const held: WorkerEffects = { thread_id: "peer-worker", execution_id: "peer-E", status: "check_external",
    calls: [{ assistant_id: "peer-A", call_id: "peer-C", tool: "host_write" }] }
  peer.setWorkerEffects("peer-worker", held)
  peer.update("legacy-0", { alias: "new target name" })
  peer.update("legacy-1", { alias: "new sibling name" })
  peer.delete("legacy-3")
  tm.setWorkerEffects("legacy-0", { thread_id: "legacy-0", execution_id: "execution-0", status: "clear", calls: [] })
  tm.update("legacy-2", { alias: "ordinary metadata after migration" })
  for (const view of [tm, new ThreadManager()]) {
    assert.deepEqual(view.get("peer-worker")?.worker_effects, held)
    assert.equal(view.get("legacy-3"), undefined)
    assert.equal(view.get("legacy-0")?.alias, "new target name")
    assert.equal(view.get("legacy-1")?.alias, "new sibling name")
  }
  const stale = new ThreadManager()
  tm.delete("legacy-0")
  assert.throws(() => stale.setWorkerEffects("legacy-0", { thread_id: "legacy-0", execution_id: "execution-0", status: "history_unavailable", calls: [] }), /changed on disk/)
  assert.equal(new ThreadManager().get("legacy-0"), undefined)
})
