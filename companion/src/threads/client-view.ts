import type { ThreadManager } from "./thread-manager"

type Thread = NonNullable<ReturnType<ThreadManager["get"]>>

/** A thread index is not a cooperation checkpoint. Keep private execution
 * state in the owner store, including on unprompted background updates. */
function clientRow(row: Thread) {
  if (!row || typeof row.id !== "string" || (!row.cooperation_plan && !row.cooperation_tasks)) return row
  const { cooperation_plan: plan, cooperation_tasks: _tasks, ...fields } = row
  return {
    ...fields,
    cooperation_review: plan && Array.isArray(plan.tasks) && plan.run_id === (row.orchestrator_run_id ?? null) ? {
      plan_id: plan.id, run_id: plan.run_id, input_revision: plan.input_revision ?? 0, task_count: plan.tasks.length,
    } : null,
  }
}

/** Only envelope-owned fields, never arbitrary user documents, tools or exports. */
export function clientThreadFrame(frame: any): any {
  if (!frame || typeof frame !== "object" || typeof frame.type !== "string") return frame
  if (frame.thread?.id) frame = { ...frame, thread: clientRow(frame.thread) }
  if (frame.worker?.id) frame = { ...frame, worker: clientRow(frame.worker) }
  if (Array.isArray(frame.threads)) frame = { ...frame, threads: frame.threads.map(clientRow) }
  if (frame.type === "thread.restored" && Array.isArray(frame.restored)) frame = { ...frame, restored: frame.restored.map(clientRow) }
  return frame
}
