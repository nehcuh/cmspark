import test, { after, before } from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { ThreadManager as Manager } from "../src/threads/thread-manager"

const dir = mkdtempSync(join(tmpdir(), "cmspark-worker-988-"))
let ThreadManager: typeof import("../src/threads/thread-manager").ThreadManager
let board: typeof import("../src/board/service")
let fleet: typeof import("../src/orchestrator/fleet-continuity")
let stop: typeof import("../src/threads/stop-thread-work").stopThreadWork
const config = { base_url: "http://127.0.0.1:9", api_key: "", model_name: "inert", temperature: 0, context_window: 32768 }
const previous = process.env.CMSPARK_DATA_DIR
before(async () => {
  process.env.CMSPARK_DATA_DIR = dir
  await (await import("../src/config")).initDataDir()
  ThreadManager = (await import("../src/threads/thread-manager")).ThreadManager
  board = await import("../src/board/service")
  fleet = await import("../src/orchestrator/fleet-continuity")
  stop = (await import("../src/threads/stop-thread-work")).stopThreadWork
})
after(() => {
  if (previous === undefined) delete process.env.CMSPARK_DATA_DIR
  else process.env.CMSPARK_DATA_DIR = previous
  rmSync(dir, { recursive: true, force: true })
})
function fixture() {
  const tm = new ThreadManager(), parent = tm.create("owner"), worker = tm.create("child")
  tm.update(parent.id, { agent_role: "orchestrator", orchestrator_run_id: parent.id, last_run_execution_id: parent.id, board_mode: true })
  tm.update(worker.id, { agent_role: "worker", parent_thread_id: parent.id, orchestrator_run_id: parent.id })
  return { tm, parent, worker }
}
function settle(tm: Manager, id: string, execution: string, terminal: "error" | null = null) {
  tm.update(id, { last_run_execution_id: execution, last_run_settled_execution_id: execution, last_run_terminal: terminal, last_run_ended_at: new Date().toISOString() })
}
function report(tm: Manager, id: string, execution: string, claim: string) {
  return tm.addMessage(id, { thread_id: id, role: "assistant", execution_thread_id: id, execution_id: execution,
    content: JSON.stringify({ schema_version: 1, facts: [{ claim }] }) })
}
const file = (id: string) => join(dir, "threads", id + ".json")
function arm(tm: Manager, parent: string, worker: string) {
  fleet.armFleetFollowup(tm, parent, parent, [worker], config)
  assert.ok(fleet.chooseFleetFollowup(tm, parent, tm.get(parent)!.fleet_followup!.offer_id!, "wait"))
}
function tick(tm: Manager, log: { reads: string[]; sent: string[] }, now = 0,
  assess: typeof fleet.assessSettledFleet = async () => undefined) {
  return fleet.reconcileFleetFollowup(tm, { active: () => false, now: () => now,
    assess, send: frame => log.sent.push(frame.type),
    collect: (owner, id, current) => {
      log.reads.push(id)
      return board.collectWorkerHandback(tm, { workerId: id, callerThreadId: owner, sourceStillCurrent: current })
    } })
}
test("strict history distinguishes empty, missing, unreadable and truncated while ordinary history stays readable", () => {
  const { tm, worker } = fixture(), path = file(worker.id), backup = path + ".saved"
  assert.deepEqual(tm.readThreadHistory(worker.id), { ok: true, messages: [] })
  renameSync(path, backup)
  assert.deepEqual(tm.readThreadHistory(worker.id), { ok: false, reason: "missing" })
  mkdirSync(path)
  assert.deepEqual(tm.readThreadHistory(worker.id), { ok: false, reason: "unreadable" })
  rmSync(path, { recursive: true })
  writeFileSync(path, '{"messages":[')
  assert.deepEqual(tm.readThreadHistory(worker.id), { ok: false, reason: "corrupt" })
  assert.deepEqual(tm.getMessages(worker.id), [])
  renameSync(backup, path)
})
test("settled empty B cannot consume A; C has a single result and fact; copied and unverified histories stay readable", async () => {
  const { tm, parent, worker } = fixture(), id = worker.id
  settle(tm, id, "A")
  const a = report(tm, id, "A", "A_ONLY")
  settle(tm, id, "B", "error")
  const collect = (wid: string) => board.collectWorkerHandback(tm, { workerId: wid, callerThreadId: parent.id })
  const b = await collect(id)
  assert.equal(b.data?.last_assistant, null)
  assert.equal(b.data?.task_result?.source.execution_id, "B")
  assert.equal(b.data?.task_result?.status, "failed")
  assert.equal(tm.get(parent.id)?.mission_board?.facts.length ?? 0, 0)
  const fork = tm.fork(id, a.id)
  assert.equal(fork.messages[0].content, a.content)
  assert.equal(fork.messages[0].execution_id, undefined)
  tm.update(fork.thread.id, { agent_role: "worker", parent_thread_id: parent.id, orchestrator_run_id: parent.id })
  settle(tm, fork.thread.id, "A")
  assert.equal((await collect(fork.thread.id)).success, false)
  const copied = JSON.parse(readFileSync(file(fork.thread.id), "utf8"))
  copied.messages[0].execution_thread_id = id
  copied.messages[0].execution_id = "A"
  writeFileSync(file(fork.thread.id), JSON.stringify(copied))
  arm(tm, parent.id, fork.thread.id)
  const log = { reads: [] as string[], sent: [] as string[] }
  await tick(tm, log)
  assert.equal(tm.get(parent.id)?.fleet_followup?.read_failures?.[fork.thread.id].attempts, 3)
  assert.deepEqual(log.sent, [])
  assert.equal(tm.get(parent.id)?.mission_board?.facts.length ?? 0, 0)
  fleet.cancelFleetFollowup(tm, parent.id)
  settle(tm, id, "C")
  const c = report(tm, id, "C", "C_ONLY")
  const wrong = await board.collectWorkerHandback(tm, { workerId: id, callerThreadId: fork.thread.id })
  assert.equal(wrong.success, false)
  const actual = await collect(id)
  assert.equal(actual.data?.task_result?.source.message_id, c.id)
  assert.ok(actual.data?.task_result?.source.fingerprint)
  assert.ok((await collect(id)).success)
  assert.deepEqual(board.readBoard(tm, parent.id)?.facts.map(f => f.claim), ["C_ONLY"])
  const changed = JSON.parse(readFileSync(file(id), "utf8"))
  changed.messages.at(-1).content = changed.messages.at(-1).content.replace("C_ONLY", "REPLACED")
  writeFileSync(file(id), JSON.stringify(changed))
  assert.equal((await collect(id)).success, false)
  assert.deepEqual(board.readBoard(tm, parent.id)?.facts.map(f => f.claim), ["C_ONLY"])
})
test("failed reads survive restarts, respect the persisted budget and resume after manual collection", async () => {
  const { tm, parent, worker } = fixture()
  settle(tm, worker.id, "E")
  const row = report(tm, worker.id, "E", "recoverable")
  arm(tm, parent.id, worker.id)
  const path = file(worker.id), backup = path + ".saved"
  renameSync(path, backup)
  const log = { reads: [] as string[], sent: [] as string[] }
  for (const now of [0, 1000, 4000, 12000, 100000]) await tick(new ThreadManager(), log, now)
  const restored = new ThreadManager()
  assert.deepEqual(log.reads, [worker.id, worker.id, worker.id])
  assert.deepEqual(log.sent, [])
  assert.deepEqual(restored.get(parent.id)?.fleet_followup?.pending, [worker.id])
  assert.equal(restored.get(parent.id)?.cooperation_tasks?.[`browser:${worker.id}`], undefined)
  renameSync(backup, path)
  assert.ok((await board.collectWorkerHandback(restored, { workerId: worker.id, callerThreadId: parent.id })).success)
  await tick(restored, log, 100001)
  await tick(new ThreadManager(), log, 100002)
  assert.equal(restored.get(parent.id)?.fleet_followup, null)
  assert.deepEqual(log.reads, [worker.id, worker.id, worker.id])
  assert.deepEqual(log.sent, ["chat.assistant", "chat.done"])
  assert.equal(board.readBoard(restored, parent.id)?.facts.length, 1)
  assert.equal(restored.get(parent.id)?.cooperation_tasks?.[`browser:${worker.id}`].result.source.message_id, row.id)
})
test("stopThreadWork during queued Board commit invalidates in-flight and restored collection", async () => {
  const { tm, parent, worker } = fixture()
  settle(tm, worker.id, "E")
  report(tm, worker.id, "E", "cancelled")
  arm(tm, parent.id, worker.id)
  let entered!: () => void, release!: () => void
  const locked = new Promise<void>(resolve => { entered = resolve })
  const barrier = new Promise<void>(resolve => { release = resolve })
  const hold = tm.withThreadLock(parent.id, async () => { entered(); await barrier })
  await locked
  const log = { reads: [] as string[], sent: [] as string[] }
  const running = tick(tm, log)
  assert.deepEqual(log.reads, [worker.id])
  const stopped = stop(parent.id, { threadManager: tm, reason: "chat.abort" })
  release()
  await Promise.all([hold, running, stopped])
  const restored = new ThreadManager()
  await tick(restored, log)
  assert.deepEqual(log.reads, [worker.id])
  assert.deepEqual(log.sent, [])
  assert.equal(restored.get(parent.id)?.fleet_followup, null)
  assert.equal(restored.get(parent.id)?.mission_board?.facts.length ?? 0, 0)
  assert.equal(restored.get(parent.id)?.cooperation_tasks?.[`browser:${worker.id}`], undefined)
})
test("stop after Board commit preserves the fact and discards a late assessment across restart", async () => {
  const { tm, parent, worker } = fixture()
  settle(tm, worker.id, "E")
  report(tm, worker.id, "E", "committed before stop")
  arm(tm, parent.id, worker.id)
  const log = { reads: [] as string[], sent: [] as string[] }
  let factsAtStop: string[] | undefined
  await tick(tm, log, 0, async () => {
    factsAtStop = board.readBoard(tm, parent.id)?.facts.map(fact => fact.id)
    await stop(parent.id, { threadManager: tm, reason: "fleet.followup.stop" })
    return { decision: "finish", summary: "late assessment", release_worker_ids: [worker.id] }
  })
  assert.equal(factsAtStop?.length, 1)
  const restored = new ThreadManager()
  await tick(restored, log, 40000)
  assert.deepEqual(log.reads, [worker.id])
  assert.deepEqual(log.sent, [])
  assert.deepEqual(board.readBoard(restored, parent.id)?.facts.map(fact => fact.id), factsAtStop)
  assert.equal(restored.getMessages(parent.id).filter(m => m.role === "assistant").length, 0)
  assert.equal(restored.get(parent.id)?.fleet_followup, null)
  assert.deepEqual(restored.list().filter(t => t.parent_thread_id === parent.id).map(t => t.id), [worker.id])
  assert.equal(restored.get(worker.id)?.last_run_execution_id, "E")
  assert.ok(!restored.get(worker.id)?.worker_release && !restored.get(worker.id)?.worker_released_at)
})
for (const crash of ["board", "parent_note"] as const) test("resumes a committed " + crash + " without duplicating a fact or parent report", async () => {
  const { tm, parent, worker } = fixture()
  settle(tm, worker.id, "E")
  report(tm, worker.id, "E", "once")
  arm(tm, parent.id, worker.id)
  const update = tm.update.bind(tm)
  let fired = false
  tm.update = (id, patch) => {
    if (!fired && id === parent.id && (crash === "board" ? !!patch.cooperation_tasks : patch.fleet_followup === null)) {
      fired = true
      throw Error("simulated crash")
    }
    return update(id, patch)
  }
  const log = { reads: [] as string[], sent: [] as string[] }
  try { await tick(tm, log) } catch (e) { assert.match(String(e), /simulated crash/) }
  assert.equal(fired, true)
  assert.deepEqual(log.sent, [])
  const restored = new ThreadManager()
  await tick(restored, log, 30000)
  await tick(new ThreadManager(), log, 40000)
  assert.equal(restored.get(parent.id)?.fleet_followup, null)
  assert.equal(board.readBoard(restored, parent.id)?.facts.length, 1)
  assert.equal(restored.get(parent.id)?.cooperation_tasks?.[`browser:${worker.id}`].result.evidence.length, 1)
  assert.equal(restored.getMessages(parent.id).filter(m => m.content.includes("总结报告")).length, 1)
  assert.deepEqual(log.sent, crash === "board" ? ["chat.assistant", "chat.done"] : [])
})
test("external effect acknowledgement requires a worker, its review ID and a live panel gesture", async () => {
  const { tm, parent, worker } = fixture()
  const { handleFleetFollowupChoice } = await import("../src/message-router/handlers/fleet-followup")
  const { validateWsMessage } = await import("../src/ws/validate")
  const frame = { type: "fleet.followup.choose", action: "verify_external_effect" as const, user_gesture: true,
    thread_id: parent.id, worker_id: worker.id, offer_id: "a".repeat(64) }
  assert.ok(validateWsMessage(frame).valid)
  for (const change of [{ worker_id: "" }, { offer_id: "a".repeat(36) }, { user_gesture: false }]) {
    assert.equal(validateWsMessage({ ...frame, ...change }).valid, false)
  }
  for (const [surface, current] of [["tray", true], ["panel", false]] as const) {
    const reply = await handleFleetFollowupChoice(frame, tm, { surface, isCurrentSession: () => current })
    assert.equal(reply.type, "error")
  }
  assert.ok("followup_error" in await handleFleetFollowupChoice(frame, tm, { surface: "panel", isCurrentSession: () => true }))
  assert.equal(tm.get(worker.id)?.worker_external_effect_review_id, undefined)
})
test("the panel can re-read an exhausted worker and stop only its current follow-up", async () => {
  const { tm, parent, worker } = fixture(), path = file(worker.id)
  settle(tm, worker.id, "R")
  report(tm, worker.id, "R", "manual read")
  arm(tm, parent.id, worker.id)
  renameSync(path, path + ".saved")
  const log = { reads: [] as string[], sent: [] as string[] }
  for (const now of [0, 4000, 12000]) await tick(tm, log, now)
  const { handleFleetFollowupChoice } = await import("../src/message-router/handlers/fleet-followup")
  const { validateWsMessage } = await import("../src/ws/validate")
  const view = () => fleet.fleetFollowupView(tm, tm.get(parent.id)!)!
  const token = view().control_id
  assert.equal(view().retryable_reads, 1)
  const request = (action: "reread" | "stop", offer = token) => ({
    type: "fleet.followup.choose", thread_id: parent.id, offer_id: offer, action, user_gesture: true,
  })
  const session = { surface: "panel", isCurrentSession: () => true }
  assert.ok(validateWsMessage(request("reread")).valid)
  assert.equal((await handleFleetFollowupChoice(request("reread"), tm, { ...session, surface: "tray" })).type, "error")
  renameSync(path + ".saved", path)
  assert.equal((await handleFleetFollowupChoice(request("reread"), tm, session)).type, "fleet.status")
  assert.notEqual(view().control_id, token)
  assert.ok("followup_error" in await handleFleetFollowupChoice(request("stop"), tm, session))
  await tick(tm, log, 12001)
  assert.equal(log.reads.length, 4)
  assert.equal(tm.get(parent.id)?.fleet_followup, null)
  assert.equal(board.readBoard(tm, parent.id)?.facts.length, 1)
  assert.equal(tm.get(worker.id)?.last_run_execution_id, "R")
})
