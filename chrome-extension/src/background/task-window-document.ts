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
    '[role~="listbox" i],[role~="option" i],[role~="spinbutton" i],[aria-haspopup="listbox" i],' +
    '[aria-autocomplete],[aria-activedescendant],[aria-valuetext],datalist,option'
  const skipText = "input,select,textarea,script,style,template,noscript,iframe,object," + privateRegion
  const inactive = "[hidden],[aria-hidden=true i],[inert]"
  const opensList = (el: Element) => ["aria-controls", "aria-owns"].some(attr =>
    (el.getAttribute(attr) ?? "").split(/\s+/).some(id => id && document.getElementById(id)?.matches('[role~="listbox" i],select,datalist')))
  const privateField = (el: Element) => {
    if (el.closest(privateRegion)) return true
    for (let p = el.closest("[aria-controls],[aria-owns]"); p; p = p.parentElement?.closest("[aria-controls],[aria-owns]") ?? null) {
      if (opensList(p)) return true
    }
    return false
  }
  const collapsed = (el: Element) => {
    for (let node: Element | null = el; node?.parentElement; node = node.parentElement) {
      const parent: Element = node.parentElement
      if (parent.matches("details:not([open])") && node !== parent.querySelector(":scope > summary")) return true
    }
    return false
  }
  const displayText = (root: Element | null, includeLinks = true) => {
    if (!root || privateField(root) || collapsed(root) || root.closest(skipText + "," + inactive)) return ""
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        const parent = node.parentElement
        if (parent?.matches("details:not([open])") && node !== parent.querySelector(":scope > summary")) {
          return NodeFilter.FILTER_REJECT
        }
        if (!(node instanceof Element)) return NodeFilter.FILTER_ACCEPT
        if (node.matches(skipText + "," + inactive) || opensList(node) || !includeLinks && node.matches("a[href]")) return NodeFilter.FILTER_REJECT
        const style = getComputedStyle(node)
        if (style.display === "none" || style.visibility !== "visible" ||
            style.opacity === "0" || style.contentVisibility === "hidden") return NodeFilter.FILTER_REJECT
        return NodeFilter.FILTER_SKIP
      },
    })
    const out: string[] = []
    const range = document.createRange()
    let previous: Element | null = null
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = node.textContent
      if (!text) continue
      range.selectNodeContents(node)
      if (!range.getClientRects().length) continue
      // Adjacent inline nodes can be parts of one word. Preserve real
      // spaces, and separate distinct blocks without splitting those words.
      let block = node.parentElement
      while (block && block !== root && /^(inline|contents)$/.test(getComputedStyle(block).display)) block = block.parentElement
      if (previous && previous !== block) out.push(" ")
      out.push(text)
      previous = block
    }
    return out.join("").replace(/\s+/g, " ").trim()
  }
  // A challenge can sit below the fold or behind a notice. Never use the
  // stricter action hit test to dismiss evidence of a challenge.
  const rendered = (el: Element) => {
    const bounds = el.getBoundingClientRect()
    if (collapsed(el) || bounds.width < 1 || bounds.height < 1 || getComputedStyle(el).visibility !== "visible") return false
    for (let node: Element | null = el; node; node = node.parentElement) {
      if (getComputedStyle(node).opacity === "0") return false
    }
    return true
  }
  let overlays: Array<{ owner?: Element; box: DOMRectReadOnly }> | undefined
  const collectOverlays = () => {
    const layers: Array<{ owner?: Element; box: DOMRectReadOnly }> = []
    const extraTransform = (css: CSSStyleDeclaration) =>
      [css.translate, css.scale, css.rotate, css.offsetPath, css.perspective]
        .some(value => value && value !== "none")
    for (const node of Array.from(document.querySelectorAll("*"))) {
      const style = getComputedStyle(node)
      if (style.display === "none" || style.opacity === "0" ||
          (style.display !== "contents" && !node.getClientRects().length)) continue
      if (style.pointerEvents === "none" && rendered(node)) {
        layers.push({ owner: node, box: node.getBoundingClientRect() })
      }
      // Generated boxes have no DOM node, so elementFromPoint and
      // getBoundingClientRect cannot report a click-through veil. Only
      // trust simple pixel geometry. A transformed layer or an uncertain
      // containing block must not expose the button behind it.
      for (const pseudo of ["::before", "::after"]) {
        const css = getComputedStyle(node, pseudo)
        if (css.content === "none" || css.content === "normal" || css.pointerEvents !== "none" ||
            css.display === "none" || css.visibility !== "visible" || css.opacity === "0" ||
            !["absolute", "fixed"].includes(css.position)) continue
        const uncertain = [{ box: new DOMRect(0, 0, innerWidth, innerHeight) }]
        if (extraTransform(css)) return uncertain
        let origin: Element | null = null
        for (let p: Element | null = node; p; p = p.parentElement) {
          const parent = getComputedStyle(p)
          if (parent.transform !== "none" || extraTransform(parent) || parent.filter !== "none" || parent.contain !== "none" ||
              parent.willChange !== "auto") return uncertain
          if (!origin && css.position === "absolute" && parent.position !== "static") origin = p
        }
        const px = (value: string) => value.endsWith("px") ? parseFloat(value) : NaN
        let x = css.position === "fixed" ? 0 : -scrollX
        let y = css.position === "fixed" ? 0 : -scrollY
        if (origin) {
          const rect = origin.getBoundingClientRect()
          x = rect.left + origin.clientLeft - origin.scrollLeft
          y = rect.top + origin.clientTop - origin.scrollTop
        }
        const box = new DOMRect(x + px(css.left) + px(css.marginLeft), y + px(css.top) + px(css.marginTop),
          px(css.width) + px(css.paddingLeft) + px(css.paddingRight) + px(css.borderLeftWidth) + px(css.borderRightWidth),
          px(css.height) + px(css.paddingTop) + px(css.paddingBottom) + px(css.borderTopWidth) + px(css.borderBottomWidth))
        if (![box.x, box.y, box.width, box.height].every(Number.isFinite)) return uncertain
        // A simple shrinking underline stays inside its original box. Keep
        // that entire box as the conservative bound, never shrink the test.
        if (css.transform !== "none") {
          const m = new DOMMatrixReadOnly(css.transform)
          const [ox, oy] = css.transformOrigin.split(" ").map(px)
          if (!m.is2D || m.b || m.c || m.e || m.f || m.a < 0 || m.a > 1 || m.d < 0 || m.d > 1 ||
              !(ox >= 0 && ox <= box.width && oy >= 0 && oy <= box.height)) return uncertain
        }
        layers.push({ box })
      }
    }
    return layers
  }
  const hitTarget = (el: Element) => {
    if (!rendered(el) || el.closest(inactive) || getComputedStyle(el).pointerEvents === "none") return false
    for (let node: Element | null = el; node; node = node.parentElement) {
      if (getComputedStyle(node).contentVisibility === "hidden") return false
    }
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
    overlays ??= collectOverlays()
    return !overlays.some(({ owner, box }) => {
      if (owner && (owner.contains(el) || (el.contains(owner) && fits(owner)))) return false
      return box.left <= x && box.right > x && box.top <= y && box.bottom > y
    })
  }
  const shown = (el: Element) => !privateField(el) && hitTarget(el)
  const referenced = (el: Element, attr: string) =>
    (el.getAttribute(attr) || "").split(/\s+/).filter(Boolean).map(id => document.getElementById(id))
  // Local safety evidence only. An explicitly associated name can come
  // from a hidden reference, alternative text or a generated caption.
  // Never return this data via the display text or short locator paths.
  const localName = (root: Element | null) => {
    if (!root || privateField(root) || root.closest(skipText)) return []
    const values: string[] = [], text: string[] = []
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        return node instanceof Element && (node.matches(skipText) || opensList(node))
          ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT
      },
    })
    for (let node: Node | null = root; node; node = walker.nextNode()) {
      if (!(node instanceof Element)) {
        text.push(node.nodeValue ?? "")
        continue
      }
      for (const attr of ["aria-label", "alt", "title"]) {
        const caption = node.getAttribute(attr)
        if (caption) values.push(caption)
      }
      for (const pseudo of ["::before", "::after"]) {
        const content = getComputedStyle(node, pseudo).content
        if (content && content !== "none" && content !== "normal") values.push(content.replace(/^"|"$/g, ""))
      }
    }
    return [displayText(root), text.join(""), ...values].filter(Boolean)
  }
  const namingText = (el: Element) => {
    const refs = el.ariaLabelledByElements ?? referenced(el, "aria-labelledby")
    const captions = el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement ||
      el instanceof HTMLSelectElement || el instanceof HTMLButtonElement ? Array.from(el.labels ?? [], localName) : []
    if (el.matches("button,a[href],[role=button],[role=link]")) captions.push(localName(el))
    return [refs.map(localName), captions]
  }
  const hints = (el: Element, names = namingText(el).flat(2)) => [
    el.id, el.getAttribute("name"), el.getAttribute("placeholder"), el.getAttribute("autocomplete"),
    el.getAttribute("aria-label"), el.getAttribute("title"), el.getAttribute("alt"), ...names,
    ...(el.ariaDescribedByElements ?? referenced(el, "aria-describedby")).flatMap(localName),
  ].join(" ")
  // Normalize only the local risk check. Keep the original rendered label
  // for matching an ordinary button, including punctuation and casing.
  const words = (s: string) => s.normalize("NFKC").replace(/\p{Cf}/gu, "")
    .replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[\p{Pd}_\s]+/gu, " ").trim().toLowerCase()
  const challenge = (raw: string) => {
    const text = words(raw)
    const tight = text.replace(/ /g, "")
    if (/登录|登入|登陆|登錄|授权|授權|验证码|驗證碼|身份验证|验证身份|安全验证|動態碼|动态码|安全码|口令|密码|密碼|扫码登录|二次认证|二步验证|認証コード|ログイン|サインイン|인증번호|로그인/.test(tight)) return true
    if (/校[驗验][碼码]|認證碼|认证码|(?:[二两兩双雙2](?:次|步|重|因素|因子)|多因素)(?:验证|驗證|认证|認證)/.test(tight)) return true
    if (/\b(?:(?:2|two|multi) (?:step|factor) (?:verification|authentication|validation)|2sv|confirm (?:your )?identity)\b/.test(text)) return true
    if (/\b(?:\d{1,2}|four|five|six|seven|eight) ?digit (?:code|pin|token)\b/.test(text)) return true
    if (/^(?:signin|login|authorize|authorise|authenticate|verification|otp|2fa|verify)$/.test(tight)) return true
    if (/(?:verification|security|oneuse|onetime|confirm(?:ation)?|sms|auth(?:entication)?)code|onetime(?:password|passcode|pin)/.test(tight)) return true
    if (/\b(?:sign ?in|log ?in|oauth2?|sso|authenticat\w*|authori[zs]\w*|captcha|pass(?:word|key|code)|two (?:factor|step)|[2m]fa|otp)\b/.test(text)) return true
    if (/\b(?:verify (?:your )?(?:identity|account|code)|security token|one time (?:code|token)|(?:enter|confirm|send|sent|received) (?:the |a |your )?code|code (?:we |was )?sent)\b/.test(text)) return true
    return /\b(?:(?:grant|allow|confirm|approve) (?:\w+ )?access|access (?:to )?your account|consent to|accept permissions|approve request)\b/.test(text)
  }
  const consent = (raw: string) => {
    const text = words(raw)
    return /^(?:allow|approve|grant|同意并继续|允许|批准|验证|驗證)$/.test(text.replace(/ /g, "")) ||
      /\b(?:continue|connect|join|sign ?up) (?:with|via|using)\b|使用.+(?:继续|绑定|登录)/.test(text)
  }
  const identity = /\b(?:user ?name|user ?id|account(?: name| id)?|identifier|otp|e ?mail|phone(?: number)?)\b|手机号|邮箱|用户名|用戶名|账号|帐号|帳號/
  const authPath = /\/(?:oauth2?|authorize|login|sign[-_]?in|sso|captcha|verify|otp|consent)(?:\/|$)/i
  // Named form controls shadow instance properties such as action and target.
  const actionOf = (form: HTMLFormElement): string => Reflect.get(HTMLFormElement.prototype, "action", form)
  // The browser may bind a visible field to a form anywhere in the
  // document, including an empty or display:contents form with no box.
  const nativeField = (node: Element) => node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement ||
    node instanceof HTMLSelectElement || node instanceof HTMLButtonElement
  const formOf = (node: Element) => {
    const field = node.closest("input,textarea,select,button")
    return field && nativeField(field) ? field.form : node.closest("form")
  }
  const loginAction = (raw: string) => {
    try { return challenge(raw) || authPath.test(new URL(raw, document.baseURI).pathname) }
    catch { return true }
  }
  const needsUser = (node: Element) => {
    if (node.matches('input[type=password],input[type=email],[id*="captcha" i],[name*="captcha" i]')) return true
    const names = namingText(node).flat(2)
    if (node.matches("a[href]")) return names.some(consent) || consent(node.getAttribute("aria-label") ?? "")
    const attrs = hints(node, names)
    if (challenge(attrs) || names.some(name => challenge(name) || consent(name))) return true
    if (node.matches("input,textarea,select") && (
      !node.matches("input[type=search]") && identity.test(words(attrs)) ||
      node instanceof HTMLInputElement && /^(numeric|tel)$/i.test(node.inputMode || node.type) &&
        node.maxLength >= 1 && node.maxLength <= 8)) return true
    if (node instanceof HTMLIFrameElement) return challenge(node.src) || node.src.includes("challenges.cloudflare.com")
    const form = formOf(node)
    if (form && loginAction(actionOf(form))) return true
    if ((node instanceof HTMLButtonElement || node instanceof HTMLInputElement) &&
        node.hasAttribute("formaction") && loginAction(node.formAction)) return true
    // On button inputs only, the value attribute is the visible caption.
    // It is used locally for refusal and never returned to the model.
    const text = node.matches("input[type=button],input[type=submit]")
      ? node.getAttribute("value") ?? "" : displayText(node)
    return consent(text) || consent(node.getAttribute("aria-label") ?? "") || challenge(text)
  }
  const safe = () => {
    overlays = undefined
    if (document.hasFocus() || location.href !== url || window !== window.top || document.readyState !== "complete" ||
        document.designMode === "on" || !document.body || document.body.isContentEditable) return false
    if (challenge(document.title) || authPath.test(location.pathname)) return false
    const candidates = document.querySelectorAll(
      'input,select,textarea,form,iframe,button,a[href],[role=button],[role=link],[role=heading],h1,h2,h3,legend,' +
      '[id*="captcha" i],[name*="captcha" i],[role=dialog],dialog')
    if (Array.from(candidates).some(node => rendered(node) && needsUser(node))) return false
    // Plain or split prompts may have no semantic markup linking them to
    // their field. Ordinary navigation links are checked at the point of use.
    return !challenge(displayText(document.body, false))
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
  const local = (raw: string) => {
    try {
      const to = new URL(raw, document.baseURI)
      return to.origin === location.origin && !to.username && !to.password && /^https?:$/.test(to.protocol) && !authPath.test(to.pathname)
    } catch { return false }
  }
  const permittedForm = (el: Element, form = formOf(el)) => {
    if (!form) return !el.closest("[form]")
    const target: string = Reflect.get(HTMLFormElement.prototype, "target", form)
    if (!local(actionOf(form)) || target && target !== "_self") return false
    // HTMLFormElement.elements includes associated controls outside the
    // form. Named children may shadow the instance property.
    const fields: HTMLFormControlsCollection = Reflect.get(HTMLFormElement.prototype, "elements", form)
    return !Array.from(fields).some(field => field.matches("input[type=file],input[type=password]"))
  }
  const controlSelector = "button,a[href],input,textarea,select,[role=button],[role=link]"
  // A label can activate a different, even hidden, native control. A child
  // role cannot override the submission target of its native parent either.
  const forwardsClick = (el: Element) =>
    !!el.closest("label,[formtarget]:not([formtarget=_self]),[formaction],[form]") || !!el.querySelector("label[for]")
  const label = (el: Element) => {
    const field = el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement
    // A wrapping label can contain private child fields. Only read standalone
    // labels, never values or the text of a textarea.
    const caption = field && el.labels?.[0]
    const plain = caption && !caption.querySelector(skipText) && shown(caption) ? displayText(caption) : ""
    const buttonText = !field && !el.querySelector(skipText) ? displayText(el) : ""
    return (el.getAttribute("aria-label") || plain || el.getAttribute("placeholder") || buttonText || "").trim().slice(0, 160)
  }
  const disabled = (el: Element) => el.matches(":disabled") || !!el.closest("[aria-disabled=true i]")
  const sensitive = (el: Element) => /password|token|secret|otp|one.time|cc-|card|密码|验证码|银行卡|支付密码/i.test(
    hints(el) + " " + label(el))
  if (op.name === "controls") {
    // Short, untrusted display labels only. No URLs, IDs, names, current
    // selections, field contents or markup in this inventory.
    const controls: Array<{ tag: string; text: string }> = []
    for (const node of Array.from(document.querySelectorAll(controlSelector)).slice(0, 128)) {
      if (controls.length >= 24) break
      if (node.matches("button,a,[role=button],[role=link],input[type=button],input[type=submit]") &&
          forwardsClick(node)) continue
      if (!shown(node) || !permittedForm(node) || disabled(node) || node.matches("[readonly]") || node.closest("[contenteditable]") ||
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
      disabled(el)) return refuse
  const form = formOf(el)
  if (!permittedForm(el, form)) return refuse
  if (sensitive(el) || privateField(el)) return refuse
  if (op.name === "get_element_info") {
    return { status: "ok", tag: el.tagName.toLowerCase(), label: label(el) }
  }
  if (op.name === "click") {
    const a = el.closest("a")
    const button = el.closest("button,input[type=button],input[type=submit]") ?? el.closest("[role=button]")
    const control = a || button
    if (!control || forwardsClick(el) || forwardsClick(control) || !shown(control) || sensitive(control) || challenge(hints(control)) ||
        namingText(control).flat(2).some(name => challenge(name) || consent(name)) ||
        challenge(displayText(control)) || challenge(label(control)) || consent(label(control)) ||
        el.matches("input:not([type=button]):not([type=submit])") ||
        disabled(control) || control.querySelector(skipText) ||
        document.querySelector("base[target]:not([target=_self])") ||
        (a && (!(a instanceof HTMLAnchorElement) || !local(a.href) || a.target && a.target !== "_self"))) return refuse
    if (!safe()) return { status: "manual" }
    if (!shown(el)) return refuse
    el.click()
    return { status: "ok" }
  }
  if (typeof op.value !== "string" || el.matches("[readonly]")) return refuse
  // All associated labels matter, even when a shorter locator takes
  // precedence. Keep these names local. Descriptions (such as a live
  // remaining-count message) are safety hints, not field names.
  const fieldIdentity = () => JSON.stringify([
    label(el), namingText(el), form && actionOf(form),
    ["id", "name", "type", "role", "aria-label", "aria-labelledby", "placeholder", "title", "autocomplete"]
      .map(attr => el.getAttribute(attr)),
  ])
  const originalField = fieldIdentity()
  let nextValue = op.value
  let stillSelected: (() => boolean) | undefined
  if (op.name === "type") {
    if (!(el instanceof HTMLTextAreaElement ||
        (el instanceof HTMLInputElement && ["text","search","url"].includes(el.type)))) return refuse
    if (!safe()) return { status: "manual" }
    if (!shown(el)) return refuse
    el.value = op.value
  } else if (op.name === "select_option" && el instanceof HTMLSelectElement) {
    // A closed native dropdown gives even enabled options a zero-sized
    // rectangle. Check explicit styles there, and hit-test expanded lists.
    const resolveOption = () => {
      if (el.multiple) return
      const options = Array.from(el.options)
      const matches = options.filter(v => v.value === op.value || v.label.trim() === op.value)
      const item = matches[0]
      if (matches.length !== 1 || !item.label.trim() || item.closest(inactive) ||
          options.some(v => v !== item && v.value === item.value)) return
      const group = item.closest("optgroup")
      if (item.parentElement !== (group ?? el) || group && group.parentElement !== el) return
      for (const node of group ? [item, group] : [item]) {
        const css = getComputedStyle(node)
        if (disabled(node) || css.display === "none" || css.visibility !== "visible" ||
            css.contentVisibility === "hidden" || css.opacity === "0" || css.pointerEvents === "none") return
      }
      if (el.size > 1 && !hitTarget(item)) return
      return item
    }
    const item = resolveOption()
    if (!item) return refuse
    const optionLabel = item.label, parent = item.parentElement, groupLabel = parent?.getAttribute("label")
    nextValue = item.value
    stillSelected = () => item.selected && resolveOption() === item && item.label === optionLabel &&
      item.parentElement === parent && parent?.getAttribute("label") === groupLabel
    if (!safe()) return { status: "manual" }
    if (!shown(el)) return refuse
    el.value = nextValue
  } else return refuse
  el.dispatchEvent(new Event("input", { bubbles: true }))
  if (!safe()) return { status: "manual" }
  if (!el.isConnected || formOf(el) !== form || !permittedForm(el, form) || !shown(el) ||
      disabled(el) || el.matches("[readonly]") || sensitive(el) || fieldIdentity() !== originalField ||
      el.value !== nextValue || (stillSelected && !stillSelected())) return refuse
  el.dispatchEvent(new Event("change", { bubbles: true }))
  return { status: "ok" }
}
