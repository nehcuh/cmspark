import { cooperationPlanSnapshot } from "../../orchestrator/cooperation-plan"
import { validReviewRequest, type ReviewPlan, type ReviewTask } from "../../orchestrator/fleet-review"
import { isThreadRunActiveOrQueued } from "../../llm/active-runs"
import { hasSecretShape, SENSITIVE_ASSIGNMENT_RE } from "../../security/redact-rules"
import { redactSecrets } from "../../threads/distill"
import type { ThreadManager } from "../../threads/thread-manager"

type Snapshot = NonNullable<ReturnType<typeof cooperationPlanSnapshot>>

function display(value: string, limit = 192): string {
  if (hasSecretShape(value) || SENSITIVE_ASSIGNMENT_RE.test(value)) return "（敏感内容已隐藏）"
  const text = redactSecrets(value).text.replace(/[\u202a-\u202e\u2066-\u2069]/gu, "").replace(/\s+/g, " ").trim()
  return text.length > limit ? text.slice(0, limit) + "…" : text
}

function reviewTask(task: Snapshot["tasks"][number]): ReviewTask {
  const usable = task.attempts.flatMap(a => a.result && a.result.status !== "stale" ? [{ number: a.number, result: a.result }] : [])
  return {
    id: task.id, goal: display(task.goal), accepted: task.accepted, runtime_status: task.runtime_status,
    next_action: task.next_action, attempts_remaining: task.attempts_remaining, worker_id: task.attempts.at(-1)?.worker_id,
    inputs_stale: task.inputs_stale, blocked_by: task.blocked_by, resource_blockers: task.resource_blockers,
    required_capabilities_available: task.required_capabilities_available, conflicts: task.conflicts.map(c => display(c)),
    criteria: task.criteria.map(c => {
      const gate = task.gates.find(g => g.id === c.id)
      const decision = task.decisions.find(d => d.id === c.id && usable.some(a =>
        a.number === d.attempt && a.result.source.version === d.source_version))
      return {
        id: c.id, description: display(c.description), any_of: c.any_of, missing: task.missing.some(m => m.id === c.id),
        ...(gate ? { gate: { reason: gate.reason, expected_version: display(gate.expected_version),
          independent_sources: gate.independent_sources, required: gate.required,
          cited: gate.evidence.length, counterexamples: gate.counterexamples.length } } : {}),
        ...(decision ? { decision: { passed: decision.passed, reason: display(decision.reason),
          attempt: decision.attempt, references: decision.refs.length } } : {}),
        observations: usable.flatMap(a => (a.result.observations ?? []).filter(o => o.criterion_id === c.id).map(o => ({
          attempt: a.number, locator: display(o.source_locator), version: display(o.source_version),
          relation: o.relation, verification: o.verification, literal_matched: o.literal_matched,
          cited: decision?.refs.includes(o.ref) === true,
        }))),
      }
    }),
  }
}

/** Resolving receipts may inspect transcripts. Never call from the fleet ticker. */
export function handleFleetReview(request: unknown, tm: ThreadManager,
  session?: { surface?: string; isCurrentSession?: () => boolean }) {
  if (session?.surface !== "panel" || session.isCurrentSession?.() !== true || !validReviewRequest(request)) {
    return { type: "error", error: "请在主对话中打开子任务复核。" }
  }
  const { thread_id, run_id, plan_id } = request
  const owner = tm.get(thread_id)
  if (!owner || owner.agent_role === "worker" || owner.parent_thread_id || owner.trashed_at ||
      (owner.orchestrator_run_id ?? null) !== run_id || (plan_id && owner.cooperation_plan?.id !== plan_id) ||
      (owner.cooperation_plan && owner.cooperation_plan.run_id !== run_id)) {
    return { type: "error", error: "当前协作计划已变更，请重新打开子任务。" }
  }
  const snapshot = cooperationPlanSnapshot(tm, thread_id, isThreadRunActiveOrQueued)
  const plan: ReviewPlan | null = snapshot && {
    id: snapshot.id, objective: snapshot.objective ? display(snapshot.objective) : undefined,
    input_revision: snapshot.input_revision ?? 0, outcome: snapshot.outcome, accepted: snapshot.accepted,
    semantic_truth_verified: false, tasks: snapshot.tasks.map(reviewTask),
  }
  return { type: "fleet.review", thread_id, run_id, plan, checked_at: new Date().toISOString() }
}
