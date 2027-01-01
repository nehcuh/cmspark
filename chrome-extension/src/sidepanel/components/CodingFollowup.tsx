import { useRef, useState, type CSSProperties } from "react"
import { codingDraft, draftBusy, hasDraftSpace, type CodingDraft, type Continuation } from "../coding-handoff/drafts"
import { codingHandoffCopy as copy } from "../coding-handoff/copy"
import { copyTextToClipboard } from "../coding-handoff/task-package"
import { captureCodingSelection, sendCodingOperation } from "../utils/coding-operation-send"
import { useAgentStore, type CodingSessionState } from "../store/agentStore"
import { tokens } from "../ui/tokens"
import { IconSend } from "../ui/icons"

export function CodingDelivery({ draft }: { draft?: CodingDraft }) {
  const { dispatch } = useAgentStore()
  const [copied, setCopied] = useState("")
  const sent = draft?.submission
  if (!draft || !sent) return null
  const idle = sent.phase === "failed" || sent.phase === "rejected" || sent.phase === "unknown"
  const text = sent.phase === "sending" ? copy.awaitingForward
    : sent.phase === "forwarded" ? copy.awaitingAck : sent.phase === "accepted" ? copy.admitted
    : sent.phase === "unknown" ? [sent.error, copy.unknownDelivery].filter(Boolean).join(" ") : [sent.error, copy.kept].filter(Boolean).join(" ")
  return (
    <div data-acp-delivery={sent.phase} style={{ ...styles.hint, color: idle ? tokens.warningText : tokens.textSecondary }}>
      <div role={idle ? "alert" : "status"}>{text}</div>
      {draft.text !== sent.text || sent.phase === "unknown" ? (
        <details key={sent.requestId}>
          <summary style={styles.link}>{copy.previous}</summary>
          <div>{sent.recipient} · {sent.workspace}</div>
          <pre tabIndex={0} style={styles.preview}>{sent.text}</pre>
          <button type="button" style={styles.link} onClick={async () =>
            setCopied(await copyTextToClipboard(sent.text) ? "已复制原文" : "请选中上方原文复制")}>{copy.copyPrevious}</button>
          {copied ? <span role="status"> {copied}</span> : null}
        </details>
      ) : null}
      {idle ? <button type="button" style={styles.link} onClick={() =>
        dispatch({ type: "ACP_DRAFT_RELEASE", threadId: draft.threadId, sessionId: draft.sessionId, requestId: sent.requestId })}>
        {sent.phase === "unknown" ? copy.checkedForRetry : "关闭此提示"}
      </button> : null}
    </div>
  )
}

export function CodingFollowup({ session, workspace }: { session: CodingSessionState; workspace: string | null }) {
  const { state, dispatch } = useAgentStore()
  const { threadId, sessionId } = session
  const draft = codingDraft(state.codingDrafts, threadId, sessionId)
  const hasSpace = hasDraftSpace(state.codingDrafts, threadId, sessionId)
  const text = draft?.text || ""
  const [choice, choose] = useState<Continuation | "">("")
  const current = useRef(state)
  current.current = state
  // No automatic switch from resume to a different operation when the peer
  // loses its capability. Each new session starts with an explicit choice.
  const ready = session.state === "closed" && (!session.executionPhase || session.executionPhase === "released")
  const canLoad = ready && session.transport === "acp" && session.resumeAvailable === true && !session.partial &&
    session.terminalKind === "closed" && !session.error && !session.cancelConfirmed
  const canQuote = ready && !!session.handback?.trim() && !session.partial && !session.error
  const valid = choice === "resume" ? canLoad : choice === "excerpt" ? canQuote : choice === "fresh"
  const reason = !hasSpace ? copy.draftCapacity : state.connectionState !== "connected" ? copy.disconnected :
    !state.acpEnabled ? "请先在设置中启用编程助手。" :
    !workspace || workspace !== session.workspaceRoot ? copy.workspaceChanged :
    !ready ? copy.preparingDraft : state.pendingSecurityConfirmations.length ? "请先处理待确认请求。" :
    !valid ? copy.modeMissing : ""
  const blocked = !!reason || draftBusy(draft) || !text.trim() || session.cacheCompacted
  const send = () => {
    if (blocked || !choice || !workspace) return
    const capture = captureCodingSelection(state)
    sendCodingOperation(session, dispatch, { type: "acp.session.prompt", text: text.trim(), continuation: choice },
      capture, () => current.current.activeThreadId === threadId &&
        current.current.codingSessionIdByThread[threadId] === sessionId &&
        current.current.activeThreadSelectionRevision === capture.threadRevision &&
        current.current.activeCodingSelectionRevision === capture.selectionRevision &&
        current.current.codingSessionsById[sessionId] === session &&
        codingDraft(current.current.codingDrafts, threadId, sessionId) === draft,
      undefined, { original: text, recipient: session.agentId, workspace })
  }
  return (
    <section style={styles.form} data-acp-followup aria-label={copy.followupQuestion}>
      <div style={styles.row}>
        <strong style={{ fontWeight: 600 }}>{copy.followupQuestion}</strong>
        <select style={styles.select} aria-label={copy.followupMode} value={choice}
          onChange={e => choose(e.target.value as Continuation | "")} disabled={draftBusy(draft)}>
          <option value="">{copy.chooseMode}</option>
          {canLoad || choice === "resume" ? <option value="resume" disabled={!canLoad}>{copy.resume}</option> : null}
          {canQuote || choice === "excerpt" ? <option value="excerpt" disabled={!canQuote}>{copy.excerpt}</option> : null}
          <option value="fresh">{copy.fresh}</option>
        </select>
      </div>
      <textarea aria-label={copy.followupQuestion} rows={3} style={styles.input} value={text} maxLength={8000}
        disabled={!hasSpace} placeholder={copy.acpComposerPlaceholder}
        onChange={e => dispatch({ type: "ACP_DRAFT_EDIT", threadId, sessionId, text: e.target.value })}
        onKeyDown={e => {
          if (e.key !== "Enter" || e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229 ||
              e.shiftKey || e.altKey || e.repeat) return
          if (state.sendShortcut === "Cmd+Enter" ? !e.metaKey : state.sendShortcut === "Ctrl+Enter" ? !e.ctrlKey : e.ctrlKey || e.metaKey) return
          if (!blocked) { e.preventDefault(); send() }
        }} />
      <CodingDelivery draft={draft} />
      <div style={styles.hint} role="status">
        {session.transport === "cli" ? copy.cliMode : null}
        {reason || (choice === "resume" ? copy.resumeNote : choice === "excerpt" ? copy.excerptNote : copy.freshNote)}
      </div>
      <div style={styles.row}>
        <span style={styles.target} title={session.workspaceRoot}>
          {session.displayName || session.agentId}{text.length >= 7000 ? ` · ${text.length}/8000` : ""}
        </span>
        <button type="button" style={{ ...styles.send, ...(blocked ? styles.disabled : {}) }}
          onClick={send} disabled={blocked} title={state.sendShortcut}><IconSend size={15}/>{copy.sendFollowup}</button>
      </div>
    </section>
  )
}

const styles: Record<string, CSSProperties> = {
  form: { display: "flex", flexDirection: "column", flexShrink: 0, gap: 8, padding: "14px 0 4px", fontSize: 13,
    color: tokens.text, borderTop: `1px solid ${tokens.border}` },
  row: { display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center", justifyContent: "space-between" },
  input: { width: "100%", boxSizing: "border-box", resize: "vertical", minHeight: 72, padding: "9px 11px",
    fontFamily: tokens.font, lineHeight: 1.55, fontSize: 14, background: tokens.bgElevated, color: tokens.text,
    border: `1px solid ${tokens.borderStrong}`, borderRadius: 10 },
  select: { maxWidth: "100%", minWidth: 0, border: 0, padding: "5px 4px", borderRadius: 6, color: tokens.accentText,
    background: tokens.accentSoft, fontSize: 12, fontFamily: tokens.font, cursor: "pointer" },
  send: { color: tokens.actionInk, background: tokens.actionPrimary, borderRadius: 9, fontSize: 13,
    fontFamily: tokens.font, fontWeight: 600, display: "inline-flex", alignItems: "center", gap: 6, border: 0,
    cursor: "pointer", padding: "9px 14px" },
  disabled: { cursor: "not-allowed", background: tokens.bgMuted, color: tokens.textSecondary },
  hint: { fontSize: 12, color: tokens.textSecondary, lineHeight: 1.55, overflowWrap: "anywhere" },
  target: { color: tokens.textSecondary, fontSize: 12, maxWidth: "55%", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  preview: { font: "inherit", maxHeight: 132, overflow: "auto", margin: "6px 0", padding: 10, background: tokens.bgMuted,
    color: tokens.text, borderRadius: 8, overflowWrap: "anywhere", whiteSpace: "pre-wrap" },
  link: { background: "transparent", color: tokens.accentText, border: 0, padding: "3px 0", cursor: "pointer", font: "inherit" },
}
