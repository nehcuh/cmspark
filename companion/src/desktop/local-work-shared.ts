import type { WebSocket } from "ws"
import type { ThreadManager } from "../threads/thread-manager"
import { redactSecrets } from "../threads/distill"
import type { SecurityConfirmationManager } from "../security-confirmation"
import {
  exactFrameKeys,
  resolveDesktopConfirmationTicket,
  type DesktopConfirmationTicket,
} from "./confirmation-coordinator"

export type SharedLocalFrame = Record<string, unknown>

export const LOCAL_WORK_ERROR_CODES = new Set([
  "LOCAL_UNAVAILABLE",
  "LOCAL_STALE",
  "LOCAL_INPUT_INVALID",
  "LOCAL_BUSY",
  "LOCAL_ACTIVITY_UNKNOWN",
  "LOCAL_MODULE_DISABLED",
  "LOCAL_UNBOUND",
  "LOCAL_CONFLICT",
  "LOCAL_DENIED",
  "LOCAL_CANCELLED",
  "LOCAL_NOT_OWNED",
  "LOCAL_NO_AGENT",
  "LOCAL_UNCONFIRMED",
])

export function isLocalIdentifier(v: unknown): v is string {
  return typeof v === "string" && v.length > 0 && Buffer.byteLength(v, "utf8") <= 200
}

export function isLocalBoundedText(v: unknown, max: number): v is string {
  return typeof v === "string" && !!v.trim() && v.length <= max && !v.includes("\0")
}

export function isLocalPositiveInt(v: unknown): v is number {
  return typeof v === "number" && Number.isSafeInteger(v) && v > 0
}

export function safeLocalText(v: string): string {
  return redactSecrets(v).text
}

export function refuseLocal(code = "LOCAL_UNAVAILABLE"): never {
  throw Error(code)
}

export function localWorkErrorCode(error: unknown): string {
  return error instanceof Error && LOCAL_WORK_ERROR_CODES.has(error.message)
    ? error.message
    : "LOCAL_UNAVAILABLE"
}

export function emitLocalFrame(
  current: () => boolean,
  send: (frame: SharedLocalFrame) => boolean,
  frame: SharedLocalFrame,
): boolean {
  try {
    return current() && send(frame) !== false
  } catch {
    return false
  }
}

export function readCanonicalLocalWork(threads: ThreadManager, threadId: string) {
  if (!threads.desktopMetadataSnapshot().some((t) => t.id === threadId)) return refuseLocal("LOCAL_UNAVAILABLE")
  const c = threads.desktopLocalWorkSnapshot(threadId)
  if (!c) return refuseLocal("LOCAL_UNAVAILABLE")
  if (!c.allowed) return refuseLocal("LOCAL_DENIED")
  return c
}

export interface SharedLocalOperationLike {
  id: string
  thread: string
  status: "pending" | "starting" | "running" | "closed"
  retired: boolean
  controller: AbortController
  pending?: AbortController
  confirmation?: DesktopConfirmationTicket
}

export function retireLocalTerminalAck(
  retireTerminalAck: ((id: string, owner: WebSocket) => void) | undefined,
  opId: string,
  ws: WebSocket,
): void {
  try {
    retireTerminalAck?.(opId, ws)
  } catch {
    /* Revocation must continue for every owned operation. */
  }
}

export function abortPendingLocalOps<T extends SharedLocalOperationLike>(operations: Map<string, T>): void {
  for (const op of operations.values()) {
    op.pending?.abort()
    if (op.status === "pending") {
      op.controller.abort()
      op.retired = true
      operations.delete(op.id)
    }
  }
}

export function lookupOwnedLocalOp<T extends SharedLocalOperationLike>(
  operations: Map<string, T>,
  frame: SharedLocalFrame,
  isActive: (op: T) => boolean,
): T {
  const op = operations.get(String(frame.operation_id))
  if (!op || op.thread !== frame.thread_id || !isActive(op)) return refuseLocal("LOCAL_NOT_OWNED")
  return op
}

export function decideLocalWorkConfirmation<T extends SharedLocalOperationLike>(opts: {
  frame: SharedLocalFrame
  operations: Map<string, T>
  viewThread: string | undefined
  isActive: (op: T) => boolean
  manager: SecurityConfirmationManager
  ws: WebSocket
}): boolean {
  const { frame } = opts
  if (
    !exactFrameKeys(frame, ["type", "purpose", "confirmation_id", "thread_id", "action_digest", "approved"]) ||
    frame.purpose !== "local-work" ||
    typeof frame.approved !== "boolean"
  ) {
    return false
  }
  const op = [...opts.operations.values()].find((o) => o.confirmation?.id === frame.confirmation_id)
  const p = op?.confirmation
  if (
    !op ||
    !p ||
    !opts.isActive(op) ||
    opts.viewThread !== op.thread ||
    op.thread !== frame.thread_id ||
    p.digest !== frame.action_digest ||
    Date.now() >= p.deadline ||
    op.pending?.signal.aborted
  ) {
    return false
  }
  return resolveDesktopConfirmationTicket({
    manager: opts.manager,
    ws: opts.ws,
    ticket: p,
    approved: frame.approved,
  })
}
