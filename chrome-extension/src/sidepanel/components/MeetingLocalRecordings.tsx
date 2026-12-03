import { useEffect, useRef, useState } from "react"
import { tokens } from "../ui/tokens"
import { formatMeetingElapsed } from "../voice/meeting-caps"
import { RECORDING_REMOVALS, recordingStore, type ScreenRecording } from "../voice/workbench-recording-store"

const button = {
  background: tokens.bg, border: `1px solid ${tokens.borderStrong}`, borderRadius: tokens.radiusSm,
  color: tokens.text, padding: "7px 12px", font: "inherit", cursor: "pointer",
}

/** Local IndexedDB recordings for one meeting. Not the screen-only page. */
export function MeetingLocalRecordings({ meetingId }: { meetingId: string }) {
  const [rows, setRows] = useState<ScreenRecording[]>([])
  const [notice, setNotice] = useState("")
  const [preview, setPreview] = useState<{ id: string; url: string } | null>(null)
  const version = useRef(0)
  const previewVersion = useRef(0)
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview.url) }, [preview])
  useEffect(() => {
    let current = true
    const refresh = () => {
      const ticket = ++version.current
      void recordingStore.list().then(all => {
        if (current && ticket === version.current) setRows(all.filter(row => row.meetingId === meetingId))
      }).catch(() => { if (current) setNotice("本机录屏无法读取。") })
    }
    refresh()
    const onSaved = () => refresh()
    window.addEventListener("cmspark:screen-recording-saved", onSaved)
    let channel: BroadcastChannel | undefined
    if (typeof BroadcastChannel !== "undefined") {
      channel = new BroadcastChannel(RECORDING_REMOVALS)
      channel.onmessage = () => refresh()
    }
    return () => {
      current = false
      window.removeEventListener("cmspark:screen-recording-saved", onSaved)
      channel?.close()
    }
  }, [meetingId])

  async function show(row: ScreenRecording) {
    const ticket = ++previewVersion.current
    try {
      const blob = await recordingStore.read(row)
      if (ticket !== previewVersion.current) return
      setPreview({ id: row.id, url: URL.createObjectURL(blob) })
    } catch {
      if (ticket === previewVersion.current) setNotice("本机录屏无法读取。")
    }
  }

  return <section aria-label="本场会议视频">
    <h3>本场会议视频</h3>
    <p>保存在这台电脑的浏览器里，可在此预览。仅画面录屏页只有画面，不含转写和纪要。</p>
    {notice && <p role="status">{notice}</p>}
    {rows.length === 0 && !notice && <p>这场会议还没有保存在本机的视频。</p>}
    {rows.map(row => <article key={row.id}>
      <p>{new Date(row.started).toLocaleString()} · {row.state === "complete" ? "录制已结束" : row.state === "partial" ? "未完整保存" : "尚未封装"}
        {" · "}约 {formatMeetingElapsed(row.elapsedMs)} · {(row.bytes / (1024 * 1024)).toFixed(1)} MB</p>
      {row.bytes > 0 && <button type="button" style={button} onClick={() => void show(row)}>预览</button>}
      {preview?.id === row.id && <video controls src={preview.url} aria-label="本场会议视频预览"
        style={{ width: "100%", maxHeight: "48vh", margin: "10px 0" }}
        onError={() => setNotice("浏览器无法播放本地录屏。")} />}
    </article>)}
  </section>
}
