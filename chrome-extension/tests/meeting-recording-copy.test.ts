// #987 — workbench microphone meetings keep a local playback WAV.
// The guide and the pre-recording notice used to say that WAV is not kept.

import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import {
  endedRecordingStatus,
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
})

test("the panel and the user guide no longer say the workbench keeps no WAV", () => {
  const panel = readFileSync(join(process.cwd(), "src/sidepanel/components/MeetingPanel.tsx"), "utf8")
  const guide = readFileSync(join(process.cwd(), "../docs/meeting-and-dictation-user-guide.md"), "utf8")
  for (const sentence of RETIRED) {
    assert.ok(!panel.includes(sentence), sentence)
    assert.ok(!guide.includes(sentence), sentence)
  }
  assert.ok(panel.includes("preRecordRetentionNotice(props.purpose, desktopInput)"))
  assert.ok(panel.includes("endedRecordingStatus("))
  assert.ok(guide.includes("可回放的 WAV"))
  assert.ok(guide.includes("播放录音"))
})
