import type { CodingPatchReceipt, CodingSessionState } from "../store/agentStore"

function label(reason: string) {
  if (reason === "not_attempted") return "未处理"
  if (reason === "delete_not_allowed") return "未批准删除"
  if (reason === "target_changed_or_unavailable") return "写入失败"
  return "未写入"
}

export function CodingPatchFiles({ session, receipt }: {
  session: CodingSessionState; receipt?: CodingPatchReceipt | null
}) {
  if (!receipt || receipt.threadId !== session.threadId || receipt.sessionId !== session.sessionId) return null
  const { applied, skipped } = receipt
  if (!applied.length && !skipped.length) return null
  return <details open={!!skipped.length} style={{ fontSize: 12, lineHeight: 1.6 }}>
    <summary style={{ cursor: "pointer" }}>已应用 {applied.length} 个文件{skipped.length ? `，另有 ${skipped.length} 个未应用` : ""}</summary>
    <div style={{ maxHeight: 180, overflow: "auto", overflowWrap: "anywhere" }}>
      {skipped.map(({ path, reason }, i) => <div key={i}>{label(reason)}　<bdi>{path}</bdi></div>)}
      {applied.map(path => <div key={path}>已应用　<bdi>{path}</bdi></div>)}
    </div>
  </details>
}
