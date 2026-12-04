import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import {
  MEETING_DISCONNECT_FINALIZE_MS,
  MEETING_STOP_FAILSAFE_MS,
} from "../src/sidepanel/voice/meeting-caps"
import {
  meetingDisconnectAction,
  meetingRuntimeErrorText,
  meetingStopClickAction,
  meetingStopDrainAction,
  meetingUnmountShouldEnd,
  type MeetingLink,
} from "../src/sidepanel/voice/meeting-capture-stop"
import { createMeetingRuntimeChannel } from "../src/sidepanel/voice/meeting-runtime-channel"

const repoRoot = path.resolve(__dirname, path.basename(path.dirname(__dirname)) === ".test-dist" ? "../../.." : "../..")

type LinkEvent = { t: number; link: MeetingLink }

/** Same arm / cancel / fire rules the panel effect uses, with a fake clock. */
function simulateDisconnect(events: LinkEvent[], phase = "recording") {
  const clock: { link: MeetingLink; due: number | null; finalizedAt: number | null } = {
    link: "connected", due: null, finalizedAt: null,
  }
  const apply = (now: number, next: MeetingLink) => {
    if (clock.due != null && now >= clock.due && clock.finalizedAt == null) {
      const action = meetingDisconnectAction({
        link: clock.link, phase, elapsedMs: MEETING_DISCONNECT_FINALIZE_MS,
      })
      if (action === "finalize") clock.finalizedAt = clock.due
      clock.due = null
    }
    clock.link = next
    if (clock.finalizedAt != null) return
    const action = meetingDisconnectAction({ link: clock.link, phase, elapsedMs: 0 })
    if (action !== "wait") clock.due = null
    else if (clock.due == null) clock.due = now + MEETING_DISCONNECT_FINALIZE_MS
  }
  for (const event of events) apply(event.t, event.link)
  return { finalizedAt: clock.finalizedAt, pendingDue: clock.due, link: clock.link }
}

test("disconnect grace: 4999ms does not finalize, 5000ms does, reconnect cancels", () => {
  assert.equal(MEETING_DISCONNECT_FINALIZE_MS, 5_000)
  assert.equal(meetingDisconnectAction({ link: "disconnected", phase: "recording", elapsedMs: 4_999 }), "wait")
  assert.equal(meetingDisconnectAction({ link: "disconnected", phase: "recording", elapsedMs: 5_000 }), "finalize")
  assert.equal(meetingDisconnectAction({ link: "disconnected", phase: "stopping", elapsedMs: 5_000 }), "finalize")
  assert.equal(meetingDisconnectAction({ link: "connecting", phase: "recording", elapsedMs: 9_000 }), "cancel")
  assert.equal(meetingDisconnectAction({ link: "connected", phase: "recording", elapsedMs: 5_000 }), "cancel")
  assert.equal(meetingDisconnectAction({ link: "disconnected", phase: "idle", elapsedMs: 5_000 }), "cancel")

  const hung = simulateDisconnect([
    { t: 0, link: "disconnected" },
    { t: 4_999, link: "disconnected" },
  ])
  assert.equal(hung.finalizedAt, null, "4999ms must not finalize")
  assert.equal(hung.pendingDue, 5_000)

  const expired = simulateDisconnect([
    { t: 0, link: "disconnected" },
    { t: 5_000, link: "disconnected" },
  ])
  assert.equal(expired.finalizedAt, 5_000)

  const recovered = simulateDisconnect([
    { t: 0, link: "disconnected" },
    { t: 4_999, link: "connected" },
    { t: 20_000, link: "connected" },
  ])
  assert.equal(recovered.finalizedAt, null, "reconnect inside 5s cancels finalize")
  assert.equal(recovered.pendingDue, null)

  const connecting = simulateDisconnect([
    { t: 0, link: "connecting" },
    { t: 12_000, link: "connecting" },
  ])
  assert.equal(connecting.finalizedAt, null, "connecting is not a loss")
  assert.equal(connecting.pendingDue, null)
})

test("stopping drain cap and a second click apply to continuous capture", () => {
  assert.equal(MEETING_STOP_FAILSAFE_MS, 20_000)
  assert.equal(meetingStopDrainAction({ phase: "stopping", elapsedMs: 19_999 }), "wait")
  assert.equal(meetingStopDrainAction({ phase: "stopping", elapsedMs: 20_000 }), "abort-and-finalize")
  assert.equal(meetingStopDrainAction({ phase: "recording", elapsedMs: 20_000 }), "ignore")
  assert.equal(meetingStopClickAction("recording"), "begin-stop")
  assert.equal(meetingStopClickAction("idle"), "ignore")
  assert.equal(meetingStopClickAction("stopping"), "still-stopping")
})

test("meeting.error keeps its machine code visible", () => {
  const shown = meetingRuntimeErrorText({ code: "already_recording", message: "会议已在录制" })
  assert.match(shown, /already_recording/)
  assert.match(shown, /会议已在录制/)
  assert.equal(meetingRuntimeErrorText({ code: "already_recording", message: "already_recording" }), "already_recording")
  assert.equal(meetingRuntimeErrorText({ message: "仅有说明" }), "仅有说明")
  assert.equal(meetingRuntimeErrorText({}), "meeting.error")
})

test("unmount ends a continuous capture even if the phase was forced idle", () => {
  assert.equal(meetingUnmountShouldEnd({
    finalized: false, meetingId: "mtg_1", phase: "recording", continuous: true,
  }), true)
  assert.equal(meetingUnmountShouldEnd({
    finalized: false, meetingId: "mtg_1", phase: "idle", continuous: true,
  }), true)
  assert.equal(meetingUnmountShouldEnd({
    finalized: false, meetingId: "mtg_1", phase: "recording", continuous: false,
  }), true)
  assert.equal(meetingUnmountShouldEnd({
    finalized: false, meetingId: "mtg_1", phase: "idle", continuous: false,
  }), false)
  assert.equal(meetingUnmountShouldEnd({
    finalized: true, meetingId: "mtg_1", phase: "recording", continuous: true,
  }), false)
})

test("MeetingPanel uses the stop decisions instead of skipping continuous capture", () => {
  const panel = fs.readFileSync(path.join(repoRoot, "chrome-extension/src/sidepanel/components/MeetingPanel.tsx"), "utf8")
  assert.match(panel, /meetingDisconnectAction\(/)
  assert.match(panel, /meetingStopDrainAction\(/)
  assert.match(panel, /meetingStopClickAction\(/)
  assert.match(panel, /meetingRuntimeErrorText\(/)
  assert.match(panel, /meetingUnmountShouldEnd\(/)
  assert.match(panel, /仍在结束/)
  assert.doesNotMatch(panel, /capturePhase !== "stopping" \|\| continuousRef\.current/)
  assert.doesNotMatch(panel, /companionConnected \|\| continuousRef\.current/)
  assert.match(panel, /DESKTOP_SELECTION_FAILURE_CODES\.includes\(code\) \|\| phaseRef\.current === "starting"\)[\s\S]{0,240}finalizeCapture\(/)
  assert.doesNotMatch(panel, /stillLive && id && !continuousRef\.current/)
})

test("G-019: createMeetingRuntimeChannel honors disconnectGraceMs and cancels loss on reconnect", async () => {
  const listeners = new Set<(msg: any) => unknown>()
  const prevChrome = (globalThis as any).chrome
  ;(globalThis as any).chrome = {
    runtime: {
      onMessage: {
        addListener: (fn: any) => listeners.add(fn),
        removeListener: (fn: any) => listeners.delete(fn),
      },
      sendMessage: () => {},
    },
  }
  try {
    let lost = 0
    const ch = createMeetingRuntimeChannel(() => {}, () => { lost += 1 }, { disconnectGraceMs: 60 })
    // Transient disconnect followed by quick reconnect must NOT kill the channel.
    for (const fn of listeners) fn({ type: "thread.mutation.connection", state: "reconnecting" })
    await new Promise(r => setTimeout(r, 20))
    assert.equal(lost, 0)
    assert.equal(ch.closed, false)
    for (const fn of listeners) fn({ type: "thread.mutation.connection", state: "connected" })
    await new Promise(r => setTimeout(r, 70))
    assert.equal(lost, 0)
    assert.equal(ch.closed, false)

    // Sustained disconnect past grace fires onLost once.
    for (const fn of listeners) fn({ type: "thread.mutation.connection", state: "disconnected" })
    await new Promise(r => setTimeout(r, 90))
    assert.equal(lost, 1)
    assert.equal(ch.closed, true)
    ch.destroy()
  } finally {
    ;(globalThis as any).chrome = prevChrome
  }
})
