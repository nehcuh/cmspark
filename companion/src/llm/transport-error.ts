/**
 * Socket / gateway closes that are safe to retry as the same request.
 * "Premature close" is undici's message when the peer drops a stream after
 * (or instead of) the SSE terminator. "Connection error." is the OpenAI SDK
 * wrapper around the same class of failure. These are not model errors.
 */
export function isTransientLlmTransportError(errorMessage: string): boolean {
  const msg = errorMessage.toLowerCase()
  return (
    msg.includes("premature close") ||
    msg.includes("connection error") ||
    msg.includes("socket hang up") ||
    msg.includes("econnreset") ||
    msg.includes("econnrefused") ||
    msg.includes("und_err") ||
    msg.includes("other side closed") ||
    msg.includes("fetch failed") ||
    msg.includes("request timed out") ||
    msg.includes("headers timeout") ||
    msg.includes("body timeout")
  )
}

const TIMEOUT_CODES: Record<string, true> = {
  ETIMEDOUT: true,
  ESOCKETTIMEDOUT: true,
  ERR_REQUEST_TIMEOUT: true,
  UND_ERR_HEADERS_TIMEOUT: true,
  UND_ERR_BODY_TIMEOUT: true,
  UND_ERR_CONNECT_TIMEOUT: true,
}

/**
 * #939: a deadline / timeout ending, distinct from a user abort and from a
 * generic error. Only call sites that already end a run may use it; a tool
 * level timeout keeps its normal tool-error handling.
 *
 * An `AbortError` without timeout evidence is a cancel and MUST stay `aborted`:
 * user stop, supersede and security halt never become `timeout`.
 */
export function isTimeoutFailure(error: unknown): boolean {
  const seen = new Set<object>()
  let current: unknown = error
  for (let depth = 0; current && typeof current === "object" && depth < 5; depth++) {
    if (seen.has(current)) break
    seen.add(current)
    const name = "name" in current ? current.name : undefined
    const code = "code" in current ? current.code : undefined
    const message = "message" in current ? current.message : undefined
    if (typeof name === "string" && (name === "TimeoutError" || /timeout/i.test(name))) return true
    if (typeof code === "string" && TIMEOUT_CODES[code.toUpperCase()] === true) return true
    if (typeof message === "string" && /\b(timed out|timeout|timedout)\b|超时/i.test(message)) return true
    current = "cause" in current ? current.cause : undefined
  }
  return false
}

/** Stream iterator died after the provider had already delivered a finish chunk. */
export function isBenignStreamTailClose(err: unknown): boolean {
  const e = err as { message?: unknown; cause?: { message?: unknown; code?: unknown } }
  const bits = [e?.message, e?.cause?.message, e?.cause?.code].filter(
    (x): x is string => typeof x === "string",
  )
  return bits.length > 0 && isTransientLlmTransportError(bits.join(" "))
}
