import test, { after, before, beforeEach } from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const root = mkdtempSync(join(tmpdir(), "cmspark-worker-lifecycle-939-"))
const previousDataDir = process.env.CMSPARK_DATA_DIR
process.env.CMSPARK_DATA_DIR = root

type LifecycleModule = {
  claimWorkerExecution(tm: any, workerId: string): string
  scheduleWorkerExecution(
    tm: any,
    workerId: string,
    run: (executionId: string) => Promise<void>,
  ): { started: boolean; queued: boolean; executionId?: string }
  runWorkerKick(
    tm: any,
    workerId: string,
    executionId: string,
    body: (markAdapterEntered: () => void) => Promise<void>,
  ): Promise<void>
  recordWorkerLaunchFailure(tm: any, workerId: string, error: unknown, executionId?: string): string
}

let ThreadManager: typeof import("../src/threads/thread-manager").ThreadManager
let SkillEngine: typeof import("../src/skills/skill-engine").SkillEngine
let SecurityConfirmationManager: typeof import("../src/security-confirmation").SecurityConfirmationManager
let chatCreate: typeof import("../src/llm/adapter").chatCreate
let dispatch: typeof import("../src/tool/companion-dispatch")
let plans: typeof import("../src/orchestrator/cooperation-plan")
let gates: typeof import("../src/orchestrator/llm-loop-gate")
let occupancy: typeof import("../src/orchestrator/worker-occupancy")
let superviseFleet: typeof import("../src/orchestrator/fleet-supervision").superviseFleet
let collectWorkerHandback: typeof import("../src/board/service").collectWorkerHandback
let cooperationSnapshot: typeof import("../src/orchestrator/cooperation-state").cooperationSnapshot
let handleMessage: typeof import("../src/message-router").handleMessage
let Provider: typeof import("../src/llm/providers/openai").OpenAIProvider
let TaskBrowserTabs: typeof import("../src/business-evidence/task-pages").TaskBrowserTabs
let activeRuns: typeof import("../src/llm/active-runs")
let originalStream: InstanceType<typeof Provider>["streamChat"]
let originalFinish: InstanceType<typeof TaskBrowserTabs>["finish"]
function lifecycle(): LifecycleModule {
  return require("../src/orchestrator/worker-lifecycle") as LifecycleModule
}

before(async () => {
  await (await import("../src/config")).initDataDir()
  ThreadManager = (await import("../src/threads/thread-manager")).ThreadManager
  SkillEngine = (await import("../src/skills/skill-engine")).SkillEngine
  SecurityConfirmationManager = (await import("../src/security-confirmation")).SecurityConfirmationManager
  chatCreate = (await import("../src/llm/adapter")).chatCreate
  dispatch = await import("../src/tool/companion-dispatch")
  plans = await import("../src/orchestrator/cooperation-plan")
  gates = await import("../src/orchestrator/llm-loop-gate")
  occupancy = await import("../src/orchestrator/worker-occupancy")
  superviseFleet = (await import("../src/orchestrator/fleet-supervision")).superviseFleet
  collectWorkerHandback = (await import("../src/board/service")).collectWorkerHandback
  cooperationSnapshot = (await import("../src/orchestrator/cooperation-state")).cooperationSnapshot
  handleMessage = (await import("../src/message-router")).handleMessage
  Provider = (await import("../src/llm/providers/openai")).OpenAIProvider
  TaskBrowserTabs = (await import("../src/business-evidence/task-pages")).TaskBrowserTabs
  activeRuns = await import("../src/llm/active-runs")
  originalStream = Provider.prototype.streamChat
  originalFinish = TaskBrowserTabs.prototype.finish
})

after(() => {
  if (originalStream) Provider.prototype.streamChat = originalStream
  if (originalFinish) TaskBrowserTabs.prototype.finish = originalFinish
  gates._resetMultiAgentLlmLoopsForTests()
  if (previousDataDir === undefined) delete process.env.CMSPARK_DATA_DIR
  else process.env.CMSPARK_DATA_DIR = previousDataDir
  rmSync(root, { recursive: true, force: true })
})

beforeEach(() => {
  gates._resetMultiAgentLlmLoopsForTests()
  if (originalStream) Provider.prototype.streamChat = originalStream
  if (originalFinish) TaskBrowserTabs.prototype.finish = originalFinish
})

function bindDispatch(tm: InstanceType<typeof ThreadManager>) {
  dispatch.bindCompanionDispatchRuntime({
    getThreadManager: () => tm,
    getSkillEngine: () => new SkillEngine(),
    getCachedTabUrl: () => undefined,
    getTabUrlCache: () => new Map(),
    computerTaskAbort: new Map(),
    computerRateLimiter: async () => null as any,
    getComputerRateLimiterSingleton: () => null,
    securityConfirmations: new SecurityConfirmationManager(60_000),
    getComputerEstopEnsureOverride: () => null,
    rejectPendingForThread: () => 0,
    hasPendingForTab: () => false,
    rejectPendingForTab: () => 0,
  })
}

let fixtureSeq = 0
function plannedFixture() {
  const tm = new ThreadManager()
  bindDispatch(tm)
  const runId = `worker-lifecycle-939-${++fixtureSeq}`
  const parent = tm.create(`parent-${runId}`)
  tm.update(parent.id, { agent_role: "orchestrator", orchestrator_run_id: runId })
  const worker = tm.create(`worker-${runId}`)
  tm.update(worker.id, {
    agent_role: "worker",
    parent_thread_id: parent.id,
    orchestrator_run_id: runId,
    tool_whitelist: [],
  })
  const plan = plans.createCooperationPlan(tm, parent.id, {
    tasks: [{ id: "task", goal: "Produce a sourced report", criteria: [{ id: "coverage", description: "Cover the requested source" }] }],
  })
  plans.bindPlannedWorker(tm, parent.id, {
    plan_id: plan.id,
    plan_task_id: "task",
    plan_task_attempt: 1,
    goal: "Produce a sourced report",
  }, worker.id, () => false)
  return { tm, parent, worker, plan }
}

function claimPlannedExecution(tm: any, parentId: string, workerId: string): string {
  const executionId = lifecycle().claimWorkerExecution(tm, workerId)
  ;(plans as any).plannedExecutionStarted(tm, parentId, workerId, executionId)
  return executionId
}

function chatParams(tm: InstanceType<typeof ThreadManager>, workerId: string, executeTool?: any) {
  return {
    threadId: workerId,
    message: "run the planned task",
    skillIds: [],
    skipUserMessage: true,
    config: {
      base_url: "http://localhost:9999",
      api_key: "fixture",
      model_name: "fixture-model",
      temperature: 0,
      context_window: 8000,
      context_compaction: "off" as const,
    },
    threadManager: tm,
    skillEngine: new SkillEngine(),
    historyStore: { record: () => 0 },
    sendToExtension: () => {},
    executeTool: executeTool ?? (async () => ({ success: true })),
  } as any
}

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>(done => { resolve = done })
  return { promise, resolve }
}

test("cap-full queued cancel settles its own execution and never revives the kick", async () => {
  const { tm, parent, worker } = plannedFixture()
  const cap = gates.multiAgentLlmLoopSnapshot().cap
  for (let i = 0; i < cap; i++) {
    assert.equal(gates.tryAcquireMultiAgentLlmLoop({ agent_role: "worker" }, `939-filler-${i}`).ok, true)
  }
  let starts = 0
  const scheduled = lifecycle().scheduleWorkerExecution(tm, worker.id, async () => { starts++ })
  assert.equal(scheduled.queued, true)
  assert.ok(scheduled.executionId)
  assert.equal(tm.get(worker.id)?.last_run_execution_id, scheduled.executionId)
  assert.equal(tm.get(worker.id)?.last_run_settled_execution_id, undefined)
  const queuedAttempt = tm.get(parent.id)?.cooperation_plan?.tasks[0].attempts[0] as any
  assert.equal(queuedAttempt.execution_id, scheduled.executionId)

  const cancelled = await dispatch.executeCompanionTool("worker_cancel", {
    __thread_id: parent.id,
    worker_id: worker.id,
  })
  assert.equal(cancelled.success, true, cancelled.error)
  const stopped = tm.get(worker.id)!
  assert.equal(stopped.last_run_terminal, "aborted")
  assert.ok(stopped.last_run_ended_at)
  assert.equal(stopped.last_run_execution_id, scheduled.executionId)
  assert.equal(stopped.last_run_settled_execution_id, scheduled.executionId)
  assert.equal(gates.pendingDeferredLlmKickThreadIds().includes(worker.id), false)

  gates.releaseMultiAgentLlmLoop("939-filler-0")
  await new Promise(resolve => setTimeout(resolve, 10))
  assert.equal(starts, 0, "cancelled queue item must not re-kick after capacity frees")
  const snapshot = plans.cooperationPlanSnapshot(tm, parent.id, await dispatch.buildIsThreadLlmActive())!
  assert.equal(snapshot.tasks[0].runtime_status, "cancelled")
  assert.equal(snapshot.tasks[0].attempts.length, 1, "queued cancellation consumes no retry attempt")
  assert.equal(snapshot.tasks[0].ready, false)
  assert.equal(snapshot.tasks[0].launch_retry, undefined)
  assert.equal(snapshot.automatic_dispatch, false)
  assert.equal(occupancy.workerOccupiesSlot(stopped, { isActive: () => false }), false)
})

test("parent fleet.stop_all settles a queued worker before releasing capacity", async () => {
  const tm = new ThreadManager()
  const parent = tm.create("939-stop-parent")
  const worker = tm.create("939-stop-worker")
  tm.update(parent.id, { agent_role: "orchestrator", orchestrator_run_id: "939-stop-run" })
  tm.update(worker.id, { agent_role: "worker", parent_thread_id: parent.id, orchestrator_run_id: "939-stop-run" })
  const cap = gates.multiAgentLlmLoopSnapshot().cap
  for (let i = 0; i < cap; i++) {
    assert.equal(gates.tryAcquireMultiAgentLlmLoop({ agent_role: "worker" }, `939-stop-filler-${i}`).ok, true)
  }
  let starts = 0
  const scheduled = lifecycle().scheduleWorkerExecution(tm, worker.id, async () => { starts++ })
  assert.equal(scheduled.queued, true)

  const response = await handleMessage(
    { type: "fleet.stop_all", parent_thread_id: parent.id },
    { threadManager: tm, skillEngine: new SkillEngine(), historyStore: { record: () => 0 } as any },
    { sendToExtension: () => {}, executeTool: async () => ({ success: true }) } as any,
  )
  assert.equal(response.type, "fleet.stop_all_result")
  const stopped = tm.get(worker.id)!
  assert.equal(stopped.paused, true)
  assert.equal(stopped.last_run_terminal, "aborted")
  assert.ok(stopped.last_run_ended_at)
  assert.equal(stopped.last_run_execution_id, scheduled.executionId)
  assert.equal(stopped.last_run_settled_execution_id, scheduled.executionId)
  gates.releaseMultiAgentLlmLoop("939-stop-filler-0")
  await new Promise(resolve => setTimeout(resolve, 10))
  assert.equal(starts, 0)
})

test("deferred tab finish cannot overwrite a cancellation settled during cleanup", async () => {
  const { tm, parent, worker } = plannedFixture()
  const executionId = claimPlannedExecution(tm, parent.id, worker.id)
  const finishEntered = deferred()
  const releaseFinish = deferred()
  TaskBrowserTabs.prototype.finish = async function (successful) {
    finishEntered.resolve()
    await releaseFinish.promise
    return originalFinish.call(this, successful)
  }
  Provider.prototype.streamChat = async function* () {
    yield { type: "token", text: "completed before cleanup" }
    yield { type: "done", finish_reason: "stop" }
  }
  const predecessor = activeRuns.claimThreadRun(worker.id)
  const runStats = { toolCalls: 0, closingTurnToolCalls: 0, totalTokens: 0, terminal: null as any }
  const running = chatCreate({
    ...chatParams(tm, worker.id),
    executionId,
    signal: predecessor.controller.signal,
    runStats,
  })
  try {
    await finishEntered.promise
    const response = await handleMessage(
      { type: "chat.abort", thread_id: worker.id },
      { threadManager: tm, skillEngine: new SkillEngine(), historyStore: { record: () => 0 } as any },
      { sendToExtension: () => {}, executeTool: async () => ({ success: true }) } as any,
    )
    assert.equal(response.type, "chat.aborted")
    const cancelled = tm.get(worker.id)!
    assert.equal(cancelled.last_run_execution_id, executionId)
    assert.equal(cancelled.last_run_settled_execution_id, executionId)
    assert.equal(cancelled.last_run_terminal, "aborted")
    const cancelledEndedAt = cancelled.last_run_ended_at
    assert.ok(cancelledEndedAt)

    releaseFinish.resolve()
    await running
    const settled = tm.get(worker.id)!
    assert.equal(settled.last_run_terminal, "aborted", "adapter finally must not restore a normal terminal")
    assert.equal(settled.last_run_execution_id, executionId)
    assert.equal(settled.last_run_settled_execution_id, executionId)
    assert.equal(settled.last_run_ended_at, cancelledEndedAt, "an already settled execution must not be overwritten")
    assert.equal(runStats.terminal, "aborted", "abort must be re-evaluated after awaiting tab cleanup")
  } finally {
    releaseFinish.resolve()
    await running
    TaskBrowserTabs.prototype.finish = originalFinish
    activeRuns.releaseRunController(worker.id, predecessor.controller)
  }
})

test("worker_cancel cannot settle E2 after its successor takes over during E1 abort", async () => {
  const tm = new ThreadManager()
  bindDispatch(tm)
  const parent = tm.create("939-successor-parent")
  const worker = tm.create("939-successor-worker")
  tm.update(parent.id, { agent_role: "orchestrator", orchestrator_run_id: "939-successor-run" })
  tm.update(worker.id, {
    agent_role: "worker",
    parent_thread_id: parent.id,
    orchestrator_run_id: "939-successor-run",
    last_run_execution_id: "939-E1",
  })
  const predecessor = activeRuns.claimThreadRun(worker.id)
  const activeRunsModule = require("../src/llm/active-runs") as any
  const originalAbort = activeRunsModule.abortThreadChat
  let successor: AbortController | null = null
  activeRunsModule.abortThreadChat = (threadId: string, opts?: { clearQueue?: boolean }) => {
    const result = originalAbort(threadId, opts)
    if (threadId === worker.id) {
      // The successor claims both the in-memory generation and durable E2 in
      // the exact gap between the old abort and its awaited settlement import.
      successor = activeRuns.claimThreadRun(worker.id).controller
      tm.update(worker.id, { last_run_execution_id: "939-E2" })
    }
    return result
  }
  try {
    const cancelled = await dispatch.executeCompanionTool("worker_cancel", {
      __thread_id: parent.id,
      worker_id: worker.id,
    })
    assert.equal(cancelled.success, true, cancelled.error)
    assert.ok(successor)
    assert.equal(activeRuns.ownsThreadRun(worker.id, successor!), true)
    const current = tm.get(worker.id)!
    assert.equal(current.last_run_execution_id, "939-E2")
    assert.equal(current.last_run_settled_execution_id, "939-E1",
      "the old cancellation may settle E1, but must never mark its E2 successor settled")
  } finally {
    activeRunsModule.abortThreadChat = originalAbort
    activeRuns.releaseRunController(worker.id, predecessor.controller)
    if (successor) activeRuns.releaseRunController(worker.id, successor)
  }
})

test("chatCreate failure before model/tool entry persists terminal and Attempt.launch_error", async () => {
  const { tm, parent, worker } = plannedFixture()
  const executionId = claimPlannedExecution(tm, parent.id, worker.id)
  const addMessage = tm.addMessage.bind(tm)
  tm.addMessage = ((..._args: any[]) => {
    throw new Error("injected pre-main-try persistence failure")
  }) as typeof tm.addMessage
  try {
    await assert.rejects(lifecycle().runWorkerKick(tm, worker.id, executionId, async markAdapterEntered => {
      await chatCreate({
        ...chatParams(tm, worker.id),
        skipUserMessage: false,
        executionId,
        onModelToolEntry: markAdapterEntered,
      })
    }), /pre-main-try/)
  } finally {
    tm.addMessage = addMessage
  }
  const stopped = tm.get(worker.id)!
  assert.equal(stopped.last_run_execution_id, executionId)
  assert.equal(stopped.last_run_terminal, "error")
  assert.ok(stopped.last_run_ended_at)
  assert.equal(stopped.last_run_settled_execution_id, executionId)
  const attempt = tm.get(parent.id)?.cooperation_plan?.tasks[0].attempts[0] as any
  assert.match(attempt.launch_error, /pre-main-try/)
  assert.equal(attempt.execution_id, executionId)
  assert.equal(attempt.launch_failure_kind, "retryable")
})

test("async pre-adapter kick failure records terminal plus Attempt.launch_error", async () => {
  const { tm, parent, worker } = plannedFixture()
  const executionId = claimPlannedExecution(tm, parent.id, worker.id)
  await assert.rejects(lifecycle().runWorkerKick(tm, worker.id, executionId, async () => {
    throw Object.assign(new Error("worker module import reset"), { code: "ECONNRESET" })
  }), /import reset/)
  const stopped = tm.get(worker.id)!
  assert.equal(stopped.last_run_terminal, "error")
  assert.equal(stopped.last_run_settled_execution_id, executionId)
  const attempt = tm.get(parent.id)?.cooperation_plan?.tasks[0].attempts[0] as any
  assert.match(attempt.launch_error, /import reset/)
  assert.equal(attempt.execution_id, executionId)
  assert.equal(attempt.launch_failure_kind, "retryable")
})

test("an adapter-entered failure after a real tool call is not mislabeled or replayed as launch failure", async () => {
  const { tm, parent, worker } = plannedFixture()
  const executionId = claimPlannedExecution(tm, parent.id, worker.id)
  let providerCalls = 0
  let toolExecutions = 0
  Provider.prototype.streamChat = async function* () {
    providerCalls++
    yield { type: "tool_call_delta", index: 0, id: "939-tool", name: "get_page_text", arguments: "{}" }
    yield { type: "done", finish_reason: "tool_calls" }
  }
  await lifecycle().runWorkerKick(tm, worker.id, executionId, async markAdapterEntered => {
    await chatCreate({
      ...chatParams(tm, worker.id, async () => {
        toolExecutions++
        throw new Error("injected failure after tool execution")
      }),
      executionId,
      onModelToolEntry: markAdapterEntered,
    })
  })
  assert.equal(toolExecutions, 1)
  assert.equal(providerCalls, 1, "an executed tool failure must not auto-replay the model/tool run")
  assert.equal(tm.get(worker.id)?.last_run_terminal, "error")
  assert.equal(tm.get(worker.id)?.last_run_settled_execution_id, executionId)
  const attempt = tm.get(parent.id)?.cooperation_plan?.tasks[0].attempts[0] as any
  assert.equal(attempt.launch_error, undefined, "adapter/tool failures stay execution failures")
  assert.equal(attempt.launch_failure_kind, undefined)
  const snapshot = plans.cooperationPlanSnapshot(tm, parent.id, () => false)! as any
  assert.equal(snapshot.tasks[0].launch_retry, undefined)
  assert.equal(snapshot.automatic_dispatch, false)
})

test("retryable launch failure is confirmation-bounded and consumes the existing Attempt budget", async () => {
  const tm = new ThreadManager()
  bindDispatch(tm)
  const parent = tm.create("939-retry-parent")
  tm.update(parent.id, { agent_role: "orchestrator", orchestrator_run_id: "939-retry-run" })
  const plan = plans.createCooperationPlan(tm, parent.id, {
    tasks: [{ id: "task", goal: "Produce a sourced report", criteria: [{ id: "coverage", description: "Cover the requested source" }] }],
  })
  for (let attemptNumber = 1; attemptNumber <= 3; attemptNumber++) {
    const worker = tm.create(`939-retry-worker-${attemptNumber}`)
    tm.update(worker.id, { agent_role: "worker", parent_thread_id: parent.id, orchestrator_run_id: "939-retry-run", tool_whitelist: [] })
    plans.bindPlannedWorker(tm, parent.id, {
      plan_id: plan.id,
      plan_task_id: "task",
      plan_task_attempt: attemptNumber,
      goal: "Produce a sourced report",
    }, worker.id, () => false)
    const executionId = claimPlannedExecution(tm, parent.id, worker.id)
    assert.equal(lifecycle().recordWorkerLaunchFailure(tm, worker.id, new Error("temporary kick transport failure"), executionId), "retryable")
    const snapshot = plans.cooperationPlanSnapshot(tm, parent.id, () => false)! as any
    const task = snapshot.tasks[0]
    const handback = await collectWorkerHandback(tm, {
      workerId: worker.id,
      callerThreadId: parent.id,
      isThreadLlmActive: () => false,
    })
    assert.equal(handback.data?.task_result?.status, "ready", "no model/tool execution means no failed execution report")
    assert.equal(handback.data?.task_result?.recovery.automatic, false)
    assert.equal(handback.data?.task_result?.recovery.budget_remaining, 3 - attemptNumber)
    assert.equal(task.runtime_status, "failed")
    assert.equal(task.attempts_remaining, 3 - attemptNumber)
    assert.equal(task.launch_retry.automatic, false)
    assert.equal(task.launch_retry.requires_confirmation, attemptNumber < 3)
    assert.equal(task.launch_retry.retryable, attemptNumber < 3)
    assert.equal(task.ready, attemptNumber < 3)
    assert.equal(snapshot.automatic_dispatch, false)
    if (attemptNumber < 3) assert.equal(task.next_action, "spawn_worker_after_confirmation")
  }
})

test("auth, safe refusal, abort and security halt are never exposed as automatic/retryable launches", async () => {
  const cases = [
    { error: Object.assign(new Error("provider authentication required"), { code: "AUTH_REQUIRED" }), kind: "auth", state: "blocked", terminal: "error" },
    { error: new Error("provider returned HTTP 401"), kind: "auth", state: "blocked", terminal: "error" },
    { error: new Error("Incorrect API key"), kind: "auth", state: "blocked", terminal: "error" },
    { error: Object.assign(new Error("safe launch refused"), { code: "SAFE_REFUSAL" }), kind: "refused", state: "blocked", terminal: "error" },
    { error: Object.assign(new Error("stop requested"), { name: "AbortError" }), kind: "aborted", state: "cancelled", terminal: "aborted" },
    { error: Object.assign(new Error("security policy halted launch"), { code: "SECURITY_HALT" }), kind: "security_halt", state: "blocked", terminal: "security_halt" },
  ] as const
  for (const item of cases) {
    const { tm, parent, worker } = plannedFixture()
    const executionId = claimPlannedExecution(tm, parent.id, worker.id)
    assert.equal(lifecycle().recordWorkerLaunchFailure(tm, worker.id, item.error, executionId), item.kind)
    assert.equal(tm.get(worker.id)?.last_run_terminal, item.terminal)
    const snapshot = plans.cooperationPlanSnapshot(tm, parent.id, () => false)! as any
    const task = snapshot.tasks[0]
    assert.equal(task.runtime_status, item.state, item.kind)
    assert.equal(task.ready, false, item.kind)
    assert.equal(task.launch_retry.retryable, false, item.kind)
    assert.equal(task.launch_retry.automatic, false, item.kind)
    assert.equal(task.launch_retry.requires_confirmation, false, item.kind)
    assert.equal(snapshot.automatic_dispatch, false)
    const handback = await collectWorkerHandback(tm, {
      workerId: worker.id,
      callerThreadId: parent.id,
      isThreadLlmActive: () => false,
    })
    assert.equal(handback.data?.task_result?.status, item.kind === "aborted" ? "cancelled" : "blocked", item.kind)
    assert.equal(handback.data?.task_result?.recovery.automatic, false, item.kind)
  }
})

test("second-round crash is interrupted, releases occupancy, and cannot borrow old completed output", async () => {
  const { tm, parent, worker } = plannedFixture()
  bindDispatch(tm)
  tm.addMessage(worker.id, { thread_id: worker.id, role: "assistant", execution_thread_id: worker.id, execution_id: "939-round-1", content: "first round completed" })
  tm.update(worker.id, {
    last_run_execution_id: "939-round-1",
    last_run_settled_execution_id: "939-round-1",
    last_run_ended_at: "2026-11-30T00:00:00.000Z",
    last_run_terminal: null,
  })
  // chatCreate persists this transition before awaiting the provider; SIGKILL leaves it durable.
  tm.update(worker.id, { last_run_execution_id: "939-round-2" })

  assert.equal(occupancy.workerOccupancyStatus(tm.get(worker.id)!, { isActive: () => false }), "interrupted")
  assert.equal(occupancy.workerOccupiesSlot(tm.get(worker.id)!, { isActive: () => false }), false)
  assert.equal(occupancy.workerOccupancyStatus(tm.get(worker.id)!, { isActive: () => true }), "running")
  const listed = await dispatch.executeCompanionTool("list_workers", { __thread_id: parent.id })
  assert.equal(listed.data.workers[0].occupancy, "interrupted")
  assert.equal(listed.data.workers[0].last_run_execution_id, "939-round-2")
  assert.equal(listed.data.workers[0].last_run_settled_execution_id, "939-round-1")
  const status = await dispatch.executeCompanionTool("get_worker_status", { __thread_id: parent.id, worker_id: worker.id })
  assert.equal(status.data.occupancy, "interrupted")
  assert.equal(status.data.last_run_execution_id, "939-round-2")
  assert.equal(status.data.last_run_settled_execution_id, "939-round-1")
  assert.equal(cooperationSnapshot(tm, parent.id, { isActive: () => false }).workers[0].status, "interrupted")
  const reports = await superviseFleet({
    tm,
    parentId: parent.id,
    isActive: () => false,
    timeoutMs: 0,
    collect: async () => ({ success: true, data: { last_assistant: { content: "stale first-round report" } } }),
  })
  assert.equal(reports[0].status, "interrupted")
  assert.notEqual(reports[0].status, "completed")
})

test("three workers: one completion, one failure and one late result stay independently truthful", async () => {
  const tm = new ThreadManager()
  const parent = tm.create("939-three-parent")
  tm.update(parent.id, { agent_role: "orchestrator", orchestrator_run_id: "939-three-run" })
  const workers = ["done", "failed", "late"].map(label => {
    const worker = tm.create(`939-three-${label}`)
    tm.update(worker.id, { agent_role: "worker", parent_thread_id: parent.id, orchestrator_run_id: "939-three-run" })
    return worker
  })
  const [done, failed, late] = workers
  for (const worker of [done, failed]) {
    tm.addMessage(worker.id, { thread_id: worker.id, role: "assistant", execution_thread_id: worker.id, execution_id: `${worker.id}-execution`, content: `${worker.alias} report` })
    tm.update(worker.id, {
      last_run_execution_id: `${worker.id}-execution`,
      last_run_settled_execution_id: `${worker.id}-execution`,
      last_run_ended_at: new Date().toISOString(),
      last_run_terminal: worker.id === failed.id ? "circuit_breaker" : null,
    })
  }
  tm.update(late.id, { last_run_execution_id: "939-late-execution" })
  const active = (id: string) => id === late.id && !tm.get(late.id)?.last_run_settled_execution_id
  const collect = (workerId: string) => collectWorkerHandback(tm, {
    workerId,
    callerThreadId: parent.id,
    isThreadLlmActive: active,
  })
  const first = await superviseFleet({ tm, parentId: parent.id, isActive: active, collect, timeoutMs: 0 })
  const byId = new Map(first.map(row => [row.worker_id, row.status]))
  assert.equal(byId.get(done.id), "completed")
  assert.equal(byId.get(failed.id), "circuit_breaker")
  assert.equal(byId.get(late.id), "waiting_timeout")

  tm.addMessage(late.id, { thread_id: late.id, role: "assistant", execution_thread_id: late.id, execution_id: "939-late-execution", content: "late report arrived" })
  tm.update(late.id, {
    last_run_settled_execution_id: "939-late-execution",
    last_run_ended_at: new Date().toISOString(),
    last_run_terminal: null,
  })
  const second = await superviseFleet({ tm, parentId: parent.id, isActive: active, collect, timeoutMs: 0 })
  assert.equal(second.length, 1, "settled success/failure epochs are not collected again")
  assert.equal(second[0].worker_id, late.id)
  assert.equal(second[0].status, "completed")
})
