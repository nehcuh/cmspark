import test from "node:test"
import assert from "node:assert/strict"
import * as vm from "node:vm"
import { startSummonerWebServer, stopSummonerWebServer } from "../src/summoner-web"

type MockNode = {
  id: string
  nodeType: number
  hidden: boolean
  disabled: boolean
  value: string
  parentElement: MockNode | null
  children: MockNode[]
  attrs: Record<string, string>
  classes: Set<string>
  classList: {
    add(name: string): void
    remove(name: string): void
    contains(name: string): boolean
  }
  setAttribute(k: string, v: string): void
  getAttribute(k: string): string | null
  querySelectorAll(sel: string): MockNode[]
  focus(): void
  onclick: (() => void) | null
}

function makeHarness(script: string, opts: { miniHost: boolean; compact: boolean; opensInMeeting?: boolean }) {
  const start = script.indexOf('const actions=$("quickActions"), more=$("moreActions");')
  const end = script.indexOf("more.onclick=", start)
  assert.ok(start >= 0 && end > start, "focus/menu block must exist in served summoner script")
  const focusBlock = script.slice(start, end)

  const keyStart = script.indexOf("function quickChatKeydown(e){")
  const keyEnd = script.indexOf('$("historyClose").onclick=closeNavigation;', keyStart)
  assert.ok(keyStart >= 0 && keyEnd > keyStart, "quickChatKeydown/closeNavigation block must exist")
  const keyBlock = script.slice(keyStart, keyEnd)

  const historyClickMatch = script.match(/\$\("historyOpen"\)\.onclick=function\(\)\{[^}]+\};/)
  assert.ok(historyClickMatch, "historyOpen.onclick must exist")

  let activeElement: MockNode | null = null
  let refreshCount = 0

  function makeNode(id: string, parent: MockNode | null = null, hidden = false): MockNode {
    const classes = new Set<string>()
    const node: MockNode = {
      id,
      nodeType: 1,
      hidden,
      disabled: false,
      value: "",
      parentElement: parent,
      children: [],
      attrs: {},
      classes,
      classList: {
        add(name: string) { classes.add(name) },
        remove(name: string) { classes.delete(name) },
        contains(name: string) { return classes.has(name) },
      },
      setAttribute(k: string, v: string) { node.attrs[k] = v },
      getAttribute(k: string) { return k in node.attrs ? node.attrs[k] : null },
      querySelectorAll(sel: string) {
        if (sel === "button") return node.children.filter(c => c.id !== "rule")
        return []
      },
      focus() { activeElement = node },
      onclick: null,
    }
    if (parent) parent.children.push(node)
    return node
  }

  const documentElement = makeNode("html")
  const body = makeNode("body", documentElement)
  if (opts.miniHost) body.classList.add("mini-host")
  const hud = makeNode("hud", body)
  const list = makeNode("list", hud)
  const historyClose = makeNode("historyClose", list)
  const newThread = makeNode("newThread", list)
  const threadSearch = makeNode("threadSearch", list)
  const historyOpen = makeNode("historyOpen", hud)
  const newChat = makeNode("newChat", hud)
  const moreActions = makeNode("moreActions", hud)
  const quickActions = makeNode("quickActions", hud, true)
  const meetingStart = makeNode("meetingStart", quickActions)
  const operateOpen = makeNode("operateOpen", quickActions)
  const cruiseChip = makeNode("cruiseChip", quickActions)
  const pinChat = makeNode("pinChat", quickActions, true)
  const text = makeNode("text", hud)

  const byId: Record<string, MockNode> = {
    hud, list, historyClose, newThread, threadSearch,
    historyOpen, newChat, moreActions, quickActions,
    meetingStart, operateOpen, cruiseChip, pinChat, text,
  }

  const mockWindow: Record<string, any> = {
    matchMedia(q: string) {
      return { matches: q.includes("min-width:760px") ? !opts.compact : false }
    },
    getComputedStyle(el: MockNode) {
      if (opts.miniHost && (el.id === "meetingStart" || el.id === "cruiseChip")) {
        return { display: "none", visibility: "visible" }
      }
      if (el.id === "list" && opts.compact && !hud.classList.contains("history")) {
        return { display: "none", visibility: "visible" }
      }
      if (el.id === "historyClose" && !opts.compact) {
        return { display: "none", visibility: "visible" }
      }
      return { display: el.hidden ? "none" : "block", visibility: "visible" }
    },
  }

  const mockDocument = {
    body,
    documentElement,
    defaultView: mockWindow,
    get activeElement() { return activeElement },
  }

  activeElement = body

  const sandbox: Record<string, any> = {
    document: mockDocument,
    window: mockWindow,
    $: (id: string) => byId[id] || null,
    opensInMeeting: Boolean(opts.opensInMeeting),
    sec: "threads",
    refresh: () => { refreshCount += 1; return Promise.resolve() },
    setStatus: () => {},
  }

  const code = `
    ${focusBlock}
    ${keyBlock}
    ${historyClickMatch[0]}
    globalThis.__api = {
      showActions, showHistory, quickChatKeydown, closeNavigation, focusInitialInput,
      firstVisibleAction, isVisibleFocusable
    };
  `
  new vm.Script(code, { filename: "summoner-quickchat-focus-harness.js" }).runInNewContext(sandbox)

  return {
    api: sandbox.__api,
    window: mockWindow,
    nodes: byId,
    body,
    getActiveId: () => activeElement?.id ?? null,
    setActive: (node: MockNode | null) => { activeElement = node },
    getRefreshCount: () => refreshCount,
  }
}

test("Quick Chat focus & keyboard contracts in served summoner-web HTML", async () => {
  const { port } = await startSummonerWebServer({
    preferredPort: 23529,
    dispatch: async (msg) => ({ type: "ok", echo: msg.type }),
  })
  try {
    const res = await fetch(`http://127.0.0.1:${port}/`)
    assert.equal(res.status, 200)
    const html = await res.text()
    const script = html.match(/<script[^>]*>([\s\S]*?)<\/script>/)?.[1]
    assert.ok(script, "summoner-web HTML must contain inline script")
    assert.doesNotThrow(() => new vm.Script(script), "inline script must remain valid JS")

    // 1. macOS mini-host compact window: initial focus, More menu, History drawer, Esc, draft preservation.
    const mini = makeHarness(script, { miniHost: true, compact: true })
    assert.equal(mini.getActiveId(), "body")
    mini.window.__cmsparkFocusInitialInput()
    assert.equal(mini.getActiveId(), "text", "initial focus must land on #text")

    // Draft is typed into composer before keyboard navigation.
    mini.nodes.text.value = "草稿保留917"

    // focusInitialInput must NOT steal focus when user already moved to a button.
    mini.nodes.moreActions.focus()
    mini.window.__cmsparkFocusInitialInput()
    assert.equal(mini.getActiveId(), "moreActions", "must not steal focus from user-focused button")

    // Opening "更多" under mini-host must skip display:none #meetingStart and focus #operateOpen.
    mini.api.showActions(true, true)
    assert.equal(mini.nodes.quickActions.hidden, false)
    assert.equal(mini.nodes.moreActions.getAttribute("aria-expanded"), "true")
    assert.equal(mini.getActiveId(), "operateOpen", "mini-host More must focus first visible item #operateOpen")

    // Escape closes "更多" and returns focus to #moreActions while keeping draft intact.
    let moreEscPrevented = false
    mini.api.quickChatKeydown({ key: "Escape", isComposing: false, keyCode: 27, preventDefault() { moreEscPrevented = true } })
    assert.equal(moreEscPrevented, true)
    assert.equal(mini.nodes.quickActions.hidden, true)
    assert.equal(mini.nodes.moreActions.getAttribute("aria-expanded"), "false")
    assert.equal(mini.getActiveId(), "moreActions")
    assert.equal(mini.nodes.text.value, "草稿保留917")

    // Opening "历史对话" via historyOpen must move focus into #threadSearch and refresh threads.
    mini.nodes.historyOpen.onclick!()
    assert.equal(mini.nodes.hud.classList.contains("history"), true)
    assert.equal(mini.nodes.historyOpen.getAttribute("aria-expanded"), "true")
    assert.equal(mini.getActiveId(), "threadSearch", "History open must move focus into #threadSearch")
    assert.equal(mini.getRefreshCount(), 1)

    // focusInitialInput must NOT steal focus while History is open.
    mini.window.__cmsparkFocusInitialInput()
    assert.equal(mini.getActiveId(), "threadSearch")

    // Escape closes "历史对话", prevents default, restores focus to #historyOpen, and preserves draft.
    let histEscPrevented = false
    mini.api.quickChatKeydown({ key: "Escape", isComposing: false, keyCode: 27, preventDefault() { histEscPrevented = true } })
    assert.equal(histEscPrevented, true)
    assert.equal(mini.nodes.hud.classList.contains("history"), false)
    assert.equal(mini.nodes.historyOpen.getAttribute("aria-expanded"), "false")
    assert.equal(mini.getActiveId(), "historyOpen")
    assert.equal(mini.nodes.text.value, "草稿保留917")

    // Fallback when #threadSearch is hidden: History focuses #historyClose instead.
    mini.nodes.threadSearch.hidden = true
    mini.nodes.historyOpen.onclick!()
    assert.equal(mini.getActiveId(), "historyClose")
    mini.api.closeNavigation()
    assert.equal(mini.getActiveId(), "historyOpen")

    // Window-expand showHistory(true) without moveFocus must NOT steal focus from #text.
    mini.nodes.text.focus()
    mini.api.showHistory(true)
    assert.equal(mini.getActiveId(), "text")

    // 2. Browser (non-mini-host): #meetingStart is visible so More still focuses #meetingStart first.
    const browser = makeHarness(script, { miniHost: false, compact: true })
    browser.api.showActions(true, true)
    assert.equal(browser.getActiveId(), "meetingStart", "browser host More keeps #meetingStart first")

    // 3. Meeting-mode window: focusInitialInput must not focus #text.
    const meeting = makeHarness(script, { miniHost: false, compact: true, opensInMeeting: true })
    meeting.window.__cmsparkFocusInitialInput()
    assert.equal(meeting.getActiveId(), "body")
  } finally {
    stopSummonerWebServer()
  }
})
