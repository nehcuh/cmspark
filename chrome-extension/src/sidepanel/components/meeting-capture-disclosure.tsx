import type { CSSProperties } from "react"
import { tokens } from "../ui/tokens"

const noticeStyle: CSSProperties = {
  margin: 0,
  flexBasis: "100%",
  fontSize: 12,
  lineHeight: 1.45,
  color: tokens.textSecondary,
}

/** Privacy acknowledgement, then the lines that must stay visible once recording can start. */
export function MeetingPrivacyGate(props: {
  acked: boolean
  retention: string
  onAck: () => void
  buttonStyle: CSSProperties
  detailsOpen?: boolean
}) {
  if (props.acked) return null
  return (
    <div style={{ border: `1px solid ${tokens.border}`, borderRadius: 8, padding: 10, fontSize: 11, lineHeight: 1.45, color: tokens.textSecondary }}>
      <details open={props.detailsOpen || undefined}>
        <summary>会议隐私说明 · 转写保存在本机，生成纪要时向所选模型发送文字</summary>
        <ul style={{ margin: 0, paddingLeft: 18 }}>
          <li>会创建本地会话产物（转写 ± 可选音频）。</li>
          <li>{props.retention}</li>
          <li>生成纪要将把转写文本发给你已配置的 LLM。</li>
          <li>默认设置下，会议录音在本机转写；不会自动开始录音。选用外部转写时，每次录制或导入前都需确认模型与音频接收地址。</li>
          <li>多方录音法律合规由你负责。</li>
        </ul>
        <p>桌面录制的视频及所选声音保存在本机会议目录。打开这场会议的「会议回放」即可播放，删除会议时会一并清除。</p>
      </details>
      <button type="button" onClick={props.onAck} style={props.buttonStyle}>我已了解</button>
    </div>
  )
}

export function MeetingCaptureNotices(props: {
  outbound: string
  retention: string
  startDisabled: boolean
  startLabel: string
  startTitle?: string
  startStyle: CSSProperties
  blocker: string
  onStart: () => void
}) {
  return (
    <div style={{ flexBasis: "100%", display: "flex", flexWrap: "wrap", alignItems: "center", gap: "7px 12px" }}>
      <p data-testid="meeting-outbound-notice" style={noticeStyle}>{props.outbound}</p>
      <p data-testid="meeting-retention-notice" style={noticeStyle}>{props.retention}</p>
      {props.blocker ? <span className="meeting-start-blocker">{props.blocker}</span> : null}
      <div className="meeting-action-buttons">
        <button
          type="button"
          data-testid="meeting-start-capture"
          disabled={props.startDisabled}
          title={props.startTitle}
          onClick={props.onStart}
          style={props.startStyle}
        >
          {props.startLabel}
        </button>
      </div>
    </div>
  )
}

export function MeetingEndedLine(props: { text: string | null }) {
  if (!props.text) return null
  return (
    <p role="status" data-testid="meeting-ended-retention" style={noticeStyle}>{props.text}</p>
  )
}

export function MeetingSendConfirm(props: {
  label: string
  copy: string
  confirmLabel: string
  confirmStyle: CSSProperties
  cancelStyle: CSSProperties
  sectionStyle?: CSSProperties
  onConfirm: () => void
  onCancel: () => void
}) {
  return (
    <section aria-label={props.label} style={props.sectionStyle}>
      <p style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{props.copy}</p>
      <button type="button" style={props.confirmStyle} onClick={props.onConfirm}>{props.confirmLabel}</button>
      {" "}
      <button type="button" style={props.cancelStyle} onClick={props.onCancel}>取消</button>
    </section>
  )
}
