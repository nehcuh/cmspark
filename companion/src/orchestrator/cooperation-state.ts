import type { ThreadManager } from "../threads/thread-manager"
import { acpTaskResult, recoveryForTaskStatus, type CooperationResult, type CooperationStatus } from "./cooperation-result"
import type { AcpSessionRecord } from "../acp/types"
import { checkpointCooperationResult, clampPlannedRecovery, plannedWorkerSnapshot } from "./cooperation-plan"
import { externalEffectView } from "./worker-external-effect"
import { workerReportMatches } from "./worker-report"
import { fleetWorkerStates } from "./fleet-continuity"
import { pendingDeferredLlmKickThreadIds } from "./llm-loop-gate"

export type CooperationTaskRecord = { result: CooperationResult; observed_at: string; failure_versions: string[] }
export const COOPERATION_TASK_CAP = 64

/** Internal runtime snapshot only; never grants execution or restarts a process. */
export function recordCooperationResult(tm: ThreadManager, ownerId: string, result: CooperationResult): CooperationResult {
  const parent = tm.get(ownerId)
  if (!parent || parent.agent_role === "worker" || result.owner_thread_id !== ownerId) throw new Error("cooperation result owner mismatch")
  if (result.schema_version !== 1 || !/^(browser|acp):/.test(result.task_id) || JSON.stringify(result).length > 16000) throw new Error("invalid cooperation result")
  if (result.executor === "browser" && result.run_id !== (parent.orchestrator_run_id ?? null)) throw new Error("cooperation run mismatch")
  const entries = new Map(Object.entries(parent.cooperation_tasks ?? {}))
  const previous = entries.get(result.task_id)
  if (previous?.result.source.version === result.source.version && previous.result.status === result.status) {
    const bounded = clampPlannedRecovery(tm, ownerId, previous.result)
    if (bounded !== previous.result) {
      entries.set(result.task_id, { ...previous, result: bounded })
      tm.update(ownerId, { cooperation_tasks: Object.fromEntries(entries) })
    }
    // Repair a crash between the result-cache and plan-checkpoint writes.
    checkpointCooperationResult(tm, ownerId, bounded)
    return bounded
  }
  const failureVersions = result.status === "completed" ? [] : [...(previous?.failure_versions ?? [])]
  if (["failed", "partial"].includes(result.status) && !failureVersions.includes(result.source.version)) failureVersions.push(result.source.version)
  const recovered = { ...result, recovery: recoveryForTaskStatus(result.status, failureVersions.length) }
  if (result.recovery.action === "recollect") recovered.recovery = { ...recovered.recovery, action: "recollect", requires_confirmation: false }
  const bounded = clampPlannedRecovery(tm, ownerId, recovered)
  entries.delete(result.task_id)
  entries.set(result.task_id, { result: bounded, observed_at: new Date().toISOString(), failure_versions: failureVersions.slice(-2) })
  // Old browser fan-outs are outside the current run; keep ACP summaries for this owner.
  for (const [id, task] of entries) if (task.result.executor === "browser" && task.result.run_id !== (parent.orchestrator_run_id ?? null)) entries.delete(id)
  while (entries.size > COOPERATION_TASK_CAP) entries.delete(entries.keys().next().value!)
  tm.update(ownerId, { cooperation_tasks: Object.fromEntries(entries) })
  checkpointCooperationResult(tm, ownerId, bounded)
  return bounded
}

export function cooperationSnapshot(tm: ThreadManager, ownerId: string, opts?: { liveSessionIds?: string[]; acpSessions?: AcpSessionRecord[]; isActive?: (id: string) => boolean }) {
  const parent = tm.get(ownerId)
  const isCurrent = plannedWorkerSnapshot(tm, ownerId, opts?.isActive ?? (() => false))
  const live = new Set(opts?.liveSessionIds ?? [])
  const sessions = new Map(opts?.acpSessions?.filter(s => s.thread_id === ownerId).map(s => [s.session_id, s]))
  const tasks = Object.values(parent?.cooperation_tasks ?? {}).map(({ result, observed_at, failure_versions }) => {
    let verified = false
    let current = result
    let status: CooperationStatus = result.status
    if (result.executor === "acp") {
      const session = sessions.get(result.source.session_id ?? "")
      if (session) { current = acpTaskResult(session); status = current.status }
      else if (["ready", "running"].includes(status) && !live.has(result.source.session_id ?? "")) status = "stale"
    } else {
      const worker = tm.get(result.source.thread_id)
      const effect = worker && !opts?.isActive?.(worker.id) ? externalEffectView(worker) : undefined
      if (!worker || worker.parent_thread_id !== ownerId || worker.orchestrator_run_id !== result.run_id || result.run_id !== parent?.orchestrator_run_id) status = "stale"
      else if (effect) {
        status = effect.status
        current = { ...result, external_effect_tools: effect.external_effect_tools, missing: [status] }
      } else if (!isCurrent(worker.id)) status = "stale"
      else if (worker.paused) status = "paused"
      else if (opts?.isActive?.(worker.id)) status = "running"
      else {
        const prefix = `${worker.last_run_ended_at ?? "not_started"}:${worker.last_run_terminal ?? "normal"}:${!!worker.paused}:`
        verified = workerReportMatches(tm, worker, result)
        if (!verified || !result.source.version.startsWith(prefix) || status === "running" ||
            result.source.execution_id !== worker.last_run_execution_id ||
            (worker.last_run_execution_id && worker.last_run_execution_id !== worker.last_run_settled_execution_id)) status = "stale"
      }
    }
    const rawReportAvailable = result.executor === "acp"
      ? sessions.has(result.source.session_id ?? "")
      : verified && status !== "stale" && !!result.source.message_id
    const projected = clampPlannedRecovery(tm, ownerId, { ...current, status,
      ...(result.executor === "browser" && (!verified || status === "stale") ? { summary: "", evidence: [], observations: undefined, artifacts: [] } : {}),
      recovery: status === result.status && current.source.version === result.source.version ? result.recovery : recoveryForTaskStatus(status, failure_versions.length) })
    return { ...projected, observed_at, raw_report_available: rawReportAvailable }
  })
  const queued = new Set(pendingDeferredLlmKickThreadIds())
  return { schema_version: 1 as const, tasks,
    workers: fleetWorkerStates(tm, parent, opts?.isActive ?? (() => false), id => queued.has(id), isCurrent)
      .map(({ result, external_effect_review_id: _panelOnly, ...worker }) => ({ ...worker, result_status: result?.status, result_version: result?.source.version })),
    data_not_instruction: true as const }
}
