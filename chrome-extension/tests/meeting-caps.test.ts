import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import {
  MEETING_LIVE_HARD_CAP_MS,
  MEETING_LIVE_SOFT_CAP_MS,
  MEETING_AUDIO_IMPORT_MAX_DURATION_SEC,
  MEETING_STOP_FAILSAFE_MS,
  MEETING_DISCONNECT_FINALIZE_MS,
  clampMeetingHardCapMs,
  formatMeetingElapsed,
  meetingLiveInterimHint,
  meetingMinutesSendPlan,
  MEETING_MINUTES_GENERATING_LABEL,
  MEETING_MINUTES_WATCHDOG_MS,
} from "../src/sidepanel/voice/meeting-caps"

// Works from .test-dist/tests (npm test) and from tests/ (direct node --test).
const repoRoot = path.resolve(__dirname, path.basename(path.dirname(__dirname)) === ".test-dist" ? "../../.." : "../..")

test("meeting live caps are 2h soft / 3h hard", () => {
  assert.equal(MEETING_LIVE_SOFT_CAP_MS, 2 * 60 * 60_000)
  assert.equal(MEETING_LIVE_HARD_CAP_MS, 3 * 60 * 60_000)
  assert.equal(MEETING_AUDIO_IMPORT_MAX_DURATION_SEC, 3 * 3600)
})

test("formatMeetingElapsed h:mm:ss after one hour", () => {
  assert.equal(formatMeetingElapsed(65_000), "1:05")
  assert.equal(formatMeetingElapsed(3_661_000), "1:01:01")
  assert.equal(formatMeetingElapsed(0), "0:00")
})

test("clampMeetingHardCapMs", () => {
  assert.equal(clampMeetingHardCapMs(1000), 60_000)
  assert.equal(clampMeetingHardCapMs(MEETING_LIVE_HARD_CAP_MS), MEETING_LIVE_HARD_CAP_MS)
  assert.equal(clampMeetingHardCapMs(99 * 60 * 60_000), MEETING_LIVE_HARD_CAP_MS)
})

test("meetingLiveInterimHint: stopping must not keep the 正在听 8s copy", () => {
  assert.equal(MEETING_STOP_FAILSAFE_MS, 20_000)
  assert.equal(MEETING_DISCONNECT_FINALIZE_MS, 5_000)
  assert.ok(
    MEETING_DISCONNECT_FINALIZE_MS < MEETING_STOP_FAILSAFE_MS,
    "disconnect debounce must fire before stop failsafe",
  )
  assert.equal(
    meetingLiveInterimHint({
      phase: "stopping",
      interimText: "",
      nearRealtime: true,
      refinePending: 0,
    }),
    "正在结束…等待最后一段识别",
  )
  assert.match(
    meetingLiveInterimHint({
      phase: "recording",
      interimText: "",
      nearRealtime: true,
      refinePending: 0,
    }),
    /正在听/,
  )
})

test("meetingMinutesSendPlan defers when Companion is down (do not stick 生成中)", () => {
  assert.equal(meetingMinutesSendPlan(true), "send")
  assert.equal(meetingMinutesSendPlan(false), "defer-reconnect")
})

test("minutes watchdog outlasts the Companion's 180s budget; the old 90s sat on the measured 89.6s", () => {
  // Real incident: 2-minute meeting, 524-char transcript, local proxy at reasoning_effort=high —
  // 89.6s inside generateMeetingMinutes. Companion now allows 180s; if this watchdog fired first
  // the panel would claim "no result" while the server was still generating and allow a resubmit
  // into generation_busy. Read the real companion constant so the two cannot drift apart silently.
  const prompt = fs.readFileSync(path.join(repoRoot, "companion/src/meeting/minutes-prompt.ts"), "utf8")
  const serverBudget = Number(/export const MEETING_MINUTES_TIMEOUT_MS = ([\d_]+)/.exec(prompt)?.[1].replace(/_/g, ""))
  assert.equal(serverBudget, 180_000)
  assert.equal(MEETING_MINUTES_WATCHDOG_MS, 190_000)
  assert.ok(MEETING_MINUTES_WATCHDOG_MS > serverBudget, "client watchdog must be strictly greater than the server budget")
  assert.ok(MEETING_MINUTES_WATCHDOG_MS - serverBudget <= 15_000, "only slightly longer: a lost reply must still surface promptly")
  assert.ok(MEETING_MINUTES_WATCHDOG_MS < 5 * 60_000, "bounded, never an infinite wait")
})

test("in-flight minutes copy says 1–3 minutes and the panel does not auto-resubmit", () => {
  assert.match(MEETING_MINUTES_GENERATING_LABEL, /生成中/)
  assert.match(MEETING_MINUTES_GENERATING_LABEL, /1–3 分钟/)
  const panel = fs.readFileSync(path.join(repoRoot, "chrome-extension/src/sidepanel/components/MeetingPanel.tsx"), "utf8")
  assert.match(panel, /pendingGenerate \? MEETING_MINUTES_GENERATING_LABEL :/)
  // A watchdog expiry must leave the decision to the user: no retry flag, no resend.
  const watchdog = panel.slice(panel.indexOf("if (!pendingGenerate) return"), panel.indexOf("}, [pendingGenerate])"))
  assert.match(watchdog, /retryGenerateOnReconnectRef\.current = false/)
  assert.doesNotMatch(watchdog, /sendMinutesJob\(/)
  assert.match(watchdog, /MEETING_MINUTES_WATCHDOG_MS/)
})
