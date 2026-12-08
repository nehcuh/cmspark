// #987 — workbench microphone meetings keep a local playback WAV.
// The guide and the pre-recording notice used to say that WAV is not kept.

import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import {
  endedRecordingStatus,
  endedRetentionNotice,
  MEETING_RECIPIENT_IS_ITS_OWN,
  MEETING_SETTINGS_ARE_SEPARATE,
  MEETING_STAYS_ON_DEVICE,
  meetingOutboundNotice,
  meetingStatusAfterEvent,
  preRecordRetentionNotice,
  savesPlaybackRecording,
} from "../src/sidepanel/voice/meeting-recording-copy"

const RETIRED = [
  "个人工作台的连续录制默认不留 WAV",
  "工作台连续录制默认删音频",
  "工作台连续录制结束仍默认删音频",
  "默认结束录制后删除会议目录下音频",
]

test("only a workbench microphone meeting saves a playback recording", () => {
  assert.equal(savesPlaybackRecording("meeting", false), true)
  assert.equal(savesPlaybackRecording("meeting", true), false)
  assert.equal(savesPlaybackRecording("transcribe", false), false)
  assert.equal(savesPlaybackRecording(undefined, false), false)
})

test("the pre-recording notice matches the entry that is about to start", () => {
  const mic = preRecordRetentionNotice("meeting", false)
  assert.match(mic, /可回放的录音/)
  assert.match(mic, /没有单独的保留开关/)
  assert.match(mic, /删除这场会议时一并删除/)
  assert.ok(!mic.includes("不留"))
  assert.ok(!mic.includes("保留选项"))

  const desktop = preRecordRetentionNotice("meeting", true)
  assert.match(desktop, /画面和所选声音另存在本机/)
  assert.ok(!desktop.includes("不留"))

  for (const purpose of ["transcribe", undefined] as const) {
    const notice = preRecordRetentionNotice(purpose, false)
    assert.match(notice, /不另存可回放的录音/)
    assert.ok(!notice.includes("会在本机保存"), purpose ?? "sidebar")
  }
})

test("ending a saved microphone recording does not say that playback file was deleted", () => {
  assert.equal(endedRecordingStatus("ready", false, true), "ready")
  const kept = endedRecordingStatus("ready", true, true)
  assert.match(kept, /可回放的录音/)
  assert.ok(!kept.includes("已按默认策略删除"))
  assert.equal(endedRecordingStatus("ready", true, false), "ready · 音频已按默认策略删除")
  assert.equal(endedRetentionNotice(true, true), "结束不会删掉可回放的录音")
  assert.equal(endedRetentionNotice(false, true), "结束不会删掉可回放的录音")
  assert.equal(endedRetentionNotice(true, false), "音频已按默认策略删除")
  assert.equal(endedRetentionNotice(false, false), null)
})

test("a later meeting update restores status without clearing the playback result", () => {
  const ended = meetingStatusAfterEvent(
    { status: "recording", endedRetention: null },
    { type: "meeting.ended", meetingId: "mtg-1", status: "ready", audioDeleted: true },
    true,
  )
  assert.equal(ended.endedRetention?.text, "结束不会删掉可回放的录音")
  const updated = meetingStatusAfterEvent(
    ended,
    { type: "meeting.updated", meetingId: "mtg-1", status: "ready" },
    true,
  )
  assert.equal(updated.status, "ready")
  assert.equal(updated.endedRetention?.text, "结束不会删掉可回放的录音")
  const transcribe = meetingStatusAfterEvent(
    { status: "recording", endedRetention: null },
    { type: "meeting.ended", meetingId: "mtg-2", status: "ready", audioDeleted: true },
    false,
  )
  assert.equal(transcribe.endedRetention?.text, "音频已按默认策略删除")
  assert.equal(meetingStatusAfterEvent(transcribe, { type: "meeting.updated", meetingId: "mtg-2", status: "ready" }, false).endedRetention?.text, "音频已按默认策略删除")
})

test("on-device meeting audio is not described as following the chat external setting", () => {
  const local = meetingOutboundNotice({ mode: "local", normalizedUrl: "http://127.0.0.1:9/v1/audio/transcriptions" })
  assert.ok(local.includes(MEETING_SETTINGS_ARE_SEPARATE))
  assert.ok(local.includes(MEETING_STAYS_ON_DEVICE))
  assert.ok(!local.includes("本次会议接收方"))
  const unknown = meetingOutboundNotice(null)
  assert.equal(unknown, MEETING_SETTINGS_ARE_SEPARATE)
  assert.ok(!unknown.includes("在本机识别"))
})

test("a meeting-specific external recipient stays the confirmed recipient even when the address matches chat", () => {
  const same = "http://127.0.0.1:9/v1/audio/transcriptions"
  const external = meetingOutboundNotice({ mode: "external", normalizedUrl: same })
  assert.ok(external.startsWith(MEETING_SETTINGS_ARE_SEPARATE))
  assert.ok(external.includes(`本次会议接收方：${same}`))
  assert.ok(external.includes(MEETING_RECIPIENT_IS_ITS_OWN))
  assert.ok(!external.includes("地址与聊天外部转写相同"))
  assert.ok(!external.includes(MEETING_STAYS_ON_DEVICE))
  const unconfigured = meetingOutboundNotice({ mode: "external", normalizedUrl: "" })
  assert.ok(unconfigured.includes("尚未配置"))
  assert.ok(!unconfigured.includes(MEETING_STAYS_ON_DEVICE))
})

test("the panel and the user guide no longer say the workbench keeps no WAV", () => {
  const panel = readFileSync(join(process.cwd(), "src/sidepanel/components/MeetingPanel.tsx"), "utf8")
  const guide = readFileSync(join(process.cwd(), "../docs/meeting-and-dictation-user-guide.md"), "utf8")
  for (const sentence of RETIRED) {
    assert.ok(!panel.includes(sentence), sentence)
    assert.ok(!guide.includes(sentence), sentence)
  }
  assert.ok(panel.includes("preRecordRetentionNotice(props.purpose, desktopInput)"))
  assert.ok(panel.includes("meetingStatusAfterEvent("))
  assert.ok(panel.includes("MeetingCaptureNotices({"))
  assert.ok(panel.includes("<li>会创建本地会话产物"))
  assert.ok(panel.includes("<MeetingEndedLine"))
  assert.ok(panel.includes('data-testid="meeting-save-status"'))
  const saveAt = panel.indexOf('data-testid="meeting-save-status"')
  assert.ok(!panel.slice(saveAt, saveAt + 180).includes("endedRetention"))
  const disclosure = readFileSync(join(process.cwd(), "src/sidepanel/components/meeting-capture-disclosure.tsx"), "utf8")
  const noticeAt = disclosure.indexOf('data-testid="meeting-outbound-notice"')
  const retentionAt = disclosure.indexOf('data-testid="meeting-retention-notice"')
  const startAt = disclosure.indexOf('data-testid="meeting-start-capture"')
  assert.ok(noticeAt > 0 && retentionAt > noticeAt && startAt > retentionAt)
  assert.ok(panel.includes("meetingOutboundNotice(liveTarget)"))
  assert.ok(guide.includes("可回放的 WAV"))
  assert.ok(guide.includes("播放录音"))
  assert.ok(guide.includes("确认过会议隐私说明"))
  assert.ok(guide.includes(MEETING_SETTINGS_ARE_SEPARATE))
  assert.ok(guide.includes(MEETING_STAYS_ON_DEVICE))
  assert.ok(guide.includes("和聊天外部转写填成同一个地址时，发送仍按这次确认的会议接收方"))
  assert.ok(!guide.includes("地址与聊天外部转写相同"))
  const settings = readFileSync(join(process.cwd(), "src/sidepanel/components/SettingsModelUses.tsx"), "utf8")
  assert.ok(settings.includes("麦克风与导入共用外部转写"))
  assert.ok(!settings.includes("导入用外部转写"))
  assert.ok(!settings.includes("导入音频可选择外部转写"))
})
