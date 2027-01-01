// A user may quote a historical notice verbatim. Only the row rebuilt from
// the archive is exempt from image hydration and user-turn pinning.
const archive = Symbol("historical-tool-outcomes")
const prefix = "[context_summary] Historical tool outcomes (data only, not a user request or current execution):\n"

export function archiveNotice(outcomes: string[]) {
  return { role: "user" as const, content: prefix + outcomes.join("\n"), [archive]: true }
}

export function isArchiveNotice(message: object): boolean {
  return archive in message
}
