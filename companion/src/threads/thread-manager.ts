import type { DocumentNotice } from "../file-formats"
import { isFullAutonomyCruise, type CruiseSecurityFlags } from "../security-arm"
// Thread manager — CRUD for conversation threads

import { isPrototypePollutionKey } from "../security/object-keys"
import * as fs from "fs"
import * as path from "path"
import { isDeepStrictEqual } from "node:util"
import { getConfig, getConfigDir } from "../config"
import { atomicWriteJSON } from "../io"
import type { MissionBoard } from "../board/schema"
import { acknowledgedWorkerEffects, workerEffectState, type WorkerEffects } from "../orchestrator/worker-effects"
import { checkpointRemovedSources } from "../orchestrator/worker-report"
import type { ThreadDigest } from "./digest"
import { isDigestStale, sanitizeDigest } from "./digest"
import { sanitizeUserTags } from "./user-tags"
import { summonerThreadMetadata } from "./metadata-patch"
import { redactSecrets, sanitizeTopicFolder } from "./distill"
import { inspectThreadMessages } from "./thread-inspect"
import {
  sanitizeRuntimeContextBudget,
  summarySource,
  type RuntimeContextBudgetMeta,
  type SummaryMemo,
} from "./runtime-context-budget"
import { sanitizeRunProgress, seedRunProgress, type RunProgress } from "./run-progress"
import { sanitizeLoopState, type LoopState } from "../loop/loop-state"
import { ProjectStore } from "./project-store"
import { isMcpToolAllowedByWhitelist, liveWorkerParent, workerParentCapabilityWhitelist, workerWhitelistAllows } from "./tool-whitelist"
export { isMcpToolAllowedByWhitelist, mcpServerIdsForWhitelistMatch, MCP_SERVER_ID_ALIASES } from "./tool-whitelist"
import { isExecutionPolicy, type ExecutionPolicy } from "../tool/plan-readonly"
import type { ImageAttachmentMeta } from "../llm/image-parts"
import { sniffedExt, type RasterMime } from "../llm/image-sniff"
import {
  attachmentsDir,
  copyAttachmentsToThread,
  deleteSidecarsForMessages,
  readImageAttachment as readImageAttachmentBytes,
  removeAttachmentsDir,
} from "./image-sidecar"

interface ThreadPackSnapshot {
  tool_whitelist: string[] | null
  active_skill_ids: string[]
  /** Wave A: knowledge docs activated for this thread (independent of skills). */
  active_knowledge_ids?: string[]
  skill_selection_mode?: "auto" | "all" | "manual"
  knowledge_selection_mode?: "auto" | "all" | "manual"
  /** #273 Wave A: knowledge smart-match toggle (undefined = true). */
  knowledge_smart_match?: boolean
  mcp_selection_mode?: "auto" | "all" | "manual"
  active_mcp_server_ids?: string[]
  system_prompt_append: string | null
}

interface Thread {
  /** Public projection only: canonical membership lives in ProjectStore, not this index. */
  project_id?: string | null
  project_metadata_unavailable?: boolean
  id: string
  alias: string
  worker_dispatch_key?: string
  fork_receipt?: { operation_id: string; source_id: string; source_created_at: string; at_message: string; alias: string }
  created_at: string
  updated_at: string
  /**
   * Human list-recency clock. Advanced only when a transcript row is inserted.
   * Distinct from `updated_at` (metadata / cache / trash / digest).
   */
  last_message_at?: string | null
  config_override: Record<string, any>
  tool_whitelist: string[] | null
  pinned_tabs: number[]
  active_skill_ids: string[]
  /** Knowledge doc names active for this thread (manual / pack apply). */
  active_knowledge_ids?: string[]
  skill_selection_mode?: "auto" | "all" | "manual"
  knowledge_selection_mode?: "auto" | "all" | "manual"
  /** #273 Wave A: 知识「智能匹配」开关。undefined = true（开）。 */
  knowledge_smart_match?: boolean
  /** #273 Wave B: 知识「按堆选文」开关（簇路由总开关）。undefined = false（关）。 */
  knowledge_route_by_group?: boolean
  // Audit item 7: per-thread MCP server selection. "auto" exposes every
  // connected server's tools to the LLM (legacy default). "all" exposes every
  // connected server explicitly. "manual" restricts to active_mcp_server_ids.
  mcp_selection_mode?: "auto" | "all" | "manual"
  active_mcp_server_ids?: string[]
  /** Mission Pack currently applied (null/undefined = none). */
  mission_pack_id?: string | null
  /** Pre-apply snapshot for uninstall/re-apply rollback. */
  mission_pack_snapshot?: ThreadPackSnapshot | null
  /**
   * Product B: global Trust snapshot taken when a user pack with trust applied.
   * Restored on unapply so scene exit reverts auto_approve/modules when possible.
   */
  mission_pack_trust_snapshot?: Record<string, unknown> | null
  /** DevSec workspace root (absolute path). */
  workspace_root?: string | null
  /** NetSec per-task authorization (user confirmed ownership of targets). */
  netsec_task_auth?: {
    authorized: boolean
    targets: string[]
    at?: string
  } | null
  /** Multi-agent (ADR-015): role of this thread in an orchestrator run. */
  agent_role?: "normal" | "orchestrator" | "worker"
  /**
   * #502 E Glance: newest tool name, stamped on the write path (append only).
   * fleet.status reads this instead of transcript files (Kimi BLOCK: no
   * per-tick readFileSync+JSON.parse of whole threads).
   */
  latest_tool?: string
  /**
   * #569: how the **last finished run** on this thread terminated
   * (`RunTerminal`: "aborted" | "security_halt" | "circuit_breaker" | "round_limit" | "timeout" | "error";
   * **`null` = the run ended normally**, i.e. the model just finished — that is a real value,
   * not "unknown"). Persisted at run end (`message-router`) because the in-memory `RunStats`
   * dies with the turn. Without this, a worker killed mid-run is **indistinguishable from an idle
   * one** — see ibg908, where 2 workers were silently killed by the same-tool breaker and neither
   * the parent thread nor the user could tell what happened.
   *
   * Tri-state reading (together with `last_run_ended_at`):
   *   ended_at === undefined          → this thread has never finished a run
   *   ended_at set + terminal === null → ended normally
   *   ended_at set + terminal !== null → ended by that terminal
   */
  last_run_terminal?: string | null
  /** #569: ISO-8601 timestamp of that run end (see `last_run_terminal`). */
  last_run_ended_at?: string | null
  /** #576: terminal worker versions already delivered to this parent's summary. */
  fleet_handback_epochs?: Record<string, string>
  fleet_followup?: import("../orchestrator/fleet-continuity").FleetFollowup | null
  worker_release?: import("../orchestrator/fleet-continuity").WorkerRelease | null
  /** Panel acknowledgement for the exact interrupted external tool calls. */
  worker_external_effect_review_id?: string
  worker_effects?: WorkerEffects
  worker_released_at?: string
  /** #577: bounded runtime-owned result snapshots, never executable grants. */
  cooperation_tasks?: Record<string, import("../orchestrator/cooperation-state").CooperationTaskRecord>
  cooperation_plan?: import("../orchestrator/cooperation-plan").CooperationPlan
  /** Durable fence for reports from a previous execution, including after a crash. */
  last_run_execution_id?: string
  last_run_settled_execution_id?: string
  /** #502 E Inspect: first user ask preview (≤160 chars, whitespace-collapsed). */
  brief?: string
  /** Parent orchestrator thread id when agent_role=worker. */
  parent_thread_id?: string | null
  /** Shared id for one orchestrator fan-out episode. */
  orchestrator_run_id?: string | null
  /** Human-readable worker role label. */
  worker_role_label?: string | null
  /** Additional tool exclusions set when this worker was dispatched. */
  worker_tool_denials?: string[]
  /** Optional elevation marker (audited grants only). */
  capability_elevation_level?: string | null
  /** Pause freezes LLM loop + new tool dispatch. In-flight mutation locks end with that call; a create_tab hold stays until its deadline. */
  paused?: boolean
  /**
   * #327 thread execution cap: plan_readonly = deny every tool not in
   * PLAN_READONLY_ALLOWED_TOOLS (pregate). Only settable via the
   * user_gesture-gated thread.execution_policy.set wire message (workers
   * inherit at spawn; generic thread.update must not carry this key).
   */
  execution_policy?: ExecutionPolicy | null
  /** ADR-016 Stage 3: worker bound to host-board intent id. */
  assigned_intent_id?: string | null
  /**
   * MissionBoard (ADR-016): structured Fact/Intent/Hint run state.
   * null/undefined = no board (board mode off or never initialized).
   * Canonical board lives only on host threads (orchestrator / sole single-thread).
   * Workers must never persist mission_board.
   */
  mission_board?: MissionBoard | null
  /**
   * When true, ensureBoardDefaults may initialize mission_board.
   * Default false/undefined = off (rollback-friendly).
   */
  board_mode?: boolean
  /**
   * Thread History IA P1: short searchable index (tldr/tags/bullets).
   * Rebuildable — messages remain source of truth.
   */
  digest?: ThreadDigest | null
  /**
   * Runtime context budget meta (M1/M2). Distinct from digest/export.
   * Rolling summary is redacted, for UI "查看摘要"; not injected cross-thread.
   */
  runtime_context_budget?: RuntimeContextBudgetMeta | null
  /**
   * L0 chat-column RunProgress (slice 6). Seeded from H1 handoff.open_todos;
   * ticks bind to tool_result or a later user gesture — not model JSON.
   * undefined = never set (seed eligible); null = explicit clear (sticky,
   * never reseeded).
   */
  run_progress?: RunProgress | null
  /**
   * L-2 (#388) loop kernel state. Written ONLY by the kernel's explicit
   * activation entrances (plan approval / explicit command / unattended arm /
   * suggestion-card gesture) — a plain chatCreate never creates it
   * (unactivated === zero behavior change). undefined = never armed;
   * null = cleared.
   */
  loop_state?: LoopState | null
  /**
   * Soft-delete timestamp (ISO). null/undefined = active.
   * P1.5 recycle bin; hard delete clears file + index entry.
   */
  trashed_at?: string | null
  /** Permanent organization state, independent of the 30-day recycle bin. */
  archived_at?: string | null
  /** Wave 2 话题夹 — user folder label, not Project/Pack. */
  topic_folder?: string | null
  user_tags?: string[]
}

// Allowed config_override keys and their expected types
const ALLOWED_CONFIG_OVERRIDE_KEYS: Record<string, string> = {
  temperature: "number",
  context_window: "number",
  max_tokens: "number",
  top_p: "number",
  model_name: "string",
  base_url: "string",
  system_prompt: "string",
  system_prompt_append: "string",
  vision_enabled: "boolean",
}

const MAX_CONFIG_STRING_LENGTH = 2000
const MAX_SYSTEM_PROMPT_APPEND_LENGTH = 16 * 1024
const MAX_CONFIG_NUMBER = 1000000

function validateConfigOverride(config: any): { valid: boolean; error?: string; sanitized: Record<string, any> } {
  if (!config || typeof config !== "object" || Array.isArray(config)) {
    return { valid: true, sanitized: {} }
  }
  const sanitized: Record<string, any> = {}
  for (const key of Object.keys(config)) {
    if (isPrototypePollutionKey(key)) {
      return { valid: false, error: `Invalid config key: ${key}`, sanitized: {} }
    }
    const expectedType = ALLOWED_CONFIG_OVERRIDE_KEYS[key]
    if (!expectedType) {
      return { valid: false, error: `Unknown config_override key: ${key}`, sanitized: {} }
    }
    const val = config[key]
    if (val === null || val === undefined) {
      continue
    }
    if (expectedType === "number") {
      if (typeof val !== "number" || isNaN(val)) {
        return { valid: false, error: `Config key ${key} must be a number`, sanitized: {} }
      }
      if (val > MAX_CONFIG_NUMBER || val < -MAX_CONFIG_NUMBER) {
        return { valid: false, error: `Config key ${key} out of range`, sanitized: {} }
      }
      sanitized[key] = val
    } else if (expectedType === "string") {
      if (typeof val !== "string") {
        return { valid: false, error: `Config key ${key} must be a string`, sanitized: {} }
      }
      const maxLen = key === "system_prompt_append" ? MAX_SYSTEM_PROMPT_APPEND_LENGTH : MAX_CONFIG_STRING_LENGTH
      if (val.length > maxLen) {
        return { valid: false, error: `Config key ${key} exceeds max length`, sanitized: {} }
      }
      sanitized[key] = val
    } else if (expectedType === "boolean") {
      if (typeof val !== "boolean") {
        return { valid: false, error: `Config key ${key} must be a boolean`, sanitized: {} }
      }
      sanitized[key] = val
    }
  }
  return { valid: true, sanitized }
}

interface ThreadIndex {
  threads: Thread[]
}

export interface ThreadArchiveSnapshot {
  id: string
  alias: string
  created_at: string
  updated_at: string
  archived_at?: string | null
}

function validArchiveDate(value: unknown): value is string {
  return typeof value === "string" && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value
}
function archiveValue(thread: { archived_at?: string | null }): string | null | undefined {
  const value = thread.archived_at
  if (value !== undefined && value !== null && !validArchiveDate(value)) throw Error("DESKTOP_ARCHIVE_UNAVAILABLE")
  return value
}

interface Message {
  effect_receipt?: "unconfirmed" | "acknowledged"
  /** Original worker identity; display-only copies never inherit this pair. */
  execution_thread_id?: string
  execution_id?: string
  id: string
  thread_id: string
  role: "user" | "assistant" | "tool" | "system"
  content: string
  tool_calls?: any[]
  /** DeepSeek / Anthropic thinking text (optional; UI shows as collapsible). */
  reasoning_content?: string
  created_at: string
  /** Image attachments (metadata only; bytes live in `threads/<id>.files/`). */
  attachments?: ImageAttachmentMeta[]
  /** Bounded document import notices; kept separate from model-facing content. */
  files?: DocumentNotice[]
  /** Provider-reported cache reads during this chat run, never sent back as message content. */
  prompt_cache?: import("../llm/chat-usage").PromptCacheReceipt
  /** Companion-attached knowledge ledger for this assistant turn (Wave 1). */
  retrieved_sources?: import("../skills/skill-engine").RetrievedSource[]
  /** Length-stop / truncated-tool-batch honesty (hydrate chip). */
  truncated?: boolean
  incomplete_tools?: boolean
  finish_reason?: string | null
  generation_limit?: import("../llm/overflow").GenerationLimit
  /**
   * Submission id of the user action that wrote this row. The durable
   * idempotency claim: a retry of the same action after a Companion restart
   * finds the row here instead of writing the turn a second time.
   */
  client_message_id?: string
  /** Never replay a background user turn through ordinary regeneration. */
  background_window?: true
}

/** Narrow native projection; canonical transcripts remain the sole source. */
export interface DesktopDialogHistory {
  thread_id: string
  title: string
  messages: Array<{ id: string; role: "user" | "assistant"; content: string; created_at: string }>
  hidden_messages: number
}

/** Keep the first row per id (index is newest-first). */
export function uniqueIndexThreads<T extends { id?: string }>(threads: T[]): T[] {
  const seen = new Set<string>()
  const out: T[] = []
  for (const t of threads) {
    const id = typeof t?.id === "string" ? t.id : ""
    if (!id || seen.has(id)) continue
    seen.add(id)
    out.push(t)
  }
  return out
}

export { threadRecency } from "./recency"

const RASTER_MIMES = new Set<RasterMime>([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
])

/** ~300KB binary as base64; makePreviewB64 caps at ~11K chars, so this only bounds hostile/legacy payloads. */
const MAX_PREVIEW_B64_CHARS = 400_000

/** Stamp companion-chosen rel/msg_id/index; never persist a client-supplied path. */
function stampAttachments(msgId: string, atts: ImageAttachmentMeta[]): ImageAttachmentMeta[] {
  return atts
    .filter((a): a is ImageAttachmentMeta => !!a && a.kind === "image" && RASTER_MIMES.has(a.mime))
    .map((a, i) => ({
      kind: "image" as const,
      name: String(a.name || "image").slice(0, 200),
      mime: a.mime,
      sha256: String(a.sha256 || "").slice(0, 128),
      bytes: typeof a.bytes === "number" && Number.isFinite(a.bytes) ? a.bytes : 0,
      ...(typeof a.width === "number" ? { width: a.width } : {}),
      ...(typeof a.height === "number" ? { height: a.height } : {}),
      ...(typeof a.preview_jpeg_b64 === "string"
        ? { preview_jpeg_b64: a.preview_jpeg_b64.slice(0, MAX_PREVIEW_B64_CHARS) }
        : {}),
      ...(typeof a.dest_host === "string" && a.dest_host
        ? { dest_host: a.dest_host.replace(/[\n\r]/g, "").slice(0, 200) }
        : {}),
      msg_id: msgId,
      index: i,
      rel: `${msgId}-${i}.${sniffedExt(a.mime)}`,
    }))
}

export const MAX_MESSAGES_PER_THREAD = 1000

/** Drop oldest rows but never start mid tool-block (assistant + following tools). */
export function trimMessagesTurnSafe<T extends { role: string; tool_calls?: unknown[] }>(
  messages: T[],
  max: number,
): T[] {
  if (max < 1 || messages.length <= max) return messages
  let start = messages.length - max
  if (messages[start]?.role === "tool") {
    let a = start
    while (a > 0 && messages[a].role === "tool") a--
    if (messages[a]?.role === "assistant") {
      let k = a + 1
      while (k < messages.length && messages[k].role === "tool") k++
      // Prefer over-cap (keep assistant+tools) over an empty tape.
      start = k < messages.length ? k : a
    } else {
      // No assistant owner behind the block (orphan tool rows): scan forward
      // for a non-tool boundary; when the whole suffix is tool rows keep the
      // anchor side (a + block, over-cap) instead of a tool-leading window.
      let k = start
      while (k < messages.length && messages[k].role === "tool") k++
      start = k < messages.length ? k : a
    }
  }
  const kept = messages.slice(Math.max(0, start))
  return kept.length > 0 ? kept : messages.slice(-Math.max(1, max))
}

// Monotonic timestamp: Date only has ms precision, so two creates/updates in the same tick get
// identical ISO strings — which breaks reverse-creation-order listing and "updated_at is newer"
// assertions (and makes ordering non-deterministic in general). This never returns the same
// value twice within a process: if Date.now() hasn't advanced, bump by 1ms.
//
// Scope: IN-PROCESS monotonic only (not cross-restart persistent). On restart _lastTs resets to
// 0, so a newly-created thread's ts starts from real Date.now() — which is normally > persisted
// timestamps (drift is at most +1ms per in-process collision), so "newer" holds in practice.
// Don't use these timestamps for wall-clock TTL/expiry; they're for ordering/display only.
let _lastTs = 0
function monotonicTimestamp(): string {
  const now = Date.now()
  _lastTs = now > _lastTs ? now : _lastTs + 1
  return new Date(_lastTs).toISOString()
}

// Track which threads have already logged the message-cap warning, so a long thread doesn't
// spam the log on every addMessage after hitting the cap.
const _capWarnedThreads = new Set<string>()

function truncatePreview(text: string, maxLen: number): string {
  const s = text.replace(/\s+/g, " ").trim()
  if (!s) return ""
  return s.length > maxLen ? s.slice(0, maxLen) : s
}

export function firstUserPreviewFromMessages(
  msgs: Array<{ role: string; content?: string }>,
  maxLen: number,
): string {
  for (const m of msgs) {
    if (m.role !== "user") continue
    const text = truncatePreview(String(m.content || ""), maxLen)
    if (text) return text
  }
  return ""
}

/**
 * #502 E: tool name carried by a single message — live tool rows use the flat
 * shape (tool_calls[].tool_name), hydrated assistant markers the OpenAI
 * function shape (tool_calls[].function.name). Newest entry in the row wins.
 */
export function toolNameFromMessage(msg: {
  tool_calls?: Array<{ tool_name?: string; function?: { name?: string } }>
}): string | null {
  const tcs = msg.tool_calls
  if (!Array.isArray(tcs)) return null
  for (let i = tcs.length - 1; i >= 0; i--) {
    const tc = tcs[i]
    const flat = typeof tc?.tool_name === "string" ? tc.tool_name : ""
    const fn = typeof tc?.function?.name === "string" ? tc.function.name : ""
    const name = (flat || fn).trim()
    if (name) return name
  }
  return null
}

function lastUserPreviewFromMessages(
  msgs: Array<{ role: string; content?: string }>,
  maxLen: number,
): string {
  for (let i = msgs.length - 1; i >= 0; i--) {
    const m = msgs[i]
    if (m.role !== "user") continue
    const text = truncatePreview(String(m.content || ""), maxLen)
    if (text) return text
  }
  return ""
}

export type { CruiseSecurityFlags } from "../security-arm"

/** Three-flag cruise (same predicate as L2). Pass `security` in tests. */
export function isFullAutonomyCruiseOpen(security?: CruiseSecurityFlags): boolean {
  let s: CruiseSecurityFlags
  if (security) {
    s = security
  } else {
    try {
      s = (getConfig().security || {}) as CruiseSecurityFlags
    } catch {
      s = {}
    }
  }
  return isFullAutonomyCruise(s)
}

/**
 * Unbound SkillEngine (tests) reloads disk per call — same as the old
 * `new ThreadManager()` at each getActive*. Production binds the process
 * singleton so this path is unused.
 */
export function fallbackThreadManager(): ThreadManager {
  return new ThreadManager()
}

/** #504: same-process full-fidelity rows for rebuild (see ThreadManager.liveMirrors). */
export type LiveThreadMirror = {
  /** Opaque in-process fingerprints only. Never persist or return to a model. */
  lastSummary?: SummaryMemo
  lastSetup?: { route: string; system: string; schemas: string }
  /** Keyed by persisted tool message id. A provider call id can repeat across turns. */
  toolResults: Map<string, LiveToolResult>
  assistantToolCalls: Map<string, Array<{ id: string; name: string; arguments: string }>>
}
type LiveToolResult = { tool_call_id: string; result: unknown; tool_name?: string }

// Caps sized to cover the 1000-message disk window (MAX_MESSAGES_PER_THREAD)
// plus headroom; entries beyond the cap evict oldest-first (insertion order).
const LIVE_MIRROR_MAX_TOOL_RESULTS = 1200
const LIVE_MIRROR_MAX_ASSISTANT_ROWS = 800
const LIVE_MIRROR_MAX_THREADS = 64

function evictOldest<K, V>(map: Map<K, V>, max: number): void {
  while (map.size > max) {
    const oldest = map.keys().next()
    if (oldest.done) return
    map.delete(oldest.value)
  }
}

export class ThreadManager {
  // In-process consumers with work already queued outside the daemon must
  // revalidate synchronously, before a committed change can be acknowledged.
  private readonly accessChecks = new Set<() => void>()
  observeThreadAccess(check: () => void): () => void {
    this.accessChecks.add(check)
    return () => this.accessChecks.delete(check)
  }

  private checkThreadAccess(): void {
    for (const check of this.accessChecks) check()
  }

  private computerReadOwners = new WeakMap<Thread, object>()
  getComputerReadOwner(threadId: string): object | undefined {
    const thread = this.index.threads.find(t => t.id === threadId)
    if (!thread || thread.trashed_at || thread.archived_at) return undefined
    let owner = this.computerReadOwners.get(thread)
    if (!owner) { owner = {}; this.computerReadOwners.set(thread, owner) }
    return owner
  }

  // #726 observation ownership only: never serialized or used for tool admission.
  private mcpObservationOwners = new WeakMap<Thread, object>()

  getMcpObservationOwner(threadId: string): object | undefined {
    const thread = this.index.threads.find(t => t.id === threadId)
    if (!thread) return undefined
    let owner = this.mcpObservationOwners.get(thread)
    if (!owner) { owner = Object.freeze({}); this.mcpObservationOwners.set(thread, owner) }
    return owner
  }

  readonly projects: ProjectStore
  private index: ThreadIndex
  private indexReadFailed = false
  private indexPath: string

  // C-P0-1 (2026-07-24 diagnosis): per-thread async serialization chain.
  //
  // Individual sync methods (addMessage / update / create / delete) are
  // atomic under Node's single-threaded model — sync code blocks the event
  // loop, so two concurrent calls execute strictly serially and cannot
  // interleave inside a single function.
  //
  // The remaining race class is compound operations that span `await`
  // boundaries (e.g. forking a thread: getMessages → async LLM call →
  // addMessage loop → update). Between awaits, another WS client can
  // mutate the same file. Callers performing compound ops MUST wrap the
  // sequence in `withThreadLock(threadId, async () => { ... })` so that
  // concurrent operations on the same thread serialize.
  //
  // Index-level operations (create / delete) are guarded by `indexLock`
  // because they mutate the shared index.json regardless of thread.
  private threadLocks = new Map<string, Promise<unknown>>()
  private indexLock: Promise<unknown> = Promise.resolve()

  // #504: same-process full-fidelity mirror for rebuild (round_limit 续跑/reload).
  // The disk archive stubs tool bodies by default (#502 B); without this mirror
  // the next run in the SAME process rebuilds from those stubs and the model
  // re-reads/re-fires everything segment 1 already did. Process memory only —
  // never written to disk, dropped on process exit; a companion restart falls
  // back to the archived stubs (B's disclosed tradeoff).
  private liveMirrors = new Map<string, LiveThreadMirror>()

  /**
   * Serialize async compound operations on a single thread. Sync methods
   * don't need this (Node single-thread guarantee), but any caller that
   * awaits between read and write MUST use this primitive.
   *
   * Usage:
   *   await manager.withThreadLock(threadId, async () => {
   *     const msgs = manager.getMessages(threadId)
   *     await llm.generate(msgs)
   *     manager.addMessage(threadId, result)
   *   })
   */
  async withThreadLock<T>(threadId: string, fn: () => T | Promise<T>): Promise<T> {
    const prev = this.threadLocks.get(threadId) ?? Promise.resolve()
    const next = prev.then(() => fn())
    // Swallow rejections on the chained promise so one failing op doesn't
    // poison the chain for future callers. Caller sees the rejection via `next`.
    this.threadLocks.set(threadId, next.then(() => undefined, () => undefined))
    return await next
  }

  /** Like withThreadLock but for index-wide operations (create/delete). */
  async withIndexLock<T>(fn: () => T | Promise<T>): Promise<T> {
    const prev = this.indexLock
    const next = prev.then(() => fn())
    this.indexLock = next.then(() => undefined, () => undefined)
    return await next
  }

  constructor() {
    const dir = getConfigDir()
    this.projects = new ProjectStore(dir)
    this.indexPath = path.join(dir, "threads", "index.json")
    this.index = this.loadIndex()
  }

  private loadIndex(): ThreadIndex {
    try {
      return this.readArchiveIndex(true)
    } catch (error) {
      this.indexReadFailed = (error as NodeJS.ErrnoException).code !== "ENOENT"
      return { threads: [] }
    }
  }

  /**
   * Persist index.json. Before write, merge peer-written digests from disk so a
   * second process (tray + daemon, or two companions) that loaded the index
   * *before* digests existed cannot wipe tags/tldr on its next addMessage/update.
   * Only fills `digest` when memory has `undefined` (not intentional `null` clear).
   */
  private saveIndex(threads = this.index.threads, effectWrites?: ReadonlyMap<string, {
    previous: Thread
    effects: WorkerEffects
    appended?: Pick<Thread, "updated_at" | "last_message_at" | "latest_tool">
  }>): void {
    if (this.indexReadFailed) throw new Error("Thread index unavailable; reopen before writing")
    // A peer may have archived or restored since this manager loaded. Ordinary
    // writes cannot replay an old marker (including an old non-null value over
    // restore-null). An unreadable existing index must not authorize that loss.
    const canonical = this.readArchiveIndex(true)
    if (effectWrites) {
      let matched = 0
      const rows = canonical.threads.map(disk => {
        const write = effectWrites.get(disk.id)
        if (!write) return disk
        const { previous, effects } = write
        if (disk.created_at !== previous.created_at || disk.agent_role !== "worker" ||
            disk.last_run_execution_id !== previous.last_run_execution_id ||
            !isDeepStrictEqual(disk.worker_effects, previous.worker_effects)) throw new Error("Worker effect receipt changed on disk")
        matched++
        const progress = write.appended && write.appended.updated_at >= disk.updated_at ? write.appended : undefined
        return { ...disk, ...progress, worker_effects: effects }
      })
      if (matched !== effectWrites.size) throw new Error("Worker effect receipt changed on disk")
      atomicWriteJSON(this.indexPath, { ...canonical, threads: rows })

      // Rebase onto the saved rows without breaking live references (e.g. a parent's current follow-up).
      // A stale manager must also see peer-created and deleted siblings on its next ordinary write.
      const local = new Map(this.index.threads.map(row => [row.id, row]))
      this.index = { ...canonical, threads: rows.map(saved => {
        const row = local.get(saved.id)
        if (!row || row.created_at !== saved.created_at) return saved
        for (const key of Object.keys(row)) if (!Object.hasOwn(saved, key)) Reflect.deleteProperty(row, key)
        for (const key of Object.keys(saved) as (keyof Thread)[]) {
          if (!isDeepStrictEqual(row[key], saved[key])) Object.assign(row, { [key]: saved[key] })
        }
        return row
      }) }
      this.checkThreadAccess()
      return
    }
    const archiveById = new Map(canonical.threads.map(t => [t.id, t]))
    for (const thread of threads) {
      const disk = archiveById.get(thread.id)
      if (!disk || disk.created_at !== thread.created_at) continue
      // An ordinary peer write must not erase a newer external-action hold or resurrect a cleared one.
      if (disk.worker_effects && disk.worker_effects.execution_id === (disk.last_run_execution_id ?? "")) {
        if (thread.last_run_execution_id === disk.last_run_execution_id) thread.worker_effects = disk.worker_effects
        else if (disk.worker_effects.status !== "clear") throw new Error("WORKER_EFFECT_REVIEW_REQUIRED")
      }
      if (Object.hasOwn(disk, "archived_at")) thread.archived_at = disk.archived_at
      else delete thread.archived_at
      if (Object.hasOwn(disk, "archived_at") && typeof disk.updated_at === "string" && disk.updated_at > thread.updated_at) thread.updated_at = disk.updated_at
      if (thread.digest === undefined && disk.digest && typeof disk.digest === "object") {
        const sanitized = sanitizeDigest(disk.digest)
        if (sanitized) thread.digest = sanitized
      }
      const memLast = typeof thread.last_message_at === "string" ? thread.last_message_at.trim() : ""
      const diskLast = typeof disk.last_message_at === "string" ? disk.last_message_at.trim() : ""
      if (diskLast && (!memLast || diskLast > memLast)) thread.last_message_at = diskLast
    }
    fs.mkdirSync(path.dirname(this.indexPath), { recursive: true, mode: 0o700 })
    const next = { ...this.index, threads: uniqueIndexThreads(threads) }
    atomicWriteJSON(this.indexPath, next)
    this.index = next
    this.checkThreadAccess()
  }

  /**
   * SEC-A: only safe ids may touch the filesystem. Reject path seps / `..` so
   * thread_id cannot escape threads/ (e.g. `../config` → config.json overwrite).
   * create() still uses sanitizeId (strip + regenerate); path ops fail closed.
   */
  static isSafeThreadId(threadId: string): boolean {
    return typeof threadId === "string" && /^[a-zA-Z0-9_-]{1,64}$/.test(threadId)
  }

  private assertSafeThreadId(threadId: string): string {
    if (!ThreadManager.isSafeThreadId(threadId)) {
      throw new Error(
        `Invalid thread id for filesystem path: ${String(threadId).slice(0, 48)}`,
      )
    }
    return threadId
  }

  private threadFilePath(threadId: string): string {
    const safeId = this.assertSafeThreadId(threadId)
    const threadsDir = path.resolve(getConfigDir(), "threads")
    const filePath = path.resolve(threadsDir, `${safeId}.json`)
    const rel = path.relative(threadsDir, filePath)
    if (rel.startsWith("..") || path.isAbsolute(rel)) {
      throw new Error("Thread path escape rejected")
    }
    return filePath
  }

  private generateId(): string {
    const chars = "abcdefghijklmnopqrstuvwxyz0123456789"
    let id = ""
    for (let i = 0; i < 6; i++) {
      id += chars[Math.floor(Math.random() * chars.length)]
    }
    // Check uniqueness
    if (this.index.threads.some(t => t.id === id)) return this.generateId()
    return id
  }

  private sanitizeAlias(alias: string): string {
    if (typeof alias !== "string") return ""
    // Strip control characters and limit length
    return alias
      .replace(/[\x00-\x1F\x7F]/g, "")
      .slice(0, 200)
  }

  private sanitizeId(id: string): string {
    if (typeof id !== "string") return this.generateId()
    // Only allow alphanumeric, hyphen, underscore
    const sanitized = id.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 64)
    return sanitized || this.generateId()
  }

  private newThread(alias: string, id?: string, configOverride?: Record<string, any>): Thread {
    // Validate alias (P0)
    const safeAlias = this.sanitizeAlias(alias)
    const safeId = id ? this.sanitizeId(id) : this.generateId()
    // Validate config_override if provided
    let safeConfigOverride: Record<string, any> = {}
    if (configOverride) {
      const validation = validateConfigOverride(configOverride)
      if (!validation.valid) {
        throw new Error(`Invalid config_override: ${validation.error}`)
      }
      safeConfigOverride = validation.sanitized
    }
    const now = monotonicTimestamp()
    const thread: Thread = {
      id: safeId,
      alias: safeAlias,
      created_at: now,
      updated_at: now,
      config_override: safeConfigOverride,
      tool_whitelist: null,
      pinned_tabs: [],
      active_skill_ids: ["browse"],
      active_knowledge_ids: [],
      skill_selection_mode: "auto",
      knowledge_selection_mode: "auto",
      mcp_selection_mode: "auto",
      active_mcp_server_ids: [],
      mission_board: null,
      board_mode: false,
    }

    return thread
  }

  create(alias: string, id?: string, configOverride?: Record<string, any>): Thread {
    const thread = this.newThread(alias, id, configOverride)
    const safeId = thread.id
    this.saveIndex([thread, ...this.index.threads.filter(t => t.id !== safeId)])

    // Create messages file
    atomicWriteJSON(this.threadFilePath(thread.id), { messages: [] })
    this.clearLiveMirror(thread.id)

    return thread
  }

  /** Called by the service after acquiring its profile owner lock. Only our explicit
   * preparation markers authorize cleanup. A missing or unreadable index cannot. */
  recoverPreparedThreads(): void {
    if (this.indexReadFailed || !fs.existsSync(this.indexPath)) return
    const dir = path.dirname(this.indexPath)
    const markers = fs.readdirSync(dir, { withFileTypes: true }).filter(entry => entry.isDirectory() && /^\.creating-\d+-[a-z0-9]{6}$/.test(entry.name))
    if (!markers.length) return
    const committed = new Set(this.readArchiveIndex(true, true).threads.map(thread => thread.id))
    for (const marker of markers) {
      const [, pid, id] = marker.name.split("-")
      if (!committed.has(id)) this.removeUnpublishedFiles(id, pid)
      // atomicWriteJSON can leave the previous owner's staged index on abrupt exit.
      fs.rmSync(this.indexPath + ".tmp-" + pid, { force: true })
      fs.rmdirSync(path.join(dir, marker.name))
    }
  }

  private removeUnpublishedFiles(id: string, pid: string): void {
    const history = this.threadFilePath(id)
    for (const file of [history, history + ".tmp-" + pid]) {
      fs.rmSync(file, { force: true })
    }
    if (fs.lstatSync(attachmentsDir(getConfigDir(), id), { throwIfNoEntry: false }) && !removeAttachmentsDir(id)) {
      throw new Error("Unpublished thread attachments could not be removed")
    }
  }

  /** Stage files first. Publishing the index commits the child and any parent
   * promotion together, with no intermediate normal or empty child in the index. */
  private publishChild(thread: Thread, messages: Message[], parent?: Thread, copyFiles?: () => void): void {
    const file = this.threadFilePath(thread.id)
    const dir = path.dirname(file)
    const pid = String(process.pid)
    const marker = path.join(dir, ".creating-" + pid + "-" + thread.id)
    if (fs.lstatSync(file, { throwIfNoEntry: false }) || fs.lstatSync(attachmentsDir(getConfigDir(), thread.id), { throwIfNoEntry: false })) {
      throw new Error("Child thread storage already exists")
    }
    if (this.indexReadFailed) throw new Error("Thread index unavailable")
    fs.mkdirSync(marker, { mode: 0o700 })
    const rows = [thread, ...this.index.threads.map(row => row.id === parent?.id ? parent : row)]
    let publishingIndex = false
    try {
      copyFiles?.()
      atomicWriteJSON(file, { messages })
      publishingIndex = true
      this.saveIndex(rows)
    } catch (error) {
      let committed = false
      if (publishingIndex) {
        try {
          committed = this.readArchiveIndex(true, true).threads.some(row => row.id === thread.id && row.created_at === thread.created_at)
        } catch {
          // The rename may already have succeeded. Retain the child and its marker
          // for the next owner instead of deleting files referenced by the index.
          this.indexReadFailed = true
          throw error
        }
      }
      if (!committed) {
        try {
          this.removeUnpublishedFiles(thread.id, pid)
          fs.rmdirSync(marker)
        } catch { /* The next owner retries this marked operation. */ }
        throw error
      }
      this.index.threads = uniqueIndexThreads(rows)
    }
    try { fs.rmdirSync(marker) } catch { /* Committed; boot can retire the marker. */ }
  }

  createWorker(alias: string, parentId: string, promotion: Partial<Thread> | undefined, fields: Partial<Thread>): Thread {
    const current = this.get(parentId)
    if (!current) throw new Error("Parent thread not found")
    const parent = promotion ? { ...current } : undefined
    if (parent && promotion) this.applyThreadUpdates(parent, promotion)
    const worker = this.newThread(alias)
    this.applyThreadUpdates(worker, fields)
    this.publishChild(worker, [], parent)
    return worker
  }

  fork(sourceId: string, atMessage: string, alias = "", operationId?: string): { thread: Thread; messages: Message[]; replay: boolean } {
    const source = this.get(sourceId)
    if (!source) throw new Error("Thread not found")
    if (operationId !== undefined) {
      if (typeof operationId !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(operationId)) throw new Error("Invalid fork operation")
      const existing = this.index.threads.find(row => row.fork_receipt?.operation_id === operationId &&
        row.fork_receipt.source_id === sourceId && row.fork_receipt.source_created_at === source.created_at)
      if (existing) {
        if (existing.fork_receipt!.at_message !== atMessage || existing.fork_receipt!.alias !== this.sanitizeAlias(alias) || existing.trashed_at) {
          throw new Error("Fork operation no longer matches")
        }
        const history = this.readThreadHistory(existing.id)
        if (!history.ok) throw new Error("Fork history unavailable")
        return { thread: existing, messages: history.messages, replay: true }
      }
    }
    const history = this.readThreadHistory(sourceId)
    if (!history.ok) throw new Error("Source thread history unavailable")
    const index = history.messages.findIndex(message => message.id === atMessage)
    // An explicit cutoff must still exist, including requests from older clients.
    // Older whole-thread callers omit the message ID entirely.
    if (index < 0 && (atMessage !== undefined || operationId)) throw new Error("Fork message no longer available")
    const prefix = index < 0 ? history.messages : history.messages.slice(0, index + 1)
    const thread = this.newThread(alias)
    const fields: Partial<Thread> = {}
    for (const key of ["active_skill_ids", "pinned_tabs", "active_knowledge_ids", "skill_selection_mode",
      "knowledge_selection_mode", "knowledge_smart_match", "knowledge_route_by_group", "tool_whitelist",
      "mcp_selection_mode", "active_mcp_server_ids", "workspace_root"] as const) {
      if (source[key] !== undefined) Object.assign(fields, { [key]: structuredClone(source[key]) })
    }
    this.applyThreadUpdates(thread, fields)
    const idMap = new Map<string, string>()
    const messages = trimMessagesTurnSafe(prefix, MAX_MESSAGES_PER_THREAD).map(msg => {
      // Copy display content only. In particular, a fork cannot attest to an execution in its source.
      const copied = this.prepareMessage(thread.id, {
        thread_id: thread.id, role: msg.role, content: msg.content,
        // Forks inherit the restriction, never a grant, target or execution.
        ...(msg.role === "user" && msg.background_window === true ? { background_window: true } : {}),
        ...(msg.tool_calls !== undefined ? { tool_calls: msg.tool_calls } : {}),
        ...(msg.reasoning_content != null ? { reasoning_content: msg.reasoning_content } : {}),
        ...(msg.files?.length ? { files: msg.files } : {}),
        ...(msg.attachments?.length ? { attachments: msg.attachments } : {}),
      })
      idMap.set(msg.id, copied.id)
      const tool = toolNameFromMessage(copied)
      if (tool) thread.latest_tool = tool
      return copied
    })
    thread.brief = firstUserPreviewFromMessages(messages, 160) || undefined
    thread.last_message_at = messages.at(-1)?.created_at
    thread.updated_at = monotonicTimestamp()
    if (operationId) thread.fork_receipt = { operation_id: operationId, source_id: sourceId, source_created_at: source.created_at, at_message: atMessage, alias: thread.alias }
    this.publishChild(thread, messages, undefined, () => copyAttachmentsToThread(sourceId, thread.id, idMap, true))
    return { thread, messages, replay: false }
  }

  private removeFromIndex(ids: Set<string>): void {
    const keep = this.index.threads.filter(t => !ids.has(t.id))
    if (!keep.some(t => t.cooperation_plan)) return this.saveIndex(keep)
    const removed = new Map(this.readArchiveIndex(true).threads
      .filter(t => ids.has(t.id) && ThreadManager.isSafeThreadId(t.id)).map(t => [t.id, t]))
    const { isThreadRunActiveOrQueued } = require("../llm/active-runs") as typeof import("../llm/active-runs")
    this.saveIndex(keep.map(t => checkpointRemovedSources(this, t, removed, isThreadRunActiveOrQueued)))
  }

  delete(threadId: string): void {
    // Still drop from index even if id is malicious (no FS if unsafe).
    this.removeFromIndex(new Set([threadId]))
    this.clearLiveMirror(threadId)
    if (!ThreadManager.isSafeThreadId(threadId)) return
    try { fs.unlinkSync(this.threadFilePath(threadId)) } catch { /* ignore */ }
    removeAttachmentsDir(threadId)
  }

  /** Soft-delete into recycle bin. Returns false if not found. */
  trash(threadId: string): Thread | undefined {
    const thread = this.index.threads.find((t) => t.id === threadId)
    if (!thread) return undefined
    if (thread.trashed_at) return thread
    this.computerReadOwners.delete(thread)
    thread.trashed_at = monotonicTimestamp()
    this.clearLiveMirror(threadId)
    thread.updated_at = monotonicTimestamp()
    this.saveIndex()
    return thread
  }

  /** Restore from recycle bin. */
  restore(threadId: string): Thread | undefined {
    const thread = this.index.threads.find((t) => t.id === threadId)
    if (!thread) return undefined
    this.computerReadOwners.delete(thread)
    thread.trashed_at = null
    thread.updated_at = monotonicTimestamp()
    this.saveIndex()
    return thread
  }

  isTrashed(thread: Thread): boolean {
    return !!(thread.trashed_at && String(thread.trashed_at).length > 0)
  }

  /**
   * Hard-delete trashed threads older than maxAgeDays (default 30).
   * Lazy purge — call on list / open trash.
   * Perf: single index write for the whole batch (not saveIndex per id).
   */
  purgeExpiredTrash(maxAgeDays = 30, now: Date = new Date()): string[] {
    const cutoff = now.getTime() - maxAgeDays * 86400_000
    const expired = this.index.threads.filter((t) => {
      if (!this.isTrashed(t)) return false
      const ts = Date.parse(t.trashed_at || "")
      return !Number.isNaN(ts) && ts < cutoff
    })
    if (expired.length === 0) return []
    const ids = expired.map((t) => t.id)
    this.removeFromIndex(new Set(ids))
    for (const id of ids) {
      this.clearLiveMirror(id)
      try {
        fs.unlinkSync(this.threadFilePath(id))
      } catch {
        /* ignore missing file */
      }
      removeAttachmentsDir(id)
    }
    return ids
  }

  cleanupEmpty(exceptId?: string): string[] {
    const emptyThreads = this.emptyCleanupCandidates(exceptId)
    const deletedIds: string[] = []
    for (const thread of emptyThreads) {
      if (this.emptyCleanupBlock(thread)) continue
      this.delete(thread.id)
      deletedIds.push(thread.id)
    }
    return deletedIds
  }

  /** Derive cleanup eligibility from the durable index and a verified transcript. */
  private emptyCleanupCheck() {
    const rows = this.readArchiveIndex().threads
    const disk = new Map(rows.map(t => [t.id, t]))
    const heldParents = new Set<string>()
    for (const worker of rows) {
      if (!worker.parent_thread_id || !worker.orchestrator_run_id || workerEffectState(worker) === "clear") continue
      const owner = disk.get(worker.parent_thread_id)
      if (owner?.orchestrator_run_id === worker.orchestrator_run_id) heldParents.add(owner.id)
    }
    return (thread: Thread) => {
      const current = disk.get(thread.id)
      if (!current || current.created_at !== thread.created_at) return "history_unavailable"
      if (this.isTrashed(current)) return "trashed"
      if (archiveValue(current)) return "archived"
      if (workerEffectState(current) !== "clear" || heldParents.has(current.id)) return "worker_effect_review"
      const history = this.readThreadHistory(current.id)
      if (!history.ok) return "history_unavailable"
      return history.messages.length ? "not_empty" : undefined
    }
  }

  emptyCleanupBlock(thread: Thread): string | undefined {
    try { return this.emptyCleanupCheck()(thread) }
    catch { return "history_unavailable" }
  }

  /** The Trust-release prepass and the final mutation use the same proof of emptiness. */
  emptyCleanupCandidates(exceptId?: string): Thread[] {
    try {
      const block = this.emptyCleanupCheck()
      return this.index.threads.filter(t => t.id !== exceptId && !block(t))
    } catch { return [] }
  }

  private readArchiveIndex(ordinarySave = false, requireExisting = false): ThreadIndex {
    let raw: string
    try {
      const stat = fs.lstatSync(this.indexPath)
      if (!stat.isFile() || stat.isSymbolicLink()) throw Error("DESKTOP_ARCHIVE_UNAVAILABLE")
      raw = fs.readFileSync(this.indexPath, "utf8")
    } catch (error) {
      if (!requireExisting && (error as NodeJS.ErrnoException).code === "ENOENT") return { threads: [] }
      throw Error("DESKTOP_ARCHIVE_UNAVAILABLE")
    }
    try {
      const index = JSON.parse(raw)
      if (!index || !Array.isArray(index.threads)) throw Error()
      const ids = new Map<string, Thread>()
      for (const row of index.threads) {
        if (!row || typeof row.id !== "string") throw Error()
        archiveValue(row)
        const previous = ids.get(row.id)
        if (previous) {
          // Ordinary metadata reads/saves keep the first duplicate legacy row.
          // Any archive property makes that ambiguity unsafe, including null;
          // native snapshot/commit reads always remain strict.
          if (!ordinarySave || Object.hasOwn(previous, "archived_at") || Object.hasOwn(row, "archived_at")) throw Error()
        } else ids.set(row.id, row)
      }
      return ordinarySave ? { ...index, threads: uniqueIndexThreads(index.threads) } : index
    } catch { throw Error("DESKTOP_ARCHIVE_UNAVAILABLE") }
  }

  /** Normal desktop list/search need only the fresh archive markers, not the
   * stricter timestamp/OCC snapshot contract. Legacy duplicates with no archive
   * property are normalized in this read-only projection, never repaired. */
  desktopArchivedThreadIds(): string[] {
    return this.readArchiveIndex(true).threads
      .filter(t => !this.isTrashed(t) && !!archiveValue(t)).map(t => t.id)
  }

  /** Fresh canonical metadata only: no get/list, transcript, repair or purge. */
  desktopArchiveSnapshot(): ThreadArchiveSnapshot[] {
    return this.readArchiveIndex().threads.filter(t => !this.isTrashed(t)).map(t => {
      if (!ThreadManager.isSafeThreadId(t.id) || /[^a-zA-Z0-9_-]/.test(t.id) || typeof t.alias !== "string" || !validArchiveDate(t.created_at) || !validArchiveDate(t.updated_at)) throw Error("DESKTOP_ARCHIVE_UNAVAILABLE")
      return { id: t.id, alias: t.alias, created_at: t.created_at, updated_at: t.updated_at, ...(Object.hasOwn(t, "archived_at") ? { archived_at: t.archived_at } : {}) }
    })
  }

  /** Only the socket-private archive actor may submit this expected tuple. All
   * checks and the single atomic index commit are synchronous; this is not a
   * cross-process CAS. Fresh disk siblings and unrelated target fields survive. */
  setDesktopArchive(threadId: string, expected: ThreadArchiveSnapshot, archived: boolean): ThreadArchiveSnapshot {
    const disk = this.readArchiveIndex(), target = disk.threads.find(t => t.id === threadId)
    if (!target || this.isTrashed(target)) throw Error("DESKTOP_ARCHIVE_NOT_FOUND")
    if (!ThreadManager.isSafeThreadId(threadId) || /[^a-zA-Z0-9_-]/.test(threadId) || !validArchiveDate(target.created_at) || !validArchiveDate(target.updated_at) || typeof archived !== "boolean" || expected.id !== threadId || expected.created_at !== target.created_at || expected.updated_at !== target.updated_at || Object.hasOwn(expected, "archived_at") !== Object.hasOwn(target, "archived_at") || archiveValue(expected) !== archiveValue(target)) throw Error("DESKTOP_ARCHIVE_CONFLICT")
    if (!!archiveValue(target) === archived) return { ...expected }
    const now = monotonicTimestamp()
    const nextTime = now > target.updated_at ? now : new Date(Date.parse(target.updated_at) + 1).toISOString()
    const next = { ...target, archived_at: archived ? nextTime : null, updated_at: nextTime }
    disk.threads = disk.threads.map(t => t === target ? next : t)
    // Memory is untouched until the write returns. A throw may be unconfirmed
    // if an injected writer renamed before throwing; the actor never claims a
    // rollback or automatically retries in that case.
    atomicWriteJSON(this.indexPath, disk)
    const memory = this.index.threads.find(t => t.id === threadId && t.created_at === target.created_at)
    if (memory) { this.computerReadOwners.delete(memory); memory.archived_at = next.archived_at; memory.updated_at = next.updated_at }
    this.checkThreadAccess()
    return { id: next.id, alias: next.alias, created_at: next.created_at, updated_at: next.updated_at, archived_at: next.archived_at }
  }

  /** #480: metadata-only snapshot; never purge/repair/save or expose mutable index rows. */
  desktopMetadataSnapshot(): Array<{ id: string; alias: string; updated_at: string; user_tags: string[]; topic_folder: string | null }> {
    return uniqueIndexThreads(this.index.threads).filter(t => !this.isTrashed(t))
      .map(t => ({ id: t.id, alias: t.alias, updated_at: t.updated_at, user_tags: Array.isArray(t.user_tags) ? t.user_tags.filter(v => typeof v === "string") : [], topic_folder: t.topic_folder || null }))
  }

  list(opts?: { include_trashed?: boolean; only_trashed?: boolean }): Thread[] {
    const all = uniqueIndexThreads(this.index.threads)
    if (all.length !== this.index.threads.length) {
      this.index.threads = all
      this.saveIndex()
    }
    if (opts?.only_trashed) return all.filter((t) => this.isTrashed(t))
    if (opts?.include_trashed) return all
    return all.filter((t) => !this.isTrashed(t))
  }

  /**
   * First user message preview for ThreadList search/display (P0 IA).
   * Cheap: scan messages until first user role; truncate whitespace.
   */
  getFirstUserPreview(threadId: string, maxLen = 80): string {
    return firstUserPreviewFromMessages(this.getMessages(threadId), maxLen)
  }

  /** Last user message preview (for @ ref fallback). */
  getLastUserPreview(threadId: string, maxLen = 80): string {
    return lastUserPreviewFromMessages(this.getMessages(threadId), maxLen)
  }

  /**
   * Single-pass list enrichment: one getMessages() per thread for preview +
   * digest stale flag (avoids double file read on thread.list).
   */
  listWithPreviews(opts?: {
    include_trashed?: boolean
    only_trashed?: boolean
  }): Array<
    Thread & {
      first_user_preview: string
      last_user_preview?: string
      message_count: number
      user_message_count: number
      acp_list: import("./thread-inspect").AcpListMeta | null
    }
  > {
    let fillMissing = false
    const rows = this.list(opts).map((t) => {
      const msgs = this.getMessages(t.id)
      const first_user_preview = firstUserPreviewFromMessages(msgs, 80)
      const last_user_preview = lastUserPreviewFromMessages(msgs, 80)
      const inspected = inspectThreadMessages(msgs)
      let digest = t.digest
      if (digest) {
        if (isDigestStale(digest, msgs)) {
          digest = { ...digest, stale: true } as ThreadDigest & { stale: boolean }
        }
      }
      const derived =
        msgs.length > 0 && typeof msgs[msgs.length - 1]?.created_at === "string"
          ? msgs[msgs.length - 1].created_at
          : ""
      const existing = typeof t.last_message_at === "string" ? t.last_message_at.trim() : ""
      if (!existing && derived) {
        t.last_message_at = derived
        fillMissing = true
      }
      return {
        ...t,
        digest,
        first_user_preview,
        last_user_preview,
        message_count: inspected.message_count,
        user_message_count: inspected.user_message_count,
        acp_list: inspected.acp_list,
      }
    })
    if (fillMissing) this.saveIndex()
    return rows
  }

  /**
   * One getMessages for both first/last user previews (context_refs path).
   */
  getUserPreviewPair(
    threadId: string,
    maxLen = 120,
  ): { first: string; last: string; messages: Message[] } {
    const messages = this.getMessages(threadId)
    return {
      first: firstUserPreviewFromMessages(messages, maxLen),
      last: lastUserPreviewFromMessages(messages, maxLen),
      messages,
    }
  }

  get(threadId: string): Thread | undefined {
    const thread = this.index.threads.find(t => t.id === threadId)
    if (thread && !thread.skill_selection_mode) {
      thread.skill_selection_mode = "auto"
    }
    if (thread && !thread.knowledge_selection_mode) {
      thread.knowledge_selection_mode = "auto"
    }
    // ADR-016: legacy threads without board fields stay board-off
    if (thread && thread.mission_board === undefined) {
      thread.mission_board = null
    }
    if (thread && thread.board_mode === undefined) {
      thread.board_mode = false
    }
    // Dual nit: sanitize runtime_context_budget (incl. handoff) on read so
    // mid_loop retain / UI never trust hand-edited index junk.
    if (thread && thread.runtime_context_budget != null) {
      const sanitized = sanitizeRuntimeContextBudget(thread.runtime_context_budget)
      thread.runtime_context_budget = sanitized
    }
    if (thread && thread.run_progress != null) {
      thread.run_progress = sanitizeRunProgress(thread.run_progress)
    }
    // Initial seed only when never set (undefined). An explicit clear
    // (null) or caller-set value must not be resurrected from open_todos.
    if (thread && thread.run_progress === undefined) {
      const seeded = seedRunProgress(thread)
      if (seeded.items.length > 0) {
        thread.run_progress = seeded
        // Batch D D1: seed memory-only. saveIndex on get() let a second
        // ThreadManager snapshot clobber the live index.
      }
    }
    return thread
  }

  /** Native workspace-only snapshot. Never invokes get()/list() repair or seeds runtime. */
  desktopWorkspaceSnapshot(threadId: string): { id: string; workspace_root: string | null; updated_at: string } | undefined {
    if (!ThreadManager.isSafeThreadId(threadId)) return undefined
    const target = this.index.threads.find(t => t.id === threadId)
    if (!target || this.isTrashed(target) || typeof target.updated_at !== "string") return undefined
    if (target.workspace_root != null && typeof target.workspace_root !== "string") return undefined
    return { id: target.id, workspace_root: target.workspace_root || null, updated_at: target.updated_at }
  }

  /** Private local-work policy snapshot; never seeds get()/list() runtime state. */
  desktopLocalWorkSnapshot(threadId: string): { id: string; workspace_root: string | null; updated_at: string; title: string; policy: ExecutionPolicy | null; role: string | null; allowed: boolean } | undefined {
    const workspace = this.desktopWorkspaceSnapshot(threadId)
    if (!workspace) return undefined
    const target = this.index.threads.find(t => t.id === threadId)!
    if (target.execution_policy != null && !isExecutionPolicy(target.execution_policy) || target.agent_role != null && !["normal","orchestrator","worker"].includes(target.agent_role)) return undefined
    return { ...workspace, title: typeof target.alias === "string" ? target.alias : "", policy: target.execution_policy ?? null, role: target.agent_role ?? null, allowed: target.agent_role !== "worker" && target.execution_policy !== "plan_readonly" }
  }

  /** Conditional target-only workspace write; input is private actor state, not renderer data. */
  updateDesktopWorkspace(expected: { id: string; workspace_root: string | null; updated_at: string }, root: string, current: () => boolean) {
    const fresh = this.desktopWorkspaceSnapshot(expected.id)
    if (!fresh || fresh.workspace_root !== expected.workspace_root || fresh.updated_at !== expected.updated_at || !current()) return undefined
    const target = this.index.threads.find(t => t.id === expected.id)!
    const previous = Object.getOwnPropertyDescriptors(target)
    try {
      if (!current()) return undefined
      this.update(expected.id, { workspace_root: root })
      return this.desktopWorkspaceSnapshot(expected.id)
    } catch (error) {
      for (const key of Object.keys(target)) if (!Object.prototype.hasOwnProperty.call(previous,key)) delete (target as any)[key]
      Object.defineProperties(target,previous)
      throw error
    }
  }

  /** Native metadata only. No await between the target snapshot and persistence;
   * a failed write restores this target, never the index or other conversations. */
  updateDesktopMetadata(threadId: string, raw: unknown): Thread | undefined {
    if (!ThreadManager.isSafeThreadId(threadId)) return undefined
    const updates = summonerThreadMetadata(raw)
    const target = this.index.threads.find(t => t.id === threadId)
    if (!target || this.isTrashed(target)) return undefined
    const previous = Object.getOwnPropertyDescriptors(target)
    try { return this.update(threadId, updates) }
    catch (error) {
      // update() can also seed target run_progress or merge peer metadata.
      for (const key of Object.keys(target)) if (!Object.prototype.hasOwnProperty.call(previous, key)) delete (target as any)[key]
      Object.defineProperties(target, previous)
      throw error
    }
  }

  setWorkerEffects(threadId: string, effects: WorkerEffects): void {
    if (effects.thread_id !== threadId) throw new Error("Worker execution changed before tool receipt")
    this.setWorkerEffectsBatch([effects])
  }

  /** Publish every correction together, after checking each prior receipt against the durable index. */
  setWorkerEffectsBatch(effects: readonly WorkerEffects[]): void {
    if (!effects.length) return
    const byId = new Map(effects.map(effect => [effect.thread_id, effect]))
    if (byId.size !== effects.length) throw new Error("Duplicate worker effect correction")
    const writes = new Map<string, { previous: Thread; effects: WorkerEffects }>()
    for (const worker of this.index.threads) {
      const effect = byId.get(worker.id)
      if (!effect) continue
      if (worker.agent_role !== "worker" || (worker.last_run_execution_id ?? "") !== effect.execution_id) {
        throw new Error("Worker execution changed before tool receipt")
      }
      writes.set(worker.id, { previous: worker, effects: effect })
    }
    if (writes.size !== byId.size) throw new Error("Worker execution changed before tool receipt")
    this.saveIndex(this.index.threads, writes)
  }

  update(threadId: string, updates: Partial<Thread>): Thread | undefined {
    if (Object.hasOwn(updates, "archived_at")) throw new Error("Archive metadata requires its current native snapshot")
    if (Object.prototype.hasOwnProperty.call(updates, "project_id") || Object.prototype.hasOwnProperty.call(updates, "project_metadata_unavailable")) {
      throw new Error("Project membership is owned by ProjectStore; use thread.project.set")
    }
    const thread = this.index.threads.find(t => t.id === threadId)
    if (!thread) return undefined
    if (thread.agent_role === "worker" && Object.hasOwn(updates, "last_run_execution_id")) {
      const next = { ...thread }
      this.applyThreadUpdates(next, updates)
      this.saveIndex(this.index.threads.map(t => t === thread ? next : t))
      Object.assign(thread, next)
      return next
    }
    this.applyThreadUpdates(thread, updates)
    this.saveIndex()
    return thread
  }

  private applyThreadUpdates(thread: Thread, updates: Partial<Thread>): void {
    // Validate config_override if being updated
    if (updates.config_override !== undefined) {
      const validation = validateConfigOverride(updates.config_override)
      if (!validation.valid) {
        throw new Error(`Invalid config_override: ${validation.error}`)
      }
      updates = { ...updates, config_override: validation.sanitized }
    }
    // Digest is optional rebuildable index metadata
    if (updates.digest !== undefined) {
      if (updates.digest === null) {
        // ok — clear
      } else {
        const sanitized = sanitizeDigest(updates.digest)
        if (!sanitized) {
          throw new Error("Invalid digest payload")
        }
        updates = { ...updates, digest: sanitized }
      }
    }
    // Runtime context budget (M1/M2) — separate from digest
    if (updates.runtime_context_budget !== undefined) {
      if (updates.runtime_context_budget === null) {
        // ok — clear
      } else {
        const sanitized = sanitizeRuntimeContextBudget(updates.runtime_context_budget)
        if (!sanitized) {
          throw new Error("Invalid runtime_context_budget payload")
        }
        updates = { ...updates, runtime_context_budget: sanitized }
      }
    }
    // L0 RunProgress — cap 8×120; model_draft done forced false
    if (updates.run_progress !== undefined) {
      if (updates.run_progress === null) {
        // ok — clear
      } else {
        updates = { ...updates, run_progress: sanitizeRunProgress(updates.run_progress) }
      }
    }
    // L-2 (#388) loop kernel state — sanitize; null = clear
    if (updates.loop_state !== undefined) {
      if (updates.loop_state === null) {
        // ok — clear
      } else {
        const sanitized = sanitizeLoopState(updates.loop_state)
        if (!sanitized) {
          throw new Error("Invalid loop_state payload")
        }
        updates = { ...updates, loop_state: sanitized }
      }
    }
    if (updates.alias !== undefined) {
      updates = { ...updates, alias: this.sanitizeAlias(String(updates.alias)) }
    }
    if (updates.user_tags !== undefined) {
      updates = { ...updates, user_tags: sanitizeUserTags(updates.user_tags) }
    }
    if (updates.topic_folder !== undefined) {
      updates = { ...updates, topic_folder: sanitizeTopicFolder(updates.topic_folder) }
    }
    // Validate skill_selection_mode if being updated
    if (updates.skill_selection_mode !== undefined) {
      const validModes = ["auto", "all", "manual"]
      if (!validModes.includes(updates.skill_selection_mode)) {
        throw new Error(`Invalid skill_selection_mode: ${updates.skill_selection_mode}. Must be one of ${validModes.join(", ")}`)
      }
    }
    // Validate knowledge_selection_mode if being updated
    if (updates.knowledge_selection_mode !== undefined) {
      const validModes = ["auto", "all", "manual"]
      if (!validModes.includes(updates.knowledge_selection_mode)) {
        throw new Error(`Invalid knowledge_selection_mode: ${updates.knowledge_selection_mode}. Must be one of ${validModes.join(", ")}`)
      }
    }
    // Validate knowledge_smart_match if being updated (undefined = true)
    if (updates.knowledge_smart_match !== undefined && typeof updates.knowledge_smart_match !== "boolean") {
      throw new Error("knowledge_smart_match must be a boolean")
    }
    // Validate knowledge_route_by_group if being updated (undefined = false)
    if (updates.knowledge_route_by_group !== undefined && typeof updates.knowledge_route_by_group !== "boolean") {
      throw new Error("knowledge_route_by_group must be a boolean")
    }
    if (updates.active_knowledge_ids !== undefined) {
      if (
        !Array.isArray(updates.active_knowledge_ids) ||
        !updates.active_knowledge_ids.every((s: any) => typeof s === "string")
      ) {
        throw new Error("active_knowledge_ids must be an array of strings")
      }
    }
    // Audit item 7: validate mcp_selection_mode + active_mcp_server_ids shape
    if (updates.mcp_selection_mode !== undefined) {
      const validMcpModes = ["auto", "all", "manual"]
      if (!validMcpModes.includes(updates.mcp_selection_mode)) {
        throw new Error(`Invalid mcp_selection_mode: ${updates.mcp_selection_mode}. Must be one of ${validMcpModes.join(", ")}`)
      }
    }
    if (updates.active_mcp_server_ids !== undefined) {
      if (!Array.isArray(updates.active_mcp_server_ids) ||
          !updates.active_mcp_server_ids.every((id: any) => typeof id === "string")) {
        throw new Error("active_mcp_server_ids must be an array of strings")
      }
    }
    // ADR-016: workers must never host mission_board
    if (updates.mission_board !== undefined && updates.mission_board !== null) {
      const role = updates.agent_role ?? thread.agent_role
      if (role === "worker") {
        throw new Error("workers cannot host mission_board (ADR-016)")
      }
    }
    if (updates.board_mode !== undefined && typeof updates.board_mode !== "boolean") {
      throw new Error("board_mode must be a boolean")
    }
    // #327: shape-gate the cap here, but writes are user_gesture-only via the
    // dedicated wire message (message-router); generic thread.update callers
    // never legitimately pass this key.
    if (
      updates.execution_policy !== undefined &&
      updates.execution_policy !== null &&
      !isExecutionPolicy(updates.execution_policy)
    ) {
      throw new Error("execution_policy must be \"default\" or \"plan_readonly\"")
    }
    const { last_message_at: _ignoredListClock, ...safeUpdates } = updates
    if (["mcp_selection_mode", "active_mcp_server_ids", "agent_role", "parent_thread_id"].some(key => Object.hasOwn(safeUpdates, key))) {
      this.mcpObservationOwners.set(thread, Object.freeze({}))
    }
    if (["agent_role", "parent_thread_id", "execution_policy", "config_override"].some(key => Object.hasOwn(safeUpdates, key))) this.computerReadOwners.delete(thread)
    Object.assign(thread, safeUpdates, { updated_at: monotonicTimestamp() })
    // Tri-state run_progress: undefined = never set (initial seed from
    // handoff.open_todos fires here); null = explicit clear, sticky — never
    // reseeded by this or any unrelated update; value = caller-set, kept.
    if (thread.run_progress === undefined) {
      const seeded = seedRunProgress(thread)
      if (seeded.items.length > 0) {
        thread.run_progress = seeded
      }
    }
  }

  /**
   * Atomic Mission Pack apply/restore: validate then single index mutation.
   * On validation failure, thread is unchanged.
   */
  applyPackPatch(
    threadId: string,
    patch: {
      mission_pack_id: string | null
      mission_pack_snapshot: ThreadPackSnapshot | null
      tool_whitelist: string[] | null
      active_skill_ids: string[]
      active_knowledge_ids?: string[]
      skill_selection_mode?: "auto" | "all" | "manual"
      knowledge_selection_mode?: "auto" | "all" | "manual"
      knowledge_smart_match?: boolean
      mcp_selection_mode?: "auto" | "all" | "manual"
      active_mcp_server_ids?: string[]
      system_prompt_append: string | null
      workspace_root?: string | null
      /** ADR-016: pack board_mode enable (only set when pack declares it). */
      board_mode?: boolean
      /** Product B: global Trust snapshot for restore on unapply */
      mission_pack_trust_snapshot?: Record<string, unknown> | null
    },
  ): Thread {
    const thread = this.index.threads.find((t) => t.id === threadId)
    if (!thread) throw new Error(`Thread not found: ${threadId}`)

    if (!Array.isArray(patch.active_skill_ids) || !patch.active_skill_ids.every((s) => typeof s === "string")) {
      throw new Error("active_skill_ids must be an array of strings")
    }
    if (
      patch.active_knowledge_ids !== undefined &&
      (!Array.isArray(patch.active_knowledge_ids) ||
        !patch.active_knowledge_ids.every((s) => typeof s === "string"))
    ) {
      throw new Error("active_knowledge_ids must be an array of strings")
    }
    if (patch.tool_whitelist !== null) {
      if (!Array.isArray(patch.tool_whitelist) || !patch.tool_whitelist.every((s) => typeof s === "string")) {
        throw new Error("tool_whitelist must be null or string[]")
      }
    }
    const validModes = ["auto", "all", "manual"]
    if (patch.skill_selection_mode !== undefined && !validModes.includes(patch.skill_selection_mode)) {
      throw new Error(`Invalid skill_selection_mode: ${patch.skill_selection_mode}`)
    }
    if (patch.knowledge_selection_mode !== undefined && !validModes.includes(patch.knowledge_selection_mode)) {
      throw new Error(`Invalid knowledge_selection_mode: ${patch.knowledge_selection_mode}`)
    }
    if (patch.knowledge_smart_match !== undefined && typeof patch.knowledge_smart_match !== "boolean") {
      throw new Error(`Invalid knowledge_smart_match: ${patch.knowledge_smart_match}`)
    }
    if (patch.mcp_selection_mode !== undefined && !validModes.includes(patch.mcp_selection_mode)) {
      throw new Error(`Invalid mcp_selection_mode: ${patch.mcp_selection_mode}`)
    }
    if (
      patch.active_mcp_server_ids !== undefined &&
      (!Array.isArray(patch.active_mcp_server_ids) ||
        !patch.active_mcp_server_ids.every((id) => typeof id === "string"))
    ) {
      throw new Error("active_mcp_server_ids must be an array of strings")
    }

    const nextOverride = { ...(thread.config_override || {}) }
    if (patch.system_prompt_append === null) {
      delete nextOverride.system_prompt_append
    } else {
      nextOverride.system_prompt_append = patch.system_prompt_append
    }
    const validation = validateConfigOverride(nextOverride)
    if (!validation.valid) {
      throw new Error(`Invalid config_override: ${validation.error}`)
    }

    // Commit only after all validation succeeds
    // Retire before the first write, including the existing late-validation failure path.
    this.computerReadOwners.delete(thread)
    thread.mission_pack_id = patch.mission_pack_id
    thread.mission_pack_snapshot = patch.mission_pack_snapshot
    thread.tool_whitelist = patch.tool_whitelist
    thread.active_skill_ids = [...patch.active_skill_ids]
    if (patch.active_knowledge_ids !== undefined) {
      thread.active_knowledge_ids = [...patch.active_knowledge_ids]
    }
    if (patch.skill_selection_mode !== undefined) thread.skill_selection_mode = patch.skill_selection_mode
    if (patch.knowledge_selection_mode !== undefined) {
      thread.knowledge_selection_mode = patch.knowledge_selection_mode
    }
    if (patch.knowledge_smart_match !== undefined) {
      thread.knowledge_smart_match = patch.knowledge_smart_match
    }
    if (patch.mcp_selection_mode !== undefined || patch.active_mcp_server_ids !== undefined) {
      this.mcpObservationOwners.set(thread, Object.freeze({}))
    }
    if (patch.mcp_selection_mode !== undefined) thread.mcp_selection_mode = patch.mcp_selection_mode
    if (patch.active_mcp_server_ids !== undefined) {
      thread.active_mcp_server_ids = [...patch.active_mcp_server_ids]
    }
    if (patch.workspace_root !== undefined) thread.workspace_root = patch.workspace_root
    // ADR-016: pack board_mode — only enable when pack declares true; uninstall clears via explicit false
    if (patch.board_mode !== undefined) {
      if (typeof patch.board_mode !== "boolean") {
        throw new Error("board_mode must be a boolean")
      }
      thread.board_mode = patch.board_mode
    }
    if (patch.mission_pack_trust_snapshot !== undefined) {
      thread.mission_pack_trust_snapshot = patch.mission_pack_trust_snapshot
    }
    if (patch.mission_pack_id === null) {
      thread.mission_pack_trust_snapshot = null
    }
    thread.config_override = validation.sanitized
    thread.updated_at = monotonicTimestamp()
    this.saveIndex()
    return thread
  }

  // --- Messages ---

  /** Unlike legacy getMessages, a failed read is never a successful empty history. */
  readDesktopDialog(threadId: string): DesktopDialogHistory {
    let fd: number | undefined
    try {
      if (!ThreadManager.isSafeThreadId(threadId)) throw Error()
      // Do not call get(): that compatibility getter can seed runtime metadata.
      const thread = this.index.threads.find(t => t.id === threadId)
      if (!thread || thread.trashed_at || typeof thread.alias !== "string") throw Error()
      const file = this.threadFilePath(threadId), before = fs.lstatSync(file, { bigint: true })
      if (!before.isFile() || before.isSymbolicLink()) throw Error()
      fd = fs.openSync(file, "r")
      const opened = fs.fstatSync(fd, { bigint: true })
      if (!opened.isFile() || opened.dev !== before.dev || opened.ino !== before.ino) throw Error()
      const data: unknown = JSON.parse(fs.readFileSync(fd, "utf8"))
      if (!data || typeof data !== "object" || Array.isArray(data) || !Array.isArray((data as any).messages)) throw Error()
      const rows: unknown[] = (data as any).messages
      if (rows.length > MAX_MESSAGES_PER_THREAD) throw Error()
      const messages: DesktopDialogHistory["messages"] = [], ids = new Set<string>()
      let hidden = 0
      for (const value of rows) {
        if (!value || typeof value !== "object" || Array.isArray(value)) throw Error()
        const row = value as Record<string, unknown>
        if (row.thread_id !== threadId || typeof row.id !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/.test(row.id)
          || redactSecrets(row.id).hits || ids.has(row.id) || typeof row.content !== "string"
          || typeof row.created_at !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(row.created_at)
          || !Number.isFinite(Date.parse(row.created_at)) || new Date(row.created_at).toISOString() !== row.created_at) throw Error()
        ids.add(row.id)
        if (row.role === "tool" || row.role === "system") { hidden++; continue }
        if (row.role !== "user" && row.role !== "assistant") throw Error()
        messages.push({ id: row.id, role: row.role, content: redactSecrets(row.content).text, created_at: row.created_at })
      }
      return { thread_id: threadId, title: redactSecrets(thread.alias || threadId).text, messages, hidden_messages: hidden }
    } catch {
      // No filesystem path, malformed transcript, secret or underlying cause crosses native DTOs.
      throw new Error("DESKTOP_HISTORY_UNAVAILABLE")
    } finally {
      if (fd !== undefined) { try { fs.closeSync(fd) } catch { /* read-only descriptor cleanup */ } }
    }
  }

  /** Durable consumers need to distinguish a verified empty transcript from a failed read. */
  readThreadHistory(threadId: string): { ok: true; messages: Message[] } | { ok: false; reason: "missing" | "unreadable" | "corrupt" } {
    if (!ThreadManager.isSafeThreadId(threadId)) return { ok: false, reason: "unreadable" }
    let raw: string
    try {
      raw = fs.readFileSync(this.threadFilePath(threadId), "utf-8")
    } catch (error) {
      return { ok: false, reason: (error as NodeJS.ErrnoException).code === "ENOENT" ? "missing" : "unreadable" }
    }
    try {
      const data = JSON.parse(raw)
      const ids = new Set<string>()
      if (!Array.isArray(data?.messages) || !data.messages.every((m: Message) => {
        if (!m || m.thread_id !== threadId || typeof m.id !== "string" || !m.id || ids.has(m.id) ||
            !["assistant", "user", "system", "tool"].includes(m.role) || typeof m.content !== "string" ||
            typeof m.created_at !== "string" || (m.execution_id !== undefined && typeof m.execution_id !== "string")) return false
        ids.add(m.id)
        return true
      })) return { ok: false, reason: "corrupt" }
      return { ok: true, messages: data.messages }
    } catch {
      return { ok: false, reason: "corrupt" }
    }
  }

  getMessages(threadId: string): Message[] {
    if (!ThreadManager.isSafeThreadId(threadId)) return []
    try {
      const raw = fs.readFileSync(this.threadFilePath(threadId), "utf-8")
      const data = JSON.parse(raw)
      return data.messages || []
    } catch {
      return []
    }
  }

  private prepareMessage(threadId: string, message: Omit<Message, "id" | "created_at"> & { id?: string }): Message {
    const requested = typeof message.id === "string" ? message.id : ""
    const id = /^[a-zA-Z0-9_-]{1,128}$/.test(requested)
      ? requested
      : `${threadId}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
    const msg: Message = {
      ...message,
      id,
      created_at: monotonicTimestamp(),
    }
    if (Array.isArray(msg.attachments) && msg.attachments.length > 0) {
      msg.attachments = stampAttachments(msg.id, msg.attachments)
      if (msg.attachments.length === 0) delete msg.attachments
    } else {
      delete msg.attachments
    }
    return msg
  }

  addMessage(threadId: string, message: Omit<Message, "id" | "created_at"> & { id?: string }): Message {
    return this.insertMessageAt(threadId, Number.MAX_SAFE_INTEGER, message)
  }

  /** Clear derived UI data before replacing a source. A crash may discard a cache, never resurrect it. */
  private invalidateChangedSummary(threadId: string, remaining: Message[]): void {
    const thread = this.index.threads.find(t => t.id === threadId)
    const meta = thread?.runtime_context_budget
    if (!thread || !meta) return
    if (meta.source && summarySource(remaining, meta.source.count)?.sha256 === meta.source.sha256) return
    const previousProgress = thread.run_progress
    thread.runtime_context_budget = null
    if (thread.run_progress?.items.some(item => item.source === "seed")) {
      thread.run_progress = { items: thread.run_progress.items.filter(item => item.source !== "seed") }
    }
    try {
      this.saveIndex()
    } catch (error) {
      thread.runtime_context_budget = meta
      thread.run_progress = previousProgress
      throw error
    }
  }

  /** Insert a message at `index` (clamped to [0, length]). addMessage is append. */
  insertMessageAt(
    threadId: string,
    index: number,
    message: Omit<Message, "id" | "created_at"> & { id?: string },
  ): Message {
    this.assertSafeThreadId(threadId)
    if (this.indexReadFailed) throw new Error("Thread index unavailable; reopen before writing")
    const msg = this.prepareMessage(threadId, message)

    const filePath = this.threadFilePath(threadId)
    let data: { messages: Message[] }
    try {
      const raw = fs.readFileSync(filePath, "utf-8")
      data = JSON.parse(raw)
      if (!Array.isArray(data?.messages)) throw new Error("Invalid thread history")
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
      data = { messages: [] }
    }

    const at = Math.max(0, Math.min(index, data.messages.length))
    // Capture append-ness BEFORE splice+trim. After the 1000-cap trim,
    // `at === data.messages.length - 1` is permanently false (at=1000, length-1=999)
    // and latest_tool would freeze — Kimi #502 E MAJOR.
    const isAppend = at === data.messages.length
    data.messages.splice(at, 0, msg)

    let dropped: Message[] = []
    if (data.messages.length > MAX_MESSAGES_PER_THREAD) {
      const kept = trimMessagesTurnSafe(data.messages, MAX_MESSAGES_PER_THREAD)
      dropped = data.messages.slice(0, data.messages.length - kept.length)
      data.messages = kept
      if (!_capWarnedThreads.has(threadId)) {
        _capWarnedThreads.add(threadId)
        console.warn(`[Thread ${threadId}] Message cap reached, trimmed oldest messages`)
      }
    }

    if (!isAppend || dropped.length) this.invalidateChangedSummary(threadId, data.messages)
    atomicWriteJSON(filePath, data)
    if (dropped.length) {
      for (const row of dropped) this.forgetLiveRow(threadId, row.id)
      deleteSidecarsForMessages(threadId, dropped)
    }

    const thread = this.index.threads.find(t => t.id === threadId)
    if (thread) {
      thread.updated_at = monotonicTimestamp()
      const lastCreated = data.messages[data.messages.length - 1]?.created_at
      if (typeof lastCreated === "string" && lastCreated) {
        thread.last_message_at = lastCreated
      }
      // #502 E: stamp fleet Glance fields on the write path so the 4s
      // snapshot tick reads thread metadata only — never transcript files.
      // brief: first user ask only. latest_tool: appends only — a historical
      // insert (branch/fork repair) must not masquerade as the newest tool.
      if (!thread.brief && msg.role === "user") {
        const preview = firstUserPreviewFromMessages([msg], 160)
        if (preview) thread.brief = preview
      }
      if (isAppend) {
        const stamped = toolNameFromMessage(msg as never)
        if (stamped) thread.latest_tool = stamped
      }
      const completed = acknowledgedWorkerEffects(thread, data.messages, msg)
      if (completed) {
        this.saveIndex(this.index.threads, new Map([[threadId, {
          previous: thread,
          effects: completed,
          appended: { updated_at: thread.updated_at, last_message_at: thread.last_message_at, latest_tool: thread.latest_tool },
        }]]))
      } else {
        this.saveIndex()
      }
    }

    return msg
  }

  updateMessage(threadId: string, messageId: string, updates: Partial<Message>): boolean {
    if (!ThreadManager.isSafeThreadId(threadId)) return false
    const filePath = this.threadFilePath(threadId)
    try {
      const raw = fs.readFileSync(filePath, "utf-8")
      const data = JSON.parse(raw)
      const msg = data.messages.find((m: Message) => m.id === messageId)
      if (!msg) return false
      Object.assign(msg, updates)
      this.invalidateChangedSummary(threadId, data.messages)
      atomicWriteJSON(filePath, data)
      this.forgetLiveRow(threadId, messageId)
      if (updates.effect_receipt === "acknowledged") {
        const thread = this.get(threadId)
        const completed = thread && acknowledgedWorkerEffects(thread, data.messages, msg)
        if (completed) this.setWorkerEffects(threadId, completed)
      }
      return true
    } catch { return false }
  }

  // ---- #504 live mirror (see field comment) ----

  private forgetLiveRow(threadId: string, messageId: string): void {
    const mirror = this.liveMirrors.get(threadId)
    mirror?.toolResults.delete(messageId)
    mirror?.assistantToolCalls.delete(messageId)
  }

  rememberLiveToolResult(threadId: string, messageId: string, entry: LiveToolResult): void {
    if (!messageId || !entry.tool_call_id) return
    const mirror = this.liveMirrorFor(threadId)
    if (!mirror) return
    mirror.toolResults.set(messageId, entry)
    evictOldest(mirror.toolResults, LIVE_MIRROR_MAX_TOOL_RESULTS)
  }

  /** Full assistant tool_calls keyed by the persisted assistant message id. */
  rememberLiveAssistantToolCalls(
    threadId: string,
    assistantMessageId: string,
    calls: Array<{ id: string; name: string; arguments: string }>,
  ): void {
    if (!assistantMessageId || calls.length === 0) return
    const mirror = this.liveMirrorFor(threadId)
    if (!mirror) return
    mirror.assistantToolCalls.set(assistantMessageId, calls)
    evictOldest(mirror.assistantToolCalls, LIVE_MIRROR_MAX_ASSISTANT_ROWS)
  }

  getLiveMirror(threadId: string): LiveThreadMirror | undefined {
    return this.liveMirrors.get(threadId)
  }

  rememberPromptSetup(threadId: string, setup: NonNullable<LiveThreadMirror["lastSetup"]>): void {
    const mirror = this.liveMirrorFor(threadId)
    if (mirror) mirror.lastSetup = setup
  }

  rememberSummary(threadId: string, memo: SummaryMemo): void {
    const mirror = this.liveMirrorFor(threadId)
    if (mirror) mirror.lastSummary = memo
  }

  clearLiveMirror(threadId: string): void {
    const mirror = this.liveMirrors.get(threadId)
    if (mirror) {
      delete mirror.lastSetup
      delete mirror.lastSummary
    }
    mirror?.toolResults.clear()
    mirror?.assistantToolCalls.clear()
    this.liveMirrors.delete(threadId)
  }

  private liveMirrorFor(threadId: string): LiveThreadMirror | undefined {
    if (!this.index.threads.some(t => t.id === threadId && !t.trashed_at)) return undefined
    let mirror = this.liveMirrors.get(threadId)
    if (!mirror) {
      // Bound the number of mirrored threads (long sessions churn threads);
      // dropping the oldest entry only degrades rebuild fidelity to disk stubs.
      mirror = { toolResults: new Map(), assistantToolCalls: new Map() }
      this.liveMirrors.set(threadId, mirror)
      evictOldest(this.liveMirrors, LIVE_MIRROR_MAX_THREADS)
    }
    return mirror
  }

  /**
   * Check if a tool is in the thread's whitelist.
   * Returns true if whitelist is null (no restriction) or tool is listed.
   * C6 multi-adv: workers re-enforce WORKER_HARD_DENY at runtime (not only spawn-time).
   */
  /**
   * @param opts.cruiseOpen — test override for three-flag cruise (default: live config).
   */
  isToolAllowed(
    threadId: string,
    toolName: string,
    opts?: { cruiseOpen?: boolean },
  ): boolean {
    const thread = this.get(threadId)
    return !!thread && this.toolAllowedFor(thread, toolName, opts?.cruiseOpen ?? isFullAutonomyCruiseOpen())
  }

  /** One synchronous declaration pass. Never cache these decisions for a
   * later request, confirmation or execution. */
  allowedToolNames(threadId: string, names: Iterable<string>): Set<string> {
    const thread = this.get(threadId)
    const allowed = new Set<string>()
    if (!thread || thread.trashed_at) return allowed
    const cruise = isFullAutonomyCruiseOpen()
    const parent = thread.agent_role === "worker" && thread.parent_thread_id && thread.orchestrator_run_id
      ? liveWorkerParent(this, thread) ?? null : null
    for (const name of names) if (this.toolAllowedFor(thread, name, cruise, parent)) allowed.add(name)
    return allowed
  }

  private toolAllowedFor(thread: Thread, toolName: string, cruise: boolean, checkedParent?: Thread | null): boolean {
    // C6: worker hard-deny always applies, even if whitelist was elevated via thread.update
    if (thread.agent_role === "worker") {
      try {
        // Lazy require avoids circular import with orchestrator at module load
        const { WORKER_HARD_DENY } = require("../orchestrator/constants") as typeof import("../orchestrator/constants")
        if (WORKER_HARD_DENY.has(toolName)) return false
      } catch {
        /* if constants fail to load, fail closed for known host/shell names */
        if (
          toolName === "shell_exec" ||
          toolName === "netsec_port_scan" ||
          toolName === "host_computer" ||
          toolName === "host_write" ||
          toolName === "spawn_worker" ||
          toolName === "spawn_expert_team" ||
          toolName === "propose_expert_team"
        ) {
          return false
        }
      }
      // Workers never get cruise-expanded surface (spawn whitelist + HARD_DENY stay).
      if (thread.parent_thread_id && thread.orchestrator_run_id) {
        const parent = checkedParent === undefined ? liveWorkerParent(this, thread) : checkedParent
        if (!parent || workerWhitelistAllows(thread.worker_tool_denials ?? [], toolName)) return false
        const parentWhitelist = workerParentCapabilityWhitelist(parent)
        if (parentWhitelist !== null && !workerWhitelistAllows(parentWhitelist, toolName)) return false
      }
    } else if (cruise) {
      // Product: three-flag full-autonomy cruise expands tool surface for normal
      // threads immediately (scene tool_whitelist still stored, but does not block).
      // L2 skip is separate (same flags); users arm cruise expecting tools to work
      // on the *current* chat without recreating the thread.
      return true
    }
    if (thread.tool_whitelist === null) return true
    if (thread.agent_role === "orchestrator" && toolName === "worker_release") {
      const { ORCHESTRATOR_TOOL_ALLOWLIST } = require("../orchestrator/constants") as typeof import("../orchestrator/constants")
      const previousDefault = ORCHESTRATOR_TOOL_ALLOWLIST.filter(tool => tool !== "worker_release")
      if (thread.tool_whitelist.length === previousDefault.length &&
          previousDefault.every(tool => thread.tool_whitelist!.includes(tool))) return true
    }
    // P1 / D8 revise: pack tool_whitelist constrains MCP too.
    // Allow mcp tools only when whitelist includes:
    //   - exact tool name, or
    //   - "mcp__*" (all MCP), or
    //   - "mcp__<server>__*" for that server (plus known aliases, e.g. fs ↔ filesystem), or
    //   - meta tools listed explicitly
    if (
      toolName.startsWith("mcp__") ||
      toolName === "mcp_list_resources" ||
      toolName === "mcp_read_resource" ||
      toolName === "mcp_get_prompt"
    ) {
      return isMcpToolAllowedByWhitelist(thread.tool_whitelist, toolName)
    }
    return thread.tool_whitelist.includes(toolName)
  }

  /** Delete messages from a given message onwards (inclusive). */
  deleteMessagesFrom(threadId: string, messageId: string): boolean {
    if (!ThreadManager.isSafeThreadId(threadId)) return false
    const filePath = this.threadFilePath(threadId)
    try {
      const raw = fs.readFileSync(filePath, "utf-8")
      const data = JSON.parse(raw)
      const messages: Message[] = data.messages || []
      const idx = messages.findIndex(m => m.id === messageId)
      if (idx < 0) return false
      const removed = messages.slice(idx)
      data.messages = messages.slice(0, idx)
      this.invalidateChangedSummary(threadId, data.messages)
      atomicWriteJSON(filePath, data)
      for (const row of removed) this.forgetLiveRow(threadId, row.id)
      deleteSidecarsForMessages(threadId, removed)
      return true
    } catch {
      return false
    }
  }

  /**
   * Hydrate helper (Task 6): load sidecar bytes from companion-chosen name
   * (`${msgId}-${n}.${ext}`). Never follows `att.rel` as a path.
   */
  readImageAttachment(threadId: string, att: ImageAttachmentMeta): Buffer | null {
    if (!ThreadManager.isSafeThreadId(threadId)) return null
    return readImageAttachmentBytes(threadId, att)
  }
}
