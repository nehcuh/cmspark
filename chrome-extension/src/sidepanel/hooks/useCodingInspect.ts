import { useEffect, useRef, useState } from "react"
import { codingHandoffCopy as copy } from "../coding-handoff/copy"
import { useAgentStore, type CodingSessionEvent } from "../store/agentStore"

/** Metadata alone cannot supply a live session. A separate, user-requested
 * check reads the current in-memory owner; never rehydrate a history row. */
export function useCodingInspect(open: boolean, threadId?: string | null) {
  const { state, dispatch } = useAgentStore()
  const current = useRef(state)
  current.current = state
  const [error, setError] = useState("")
  const [pending, setPending] = useState("")
  const cleanup = useRef<(() => void) | null>(null)
  useEffect(() => {
    setPending("")
    setError("")
    return () => cleanup.current?.()
  }, [open, threadId, state.activeThreadSelectionRevision, state.activeCodingSelectionRevision,
    state.codingHistoryConnectionRevision, state.acpEnabled])

  const inspect = (sessionId: string) => {
    const valid = () => {
      const latest = current.current
      return !!threadId && open && latest.activeThreadId === threadId && latest.acpEnabled &&
        latest.connectionState === "connected" && latest.activeThreadSelectionRevision === state.activeThreadSelectionRevision &&
        latest.activeCodingSelectionRevision === state.activeCodingSelectionRevision &&
        latest.codingHistoryConnectionRevision === state.codingHistoryConnectionRevision &&
        !latest.codingSessionsById[sessionId]?.cacheCompacted && latest.codingHistory?.threadId === threadId &&
        latest.codingHistory.rows.some(row => row.session_id === sessionId && row.source === "live")
    }
    if (!threadId || !valid() || cleanup.current) return
    const requestId = "inspect:" + crypto.randomUUID()
    const before = state.codingSessionsById[sessionId]
    const finish = (view?: CodingSessionEvent) => {
      if (cleanup.current !== clear) return
      clear()
      setPending("")
      if (!valid() || !view || view.type !== "acp.session.event" || view.thread_id !== threadId ||
          view.session_id !== sessionId || !view.agent_id || !view.workspace_root || !view.state ||
          current.current.codingSessionsById[sessionId] !== before) {
        setError(copy.inspectFailed)
        return
      }
      dispatch({ type: "ACP_SESSION_EVENT", event: view })
      dispatch({ type: "ACP_SELECT_SESSION", sessionId, threadId, threadRevision: state.activeThreadSelectionRevision })
    }
    const listen = (msg: any) => {
      if (msg?.type !== "acp.session.inspected" || msg.thread_id !== threadId ||
          msg.request_id !== requestId || msg.session_id !== sessionId) return
      finish(msg.error ? undefined : msg.view)
    }
    const timer = window.setTimeout(() => finish(), 10_000)
    const clear = () => {
      window.clearTimeout(timer)
      chrome.runtime.onMessage.removeListener(listen)
      cleanup.current = null
    }
    cleanup.current = clear
    setPending(sessionId)
    setError("")
    chrome.runtime.onMessage.addListener(listen)
    try {
      chrome.runtime.sendMessage({ type: "acp.session.inspect", user_gesture: true, request_id: requestId,
        session_id: sessionId, thread_id: threadId }, response => {
        if (chrome.runtime.lastError || response?.ok !== true) finish()
      })
    } catch { finish() }
  }
  return { inspect, error, pending }
}
