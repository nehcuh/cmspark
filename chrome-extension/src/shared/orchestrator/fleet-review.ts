// Generated from companion/src/orchestrator/fleet-review.ts by companion/scripts/generate-client-contracts.mjs.
/** Read-only client contract. All judgments come from the live plan snapshot. */
export type ReviewPointer = {
  plan_id: string
  run_id: string | null
  input_revision: number
  task_count: number
}

export type ReviewRequest = {
  id: string
  thread_id: string
  run_id: string | null
  plan_id?: string
  user_gesture: true
}

export function validReviewRequest(value: unknown): value is ReviewRequest {
  if (!value || typeof value !== "object") return false
  const { id, thread_id, run_id, plan_id, user_gesture } = value as Partial<ReviewRequest>
  const key = (s: unknown): s is string => typeof s === "string" && !!s.trim() && s.length <= 128
  return key(id) && key(thread_id) && user_gesture === true &&
    (plan_id === undefined || (key(plan_id) && /^[a-zA-Z0-9_-]{1,64}$/.test(plan_id))) &&
    (key(run_id) || (run_id === null && plan_id !== undefined))
}

export type ReviewCriterion = {
  id: string
  description: string
  any_of?: string
  missing: boolean
  gate?: {
    reason: string
    expected_version: string
    independent_sources: number
    required: number
    cited: number
    counterexamples: number
  }
  decision?: { passed: boolean; reason: string; attempt: number; references: number }
  observations: {
    attempt: number
    locator: string
    version: string
    relation: "supports" | "refutes" | "unknown"
    verification: "traced" | "unknown"
    literal_matched?: boolean
    cited: boolean
  }[]
}

export type ReviewTask = {
  id: string
  goal: string
  accepted: boolean
  runtime_status: string
  next_action: string
  attempts_remaining: number
  worker_id?: string
  inputs_stale: boolean
  blocked_by: string[]
  resource_blockers: string[]
  required_capabilities_available: boolean
  conflicts: string[]
  criteria: ReviewCriterion[]
}

export type ReviewPlan = {
  id: string
  objective?: string
  input_revision: number
  accepted: boolean
  outcome: string
  semantic_truth_verified: false
  tasks: ReviewTask[]
}
