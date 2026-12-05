/**
 * Authoritative cleanup matrix for user-initiated thread/worker stops
 * (`chat.abort`, Confirm Center `stop_thread`, `fleet.stop_all`, `worker_cancel`,
 * `worker.pause`).
 *
 * Ordering invariants (preserved across every caller):
 *   1. Capture `last_run_execution_id` and settle worker execution ("aborted")
 *      BEFORE abort can synchronously drain a successor.
 *   2. `abortThreadChat(threadId, { clearQueue })` synchronously BEFORE any await
 *      (#307: prevents a finishing run's finally block from draining `nextRun`).
 *   3. Cancel fleet follow-up timers and mark loop STOPPED_USER (#388).
 *   4. Abandon Mission Board worker intents BEFORE rejecting pending tools/leases (G13).
 *   5. Deny L2 confirmations -> reject pending CDP/tool calls -> release tab leases (GATE2).
 *   6. Kill bound PTY sessions and abort in-flight `shell_exec` process trees.
 */
import type { ThreadManager } from "./thread-manager"
import { abortThreadChat } from "../llm/active-runs"
import { logger } from "../logger"

export interface StopThreadWorkOptions {
  threadManager?: ThreadManager | null
  reason: string
  /** Optional custom reason for pending CDP/tool rejection (defaults to `${reason}:${threadId}`). */
  pendingReason?: string
  /** Optional custom reason for tab-lease release (defaults to `reason`). */
  leaseReason?: string
  /** Default true: settle worker execution as "aborted" before aborting run. */
  settleWorker?: boolean
  /** Default true: clear queued nextRun on abort (#307). */
  clearQueue?: boolean
  /** Default true: cancel fleet follow-up timers owned by this thread. */
  cancelFollowup?: boolean
  /** Default true: mark loop STOPPED_USER so it cannot revive without re-arm. */
  stopLoop?: boolean
  /** Default true: abandon Mission Board worker intents before pending reject / lease release. */
  abandonBoard?: boolean
  /** Default true: deny L2 confirmations, reject pending CDP/tools, release tab leases. */
  releaseToolsAndLeases?: boolean
  /** Default true: kill PTY sessions owned by this thread. */
  killPty?: boolean
  /** Default true: abort in-flight shell_exec process trees owned by this thread. */
  abortShell?: boolean
  /** Optional injected dependencies (e.g. scoped SecurityConfirmationManager or test hooks). */
  deps?: {
    securityConfirmations?: { rejectForWorker(workerId: string, reason?: "denied" | "disconnect"): number }
    rejectPendingForThread?: (threadId: string, reason: string) => number
    hasPendingForTab?: (tabId: number, holderThreadId: string) => boolean
    rejectPendingForTab?: (tabId: number, holderThreadId: string, reason: string) => number
  }
}

export interface StopThreadWorkReport {
  stopped: boolean
  cancelledNextRun: number
  intentsAbandoned: number
  confirmsRejected: number
  rejectedPending: number
  leasesReleased: number
  leasesDrained: number
  shellKilled: number
  ptyKilled: boolean
}

export async function stopThreadWork(
  threadId: string,
  opts: StopThreadWorkOptions,
): Promise<StopThreadWorkReport> {
  const tm = opts.threadManager ?? null
  const clearQueue = opts.clearQueue !== false
  const pendingReason = opts.pendingReason ?? `${opts.reason}:${threadId}`
  const leaseReason = opts.leaseReason ?? opts.reason

  // 1. Settle worker execution BEFORE abort can drain any successor.
  if (opts.settleWorker !== false && tm) {
    const expectedExecutionId = tm.get(threadId)?.last_run_execution_id ?? null
    try {
      const { settleWorkerExecution } = require("../orchestrator/worker-lifecycle") as typeof import("../orchestrator/worker-lifecycle")
      settleWorkerExecution(tm, threadId, "aborted", expectedExecutionId)
    } catch {
      /* best-effort terminal disclosure */
    }
  }

  // 2. Abort active controller + clear queued nextRun synchronously BEFORE any await.
  const { stopped, cancelled: cancelledNextRun } = abortThreadChat(threadId, { clearQueue })

  // 3. Cancel fleet follow-up timers and mark loop STOPPED_USER.
  if (opts.cancelFollowup !== false && tm) {
    try {
      const { cancelFleetFollowup } = require("../orchestrator/fleet-continuity") as typeof import("../orchestrator/fleet-continuity")
      cancelFleetFollowup(tm, threadId)
    } catch {
      /* best-effort */
    }
  }
  if (opts.stopLoop !== false && tm) {
    try {
      const { markLoopStoppedByUser } = await import("../loop/loop-kernel")
      markLoopStoppedByUser(tm, threadId, opts.reason)
    } catch {
      /* best-effort */
    }
  }

  // 4. ADR-016 G13: abandon Mission Board worker intents BEFORE pending reject + lease release.
  let intentsAbandoned = 0
  if (opts.abandonBoard !== false && tm) {
    try {
      const { abandonWorkerIntents } = await import("../board")
      const ab = await abandonWorkerIntents(tm, threadId, { reason: opts.reason })
      intentsAbandoned = ab.abandoned
    } catch {
      /* best-effort */
    }
  }

  // 5. ADR-015 GATE2: deny worker L2 confirms, reject pending CDP/tools, release tab leases.
  let confirmsRejected = 0
  let rejectedPending = 0
  let leasesReleased = 0
  let leasesDrained = 0
  if (opts.releaseToolsAndLeases !== false) {
    try {
      const confirms =
        opts.deps?.securityConfirmations ??
        (await import("../security/companion-confirmations")).securityConfirmations
      confirmsRejected = confirms.rejectForWorker(threadId, "denied")
    } catch {
      /* best-effort */
    }
    try {
      const toolForward =
        opts.deps?.rejectPendingForThread && opts.deps?.hasPendingForTab && opts.deps?.rejectPendingForTab
          ? null
          : await import("../ws/tool-forward")
      const rejectThread = opts.deps?.rejectPendingForThread ?? toolForward!.rejectPendingForThread
      const hasTab = opts.deps?.hasPendingForTab ?? toolForward!.hasPendingForTab
      const rejectTab = opts.deps?.rejectPendingForTab ?? toolForward!.rejectPendingForTab
      rejectedPending = rejectThread(threadId, pendingReason)
      const { releaseLeasesForThreadPendingAware } = await import("../orchestrator/tab-lease")
      const leaseRes = releaseLeasesForThreadPendingAware(threadId, leaseReason, {
        hasPendingForTab: hasTab,
        rejectPendingForTab: rejectTab,
      })
      leasesReleased = leaseRes.released
      leasesDrained = leaseRes.drained
    } catch {
      /* best-effort */
    }
  }

  // 6. Kill PTY sessions and abort in-flight shell_exec process trees.
  let ptyKilled = false
  if (opts.killPty !== false) {
    try {
      const { killPtyByThreadId } = await import("../pty/session")
      ptyKilled = Boolean(killPtyByThreadId(threadId))
    } catch {
      /* best-effort */
    }
  }

  let shellKilled = 0
  if (opts.abortShell !== false) {
    try {
      const { abortShellRunsForThread } = await import("../capability/shell")
      shellKilled = abortShellRunsForThread(threadId)
      if (shellKilled > 0) {
        logger.warn(`shell.abort.${opts.reason}`, { thread_id: threadId, matched: shellKilled })
      }
    } catch {
      /* best-effort */
    }
  }

  return {
    stopped,
    cancelledNextRun,
    intentsAbandoned,
    confirmsRejected,
    rejectedPending,
    leasesReleased,
    leasesDrained,
    shellKilled,
    ptyKilled,
  }
}
