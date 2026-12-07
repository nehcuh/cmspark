/** User-facing thread.select failures. getMessages stays an empty fallback for other callers. */
export const THREAD_HISTORY_SELECT_ERROR = {
  missing: "对话记录文件缺失。请改用其他对话，或从回收站恢复；请勿清空数据目录。",
  unreadable: "对话记录暂时无法读取。请稍后重试，或重启 Companion 后再打开。",
  corrupt: "对话记录已损坏，无法打开。请改用其他对话；请勿删除本机数据目录。",
} as const

export type ThreadHistorySelectReason = keyof typeof THREAD_HISTORY_SELECT_ERROR

export function threadSelectHistoryError(reason: ThreadHistorySelectReason, threadId: string) {
  return {
    type: "error" as const,
    error: THREAD_HISTORY_SELECT_ERROR[reason],
    error_code: `THREAD_HISTORY_${reason.toUpperCase()}`,
    request_type: "thread.select" as const,
    thread_id: threadId,
  }
}
