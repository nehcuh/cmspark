import { createHash } from "node:crypto"
import { isThreadRunActiveOrQueued } from "../llm/active-runs"
import type { ThreadManager } from "../threads/thread-manager"
import { unconfirmedExternalEffectTools, workerEffectState } from "./worker-effects"

type Thread = NonNullable<ReturnType<ThreadManager["get"]>>

export const EXTERNAL_EFFECT_ERROR = "COOPERATION_EXTERNAL_EFFECT_UNCONFIRMED"
export const EXTERNAL_EFFECT_GUIDANCE = "请先核对目标系统中的实际结果，在任务面板确认后，再按需申请新的尝试。"
export const EXTERNAL_EFFECT_REVIEWED_GUIDANCE = "已人工核对。原执行没有可采信的回执，如仍有缺口，可按现有派工流程申请新的尝试。"

/** The acknowledgement is scoped to the precise outstanding calls. A fresh call or execution needs a new check. */
export function externalEffectView(worker: Thread) {
  const tools = unconfirmedExternalEffectTools(worker)
  if (!tools.length) return undefined
  const reviewId = createHash("sha256").update(JSON.stringify([worker.parent_thread_id,
    worker.orchestrator_run_id, worker.id, worker.last_run_execution_id, worker.worker_effects])).digest("hex")
  const reviewed = reviewId === worker.worker_external_effect_review_id
  return { status: reviewed ? "external_effect_reviewed" as const : "external_effect_unconfirmed" as const,
    external_effect_tools: tools, ...(reviewed ? {} : { external_effect_review_id: reviewId }) }
}

/** Model-facing status for an owned worker. Only the live panel receives the acknowledgement identifier. */
export function externalEffectToolStatus(parent: Thread | undefined | null, worker: Thread, active: (id: string) => boolean) {
  if (!parent?.orchestrator_run_id || parent.agent_role === "worker" || worker.parent_thread_id !== parent.id ||
      worker.orchestrator_run_id !== parent.orchestrator_run_id || active(worker.id)) return undefined
  const effect = externalEffectView(worker)
  return effect && { task_status: effect.status, external_effect_tools: effect.external_effect_tools,
    suggested_action: effect.status === "external_effect_unconfirmed" ? EXTERNAL_EFFECT_GUIDANCE : EXTERNAL_EFFECT_REVIEWED_GUIDANCE }
}

/** Invoked only from the live panel gesture handler; this never makes the old result collectable. */
export function verifyWorkerExternalEffect(tm: ThreadManager, parentId: string, workerId: string, reviewId: string): boolean {
  const worker = tm.get(workerId), parent = tm.get(parentId)
  if (!parent?.orchestrator_run_id || parent.agent_role === "worker" || parent.trashed_at || parent.archived_at ||
      worker?.agent_role !== "worker" || worker.parent_thread_id !== parentId || worker.orchestrator_run_id !== parent.orchestrator_run_id ||
      worker.trashed_at || worker.archived_at || isThreadRunActiveOrQueued(workerId) || !reviewId ||
      externalEffectView(worker)?.external_effect_review_id !== reviewId) return false
  const previous = worker.worker_external_effect_review_id
  try { return !!tm.update(workerId, { worker_external_effect_review_id: reviewId }) }
  catch (error) {
    // update() applies the in-memory index before writing it. A failed save must keep dispatch blocked.
    worker.worker_external_effect_review_id = previous
    throw error
  }
}

type PlanScope = { plan_id?: unknown; plan_task_id?: unknown }

/** Bind normal approval to operator checks for this task. Unbound goals/teams can repeat any operation in the run. */
export function externalEffectDispatchState(tm: ThreadManager, parentId: string, params?: PlanScope, active = isThreadRunActiveOrQueued) {
  const parent = tm.get(parentId)
  const neutral = { approvalScope: "default", block: undefined }
  if (!parent?.orchestrator_run_id || parent.agent_role === "worker") return neutral
  const plan = parent.cooperation_plan
  const task = plan?.id === params?.plan_id && plan?.run_id === parent.orchestrator_run_id
    ? plan.tasks.find(item => item.id === params?.plan_task_id) : undefined
  const reviews: string[] = []
  for (const worker of tm.list({ include_trashed: true })) {
    if (worker.agent_role !== "worker" || worker.parent_thread_id !== parentId ||
        worker.orchestrator_run_id !== parent.orchestrator_run_id) continue
    const assigned = task && plan?.tasks.find(item => item.attempts.some(attempt => attempt.worker_id === worker.id))
    if (assigned && assigned.id !== task!.id) continue
    // Earlier approvals stay invalid while the worker is active or its current effect has a later real receipt.
    if (worker.worker_external_effect_review_id) reviews.push(worker.worker_external_effect_review_id)
    if (active(worker.id)) continue
    if (workerEffectState(worker) === "history_unavailable") {
      return { ...neutral, block: { error_code: "WORKER_HISTORY_UNAVAILABLE", error: "无法核对子任务执行记录。请先恢复记录，再决定是否重新派工。" } }
    }
    const effect = externalEffectView(worker)
    if (effect?.status === "external_effect_unconfirmed") {
      const restore = worker.trashed_at ? "请先从回收站还原该子任务。" : worker.archived_at ? "请先从归档还原该子任务。" : ""
      return { ...neutral, block: { error_code: EXTERNAL_EFFECT_ERROR, error: restore + EXTERNAL_EFFECT_GUIDANCE } }
    }
  }
  if (!reviews.length) return neutral
  return { approvalScope: createHash("sha256").update(JSON.stringify([parent.id, parent.orchestrator_run_id, reviews.sort()])).digest("hex"), block: undefined }
}
