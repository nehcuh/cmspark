import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import test, { type TestContext } from "node:test"
import { buildInterruptedDiskRow, replaceInterruptedFillerIfPresent } from "../src/llm/tool-batch-heal"
import { beginWorkerEffect, mayHaveExternalEffect, reconcileWorkerEffects, requireWorkerEffectsResolved,
  unconfirmedExternalEffectTools, workerEffectState } from "../src/orchestrator/worker-effects"
import { ThreadManager } from "../src/threads/thread-manager"
import { hasNoToolReply, withoutToolReply } from "../src/tool/delivery-outcome"

function fixture(t: TestContext, execution?: string) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cmspark-effect-receipts-"))
  const previous = process.env.CMSPARK_DATA_DIR
  process.env.CMSPARK_DATA_DIR = dir
  t.after(() => {
    if (previous === undefined) delete process.env.CMSPARK_DATA_DIR
    else process.env.CMSPARK_DATA_DIR = previous
    fs.rmSync(dir, { recursive: true, force: true })
  })
  const tm = new ThreadManager()
  const id = tm.create("fixture").id
  const worker = tm.update(id, { agent_role: "worker", ...(execution ? { last_run_execution_id: execution } : {}) })!
  const intent = (assistantId = "intent", tool = "host_write", owner = id) => tm.addMessage(id, {
    id: assistantId, thread_id: id, role: "assistant", content: "",
    ...(execution ? { execution_thread_id: owner, execution_id: execution } : {}),
    tool_calls: [{ id: "same-call", function: { name: tool, arguments: "{}" } }],
  })
  function receipt(result: Record<string, unknown>, disposition?: "acknowledged" | "unconfirmed", tool = "host_write") {
    return { thread_id: id, role: "tool" as const, content: JSON.stringify(result),
      ...(disposition ? { effect_receipt: disposition } : {}),
      tool_calls: [{ id: "same-call", tool_name: tool, result }] }
  }
  return { dir, tm, id, worker, intent, receipt }
}

test("an entered action cannot borrow a same-ID result from a later assistant or another execution", t => {
  const { tm, id, worker, intent, receipt } = fixture(t, "E")
  intent()
  beginWorkerEffect(tm, id, "E", "intent", "same-call", "host_write")
  intent("next-intent", "host_write", "a-different-owner")
  tm.addMessage(id, receipt({ success: true }, "acknowledged"))
  const reopened = new ThreadManager()
  assert.equal(reconcileWorkerEffects(reopened, reopened.get(id)!), "check_external")
  assert.deepEqual(unconfirmedExternalEffectTools(worker), ["host_write"])
  assert.throws(() => requireWorkerEffectsResolved(tm, worker), { code: "WORKER_EFFECT_REVIEW_REQUIRED" })
})

test("normal archived dispatch reply clears the marker in its existing index write and preserves fleet progress", t => {
  const { dir, tm, id, intent, receipt } = fixture(t, "E")
  intent()
  beginWorkerEffect(tm, id, "E", "intent", "same-call", "host_write")
  const indexFile = path.join(dir, "threads", "index.json")
  const rename = fs.renameSync
  let indexWrites = 0
  t.mock.method(fs, "renameSync", (from: fs.PathLike, to: fs.PathLike) => {
    if (String(to) === indexFile) indexWrites++
    return rename(from, to)
  })
  const row = tm.addMessage(id, receipt({ success: false, error: "peer refused" }, "acknowledged"))
  const recovered = new ThreadManager().get(id)!
  assert.equal(indexWrites, 1)
  assert.equal(workerEffectState(recovered), "clear")
  assert.equal(recovered.last_message_at, row.created_at)
  assert.equal(recovered.latest_tool, "host_write")
})

test("legacy untagged intent survives local timeout and a missing execution ID; a peer success or explicit refusal may settle it", t => {
  const { tm, id, worker, intent, receipt } = fixture(t)
  intent()
  tm.addMessage(id, receipt({ success: false, error: "Tool execution timeout (15000ms): host_write" }))
  assert.equal(reconcileWorkerEffects(tm, worker), "check_external")
  assert.equal(worker.worker_effects!.execution_id, "")
  assert.throws(() => requireWorkerEffectsResolved(tm, worker), { code: "WORKER_EFFECT_REVIEW_REQUIRED" })
  tm.addMessage(id, receipt({ success: false, error_code: "DANGER_DENIED_BY_USER" }))
  assert.equal(reconcileWorkerEffects(tm, worker), "clear")
})

test("replacing a healed tool row preserves local uncertainty and an I/O failure cannot settle it", t => {
  const { dir, tm, id, worker, intent, receipt } = fixture(t, "E")
  intent()
  beginWorkerEffect(tm, id, "E", "intent", "same-call", "host_write")
  const filler = buildInterruptedDiskRow(id, { id: "same-call", toolName: "host_write", args: "{}" })
  tm.addMessage(id, { ...filler, thread_id: id, role: "tool", content: filler.content! })
  assert.equal(reconcileWorkerEffects(tm, worker), "check_external")
  const nativeRename = fs.renameSync
  const fault = t.mock.method(fs, "renameSync", (from: fs.PathLike, to: fs.PathLike) => {
    if (String(to) === path.join(dir, "threads", id + ".json")) throw Error("simulated ENOSPC")
    return nativeRename(from, to)
  })
  assert.throws(() => replaceInterruptedFillerIfPresent(tm, id, "same-call", receipt({ success: true }, "acknowledged"), "intent"), /not persisted/)
  assert.equal(workerEffectState(worker), "check_external")
  fault.mock.restore()
  assert.equal(replaceInterruptedFillerIfPresent(tm, id, "same-call", receipt({ success: false, error: "peer gone" }, "unconfirmed"), "intent"), true)
  assert.equal(tm.getMessages(id).at(-1)!.effect_receipt, "unconfirmed")
  const restarted = new ThreadManager()
  assert.equal(reconcileWorkerEffects(restarted, restarted.get(id)!), "check_external")
})

test("recognized pure reads have no hold; private delivery provenance leaves the public result untouched", () => {
  for (const tool of ["host_read", "terminal_tail_read", "thread_recall", "get_page_text"]) assert.equal(mayHaveExternalEffect(tool), false)
  for (const tool of ["host_write", "unregistered_name", "workspace_glob", "mcp__unknown__read"]) assert.equal(mayHaveExternalEffect(tool), true)
  const result = withoutToolReply({ success: false, error: "disconnected" })
  assert.deepEqual(result, { success: false, error: "disconnected" })
  assert.equal(hasNoToolReply(result), true)
  assert.equal(hasNoToolReply(JSON.parse(JSON.stringify(result))), false)
})

test("malformed legacy tool arrays are isolated as history unavailable and the raw archive stays intact", t => {
  const { dir, tm, id, worker, intent } = fixture(t, "E")
  intent()
  const file = path.join(dir, "threads", id + ".json")
  for (const bad of [{ wrong: true }, [null]]) {
    const archive = JSON.parse(fs.readFileSync(file, "utf8"))
    archive.messages[0].tool_calls = bad
    const original = JSON.stringify(archive)
    fs.writeFileSync(file, original)
    assert.equal(reconcileWorkerEffects(tm, worker), "history_unavailable")
    assert.equal(fs.readFileSync(file, "utf8"), original)
  }
})
