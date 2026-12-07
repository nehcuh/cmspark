import { requireWorkerEffectsResolved } from "./worker-effects"
import { randomUUID } from "node:crypto"
import type { ThreadManager } from "../threads/thread-manager"
import { logger } from "../logger"
import { isCancelFailure } from "../llm/transport-error"
import { scheduleWhenLlmSlotAvailable } from "./llm-loop-gate"
import { plannedExecutionStarted, plannedLaunchFailed, type LaunchFailureKind } from "./cooperation-plan"

export type { LaunchFailureKind } from "./cooperation-plan"

type WorkerRunFields = {
  last_run_execution_id?: string
  last_run_settled_execution_id?: string
  last_run_ended_at?: string | null
}

function currentWorker(tm: ThreadManager, workerId: string) {
  const worker = tm.get(workerId)
  if (!worker) throw new Error(`worker not found: ${workerId}`)
  return worker
}

/** Claim the durable execution before a kick can wait in the deferred queue. */
export function claimWorkerExecution(tm: ThreadManager, workerId: string): string {
  requireWorkerEffectsResolved(tm, currentWorker(tm, workerId))
  const executionId = randomUUID()
  tm.update(workerId, { last_run_execution_id: executionId })
  return executionId
}

/**
 * Settle only the current unsettled execution. An idle cancel must not rewrite
 * an earlier completed run; an expected id also fences late callbacks. A null
 * expectation means the captured legacy run had no id; undefined is unchecked.
 */
export function settleWorkerExecution(
  tm: ThreadManager,
  workerId: string,
  terminal: "aborted" | "security_halt" | "error",
  expectedExecutionId?: string | null,
): string | null {
  const worker = tm.get(workerId) as (WorkerRunFields & { id: string }) | undefined
  if (!worker) return null
  if (expectedExecutionId !== undefined &&
      (worker.last_run_execution_id ?? null) !== expectedExecutionId) return null
  let executionId = expectedExecutionId ?? worker.last_run_execution_id
  if (!executionId) {
    // Legacy queued workers have no id. Never manufacture a cancellation for
    // an idle worker whose previous run already ended.
    if (worker.last_run_ended_at) return null
    executionId = randomUUID()
  }
  if (worker.last_run_settled_execution_id === executionId) return null
  const endedAt = new Date().toISOString()
  tm.update(workerId, {
    last_run_execution_id: executionId,
    last_run_terminal: terminal,
    last_run_ended_at: endedAt,
    last_run_settled_execution_id: executionId,
  })
  return executionId
}

function errorText(error: unknown): { name: string; code: string; message: string } {
  const value = error as { name?: unknown; code?: unknown; error_code?: unknown; message?: unknown } | null
  return {
    name: typeof value?.name === "string" ? value.name : "",
    code: [value?.code, value?.error_code].filter(Boolean).join(" ").toUpperCase(),
    message: error instanceof Error ? error.message : String(error),
  }
}

/** Classification is only for failures proven to be before adapter/model/tool entry. */
export function classifyWorkerLaunchFailure(error: unknown): LaunchFailureKind {
  const { name, code, message } = errorText(error)
  const haystack = `${code} ${message}`
  // #939: same cancel identity as the adapter (name OR code, across the cause chain).
  if (isCancelFailure(error) || name === "AbortError" || /ABORT|CANCELLED|CANCELED/.test(code)) return "aborted"
  if (/SECURITY_HALT|SECURITY_STOP/.test(code)) return "security_halt"
  if (/SAFE_REFUSAL|SECURITY_REFUSED|POLICY_REFUSED|CONFIRMATION_DENIED|L2_DENIED/.test(code) ||
      /\b(denied|refused)\b|安全拒绝|用户拒绝|requires interactive .*confirmation|requires user confirmation/i.test(haystack)) return "refused"
  if (/AUTH|UNAUTHORIZED|FORBIDDEN|PERMISSION|API.?KEY|401|403/.test(code) ||
      /\b(401|403|authentication|unauthorized|forbidden|permission denied|invalid api key|incorrect api key)\b/i.test(message)) return "auth"
  return "retryable"
}

const trackedLaunchFailure = Symbol("workerLaunchFailureTracked")

/** Record terminal state and the existing planned Attempt, never a side registry. */
export function recordWorkerLaunchFailure(
  tm: ThreadManager,
  workerId: string,
  error: unknown,
  expectedExecutionId?: string,
): LaunchFailureKind {
  const kind = classifyWorkerLaunchFailure(error)
  if ((error as any)?.[trackedLaunchFailure]) return kind
  const before = currentWorker(tm, workerId)
  const executionId = expectedExecutionId ??
    (before.last_run_execution_id && before.last_run_execution_id !== before.last_run_settled_execution_id
      ? before.last_run_execution_id
      : claimWorkerExecution(tm, workerId))
  const settled = settleWorkerExecution(tm, workerId,
    kind === "aborted" ? "aborted" : kind === "security_halt" ? "security_halt" : "error", executionId)
  const current = tm.get(workerId)
  // chatCreate's pre-entry outer catch settles before rethrowing to this kick
  // boundary. The same execution still needs its Attempt launch checkpoint.
  const recordedExecutionId = settled ?? (current?.last_run_execution_id === executionId &&
    current.last_run_settled_execution_id === executionId ? executionId : null)
  if (recordedExecutionId) {
    const parentId = current?.parent_thread_id
    if (parentId && tm.get(parentId)?.cooperation_plan) {
      plannedLaunchFailed(tm, parentId, workerId, error, { executionId: recordedExecutionId, kind })
    }
  }
  try { Object.defineProperty(error as any, trackedLaunchFailure, { value: true }) } catch { /* primitive errors need no marker */ }
  return kind
}

/** Production queue seam: every accepted queued/started kick owns an execution id. */
export function scheduleWorkerExecution(
  tm: ThreadManager,
  workerId: string,
  run: (executionId: string) => Promise<void>,
): ReturnType<typeof scheduleWhenLlmSlotAvailable> & { executionId?: string } {
  const worker = currentWorker(tm, workerId)
  let executionId: string | undefined
  try {
    const scheduled = scheduleWhenLlmSlotAvailable(worker, workerId, () => run(executionId!), {
      onAccepted: () => {
        executionId = claimWorkerExecution(tm, workerId)
        const parentId = tm.get(workerId)?.parent_thread_id
        if (parentId && tm.get(parentId)?.cooperation_plan) {
          plannedExecutionStarted(tm, parentId, workerId, executionId)
        }
      },
    })
    return { ...scheduled, ...(executionId ? { executionId } : {}) }
  } catch (error) {
    if (executionId) {
      recordWorkerLaunchFailure(tm, workerId, error, executionId)
      try { Object.defineProperty(error as any, trackedLaunchFailure, { value: true }) } catch { /* ignore */ }
    }
    throw error
  }
}

/**
 * The sole async-kick failure boundary. Once the adapter is entered, its own
 * catch/finally owns terminal state and the error must not become launch_error.
 */
export async function runWorkerKick(
  tm: ThreadManager,
  workerId: string,
  executionId: string,
  body: (markAdapterEntered: () => void) => Promise<void>,
): Promise<void> {
  let adapterEntered = false
  try {
    await body(() => { adapterEntered = true })
  } catch (error) {
    if (!adapterEntered) {
      try {
        recordWorkerLaunchFailure(tm, workerId, error, executionId)
      } catch (trackingError) {
        logger.warn("worker.launch_failure_persist_failed", {
          thread_id: workerId,
          error: trackingError instanceof Error ? trackingError.message : String(trackingError),
        })
      }
    }
    throw error
  }
}
