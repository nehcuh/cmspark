import { createHash } from "node:crypto"
import type { SkillEngine } from "../skills/skill-engine"
import { importMeetingReference, MEETING_REFERENCE_MAX_CHARS } from "./meeting-reference"
import { loadMeeting, saveMeeting } from "./meeting-store"

export interface MeetingMaterial {
  key: string
  kind: "skill" | "knowledge"
  name: string
  text: string
}
export type MeetingLibrary = Pick<SkillEngine, "list" | "listKnowledge" | "get">

export function materialLabels(items: readonly MeetingMaterial[]) {
  return items.map(({ key, kind, name, text }) => ({ key, kind, name, chars: text.length }))
}

export function materialText(items: readonly MeetingMaterial[], kind: MeetingMaterial["kind"]) {
  return items.filter(item => item.kind === kind).map(item => item.name + "\n" + item.text).join("\n\n")
}

export async function changeMeetingMaterial(id: string, msg: any, library?: MeetingLibrary) {
  const error = (message: string) => ({ type: "meeting.material.error", message })
  let add: MeetingMaterial | undefined
  if (msg.action === "catalog") {
    if (!library) return error("本地资料库未就绪")
    const rows = (["skill", "knowledge"] as const).flatMap(kind =>
      (kind === "skill" ? library.list() : library.listKnowledge()).map(doc => ({
        kind, id: doc.id || doc.name, name: doc.title || doc.name,
      })))
    return { type: "meeting.material.result", catalog: rows }
  }
  if (msg.action === "add") {
    let name: string, text: string
    if (msg.file) {
      const parsed = await importMeetingReference(msg.file)
      if (!parsed.ok) return error(parsed.message)
      name = parsed.reference.name
      text = parsed.reference.text
    } else {
      const doc = library?.get(msg.doc_id)
      const catalog = msg.kind === "skill" ? library?.list() : library?.listKnowledge()
      if (!doc || !catalog?.some(row => (row.id || row.name) === msg.doc_id && row.name === doc.name)) return error("所选本地资料已不存在")
      name = doc.title || doc.name
      text = doc.content.trim()
    }
    if (!text || name.length > 255) return error("资料正文为空或标题过长")
    const key = createHash("sha256").update(JSON.stringify([msg.kind, name, text])).digest("hex")
    add = { key, kind: msg.kind, name, text }
  }
  // Resolve the latest selection after asynchronous document parsing.
  const meeting = loadMeeting(id)
  if (!meeting) return error("请先创建或打开会议")
  const items = meeting.materials ?? []
  const next = add && !items.some(item => item.key === add.key) ? [...items, add] :
    msg.action === "remove" ? items.filter(item => item.key !== msg.key) : items
  if (next.length > 16 || next.reduce((sum, item) => sum + item.name.length + item.text.length + 3, 0) > MEETING_REFERENCE_MAX_CHARS) {
    return error("每场会议最多选择 16 份资料，合计最多 100000 字")
  }
  if (next !== items) {
    meeting.materials = next
    saveMeeting(meeting)
  }
  return { type: "meeting.material.result", selected: materialLabels(next), stale: meeting.minutes?.stale }
}
