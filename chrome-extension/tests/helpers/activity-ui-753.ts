import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { createHash } from 'node:crypto'
import ts from 'typescript'
import { createActivityFixture } from './activity-bulk-753'

export type Fixture = Awaited<ReturnType<typeof createActivityFixture>>
type BulkCall = { action: string; items: any[]; current: () => boolean; promise: Promise<any[]>; resolve: (results: any[]) => void }
export const plain = (value: any) => JSON.parse(JSON.stringify(value))
const deferred = <T,>() => { let resolve!: (value: T) => void; const promise = new Promise<T>(yes => { resolve = yes }); return { promise, resolve } }

/**
 * Complete actual WorkspaceFrame -> PersonalWorkspace -> TodoPanel runs, including
 * the real reducer and registry. React scheduling/browser APIs are explicit inert
 * boundaries. The controller is a deferred observation port, not a replacement
 * bulk algorithm; request/service sequencing has its own owning test file.
 */
export function uiHarness(fixture: Fixture, { full = true, initialView = 'todos', allowConfigure = false, hash = '', miniClaim = false } = {}) {
  const root = path.resolve(process.cwd(), 'src/sidepanel'), at = (name: string) => path.resolve(root, name)
  const modules = new Map<string, any>(), frames = new Map<string, { cells: any[]; effects: any[] }>()
  const effects: Array<() => void> = [], listeners = new Map<string, Set<(event: any) => void>>()
  const configurationCalls: Array<{ action: string; payload: any; promise: Promise<any> }> = []
  const calls: BulkCall[] = [], writes: Array<{ frame: string; value: any }> = []
  const resultWaiters: Array<() => void> = []
  let frame: { cells: any[]; effects: any[] } | undefined, frameName = '', cursor = 0, effectCursor = 0, deferEffects = false
  let store: any, state: any
  const controller: any = { snapshot: plain(fixture.initial), busy: false, loading: false, error: '', notice: '', session: { connected: true },
    refresh: () => assert.fail('unrelated state refresh invoked'), mutate(action: string, payload: any) {
      assert.equal(allowConfigure, true, 'individual editor was not selected')
      assert.equal(action, 'activity.configure')
      const promise = fixture.handle({ type: action, id: 'controlled-ui-configure', ...payload })
      configurationCalls.push({ action, payload: plain(payload), promise })
      return promise.then(reply => { if (reply.ok) controller.snapshot = reply.state; return reply.ok === true })
    },
    mutateBulk(action: string, items: any[], current: () => boolean) {
      const pending = deferred<any[]>(); calls.push({ action, items, current, ...pending }); return pending.promise
    },
  }
  const flush = () => { while (effects.length) effects.shift()!() }
  const react: any = {
    createContext: (value: any) => { const context: any = { current: value }; context.Provider = { context }; return context },
    useContext: (context: any) => context.current,
    useState(initial: any) {
      const owned = frame!, key = frameName, slot = cursor++
      if (!(slot in owned.cells)) owned.cells[slot] = typeof initial === 'function' ? initial() : initial
      return [owned.cells[slot], (value: any) => {
        owned.cells[slot] = typeof value === 'function' ? value(owned.cells[slot]) : value
        writes.push({ frame: key, value: owned.cells[slot] })
        if (key.startsWith('todo:') && Array.isArray(owned.cells[slot]) && owned.cells[slot].length && owned.cells[slot].every((item: any) => ['confirmed', 'unconfirmed', 'not_sent'].includes(item.status))) {
          for (const resolve of resultWaiters.splice(0)) resolve()
        }
      }]
    },
    useRef(initial: any) { const owned = frame!, slot = cursor++; if (!(slot in owned.cells)) owned.cells[slot] = { current: initial }; return owned.cells[slot] },
    useMemo(fn: any, deps: any[]) { const owned = frame!, slot = cursor++, old = owned.cells[slot]; if (!old || deps.length !== old.deps.length || deps.some((v, i) => v !== old.deps[i])) owned.cells[slot] = { deps, value: fn() }; return owned.cells[slot].value },
    useCallback(fn: any, deps: any[]) { return react.useMemo(() => fn, deps) },
    useId() { const owned = frame!, slot = cursor++; if (!(slot in owned.cells)) owned.cells[slot] = 'bulk-ui-' + slot; return owned.cells[slot] },
    useEffect(effect: () => any, deps: any[]) {
      const owned = frame!, slot = effectCursor++, old = owned.effects[slot]
      if (!old || deps.length !== old.deps.length || deps.some((value, index) => value !== old.deps[index])) {
        const next = { deps, cleanup: undefined as any }; owned.effects[slot] = next
        effects.push(() => { old?.cleanup?.(); next.cleanup = effect() })
      }
    },
  }
  const jsx = { jsx: (type: any, props: any, key: any) => ({ type, props, key }), jsxs: (type: any, props: any, key: any) => ({ type, props, key }), Fragment: 'fragment' }
  const unrelated = () => assert.fail('unrelated UI, browser, provider or native boundary executed')
  const activityApps = Array.from({ length: 20 }, (_, index) => ({ app_id: `linux.${createHash('sha256').update(`/owned-fixture/apps/app-${index + 1}`).digest('hex')}`, app_name: `应用 ${String(index + 1).padStart(2, '0')}` }))
  const chromeListeners = new Set<(message: any) => void>()
  const browserWindow = {
    location: { pathname: full ? '/tabs/workspace.html' : '/sidepanel.html', search: '?view=' + initialView, hash },
    matchMedia: () => ({ matches: true, addEventListener() {}, removeEventListener() {} }),
    addEventListener(name: string, fn: any) { if (!listeners.has(name)) listeners.set(name, new Set()); listeners.get(name)!.add(fn) },
    removeEventListener(name: string, fn: any) { listeners.get(name)?.delete(fn) },
    dispatchEvent(event: any) { for (const fn of listeners.get(event.type) || []) fn(event); return true },
  }
  class CustomEventValue { type: string; detail: any; constructor(type: string, options?: any) { this.type = type; this.detail = options?.detail } }
  const leafNames = new Set(['KnowledgeSubPanel', 'McpPanel', 'AppsPanel', 'PacksPanel', 'BoardPanel', 'MeetingPanel', 'ProjectPanel'])
  function load(file: string): any {
    file = path.resolve(file)
    if (modules.has(file)) return modules.get(file)
    const exports: any = {}; modules.set(file, exports)
    const source = fs.readFileSync(file === at('components/personal-workspace/PersonalWorkspace.tsx') && process.env.ACTIVITY_752_OLD_PERSONAL ? process.env.ACTIVITY_752_OLD_PERSONAL : file, 'utf8')
    const requireValue = (id: string): any => {
      if (id === 'react-dom') return { createPortal: () => { throw new Error('unexpected floating window') } }
      if (id === 'react') return react
      if (id === 'react/jsx-runtime') return jsx
      assert.ok(id.startsWith('.'), `unexpected UI dependency ${id}`)
      const target = path.resolve(path.dirname(file), id)
      if (target === at('store/agentStore') && store) return { ...store, useAgentStore: () => ({ state, dispatch: (action: any) => { state = store.agentReducer(state, action) } }) }
      if (target === at('components/personal-workspace/useActivity')) return { useActivity: () => controller }
      if (target === at('components/ThreadList')) return { createBlankThread: unrelated }
      for (const name of leafNames) if (target === at('components/' + name)) return { [path.basename(name)]: unrelated }
      const actual = [target + '.ts', target + '.tsx', target + '/index.ts', target + '/index.tsx'].find(candidate => fs.existsSync(candidate))
      assert.ok(actual, `missing actual UI dependency ${id}`)
      const result = load(actual!)
      if (target === at('components/ContextPanelHost')) return { ...result, useContextPanelHost: () => ({ openPanelForce: unrelated, closePanel: unrelated, activePanel: null }) }
      return result
    }
    const code = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText
    vm.runInNewContext(code, { exports, require: requireValue, window: browserWindow,
      document: { querySelector: () => null }, localStorage: { getItem: () => null, setItem() {} },
      chrome: { runtime: {
        getURL: unrelated,
        onMessage: {
          addListener: (fn: any) => chromeListeners.add(fn),
          removeListener: (fn: any) => chromeListeners.delete(fn),
        },
        sendMessage: (message: any) => {
          if (message.type === 'activity.state') {
            const id = 'a'.repeat(32), sender = { id, url: `chrome-extension://${id}/tabs/workspace.html`, frameId: 0 }
            const ack = load(at('../background/workspace-sender.ts')).forwardWorkspaceRequest(message, sender, id, {
              getState: () => 'connected', send: (frame: any) => { Promise.resolve(fixture.handle(frame)).then(result => { for (const fn of [...chromeListeners]) fn(result) }); return true },
            })
            return Promise.resolve(ack)
          }
          if (message.type === 'activity.apps') {
            Promise.resolve().then(() => { for (const fn of [...chromeListeners]) fn({ type: 'activity.result', id: message.id, ok: true, apps: activityApps }) })
            return Promise.resolve({ ok: true })
          }
          return unrelated()
        },
        connect: () => {
          const messageListeners = new Set<(message: any) => void>(), disconnectListeners = new Set<() => void>()
          return {
            onMessage: { addListener: (fn: any) => messageListeners.add(fn), removeListener: (fn: any) => messageListeners.delete(fn) },
            onDisconnect: { addListener: (fn: any) => disconnectListeners.add(fn), removeListener: (fn: any) => disconnectListeners.delete(fn) },
            postMessage(frame: any) {
              assert.equal(frame?.op, 'claim', 'unexpected Mini private request')
              assert.equal(miniClaim, true, 'the Mini claim double was not selected')
              setTimeout(() => { for (const fn of [...messageListeners]) fn({ type: 'mini.reply', ok: true, image_base64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==' }) }, 0)
            },
            disconnect() {},
          }
        },
      }, tabs: { create: unrelated, query: unrelated } },
      FileReader: class { result = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='; onload?: () => void; readAsDataURL() { this.onload?.() } },
      CustomEvent: CustomEventValue, URL, URLSearchParams, AbortController, console, crypto: globalThis.crypto, setTimeout, clearTimeout,
    }, { timeout: 1000, filename: file })
    return exports
  }
  store = load(at('store/agentStore.tsx'))
  state = { ...store.initialState, connectionState: 'connected', activeThreadId: 'bulk-owner-a' }
  const workspace = load(at('components/WorkspaceFrame.tsx')), personal = load(at('components/personal-workspace/PersonalWorkspace.tsx'))
  const rows = (node: any): any[] => !node || typeof node !== 'object' ? [] : Array.isArray(node) ? node.flatMap(rows) : [node, ...rows(node.props?.children)]
  const text = (node: any): string => node == null || typeof node === 'boolean' ? '' : typeof node === 'string' || typeof node === 'number' ? String(node) : Array.isArray(node) ? node.map(text).join('') : text(node.props?.children)
  const find = (ui: any, predicate: (node: any) => boolean) => { const found = rows(ui).filter(predicate); assert.equal(found.length, 1); return found[0] }
  const renderComponent = (key: string, fn: any, props: any) => {
    if (!frames.has(key)) frames.set(key, { cells: [], effects: [] })
    frame = frames.get(key); frameName = key; cursor = 0; effectCursor = 0
    const ui = fn(props); frame = undefined; frameName = ''
    if (!deferEffects) flush()
    return ui
  }
  const render = (destination = 'todos') => {
    const rootUI = renderComponent('workspace', workspace.WorkspaceFrame, { children: null })
    const child = rows(rootUI).find(node => node.type === personal.PersonalWorkspace && node.props.destination === destination)
    if (!child) return { root: rootUI, personal: null, panel: null }
    const personalUI = renderComponent('personal:' + destination, personal.PersonalWorkspace, child.props)
    const activity = rows(personalUI).find(node => typeof node.type === 'function' && node.type.name === 'ActivityPanel')
    if (activity) {
      const panel = renderComponent('activity:' + destination, activity.type, activity.props)
      const editor = rows(panel).find(node => typeof node.type === 'function' && node.type.name === 'ActivityConfigEditor')
      if (editor) {
        const editorUI = renderComponent('activity-editor:' + destination, editor.type, editor.props)
        return { root: rootUI, personal: personalUI, panel: [panel, editorUI] }
      }
      return { root: rootUI, personal: personalUI, panel }
    }
    const todo = find(personalUI, node => typeof node.type === 'function' && node.type.name === 'TodoPanel')
    const panel = renderComponent('todo:' + destination, todo.type, todo.props)
    return { root: rootUI, personal: personalUI, panel }
  }
  const button = (ui: any, title: string) => find(ui, node => node.type === 'button' && text(node) === title)
  const box = (ui: any, kind: 'todo' | 'candidate', item: any) => find(ui, node => node.type === 'input' && node.props['aria-label'] === `选择${kind === 'todo' ? '待办' : '候选'}：${item.title}`)
  const select = (item: any, kind: 'todo' | 'candidate' = 'todo') => { const checkbox = box(render().panel, kind, item); assert.equal(checkbox.props.disabled, false); checkbox.props.onChange(); return render().panel }
  const begin = (title = '记录所选已处理') => {
    let panel = render().panel; const action = button(panel, title); assert.equal(action.props.disabled, false); action.props.onClick(); panel = render().panel
    const confirmation = button(panel, '确认逐项保存'); assert.equal(confirmation.props.disabled, false); confirmation.props.onClick()
    assert.ok(calls.length); return calls[calls.length - 1]
  }
  const navigate = (destination: string) => { const ui = render().root; const nav = find(ui, node => typeof node.type === 'function' && node.type.name === 'WorkspaceNavigation'); nav.props.onView(destination) }
  render(); render()
  return {
    controller, calls, configurationCalls, activityApps, writes, rows, text, find, render, renderComponent, button, box, select, begin, navigate,
    setState(patch: any) { state = { ...state, ...patch } },
    state: () => state,
    defer() { deferEffects = true }, flush() { deferEffects = false; flush() },
    selectionABA() { const id = state.activeThreadId, revision = state.activeThreadSelectionRevision; state = store.agentReducer(state, { type: 'SET_ACTIVE_THREAD', threadId: 'bulk-owner-b' }); state = store.agentReducer(state, { type: 'SET_ACTIVE_THREAD', threadId: id }); assert.equal(state.activeThreadId, id); assert.equal(state.activeThreadSelectionRevision, revision + 2) },
    async settle(call: BulkCall, results: any[]) { const saved = deferred<void>(); resultWaiters.push(() => saved.resolve()); call.resolve(results); await saved.promise },
    unmount() { for (const owned of frames.values()) for (const effect of owned.effects) effect?.cleanup?.() },
    async dispose() { this.unmount(); for (const call of calls) call.resolve(call.items.map(item => ({ ...item, status: 'not_sent', message: 'Controlled UI port disposed' }))); await Promise.all(calls.map(call => call.promise)) },
  }
}

export async function withUI(run: (fixture: Fixture, ui: ReturnType<typeof uiHarness>) => Promise<void>, options: Parameters<typeof uiHarness>[1] = {}) {
  const fixture = await createActivityFixture(); let ui: ReturnType<typeof uiHarness> | undefined
  try { ui = uiHarness(fixture, options); await run(fixture, ui) } finally { if (ui) await ui.dispose(); fixture.dispose() }
}
