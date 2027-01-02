import { observationRows, traceDigest } from "./cooperation-evidence"
import { workerEffectState } from "./worker-effects"
import { createHash } from "node:crypto"
import type { ThreadManager } from "../threads/thread-manager"
import type { CooperationResult } from "./cooperation-result"

type Worker = NonNullable<ReturnType<ThreadManager["get"]>>
type Message = ReturnType<ThreadManager["getMessages"]>[number]
type WorkerReport = { ok: false; reason: "missing" | "unreadable" | "corrupt" } | {
  ok: true; messages: Message[]; source?: Message; partial: boolean; tail: Message[]; trace: ReturnType<typeof observationRows>; fingerprint: string; unverified: boolean
}

/** The same selection and digest are used before Board commit, review and parent reporting. */
export function readWorkerReport(tm: ThreadManager, worker: Worker): WorkerReport {
  const history = tm.readThreadHistory(worker.id)
  if (!history.ok) return history
  const { messages } = history
  const execution = worker.last_run_execution_id
  const assistants = execution ? messages.filter(m => m.role === "assistant" &&
    m.thread_id === worker.id && m.execution_thread_id === worker.id && m.execution_id === execution) : []
  const latest = assistants.at(-1)
  const source = [...assistants].reverse().find(m => m.content.trim()) ?? latest
  const partial = !!source && source !== latest
  const observed = source?.content.includes('"observation"')
  const trace = source && observed ? observationRows(messages, source) : []
  const fingerprint = createHash("sha256").update(JSON.stringify([worker.id, execution ?? null,
    source?.id ?? null, source?.content ?? null, latest?.id ?? null, partial, ...(observed ? [traceDigest(trace)] : [])])).digest("hex")
  // A tool-result row follows the assistant that requested it. Earlier executions'
  // unfinished tool calls cannot keep an already-settled successor "running".
  const tail = latest ? messages.slice(messages.indexOf(latest)) : []
  return { ok: true as const, messages, source, partial, tail, trace, fingerprint,
    unverified: !source && messages.some(m => m.role === "assistant" && (!m.execution_id || !m.execution_thread_id || m.execution_thread_id !== worker.id) && m.content.trim()) }
}

export function workerReportMatches(tm: ThreadManager, worker: Worker, result: CooperationResult) {
  const read = readWorkerReport(tm, worker)
  return read.ok && result.source.thread_id === worker.id && result.source.execution_id === worker.last_run_execution_id &&
    result.source.message_id === read.source?.id && result.source.fingerprint === read.fingerprint
}

export function sourceIsCurrent(tm: ThreadManager, result: CooperationResult, worker: Worker | undefined = tm.get(result.source.thread_id)) {
  if (!worker) return result.source.verified_on_delete === true && !!result.source.fingerprint
  if (workerEffectState(worker) !== "clear" || worker.last_run_execution_id && worker.last_run_execution_id !== worker.last_run_settled_execution_id) return false
  const prefix = `${worker.last_run_ended_at ?? "not_started"}:${worker.last_run_terminal ?? "normal"}:${!!worker.paused}:`
  return result.source.version.startsWith(prefix) && workerReportMatches(tm, worker, result)
}

/** Only deletion of a still-valid source may leave a usable checkpoint.
 * Recheck both live and on-disk ownership, execution, receipts and history.
 * Do not mark the in-memory parent until the index write succeeds. */
export function checkpointRemovedSources(tm: ThreadManager, parent: Worker, removed: Map<string, Worker>,
  busy: (id: string) => boolean): Worker {
  const plan = parent.cooperation_plan
  if (!plan || plan.run_id !== parent.orchestrator_run_id) return parent
  let changed = false
  const tasks = plan.tasks.map(task => ({ ...task, attempts: task.attempts.map(attempt => {
    const { worker_id: id, result } = attempt
    if (!result || !removed.has(id) || result.source.thread_id !== id ||
        result.owner_thread_id !== parent.id || result.run_id !== plan.run_id) return attempt
    const worker = tm.get(id), disk = removed.get(id)!
    const valid = (row: Worker) => row.agent_role === "worker" && !row.paused &&
      row.parent_thread_id === parent.id && row.orchestrator_run_id === plan.run_id && sourceIsCurrent(tm, result, row)
    const verified = worker && worker.created_at === disk.created_at && !busy(id) && valid(worker) && valid(disk)
    changed = true
    return { ...attempt, result: { ...result, source: { ...result.source, verified_on_delete: verified ? true as const : undefined } } }
  }) }))
  return changed ? { ...parent, cooperation_plan: { ...plan, tasks } } : parent
}
