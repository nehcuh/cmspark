import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import vm from "node:vm"
import ts from "typescript"
import type { AgentAction } from "../src/sidepanel/store/agentStore"
import { historySelectThreadId } from "../src/utils/thread-history"

const THREAD = { id: "A", alias: "owned-history-732", created_at: "t", updated_at: "t", pinned_tabs: [], active_skill_ids: [] }

/**
 * The shipping WorkspaceFrame → ProjectNavigationRoot → WorkspaceNavigation run
 * with deterministic hooks, the way a resident side panel mounts them. Unrelated
 * leaves and browser ports are inert. The store, the request id helper and the
 * click callbacks are the shipping code, loaded from source.
 */
function recentConversations(cryptoValue: unknown) {
  const side = path.resolve(process.cwd(), "src/sidepanel"), at = (relative: string) => path.resolve(side, relative)
  const modules = new Map<string, any>(), slots = new Map<string, { cells: any[] }>()
  const actions: AgentAction[] = [], messages: any[] = []
  const inertLeaves = new Set([
    "components/ProjectPanel", "components/SessionContextBar", "components/RecentWorkbenchMeetings",
    "components/MeetingPanel", "components/WorkbenchRecording", "components/WorkbenchTranslation",
    "components/personal-workspace/PersonalWorkspace",
  ].map(at))
  let frame: { cells: any[] } | undefined, cursor = 0, store: any, state: any
  const react: any = {
    createContext: (value: any) => { const context: any = { current: value }; context.Provider = { context }; return context },
    useContext: (context: any) => context.current,
    useState(initial: any) {
      const owned = frame!, slot = cursor++
      if (!(slot in owned.cells)) owned.cells[slot] = typeof initial === "function" ? initial() : initial
      return [owned.cells[slot], (value: any) => { owned.cells[slot] = typeof value === "function" ? value(owned.cells[slot]) : value }]
    },
    useRef(initial: any) { const owned = frame!, slot = cursor++; if (!(slot in owned.cells)) owned.cells[slot] = { current: initial }; return owned.cells[slot] },
    useMemo(compute: any, deps: any[]) {
      const owned = frame!, slot = cursor++, old = owned.cells[slot]
      if (!old || deps.length !== old.deps.length || deps.some((value, index) => value !== old.deps[index])) owned.cells[slot] = { deps, value: compute() }
      return owned.cells[slot].value
    },
    useCallback: (fn: any, deps: any[]) => react.useMemo(() => fn, deps),
    useId: () => "recent",
    useEffect() {},
  }
  const runtime = { jsx: (type: any, props: any) => ({ type, props }), jsxs: (type: any, props: any) => ({ type, props }), Fragment: "fragment" }
  const chrome = {
    runtime: { sendMessage: (message: any) => { messages.push(message) } },
    storage: { local: { get(_key: string, done: (value: object) => void) { done({}) }, set() {} } },
  }
  const dispatch = (action: AgentAction) => { actions.push(action); state = store.agentReducer(state, action) }
  function load(file: string): any {
    if (modules.has(file)) return modules.get(file)
    const output: any = {}
    modules.set(file, output)
    const code = ts.transpileModule(fs.readFileSync(file, "utf8"), { compilerOptions: {
      target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX,
    } }).outputText
    const loadDependency = (id: string) => {
      if (id === "react") return react
      if (id === "react/jsx-runtime") return runtime
      assert.ok(id.startsWith("."), `unexpected nonlocal dependency ${id}`)
      const target = path.resolve(path.dirname(file), id)
      if (target === at("store/agentStore") && store) return { ...store, useAgentStore: () => ({ state, dispatch }) }
      if (target === at("components/ContextPanelHost")) return { CONTEXT_PANEL_TABS: [], useContextPanelHost: () => ({ openPanelForce() {}, closePanel() {} }) }
      if (target === at("components/ThreadList")) return { createBlankThread: () => assert.fail("unrelated thread creation") }
      if (target === at("components/personal-workspace/useActivity")) return { useActivity: () => ({}) }
      if (inertLeaves.has(target)) return new Proxy({}, { get: () => function InertLeaf() { assert.fail("unrelated leaf was mounted") } })
      const actual = [target + ".ts", target + ".tsx"].find(candidate => fs.existsSync(candidate))
      assert.ok(actual, `missing dependency ${id}`)
      return load(actual!)
    }
    vm.runInNewContext(code, {
      exports: output, require: loadDependency, chrome, console,
      window: {
        location: { pathname: "/sidepanel.html", search: "" },
        matchMedia: () => ({ matches: true, addEventListener() {}, removeEventListener() {} }),
        addEventListener() {}, removeEventListener() {}, dispatchEvent() { return true },
      },
      document: { querySelector: () => null }, localStorage: { getItem: () => null, setItem() {} },
      URL, URLSearchParams, AbortController, TextEncoder, TextDecoder, CustomEvent,
      crypto: cryptoValue, requestAnimationFrame: () => 1, setTimeout: () => 1, clearTimeout() {},
    }, { timeout: 1000, filename: file })
    return output
  }
  store = load(at("store/agentStore.tsx"))
  state = { ...store.initialState, threads: [THREAD] }
  const workspace = load(at("components/WorkspaceFrame.tsx"))
  const navigationRoot = load(at("components/ProjectNavigationRoot.tsx"))
  const rows = (node: any): any[] => !node || typeof node !== "object" ? [] : Array.isArray(node) ? node.flatMap(rows) : [node, ...rows(node.props?.children)]
  function render(key: string, fn: any, props: any) {
    if (!slots.has(key)) slots.set(key, { cells: [] })
    frame = slots.get(key); cursor = 0
    const ui = fn(props)
    frame = undefined
    return ui
  }
  // One render of the mounted navigation: the frame, the root that asks for the
  // navigation, then the navigation body. Calling it again is a re-render of the
  // same instances, which is when WorkspaceFrame creates a new afterNavigation.
  const owners = () => {
    const mounted = render("frame", workspace.WorkspaceFrame, { children: null })
    const shell = rows(mounted).find((node: any) => node.type === navigationRoot.ProjectNavigationRoot)
    const navigation = rows(render("root", shell.type, shell.props))
      .find((node: any) => typeof node.type === "function" && node.type.name === "WorkspaceNavigation")
    return rows(render("navigation", navigation.type, navigation.props))
      .filter((node: any) => node.type === "button" && node.props.className === "cm-nav-thread")
  }
  return {
    owners, messages, actions, state: () => state,
    reduce: (action: AgentAction) => store.agentReducer(state, action),
  }
}

for (const [label, cryptoValue] of [["no crypto object", undefined], ["crypto without randomUUID", { getRandomValues() {} }]] as const) {
  test(`the recent-conversation click never reuses a history request id across re-renders (${label})`, () => {
    const ui = recentConversations(cryptoValue)
    const ids: string[] = []
    for (const render of [1, 2]) {
      const [owner] = ui.owners()
      assert.equal(owner.props.title, THREAD.alias)
      // The second render is the same mounted instance showing the first selection.
      assert.equal(owner.props["aria-current"], render === 1 ? undefined : "page")
      owner.props.onClick()
      const message = ui.messages.at(-1)!, action = ui.actions.at(-1)!
      assert.equal(message.type, "thread.select")
      assert.equal(message.threadId, THREAD.id)
      assert.equal(historySelectThreadId(message.id), THREAD.id)
      assert.equal(action.type, "SET_ACTIVE_THREAD")
      assert.equal((action as any).historyRequestId, message.id)
      assert.equal(ui.state().historyRequestId, message.id)
      ids.push(message.id)
    }
    assert.notStrictEqual(ids[0], ids[1], `the second selection reused ${ids[0]}`)

    // A receipt for the first attempt is stale for the second; the current id still applies.
    const receipt = (requestId: string): AgentAction => ({ type: "SET_MESSAGES", threadId: THREAD.id, messages: [], requestId } as AgentAction)
    assert.equal(ui.reduce(receipt(ids[0])), ui.state())
    assert.notStrictEqual(ui.reduce(receipt(ids[1])), ui.state())
  })
}

test("the recent-conversation click uses the page crypto.randomUUID when it exists", () => {
  const ui = recentConversations({ randomUUID: () => "page-uuid" })
  ui.owners()[0].props.onClick()
  assert.equal(ui.messages.at(-1)!.id, "thread-select:A:page-uuid")
})
