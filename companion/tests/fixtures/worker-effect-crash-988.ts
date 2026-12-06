// Only the parent test supplies this child with an isolated data directory and loopback peer.
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { once } from "node:events"
import { WebSocket } from "ws"
import { getConfig, initDataDir, saveConfig } from "../../src/config"
import { bindChatEvidenceScope } from "../../src/business-evidence/chat-scope"
import { HistoryStore } from "../../src/history/store"
import { chatCreate } from "../../src/llm/adapter"
import { OpenAIProvider } from "../../src/llm/providers/openai"
import { armFleetFollowup, chooseFleetFollowup, fleetWorkerStates, reconcileFleetFollowup } from "../../src/orchestrator/fleet-continuity"
import { runWorkerKick, scheduleWorkerExecution } from "../../src/orchestrator/worker-lifecycle"
import { buildFleetSnapshot } from "../../src/orchestrator/fleet"
import { handleFleetFollowupChoice } from "../../src/message-router/handlers/fleet-followup"
import { validateWsMessage } from "../../src/ws/validate"
import { createToolExecutor, executeCompanionTool, getWsAuthState, handleToolResult, securityConfirmations, seedExtensionWsAuthForTests, seedThreadManagerForTests } from "../../src/server"
import { isFullAutonomyCruise } from "../../src/security-arm"
import { SkillEngine } from "../../src/skills/skill-engine"
import { runL2ToolAdmission } from "../../src/tool/l2-admission"

type Params = Record<string, any>
type Saved = { parent: string; worker: string; execution: string; approval: Params }
const goal = "Open the owned test page exactly once and report the result."
const tool = "create_tab"
const endpoint = "https://example.invalid/owned-worker-effect"
const fact = "Owned local page was opened."
const notify = (type: string, data: unknown) => process.send!({ type, data })

async function main() {
  assert(process.send && process.env.CMSPARK_DATA_DIR)
  const [stage, mode, port] = process.argv.slice(2)
  await initDataDir()
  const tm = seedThreadManagerForTests()
  const peer = new WebSocket("ws://127.0.0.1:" + Number(port))
  await once(peer, "open")
  seedExtensionWsAuthForTests(peer, { origin: "chrome-extension://owned-effect" })
  const panelSession = { surface: "panel", isCurrentSession: () => peer.readyState === WebSocket.OPEN && getWsAuthState(peer)?.authenticated === true }
  peer.on("message", raw => {
    const frame = JSON.parse(String(raw))
    if (frame.type === "security.confirmation.response")
      securityConfirmations.respondFrom(frame.confirmation_id, frame.approved, peer)
    if (frame.type === "tool.result") handleToolResult(frame, peer)
  })
  const config = { ...getConfig().llm, protocol: "openai" as const, api_key: "local-fixture", base_url: "http://127.0.0.1:9",
    model_name: "local-fixture", context_window: 65536, context_compaction: "off" as const }
  const admit = (parent: string, params: Params) => runL2ToolAdmission({
    toolName: "spawn_worker", finalParams: params, toolCallId: randomUUID(), startedAt: Date.now(),
    ws: peer, sessionId: "owned-peer", actingThreadId: parent, isOutboundMcpCall: false,
    logToolFinish() {}, securityConfirmations, getThreadManager: () => tm, getCachedTabUrl: () => undefined,
    getDomainFromUrl: () => "", computerRateLimiter: async () => { throw Error("unexpected rate limiter") },
    activeTrayConfirmsByWs: new WeakMap(), clients: new Set([peer]),
    wsAuthGet: ws => ws === peer ? { ...getWsAuthState(ws)!, surface: "panel" } : undefined,
  })
  let recoveryKicks = 0
  const noKick = () => { recoveryKicks++; throw Error("recovery unexpectedly dispatched a worker") }
  const call = (name: string, params: Params) => executeCompanionTool(name, params, undefined, { kickWorkerChat: noKick })
  if (stage === "recover") {
    notify("ready", {})
    const [saved] = await once(process, "message") as [Saved]
    const { parent, worker, execution, approval } = saved
    const workerStates = () => fleetWorkerStates(tm, tm.get(parent), () => false)
    const collect = () => call("collect_handback", { __thread_id: parent, worker_id: worker })
    const frames: string[] = []
    const tick = () => reconcileFleetFollowup(tm, { active: () => false, send: frame => frames.push(frame.type),
      collect: (_parent, id) => { assert.equal(id, worker); return collect() } })
    const before = workerStates()[0]
    const oldToken = await call("spawn_worker", approval)
    assert.equal(oldToken.success, false, "a previous process's approval must not launch a new worker")
    if (mode === "plan") {
      const { security_token: _expired, ...retry } = approval
      const stale = await admit(parent, retry)
      assert.equal(stale.ok, false, "a stale plan attempt is refused before approval")
      assert.equal((await call("spawn_worker", { ...retry, plan_task_attempt: 2 })).success, false)
    }
    const raw = await collect()
    await tick()
    await tick()
    const live = tm.get(worker)!
    const history = new HistoryStore()
    const historyRows = (await history.query({ thread_id: worker, tool_name: tool })).length
    history.close()
    const plan = mode === "plan" ? (await call("cooperation_status", { __thread_id: parent })).data.plan : undefined
    const messages = tm.getMessages(parent).filter(row => row.id.startsWith("fleet-followup-"))
    const panelRow = () => buildFleetSnapshot(tm).workers.find(row => row.id === worker)!
    const status = panelRow()
    let reviewResult: Record<string, unknown> = {}
    if (!live.last_run_settled_execution_id) {
      const { security_token: _old, ...intent } = approval
      if (mode === "plan") intent.plan_task_attempt = 2
      const retry = async () => {
        const admission = await admit(parent, { ...intent })
        const result = admission.ok ? await call("spawn_worker", admission.finalParams) : admission.result
        return { accepted: result.success, code: result.error_code ?? result.data?.error_code }
      }
      const manual = await retry()
      const security = getConfig().security
      saveConfig({ security: { ...security, allow_all_schemes: true, auto_approve_dangerous: true, auto_approve_enterprise_tools: true } })
      assert(isFullAutonomyCruise(getConfig().security))
      const cruise = await retry()
      saveConfig({ security })
      const offer = status.external_effect_review_id
      assert(offer, "a bound panel review action must be available")
      const request = { type: "fleet.followup.choose", action: "verify_external_effect" as const,
        thread_id: parent, worker_id: worker, offer_id: offer, user_gesture: true }
      assert.equal(validateWsMessage(request).valid, true)
      // Like the other dispatch integration tests, this fixture supplies an already-authenticated panel session.
      const reviewed = await handleFleetFollowupChoice(request, tm, panelSession)
      assert.equal(reviewed.type, "fleet.status")
      assert(!("followup_error" in reviewed))
      const duplicateReview = await handleFleetFollowupChoice(request, tm, panelSession)
      const afterReviewPlan = mode === "plan" ? (await call("cooperation_status", { __thread_id: parent })).data.plan.tasks[0] : undefined
      const fresh = await admit(parent, { ...intent })
      assert(fresh.ok, "after verification a fresh, scoped L2 approval is reachable")
      const stillUnreadable = await collect()
      assert.equal(tm.get(parent)?.mission_board?.facts.length ?? 0, 0, "verification does not turn an interrupted attempt into a fact")
      assert.deepEqual(tm.getMessages(parent).filter(row => row.id.startsWith("fleet-followup-")).map(row => row.id),
        messages.map(row => row.id), "verification does not publish another parent report")
      reviewResult = { manual, cruise, review: offer, afterReview: panelRow().task_status,
        afterReviewPlanAction: afterReviewPlan?.next_action, afterReviewPlanReady: afterReviewPlan?.ready,
        duplicatedReviewRefused: "followup_error" in duplicateReview, oldCollectAfterReview: stillUnreadable.success }
    }
    notify("result", {
      state: before.status, toolStatus: status.task_status, effectTools: status.external_effect_tools, ...reviewResult, execution: live.last_run_execution_id, settled: live.last_run_settled_execution_id ?? null,
      workers: tm.list().filter(t => t.parent_thread_id === parent && t.agent_role === "worker").length,
      historyRows, recoveryKicks, workerToolRows: tm.getMessages(worker).filter(row => row.role === "tool").length,
      collect: raw.success, code: raw.error_code, automatic: raw.data?.task_result?.recovery.automatic,
      facts: tm.get(parent)!.mission_board?.facts.map(f => f.claim) ?? [], frames, messages: messages.map(row => row.content),
      attempts: plan?.tasks[0].attempts.map((a: any) => [a.number, a.worker_id, a.execution_id]),
      planState: plan?.tasks[0].runtime_status, ready: plan?.tasks[0].ready, planAction: plan?.tasks[0].next_action, automaticDispatch: plan?.automatic_dispatch,
    })
    assert.equal(live.last_run_execution_id, execution)
    peer.terminate()
    return
  }
  const parent = tm.create("Owned worker effect")
  tm.update(parent.id, { last_run_execution_id: randomUUID(), board_mode: true })
  const args: Params = { __thread_id: parent.id, goal, tool_allow: [tool] }
  if (mode === "plan") {
    const result = await call("cooperation_plan", { __thread_id: parent.id,
      tasks: [{ id: "visit", goal, required_tools: [tool], criteria: [{ id: "receipt", description: "Check the local receipt" }] }] })
    assert.equal(result.success, true, result.error)
    Object.assign(args, { plan_id: result.data.plan.id, plan_task_id: "visit", plan_task_attempt: 1 })
  }
  const admitted = await admit(parent.id, args)
  assert(admitted.ok, "the panel must positively approve the actual bound spawn")
  const history = new HistoryStore()
  await history.waitReady()
  if (stage === "crash") {
    const record = history.record.bind(history)
    history.record = async row => {
      if (row.tool_name !== tool) return record(row)
      assert.equal(row.success, 1)
      notify("before-first-receipt", { worker: row.thread_id, tool: row.tool_name })
      // External tool.result reached the adapter. Freeze at its first durable receipt until SIGKILL.
      return new Promise<never>(() => {})
    }
  }
  let calls = 0
  OpenAIProvider.prototype.complete = async () => ({ content: "Owned title" })
  OpenAIProvider.prototype.streamChat = async function* (request) {
    assert(request.tools?.some(entry => entry.function.name === tool), "declared tool is available on the real worker")
    if (calls++ === 0) {
      yield { type: "tool_call_delta", index: 0, id: "owned-effect", name: tool, arguments: JSON.stringify({ url: endpoint, active: false }) }
      yield { type: "done", finish_reason: "tool_calls" }
    } else {
      yield { type: "token", text: JSON.stringify({ schema_version: 1, facts: [{ claim: fact }] }) }
      yield { type: "done", finish_reason: "stop" }
    }
  }
  const result = await executeCompanionTool("spawn_worker", admitted.finalParams, undefined, {
    kickWorkerChat: ({ threadId, message }) => {
      const scheduled = scheduleWorkerExecution(tm, threadId, executionId => runWorkerKick(tm, threadId, executionId, async enter => {
        notify("execution", { worker: threadId, execution: executionId })
        await chatCreate({ threadId, message, skillIds: [], skipUserMessage: true, executionId, onModelToolEntry: enter,
          config, threadManager: tm, skillEngine: new SkillEngine(), historyStore: history, sendToExtension() {},
          executeTool: bindChatEvidenceScope(createToolExecutor(peer), threadId) })
        history.close()
        notify("settled", {})
      }))
      assert(scheduled.executionId)
    },
  })
  assert.equal(result.success, true, result.error)
  const worker = result.data.worker_id
  const epoch = tm.get(parent.id)!.last_run_execution_id!
  armFleetFollowup(tm, parent.id, epoch, [worker], config)
  assert(chooseFleetFollowup(tm, parent.id, tm.get(parent.id)!.fleet_followup!.offer_id!, "wait"))
  const duplicate = await call("spawn_worker", admitted.finalParams)
  assert.equal(duplicate.success, false, "duplicate approval delivery cannot dispatch a second worker")
  assert.equal(recoveryKicks, 0)
  notify("saved", { parent: parent.id, worker, execution: tm.get(worker)!.last_run_execution_id, approval: admitted.finalParams })
}

main().catch(error => { process.send!({ type: "failure", data: String(error?.stack ?? error) }, () => process.exit(1)) })
