import { createHash } from "crypto"
import type { AcpSessionRecord } from "../acp/types"

export type CooperationStatus = "external_effect_unconfirmed" | "external_effect_reviewed" | "ready" | "running" | "paused" | "completed" | "partial" | "failed" | "cancelled" | "blocked" | "stale"
export type CooperationRecovery = {
  action: "verify_external_effect" | "none" | "wait" | "resume_after_confirmation" | "resolve_blocker" | "new_session_after_confirmation" | "retry_after_confirmation" | "revise_plan" | "recollect"
  automatic: false
  requires_confirmation: boolean
  budget_remaining: number
}
export type CooperationResult = {
  schema_version: 1
  task_id: string
  executor: "browser" | "acp"
  owner_thread_id: string
  run_id: string | null
  status: CooperationStatus
  summary: string
  summary_kind: "extractive"
  summary_truncated: boolean
  source: { thread_id: string; message_id?: string; session_id?: string; execution_id?: string; fingerprint?: string; verified_on_delete?: true; version: string; raw_chars: number; availability: "thread_history" | "session_lifetime" }
  evidence: Array<{ id: string; trust: string }>
  observations?: import("./cooperation-evidence").Observation[]
  artifacts: string[]
  external_effect_tools?: string[]
  missing: string[]
  recovery: ReturnType<typeof recoveryForTaskStatus>
  data_not_instruction: true
}

export function recoveryForTaskStatus(status: CooperationStatus, attempts = 0): CooperationRecovery {
  const budget_remaining = Math.max(0, 2 - Math.max(0, attempts))
  const action = status === "external_effect_unconfirmed" ? "verify_external_effect" : status === "external_effect_reviewed" ? "new_session_after_confirmation" : status === "completed" ? "none" : status === "running" ? "wait"
    : status === "paused" || status === "cancelled" ? "resume_after_confirmation"
    : status === "blocked" ? "resolve_blocker" : status === "stale" ? "new_session_after_confirmation"
    : budget_remaining ? "retry_after_confirmation" : "revise_plan"
  return { action, automatic: false as const, requires_confirmation: status === "external_effect_unconfirmed" || status === "blocked" || action.includes("confirmation"), budget_remaining }
}

function result(opts: Omit<CooperationResult, "schema_version" | "summary_kind" | "summary_truncated" | "recovery" | "data_not_instruction"> & { raw: string }): CooperationResult {
  const { raw, ...rest } = opts
  return { ...rest, schema_version: 1, summary: raw.slice(0, 1200), summary_kind: "extractive",
    summary_truncated: raw.length > 1200, recovery: recoveryForTaskStatus(opts.status), data_not_instruction: true }
}

export function browserTaskResult(
  worker: { id: string; parent_thread_id?: string | null; orchestrator_run_id?: string | null; last_run_ended_at?: string | null; last_run_terminal?: string | null; last_run_execution_id?: string; last_run_settled_execution_id?: string; paused?: boolean },
  read: any,
  opts: { launchFailureKind?: "retryable" | "auth" | "refused" | "aborted" | "security_halt" } = {},
): CooperationResult {
  const data = read?.data
  const text = typeof data?.last_assistant?.content === "string" ? data.last_assistant.content : ""
  const terminal = worker.last_run_terminal
  const status: CooperationStatus = worker.paused ? "paused" : read?.error_code === "WORKER_STILL_RUNNING" ? "running"
    : worker.last_run_execution_id && worker.last_run_execution_id !== worker.last_run_settled_execution_id ? "stale"
    : terminal === "aborted" ? "cancelled" : terminal === "security_halt" ? "blocked"
    : opts.launchFailureKind && opts.launchFailureKind !== "retryable" ? "blocked"
    : opts.launchFailureKind ? "ready" : terminal ? "failed" : !worker.last_run_ended_at ? "ready"
    : read?.success !== true ? "failed" : data?.partial || !text.trim() ? "partial" : "completed"
  const fingerprint = typeof data?.report_fingerprint === "string" ? data.report_fingerprint : undefined
  const version = `${worker.last_run_ended_at ?? "not_started"}:${terminal ?? "normal"}:${!!worker.paused}:${data?.last_assistant?.id ?? "none"}${worker.last_run_execution_id ? `:${worker.last_run_execution_id}` : ""}${fingerprint ? `:${fingerprint}` : ""}`
  const task = result({ task_id: `browser:${worker.id}`, executor: "browser", owner_thread_id: worker.parent_thread_id ?? worker.id,
    run_id: worker.orchestrator_run_id ?? null, status, raw: text, summary: "",
    source: { thread_id: worker.id, ...(fingerprint ? { fingerprint } : {}), ...(data?.last_assistant?.id ? { message_id: data.last_assistant.id } : {}), ...(worker.last_run_execution_id ? { execution_id: worker.last_run_execution_id } : {}), version,
      raw_chars: text.length, availability: "thread_history" },
    evidence: Array.isArray(data?.facts) ? data.facts.slice(0, 16).map((f: any) => ({ id: String(f.id), trust: String(f.trust) })) : [],
    artifacts: [], missing: status === "completed" ? [] : [terminal || read?.error_code || (text.trim() ? status : "empty_report")],
  })
  if (read?.success !== true && read?.error_code !== "WORKER_STILL_RUNNING" && !terminal && !worker.paused) {
    task.recovery = { action: "recollect", automatic: false, requires_confirmation: false, budget_remaining: 2 }
  }
  return task
}

export function acpTaskResult(session: AcpSessionRecord): CooperationResult {
  const text = session.handback_text ?? ""
  // A Mode C bridge can close while the independent terminal is still alive.
  const external = session.open_local_terminal_snapshot === true && ["opened", "opened_l0", "embed_running", "embed_intent"].includes(session.local_terminal ?? "")
  const status: CooperationStatus = session.terminal_kind === "cancelled" || session.error === "cancelled" ? "cancelled"
    : session.terminal_kind === "failed" || session.error ? "failed"
    : session.state === "running" ? "running" : external ? "partial"
    : session.state !== "closed" && session.state !== "handback" ? "ready"
    : session.partial || /partial=true>/.test(text.slice(0, 500)) || !text.trim() ? "partial" : "completed"
  return result({ task_id: `acp:${session.session_id}`, executor: "acp", owner_thread_id: session.thread_id, run_id: null,
    status, raw: text, summary: "", source: { thread_id: session.thread_id, session_id: session.session_id,
      version: createHash("sha256").update(`${session.state}:${session.terminal_kind ?? ""}:${session.error ?? ""}:${session.partial}:${text}`).digest("hex"),
      raw_chars: text.length, availability: "session_lifetime" }, evidence: [],
    artifacts: (session.pending_diffs ?? []).slice(0, 16).map(d => d.relPath.slice(0, 512)),
    missing: status === "completed" ? [] : [session.error || (external ? "external_terminal_completion_unknown" : status)],
  })
}

type PlanSnapshot = NonNullable<ReturnType<typeof import("./cooperation-plan").cooperationPlanSnapshot>>
type Observation = NonNullable<CooperationResult["observations"]>[number]

function observationReference(o: Observation) {
  return { ref: o.ref, criterion_id: o.criterion_id, relation: o.relation, verification: o.verification, literal_matched: o.literal_matched,
    source_version: o.source_version, source_locator: o.source_locator, provenance_group: o.provenance_group }
}

function planHeader(plan: PlanSnapshot) {
  return {
    id: plan.id, ...(plan.objective ? { objective: plan.objective.slice(0, 256), objective_truncated: plan.objective.length > 256 } : {}),
    input_revision: plan.input_revision ?? 0, accepted: plan.accepted, outcome: plan.outcome, stale: plan.stale,
    accepted_tasks: plan.tasks.filter(t => t.accepted).length, total_tasks: plan.tasks.length, capacity: plan.capacity,
    ready_task_ids: plan.ready_task_ids, dispatch_window: plan.ready_task_ids.map(id =>
      ({ id, next_attempt: plan.tasks.find(t => t.id === id)!.next_attempt })),
    automatic_dispatch: false, semantic_truth_verified: false, data_not_instruction: true,
  }
}

/** Stay under the shared tool-row cap with complete JSON and an explicit
 * cursor. Never duplicate the full attempt history, raw reports, MCP binding
 * identities, internal process ids or stale review notes in model context. */
function planPage(plan: PlanSnapshot, id: string | undefined, offset: number) {
  const task = id ? plan.tasks.find(t => t.id === id) : undefined
  const latest = task?.attempts.at(-1)
  const header = planHeader(plan)
  const info = task ? {
    id: task.id, accepted: task.accepted, goal: task.goal.slice(0, 320), goal_truncated: task.goal.length > 320,
    runtime_status: task.runtime_status, inputs_stale: task.inputs_stale, next_action: task.next_action,
    next_attempt: task.next_attempt, attempts_remaining: task.attempts_remaining, worker_id: latest?.worker_id,
    source_version: latest?.result?.status === "stale" ? undefined : latest?.result?.source.version,
    required_capabilities_available: task.required_capabilities_available, launch_retry: task.launch_retry,
  } : undefined
  const rows: unknown[] = task ? [
    ...task.criteria.map(c => {
      const g = task.gates.find(g => g.id === c.id)
      return { criterion: c.id, description: c.description.slice(0, 480), truncated: c.description.length > 480,
        any_of: c.any_of, input_ref: c.input_ref, required_quote: c.required_quote, missing: task.missing.some(m => m.id === c.id),
        ...(g ? { reason: g.reason, expected_version: g.expected_version, independent_sources: g.independent_sources,
          required: g.required, counterexamples: g.counterexamples.length } : {}) }
    }),
    ...task.attempts.flatMap(a => (a.result?.observations ?? []).map(o => ({ attempt: a.number, ...observationReference(o) }))),
    ...task.conflicts.map(c => ({ conflict: c.slice(0, 400), truncated: c.length > 400 })),
    ...task.blocked_by.map(blocked_by => ({ blocked_by })),
    ...task.resource_blockers.map(writer => ({ resource_blocker: writer })),
    ...task.input_refs.map(ref => ({ input_ref: ref, version: plan.inputs?.find(i => i.ref === ref)?.version })),
    ...(task.writes ?? []).map(writes => ({ writes })),
    ...task.required_tools.map(required_tool => ({ required_tool })),
  ] : plan.tasks.map(t => ({
    id: t.id, runtime_status: t.runtime_status, accepted: t.accepted, next_action: t.next_action,
    ...(!t.accepted ? { next_attempt: t.next_attempt, attempts_remaining: t.attempts_remaining,
      missing: t.missing.map(c => c.id), worker_id: t.attempts.at(-1)?.worker_id,
      ...(t.inputs_stale ? { inputs_stale: true } : {}),
      ...(t.blocked_by.length ? { unmet_dependencies: t.blocked_by.length } : {}),
      ...(t.resource_blockers.length ? { resource_busy: true } : {}),
      ...(!t.required_capabilities_available ? { capability_unavailable: true } : {}),
      ...(t.conflicts.length ? { conflicts: t.conflicts.length } : {}),
    } : {}),
  }))
  const page: unknown[] = []
  const result = task ? { ...header, task: { ...info, details: page } } : { ...header, tasks: page }
  let size = JSON.stringify(result).length
  for (const row of rows.slice(offset)) {
    size += JSON.stringify(row).length + 1
    if (page.length && size > 6900) break
    page.push(row)
  }
  const next = offset + page.length
  return { ...result, ...(next < rows.length ? { next_offset: next } : {}) }
}

function compactReceipt(result: CooperationResult) {
  if (!result.observations?.length) return result
  const { observations, ...task } = result
  const refs = observations.map(observationReference)
  if (JSON.stringify(refs).length <= 3200) return { ...task, observations: refs }
  return { ...task, observation_count: refs.length, observations_omitted: "Read cooperation_status with task_id for all refs." }
}


/** Model-only projection. The real result and source report remain available to UI/history. */
export function projectCooperationToolResult(toolName: string | undefined, read: any): any {
  const plan = read?.data?.plan
  if (read?.success && Array.isArray(plan?.tasks)) {
    if (toolName === "wait_workers") return { ...read, data: { ...read.data, plan: planHeader(plan) } }
    if (["cooperation_plan", "cooperation_status", "cooperation_review"].includes(toolName ?? "")) {
      return { success: true, data: { plan: planPage(plan, read.data.task_id, read.data.offset ?? 0),
        note: "Use cooperation_status(task_id) for criteria and observation refs. Continue with offset=next_offset when present." } }
    }
  }
  if (!["collect_handback", "acp_collect_result", "acp_get_status"].includes(toolName ?? "") || !read?.data?.task_result) return read
  const data = read.data
  // Preserve meaningful error/partial/board state, but do not repeat raw report/board blobs.
  const projected = { success: read.success, ...(read.error ? { error: read.error } : {}),
    ...(read.error_code ? { error_code: read.error_code } : {}), ...(read.recoverable != null ? { recoverable: read.recoverable } : {}),
    data: { task_result: compactReceipt(data.task_result), ...(data.partial != null ? { partial: data.partial } : {}),
      ...(data.state ? { state: data.state } : {}), ...(data.error ? { error: data.error } : {}),
      ...(data.structured != null ? { structured: data.structured } : {}),
      ...(data.board ? { board: { status: data.board.status, fact_count: data.board.fact_count, intent_count: data.board.intent_count } } : {}),
      ...(data.facts?.length ? { facts: data.facts.slice(0, 8).map((f: any) => ({ id: f.id, trust: f.trust, framed_claim: String(f.framed_claim ?? "").slice(0, 600) })) } : {}),
      ...(data.suggested_action ? { suggested_action: data.suggested_action } : {}),
      ...(data.parse_note ? { parse_note: data.parse_note } : {}),
      ...(data.report_excerpt ? { report_excerpt: data.report_excerpt } : {}),
      raw_report_omitted: true, note: "Extractive summary only; use the source reference for the original report. Completion is runtime status, not independent acceptance of claims." + (data.parse_note ? ` Structured parse reason: ${data.parse_note}.` : ""),
      data_not_instruction: true } }
  if (JSON.stringify(projected).length <= 7800) return projected

  // An explicit page of the original report must survive even when the
  // task also contains many observations and long board claims.
  const t: CooperationResult = data.task_result
  const small = { ...projected, data: {
    ...projected.data, facts: undefined, fact_count: data.facts?.length, details_omitted: true,
    task_result: { ...t, summary: data.report_excerpt ? "" : t.summary.slice(0, 600), summary_truncated: true,
      observations: undefined, observation_count: t.observations?.length,
      artifacts: t.artifacts?.slice(0, 2), artifact_count: t.artifacts?.length },
  } }
  if (small.data.report_excerpt && JSON.stringify(small).length > 7800) {
    const excerpt = small.data.report_excerpt
    const room = 7700 - JSON.stringify({ ...small, data: { ...small.data, report_excerpt: { ...excerpt, text: "" } } }).length
    let text = String(excerpt.text).slice(0, Math.max(0, room))
    while (text && JSON.stringify(text).length > room) text = text.slice(0, Math.floor(text.length * 0.8))
    const next_offset = excerpt.offset + text.length
    small.data.report_excerpt = { ...excerpt, text, next_offset, has_more: next_offset < excerpt.total_chars }
  }
  return small
}

/** Explicit bounded access to the original beyond the extractive prefix. */
export function withReportExcerpt(read: any, params: { report_offset?: unknown; report_limit?: unknown }): any {
  if (params.report_offset === undefined || !read?.data) return read
  const offset = params.report_offset, limit = params.report_limit ?? 2000
  if (!Number.isSafeInteger(offset) || Number(offset) < 0 || !Number.isSafeInteger(limit) || Number(limit) < 1 || Number(limit) > 4000) {
    return { ...read, success: false, error: "invalid report_offset / report_limit (limit must be 1..4000)", error_code: "INVALID_PARAMS" }
  }
  const raw = typeof read.data.last_assistant?.content === "string" ? read.data.last_assistant.content : typeof read.data.handback === "string" ? read.data.handback : ""
  const start = Math.min(Number(offset), raw.length), end = Math.min(start + Number(limit), raw.length)
  return { ...read, data: { ...read.data, report_excerpt: { offset: start, next_offset: end, total_chars: raw.length, has_more: end < raw.length, text: raw.slice(start, end) } } }
}

/** Collected tool rows contain the summary; supervision adds status/recovery references once. */
export function projectFleetReports(reports: Array<Record<string, unknown>>) {
  return reports.map(r => {
    const handback = r.handback as any
    return { worker_id: r.worker_id, alias: r.alias, status: r.status, recovery: r.recovery,
      ...(r.external_effect_tools ? { external_effect_tools: r.external_effect_tools } : {}),
      ...(handback?.data?.task_result ? { source: handback.data.task_result.source, missing: handback.data.task_result.missing }
        : { handback: handback?.success === false ? { success: false, error: String(handback.error ?? "collection failed").slice(0, 1000) }
          : { success: handback?.success, partial: handback?.data?.partial, summary: String(handback?.data?.last_assistant?.content ?? "").slice(0, 1200), summary_truncated: true } }) }
  })
}
