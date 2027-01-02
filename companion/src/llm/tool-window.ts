import type { ToolDefinition } from "../bridge/tool-definitions"
import { estimateTokens } from "../threads/summary-export"
import { searchMcpCatalog, SEARCH_MCP } from "./deferred-mcp"

/** Local selection only. Never dispatch this name to a browser or MCP server. */
export const LOAD_TOOLS = "cmspark_load_tools"
const core = new Set([SEARCH_MCP, "list_tabs", "browser_sources", "get_interactive_snapshot", "get_page_text",
  "ask_user", "thread_recall", "run_progress_propose", "use_skill"])
const cost = (tools: ToolDefinition[]) => estimateTokens(JSON.stringify(tools))
const unavailable = { success: false, error_code: "TOOL_SELECTION_INVALID", error: "Select 1–4 available names for the next model request. No actions were run." }

function picker(catalog: ToolDefinition[], nativeMcpSearch: boolean): ToolDefinition {
  // Exclude untrusted descriptions from the instruction text. The normal
  // connected-server search remains available even for very large catalogs.
  const names = catalog.map(t => t.function.name)
    .filter(n => !core.has(n) && !n.startsWith("mcp__") && /^[\w-]{1,80}$/.test(n))
  const hasRemote = !nativeMcpSearch && catalog.some(t => t.function.name.startsWith("mcp__"))
  return { type: "function", function: {
    name: LOAD_TOOLS,
    description: "Small context: load up to four tool definitions by name. Replaces your last selection. Call selected tools only on a later step. This does not run them. " +
      (hasRemote ? "Use query alone to find MCP names first. " : "") + "Available: " + names.join(", "),
    parameters: { type: "object", properties: {
      names: { type: "array", items: { type: "string" } },
      ...(hasRemote ? { query: { type: "string", description: "Find connected MCP tools by server, name or keyword" } } : {}),
    }, required: hasRemote ? [] : ["names"] },
  } }
}

/** Run-local names, no serialized schemas or execution grants. Definitions
 * are resolved from the already permission-filtered catalog on every call. */
export class ToolWindow {
  private selected = new Set<string>()
  private constructor(private readonly cap: number, private readonly nativeMcpSearch: boolean) {}

  static forRequest(catalog: ToolDefinition[], window: number, systemTokens: number) {
    const nativeMcpSearch = catalog.some(t => t.function.name === SEARCH_MCP)
    const regular = nativeMcpSearch ? catalog.filter(t => !t.function.name.startsWith("mcp__")) : catalog
    const room = window - systemTokens
    // Preserve the full catalog whenever it can fit. Let the ordinary budget
    // policy handle history, archive continuations and reply sizing.
    if (room < 1 || !regular.length || cost(regular) + 128 < room) return
    return new ToolWindow(Math.max(0, room - Math.min(4096, Math.floor(room / 3))), nativeMcpSearch)
  }

  private local(catalog: ToolDefinition[], selected: Set<string>): ToolDefinition[] {
    const active = catalog.filter(t => (!this.nativeMcpSearch || !t.function.name.startsWith("mcp__")) &&
      (core.has(t.function.name) || selected.has(t.function.name)))
    return [...active, picker(catalog, this.nativeMcpSearch)]
  }

  visible(catalog: ToolDefinition[]): ToolDefinition[] {
    const chosen = this.local(catalog, this.selected)
    const local = cost(chosen) <= this.cap ? chosen : this.local(catalog, new Set())
    return this.nativeMcpSearch ? [...local, ...catalog.filter(t => t.function.name.startsWith("mcp__"))] : local
  }

  load(catalog: ToolDefinition[], request: { names?: unknown; query?: unknown }) {
    if (!this.nativeMcpSearch && request.query && !request.names) {
      const match = searchMcpCatalog(catalog, request.query)
      return match.success ? match : unavailable
    }
    const names = request.names
    if (!Array.isArray(names) || !names.length || names.length > 4 || request.query ||
        names.some(n => typeof n !== "string" || !n || n.length > 256 ||
          (this.nativeMcpSearch && n.startsWith("mcp__")) || !catalog.some(t => t.function.name === n))) return unavailable
    const wanted = new Set<string>(names)
    if (cost(this.local(catalog, wanted)) > this.cap) {
      return { ...unavailable, error: "Selected tools exceed this context window. Try fewer names or a larger model window." }
    }
    this.selected = wanted
    return { success: true, data: { available_next_step: [...wanted], actions_executed: false } }
  }
}
