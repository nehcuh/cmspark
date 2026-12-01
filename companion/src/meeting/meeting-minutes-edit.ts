import { isSafeMeetingId } from "./meeting-paths"
import { MEETING_MINUTES_MAX_INPUT_CHARS } from "./minutes-prompt"
import type { TranscriptLine } from "./meeting-store"

export type TranscriptEdit = { before: string; after: string }
export type MinutesEdit = {
  expected_revision: string
  markdown: string
  expected_transcript?: string
  transcript_edits?: TranscriptEdit[]
}

export class MinutesEditError extends Error {
  constructor(readonly code: string, message: string) { super(message) }
}

export function validMinutesEdit(m: any): boolean {
  if (m?.v !== 1 || typeof m.id !== "string" || !m.id || m.id.length > 200 ||
      !isSafeMeetingId(m.meeting_id ?? m.id) ||
      typeof m.expected_revision !== "string" || !/^[a-f0-9]{64}$/.test(m.expected_revision) ||
      typeof m.markdown !== "string" || !m.markdown.trim() || m.markdown.length > MEETING_MINUTES_MAX_INPUT_CHARS) return false
  const edits = m.transcript_edits
  if (edits !== undefined && (!Array.isArray(edits) || edits.length > 32)) return false
  if (m.expected_transcript !== undefined && (typeof m.expected_transcript !== "string" || m.expected_transcript.length > MEETING_MINUTES_MAX_INPUT_CHARS)) return false
  if (!edits?.length) return true
  return typeof m.expected_transcript === "string" && edits.every((edit: TranscriptEdit) =>
    edit && typeof edit.before === "string" && !!edit.before.trim() && edit.before.length <= 4000 &&
    typeof edit.after === "string" && edit.after.length <= 4000 && edit.before !== edit.after && !/[\r\n]/.test(edit.before + edit.after))
}

/** Resolve every edit against the original utterance, so replacements cannot cascade. */
export function applyTranscriptEdits(lines: TranscriptLine[], edits: TranscriptEdit[]): TranscriptLine[] {
  const seen = new Set<TranscriptEdit>()
  let length = 0
  const updated = lines.map(line => {
    const ranges: { start: number; end: number; after: string }[] = []
    const occupied = new Uint8Array(line.text.length)
    let size = line.text.length
    for (const edit of edits) {
      let start = line.text.indexOf(edit.before)
      while (start >= 0) {
        const end = start + edit.before.length
        if (occupied.subarray(start, end).includes(1)) throw new MinutesEditError("overlapping_edits", "替换内容重叠，请分别应用")
        occupied.fill(1, start, end)
        ranges.push({ start, end, after: edit.after })
        seen.add(edit)
        size += edit.after.length - edit.before.length
        start = line.text.indexOf(edit.before, end)
      }
    }
    length += size
    if (length > MEETING_MINUTES_MAX_INPUT_CHARS) throw new MinutesEditError("transcript_too_long", "校订后的转写超过 200000 字")
    if (!ranges.length) return line
    let previous = 0
    const parts: string[] = []
    for (const range of ranges.sort((a, b) => a.start - b.start)) {
      parts.push(line.text.slice(previous, range.start), range.after)
      previous = range.end
    }
    parts.push(line.text.slice(previous))
    return { ...line, text: parts.join(""), source: "user_edit" as const }
  })
  if (seen.size !== edits.length) throw new MinutesEditError("transcript_changed", "转写中缺少预览的文字，请重新核对")
  return updated
}

export function checkEditedCitations(markdown: string, original: string, turns: readonly TranscriptLine[]): void {
  const citation = /〔([^〔〕\n]+)〕/gu
  const known = new Set(Array.from(original.matchAll(citation), match => match[1]))
  for (const [, quote] of markdown.matchAll(citation)) {
    if (known.has(quote)) continue
    if (quote.startsWith("画面:") || !turns.some(turn => turn.text.includes(quote))) {
      throw new MinutesEditError("invalid_minutes_citation", "引文无法核对。请保留原引用，或改用普通文字记录校订内容")
    }
  }
}
