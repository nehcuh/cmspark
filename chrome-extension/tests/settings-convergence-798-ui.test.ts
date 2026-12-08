/**
 * #798 UI convergence tests:
 * - PacksPanel NetSec settings link deep-links to tools-network
 * - SettingsSlideout tools-capabilities copy reflects #853 shell qualification
 * - NetSecSettingsSection honors channel failures and waits for modules.updated before chained auth
 * - CodingHandoffSettingsSection waits for real acp.list / error instead of fake 200ms success
 * - localSettingsIntent covers tools-network, tools-desktop, privacy-autonomy, privacy-secrets, input-font, and #1038 translation aliases
 */
import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import vm from "node:vm"
import ts from "typescript"
import * as jsxRuntime from "react/jsx-runtime"
import { localSettingsIntent } from "../src/sidepanel/utils/settings-intent"

const root = process.cwd()

function flatten(node: any): any[] {
  if (!node || typeof node !== "object") return []
  if (Array.isArray(node)) return node.flatMap(flatten)
  return [node, ...flatten(node.props?.children)]
}

function textOf(node: any): string {
  if (typeof node === "string" || typeof node === "number") return String(node)
  if (Array.isArray(node)) return node.map(textOf).join("")
  if (node && typeof node === "object") return textOf(node.props?.children)
  return ""
}

test("PacksPanel deep-links NetSec shortcut to tools-network and SettingsSlideout reflects #853 shell qualification", () => {
  const packs = fs.readFileSync(path.join(root, "src/sidepanel/components/PacksPanel.tsx"), "utf8")
  assert.match(packs, /dispatch\(\{\s*type:\s*"OPEN_SETTINGS_SECTION",\s*section:\s*"tools-network"\s*\}\)/)

  const slideout = fs.readFileSync(path.join(root, "src/sidepanel/components/SettingsSlideout.tsx"), "utf8")
  assert.doesNotMatch(slideout, /工作区 \/ 扫描 \/ 命令等电源是否启用/)
  assert.match(slideout, /shell 随下方 enterprise 能力档提供，无单独电源/)
})

test("localSettingsIntent maps #798 / #1038 offline search aliases to exact destinations without side effects", () => {
  const cases: Array<[string, string]> = [
    ["网络扫描在哪", "tools-network"],
    ["netsec", "tools-network"],
    ["桌面操作", "tools-desktop"],
    ["运行自主度", "privacy-autonomy"],
    ["环境变量", "privacy-secrets"],
    ["对话字体", "input-font"],
    ["截图翻译超时", "model-translation"],
    ["保留版式", "model-translation"],
    ["打开内嵌终端", "tools-coding"],
  ]
  for (const [phrase, expectedDest] of cases) {
    const result = localSettingsIntent(phrase)
    if (!result || result.type !== "search") {
      assert.fail(`expected search for "${phrase}", got ${JSON.stringify(result)}`)
    }
    assert.equal(result.destination, expectedDest)
  }
})

test("NetSecSettingsSection chains auth only after modules.updated and recovers cleanly from channel and backend errors", () => {
  const source = fs.readFileSync(path.join(root, "src/sidepanel/components/NetSecSettingsSection.tsx"), "utf8")
  const states: any[] = []
  const refs: Array<{ current: any }> = []
  const effects: Array<{ deps?: any[]; cleanup?: () => void }> = []
  let stateCursor = 0
  let refCursor = 0
  let effectCursor = 0

  const listeners = new Set<(msg: any) => void>()
  const sent: Array<{ msg: any; cb?: (resp?: any) => void }> = []
  let nextLastError: { message: string } | undefined
  let nextResponse: { ok?: boolean; error?: string } | undefined = { ok: true }
  const dispatched: any[] = []
  const stableDispatch = (action: any) => dispatched.push(action)

  const chromeStub = {
    runtime: {
      get lastError() { return nextLastError },
      onMessage: {
        addListener: (fn: (msg: any) => void) => listeners.add(fn),
        removeListener: (fn: (msg: any) => void) => listeners.delete(fn),
      },
      sendMessage: (msg: any, cb?: (resp?: any) => void) => {
        sent.push({ msg, cb })
        if (cb) cb(nextResponse)
      },
    },
  }

  let listSeq = 0
  const exports: any = {}
  vm.runInNewContext(
    ts.transpileModule(source, {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
    }).outputText,
    {
      exports,
      chrome: chromeStub,
      window: { confirm: () => true },
      setTimeout,
      clearTimeout,
      require(id: string) {
        if (id === "react") {
          return {
            useState(init: any) {
              const slot = stateCursor++
              if (!(slot in states)) states[slot] = typeof init === "function" ? init() : init
              return [
                states[slot],
                (val: any) => {
                  states[slot] = typeof val === "function" ? val(states[slot]) : val
                },
              ]
            },
            useRef(init: any) {
              const slot = refCursor++
              if (!refs[slot]) refs[slot] = { current: init }
              return refs[slot]
            },
            useEffect(fn: () => any, deps?: any[]) {
              const slot = effectCursor++
              const prev = effects[slot]
              if (!prev || !deps || !prev.deps || deps.some((v, i) => v !== prev.deps![i])) {
                prev?.cleanup?.()
                effects[slot] = { deps, cleanup: fn() }
              }
            },
          }
        }
        if (id === "react/jsx-runtime") return jsxRuntime
        if (id === "../store/agentStore") {
          return {
            useAgentStore: () => ({
              state: { activeThreadId: "thread-1", threads: [{ id: "thread-1" }] },
              dispatch: stableDispatch,
            }),
          }
        }
        if (id === "../ui/tokens") return { tokens: {} }
        if (id === "../utils/modules-list-epoch") {
          return {
            issueModulesListId: () => `modules-list-${++listSeq}`,
            modulesListGeneration: (msgId: unknown) => {
              const m = typeof msgId === "string" ? /^modules-list-(\d+)$/.exec(msgId) : null
              return m ? Number(m[1]) : null
            },
          }
        }
        throw new Error(`unexpected import ${id}`)
      },
    },
    { timeout: 2000 },
  )

  const render = () => {
    stateCursor = 0
    refCursor = 0
    effectCursor = 0
    return exports.NetSecSettingsSection()
  }
  const emit = (msg: any) => {
    for (const fn of [...listeners]) fn(msg)
  }

  // Initial mount requests modules.list
  let tree = render()
  assert.equal(sent[0].msg.type, "modules.list")
  const initialListId = sent[0].msg.id

  // Failure path 1: enableNetsec channel failure clears busy and reports error without fake "已发送开启请求"
  nextResponse = { ok: false, error: "Companion 未连接" }
  const enableBtn = flatten(tree).find(n => n.type === "button" && textOf(n) === "开启")
  assert.ok(enableBtn)
  enableBtn.props.onClick()
  tree = render()
  assert.match(textOf(tree), /Companion 未连接/)
  assert.doesNotMatch(textOf(tree), /已发送开启请求/)
  const enableBtnAfter = flatten(tree).find(n => n.type === "button" && textOf(n) === "开启")
  assert.equal(enableBtnAfter.props.disabled, false)

  // Hydrate enabled netsec module
  nextResponse = { ok: true }
  emit({
    type: "modules.list",
    id: initialListId,
    modules: { netsec: { available: true, enabled: true, target_allowlist: [] } },
  })
  tree = render()

  // Failure path 2: channel failure on modules.update clears busy and NEVER sends netsec.authorize_task
  const input = flatten(tree).find(n => n.type === "input" && n.props.type === "text")
  assert.ok(input)
  input.props.onChange({ target: { value: "10.0.0.1" } })
  tree = render()
  nextLastError = { message: "disconnected channel" }
  nextResponse = undefined
  sent.length = 0
  flatten(tree).find(n => n.type === "button" && textOf(n) === "添加").props.onClick()
  tree = render()
  assert.equal(sent.length, 1)
  assert.equal(sent[0].msg.type, "modules.update")
  assert.match(textOf(tree), /disconnected channel/)
  assert.equal(flatten(tree).find(n => n.type === "button" && textOf(n) === "添加").props.disabled, false)

  // Failure path 3: backend error cancels pending auth so later unrelated modules.updated does not fire auth
  nextLastError = undefined
  nextResponse = { ok: true }
  flatten(tree).find(n => n.type === "input" && n.props.type === "text").props.onChange({ target: { value: "10.0.0.2" } })
  tree = render()
  sent.length = 0
  flatten(tree).find(n => n.type === "button" && textOf(n) === "添加").props.onClick()
  assert.equal(sent.length, 1)
  assert.equal(sent[0].msg.type, "modules.update")
  emit({ type: "error", error: "target rejected by companion" })
  emit({ type: "modules.updated", module: { target_allowlist: ["10.0.0.2"] }, modules: { netsec: { enabled: true, target_allowlist: ["10.0.0.2"] } } })
  assert.equal(sent.some(s => s.msg.type === "netsec.authorize_task"), false)

  // Normal + recovery path: retry succeeds; netsec.authorize_task fires ONLY after modules.updated confirms allowlist
  tree = render()
  flatten(tree).find(n => n.type === "input" && n.props.type === "text").props.onChange({ target: { value: "10.0.0.9" } })
  tree = render()
  sent.length = 0
  flatten(tree).find(n => n.type === "button" && textOf(n) === "添加").props.onClick()
  assert.equal(sent.length, 1)
  assert.equal(sent[0].msg.type, "modules.update")
  assert.equal(sent.some(s => s.msg.type === "netsec.authorize_task"), false)

  // Unrelated modules.updated (no target_allowlist) must not trigger auth
  emit({ type: "modules.updated", modules: { netsec: { enabled: true, target_allowlist: ["10.0.0.2"] } } })
  assert.equal(sent.some(s => s.msg.type === "netsec.authorize_task"), false)

  // Authoritative modules.updated with confirmed allowlist triggers netsec.authorize_task
  emit({
    type: "modules.updated",
    module: { target_allowlist: ["10.0.0.2", "10.0.0.9"] },
    modules: { netsec: { enabled: true, target_allowlist: ["10.0.0.2", "10.0.0.9"] } },
  })
  assert.equal(sent.length, 2)
  assert.equal(sent[1].msg.type, "netsec.authorize_task")
  assert.equal(sent[1].msg.user_gesture, true)
  assert.deepEqual(Array.from(sent[1].msg.targets), ["10.0.0.9"])

  emit({
    type: "netsec.authorized",
    thread: { id: "thread-1", netsec_task_auth: { authorized: true, targets: ["10.0.0.9"] } },
  })
  tree = render()
  assert.match(textOf(tree), /本对话已授权 1 个扫描目标/)
  assert.equal(dispatched.some(a => a.type === "UPSERT_THREAD"), true)
})

test("CodingHandoffSettingsSection reports honest channel failure and real acp.list receipts instead of fake 200ms flash", () => {
  const source = fs.readFileSync(path.join(root, "src/sidepanel/components/CodingHandoffSettingsSection.tsx"), "utf8")
  const states: any[] = []
  let stateCursor = 0
  const listeners = new Set<(msg: any) => void>()
  let nextResponse: { ok?: boolean; error?: string } | undefined = { ok: true }
  let nextLastError: { message: string } | undefined

  const chromeStub = {
    runtime: {
      get lastError() { return nextLastError },
      onMessage: {
        addListener: (fn: (msg: any) => void) => listeners.add(fn),
        removeListener: (fn: (msg: any) => void) => listeners.delete(fn),
      },
      sendMessage: (_msg: any, cb?: (resp?: any) => void) => {
        if (cb) cb(nextResponse)
      },
    },
  }

  const exports: any = {}
  vm.runInNewContext(
    ts.transpileModule(source, {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
    }).outputText,
    {
      exports,
      chrome: chromeStub,
      setTimeout,
      clearTimeout,
      require(id: string) {
        if (id === "react") {
          return {
            useState(init: any) {
              const slot = stateCursor++
              if (!(slot in states)) states[slot] = init
              return [
                states[slot],
                (val: any) => {
                  states[slot] = typeof val === "function" ? val(states[slot]) : val
                },
              ]
            },
          }
        }
        if (id === "react/jsx-runtime") return jsxRuntime
        if (id === "../ui/tokens") return { tokens: {} }
        if (id === "../ui/SectionHeader") return { SectionHeader: "SectionHeader" }
        if (id === "../coding-handoff/copy") {
          return {
            codingHandoffCopy: {
              settingsTitle: "编程助手",
              rediscover: "重新检测本机 CLI",
              adoptConfig: "写入 config",
            },
          }
        }
        throw new Error(`unexpected import ${id}`)
      },
    },
    { timeout: 2000 },
  )

  const render = () => {
    stateCursor = 0
    return exports.CodingHandoffSettingsSection({})
  }
  const emit = (msg: any) => {
    for (const fn of [...listeners]) fn(msg)
  }

  // 1. Failure: channel refused -> honest error, no fake "已重新检测", listener cleaned up
  nextResponse = { ok: false, error: "Companion offline" }
  let tree = render()
  flatten(tree).find(n => n.type === "button" && textOf(n) === "重新检测本机 CLI").props.onClick()
  tree = render()
  assert.match(textOf(tree), /Companion offline/)
  assert.doesNotMatch(textOf(tree), /已重新检测/)
  assert.equal(listeners.size, 0)

  // 2. Failure: Companion error frame on adopt -> surfaces error
  nextResponse = { ok: true }
  flatten(tree).find(n => n.type === "button" && textOf(n) === "写入 config").props.onClick()
  assert.equal(listeners.size, 1)
  emit({ type: "error", family: "acp", request_type: "acp.adopt_discovered", error: "acp config missing" })
  tree = render()
  assert.match(textOf(tree), /acp config missing/)
  assert.equal(listeners.size, 0)

  // 3. Normal / recovery: adopt waits for real acp.list and shows actual count
  flatten(tree).find(n => n.type === "button" && textOf(n) === "写入 config").props.onClick()
  assert.equal(listeners.size, 1)
  emit({ type: "acp.list", enabled: true, agents: [], adopted: 2 })
  tree = render()
  assert.match(textOf(tree), /已写入 2 项配置/)
  assert.equal(listeners.size, 0)
})
