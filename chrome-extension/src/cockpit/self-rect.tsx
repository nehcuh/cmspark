import { useEffect } from "react"
import { createSelfRectReporter } from "./self-rect-reporter"

/**
 * #723: the cockpit page is the only source of a trusted self-UI registration —
 * it knows its own screen position and the display scale it was measured in.
 * Reports on change and on a heartbeat so the companion's registration stays
 * fresh, and at once when the service worker asks or when the page becomes
 * visible again (PR #1082 review 6.4). It never changes visibility.
 */
export function CockpitSelfRect() {
  useEffect(() => {
    const reporter = createSelfRectReporter({
      measure: () => ({ x: window.screenX, y: window.screenY, width: window.outerWidth, height: window.outerHeight, scale: window.devicePixelRatio }),
      send: message => { try { chrome.runtime.sendMessage(message).catch(() => {}) } catch { /* best-effort */ } },
      every: (tick, ms) => { const timer = window.setInterval(tick, ms); return () => window.clearInterval(timer) },
    })
    // The worker asks for the rect on its own clock. A covered page has its
    // timers throttled; a message to it is not delayed, so this is answered
    // whatever the page's timers are doing.
    const onRequest = (message: { type?: unknown }, sender: { id?: string }) => {
      if (message?.type === "cockpit.rect.request" && sender?.id === chrome.runtime.id) reporter.request()
    }
    // Visible again after being covered: reported now, not at the next timer
    // tick or heartbeat.
    const onVisibility = () => { if (document.visibilityState === "visible") reporter.visible() }
    chrome.runtime.onMessage.addListener(onRequest)
    document.addEventListener("visibilitychange", onVisibility)
    reporter.report()
    return () => {
      chrome.runtime.onMessage.removeListener(onRequest)
      document.removeEventListener("visibilitychange", onVisibility)
      reporter.stop()
    }
  }, [])
  return null
}
