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
  const shown = (el: Element) => {
    if (!rendered(el) || el.closest("[inert],[hidden],[aria-hidden=true]") || getComputedStyle(el).pointerEvents === "none") return false
    const r = el.getBoundingClientRect()
    // The in-viewport center must actually land on the control. Chrome's
    // hit test also handles ancestor clipping, overlays and modal dialogs.
    const left = Math.max(0, r.left), right = Math.min(innerWidth, r.right)
    const top = Math.max(0, r.top), bottom = Math.min(innerHeight, r.bottom)
    if (right - left < 1 || bottom - top < 1) return false
    const hit = document.elementFromPoint((left + right) / 2, (top + bottom) / 2)
    return !!hit && el.contains(hit)
  }
  // Only classify captions locally. Do not read field contents, including
  // <textarea> children, editable text or the selected option in a label.
  const captionText = (el: Element | null): string => {
    if (!el || el.matches("input,textarea,select,[contenteditable],script,style")) return ""
    if (!el.querySelector("textarea,select,[contenteditable],script,style")) return el.textContent ?? ""
    return Array.from(el.childNodes, node =>
      node instanceof Element ? captionText(node) : node.nodeType === Node.TEXT_NODE ? node.textContent : "",
    ).join(" ")
  }
  const hints = (el: Element) => [
    el.id, el.getAttribute("name"), el.getAttribute("placeholder"), el.getAttribute("autocomplete"),
    el.getAttribute("aria-label"), el.getAttribute("title"),
    ...(el.getAttribute("aria-labelledby") || "").split(/\s+/).filter(Boolean).map(id => captionText(document.getElementById(id))),
    ...(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement
      ? Array.from(el.labels ?? [], captionText) : []),
  ].join(" ")
  const challenge = /sign[\s_-]?in|log[\s_-]?in|oauth|sso\b|authenticat|authori[zs]|grant\s+access|allow\s+access|access (?:to )?your account|consent to|one[\s_-]?time|(?:verif(?:ication|y)|security|auth|confirm(?:ation)?|sms)[\s_-]?code|captcha|pass(?:word|key|code)|two[\s_-]?factor|\b[2m]fa\b|登录|登入|登陆|授权|授權|验证|驗證|動態碼|动态码|安全码|口令|密码|密碼/i
  const identity = /user[\s_-]?name|user[\s_-]?id|identifier|otp|e[\s_-]?mail|手机号|邮箱|用户名|用戶名|账号|帐号|帳號/i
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
    if (!node.matches("button,[role=button],h1,h2,h3,[role=heading],legend,p,dialog,[role=dialog]")) return false
    const text = captionText(node).trim()
    return challenge.test(text) || /^(?:allow|approve|grant|同意并继续|允许|批准)$/i.test(text)
  }
  const safe = () => {
    if (document.hasFocus() || location.href !== url || window !== window.top || document.readyState !== "complete") return false
    if (challenge.test(document.title) || authPath.test(location.pathname)) return false
    const candidates = document.querySelectorAll(
      'input,select,textarea,form,iframe,button,[role=button],[role=heading],h1,h2,h3,legend,p,' +
      '[id*="captcha" i],[name*="captcha" i],[role=dialog],dialog')
    return !Array.from(candidates).some(node => needsUser(node) && rendered(node))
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
    const plain = caption && !caption.querySelector("input,select,textarea,[contenteditable],[role=textbox]") && shown(caption) ? caption.innerText : ""
    const buttonText = el instanceof HTMLElement && !field && !el.querySelector("input,select,textarea,[contenteditable],[role=textbox]") ? el.innerText : ""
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
  if (sensitive(el)) return refuse
  if (op.name === "get_element_info") {
    return { status: "ok", tag: el.tagName.toLowerCase(), label: label(el) }
  }
  if (op.name === "click") {
    const a = el.closest("a")
    const button = el.closest("button,input[type=button],input[type=submit],[role=button]")
    const control = a || button
    if (!control || !shown(control) || sensitive(control) || challenge.test(label(control)) ||
        el.matches("input:not([type=button]):not([type=submit])") ||
        control.matches(":disabled,[aria-disabled=true]") || control.querySelector("input,select,textarea,[contenteditable],[role=textbox]") ||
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
