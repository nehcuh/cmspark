// Fleet reads only this index projection. Transcript recovery runs at startup or
// before resuming a worker. Neither tool arguments nor result bodies enter the index.
import { INTERRUPTED_ERROR_CODE, toolBlockInsertIndex, type DiskMessage } from "../llm/tool-batch-heal"
import type { ThreadManager } from "../threads/thread-manager"
import { mayHaveExternalEffect } from "../tool/external-effect"
export { mayHaveExternalEffect } from "../tool/external-effect"

export interface ExternalCall {
  assistant_id: string
  call_id: string
  tool: string
}

export interface WorkerEffects {
  thread_id: string
  execution_id: string
  status: "clear" | "check_external" | "history_unavailable"
  calls: ExternalCall[]
}

type Worker = NonNullable<ReturnType<ThreadManager["get"]>>
const KNOWN_REFUSALS = new Set(["DANGER_DENIED_BY_USER", "L2_DENIED", "INVALID_ARGS", "PLAN_READONLY", "GRANT_REQUIRED"])

function callName(value: unknown): string {
  return typeof value === "string" && /^[a-zA-Z0-9_.:-]{1,180}$/.test(value) ? value : "unknown_tool"
}

function sameCall(left: ExternalCall, right: ExternalCall): boolean {
  return left.assistant_id === right.assistant_id && left.call_id === right.call_id && left.tool === right.tool
}

function ownedProjection(worker: Worker): WorkerEffects | undefined {
  const projection = worker.worker_effects
  if (worker.agent_role === "worker" && projection?.thread_id === worker.id &&
      projection.execution_id === (worker.last_run_execution_id ?? "")) return projection
}

function validProjection(projection: WorkerEffects): boolean {
  if (!Array.isArray(projection.calls) || !projection.calls.every(call =>
    call && typeof call.assistant_id === "string" && typeof call.call_id === "string" &&
    typeof call.tool === "string" && callName(call.tool) === call.tool)) return false
  switch (projection.status) {
    case "clear": return projection.calls.length === 0
    case "check_external": return projection.calls.length > 0
    case "history_unavailable": return projection.calls.length === 0
    default: return false
  }
}

export function workerEffectState(worker: Worker): WorkerEffects["status"] {
  const projection = ownedProjection(worker)
  return projection ? validProjection(projection) ? projection.status : "history_unavailable" : "clear"
}

export function unconfirmedExternalEffectTools(worker: Worker): string[] {
  if (workerEffectState(worker) !== "check_external") return []
  return [...new Set(worker.worker_effects!.calls.map(call => call.tool))]
}

// unpairedToolCallsFromAssistant also accepts synthetic INTERRUPTED rows for API
// schema repair. Only a durable, attributable real outcome settles an external effect.
function trustedReceipt(rows: DiskMessage[], assistantIndex: number, call: ExternalCall): boolean {
  const assistant = rows[assistantIndex]
  if (assistant.tool_calls?.filter(item => item.id === call.call_id).length !== 1) return false
  const end = toolBlockInsertIndex(rows, assistantIndex)
  for (let index = assistantIndex + 1; index < end; index++) {
    const row = rows[index]
    if (row.thread_id !== assistant.thread_id || row.effect_receipt === "unconfirmed") continue
    for (const entry of row.tool_calls ?? []) {
      const result = entry.result
      if (entry.id !== call.call_id || callName(entry.tool_name ?? entry.name ?? entry.function?.name) !== call.tool) continue
      if (!result || result.error_code === INTERRUPTED_ERROR_CODE) continue
      if (result.success === true || (row.effect_receipt === "acknowledged" && result.success === false)) return true
      // Old local timeouts/disconnects and peer failures shared success:false.
      // An old explicit pre-dispatch refusal is safe even without reply provenance.
      const code = result.error_code ?? (result.data as { error_code?: string } | undefined)?.error_code
      if (result.success === false && typeof code === "string" && KNOWN_REFUSALS.has(code)) return true
    }
  }
  return false
}

function recoveryCalls(rows: DiskMessage[], worker: Worker, prior?: WorkerEffects): ExternalCall[] {
  const pending = [...(prior?.calls ?? [])]
  const execution = worker.last_run_execution_id
  const unsettled = execution ? worker.last_run_settled_execution_id !== execution : !worker.last_run_ended_at
  for (let index = 0; index < rows.length; index++) {
    const assistant = rows[index]
    if (assistant.role !== "assistant" || !assistant.id || assistant.thread_id !== worker.id || assistant.incomplete_tools) continue
    const owned = execution && assistant.execution_thread_id === worker.id && assistant.execution_id === execution
    // Pre-epoch archives lack ownership tags. They can require inspection but
    // cannot establish a successful current run. Ignore settled unrelated history.
    const untagged = !assistant.execution_thread_id && !assistant.execution_id && unsettled
    if (!owned && !untagged) continue
    for (const entry of assistant.tool_calls ?? []) {
      const tool = callName(entry.function?.name ?? entry.tool_name ?? entry.name)
      if (!entry.id || !mayHaveExternalEffect(tool)) continue
      const call = { assistant_id: assistant.id, call_id: entry.id, tool }
      const existing = pending.findIndex(item => sameCall(item, call))
      // New runs mark individual tools on actual entry. In an old batch it is
      // impossible to distinguish a started tool from an unstarted sibling.
      if (prior && existing < 0) continue
      if (trustedReceipt(rows, index, call)) {
        if (existing >= 0) pending.splice(existing, 1)
      } else if (existing < 0) {
        pending.push(call)
      }
    }
  }
  return pending
}

/** Compute a correction without writing, so daemon boot can persist a whole migration once. */
export function workerEffectsCorrection(tm: ThreadManager, worker: Worker): WorkerEffects | undefined {
  if (worker.agent_role !== "worker") return
  const execution = worker.last_run_execution_id ?? ""
  const prior = ownedProjection(worker)
  if (prior?.status === "clear" && validProjection(prior)) return
  if (!prior && !execution && worker.last_run_ended_at) return
  const read = tm.readThreadHistory(worker.id)
  const usable = read.ok && read.messages.every(row => row.tool_calls == null ||
    (Array.isArray(row.tool_calls) && row.tool_calls.every(entry => entry && typeof entry === "object")))
  const knownCalls = prior && validProjection(prior) && prior.status === "check_external" ? prior : undefined
  const calls = usable ? recoveryCalls(read.messages, worker, knownCalls) : knownCalls?.calls ?? []
  const status = calls.length ? "check_external" : usable ? "clear" : "history_unavailable"
  if (!prior && !execution && status === "clear") return
  if (prior?.status === status && JSON.stringify(prior.calls) === JSON.stringify(calls)) return
  return { thread_id: worker.id, execution_id: execution, status, calls }
}

export function recoverWorkerEffects(tm: ThreadManager): void {
  const changed: WorkerEffects[] = []
  for (const worker of tm.list({ include_trashed: true })) {
    const correction = workerEffectsCorrection(tm, worker)
    if (correction) changed.push(correction)
  }
  if (changed.length) tm.setWorkerEffectsBatch(changed)
}

export function reconcileWorkerEffects(tm: ThreadManager, worker: Worker): WorkerEffects["status"] {
  const correction = workerEffectsCorrection(tm, worker)
  if (!correction) return workerEffectState(worker)
  tm.setWorkerEffects(worker.id, correction)
  return correction.status
}

export function requireWorkerEffectsResolved(tm: ThreadManager, worker: Worker): void {
  if (reconcileWorkerEffects(tm, worker) !== "clear") {
    throw Object.assign(new Error("请先核实上次执行的外部结果，再通过父任务明确批准新的尝试。"), { code: "WORKER_EFFECT_REVIEW_REQUIRED" })
  }
}

export function beginWorkerEffect(tm: ThreadManager, threadId: string, execution: string, assistant: string, callId: string, name: string): ExternalCall | undefined {
  if (!mayHaveExternalEffect(name)) return
  const worker = tm.get(threadId)
  if (!worker || worker.last_run_execution_id !== execution || worker.last_run_settled_execution_id === execution) {
    throw Error("Worker execution changed before tool entry")
  }
  if (workerEffectState(worker) !== "clear") throw Error("WORKER_EFFECT_REVIEW_REQUIRED")
  const call = { assistant_id: assistant, call_id: callId, tool: callName(name) }
  tm.setWorkerEffects(threadId, { thread_id: threadId, execution_id: execution, status: "check_external", calls: [call] })
  return call
}

/** The archive write has succeeded. Fold its correlated outcome into the normal index write. */
export function acknowledgedWorkerEffects(worker: Worker, rows: DiskMessage[], receipt: DiskMessage): WorkerEffects | undefined {
  if (receipt.role !== "tool" || receipt.effect_receipt !== "acknowledged" || workerEffectState(worker) !== "check_external") return
  const prior = worker.worker_effects!
  const receiptIndex = rows.indexOf(receipt)
  let index = receiptIndex - 1
  while (index >= 0 && rows[index].role === "tool") index--
  const assistant = rows[index]
  if (!assistant || assistant.role !== "assistant" || assistant.execution_thread_id !== worker.id ||
      assistant.execution_id !== prior.execution_id || assistant.thread_id !== worker.id) return
  const calls = prior.calls.filter(call => call.assistant_id !== assistant.id || !trustedReceipt(rows, index, call))
  if (calls.length === prior.calls.length) return
  return { ...prior, status: calls.length ? "check_external" : "clear", calls }
}
