import { useEffect, useState } from "react"

/** Display-only selection. Late queries cannot restore a previously active
 * page after navigation, a window switch or closing a consumer. */
export function useActiveTab(enabled = true, pollMs = 0) {
  const [tab, setTab] = useState<chrome.tabs.Tab | null>(null)
  useEffect(() => {
    if (!enabled || typeof chrome === "undefined" || !chrome.tabs?.query) {
      setTab(null)
      return
    }
    let revision = 0
    const refresh = () => {
      const request = ++revision
      try {
        chrome.tabs.query({ active: true, lastFocusedWindow: true }, tabs => {
          const error = chrome.runtime.lastError
          if (revision === request) setTab(error ? null : tabs?.[0] ?? null)
        })
      } catch { setTab(null) }
    }
    const changed = () => { setTab(null); refresh() }
    const updated = (_id: number, info: chrome.tabs.TabChangeInfo, page?: chrome.tabs.Tab) => {
      if (page?.active === false) return
      if (info.url !== undefined) changed()
      else if (info.status === "complete" || info.title !== undefined) refresh()
    }
    refresh()
    chrome.tabs.onActivated?.addListener(changed)
    chrome.tabs.onUpdated?.addListener(updated)
    chrome.windows?.onFocusChanged?.addListener(changed)
    const timer = pollMs ? setInterval(refresh, pollMs) : null
    return () => {
      ++revision
      chrome.tabs.onActivated?.removeListener(changed)
      chrome.tabs.onUpdated?.removeListener(updated)
      chrome.windows?.onFocusChanged?.removeListener(changed)
      if (timer !== null) clearInterval(timer)
    }
  }, [enabled, pollMs])
  return enabled ? tab : null
}
