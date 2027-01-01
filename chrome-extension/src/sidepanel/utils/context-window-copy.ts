/** Pure Settings copy + Save-guard helpers for llm.context_window (B0 / #268). */

import type { ConnectionState, SummaryReuse, Message } from "../types"

const TINY = 16000
const FLOOR = 128000
const HUGE = 1_000_000

export function contextWindowHelpText(disk: number): string {
  const n = Number.isFinite(disk) ? disk : NaN
  if (!Number.isFinite(n) || n <= 0 || n < TINY) {
    const shown = Number.isFinite(n) ? String(n) : String(disk)
    return `当前 ${shown} 过小，本轮按 ${FLOOR} 生效，未改配置文件`
  }
  if (n >= HUGE) {
    return `当前 ${n} 极大，自动压缩几乎不触发`
  }
  return "新默认 512000 是 Agent 工作预算；请按模型真实上限填写。填太大则压缩来不及挡供应商 400。"
}

/**
 * Banner branch for the compaction notice (F-UX4/F-S6). `shrunk` is tri-state:
 * companion ≥0.5.8 reports true/false; older companions omit the field entirely,
 * so under version skew the extension cannot tell shrink-only from prompt-mode
 * and must render honest copy instead of guessing.
 */
export type CompactBannerKind = "shrink" | "unknown" | "prompt" | "dropped" | "none"

export function compactBannerKind(
  compacted: { droppedCount: number; shrunk?: boolean } | null | undefined,
): CompactBannerKind {
  if (!compacted) return "none"
  if (compacted.droppedCount === 0) {
    if (compacted.shrunk === true) return "shrink"
    if (compacted.shrunk === false) return "prompt"
    return "unknown"
  }
  return "dropped"
}

export function settingsSaveDisabled(hydratedFromCompanion: boolean): boolean {
  return !hydratedFromCompanion
}

export function settingsSaveDisabledTitle(hydratedFromCompanion: boolean): string | undefined {
  return hydratedFromCompanion ? undefined : "等待 Companion 配置同步后再保存"
}

/**
 * What the settings footer says about the Companion's configuration revision (#865). A Companion
 * that is connected but sends no revision is an old one. While the Companion is not connected
 * there is nothing to upgrade, so the footer says that the draft is kept instead.
 */
export function settingsRevisionNotice(state: {
  configEpochInvalid: boolean
  configRevision: string | null
  connectionState: ConnectionState
}): { tone: "alert" | "status"; text: string } | null {
  if (state.configEpochInvalid) return { tone: "alert", text: "配置版本无法确认，请重新连接 Companion；草稿已保留。" }
  if (state.configRevision) return null
  if (state.connectionState === "connected") return { tone: "status", text: "当前 Companion 未提供配置版本，请升级后保存草稿。" }
  return { tone: "status", text: "尚未连接到 Companion，草稿已保留，连接后才能保存。" }
}

export function parseSummaryReuse(value: unknown): SummaryReuse | undefined {
  return value === "exact" || value === "incremental" || value === "retained" || value === "fresh" ? value : undefined
}

export function summaryReuseLabel(value: unknown): string {
  switch (parseSummaryReuse(value)) {
    case "exact": return "沿用上次摘要"
    case "incremental": return "仅整理新增内容"
    case "retained": return "保留本轮摘要"
    case "fresh": return "已生成新摘要"
    default: return ""
  }
}

function count(n: unknown): n is number { return typeof n === "number" && Number.isSafeInteger(n) && n >= 0 }

export function parsePromptCache(value: unknown): Message["prompt_cache"] {
  if (!value || typeof value !== "object") return
  const { requests, reported, input_tokens, cached_input_tokens } = value as NonNullable<Message["prompt_cache"]>
  if (!count(requests) || !requests || !count(reported) || reported > requests) return
  if (!reported) return { requests, reported }
  if (!count(input_tokens) || !input_tokens || !count(cached_input_tokens) || cached_input_tokens > input_tokens) return
  return { requests, reported, input_tokens, cached_input_tokens }
}

/** Apply the same validation to live and hydrated receipts. No estimates. */
export function cacheCopy(value: unknown) {
  const receipt = parsePromptCache(value)
  if (!receipt) return
  const { requests, reported, input_tokens: input, cached_input_tokens: read } = receipt
  if (!reported || !input || read === undefined) {
    return { short: "模型缓存未报告", detail: `本轮主对话共 ${requests} 次请求，服务未提供完整的缓存读数。` }
  }
  const share = read * 100 / input
  const percent = read && share < 0.1 ? "<0.1%" : read < input && share > 99.9 ? ">99.9%" : `${Number(share.toFixed(1))}%`
  return {
    short: `模型缓存 ${percent}${reported < requests ? "（部分请求）" : ""}`,
    detail: `本轮主对话 ${reported}/${requests} 次请求有读数，${input.toLocaleString("zh-CN")} 个输入 token 中有 ${read.toLocaleString("zh-CN")} 个来自缓存。`,
  }
}

export function compactTokenCopy(before: unknown, after: unknown): string {
  return count(before) && count(after) && before > 0 && after > 0
    ? `约 ${before.toLocaleString("zh-CN")} → ${after.toLocaleString("zh-CN")} token` : ""
}
