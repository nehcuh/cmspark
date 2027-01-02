import { llmProtocol, sameModelEndpoint, NEW_ENDPOINT_KEY } from "../llm/protocol"
import { isMaskedApiKey, type LlmConfig } from "../config"
import { buildContextRefsSystemSegment, type ContextRefInput } from "../threads/context-refs"
import { extractThreadDigestQueued, isDigestStale } from "../threads/digest"
import type { SkillEngine } from "../skills/skill-engine"
import type { ChatContextOptions } from "../llm/chat-context"
import type { ThreadManager } from "../threads/thread-manager"

export type ChatEntryMode = "chat" | "upload" | "regenerate"

export type ChatThreadGateResult =
  | { ok: true; thread: NonNullable<ReturnType<ThreadManager["get"]>> }
  | {
      ok: false
      error: string
      response: Record<string, unknown>
    }

const LLM_OVERRIDE_KEYS = [
  "protocol",
  "api_key",
  "base_url",
  "model_name",
  "temperature",
  "context_window",
  "reasoning_effort",
] as const

/**
 * Authoritative pre-dispatch thread gate shared by `chat.create`, `file.upload`,
 * and `chat.regenerate`. Rejects missing, worker-released, soft-deleted, and
 * paused threads consistently BEFORE parsing, vision analysis, or slot work.
 */
export function gateChatThread(
  threadManager: ThreadManager,
  threadId: string,
  mode: ChatEntryMode = "chat",
): ChatThreadGateResult {
  const thr = threadManager.get(threadId)
  if (!thr) {
    if (mode === "upload") {
      return { ok: false, error: "Thread not found", response: { type: "file.upload_error", thread_id: threadId, error: "Thread not found" } }
    }
    if (mode === "regenerate") {
      return { ok: false, error: "Thread not found", response: { type: "error", error: "Thread not found" } }
    }
    return { ok: false, error: "Thread not found", response: { type: "chat.error", thread_id: threadId, error: "Thread not found" } }
  }
  if (thr.worker_released_at) {
    if (mode === "upload") {
      return {
        ok: false,
        error: "WORKER_RELEASED",
        response: { type: "file.upload_error", thread_id: threadId, error: "WORKER_RELEASED", error_code: "WORKER_RELEASED" },
      }
    }
    return {
      ok: false,
      error: "WORKER_RELEASED",
      response: { type: "chat.error", thread_id: threadId, error: "子任务已回收，历史记录仍可查看", error_code: "WORKER_RELEASED" },
    }
  }
  if (thr.trashed_at) {
    return {
      ok: false,
      error: "thread_trashed",
      response: {
        type: mode === "upload" ? "file.upload_error" : "chat.error",
        thread_id: threadId,
        error: "thread_trashed",
        data: { error_code: "thread_trashed" },
      },
    }
  }
  if (thr.paused) {
    return {
      ok: false,
      error: "thread_paused",
      response: {
        type: mode === "upload" ? "file.upload_error" : "chat.error",
        thread_id: threadId,
        error: "thread_paused",
        data: { error_code: "thread_paused" },
      },
    }
  }
  return { ok: true, thread: thr }
}

/**
 * Authoritative 3-tier LLM config merge shared by `chat.create`, `file.upload`,
 * and `chat.regenerate`:
 *   (1) client `llm_override` (when carrying an unmasked `api_key`)
 * > (2) thread `config_override`
 * > (3) global `config.llm`
 */
export function resolveEffectiveLlmConfig(
  globalLlm: LlmConfig,
  threadConfigOverride?: Record<string, unknown> | null,
  msgOverride?: Record<string, unknown> | null,
): LlmConfig {
  const effective: LlmConfig = { ...globalLlm }

  if (threadConfigOverride && typeof threadConfigOverride === "object") {
    for (const [key, val] of Object.entries(threadConfigOverride)) {
      if ((key === "protocol" || Object.hasOwn(effective, key)) && val !== undefined && val !== null) {
        ;(effective as unknown as Record<string, unknown>)[key] = val
      }
    }
  }

  if (msgOverride && typeof msgOverride === "object" && typeof msgOverride.api_key === "string" && msgOverride.api_key && !isMaskedApiKey(msgOverride.api_key)) {
    for (const k of LLM_OVERRIDE_KEYS) {
      if (msgOverride[k] !== undefined && msgOverride[k] !== null) {
        ;(effective as unknown as Record<string, unknown>)[k] = msgOverride[k]
      }
    }
  }

  llmProtocol(effective.protocol)
  if (!sameModelEndpoint(globalLlm.base_url, effective.base_url)) {
    const recipientKey = [msgOverride, threadConfigOverride].some(override =>
      typeof override?.api_key === "string" && !!override.api_key && !isMaskedApiKey(override.api_key)
      && (!override.base_url || sameModelEndpoint(String(override.base_url), effective.base_url)))
    if (globalLlm.api_key && !recipientKey) {
      throw new Error(NEW_ENDPOINT_KEY)
    }
    delete effective.extra_headers
  }
  return effective
}

/** The picker, notification and subsequent context rebuilds share one ranking.
 * Only automatic matches are reusable. Re-read site and active skills when the
 * current tab or selection changes. No prompt or credentials survive the turn. */
export async function resolveTurnSkills(engine: Pick<SkillEngine, "matchSkills" | "resolveSkillIdsForThread">, opts: {
  threadId: string
  mode: "auto" | "all" | "manual"
  message: string
  model: LlmConfig
  hostname?: string
  context?: ChatContextOptions
  signal: AbortSignal
}) {
  const { threadId, mode, message, model, hostname, context, signal } = opts
  if (context?.skill_ids !== undefined) return { ids: context.skill_ids, cachedMatchedIds: [], notice: undefined }
  const matched = mode === "auto" && message && !signal.aborted
    ? await engine.matchSkills(message, signal, model) : []
  const cachedMatchedIds = matched.map(match => match.name)
  const ids = await engine.resolveSkillIdsForThread(threadId, mode, message, hostname,
    cachedMatchedIds, context?.automatic_knowledge !== false, signal)
  const skills = matched.filter(m => m.confidence >= 20)
  const notice = skills.length ? { type: "skill.auto_matched" as const, skills } : undefined
  return { ids, cachedMatchedIds, notice }
}

/**
 * Authoritative `@` thread context-ref resolver shared by `chat.create`,
 * `file.upload`, and `chat.regenerate`.
 */
export function resolveContextRefsSegment(
  rawRefs: unknown,
  deps: {
    threadManager: ThreadManager
    effectiveLLMConfig: LlmConfig
    session?: { broadcast?: (msg: any) => void; sendToExtension?: (msg: any) => void }
  },
): string | undefined {
  if (!Array.isArray(rawRefs) || rawRefs.length === 0) return undefined
  const sources = []
  for (const ref of rawRefs.slice(0, 8) as ContextRefInput[]) {
    if (!ref || ref.type !== "thread" || typeof ref.id !== "string") continue
    if (ref.mode === "full") continue
    const thr = deps.threadManager.get(ref.id)
    if (!thr || thr.trashed_at) continue
    const pair = deps.threadManager.getUserPreviewPair(thr.id, 120)
    sources.push({
      id: thr.id,
      alias: thr.alias,
      digest: thr.digest,
      first_user_preview: pair.first,
      last_user_preview: pair.last,
      titleFromClient: typeof ref.title === "string" ? ref.title : undefined,
    })
    if (!thr.digest || isDigestStale(thr.digest, pair.messages)) {
      void extractThreadDigestQueued({
        threadId: thr.id,
        messages: pair.messages,
        config: deps.effectiveLLMConfig,
        source: "on_at_ref",
      })
        .then((dig) => {
          if (!dig) return
          const next = deps.threadManager.update(thr.id, { digest: dig })
          if (!next) return
          const payload = {
            type: "thread.digest_updated",
            thread_id: thr.id,
            digest: next.digest,
            thread: next,
          }
          deps.session?.broadcast?.(payload)
          deps.session?.sendToExtension?.(payload)
        })
        .catch(() => {
          /* ignore */
        })
    }
  }
  return buildContextRefsSystemSegment(sources) || undefined
}
