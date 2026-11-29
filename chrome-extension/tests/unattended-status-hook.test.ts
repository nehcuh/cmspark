import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import vm from "node:vm"
import ts from "typescript"
import { agentReducer, initialState } from "../src/sidepanel/store/agentStore"
import { WorkspaceHints } from "../src/sidepanel/coding-handoff/workspace-hints"

const root = path.resolve(
  __dirname,
  path.basename(path.dirname(__dirname)) === ".test-dist" ? "../../src/sidepanel" : "../src/sidepanel",
)

function hookHarness() {
  let state = initialState
  const actions: any[] = []
  const effects: Array<() => void> = []
  const refs: any[] = []
  const sent: any[] = []
  let cursor = 0
  let listener: ((message: any) => false | void) | undefined

  const dispatch = (action: any) => {
    actions.push(action)
    state = agentReducer(state, action)
  }
  const no = () => {}
  const react = {
    useRef(value: any) {
      return refs[cursor++] ||= { current: value }
    },
    useEffect(effect: () => void) {
      effects.push(effect)
    },
  }
  const fallback = new Proxy({}, { get: () => no })
  const output: any = {}
  const code = ts.transpileModule(
    fs.readFileSync(path.join(root, "hooks/useWebSocket.ts"), "utf8"),
    { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } },
  ).outputText

  vm.runInNewContext(code, {
    exports: output,
    console,
    require(id: string) {
      if (id === "react") return react
      if (id === "../store/agentStore") {
        return { useAgentStore: () => ({ state, dispatch }), overlayStandbyFromError: () => null }
      }
      if (id === "../coding-handoff/workspace-hints") return { WorkspaceHints }
      return fallback
    },
    chrome: {
      runtime: {
        lastError: null,
        onMessage: {
          addListener(fn: typeof listener) { listener = fn },
          removeListener: no,
        },
        sendMessage(message: any) { sent.push(message) },
        connect: () => ({ disconnect: no }),
      },
      storage: { local: { get: no, remove: no } },
    },
    document: { addEventListener: no, removeListener: no },
    window: { dispatchEvent: no },
    setTimeout: () => 1,
    clearTimeout: no,
    setInterval: () => 1,
    clearInterval: no,
  }, { timeout: 5000, filename: "useWebSocket.ts" })

  output.useWebSocket()
  for (const effect of effects) effect()
  assert.equal(typeof listener, "function", "the real hook registered its runtime message listener")

  return {
    state: () => state,
    actions,
    sent,
    send(message: any) { listener!(message) },
  }
}

test("security.unattended.status reaches the real hook and SET_UNATTENDED_STATUS reducer", () => {
  const hook = hookHarness()
  assert.equal(hook.state().unattended, null)

  hook.send({
    type: "security.unattended.status",
    armed: true,
    armedAt: 1_700_000_000_000,
    expiresAt: Date.now() + 60_000,
    includeProtocol: true,
  })

  assert.deepEqual(hook.actions.map(action => action.type), ["SET_UNATTENDED_STATUS"])
  const status = hook.state().unattended
  assert.notStrictEqual(status, null)
  assert.equal(status?.armed, true)
  assert.equal(status?.armedAt, 1_700_000_000_000)
  assert.equal(status?.includeProtocol, true)
  assert.ok(status?.expiresAt && status.expiresAt > Date.now())
})

test("status replies accept snake_case timestamps while a bare query echo cannot clear armed state", () => {
  const hook = hookHarness()
  hook.send({
    type: "security.unattended.status",
    armed: true,
    armed_at: 1_700_000_000_000,
    expires_at: Date.now() + 60_000,
    include_protocol: true,
  })
  assert.equal(hook.state().unattended?.armed, true)
  assert.equal(hook.state().unattended?.armedAt, 1_700_000_000_000)
  assert.equal(hook.state().unattended?.includeProtocol, true)

  const beforeQuery = hook.state()
  hook.actions.length = 0
  hook.send({ type: "security.unattended.status" })
  assert.equal(hook.state(), beforeQuery)
  assert.deepEqual(hook.actions, [])

  hook.send({
    type: "security.unattended.status",
    armed: false,
    armedAt: null,
    expiresAt: null,
    includeProtocol: false,
  })
  assert.equal(hook.state().unattended?.armed, false)
  assert.equal(hook.state().unattended?.expiresAt, null)
})

test("allowing status replies does not reopen the other outbound echo filters", () => {
  const hook = hookHarness()
  hook.sent.length = 0
  const before = hook.state()
  for (const type of [
    "security.unattended.arm",
    "security.unattended.disarm",
    "config.set",
    "config.get",
    "overlay.shell.open",
    "ui.open_sidepanel",
    "ui.command",
  ]) {
    hook.send({ type })
  }
  assert.equal(hook.state(), before)
  assert.deepEqual(hook.actions, [])
  assert.deepEqual(hook.sent, [])
})
