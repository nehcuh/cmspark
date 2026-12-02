import { useEffect, useState } from "react"
import { useAgentStore } from "../store/agentStore"
import { tokens } from "../ui/tokens"
import {
  projectDirectoryCanCancel,
  projectDirectoryConfirmAction,
  projectDirectoryErrorMessage,
  projectDirectoryMigrationActive,
  projectDirectoryPhaseCopy,
  projectDirectorySourceLabel,
} from "../utils/project-directory-settings"

type Migration = {
  id: string
  revision: number
  phase: string
  source: string
  destination: string
  total_files: number
  total_bytes: number
  thread_count: number
  last_error?: string
}

type View = {
  ok?: boolean
  error?: string
  message?: string
  builtin?: string
  configured?: string | null
  effective?: string | null
  source?: string | null
  available?: boolean
  config_revision?: string
  migration?: Migration | null
}

function isView(value: unknown): value is View {
  return !!value && typeof value === "object" && ("effective" in value || "error" in value || "builtin" in value)
}

export function ProjectDirectorySettingsSection({ active }: { active: boolean }) {
  const { state } = useAgentStore()
  const [view, setView] = useState<View | null>(null)
  const [notice, setNotice] = useState("")
  const [busy, setBusy] = useState(false)
  const connected = state.connectionState === "connected"
  const revision = view?.config_revision || state.configRevision || ""

  const apply = (message: any) => {
    if (!message || (message.type !== "project_directory.state" && message.type !== "project_directory.progress")) return
    if (message.type === "project_directory.progress" && message.migration) {
      setView(current => ({ ...(current || {}), migration: message.migration }))
      return
    }
    if (isView(message)) {
      setView(message)
      setNotice(message.ok === false || message.message
        ? projectDirectoryErrorMessage(message.error, message.message)
        : "")
    }
  }

  const send = (payload: Record<string, unknown>) => {
    if (!connected || busy) return
    setBusy(true)
    setNotice("")
    try {
      chrome.runtime.sendMessage({ ...payload, id: `project-directory-${crypto.randomUUID()}` }, response => {
        setBusy(false)
        if (chrome.runtime.lastError) {
          setNotice("请求未送达，请检查连接后重试。")
          return
        }
        apply(response)
      })
    } catch {
      setBusy(false)
      setNotice("请求未送达，请检查连接后重试。")
    }
  }

  useEffect(() => {
    if (!active || !connected) return
    const listener = (message: any) => { apply(message) }
    chrome.runtime.onMessage.addListener(listener)
    send({ type: "project_directory.get" })
    return () => { chrome.runtime.onMessage.removeListener(listener) }
    // The initial read is tied to the page becoming visible, not to every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, connected])

  const migration = view?.migration
  const action = projectDirectoryConfirmAction(migration?.phase)
  const failed = !!migration?.last_error
  const migrationActive = projectDirectoryMigrationActive(migration?.phase)
  const canCancel = !!migration && projectDirectoryCanCancel(migration.phase, migration.last_error)
  const pickerDisabled = !connected || busy || !revision || migrationActive
  const shown = view?.effective || view?.builtin || "尚未读取"
  const activeHint = "迁移进行中：当前默认目录在确认切换前保持不变。请先完成三步迁移；只有尚未复制且没有错误的预检可以取消。"
  return <section aria-label="默认工作目录" style={{ display: "grid", gap: 8 }}>
    <div style={{ color: tokens.textSecondary, fontSize: 12 }}>
      未给对话单独选择目录时，按这里的默认目录，再回落到内置 ~/CMspark-project。选择已有目录不会修改它的权限，也不会扩大 ACP、命令、MCP 或下载范围。
    </div>
    <div><strong>{shown}</strong></div>
    <div style={{ color: tokens.textSecondary, fontSize: 12 }}>来源：{projectDirectorySourceLabel(view?.source)}{view?.available === false ? "（目录不可用，不会静默重建）" : ""}</div>
    {view?.error && <div role="alert">{view.error}</div>}
    {migrationActive && <div style={{ color: tokens.textSecondary, fontSize: 12 }}>{activeHint}</div>}
    <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
      <button type="button" disabled={pickerDisabled} title={migrationActive ? activeHint : undefined} onClick={() => send({ type: "project_directory.pick", config_revision: revision })}>选择目录</button>
      <button type="button" disabled={pickerDisabled} title={migrationActive ? activeHint : undefined} onClick={() => send({ type: "project_directory.use_builtin", config_revision: revision })}>恢复内置目录</button>
    </div>
    {migration && <div role="status" style={{ display: "grid", gap: 4 }}>
      <div>{projectDirectoryPhaseCopy(migration.phase)}</div>
      <div style={{ color: tokens.textSecondary, fontSize: 12 }}>当前默认目录（确认切换前保持不变）：{shown}</div>
      <div style={{ color: tokens.textSecondary, fontSize: 12 }}>迁移路径（源 → 目标）：{migration.source} → {migration.destination}</div>
      <div style={{ color: tokens.textSecondary, fontSize: 12 }}>
        {migration.total_files} 个文件，{migration.total_bytes} 字节，{migration.thread_count} 个显式线程。
      </div>
      {failed && <div role="alert">失败：{migration.last_error}</div>}
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        {action && <button type="button" disabled={!connected || busy} onClick={() => send({
          type: "project_directory.migration.confirm",
          migration_id: migration.id,
          revision: migration.revision,
          stage: action.stage,
        })}>{failed ? action.retryLabel : action.label}</button>}
        {canCancel && <button type="button" disabled={!connected || busy} onClick={() => send({
          type: "project_directory.migration.cancel",
          migration_id: migration.id,
          revision: migration.revision,
        })}>取消预检</button>}
      </div>
      {migration.phase === "recovery_required" && <div>首版不能从这里永久删除。请核对默认目录和线程目录后重新预检。</div>}
    </div>}
    {notice && <div role="status">{notice}</div>}
    <div style={{ color: tokens.textSecondary, fontSize: 12 }}>迁移分三步：1/3 确认复制 → 2/3 确认切换 → 3/3 移入回收站。当前默认目录只在第 2 步成功后改变；只有第一步且暂存区为空时可以取消预检。不提供永久删除。</div>
  </section>
}
