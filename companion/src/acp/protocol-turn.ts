import type { JsonRpcId, JsonRpcStdioClient } from "./jsonrpc-stdio"
import type { ProtocolSessionHooks } from "./protocol-session"
import { AcpReadScopes, acpIdentifier, isAcpObject } from "./permission"
import { parseSessionUpdate, timelineItem, type TimelineItem } from "./timeline"
import type { AcpStopReason } from "./types"

const stopLabels: Record<AcpStopReason, string> = {
  end_turn: "助手本轮已结束",
  max_tokens: "达到输出长度上限，回答不完整",
  max_turn_requests: "达到本轮请求上限，回答不完整",
  refusal: "助手拒绝继续本轮任务",
  cancelled: "本轮已取消",
  invalid: "助手未返回有效的结束原因，请核对 ACP 版本",
}

export function stopStatus(result: unknown) {
  const raw = isAcpObject(result) ? result.stopReason : undefined
  const reason = typeof raw === "string" && Object.hasOwn(stopLabels, raw) ? raw as AcpStopReason : "invalid"
  return { reason, label: stopLabels[reason] }
}

type ToolRow = { id: string; label: string; path?: string; status?: TimelineItem["status"] }

export function cancelPermission(client: JsonRpcStdioClient, id: JsonRpcId, legacy = false) {
  client.respond(id, { outcome: { outcome: "cancelled" }, ...(legacy ? { approved: false } : {}) })
}

/** Created only around session/prompt. No forwarding while initializing, loading
 * history, or after the response, including frames coalesced on the same read. */
export class AcpTurn {
  private readonly scopes: AcpReadScopes
  private readonly tools = new Map<string, ToolRow>()
  private asked = new Set<JsonRpcId>()
  private awaiting?: { id: JsonRpcId; row: TimelineItem }
  private active = true

  constructor(
    private readonly client: JsonRpcStdioClient,
    private readonly sessionId: string,
    cwd: string,
    private readonly hooks: ProtocolSessionHooks,
    private readonly push: ProtocolSessionHooks["onTimeline"],
  ) { this.scopes = new AcpReadScopes(cwd) }

  update(params: unknown) {
    if (!this.active || !isAcpObject(params) || params.sessionId !== this.sessionId || !isAcpObject(params.update)) return
    const update = params.update
    const { items, textAppend, progress } = parseSessionUpdate(params)
    if (textAppend) this.hooks.onAgentText?.(textAppend)
    if (!this.active || !items.length) return
    const row = items[0]
    if (row.kind === "tool" && acpIdentifier(update.toolCallId)) {
      this.scopes.observe(update)
      const prior = this.tools.get(update.toolCallId)
      if (prior) {
        row.id = prior.id
        if (row.label === "tool") row.label = prior.label
        row.path ??= prior.path
        if (update.status === undefined || prior.status === "done" || prior.status === "error") row.status = prior.status
      }
      if (prior || this.tools.size < 256)
        this.tools.set(update.toolCallId, { id: row.id, label: row.label, path: row.path, status: row.status })
      this.push(items, `工具 · ${row.label}`)
    } else this.push(items, progress)
  }

  async permission(id: JsonRpcId, params: unknown) {
    if (!this.active || !isAcpObject(params) || params.sessionId !== this.sessionId) {
      cancelPermission(this.client, id, isAcpObject(params) && !params.options)
      return
    }
    if (this.asked.has(id) || this.asked.size >= 128 || this.awaiting) {
      // An overlapping request cannot borrow a pending answer, even with the same id.
      if (this.awaiting?.id === id) this.retireQuestion()
      else cancelPermission(this.client, id)
      return
    }
    this.asked.add(id)
    const scope = this.scopes.prepare(params)
    if (!scope || !this.hooks.onPermission) {
      cancelPermission(this.client, id)
      this.push([timelineItem("permission", "无法核实单次文件读取，已拒绝", { status: "error" })])
      return
    }
    const { title, detail } = scope
    const row = timelineItem("permission", title, { detail, status: "pending" })
    const question = { id, row }
    this.awaiting = question
    let decision: "allow" | "deny" | undefined
    try {
      this.push([row], title)
      if (this.active && this.awaiting === question)
        decision = await this.hooks.onPermission({ id, title, detail })
    } catch { /* unanswered or retired requests are cancelled */ }
    if (!this.active || this.awaiting !== question) return
    this.awaiting = undefined
    const optionId = scope.current() && decision ? (decision === "allow" ? scope.allow : scope.deny) : undefined
    if (optionId) this.client.respond(id, { outcome: { outcome: "selected", optionId } })
    else cancelPermission(this.client, id)
    const granted = optionId === scope.allow
    this.push([{ ...row, label: granted ? "已允许本次读取" : "未允许本次读取", status: granted ? "done" : "error" }])
  }

  private retireQuestion() {
    const question = this.awaiting
    if (!question) return
    this.awaiting = undefined
    cancelPermission(this.client, question.id)
    this.push([{ ...question.row, label: "读取请求已失效", status: "error" }])
  }

  close() {
    this.active = false
    this.retireQuestion()
  }
}
