import { IconMic, IconRefresh } from "../ui/icons"
import { useEffect, useRef, useState } from "react"
import { createMeetingRuntimeChannel } from "../voice/meeting-runtime-channel"
import { deleteWorkbenchMeeting } from "../voice/meeting-local-delete"
import { removeMeetingRecordings } from "../voice/workbench-recording-store"

type Recent = { id: string; title: string; started_at: string }
export function RecentWorkbenchMeetings({ connected, active = true, recording, onSelect, limit = 10, title = "最近会议", onShowAll, onDeleted }: {
  connected: boolean
  active?: boolean
  recording: boolean
  onSelect: (meetingId: string) => void
  /** null lists every meeting.list row. The today page keeps 10. */
  limit?: number | null
  title?: string
  onShowAll?: () => void
  onDeleted?: (meetingId: string) => void
}) {
  const [rows, setRows] = useState<Recent[]>([])
  const [message, setMessage] = useState("正在读取…")
  const [revision, refresh] = useState(0)
  const [armed, setArmed] = useState<string | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
  const deletedRef = useRef(onDeleted)
  deletedRef.current = onDeleted
  useEffect(() => {
    if (typeof chrome === "undefined" || !chrome.runtime?.onMessage) return
    const onMessage = (message: { type?: string; id?: string }) => {
      if (message?.type !== "meeting.deleted" || typeof message.id !== "string" || !message.id) return false
      const id = message.id
      void removeMeetingRecordings(id).catch(() => {})
      setRows(current => current.filter(row => row.id !== id))
      deletedRef.current?.(id)
      return false
    }
    chrome.runtime.onMessage.addListener(onMessage)
    return () => chrome.runtime.onMessage.removeListener(onMessage)
  }, [])
  useEffect(() => {
    if (!connected) { setRows([]); return }
    if (!active) return
    let current = true
    const channel = createMeetingRuntimeChannel(() => {}, () => {})
    const visible = () => { if (!document.hidden) refresh(v => v + 1) }
    const changed = (message: { type?: string }) => {
      if (message?.type === "meeting.list_changed" || message?.type === "meeting.deleted") visible()
    }
    setMessage("正在读取…")
    void channel.request({ type: "meeting.list" }).then(reply => {
      if (!current) return
      if (reply.type !== "meeting.list_result" || !Array.isArray(reply.meetings)) throw new Error()
      const meetings = reply.meetings as Recent[]
      setRows(limit == null ? meetings : meetings.slice(0, limit))
      setMessage("")
    }).catch(() => { if (current) setMessage("读取失败，请重试。") })
    window.addEventListener("focus", visible)
    document.addEventListener("visibilitychange", visible)
    chrome.runtime.onMessage.addListener(changed)
    return () => {
      current = false
      window.removeEventListener("focus", visible)
      document.removeEventListener("visibilitychange", visible)
      chrome.runtime.onMessage.removeListener(changed)
      channel.destroy()
    }
  }, [connected, active, revision, limit])
  async function remove(id: string) {
    setBusyId(id)
    setMessage("")
    try {
      await deleteWorkbenchMeeting(id)
      setRows(current => current.filter(row => row.id !== id))
      setArmed(null)
      deletedRef.current?.(id)
    } catch {
      setMessage("删除失败，请重试。")
    } finally {
      setBusyId(null)
    }
  }
  return <section className="cm-workbench-recent" aria-label={title}>
    <div className="cm-personal-section-title"><h2>{onShowAll && <IconMic size={19} />}{title}</h2>
      {onShowAll && <button type="button" className="cm-p-link" onClick={onShowAll}>全部</button>}
      <button className="cm-p-link" disabled={!connected} onClick={() => refresh(v => v + 1)}>{onShowAll && <IconRefresh size={14} />}刷新</button>
    </div>
    <div role="status">
      {connected && onShowAll && !message && !rows.length
        ? <div className="cm-recent-empty">
            <svg viewBox="0 0 80 40" width="80" height="40" fill="none" aria-hidden="true">
              <path d="M4 19v2m6-9v16m6-12v8m6-17v26m6-21v16m6-10v4m6-17v30m6-24v18m6-14v10m6-14v18m6-12v6m6-10v14m6-8v2"
                stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
            </svg>
            <div><strong>暂无会议记录</strong><span>会议结束后，可以在这里回看转写和纪要。</span></div>
          </div>
        : connected ? message || (rows.length ? "" : "暂无会议记录") : "连接 Companion 后查看最近会议"}
    </div>
    {connected && rows.map(row => <div className="cm-recent-meeting-row" key={row.id}>
      <button className="cm-p-link" disabled={recording} onClick={() => onSelect(row.id)}>{row.title} · {new Date(row.started_at).toLocaleString()}</button>
      {armed === row.id
        ? <>
          <button type="button" className="cm-p-link" disabled={recording || busyId === row.id} onClick={() => void remove(row.id)}>确认删除这场会议</button>
          <button type="button" className="cm-p-link" disabled={busyId === row.id} onClick={() => setArmed(null)}>取消</button>
        </>
        : <button type="button" className="cm-p-link" disabled={recording || !!busyId} onClick={() => setArmed(row.id)}>删除这场会议</button>}
    </div>)}
  </section>
}
