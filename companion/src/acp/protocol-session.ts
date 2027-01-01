// Run one ACP session over JSON-RPC stdio (true Client path).
// Falls back responsibility stays in manager when initialize fails.

import type { ChildProcessWithoutNullStreams } from "child_process"
import { spawnAcpChild, closeAcpChild } from "./win-spawn"
import { JsonRpcStdioClient, tryAcpInitialize } from "./jsonrpc-stdio"
import {
  capTimeline,
  timelineItem,
  type TimelineItem,
} from "./timeline"
import type { AcpSessionRecord } from "./types"
import { AcpTurn, cancelPermission, stopStatus } from "./protocol-turn"
import { acpIdentifier } from "./permission"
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
  onAgentSessionId?: (agentSessionId: string) => void
}

export type ProtocolSessionHandle = {
  child: ChildProcessWithoutNullStreams
  client: JsonRpcStdioClient
  agentSessionId: string | null
  transport: "acp"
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
  hooks: ProtocolSessionHooks
}): Promise<ProtocolSessionHandle | null> {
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

  let current: AcpTurn | undefined
  const retire = () => {
    const previous = current
    current = undefined
    previous?.close()
  }
  client.on("notification", (method: string, params: unknown) => {
    if (method === "session/update") current?.update(params)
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
      push([timelineItem("error", init.error, { status: "error" })])
    } finally {
      // A failed timeline sink must not bypass the original probe teardown.
      client.kill()
      await closeAcpChild(child)
    }
    return null
  }
  try {
    push([timelineItem("status", "ACP initialized", { status: "done" })])
  } catch (error) {
    client.kill()
    await closeAcpChild(child)
    throw error
  }

  let agentSessionId: string | null = null
  try {
    const created = (await client.request(
      "session/new",
      {
        cwd: opts.cwd,
        mcpServers: [],
      },
      15_000,
    )) as Record<string, unknown>
    agentSessionId =
      (typeof created.sessionId === "string" && created.sessionId) ||
      (typeof created.session_id === "string" && created.session_id) ||
      null
    if (!acpIdentifier(agentSessionId)) throw new Error("ACP session/new returned no usable sessionId")
    opts.hooks.onAgentSessionId?.(agentSessionId)
    push([
      timelineItem("status", "已建立 ACP 会话", { status: "done" }),
    ])
  } catch (e: any) {
    logger.warn("acp.session_new_failed", { err: e?.message || String(e) })
    client.kill()
    await closeAcpChild(child)
    return null
  }

  const prompt = async (text: string) => {
    if (!agentSessionId) throw new Error("no agent session")
    if (current) throw new Error("ACP 正在处理上一轮，请等待结束后再发送")
    push([timelineItem("user_message", text.slice(0, 200), { detail: text })])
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
    } finally { retire() }
  }

  return {
    child,
    client,
    agentSessionId,
    transport: "acp",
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
