import { createHash } from "node:crypto"
import { independentSources, type Observation } from "./cooperation-evidence"
import type { CooperationResult } from "./cooperation-result"
import type { CooperationPlan, PlannedTask } from "./cooperation-plan"

type Attempt = PlannedTask["attempts"][number]
type Decision = PlannedTask["decisions"][number]

const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex")

/** Versions belong to data, not to the lifetime of a worker thread. A task
 * receives only its own inputs and the accepted evidence of direct parents. */
export type TaskAcceptance = {
  accepted: boolean
  blocked_by: string[]
  missing: PlannedTask["criteria"]
  gates: ReturnType<typeof evidenceGate>[]
  observations: Observation[]
  inputs_stale: boolean
  context_version: string
  output_version?: string
  current: (attempt: Attempt) => boolean
  inputs: NonNullable<CooperationPlan["inputs"]>
  dependencies: { task_id: string; output_version: string; sources: string[] }[]
  sources: string[]
}

/** Runtime verification and semantic review are separate. A citation is
 * necessary for support. A counterexample counts even when it was not cited. */
function evidenceGate(criterion: PlannedTask["criteria"][number], expected: string,
  observations: Observation[], decision?: Decision) {
  const verified = observations.filter(o => o.criterion_id === criterion.id && o.verification === "traced")
  const current = verified.filter(o => o.source_version === expected)
  const counter = current.filter(o => o.relation === "refutes")
  const positive = current.filter(o => o.relation === "supports")
  const support = positive.filter(o => !criterion.required_quote || o.literal_matched === true)
  const cited = support.filter(o => decision?.refs.includes(o.ref))
  const independent_sources = independentSources(support, cited)
  const required = criterion.min_sources ?? 1
  const reason = counter.length ? support.length ? "CONFLICTING_EVIDENCE" : "REFUTED"
    : !current.length && verified.length ? "INPUT_VERSION_MISMATCH"
    : positive.length && !support.length ? "REQUIRED_QUOTE_MISSING"
    : !support.length ? "NO_VERIFIED_SUPPORT" : !decision ? "REVIEW_REQUIRED"
    : !cited.length ? "OBSERVATION_REFERENCE_REQUIRED"
    : independent_sources < required ? "INSUFFICIENT_INDEPENDENT_SOURCES" : "SUPPORTED"
  return { id: criterion.id, expected_version: expected, independent_sources, required, reason,
    counterexamples: counter.map(o => o.ref), evidence: cited.map(o => o.ref) }
}

/** Evaluate once per snapshot, including diamonds and arbitrary catalog order.
 * Even after a parent is accepted again, an earlier downstream attempt must
 * name exactly the same input receipts to count. */
export function evaluateAcceptance(plan: CooperationPlan,
  valid: (result: CooperationResult) => boolean,
  targetId?: string,
): Map<string, TaskAcceptance> {
  const tasks = new Map(plan.tasks.map(t => [t.id, t]))
  const views = new Map<string, TaskAcceptance>()
  const visiting = new Set<string>()
  function evaluate(id: string): TaskAcceptance {
    const saved = views.get(id)
    if (saved) return saved
    const task = tasks.get(id)
    if (!task || visiting.has(id)) throw new Error("invalid cooperation dependency graph")
    visiting.add(id)
    const parents = task.depends_on.map(parent => ({ id: parent, view: evaluate(parent) }))
    const blocked_by = parents.filter(p => !p.view.accepted).map(p => p.id)
    const dependencies = parents.flatMap(({ id: task_id, view }) => view.accepted && view.output_version
      ? [{ task_id, output_version: view.output_version, sources: view.sources }] : [])
    const inputs = (plan.inputs ?? []).filter(input => task.input_refs.includes(input.ref))
    const context_version = digest([task.id, task.input_refs, inputs.map(i => [i.ref, i.version, i.revision ?? 0]),
      dependencies.map(d => [d.task_id, d.output_version])])
    const current = (attempt: Attempt) => blocked_by.length === 0 && (attempt.context_version
      ? attempt.context_version === context_version
      // Legacy independent tasks have no versioned dependencies to reconstruct.
      : inputs.length === 0 && task.depends_on.length === 0)
    const latest = task.attempts.at(-1)
    const inputs_stale = !!latest && !current(latest)
    const usable = task.attempts.filter(a => current(a) && a.result?.source.thread_id === a.worker_id &&
      (!a.execution_id || a.result.source.execution_id === a.execution_id) && a.result.run_id === plan.run_id && valid(a.result))
    const observations = usable.flatMap(a => a.result?.observations ?? [])
    const positives = new Map<string, Decision>()
    for (const decision of task.decisions) {
      const attempt = usable.find(a => a.number === decision.attempt)
      if (attempt && decision.passed && attempt.result?.source.version === decision.source_version) {
        positives.set(decision.id, decision)
      }
    }
    const gates = task.criteria.filter(c => c.input_ref).map(c =>
      evidenceGate(c, inputs.find(i => i.ref === c.input_ref)?.version ?? "", observations, positives.get(c.id)))
    for (const gate of gates) if (gate.reason !== "SUPPORTED") positives.delete(gate.id)
    const satisfied = new Set(task.criteria.flatMap(c => c.any_of && positives.has(c.id) ? [c.any_of] : []))
    const missing = task.criteria.filter(c => !positives.has(c.id) && !(c.any_of && satisfied.has(c.any_of)))
    const accepted = !inputs_stale && !blocked_by.length && !task.conflicts.length && !missing.length
    const effective = task.criteria.flatMap(c => positives.get(c.id) ?? [])
    const sources = [...new Set(effective.map(d => d.source_version))]
    const output_version = accepted ? digest([context_version, effective.map(d =>
      [d.id, d.attempt, d.source_version, [...new Set(d.refs)].sort()])]) : undefined
    const view = { accepted, blocked_by, missing, gates, observations, inputs_stale, context_version, output_version, current, inputs, dependencies, sources }
    visiting.delete(id)
    views.set(id, view)
    return view
  }
  if (targetId !== undefined) evaluate(targetId)
  else for (const task of plan.tasks) evaluate(task.id)
  return views
}

/** References are opaque resource identities, never paths to open. Two readers
 * can coexist. A writer needs exclusive access for the duration of the run. */
export function resourceConflict(a: PlannedTask, b: PlannedTask): boolean {
  const writes = (writer: PlannedTask, other: PlannedTask) =>
    writer.writes?.some(ref => other.input_refs.includes(ref) || other.writes?.includes(ref)) === true
  return a.id !== b.id && (writes(a, b) || writes(b, a))
}
