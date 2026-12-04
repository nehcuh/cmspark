/**
 * Authoritative status & occupancy copy table shared by `summoner/client.ts`,
 * `summoner-web.ts` server-side status formatting, and the Mini Quick-Chat
 * HTML client script. Eliminates 3 drifted copies of lease/queue labels (G-036).
 */
export const SUMMONER_STATUS_LABELS: Readonly<Record<string, string>> = Object.freeze({
  run_active: "本轮还在跑 · 回车纠偏或排队",
  queue_full: "排队已满（最多 8 条）",
  steer_queue_full: "纠偏队列已满",
  idle_enqueue: "空闲时直接发送，不必排队",
  empty_steer: "纠偏内容为空",
  empty_enqueue: "排队内容为空",
  no_active_run: "没有进行中的一轮",
  OVERLAY_STANDBY: "侧栏占用了输入",
  LEASE_REV_MISMATCH: "侧栏占用了输入",
  LEASE_HOLDER_SURFACE_MISMATCH: "侧栏占用了输入",
  pack_not_overlay_eligible: "这个场景需要确认台批准",
  pack_trust_cookie_present: "当前对话有信任快照，请在侧栏装配里换场景",
  pack_run_active: "等本轮结束后再套场景",
  settings_hint: "发送快捷键可在侧栏设置中修改",
})

export function resolveSummonerStatusCode(raw: string): string {
  if (raw.includes("OVERLAY_STANDBY")) return "OVERLAY_STANDBY"
  if (raw.includes("LEASE_REV_MISMATCH")) return "LEASE_REV_MISMATCH"
  if (raw.includes("BROWSER_UNAVAILABLE")) return "BROWSER_UNAVAILABLE"
  return raw
}

/**
 * Masks `〔...〕` meeting transcript citations before Markdown rendering so
 * `*`, `_`, backticks, or `[link]` inside quoted speech cannot split the
 * citation span across DOM nodes before `linkMeetingQuotes` runs (G-036).
 */
export function renderMeetingMinutesHtml(
  md: string,
  renderMd: (text: string) => string,
  escapeHtml: (text: string) => string,
): string {
  const quotes: string[] = []
  const masked = String(md || "").replace(/〔[^〔〕\n]+〕/g, (match) => {
    const idx = quotes.push(match) - 1
    return `CMMEETINGQUOTE${idx}TOKEN`
  })
  const html = renderMd(masked)
  if (!quotes.length) return html
  return html.replace(/CMMEETINGQUOTE(\d+)TOKEN/g, (_m, idx) => {
    const q = quotes[Number(idx)]
    return q !== undefined ? escapeHtml(q) : ""
  })
}
