import { createHash, randomUUID } from "crypto"
import { z } from "zod"
import type { ThreadManager } from "../threads/thread-manager"
import type { CooperationResult } from "./cooperation-result"
import { dependencyReadiness } from "./cooperation-dependencies"
import { evaluateAcceptance, resourceConflict } from "./cooperation-acceptance"
import { isThreadRunActiveOrQueued } from "../llm/active-runs"
import { computeWorkerWhitelist, workerParentCapabilityWhitelist, workerWhitelistAllows } from "./spawn"
import { getMcpManager } from "../mcp/manager"
import { workerCapUsage } from "./worker-occupancy"
import { ORCHESTRATOR_CAPS } from "./constants"
import { externalEffectView, externalEffectDispatchState } from "./worker-external-effect"
import { workerEffectState } from "./worker-effects"
import { workerReportMatches } from "./worker-report"
import catalog from "../bridge/tool-definitions-catalog.json"
const KNOWN_TOOLS = new Set(catalog.map(t => t.function.name))

const PROCESS_ID = randomUUID()
const id = z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/)
const text = z.string().trim().min(1).max(2000)
const resource = z.string().trim().min(1).max(512)
const version = z.string().trim().regex(/^[\p{L}\p{N}._:/+-]{1,128}$/u)
const planVersion = z.object({ ref: resource, version }).strict()
const revisionInput = z.object({ plan_id: id, expected_revision: z.number().int().nonnegative(),
  input_updates: z.array(z.object({ ref: resource, from_version: version, to_version: version }).strict()).min(1).max(32) })
export const planInput = z.object({
  objective: text.optional(),
  inputs: z.array(planVersion).max(32).optional(),
  tasks: z.array(z.object({
    id, goal: text, depends_on: z.array(id).max(32).default([]),
    required_tools: z.array(z.string().min(1).max(128)).max(32).default([]),
    input_refs: z.array(resource).max(16).default([]),
    writes: z.array(resource).max(16).optional(),
    criteria: z.array(z.object({
      id, description: text, any_of: id.optional(), input_ref: resource.optional(),
      min_sources: z.number().int().min(1).max(4).optional(),
      required_quote: z.string().trim().min(1).max(256).optional(),
    }).strict()).min(1).max(8),
  })).min(1).max(32),
})
export const reviewInput = z.object({ plan_id: id, task_id: id, source_version: z.string().min(1).max(512),
  criteria: z.array(z.object({ id, passed: z.boolean(), reason: text,
    refs: z.array(z.string().min(1).max(600)).max(16), })).min(1).max(8),
  conflicts: z.array(text).max(8),
})
type Decision = z.infer<typeof reviewInput>["criteria"][number] & { source_version: string; attempt: number }
export type LaunchFailureKind = "retryable" | "auth" | "refused" | "aborted" | "security_halt"
type Attempt = { context_version?: string; number: number; worker_id: string; process_id: string; started_at: string; result?: CooperationResult; launch_error?: string; launch_failure_kind?: LaunchFailureKind; execution_id?: string }
type McpBinding = { server_name: string; tool_name: string; identity: string }
export type PlannedTask = z.infer<typeof planInput>["tasks"][number] & {
  attempts: Attempt[]; decisions: Decision[]; conflicts: string[]
  mcp_bindings?: Record<string, McpBinding>
}
export type CooperationPlan = {
  id: string; run_id: string | null; tasks: PlannedTask[]; created_at: string
  objective?: string
  inputs?: Array<{ ref: string; version: string; revision?: number }>
  input_revision?: number
  last_input_change?: string
}
type Active = (id: string) => boolean

function owner(tm: ThreadManager, ownerId: string) {
  const parent = tm.get(ownerId)
  if (!parent || parent.agent_role === "worker" || parent.parent_thread_id) throw new Error("cooperation requires the owning parent thread")
  return parent
}

function fingerprint(value: unknown): string {
  // Persist only a deterministic digest: server config can contain credentials.
  const json = JSON.stringify(value, (_key, entry) => entry && typeof entry === "object" && !Array.isArray(entry)
    ? Object.fromEntries(Object.keys(entry).sort().map(key => [key, entry[key]])) : entry)
  return createHash("sha256").update(json).digest("hex")
}

function currentMcpBinding(tm: ThreadManager, ownerId: string, name: string): McpBinding {
  const parent = owner(tm, ownerId), manager = getMcpManager()
  const route = manager.resolveToolName(name)
  if (!name.startsWith("mcp__") || !route) throw new Error(`unknown or unavailable required MCP capability: ${name}`)
  const live = manager.listServers().find(server => server.name === route.serverName)
  const configured = manager.getServerConfig(route.serverName)
  if (!live || live.connection.status !== "connected" || !live.enabled || !configured?.enabled ||
    fingerprint(live.config) !== fingerprint(configured)) throw new Error(`required MCP server unavailable or changing: ${route.serverName}`)
  if (parent.mcp_selection_mode === "manual" && !parent.active_mcp_server_ids?.includes(route.serverName)) {
    throw new Error(`required MCP server is outside parent selection: ${route.serverName}`)
  }
  const whitelist = workerParentCapabilityWhitelist(parent)
  if (whitelist !== null && !workerWhitelistAllows(whitelist, name)) throw new Error(`parent lacks required MCP capability: ${name}`)
  return { server_name: route.serverName, tool_name: route.toolName,
    identity: fingerprint({ config: configured, inputSchema: manager.getToolInputSchema(name) }) }
}

function assertRequiredCapabilities(tm: ThreadManager, ownerId: string, task: PlannedTask, tools: string[]): void {
  for (const name of task.required_tools) {
    if (!workerWhitelistAllows(tools, name)) throw new Error("worker lacks required capabilities")
    if (!KNOWN_TOOLS.has(name)) assertBoundMcpCapability(tm, ownerId, task, name)
  }
}

function assertBoundMcpCapability(tm: ThreadManager, ownerId: string, task: PlannedTask, name: string, currentName = name): void {
  const binding = task.mcp_bindings?.[name], current = currentMcpBinding(tm, ownerId, currentName)
  if (!binding || binding.server_name !== current.server_name || binding.tool_name !== current.tool_name || binding.identity !== current.identity) {
    throw new Error(`required MCP capability changed since planning: ${name}`)
  }
}

/** Reuse before/after confirmation; bind both the requested alias and the underlying capability. */
export function plannedWorkerMcpError(tm: ThreadManager, workerId: string, name: string): string | null {
  const worker = tm.get(workerId), parentId = worker?.parent_thread_id
  if (!worker || !parentId || !name.startsWith("mcp__")) return null
  const parent = tm.get(parentId), plan = parent?.cooperation_plan
  const task = plan?.tasks.find(task => task.attempts.some(attempt => attempt.worker_id === workerId))
  if (!task) return null
  if (!isCurrentPlannedWorker(tm, workerId)) return "MCP worker belongs to a stale cooperation attempt"
  const route = getMcpManager().resolveToolName(name)
  const boundNames = task.required_tools.filter(requiredName => {
    const binding = task.mcp_bindings?.[requiredName]
    return requiredName === name || (binding && route &&
      binding.server_name === route.serverName && binding.tool_name === route.toolName)
  })
  if (boundNames.length === 0) return null
  try {
    if (latest(task)?.worker_id !== workerId || plan?.run_id !== worker.orchestrator_run_id || plan?.run_id !== parent?.orchestrator_run_id) {
      throw new Error("MCP worker belongs to a stale cooperation attempt")
    }
    if (!tm.isToolAllowed(workerId, name)) throw new Error("worker lacks required MCP capability")
    for (const boundName of boundNames) assertBoundMcpCapability(tm, parentId, task, boundName, name)
    return null
  } catch (error) { return String(error) }
}
function currentPlan(tm: ThreadManager, ownerId: string, planId?: string) {
  const parent = owner(tm, ownerId), plan = parent.cooperation_plan
  if (!plan || (planId && plan.id !== planId)) throw new Error("cooperation plan not found or superseded")
  if (plan.run_id !== null && plan.run_id !== parent.orchestrator_run_id) throw new Error("cooperation plan belongs to a stale run")
  return plan
}
function write(tm: ThreadManager, ownerId: string, plan: CooperationPlan) {
  if (!tm.update(ownerId, { cooperation_plan: plan })) throw new Error("cooperation checkpoint could not be saved")
}
function assertMutable(tm: ThreadManager, ownerId: string) {
  if (owner(tm, ownerId).execution_policy === "plan_readonly") throw new Error("cooperation mutation forbidden in plan_readonly")
}
function latest(task: PlannedTask) { return task.attempts.at(-1) }

/** Observation only: planned creation attempts never increase a worker's recovery budget. */
export function clampPlannedRecovery(tm: ThreadManager, ownerId: string, result: CooperationResult): CooperationResult {
  const parent = tm.get(ownerId), plan = parent?.cooperation_plan
  if (result.executor !== "browser" || result.owner_thread_id !== ownerId || !plan ||
      plan.run_id !== (parent?.orchestrator_run_id ?? null) || result.run_id !== plan.run_id) return result
  const task = plan.tasks.find(t => t.attempts.some(a => a.worker_id === result.source.thread_id))
  if (!task) return result
  const budget = Math.min(result.recovery.budget_remaining, Math.max(0, 3 - task.attempts.length))
  const exhaustedRetry = budget === 0 && result.recovery.action === "retry_after_confirmation"
  if (budget === result.recovery.budget_remaining && !exhaustedRetry) return result
  return { ...result, recovery: { ...result.recovery, budget_remaining: budget,
    ...(exhaustedRetry ? { action: "revise_plan" as const, requires_confirmation: false } : {}) } }
}
function sourceIsCurrent(tm: ThreadManager, result: CooperationResult) {
  const worker = tm.get(result.source.thread_id)
  if (!worker) return !!result.source.fingerprint
  if (workerEffectState(worker) !== "clear" || worker.last_run_execution_id && worker.last_run_execution_id !== worker.last_run_settled_execution_id) return false
  const prefix = `${worker.last_run_ended_at ?? "not_started"}:${worker.last_run_terminal ?? "normal"}:${!!worker.paused}:`
  return result.source.version.startsWith(prefix) && workerReportMatches(tm, worker, result)
}
function validReport(tm: ThreadManager, result: CooperationResult, isActive: Active, current: (r: CooperationResult) => boolean) {
  if (!["completed", "partial"].includes(result.status)) return false
  const worker = tm.get(result.source.thread_id)
  // A removed source retains its bounded checkpoint, but cannot promise raw history.
  if (!worker) return !!result.source.fingerprint
  if (worker.parent_thread_id !== result.owner_thread_id || worker.orchestrator_run_id !== result.run_id ||
      (tm.get(result.owner_thread_id)?.orchestrator_run_id ?? null) !== result.run_id) return false
  return !isActive(worker.id) && !worker.paused && current(result)
}

/** A report may back multiple criteria and multiple descendants. Read it once
 * in one synchronous evaluation, never cache validity across tool calls. */
function assessment(tm: ThreadManager, plan: CooperationPlan, isActive: Active) {
  const validity = new Map<CooperationResult, boolean>()
  function current(result: CooperationResult) {
    if (!validity.has(result)) validity.set(result, sourceIsCurrent(tm, result))
    return validity.get(result)!
  }
  const views = evaluateAcceptance(plan, result => validReport(tm, result, isActive, current))
  const states = new Map(plan.tasks.map(t => [t.id, runtimeStatus(tm, t, isActive, current)]))
  for (const [id, view] of views) {
    // Collection of an obsolete worker is forbidden. A settled, otherwise
    // collectable branch instead needs a fresh attempt under the new inputs.
    if (view.inputs_stale && states.get(id) === "needs_collection") states.set(id, "interrupted")
  }
  const reserved = plan.tasks.filter(t => ["running", "queued", "paused", "external_effect_unconfirmed", "collection_unavailable"].includes(states.get(t.id)!))
  const resourceBlockers = (task: PlannedTask) => reserved.filter(t => resourceConflict(t, task)).map(t => t.id)
  return { views, current, states, resourceBlockers }
}

function runtimeStatus(tm: ThreadManager, task: PlannedTask, isActive: Active,
  current: (r: CooperationResult) => boolean = result => sourceIsCurrent(tm, result)) {
  const attempt = latest(task)
  if (!attempt) return "pending"
  const worker = tm.get(attempt.worker_id)
  const effect = worker && !isActive(worker.id) ? externalEffectView(worker) : undefined
  if (effect?.status === "external_effect_unconfirmed") return effect.status
  if (worker?.paused) return "paused"
  if (isActive(attempt.worker_id)) return "running"
  if (worker && workerEffectState(worker) === "history_unavailable") return "collection_unavailable"
  if (effect) {
    if (worker?.last_run_terminal === "aborted") return "cancelled"
    if (worker?.last_run_terminal === "security_halt") return "blocked"
    return effect.status
  }
  if (worker?.last_run_execution_id && worker.last_run_execution_id !== worker.last_run_settled_execution_id) return "interrupted"
  if (worker?.last_run_terminal === "aborted") return "cancelled"
  if (worker?.last_run_terminal === "security_halt") return "blocked"
  if (attempt.launch_error) {
    if (attempt.launch_failure_kind === "aborted") return "cancelled"
    if (attempt.launch_failure_kind && attempt.launch_failure_kind !== "retryable") return "blocked"
    return "failed"
  }
  if (attempt.result && !current(attempt.result)) return "needs_collection"
  if (attempt.result && !["ready", "running"].includes(attempt.result.status)) return attempt.result.status
  if (worker?.last_run_ended_at) return "needs_collection"
  return attempt.process_id === PROCESS_ID ? "queued" : "interrupted"
}

/** Immutable within a run: neither a model nor a retry can reset the attempt budget. */
export function createCooperationPlan(tm: ThreadManager, ownerId: string, input: unknown) {
  assertMutable(tm, ownerId)
  const parent = owner(tm, ownerId), parsed = planInput.parse(input)
  if (parent.cooperation_plan) throw new Error("a cooperation plan already exists; resume it instead of resetting its budget")
  if (new Set(parsed.tasks.map(t => t.id)).size !== parsed.tasks.length) throw new Error("duplicate task id")
  const inputs = parsed.inputs ?? []
  if (new Set(inputs.map(i => i.ref)).size !== inputs.length ||
      inputs.some(input => !parsed.tasks.some(t => t.input_refs.includes(input.ref)))) throw new Error("duplicate or unused versioned input")
  for (const task of parsed.tasks) {
    for (const name of task.required_tools) {
      if (!KNOWN_TOOLS.has(name)) currentMcpBinding(tm, ownerId, name)
    }
    if (new Set(task.criteria.map(c => c.id)).size !== task.criteria.length) throw new Error("duplicate criterion id")
    for (const criterion of task.criteria) {
      if (criterion.input_ref && (!task.input_refs.includes(criterion.input_ref) ||
          !inputs.some(i => i.ref === criterion.input_ref))) throw new Error("criterion requires one of the task's versioned inputs")
      if ((criterion.min_sources || criterion.required_quote) && !criterion.input_ref) throw new Error("source constraints require a versioned input_ref")
    }
    for (const refs of [task.depends_on, task.input_refs, task.writes ?? [], task.required_tools]) {
      if (new Set(refs).size !== refs.length) throw new Error("duplicate task reference")
    }
    const check = dependencyReadiness(task.id, parsed.tasks.map(t => ({ id: t.id, status: "open", depends_on_intent_ids: t.depends_on })))
    if (check.reason === "missing" || check.reason === "cycle") throw new Error(`invalid dependencies: ${check.reason}`)
  }
  const plan: CooperationPlan = { id: randomUUID(), run_id: parent.orchestrator_run_id ?? null,
    ...(parsed.objective ? { objective: parsed.objective } : {}), inputs, input_revision: 0,
    created_at: new Date().toISOString(), tasks: parsed.tasks.map(t => ({ ...t, attempts: [], decisions: [], conflicts: [],
      mcp_bindings: Object.fromEntries(t.required_tools.filter(name => !KNOWN_TOOLS.has(name)).map(name => [name, currentMcpBinding(tm, ownerId, name)])),
    })) }
  write(tm, ownerId, plan)
  return plan
}

/** Compare-and-swap only the named input versions. Goals, permissions, DAG,
 * evidence and consumed attempts remain immutable. No execution is started. */
export function reviseCooperationInputs(tm: ThreadManager, ownerId: string, input: unknown, isActive: Active) {
  assertMutable(tm, ownerId)
  const patch = revisionInput.parse(input)
  if (["tasks", "inputs", "objective"].some(field => Object.hasOwn(input as object, field))) {
    throw new Error("an input revision cannot replace a cooperation plan")
  }
  const plan = currentPlan(tm, ownerId, patch.plan_id)
  const change = fingerprint(patch)
  if (change === plan.last_input_change) return plan
  if ((plan.input_revision ?? 0) !== patch.expected_revision) throw new Error("input revision changed")
  const updates = new Map(patch.input_updates.map(item => [item.ref, item]))
  if (updates.size !== patch.input_updates.length) throw new Error("duplicate input change")
  for (const update of updates.values()) {
    const saved = plan.inputs?.find(i => i.ref === update.ref)
    if (!saved || saved.version !== update.from_version || saved.version === update.to_version) {
      throw new Error("input identity or version mismatch")
    }
  }
  const revision = patch.expected_revision + 1
  const inputs = plan.inputs!.map(i => updates.has(i.ref)
    ? { ref: i.ref, version: updates.get(i.ref)!.to_version, revision } : i)
  const next = { ...plan, inputs, input_revision: revision, last_input_change: change }
  const before = assessment(tm, plan, isActive)
  const after = evaluateAcceptance(next, result => validReport(tm, result, isActive, before.current))
  for (const task of plan.tasks) {
    if (before.views.get(task.id)!.context_version === after.get(task.id)!.context_version &&
        !task.writes?.some(ref => updates.has(ref))) continue
    if (["running", "queued", "paused", "external_effect_unconfirmed", "collection_unavailable"].includes(before.states.get(task.id)!)) {
      throw new Error("finish or reconcile affected work before changing inputs: " + task.id)
    }
  }
  write(tm, ownerId, next)
  return next
}

export function resolvePlannedSpawnTask(tm: ThreadManager, ownerId: string, params: Record<string, any>) {
  assertMutable(tm, ownerId)
  if (!params.plan_id || !params.plan_task_id) throw new Error("plan_id and plan_task_id required together")
  const plan = currentPlan(tm, ownerId, params.plan_id)
  const task = plan.tasks.find(t => t.id === params.plan_task_id)
  if (!task) throw new Error("planned task not found")
  if (params.plan_task_attempt !== task.attempts.length + 1) throw new Error("planned attempt changed; request a fresh confirmation")
  return { plan, task }
}

function plannedTools(parent: ReturnType<typeof owner>, task: PlannedTask, params: Record<string, any>) {
  return [...new Set(computeWorkerWhitelist({
    parentWhitelist: workerParentCapabilityWhitelist(parent),
    roleAllow: Array.isArray(params.tool_allow) ? params.tool_allow : task.required_tools.length ? task.required_tools : null,
    roleDeny: Array.isArray(params.tool_deny) ? params.tool_deny : undefined,
    concrete: true,
  }))]
}

export function plannedApproval(tm: ThreadManager, ownerId: string, params: Record<string, any>) {
  const { plan, task } = resolvePlannedSpawnTask(tm, ownerId, params)
  const view = assessment(tm, plan, isThreadRunActiveOrQueued).views.get(task.id)!
  const tools = plannedTools(owner(tm, ownerId), task, params)
  assertRequiredCapabilities(tm, ownerId, task, tools)
  if (!tools.length) throw new Error("no delegable tools remain for this task")
  const label = `${task.id} · 第 ${params.plan_task_attempt} 次`
  const approved = { ...params, __thread_id: ownerId, goal: task.goal, plan_id: plan.id,
    plan_task_id: task.id, plan_task_attempt: task.attempts.length + 1,
    plan_context_version: view.context_version, alias: params.alias || label, tool_allow: tools }

  // Keep untrusted text quoted, on its own line, in both approval surfaces.
  const quote = (value: unknown) => JSON.stringify(value).replace(/[\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/g,
    c => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`)
  const preview = [
    `子任务　${label}`,
    `目标　${quote(approved.goal)}`,
    `允许工具　${quote(approved.tool_allow)}`,
    params.tool_deny?.length && `排除工具　${quote(params.tool_deny)}`,
    approved.alias !== label && `名称　${quote(approved.alias)}`,
    (params.role_label || params.roleLabel) && `角色　${quote(params.role_label || params.roleLabel)}`,
    params.role_prompt && `角色要求　${quote(params.role_prompt)}`,
    params.pack_id && `任务包　${quote(params.pack_id)}`,
    params.intent_id && `意图编号　${quote(params.intent_id)}`,
    ...task.input_refs.map(ref => {
      const input = view.inputs.find(item => item.ref === ref)
      return `输入版本　${quote(ref)} · ${input?.version ?? "未指定版本"}` +
        (input?.revision ? ` · 修订 ${input.revision}` : "")
    }),
    task.writes?.length && `写入范围　${quote(task.writes)}`,
    ...task.criteria.flatMap(c => [
      `验收条件　${c.id} · ${quote(c.description)}`,
      c.any_of && `任选一项　组 ${c.any_of}`,
      c.input_ref && `证据要求　${quote(c.input_ref)} · 至少 ${c.min_sources ?? 1} 个独立来源`,
      c.required_quote && `必须引用　${quote(c.required_quote)}`,
    ]),
    ...task.depends_on.map(id => `依赖任务　${id} · ${view.dependencies.find(d => d.task_id === id)?.output_version ?? "未验收"}`),
    `计划编号　${plan.id}`,
    `上下文版本　${view.context_version}`,
  ].filter(Boolean).join("\n")
  return { params: approved, preview }
}

export function plannedSpawnCheck(tm: ThreadManager, ownerId: string, params: Record<string, any>, isActive: Active, effectiveTools?: string[]) {
  const { block } = externalEffectDispatchState(tm, ownerId, params, isActive)
  if (block) throw new Error(block.error)
  const { plan, task } = resolvePlannedSpawnTask(tm, ownerId, params)
  const parent = owner(tm, ownerId)
  if (parent.paused || (["aborted", "security_halt"].includes(parent.last_run_terminal ?? "") && !isActive(ownerId))) throw new Error("parent stopped; resume through the existing user control")
  if (String(params.goal ?? "").trim() !== task.goal) throw new Error("spawn goal must match the immutable plan goal")
  const graph = assessment(tm, plan, isActive)
  const view = graph.views.get(task.id)!
  if (view.accepted) throw new Error("task already accepted; reuse its checkpoint")
  if (view.blocked_by.length) throw new Error("dependencies await acceptance")
  if ((view.inputs.length || task.depends_on.length || params.plan_context_version !== undefined) && params.plan_context_version !== view.context_version) {
    throw new Error("planned inputs changed; request a fresh confirmation")
  }
  if (graph.resourceBlockers(task).length) throw new Error("planned resource is in use")
  if (task.attempts.length >= 3) throw new Error("task attempt budget exhausted")
  const state = graph.states.get(task.id)!
  if (["running", "queued", "needs_collection", "paused", "cancelled", "blocked", "external_effect_unconfirmed", "collection_unavailable"].includes(state)) throw new Error(`task cannot be replaced: ${state}`)
  if (!view.inputs_stale && state === "completed" && !task.decisions.some(d => d.attempt === latest(task)?.number)) throw new Error("review the completed result before replacement")
  // Approval stores concrete names. A later parent change or a pack's
  // replacement allowlist can narrow the grant, never add to it.
  const tools = plannedTools(parent, task, params)
    .filter(name => !effectiveTools || workerWhitelistAllows(effectiveTools, name))
  assertRequiredCapabilities(tm, ownerId, task, tools)
  if (!tools.length && Array.isArray(params.tool_allow)) throw new Error("no approved tools remain for this task")
  return { plan, task, tools, missing: view.missing, context_version: view.context_version, inputs: view.inputs, dependencies: view.dependencies }
}

/** Synchronous compare/check/write before kick; concurrent spawns cannot both bind. */
export function bindPlannedWorker(tm: ThreadManager, ownerId: string, params: Record<string, any>, workerId: string, isActive: Active) {
  const worker = tm.get(workerId)
  if (!worker || worker.parent_thread_id !== ownerId) throw new Error("planned worker owner mismatch")
  const { plan, task, tools, context_version, missing } = plannedSpawnCheck(tm, ownerId, params, isActive, worker.tool_whitelist ?? [])
  if (worker.mcp_selection_mode === "manual" && Object.values(task.mcp_bindings ?? {}).some(binding => !worker.active_mcp_server_ids?.includes(binding.server_name))) {
    throw new Error("worker selection excludes required MCP server")
  }
  const matches = (actual?: string[] | null) => actual?.length === tools.length && actual.every((name, i) => name === tools[i])
  if (!matches(worker.tool_whitelist)) {
    if (!matches(tm.update(workerId, { tool_whitelist: tools })?.tool_whitelist)) throw new Error("failed to bind approved tools")
  }
  const attempt: Attempt = { context_version, number: task.attempts.length + 1, worker_id: workerId, process_id: PROCESS_ID, started_at: new Date().toISOString() }
  write(tm, ownerId, { ...plan, run_id: worker.orchestrator_run_id ?? null,
    tasks: plan.tasks.map(t => t.id === task.id ? { ...t, attempts: [...t.attempts, attempt] } : t) })
  return { attempt: attempt.number, missing, input_refs: task.input_refs, context_version }
}

export function plannedExecutionStarted(tm: ThreadManager, ownerId: string, workerId: string, executionId: string) {
  const plan = tm.get(ownerId)?.cooperation_plan
  if (!plan) return
  let changed = false
  const next = { ...plan, tasks: plan.tasks.map(t => latest(t)?.worker_id !== workerId ? t : {
    ...t, attempts: t.attempts.map(a => {
      if (a.worker_id !== workerId || a.execution_id === executionId) return a
      if (a.execution_id) throw new Error("planned worker execution belongs to a stale kick")
      changed = true
      return { ...a, execution_id: executionId }
    }),
  }) }
  if (changed) write(tm, ownerId, next)
}

export function plannedLaunchFailed(
  tm: ThreadManager,
  ownerId: string,
  workerId: string,
  error: unknown,
  opts: { executionId?: string; kind?: LaunchFailureKind } = {},
) {
  const plan = tm.get(ownerId)?.cooperation_plan
  if (!plan) return
  let changed = false
  const next = { ...plan, tasks: plan.tasks.map(t => latest(t)?.worker_id !== workerId ? t : {
    ...t, attempts: t.attempts.map(a => {
      if (a.worker_id !== workerId || (opts.executionId && a.execution_id && a.execution_id !== opts.executionId)) return a
      changed = true
      return { ...a,
        ...(opts.executionId ? { execution_id: opts.executionId } : {}),
        launch_error: String(error instanceof Error ? error.message : error).slice(0, 500),
        launch_failure_kind: opts.kind ?? "retryable",
      }
    }),
  }) }
  if (changed) write(tm, ownerId, next)
}

/** Use only for one synchronous projection. Cached task summaries and Board
 * merges must enforce the same attempt, execution, run and input identities. */
export function plannedWorkerSnapshot(tm: ThreadManager, ownerId: string, isActive: Active, onlyWorkerId?: string) {
  const parent = tm.get(ownerId), plan = parent?.cooperation_plan
  if (!plan) return () => true
  const tasks = new Map(plan.tasks.flatMap(t => t.attempts.map(a => [a.worker_id, t] as const)))
  if (onlyWorkerId && !tasks.has(onlyWorkerId)) return () => true
  // A dispatch or merge only needs the ancestors of its own task. Avoid
  // re-reading unrelated histories at each gate in a wide fan-out.
  const views = evaluateAcceptance(plan, r => r.source.thread_id !== onlyWorkerId &&
    validReport(tm, r, isActive, result => sourceIsCurrent(tm, result)), onlyWorkerId ? tasks.get(onlyWorkerId)?.id : undefined)
  return (workerId: string) => {
    const task = tasks.get(workerId)
    if (!task) return true
    const worker = tm.get(workerId), attempt = latest(task)
    return !!attempt && attempt.worker_id === workerId && views.get(task.id)!.current(attempt) &&
      (!attempt.execution_id || attempt.execution_id === worker?.last_run_execution_id) &&
      plan.run_id === worker?.orchestrator_run_id && plan.run_id === parent?.orchestrator_run_id
  }
}

/** Used before Board merge, not merely after recording the merged result. */
export function isCurrentPlannedWorker(tm: ThreadManager, workerId: string): boolean {
  const parentId = tm.get(workerId)?.parent_thread_id
  return !parentId || plannedWorkerSnapshot(tm, parentId, isThreadRunActiveOrQueued, workerId)(workerId)
}

export function checkpointCooperationResult(tm: ThreadManager, ownerId: string, result: CooperationResult) {
  if (result.executor !== "browser" || !isCurrentPlannedWorker(tm, result.source.thread_id)) return
  const plan = owner(tm, ownerId).cooperation_plan
  const task = plan?.tasks.find(t => latest(t)?.worker_id === result.source.thread_id)
  if (!plan || !task) return
  result = clampPlannedRecovery(tm, ownerId, result)
  const old = latest(task)!
  const sameReport = old.result?.source.version === result.source.version && old.result.status === result.status
  const previous = old.result?.recovery, incoming = result.recovery
  if (sameReport && previous?.action === incoming.action && previous.automatic === incoming.automatic &&
      previous.requires_confirmation === incoming.requires_confirmation && previous.budget_remaining === incoming.budget_remaining) return
  write(tm, ownerId, { ...plan, tasks: plan.tasks.map(t => t.id !== task.id ? t : { ...t,
    // A changed report invalidates judgments about that attempt, not accepted siblings.
    decisions: sameReport ? t.decisions : t.decisions.filter(d => d.attempt !== old.number),
    attempts: t.attempts.map(a => a.number === old.number ? { ...a, result } : a),
  }) })
}

export function reviewCooperationTask(tm: ThreadManager, ownerId: string, input: unknown, isActive: Active) {
  assertMutable(tm, ownerId)
  const parsed = reviewInput.parse(input), plan = currentPlan(tm, ownerId, parsed.plan_id)
  const task = plan.tasks.find(t => t.id === parsed.task_id), attempt = task && latest(task), result = attempt?.result
  if (!task || !attempt || !result || result.source.version !== parsed.source_version) throw new Error("review source is stale or uncollected")
  const state = runtimeStatus(tm, task, isActive)
  const failedRejection = state === "failed" && result.status === "failed" && parsed.criteria.every(c => !c.passed)
  if (!["completed", "partial"].includes(state) && !failedRejection) throw new Error("review requires a terminal report; failed results only allow all-negative criteria")
  const worker = tm.get(attempt.worker_id)
  const prefix = `${worker?.last_run_ended_at ?? "not_started"}:${worker?.last_run_terminal ?? "normal"}:${!!worker?.paused}:`
  if (!worker || worker.parent_thread_id !== ownerId || worker.orchestrator_run_id !== plan.run_id ||
      !result.source.version.startsWith(prefix) || !sourceIsCurrent(tm, result) || !isCurrentPlannedWorker(tm, worker.id)) throw new Error("worker changed since collection")
  const observed = assessment(tm, plan, isActive).views.get(task.id)!.observations
  const validRefs = new Set([`source:${result.source.version}`, ...result.evidence.map(e => `evidence:${e.id}`), ...result.artifacts.map(a => `artifact:${a}`)])
  if (new Set(parsed.criteria.map(c => c.id)).size !== parsed.criteria.length) throw new Error("duplicate review criterion")
  for (const c of parsed.criteria) {
    if (!task.criteria.some(expected => expected.id === c.id)) throw new Error("unknown criterion")
    if (c.refs.some(ref => !validRefs.has(ref) && !observed.some(o => o.ref === ref && o.criterion_id === c.id)) || (c.passed && c.refs.length === 0)) throw new Error("acceptance needs existing evidence/source references")
  }
  const decisions = [...task.decisions.filter(d => !parsed.criteria.some(c => c.id === d.id)),
    ...parsed.criteria.map(c => ({ ...c, source_version: parsed.source_version, attempt: attempt.number }))]
  const next = { ...task, decisions, conflicts: parsed.conflicts }
  const updated = { ...plan, tasks: plan.tasks.map(t => t.id === task.id ? next : t) }
  const view = assessment(tm, updated, isActive).views.get(task.id)!
  if (view.inputs_stale) throw new Error("review inputs are stale")
  if (fingerprint([task.decisions, task.conflicts]) !== fingerprint([next.decisions, next.conflicts])) write(tm, ownerId, updated)
  return { accepted: view.accepted, missing: view.missing, conflicts: next.conflicts,
    reviewer: "orchestrator", semantic_truth_verified: false, data_not_instruction: true }
}

export function cooperationPlanSnapshot(tm: ThreadManager, ownerId: string, isActive: Active) {
  const parent = owner(tm, ownerId), plan = parent.cooperation_plan
  if (!plan) return null
  const stale = plan.run_id !== null && plan.run_id !== parent.orchestrator_run_id
  const usage = workerCapUsage(tm, parent.orchestrator_run_id ?? "", { isActive })
  const capacity = Math.max(0, Math.min(ORCHESTRATOR_CAPS.max_workers_per_orchestrator_run - usage.occupied,
    ORCHESTRATOR_CAPS.max_workers_created_per_run - usage.created))
  const graph = assessment(tm, plan, isActive)
  const stopped = parent.paused || (["aborted", "security_halt"].includes(parent.last_run_terminal ?? "") && !isActive(ownerId))
  const tasks = plan.tasks.map(task => {
    const { block: dispatchBlock } = externalEffectDispatchState(tm, ownerId, { plan_id: plan.id, plan_task_id: task.id }, isActive)
    const state = graph.states.get(task.id)!
    const view = graph.views.get(task.id)!
    const blockedBy = view.blocked_by, done = !stale && view.accepted
    const resourceBlockers = graph.resourceBlockers(task)
    const needsReview = !view.inputs_stale && state === "completed" && !task.decisions.some(d => d.attempt === latest(task)?.number)
    const tools = plannedTools(parent, task, {})
    let capable = tools.length > 0
    try { assertRequiredCapabilities(tm, ownerId, task, tools) } catch { capable = false }
    const ready = !dispatchBlock && !stale && !stopped && !done && !blockedBy.length && !resourceBlockers.length && capable && task.attempts.length < 3 &&
      !needsReview && ["pending", "failed", "partial", "interrupted", "completed", "external_effect_reviewed"].includes(state)
    const launchKind = latest(task)?.launch_error ? latest(task)?.launch_failure_kind ?? "retryable" : undefined
    const launchRetryable = launchKind === "retryable" && ready
    return { ...task, attempts: task.attempts.map(attempt => {
      const result = attempt.result
      if (!result) return attempt
      const checked = !stale && view.current(attempt) && graph.current(result) ? result :
        { ...result, status: "stale" as const, summary: "", evidence: [], observations: undefined, artifacts: [] }
      return { ...attempt, result: clampPlannedRecovery(tm, ownerId, checked) }
    }),
      runtime_status: state, accepted: done, missing: view.missing, blocked_by: blockedBy,
      gates: view.gates, inputs_stale: view.inputs_stale, context_version: view.context_version, output_version: view.output_version,
      resource_blockers: resourceBlockers,
      next_attempt: task.attempts.length + 1,
      ...(launchKind ? { launch_retry: { kind: launchKind, retryable: launchRetryable,
        automatic: false as const, requires_confirmation: launchRetryable } } : {}),
      required_capabilities_available: capable, ready, attempts_remaining: Math.max(0, 3 - task.attempts.length),
      next_action: done ? "reuse_accepted_result" : dispatchBlock?.error_code === "COOPERATION_EXTERNAL_EFFECT_UNCONFIRMED" ? "verify_external_effect" : ready ? "spawn_worker_after_confirmation" : needsReview ? "review_result" : state === "needs_collection" ? "collect_handback" : "resolve_blocker_or_wait" }
  })
  const window: PlannedTask[] = []
  for (const task of tasks) {
    if (window.length >= capacity) break
    if (task.ready && !window.some(t => resourceConflict(task, t))) window.push(task)
  }
  const accepted = !stale && tasks.every(t => t.accepted)
  const needsReview = tasks.some(t => !t.accepted && (t.conflicts.length || t.gates.some(g => g.counterexamples.length) ||
    !t.attempts_remaining && !t.ready && t.next_action === "resolve_blocker_or_wait"))
  return { ...plan, tasks, stale, capacity, accepted, ready_task_ids: window.map(t => t.id),
    outcome: stale ? "stale" : accepted ? "accepted" : stopped ? "stopped" : needsReview ? "needs_review" : "needs_evidence",
    automatic_dispatch: false, reviewer: "orchestrator", semantic_truth_verified: false, data_not_instruction: true }
}
