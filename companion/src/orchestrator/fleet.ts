// Fleet snapshot for Side Panel FleetStrip + Dashboard — ADR-015 P1

import type { ThreadManager } from "../threads/thread-manager"
import { listTabLocks, releaseIdleWorkerLeases } from "./tab-lease"
import { listWorkers } from "./spawn"
import { countOpenIntents } from "../board/intent-claim"
import { multiAgentLlmLoopSnapshot, pendingDeferredLlmKickThreadIds } from "./llm-loop-gate"
import { workerOccupiesSlot } from "./worker-occupancy"
import { fleetFollowupView, fleetWorkerState } from "./fleet-continuity"

export interface FleetWorkerView {
  id: string
  alias: string
  worker_role_label?: string | null
  parent_thread_id?: string | null
  orchestrator_run_id?: string | null
  agent_role?: string
  paused: boolean
  status: "idle" | "paused" | "holding_tabs" | "unknown"
  /** In-flight LLM for this worker (run-state). */
  llm_active?: boolean
  followup?: ReturnType<typeof fleetFollowupView>
  task_status?: string
  external_effect_tools?: string[]
  external_effect_review_id?: string
  parent_wait_timed_out?: boolean
  release_due_at?: number
  /**
   * #578: 该 worker 是否占用 spawn 名额（paused/在跑/新鲜未跑占；终局/逾期让位）。
   * 与 spawn gate 同一谓词（worker-occupancy.ts）。与 `llm_active` 不同：
   * 排队 kick 与 paused 的 worker 也算占，`llm_active` 只反映 abort map 的在跑。
   */
  occupied?: boolean
  /**
   * #502 E: last tool this worker ran (Glance). Reverse-scans the thread
   * messages for a tool name — omitted when the thread ran no tools.
   */
  latest_tool?: string
  /**
   * #502 E: task brief for Inspect — first user message of the worker thread,
   * whitespace-collapsed and capped at 160 chars. Omitted when none.
   */
  brief?: string
  tab_locks: Array<{
    tab_id: number
    state: string
    lease_expires_at: number
  }>
}

export interface FleetSnapshot {
  type: "fleet.status"
  at: string
  workers: FleetWorkerView[]
  locks: ReturnType<typeof listTabLocks>
  worker_count: number
  /**
   * 评审 F1：在回收站但按占名额 SoT 仍持有 spawn 名额的 worker 数（G8b：
   * trash 不释放占用）。这些行不在 `workers` 视图里——没有这个数，
   * 「名额满但 fleet 看不到任何 worker」的矛盾态无法解释。
   */
  trashed_occupied_count: number
  lock_count: number
  /** ADR-016 Stage 4: sum of open+claimed intents across orchestrator hosts */
  open_intent_count: number
  /**
   * Open+claimed intents keyed by host `orchestrator_run_id` (SoT §2.1).
   * Side Panel uses this when active thread has a run id so RunBusy is not
   * sticky from another run's board intents.
   */
  open_intents_by_run: Record<string, number>
  worst_status: "idle" | "paused" | "holding_tabs" | "none"
  orchestrator_runs: string[]
  /** Threads with active LLM abort controllers (honest RunBusy). */
  llm_active_thread_ids: string[]
}

export function buildFleetSnapshot(tm: ThreadManager): FleetSnapshot {
  let llmActive: string[] = []
  // #545: `llmActiveResolved` distinguishes "no worker is in a run" from
  // "we could not find out". The lazy require used to swallow its failure into
  // an empty list, which is harmless for display but was then used as the sole
  // evidence that a worker run had ended — so one failed activity lookup
  // released EVERY non-paused worker tab lease at once. Idle release is now
  // skipped entirely when the set could not be resolved (fail closed: the worst
  // case is a stale "holding_tabs" badge, never a dropped write lock).
  let llmActiveResolved = true
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { listLlmActiveThreadIds } = require("../llm/active-runs") as {
      listLlmActiveThreadIds: () => string[]
    }
    llmActive = listLlmActiveThreadIds()
  } catch {
    llmActive = []
    llmActiveResolved = false
  }
  const llmSet = new Set(llmActive)
  const queued = new Set(pendingDeferredLlmKickThreadIds())
  // #578: 完整三源并集（abort map ∪ loop-gate holders ∪ 排队 kick）——与 spawn gate
  // 的占名额口径同源。llmActiveResolved=false 时退化为 loop-gate 两源（advisory 展示，
  // 执行闸不受影响）。
  const isActiveUnion = (id: string) =>
    llmSet.has(id) ||
    multiAgentLlmLoopSnapshot().holders.includes(id) ||
    queued.has(id)

  const all = tm.list()
  const threads = new Map(all.map(thread => [thread.id, thread]))
  // A worker whose LLM run has ended (and was not paused) must not keep tab
  // leases. Otherwise Glance stays holding_tabs and the chip says 运行中
  // after the subtask is done (thread 8olhpa).
  if (llmActiveResolved) {
    releaseIdleWorkerLeases(all, llmSet)
  }

  const locks = listTabLocks()
  const locksByHolder = new Map<string, typeof locks>()
  for (const l of locks) {
    const arr = locksByHolder.get(l.holder_thread_id) || []
    arr.push(l)
    locksByHolder.set(l.holder_thread_id, arr)
  }

  const workers = all.filter(
    (t) => t.agent_role === "worker" || t.agent_role === "orchestrator" || t.parent_thread_id,
  )

  const views: FleetWorkerView[] = workers.map((w) => {
    const wLocks = locksByHolder.get(w.id) || []
    let status: FleetWorkerView["status"] = "idle"
    // A remaining lock (in-flight mutation or create_tab hold) wins over paused.
    // paused alone only when no locks remain. Pause does not bulk-free.
    if (wLocks.length > 0) status = "holding_tabs"
    else if (w.paused) status = "paused"
    // #502 E (Kimi BLOCK fix): metadata only — latest_tool / brief are stamped
    // on the write path (ThreadManager.addMessage). The 4s tick must NEVER
    // read transcript files (getMessages = readFileSync + JSON.parse of the
    // whole thread). Unstamped legacy threads simply omit the fields.
    const latestTool =
      typeof w.latest_tool === "string" && w.latest_tool.trim() ? w.latest_tool.trim() : undefined
    const brief = typeof w.brief === "string" && w.brief.trim() ? w.brief : undefined
    const parent = w.agent_role === "worker" && w.parent_thread_id ? threads.get(w.parent_thread_id) : undefined
    const task = parent && parent.orchestrator_run_id === w.orchestrator_run_id
      ? fleetWorkerState(parent, w, isActiveUnion, id => queued.has(id)) : undefined
    return {
      id: w.id,
      alias: w.alias,
      worker_role_label: w.worker_role_label,
      parent_thread_id: w.parent_thread_id,
      orchestrator_run_id: w.orchestrator_run_id,
      agent_role: w.agent_role,
      paused: !!w.paused,
      status,
      llm_active: llmSet.has(w.id),
      ...(w.agent_role !== "worker" && w.fleet_followup ? { followup: fleetFollowupView(tm, w) } : {}),
      ...(task ? { task_status: task.status,
        ...(task.external_effect_tools ? { external_effect_tools: task.external_effect_tools } : {}),
        ...(task.external_effect_review_id ? { external_effect_review_id: task.external_effect_review_id } : {}), parent_wait_timed_out: task.parent_wait_timed_out, release_due_at: task.release_due_at } : {}),
      // #578: 占名额只对 worker 行有意义——orchestrator/普通 parent 行不算占用
      ...(w.agent_role === "worker"
        ? { occupied: workerOccupiesSlot(w, { isActive: isActiveUnion }) }
        : {}),
      ...(latestTool ? { latest_tool: latestTool } : {}),
      ...(brief ? { brief } : {}),
      tab_locks: wLocks.map((l) => ({
        tab_id: l.tab_id,
        state: l.state,
        lease_expires_at: l.lease_expires_at,
      })),
    }
  })

  let worst: FleetSnapshot["worst_status"] = "none"
  if (views.some((v) => v.status === "holding_tabs")) worst = "holding_tabs"
  else if (views.some((v) => v.status === "paused")) worst = "paused"
  else if (views.length > 0) worst = "idle"

  const runs = [
    ...new Set(
      views
        .map((v) => v.orchestrator_run_id)
        .filter((x): x is string => typeof x === "string" && x.length > 0),
    ),
  ]

  let open_intent_count = 0
  const open_intents_by_run: Record<string, number> = {}
  const seenHosts = new Set<string>()
  for (const t of all) {
    if (t.agent_role === "worker") continue
    if (!t.mission_board && !t.board_mode) continue
    if (seenHosts.has(t.id)) continue
    seenHosts.add(t.id)
    try {
      const n = countOpenIntents(tm, t.id)
      open_intent_count += n
      const rid =
        typeof t.orchestrator_run_id === "string" && t.orchestrator_run_id.length > 0
          ? t.orchestrator_run_id
          : null
      if (rid && n > 0) {
        open_intents_by_run[rid] = (open_intents_by_run[rid] || 0) + n
      }
    } catch {
      /* ignore */
    }
  }

  // 评审 F1：占名额 SoT 含回收站行——把「不可见但占名额」的数量单独透出，
  // worker_count 维持库存口径（#578 G10 钉死）。
  const trashed_occupied_count = (tm.list({ include_trashed: true }) as any[]).filter(
    (t) =>
      !!t.trashed_at &&
      t.agent_role === "worker" &&
      workerOccupiesSlot(t, { isActive: isActiveUnion }),
  ).length

  return {
    type: "fleet.status",
    at: new Date().toISOString(),
    workers: views,
    locks,
    worker_count: views.filter((v) => v.agent_role === "worker").length,
    trashed_occupied_count,
    lock_count: locks.length,
    open_intent_count,
    open_intents_by_run,
    worst_status: worst,
    orchestrator_runs: runs,
    llm_active_thread_ids: llmActive,
  }
}

export function workersForRun(tm: ThreadManager, runId: string) {
  return listWorkers(tm, runId)
}

/**
 * #514: proactive Glance feed. The panel only pulled fleet.status on confirm
 * arrivals / worker.updated replies — under full-autonomy cruise spawn_worker
 * auto-approves with NO confirm, so the strip never got data and stayed
 * invisible for the whole run. Push the snapshot (metadata-only read) after
 * spawn and at run-end whenever any worker thread exists. The panel's
 * existing "fleet.status" frame handler consumes it unchanged.
 */
export function broadcastFleetSnapshotIfWorkers(
  tm: ThreadManager,
  broadcast: (data: unknown) => void,
): void {
  try {
    const threads = tm.list() as Array<{ agent_role?: string }>
    if (!threads.some((t) => t?.agent_role === "worker")) return
    // FleetSnapshot already carries type:"fleet.status" — the spread IS the frame.
    broadcast(buildFleetSnapshot(tm))
  } catch {
    /* advisory push only — never fail the caller */
  }
}
