import { isSafeMeetingId } from "./meeting-paths"

export function validMeetingLiveMessage(m: any): boolean {
  if (m.v !== 1 || !isSafeMeetingId(m.meeting_id ?? m.id)) return false
  const only = (...keys: string[]) => Object.keys(m).every(key => ["v", "type", "meeting_id", "id", "action", ...keys].includes(key))
  const uuid = (s: unknown) => typeof s === "string" && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(s)
  if (m.type === "meeting.material") {
    if (m.action === "catalog" || m.action === "list") return only()
    if (m.action === "remove") return only("key") && typeof m.key === "string" && /^[\da-f]{64}$/.test(m.key)
    if (m.action !== "add" || !["skill", "knowledge"].includes(m.kind)) return false
    if (m.file) return only("kind", "file") && typeof m.file.name === "string" && m.file.name.length <= 255 &&
      typeof m.file.content === "string" && m.file.content.length <= Math.ceil(7 * 1024 * 1024 / 3) * 4
    return only("kind", "doc_id") && typeof m.doc_id === "string" && !!m.doc_id && m.doc_id.length <= 512
  }
  if (m.type !== "meeting.live") return false
  if (m.action === "cancel") return only("token") && uuid(m.token)
  if (m.action === "prepare") return only()
  return m.action === "run" && only("token", "run") && uuid(m.token) && uuid(m.run)
}
