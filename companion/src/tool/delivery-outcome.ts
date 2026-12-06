// Host-only provenance. Neither JSON from a peer nor a wire/diagnostic projection
// can forge this evidence or discover an extra public field on the result.
const missingReplies = new WeakSet<object>()

export function withoutToolReply<T extends object>(result: T): T {
  missingReplies.add(result)
  return result
}

export function hasNoToolReply(result: unknown): boolean {
  return !!result && typeof result === "object" && missingReplies.has(result)
}
