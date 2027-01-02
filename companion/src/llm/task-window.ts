import { randomUUID } from "node:crypto"
import { CONFIG_CHANGE_EVENT, configEvents, getConfig, type CompanionConfig } from "../config"
import type { ToolDefinition } from "../bridge/tool-definitions"
import type { SessionCallbacks } from "../message-router"
import type { ToolExecutorFn } from "../server"
import type { ThreadManager } from "../threads/thread-manager"
import { RUN_PROGRESS_PROPOSE_TOOL } from "../threads/run-progress"
import { isMultiAgentThread } from "../orchestrator/constants"
import { resolveEffectiveExecutionPolicy } from "../tool/plan-readonly"

export type TaskWindowRequest = Readonly<{ nonce: string; url: string }>
export const TASK_WINDOW_ERROR = "后台窗口请求已失效，未改为操作当前页面。请重新选择目标。"
const turnTools = new Map([
  ["get_page_text", []],
  ["get_element_info", ["selector", "text", "exact"]],
  ["click", ["selector", "text", "exact"]],
  ["type", ["selector", "text", "exact", "value"]],
  ["select_option", ["selector", "text", "value"]],
  ["wait_for", ["selector", "state", "timeout", "interval"]],
])
const descriptions: Record<string, string> = {
  get_page_text: "读取本次后台页的可见文字和可操作控件标签。控件标签可作为 text 参数。",
  get_element_info: "查看一个可见控件的类型和标签。",
  click: "点击一个可见按钮或同站链接。跳转后停止本轮。",
  type: "填写一个普通文本框，不会使用当前焦点或输入密码、支付和验证信息。",
  select_option: "用选项文字或值选择一项。",
  wait_for: "等待 CSS 选择器对应的控件显示或隐藏。默认等待 5 秒，最长 10 秒。",
}
const turns = new Map<string, TaskWindowTurn>()
const policyKey = (c: CompanionConfig) => JSON.stringify([c.security, c.trusted_domains])

// One terminal frame for the initiating socket only. A downgrade can retire
// the worker before the model or an already-dispatched tool reports a result.
export function taskWindowReceipt(threadId: string, nonce: string, session?: SessionCallbacks) {
  let sent = false
  return {
    completed: false,
    close(completed = false) {
      if (sent || !session?.appsOwnerCurrent?.()) return
      session.sendToExtension({ type: "task.window.finished", thread_id: threadId, nonce, completed })
      sent = true
    },
  }
}
const turnKeys = new Set(["type", "thread_id", "message", "clientMessageId", "task_window", "chat_context"])

export function taskWindowNonce(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value)
}

export function validTaskWindowTurn(m: Record<string, any>): boolean {
  const request = m.task_window
  if (Object.keys(m).some(k => !turnKeys.has(k)) || (m.type !== undefined && m.type !== "chat.create") ||
      !request || typeof request !== "object" || Array.isArray(request) || Object.keys(request).length !== 2 ||
      !taskWindowNonce(request.nonce) || typeof request.url !== "string" || request.url.length > 4096 ||
      typeof m.message !== "string" || !m.message.trim() || typeof m.thread_id !== "string" || !m.thread_id.trim() || m.thread_id.length > 128 ||
      typeof m.clientMessageId !== "string" || !m.clientMessageId || m.clientMessageId.length > 256 ||
      m.chat_context?.include_page !== false || m.chat_context.automatic_knowledge !== false ||
      !Array.isArray(m.chat_context.skill_ids) || m.chat_context.skill_ids.length ||
      Object.keys(m.chat_context).length !== 3) return false
  try {
    const u = new URL(request.url)
    return (u.protocol === "https:" || u.protocol === "http:") && !u.username && !u.password && u.href === request.url
  } catch { return false }
}

function connected(session: SessionCallbacks) {
  return !session.nativeDialog && session.surface === "panel" && !!session.desktopPanelPeer &&
    session.originWs === session.desktopPanelPeer && !!session.requestConfirmation &&
    session.appsOwnerCurrent?.() === true && session.isCurrentSession?.() === true
}

function eligible(tm: ThreadManager, id: string) {
  const t = tm.get(id)
  return t && !t.trashed_at && !t.archived_at && !t.paused && !t.worker_released_at && !t.loop_state && !isMultiAgentThread(t) &&
    resolveEffectiveExecutionPolicy(id, key => tm.get(key)) === "default" ? t : undefined
}

export function taskWindowAvailable(id: string, tm: ThreadManager, session: SessionCallbacks) {
  return !turns.has(id) && connected(session) && !!eligible(tm, id) &&
    tm.isToolAllowed(id, "create_tab") && tm.isToolAllowed(id, "get_page_text")
}
export const hasTaskWindow = (id: string) => turns.has(id)

export function stopTaskWindow(id: string, nonce: unknown, session?: SessionCallbacks) {
  const turn = turns.get(id)
  if (!turn || !session || !connected(session) || !taskWindowNonce(nonce)) return false
  return turn.stop(nonce, session.originWs)
}

/** Created only after the ordinary conversation run claim. The capability
 * lives outside tool arguments and expires with that exact run/connection. */
export class TaskWindowTurn {
  readonly nonce: string
  private readonly url: string
  private readonly created?: string
  private execution?: string
  private page?: number
  private retired = false
  private readonly tools: string | undefined
  private readonly release: () => void
  constructor(
    request: TaskWindowRequest, readonly id: string, private tm: ThreadManager, private session: SessionCallbacks,
    private controller: AbortController, private owns: () => boolean, private close?: () => void,
  ) {
    const owner = tm.get(id)
    this.created = owner?.created_at
    this.tools = JSON.stringify(owner?.tool_whitelist)
    this.nonce = request.nonce
    this.url = request.url
    const initial = getConfig()
    const policy = policyKey(initial)
    let approved = [...(initial.auto_approved_domains ?? [])]
    const check = () => {
      try { this.current() } catch { this.revoke() }
    }
    const securityChanged = (next: CompanionConfig) => {
      try {
        if (policyKey(next) !== policy) return this.revoke()
        const rules = next.auto_approved_domains ?? []
        if (!approved.every((rule, i) => rules[i] === rule)) return this.revoke()
        if (rules.length === approved.length) return
        // The URL gate persists "remember site" synchronously before open()
        // resumes. Only additions for that exact host can keep the gate alive.
        // The gate still requires its own origin-bound answer.
        const host = new URL(this.url).hostname
        if (!this.execution || this.page || !rules.slice(approved.length).every(p => p === host || p === `*.${host}`))
          return this.revoke()
        approved = [...rules]
      } catch { this.revoke() }
    }
    const unwatch = tm.observeThreadAccess(check)
    configEvents.on(CONFIG_CHANGE_EVENT, securityChanged)
    controller.signal.addEventListener("abort", this.revoke, { once: true })
    this.release = () => {
      unwatch()
      configEvents.off(CONFIG_CHANGE_EVENT, securityChanged)
      controller.signal.removeEventListener("abort", this.revoke)
    }
    turns.set(id, this)
  }

  private revoke = () => {
    if (this.retired) return
    this.retired = true
    // Cancel this turn's pending URL confirmation before it can be answered.
    // Once open, preserve the streaming path's single task-window error.
    if (!this.page && !this.controller.signal.aborted) this.controller.abort()
    // A send failure must not roll back a policy update. The router's
    // finally block retries the same receipt if the socket is still current.
    try { this.close?.() } catch { /* no other connection is eligible */ }
  }

  current = () => {
    if (this.retired) return false
    const owner = eligible(this.tm, this.id)
    if (!owner || !this.created || owner.created_at !== this.created || this.controller.signal.aborted ||
        JSON.stringify(owner.tool_whitelist) !== this.tools ||
        !this.owns() || !connected(this.session) || turns.get(this.id) !== this ||
        this.execution && owner.last_run_execution_id !== this.execution) {
      this.revoke()
      return false
    }
    return true
  }

  assertCurrent = () => {
    if (!this.current()) throw new Error(TASK_WINDOW_ERROR)
  }

  stop(nonce: string, peer: unknown) {
    if (nonce !== this.nonce || peer !== this.session.originWs || !this.owns() || turns.get(this.id) !== this) return false
    this.controller.abort()
    this.revoke()
    return true
  }

  finish() {
    this.release()
    this.retired = true
    if (turns.get(this.id) === this) turns.delete(this.id)
  }

  offered(name: string) {
    return name === RUN_PROGRESS_PROPOSE_TOOL || turnTools.has(name)
  }

  /** Project the existing catalog without offering the normal tool's active
   * focus, navigation, snapshot, or tab options. The shared Zod schemas still
   * validate the bound parameters after target selection. */
  definitions(catalog: ToolDefinition[]): ToolDefinition[] {
    return catalog.filter(t => this.offered(t.function.name)).map(t => {
      const { name, parameters } = t.function
      if (name === RUN_PROGRESS_PROPOSE_TOOL) return t
      const keys = turnTools.get(name)!
      const properties: typeof parameters.properties = {}
      for (const [key, prop] of Object.entries(parameters.properties)) {
        if (!keys.includes(key) || key === "exact") continue
        if (key === "selector") properties[key] = { ...prop, description: "CSS 选择器" }
        else if (key === "text") properties[key] = { ...prop, description: "唯一控件的完整标签，须精确匹配" }
        else if (key === "timeout") properties[key] = { ...prop, description: "等待毫秒数，最多 10000" }
        else properties[key] = prop
      }
      const required = name === "wait_for" ? ["selector"] : parameters.required.filter(k => k in properties)
      const hint = properties.text ? " 请指定唯一定位方式，使用 text 或 selector。" : ""
      return { ...t, function: { ...t.function, description: descriptions[name] + hint,
        parameters: { type: parameters.type, properties, required } } }
    })
  }

  // Validate the unmodified JSON before Zod can strip unsupported options.
  target(name: string, args: unknown) {
    if (!this.page || !args || typeof args !== "object" || Array.isArray(args)) return null
    const p = args as Record<string, unknown>
    if (name === RUN_PROGRESS_PROPOSE_TOOL) return Object.keys(p).length === 1 && Array.isArray(p.items) ? p : null
    const keys = turnTools.get(name)
    if (!keys || (p.tabId !== undefined && p.tabId !== this.page) ||
        Object.keys(p).some(k => k !== "tabId" && !keys.includes(k))) return null
    if (name !== "get_page_text" && (!p.selector === !p.text || (name === "wait_for" && !p.selector) ||
        p.exact !== undefined && p.exact !== true)) return null
    return { ...p, tabId: this.page }
  }

  /** Rechecked in server.ts after permission prompts, immediately before
   * forwarding. A peer fallback or an alternate frame must never be used. */
  permits(peer: unknown, id: string | undefined, execution: string | undefined, name: string, args: Record<string, any>) {
    if (peer !== this.session.originWs || !this.current() || this.id !== id ||
        !this.execution || execution !== this.execution || !this.tm.isToolAllowed(this.id, name)) return false
    if (name === "create_tab") return !this.page && args.url === this.url && args.active === false &&
      args.keep_open === true && args.tabId === undefined
    if (!this.page || !this.offered(name)) return false
    return name === RUN_PROGRESS_PROPOSE_TOOL || args.tabId === this.page
  }

  async open(execution: string, execute: ToolExecutorFn) {
    if (this.execution || !this.tm.isToolAllowed(this.id, "create_tab") ||
        !this.tm.isToolAllowed(this.id, "get_page_text")) throw new Error(TASK_WINDOW_ERROR)
    this.execution = execution
    this.assertCurrent()
    const toolId = randomUUID()
    const created = await execute(toolId, "create_tab",
      { url: this.url, keep_open: true, active: false, __thread_id: this.id },
      this.controller.signal, { taskWindow: this })
    const tab = created.data?.id
    const ok = this.current() && created.success && typeof tab === "number" && Number.isSafeInteger(tab) && tab > 0 &&
      created.data?.url === this.url && created.data?.background === true
    this.session.sendToExtension({ type: "tool.result", thread_id: this.id, tool_call_id: toolId, tool_name: "create_tab",
      result: ok ? { success: true, data: { id: tab } } : { success: false, error: TASK_WINDOW_ERROR } })
    if (!ok) throw new Error("无法创建或验证后台窗口。请检查地址和网页授权，当前页面保持不变。")
    this.page = tab
    return [
      "This turn owns one already-open Chrome background page. Tools target it automatically. Do not supply tab IDs.",
      "Use get_page_text to inspect visible text and controls, then one visible selector or an exact label per operation.",
      "Do not enumerate tabs, navigate, open another window, enter credentials or solve verification. If blocked, ask the user to take over.",
    ].join(" ")
  }
}
