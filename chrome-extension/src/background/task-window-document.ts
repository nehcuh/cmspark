/** Only injected into the owned top-level Chrome document, in ISOLATED world.
 * Keep helpers local: chrome.scripting serializes the function, not its imports.
 * No global input, focus, synthetic key events, arbitrary script or field reads. */
export interface TaskAction {
  name: "check" | "controls" | "get_element_info" | "click" | "type" | "select_option" | "wait_for"
  selector?: string
  text?: string
  value?: string
  state?: "hidden" | "visible"
}

export async function taskDocument(url: string, op: TaskAction, grant?: string) {
  // Web editors and custom lists can put drafts or selections in ordinary
  // text nodes. Use one exclusion rule for page text, labels and locators.
  const privateRegion = '[contenteditable],[role~="textbox" i],[role~="searchbox" i],[role~="combobox" i],' +
    '[role~="listbox" i],[role~="option" i],[role~="spinbutton" i],datalist,option'
  const skipText = "input,select,textarea,script,style,template,noscript,iframe,object," + privateRegion
  const inactive = "[hidden],[aria-hidden=true],[inert]"
  const displayText = (root: Element | null, includeLinks = true) => {
    if (!root || root.closest(skipText + "," + inactive)) return ""
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        const parent = node.parentElement
        if (parent?.matches("details:not([open])") && node !== parent.querySelector(":scope > summary")) {
          return NodeFilter.FILTER_REJECT
        }
        if (!(node instanceof Element)) return NodeFilter.FILTER_ACCEPT
        if (node.matches(skipText + "," + inactive) || !includeLinks && node.matches("a[href]")) return NodeFilter.FILTER_REJECT
        const style = getComputedStyle(node)
        if (style.display === "none" || style.visibility !== "visible" ||
            style.opacity === "0" || style.contentVisibility === "hidden") return NodeFilter.FILTER_REJECT
        return NodeFilter.FILTER_SKIP
      },
    })
    const out: string[] = []
    const range = document.createRange()
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = node.textContent?.trim()
      if (!text) continue
      // The parent can have a box even when a text node has no layout.
      range.selectNodeContents(node)
      if (range.getClientRects().length) out.push(text)
    }
    return out.join(" ")
  }
  // A challenge can sit below the fold or behind a notice. Never use the
  // stricter action hit test to dismiss evidence of a challenge.
  const rendered = (el: Element) => {
    const bounds = el.getBoundingClientRect()
    if (bounds.width < 1 || bounds.height < 1 || getComputedStyle(el).visibility !== "visible") return false
    for (let node: Element | null = el; node; node = node.parentElement) {
      if (getComputedStyle(node).opacity === "0") return false
    }
    return true
  }
  let overlays: Element[] | undefined
  const shown = (el: Element) => {
    if (!rendered(el) || el.closest(inactive + "," + privateRegion) || getComputedStyle(el).pointerEvents === "none") return false
    const r = el.getBoundingClientRect()
    const left = Math.max(0, r.left), right = Math.min(innerWidth, r.right)
    const top = Math.max(0, r.top), bottom = Math.min(innerHeight, r.bottom)
    if (right - left < 1 || bottom - top < 1) return false
    const x = (left + right) / 2, y = (top + bottom) / 2
    const hit = document.elementFromPoint(x, y)
    if (!hit || !el.contains(hit)) return false
    const fits = (node: Element) => {
      const box = node.getBoundingClientRect()
      return box.left >= r.left - 1 && box.right <= r.right + 1 && box.top >= r.top - 1 && box.bottom <= r.bottom + 1
    }
    for (let node: Element | null = hit; node && node !== el; node = node.parentElement) {
      if (!fits(node)) return false
    }
    // Hit testing skips click-through loading veils. If a separate visible
    // box could obscure the point, do not guess at its stacking order.
    overlays ??= Array.from(document.querySelectorAll("*")).filter(node =>
      getComputedStyle(node).pointerEvents === "none" && rendered(node))
    return !overlays.some(node => {
      if (node.contains(el) || (el.contains(node) && fits(node))) return false
      const box = node.getBoundingClientRect()
      return box.left <= x && box.right > x && box.top <= y && box.bottom > y
    })
  }
  const hints = (el: Element) => [
    el.id, el.getAttribute("name"), el.getAttribute("placeholder"), el.getAttribute("autocomplete"),
    el.getAttribute("aria-label"), el.getAttribute("title"), el.getAttribute("alt"),
    ...["aria-labelledby", "aria-describedby"].flatMap(attr =>
      (el.getAttribute(attr) || "").split(/\s+/).filter(Boolean).map(id => displayText(document.getElementById(id)))),
    ...(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement
      ? Array.from(el.labels ?? [], caption => displayText(caption)) : []),
  ].join(" ")
  const challenge = /sign[\s_-]?in|log[\s_-]?in|oauth|\bsso\b|authenticat|authori[zs]|grant\s+access|allow\s+access|access (?:to )?your account|consent to|one[\s_-]?time|(?:verif(?:ication|y)|security|auth|confirm(?:ation)?|sms)[\s_-]?code|(?:enter|confirm|send|sent|received)\s+(?:the |a |your )?code|code\s+(?:we |was )?sent|captcha|pass(?:word|key|code)|two[\s_-]?factor|\b(?:[2m]fa|otp)\b|登录|登入|登陆|授权|授權|验证码|驗證碼|身份验证|验证身份|動態碼|动态码|安全码|口令|密码|密碼/i
  const consent = /^(?:allow|approve|grant|同意并继续|允许|批准|验证|驗證)$|(?:continue|connect|join|sign[\s-]?up)\s+(?:with|via|using)\b|使用.+(?:继续|绑定|登录)/i
  const identity = /user[\s_-]?name|user[\s_-]?id|identifier|otp|e[\s_-]?mail|phone|手机号|邮箱|用户名|用戶名|账号|帐号|帳號/i
  const authPath = /\/(?:oauth2?|authorize|login|sign[-_]?in|sso|captcha|verify|otp|consent)(?:\/|$)/i
  const needsUser = (node: Element) => {
    if (node.matches('input[type=password],input[type=email],[id*="captcha" i],[name*="captcha" i]')) return true
    const attrs = hints(node)
    if (challenge.test(attrs)) return true
    if (node.matches("input,textarea,select") && (identity.test(attrs) ||
        node instanceof HTMLInputElement && /^(numeric|tel)$/i.test(node.inputMode || node.type) &&
          node.maxLength >= 1 && node.maxLength <= 8)) return true
    if (node instanceof HTMLIFrameElement) return challenge.test(node.src) || node.src.includes("challenges.cloudflare.com")
    if (node instanceof HTMLFormElement) return challenge.test(node.action) || authPath.test(new URL(node.action, location.href).pathname)
    // On button inputs only, the value attribute is the visible caption.
    // It is used locally for refusal and never returned to the model.
    const text = node.matches("input[type=button],input[type=submit]")
      ? (node.getAttribute("value") ?? "").trim() : displayText(node)
    if (consent.test(text) || consent.test(node.getAttribute("aria-label") ?? "")) return true
    return !node.matches("a[href]") && challenge.test(text)
  }
  const safe = () => {
    overlays = undefined
    if (document.hasFocus() || location.href !== url || window !== window.top || document.readyState !== "complete" ||
        document.designMode === "on" || !document.body || document.body.isContentEditable) return false
    if (challenge.test(document.title) || authPath.test(location.pathname)) return false
    const candidates = document.querySelectorAll(
      'input,select,textarea,form,iframe,button,a[href],[role=button],[role=link],[role=heading],h1,h2,h3,legend,' +
      '[id*="captcha" i],[name*="captcha" i],[role=dialog],dialog')
    if (Array.from(candidates).some(node => rendered(node) && needsUser(node))) return false
    // Plain or split prompts may have no semantic markup linking them to
    // their field. Ordinary navigation links are checked at the point of use.
    return !challenge.test(displayText(document.body, false))
  }
  if (!safe()) return { status: "manual" }
  if (op.name === "check") return { status: "ok" }
  // The tab queue and Chrome injection are asynchronous. Recheck the
  // exact document with the worker once more at the actual mutation.
  if (["click", "type", "select_option"].includes(op.name)) {
    if (!grant) return { status: "manual" }
    // A positive reply may still be travelling when the user stops the
    // task. Listen in this exact document for the entire round trip.
    let revoked = false
    const retire = () => { revoked = true }
    const listen = (m: any, sender: chrome.runtime.MessageSender) => {
      if (sender.id === chrome.runtime.id && !sender.tab &&
          m?.type === "task.window.revoke" && m.grant === grant) retire()
    }
    chrome.runtime.onMessage.addListener(listen)
    window.addEventListener("focus", retire)
    window.addEventListener("pagehide", retire)
    try {
      const allowed = await chrome.runtime.sendMessage({ type: "task.window.before_action", grant })
      if (allowed !== true || revoked || !safe()) return { status: "manual" }
    } finally {
      chrome.runtime.onMessage.removeListener(listen)
      window.removeEventListener("focus", retire)
      window.removeEventListener("pagehide", retire)
    }
  }
  const refuse = { status: "unsupported" }
  const controlSelector = "button,a[href],input,textarea,select,[role=button],[role=link]"
  const label = (el: Element) => {
    const field = el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement
    // A wrapping label can contain private child fields. Only read standalone
    // labels, never values or the text of a textarea.
    const caption = field && el.labels?.[0]
    const plain = caption && !caption.querySelector(skipText) && shown(caption) ? displayText(caption) : ""
    const buttonText = !field && !el.querySelector(skipText) ? displayText(el) : ""
    return (el.getAttribute("aria-label") || plain || el.getAttribute("placeholder") || buttonText || "").trim().slice(0, 160)
  }
  const sensitive = (el: Element) => /password|token|secret|otp|one.time|cc-|card|密码|验证码|银行卡|支付密码/i.test(
    hints(el) + " " + label(el))
  if (op.name === "controls") {
    // Short, untrusted display labels only. No URLs, IDs, names, current
    // selections, field contents or markup in this inventory.
    const controls: Array<{ tag: string; text: string }> = []
    for (const node of Array.from(document.querySelectorAll(controlSelector)).slice(0, 128)) {
      if (controls.length >= 24) break
      if (!shown(node) || node.matches(":disabled,[readonly]") || node.closest("[aria-disabled=true],[contenteditable]") ||
          node instanceof HTMLInputElement && !["text","search","url","button","submit"].includes(node.type) ||
          sensitive(node)) continue
      const text = label(node)
      if (text) controls.push({ tag: node.tagName.toLowerCase(), text })
    }
    return { status: "ok", controls, content: displayText(document.body), url: location.href }
  }
  let all: Element[]
  try {
    all = op.selector
      ? Array.from(document.querySelectorAll(op.selector)).filter(shown)
      : Array.from(document.querySelectorAll(controlSelector))
        .filter(el => shown(el) && label(el) === op.text)
  } catch { return refuse }
  if (op.name === "wait_for") return { status: (op.state === "hidden" ? !all.length : !!all.length) ? "ok" : "waiting" }
  const el = all[0]
  if (all.length !== 1 || !(el instanceof HTMLElement) || el.closest("iframe,[contenteditable],option,datalist,form[target=_blank],a[download]") ||
      el.matches(":disabled,[aria-disabled=true]") || el.closest("[aria-disabled=true]")) return refuse
  const form = el.closest("form")
  const local = (raw: string) => {
    try {
      const to = new URL(raw, document.baseURI)
      return to.origin === location.origin && !to.username && !to.password && /^https?:$/.test(to.protocol) && !authPath.test(to.pathname)
    } catch { return false }
  }
  if (form && (!local(form.action) || form.target && form.target !== "_self" ||
      form.querySelector("input[type=file],input[type=password]"))) return refuse
  if (sensitive(el) || el.closest(privateRegion)) return refuse
  if (op.name === "get_element_info") {
    return { status: "ok", tag: el.tagName.toLowerCase(), label: label(el) }
  }
  if (op.name === "click") {
    const a = el.closest("a")
    const button = el.closest("button,input[type=button],input[type=submit],[role=button]")
    const control = a || button
    if (!control || !shown(control) || sensitive(control) || challenge.test(label(control)) || consent.test(label(control)) ||
        el.matches("input:not([type=button]):not([type=submit])") ||
        control.matches(":disabled,[aria-disabled=true]") || control.querySelector(skipText) ||
        document.querySelector("base[target]:not([target=_self])") ||
        button?.matches("[formtarget]:not([formtarget=_self]),[formaction],[form]") ||
        (a && (!(a instanceof HTMLAnchorElement) || !local(a.href) || a.target && a.target !== "_self"))) return refuse
    if (!safe()) return { status: "manual" }
    if (!shown(el)) return refuse
    el.click()
    return { status: "ok" }
  }
  if (typeof op.value !== "string" || el.matches("[readonly]")) return refuse
  let nextValue = op.value
  if (op.name === "type") {
    if (!(el instanceof HTMLTextAreaElement ||
        (el instanceof HTMLInputElement && ["text","search","url"].includes(el.type)))) return refuse
    if (!safe()) return { status: "manual" }
    if (!shown(el)) return refuse
    el.value = op.value
  } else if (op.name === "select_option" && el instanceof HTMLSelectElement && !el.multiple) {
    const matches = Array.from(el.options).filter(v => v.value === op.value || v.label.trim() === op.value)
    if (matches.length !== 1 || matches[0].matches(":disabled,[hidden]") ||
        Array.from(el.options).filter(v => v.value === matches[0].value).length !== 1) return refuse
    nextValue = matches[0].value
    if (!safe()) return { status: "manual" }
    if (!shown(el)) return refuse
    el.value = nextValue
  } else return refuse
  el.dispatchEvent(new Event("input", { bubbles: true }))
  if (!safe()) return { status: "manual" }
  if (!el.isConnected || !shown(el) || el.value !== nextValue) return refuse
  el.dispatchEvent(new Event("change", { bubbles: true }))
  return { status: "ok" }
}
