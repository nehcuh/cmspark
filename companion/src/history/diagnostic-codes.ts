/**
 * #944 — 已知诊断码闭集。
 *
 * 导出只能带这里的码：工具结果的 error_code 来源不是协议枚举（旧库、扩展、
 * 动态常量都可能给出任意字符串），所以任何不在本表里的值一律不作为明文导出，
 * 只留指纹并归为 unknown。新增字面量错误码时必须同步本表，
 * `diagnostic-codes-drift` 用例会扫描源码并失败。
 */
export const KNOWN_DIAGNOSTIC_CODES: Record<string, true> = {
  "ACK_NOT_OPERATOR": true,
  "ACK_REQUIRED": true,
  "ACP_CONCURRENCY_LIMIT": true,
  "ACP_OWNER_MISMATCH": true,
  "ACP_PROPOSAL_PARAMS_REQUIRED": true,
  "ACP_SESSION_BUSY": true,
  "ACP_SESSION_NOT_FOUND": true,
  "ALREADY_HAS_STEPS": true,
  "BAD_BODY": true,
  "BLOB_URL_UNSUPPORTED": true,
  "BOARD_CAP_FACTS": true,
  "BOARD_CAP_HINTS": true,
  "BOARD_CAP_INTENTS": true,
  "BOARD_COMPLETE_FORBIDDEN": true,
  "BOARD_COMPLETE_L2_REQUIRED": true,
  "BOARD_COMPLETE_SELF_APPROVE": true,
  "BOARD_EMPTY_COMPLETE_REASON": true,
  "BOARD_FACT_INVALID": true,
  "BOARD_GOAL_REQUIRED": true,
  "BOARD_HINT_FORBIDDEN": true,
  "BOARD_HINT_INVALID": true,
  "BOARD_HOST_INVALID": true,
  "BOARD_INTENT_INVALID": true,
  "BOARD_MISSING": true,
  "BOARD_MODE_OFF": true,
  "BOARD_MUTATION_OWNER_STALE": true,
  "BOARD_NOT_OPEN": true,
  "BOARD_SCHEMA_INVALID": true,
  "BOARD_STATUS_INVALID": true,
  "BOARD_SUPPORTING_FACTS_REQUIRED": true,
  "BOARD_SUPPORTING_FACT_MISSING": true,
  "BOARD_TOO_LARGE": true,
  "BOARD_TRUST_INSUFFICIENT": true,
  "BOARD_TRUST_REJECTED": true,
  "BRIDGE_UNAVAILABLE": true,
  "BROWSER_UNAVAILABLE": true,
  "CALLER_CANCELLED": true,
  "CALLER_DISCONNECTED": true,
  "CAPACITY": true,
  "CDP_ATTACH_FAILED": true,
  "CLAIM_FAILED": true,
  "CLAIM_THREW": true,
  "CLEARED": true,
  "COMPUTER_TASK_BUSY": true,
  "CONTEXT_REQUEST_FAILED": true,
  "COOKIE_TRUST_DENIED": true,
  "COOPERATION_INTERRUPTED": true,
  "COOPERATION_REJECTED": true,
  "COOPERATION_STALE_APPROVAL": true,
  "COOPERATION_STALE_ATTEMPT": true,
  "COOPERATION_UNVERIFIED_HISTORY": true,
  "CU_FOCUS_LEASE_QUEUED": true,
  "DESKTOP_ARCHIVE_METHOD_DENIED": true,
  "DESKTOP_BROWSER_UNAVAILABLE": true,
  "DESKTOP_CHAT_BUSY": true,
  "DESKTOP_CHAT_FAILED": true,
  "DESKTOP_CHAT_UNAVAILABLE": true,
  "DESKTOP_CONFIRMATION_UNAVAILABLE": true,
  "DESKTOP_CREATE_UNKNOWN": true,
  "DESKTOP_DIALOG_FRAME_TOO_LARGE": true,
  "DESKTOP_DIALOG_INPUT_INVALID": true,
  "DESKTOP_DISCONNECTED": true,
  "DESKTOP_HISTORY_UNAVAILABLE": true,
  "DESKTOP_LAUNCH_DENIED": true,
  "DESKTOP_MCP_SAVE_FAILED": true,
  "DESKTOP_METHOD_DENIED": true,
  "DESKTOP_NATIVE_UNAVAILABLE": true,
  "DESKTOP_READ_FAILED": true,
  "DESKTOP_REQUEST_INVALID": true,
  "DESKTOP_REQUEST_REUSED": true,
  "DESKTOP_RESOURCE_UNAVAILABLE": true,
  "DESKTOP_RUN_STALE": true,
  "DESKTOP_THREAD_NOT_FOUND": true,
  "DESKTOP_VIEW_INVALID": true,
  "DISCLOSURE_HITL_REQUIRED": true,
  "DISCLOSURE_NOT_GRANTED": true,
  "DISPATCH_THREW": true,
  "DOM_SCRIPT_LOOP_CAPPED": true,
  "DOM_SCRIPT_VOLUME_CAPPED": true,
  "DOWNLOADS_API_UNAVAILABLE": true,
  "DOWNLOAD_BUSY": true,
  "DRAFT_UPDATE_UNKNOWN_FIELD": true,
  "ELEMENT_NOT_FOUND": true,
  "EMERGENCY_STOP_UNAVAILABLE": true,
  "EMPTY_EXPECT": true,
  "EMPTY_ITEMS": true,
  "EMPTY_WORKER_CODE": true,
  "ENTERPRISE_ROUTE_NOT_FOUND": true,
  "ENTERPRISE_SESSION_REQUIRED": true,
  "EVALUATE_AUTH_REQUIRED": true,
  "EVALUATE_NULL_RESULT": true,
  "EXTENSION_UNAVAILABLE": true,
  "EXTERNAL_EFFECT_ERROR": true,
  "FLEET_RESUME_CAP": true,
  "GRANT_CALLER_MISMATCH": true,
  "GRANT_DENIED": true,
  "GRANT_EXPIRED": true,
  "GRANT_REQUIRED": true,
  "GRANT_REVOKED": true,
  "HANDBACK_MISSING_STRUCTURE": true,
  "HINT_REQUIRED": true,
  "HOST_CHROME_TAB_LEASE": true,
  "IMAGE_MIME_REJECTED": true,
  "IMAGE_TOO_LARGE": true,
  "INCOMPLETE_TOOL_BATCH": true,
  "INTENT_BUSY": true,
  "INTENT_CAP": true,
  "INTENT_CLOSED": true,
  "INTENT_DEPENDENCY_BLOCKED": true,
  "INTENT_NOT_FOUND": true,
  "INTENT_NOT_HOLDER": true,
  "INTERNAL": true,
  "INTERNAL_NAME_MISSING": true,
  "INTERRUPTED": true,
  "INVALID_ARGS": true,
  "INVALID_ARGUMENTS": true,
  "INVALID_DATA_URL": true,
  "INVALID_KEY": true,
  "INVALID_PARAMS": true,
  "INVALID_PAYLOAD": true,
  "INVALID_SELECTOR": true,
  "IO_ERROR": true,
  "L2_ADMISSION_TIMEOUT": true,
  "L2_CONDUCTOR_ELSEWHERE": true,
  "LEASE_HOLDER_SURFACE_MISMATCH": true,
  "LEASE_NO_THREAD": true,
  "LEASE_RELEASE_FAILED": true,
  "LEASE_REV_MISMATCH": true,
  "LOCAL_UNAVAILABLE": true,
  "MAX_WORKERS": true,
  "MCP_CONFIRM_PENDING": true,
  // #230 切片 A：撤销入口自己的机器枚举（handlers/mcp.ts），不含用户内容。
  "MCP_SERVER_NOT_FOUND": true,
  "MCP_SERVER_REQUIRED": true,
  "MCP_TOOL_INVALID": true,
  "NO_MCP_SESSION": true,
  "SESSION_NOT_SELECTABLE": true,
  "MCP_EDIT_MATCH_NOT_FOUND": true,
  "MULTI_AGENT_LLM_CAP": true,
  "NETSEC_BUSY": true,
  "NOT_FOUND": true,
  "NO_CHANNEL": true,
  "NO_ELIGIBLE_EXPERTS": true,
  "OPERATE_SIDEPANEL_UNAVAILABLE": true,
  "ORCHESTRATOR_GATE_ERROR": true,
  "OUTBOUND_CONFIRM_REQUIRED": true,
  "OVERLAY_SHELL_UNAVAILABLE": true,
  "OVERLAY_STANDBY": true,
  "OVERLAY_THREAD_MISMATCH": true,
  "PATH_ESCAPE": true,
  "PLAN_READONLY_BLOCKED": true,
  "POST_CONFIRM_CANCELLED": true,
  "PROFILE_FORBIDDEN": true,
  "PROJECT_DIR_FAILED": true,
  "PROJECT_INVALID": true,
  "PROPOSE_REQUIRED": true,
  "READ_QUERY_INPUT_INVALID": true,
  "RESERVED_KEY": true,
  "SCOPE_DENIED": true,
  "SECURITY_TOKEN_INVALID": true,
  "SELECTOR_OR_TEXT_REQUIRED": true,
  "SETTINGS_REQUIRED": true,
  "SHELL_BUSY": true,
  "SHELL_INPUT_INVALID": true,
  "SITE_OP_BANNED": true,
  "SITE_OP_ESCALATE": true,
  "SITE_TARGET_UNAVAILABLE": true,
  "SNAPSHOT_SCOPE_REQUIRED": true,
  "SPAWN_BRIEF_FAILED": true,
  "SPAWN_KICK_FAILED": true,
  "SUMMONER_ACL": true,
  "SUMMONER_L0": true,
  "TAB_ATTACH_FROZEN": true,
  "TAB_FORCE_RELEASING": true,
  "TAB_ID_REQUIRED": true,
  "TAB_LEASE_CAP": true,
  "TAB_LOCKED": true,
  "TAB_BUSY_CONFIRMING": true,
  "TARGET_CHANGED": true,
  "TASK_ABORTED": true,
  "TASK_TAB_RETAINED": true,
  "TERMINAL_TAIL_UNAVAILABLE": true,
  "THREAD_REQUIRED": true,
  "TOOL_NOT_OFFERED": true,
  "TOOL_REQUIRED": true,
  "TOOL_SELECTION_INVALID": true,
  "TOO_MANY_KEYS": true,
  "UI_COMMAND_UNAVAILABLE": true,
  "UI_COMMAND_UNKNOWN": true,
  "UNATTENDED_CONFIRM_DENIED": true,
  "UNAUTHORIZED": true,
  "UNSUPPORTED_TOOL": true,
  "VALUE_TOO_LONG": true,
  "WORKER_DENIED": true,
  "WORKER_EFFECT_REVIEW_REQUIRED": true,
  "WORKER_HISTORY_": true,
  "WORKER_HISTORY_UNAVAILABLE": true,
  "WORKER_INPUT_INVALID": true,
  "WORKER_NOT_OWNED": true,
  "WORKER_PATH_DENIED": true,
  "WORKER_RELEASED": true,
  "WORKER_RELEASE_REJECTED": true,
  "WORKER_STILL_RUNNING": true,
  "WORKSPACE_FILE_UNSUPPORTED": true,
  "WORKSPACE_METHOD_DENIED": true,
  "WORKSPACE_UNAVAILABLE": true,
  "WRONG_ORIGIN": true,
  "enqueued": true,
  "loop_off": true,
  "pack_applied": true,
  "pack_no_thread": true,
  "submit_failed": true,
  "task_armed": true,
  "thread_busy": true,
  "thread_paused": true,
  "thread_trashed": true,
  "tool_not_allowed": true,
  "upload_failed": true,
}

/**
 * 用户可理解的失败分类（闭集）。与 outcome 一起保留，不导出任何原文。
 * `mixed` 只出现在事件级：同一事件的各次尝试分类不同（例如先确认超时、再确认前断线），
 * 这时不能把整串硬标成其中一种。
 */
export type FailureClass =
  | "denied" | "cancelled" | "permission" | "not_found" | "busy"
  | "timeout" | "network" | "rate_limited" | "invalid_input" | "unavailable"
  | "internal" | "mixed" | "unknown"

/**
 * 分类只在本表内的码上做关键词判断：闭集保证不会把任意字符串当成分类依据。
 * outcome 为 denied / cancelled 时由调用方直接采用对应分类。
 */
export function classifyKnownCode(code: string | null): FailureClass {
  if (!code) return "unknown"
  const upper = code.toUpperCase()
  if (/(DENIED|REFUSED|REJECTED|NOT_GRANTED|FORBIDDEN)/.test(upper)) return "denied"
  if (/(ABORTED|CANCELLED|CANCELED|STOPPED|SUPERSEDED|INTERRUPTED)/.test(upper)) return "cancelled"
  if (/(UNAUTHORIZED|PERMISSION|GRANT|TRUST|SECURITY_TOKEN|ACK_REQUIRED|CONFIRM)/.test(upper)) return "permission"
  if (/(NOT_FOUND|MISSING|UNKNOWN_FIELD)/.test(upper)) return "not_found"
  if (/(BUSY|CAP|LIMIT|CONCURRENCY|LOCKED|LEASE)/.test(upper)) return "busy"
  if (/(TIMEOUT|TIMED_OUT)/.test(upper)) return "timeout"
  if (/(NETWORK|DISCONNECT|CHANNEL|IO_ERROR|UNREACHABLE)/.test(upper)) return "network"
  if (/(RATE|THROTTLE)/.test(upper)) return "rate_limited"
  if (/(INVALID|REQUIRED|UNSUPPORTED|TOO_LARGE|TOO_MANY|ESCAPE|MISMATCH|REUSED)/.test(upper)) return "invalid_input"
  if (/(UNAVAILABLE|NOT_OFFERED|DISABLED|OFF)/.test(upper)) return "unavailable"
  if (/(INTERNAL|THREW|FAILED|ERROR)/.test(upper)) return "internal"
  return "unknown"
}

export function isKnownDiagnosticCode(code: string | null | undefined): boolean {
  return !!code && KNOWN_DIAGNOSTIC_CODES[code] === true
}

/**
 * #944: 失败发生在确认通道（工具**没有执行**）还是其余阶段。
 *
 * `confirmation` 只在有明确证据时给出：确认超时、确认不可用、确认前断线，
 * 以及用户在确认界面拒绝（工具同样没有执行）。
 * `execution` 是其余全部——它包含工具真正执行后的失败，也可能包含库里
 * 无法证明工具是否已执行的其它执行前拒绝（如步骤清单门禁）。因此它读作
 * 「不是确认通道失败」，不要当成「工具一定已经执行过」。
 */
export type FailureStage = "confirmation" | "execution"

/** 确认通道失败的已知诊断码：工具没有执行。 */
const CONFIRMATION_STAGE_CODES: Record<string, true> = {
  L2_ADMISSION_TIMEOUT: true,
  DESKTOP_CONFIRMATION_UNAVAILABLE: true,
  CALLER_DISCONNECTED: true,
  BRIDGE_UNAVAILABLE: true,
  POST_CONFIRM_CANCELLED: true,
  TAB_BUSY_CONFIRMING: true,
}

/**
 * companion 自己发出的确认通道文案（mcp/dispatch.ts、capability/user-gate-copy.ts、
 * outbound-mcp/companion-http.ts）。只用于判定阶段，匹配到的文本本身不导出。
 */
/**
 * #944: 确认通道本身失败（工具从未执行）的真实生产者文案。
 * 依据 src/security.ts:775-796、src/tool/url-cookie-admission.ts:190/294/325/416、
 * src/tool/l2-admission.ts:1759、src/mcp/dispatch.ts:149/159/163/408/913、
 * src/mcp/confirm-target.ts:9、src/ws/extension-peer.ts:114。
 * 只判阶段，不导出命中文本。
 */
const CONFIRMATION_STAGE_TEXT_RE = /(confirmation channel disconnected before dispatch|disconnected before confirmation|(?:tool |mcp )?confirmation (?:timeout|timed out|expired|unavailable|cancelled|canceled|denied|rejected|aborted|superseded)|requires (?:interactive )?(?:user )?confirmation|user confirmation (?:timed out|is unavailable)|user denied execution|security confirmation|was (?:denied by user|timeout|timed out|disconnect|disconnected|unavailable)|需要(?:用户)?批准|确认台|确认超时|确认已超时|确认连接已断开|确认不可用|确认已取消|确认被拒绝)/i

/** 只有已知码或 companion 自己的确认文案才算证据；任意字符串不能伪造阶段。 */
export function classifyStage(code: string | null, errorText: string | null): FailureStage {
  if (code && isKnownDiagnosticCode(code) && CONFIRMATION_STAGE_CODES[code] === true) return "confirmation"
  if (errorText && CONFIRMATION_STAGE_TEXT_RE.test(errorText)) return "confirmation"
  return "execution"
}

/**
 * #944: 确认通道失败里可分辨的分类——超时、断线、不可用、取消。
 *
 * 只有在 error_code 不在已知闭集时使用：已知码按 classifyKnownCode 分类。
 * 这里的每条规则都是 CONFIRMATION_STAGE_TEXT_RE 的子集，所以「能分类」同时蕴含
 * 「阶段是 confirmation」，任意字符串既不能伪造阶段也不能伪造分类。
 * 只返回分类名，命中的文案本身不导出。
 */
export function classifyConfirmationText(errorText: string | null): FailureClass | null {
  if (!errorText) return null
  if (/(?:tool |mcp )?confirmation (?:timeout|timed out|expired)|user confirmation timed out|was (?:timeout|timed out)|确认超时|确认已超时/i.test(errorText)) return "timeout"
  if (/confirmation channel disconnected before dispatch|disconnected before confirmation|was (?:disconnect|disconnected)|确认连接已断开/i.test(errorText)) return "network"
  if (/(?:tool |mcp )?confirmation unavailable|user confirmation is unavailable|was unavailable|确认不可用/i.test(errorText)) return "unavailable"
  if (/(?:tool |mcp )?confirmation (?:cancelled|canceled|aborted|superseded)|确认已取消/i.test(errorText)) return "cancelled"
  return null
}
