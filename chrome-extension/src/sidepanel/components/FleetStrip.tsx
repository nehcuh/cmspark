// FocusBand owns the slot. The full list and the review share one portal in App.
import { useEffect, useId, type CSSProperties } from "react"
import { useAgentStore } from "../store/agentStore"
import { useScopedRunBusy } from "../hooks/use-scoped-run-busy"
import { tokens } from "../ui/tokens"
import { fleetStripShouldPoll, fleetGlanceLatestToolLabel } from "./focus-band-priority"

export function FleetStrip() {
  const { dispatch } = useAgentStore()
  const summaryId = useId()
  const scoped = useScopedRunBusy()
  const { workerCount, lockCount, openIntents, worstStatus, llmActive, canStop, stopTitle, requestStop } = scoped
  const glanceTool = fleetGlanceLatestToolLabel(scoped.scopedWorkers)
  const shouldPoll = fleetStripShouldPoll(scoped)
  useEffect(() => {
    const tick = () => chrome.runtime.sendMessage({ type: "fleet.status" })
    tick()
    if (!shouldPoll) return
    const id = setInterval(tick, 4000)
    return () => clearInterval(id)
  }, [shouldPoll])

  const busy = llmActive || worstStatus === "holding_tabs" || lockCount > 0
  const status = busy ? "处理中" : openIntents ? "" : "空闲"
  return (
    <div style={styles.strip}>
      <button
        type="button"
        aria-label="查看子任务"
        aria-haspopup="dialog"
        aria-describedby={summaryId}
        style={styles.main}
        onClick={() => dispatch({ type: "SET_FLEET_LIST_OPEN", open: true })}
      >
        <span aria-hidden style={{ ...styles.dot, background: busy ? tokens.accent : openIntents ? tokens.warning : tokens.textMuted }} />
        <strong style={styles.count}>子任务 {workerCount}</strong>
        <span id={summaryId} style={styles.meta}>
          {status}
          {lockCount > 0 ? ` · 占用 ${lockCount} 个标签页` : ""}
          {openIntents > 0 ? `${busy ? " · " : ""}${openIntents} 项待核对` : ""}
          {glanceTool ? ` · ${glanceTool}` : ""}
        </span>
      </button>
      <button
        type="button"
        aria-label={stopTitle}
        title={stopTitle}
        style={styles.stop}
        disabled={!canStop}
        onClick={requestStop}
      >
        全停
      </button>
      <button
        type="button"
        style={styles.link}
        onClick={() => chrome.runtime.sendMessage({ type: "cockpit.open" })}
      >
        确认台
      </button>
    </div>
  )
}

const button: CSSProperties = {
  border: "none", background: "transparent", borderRadius: 7, color: tokens.text,
  font: "inherit", padding: "5px 7px", minHeight: 30, cursor: "pointer", whiteSpace: "nowrap",
}
const styles: Record<string, CSSProperties> = {
  strip: {
    display: "flex", gap: 4, minWidth: 0, alignItems: "center", fontSize: 12,
    padding: "4px 6px", background: tokens.bgElevated,
  },
  main: { ...button, display: "flex", alignItems: "center", gap: 6, minWidth: 0, flex: 1, textAlign: "left" },
  dot: { width: 7, height: 7, borderRadius: 99, flexShrink: 0 },
  count: { fontWeight: 600 },
  meta: { color: tokens.textSecondary, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  stop: { ...button, color: tokens.dangerText, background: tokens.dangerSoft },
  link: { ...button, color: tokens.accent },
}
