// Render and click the capture disclosure. Privacy acknowledgement must not
// remove the playback sentence, and a later meeting.updated must not remove
// the ended line. Same and different loopback addresses share one wording.

import test from "node:test"
import assert from "node:assert/strict"
import { createElement, isValidElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { MeetingCaptureNotices, MeetingEndedLine, MeetingPrivacyGate, MeetingSendConfirm } from "../src/sidepanel/components/meeting-capture-disclosure"
import { meetingExternalConfirmation } from "../src/sidepanel/voice/meeting-external-asr"
import {
  MEETING_RECIPIENT_IS_ITS_OWN,
  MEETING_STAYS_ON_DEVICE,
  meetingLiveConfirmation,
  meetingOutboundNotice,
  meetingStatusAfterEvent,
  preRecordRetentionNotice,
} from "../src/sidepanel/voice/meeting-recording-copy"

const DIFFERENT = "http://127.0.0.1:61257/v1/audio/transcriptions"
const SAME = "http://127.0.0.1:61256/v1/audio/transcriptions"
const FALSE_SAME = "地址与聊天外部转写相同"

function kids(node: any): any[] {
  const raw = node?.props?.children
  if (raw == null || raw === false || raw === true) return []
  return Array.isArray(raw) ? raw : [raw]
}

function textOf(node: any): string {
  if (node == null || typeof node === "boolean") return ""
  if (typeof node === "string" || typeof node === "number") return String(node)
  if (typeof node !== "object") return ""
  return kids(node).map(textOf).join("")
}

function findButton(node: any, label: string): any {
  let found: any = null
  const walk = (current: any) => {
    if (!current || typeof current !== "object") return
    if (current.type === "button" && textOf(current) === label) found = current
    for (const child of kids(current)) walk(child)
  }
  walk(node)
  if (!found) assert.fail(`missing button ${label}`)
  return found
}

function notices(acked: boolean, retention: string, onStart: () => void) {
  return MeetingCaptureNotices({
    outbound: meetingOutboundNotice({ mode: "local", normalizedUrl: "" }),
    retention,
    startDisabled: !acked,
    startLabel: "开始录制",
    startStyle: {},
    blocker: acked ? "" : "请先确认下方的隐私说明",
    onStart,
  })
}

test("after 我已了解 the playback sentence stays and 开始录制 can be clicked", () => {
  const retention = preRecordRetentionNotice("meeting", false)
  let acked = false
  let started = 0
  const gate = () => MeetingPrivacyGate({ acked, onAck: () => { acked = true }, buttonStyle: {}, children: retention })
  const before = renderToStaticMarkup(notices(acked, retention, () => { started += 1 }))
  assert.match(before, /可回放的录音/)
  assert.match(before, /识别用的临时音频不保留/)
  assert.match(before, /disabled/)
  assert.ok(!before.includes("<details"))
  assert.equal(findButton(notices(acked, retention, () => { started += 1 }), "开始录制").props.disabled, true)
  findButton(gate(), "我已了解").props.onClick()
  assert.equal(acked, true)
  assert.equal(renderToStaticMarkup(gate()), "")
  const after = renderToStaticMarkup(notices(acked, retention, () => { started += 1 }))
  assert.match(after, /可回放的录音/)
  assert.match(after, /识别用的临时音频不保留/)
  assert.ok(!after.includes("disabled"))
  assert.ok(after.indexOf("meeting-retention-notice") < after.indexOf("meeting-start-capture"))
  findButton(notices(acked, retention, () => { started += 1 }), "开始录制").props.onClick()
  assert.equal(started, 1)
})

test("opening an already acknowledged meeting still shows the real retention line", () => {
  const cases = [
    ["meeting", false, /可回放的录音/],
    ["meeting", true, /画面和所选声音另存在本机/],
    ["transcribe", false, /不另存可回放的录音/],
  ] as const
  for (const [purpose, desktop, expected] of cases) {
    const retention = preRecordRetentionNotice(purpose, desktop)
    const html = renderToStaticMarkup(notices(true, retention, () => {}))
    assert.match(html, expected)
    assert.match(html, /临时音频/)
    assert.ok(!html.includes("disabled"))
    assert.equal(renderToStaticMarkup(MeetingPrivacyGate({ acked: true, onAck: () => {}, buttonStyle: {}, children: retention })), "")
  }
})

test("ending then updating still renders the playback result, not the raw ready status", () => {
  const ended = meetingStatusAfterEvent(
    { status: "recording", endedRetention: null },
    { type: "meeting.ended", meetingId: "mtg-mic", status: "ready", audioDeleted: true },
    true,
  )
  const updated = meetingStatusAfterEvent(ended, { type: "meeting.updated", meetingId: "mtg-mic", status: "ready" }, true)
  const shown = renderToStaticMarkup(createElement(MeetingEndedLine, { text: updated.endedRetention?.text ?? null }))
  assert.match(shown, /结束不会删掉可回放的录音/)
  assert.ok(!(updated.status.startsWith("已保存") || updated.status.startsWith("正在保存")))
  const other = meetingStatusAfterEvent(
    { status: "recording", endedRetention: null },
    { type: "meeting.ended", meetingId: "mtg-text", status: "ready", audioDeleted: true },
    false,
  )
  const otherUpdated = meetingStatusAfterEvent(other, { type: "meeting.updated", meetingId: "mtg-text", status: "ready" }, false)
  assert.match(renderToStaticMarkup(createElement(MeetingEndedLine, { text: otherUpdated.endedRetention?.text ?? null })), /音频已按默认策略删除/)
  const keptAudio = meetingStatusAfterEvent(
    { status: "recording", endedRetention: null },
    { type: "meeting.ended", meetingId: "mtg-keep", status: "ready", audioDeleted: false },
    false,
  )
  assert.equal(renderToStaticMarkup(createElement(MeetingEndedLine, { text: keptAudio.endedRetention?.text ?? null })), "")
})

test("live and import confirmation stay true for different and identical loopback addresses", () => {
  for (const url of [DIFFERENT, SAME]) {
    let confirmed = 0
    let cancelled = 0
    const live = MeetingSendConfirm({
      label: "确认实时会议转写",
      copy: meetingLiveConfirmation("麦克风音频", url, "fixture-meeting"),
      confirmLabel: "确认发送麦克风音频并开始",
      confirmStyle: {},
      cancelStyle: {},
      onConfirm: () => { confirmed += 1 },
      onCancel: () => { cancelled += 1 },
    })
    const liveHtml = renderToStaticMarkup(live)
    assert.ok(liveHtml.includes(url), url)
    assert.ok(liveHtml.includes("fixture-meeting"))
    assert.ok(liveHtml.includes(MEETING_RECIPIENT_IS_ITS_OWN))
    assert.ok(!liveHtml.includes(FALSE_SAME), url)
    assert.ok(!liveHtml.includes(MEETING_STAYS_ON_DEVICE))
    findButton(live, "取消").props.onClick()
    assert.equal(cancelled, 1)
    assert.equal(confirmed, 0)

    const imported = meetingExternalConfirmation("tone.wav", { normalizedUrl: url, model: "fixture-meeting" }, 2, 1)
    const importView = MeetingSendConfirm({
      label: "确认发送导入录音",
      copy: imported,
      confirmLabel: "确认发送并转写",
      confirmStyle: {},
      cancelStyle: {},
      onConfirm: () => { confirmed += 1 },
      onCancel: () => { cancelled += 1 },
    })
    const importHtml = renderToStaticMarkup(importView)
    assert.ok(importHtml.includes(url), url)
    assert.ok(importHtml.includes("tone.wav"))
    assert.ok(importHtml.includes(MEETING_RECIPIENT_IS_ITS_OWN))
    assert.ok(!importHtml.includes(FALSE_SAME), url)
    assert.ok(!importHtml.includes("不会按聊天的外部转写设置发送"))
    findButton(importView, "取消").props.onClick()
    assert.equal(cancelled, 2)
    assert.equal(confirmed, 0)
    assert.equal(isValidElement(importView), true)
  }
  const outboundDifferent = meetingOutboundNotice({ mode: "external", normalizedUrl: DIFFERENT })
  const outboundSame = meetingOutboundNotice({ mode: "external", normalizedUrl: SAME })
  for (const notice of [outboundDifferent, outboundSame]) {
    assert.ok(notice.includes(MEETING_RECIPIENT_IS_ITS_OWN))
    assert.ok(!notice.includes(FALSE_SAME))
  }
  assert.ok(outboundDifferent.includes(DIFFERENT))
  assert.ok(!outboundDifferent.includes(SAME))
  assert.ok(outboundSame.includes(SAME))
})
