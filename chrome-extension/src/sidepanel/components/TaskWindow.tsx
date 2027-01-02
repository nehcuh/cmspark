import { useEffect, useRef, useState } from "react"
import type { WindowStatus } from "../../background/task-windows"

const live = (s?: WindowStatus | null) => s?.phase === "waiting" || s?.phase === "running"
const disconnected = "无法连接后台窗口。请检查扩展和桌面端是否已更新。"

/** No persisted preference or implicit current page. Switching threads keeps
 * a draft scoped to its conversation, but never transfers the target. */
export function useTaskWindow(threadId: string | null, connected: boolean) {
  const [drafts, setDrafts] = useState<Map<string, string>>(() => new Map())
  const [current, setCurrent] = useState<WindowStatus | null>(null)
  const [dismissed, dismiss] = useState("")
  const [problem, setProblem] = useState<{ threadId: string; text: string }>()
  const [pending, setPending] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const status = current?.threadId === threadId && current?.id !== dismissed ? current : null
  const liveTask = live(status)
  const enabled = !!threadId && drafts.has(threadId)
  const address = threadId ? drafts.get(threadId) ?? "" : ""
  const error = (text: string) => { if (threadId) setProblem({ threadId, text }) }
  const edit = (text?: string) => {
    if (!threadId) return
    setDrafts(before => {
      const next = new Map(before)
      if (text !== undefined) next.set(threadId, text)
      else next.delete(threadId)
      return next
    })
    error("")
  }

  useEffect(() => {
    setCurrent(null)
    if (!threadId) return
    let version = 0
    const refresh = async () => {
      const observed = ++version
      try {
        const next = await chrome.runtime.sendMessage({ type: "task.window.get", threadId })
        if (observed === version && next?.ok) setCurrent(next.status ?? null)
      } catch { /* A stopped worker cannot resume a task. */ }
    }
    // Treat notifications as invalidations. The current worker owns truth,
    // including after a switch, disconnect, re-open or delayed message.
    const listen = (msg: any, sender: chrome.runtime.MessageSender) => {
      if (msg?.type === "task.window.status" && sender.id === chrome.runtime.id &&
          !sender.tab && msg.status?.threadId === threadId) void refresh()
    }
    chrome.runtime.onMessage.addListener(listen)
    void refresh()
    return () => { ++version; chrome.runtime.onMessage.removeListener(listen) }
  }, [threadId, connected])

  const begin = async (message: string, clientMessageId: string) => {
    if (!threadId || !enabled || pending || liveTask) return false
    if (!input.current?.checkValidity()) {
      error("请填写完整的 http 或 https 网页地址。")
      input.current?.focus()
      return false
    }
    setPending(true)
    try {
      const reply = await chrome.runtime.sendMessage({
        type: "task.window.begin", threadId, message, clientMessageId, backgroundUrl: address.trim(), userGesture: true,
      })
      if (!reply?.ok) { error(reply?.error || disconnected); return false }
      edit(undefined)
      return true
    } catch { error(disconnected); return false }
    finally { setPending(false) }
  }

  const action = async (type: "stop" | "reveal") => {
    if (!status) return
    error("")
    try {
      const response = await chrome.runtime.sendMessage({
        type: "task.window." + type, id: status.id, threadId, userGesture: true,
      })
      if (!response?.ok) error("窗口状态已变化，请在 Chrome 中查看。")
    } catch { error(disconnected) }
  }

  const toggle = <button className="cm-task-window-toggle" type="button" aria-pressed={enabled}
    disabled={pending} title="在独立的 Chrome 窗口中处理这次任务"
    onClick={() => edit(enabled ? undefined : "")}>
    <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
      <rect x="2" y="6.5" width="12" height="10.5" rx="2" />
      <path d="M6 4.5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2M2 10h12" />
    </svg>
    后台窗口
  </button>
  const details = <>
    {enabled && !liveTask ? <div className="cm-task-window">
      <label>本次任务网址
        <input ref={input} type="url" required pattern="https?://.+" autoFocus autoComplete="off" spellCheck={false}
          placeholder="https://…" maxLength={4096} value={address} disabled={pending}
          onChange={e => edit(e.target.value)} onKeyDown={e => {
            if (e.key === "Escape") { e.preventDefault(); edit(undefined) }
          }} />
      </label>
      <span>共用 Chrome 登录状态。只操作这一页，切入窗口即停止。</span>
    </div> : status && <div className="cm-task-window">
      <div className="cm-task-window-status">
        <strong title={status.origin}>{status.origin}</strong>
        {liveTask && <button type="button" onClick={() => void action("stop")}>停止</button>}
        {status.canReveal && <button type="button" onClick={() => void action("reveal")}>{liveTask ? "接管" : "查看窗口"}</button>}
        {!liveTask && <button type="button" onClick={() => { dismiss(status.id); error("") }}>收起</button>}
      </div>
      <span role="status">{status.message}</span>
    </div>}
    {problem?.threadId === threadId && problem.text && <div className="cm-task-window-error" role="alert">{problem.text}</div>}
  </>
  return { toggle, details, enabled, live: liveTask, begin, action, pending, error }
}
