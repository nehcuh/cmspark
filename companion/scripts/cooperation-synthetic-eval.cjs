#!/usr/bin/env node
// Compile with `npx tsc -p tsconfig.test.json`, then run this script.
// Synthetic worker reports and confirmation fixtures; no model calls or browser work.
const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")
const assert = require("node:assert/strict")
const root = fs.mkdtempSync(path.join(os.tmpdir(), "cmspark-cooperation-eval-"))
process.env.CMSPARK_DATA_DIR = root
const compiled = path.join(__dirname, "../.test-dist/src")
const { initDataDir } = require(path.join(compiled, "config.js"))
const { ThreadManager } = require(path.join(compiled, "threads/thread-manager.js"))
const dispatch = require(path.join(compiled, "tool/companion-dispatch.js"))
const { claimWorkerExecution } = require(path.join(compiled, "orchestrator/worker-lifecycle.js"))
const { plannedExecutionStarted, cooperationPlanSnapshot } = require(path.join(compiled, "orchestrator/cooperation-plan.js"))
const { securityPolicy } = require(path.join(compiled, "security-policy.js"))

const { projectCooperationToolResult } = require(path.join(compiled, "orchestrator/cooperation-result.js"))
const { createToolResultMessage } = require(path.join(compiled, "llm/tool-batch-heal.js"))

function harness(title) {
  const tm = new ThreadManager(), parent = tm.create(title)
  let kicks = 0
  dispatch.bindCompanionDispatchRuntime({
    getThreadManager: () => tm, getSkillEngine: () => null,
    getCachedTabUrl: () => undefined, getTabUrlCache: () => new Map(), computerTaskAbort: new Map(),
    computerRateLimiter: async () => null, getComputerRateLimiterSingleton: () => null,
    securityConfirmations: {}, getComputerEstopEnsureOverride: () => null,
    rejectPendingForThread: () => 0, hasPendingForTab: () => false, rejectPendingForTab: () => 0,
  })
  const call = (name, params = {}) => dispatch.executeCompanionTool(name, { ...params, __thread_id: parent.id }, undefined,
    { kickWorkerChat: ({ threadId }) => {
      // Simulated waves stand in for the scheduler. Claim the same durable
      // execution and planned attempt as its onAccepted callback.
      plannedExecutionStarted(tm, parent.id, threadId, claimWorkerExecution(tm, threadId))
      kicks++
    } })
  return { tm, parent, call, launches: () => kicks }
}

async function scenario(width) {
  const { tm, parent, call, launches } = harness(`synthetic width ${width}`)
  let collections = 0, serializedStatusBytes = 0, projectedStatusBytes = 0, waves = 0
  const started = performance.now()
  const criteria = [{ id: "coverage", description: "Includes the assigned fixture value and source" }]
  const tasks = Array.from({ length: 8 }, (_, i) => ({ id: `source_${i}`, goal: `Read synthetic source ${i}`,
    required_tools: ["get_page_text"], criteria }))
  tasks.push({ id: "combine", goal: "Combine eight accepted fixture values", depends_on: tasks.map(t => t.id),
    required_tools: ["get_page_text"], criteria })
  let response = await call("cooperation_plan", { tasks })
  assert.equal(response.success, true, response.error)
  const planId = response.data.plan.id
  let injectedFailures = 0, recoveryAttempts = 0, restoredAcceptance = false
  const launchesByTask = new Map()
  const expectedAccepted = new Set()
  for (;;) {
    response = await call("cooperation_status")
    assert.equal(response.success, true, response.error)
    serializedStatusBytes += Buffer.byteLength(JSON.stringify(response))
    projectedStatusBytes += Buffer.byteLength(JSON.stringify(projectCooperationToolResult("cooperation_status", response)))
    const snapshot = response.data.plan
    if (snapshot.tasks.every(t => t.accepted)) break
    const ready = snapshot.ready_task_ids.slice(0, width)
    assert.ok(ready.length, `stalled at width=${width}`)
    waves++
    assert.ok(waves <= 20, "bounded execution")
    const launched = []
    for (const taskId of ready) {
      const item = snapshot.tasks.find(t => t.id === taskId)
      const params = { __thread_id: parent.id, plan_id: planId, plan_task_id: taskId,
        plan_task_attempt: item.next_attempt, plan_context_version: item.context_version,
        goal: item.goal, role_label: "synthetic_reader", tool_allow: ["get_page_text"] }
      const token = securityPolicy.issueTokenFor("spawn_worker", params).token
      const spawned = await call("spawn_worker", { ...params, security_token: token })
      assert.equal(spawned.success, true, spawned.error)
      if (item.next_attempt > 1) recoveryAttempts++
      launchesByTask.set(taskId, (launchesByTask.get(taskId) || 0) + 1)
      launched.push({ taskId, workerId: spawned.data.worker_id })
    }
    for (const { taskId, workerId } of launched) {
      const fail = taskId === "source_0" && injectedFailures === 0
      if (fail) injectedFailures++
      const executionId = tm.get(workerId).last_run_execution_id
      assert.ok(executionId && tm.get(workerId).last_run_settled_execution_id !== executionId)
      const content = fail ? "Injected recoverable fixture read failure" : `Fixture report for ${taskId}: source=fixture://${taskId}; value=1`
      tm.addMessage(workerId, { thread_id: workerId, role: "assistant",
        execution_thread_id: workerId, execution_id: executionId, content })
      tm.update(workerId, { last_run_ended_at: new Date().toISOString(),
        last_run_terminal: fail ? "error" : null, last_run_settled_execution_id: executionId })
      const read = await call("collect_handback", { worker_id: workerId }); collections++
      assert.ok(read.data?.task_result, JSON.stringify(read))
      const result = read.data.task_result
      assert.equal(result.source.thread_id, workerId)
      assert.equal(result.source.execution_id, executionId)
      assert.equal(result.status, fail ? "failed" : "completed")
      assert.equal(result.summary, content)
      if (!fail) {
        const sourceVersion = result.source.version
        const reviewed = await call("cooperation_review", { plan_id: planId, task_id: taskId, source_version: sourceVersion,
          criteria: [{ id: "coverage", passed: true, reason: "Fixture runner checks the assigned report", refs: [`source:${sourceVersion}`] }], conflicts: [] })
        assert.equal(reviewed.success, true, reviewed.error)
        expectedAccepted.add(taskId)
      }
    }
    // Real disk reload verifies checkpoints; this is not a fresh-process crash recovery test.
    const reloaded = cooperationPlanSnapshot(new ThreadManager(), parent.id, () => false)
    const acceptedAfterReload = new Set(reloaded.tasks.filter(t => t.accepted).map(t => t.id))
    assert.deepEqual(acceptedAfterReload, expectedAccepted, `checkpoint mismatch at wave ${waves}`)
    restoredAcceptance = acceptedAfterReload.size === tasks.length
  }
  const acceptedCount = response.data.plan.tasks.filter(t => t.accepted).length
  const duplicateLaunches = [...launchesByTask.entries()].reduce((n, [id, count]) => n + Math.max(0, count - (id === "source_0" ? 2 : 1)), 0)
  assert.equal(acceptedCount, 9)
  assert.equal(restoredAcceptance, true)
  assert.equal(injectedFailures, 1)
  assert.equal(recoveryAttempts, 1)
  const kicks = launches()
  assert.ok(projectedStatusBytes < serializedStatusBytes / 2)
  assert.equal(kicks, 10)
  assert.equal(collections, kicks)
  assert.equal(duplicateLaunches, 0)
  return { worker_width: width, logical_tasks: 9, accepted_tasks: acceptedCount,
    acceptance_coverage: acceptedCount / 9, injected_failures: injectedFailures, recovery_attempts: recoveryAttempts,
    duplicate_launches: duplicateLaunches, worker_launches: kicks, collections, scheduling_waves: waves,
    simulated_elapsed_units: waves, checkpoint_reload_preserved_acceptance: restoredAcceptance,
    serialized_status_bytes: serializedStatusBytes, projected_status_bytes: projectedStatusBytes, harness_wall_ms: Math.round(performance.now() - started) }
}

// Same receipts, acceptance contract, and at most four reads. The unversioned
// row is a deletion test. Its reviewer accepts every green report on purpose.
const head = "head-v2"
const branchIds = ["business", "tests", "process"]
function receipt(id, attempt) {
  return { id, locator: `record://${id}-${attempt}`, version: id === "tests" && attempt === 1 ? "head-v1" : head,
    quote: `${id} checks passed` }
}

async function releaseCase(strategy, width, gated, repair) {
  const direct = width === 0
  const { tm, parent, call, launches } = harness(strategy)
  const tasks = branchIds.map(id => ({ id, goal: "Check " + id, required_tools: ["get_page_text"], input_refs: ["head"],
    criteria: [{ id: "passes", description: "Positive result for current head", ...(gated ? { input_ref: "head" } : {}) }] }))
  const inputs = [{ ref: "head", version: head }]
  let plan
  if (!direct) {
    const made = await call("cooperation_plan", { objective: "Verify current revision", tasks, inputs })
    assert.equal(made.success, true, made.error)
    plan = made.data.plan
  }
  const checked = new Map(), attempts = new Map()
  let waves = 0, firstPass, modelBytes = 0
  while (checked.size < 3 || (repair && attempts.get("tests") === 1)) {
    waves++
    const ids = direct ? [branchIds.find(id => !checked.has(id)) ?? "tests"]
      : plan.ready_task_ids.filter(id => checked.size === 3 || !checked.has(id)).slice(0, width)
    assert.ok(ids.length && waves <= 4, strategy + " stalled")
    const running = new Map()
    for (const id of ids) {
      const n = (attempts.get(id) ?? 0) + 1
      attempts.set(id, n)
      if (direct) {
        checked.set(id, receipt(id, n).version === head)
        continue
      }
      const task = plan.tasks.find(t => t.id === id)
      const params = { __thread_id: parent.id, goal: task.goal, plan_id: plan.id, plan_task_id: id,
        plan_task_attempt: task.next_attempt, plan_context_version: task.context_version, tool_allow: ["get_page_text"] }
      const token = securityPolicy.issueTokenFor("spawn_worker", params).token
      const spawned = await call("spawn_worker", { ...params, security_token: token })
      assert.equal(spawned.success, true, spawned.error)
      running.set(id, spawned.data.worker_id)
    }
    for (const [id, worker] of running) {
      const record = receipt(id, attempts.get(id))
      checked.set(id, record.version === head)
      const execution = tm.get(worker).last_run_execution_id
      const tool = { id: "read", type: "function", function: { name: "get_page_text", arguments: "{}" } }
      const message = { thread_id: worker, execution_id: execution, execution_thread_id: worker, role: "assistant" }
      tm.addMessage(worker, { ...message, content: "", tool_calls: [tool] })
      const result = { success: true, data: { text: [record.locator, record.version, record.quote].join(" "),
        provenance: { capture_status: "eligible", target: { origin: "https://checks.example" } } } }
      const row = tm.addMessage(worker, createToolResultMessage(worker, tool, result))
      tm.rememberLiveToolResult(worker, row.id, { tool_call_id: "read", tool_name: "get_page_text", result })
      tm.addMessage(worker, { ...message, content: JSON.stringify({ schema_version: 1, facts: [
        { claim: "Green test", evidence: [{ kind: "quote", value: record.quote, tool_call_id: "read", observation: {
          criterion_id: "passes", source_locator: record.locator, source_version: record.version, relation: "supports",
        } }] },
      ] }) })
      tm.update(worker, { last_run_settled_execution_id: execution, last_run_ended_at: new Date().toISOString(), last_run_terminal: null })
      const collected = await call("collect_handback", { worker_id: worker })
      assert.ok(collected.success, collected.error)
      const report = collected.data.task_result
      const refs = gated ? report.observations.map(o => o.ref) : ["source:" + report.source.version]
      const reviewed = await call("cooperation_review", { plan_id: plan.id, task_id: id, source_version: report.source.version,
        criteria: [{ id: "passes", passed: true, reason: "Report is green", refs }], conflicts: [] })
      assert.ok(reviewed.success, reviewed.error)
      plan = reviewed.data.plan
      for (const [name, value] of [["collect_handback", collected], ["cooperation_review", reviewed]]) {
        modelBytes += Buffer.byteLength(JSON.stringify(projectCooperationToolResult(name, value)))
      }
    }
    if (checked.size === 3 && firstPass === undefined) {
      firstPass = direct ? [...checked.values()].every(Boolean) : plan.accepted
      assert.equal(firstPass, !gated, strategy)
      if (!direct && gated) assert.deepEqual(plan.ready_task_ids, ["tests"])
    }
  }
  const accepted = direct ? [...checked.values()].every(Boolean) : plan.accepted
  const valid = [...checked.values()].filter(Boolean).length
  assert.equal(valid, repair ? 3 : 2)
  assert.equal(accepted, repair || !gated)
  assert.equal(attempts.get("tests"), repair ? 2 : 1)
  assert.equal(attempts.get("business") + attempts.get("process"), 2)
  assert.equal(launches(), direct ? 0 : repair ? 4 : 3)
  return { strategy, first_pass_accepted: firstPass, accepted, current_receipts: valid, false_acceptance: accepted && valid !== 3,
    reads: [...attempts.values()].reduce((a, b) => a + b, 0), waves, worker_launches: launches(),
    repeated_branches: [...attempts].filter(([, n]) => n > 1).map(([id]) => id), projected_collect_review_bytes: modelBytes }
}


;(async () => {
  try {
    await initDataDir()
    const scenarios = []
    for (const width of [1, 2, 4]) scenarios.push(await scenario(width))
    const version_gate = []
    for (const params of [
      ["direct_checks", 0, true, true], ["serial", 1, true, false], ["parallel", 3, true, false],
      ["serial_supplement", 1, true, true], ["parallel_supplement", 3, true, true],
      ["deletion_test_unversioned", 3, false, false],
    ]) version_gate.push(await releaseCase(...params))
    console.log(JSON.stringify({ kind: "synthetic_deterministic_cooperation_eval", schema_version: 1,
      limitations: ["Reports and confirmations are fixtures, not real LLM outputs or human approvals.",
        "Coverage measures fixture acceptance only; it is not factual accuracy or real task quality.",
        "Scheduling waves assume one equal-duration unit per wave; wall time measures the harness only.",
        "Serialized status bytes are observable payload volume, not model tokens or cost.",
        "Disk reload is exercised; fresh-process crash recovery is covered separately by cooperation-plan.test."],
      model_calls: 0, scenarios, version_gate }, null, 2))
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})().catch(error => { console.error(error); process.exitCode = 1 })
