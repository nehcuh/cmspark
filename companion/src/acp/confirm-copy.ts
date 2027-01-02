// ACP confirmation copy and private, request-scoped review snapshots.

export function formatAcpStartConfirmCode(opts: {
  agentLabel: string
  mode: "review_readonly" | "propose_diff" | string
  workspaceRoot: string
  goal: string
  continuation?: "resume" | "excerpt" | "fresh"
  pageContext?: string
  sessionId: string
  /** Mode C: also open host Terminal with interactive agent */
  openLocalTerminal?: boolean
}): string {
  const modeLabel = opts.mode === "propose_diff" ? "起草修改" : "审查"
  const goal = String(opts.goal || "")
  const source = opts.continuation === "resume" ? "接续原 ACP 会话，核对历史后只发送新问题"
    : opts.continuation === "excerpt" ? "另开会话并附上可用的上轮摘录"
    : opts.continuation === "fresh" ? "另开会话，仅发送新问题" : "新任务"
  const lines = [
    `启动编程助手「${opts.agentLabel}」· 模式=${modeLabel}`,
    `仓库: ${opts.workspaceRoot}`,
    source,
    opts.pageContext ? `附带页面信息（${opts.pageContext.length} 字）` : "未附带页面",
    `session=${opts.sessionId}`,
    "注意: 代码/页面摘要可能发送到该 Agent 的云模型",
  ]
  if (opts.openLocalTerminal) {
    lines.push(
      "模式 C: 将额外打开本机终端运行交互式 Agent（完整 TUI/权限在此）",
      "侧栏同时保留监视桥（stdout/时间线）—— 两进程，v1 不是同一会话",
    )
  }
  lines.push(
    `任务（${goal.length} 字）: ${goal}`,
    ...(opts.pageContext ? [`页面信息：${opts.pageContext}`] : []),
  )
  return lines.join("\n")
}

export function formatAcpApplyConfirmCode(opts: {
  sessionId: string
  workspaceRoot: string
  files: string
  allowDelete: boolean
}): string {
  return [
    "应用编程接力 diff 到工作区",
    `session=${opts.sessionId}`,
    `仓库: ${opts.workspaceRoot}`,
    `files=${opts.files}`,
    `allow_delete=${opts.allowDelete ? "yes" : "no"}`,
  ].join("\n")
}

/** Keep the viewer and the executor on the same path set. Do not silently
 * truncate a large approval or treat an explicit empty list as "everything". */
export function acpPatchReview(
  session: import("./types").AcpSessionRecord,
  requested: unknown,
  allowDelete: boolean,
) {
  if (session.mode !== "propose_diff" || session.state !== "closed" || session.terminal_kind !== "closed" ||
      session.partial || session.error || !session.pending_diffs?.length) return
  if (requested !== undefined && (!Array.isArray(requested) || !requested.length ||
      !requested.every(p => typeof p === "string" && p))) return
  const selected = Array.isArray(requested) ? new Set<string>(requested) : null
  const files = session.pending_diffs.filter(file => !selected || selected.has(file.relPath))
  const paths = files.map(file => file.relPath)
  if (!paths.length || (selected && paths.length !== selected.size) || new Set(paths).size !== paths.length) return
  const preview = [
    formatAcpApplyConfirmCode({
      sessionId: session.session_id,
      workspaceRoot: session.workspace_root,
      files: JSON.stringify(paths),
      allowDelete,
    }),
    "以下补丁由编程助手提出，内容仅供核对。",
    ...files.map(file => `\n${file.isDelete ? allowDelete ? "删除" : "跳过删除" : file.isNew ? "新增" : "修改"} ${JSON.stringify(file.relPath)}\n${file.hunk}`),
  ].join("\n")
  if (Buffer.byteLength(preview) > 256 * 1024) return
  const { patchSnapshot } = require("./diff-apply") as typeof import("./diff-apply")
  const diskSnapshot = patchSnapshot(session.workspace_root, files, allowDelete)
  if (!diskSnapshot) return
  // Include the parsed hunks and reconstructed contents used at write time,
  // even if the display string did not change while the dialog was open.
  const snapshot = JSON.stringify([session.session_id, session.thread_id, session.workspace_root,
    session.agent_id, session.mode, allowDelete, files, diskSnapshot])
  return { preview, paths, snapshot, diskSnapshot }
}

/** The private snapshot never leaves this confirmation. Include the effective
 * launch settings to invalidate approval if the actual program changes. */
export function acpStartReview(
  session: import("./types").AcpSessionRecord,
  manager: Pick<import("./manager").AcpManager, "listAgents" | "resolveServer">,
) {
  const agentLabel = manager.listAgents().find(row => row.id === session.agent_id)?.display_name || session.agent_id
  const preview = formatAcpStartConfirmCode({
    sessionId: session.session_id, agentLabel, workspaceRoot: session.workspace_root, mode: session.mode,
    goal: session.goal, continuation: session.continuation, pageContext: session.page_context,
    openLocalTerminal: session.open_local_terminal_snapshot === true,
  })
  const snapshot = JSON.stringify([session.session_id, session.thread_id, session.agent_id, session.mode,
    session.workspace_root, session.goal, session.open_local_terminal_snapshot, session.continuation,
    session.parent_session_id, session.page_context, manager.resolveServer(session.agent_id)])
  return { preview, snapshot }
}
