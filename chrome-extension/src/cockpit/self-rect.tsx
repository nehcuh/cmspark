import { useEffect } from "react"

/**
 * #723: the cockpit page is the only source of a trusted self-UI registration —
 * it knows its own screen position and the display scale it was measured in.
 * Reports on change and on a heartbeat so the companion's registration stays
 * fresh. It never changes visibility.
 */
export function CockpitSelfRect() {
  useEffect(() => {
    let last = ""
    let lastSentAt = 0
    const report = () => {
      const rect = { x: window.screenX, y: window.screenY, width: window.outerWidth, height: window.outerHeight, scale: window.devicePixelRatio }
      const key = `${rect.x},${rect.y},${rect.width},${rect.height},${rect.scale}`
      const now = Date.now()
      if (key === last && now - lastSentAt < 30_000) return
      last = key
      lastSentAt = now
      try { chrome.runtime.sendMessage({ type: "cockpit.self_rect", ...rect }).catch(() => {}) } catch { /* best-effort */ }
    }
    report()
    const timer = setInterval(report, 1000)
    return () => clearInterval(timer)
  }, [])
  return null
}
