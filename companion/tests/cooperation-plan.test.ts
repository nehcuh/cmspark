import test, { before, after } from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { spawnSync } from "node:child_process"
import { WebSocket } from "ws"
import type { CooperationPlan } from "../src/orchestrator/cooperation-plan"

const root = mkdtempSync(join(tmpdir(), "cmspark-plan-contract-"))
const previousDataDir = process.env.CMSPARK_DATA_DIR
process.env.CMSPARK_DATA_DIR = root
let ThreadManager: typeof import("../src/threads/thread-manager").ThreadManager
let dispatch: typeof import("../src/tool/companion-dispatch")
let policy: typeof import("../src/security-policy").securityPolicy
let runtime: typeof import("../src/orchestrator/cooperation-plan")

before(async () => {
  await (await import("../src/config")).initDataDir()
  ThreadManager = (await import("../src/threads/thread-manager")).ThreadManager
  dispatch = await import("../src/tool/companion-dispatch")
  policy = (await import("../src/security-policy")).securityPolicy
  runtime = await import("../src/orchestrator/cooperation-plan")
})
after(() => {
  if (previousDataDir === undefined) delete process.env.CMSPARK_DATA_DIR
  else process.env.CMSPARK_DATA_DIR = previousDataDir
  rmSync(root, { recursive: true, force: true })
})

function setup() {
  const tm = new ThreadManager(), parent = tm.create("cooperation contract parent")
  const kicks: Array<{ threadId: string; message: string }> = []
  dispatch.bindCompanionDispatchRuntime({
    getThreadManager: () => tm, getSkillEngine: () => null as any,
    getCachedTabUrl: () => undefined, getTabUrlCache: () => new Map(), computerTaskAbort: new Map(),
    computerRateLimiter: async () => null as any, getComputerRateLimiterSingleton: () => null,
    securityConfirmations: {} as any, getComputerEstopEnsureOverride: () => null,
    rejectPendingForThread: () => 0, hasPendingForTab: () => false, rejectPendingForTab: () => 0,
  })
  const call = (name: string, params: Record<string, unknown> = {}) =>
    dispatch.executeCompanionTool(name, { ...params, __thread_id: parent.id }, undefined, {
      kickWorkerChat: row => { kicks.push(row) },
    })
  return { tm, parent, call, kicks }
}
type Context = ReturnType<typeof setup>
const task = (id: string, depends_on: string[] = [], criteria = ["coverage"]) => ({
  id, goal: `Investigate ${id}`, depends_on, required_tools: ["get_page_text"], input_refs: [`document:${id}`],
  criteria: criteria.map(id => ({ id, description: `Establish ${id}` })),
})
async function plan(c: Context, tasks = [task("a")]) {
  const r = await c.call("cooperation_plan", { tasks })
  assert.equal(r.success, true, r.error)
  return r.data.plan as ReturnType<typeof runtime.cooperationPlanSnapshot> & {}
}
function spawnParams(c: Context, p: CooperationPlan, taskId: string) {
  return { __thread_id: c.parent.id, plan_id: p.id, plan_task_id: taskId,
    plan_context_version: runtime.cooperationPlanSnapshot(c.tm, c.parent.id, () => false)!.tasks.find(t => t.id === taskId)!.context_version,
    plan_task_attempt: c.tm.get(c.parent.id)!.cooperation_plan!.tasks.find(t => t.id === taskId)!.attempts.length + 1,
    goal: p.tasks.find(t => t.id === taskId)!.goal, role_label: "researcher", tool_allow: ["get_page_text"] }
}
async function spawn(c: Context, p: CooperationPlan, taskId: string) {
  const params = spawnParams(c, p, taskId)
  const token = policy.issueTokenFor("spawn_worker", params).token
  return c.call("spawn_worker", { ...params, security_token: token })
}
async function finish(c: Context, workerId: string, terminal: string | null = null, content = "Report with source findings") {
  const execution = c.tm.get(workerId)?.last_run_execution_id ?? workerId
  c.tm.update(workerId, { last_run_execution_id: execution, last_run_settled_execution_id: execution })
  c.tm.addMessage(workerId, { thread_id: workerId, role: "assistant", execution_thread_id: workerId, execution_id: execution, content })
  c.tm.update(workerId, { last_run_ended_at: new Date().toISOString(), last_run_terminal: terminal as any })
  const read = await c.call("collect_handback", { worker_id: workerId })
  assert.ok(read.data?.task_result, JSON.stringify(read))
  return read.data.task_result as import("../src/orchestrator/cooperation-result").CooperationResult
}
async function review(c: Context, p: CooperationPlan, taskId: string, result: Awaited<ReturnType<typeof finish>>, passed = true, conflicts: string[] = []) {
  return c.call("cooperation_review", { plan_id: p.id, task_id: taskId, source_version: result.source.version,
    criteria: p.tasks.find(t => t.id === taskId)!.criteria.map(x => ({ id: x.id, passed,
      reason: passed ? "Report addresses the criterion" : "Report lacks the required coverage",
      refs: [`source:${result.source.version}`] })), conflicts })
}

test("real tools persist validated plans; reject cycles, duplicates, worker owners and budget reset", async () => {
  const c = setup()
  for (const tasks of [[task("a", ["missing"])], [task("a", ["b"]), task("b", ["a"])], [task("a"), task("a")]]) {
    assert.equal((await c.call("cooperation_plan", { tasks })).success, false)
    assert.equal(c.tm.get(c.parent.id)?.cooperation_plan, undefined)
  }
  const p = await plan(c, [task("a"), task("b", ["a"])])
  assert.deepEqual(p.ready_task_ids, ["a"])
  assert.equal((await c.call("cooperation_plan", { tasks: [task("new")] })).success, false)
  assert.equal(new ThreadManager().get(c.parent.id)?.cooperation_plan?.id, p.id)
  const worker = c.tm.create("unauthorized worker")
  c.tm.update(worker.id, { agent_role: "worker", parent_thread_id: c.parent.id })
  for (const name of ["cooperation_plan", "cooperation_review", "cooperation_status"]) {
    assert.equal((await dispatch.executeCompanionTool(name, { __thread_id: worker.id, tasks: [task("x")] })).success, false, name)
  }
})

test("normal completion does not release dependency until source-backed, conflict-free acceptance", async () => {
  const c = setup(), p = await plan(c, [task("a"), task("b", ["a"])])
  assert.equal((await spawn(c, p, "b")).success, false)
  assert.equal((await c.call("spawn_worker", spawnParams(c, p, "a"))).success, false, "no confirmation token")
  assert.equal((await spawn(c, p, "a")).success, true)
  const result = await finish(c, c.kicks[0].threadId)
  assert.equal(result.status, "completed")
  assert.equal((await spawn(c, p, "b")).success, false, "runtime completion is not acceptance")
  const fake = await c.call("cooperation_review", { plan_id: p.id, task_id: "a", source_version: result.source.version,
    criteria: [{ id: "coverage", passed: true, reason: "claimed", refs: ["evidence:invented"] }], conflicts: [] })
  assert.equal(fake.success, false)
  assert.equal((await review(c, p, "a", result, true, ["source totals disagree"])).success, true)
  assert.equal((await spawn(c, p, "b")).success, false, "unresolved conflict blocks dependents")
  const accepted = await review(c, p, "a", result)
  assert.equal(accepted.data.plan.semantic_truth_verified, false)
  assert.equal(accepted.data.plan.tasks[0].accepted, true)
  assert.equal((await spawn(c, p, "a")).success, false, "accepted checkpoint reused")
  assert.equal((await spawn(c, p, "b")).success, true)
})

test("replacement preserves accepted siblings, rejects late old reports and exhausts attempt budget", async () => {
  const c = setup(), p = await plan(c, [task("a"), task("sibling")])
  await spawn(c, p, "sibling")
  const siblingResult = await finish(c, c.kicks.at(-1)!.threadId)
  assert.equal((await review(c, p, "sibling", siblingResult)).success, true)
  const workers: string[] = []
  for (let attempt = 1; attempt <= 3; attempt++) {
    assert.equal((await spawn(c, p, "a")).success, true)
    const wid = c.kicks.at(-1)!.threadId; workers.push(wid)
    const result = await finish(c, wid)
    assert.equal((await review(c, p, "a", result, false)).success, true)
    assert.equal(c.tm.get(c.parent.id)!.cooperation_plan!.tasks[0].attempts.length, attempt)
  }
  const late = await c.call("collect_handback", { worker_id: workers[0] })
  assert.equal(late.success, false)
  assert.equal(late.error_code, "COOPERATION_STALE_ATTEMPT")
  assert.equal((await spawn(c, p, "a")).success, false)
  const status = await c.call("cooperation_status")
  assert.equal(status.data.plan.tasks[0].attempts_remaining, 0)
  assert.equal(status.data.plan.tasks[1].accepted, true)
  assert.equal(status.data.plan.tasks[1].attempts.length, 1)
})

test("duplicate dispatch cannot bind two attempts or start two workers", async () => {
  const c = setup(), p = await plan(c)
  const results = await Promise.all([spawn(c, p, "a"), spawn(c, p, "a")])
  assert.equal(results.filter(r => r.success).length, 1)
  assert.equal(c.kicks.length, 1)
  assert.equal(c.tm.get(c.parent.id)!.cooperation_plan!.tasks[0].attempts.length, 1)
  const children = c.tm.list().filter(t => t.parent_thread_id === c.parent.id)
  assert.equal(children.length, 1, "losing dispatch cleans up its speculative worker")
})

test("#837 late follow-up checkpoints only the current planned attempt", async () => {
  const c = setup(), p = await plan(c)
  assert.equal((await spawn(c, p, "a")).success, true)
  const oldWorker = c.kicks.at(-1)!.threadId
  await finish(c, oldWorker, "round_limit")
  assert.equal((await spawn(c, p, "a")).success, true)
  const workerId = c.kicks.at(-1)!.threadId
  c.tm.update(c.parent.id, { last_run_execution_id: "timeout-execution" })
  c.tm.update(workerId, { last_run_execution_id: "new-attempt" })
  const { armFleetFollowup, reconcileFleetFollowup } = await import("../src/orchestrator/fleet-continuity")
  const { collectWorkerHandback, resolveToolCallFromThreadMessages } = await import("../src/board")
  const active = () => false
  armFleetFollowup(c.tm, c.parent.id, "timeout-execution", [oldWorker, workerId], {
    base_url: "http://localhost:9999", api_key: "test", model_name: "test", temperature: 0, context_window: 32000,
  })
  c.tm.addMessage(oldWorker, { thread_id: oldWorker, role: "assistant", execution_thread_id: oldWorker, execution_id: c.tm.get(oldWorker)?.last_run_execution_id, content: "superseded late result" })
  c.tm.addMessage(workerId, { thread_id: workerId, role: "assistant", execution_thread_id: workerId, execution_id: c.tm.get(workerId)?.last_run_execution_id, content: "current late result" })
  c.tm.update(workerId, { last_run_settled_execution_id: "new-attempt", last_run_ended_at: new Date().toISOString() })
  const collected: string[] = []
  await reconcileFleetFollowup(c.tm, { active, send: () => {}, assess: async () => undefined,
    collect: (parentId, id, current) => {
      collected.push(id)
      return collectWorkerHandback(c.tm, { workerId: id, callerThreadId: parentId, isThreadLlmActive: active,
        sourceStillCurrent: current, resolveToolCall: resolveToolCallFromThreadMessages(c.tm, id, parentId) })
    },
  })
  assert.deepEqual(collected, [workerId])
  const attempt = c.tm.get(c.parent.id)?.cooperation_plan?.tasks[0].attempts.at(-1)
  assert.equal(attempt?.result?.summary, "current late result")
  assert.doesNotMatch(c.tm.getMessages(c.parent.id).at(-1)?.content ?? "", /superseded late result/)
})

test("confirmation for a previous attempt cannot authorize its replacement", async () => {
  const c = setup(), p = await plan(c)
  const originalParams = spawnParams(c, p, "a")
  const staleApproval = policy.issueTokenFor("spawn_worker", originalParams).token
  assert.equal((await spawn(c, p, "a")).success, true)
  await finish(c, c.kicks[0].threadId, "error")
  const replay = await c.call("spawn_worker", { ...originalParams, security_token: staleApproval })
  assert.equal(replay.success, false)
  assert.equal(c.kicks.length, 1)
  assert.equal((await spawn(c, p, "a")).success, true, "fresh approval permits the next attempt")
  assert.equal(c.kicks.length, 2)
})

test("cancelled, security-stopped and paused workers cannot be silently replaced", async () => {
  for (const terminal of ["aborted", "security_halt", "paused"]) {
    const c = setup(), p = await plan(c)
    await spawn(c, p, "a")
    const wid = c.kicks[0].threadId
    if (terminal === "paused") c.tm.update(wid, { paused: true })
    else await finish(c, wid, terminal)
    assert.equal((await spawn(c, p, "a")).success, false, terminal)
    assert.equal(c.kicks.length, 1)
  }
})

test("fresh process reload exposes interrupted work without running it and retains accepted checkpoints", async () => {
  const c = setup(), p = await plan(c, [task("accepted"), task("unfinished")])
  await spawn(c, p, "accepted")
  const result = await finish(c, c.kicks.at(-1)!.threadId)
  await review(c, p, "accepted", result)
  await spawn(c, p, "unfinished")
  const modulePath = require.resolve("../src/orchestrator/cooperation-plan")
  const managerPath = require.resolve("../src/threads/thread-manager")
  const script = `const {ThreadManager}=require(${JSON.stringify(managerPath)}); const {cooperationPlanSnapshot}=require(${JSON.stringify(modulePath)}); const snapshot=cooperationPlanSnapshot(new ThreadManager(),${JSON.stringify(c.parent.id)},()=>false); console.log(JSON.stringify(snapshot))`
  const child = spawnSync(process.execPath, ["-e", script], { env: { ...process.env, CMSPARK_DATA_DIR: root }, encoding: "utf8" })
  assert.equal(child.status, 0, child.stderr)
  const snapshot = JSON.parse(child.stdout.trim().split("\n").at(-1)!)
  assert.equal(snapshot.tasks[0].accepted, true)
  assert.equal(snapshot.tasks[1].runtime_status, "interrupted")
  assert.equal(snapshot.automatic_dispatch, false)
  assert.equal(snapshot.tasks[1].attempts.length, 1)
  assert.equal(c.kicks.length, 2)
})

test("acceptance becomes invalid when an already accepted worker produces a newer report", async () => {
  const c = setup(), p = await plan(c, [task("a"), task("b", ["a"])])
  await spawn(c, p, "a")
  const wid = c.kicks[0].threadId, first = await finish(c, wid)
  await review(c, p, "a", first)
  const second = await finish(c, wid, null, "Corrected report contradicts the earlier total")
  assert.notEqual(second.source.version, first.source.version)
  assert.equal((await review(c, p, "a", first)).success, false, "stale source cannot be reviewed")
  assert.equal((await spawn(c, p, "b")).success, false)
})

test("uncollected rerun cannot reuse an earlier accepted dependency", async () => {
  const c = setup(), p = await plan(c, [task("a"), task("b", ["a"])])
  await spawn(c, p, "a")
  const wid = c.kicks[0].threadId, first = await finish(c, wid)
  await review(c, p, "a", first)
  c.tm.addMessage(wid, { thread_id: wid, role: "assistant", execution_thread_id: wid, execution_id: c.tm.get(wid)?.last_run_execution_id, content: "new contradictory report" })
  c.tm.update(wid, { last_run_ended_at: "newer-uncollected-run", last_run_terminal: null })
  assert.equal((await spawn(c, p, "b")).success, false, "source no longer matches acceptance")
  assert.equal((await c.call("cooperation_status")).data.plan.tasks[0].accepted, false)
})

test("capability mismatch and changed immutable goal never start a worker", async () => {
  const c = setup(), p = await plan(c)
  for (const change of [{ tool_allow: ["list_tabs"] }, { goal: "a different task" }]) {
    const params = { ...spawnParams(c, p, "a"), ...change }
    const token = policy.issueTokenFor("spawn_worker", params).token
    assert.equal((await c.call("spawn_worker", { ...params, security_token: token })).success, false)
  }
  assert.equal(c.kicks.length, 0)
  assert.equal(c.tm.get(c.parent.id)!.cooperation_plan!.tasks[0].attempts.length, 0)
})

async function approvalFixture(c: Context) {
  const { runL2ToolAdmission } = await import("../src/tool/l2-admission")
  const { SecurityConfirmationManager } = await import("../src/security-confirmation")
  const { tryParseToolArgs } = await import("../src/bridge/tool-schemas")
  const confirmations = new SecurityConfirmationManager()
  const previews: string[] = []
  const ws = { readyState: WebSocket.OPEN, send(raw: string) {
    const frame = JSON.parse(raw)
    if (frame.type !== "security.confirmation.request") return
    previews.push(frame.full_preview ?? frame.code_preview)
    queueMicrotask(() => confirmations.respondFrom(frame.confirmation_id, true, ws))
  } } as unknown as WebSocket
  const admit = (params: Record<string, unknown>, actingId: string | null = c.parent.id) => runL2ToolAdmission({
    toolName: "spawn_worker", finalParams: params, toolCallId: "planned-spawn", startedAt: Date.now(),
    ws, sessionId: "planned-spawn", actingThreadId: actingId ?? undefined, isOutboundMcpCall: false,
    logToolFinish() {}, securityConfirmations: confirmations, getThreadManager: () => c.tm,
    getCachedTabUrl: () => undefined, getDomainFromUrl: () => "",
    computerRateLimiter: async () => { throw Error("unexpected computer rate limit") },
    activeTrayConfirmsByWs: new WeakMap(), clients: new Set([ws]),
    wsAuthGet: () => ({ authenticated: true, surface: "panel", origin: "chrome-extension://planned-spawn" }),
  })
  return { admit, previews, tryParseToolArgs }
}

test("planned approval pins the default and restricted tool sets before a parent change", async () => {
  for (const restricted of [false, true]) {
    const c = setup(), p = await plan(c, [{ ...task("a"), required_tools: [] }])
    const { admit, previews } = await approvalFixture(c)
    if (restricted) c.tm.update(c.parent.id, { tool_whitelist: ["get_page_text", "list_tabs"] })
    const { tool_allow, ...params } = spawnParams(c, p, "a")
    const result = await admit({ ...params, tool_deny: ["list_tabs"] })
    assert.equal(result.ok, true)
    if (!result.ok) return
    const tools = result.finalParams.tool_allow
    assert.ok(Array.isArray(tools) && tools.includes("get_page_text"))
    assert.equal(tools.includes("list_tabs"), false)
    assert.equal(tools.includes("click"), !restricted)
    assert.ok(previews[0].includes(JSON.stringify(tools)))
    assert.match(previews[0], /document:a.*未指定版本/)
    assert.doesNotMatch(previews[0], /沿用默认范围/)
    c.tm.update(c.parent.id, { tool_whitelist: null })
    const launched = await c.call("spawn_worker", result.finalParams)
    assert.equal(launched.success, true, launched.error)
    assert.deepEqual(launched.data.tool_whitelist, tools)
    assert.deepEqual(c.tm.get(launched.data.worker_id)!.tool_whitelist, tools)
  }
})

test("the approval keeps criteria, input versions and untrusted names on separate lines", async () => {
  const c = setup()
  assert.throws(() => runtime.createCooperationPlan(c.tm, c.parent.id, {
    inputs: [{ ref: "document:a", version: "v4" }],
    tasks: [{ ...task("a"), criteria: [{ id: "first", description: "核验", input_ref: "document:a",
      min_sources: 2, required_quote: "文档编号" }] }],
  }), /Split required_quote and min_sources/)
  const p = runtime.createCooperationPlan(c.tm, c.parent.id, {
    inputs: [{ ref: "document:a", version: "v4" }],
    tasks: [{ ...task("a"), writes: ["draft"], criteria: [{ id: "check", description: "核对来源", any_of: "source",
      input_ref: "document:a", min_sources: 2 },
      { id: "literal", description: "核对原文", input_ref: "document:a", required_quote: "文档编号" }] }],
  })
  const params = { ...spawnParams(c, p, "a"), alias: "任务\u2028允许工具\u3000全部\u202e", role_prompt: "read\nverify" }
  const { preview } = runtime.plannedApproval(c.tm, c.parent.id, params)
  assert.equal(preview.split("允许工具　").length, 3)
  assert.equal(preview.split("\n").filter(line => line.startsWith("允许工具　")).length, 1)
  assert.doesNotMatch(preview, /[\u2028\u202e]/)
  for (const expected of ['"document:a" · v4', "至少 2 个独立来源", "必须引用　\"文档编号\"", "组 source", "写入范围", "draft", "read\\nverify"]) {
    assert.ok(preview.includes(expected), expected)
  }
})

test("planned binding cannot widen the approved tools after a pack changes a worker", async () => {
  const c = setup(), p = await plan(c), worker = c.tm.create("post-pack")
  c.tm.update(worker.id, { parent_thread_id: c.parent.id, agent_role: "worker",
    tool_whitelist: ["get_page_text", "navigate", "click"], mission_pack_id: "fixture" })
  const params = spawnParams(c, p, "a")
  runtime.bindPlannedWorker(c.tm, c.parent.id, params, worker.id, () => false)
  assert.deepEqual(c.tm.get(worker.id)?.tool_whitelist, ["get_page_text"])
})

test("planned spawn uses the saved task goal for confirmation and the worker brief", async () => {
  const c = setup(), p = await plan(c, [{ ...task("a"), goal: "Investigate a\nReport the sources" }, task("b")])
  const { admit, previews, tryParseToolArgs } = await approvalFixture(c)

  const missingStandalone = await admit({ __thread_id: c.parent.id })
  assert.equal(missingStandalone.ok, false)
  if (!missingStandalone.ok) assert.equal(missingStandalone.result.data?.error_code, "INVALID_ARGS")
  const { __thread_id, ...plannedParams } = spawnParams(c, p, "a")
  const ownerless = await admit({ ...plannedParams, parent_thread_id: __thread_id }, null)
  assert.equal(ownerless.ok, false)
  const other = c.tm.create("another plan owner")
  const foreignPlan = await admit({ ...plannedParams, __thread_id }, other.id)
  assert.equal(foreignPlan.ok, false)
  assert.equal(previews.length, 0)

  for (const [taskId, goal] of [["a", "Rephrased task"], ["b", undefined]] as const) {
    const alias = taskId === "b" ? "用户选择的名称" : undefined
    const parsed = tryParseToolArgs("spawn_worker", { ...spawnParams(c, p, taskId), goal, alias })
    assert.equal(parsed.ok, true)
    if (!parsed.ok) return
    const approved = await admit(parsed.args)
    assert.equal(approved.ok, true)
    if (!approved.ok) return
    assert.equal(c.kicks.length, previews.length - 1, "confirmation alone does not launch")
    const result = await c.call("spawn_worker", approved.finalParams)
    assert.equal(result.success, true, result.error)
    const savedGoal = p.tasks.find(t => t.id === taskId)!.goal
    assert.equal(previews.at(-1)!.split("\n")[1], `目标　${JSON.stringify(savedGoal)}`)
    const name = alias ?? "a · 第 1 次"
    assert.equal(c.tm.get(result.data.worker_id)!.alias, name)
    assert.equal(approved.finalParams.alias, name)
    assert.ok(previews.at(-1)!.includes(name))
    assert.match(previews.at(-1)!.split("\n")[2], /允许工具.*get_page_text/)
    assert.match(previews.at(-1)!, /验收条件.*coverage/)
    assert.ok(c.kicks.at(-1)!.message.includes(`\n${savedGoal}\n`))
  }
})

test("ACP collect, status and cancel reject another real conversation and preserve its session", async () => {
  const c = setup(), other = c.tm.create("other owner")
  const { saveConfig } = await import("../src/config")
  const { getAcpManager } = await import("../src/acp/manager")
  saveConfig({ acp: { enabled: true, servers: { contract: { enabled: true, command: process.execPath, policy: { profile: "review_readonly" } } } } } as any)
  const mgr = getAcpManager(), offered = mgr.propose({ threadId: other.id, agentId: "contract", goal: "review fixture", workspaceRoot: root })
  assert.equal(offered.ok, true)
  if (!offered.ok) return
  const sid = offered.session.session_id, before = offered.session.state
  for (const name of ["acp_collect_result", "acp_get_status", "acp_cancel_session"]) {
    const response = await c.call(name, { session_id: sid })
    assert.equal(response.success, false, name)
    assert.equal(response.error_code, "ACP_OWNER_MISMATCH", name)
    assert.equal(response.data, undefined, "no foreign session metadata")
  }
  assert.equal(mgr.getSession(sid)!.state, before)
  const own = await dispatch.executeCompanionTool("acp_get_status", { __thread_id: other.id, session_id: sid })
  assert.equal(own.success, true)
})

test("three failed terminal reports accept negative review, keep dependents blocked and recover only after confirmation", async () => {
  const c = setup(), p = await plan(c, [task("a"), task("b"), task("c"), task("dependent", ["a", "b", "c"])])
  for (const id of ["a", "b", "c"]) {
    const spawned = await spawn(c, p, id)
    assert.equal(spawned.success, true, spawned.error)
    const result = await finish(c, spawned.data.worker_id, "circuit_breaker")
    assert.equal(result.status, "failed")
    const rejected = await review(c, p, id, result, false)
    assert.equal(rejected.success, true, rejected.error)
    const current = rejected.data.plan.tasks.find((t: any) => t.id === id)
    assert.equal(current.accepted, false)
    assert.equal(current.runtime_status, "failed")
    assert.equal(current.attempts[0].result.status, "failed")
  }
  assert.equal((await spawn(c, p, "dependent")).success, false)
  const params = spawnParams(c, p, "a")
  assert.equal((await c.call("spawn_worker", params)).success, false)
  const recovered = await spawn(c, p, "a")
  assert.equal(recovered.success, true, recovered.error)
  const result = await finish(c, recovered.data.worker_id)
  assert.equal((await review(c, p, "a", result)).data.plan.tasks[0].accepted, true)
  assert.equal(new ThreadManager().get(c.parent.id)!.cooperation_plan!.tasks[0].attempts.length, 2)
  assert.equal((await spawn(c, p, "dependent")).success, false, "unaccepted siblings still block")
})

test("failed reviews retain positive, mixed, stale, unsettled, halted and paused refusals", async () => {
  const c = setup(), p = await plan(c, [task("a", [], ["coverage", "accuracy"])])
  const spawned = await spawn(c, p, "a"), wid = spawned.data.worker_id
  const result = await finish(c, wid, "error")
  assert.equal((await review(c, p, "a", result)).success, false)
  const input = { plan_id: p.id, task_id: "a", source_version: result.source.version,
    criteria: p.tasks[0].criteria.map((criterion, index) => ({ id: criterion.id, passed: index === 0,
      reason: "Recorded criterion judgment", refs: [`source:${result.source.version}`] })), conflicts: [] }
  assert.equal((await c.call("cooperation_review", input)).success, false)
  const negative = { ...input, criteria: input.criteria.map(criterion => ({ ...criterion, passed: false })) }
  assert.throws(() => runtime.reviewCooperationTask(c.tm, c.parent.id, negative, () => true), /terminal report/)
  assert.equal((await c.call("cooperation_review", { ...negative, source_version: "stale" })).success, false)
  assert.equal((await c.call("cooperation_review", { ...negative, criteria: negative.criteria.map(criterion => ({ ...criterion, refs: ["evidence:invented"] })) })).success, false)
  c.tm.update(wid, { last_run_execution_id: "new-execution", last_run_settled_execution_id: "older-execution" })
  assert.equal((await c.call("cooperation_review", negative)).success, false)
  for (const terminal of ["aborted", "security_halt", "paused"]) {
    const another = setup(), anotherPlan = await plan(another)
    const worker = (await spawn(another, anotherPlan, "a")).data.worker_id
    const collected = await finish(another, worker, terminal === "paused" ? "error" : terminal)
    if (terminal === "paused") another.tm.update(worker, { paused: true })
    assert.equal((await review(another, anotherPlan, "a", collected, false)).success, false, terminal)
    assert.equal((await spawn(another, anotherPlan, "a")).success, false, terminal)
  }
})

test("launch failure with a ready producer result cannot enter the failed negative-review path", async () => {
  const c = setup(), p = await plan(c)
  const params = spawnParams(c, p, "a")
  const spawned = await dispatch.executeCompanionTool("spawn_worker", { ...params, security_token: policy.issueTokenFor("spawn_worker", params).token }, undefined,
    { kickWorkerChat: () => { throw new Error("synthetic launch failure") } })
  assert.equal(spawned.success, false)
  assert.equal(spawned.error_code, "SPAWN_KICK_FAILED")
  const worker = c.tm.list().find(worker => worker.parent_thread_id === c.parent.id)!
  const read = await c.call("collect_handback", { worker_id: worker.id })
  assert.equal(read.data.task_result.status, "ready")
  assert.equal((await c.call("cooperation_status")).data.plan.tasks[0].runtime_status, "failed")
  assert.equal((await review(c, p, "a", read.data.task_result, false)).success, false)
})

test("planned recovery clamps all projections, repairs legacy cache metadata and preserves judgments on recollection", async () => {
  const c = setup(), p = await plan(c)
  for (let attempt = 1; attempt <= 3; attempt++) {
    const spawned = await spawn(c, p, "a")
    const result = await finish(c, spawned.data.worker_id, attempt === 3 ? null : "error")
    const judged = await review(c, p, "a", result, attempt === 3)
    assert.equal(judged.success, true, judged.error)
    const remaining = 3 - attempt
    assert.ok(result.recovery.budget_remaining <= remaining)
    for (const recorded of judged.data.plan.tasks[0].attempts) assert.ok(recorded.result.recovery.budget_remaining <= remaining)
    for (const recorded of judged.data.cooperation.tasks) assert.ok(recorded.recovery.budget_remaining <= remaining)
  }
  const parent = c.tm.get(c.parent.id)!, planned = parent.cooperation_plan!, current = planned.tasks[0].attempts.at(-1)!
  const read = await c.call("collect_handback", { worker_id: current.worker_id })
  const { browserTaskResult } = await import("../src/orchestrator/cooperation-result")
  const unbounded = browserTaskResult(c.tm.get(current.worker_id)!, read)
  assert.equal(unbounded.recovery.budget_remaining, 2, "legacy metadata comes from the real result producer")
  const decisions = structuredClone(planned.tasks[0].decisions)
  c.tm.update(c.parent.id, { cooperation_tasks: { ...parent.cooperation_tasks,
    [unbounded.task_id]: { ...parent.cooperation_tasks![unbounded.task_id], result: unbounded } },
    cooperation_plan: { ...planned, tasks: planned.tasks.map(task => ({ ...task, attempts: task.attempts.map(attempt =>
      attempt.worker_id === current.worker_id ? { ...attempt, result: unbounded } : attempt) })) } })
  const projected = await c.call("cooperation_status")
  assert.equal(projected.data.plan.tasks[0].attempts.at(-1).result.recovery.budget_remaining, 0)
  assert.equal(projected.data.cooperation.tasks.at(-1).recovery.budget_remaining, 0)
  const recollected = await c.call("collect_handback", { worker_id: current.worker_id })
  assert.equal(recollected.data.task_result.recovery.budget_remaining, 0)
  const reloaded = new ThreadManager().get(c.parent.id)!
  assert.equal(reloaded.cooperation_tasks![unbounded.task_id].result.recovery.budget_remaining, 0)
  assert.equal(reloaded.cooperation_plan!.tasks[0].attempts.at(-1)!.result!.recovery.budget_remaining, 0)
  assert.deepEqual(reloaded.cooperation_plan!.tasks[0].decisions, decisions)
  assert.equal((await c.call("cooperation_status")).data.plan.tasks[0].accepted, true)
})

test("exhausted planned failure recommends revision without changing resume or unplanned recovery", async () => {
  const c = setup(), p = await plan(c)
  let result!: Awaited<ReturnType<typeof finish>>
  for (let attempt = 1; attempt <= 3; attempt++) {
    const spawned = await spawn(c, p, "a")
    result = await finish(c, spawned.data.worker_id, "error")
    assert.equal((await review(c, p, "a", result, false)).success, true)
  }
  assert.equal(result.recovery.budget_remaining, 0)
  assert.equal(result.recovery.action, "revise_plan")
  assert.equal(result.recovery.automatic, false)
  assert.equal((await spawn(c, p, "a")).success, false)
  const workerId = result.source.thread_id
  const failures = structuredClone(c.tm.get(c.parent.id)!.cooperation_tasks![result.task_id].failure_versions)
  const decisions = structuredClone(c.tm.get(c.parent.id)!.cooperation_plan!.tasks[0].decisions)
  const repeated = await c.call("collect_handback", { worker_id: workerId })
  assert.equal(repeated.data.task_result.recovery.action, "revise_plan")
  assert.deepEqual(c.tm.get(c.parent.id)!.cooperation_tasks![result.task_id].failure_versions, failures)
  assert.deepEqual(c.tm.get(c.parent.id)!.cooperation_plan!.tasks[0].decisions, decisions)
  c.tm.update(workerId, { paused: true })
  const paused = await c.call("collect_handback", { worker_id: workerId })
  assert.equal(paused.data.task_result.recovery.action, "resume_after_confirmation")
  assert.equal(paused.data.task_result.recovery.requires_confirmation, true)
  assert.equal(paused.data.task_result.recovery.budget_remaining, 0)
  const { acpTaskResult, browserTaskResult } = await import("../src/orchestrator/cooperation-result")
  const acp = acpTaskResult({ session_id: "synthetic-unplanned", thread_id: c.parent.id, state: "closed", terminal_kind: "failed", partial: false } as any)
  assert.equal(runtime.clampPlannedRecovery(c.tm, c.parent.id, acp), acp)
  const unplannedWorker = c.tm.create("unplanned worker")
  c.tm.update(unplannedWorker.id, { parent_thread_id: c.parent.id, orchestrator_run_id: c.tm.get(c.parent.id)!.orchestrator_run_id, last_run_terminal: "error" })
  const unplanned = browserTaskResult(c.tm.get(unplannedWorker.id)!, {})
  assert.equal(runtime.clampPlannedRecovery(c.tm, c.parent.id, unplanned), unplanned)
})

test("same-report recovery key order does not write a checkpoint or disturb accepted siblings", async () => {
  const c = setup(), p = await plan(c, [task("a"), task("sibling")])
  const results = []
  for (const id of ["a", "sibling"]) {
    const worker = (await spawn(c, p, id)).data.worker_id
    const result = await finish(c, worker)
    assert.equal((await review(c, p, id, result)).success, true)
    results.push(result)
  }
  const before = structuredClone(c.tm.get(c.parent.id)!.cooperation_plan!)
  const result = results[0]
  // Reorder the real collect_handback producer's metadata, without inventing fields.
  const reordered = { ...result, recovery: Object.fromEntries(Object.entries(result.recovery).reverse()) as typeof result.recovery }
  assert.notEqual(JSON.stringify(result.recovery), JSON.stringify(reordered.recovery))
  const update = c.tm.update.bind(c.tm)
  let writes = 0
  c.tm.update = (id, patch) => {
    if (id === c.parent.id && patch.cooperation_plan) writes++
    return update(id, patch)
  }
  runtime.checkpointCooperationResult(c.tm, c.parent.id, reordered)
  assert.equal(writes, 0, "key order alone is not a semantic checkpoint change")
  assert.deepEqual(c.tm.get(c.parent.id)!.cooperation_plan, before)
  assert.deepEqual(new ThreadManager().get(c.parent.id)!.cooperation_plan, before)
  assert.ok((await c.call("cooperation_status")).data.plan.tasks.every((task: any) => task.accepted))
})

test("same-report recovery budget repair writes once and retains recorded judgments", async () => {
  const c = setup(), p = await plan(c)
  let current!: Awaited<ReturnType<typeof finish>>
  for (let attempt = 1; attempt <= 3; attempt++) {
    const worker = (await spawn(c, p, "a")).data.worker_id
    current = await finish(c, worker, attempt === 3 ? null : "error")
    await review(c, p, "a", current, attempt === 3)
  }
  const { browserTaskResult } = await import("../src/orchestrator/cooperation-result")
  const read = await c.call("collect_handback", { worker_id: current.source.thread_id })
  const legacy = browserTaskResult(c.tm.get(current.source.thread_id)!, read)
  assert.equal(legacy.recovery.budget_remaining, 2)
  assert.equal(current.recovery.budget_remaining, 0)
  const parent = c.tm.get(c.parent.id)!, before = structuredClone(parent.cooperation_plan!)
  c.tm.update(parent.id, { cooperation_plan: { ...before, tasks: before.tasks.map(task => ({ ...task,
    attempts: task.attempts.map(attempt => attempt.worker_id === current.source.thread_id ? { ...attempt, result: legacy } : attempt),
  })) } })
  const update = c.tm.update.bind(c.tm)
  let writes = 0
  c.tm.update = (id, patch) => {
    if (id === c.parent.id && patch.cooperation_plan) writes++
    return update(id, patch)
  }
  runtime.checkpointCooperationResult(c.tm, parent.id, current)
  assert.equal(writes, 1, "changed recovery must still reach disk")
  assert.deepEqual(new ThreadManager().get(parent.id)!.cooperation_plan, before)
  runtime.checkpointCooperationResult(c.tm, parent.id, current)
  assert.equal(writes, 1, "repaired metadata is idempotent")
})

test("live source ownership or run changes reject failed review and invalidate prior acceptance", async () => {
  for (const change of ["owner", "run"] as const) {
    for (const terminal of [null, "error"]) {
      const c = setup(), p = await plan(c, [task("a"), task("dependent", ["a"])])
      const workerId = (await spawn(c, p, "a")).data.worker_id
      const result = await finish(c, workerId, terminal)
      if (terminal === null) assert.equal((await review(c, p, "a", result)).data.plan.tasks[0].accepted, true)
      const foreign = c.tm.create("synthetic foreign owner")
      c.tm.update(workerId, change === "owner" ? { parent_thread_id: foreign.id } : { orchestrator_run_id: foreign.id })
      const refused = await review(c, p, "a", result, false)
      assert.equal(refused.success, false, `${change}/${terminal}`)
      assert.match(refused.error, /worker changed since collection/)
      const status = await c.call("cooperation_status")
      assert.equal(status.data.plan.tasks[0].accepted, false)
      assert.equal(status.data.plan.tasks[1].ready, false)
      assert.equal((await spawn(c, p, "dependent")).success, false)
    }
  }
})

for (const purge of [false, true]) test(`hard deletion cannot restore a revoked source (purge=${purge})`, async () => {
  const c = setup(), p = await plan(c, [task("a"), task("dependent", ["a"])])
  const workerId = (await spawn(c, p, "a")).data.worker_id
  const result = await finish(c, workerId)
  assert.equal((await review(c, p, "a", result)).data.plan.tasks[0].accepted, true)
  assert.ok(c.tm.deleteMessagesFrom(workerId, result.source.message_id!))
  assert.equal((await c.call("cooperation_status")).data.plan.tasks[0].accepted, false)
  if (purge) {
    c.tm.trash(workerId)
    assert.ok(c.tm.purgeExpiredTrash(0, new Date(Date.now() + 86400000)).includes(workerId))
  } else c.tm.delete(workerId)
  for (const tm of [c.tm, new ThreadManager()]) {
    const snapshot = runtime.cooperationPlanSnapshot(tm, c.parent.id, () => false)!
    assert.equal(snapshot.tasks[0].accepted, false)
    assert.equal(snapshot.tasks[1].ready, false)
  }
  assert.equal((await spawn(c, p, "dependent")).success, false)
})

test("removed accepted sources retain bounded checkpoints without promising raw history", async () => {
  const c = setup(), p = await plan(c, [task("a"), task("dependent", ["a"])])
  const workerId = (await spawn(c, p, "a")).data.worker_id
  const result = await finish(c, workerId)
  assert.equal((await review(c, p, "a", result)).data.plan.tasks[0].accepted, true)
  c.tm.delete(workerId)
  const status = await c.call("cooperation_status")
  assert.equal(status.data.plan.tasks[0].accepted, true)
  assert.equal(status.data.plan.tasks[1].ready, true)
  assert.equal(status.data.cooperation.tasks.find((record: any) => record.task_id === result.task_id).raw_report_available, false)
  assert.equal(runtime.cooperationPlanSnapshot(new ThreadManager(), c.parent.id, () => false)!.tasks[0].accepted, true)
  assert.equal((await spawn(c, p, "dependent")).success, true)
})

test("replacement completes only the missing criterion and reuses an unchanged owned earlier source", async () => {
  const c = setup(), p = await plan(c, [task("a", [], ["coverage", "accuracy"]), task("dependent", ["a"])])
  const firstWorker = (await spawn(c, p, "a")).data.worker_id
  const first = await finish(c, firstWorker, null, "Recorded coverage; accuracy still missing")
  const judged = await c.call("cooperation_review", { plan_id: p.id, task_id: "a", source_version: first.source.version,
    criteria: p.tasks[0].criteria.map(criterion => ({ id: criterion.id, passed: criterion.id === "coverage",
      reason: criterion.id === "coverage" ? "Coverage is established" : "Accuracy needs another source", refs: [`source:${first.source.version}`] })), conflicts: [] })
  assert.equal(judged.success, true, judged.error)
  assert.deepEqual(judged.data.plan.tasks[0].missing.map((criterion: any) => criterion.id), ["accuracy"])
  const replacement = await spawn(c, p, "a")
  assert.equal(replacement.success, true, replacement.error)
  assert.deepEqual(replacement.data.checkpoint.missing.map((criterion: any) => criterion.id), ["accuracy"])
  const brief = c.tm.getMessages(replacement.data.worker_id).find(message => message.role === "user")!.content
  const checkpoint = JSON.parse(brief.split("\n").find(line => line.includes('"remaining_criteria"'))!)
  assert.deepEqual(checkpoint.remaining_criteria.map((criterion: any) => criterion.id), ["accuracy"])
  const second = await finish(c, replacement.data.worker_id, null, "Recorded accuracy source for the remaining criterion")
  const accepted = await c.call("cooperation_review", { plan_id: p.id, task_id: "a", source_version: second.source.version,
    criteria: [{ id: "accuracy", passed: true, reason: "Accuracy is established by the replacement report", refs: [`source:${second.source.version}`] }], conflicts: [] })
  assert.equal(accepted.success, true, accepted.error)
  assert.equal(accepted.data.plan.tasks[0].accepted, true)
  assert.deepEqual(accepted.data.plan.tasks[0].missing, [])
  assert.equal(accepted.data.plan.tasks[1].ready, true)
  assert.equal(accepted.data.plan.tasks[0].decisions.find((decision: any) => decision.id === "coverage").source_version, first.source.version)
  assert.equal((await spawn(c, p, "dependent")).success, true)
})

test("an unresolved external operation fences collection, model retries and old approvals while an independent planned task can run", async t => {
  const c = setup(), p = await plan(c, [task("write"), task("independent")])
  const { buildFleetSnapshot } = await import("../src/orchestrator/fleet")
  const { verifyWorkerExternalEffect } = await import("../src/orchestrator/worker-external-effect")
  const { runL2ToolAdmission } = await import("../src/tool/l2-admission")
  const { SecurityConfirmationManager } = await import("../src/security-confirmation")
  const { superviseFleet, fleetRecovery } = await import("../src/orchestrator/fleet-supervision")
  const first = await spawn(c, p, "write")
  assert.equal(first.success, true, first.error)
  const id: string = first.data.worker_id
  const next = spawnParams(c, p, "write")
  const oldToken = policy.issueTokenFor("spawn_worker", next).token
  const entry = { assistant_id: "assistant-1", call_id: "write-1", tool: "host_write" }
  const effects = { status: "check_external" as const, execution_id: "worker-E", thread_id: id, calls: [entry] }
  c.tm.update(id, { last_run_execution_id: effects.execution_id })
  c.tm.setWorkerEffects(id, effects)
  const card = (tm = c.tm) => buildFleetSnapshot(tm).workers.find(row => row.id === id)!
  const collect = () => c.call("collect_handback", { worker_id: id })
  const oldBoard = JSON.stringify(c.tm.get(c.parent.id)!.mission_board)
  const observed = await collect()
  assert.equal(observed.error_code, "COOPERATION_EXTERNAL_EFFECT_UNCONFIRMED")
  assert.equal(observed.data.task_result.status, "external_effect_unconfirmed")
  assert.deepEqual(observed.data.task_result.external_effect_tools, ["host_write"])
  assert.equal(observed.data.task_result.recovery.action, "verify_external_effect")
  assert.equal(observed.data.last_assistant, null)
  assert.equal(JSON.stringify(c.tm.get(c.parent.id)!.mission_board), oldBoard)

  const history = t.mock.method(c.tm, "readThreadHistory", () => { throw Error("unexpected transcript read") })
  const messages = t.mock.method(c.tm, "getMessages", () => { throw Error("unexpected transcript read") })
  const offer = card().external_effect_review_id!
  assert.match(offer, /^[a-f0-9]{64}$/)
  assert.equal(card().task_status, "external_effect_unconfirmed")
  const reports = await superviseFleet({ tm: c.tm, parentId: c.parent.id, isActive: () => false,
    collect: async () => { throw Error("must not collect") } })
  assert.equal(reports[0].status, "external_effect_unconfirmed")
  assert.equal(reports[0].recovery, fleetRecovery("external_effect_unconfirmed"))
  assert.deepEqual(reports[0].external_effect_tools, ["host_write"])
  history.mock.restore()
  messages.mock.restore()

  const snapshot = (await c.call("cooperation_status")).data.plan
  assert.deepEqual(snapshot.ready_task_ids, ["independent"])
  assert.equal(snapshot.tasks[0].runtime_status, "external_effect_unconfirmed")
  assert.equal(snapshot.tasks[0].next_action, "verify_external_effect")
  for (const name of ["list_workers", "wait_workers", "get_worker_status"]) {
    const read = await c.call(name, { worker_id: id })
    const row = name === "get_worker_status" ? read.data : read.data.workers.find((w: { id: string }) => w.id === id)
    assert.equal(row.task_status, "external_effect_unconfirmed")
    assert.deepEqual(row.external_effect_tools, ["host_write"])
    assert.equal(row.external_effect_review_id, undefined)
  }
  const confirmations = new SecurityConfirmationManager()
  const previews: string[] = []
  const ws = { readyState: WebSocket.OPEN, send(raw: string) {
    const frame = JSON.parse(raw)
    if (frame.type !== "security.confirmation.request") return
    previews.push(frame.confirmation_id)
    queueMicrotask(() => confirmations.respondFrom(frame.confirmation_id, true, ws))
  } } as unknown as WebSocket
  const admit = (tool: string, params: Record<string, unknown>) => runL2ToolAdmission({
    toolName: tool, finalParams: params, toolCallId: "effect-retry", startedAt: Date.now(),
    ws, sessionId: "effect-retry", actingThreadId: c.parent.id, isOutboundMcpCall: false,
    logToolFinish() {}, securityConfirmations: confirmations, getThreadManager: () => c.tm,
    getCachedTabUrl: () => undefined, getDomainFromUrl: () => "", computerRateLimiter: async () => { throw Error("unexpected rate limit") },
    activeTrayConfirmsByWs: new WeakMap(), clients: new Set([ws]),
    wsAuthGet: () => ({ authenticated: true, surface: "panel", origin: "chrome-extension://external-effect-test" }),
  })
  for (const [name, params] of [["spawn_worker", next], ["spawn_worker", { goal: "different wording" }],
    ["spawn_expert_team", { ...next, plan_task_id: "independent" }]] as const) {
    const rejected = await admit(name, params)
    assert.equal(rejected.ok, false)
    if (!rejected.ok) assert.equal(rejected.result.error_code, "COOPERATION_EXTERNAL_EFFECT_UNCONFIRMED")
  }
  assert.deepEqual(previews, [])
  c.tm.trash(id)
  const trashed = await admit("spawn_worker", next)
  assert.equal(trashed.ok, false)
  if (!trashed.ok) assert.match(trashed.result.error, /回收站/)
  assert.deepEqual((await c.call("cooperation_status")).data.plan.ready_task_ids, ["independent"])
  assert.equal(verifyWorkerExternalEffect(c.tm, c.parent.id, id, offer), false)
  c.tm.restore(id)
  assert.equal((await spawn(c, p, "independent")).success, true)
  assert.equal(verifyWorkerExternalEffect(c.tm, "some-other-parent", id, offer), false)
  const failingSave = t.mock.method(c.tm, "update", (_workerId: string, patch: Parameters<typeof c.tm.update>[1]) => {
    Object.assign(c.tm.get(id)!, patch)
    throw Error("index save failed")
  })
  assert.throws(() => verifyWorkerExternalEffect(c.tm, c.parent.id, id, offer), /index save failed/)
  failingSave.mock.restore()
  assert.equal(card().external_effect_review_id, offer)
  assert.equal(verifyWorkerExternalEffect(c.tm, c.parent.id, id, offer), true)
  assert.equal(card(new ThreadManager()).task_status, "external_effect_reviewed")
  assert.equal(verifyWorkerExternalEffect(c.tm, c.parent.id, id, offer), false)
  assert.equal(card().task_status, "external_effect_reviewed")
  assert.equal(card().external_effect_review_id, undefined)
  assert.equal((await collect()).data.task_result.status, "external_effect_reviewed")
  assert.deepEqual((await c.call("cooperation_status")).data.plan.ready_task_ids, ["write"])
  assert.equal((await c.call("spawn_worker", { ...next, security_token: oldToken })).success, false)

  c.tm.setWorkerEffects(id, { ...effects, calls: [{ ...entry, call_id: "write-2" }] })
  assert.equal(verifyWorkerExternalEffect(c.tm, c.parent.id, id, offer), false)
  assert.equal(card().task_status, "external_effect_unconfirmed")
  assert.equal(verifyWorkerExternalEffect(c.tm, c.parent.id, id, card().external_effect_review_id!), true)
  const afterCheck = await admit("spawn_worker", next)
  assert.equal(afterCheck.ok, true)
  if (!afterCheck.ok) return
  assert.equal(previews.length, 1)
  assert.equal((await c.call("spawn_worker", afterCheck.finalParams)).success, true)
  assert.equal((await c.call("spawn_worker", afterCheck.finalParams)).success, false)
  assert.equal(c.kicks.length, 3)
})

test("durable fleet follow-up names the unresolved tool without collecting its old report or offering automatic replacement", async () => {
  const c = setup(), p = await plan(c)
  const id: string = (await spawn(c, p, "a")).data.worker_id
  const { armFleetFollowup, chooseFleetFollowup, reconcileFleetFollowup } = await import("../src/orchestrator/fleet-continuity")
  const { getConfig } = await import("../src/config")
  c.tm.update(c.parent.id, { last_run_execution_id: "parent-run" })
  c.tm.update(id, { last_run_execution_id: "interrupted-run" })
  c.tm.setWorkerEffects(id, { thread_id: id, execution_id: "interrupted-run",
    status: "check_external", calls: [{ assistant_id: "A", call_id: "W", tool: "host_write" }] })
  armFleetFollowup(c.tm, c.parent.id, "parent-run", [id], getConfig().llm)
  assert.ok(chooseFleetFollowup(c.tm, c.parent.id, c.tm.get(c.parent.id)!.fleet_followup!.offer_id!, "wait"))
  const restored = new ThreadManager()
  let collections = 0, assessments = 0
  await reconcileFleetFollowup(restored, { active: () => false, collect: async () => { collections++ },
    assess: async () => { assessments++; return { decision: "finish", summary: "incorrectly finished", release_worker_ids: [id] } },
    send() {} })
  const note = restored.getMessages(c.parent.id).at(-1)?.content
  assert.match(note ?? "", /外部操作结果待核对/)
  assert.match(note ?? "", /host_write/)
  assert.match(note ?? "", /核对目标系统/)
  assert.doesNotMatch(note ?? "", /incorrectly finished|需要补派时/)
  assert.equal(collections, 0)
  assert.equal(assessments, 0)
  assert.equal(restored.get(id)?.worker_release, undefined)
})

test("normal checkpoint entry ignores recovery key order, keeps decisions, and still persists real changes", async () => {
  const { readFileSync } = await import("node:fs")
  const { createHash } = await import("node:crypto")
  const { recordCooperationResult } = await import("../src/orchestrator/cooperation-state")
  const c = setup(), p = await plan(c, [task("a"), task("sibling")])
  const results = []
  for (const id of ["a", "sibling"]) {
    const worker = (await spawn(c, p, id)).data.worker_id
    const result = await finish(c, worker)
    assert.equal((await review(c, p, id, result)).success, true)
    results.push(result)
  }
  const result = results[0]
  const indexPath = join(root, "threads", "index.json")
  const digest = () => createHash("sha256").update(readFileSync(indexPath)).digest("hex")
  const decisions = () => c.tm.get(c.parent.id)!.cooperation_plan!.tasks.map(task => task.decisions)
  const beforeDecisions = structuredClone(decisions())
  assert.ok(beforeDecisions.every(rows => rows.length === 1))

  const planted = structuredClone(c.tm.get(c.parent.id)!.cooperation_plan!)
  const stored = planted.tasks[0].attempts.at(-1)!.result!
  const originalKeys = Object.keys(stored.recovery)
  stored.recovery = Object.fromEntries(Object.entries(stored.recovery).reverse()) as typeof stored.recovery
  assert.notEqual(JSON.stringify(result.recovery), JSON.stringify(stored.recovery))
  c.tm.update(c.parent.id, { cooperation_plan: planted })
  const loaded = new ThreadManager().get(c.parent.id)!.cooperation_plan!.tasks[0].attempts.at(-1)!.result!.recovery
  assert.deepEqual(Object.keys(loaded), [...originalKeys].reverse())
  assert.equal(loaded.action, result.recovery.action)
  assert.equal(loaded.automatic, result.recovery.automatic)
  assert.equal(loaded.requires_confirmation, result.recovery.requires_confirmation)
  assert.equal(loaded.budget_remaining, result.recovery.budget_remaining)

  const update = c.tm.update.bind(c.tm)
  const seen = { rows: [] as string[][] }
  c.tm.update = (id, patch) => {
    if (id === c.parent.id) seen.rows.push(Object.keys(patch))
    return update(id, patch)
  }
  const take = () => {
    const rows = seen.rows.slice()
    seen.rows = []
    return rows
  }
  const unchanged = digest()
  const reordered = { ...result, recovery: Object.fromEntries(Object.entries(result.recovery).reverse()) as typeof result.recovery }
  recordCooperationResult(c.tm, c.parent.id, reordered)
  recordCooperationResult(c.tm, c.parent.id, result)
  assert.deepEqual(take(), [])
  assert.equal(digest(), unchanged)
  assert.deepEqual(decisions(), beforeDecisions)
  const keptOrder = new ThreadManager().get(c.parent.id)!.cooperation_plan!.tasks[0].attempts.at(-1)!.result!.recovery
  assert.deepEqual(Object.keys(keptOrder), [...originalKeys].reverse())

  const drifted = structuredClone(c.tm.get(c.parent.id)!.cooperation_plan!)
  drifted.tasks[0].attempts.at(-1)!.result!.recovery.budget_remaining = 0
  c.tm.update(c.parent.id, { cooperation_plan: drifted })
  take()
  const beforeRepair = digest()
  recordCooperationResult(c.tm, c.parent.id, result)
  assert.deepEqual(take(), [["cooperation_plan"]])
  assert.notEqual(digest(), beforeRepair)
  assert.equal(c.tm.get(c.parent.id)!.cooperation_plan!.tasks[0].attempts.at(-1)!.result!.recovery.budget_remaining, result.recovery.budget_remaining)
  assert.deepEqual(decisions(), beforeDecisions)
  const repaired = digest()
  recordCooperationResult(c.tm, c.parent.id, result)
  assert.deepEqual(take(), [])
  assert.equal(digest(), repaired)

  const replay = await c.call("collect_handback", { worker_id: result.source.thread_id })
  assert.equal(replay.success, true, JSON.stringify(replay))
  const replayWrites = take()
  assert.deepEqual(replayWrites.filter(keys => keys.includes("cooperation_plan") || keys.includes("cooperation_tasks")), [])
  assert.ok(replayWrites.every(keys => keys.length === 1 && keys[0] === "fleet_handback_epochs"), JSON.stringify(replayWrites))
  assert.deepEqual(decisions(), beforeDecisions)
  const replayAgain = await c.call("collect_handback", { worker_id: result.source.thread_id })
  assert.equal(replayAgain.success, true, JSON.stringify(replayAgain))
  const replayAgainWrites = take()
  assert.deepEqual(replayAgainWrites.filter(keys => keys.includes("cooperation_plan") || keys.includes("cooperation_tasks")), [])

  const ordered = { ...result, evidence: [{ id: "b", trust: "quoted" }, { id: "a", trust: "quoted" }], artifacts: ["z", "a"],
    source: { ...result.source, version: result.source.version + ":array-order" } }
  recordCooperationResult(c.tm, c.parent.id, ordered)
  assert.deepEqual(take().map(keys => keys[0]), ["cooperation_tasks", "cooperation_plan"])
  const saved = new ThreadManager().get(c.parent.id)!
  assert.deepEqual(saved.cooperation_tasks![ordered.task_id].result.evidence.map(item => item.id), ["b", "a"])
  assert.deepEqual(saved.cooperation_tasks![ordered.task_id].result.artifacts, ["z", "a"])
  assert.deepEqual(saved.cooperation_plan!.tasks[0].attempts.at(-1)!.result!.evidence.map(item => item.id), ["b", "a"])
  assert.deepEqual(saved.cooperation_plan!.tasks[0].attempts.at(-1)!.result!.artifacts, ["z", "a"])
  assert.deepEqual(saved.cooperation_plan!.tasks[1].decisions, beforeDecisions[1])
  const orderedDigest = digest()
  recordCooperationResult(c.tm, c.parent.id, ordered)
  assert.deepEqual(take(), [])
  assert.equal(digest(), orderedDigest)
})

test("acceptance is transitive, binds dependency evidence and preserves an unrelated sibling", async () => {
  const c = setup(), p = await plan(c, [task("release", ["merge"]), task("merge", ["read"]), task("read"), task("independent")])
  const reports = new Map<string, Awaited<ReturnType<typeof finish>>>()
  for (const id of ["read", "merge", "independent"]) {
    const launched = await spawn(c, p, id)
    assert.equal(launched.success, true, launched.error)
    const report = await finish(c, launched.data.worker_id)
    reports.set(id, report)
    assert.equal((await review(c, p, id, report)).success, true)
  }
  const mergeBrief = c.kicks[1].message
  assert.ok(mergeBrief.includes(reports.get("read")!.source.version))
  assert.doesNotMatch(mergeBrief, /Report with source findings|document:independent/)
  assert.deepEqual((await c.call("cooperation_status")).data.plan.ready_task_ids, ["release"])
  const corrected = await finish(c, c.kicks[0].threadId, null, "Revised source totals")
  const blocked = (await c.call("cooperation_status")).data.plan
  assert.deepEqual(blocked.ready_task_ids, [])
  assert.equal(blocked.tasks[1].accepted, false)
  assert.equal(blocked.tasks[3].accepted, true)
  assert.equal((await spawn(c, p, "release")).success, false)
  const updated = (await review(c, p, "read", corrected)).data.plan
  assert.deepEqual(updated.ready_task_ids, ["merge"], "a new upstream approval must not revive old downstream work")
  assert.equal(updated.tasks[1].inputs_stale, true)
  assert.equal(updated.tasks[1].attempts[0].result.summary, "")
  assert.equal((await review(c, p, "merge", reports.get("merge")!)).success, false)
  assert.equal((await c.call("collect_handback", { worker_id: c.kicks[1].threadId })).success, false)
  assert.equal((await spawn(c, p, "merge")).success, true)
  const merged = await finish(c, c.kicks.at(-1)!.threadId)
  const gate = (await review(c, p, "merge", merged)).data.plan
  assert.deepEqual(gate.ready_task_ids, ["release"])
  assert.equal(gate.tasks[3].attempts.length, 1)
})

test("an input revision changes only its consumers and their descendants, never resets budgets or authorizations", async () => {
  const c = setup()
  const r = await c.call("cooperation_plan", { inputs: [{ ref: "document:a", version: "v1" }],
    tasks: [task("a"), task("b", ["a"]), task("other")] })
  assert.equal(r.success, true, r.error)
  const p = r.data.plan
  const patch = { plan_id: p.id, expected_revision: 0,
    input_updates: [{ ref: "document:a", from_version: "v1", to_version: "v2" }] }
  const launch = await spawn(c, p, "a")
  assert.equal(launch.success, true, launch.error)
  assert.equal((await c.call("cooperation_plan", patch)).success, false, "an in-flight execution cannot be retargeted")
  const report = await finish(c, launch.data.worker_id)
  assert.equal((await review(c, p, "a", report)).success, true)
  const other = await spawn(c, p, "other")
  assert.equal((await review(c, p, "other", await finish(c, other.data.worker_id))).success, true)
  const ready = (await c.call("cooperation_status")).data.plan
  const old = { ...spawnParams(c, p, "b"), plan_context_version: ready.tasks[1].context_version }
  const token = policy.issueTokenFor("spawn_worker", old).token
  const changed = await c.call("cooperation_plan", patch)
  assert.equal(changed.success, true, changed.error)
  const next = changed.data.plan
  assert.equal(next.input_revision, 1)
  assert.deepEqual(next.ready_task_ids, ["a"])
  assert.equal(next.tasks[0].attempts_remaining, 2)
  assert.equal(next.tasks[2].accepted, true)
  assert.equal((await c.call("cooperation_plan", { ...patch, input_updates: [{ ...patch.input_updates[0], to_version: "v3" }] })).success, false)
  assert.equal((await c.call("cooperation_plan", { ...patch, tasks: [task("other")] })).success, false)
  const rerun = await spawn(c, p, "a")
  assert.equal(rerun.success, true, rerun.error)
  assert.ok(c.kicks.at(-1)!.message.includes('"version":"v2"'))
  assert.equal((await review(c, p, "a", await finish(c, rerun.data.worker_id))).success, true)
  assert.equal((await c.call("spawn_worker", { ...old, security_token: token })).success, false, "stale grant")
  assert.deepEqual((await c.call("cooperation_status")).data.plan.ready_task_ids, ["b"])
  assert.equal(c.kicks.length, 3)
})

test("ready windows and actual binding both enforce declared read/write ownership", async () => {
  const c = setup()
  const result = await c.call("cooperation_plan", { tasks: [
    { ...task("edit"), writes: ["document:read"] }, task("read"),
    { ...task("edit2"), writes: ["document:read"] }, task("safe"),
  ] })
  const p = result.data.plan
  assert.deepEqual(p.ready_task_ids, ["edit", "safe"])
  assert.equal((await spawn(c, p, "edit")).success, true)
  assert.equal((await spawn(c, p, "edit2")).success, false)
  assert.equal((await spawn(c, p, "read")).success, false)
  const live = (await c.call("cooperation_status")).data.plan
  assert.deepEqual(live.ready_task_ids, ["safe"])
  assert.deepEqual(live.tasks[1].resource_blockers, ["edit"])
  assert.equal((await spawn(c, p, "safe")).success, true)
  assert.equal(c.kicks.length, 2)
})

type Proof = { element?: boolean; version: string; locator?: string; primary?: string; quote?: string; relation?: "supports" | "refutes" | "unknown";
  raw?: string; tamper?: boolean; error?: boolean; foreign?: boolean; missing?: boolean; unavailable?: boolean; hidden?: boolean; id?: string }

async function evidencePlan(c: Context, min_sources = 1) {
  const result = await c.call("cooperation_plan", {
    objective: "Assess release independently against the active head",
    inputs: [{ ref: "document:tests", version: "head-v2" }],
    tasks: [task("business"), { ...task("tests"), criteria: [{ id: "coverage",
      description: "Current test report passes", input_ref: "document:tests", min_sources }] }, task("policy")],
  })
  assert.equal(result.success, true, result.error)
  return result.data.plan
}

async function reportEvidence(c: Context, p: CooperationPlan, proofs: Proof[]) {
  const params = { ...spawnParams(c, p, "tests"), tool_allow: ["get_page_text", "get_element_info"] }
  const r = await c.call("spawn_worker", { ...params, security_token: policy.issueTokenFor("spawn_worker", params).token })
  assert.equal(r.success, true, r.error)
  const workerId = r.data.worker_id, execution = workerId + "-run"
  c.tm.update(workerId, { last_run_execution_id: execution, last_run_settled_execution_id: execution })
  const { createToolResultMessage } = await import("../src/llm/tool-batch-heal")
  const evidence = proofs.map((proof, index) => {
    const locator = proof.locator ?? "record://TEST-128", primary = proof.primary ?? "TEST-128"
    const quote = proof.quote ?? "All requested tests passed"
    const id = proof.id ?? "read-" + index
    const call = { id, type: "function", function: { name: proof.element ? "get_element_info" : "get_page_text", arguments: "{}" } }
    if (!proof.missing) {
      c.tm.addMessage(workerId, { thread_id: workerId, role: "assistant", content: "",
        execution_id: proof.foreign ? "old-execution" : execution, execution_thread_id: workerId, tool_calls: [call] })
      const result = { success: !proof.error, data: {
        text: proof.raw ?? `${locator} ${proof.version} ${primary} ${quote}\nPRIVATE_PAGE_OUTSIDE_THE_QUOTE`,
        provenance: { capture_status: proof.unavailable ? "TARGET_CHANGED" : "eligible",
          target: { origin: "https://" + primary.toLowerCase() + ".test" } },
        ...(proof.hidden ? { password: "sensitive-credential" } : {}),
      } }
      const row = c.tm.addMessage(workerId, createToolResultMessage(workerId, call,
        proof.tamper ? { success: true, data: { text: "different bytes" } } : result))
      c.tm.rememberLiveToolResult(workerId, row.id, { tool_call_id: id, tool_name: call.function.name, result })
    }
    return { kind: "quote", value: quote, tool_call_id: id, observation: {
      criterion_id: "coverage", source_locator: locator, source_version: proof.version,
      provenance_group: primary, relation: proof.relation ?? "supports",
    } }
  })
  return finish(c, workerId, null, JSON.stringify({ schema_version: 1, facts: [{ claim: "Test status", evidence }] }))
}

async function reviewProof(c: Context, p: CooperationPlan, result: Awaited<ReturnType<typeof finish>>, refs?: string[]) {
  const ids = (result as any).observations?.map((o: any) => o.ref)
  const response = await c.call("cooperation_review", { plan_id: p.id, task_id: "tests", source_version: result.source.version,
    criteria: [{ id: "coverage", passed: true, reason: "Worker reported passing tests",
      refs: refs ?? (ids?.length ? ids : [`source:${result.source.version}`]) }], conflicts: [] })
  assert.equal(response.success, true, response.error)
  return response.data.plan
}

test("version-bound evidence rejects a green old build, rechecks only tests and survives restart", async () => {
  const c = setup(), p = await evidencePlan(c)
  for (const id of ["business", "policy"]) {
    const worker = await spawn(c, p, id)
    assert.ok((await review(c, p, id, await finish(c, worker.data.worker_id))).success)
  }
  const old = await reportEvidence(c, p, [{ version: "head-v1" }])
  const gap = await reviewProof(c, p, old)
  assert.equal(gap.accepted, false)
  assert.equal(gap.outcome, "needs_evidence")
  assert.deepEqual(gap.ready_task_ids, ["tests"])
  assert.equal(gap.tasks[1].gates[0].reason, "INPUT_VERSION_MISMATCH")
  assert.deepEqual(gap.tasks.map((t: any) => t.accepted), [true, false, true])
  const fresh = await reportEvidence(c, p, [{ version: "head-v2" }])
  assert.equal((await reviewProof(c, p, fresh, [`source:${fresh.source.version}`])).accepted, false,
    "the source of a prose report is insufficient for an evidence gate")
  const done = await reviewProof(c, p, fresh)
  assert.equal(done.accepted, true)
  assert.equal(done.semantic_truth_verified, false)
  assert.equal(done.tasks[1].gates[0].reason, "SUPPORTED")
  assert.equal(done.tasks[1].gates[0].independent_sources, 1)
  assert.deepEqual(done.tasks.map((t: any) => t.attempts.length), [1, 2, 1])
  assert.equal(c.kicks.length, 4)
  const saved = runtime.cooperationPlanSnapshot(new ThreadManager(), c.parent.id, () => false)!
  assert.equal(saved.accepted, true)
  assert.doesNotMatch(JSON.stringify(saved), /PRIVATE_PAGE_OUTSIDE_THE_QUOTE/)
  assert.match(c.kicks.at(-1)!.message, /source_locator/)
})

test("version-bound acceptance never trusts fabricated, cross-run, hidden, mismatched or ambiguous tool observations", async () => {
  for (const extra of [
    { missing: true }, { foreign: true }, { tamper: true }, { error: true }, { unavailable: true }, { hidden: true },
    { raw: "record://TEST-128 head-v20 TEST-128 All requested tests passed" },
    { raw: "record://TEST-128 head-v2 TEST-128 failed\nrecord://TEST-129 head-v1 TEST-129 All requested tests passed" },
    { relation: "unknown" as const },
  ]) {
    const c = setup(), p = await evidencePlan(c)
    const result = await reportEvidence(c, p, [{ version: "head-v2", ...extra }])
    const review = await reviewProof(c, p, result)
    assert.equal(review.tasks[1].accepted, false, JSON.stringify(extra))
    assert.equal(review.tasks[1].gates[0].independent_sources, 0)
  }
})

for (const mode of ["single-row", "unverified", "mirror"]) test("aliases do not multiply independent evidence: " + mode, async () => {
  const c = setup(), p = await evidencePlan(c, 2), version = "head-v2"
  const raw = "Build BUILD-208 run RUN-172 head-v2 passed 100 tests 0 failures"
  const element = mode !== "mirror"
  const proof = await reportEvidence(c, p, [
    { version, element, id: "read-0", primary: "BUILD-208", locator: "BUILD-208", quote: "passed 100 tests", raw },
    { version, element, id: mode === "single-row" ? "read-0" : "read-1", missing: mode === "single-row",
      primary: "RUN-172", locator: "RUN-172", quote: "0 failures", raw: mode === "unverified" ? "RUN-172 head-v2 0 failures" : raw },
  ])
  const view = (await reviewProof(c, p, proof)).tasks[1]
  assert.equal(view.accepted, false)
  assert.equal(view.gates[0].independent_sources, 1)
})

test("same-primary mirrors, repeated quotes and omitted refutations cannot outvote a hard criterion", async () => {
  const c = setup(), p = await evidencePlan(c, 2), version = "head-v2"
  const mirrored = await reportEvidence(c, p, [{ version }, { version, locator: "record://COPY-1", quote: "The suite passed" },
    { version, locator: "record://COPY-2", primary: "REPOST" }])
  const gap = (await reviewProof(c, p, mirrored)).tasks[1]
  assert.equal(gap.accepted, false)
  assert.equal(gap.gates[0].independent_sources, 1)
  const contrary = await reportEvidence(c, p, [
    { version, primary: "TEST-242", locator: "record://TEST-242", quote: "100 checks passed" },
    { version, primary: "TEST-243", locator: "record://TEST-243", quote: "110 checks passed" },
    { version, primary: "TEST-244", locator: "record://TEST-244", quote: "20 failed", relation: "refutes" },
  ])
  const disputed = await reviewProof(c, p, contrary, (contrary as any).observations.slice(0, 2).map((o: any) => o.ref))
  assert.equal(disputed.tasks[1].accepted, false)
  assert.equal(disputed.tasks[1].gates[0].reason, "CONFLICTING_EVIDENCE")
  const omission = await reportEvidence(c, p, [
    { version }, { version, primary: "TEST-129", locator: "record://TEST-129", quote: "100 checks passed" },
  ])
  assert.equal((await reviewProof(c, p, omission)).tasks[1].accepted, false, "a new attempt cannot erase recorded counterevidence")
})

test("status pages retain actionable evidence but leave full checkpoints out of model context", async () => {
  const c = setup(), p = await evidencePlan(c)
  const { projectCooperationToolResult } = await import("../src/orchestrator/cooperation-result")
  const result = await reportEvidence(c, p, [{ version: "head-v2" }])
  const full = await c.call("cooperation_status")
  const projected = projectCooperationToolResult("cooperation_status", full)
  const encoded = JSON.stringify(projected)
  assert.ok(encoded.length * 2 < JSON.stringify(full).length)
  assert.equal(projected.data.plan.id, p.id)
  assert.equal(projected.data.plan.input_revision, 0)
  assert.equal(projected.data.plan.tasks[1].next_action, "review_result")
  assert.doesNotMatch(encoded, /process_id|execution_id|mcp_bindings|All requested tests passed/)
  const detail = projectCooperationToolResult("cooperation_status", await c.call("cooperation_status", { task_id: "tests" }))
  assert.equal(detail.data.plan.task.source_version, result.source.version)
  assert.equal(detail.data.plan.task.id, "tests")
  assert.ok(JSON.stringify(detail).includes((result as any).observations[0].ref))
  assert.doesNotMatch(JSON.stringify(detail), /Investigate business|PRIVATE_PAGE_OUTSIDE_THE_QUOTE/)
  assert.equal((await c.call("cooperation_status", { task_id: "unknown" })).success, false)
  assert.equal((await c.call("cooperation_status", { offset: -1 })).success, false)
  assert.equal((await c.call("cooperation_status", { offset: 0 })).success, true)
  assert.equal(full.data.plan.tasks[1].attempts.length, 1)
})

test("model paging covers 32 long tasks without splitting JSON or losing the next dispatch generation", async () => {
  const c = setup(), tasks = Array.from({ length: 32 }, (_, n) =>
    task("a".repeat(60) + n, [], Array.from({ length: 8 }, (_, id) => "c".repeat(60) + id)))
  const p = await plan(c, tasks)
  const { projectCooperationToolResult } = await import("../src/orchestrator/cooperation-result")
  const seen = []
  let offset: number | undefined = 0
  while (offset != null) {
    const full = await c.call("cooperation_status", { offset })
    const projected = projectCooperationToolResult("cooperation_status", full)
    const encoded = JSON.stringify(projected)
    assert.ok(encoded.length < 8000)
    const view = JSON.parse(encoded).data.plan
    assert.deepEqual(view.ready_task_ids, p.ready_task_ids)
    assert.deepEqual(view.dispatch_window.map((x: any) => x.next_attempt), p.ready_task_ids.map(() => 1))
    seen.push(...view.tasks.map((t: any) => t.id))
    assert.ok(view.next_offset == null || view.next_offset > offset)
    offset = view.next_offset
  }
  assert.deepEqual(seen, tasks.map(t => t.id))
})

for (const change of ["worker", "parent", "policy"]) test("planned tool admission rechecks " + change + " after confirmation", async t => {
  const c = setup(), p = await plan(c, [{ ...task("act"), required_tools: ["navigate"] }])
  const params = { ...spawnParams(c, p, "act"), tool_allow: ["navigate"] }
  const act = await c.call("spawn_worker", { ...params, security_token: policy.issueTokenFor("spawn_worker", params).token })
  assert.equal(act.success, true, act.error)
  const workerId = act.data.worker_id
  const { releaseAllLeasesForThread } = await import("../src/orchestrator/tab-lease")
  t.after(() => { releaseAllLeasesForThread(workerId, "test") })
  const { runMultiAgentToolPregate } = await import("../src/orchestrator/tool-pregate")
  const check = () => runMultiAgentToolPregate({ toolName: "navigate", finalParams: { tabId: 31999 },
    actingThreadId: workerId, toolCallId: "pending", startedAt: Date.now(), isOutboundMcpCall: false,
    getThreadManager: () => c.tm, hasPendingForTab: () => false, toolDisplayNameZh: n => n, logToolFinish() {} },
    { TAB_LEASE_TOOLS: new Set(), sidePanelWinsReleaseOutboundLease() {} })
  const before = await check()
  assert.ok(before.ok)
  assert.equal(before.recheckPlannedWorker?.(), undefined)
  if (change === "policy") c.tm.update(c.parent.id, { execution_policy: "plan_readonly" })
  else c.tm.update(change === "worker" ? workerId : c.parent.id, { tool_whitelist: [] })
  assert.equal(before.recheckPlannedWorker?.()?.error_code, "COOPERATION_STALE_ATTEMPT")
  assert.equal((await check()).ok, false)
})

test("a stale dependency blocks a worker tool even while its confirmation is pending", async () => {
  const c = setup(), p = await plan(c, [task("read"), task("act", ["read"])])
  const first = await spawn(c, p, "read")
  const source = await finish(c, first.data.worker_id)
  await review(c, p, "read", source)
  const act = await spawn(c, p, "act")
  const { runMultiAgentToolPregate } = await import("../src/orchestrator/tool-pregate")
  const check = () => runMultiAgentToolPregate({ toolName: "get_page_text", finalParams: { tabId: 31999 },
    actingThreadId: act.data.worker_id, toolCallId: "pending", startedAt: Date.now(), isOutboundMcpCall: false,
    getThreadManager: () => c.tm, hasPendingForTab: () => false, toolDisplayNameZh: n => n, logToolFinish() {} },
    { TAB_LEASE_TOOLS: new Set(), sidePanelWinsReleaseOutboundLease() {} })
  const before = await check()
  assert.ok(before.ok)
  await review(c, p, "read", source, false)
  assert.equal((before as any).recheckPlannedWorker?.()?.error_code, "COOPERATION_STALE_ATTEMPT")
  assert.equal((await check()).ok, false)
})

test("a trace edit or input change hides old results from all living projections", async () => {
  const c = setup(), p = await evidencePlan(c)
  const proof = await reportEvidence(c, p, [{ version: "head-v2" }])
  assert.equal((await reviewProof(c, p, proof)).tasks[1].accepted, true)
  const wid = proof.source.thread_id
  const row = c.tm.getMessages(wid).find(m => m.role === "tool")!
  assert.ok(c.tm.updateMessage(wid, row.id, { tool_calls: [{ ...row.tool_calls![0], result: { success: false } }] }))
  const read = await c.call("cooperation_status")
  assert.equal(read.data.plan.tasks[1].accepted, false)
  assert.equal(read.data.plan.tasks[1].attempts[0].result.status, "stale")
  assert.equal(read.data.cooperation.tasks[0].observations, undefined)
  assert.equal((await c.call("collect_handback", { worker_id: wid })).success, false)
  const patch = { plan_id: p.id, expected_revision: 0,
    input_updates: [{ ref: "document:tests", from_version: "head-v2", to_version: "head-v3" }] }
  const changed = await c.call("cooperation_plan", patch)
  assert.equal(changed.success, true, changed.error)
  assert.ok(changed.data.plan.ready_task_ids.includes("tests"))
  assert.equal((await c.call("cooperation_plan", patch)).data.plan.input_revision, 1)
  const { fleetWorkerStates, fleetCheckpoint } = await import("../src/orchestrator/fleet-continuity")
  const fleet = fleetWorkerStates(c.tm, c.tm.get(c.parent.id), () => false)
  assert.equal(fleet[0].result, undefined)
  assert.doesNotMatch(fleetCheckpoint(fleet), /All requested tests passed/)
})

test("alternative criteria and distinct evidence can be completed by bounded supplement", async () => {
  const c = setup(), p = await evidencePlan(c, 2)
  const a = await reportEvidence(c, p, [{ version: "head-v2" }])
  assert.equal((await reviewProof(c, p, a)).tasks[1].accepted, false)
  const b = await reportEvidence(c, p, [{ version: "head-v2", locator: "record://TEST-222", primary: "TEST-222", quote: "Test suite 2 passed" }])
  const refs = [a, b].map(r => r.observations![0].ref)
  assert.equal((await reviewProof(c, p, b, refs)).tasks[1].accepted, true)
  const other = setup()
  const criteria = task("a", [], ["manual", "automated", "safety"]).criteria.map(criterion =>
    criterion.id === "safety" ? criterion : { ...criterion, any_of: "path" })
  const alt = await plan(other, [{ ...task("a"), criteria }])
  const worker = await spawn(other, alt, "a")
  const report = await finish(other, worker.data.worker_id)
  for (const id of ["manual", "safety"]) {
    const response = await other.call("cooperation_review", { plan_id: alt.id, task_id: "a", source_version: report.source.version,
      criteria: [{ id, passed: true, reason: "Verified", refs: [`source:${report.source.version}`] }], conflicts: [] })
    assert.equal(response.data.plan.accepted, id === "safety")
    assert.ok(!response.data.plan.tasks[0].missing.some((item: any) => item.id === "automated"))
  }
})

test("an exact receipt condition cannot be satisfied by a worker's positive interpretation of a failure", async () => {
  const c = setup(), create = (ref: string) => c.call("cooperation_plan", {
    inputs: [{ ref: "document:tests", version: "head-v2" }],
    tasks: [{ ...task("tests"), criteria: [{ id: "coverage", input_ref: ref,
      description: "Machine-readable test outcome", required_quote: "status=passed" }] }],
  })
  assert.equal((await create("document:foreign")).success, false)
  const made = await create("document:tests")
  assert.equal(made.success, true, made.error)
  const p = made.data.plan
  const bad = await reportEvidence(c, p, [{ version: "head-v2", quote: "status=failed" }])
  const rejected = await reviewProof(c, p, bad)
  assert.equal(rejected.accepted, false)
  assert.equal(rejected.tasks[0].gates[0].reason, "REQUIRED_QUOTE_MISSING")
  const good = await reportEvidence(c, p, [{ version: "head-v2", quote: "status=passed" }])
  assert.equal((await reviewProof(c, p, good)).accepted, true)
})

test("current panel can inspect evidence on demand without exporting private checkpoints or stale reports", async () => {
  const { handleMessage } = await import("../src/message-router")
  const { validateWsMessage } = await import("../src/ws/validate")
  const c = setup(), p = await evidencePlan(c, 2)
  const proof = await reportEvidence(c, p, [
    { version: "head-v2" },
    { version: "head-v2", locator: "record://MIRROR", quote: "Mirror read" },
  ])
  await reviewProof(c, p, proof)
  const owner = () => c.tm.get(c.parent.id)!
  const frame = { type: "fleet.review", id: "review-01", thread_id: c.parent.id, plan_id: p.id,
    run_id: owner().orchestrator_run_id, user_gesture: true }
  const query = (extra = {}, current = true, surface: "panel" | "tray" = "panel") => handleMessage({ ...frame, ...extra },
    { threadManager: c.tm, skillEngine: null as any, historyStore: null as any },
    { surface, isCurrentSession: () => current, sendToExtension: () => assert.fail("private reply only"),
      executeTool: async () => assert.fail("review cannot execute") })
  assert.ok(validateWsMessage(frame).valid)
  for (const patch of [{ user_gesture: false }, { id: "" }, { run_id: " ".repeat(2) }, { thread_id: "a".repeat(129) },
    { plan_id: "x".repeat(65) }, { run_id: null, plan_id: undefined }]) assert.equal(validateWsMessage({ ...frame, ...patch }).valid, false)
  const before = JSON.stringify(owner())
  for (const reply of [await query({}, false), await query({}, true, "tray"), await query({ user_gesture: false }),
    await query({ plan_id: "other" }), await query({ run_id: "other" }), await query({ thread_id: proof.source.thread_id })]) {
    assert.equal(reply.type, "error")
    assert.equal(reply.plan, undefined)
  }
  const reply = await query()
  assert.equal(reply.type, "fleet.review")
  assert.equal(reply.thread_id, c.parent.id)
  assert.equal(reply.run_id, frame.run_id)
  assert.equal(reply.plan.accepted, false)
  assert.equal(reply.plan.semantic_truth_verified, false)
  const check = reply.plan.tasks[1].criteria[0]
  assert.equal(check.gate.reason, "INSUFFICIENT_INDEPENDENT_SOURCES")
  assert.equal(check.gate.independent_sources, 1)
  assert.equal(check.gate.required, 2)
  assert.equal(check.gate.cited, 2)
  assert.equal(check.missing, true)
  assert.equal(check.decision.passed, true)
  assert.equal(check.observations.length, 2)
  assert.equal(check.observations[0].locator, "record://TEST-128")
  assert.equal(check.observations[1].cited, true)
  assert.doesNotMatch(JSON.stringify(reply), /quote_hash|origin_hash|fingerprint|process_id|execution_id|tool_call_id|All requested tests|PRIVATE_PAGE|Mirror read|context_version/)
  assert.equal(JSON.stringify(owner()), before)
  const listing = await query({ type: "thread.list" })
  const row = listing.threads.find((r: any) => r.id === c.parent.id)
  assert.equal(row.cooperation_review.plan_id, p.id)
  assert.equal(row.cooperation_plan, undefined)
  assert.equal(row.cooperation_tasks, undefined)
  assert.equal(owner().cooperation_plan?.id, p.id, "projection does not mutate the internal record")

  const wid = proof.source.thread_id, data = c.tm.getMessages(wid).find(m => m.role === "tool")!
  c.tm.updateMessage(wid, data.id, { tool_calls: [{ ...data.tool_calls![0], result: { success: false } }] })
  const changed = (await query()).plan.tasks[1].criteria[0]
  assert.equal(changed.gate.reason, "NO_VERIFIED_SUPPORT")
  assert.deepEqual(changed.observations, [])
  assert.equal(changed.decision, undefined)
})
