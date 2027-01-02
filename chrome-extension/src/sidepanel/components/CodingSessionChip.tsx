// FocusBand chip for live ACP coding handoff — stop ≠ 急停 (CU).

import { CodingPatchFiles } from "./CodingPatchFiles"
import { useRef, type CSSProperties } from "react"
import { tokens } from "../ui/tokens"
import { codingHandoffCopy } from "../coding-handoff/copy"
import { isModeCInvolved, modeCBannerText, modeCStopLabel, modeCStopTitle } from "../coding-handoff/embed-entry"
import type { CodingSessionState } from "../store/agentStore"
import { useAgentStore, codingSessionBelongsToThread, selectCodingOperationError } from "../store/agentStore"
import { useCodingStop } from "../hooks/useCodingStop"
import { sendCodingOperation, captureCodingSelection } from "../utils/coding-operation-send"

export function CodingSessionChip({
  session,
  compact = false,
}: {
  session: CodingSessionState
  compact?: boolean
}) {
  const { state, dispatch } = useAgentStore()
  const currentState = useRef(state)
  currentState.current = state
  const current = () => currentState.current.activeThreadId === session.threadId &&
    currentState.current.codingSessionIdByThread[session.threadId] === session.sessionId &&
    currentState.current.activeThreadSelectionRevision === state.activeThreadSelectionRevision &&
    currentState.current.activeCodingSelectionRevision === state.activeCodingSelectionRevision
  const live = session.state === "running" || session.state === "offered" || session.state === "confirmed"
  const stopControl = useCodingStop(session)
  const actionError = selectCodingOperationError(state, session)
  const peers = (state.codingSessionIdsByThread[session.threadId] || []).map(id => state.codingSessionsById[id]).filter(Boolean)
  const counts = { offered: peers.filter(row => row.state === "offered").length,
    preparing: peers.filter(row => row.executionPhase === "preparing").length,
    running: peers.filter(row => row.executionPhase === "running").length,
    closing: peers.filter(row => row.executionPhase === "closing").length }
  const label = session.displayName || session.agentId || "助手"
  const activeCount = counts.offered + counts.preparing + counts.running + counts.closing
  const modeBadge =
    session.mode === "propose_diff"
      ? codingHandoffCopy.modeBadgeDraft
      : codingHandoffCopy.modeBadgeReview
  const tail = (session.progressTail || "").replace(/\s+/g, " ").trim().slice(0, 80)
  // Authoritative Mode C: only when a host terminal is/was actually involved.
  // Exclude `failed` — then the bridge is the only process (Stop = 停止编程会话).
  // #502 C: `embed_intent` means an intent was recorded and NOTHING was opened, so it raises the
  // hint but must not claim a monitorable outer agent. #506: `embed_running` means the embedded
  // PTY is live and survives Stop — the Stop label/title ladder (modeCStopLabel/modeCStopTitle)
  // owns that override. Both ladders live in coding-handoff/embed-entry.
  const modeCHint = isModeCInvolved(session.localTerminal, session.openLocalTerminal)

  const onApply = () => {
    if (!codingSessionBelongsToThread(session, state.activeThreadId)) return
    sendCodingOperation(session, dispatch, { type: "acp.apply_diff" }, captureCodingSelection(state), current)
  }

  return (
    <div style={{ ...styles.row, ...(compact ? styles.compact : {}) }} role="status" aria-label="编程助手会话">
      <div style={styles.meta}>
        <span style={{ ...styles.dot, background: session.error || session.partial ? tokens.warning :
          live ? tokens.accent : tokens.success }} data-live={live ? "1" : "0"} />
        <span style={styles.title}>
          {label} · {codingHandoffCopy.status(session)} · {modeBadge}
          {session.transport ? " · " + session.transport.toUpperCase() : ""}
          {activeCount > 1 ? " · " + activeCount + " 项待处理" : ""}
        </span>
      </div>
      {!compact && live && tail ? <div style={styles.tail}>{tail}</div> : null}
      {session.error && !(session.state === "closed" && session.error === "cancelled") ? <div style={styles.err}>{session.error}</div> : null}
      {stopControl.error ? <div style={styles.err} role="alert">{stopControl.error}</div> : null}
      <CodingPatchFiles session={session} receipt={state.codingPatchReceipt} />
      {actionError ? <div style={styles.err} role="alert">{actionError}</div> : null}
      {stopControl.pending ? <div role="status">停止请求已发送，等待本机会话确认。</div> : null}
      {live && modeCHint ? (
        <div style={styles.modeCHint}>{modeCBannerText(session.localTerminal)}</div>
      ) : null}
      <div style={styles.btns}>
        <button type="button" style={styles.stop} onClick={() => {
          if (!codingSessionBelongsToThread(session, state.activeThreadId)) return
          window.dispatchEvent(new CustomEvent("cmspark:open-coding-handoff"))
        }}>{codingHandoffCopy.ctaOpenPanel}{session.state === "closed" && !session.cacheCompacted ? "并追问" : ""}</button>
        {live ? (
          <button
            type="button"
            style={styles.stop}
            onClick={stopControl.stop}
            disabled={stopControl.pending}
            title={modeCStopTitle(session.localTerminal, session.openLocalTerminal)}
          >
            {modeCStopLabel(session.localTerminal, session.openLocalTerminal)}
          </button>
        ) : null}
        {!live && session.hasPendingDiff ? (
          <button type="button" style={styles.stop} onClick={onApply}>
            {codingHandoffCopy.ctaApplyDiff}
          </button>
        ) : null}
      </div>
    </div>
  )
}

const styles: Record<string, CSSProperties> = {
  row: {
    display: "flex",
    flexDirection: "column",
    gap: 4,
    width: "100%",
    minWidth: 0,
  },
  meta: {
    display: "flex",
    alignItems: "center",
    gap: 6,
    fontSize: 12,
    fontWeight: 500,
    color: tokens.text || "#111",
  },
  dot: {
    width: 8,
    height: 8,
    borderRadius: 999,
    background: tokens.success || "#16a34a",
    flexShrink: 0,
  },
  title: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  tail: {
    fontSize: 11,
    color: tokens.textSecondary || "#666",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    fontFamily: tokens.fontMono || "ui-monospace, monospace",
  },
  err: {
    fontSize: 11,
    color: tokens.danger || "#b91c1c",
  },
  modeCHint: {
    fontSize: 10,
    color: tokens.warningText,
    lineHeight: 1.35,
  },
  stop: {
    alignSelf: "flex-start",
    marginTop: 2,
    fontSize: 11,
    padding: "3px 8px",
    borderRadius: tokens.radiusSm || 6,
    border: `1px solid ${tokens.border || "#ddd"}`,
    background: tokens.bgElevated || "#fff",
    color: tokens.text || "#111",
    cursor: "pointer",
  },
  btns: { display: "flex", flexWrap: "wrap", gap: 4 },
  compact: { gap: 2 },
}
