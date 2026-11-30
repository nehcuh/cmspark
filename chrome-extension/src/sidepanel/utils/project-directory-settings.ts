export type ProjectDirectoryMigrationPhase =
  | "awaiting_copy_confirmation"
  | "copying"
  | "awaiting_switch_confirmation"
  | "switching"
  | "awaiting_trash_confirmation"
  | "trashing"
  | "recovery_required"
  | "complete"

export function projectDirectoryPhaseCopy(phase?: string | null): string {
  switch (phase) {
    case "awaiting_copy_confirmation": return "预检完成。确认后只复制到目标卷暂存区，不切换、不删除。"
    case "copying": return "正在复制到目标卷暂存区。"
    case "awaiting_switch_confirmation": return "副本已校验。确认后合并不冲突的文件并切换目录，不覆盖目标原有文件。"
    case "switching": return "正在切换默认目录和显式线程。"
    case "awaiting_trash_confirmation": return "切换已完成。第三次确认后才会把原目录移到系统回收站，不会永久删除。"
    case "trashing": return "正在把原目录移到系统回收站。"
    case "recovery_required": return "目录引用处于混合状态。已停止删除，需要人工核对后再继续。"
    case "complete": return "迁移完成。原目录已移入回收站。"
    default: return ""
  }
}

export function projectDirectoryConfirmAction(phase?: string | null): {
  stage: "copy" | "switch" | "trash"
  label: string
  retryLabel: string
} | null {
  if (phase === "awaiting_copy_confirmation") return { stage: "copy", label: "确认复制", retryLabel: "重试复制" }
  if (phase === "awaiting_switch_confirmation") return { stage: "switch", label: "确认切换", retryLabel: "重试切换" }
  if (phase === "awaiting_trash_confirmation") return { stage: "trash", label: "确认移到回收站", retryLabel: "重试移到回收站" }
  return null
}

export function projectDirectorySourceLabel(source?: string | null): string {
  if (source === "builtin") return "内置 ~/CMspark-project"
  if (source === "default") return "用户选择的目录"
  return "不可用"
}
