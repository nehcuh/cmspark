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
  const shown = (el: Element) => {
    const s = getComputedStyle(el)
    if (s.display === "none" || s.visibility !== "visible" || el.closest("[inert],[hidden],[aria-hidden=true]")) return false
    const bounds = el.getBoundingClientRect()
    if (bounds.width < 1 || bounds.height < 1 || bounds.right <= 0 || bounds.bottom <= 0) return false
    for (let ancestor: Element | null = el; ancestor; ancestor = ancestor.parentElement) {
      if (getComputedStyle(ancestor).opacity === "0") return false
    }
    return true
  }
  const safe = () => {
    if (document.hasFocus() || location.href !== url || window !== window.top || document.readyState !== "complete") return false
    // Do not extract challenge text, field values or frame content.
    const challenge = document.querySelectorAll(
      'input[type=password],input[autocomplete~="one-time-code" i],input[autocomplete~="current-password" i],'+
      'input[autocomplete~="new-password" i],input[autocomplete~="username" i],input[name*="otp" i],input[id*="otp" i],'+
      'input[placeholder*="验证码"],input[aria-label*="验证码"],input[name*="verification_code" i],'+
      'input[placeholder*="verification code" i],[id*="captcha" i],[name*="captcha" i],iframe[src*="captcha" i],'+
      'iframe[src*="challenges.cloudflare.com" i],iframe[src*="recaptcha" i],iframe[src*="login" i]'
    )
    return !Array.from(challenge).some(shown)
  }
  if (!safe()) return { status: "manual" }
  if (op.name === "check") return { status: "ok" }
  // The tab queue and Chrome injection are asynchronous. Recheck the
  // exact document with the worker once more at the actual mutation.
  if (["click", "type", "select_option"].includes(op.name) && (!grant || await chrome.runtime.sendMessage({ type: "task.window.before_action", grant }) !== true ||
      !safe())) return { status: "manual" }
  const refuse = { status: "unsupported" }
  const controlSelector = "button,a[href],input,textarea,select,[role=button],[role=link]"
  const label = (el: Element) => {
    const field = el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement
    // A wrapping label can contain private child fields. Only read standalone
    // labels, never values or the text of a textarea.
    const caption = field && el.labels?.[0]
    const plain = caption && !caption.querySelector("input,select,textarea") && shown(caption) ? caption.innerText : ""
    const buttonText = el instanceof HTMLElement && !field && !el.querySelector("input,select,textarea") ? el.innerText : ""
    return (el.getAttribute("aria-label") || plain || el.getAttribute("placeholder") || buttonText || "").trim().slice(0, 160)
  }
  const sensitive = (el: Element) => /password|token|secret|otp|one.time|cc-|card|密码|验证码|银行卡|支付密码/i.test(
    [el.id, el.getAttribute("name"), el.getAttribute("autocomplete"), label(el)].join(" "))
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
    return { status: "ok", controls }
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
  if (all.length !== 1 || !(el instanceof HTMLElement) || el.closest("iframe,[contenteditable],form[target=_blank],a[download]") ||
      el.matches(":disabled,[aria-disabled=true]") || el.closest("[aria-disabled=true]")) return refuse
  const form = el.closest("form")
  const local = (raw: string) => {
    try {
      const to = new URL(raw, document.baseURI)
      return to.origin === location.origin && !to.username && !to.password && /^https?:$/.test(to.protocol)
    } catch { return false }
  }
  if (form && (!local(form.action) || form.target && form.target !== "_self" ||
      form.querySelector("input[type=file],input[type=password]"))) return refuse
  if (op.name === "get_element_info") {
    return { status: "ok", tag: el.tagName.toLowerCase(), label: label(el) }
  }
  if (op.name === "click") {
    const a = el.closest("a")
    const button = el.closest("button,input[type=button],input[type=submit],[role=button]")
    if ((!a && !button) || el.matches("input:not([type=button]):not([type=submit])") ||
        document.querySelector("base[target]:not([target=_self])") ||
        button?.matches("[formtarget]:not([formtarget=_self]),[formaction],[form]") ||
        (a && (!(a instanceof HTMLAnchorElement) || !local(a.href) || a.target && a.target !== "_self"))) return refuse
    if (!safe()) return { status: "manual" }
    el.click()
    return { status: "ok" }
  }
  if (typeof op.value !== "string" || el.matches("[readonly]") || sensitive(el)) return refuse
  let nextValue = op.value
  if (op.name === "type") {
    if (!(el instanceof HTMLTextAreaElement ||
        (el instanceof HTMLInputElement && ["text","search","url"].includes(el.type)))) return refuse
    if (!safe()) return { status: "manual" }
    el.value = op.value
  } else if (op.name === "select_option" && el instanceof HTMLSelectElement && !el.multiple) {
    const matches = Array.from(el.options).filter(v => v.value === op.value || v.label.trim() === op.value)
    if (matches.length !== 1 || matches[0].matches(":disabled,[hidden]") ||
        Array.from(el.options).filter(v => v.value === matches[0].value).length !== 1) return refuse
    nextValue = matches[0].value
    if (!safe()) return { status: "manual" }
    el.value = nextValue
  } else return refuse
  el.dispatchEvent(new Event("input", { bubbles: true }))
  if (!safe()) return { status: "manual" }
  if (!el.isConnected || el.value !== nextValue) return refuse
  el.dispatchEvent(new Event("change", { bubbles: true }))
  return { status: "ok" }
}
