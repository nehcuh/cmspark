import { browserSiteTarget } from "./browser-site-target"

type Result = { success: boolean; error?: string; data?: any }
type Client = {
  desktopBrowserConnectionCurrent(): () => boolean
  isNativeDesktop(): boolean
  send(data: object): boolean
}
export type ToolConnection = { current(): boolean; native: boolean; navigationKey?: unknown }
type Bridge = { execute(name: string, params: Record<string, any>, scope: unknown, context: unknown, connection: ToolConnection): Promise<Result> }

const changed = {success:false, error:"SITE_TARGET_UNAVAILABLE"}
const reads = new Set(["get_page_text","get_visible_page_structure","get_element_info","get_interactive_snapshot","wait_for"])
const actions = new Set(["press_key","scroll","scroll_to","close_tab","click","dblclick","hover","select_option","type","navigate","fill_form","drag_and_drop"])

// This is the only WS tool execution entry. The connection is captured before
// asynchronous work starts, not when the page result is ready for delivery.
export async function runConnectedTool(client: Client, bridge: Bridge, msg: any,
  log: (level: "info" | "warn" | "error", event: string, details: Record<string, unknown>) => void) {
  const current = client.desktopBrowserConnectionCurrent()
  if (!current()) return
  const native = client.isNativeDesktop()
  const meta = { tool_call_id:msg.tool_call_id, tool_name:msg.tool_name }
  const frame = { type:"tool.result", tool_call_id:msg.tool_call_id }
  log("info","extension.tool.start",meta)
  try {
    const result = await bridge.execute(msg.tool_name,msg.params,msg.locator_scope,msg.task_context,
      {current, native, navigationKey:msg.navigation_key})
    if (!current()) return
    log(result?.success === true ? "info" : "warn","extension.tool.finish",{...meta, success:result?.success === true})
    if (current()) client.send({...frame,result})
  } catch (e: any) {
    if (!current()) return
    log("error","extension.tool.exception",meta)
    if (current()) client.send({...frame,error:{message:native ? "浏览器未确认执行结果" : e?.message || String(e)}})
  }
}

async function target(tab: chrome.tabs.Tab) {
  if (!tab.url || tab.url.length > 4096 || tab.pendingUrl || tab.incognito || !tab.id || tab.id < 1) return
  try {
    const parsed = new URL(tab.url)
    if (parsed.username || parsed.password || !["http:","https:"].includes(parsed.protocol)) return
    return await browserSiteTarget(tab.id, tab.url)
  } catch { return }
}

async function matches(tabId: number, key: unknown) {
  if (!Number.isSafeInteger(tabId) || tabId < 1 || typeof key !== "string" || !/^[0-9a-f]{64}$/.test(key)) return false
  try {
    const before = await chrome.tabs.get(tabId)
    if (before.id !== tabId || (await target(before))?.navigation_key !== key) return false
    const after = await chrome.tabs.get(tabId)
    return after.id === tabId && after.url === before.url && !after.pendingUrl && !after.incognito
  } catch { return false }
}

// Run after TabQueue, not before. This is an additional guard for native
// calls. Numbered actions still require the live isolated-world document,
// backend node, one-use lease, layout, accessibility and occlusion checks.
export async function withToolConnection(connection: ToolConnection | undefined, tool: string,
  params: Record<string, any>, run: () => Promise<Result>): Promise<Result> {
  if (!connection) return run()
  if (!connection.current()) return changed
  if (!connection.native) return run()
  if (tool === "list_tabs" && params.__site_context_tab_id === undefined) {
    if (Object.keys(params).length !== 0) return changed
    const data = []
    for (const tab of await chrome.tabs.query({})) {
      const site = await target(tab)
      if (!connection.current()) return changed
      if (!site) continue
      // The keyed fingerprint covers query and fragment. Neither leaves
      // the worker. Rust retains the fingerprint locally, outside the model.
      data.push({id:tab.id, url:site.url, title:tab.title, active:tab.active, navigation_key:site.navigation_key})
      if (data.length === 64) break
    }
    return {success:true,data}
  }
  if (tool === "list_tabs" || tool === "create_tab") return run()
  if ((!reads.has(tool) && !actions.has(tool)) || !await matches(params.tabId,connection.navigationKey) ||
      !connection.current()) return changed
  const result = await run()
  if (!connection.current() || (reads.has(tool) && !await matches(params.tabId,connection.navigationKey))) return changed
  return connection.current() ? result : changed
}
