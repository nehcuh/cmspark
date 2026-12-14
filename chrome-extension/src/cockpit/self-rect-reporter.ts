/**
 * #723: the cockpit page is the only source of a trusted self-UI registration
 * — it knows its own screen position and the display scale it was measured in.
 * Reporting never changes the visibility of a waiting cockpit.
 *
 * The page reports on its own when its rect changed or when its heartbeat is
 * due, and always when it is asked (PR #1082 review 6.4). The asking is the
 * service worker's: a page whose window is covered has its timers throttled,
 * so its own reports can arrive close to a minute apart, while a message to
 * the page is not delayed. The worker asks on each of its wake-ups, so the
 * time a registration can go without a refresh is bounded by the worker's
 * period, not by the page's timers.
 *
 * Plain logic with an injected clock and timer, so that the margins between
 * the two periods and the registration's expiry can be tested.
 */
export type SelfRect = { x: number; y: number; width: number; height: number; scale: number }
export type SelfRectMessage = SelfRect & { type: "cockpit.self_rect" }

/** How often the page looks at its own rect while it runs. */
export const SELF_RECT_CHECK_MS = 1000
/** A rect that did not change is reported again after this long. */
export const SELF_RECT_HEARTBEAT_MS = 30_000

export type SelfRectReporter = {
  /** Reports when the rect changed or the heartbeat is due. The first call always reports. */
  report(): void
  /** The worker asked for the rect: reports at once. */
  request(): void
  /** The page became visible again after being covered: reports at once. */
  visible(): void
  /** The page is going away: nothing is reported from here on, and the timer stops. */
  stop(): void
}

export function createSelfRectReporter(deps: {
  measure(): SelfRect
  send(message: SelfRectMessage): void
  /** Runs `tick` every `ms` until the function it returns is called. */
  every(tick: () => void, ms: number): () => void
  now?: () => number
}): SelfRectReporter {
  let last = ""
  let lastSentAt = Number.NEGATIVE_INFINITY
  let running = true
  const now = () => (deps.now ?? Date.now)()
  const keyOf = (rect: SelfRect) => `${rect.x},${rect.y},${rect.width},${rect.height},${rect.scale}`
  const send = (rect: SelfRect) => {
    last = keyOf(rect)
    lastSentAt = now()
    try { deps.send({ type: "cockpit.self_rect", ...rect }) } catch { /* best-effort */ }
  }
  const report = () => {
    if (!running) return
    const rect = deps.measure()
    if (keyOf(rect) !== last || now() - lastSentAt >= SELF_RECT_HEARTBEAT_MS) send(rect)
  }
  // A request and a return to visibility are never held back, not by an
  // unchanged rect and not by the heartbeat interval.
  const atOnce = () => { if (running) send(deps.measure()) }
  const stopTimer = deps.every(report, SELF_RECT_CHECK_MS)
  return { report, request: atOnce, visible: atOnce, stop() { running = false; stopTimer() } }
}
