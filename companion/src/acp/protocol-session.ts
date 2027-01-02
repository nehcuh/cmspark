// Run one ACP session over JSON-RPC stdio (true Client path).
// Falls back responsibility stays in manager when initialize fails.

import type { ChildProcessWithoutNullStreams } from "child_process"
import { spawnAcpChild, closeAcpChild } from "./win-spawn"
import { JsonRpcStdioClient, tryAcpInitialize, AcpRpcError } from "./jsonrpc-stdio"
import {
  capTimeline,
  timelineItem,
  type TimelineItem,
} from "./timeline"
import type { AcpSessionRecord } from "./types"
import { AcpTurn, cancelPermission, stopStatus } from "./protocol-turn"
import { acpIdentifier, isAcpObject } from "./permission"
import { AcpReplay, launchIdentity, loadPeer, turnIdentity, type ResumeTarget } from "./resume-binding"
import { logger } from "../logger"

export type ProtocolSessionHooks = {
  onTimeline: (items: TimelineItem[], progress?: string) => void
  onSpawn?: (child: ChildProcessWithoutNullStreams) => void
  onAgentText?: (text: string) => void
  onPermission?: (req: {
    id: string | number
    title: string
    detail?: string
  }) => Promise<"allow" | "deny">
}

export type ProtocolSessionHandle = {
  child: ChildProcessWithoutNullStreams
  client: JsonRpcStdioClient
  agentSessionId: string | null
  transport: "acp"
  resumeTarget?: ResumeTarget
  prompt: (text: string) => Promise<void>
  cancel: () => void
  kill: () => void
}

/**
 * Spawn agent and attempt ACP handshake + session/new.
 * Returns null if peer is not ACP (caller should use CLI bridge).
 */
export async function tryStartProtocolSession(opts: {
  command: string
  args: string[]
  cwd: string
  env: Record<string, string | undefined>
  session: AcpSessionRecord
  promptTimeoutMs?: number
  resume?: ResumeTarget
  current?: () => boolean
  hooks: ProtocolSessionHooks
}): Promise<ProtocolSessionHandle | null> {
  const requireCurrent = () => {
    if (opts.current && !opts.current()) throw new Error("项目或会话已变化，任务未发出。")
  }
  requireCurrent()
  const launch = launchIdentity(opts)
  if (opts.resume && opts.resume.launch !== launch)
    throw new Error("助手程序、运行环境或项目已变化。接续未发出，请核对后另开会话。")
  let child: ChildProcessWithoutNullStreams
  try {
    child = spawnAcpChild(opts.command, opts.args, {
      cwd: opts.cwd,
      env: opts.env as NodeJS.ProcessEnv,
      stdio: ["pipe", "pipe", "pipe"],
    }) as ChildProcessWithoutNullStreams
  } catch (e: any) {
    logger.warn("acp.protocol_spawn_failed", { err: e?.message || String(e) })
    return null
  }

  const client = new JsonRpcStdioClient(child)
  try {
    opts.hooks.onSpawn?.(child)
  } catch (error) {
    client.kill()
    await closeAcpChild(child)
    throw error
  }
  const timeline: TimelineItem[] = []
  const push = (items: TimelineItem[], progress?: string) => {
    for (const it of items) {
      const at = timeline.findIndex(row => row.id === it.id)
      if (at >= 0) timeline[at] = it
      else {
        const prior = timeline[timeline.length - 1]
        if (prior?.kind === "status" && it.kind === "status" && prior.label === it.label) continue
        if (prior?.kind === "agent_message" && it.kind === prior.kind &&
            (prior.detail?.length || 0) + (it.detail?.length || 0) <= 2000) {
          const detail = (prior.detail || "") + (it.detail || "")
          timeline[timeline.length - 1] = { ...prior, detail, label: detail.slice(0, 200) }
        } else timeline.push(it)
      }
    }
    // capTimeline returns its input below the cap. Copy before clearing the
    // accumulator so early updates cannot erase themselves through aliasing.
    const capped = capTimeline([...timeline])
    timeline.length = 0
    timeline.push(...capped)
    opts.hooks.onTimeline([...capped], progress)
  }

  let replay: AcpReplay | undefined
  let current: AcpTurn | undefined
  const retire = () => {
    const previous = current
    current = undefined
    previous?.close()
  }
  client.on("notification", (method: string, params: unknown) => {
    if (method !== "session/update") return
    if (replay) replay.observe(params)
    else current?.update(params)
  })
  client.on("request", (msg: { id: string | number; method: string; params?: unknown }) => {
    if (msg.method === "session/request_permission" || msg.method === "request_permission") {
      if (current) void current.permission(msg.id, msg.params).catch(() => client.kill())
      else cancelPermission(client, msg.id)
    } else client.respondError(msg.id, -32601, "unsupported client method")
  })
  client.on("close", retire)

  try {
    push([timelineItem("status", "ACP initialize…", { status: "running" })])
  } catch (error) {
    client.kill()
    await closeAcpChild(child)
    throw error
  }
  const init = await tryAcpInitialize(client, 5000)
  if (!init.ok) {
    try {
      push([timelineItem("error", "无法协商 ACP v1，请检查程序、参数和登录状态", { status: "error" })])
    } finally {
      // A failed timeline sink must not bypass the original probe teardown.
      client.kill()
      await closeAcpChild(child)
    }
    if (init.authRequired) throw new Error(init.error)
    return null
  }
  try {
    push([timelineItem("status", "ACP initialized", { status: "done" })])
  } catch (error) {
    client.kill()
    await closeAcpChild(child)
    throw error
  }

  const peer = loadPeer(init.result)
  let agentSessionId: string
  try {
    requireCurrent()
    const setup = { cwd: opts.cwd, mcpServers: [] }
    if (opts.resume) {
      if (peer === undefined || peer !== opts.resume.peer || launchIdentity(opts) !== launch)
        throw new Error("unverified ACP peer")
      agentSessionId = opts.resume.sessionId
      // load replays historical updates and can include stale permission requests.
      // No turn exists until a valid response and a subsequent fresh prompt.
      const history = new AcpReplay(opts.resume)
      replay = history
      const loaded = await client.request("session/load", { ...setup, sessionId: agentSessionId }, 15_000, () => { replay = undefined })
      if (!history.matches() || !isAcpObject(loaded) || (loaded.sessionId !== undefined && loaded.sessionId !== agentSessionId))
        throw new Error("invalid ACP session/load response")
    } else {
      const created = await client.request("session/new", setup, 15_000)
      const id = isAcpObject(created) ? (created.sessionId ?? created.session_id) : null
      if (!acpIdentifier(id)) throw new Error("missing session id")
      agentSessionId = id
    }
    requireCurrent()
    push([timelineItem("status", opts.resume ? "已接续原 ACP 会话" : "已建立 ACP 会话", { status: "done" })])
  } catch (error) {
    logger.warn(opts.resume ? "acp.session_load_failed" : "acp.session_new_failed", {})
    client.kill()
    await closeAcpChild(child)
    if (error instanceof AcpRpcError && error.code === -32000) throw error
    if (opts.resume) throw new Error("未能恢复原 ACP 会话，追问未发出。请核对助手是否支持接续，或另开会话。")
    return null
  }

  let resumeTarget: ResumeTarget | undefined
  const prompt = async (text: string) => {
    if (opts.resume && launchIdentity(opts) !== launch) throw new Error("接续条件已变化，追问未发出。")
    if (current) throw new Error("ACP 正在处理上一轮，请等待结束后再发送")
    push([timelineItem("user_message", text.slice(0, 200), { detail: text })])
    requireCurrent()
    current = new AcpTurn(client, agentSessionId, opts.cwd, opts.hooks, push)
    try {
      const result = await client.request("session/prompt", {
        sessionId: agentSessionId,
        prompt: [{ type: "text", text }],
      }, opts.promptTimeoutMs ?? 15 * 60_000, retire)
      const { reason, label } = stopStatus(result)
      opts.session.stop_reason = reason
      push([timelineItem("status", label, { status: reason === "end_turn" ? "done" : "error" })])
      if (reason !== "end_turn") throw new Error(label)
      if (launch && peer && opts.session.agent_output_text) {
        resumeTarget = { sessionId: agentSessionId, launch, peer, turn: turnIdentity(text, opts.session.agent_output_text) }
      }
    } finally { retire() }
  }

  return {
    child,
    client,
    agentSessionId,
    transport: "acp",
    get resumeTarget() { return resumeTarget },
    prompt,
    cancel: () => {
      retire()
      if (agentSessionId) {
        try {
          client.notify("session/cancel", { sessionId: agentSessionId })
        } catch {
          /* */
        }
      }
      client.kill()
    },
    kill: () => client.kill(),
  }
}
