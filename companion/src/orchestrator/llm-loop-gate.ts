// Process-wide multi-agent concurrent LLM loop cap — ADR-015 §3.5
// max_concurrent_multi_agent_llm_loops (default 5). Non multi-agent chats are unlimited.

import { isMultiAgentThread, ORCHESTRATOR_CAPS } from "./constants"

const holders = new Set<string>() // thread ids currently holding a slot

/**
 * #371 round-2: deferred worker kicks that could not take a slot.
 * Semantics: fire-and-forget kick that hits MULTI_AGENT_LLM_CAP is queued
 * (brief already persisted; worker waits). The next release drains FIFO.
 * Same threadId is not queued twice.
 */
type DeferredLlmRun = {
  threadId: string
  thread: unknown
  run: () => Promise<void>
}
const deferredKickQueue: DeferredLlmRun[] = []

export type LlmLoopGateResult =
  | { ok: true }
  | { ok: false; error: string; active: number; cap: number }

/**
 * Try to acquire a multi-agent LLM loop slot for this thread.
 * Non multi-agent threads always succeed without counting.
 * Re-entrant for the same threadId (no double-count).
 */
function multiAgentLlmLoopGate(thread: unknown, threadId: string, acquire: boolean): LlmLoopGateResult {
  if (!isMultiAgentThread(thread as any)) {
    return { ok: true }
  }
  if (holders.has(threadId)) {
    return { ok: true }
  }
  const cap = ORCHESTRATOR_CAPS.max_concurrent_multi_agent_llm_loops
  if (holders.size >= cap) {
    return {
      ok: false,
      error: `MULTI_AGENT_LLM_CAP: max_concurrent_multi_agent_llm_loops=${cap} reached (active=${holders.size}). Wait for a worker to finish or cancel one.`,
      active: holders.size,
      cap,
    }
  }
  if (acquire) {
    holders.add(threadId)
  }
  return { ok: true }
}

export function tryAcquireMultiAgentLlmLoop(thread: unknown, threadId: string): LlmLoopGateResult {
  return multiAgentLlmLoopGate(thread, threadId, true)
}

/** Peek without taking a slot — drain pre-check before takeNextRun (N-B4). */
export function canAcquireMultiAgentLlmLoop(thread: unknown, threadId: string): LlmLoopGateResult {
  return multiAgentLlmLoopGate(thread, threadId, false)
}

export function releaseMultiAgentLlmLoop(threadId: string): void {
  if (!holders.has(threadId)) return
  holders.delete(threadId)
  drainDeferredLlmRuns()
}

/**
 * Start `run` under the multi-agent LLM cap, or queue it if the cap is full.
 *
 * - started: slot taken now; `run` is fire-and-forget and releases on settle.
 * - queued: cap full; worker stays idle with its brief until a slot frees.
 *
 * Missing `thread` is treated as a worker (fail-closed: still counts toward cap).
 * Kick that cannot acquire must NOT bypass the gate by calling chatCreate naked.
 */
export function scheduleWhenLlmSlotAvailable(
  thread: unknown,
  threadId: string,
  run: () => Promise<void>,
  opts: { onAccepted?: () => void } = {},
): { started: boolean; queued: boolean; active: number; cap: number } {
  const counted = thread ?? { agent_role: "worker" }
  const id = String(threadId || "")
  let accepted = false
  const accept = () => {
    if (accepted) return
    opts.onAccepted?.()
    accepted = true
  }
  if (holders.has(id)) {
    return {
      started: true,
      queued: false,
      active: holders.size,
      cap: ORCHESTRATOR_CAPS.max_concurrent_multi_agent_llm_loops,
    }
  }
  const gate = tryAcquireMultiAgentLlmLoop(counted, id)
  if (gate.ok) {
    try {
      // F1: a free slot does not mean a free thread — same probe discipline as
      // drain. If the user's run owns this thread, queue and hand the slot back
      // (startDeferredRun would install-refuse and silently drop the kick).
      if (isThreadRunActiveProbe?.(id)) {
        if (!deferredKickQueue.some((q) => q.threadId === id)) {
          accept()
          deferredKickQueue.push({ threadId: id, thread: counted, run })
        }
        releaseMultiAgentLlmLoop(id)
        return {
          started: false,
          queued: true,
          active: holders.size,
          cap: ORCHESTRATOR_CAPS.max_concurrent_multi_agent_llm_loops,
        }
      }
      accept()
      startDeferredRun({ threadId: id, thread: counted, run })
      return {
        started: true,
        queued: false,
        active: holders.size,
        cap: ORCHESTRATOR_CAPS.max_concurrent_multi_agent_llm_loops,
      }
    } catch (error) {
      releaseMultiAgentLlmLoop(id)
      throw error
    }
  }
  if (!deferredKickQueue.some((q) => q.threadId === id)) {
    accept()
    deferredKickQueue.push({ threadId: id, thread: counted, run })
  }
  return {
    started: false,
    queued: true,
    active: gate.active,
    cap: gate.cap,
  }
}

export function pendingDeferredLlmKickCount(): number {
  return deferredKickQueue.length
}

export function isMultiAgentRunHeldOrQueued(threadId: string): boolean {
  return holders.has(threadId) || deferredKickQueue.some(item => item.threadId === threadId)
}

/** F2: thread ids with a queued-but-not-started kick (in-flight for handback gating). */
export function pendingDeferredLlmKickThreadIds(): string[] {
  return deferredKickQueue.map((q) => q.threadId)
}

/**
 * The run registry installs this probe so draining a deferred kick can see a
 * manually started chat before starting another run for the same thread.
 */
let isThreadRunActiveProbe: ((threadId: string) => boolean) | null = null

export function setThreadRunActiveProbe(probe: ((threadId: string) => boolean) | null): void {
  isThreadRunActiveProbe = probe
}

/** Drop a queued kick so stop_all / abort cannot start it later (N-1). */
export function cancelDeferredLlmKick(threadId: string): boolean {
  const id = String(threadId || "")
  if (!id) return false
  const before = deferredKickQueue.length
  for (let i = deferredKickQueue.length - 1; i >= 0; i--) {
    if (deferredKickQueue[i]!.threadId === id) deferredKickQueue.splice(i, 1)
  }
  return deferredKickQueue.length !== before
}

function startDeferredRun(item: DeferredLlmRun): void {
  void Promise.resolve()
    .then(() => item.run())
    .catch(() => {
      /* caller logs; slot must still free */
    })
    .finally(() => {
      releaseMultiAgentLlmLoop(item.threadId)
    })
}

function drainDeferredLlmRuns(): void {
  // F1: at most one pass over the queue per drain — probe-requeued items must
  // not loop forever when every queued thread is manually driven.
  let guard = deferredKickQueue.length
  while (deferredKickQueue.length > 0 && guard-- > 0) {
    const next = deferredKickQueue[0]!
    if ((next.thread as { paused?: unknown } | null)?.paused === true) {
      deferredKickQueue.shift()
      continue
    }
    if (isThreadRunActiveProbe?.(next.threadId)) {
      // F1: another run owns this thread (user manually chatting the worker).
      // Keep the kick queued; the next release retries it single-run.
      deferredKickQueue.shift()
      deferredKickQueue.push(next)
      continue
    }
    const peek = canAcquireMultiAgentLlmLoop(next.thread, next.threadId)
    if (!peek.ok) break
    deferredKickQueue.shift()
    const acq = tryAcquireMultiAgentLlmLoop(next.thread, next.threadId)
    if (!acq.ok) {
      deferredKickQueue.unshift(next)
      break
    }
    startDeferredRun(next)
  }
}

export function multiAgentLlmLoopSnapshot(): {
  active: number
  cap: number
  holders: string[]
} {
  return {
    active: holders.size,
    cap: ORCHESTRATOR_CAPS.max_concurrent_multi_agent_llm_loops,
    holders: [...holders],
  }
}

/** Test helper */
export function _resetMultiAgentLlmLoopsForTests(): void {
  holders.clear()
  deferredKickQueue.length = 0
}
