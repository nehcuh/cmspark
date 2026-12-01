import { isSafeMeetingId } from "./meeting-paths"

type AssistMessage = {
  v: 1
  type: "meeting.prepare_assist" | "meeting.assist"
  id: string
  meeting_id?: string
  mode: "ask" | "edit"
  prompt: string
  consent_token?: string
  context_id?: string
}

export const isAssistRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value)
export const isAssistText = (value: unknown, max: number): value is string =>
  typeof value === "string" && value.length <= max && !!value.trim()
const isToken = (value: unknown) => typeof value === "string" &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(value)

export function validMeetingAssistMessage(value: unknown): value is AssistMessage {
  if (!isAssistRecord(value) || value.v !== 1 || !isAssistText(value.id, 200) ||
      (value.type !== "meeting.prepare_assist" && value.type !== "meeting.assist")) return false
  const id = value.meeting_id ?? value.id
  return typeof id === "string" && isSafeMeetingId(id) &&
    (value.mode === "ask" || value.mode === "edit") && isAssistText(value.prompt, 4000) &&
    (value.context_id === undefined || isToken(value.context_id)) &&
    (value.type === "meeting.assist" ? isToken(value.consent_token) : value.consent_token === undefined)
}
