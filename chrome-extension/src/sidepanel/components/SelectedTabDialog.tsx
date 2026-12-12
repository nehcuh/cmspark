import { useEffect, useRef, useState, type MouseEvent } from "react"
import { createPortal } from "react-dom"
import { useModalDialog } from "../hooks/useModalDialog"
import { SelectedTab, type View } from "../selected-tab"
import { panelBannerBtnStyles as button } from "../ui/PanelBanner"
import { tokens } from "../ui/tokens"

function trusted(e: MouseEvent) {
  return e.isTrusted && navigator.userActivation.isActive && document.hasFocus() && !document.hidden
}

export function SelectedTabDialog({ onClose }: { onClose: () => void }) {
  const [view, setView] = useState<View>({ stage: "pair" })
  const code = useRef<HTMLInputElement>(null)
  const cancel = useRef<HTMLButtonElement>(null)
  const session = useRef<SelectedTab>()
  const close = () => {
    const old = session.current
    session.current = undefined
    old?.stop()
    onClose()
  }
  const overlay = useModalDialog({ open: true, onClose: close, initialFocusRef: cancel, deps: [view.stage] })
  useEffect(() => () => {
    const old = session.current
    session.current = undefined
    old?.stop()
  }, [])
  const pair = (e: MouseEvent) => {
    if (!trusted(e) || !code.current || session.current) return
    const raw = code.current.value.trim()
    code.current.value = ""
    try {
      const link: SelectedTab = new SelectedTab(raw, next => {
        if (next.stage === "pair") session.current = undefined
        setView(next)
      })
      session.current = link
    } catch {
      setView({ stage: "pair", note: "请粘贴本机独立版刚生成的一次性连接码。" })
    }
  }
  const copy = async (e: MouseEvent) => {
    if (!trusted(e)) return
    try {
      await navigator.clipboard.writeText(chrome.runtime.id)
      setView(previous => previous.stage === "pair" ? { stage: "pair", note: "已复制，请回到桌面「网页」粘贴扩展 ID。" } : previous)
    } catch {
      setView(previous => previous.stage === "pair" ? { stage: "pair", note: "请手动复制上方扩展 ID。" } : previous)
    }
  }
  return createPortal(
    <div ref={overlay} role="dialog" aria-modal="true" aria-label="连接独立版"
      style={{ position: "fixed", inset: 0, zIndex: 10001, display: "flex", flexDirection: "column",
        overflow: "auto", padding: 16, background: tokens.bg, color: tokens.text, fontFamily: tokens.font, lineHeight: 1.55, fontSize: 13 }}>
      <div style={{ margin: "auto 0", padding: 16, border: `1px solid ${tokens.border}`, background: tokens.bgElevated,
        display: "grid", gap: 12, borderRadius: tokens.radiusLg, overflowWrap: "anywhere" }}>
        <strong style={{ fontSize: 16 }}>连接独立版</strong>
        {view.stage === "pair" && <>
          <span>1 · 复制扩展 ID，在本机 CMspark 独立版的「网页」中粘贴。</span>
          <code style={{ fontSize: 11, color: tokens.textSecondary, userSelect: "all" }}>{chrome.runtime.id}</code>
          <button type="button" style={button.secondary} onClick={copy}>复制扩展 ID</button>
          <label htmlFor="tab-code">2 · 只粘贴你刚在本机生成的连接码。不要使用他人提供的码。</label>
          <input ref={code} id="tab-code" aria-label="一次性连接码" type="password" autoComplete="off"
            spellCheck={false} maxLength={48} placeholder="一次性连接码"
            style={{ color: tokens.text, background: tokens.bg, minWidth: 0, padding: 10,
              borderRadius: tokens.radiusMd, border: `1px solid ${tokens.borderStrong}` }} />
          <button type="button" style={button.primary} onClick={pair}>连接并核对当前页</button>
          {view.note && <span role="status" style={{ color: tokens.textSecondary }}>{view.note}</span>}
        </>}
        {view.stage === "busy" && <span role="status">{view.note}</span>}
        {view.stage === "review" && <>
          <strong dir="ltr">{view.origin}</strong>
          <bdi>{view.title}</bdi>
          <span>仅将此页的站点、标题和最多 4,096 字正文交给本机独立版。正文可能包含隐私，请先核对。内容不保存、不发给模型。</span>
          <button type="button" style={button.primary} onClick={e => { if (trusted(e)) void session.current?.share(false) }}>仅分享一次正文</button>
          <span>也可附带最多 12 个同站链接的名称。桌面端可请求打开一个链接，须在这里再次确认。</span>
          <button type="button" style={button.secondary} onClick={e => { if (trusted(e)) void session.current?.share(true) }}>分享正文并允许询问链接</button>
        </>}
        {view.stage === "shared" && <span role="status">{view.count
          ? `已分享正文及 ${view.count} 个同站链接名称。请回到桌面查看，30 秒内可以请求一次导航。`
          : "已分享只读快照。请回到桌面查看，90 秒内自动清除。"}切换标签页或刷新后授权结束。</span>}
        {view.stage === "confirm" && <>
          <strong>是否在当前标签页打开这个链接？</strong>
          <bdi>{view.link.label}</bdi>
          <code dir="ltr" style={{ color: tokens.textSecondary, whiteSpace: "normal" }}>{view.link.href}</code>
          <span>将使用你当前的登录身份。请核对完整地址，确认后立即结束授权。</span>
          <button type="button" style={button.primary} onClick={e => { if (trusted(e)) void session.current?.confirm() }}>确认打开一次</button>
        </>}
        <button ref={cancel} type="button" style={button.secondary} onClick={close}>
          {view.stage === "pair" ? "关闭" : view.stage === "confirm" ? "拒绝并断开" : "断开并撤销授权"}
        </button>
      </div>
    </div>, document.body)
}
