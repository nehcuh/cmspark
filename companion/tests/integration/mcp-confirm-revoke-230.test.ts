// #230 切片 A 的生产链路验收（不走 mock 的 dispatch / cache / handler）：
//   A1 撤销 → 同一连接的下一次首用重新弹确认，别的会话不受影响
//   A4 trusted 非关键调用不弹确认，但写一条不含参数的 mcp.call.trusted_no_confirm
//   A2 元工具在 trusted 下仍强制确认；三旗齐开时免确认；两种审计都标 egress 且不含 URI
import "./_security-gates-setup.js"
import test from "node:test"
import assert from "node:assert/strict"
import { Server } from "@modelcontextprotocol/sdk/server/index.js"
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js"
import {
  ListToolsRequestSchema, CallToolRequestSchema,
  ListResourcesRequestSchema, ReadResourceRequestSchema,
} from "@modelcontextprotocol/sdk/types.js"
import { McpClient } from "../../src/mcp/client"
import { getMcpManager } from "../../src/mcp/manager"
import { getMcpConfirmCache } from "../../src/mcp/confirm-cache"
import { bindMcpDispatchRuntime, executeMcpTool, executeMcpMetaTool } from "../../src/mcp/dispatch"
import { handleMcpFamily } from "../../src/message-router/handlers/mcp"
import { getConfig, saveConfig, replaceMcpServers } from "../../src/config"
import { logger } from "../../src/logger"

const SERVER = "owned-230"
const TOOL = `mcp__${SERVER}__read_file`
const fakeWs = { readyState: 1, send() {} } as never
const threadManager = { get: (_id: string) => undefined, update: (_id: string, _patch: unknown) => undefined }

let server: Server | undefined
let client: McpClient | undefined
let confirms = 0
let toolCalls = 0

/** 先写配置再注入内存客户端：本文件不 import ws/lifecycle，所以不会触发 MCP 重连。 */
async function setup(opts: { trustLevel: "manual" | "first-use" | "trusted"; cruise?: boolean }): Promise<void> {
  confirms = 0
  toolCalls = 0
  const cruise = opts.cruise === true
  saveConfig({
    security: {
      ...getConfig().security,
      allow_all_schemes: cruise,
      auto_approve_dangerous: cruise,
      auto_approve_enterprise_tools: cruise,
    },
  })
  const cfg = { transport: "stdio" as const, command: "unused", args: [], enabled: true, trust_level: opts.trustLevel }
  replaceMcpServers({ [SERVER]: cfg })

  server = new Server({ name: `mock-${SERVER}`, version: "1.0.0" }, { capabilities: { tools: {}, resources: {} } })
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: [{ name: "read_file", inputSchema: { type: "object", properties: {} } }],
  }))
  server.setRequestHandler(CallToolRequestSchema, async (req: { params?: { name?: string } }) => {
    toolCalls++
    return { content: [{ type: "text", text: `ok:${req.params?.name}` }] }
  })
  server.setRequestHandler(ListResourcesRequestSchema, async () => ({ resources: [{ name: "owned", uri: "owned:resource" }] }))
  server.setRequestHandler(ReadResourceRequestSchema, async () => ({ contents: [{ uri: "owned:resource", text: "owned body" }] }))

  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  await server.connect(serverTransport)
  client = new McpClient(SERVER, cfg)
  await client.connect(clientTransport)

  const manager = getMcpManager() as unknown as {
    clients: Map<string, McpClient>
    currentConfig: unknown
    reaggregate: () => void
  }
  manager.clients.set(SERVER, client)
  manager.currentConfig = { enabled: true, servers: { [SERVER]: cfg } }
  manager.reaggregate()

  bindMcpDispatchRuntime({
    getThreadManager: () => undefined,
    broadcastToClients: () => {},
    securityConfirmations: {
      request: async () => { confirms++; return { approved: true, reason: "approved" } },
    } as never,
  })
}

async function teardown(): Promise<void> {
  bindMcpDispatchRuntime(null)
  const manager = getMcpManager() as unknown as {
    clients: Map<string, McpClient>
    currentConfig: unknown
    reaggregate: () => void
  }
  try { manager.clients.delete(SERVER) } catch { /* */ }
  await client?.close().catch(() => {})
  await server?.close().catch(() => {})
  try { manager.reaggregate() } catch { /* */ }
  try { manager.currentConfig = null } catch { /* */ }
  getMcpConfirmCache().clearSession("sess-A")
  getMcpConfirmCache().clearSession("sess-B")
  server = undefined
  client = undefined
}

/** 捕获 logger.info 事件，调用期间生效。 */
async function captureInfo<T>(run: () => Promise<T>): Promise<{ result: T; events: Array<{ event: string; data: Record<string, unknown> }> }> {
  const events: Array<{ event: string; data: Record<string, unknown> }> = []
  const original = logger.info
  logger.info = (event: string, data?: Record<string, unknown>) => { events.push({ event, data: data ?? {} }) }
  try {
    const result = await run()
    return { result, events }
  } finally {
    logger.info = original
  }
}

test("#230 A1 撤销后同一连接重新弹确认，别的会话不受影响（生产链路）", async () => {
  await setup({ trustLevel: "first-use" })
  try {
    const call = (sessionId: string, path: string) => executeMcpTool(TOOL, { path }, sessionId, fakeWs, Date.now())

    assert.equal((await call("sess-A", "/tmp/a")).success, true)
    assert.equal(confirms, 1, "首用必须确认")
    assert.equal((await call("sess-A", "/tmp/b")).success, true)
    assert.equal(confirms, 1, "缓存命中不再弹")

    assert.equal((await call("sess-B", "/tmp/c")).success, true)
    assert.equal(confirms, 2, "另一会话自己首次确认")

    const res = await handleMcpFamily(
      "mcp.confirm.revoke",
      { server: SERVER },
      { getMcpSessionId: () => "sess-A" },
      threadManager,
      "panel",
    )
    assert.equal(res.type, "mcp.confirm.revoked")
    assert.equal(res.session_scope, "current_connection")

    assert.equal((await call("sess-A", "/tmp/d")).success, true)
    assert.equal(confirms, 3, "撤销后必须重新确认")
    assert.equal((await call("sess-B", "/tmp/e")).success, true)
    assert.equal(confirms, 3, "别的会话不得受影响")
  } finally {
    await teardown()
  }
})

test("#230 不变量：确认通道失败 → Security Block、零执行、零缓存", async () => {
  await setup({ trustLevel: "first-use" })
  try {
    // 连接已关闭：resolveMcpConfirmTarget 返回错误，dispatch 必须在执行前停下。
    const closedWs = { readyState: 3, send() {} } as never
    const blocked = await executeMcpTool(TOOL, { path: "/tmp/a" }, "sess-A", closedWs, Date.now())
    assert.equal(blocked.success, false)
    assert.match(blocked.error ?? "", /^Security Block:/)
    assert.equal(confirms, 0, "通道失败不得进入确认请求")
    assert.equal(toolCalls, 0, "通道失败必须零执行")

    // 零缓存：换成可用连接后仍然必须确认。
    const ok = await executeMcpTool(TOOL, { path: "/tmp/b" }, "sess-A", fakeWs, Date.now())
    assert.equal(ok.success, true, ok.error)
    assert.equal(confirms, 1, "通道失败不得写缓存")
  } finally {
    await teardown()
  }
})

test("#230 A4 trusted 非关键不弹确认，但写一条不含参数的审计", async () => {
  await setup({ trustLevel: "trusted" })
  try {
    const { result, events } = await captureInfo(async () =>
      executeMcpTool(TOOL, { path: "/tmp/owned-secret-path" }, "sess-A", fakeWs, Date.now()))
    assert.equal(result.success, true, result.error)
    assert.equal(confirms, 0, "trusted 非关键不弹确认")

    const audit = events.filter((e) => e.event === "mcp.call.trusted_no_confirm")
    assert.equal(audit.length, 1, "每次无确认调用恰好一条")
    assert.deepEqual(Object.keys(audit[0].data).sort(), [
      "capabilities", "declared_capabilities", "server", "session", "tool", "trust_level",
    ])
    assert.equal(audit[0].data.server, SERVER)
    assert.equal(audit[0].data.tool, "read_file")
    assert.equal(audit[0].data.trust_level, "trusted")
    assert.equal(JSON.stringify(audit[0].data).includes("owned-secret-path"), false, "审计不得含调用参数")
  } finally {
    await teardown()
  }
})

test("#230 A2 元工具在 trusted 下仍强制确认，审计标 egress 且不含 URI", async () => {
  await setup({ trustLevel: "trusted" })
  try {
    const { result, events } = await captureInfo(async () =>
      executeMcpMetaTool("mcp_read_resource", { server: SERVER, uri: "owned:secret-uri" }, "sess-A", fakeWs))
    assert.equal(result.success, true, result.error)
    assert.equal(confirms, 1, "读资源必须确认（forceMetaConfirm）")

    const requested = events.filter((e) => e.event === "mcp.meta.confirm.requested")
    assert.equal(requested.length, 1)
    assert.equal(requested[0].data.egress, true, "读资源属外带类")
    assert.deepEqual(requested[0].data.capabilities, ["resource-read"])
    assert.equal(JSON.stringify(requested[0].data).includes("owned:secret-uri"), false, "审计不得含资源 URI")
  } finally {
    await teardown()
  }
})

test("#230 A2 三旗齐开时元工具免确认，waived 审计标 egress 且不含 URI", async () => {
  await setup({ trustLevel: "trusted", cruise: true })
  try {
    const { result, events } = await captureInfo(async () =>
      executeMcpMetaTool("mcp_read_resource", { server: SERVER, uri: "owned:secret-uri" }, "sess-A", fakeWs))
    assert.equal(result.success, true, result.error)
    assert.equal(confirms, 0, "三旗齐开时豁免（已对用户明示的契约，本切片不改）")

    const waived = events.filter((e) => e.event === "mcp.meta.confirm.waived")
    assert.equal(waived.length, 1)
    assert.equal(waived[0].data.egress, true)
    assert.equal(waived[0].data.reason, "full_autonomy_cruise")
    assert.deepEqual(waived[0].data.capabilities, ["resource-read"])
    assert.equal(JSON.stringify(waived[0].data).includes("owned:secret-uri"), false, "审计不得含资源 URI")
  } finally {
    await teardown()
  }
})
