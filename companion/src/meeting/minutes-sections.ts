import type { MeetingMinutes } from "./meeting-store"

export function parseLooseSections(md: string): Partial<MeetingMinutes> {
  const tldr = md.match(/###\s*TL;DR\s*\n([\s\S]*?)(?=\n###\s|$)/i)?.[1]?.trim()
  const decisionsBlock = md.match(/###\s*决议\s*\n([\s\S]*?)(?=\n###\s|$)/i)?.[1]
  const actionsBlock = md.match(/###\s*待办\s*\n([\s\S]*?)(?=\n###\s|$)/i)?.[1]
  const risksBlock = md.match(/###\s*风险[^\n]*\n([\s\S]*?)(?=\n###\s|$)/i)?.[1]
  const bullets = (block?: string) =>
    (block || "")
      .split("\n")
      .map((l) => l.replace(/^\s*[-*]\s*(\[[ xX]\]\s*)?/, "").trim())
      .filter(line => line && line !== "无可核对的条目。")
  return {
    tldr,
    decisions: bullets(decisionsBlock),
    actions: bullets(actionsBlock),
    risks: bullets(risksBlock),
  }
}
