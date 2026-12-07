/**
 * What the workbench tells the user about a local playback recording.
 * #987: a workbench microphone meeting (purpose "meeting", not desktop)
 * saves a WAV under the meeting's recordings/ and does not offer a switch.
 * Ending the recording only drops the temporary audio/ directory, and that
 * flag is also true when the directory was already absent — it is not proof
 * the playback file was removed. The file goes away with the meeting.
 * Transcribe and the sidebar entry do not pass save_recording.
 */

export type MeetingRecordingPurpose = "meeting" | "transcribe" | undefined

export function savesPlaybackRecording(purpose: MeetingRecordingPurpose, desktop: boolean): boolean {
  return purpose === "meeting" && !desktop
}

export function preRecordRetentionNotice(purpose: MeetingRecordingPurpose, desktop: boolean): string {
  if (purpose === "meeting" && desktop) {
    return "识别用的临时音频在结束时删除。画面和所选声音另存在本机，删除这场会议时一并清除。"
  }
  if (purpose === "meeting") {
    return "麦克风录制会在本机保存一份可回放的录音，没有单独的保留开关；删除这场会议时一并删除。识别用的临时音频不保留。"
  }
  return "这次录制不另存可回放的录音。识别用的临时音频在结束时删除，界面没有保留开关。"
}

export function endedRecordingStatus(status: string, audioDeleted: boolean, savedPlayback: boolean): string {
  if (!audioDeleted) return status
  if (savedPlayback) return `${status} · 结束不会删掉可回放的录音`
  return `${status} · 音频已按默认策略删除`
}
