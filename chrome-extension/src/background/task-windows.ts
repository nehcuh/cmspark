import { taskTabOwner } from "./task-tabs"
import { readPageText } from "./page-read-tools"
import { pageSanitizer } from "./page-sanitizer"
import { taskDocument, type TaskAction } from "./task-window-document"
import type { WSClient } from "./ws-client"

type Peer = Pick<WSClient, "supportsTaskWindows" | "desktopBrowserConnectionCurrent" | "send">
type Result = { success: boolean; data?: any; error?: string }
type Phase = "waiting" | "running" | "stopped" | "manual" | "finished" | "failed"
export type WindowStatus = { id: string; threadId: string; origin: string; phase: Phase; message: string; canReveal: boolean }
type Task = {
  id: string; thread: string; nonce: string; url: string; phase: Phase; message: string
  current: () => boolean; send: (frame: object) => boolean; until: number; timer?: ReturnType<typeof setTimeout>
  execution?: string; win?: number; tab?: number; document?: string; grant?: string
  delivery?: { grant: string; tab: number; document: string }
  focus?: Set<number>; calls: Set<string>
}
const live = (t: Task) => t.phase === "waiting" || t.phase === "running"
const expired = "后台窗口已停止，未改为操作当前页面。"
const manual = "网页需要登录、验证或人工检查。助手已停下。"
const failure = (error = expired): Result => ({ success: false, error })
const pause = (n: number) => new Promise<void>(resolve => setTimeout(resolve, n))
const fields: Record<string, string[]> = {
  get_page_text: [], get_element_info: ["selector","text","exact"], click: ["selector","text","exact"],
  type: ["selector","text","exact","value"], select_option: ["selector","text","value"],
  wait_for: ["selector","state","timeout","interval"],
}

/** No state restored after a worker restart. The browser window always belongs
 * to the user. The only operation allowed to focus it is an explicit reveal. */
export class TaskWindows {
  private tasks = new Map<string, Task>()

  listen() {
    chrome.windows.onFocusChanged.addListener(win => {
      for (const t of this.tasks.values()) {
        t.focus?.add(win)
        if (t.win === win && live(t)) this.end(t, "manual", "你已切入后台窗口，助手已停止。")
      }
    })
    chrome.tabs.onActivated.addListener(({ windowId, tabId }) => {
      for (const t of this.tasks.values()) if (windowId === t.win && tabId !== t.tab) this.forget(t.tab)
    })
    chrome.tabs.onRemoved.addListener(tab => this.forget(tab))
    chrome.tabs.onDetached.addListener(tab => this.forget(tab))
    chrome.tabs.onReplaced.addListener((_added, removed) => this.forget(removed))
    chrome.tabs.onAttached.addListener((_tab, info) => {
      for (const t of this.tasks.values()) if (t.win === info.newWindowId) this.forget(t.tab)
    })
    chrome.tabs.onCreated.addListener(tab => {
      for (const t of this.tasks.values()) if (t.tab !== undefined &&
        (t.tab === tab.openerTabId || t.win === tab.windowId && t.tab !== tab.id)) this.forget(t.tab)
    })
    chrome.tabs.onUpdated.addListener((id, change) => {
      for (const t of this.tasks.values()) {
        if (id !== t.tab) continue
        if (change.pinned || change.discarded) this.forget(id)
        else if (live(t) && ((change.url && change.url !== t.url && change.url !== "about:blank") ||
            t.document && (change.status === "loading" || !!change.url))) {
          this.end(t, "manual", "任务页已跳转。助手已停止，请核对新页面。")
        }
      }
    })
  }

  private forget(id?: number) {
    if (id === undefined) return
    for (const t of this.tasks.values()) if (t.tab === id) {
      t.tab = t.win = undefined
      if (live(t)) this.end(t, "stopped", "任务页已移动、关闭或不再独占窗口，助手已停止。")
      else this.publish(t)
    }
  }

  private ready(t: Task) {
    return this.tasks.get(t.thread) === t && live(t) && t.current() && Date.now() < t.until
  }

  status(thread: string): WindowStatus | null {
    const t = this.tasks.get(thread)
    if (!t) return null
    return { id: t.id, threadId: thread, origin: new URL(t.url).origin, phase: t.phase,
      message: t.message, canReveal: t.tab !== undefined && t.win !== undefined }
  }
  private publish(t: Task) {
    if (this.tasks.get(t.thread) !== t) return
    void chrome.runtime.sendMessage({ type: "task.window.status", status: this.status(t.thread) }).catch(() => {})
  }
  private end(t: Task, phase: Phase, message: string, notify = true) {
    if (!live(t)) return
    t.phase = phase
    t.message = message
    t.grant = undefined
    const delivery = t.delivery
    t.delivery = undefined
    if (delivery) {
      // A move can already have cleared t.tab. Address the original document
      // only. Never publish the grant to another frame or the side panel.
      void chrome.tabs.sendMessage(delivery.tab, { type: "task.window.revoke", grant: delivery.grant },
        { documentId: delivery.document }).catch(() => {})
    }
    t.focus = undefined
    t.document = t.execution = undefined
    t.calls.clear()
    clearTimeout(t.timer)
    if (notify && t.current()) t.send({ type: "chat.abort", thread_id: t.thread, task_window_nonce: t.nonce })
    // Discard the full address and socket references when only the status
    // remains. Reveal checks window and tab identity independently.
    t.url = new URL(t.url).origin
    t.nonce = ""
    t.current = t.send = () => false
    this.publish(t)
  }
  disconnect() {
    for (const t of this.tasks.values()) this.end(t, "stopped", "连接已断开，后台操作已停止。", false)
  }
  finish(thread: string, nonce: string, completed: boolean) {
    const t = this.tasks.get(thread)
    if (!t || t.nonce !== nonce || !live(t)) return
    if (t.tab === undefined) this.end(t, "failed", "后台窗口未启动，请检查连接、地址和网页权限。", false)
    else if (!completed) this.end(t, "failed", "本轮未完成，窗口已保留。请查看对话中的原因。", false)
    else this.end(t, "finished", "本轮操作已结束，窗口已保留。", false)
  }
  stop(thread: string, id?: string) {
    const t = this.tasks.get(thread)
    if (!t || !live(t) || (id !== undefined && t.id !== id)) return false
    this.end(t, "stopped", "后台操作已停止。")
    return true
  }
  async reveal(thread: string, id: string) {
    const t = this.tasks.get(thread)
    if (!t || id !== t.id || t.win === undefined || !t.tab) return false
    this.stop(thread, id)
    const { tab, win } = t
    try {
      const check = await chrome.windows.get(win, { populate: true })
      if (this.tasks.get(thread) !== t || t.tab !== tab || t.win !== win || check.incognito ||
          check.tabs?.length !== 1 || check.tabs[0].id !== tab || !check.tabs[0].active) return false
      await chrome.windows.update(win, { focused: true })
      return true
    } catch { return false }
  }

  begin(peer: Peer, message: any): { ok: boolean; error?: string; status?: WindowStatus | null } {
    if (!peer.supportsTaskWindows() || chrome.extension.inIncognitoContext) return { ok: false, error: "请在普通窗口连接支持后台操作的新版 Companion。" }
    const thread = message.threadId
    if (typeof message.backgroundUrl !== "string" || typeof thread !== "string" || !thread.trim() || thread.length > 128 ||
        typeof message.message !== "string" || !message.message.trim() ||
        typeof message.clientMessageId !== "string" || !message.clientMessageId || message.clientMessageId.length > 256 ||
        Object.keys(message).some(k => !["type", "threadId", "clientMessageId", "message", "backgroundUrl", "userGesture"].includes(k))) return { ok: false, error: "后台窗口只接受当前对话的单次文字任务。" }
    let url: URL
    try {
      if (!/^https?:\/\/[^/\\\s]/i.test(message.backgroundUrl.trim())) throw Error()
      url = new URL(message.backgroundUrl)
      if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.href.length > 4096) throw Error()
    } catch { return { ok: false, error: "请填写不含账号或密码的完整网页地址。" } }
    if ([...this.tasks.values()].some(live)) return { ok: false, error: "已有后台窗口在工作，请先停止或等待完成。" }
    while (this.tasks.size >= 12) this.tasks.delete(this.tasks.keys().next().value!)
    const current = peer.desktopBrowserConnectionCurrent()
    const t: Task = { id: crypto.randomUUID(), thread, nonce: crypto.randomUUID(), url: url.href,
      phase: "waiting", message: "正在申请独立窗口…", calls: new Set(), current,
      until: Date.now() + 15 * 60_000, send: frame => {
        try { return current() && peer.send(frame) } catch { return false }
      } }
    this.tasks.set(thread, t)
    if (!t.send({ type: "chat.create", thread_id: thread, message: message.message,
        clientMessageId: message.clientMessageId, task_window: { nonce: t.nonce, url: t.url },
        chat_context: { include_page: false, automatic_knowledge: false, skill_ids: [] } })) {
      this.tasks.delete(thread)
      return { ok: false, error: "后台任务未发出，请检查连接。" }
    }
    t.timer = setTimeout(() => this.end(t, "stopped", "后台授权已过期，请核对结果。"), 15 * 60_000)
    this.publish(t)
    return { ok: true, status: this.status(thread) }
  }

  /** Only our just-injected top document can redeem a one-use action grant.
   * Content scripts cannot begin or redirect a task. */
  async beforeAction(grant: unknown, sender?: chrome.runtime.MessageSender) {
    if (!sender || sender.id !== chrome.runtime.id || sender.frameId !== 0 || !sender.documentId || typeof grant !== "string") return false
    for (const t of this.tasks.values()) {
      if (t.grant !== grant || sender.documentId !== t.document || sender.url !== t.url ||
          sender.tab?.id !== t.tab || sender.tab?.windowId !== t.win || !this.ready(t)) continue
      t.grant = undefined
      try {
        await this.owned(t)
        if (!this.ready(t) || !t.tab || t.document !== sender.documentId) return false
        t.delivery = { grant, tab: t.tab, document: sender.documentId }
        return true
      } catch { return false }
    }
    return false
  }

  /** Always intercept marked frames, including missed/expired requests. */
  handles(frame: any) {
    for (const t of this.tasks.values()) if (live(t) &&
        (t.thread === frame.task_context?.thread_id || t.thread === frame.params?.__thread_id ||
          t.tab !== undefined && Number(frame.params?.tabId) === t.tab)) return true
    return false
  }

  async execute(frame: any, queue: (id: number, fn: () => Promise<Result>) => Promise<Result>): Promise<Result> {
    const owner = taskTabOwner(frame.task_context)
    const t = owner && this.tasks.get(owner.thread_id)
    const { tool_call_id: id, tool_name: name, params: p } = frame
    if (!t || !owner || !this.ready(t) || frame.task_context.task_window !== t.nonce ||
        typeof id !== "string" || !id || id.length > 512 || t.calls.has(id) || t.calls.size >= 512 || frame.locator_scope !== undefined ||
        !p || typeof p !== "object" || p.__thread_id !== t.thread || p.__enterprise_guard !== undefined) return failure()
    t.calls.add(id)
    try {
      if (name === "create_tab" && !t.execution && t.phase === "waiting" &&
          p.url === t.url && p.keep_open === true && p.active === false &&
          Object.keys(p).every(k => ["url", "keep_open", "active", "__thread_id", "security_token"].includes(k))) {
        t.execution = owner.execution_id
        return await this.open(t)
      }
      const keys = Object.hasOwn(fields, name) ? fields[name] : undefined
      if (owner.execution_id !== t.execution || !keys || !t.tab || t.tab !== p.tabId ||
          t.phase !== "running" || !t.document || Object.keys(p).some(k =>
            !["tabId","__thread_id","security_token"].includes(k) && !keys.includes(k))) return failure()
      if (name !== "get_page_text" && (!p.selector === !p.text || (p.exact !== undefined && p.exact !== true) ||
          (p.selector && (typeof p.selector !== "string" || p.selector.length > 1024)) ||
          (p.text && (typeof p.text !== "string" || p.text.length > 160)) ||
          (p.value !== undefined && (typeof p.value !== "string" || p.value.length > 8192)))) return failure()
      return await queue(t.tab, () => this.run(t, name, p))
    } catch {
      this.end(t, "failed", "窗口或页面状态无法确认，后台操作已停止。")
      return failure()
    }
  }

  private async owned(t: Task, loading = false) {
    if (!this.ready(t) || t.win === undefined || !t.tab) throw Error()
    const win = await chrome.windows.get(t.win, { populate: true })
    const tab = win.tabs?.[0]
    if (!this.ready(t) || win.id !== t.win || win.focused !== false || win.type !== "normal" || win.incognito ||
        win.tabs?.length !== 1 || !tab || tab.id !== t.tab || tab.windowId !== t.win || !tab.active || tab.incognito ||
        tab.pinned || tab.discarded || tab.pendingUrl && tab.pendingUrl !== t.url ||
        tab.url !== t.url && (!loading || tab.url && tab.url !== "about:blank") ||
        !loading && (tab.pendingUrl || tab.status !== "complete")) throw Error()
    return tab
  }

  private async open(t: Task): Promise<Result> {
    t.focus = new Set()
    const win = await chrome.windows.create({ type: "normal", focused: false, url: t.url })
    const tab = win?.tabs?.[0]
    if (!this.ready(t) || !win || win.id === undefined || win.focused !== false || t.focus?.has(win.id) ||
        win.incognito || win.type !== "normal" || win.tabs?.length !== 1 || !tab?.id || tab.windowId !== win.id) throw Error()
    t.focus = undefined
    t.win = win.id
    t.tab = tab.id
    const deadline = Date.now() + 15_000
    while (Date.now() < deadline) {
      const page = await this.owned(t, true)
      if (page.status === "complete" && !page.pendingUrl && page.url === t.url) {
        await this.check(t)
        if (!this.ready(t)) throw Error()
        t.phase = "running"
        t.message = "正在后台操作，切入窗口会停止。"
        this.publish(t)
        return { success: true, data: { id: t.tab, url: t.url, background: true } }
      }
      await pause(100)
    }
    throw Error()
  }

  private async check(t: Task) {
    await this.owned(t)
    const doc = t.document
    const result = await chrome.scripting.executeScript({
      target: { tabId: t.tab!, ...(doc ? { documentIds: [doc] } : { frameIds: [0] }) }, world: "ISOLATED",
      func: taskDocument, args: [t.url, { name: "check" }],
    })
    const top = result[0]
    if (!this.ready(t) || result.length !== 1 || top.frameId !== 0 || !top.documentId || doc && top.documentId !== doc) throw Error()
    if (top.result?.status !== "ok") {
      this.end(t, "manual", manual)
      throw Error()
    }
    t.document = top.documentId
  }

  private async run(t: Task, name: string, p: Record<string, any>): Promise<Result> {
    await this.check(t)
    const tabId = t.tab!, documentId = t.document!
    const target = { tabId, documentIds: [documentId] }
    const verify = (rows: chrome.scripting.InjectionResult<any>[]) => {
      if (!this.ready(t) || rows.length !== 1 || rows[0].documentId !== documentId || rows[0].frameId !== 0) throw Error()
      return rows[0].result
    }
    if (name === "get_page_text") {
      let controls: Array<{ tag: string; text: string }> = []
      const result = await readPageText(tabId, {
        tab: () => this.owned(t), sanitizer: pageSanitizer,
        evaluate: async (_id, _expression, request, channel) => {
          if (request.kind !== "text") throw Error()
          await this.check(t)
          channel("isolated")
          // The same isolated check supplies the body and controls. A
          // challenge cannot appear between checking and extracting text.
          const snapshot = verify(await chrome.scripting.executeScript({
            target, world: "ISOLATED", func: taskDocument, args: [t.url, { name: "controls" }],
          }))
          if (snapshot?.status !== "ok" || typeof snapshot.content !== "string" ||
              !Array.isArray(snapshot.controls) || snapshot.url !== t.url) {
            this.end(t, "manual", manual)
            throw Error()
          }
          controls = snapshot.controls.flatMap(({ tag, text }: { tag: string; text: string }) => {
            const safe = pageSanitizer.sanitizeText(text)
            return safe.threatsRemoved.length || safe.sanitized !== text ? [] : [{ tag, text }]
          })
          return { result: { value: { content: snapshot.content, url: snapshot.url } } }
        },
        outerHtml: async () => { throw Error() },
      })
      await this.check(t)
      return { ...result, data: { ...result.data, controls } }
    }
    const op: TaskAction = { name: name as TaskAction["name"], selector: p.selector, text: p.text, value: p.value, state: p.state }
    const deadline = Date.now() + Math.min(10_000, Math.max(0, Number(p.timeout ?? 5000)))
    do {
      await this.check(t)
      const grant = t.grant = crypto.randomUUID()
      let result
      try {
        result = verify(await chrome.scripting.executeScript({ target, world: "ISOLATED", func: taskDocument, args: [t.url, op, grant] }))
      } finally { t.grant = undefined; t.delivery = undefined }
      if (result?.status === "manual") this.end(t, "manual", manual)
      await this.check(t)
      if (result?.status === "ok") {
        const label = typeof result.label === "string" ? pageSanitizer.sanitizeText(result.label).sanitized : undefined
        return { success: true, data: { ok: true, ...(label !== undefined ? { tag: result.tag, label } : {}) } }
      }
      if (name !== "wait_for" || result?.status !== "waiting") return failure("请选择唯一、可见且受支持的普通网页控件。")
      await pause(Math.min(500, Math.max(100, Number(p.interval ?? 150))))
    } while (Date.now() < deadline)
    return failure("等待控件超时。")
  }
}
