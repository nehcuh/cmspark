import type { CodingSessionState } from "../store/agentStore"

// Local to this document. No storage, history, logs, tool context or wire projection.
export type Continuation = "resume" | "excerpt" | "fresh"
type Owner = { threadId: string; sessionId: string }
export type DraftRequest = { requestId: string; recipient: string; workspace: string; continuation?: Continuation }
type Submission = DraftRequest & {
  text: string
  revision: number
  phase: "sending" | "forwarded" | "accepted" | "unknown" | "rejected" | "failed"
  error?: string
  resultSessionId?: string
}
export type CodingDraft = Owner & { text: string; revision: number; submission?: Submission }
export type CodingDrafts = Record<string, CodingDraft>
export type DraftAction =
  | ({ type: "ACP_DRAFT_EDIT"; text: string } & Owner)
  | ({ type: "ACP_DRAFT_RELEASE"; requestId: string } & Owner)
  | ({ type: "ACP_DRAFT_FORWARDED"; requestId: string } & Owner)
  | ({ type: "ACP_OPERATION_REQUEST"; draft?: DraftRequest; original?: string } & Owner)
  | ({ type: "ACP_OPERATION_SETTLED"; draft?: DraftRequest; resultSessionId?: string } & Owner)
  | ({ type: "ACP_OPERATION_ERROR"; draft?: DraftRequest; error: string; deliveryUnknown?: boolean } & Owner)

const key = (threadId: string, sessionId: string) => JSON.stringify([threadId, sessionId])
const MAX_DRAFTS = 64
export function codingDraft(drafts: CodingDrafts, threadId?: string | null, sessionId = "") {
  return drafts?.[key(threadId || "", sessionId)] as CodingDraft | undefined
}
export function draftBusy(draft?: CodingDraft) {
  const phase = draft?.submission?.phase
  return phase === "sending" || phase === "forwarded" || phase === "unknown" || phase === "accepted"
}
export function hasDraftSpace(drafts: CodingDrafts, threadId?: string | null, sessionId = "") {
  return !!codingDraft(drafts, threadId, sessionId) || Object.keys(drafts).length < MAX_DRAFTS
}

function put(drafts: CodingDrafts, draft: CodingDraft): CodingDrafts {
  const id = key(draft.threadId, draft.sessionId)
  const next = { ...drafts }
  if (!draft.submission && !draft.text) delete next[id]
  else next[id] = draft
  return next
}

/** The first offer event can precede acceptance. Keep the text until we have
 * the correlated receipt and keep the immutable original until a terminal event. */
export function editDrafts(drafts: CodingDrafts, action: DraftAction): CodingDrafts {
  const { threadId, sessionId } = action
  if (!threadId) return drafts
  const draft = codingDraft(drafts, threadId, sessionId)
  if (action.type === "ACP_DRAFT_EDIT") {
    if (!hasDraftSpace(drafts, threadId, sessionId) || action.text.length > 8000) return drafts
    return put(drafts, { ...draft, threadId, sessionId, text: action.text, revision: (draft?.revision ?? 0) + 1 })
  }
  if (action.type === "ACP_OPERATION_REQUEST") {
    if (!action.draft || !action.original || action.original.length > 8000 || draftBusy(draft) ||
        !hasDraftSpace(drafts, threadId, sessionId) || (draft && draft.text !== action.original)) return drafts
    const revision = draft?.revision ?? 1
    return put(drafts, { threadId, sessionId, text: action.original, revision,
      submission: { ...action.draft, text: action.original, revision, phase: "sending" } })
  }
  const sent = draft?.submission
  if (!draft || !sent || sent.requestId !== ("requestId" in action ? action.requestId : action.draft?.requestId)) return drafts
  if (action.type === "ACP_DRAFT_RELEASE") {
    if (sent.phase === "sending" || sent.phase === "forwarded" || sent.phase === "accepted") return drafts
    return put(drafts, { ...draft, submission: undefined })
  }
  if (sent.phase !== "sending" && sent.phase !== "forwarded") return drafts
  if (action.type === "ACP_DRAFT_FORWARDED")
    return put(drafts, { ...draft, submission: { ...sent, phase: "forwarded" } })
  if (action.type === "ACP_OPERATION_ERROR")
    return put(drafts, { ...draft, submission: { ...sent, phase: action.deliveryUnknown ? "unknown" : "rejected", error: action.error.slice(0, 1000) } })
  if (!action.resultSessionId) return drafts
  return put(drafts, { ...draft, text: draft.revision === sent.revision ? "" : draft.text,
    submission: { ...sent, phase: "accepted", resultSessionId: action.resultSessionId } })
}

export function settleDraft(drafts: CodingDrafts, row?: CodingSessionState): CodingDrafts {
  if (!row || row.state !== "closed" || !row.terminalKind) return drafts
  const draft = Object.values(drafts).find(d => d.threadId === row.threadId && d.submission?.resultSessionId === row.sessionId)
  const sent = draft?.submission
  if (!draft || !sent || !["accepted", "unknown"].includes(sent.phase)) return drafts
  if (row.agentId !== sent.recipient || row.parentSessionId !== (draft.sessionId || undefined) ||
      (row.workspaceRoot && sent.workspace && row.workspaceRoot !== sent.workspace)) return drafts
  const ok = row.terminalKind === "closed" && !row.partial && !row.error && !row.cancelConfirmed && !row.cancelled
  const text = draft.revision === sent.revision ? (ok ? "" : sent.text) : draft.text
  return put(drafts, { ...draft, text, submission: ok ? undefined :
    { ...sent, phase: "failed", error: row.error?.slice(0, 1000) || "这一轮未能完整交付。" } })
}

export function disconnectDrafts(drafts: CodingDrafts) {
  let next = drafts
  for (const draft of Object.values(drafts)) {
    const sent = draft.submission
    if (!sent || !["sending", "forwarded", "accepted"].includes(sent.phase)) continue
    next = put(next, { ...draft, text: sent.revision === draft.revision ? sent.text : draft.text,
      submission: { ...sent, phase: "unknown", error: "与本机服务失去连接。" } })
  }
  return next
}
