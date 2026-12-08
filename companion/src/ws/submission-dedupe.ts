/**
 * One user action must write at most one message.
 *
 * The quick-chat shell re-sends an unconfirmed submission under its original
 * `clientMessageId` (a lost receipt is not proof of a lost message). Without a
 * server-side claim, that retry ran the whole turn again and the thread ended up
 * with two identical user messages.
 *
 * Two halves, because a Companion restart forgets everything in memory:
 *  - durable: the user row written for a submission carries `client_message_id`
 *    in the thread transcript (`findSubmittedUserMessage` reads it back);
 *  - in-process: `claimSubmission` covers the window before that row exists,
 *    and `releaseSubmission` gives the id back when the turn ends without it.
 * Neither stores content.
 */

/** Accepted submissions kept per process; oldest entries are dropped first. */
const MAX_TRACKED = 2048

const accepted = new Map<string, number>()

export function submissionKey(threadId: string, submissionId: string): string {
  // Length-prefixed: a separator alone would let "a" + "b\u0000c" collide with "a\u0000b" + "c".
  return `${threadId.length}:${threadId}:${submissionId}`
}

/**
 * Claim a submission for a thread. Returns true when this id has not been
 * accepted before (the caller may run the turn); false when it already was.
 */
export function claimSubmission(threadId: string, submissionId: string, now: number = Date.now()): boolean {
  if (!threadId || !submissionId) return true
  const key = submissionKey(threadId, submissionId)
  if (accepted.has(key)) return false
  accepted.set(key, now)
  if (accepted.size > MAX_TRACKED) {
    // Map preserves insertion order: drop the oldest claims, not the newest.
    const excess = accepted.size - MAX_TRACKED
    let dropped = 0
    for (const stale of accepted.keys()) {
      if (dropped++ >= excess) break
      accepted.delete(stale)
    }
  }
  return true
}

/** Test seam: forget every claim. */
export function resetSubmissionClaims(): void {
  accepted.clear()
}

/**
 * Give an id back: the turn it was claimed for ended without writing its row
 * (rejected gate, failed write, abort before the write), so the retry is a
 * first attempt again — never a duplicate of a message that does not exist.
 */
export function releaseSubmission(threadId: string, submissionId: string): void {
  if (!threadId || !submissionId) return
  accepted.delete(submissionKey(threadId, submissionId))
}

/**
 * Durable half: the user row this submission already wrote, if any. Reads the
 * persisted transcript, so it answers the same way in a process that never saw
 * the original turn. Rows written before the field existed simply never match.
 */
export function findSubmittedUserMessage<T extends { role?: unknown; client_message_id?: unknown }>(
  messages: readonly T[] | undefined | null,
  submissionId: string,
): T | undefined {
  if (!submissionId || !Array.isArray(messages)) return undefined
  return messages.find(message => message?.role === "user" && message.client_message_id === submissionId)
}

/** Test seam: how many claims are currently tracked. */
export function trackedSubmissionCount(): number {
  return accepted.size
}
