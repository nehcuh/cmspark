/**
 * #944 — read-only terminal projection for failure events.
 *
 * Lives outside message-router on purpose: `run-terminal-persist-569` forbids
 * the terminal field from appearing in message-router at all, because a
 * persist there silently misses worker runs. This module only reads the
 * already-persisted run state; it never writes.
 */
import type { TerminalLookup } from "./store"

type ThreadRunState = {
  last_run_execution_id?: string
  last_run_terminal?: string | null
} | undefined

export function eventTerminalLookup(
  get: (threadId: string) => ThreadRunState,
): TerminalLookup {
  return (threadId, executionId) => {
    const thread = get(threadId)
    if (!thread) return null
    // Only the execution that is still current may carry a terminal; a late row
    // from a superseded run must not inherit the newer run's outcome.
    return {
      terminal: thread.last_run_terminal ?? null,
      current: !!executionId && thread.last_run_execution_id === executionId,
    }
  }
}
