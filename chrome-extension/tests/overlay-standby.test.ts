import { mountPanel } from "./helpers/mount-sidepanel"
import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import {
  agentReducer,
  initialState,
  overlayStandbyFromError,
  type AgentState,
} from "../src/sidepanel/store/agentStore"
import {
  clearMirrorOnDisconnect,
  getHydrateSnapshot,
  noteComputerTaskEvent,
  noteSecurityConfirmationRequest,
} from "../src/background/computer-task-mirror"
import { newTempUserMessageId } from "../src/utils/temp-message-id"

test("overlayStandbyFromError: error_code OVERLAY_STANDBY with overlay holder", () => {
  const got = overlayStandbyFromError({
    error: "OVERLAY_STANDBY: composer is on the other surface",
    data: { error_code: "OVERLAY_STANDBY", holder: "overlay" },
  })
  assert.deepEqual(got, { standby: true, label: "这边暂时打不了字，正在召唤器里说" })
})

test("overlayStandbyFromError: holder panel names the Side Panel", () => {
  const got = overlayStandbyFromError({
    data: { error_code: "OVERLAY_STANDBY", holder: "panel" },
  })
  assert.deepEqual(got, { standby: true, label: "这边暂时打不了字，正在侧栏里说" })
})

test("overlayStandbyFromError: error string prefix without data still standbys (overlay default)", () => {
  const got = overlayStandbyFromError({
    error: "OVERLAY_STANDBY: composer is on the other surface",
  })
  assert.deepEqual(got, { standby: true, label: "这边暂时打不了字，正在召唤器里说" })
})

test("overlayStandbyFromError: other chat.error is not standby", () => {
  const got = overlayStandbyFromError({
    error: "thread_paused",
    data: { error_code: "thread_paused" },
  })
  assert.deepEqual(got, { standby: false, label: "" })
})

test("overlayStandbyFromError: null/empty payload is not standby", () => {
  assert.deepEqual(overlayStandbyFromError(null), { standby: false, label: "" })
  assert.deepEqual(overlayStandbyFromError(undefined), { standby: false, label: "" })
  assert.deepEqual(overlayStandbyFromError({}), { standby: false, label: "" })
})

function withStandby(label = "这边暂时打不了字，正在召唤器里说"): AgentState {
  return { ...initialState, overlayStandby: { label }, activeThreadId: "thread-a" }
}

test("SET_ACTIVE_THREAD different id clears overlay standby", () => {
  const next = agentReducer(withStandby(), { type: "SET_ACTIVE_THREAD", threadId: "thread-b" })
  assert.equal(next.activeThreadId, "thread-b")
  assert.equal(next.overlayStandby, null)
})

test("SET_ACTIVE_THREAD same id keeps overlay standby", () => {
  const base = withStandby()
  const next = agentReducer(base, { type: "SET_ACTIVE_THREAD", threadId: "thread-a" })
  assert.equal(next, base)
  assert.deepEqual(next.overlayStandby, { label: "这边暂时打不了字，正在召唤器里说" })
})

test("panel-origin ADD_MESSAGE (temp user id) clears overlay standby", () => {
  const tid = "thread-a"
  const next = agentReducer(withStandby(), {
    type: "ADD_MESSAGE",
    message: {
      id: newTempUserMessageId(tid),
      thread_id: tid,
      role: "user",
      content: "from panel",
      created_at: "2026-08-22T00:00:00.000Z",
    },
  })
  assert.equal(next.overlayStandby, null)
  assert.equal(next.messages.length, 1)
})

test("assistant ADD_MESSAGE does not clear overlay standby", () => {
  const next = agentReducer(withStandby(), {
    type: "ADD_MESSAGE",
    message: {
      id: "thread-a_err_1",
      thread_id: "thread-a",
      role: "assistant",
      content: "⚠️ other error",
      created_at: "2026-08-22T00:00:00.000Z",
    },
  })
  assert.deepEqual(next.overlayStandby, { label: "这边暂时打不了字，正在召唤器里说" })
})

test("panel persist echo (client_message_id temp id) clears overlay standby", () => {
  const tid = "thread-a"
  const next = agentReducer(withStandby(), {
    type: "ADD_MESSAGE",
    message: {
      id: `${tid}_1720000000000_echo`,
      thread_id: tid,
      role: "user",
      content: "from panel",
      created_at: "2026-08-22T00:00:00.000Z",
      client_message_id: newTempUserMessageId(tid),
    },
  })
  assert.equal(next.overlayStandby, null)
})

test("overlay-origin user ADD_MESSAGE (persisted id) keeps overlay standby", () => {
  const next = agentReducer(withStandby(), {
    type: "ADD_MESSAGE",
    message: {
      id: "thread-a_1720000000000_abcd",
      thread_id: "thread-a",
      role: "user",
      content: "from overlay",
      created_at: "2026-08-22T00:00:00.000Z",
    },
  })
  assert.deepEqual(next.overlayStandby, { label: "这边暂时打不了字，正在召唤器里说" })
  assert.equal(next.messages.length, 1)
})

test("APPLY_COMPOSER_LEASE holder panel clears standby", () => {
  const next = agentReducer(withStandby(), {
    type: "APPLY_COMPOSER_LEASE",
    holder: "panel",
    threadId: "thread-a",
  })
  assert.equal(next.overlayStandby, null)
})

test("APPLY_COMPOSER_LEASE holder overlay sets summoner standby copy", () => {
  const next = agentReducer(initialState, {
    type: "APPLY_COMPOSER_LEASE",
    holder: "overlay",
    threadId: "thread-a",
  })
  assert.deepEqual(next.overlayStandby, { label: "这边暂时打不了字，正在召唤器里说" })
})

test("chat.error OVERLAY_STANDBY sets standby and an ordinary failure clears it", () => {
  const panel = mountPanel()
  panel.select("A")
  panel.receive({ type: "chat.error", thread_id: "A", data: { error_code: "OVERLAY_STANDBY" } })
  assert.deepEqual(panel.state().overlayStandby, { label: "这边暂时打不了字，正在召唤器里说" })
  assert.equal(panel.state().messages.length, 0)
  panel.receive({ type: "chat.error", thread_id: "A", error: "ordinary failure" })
  assert.equal(panel.state().overlayStandby, null)
  assert.match(panel.state().messages[0].content, /ordinary failure/)
})

test("composer.lease inbound applies holder to overlay standby", () => {
  const src = readFileSync(join(process.cwd(), "src/sidepanel/hooks/useWebSocket.ts"), "utf8")
  assert.match(src, /case "composer\.lease"/)
  const start = src.indexOf('case "composer.lease"')
  const body = src.slice(start, start + 800)
  assert.match(body, /APPLY_COMPOSER_LEASE/)
})

test("InputArea disables composer and shows overlay standby label", () => {
  const src = readFileSync(join(process.cwd(), "src/sidepanel/App.tsx"), "utf8")
  const start = src.indexOf("function InputArea")
  assert.ok(start >= 0, "InputArea missing")
  const body = src.slice(start)
  assert.match(body, /overlayStandby/)
  assert.match(body, /overlayStandby\.label/)
  const ta = body.indexOf("<textarea")
  assert.ok(ta >= 0, "textarea missing")
  const taBlock = body.slice(ta, ta + 900)
  assert.match(taBlock, /overlayStandby/)
  // G-012: reclaim CTA must exist when overlayStandby is set
  assert.match(body, /在此继续输入/)
  assert.match(body, /composer\.lease\.release_overlay/)
})

test("G-011: APPLY_COMPOSER_LEASE ignores lease event for a different thread", () => {
  const state: AgentState = { ...initialState, activeThreadId: "thread-b", overlayStandby: null }
  const next = agentReducer(state, {
    type: "APPLY_COMPOSER_LEASE",
    holder: "overlay",
    threadId: "thread-a",
  })
  assert.equal(next, state)
  assert.equal(next.overlayStandby, null)
})

test("G-011: SET_CONNECTION disconnected clears sticky overlayStandby, computerTask, confirms, and fork", () => {
  const locked: AgentState = {
    ...withStandby(),
    connectionState: "connected",
    processingStatus: "正在执行",
    computerTask: { taskId: "task-1", status: "running", steps: [] } as any,
    pendingSecurityConfirmations: [{ confirmation_id: "c1" } as any],
    pendingThreadFork: { operationId: "op1", sourceThread: "thread-a", selectionRevision: 1 },
  }
  const next = agentReducer(locked, { type: "SET_CONNECTION", state: "disconnected" })
  assert.equal(next.overlayStandby, null)
  assert.equal(next.computerTask, null)
  assert.deepEqual(next.pendingSecurityConfirmations, [])
  assert.equal(next.processingStatus, null)
  assert.equal(next.pendingThreadFork, null)
})

test("G-011: clearMirrorOnDisconnect resets background computerTask and confirmations mirror", () => {
  noteComputerTaskEvent({ taskId: "task-x", event: "started", goal: "click", timestamp: 1 })
  noteSecurityConfirmationRequest({ confirmation_id: "conf-x", tool_name: "evaluate", message: "confirm" })
  assert.equal(getHydrateSnapshot().pendingConfirmations.length, 1)
  clearMirrorOnDisconnect()
  const snap = getHydrateSnapshot()
  assert.equal(snap.computerTask, null)
  assert.deepEqual(snap.pendingConfirmations, [])
})

test("G-012: useWebSocket syncs composer.lease.get when connected and thread selected", () => {
  const src = readFileSync(join(process.cwd(), "src/sidepanel/hooks/useWebSocket.ts"), "utf8")
  assert.match(src, /type:\s*"composer\.lease\.get"/)
})
