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

/** Structured codes that prove the failure is NOT a deadline, whatever the text says. */
const NON_TIMEOUT_CODES: Record<string, true> = {
  EACCES: true,
  EPERM: true,
  ENOENT: true,
  ENOTDIR: true,
  EROFS: true,
  EEXIST: true,
  EISDIR: true,
  ENOSPC: true,
  EMFILE: true,
  ENFILE: true,
  E2BIG: true,
  ERR_ACCESS_DENIED: true,
}

/** Permission-denial wording: a path that merely contains "timeout" must not win. */
const PERMISSION_TEXT_RE = /\b(?:permission denied|access denied|EACCES|EPERM)\b|权限拒绝|无权限/i

/**
 * Timeout wording that reads like a statement, not like a path fragment.
 * `Request timed out.` matches; `/tmp/timeout-lock/file` does not, because the
 * word is glued to path characters on both sides.
 */
const TIMEOUT_TEXT_RE = /(?:^|[\s:(,;"'`\[=\u4e00-\u9fff])(?:timed out|timeout|timedout|time out)(?![\w/\\-])/i
const TIMEOUT_TEXT_CJK_RE = /超时/

/**
 * File-operation failure wording. A path may contain "timeout" / "超时"
 * (`timeout.lock`, `/tmp/a timeout`, `C:timeout`, `/tmp/超时备份/config`); when the
 * message is a file-op failure the wording says nothing about a deadline, so the
 * text rules are switched off. Structured codes / names still decide.
 */
const FILE_OP_TEXT_RE = /\b(?:failed to (?:read|open|write|stat|unlink|mkdir|rename)|cannot (?:read|open|write)|no such file|is a directory|not a database|ENOENT|EISDIR|ENOTDIR)\b/i

/** Path-like tokens (`/tmp/a`, `C:\\dir`, `timeout.lock`) carry no deadline meaning. */
const PATH_TOKEN_RE = /(?:[A-Za-z]:)?[\\/][^\s'"`)]*|\b[\w.-]+\.(?:lock|db|sqlite|sqlite3|txt|json|log|conf|cfg|ini|js|ts|tsx|py|md|zip|csv|xml|ya?ml|pem|key)\b/g

/** Cancel identity: user stop, supersede and security halt all land here. */
function isAbortIdentity(name: unknown, upperCode: string | undefined): boolean {
  return (typeof name === "string" && name === "AbortError")
    || upperCode === "ABORT_ERR" || upperCode === "ERR_CANCELED"
}

/**
 * #939: cancel identity across the whole cause chain. `AbortError` by name is not
 * the only shape — undici / node cancellations carry `ABORT_ERR` / `ERR_CANCELED`
 * with a generic name, and the inner adapter, the run fallback and the entry
 * fallback must agree on that, or a user stop is retried into `circuit_breaker`
 * or written as `error`.
 */
export function isCancelFailure(error: unknown): boolean {
  const seen = new Set<object>()
  let current: unknown = error
  for (let depth = 0; current && typeof current === "object" && depth < 5; depth++) {
    if (seen.has(current)) break
    seen.add(current)
    const name = "name" in current ? current.name : undefined
    const code = "code" in current ? current.code : undefined
    if (isAbortIdentity(name, typeof code === "string" ? code.toUpperCase() : undefined)) return true
    current = "cause" in current ? current.cause : undefined
  }
  return false
}

/**
 * #939: a deadline / timeout ending, distinct from a user abort and from a
 * generic error. Only call sites that already end a run may use it; a tool
 * level timeout keeps its normal tool-error handling.
 *
 * Precedence, highest first:
 * 1. Cancel identity (`AbortError` / `ABORT_ERR` / `ERR_CANCELED`) → NOT a
 *    timeout, even when the text mentions one. User stop, supersede and
 *    security halt never become `timeout`.
 * 2. A structured non-timeout code (EACCES / EPERM / …) or permission-denial
 *    wording → NOT a timeout. A message whose *path* contains "timeout" is a
 *    permission failure, not a deadline.
 * 3. A timeout code (`ETIMEDOUT`, `UND_ERR_*_TIMEOUT`, …) or a timeout error
 *    name → timeout.
 * 4. Timeout wording that reads like a statement (`Request timed out.`, `超时`,
 *    `reason=timeout`, `[timeout]`) → timeout. Path tokens are stripped first and
 *    file-operation failures (`failed to read timeout.lock`) carry no wording.
 */
export function isTimeoutFailure(error: unknown): boolean {
  const seen = new Set<object>()
  let current: unknown = error
  let abort = false
  let veto = false
  let timeout = false
  for (let depth = 0; current && typeof current === "object" && depth < 5; depth++) {
    if (seen.has(current)) break
    seen.add(current)
    const name = "name" in current ? current.name : undefined
    const code = "code" in current ? current.code : undefined
    const message = "message" in current ? current.message : undefined
    const upperCode = typeof code === "string" ? code.toUpperCase() : undefined
    if (isAbortIdentity(name, upperCode)) abort = true
    if (upperCode && NON_TIMEOUT_CODES[upperCode] === true) veto = true
    if (typeof message === "string" && PERMISSION_TEXT_RE.test(message)) veto = true
    if (upperCode && TIMEOUT_CODES[upperCode] === true) timeout = true
    if (typeof name === "string" && (name === "TimeoutError" || /timeout/i.test(name))) timeout = true
    if (typeof message === "string") {
      // Wording only counts when it is a statement about the request: strip path
      // tokens, and drop it entirely for file-operation failures.
      const wording = FILE_OP_TEXT_RE.test(message) ? "" : message.replace(PATH_TOKEN_RE, " ")
      if (TIMEOUT_TEXT_RE.test(wording) || TIMEOUT_TEXT_CJK_RE.test(wording)) timeout = true
    }
    current = "cause" in current ? current.cause : undefined
  }
  // Cancel identity and structured permission failures outrank any wording.
  if (abort || veto) return false
  return timeout
}

/** Stream iterator died after the provider had already delivered a finish chunk. */
export function isBenignStreamTailClose(err: unknown): boolean {
  const e = err as { message?: unknown; cause?: { message?: unknown; code?: unknown } }
  const bits = [e?.message, e?.cause?.message, e?.cause?.code].filter(
    (x): x is string => typeof x === "string",
  )
  return bits.length > 0 && isTransientLlmTransportError(bits.join(" "))
}
