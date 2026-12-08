/**
 * One user action must write at most one message.
 *
 * The quick-chat shell re-sends an unconfirmed submission under its original
 * `clientMessageId` (a lost receipt is not proof of a lost message). Without a
 * server-side claim, that retry ran the whole turn again and the thread ended up
 * with two identical user messages. This module answers "has this submission
 * already been accepted for this thread?" — it stores ids only, never content.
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

/** Test seam: how many claims are currently tracked. */
export function trackedSubmissionCount(): number {
  return accepted.size
}
