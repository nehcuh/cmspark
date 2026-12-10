// Operation history store — SQLite (pure JS via sql.js, no native dependencies)

import initSqlJs, { type Database as SqlJsDatabase } from "sql.js"
import { createHash } from "crypto"
import * as fs from "fs"
import * as path from "path"
import { getConfigDir } from "../config"
import { logger } from "../logger.js"
import { classifyConfirmationText, classifyKnownCode, classifyStage, isKnownDiagnosticCode, type FailureClass, type FailureStage } from "./diagnostic-codes"
import {
  EXEC_FOLD_TOOLS,
  MCP_SENSITIVE_RESULT_RE,
  MCP_TOOL_PREFIX,
  READ_RELEASE_TOOLS,
  SENSITIVE_COOKIE_TOOLS,
  readReleaseBlocked,
  redactCodeishParams,
  redactSensitiveKeysDeep,
  shortHash,
} from "../security/redact-rules"

/**
 * Sensitive tool redaction (audit item 3; scope revised by #255).
 *
 * Tools whose params or results contain secrets / dangerous code have those
 * fields reduced to a non-recoverable summary (name + domain + value hash, or
 * code hash + length) BEFORE the record is written to history.db. This prevents
 * the 30-day-retained SQLite file from becoming a session-hijack / code-leak
 * trove.
 *
 * #255: read-tier tools (get_page_text / get_page_html / evaluate) keep their
 * (≤500-char) result summary after passing the shared three gates; any gate
 * hit fails closed to a collapse marker. ALL classification sets, primitives
 * and gates are imported from security/redact-rules.ts — the same module the
 * thread-JSON redactor consumes (golden fixtures + lock-step tests pin parity).
 */

// Safely JSON-parse, transform, re-stringify. On any error returns null so
// callers can decide fallback behavior.
function rewriteJson(raw: string, fn: (parsed: unknown) => unknown): string | null {
  try {
    const parsed = JSON.parse(raw) as unknown
    return JSON.stringify(fn(parsed))
  } catch {
    return null
  }
}

// Exported for the #255 lock-step parity tests (golden fixtures run through
// BOTH redactors and must agree on fold vs release).
export function redactForStorage(
  toolName: string,
  rawParams: string | undefined,
  rawSummary: string | undefined,
): { params: string; result_summary: string } {
  // Default: pass through unchanged. Only tools in the sensitive sets get redacted.
  let params = rawParams || "{}"
  let result_summary = rawSummary || ""

  // #725: even partial/non-JSON summaries and unknown argument fields may
  // contain the screen tail. Never release a prefix into the operation DB.
  if (toolName === "terminal_tail_read") {
    return {
      params: `<redacted:len=${params.length}:sha256=${shortHash(params)}>`,
      result_summary: `<redacted:len=${result_summary.length}:sha256=${shortHash(result_summary)}>`,
    }
  }

  // Wave E P0-4: never persist thread_recall query text or hit excerpts.
  if (toolName === "thread_recall") {
    let queryLen = 0
    let hitCount: number | undefined
    try {
      const p = JSON.parse(params) as Record<string, unknown>
      if (typeof p.query === "string") queryLen = p.query.length
      if (typeof p.max_hits === "number") {
        /* keep max_hits only below */
      }
      params = JSON.stringify({
        query_len: queryLen,
        ...(typeof p.max_hits === "number" ? { max_hits: p.max_hits } : {}),
        query: `<redacted:len=${queryLen}:sha256=${shortHash(typeof p.query === "string" ? p.query : "")}>`,
      })
    } catch {
      params = `{"query":"<redacted>"}`
    }
    try {
      const parsed = JSON.parse(result_summary)
      if (parsed && typeof parsed === "object" && Array.isArray((parsed as any).hits)) {
        hitCount = (parsed as any).hits.length
      } else if (Array.isArray(parsed)) {
        hitCount = parsed.length
      }
    } catch {
      /* ignore */
    }
    result_summary =
      hitCount !== undefined
        ? JSON.stringify({ hit_count: hitCount, excerpts: "redacted" })
        : `<redacted:len=${result_summary.length}:sha256=${shortHash(result_summary)}>`
    return { params, result_summary }
  }

  if (SENSITIVE_COOKIE_TOOLS.has(toolName)) {
    params = redactCookieParams(params)
    result_summary = redactCookieSummary(result_summary)
  } else if (toolName === "host_computer") {
    // A7.1: task text and type.text literals are user-confirmed corpus — store
    // only their hashes; result steps may carry OCR text (untrustedText) and
    // evidence paths, so the whole summary collapses to hash+length.
    params = redactComputerParams(params)
    result_summary = `<redacted:len=${result_summary.length}:sha256=${shortHash(result_summary)}>`
  } else if (READ_RELEASE_TOOLS.has(toolName)) {
    // #255 read tier: params always folded (evaluate code/security_token);
    // page read tools keep the generic deep-key scan (passwd/Authorization in
    // params must never persist). The (≤500-char, pre-capped by the adapter)
    // result summary is kept when the shared three gates pass, else fails
    // closed to a collapse marker — lock-step with the thread-JSON redactor
    // (tests/redact-scope-lockstep).
    if (toolName === "evaluate") {
      params = redactCodeParams(params, toolName)
    } else {
      const redactedParams = rewriteJson(params, redactSensitiveKeysDeep)
      if (redactedParams !== null) params = redactedParams
    }
    let rawParamsObj: unknown = null
    try {
      rawParamsObj = JSON.parse(rawParams || "{}")
    } catch {
      rawParamsObj = null
    }
    if (readReleaseBlocked(toolName, rawParamsObj, result_summary)) {
      result_summary = `<redacted:len=${result_summary.length}:sha256=${shortHash(result_summary)}>`
    }
  } else if (EXEC_FOLD_TOOLS.has(toolName)) {
    params = redactCodeParams(params, toolName)
    // Exec tier stays fully collapsed: secret density is high and usually at
    // the head, so truncation buys nothing.
    result_summary = `<redacted:len=${result_summary.length}:sha256=${shortHash(result_summary)}>`
  } else if (toolName.startsWith(MCP_TOOL_PREFIX)) {
    // Audit item C-MCP-2: MCP tool params always get key-based redaction so
    // secrets/tokens/keys passed in as args never land in history.db.
    const redactedParams = rewriteJson(params, redactSensitiveKeysDeep)
    if (redactedParams !== null) params = redactedParams

    if (MCP_SENSITIVE_RESULT_RE.test(toolName)) {
      // File/secret/key/env/aws/ssh-class tools: the result is very likely to
      // contain raw secret material (file contents, key bytes, env vars).
      // Redact the entire summary by hash+length.
      result_summary = `<redacted:len=${result_summary.length}:sha256=${shortHash(result_summary)}>`
    } else {
      // Other MCP tools (search, query, etc.): keep result but apply the same
      // key-based scan to its parsed JSON form.
      const redactedSummary = rewriteJson(result_summary, redactSensitiveKeysDeep)
      if (redactedSummary !== null) result_summary = redactedSummary
    }
  } else {
    const redactedParams = rewriteJson(params, redactSensitiveKeysDeep)
    if (redactedParams !== null) params = redactedParams
    const redactedSummary = rewriteJson(result_summary, redactSensitiveKeysDeep)
    if (redactedSummary !== null) result_summary = redactedSummary
  }

  return { params, result_summary }
}

function redactCookieParams(raw: string): string {
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>
    const originalValue = parsed.value
    const redacted = redactSensitiveKeysDeep({ ...parsed }) as Record<string, unknown>
    if (typeof originalValue === "string") {
      redacted.value = `<redacted:hash=${shortHash(originalValue)}>`
    }
    return JSON.stringify(redacted)
  } catch {
    return "{}"
  }
}

function redactCookieSummary(raw: string): string {
  try {
    // result_summary is JSON.stringify(toolResult.data || {}).slice(0, 500) per
    // adapter.ts. For cookie tools, data is typically an array of cookie objects
    // (get_cookies/list_all_cookies). For set_cookie it is a SINGLE cookie
    // object whose `value` field is the plaintext cookie value — audit item
    // C-SEC-1: that case previously slipped past the !Array.isArray early-return.
    const parsed = JSON.parse(raw) as unknown
    const asArray: unknown[] = Array.isArray(parsed)
      ? parsed
      : parsed && typeof parsed === "object"
        ? [parsed]
        : []
    if (!Array.isArray(parsed) && !(parsed && typeof parsed === "object")) {
      // Not a cookie object/array — can't safely redact, blank it.
      return ""
    }
    const safe = asArray.map((cookie: any) => {
      if (!cookie || typeof cookie !== "object") return cookie
      const { name, domain, path, hostOnly, secure, httpOnly, ...rest } = cookie
      // Keep the non-sensitive metadata; replace value with a hash so repeated
      // identical values can still be correlated without recovery.
      const valueStr = typeof rest.value === "string" ? rest.value : ""
      return {
        name, domain, path, hostOnly, secure, httpOnly,
        ...(valueStr ? { value_hash: shortHash(valueStr), value_length: valueStr.length } : {}),
      }
    })
    // Preserve the single-object shape for set_cookie callers; array shape for
    // get_cookies/list_all_cookies.
    const result = Array.isArray(parsed) ? safe : safe[0]
    return JSON.stringify(result)
  } catch {
    // Malformed summary — blank it rather than risk leaking.
    return ""
  }
}

function redactCodeParams(raw: string, toolName?: string): string {
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>
    // Shared folder (security/redact-rules.ts): evaluate/osascript code or
    // expression bodies, shell command, host_write body, and the
    // security_token that grants re-execution all collapse to hash + length
    // so the historical record shows "this ran" without persisting the
    // secret material itself. Lock-step with the thread-JSON redactor.
    return JSON.stringify(redactCodeishParams(parsed, toolName))
  } catch {
    return "{}"
  }
}

/**
 * A7.1 — host_computer params redaction. Keeps the audit-useful metadata
 * (app token, action kinds, coords, budget) while hashing the task string and
 * every type.text literal; security_token is hash-bound as usual.
 */
function redactComputerParams(raw: string): string {
  try {
    const parsed = JSON.parse(raw) as Record<string, any>
    const redacted: Record<string, any> = { ...parsed }
    if (typeof redacted.task === "string") {
      redacted.task = `<redacted:hash=${shortHash(redacted.task)},len=${redacted.task.length}>`
    }
    if (typeof redacted.security_token === "string") {
      redacted.security_token = `<redacted:hash=${shortHash(redacted.security_token)},len=${redacted.security_token.length}>`
    }
    if (Array.isArray(redacted.actions)) {
      redacted.actions = redacted.actions.map((a: any) => {
        if (!a || typeof a !== "object") return a
        const copy = { ...a }
        if (typeof copy.text === "string") {
          copy.text = `<redacted:hash=${shortHash(copy.text)},len=${copy.text.length}>`
        }
        return copy
      })
    }
    return JSON.stringify(redacted)
  } catch {
    return "{}"
  }
}

interface OperationRecord {
  id?: number
  thread_id: string
  tool_name: string
  params: string
  result_summary: string
  error: string | null
  success: number
  duration_ms: number
  created_at: string
  /** #944: correlation keys written by the production tool path. */
  tool_call_id?: string | null
  execution_id?: string | null
  run_id?: string | null
  worker_id?: string | null
  error_code?: string | null
  tab_id?: string | null
  /** #944: 面板展开视图只渲染这些安全字段，不渲染 error 原文，也不把未知码当明文。 */
  error_fingerprint?: string | null
  error_code_known?: boolean
  error_code_fingerprint?: string | null
}

/**
 * #944: how a failed attempt ended. A user denial and a cancellation are not
 * failures of the tool and must never be merged into a consecutive-failure
 * streak, nor be presented as something to retry.
 */
export type FailureOutcome = "failed" | "denied" | "cancelled"

/** #944: one attempt inside a consecutive-failure event. Never carries params, result bodies or error text. */
export interface FailureAttempt {
  operation_id: number
  tool_call_id: string | null
  started_at: string
  duration_ms: number
  /** Only a code from the known diagnostic enum is ever exported. */
  error_code: string | null
  error_code_known: boolean
  /** sha256 prefix + length of the raw code when it is not in the enum. */
  error_code_fingerprint: string | null
  /** sha256 prefix + length of the stored error text. No content. */
  error_fingerprint: string | null
  outcome: FailureOutcome
  /** User-understandable closed classification. */
  failure_class: FailureClass
  /** #944: confirmation channel (tool never ran) vs everything else. */
  stage: FailureStage
  tab_id: string | null
}

export interface FailureEvent {
  event_id: string
  schema_version: 1
  thread_id: string
  worker_id: string | null
  run_id: string | null
  execution_id: string | null
  tool_name: string
  outcome: FailureOutcome
  /** #944: a confirmation-channel streak never merges with an execution streak. */
  stage: FailureStage
  attempt_count: number
  first_at: string
  last_at: string
  last_error_code: string | null
  /** 事件的失败分类：denied / cancelled 直接采用 outcome，其余由已知码推导。 */
  failure_class: FailureClass
  attempts: FailureAttempt[]
  /** `legacy_unattributed` rows predate the correlation columns — never guess an owner. */
  attribution: "correlated" | "legacy_unattributed"
  final_terminal: string | null
  /** `execution_superseded`: the thread's current run is a different execution. */
  terminal_source: "current_execution" | "execution_superseded" | "unknown"
  /** #944: no automatic retry exists; a denial / cancellation must not be retried at all. */
  auto_retry: false
  evidence: {
    source: "history.db operations"
    params_included: false
    result_summary_included: false
    error_text_included: false
    error_fingerprint_only: true
    retention_days: number
  }
}

export interface FailureEventQuery {
  thread_id?: string
  from?: string
  to?: string
  /** #944: 工具名子串（大小写不敏感）。与面板的「工具名筛选」同一语义。 */
  tool_name?: string
  /** Export exactly one event (single-event support package). */
  event_id?: string
  /** Consecutive-failure threshold; 1 keeps single failures. */
  min_attempts?: number
  limit?: number
}

/**
 * #944: resolve the terminal of the execution that produced the failures.
 * `current` must be false when the thread's latest run is a different
 * execution, so a late row from an old run can never borrow a newer terminal.
 */
export type TerminalLookup = (threadId: string, executionId: string | null) =>
  { terminal: string | null; current: boolean } | null

interface QueryParams {
  thread_id?: string
  tool_name?: string
  keyword?: string
  from?: string
  to?: string
  limit?: number
  offset?: number
}

const DENIED_CODES: Record<string, true> = {
  CONFIRMATION_DENIED: true, L2_DENIED: true, SAFE_REFUSAL: true, SECURITY_REFUSED: true,
  POLICY_REFUSED: true, USER_DENIED: true, WORKER_DENIED: true, PERMISSION_DENIED: true,
  ACCESS_DENIED: true, CONFIRMATION_REQUIRED: true,
}
const CANCELLED_CODES: Record<string, true> = {
  ABORTED: true, CANCELLED: true, CANCELED: true, TASK_ABORTED: true, STOPPED: true,
  RUN_NO_LONGER_CURRENT: true, SUPERSEDED: true,
}
/** Only used to classify; the matched text itself is never exported. */
const DENIED_TEXT_RE = /(用户拒绝|安全拒绝|已拒绝|拒绝执行|\bdenied\b|\brefused\b|requires (interactive )?(user )?confirmation)/i
const CANCELLED_TEXT_RE = /(已取消|用户取消|任务已停止|\baborted\b|\bcancell?ed\b)/i

export function classifyFailureOutcome(errorCode: string | null, errorText: string | null): FailureOutcome {
  if (errorCode) {
    const upper = errorCode.toUpperCase()
    if (DENIED_CODES[upper] === true) return "denied"
    if (CANCELLED_CODES[upper] === true) return "cancelled"
  }
  if (errorText) {
    if (DENIED_TEXT_RE.test(errorText)) return "denied"
    if (CANCELLED_TEXT_RE.test(errorText)) return "cancelled"
  }
  return "failed"
}

function eventIdFor(threadId: string, executionId: string | null, toolName: string, firstOperationId: number,
  outcome: FailureOutcome, stage: FailureStage): string {
  return createHash("sha256")
    .update(`${threadId}\u0000${executionId ?? "∅"}\u0000${toolName}\u0000${outcome}\u0000${stage}\u0000${firstOperationId}`)
    .digest("hex")
    .slice(0, 16)
}

/**
 * #944: 给操作行补上面板渲染要用的安全字段。
 *
 * 行结构保持不变（既有调用方仍读 error / error_code，且 error 已是入库时脱敏后的内容），
 * 面板的展开视图只渲染这里给出的 error_fingerprint / error_code_known /
 * error_code_fingerprint，不渲染错误原文，也不把未知诊断码当明文。
 */
function withDiagnosticFields(row: Record<string, unknown>): OperationRecord {
  const rawError = typeof row.error === "string" && row.error ? row.error : null
  const rawCode = typeof row.error_code === "string" && row.error_code ? row.error_code : null
  const known = isKnownDiagnosticCode(rawCode) ? rawCode : null
  return {
    ...(row as unknown as OperationRecord),
    error_code_known: known !== null,
    error_code_fingerprint: rawCode && !known ? `sha256=${shortHash(rawCode)}:len=${rawCode.length}` : null,
    error_fingerprint: rawError ? `sha256=${shortHash(rawError)}:len=${rawError.length}` : null,
  }
}

/**
 * #944: 事件级分类。全部尝试同属一类时取该类；同一事件里分类不同（例如确认阶段
 * 先超时、再确认前断线）时标为 mixed，保留每次尝试自己的分类，不把整串硬标成其中一种。
 */
function eventFailureClass(attempts: FailureAttempt[]): FailureClass {
  const classes = new Set(attempts.map(a => a.failure_class))
  if (classes.size === 1) return attempts[0].failure_class
  return classes.size > 1 ? "mixed" : "unknown"
}

function toFailureAttempt(row: Record<string, unknown>): FailureAttempt {
  const rawError = typeof row.error === "string" && row.error ? row.error : null
  const rawCode = typeof row.error_code === "string" && row.error_code ? row.error_code : null
  // #944 privacy: free-form error text can carry session values and page body,
  // so it is never exported — only a fingerprint and a closed-charset code.
  // #944: only a code from the known diagnostic enum may be exported. The
  // production source is not a protocol enum, so anything else stays a
  // fingerprint and is classified from the outcome / known code only.
  const known = isKnownDiagnosticCode(rawCode) ? rawCode : null
  const outcome = classifyFailureOutcome(known, rawError)
  return {
    operation_id: Number(row.id ?? 0),
    tool_call_id: typeof row.tool_call_id === "string" && row.tool_call_id ? row.tool_call_id : null,
    started_at: String(row.created_at ?? ""),
    duration_ms: Number(row.duration_ms ?? 0),
    error_code: known,
    error_code_known: known !== null,
    error_code_fingerprint: rawCode && !known ? `sha256=${shortHash(rawCode)}:len=${rawCode.length}` : null,
    error_fingerprint: rawError ? `sha256=${shortHash(rawError)}:len=${rawError.length}` : null,
    outcome,
    failure_class: outcome === "denied" ? "denied" : outcome === "cancelled" ? "cancelled" : (known ? classifyKnownCode(known) : classifyConfirmationText(rawError) ?? "unknown"),
    // 用户在确认界面拒绝时工具同样没有执行。
    stage: outcome === "denied" ? "confirmation" : classifyStage(known, rawError),
    tab_id: typeof row.tab_id === "string" && row.tab_id ? row.tab_id : null,
  }
}

/** #944: 时间范围导出的一行。只含诊断列，不含 params / result_summary / 错误原文。 */
export interface ExportedOperation {
  id: number
  thread_id: string
  tool_name: string
  success: boolean
  duration_ms: number
  created_at: string
  tool_call_id: string | null
  execution_id: string | null
  run_id: string | null
  worker_id: string | null
  tab_id: string | null
  outcome: FailureOutcome | "ok"
  failure_class: FailureClass | null
  stage: FailureStage | null
  /** 只有已知诊断码闭集内的码才导出。 */
  error_code: string | null
  error_code_known: boolean
  error_code_fingerprint: string | null
  error_fingerprint: string | null
  attribution: "correlated" | "legacy_unattributed"
}

function toExportedOperation(row: Record<string, unknown>): ExportedOperation {
  const rawError = typeof row.error === "string" && row.error ? row.error : null
  const rawCode = typeof row.error_code === "string" && row.error_code ? row.error_code : null
  const known = isKnownDiagnosticCode(rawCode) ? rawCode : null
  const success = Number(row.success) === 1
  const outcome = success ? "ok" as const : classifyFailureOutcome(known, rawError)
  const toolCallId = typeof row.tool_call_id === "string" && row.tool_call_id ? row.tool_call_id : null
  const executionId = typeof row.execution_id === "string" && row.execution_id ? row.execution_id : null
  return {
    id: Number(row.id ?? 0),
    thread_id: String(row.thread_id ?? ""),
    tool_name: String(row.tool_name ?? ""),
    success,
    duration_ms: Number(row.duration_ms ?? 0),
    created_at: String(row.created_at ?? ""),
    tool_call_id: toolCallId,
    execution_id: executionId,
    run_id: typeof row.run_id === "string" && row.run_id ? row.run_id : null,
    worker_id: typeof row.worker_id === "string" && row.worker_id ? row.worker_id : null,
    tab_id: typeof row.tab_id === "string" && row.tab_id ? row.tab_id : null,
    outcome,
    failure_class: success ? null
      : outcome === "denied" ? "denied" : outcome === "cancelled" ? "cancelled"
      : known ? classifyKnownCode(known) : classifyConfirmationText(rawError) ?? "unknown",
    stage: success ? null : outcome === "denied" ? "confirmation" : classifyStage(known, rawError),
    error_code: known,
    error_code_known: known !== null,
    error_code_fingerprint: rawCode && !known ? `sha256=${shortHash(rawCode)}:len=${rawCode.length}` : null,
    error_fingerprint: rawError ? `sha256=${shortHash(rawError)}:len=${rawError.length}` : null,
    attribution: executionId || toolCallId ? "correlated" : "legacy_unattributed",
  }
}

/** #944: 时间范围导出的 Markdown。同样带 schema 版本与证据边界。 */
export function renderOperationsMarkdown(rows: ExportedOperation[]): string {
  const lines: string[] = [
    "# 操作历史导出",
    "",
    "- schema_version: 1",
    `- records: ${rows.length}`,
    "- 证据边界：来源为 history.db 的 operations 表；不含 params、result_summary 与错误原文；"
      + "错误只保留闭集错误码与指纹；旧库行标为 legacy_unattributed。",
    "",
    "| # | 时间 | thread | tool | 结果 | 分类 | 阶段 | error_code | 码指纹 | 错误指纹 | tab | tool_call_id | execution |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
  ]
  rows.forEach((row, index) => {
    lines.push(`| ${index + 1} | ${row.created_at} | ${row.thread_id} | ${row.tool_name} | ${row.outcome} | `
      + `${row.failure_class ?? "—"} | ${row.stage ?? "—"} | ${row.error_code ?? "—"} | `
      + `${row.error_code_fingerprint ?? "—"} | ${row.error_fingerprint ?? "—"} | ${row.tab_id ?? "—"} | `
      + `${row.tool_call_id ?? "—"} | ${row.execution_id ?? "—"} |`)
  })
  lines.push("")
  return lines.join("\n")
}

/** #944: support-package Markdown. Carries the schema version and the evidence boundary. */
export function renderFailureEventsMarkdown(events: FailureEvent[]): string {
  const lines: string[] = [
    "# 工具连续失败事件包",
    "",
    `- schema_version: 1`,
    `- events: ${events.length}`,
    "- 证据边界：来源为 history.db 的 operations 表；不含 params、result_summary 与错误原文；"
      + "错误只保留闭集错误码与指纹；未归属旧数据标为 legacy_unattributed，且不附带终态。",
    "",
  ]
  for (const event of events) {
    lines.push(`## ${event.tool_name} · ${event.event_id}`)
    lines.push("")
    lines.push(`- thread: ${event.thread_id}`)
    lines.push(`- worker: ${event.worker_id ?? "—"}`)
    lines.push(`- run: ${event.run_id ?? "—"}`)
    lines.push(`- execution: ${event.execution_id ?? "—"}`)
    lines.push(`- 归属: ${event.attribution}`)
    lines.push(`- 尝试次数: ${event.attempt_count}（${event.first_at} → ${event.last_at}）`)
    lines.push(`- 最终终态: ${event.final_terminal ?? "—"}（${event.terminal_source}）`)
    lines.push(`- 结果: ${event.outcome}（分类 ${event.failure_class}；自动重试：无）`)
    lines.push(`- 阶段: ${event.stage === "confirmation" ? "确认通道（工具未执行）" : "其余阶段（非确认通道失败）"}`)
    lines.push(`- 最后错误码: ${event.last_error_code ?? "—"}（未知码只留指纹）`)
    lines.push("")
    lines.push("| # | tool_call_id | 开始 | 耗时 ms | 结果 | 分类 | 阶段 | error_code | 码指纹 | tab | 错误指纹 |")
    lines.push("| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |")
    event.attempts.forEach((attempt, index) => {
      lines.push(`| ${index + 1} | ${attempt.tool_call_id ?? "—"} | ${attempt.started_at} | ${attempt.duration_ms} | `
        + `${attempt.outcome} | ${attempt.failure_class} | ${attempt.stage} | ${attempt.error_code ?? "—"} | `
        + `${attempt.error_code_fingerprint ?? "—"} | ${attempt.tab_id ?? "—"} | ${attempt.error_fingerprint ?? "—"} |`)
    })
    lines.push("")
  }
  return lines.join("\n")
}

function findSqlWasmPath(): string | undefined {
  // Delegate to paths.ts for dev/packaged mode resolution
  const { getSqlWasmPath: resolveWasm } = require("../paths")
  return resolveWasm()
}

/** #944: the original history.db could not be read. It is preserved, never replaced. */
export class HistoryUnreadableError extends Error {
  constructor(readonly path: string, readonly reason: string) {
    super(`history.db 无法读取，已保留原文件且未覆盖：${path}（${reason}）`)
    this.name = "HistoryUnreadableError"
  }
}

export class HistoryStore {
  private db: SqlJsDatabase | null = null
  private dbPath: string
  private ready: Promise<void>

  // C-P0-2 (2026-07-24 diagnosis): batch writes. db.export() is expensive
  // (WASM→bytearray copy + tmp+rename fs sync). Debounce: flush every 1s OR
  // every FLUSH_THRESHOLD records, whichever comes first. Final flush on
  // shutdown via flushNow(). Periodic checkpoint, not per-row.
  //
  // Grok review (review-grok-batch2-round1.txt C2): widened from 5s→1s so the
  // SIGKILL/OOM loss window is bounded to ~1s of records (~10 max), acceptable
  // for a redacted observability log.
  private flushTimer: NodeJS.Timeout | null = null
  private pendingSinceFlush = 0
  /** #944: the on-disk file exists but could not be opened. Never overwritten. */
  private unreadable = false
  private unreadableReason = ""
  private static readonly FLUSH_INTERVAL_MS = 1000
  private static readonly FLUSH_THRESHOLD = 10

  constructor() {
    this.dbPath = path.join(getConfigDir(), "history.db")
    this.ready = this.init()

    // C-P0-2 + Grok C3: register shutdown handlers ONCE at module level, not
    // per-instance — otherwise test suites that spin up many HistoryStore
    // instances leak handlers and retain instances. flushShutdownHandlersInstalled
    // gates the registration so only the first constructor wins.
    if (!HistoryStore.flushShutdownHandlersInstalled) {
      HistoryStore.flushShutdownHandlersInstalled = true
      const finalFlush = () => HistoryStore.activeInstance?.flushNow()
      process.once("SIGTERM", finalFlush)
      process.once("SIGINT", finalFlush)
      // `beforeExit` fires on normal Node shutdown (no active event loop).
      process.once("beforeExit", finalFlush)
    }
    // Latest instance wins; previous one's pending writes were flushed on its
    // close(). Production is a singleton so this is a no-op there.
    HistoryStore.activeInstance = this
  }

  private static flushShutdownHandlersInstalled = false
  private static activeInstance: HistoryStore | null = null

  private async init(): Promise<void> {
    const sqlJsConfig = (() => {
      const wasmPath = findSqlWasmPath()
      return wasmPath ? { locateFile: () => wasmPath } : undefined
    })()

    const existed = fs.existsSync(this.dbPath)
    try {
      const SQL = await initSqlJs(sqlJsConfig)
      if (existed) {
        const buffer = fs.readFileSync(this.dbPath)
        this.db = new SQL.Database(buffer)
      } else {
        this.db = new SQL.Database()
      }
      this.runMigrations()
      this.purgeOldRecords()
      this.save()
    } catch (outerErr: any) {
      if (existed) {
        // #944: a file we could not open must never be replaced by a fresh
        // empty database — that would silently destroy the original bytes and
        // turn a read failure into "no history". Keep the file, refuse to write,
        // and surface the failure to every reader.
        this.db = null
        this.unreadable = true
        this.unreadableReason = outerErr?.message || String(outerErr)
        logger.error("history.unreadable", { path: this.dbPath, error: this.unreadableReason })
        return
      }
      // Fallback: init in-memory only (file load or first init failed)
      logger.warn("history.init_fallback", { error: outerErr?.message || String(outerErr) })
      try {
        const SQL = await initSqlJs(sqlJsConfig)
        this.db = new SQL.Database()
        this.runMigrations()
      } catch (innerErr: any) {
        // Total init failure: history is non-critical (observability only), but
        // surface the error so it isn't silently swallowed. All record/query
        // calls will no-op via the `if (!this.db)` guards.
        logger.error("history.init_failed", {
          error: innerErr?.message || String(innerErr),
          hint: "history record/query will silently no-op until process restart",
        })
      }
    }
  }

  async waitReady(): Promise<void> {
    return this.ready
  }

  /** #944: visible read failure instead of a silent empty result. */
  private assertReadable(): void {
    if (this.unreadable) throw new HistoryUnreadableError(this.dbPath, this.unreadableReason)
  }

  /** True when the original file could not be opened and is being preserved. */
  get isUnreadable(): boolean {
    return this.unreadable
  }

  private save(): void {
    // #944: an unreadable original must keep its bytes.
    if (!this.db || this.unreadable) return
    try {
      const data = this.db.export()
      const buffer = Buffer.from(data)
      const dir = path.dirname(this.dbPath)
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true })
      // Audit item C-PERS-1: history.db contains redacted-but-still-sensitive
      // operation metadata (and pre-redaction raw values if a future redactor
      // regresses). Lock it to owner-only, matching config.ts / daemon.ts /
      // menu-bar-agent.ts. The mkdir above may pre-create with looser perms;
      // fchmod-mode 0o600 + explicit chmod covers pre-existing files.
      // P0-1: atomic write (tmp + rename) so a crash mid-flush can't truncate history.db.
      const tmp = `${this.dbPath}.tmp-${process.pid}`
      fs.writeFileSync(tmp, buffer, { mode: 0o600 })
      fs.renameSync(tmp, this.dbPath)
      try { fs.chmodSync(this.dbPath, 0o600) } catch { /* best-effort */ }
    } catch (saveErr: any) {
      // C-P0-2: save() is now called by the debounce timer (1s) or threshold
      // trigger, so a failure (disk full, EACCES) batches up to 10 records'
      // worth of lost durability. Surface it so the audit-trail gap is
      // observable, not silent. Return semantics unchanged (record() still
      // reports success); this is diagnostics only.
      try { console.error("[cmspark-agent] history.save_failed:", saveErr?.message || String(saveErr)) } catch { /* ignore */ }
    }
  }

  /**
   * C-P0-3 (2026-07-24 diagnosis): schema migrations via PRAGMA user_version.
   * Replaces the additive-only `CREATE TABLE IF NOT EXISTS` pattern that
   * silently broke old DBs when columns were added or redaction formats changed.
   *
   * Each migration is a [version, sql][] step. Apply steps in order, bumping
   * user_version after each. To add a column in the future, append:
   *   { version: 2, sql: "ALTER TABLE operations ADD COLUMN foo TEXT" }
   * The runner is idempotent — old DBs at user_version=0 step through every
   * migration; DBs caught up skip directly.
   */
  private static readonly MIGRATIONS: ReadonlyArray<{ version: number; sql: string[] }> = [
    {
      version: 1,
      sql: [
        `CREATE TABLE IF NOT EXISTS operations (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          thread_id TEXT NOT NULL,
          tool_name TEXT NOT NULL,
          params TEXT,
          result_summary TEXT,
          error TEXT,
          success INTEGER NOT NULL DEFAULT 1,
          duration_ms INTEGER DEFAULT 0,
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        )`,
        `CREATE INDEX IF NOT EXISTS idx_ops_thread ON operations(thread_id)`,
        `CREATE INDEX IF NOT EXISTS idx_ops_created ON operations(created_at)`,
        `CREATE INDEX IF NOT EXISTS idx_ops_tool ON operations(tool_name)`,
      ],
    },
    {
      // #944: correlation keys so consecutive failures of one thread / worker /
      // run / execution / tool can be joined without manual timestamp matching.
      // Additive only: existing rows keep NULL and export as legacy_unattributed.
      version: 2,
      sql: [
        `ALTER TABLE operations ADD COLUMN tool_call_id TEXT`,
        `ALTER TABLE operations ADD COLUMN execution_id TEXT`,
        `ALTER TABLE operations ADD COLUMN run_id TEXT`,
        `ALTER TABLE operations ADD COLUMN worker_id TEXT`,
        `ALTER TABLE operations ADD COLUMN error_code TEXT`,
        `ALTER TABLE operations ADD COLUMN tab_id TEXT`,
        `CREATE INDEX IF NOT EXISTS idx_ops_execution ON operations(thread_id, execution_id, tool_name)`,
      ],
    },
  ]

  private hasColumn(table: string, column: string): boolean {
    if (!this.db) return false
    const info = this.db.exec(`PRAGMA table_info(${table})`)
    if (info.length === 0) return false
    const nameIndex = info[0].columns.indexOf("name")
    return info[0].values.some(row => row[nameIndex] === column)
  }

  private runMigrations(): void {
    if (!this.db) return
    const currentVersionRow = this.db.exec("PRAGMA user_version")
    const currentVersion = currentVersionRow.length > 0
      ? (currentVersionRow[0].values[0][0] as number)
      : 0

    for (const migration of HistoryStore.MIGRATIONS) {
      if (migration.version <= currentVersion) continue
      // sql.js doesn't have multi-statement run; iterate.
      for (const stmt of migration.sql) {
        // A partially migrated file (interrupted run, hand-edited DB) must not
        // abort init: an ADD COLUMN for a column that already exists is a no-op.
        const addColumn = /^ALTER TABLE (\w+) ADD COLUMN (\w+)/i.exec(stmt)
        if (addColumn && this.hasColumn(addColumn[1], addColumn[2])) continue
        this.db.run(stmt)
      }
      // PRAGMA user_version = N does not support parameter binding in sql.js,
      // but N is a hardcoded integer from our readonly migration list — safe.
      this.db.run(`PRAGMA user_version = ${migration.version}`)
      logger.info("history.migration_applied", {
        version: migration.version,
        statements: migration.sql.length,
      })
    }
  }

  /**
   * C-P0-4 (2026-07-24 diagnosis): all public methods await `ready`.
   * Without this, calls between construction and `await initSqlJs` resolution
   * saw `db === null` and silently no-op'd — historical operations went missing
   * if the LLM fired a tool call in the first ~100ms after process start.
   *
   * C-P0-2: also debounces `save()`. The INSERT itself is sync + in-memory;
   * only the save() export+rename is expensive. Schedule it on a 1s timer
   * (or flush immediately every FLUSH_THRESHOLD records).
   */
  async record(op: OperationRecord): Promise<number> {
    await this.ready
    if (this.unreadable) {
      logger.warn("history.record_skipped_unreadable", { path: this.dbPath })
      return 0
    }
    if (!this.db) return 0
    // Audit item 3: redact sensitive tool params/results BEFORE persistence.
    // Without this, get_cookies writes every cookie value (including httpOnly
    // session tokens) verbatim into ~/.cmspark-agent/history.db, retained for
    // 30 days. Anyone with read access to that file gets full session-hijack
    // material for every trusted site. evaluate/osascript_eval similarly leak
    // the exact code body that was confirmed.
    const { params: safeParams, result_summary: safeSummary } = redactForStorage(op.tool_name, op.params, op.result_summary)
    this.db.run(
      `INSERT INTO operations (thread_id, tool_name, params, result_summary, error, success, duration_ms, created_at,
                               tool_call_id, execution_id, run_id, worker_id, error_code, tab_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        op.thread_id, op.tool_name, safeParams,
        safeSummary, op.tool_name === "terminal_tail_read"
          ? (op.error ? "terminal tail read failed" : null) : op.error || null,
        op.success ? 1 : 0, op.duration_ms || 0,
        op.created_at || new Date().toISOString(),
        // #944: correlation keys. NULL (not "") means "not attributable".
        op.tool_call_id || null, op.execution_id || null, op.run_id || null,
        op.worker_id || null, op.error_code || null, op.tab_id || null,
      ],
    )
    const row = this.db.exec("SELECT last_insert_rowid() as id")
    const id = row.length > 0 ? (row[0].values[0][0] as number) : 0

    // C-P0-2: debounced flush. The INSERT is in sql.js memory; the file write
    // is what's expensive. Schedule save() on a timer; if we've already got
    // FLUSH_THRESHOLD pending, flush now.
    this.pendingSinceFlush++
    if (this.pendingSinceFlush >= HistoryStore.FLUSH_THRESHOLD) {
      this.flushNow()
    } else if (!this.flushTimer) {
      this.flushTimer = setTimeout(() => this.flushNow(), HistoryStore.FLUSH_INTERVAL_MS)
      this.flushTimer.unref?.()
    }

    return id
  }

  /**
   * Flush pending writes to disk immediately. Called by:
   *   - the debounce timer / threshold trigger
   *   - SIGTERM/SIGINT/beforeExit handlers (registered in constructor)
   *   - tests that need determinism
   */
  flushNow(): void {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer)
      this.flushTimer = null
    }
    if (this.pendingSinceFlush > 0) {
      this.save()
      this.pendingSinceFlush = 0
    }
  }

  async query(params: QueryParams): Promise<OperationRecord[]> {
    await this.ready
    this.assertReadable()
    if (!this.db) return []
    const conditions: string[] = []
    const values: any[] = []
    if (params.thread_id) { conditions.push("thread_id = ?"); values.push(params.thread_id) }
    if (params.tool_name) { conditions.push("tool_name = ?"); values.push(params.tool_name) }
    if (params.keyword) {
      conditions.push("(tool_name LIKE ? OR result_summary LIKE ? OR params LIKE ?)")
      const kw = `%${params.keyword}%`; values.push(kw, kw, kw)
    }
    if (params.from) { conditions.push("created_at >= ?"); values.push(params.from) }
    if (params.to) { conditions.push("created_at <= ?"); values.push(params.to) }

    const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : ""
    const limit = params.limit || 100
    const offset = params.offset || 0

    const stmt = this.db.prepare(`SELECT * FROM operations ${where} ORDER BY created_at DESC LIMIT ? OFFSET ?`)
    stmt.bind([...values, limit, offset])
    const results: OperationRecord[] = []
    while (stmt.step()) { results.push(withDiagnosticFields(stmt.getAsObject())) }
    stmt.free()
    return results
  }

  /**
   * #944: 面向用户的时间范围导出。**不复用原始整行**：只投影诊断需要的列，
   * params / result_summary / 错误原文一律不导出，未知错误码只留指纹。
   * 本地留存边界不变——库内仍按 retentionDays 保留入库时已脱敏的原始列。
   */
  async exportOperations(params: { thread_id?: string; from?: string; to?: string }): Promise<ExportedOperation[]> {
    await this.ready
    this.assertReadable()
    if (!this.db) return []
    const conditions: string[] = []
    const values: any[] = []
    if (params.thread_id) { conditions.push("thread_id = ?"); values.push(params.thread_id) }
    if (params.from) { conditions.push("created_at >= ?"); values.push(params.from) }
    if (params.to) { conditions.push("created_at <= ?"); values.push(params.to) }

    const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : ""
    // 只 SELECT 诊断需要的列：params 与 result_summary 根本不进内存。
    const stmt = this.db.prepare(
      `SELECT id, thread_id, tool_name, error, success, duration_ms, created_at,
              tool_call_id, execution_id, run_id, worker_id, error_code, tab_id
       FROM operations ${where} ORDER BY created_at DESC`)
    if (values.length > 0) stmt.bind(values)
    const results: ExportedOperation[] = []
    while (stmt.step()) { results.push(toExportedOperation(stmt.getAsObject())) }
    stmt.free()
    return results
  }

  /** #944: 时间范围导出的完整回执（JSON 或 Markdown + 证据边界）。 */
  async exportOperationsEnvelope(params: { thread_id?: string; from?: string; to?: string; format?: string }): Promise<{
    schema_version: 1
    format: "json" | "markdown"
    data: ExportedOperation[]
    markdown?: string
    evidence: {
      source: "history.db operations"
      params_included: false
      result_summary_included: false
      error_text_included: false
      error_fingerprint_only: true
      retention_days: number
    }
  }> {
    const data = await this.exportOperations(params)
    const format = params.format === "markdown" ? "markdown" : "json"
    return {
      schema_version: 1,
      format,
      data,
      ...(format === "markdown" ? { markdown: renderOperationsMarkdown(data) } : {}),
      evidence: {
        source: "history.db operations",
        params_included: false,
        result_summary_included: false,
        error_text_included: false,
        error_fingerprint_only: true,
        retention_days: this.retentionDays(),
      },
    }
  }

  /**
   * #944: consecutive-failure events for one thread / worker / run / execution /
   * tool, with a redacted per-attempt chain.
   *
   * Invariants:
   * - A row without correlation keys is exported as `legacy_unattributed` and
   *   never receives a terminal (fail-closed on old data).
   * - Grouping is keyed by execution id, so a late row from a superseded run
   *   stays in its own event and cannot inherit the newer run's terminal.
   * - Params and result summaries are never exported; error text is redacted at
   *   export time so rows written before this existed are covered too.
   */
  async exportFailureEvents(query: FailureEventQuery, resolveTerminal?: TerminalLookup): Promise<FailureEvent[]> {
    await this.ready
    this.assertReadable()
    if (!this.db) return []
    const conditions: string[] = []
    const values: (string | number)[] = []
    if (query.thread_id) { conditions.push("thread_id = ?"); values.push(query.thread_id) }
    if (query.from) { conditions.push("created_at >= ?"); values.push(query.from) }
    if (query.to) { conditions.push("created_at <= ?"); values.push(query.to) }
    // #944: 工具名筛选必须在聚合与 limit 之前生效，否则被 limit 截掉的匹配事件会消失。
    // 只留该工具的行不影响聚合：成功行只用来关闭同一 thread/execution/tool 的连续失败。
    const tool = typeof query.tool_name === "string" ? query.tool_name.trim().toLowerCase() : ""
    if (tool) {
      conditions.push("LOWER(tool_name) LIKE ? ESCAPE '\\'")
      values.push(`%${tool.replace(/[\\%_]/g, m => `\\${m}`)}%`)
    }
    const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : ""
    // Successes of the same key close an open event; fetch both outcomes.
    const stmt = this.db.prepare(
      `SELECT id, thread_id, tool_name, error, success, duration_ms, created_at,
              tool_call_id, execution_id, run_id, worker_id, error_code, tab_id
       FROM operations ${where} ORDER BY created_at ASC, id ASC`,
    )
    if (values.length > 0) stmt.bind(values)
    const rows: Array<Record<string, unknown>> = []
    while (stmt.step()) rows.push(stmt.getAsObject())
    stmt.free()

    const open = new Map<string, FailureEvent>()
    const events: FailureEvent[] = []
    for (const row of rows) {
      const threadId = String(row.thread_id ?? "")
      const toolName = String(row.tool_name ?? "")
      const executionId = typeof row.execution_id === "string" && row.execution_id ? row.execution_id : null
      const baseKey = `${threadId}\u0000${executionId ?? "∅"}\u0000${toolName}`
      if (Number(row.success) === 1) {
        // A success of the same tool in the same execution ends every streak of
        // that tool — including a denial / cancellation event, which must not
        // survive a later success as if it were still pending.
        for (const [existingKey, previous] of [...open]) {
          if (existingKey.startsWith(baseKey + "\u0000")) { events.push(previous); open.delete(existingKey) }
        }
        continue
      }
      const attempt = toFailureAttempt(row)
      // #944: a denial or a cancellation is a different result, not another
      // failed attempt — it never joins or extends a failure streak.
      // 阶段也是分组键：确认通道的连续失败不能和工具执行后的连续失败聚成一串。
      const key = `${baseKey}\u0000${attempt.outcome}\u0000${attempt.stage}`
      const existing = open.get(key)
      if (existing) {
        existing.attempts.push(attempt)
        existing.attempt_count = existing.attempts.length
        existing.last_at = attempt.started_at
        existing.last_error_code = attempt.error_code
        continue
      }
      const event: FailureEvent = {
        event_id: eventIdFor(threadId, executionId, toolName, attempt.operation_id, attempt.outcome, attempt.stage),
        schema_version: 1,
        thread_id: threadId,
        worker_id: typeof row.worker_id === "string" && row.worker_id ? row.worker_id : null,
        run_id: typeof row.run_id === "string" && row.run_id ? row.run_id : null,
        execution_id: executionId,
        tool_name: toolName,
        outcome: attempt.outcome,
        stage: attempt.stage,
        attempt_count: 1,
        first_at: attempt.started_at,
        last_at: attempt.started_at,
        last_error_code: attempt.error_code,
        failure_class: attempt.failure_class,
        attempts: [attempt],
        attribution: executionId || attempt.tool_call_id ? "correlated" : "legacy_unattributed",
        final_terminal: null,
        terminal_source: "unknown",
        auto_retry: false,
        evidence: {
          source: "history.db operations",
          params_included: false,
          result_summary_included: false,
          error_text_included: false,
          error_fingerprint_only: true,
          retention_days: this.retentionDays(),
        },
      }
      open.set(key, event)
    }
    for (const event of open.values()) events.push(event)
    for (const event of events) event.failure_class = eventFailureClass(event.attempts)

    const minAttempts = Math.max(1, Math.trunc(query.min_attempts ?? 1))
    const filtered = events
      .filter(e => e.attempt_count >= minAttempts)
      .filter(e => !query.event_id || e.event_id === query.event_id)
      .sort((a, b) => (a.first_at < b.first_at ? 1 : a.first_at > b.first_at ? -1 : 0))
    const limited = query.limit && query.limit > 0 ? filtered.slice(0, query.limit) : filtered

    for (const event of limited) {
      // Legacy rows have no execution: attributing any terminal to them would
      // be a guess, so they stay unknown.
      if (event.attribution === "legacy_unattributed" || !event.execution_id) continue
      const resolved = resolveTerminal?.(event.thread_id, event.execution_id) ?? null
      if (!resolved) continue
      event.terminal_source = resolved.current ? "current_execution" : "execution_superseded"
      event.final_terminal = resolved.current ? resolved.terminal : null
    }
    return limited
  }

  private retentionDays(): number {
    try {
      const { getConfig } = require("../config")
      return getConfig().history_retention_days || 30
    } catch {
      return 30
    }
  }

  private purgeOldRecords(): void {
    if (!this.db) return
    try {
      const { getConfig } = require("../config")
      const config = getConfig()
      const days = config.history_retention_days || 30
      const cutoff = new Date()
      cutoff.setDate(cutoff.getDate() - days)
      this.db.run("DELETE FROM operations WHERE created_at < ?", [cutoff.toISOString()])
    } catch { /* skip if config unavailable */ }
  }

  close(): void {
    // C-P0-2: flush any pending debounced writes before closing so the
    // close()-then-reopen test pattern still works.
    if (this.unreadable) { this.db = null; return }
    this.flushNow()
    if (this.db) { this.db.close(); this.db = null }
  }
}
