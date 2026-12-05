import { createHash } from "node:crypto"
import type { WebSocket } from "ws"
import {
  DEFAULT_SECURITY_CONFIRMATION_TIMEOUT_MS,
  SecurityConfirmationManager,
} from "../security-confirmation"

export type DesktopConfirmationFrame = Record<string, unknown>

export interface DesktopConfirmationTicket {
  id: string
  digest: string
  deadline: number
  approved: boolean
}

/**
 * Deterministic recursive key-sorted JSON serialization for native confirmation
 * digests. Ensures identical semantic payloads always hash to the exact same
 * `action_digest` regardless of object property insertion order.
 */
export function canonicalConfirmationJson(value: unknown): string {
  if (value === undefined) return "null"
  if (value === null || typeof value !== "object") return JSON.stringify(value)
  if (Array.isArray(value)) {
    return (
      "[" +
      value
        .map((item) =>
          item === undefined || typeof item === "function" || typeof item === "symbol"
            ? "null"
            : canonicalConfirmationJson(item),
        )
        .join(",") +
      "]"
    )
  }
  const record = value as Record<string, unknown>
  return (
    "{" +
    Object.keys(record)
      .filter((k) => {
        const v = record[k]
        return v !== undefined && typeof v !== "function" && typeof v !== "symbol"
      })
      .sort()
      .map((k) => JSON.stringify(k) + ":" + canonicalConfirmationJson(record[k]))
      .join(",") +
    "}"
  )
}

export function sha256Hex(text: string): string {
  return createHash("sha256").update(text).digest("hex")
}

export function exactFrameKeys(frame: DesktopConfirmationFrame, keys: readonly string[]): boolean {
  return Object.keys(frame).length === keys.length && keys.every((k) => Object.hasOwn(frame, k))
}

export interface RequestDesktopConfirmationOptions {
  manager: SecurityConfirmationManager
  ws: WebSocket
  controller: AbortController
  action: unknown
  requestId: string
  threadId: string | null
  purpose?: string
  requestMethod?: string
  maxPayloadBytes?: number
  securityRequest: Parameters<SecurityConfirmationManager["request"]>[1]
  send: (frame: DesktopConfirmationFrame) => boolean | void
  onTicket: (ticket: DesktopConfirmationTicket | undefined) => void
}

export interface RequestDesktopConfirmationResult {
  delivered: boolean
  oversize: boolean
  approved: boolean
  expired: boolean
  ticket: DesktopConfirmationTicket | undefined
  deadline: number
}

/**
 * Authoritative native confirmation ticket coordinator shared by `mcp-save`,
 * `resources`, `workspace`, `local-work`, and `terminal-work`.
 *
 * Guarantees:
 * 1. Canonical key-sorted JSON + SHA-256 `action_digest`.
 * 2. Immediate `controller.abort()` when `send()` fails/returns `false` (no 45s hang).
 * 3. Consistent `desktop.confirmation.resolved` emission on resolution/expiry.
 */
export async function requestDesktopConfirmation(
  opts: RequestDesktopConfirmationOptions,
): Promise<RequestDesktopConfirmationResult> {
  const actionJSON = canonicalConfirmationJson(opts.action)
  const deadline = Date.now() + DEFAULT_SECURITY_CONFIRMATION_TIMEOUT_MS
  if (opts.maxPayloadBytes !== undefined && Buffer.byteLength(actionJSON, "utf8") > opts.maxPayloadBytes) {
    return { delivered: false, oversize: true, approved: false, expired: false, ticket: undefined, deadline }
  }
  const digest = sha256Hex(actionJSON)
  let ticket: DesktopConfirmationTicket | undefined
  let delivered = true

  const safeSend = (frame: DesktopConfirmationFrame): boolean => {
    try {
      return opts.send(frame) !== false
    } catch {
      return false
    }
  }

  const decision = await opts.manager.request(
    (data) => {
      if (data.type === "security.confirmation.request") {
        ticket = { id: data.confirmation_id, digest, deadline, approved: false }
        opts.onTicket(ticket)
        const frame: DesktopConfirmationFrame = {
          type: "desktop.confirmation.request",
          ...(opts.purpose !== undefined ? { purpose: opts.purpose } : {}),
          ...(opts.requestMethod !== undefined ? { request_method: opts.requestMethod } : {}),
          request_id: opts.requestId,
          confirmation_id: data.confirmation_id,
          thread_id: opts.threadId,
          action_digest: digest,
          action_json: actionJSON,
          deadline_ms: deadline,
          timeout_ms: data.timeout_ms,
        }
        delivered = safeSend(frame)
        if (!delivered) opts.controller.abort()
      } else if (data.type === "security.confirmation.resolved" || data.type === "security.confirmation.expired") {
        const previous = ticket
        opts.onTicket(undefined)
        if (previous) {
          safeSend({
            type: "desktop.confirmation.resolved",
            confirmation_id: previous.id,
            approved: data.approved === true,
          })
        }
      }
    },
    opts.securityRequest,
    { originWs: opts.ws, signal: opts.controller.signal },
  )

  return {
    delivered,
    oversize: false,
    approved: delivered && decision.approved === true && ticket?.approved === true,
    expired: Date.now() >= deadline,
    ticket,
    deadline,
  }
}

export function resolveDesktopConfirmationTicket(opts: {
  manager: SecurityConfirmationManager
  ws: WebSocket
  ticket: DesktopConfirmationTicket
  approved: boolean
}): boolean {
  opts.ticket.approved = opts.approved
  const resolved = opts.manager.respondFrom(opts.ticket.id, opts.approved, opts.ws).outcome === "resolved"
  if (!resolved) opts.ticket.approved = false
  return resolved
}
