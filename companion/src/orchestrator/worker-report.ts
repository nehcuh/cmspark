import { observationRows, traceDigest } from "./cooperation-evidence"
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
