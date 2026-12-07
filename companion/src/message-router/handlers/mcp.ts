/**
 * MCP family WS handlers — residual god-file extract from message-router.
 * Zero behavior change. Helpers (stdio L2 gate, redaction) live here so
 * lifecycle can import redactMcpServersForBroadcast without the router god-file.
 */
import { URL } from "url"
import { CONFIG_CHANGE_EVENT, configEvents, getConfig, getConfigDir, replaceMcpServers, setMcpEnabled } from "../../config"
import { getMcpManager } from "../../mcp"
import { getMcpConfirmCache } from "../../mcp/confirm-cache"
import { logger } from "../../logger"
import type { McpServerConfig, McpServerMeta } from "../../mcp/types"
import { hasPrototypePollutionKey, isPrototypePollutionKey } from "../../security/object-keys"
import { isUnsafeLoaderEnvKey } from "../../user-env"
import type {
  SecurityConfirmationDecision,
  SecurityConfirmationDetails,
} from "../../security-confirmation"

export type DesktopMcpSaveAction = { action: "add" | "update"; name: string; server: McpServerConfig; enable_global: boolean }

export type McpSession = {
  /**
   * #230 切片 A：当前**已认证连接**派生的 MCP 会话 id（由 ws/lifecycle 从连接取，
   * 惰性——首次 MCP 工具执行时才创建）。撤销只能用它，请求不得指定会话。
   */
  getMcpSessionId?: () => string | undefined
  /** Private authenticated-native closures; never read from a wire payload. */
  desktopSave?: { confirm: (action: DesktopMcpSaveAction) => Promise<boolean>; current: () => boolean; stale: () => void }
  requestConfirmation?: (
    details: SecurityConfirmationDetails,
  ) => Promise<SecurityConfirmationDecision>
  broadcast?: (data: any) => void
}

const MCP_VALID_TRUST_LEVELS = new Set(["manual", "first-use", "trusted"])
const MCP_VALID_TRANSPORTS = new Set(["stdio", "http"])
const MCP_NAME_PATTERN = /^[a-zA-Z0-9_-]+$/

/** Keep a confirmation scoped to its original target, while retaining sibling edits. */
async function withPendingMcpConfig(
  name: string,
  original: ReturnType<typeof getConfig>,
  run: (current: () => ReturnType<typeof getConfig> | null, stop: () => void) => Promise<any>,
  desktop?: { observeEmpty: boolean; stale: () => void },
): Promise<any> {
  const dataDir = getConfigDir()
  const subject = (config: ReturnType<typeof getConfig>) =>
    JSON.stringify([config.mcp?.enabled ?? false, config.mcp?.servers?.[name] ?? null, ...(desktop?.observeEmpty ? [Object.keys(config.mcp?.servers || {}).length === 0] : [])])
  const expected = subject(original)
  let stale = false
  const current = () => {
    const config = getConfig()
    if (getConfigDir() !== dataDir || subject(config) !== expected) { stale = true; desktop?.stale() }
    return stale ? null : config
  }
  // Remember observed changes even if a later write restores the original target.
  const changed = () => { try { current() } catch { stale = true; desktop?.stale() } }
  configEvents.on(CONFIG_CHANGE_EVENT, changed)
  try { return await run(current, () => configEvents.off(CONFIG_CHANGE_EVENT, changed)) }
  finally { configEvents.off(CONFIG_CHANGE_EVENT, changed) }
}

function staleMcpConfig() {
  return { type: "error", error: "MCP configuration changed while confirmation was pending; review and save again" }
}

/**
 * SEC-B: authenticated mcp.add/update stdio must not spawn without L2.
 * Fail closed when no origin-bound confirmation channel (tests without session
 * cannot silently register spawners).
 */
async function requireMcpStdioSpawnConfirm(
  session: McpSession | undefined,
  name: string,
  cfg: McpServerConfig,
  action: "add" | "update",
): Promise<{ type: "error"; error: string } | null> {
  if (cfg.transport !== "stdio") return null
  if (!session?.requestConfirmation) {
    return {
      type: "error",
      error:
        "MCP stdio server requires interactive L2 confirmation (requestConfirmation channel missing)",
    }
  }
  const cmd = typeof cfg.command === "string" ? cfg.command : ""
  const args = Array.isArray(cfg.args) ? cfg.args.map(String).join(" ") : ""
  const cwd = typeof cfg.cwd === "string" ? cfg.cwd : "(default)"
  const envObj = "env" in cfg && cfg.env && typeof cfg.env === "object" ? cfg.env : undefined
  const envKeys = envObj && Object.keys(envObj).length > 0
    ? `env: ${Object.keys(envObj).sort().join(",")}`
    : "env: (none)"
  const decision = await session.requestConfirmation({
    toolName: `mcp.${action}_stdio`,
    dangerousApis: ["child_process.spawn", "mcp.stdio"],
    code: [
      `MCP ${action} stdio server "${name}"`,
      `command: ${cmd}`,
      `args: ${args}`,
      `cwd: ${cwd}`,
      envKeys,
      `enabled: ${cfg.enabled !== false}`,
    ].join("\n"),
    riskLevel: "high",
    autoConfirmEligible: false,
    criticalApis: ["mcp.stdio.spawn"],
  })
  if (!decision.approved) {
    return {
      type: "error",
      error: `MCP stdio server ${action} denied (${decision.reason})`,
    }
  }
  return null
}

/** True when update changes the spawn surface (not mere trust_level / display). */
function mcpStdioSpawnSurfaceChanged(
  existing: McpServerConfig,
  merged: McpServerConfig,
): boolean {
  if (merged.transport === "stdio" && existing.transport !== "stdio") return true
  if (merged.transport !== "stdio") return false
  // Pi REJECT #1: enabling a disabled stdio server spawns the process
  const wasEnabled = existing.enabled !== false
  const willEnable = merged.enabled !== false
  if (!wasEnabled && willEnable) return true
  // Narrow after transport check — union members differ by transport.
  const ex = existing as Extract<McpServerConfig, { transport: "stdio" }> | McpServerConfig
  const mg = merged as Extract<McpServerConfig, { transport: "stdio" }>
  const exCmd = "command" in ex ? ex.command : undefined
  const mgCmd = mg.command
  if (exCmd !== mgCmd) return true
  const exArgs = "args" in ex ? ex.args : undefined
  const mgArgs = mg.args
  if (JSON.stringify(exArgs || []) !== JSON.stringify(mgArgs || [])) return true
  const exCwd = "cwd" in ex ? ex.cwd : undefined
  const mgCwd = mg.cwd
  if ((exCwd || "") !== (mgCwd || "")) return true
  const exEnv = "env" in ex ? ex.env : undefined
  const mgEnv = mg.env
  if (JSON.stringify(exEnv || {}) !== JSON.stringify(mgEnv || {})) return true
  return false
}

/** Restore env/headers when client echoes redacted `***` placeholders (list→edit→save). */
function restoreMaskedRecord(
  existing: Record<string, string> | undefined,
  incoming: Record<string, string> | undefined,
): Record<string, string> | undefined {
  if (incoming === undefined) return existing
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(incoming)) {
    if (v === "***" && existing && typeof existing[k] === "string") {
      out[k] = existing[k]
    } else if (v !== "***") {
      out[k] = v
    }
    // v === "***" with no existing key → drop (never persist mask literal)
  }
  return out
}

function mergeMcpServerPreservingSecrets(
  existing: McpServerConfig,
  patch: Partial<McpServerConfig>,
): McpServerConfig {
  const merged = { ...existing, ...patch } as any
  const exAny = existing as any
  if (patch && typeof (patch as any).env === "object") {
    merged.env = restoreMaskedRecord(exAny.env, (patch as any).env)
  }
  if (patch && typeof (patch as any).headers === "object") {
    merged.headers = restoreMaskedRecord(exAny.headers, (patch as any).headers)
  }
  return merged as McpServerConfig
}

/** Mask env/headers on MCP metas for WS list/update broadcasts. */
export function redactMcpServersForBroadcast(
  servers: McpServerMeta[] | Array<Record<string, any>>,
): any[] {
  return (servers || []).map((s) => {
    const copy: any = { ...s }
    if (copy.config && typeof copy.config === "object") {
      const cfg = { ...copy.config }
      if (cfg.env && typeof cfg.env === "object") {
        const env: Record<string, string> = {}
        for (const k of Object.keys(cfg.env)) env[k] = "***"
        cfg.env = env
      }
      if (cfg.headers && typeof cfg.headers === "object") {
        const headers: Record<string, string> = {}
        for (const k of Object.keys(cfg.headers)) headers[k] = "***"
        cfg.headers = headers
      }
      copy.config = cfg
    }
    return copy
  })
}

/** Returns an error string if invalid, or null if OK. */
function validateMcpServerConfig(name: string, cfg: McpServerConfig | undefined): string | null {
  if (!name) return "MCP server name is required"
  if (!MCP_NAME_PATTERN.test(name)) {
    return `Invalid MCP server name "${name}": only letters, digits, underscore, and hyphen allowed`
  }
  if (!cfg) return "MCP server config is required"
  if (hasPrototypePollutionKey(cfg)) return "Invalid MCP server config keys"
  if (!MCP_VALID_TRANSPORTS.has(cfg.transport)) {
    return `Invalid MCP transport "${cfg.transport}" (must be stdio or http)`
  }
  if (cfg.transport === "stdio") {
    if (!cfg.command || typeof cfg.command !== "string") {
      return `MCP stdio server "${name}" requires a command`
    }
    if (cfg.args !== undefined && !Array.isArray(cfg.args)) return `args must be an array`
    if (cfg.env !== undefined && (typeof cfg.env !== "object" || Array.isArray(cfg.env))) {
      return `env must be an object`
    }
    if (cfg.env) {
      for (const k of Object.keys(cfg.env)) {
        if (isUnsafeLoaderEnvKey(k)) {
          return `MCP stdio env rejects loader key ${k}`
        }
      }
    }
    if (cfg.cwd !== undefined && typeof cfg.cwd !== "string") return `cwd must be a string`
  } else {
    if (!cfg.url || typeof cfg.url !== "string") {
      return `MCP http server "${name}" requires a url`
    }
    try {
      new URL(cfg.url)
    } catch {
      return `MCP http server "${name}" has invalid url: ${cfg.url}`
    }
    if (cfg.headers !== undefined && (typeof cfg.headers !== "object" || Array.isArray(cfg.headers))) {
      return `headers must be an object`
    }
  }
  if (!MCP_VALID_TRUST_LEVELS.has(cfg.trust_level)) {
    return `Invalid trust_level "${cfg.trust_level}" (must be manual, first-use, or trusted)`
  }
  if (cfg.roots !== undefined) {
    if (!Array.isArray(cfg.roots)) return `roots must be an array`
    for (const root of cfg.roots) {
      if (!root || typeof root !== "object" || Array.isArray(root)) {
        return `each root must be an object with a uri string`
      }
      if (typeof root.uri !== "string" || !root.uri) {
        return `each root must have a non-empty uri string`
      }
      if (root.name !== undefined && typeof root.name !== "string") {
        return `root name must be a string`
      }
    }
  }
  return null
}



/**
 * Handle mcp.* messages. Returns null if type is not in this family.
 * threadManager is required for mcp.set_selection only.
 */
export async function handleMcpFamily(
  type: string,
  rest: any,
  session: McpSession | undefined,
  threadManager: { get: (id: string) => any; update: (id: string, patch: any) => any },
  /** lifecycle 从认证信息盖章的表面；撤销类方法不得来自浮窗。 */
  surface?: string,
): Promise<any | null> {
  switch (type) {
    case "mcp.confirm.revoke": {
      // #230 切片 A（F-S-10 A1）：用户从可信表面撤销**本连接**已授予的 MCP 确认。
      // 零信任约束：
      //  - 会话只能由当前已认证连接派生；请求里出现 session / session_id 一律报错，
      //    不做静默忽略，更不能清理别的会话。
      //  - 不得调用跨会话清理（clearServer / clearSession / pruneStaleSessions）。
      //  - 浮窗（summoner）不得撤销：lifecycle 的 SUMMONER_ALLOW 已挡住，这里再挡一层。
      if (surface === "summoner") {
        return { type: "error", error: "overlay cannot revoke MCP confirmations", error_code: "SUMMONER_ACL" }
      }
      if ("session" in rest || "session_id" in rest) {
        return {
          type: "error",
          error: "session is derived from the authenticated connection and cannot be selected",
          error_code: "SESSION_NOT_SELECTABLE",
        }
      }
      const serverName = String(rest.server || "").trim()
      if (!serverName) {
        return { type: "error", error: "server is required", error_code: "MCP_SERVER_REQUIRED" }
      }
      // 服务器名会当键去查配置：原型键既不能被当成「已配置」，也不该进缓存键。
      const configuredServers = getConfig().mcp?.servers ?? {}
      const configured = !isPrototypePollutionKey(serverName)
        && Object.prototype.hasOwnProperty.call(configuredServers, serverName)
        ? configuredServers[serverName]
        : undefined
      if (!configured) {
        return { type: "error", error: `MCP server ${serverName} is not configured`, error_code: "MCP_SERVER_NOT_FOUND" }
      }
      const sessionId = session?.getMcpSessionId?.()
      if (!sessionId) {
        return { type: "error", error: "no MCP session on this connection", error_code: "NO_MCP_SESSION" }
      }
      const rawTool = typeof rest.tool === "string" ? rest.tool.trim() : ""
      if (rawTool && isPrototypePollutionKey(rawTool)) {
        return { type: "error", error: "invalid tool name", error_code: "MCP_TOOL_INVALID" }
      }
      const toolName = rawTool || null
      const cache = getMcpConfirmCache()
      if (toolName) {
        // 现有更严语义：撤销单工具同时清掉该会话对该服务器的整服信任。
        cache.revoke({
          sessionId,
          serverName,
          toolName,
          identity: getMcpManager().getAuthorizationIdentity(serverName),
        })
      } else {
        cache.clearServerForSession(sessionId, serverName)
      }
      logger.info("mcp.confirm.revoked", {
        server: serverName,
        tool: toolName,
        scope: toolName ? "tool" : "server",
        session: sessionId,
        session_scope: "current_connection",
      })
      // 回执不含会话 id：客户端不需要，也不该把它当成可复用的句柄。
      return {
        type: "mcp.confirm.revoked",
        server: serverName,
        tool: toolName,
        session_scope: "current_connection",
      }
    }

    case "mcp.list": {

      // SEC: never ship env/headers secrets on the wire (config.updated already redacts)

      return { type: "mcp.list", servers: redactMcpServersForBroadcast(getMcpManager().listServers()) }

    }

    case "mcp.toggle_enabled": {

      const enabled = !!rest.enabled

      setMcpEnabled(enabled)

      // applyConfig is fired via configEvents listener in server.ts

      return { type: "mcp.list", servers: redactMcpServersForBroadcast(getMcpManager().listServers()) }

    }

    case "mcp.add": {

      const name = String(rest.name || "").trim()

      const serverCfg = structuredClone(rest.server) as McpServerConfig

      const validation = validateMcpServerConfig(name, serverCfg)

      if (validation) return { type: "error", error: validation }

      const config = getConfig()

      if (config.mcp?.servers?.[name]) {

        return { type: "error", error: `MCP server "${name}" already exists. Use mcp.update to modify.` }

      }

      return withPendingMcpConfig(name, config, async (current, stop) => {

        // SEC-B: stdio = arbitrary local spawn; require origin-bound L2 (force high)

        // before replaceMcpServers → applyConfig → StdioClientTransport.

        const enableGlobal = Object.keys(config.mcp?.servers || {}).length === 0 && !config.mcp?.enabled
        const stdioGate = session?.desktopSave
          ? (await session.desktopSave.confirm({ action: "add", name, server: serverCfg, enable_global: enableGlobal }) ? null : { type: "error", error: "MCP save denied" })
          : await requireMcpStdioSpawnConfirm(session, name, serverCfg, "add")

        if (stdioGate) return stdioGate

        const latest = current()
        if (!latest || (session?.desktopSave && !session.desktopSave.current())) return staleMcpConfig()

        const wasEmpty = Object.keys(latest.mcp?.servers || {}).length === 0

        const newServers = { ...(latest.mcp?.servers || {}), [name]: serverCfg }

        if (session?.desktopSave) stop()
        replaceMcpServers(newServers, session?.desktopSave && enableGlobal ? { enabled: true } : undefined)

        // Auto-enable the global kill-switch when the user adds their first server

        // after clearing all servers (or on older configs that still had mcp.enabled=false).

        // Without this, a user-disabled kill-switch leaves the new server disconnected

        // with no UI surface to recover (see mcp.toggle_enabled UI gap).

        if (!session?.desktopSave && wasEmpty && !latest.mcp?.enabled) {

          setMcpEnabled(true)

        }

        // Native ACK records persistence only; connection status is a separate read.
        if (session?.desktopSave) return { type: "mcp.servers.updated", servers: [] }

        return {

          type: "mcp.servers.updated",

          servers: redactMcpServersForBroadcast(getMcpManager().listServers()),

        }

      }, session?.desktopSave ? { observeEmpty: Object.keys(config.mcp?.servers || {}).length === 0 && !config.mcp?.enabled, stale: session.desktopSave.stale } : undefined)

    }

    case "mcp.update": {

      const name = String(rest.name || "").trim()

      const patch = structuredClone(rest.patch) as Partial<McpServerConfig>

      const config = getConfig()

      const existing = config.mcp?.servers?.[name]

      if (!existing) return { type: "error", error: `MCP server "${name}" not found` }

      if (hasPrototypePollutionKey(patch)) {

        return { type: "error", error: "Invalid config keys detected" }

      }

      // Pi REJECT #2: UI re-sends "***" for redacted env/headers — restore disk secrets

      const merged = structuredClone(mergeMcpServerPreservingSecrets(existing, patch))

      // Re-validate after merge

      const validation = validateMcpServerConfig(name, merged)

      if (validation) return { type: "error", error: validation }

      return withPendingMcpConfig(name, config, async (current, stop) => {

        // SEC-B: re-confirm when stdio spawn surface changes (incl. enable false→true)

        if (session?.desktopSave) {
          if (!await session.desktopSave.confirm({ action: "update", name, server: merged, enable_global: false })) return { type: "error", error: "MCP save denied" }
        } else if (mcpStdioSpawnSurfaceChanged(existing, merged)) {

          const stdioGate = await requireMcpStdioSpawnConfirm(session, name, merged, "update")

          if (stdioGate) return stdioGate

        }

        const latest = current()
        if (!latest || (session?.desktopSave && !session.desktopSave.current())) return staleMcpConfig()

        const newServers = { ...(latest.mcp?.servers || {}), [name]: merged }

        if (session?.desktopSave) stop()
        replaceMcpServers(newServers)

        // Native ACK records persistence only; connection status is a separate read.
        if (session?.desktopSave) return { type: "mcp.servers.updated", servers: [] }

        return {

          type: "mcp.servers.updated",

          servers: redactMcpServersForBroadcast(getMcpManager().listServers()),

        }

      }, session?.desktopSave ? { observeEmpty: false, stale: session.desktopSave.stale } : undefined)

    }

    case "mcp.delete": {

      const name = String(rest.name || "").trim()

      const config = getConfig()

      if (!config.mcp?.servers?.[name]) {

        return { type: "error", error: `MCP server "${name}" not found` }

      }

      const newServers = { ...config.mcp.servers }

      delete newServers[name]

      replaceMcpServers(newServers)

      return {

        type: "mcp.servers.updated",

        servers: redactMcpServersForBroadcast(getMcpManager().listServers()),

      }

    }

    case "mcp.toggle_server": {

      const name = String(rest.name || "").trim()

      const enabled = !!rest.enabled

      const config = getConfig()

      const existing = config.mcp?.servers?.[name]

      if (!existing) return { type: "error", error: `MCP server "${name}" not found` }

      const updated = { ...structuredClone(existing), enabled }

      return withPendingMcpConfig(name, config, async current => {

        // Enabling a previously disabled stdio server spawns the process — same trust as add.

        if (enabled && existing.enabled === false && existing.transport === "stdio") {

          const stdioGate = await requireMcpStdioSpawnConfirm(

            session,

            name,

            updated,

            "update",

          )

          if (stdioGate) return stdioGate

        }

        const latest = current()
        if (!latest) return staleMcpConfig()

        replaceMcpServers({ ...(latest.mcp?.servers || {}), [name]: updated })

        return {

          type: "mcp.servers.updated",

          servers: redactMcpServersForBroadcast(getMcpManager().listServers()),

        }

      })

    }

    case "mcp.set_selection": {

      // Per-thread MCP tool selection mode + active server ids (mirrors skill activation).

      // Persisted via thread.update — handled here as a convenience pass-through.

      const thread = threadManager.get(rest.thread_id)

      if (thread) {

        const patch: any = {}

        if (rest.mcp_selection_mode) patch.mcp_selection_mode = rest.mcp_selection_mode

        if (Array.isArray(rest.active_mcp_server_ids)) patch.active_mcp_server_ids = rest.active_mcp_server_ids

        threadManager.update(rest.thread_id, patch)

      }

      return { type: "mcp.selection_updated", thread_id: rest.thread_id }

    }



        default:
      return null
  }
}
