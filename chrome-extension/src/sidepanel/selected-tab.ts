// One user-initiated transaction in this extension document. No background
// messages, saved pairing state, debugger access, or Companion credentials.
import { selectedDocument, type DocumentRequest, type Link } from "./selected-document"

type Target = { tab: number; win: number; url: string; documentId: string }
export type View =
  | { stage: "pair"; note?: string }
  | { stage: "busy"; note: string }
  | { stage: "review"; origin: string; title: string }
  | { stage: "shared"; count: number }
  | { stage: "confirm"; link: Link }

const CLOSED = "连接已结束，已撤销本次授权。"
const CHANGED = "页面或标签已变化，请重新连接。"
const FAILED = "连接未通过验证，或页面不支持分享。请核对独立版中的扩展 ID 和连接码。"

// Keep keyboard and assistive activation (detail 0). A queued gesture from
// before a new decision became available must never carry over to it.
export function freshConsent(event: Pick<MouseEvent, "isTrusted" | "detail" | "timeStamp">, readyAt: number) {
  return event.isTrusted && (event.detail === 0 || event.detail === 1) && event.timeStamp >= readyAt
}

export function parseCode(raw: string) {
  const m = /^CM1-([1-9]\d{3,4})-([a-f0-9]{32})$/.exec(raw)
  if (!m || m[0] !== raw || Number(m[1]) < 1024 || Number(m[1]) > 65535) throw new Error(FAILED)
  return { port: Number(m[1]), key: m[2] }
}
const hex = (data: ArrayBuffer) => Array.from(new Uint8Array(data), n => n.toString(16).padStart(2, "0")).join("")
export async function makeProof(key: string, role: "extension" | "desktop", port: number, id: string, server: string, client: string) {
  const enc = new TextEncoder()
  const mac = await crypto.subtle.importKey("raw", enc.encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"])
  return hex(await crypto.subtle.sign("HMAC", mac, enc.encode(`CMspark/tab/v1|${role}|${port}|${id}|${server}|${client}`)))
}

export function tabURL(t: chrome.tabs.Tab): string {
  if (!t.id || t.id <= 0 || !t.active || t.incognito || t.discarded || t.pendingUrl !== undefined ||
      t.status !== "complete" || !t.url || t.url.length > 8192) throw new Error(CHANGED)
  const url = new URL(t.url)
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password ||
      url.href !== t.url || url.origin.length > 512) throw new Error(CHANGED)
  return url.href
}

function exact(data: unknown, keys: string[]): data is Record<string, unknown> {
  return !!data && typeof data === "object" && !Array.isArray(data) &&
    Object.keys(data).length === keys.length && keys.every(k => Object.hasOwn(data, k))
}

export class SelectedTab {
  private socket: WebSocket
  private phase: "challenge" | "signing" | "proof" | "identifying" | "review" | "reading" | "shared" | "confirm" | "accepted" | "issuing" | "closed" = "challenge"
  private secret: string
  private port: number
  private proof = ""
  private timer?: ReturnType<typeof setTimeout>
  private expires = 0
  private target?: Target
  private links: Link[] = []
  private index = -1
  private confirmedUntil = 0

  constructor(raw: string, private update: (state: View) => void) {
    const id = chrome.runtime.id
    if (location.origin !== "chrome-extension://" + id || location.pathname !== "/sidepanel.html" ||
        document.hidden || self !== top || !/^[a-p]{32}$/.test(id)) throw new Error(FAILED)
    const { port, key } = parseCode(raw)
    this.secret = key
    this.port = port
    this.socket = new WebSocket(`ws://127.0.0.1:${port}/cmspark/tab/v1`)
    this.socket.onmessage = e => { void this.message(e.data).catch(() => this.stop(FAILED)) }
    this.socket.onerror = () => this.stop(FAILED)
    this.socket.onclose = () => this.stop(CLOSED)
    document.addEventListener("visibilitychange", this.visibility)
    window.addEventListener("pagehide", this.revoke)
    this.arm(5000)
    this.update({ stage: "busy", note: "正在验证本机独立版…" })
  }
  private arm(ms: number) {
    if (this.timer) clearTimeout(this.timer)
    this.expires = Date.now() + ms
    this.timer = setTimeout(() => this.stop("本次授权已到期。"), ms)
  }
  private check() {
    if (this.phase === "closed" || this.socket.readyState !== WebSocket.OPEN ||
        document.hidden || Date.now() >= this.expires) throw new Error(CLOSED)
  }

  private async message(raw: unknown) {
    this.check()
    if (typeof raw !== "string" || raw.length > 512) throw new Error(FAILED)
    const m: unknown = JSON.parse(raw)
    if (this.phase === "challenge" && exact(m, ["op", "nonce"]) && m.op === "challenge" &&
        typeof m.nonce === "string" && /^[a-f0-9]{32}$/.test(m.nonce)) {
      this.phase = "signing"
      const nonce = hex(crypto.getRandomValues(new Uint8Array(16)).buffer)
      const id = chrome.runtime.id
      const proof = await makeProof(this.secret, "extension", this.port, id, m.nonce, nonce)
      this.proof = await makeProof(this.secret, "desktop", this.port, id, m.nonce, nonce)
      this.secret = ""
      this.check()
      this.phase = "proof"
      this.socket.send(JSON.stringify({ op: "auth", nonce, proof }))
      return
    }
    if (this.phase === "proof" && exact(m, ["op", "proof"]) && m.op === "ready" && this.proof && m.proof === this.proof) {
      this.proof = ""
      this.phase = "identifying"
      this.arm(90_000)
      await this.identify()
      return
    }
    if (this.phase === "shared" && exact(m, ["op", "index"]) && m.op === "propose" &&
        typeof m.index === "number" && Number.isInteger(m.index) && m.index >= 0 && m.index < this.links.length) {
      this.index = m.index
      this.phase = "confirm"
      this.update({ stage: "confirm", link: this.links[this.index] })
      return
    }
    if (this.phase === "accepted" && exact(m, ["op", "index"]) && m.op === "release" &&
        m.index === this.index && Date.now() < this.confirmedUntil) {
      await this.issue()
      return
    }
    throw new Error(FAILED)
  }

  private visibility = () => { if (document.hidden) this.revoke() }
  private revoke = () => this.stop(CHANGED)
  private updated = (id: number, change: chrome.tabs.TabChangeInfo) => {
    if (id === this.target?.tab && (change.status === "loading" || Object.hasOwn(change, "url") || change.discarded)) this.revoke()
  }
  private activated = (info: chrome.tabs.TabActiveInfo) => {
    if (info.windowId === this.target?.win && info.tabId !== this.target?.tab) this.revoke()
  }
  private removed = (id: number) => { if (id === this.target?.tab) this.revoke() }
  private replaced = (_added: number, removed: number) => this.removed(removed)
  private async identify() {
    const w = await chrome.windows.getCurrent()
    this.check()
    if (!w.id || !w.focused || w.incognito || w.type !== "normal") throw new Error(CHANGED)
    const [t] = await chrome.tabs.query({ active: true, windowId: w.id })
    this.check()
    const url = tabURL(t)
    if (t.windowId !== w.id) throw new Error(CHANGED)
    this.target = { tab: t.id!, win: w.id, url, documentId: "" }
    chrome.tabs.onActivated.addListener(this.activated)
    chrome.tabs.onUpdated.addListener(this.updated)
    chrome.tabs.onRemoved.addListener(this.removed)
    chrome.tabs.onDetached.addListener(this.removed)
    chrome.tabs.onReplaced.addListener(this.replaced)
    // Probe just the top document identity. Content needs a separate gesture.
    const [probe] = await chrome.scripting.executeScript({
      world: "ISOLATED" as chrome.scripting.ExecutionWorld,
      target: { tabId: this.target.tab, frameIds: [0] }, func: selectedDocument, args: [{ mode: "identify", url } as DocumentRequest],
    })
    this.check()
    if (!probe?.documentId || probe.frameId !== 0 || probe.result !== true) throw new Error(CHANGED)
    this.target.documentId = probe.documentId
    await this.live()
    this.phase = "review"
    this.update({ stage: "review", origin: new URL(url).origin, title: (t.title || "").slice(0, 160) })
  }

  private async live() {
    const target = this.target
    this.check()
    if (!target) throw new Error(CLOSED)
    const [tab, w] = await Promise.all([chrome.tabs.get(target.tab), chrome.windows.get(target.win)])
    this.check()
    if (tabURL(tab) !== target.url || tab.id !== target.tab || tab.windowId !== target.win ||
        !w.focused || w.type !== "normal" || w.incognito) throw new Error(CHANGED)
    return target
  }

  private async inject(req: DocumentRequest) {
    const target = await this.live()
    this.check()
    const [result] = await chrome.scripting.executeScript({
      world: "ISOLATED" as chrome.scripting.ExecutionWorld,
      target: { tabId: target.tab, documentIds: [target.documentId] }, func: selectedDocument, args: [req],
    })
    this.check()
    if (result?.documentId !== target.documentId || result.frameId !== 0) throw new Error(CHANGED)
    return result.result
  }

  async share(withLinks: boolean) {
    if (this.phase !== "review" || !this.target) return
    this.phase = "reading"
    this.update({ stage: "busy", note: "正在核对当前页面…" })
    try {
      const url = this.target.url
      const data = await this.inject({ mode: "read", url, links: withLinks })
      if (!data || typeof data === "boolean") throw new Error(FAILED)
      await this.live()
      this.check()
      this.links = withLinks ? data.links : []
      this.phase = "shared"
      this.arm(this.links.length ? 30_000 : 90_000)
      const page = { origin: new URL(url).origin, title: data.title, text: data.text, truncated: data.truncated, links: this.links.map(l => l.label) }
      this.socket.send(JSON.stringify({ op: "share", page }))
      this.update({ stage: "shared", count: this.links.length })
    } catch { this.stop(FAILED) }
  }
  async confirm() {
    const link = this.links[this.index]
    if (this.phase !== "confirm" || !this.target || !link) return
    this.phase = "accepted"
    this.update({ stage: "busy", note: "正在核对目标地址…" })
    this.confirmedUntil = Math.min(this.expires, Date.now() + 2000)
    try {
      await this.live()
      this.check()
      if (Date.now() >= this.confirmedUntil) throw new Error(CLOSED)
      this.socket.send(JSON.stringify({ op: "accept", index: this.index }))
    } catch { this.stop(CHANGED) }
  }
  private async issue() {
    const link = this.links[this.index]
    if (!this.target || !link) throw new Error(CHANGED)
    this.phase = "issuing"
    try {
      const expires = this.confirmedUntil
      const issued = await this.inject({ mode: "open", url: this.target.url, link, expires })
      this.check()
      if (issued !== true) throw new Error(CHANGED)
      this.socket.send(JSON.stringify({ op: "issued", index: this.index }))
      this.stop("导航请求已发出。请核对网页，本次授权已结束。")
    } catch { this.stop("页面已变化或无法确认结果，请核对网页。") }
  }
  stop(note = CLOSED) {
    if (this.phase === "closed") return
    this.phase = "closed"
    if (this.timer) clearTimeout(this.timer)
    this.secret = this.proof = ""
    this.target = undefined
    this.links = []
    this.socket.close()
    document.removeEventListener("visibilitychange", this.visibility)
    window.removeEventListener("pagehide", this.revoke)
    chrome.tabs.onActivated.removeListener(this.activated)
    chrome.tabs.onUpdated.removeListener(this.updated)
    chrome.tabs.onRemoved.removeListener(this.removed)
    chrome.tabs.onDetached.removeListener(this.removed)
    chrome.tabs.onReplaced.removeListener(this.replaced)
    this.update({ stage: "pair", note })
  }
}
