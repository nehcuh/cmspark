/** #230 切片 A：入站 mcp__* 确认授权的用户撤销——只作用于当前已认证连接派生的会话。 */
import test, { before, after, beforeEach } from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import * as path from "node:path"
import type { McpServerConfig } from "../src/mcp/types"
import type { McpConfirmCache } from "../src/mcp/confirm-cache"

// 模块类型用 `typeof import(...)`：config / handler 必须在 CMSPARK_DATA_DIR 设好之后
// 才能加载（否则会读用户的真实配置），所以只能惰性 import，类型随之惰性。
const dataDir = mkdtempSync(path.join(tmpdir(), "cmspark-230a-revoke-"))
const originalDataDir = process.env.CMSPARK_DATA_DIR

let config: typeof import("../src/config")
let handle: typeof import("../src/message-router/handlers/mcp").handleMcpFamily
let handleConfigFamily: typeof import("../src/message-router/handlers/config").handleConfigFamily
let cache: McpConfirmCache
let logger: typeof import("../src/logger").logger

before(async () => {
  process.env.CMSPARK_DATA_DIR = dataDir
  config = await import("../src/config")
  handle = (await import("../src/message-router/handlers/mcp")).handleMcpFamily
  handleConfigFamily = (await import("../src/message-router/handlers/config")).handleConfigFamily
  cache = (await import("../src/mcp/confirm-cache")).getMcpConfirmCache()
  logger = (await import("../src/logger")).logger
})

after(() => {
  if (originalDataDir === undefined) delete process.env.CMSPARK_DATA_DIR
  else process.env.CMSPARK_DATA_DIR = originalDataDir
  rmSync(dataDir, { recursive: true, force: true })
})

const threadManager = { get: (_id: string) => undefined, update: (_id: string, _patch: any) => undefined }
const mkServer = (): Extract<McpServerConfig, { transport: "stdio" }> => ({
  transport: "stdio", command: process.execPath, args: [], trust_level: "first-use", enabled: true,
})

/** 两个会话 × 同一服务器的两个工具 + 整服信任，外加各会话另一个服务器的授权。 */
function seed(): void {
  cache.clearSession("sess-A")
  cache.clearSession("sess-B")
  for (const s of ["sess-A", "sess-B"]) {
    cache.approve({ sessionId: s, serverName: "fictional", toolName: "read_thing", identity: "id-1" })
    cache.approve({ sessionId: s, serverName: "fictional", toolName: "write_thing", identity: "id-1" })
    cache.approveServer(s, "fictional", "id-1")
    cache.approve({ sessionId: s, serverName: "other", toolName: "read_thing", identity: "id-2" })
  }
}

const approved = (sessionId: string, serverName: string, toolName: string, identity = "id-1") =>
  cache.isApproved({ sessionId, serverName, toolName, identity })

/** 断言除被撤销的那一项外，其余状态原样。 */
function assertUntouchedExcept(sessionId: string, serverName: string): void {
  for (const s of ["sess-A", "sess-B"]) {
    const isRevoked = s === sessionId
    assert.equal(approved(s, "other", "read_thing", "id-2"), true, `${s} 的另一个服务器必须不受影响`)
    if (isRevoked) continue
    assert.equal(approved(s, serverName, "read_thing"), true, `${s} 不得被跨会话清理`)
    assert.equal(approved(s, serverName, "write_thing"), true, `${s} 不得被跨会话清理`)
    // 整服信任仍在：未单独授权的工具也命中。
    assert.equal(approved(s, serverName, "never_approved_tool"), true, `${s} 的整服信任必须仍在`)
  }
}

beforeEach(() => {
  config.replaceMcpServers({ fictional: mkServer(), other: mkServer() })
  seed()
})

test("#230 A1 撤销整服：只影响当前连接派生的会话", async () => {
  const res = await handle(
    "mcp.confirm.revoke",
    { server: "fictional" },
    { getMcpSessionId: () => "sess-A" },
    threadManager,
    "panel",
  )
  assert.deepEqual(res, {
    type: "mcp.confirm.revoked",
    server: "fictional",
    tool: null,
    session_scope: "current_connection",
  })
  // 当前会话：该服务器的两个工具授权与整服信任都消失。
  assert.equal(approved("sess-A", "fictional", "read_thing"), false)
  assert.equal(approved("sess-A", "fictional", "write_thing"), false)
  assert.equal(approved("sess-A", "fictional", "never_approved_tool"), false)
  // 另一会话与另一个服务器原样。
  assertUntouchedExcept("sess-A", "fictional")
})

test("#230 A1 撤销单工具：按更严语义同时清掉该会话的整服信任", async () => {
  assert.equal(approved("sess-A", "fictional", "never_approved_tool"), true, "前置：整服信任生效")
  const res = await handle(
    "mcp.confirm.revoke",
    { server: "fictional", tool: "read_thing" },
    { getMcpSessionId: () => "sess-A" },
    threadManager,
    "panel",
  )
  assert.deepEqual(res, {
    type: "mcp.confirm.revoked",
    server: "fictional",
    tool: "read_thing",
    session_scope: "current_connection",
  })
  assert.equal(approved("sess-A", "fictional", "read_thing"), false, "被撤销的工具不再命中")
  assert.equal(approved("sess-A", "fictional", "never_approved_tool"), false, "整服信任同时被清掉")
  // 兄弟工具自己的首次确认授权仍在（撤销不做全服务器清扫）。
  assert.equal(approved("sess-A", "fictional", "write_thing"), true)
  assertUntouchedExcept("sess-A", "fictional")
})

test("#230 A1 请求不得指定会话：报错且零清理", async () => {
  for (const payload of [
    { server: "fictional", session: "sess-B" },
    { server: "fictional", session_id: "sess-B" },
    { server: "fictional", session: "sess-A", tool: "read_thing" },
  ]) {
    const res = await handle("mcp.confirm.revoke", payload, { getMcpSessionId: () => "sess-A" }, threadManager, "panel")
    assert.equal(res.type, "error")
    assert.equal(res.error_code, "SESSION_NOT_SELECTABLE")
  }
  // 两个会话都原样：没有任何清理发生。
  assertUntouchedExcept("none", "fictional")
})

test("#230 A1 线缆校验拒绝会话字段与缺 server（validateWsMessage 第一道门）", async () => {
  const { validateWsMessage } = await import("../src/ws/validate")
  assert.equal(validateWsMessage({ type: "mcp.confirm.revoke", server: "fictional" }).valid, true)
  assert.equal(validateWsMessage({ type: "mcp.confirm.revoke", server: "fictional", tool: "read_thing" }).valid, true)
  assert.equal(validateWsMessage({ type: "mcp.confirm.revoke" }).valid, false, "缺 server")
  assert.equal(validateWsMessage({ type: "mcp.confirm.revoke", server: "fictional", tool: 3 }).valid, false, "tool 必须字符串")
  assert.equal(validateWsMessage({ type: "mcp.confirm.revoke", server: "fictional", session: "sess-B" }).valid, false, "不得指定会话")
  assert.equal(validateWsMessage({ type: "mcp.confirm.revoke", server: "fictional", session_id: "sess-B" }).valid, false, "不得指定会话")
})

test("#230 A1 撤销方法不在浮窗 ACL 白名单（lifecycle 第一道门）", async () => {
  const { assertSummonerAllowed } = await import("../src/ws/summoner-acl")
  const gate = assertSummonerAllowed("summoner", "mcp.confirm.revoke")
  assert.equal(gate.ok, false)
  assert.equal(gate.ok === false ? gate.error_code : null, "SUMMONER_ACL")
  // 可信表面照常可用。
  assert.equal(assertSummonerAllowed("panel", "mcp.confirm.revoke").ok, true)
  assert.equal(assertSummonerAllowed(undefined, "mcp.confirm.revoke").ok, true)
})

test("#230 A1 浮窗不得撤销", async () => {
  const res = await handle(
    "mcp.confirm.revoke",
    { server: "fictional" },
    { getMcpSessionId: () => "sess-A" },
    threadManager,
    "summoner",
  )
  assert.equal(res.type, "error")
  assert.equal(res.error_code, "SUMMONER_ACL")
  assertUntouchedExcept("none", "fictional")
})

test("#230 A1 未知服务器 / 缺 server / 本连接没有 MCP 会话：报错且零清理", async () => {
  const noServer = await handle("mcp.confirm.revoke", {}, { getMcpSessionId: () => "sess-A" }, threadManager, "panel")
  assert.equal(noServer.error_code, "MCP_SERVER_REQUIRED")

  const unknown = await handle(
    "mcp.confirm.revoke",
    { server: "not-configured" },
    { getMcpSessionId: () => "sess-A" },
    threadManager,
    "panel",
  )
  assert.equal(unknown.error_code, "MCP_SERVER_NOT_FOUND")

  const noSession = await handle("mcp.confirm.revoke", { server: "fictional" }, {}, threadManager, "panel")
  assert.equal(noSession.error_code, "NO_MCP_SESSION")

  const undefinedSession = await handle(
    "mcp.confirm.revoke",
    { server: "fictional" },
    { getMcpSessionId: () => undefined },
    threadManager,
    "panel",
  )
  assert.equal(undefinedSession.error_code, "NO_MCP_SESSION")

  // 原型键不能被当成「已配置」，也不能进缓存键。
  for (const key of ["__proto__", "constructor", "prototype"]) {
    const res = await handle("mcp.confirm.revoke", { server: key }, { getMcpSessionId: () => "sess-A" }, threadManager, "panel")
    assert.equal(res.error_code, "MCP_SERVER_NOT_FOUND", `server=${key}`)
    const toolRes = await handle(
      "mcp.confirm.revoke",
      { server: "fictional", tool: key },
      { getMcpSessionId: () => "sess-A" },
      threadManager,
      "panel",
    )
    assert.equal(toolRes.error_code, "MCP_TOOL_INVALID", `tool=${key}`)
  }

  assertUntouchedExcept("none", "fictional")
})

test("#230 A1 回执与审计只含归属信息，不含会话句柄与调用参数", async () => {
  const events: Array<{ event: string; data: Record<string, unknown> }> = []
  const original = logger.info
  logger.info = (event: string, data?: Record<string, unknown>) => {
    events.push({ event, data: data ?? {} })
  }
  try {
    const res = await handle(
      "mcp.confirm.revoke",
      { server: "fictional", tool: "read_thing", params: { secret: "do-not-log" }, uri: "file:///etc/passwd" },
      { getMcpSessionId: () => "sess-A" },
      threadManager,
      "panel",
    )
    assert.deepEqual(Object.keys(res).sort(), ["server", "session_scope", "tool", "type"])
    assert.equal(JSON.stringify(res).includes("sess-A"), false, "回执不得回传会话 id")
  } finally {
    logger.info = original
  }
  const revoked = events.filter((e) => e.event === "mcp.confirm.revoked")
  assert.equal(revoked.length, 1, "每次撤销恰好一条审计")
  assert.deepEqual(Object.keys(revoked[0].data).sort(), ["scope", "server", "session", "session_scope", "tool"])
  const serialized = JSON.stringify(revoked[0].data)
  assert.equal(serialized.includes("do-not-log"), false, "审计不得含调用参数")
  assert.equal(serialized.includes("file:///etc/passwd"), false, "审计不得含资源 URI")
})

test("#230 切片 A：config.get 读回带 companion 来源，首次加载即可注水 mcp_enabled", async () => {
  const current = config.getConfig()
  const mcp = { servers: {}, ...current.mcp, enabled: true }
  config.saveConfig({ ...current, mcp })
  const reply = await handleConfigFamily("config.get", {}) as {
    type: string
    source?: string
    config?: { mcp?: { enabled?: boolean } }
  }
  assert.equal(reply.type, "config.updated")
  // 扩展只在 source === "companion" 时注水 companionConfig；读回缺这个来源时，面板把全局 MCP
  // 显示成关闭并给正文加 pointer-events: none，「撤销本会话授权」点不中。
  assert.equal(reply.source, "companion")
  assert.equal(reply.config?.mcp?.enabled, true, "脱敏后的读回仍必须带 mcp.enabled")
})
