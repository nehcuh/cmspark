import test, { type TestContext } from "node:test"
import assert from "node:assert/strict"
import { codingDraft, draftBusy, hasDraftSpace } from "../src/sidepanel/coding-handoff/drafts"
import { codingPagePreview } from "../src/sidepanel/coding-handoff/repo-context"
import { agentReducer, initialState, type AgentAction } from "../src/sidepanel/store/agentStore"
import {
  clearCodingOperationFeedback, sendCodingOperation, takeCodingOperationReply, captureCodingSelection,
} from "../src/sidepanel/utils/coding-operation-send"

const parent = { threadId: "work", sessionId: "parent" }
const original = "先看看 README"
function setup(t: TestContext) {
  let state = agentReducer(initialState, { type: "SET_CONNECTION", state: "connected" })
  const dispatch = (action: AgentAction) => { state = agentReducer(state, action) }
  const select = (threadId: string) => dispatch({ type: "SET_ACTIVE_THREAD", threadId })
  const edit = (text: string) => dispatch({ type: "ACP_DRAFT_EDIT", ...parent, text })
  select(parent.threadId)
  dispatch({ type: "ACP_SESSION_EVENT", event: { thread_id: parent.threadId, session_id: parent.sessionId,
    state: "closed", terminal_kind: "closed", agent_id: "peer" } })
  edit(original)
  const calls: Array<{ msg: any; cb: (response: any) => void }> = []
  const previous = Object.getOwnPropertyDescriptor(globalThis, "chrome")
  Object.defineProperty(globalThis, "chrome", { configurable: true, value: { runtime: {
    sendMessage(msg: any, cb: (value: unknown) => void) { calls.push({ msg, cb }) },
  } } })
  t.after(() => {
    clearCodingOperationFeedback()
    if (previous) Object.defineProperty(globalThis, "chrome", previous)
    else Reflect.deleteProperty(globalThis, "chrome")
  })
  const send = () => sendCodingOperation(parent, dispatch, { type: "acp.session.prompt",
    continuation: "resume", text: original }, captureCodingSelection(state), () => true, undefined,
    { original, recipient: "peer", workspace: "/project" })
  const accept = (props: Record<string, unknown> = {}) => {
    const action = takeCodingOperationReply({ type: "acp.session.prompt.accepted", agent_id: "peer",
      state: "running", request_id: calls.at(-1)!.msg.request_id, continuation: "resume", thread_id: parent.threadId,
      parent_session_id: parent.sessionId, session_id: "child", ...props })
    if (action) dispatch(action)
    return action
  }
  const finish = (props: Record<string, unknown> = {}) => dispatch({ type: "ACP_SESSION_EVENT",
    event: { session_id: "child", thread_id: parent.threadId, parent_session_id: parent.sessionId, agent_id: "peer",
      state: "closed", terminal_kind: "closed", ...props } })
  const draft = () => codingDraft(state.codingDrafts, parent.threadId, parent.sessionId)
  return { send, edit, accept, finish, draft, select, dispatch, calls, get state() { return state } }
}

test("patch feedback lists actual writes and skips only for the exact request", t => {
  const f = setup(t)
  const send = () => sendCodingOperation(parent, f.dispatch, { type: "acp.apply_diff" }, captureCodingSelection(f.state))
  assert.ok(send())
  const request = f.calls[0].msg
  assert.match(request.request_id, /^apply:/)
  const reply = { ...request, type: "acp.apply_diff.result", applied: ["done.txt"], error: "本轮已停止",
    skipped: [{ path: "busy.txt", reason: "target_changed_or_unavailable" }, { path: "later.txt", reason: "not_attempted" }] }
  for (const request_id of [undefined, "stale"]) assert.equal(takeCodingOperationReply({ ...reply, request_id }), null)
  f.dispatch(takeCodingOperationReply(reply)!)
  assert.deepEqual(f.state.codingPatchReceipt, { ...parent, applied: reply.applied, skipped: reply.skipped })
  assert.ok(send())
  assert.equal(takeCodingOperationReply(reply), null)
  assert.equal(f.state.codingPatchReceipt == null, true)
  f.dispatch(takeCodingOperationReply({ ...reply, request_id: f.calls[1].msg.request_id, error: "", skipped: [] })!)
  assert.deepEqual(f.state.codingPatchReceipt?.applied, ["done.txt"])
})

test("startup cannot displace a selection queued in the same React batch, including A/B/A", () => {
  let selected = initialState
  for (const id of ["a", "b", "a"])
    selected = agentReducer(selected, { type: "SET_ACTIVE_THREAD", threadId: id })
  const result = agentReducer(selected, { type: "COMMIT_NAVIGATION", fromSelectionRevision: 1,
    decision: { ignored: false, layer: "projects", activeThreadId: null, selectThread: false, homeCopy: null, remembered: null } })
  assert.equal(result, selected)
})

test("only a unique peer, continuation, owner and request can settle an unchanged draft", t => {
  const f = setup(t)
  assert.ok(f.send())
  assert.equal(f.send(), false)
  assert.equal(f.calls.length, 1)
  const { msg, cb } = f.calls[0]!
  assert.deepEqual(Object.keys(msg).sort(), ["continuation", "request_id", "session_id", "text", "thread_id", "type", "user_gesture"])
  cb({ ok: true })
  assert.equal(f.draft()?.submission?.phase, "forwarded")
  for (const bad of [{ request_id: undefined }, { request_id: "old" }, { agent_id: "unknown" },
    { parent_session_id: undefined }, { parent_session_id: "unrelated" }, { session_id: parent.sessionId },
    { thread_id: "other" }, { continuation: "fresh" }, { state: "offered" }]) assert.equal(f.accept(bad), null)
  assert.equal(f.draft()?.text, original)
  assert.ok(f.accept())
  assert.equal(f.draft()?.text, "")
  assert.equal(f.draft()?.submission?.text, original)
  cb({ ok: false, error: "late callback" })
  assert.equal(f.accept(), null)
  f.finish({ terminal_kind: undefined })
  assert.equal(f.draft()?.submission?.phase, "accepted")
  f.finish()
  assert.equal(f.draft(), undefined)
})

test("even an identical edit is a new revision, preserved across reordering and switching", t => {
  const f = setup(t)
  f.send()
  f.edit("")
  f.edit(original)
  f.select("other")
  f.finish()
  f.accept()
  assert.equal(f.state.activeThreadId, "other")
  assert.equal(f.draft()?.text, original)
  assert.equal(f.draft()?.submission, undefined)
  f.select(parent.threadId)
  assert.equal(f.state.codingSessionIdByThread[parent.threadId], parent.sessionId)
})

for (const newer of [false, true]) test(`partial answer after acceptance preserves ${newer ? "new edit" : "original"}`, t => {
  const f = setup(t)
  f.send()
  f.accept()
  if (newer) f.edit("请再查一下")
  f.finish({ partial: true, terminal_kind: "cancelled" })
  assert.equal(f.draft()?.text, newer ? "请再查一下" : original)
  assert.equal(f.draft()?.submission?.phase, "failed")
  assert.equal(f.draft()?.submission?.text, original)
  assert.equal(draftBusy(f.draft()), false)
})

test("timeout never sends a retry or clears the draft, and a stale callback cannot consume a new try", t => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  const f = setup(t)
  f.send()
  const { msg, cb } = f.calls[0]!
  cb({ ok: true })
  t.mock.timers.tick(119_999)
  const release: AgentAction = { type: "ACP_DRAFT_RELEASE", requestId: msg.request_id, ...parent }
  f.dispatch(release)
  assert.equal(f.draft()?.submission?.phase, "forwarded")
  t.mock.timers.tick(1)
  assert.equal(f.draft()?.submission?.phase, "unknown")
  assert.equal(f.calls.length, 1)
  assert.equal(f.accept(), null)
  f.dispatch(release)
  assert.equal(f.draft()?.text, original)
  f.send()
  assert.ok(f.calls[1]!.msg.request_id !== msg.request_id)
  cb({ ok: false, error: "too late" })
  assert.equal(f.accept({ request_id: msg.request_id }), null)
  assert.equal(f.draft()?.submission?.phase, "sending")
})

test("disconnect after receipt recovers the original and accepts only the real terminal event", t => {
  const f = setup(t)
  f.send()
  f.accept()
  f.dispatch({ type: "SET_CONNECTION", state: "disconnected" })
  assert.equal(f.draft()?.text, original)
  assert.equal(f.draft()?.submission?.phase, "unknown")
  f.finish({ agent_id: "other" })
  assert.equal(f.draft()?.submission?.phase, "unknown")
  f.finish({ parent_session_id: "unknown" })
  assert.equal(f.draft()?.submission?.phase, "unknown")
  f.finish({ workspace_root: "/new-root" })
  assert.equal(f.draft()?.submission?.phase, "unknown")
  f.finish({ workspace_root: "/project" })
  assert.equal(f.draft(), undefined)
})

test("the sixty-fifth conversation cannot silently evict a draft and an explicit clear frees space", t => {
  const f = setup(t)
  for (let i = 0; i < 64; i++) {
    f.select(String(i))
    f.dispatch({ type: "ACP_DRAFT_EDIT", threadId: String(i), sessionId: "", text: String(i) })
  }
  f.edit("not active")
  f.select(parent.threadId)
  assert.equal(Object.keys(f.state.codingDrafts).length, 64)
  assert.equal(f.draft()?.text, original)
  assert.equal(codingDraft(f.state.codingDrafts, "63"), undefined)
  assert.equal(hasDraftSpace(f.state.codingDrafts, "63"), false)
  f.edit("x".repeat(8001))
  assert.equal(f.draft()?.text, original)
  f.edit("")
  assert.ok(hasDraftSpace(f.state.codingDrafts, "63"))
})

test("only a bounded public URL path can be attached, without login, query or fragment", () => {
  assert.equal(codingPagePreview("file:///local"), undefined)
  assert.equal(codingPagePreview("chrome://settings"), undefined)
  assert.equal(codingPagePreview("https://example.test/" + "x".repeat(4096)), undefined)
  const page = codingPagePreview("https://alice:password@github.com/example/review/pull/3?token=secret#private", "  Review ")
  assert.equal(page?.pageUrl, "https://github.com/example/review/pull/3")
  assert.doesNotMatch(JSON.stringify(page), /alice|password|token|secret|private/)
  assert.match(page!.page, /Review/)
})
