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

/** #860: meeting transcription is not the chat external setting. */
export const MEETING_SETTINGS_ARE_SEPARATE = "会议转写使用单独的设置。"
/** Shown only when this entry is actually using on-device recognition. */
export const MEETING_STAYS_ON_DEVICE = "这段会议音频在本机识别，不会按聊天的外部转写设置发送。"
/**
 * #879 confirmation. Still true when the meeting recipient happens to equal
 * the chat external address: the send follows this confirmation, not the chat setting.
 */
export const MEETING_RECIPIENT_IS_ITS_OWN = "这是会议转写自己的接收方，不读取聊天的外部转写设置。地址与聊天外部转写相同，也仍是这次确认的会议接收方。"

export function meetingOutboundNotice(target: { mode: "local" | "external"; normalizedUrl: string } | null): string {
  if (!target) return MEETING_SETTINGS_ARE_SEPARATE
  if (target.mode === "external") {
    const recipient = target.normalizedUrl ? `本次会议接收方：${target.normalizedUrl}。` : "本次会议接收方尚未配置。"
    return `${MEETING_SETTINGS_ARE_SEPARATE}${recipient}${MEETING_RECIPIENT_IS_ITS_OWN}`
  }
  return `${MEETING_SETTINGS_ARE_SEPARATE}${MEETING_STAYS_ON_DEVICE}`
}
