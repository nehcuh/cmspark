import test from "node:test"
import assert from "node:assert/strict"
import childProcess from "node:child_process"
import { EventEmitter } from "node:events"
import { SysTray2Adapter } from "../src/tray/systray2-bridge"
import type { TrayMenuAction } from "../src/tray/tray-adapter"

test("tray has no adjacent title and status changes preserve menu action routing", () => {
  const tray = new SysTray2Adapter() as any
  for (const [status, color, word] of [["running","green","运行中"],["stopped","red","已停止"],["unknown","yellow","状态未知"]]) {
    tray.status = status
    const menu = tray.buildMenu()
    assert.equal(menu.title, "")
    assert.ok(menu.tooltip.includes(word))
    assert.ok(menu.icon.includes(`tray-icon-${color}`))
    assert.equal(menu.isTemplateIcon, false)
    assert.equal(menu.items[0].title, "快速对话")
    assert.equal(tray.seqMap[0].type, "summoner")
    assert.equal(menu.items[3].enabled, status !== "running")
    assert.equal(menu.items[4].enabled, status === "running")
    assert.equal(tray.seqMap[3].type, "start")
    assert.equal(tray.seqMap[4].type, "stop")
    assert.equal(tray.seqMap[5].type, "restart")
    const settings = menu.items.findIndex((item: { title?: string }) => item.title === "Mini 快捷键设置")
    if (process.platform === "win32") {
      assert.ok(settings > 0)
      assert.equal(tray.seqMap[settings - 1].type, "mini-toggle")
      assert.equal(tray.seqMap[settings].type, "mini-hotkeys")
    } else {
      assert.equal(settings, -1)
    }
  }
})

test("Linux starts the packaged tray binary directly instead of using a cache copy", async () => {
  const tray = new SysTray2Adapter() as any
  let options: any
  tray.loadModule = () => class {
    constructor(config: any) { options = config }
    async ready() {}
    onClick() {}
    onExit() {}
    onError() {}
  }

  await tray.start({} as any)

  assert.equal(options.copyDir, process.platform !== "linux")
})

test("only a live Windows quick-chat menu selection hands off its foreground once", async t => {
  const platform = Object.getOwnPropertyDescriptor(process, "platform")!
  Object.defineProperty(process, "platform", { ...platform, value: "win32" })
  t.after(() => Object.defineProperty(process, "platform", platform))
  const launch = t.mock.method(childProcess, "execFile", () => ({}))
  const actions: TrayMenuAction[] = []
  const child = Object.assign(new EventEmitter(), { pid: 41, exitCode: null, signalCode: null })
  let click!: (event: { seq_id: number }) => void
  class Tray {
    process = child
    _process = child
    async ready() {}
    onClick(callback: typeof click) { click = callback }
    onExit() {}
    onError() {}
  }
  const adapter = new SysTray2Adapter()
  t.mock.method(adapter as any, "loadModule", () => Tray)
  adapter.onAction(action => actions.push(action))
  await adapter.start({} as any)
  adapter.openSummoner("ordinary programmatic open")
  click({ seq_id: 1 }) // workbench
  click({ seq_id: 0 }) // quick chat
  const [ordinary, workbench, selected] = actions
  assert.equal(ordinary.onQuickChatWindowSpawned, undefined)
  assert.equal(workbench.onQuickChatWindowSpawned, undefined)
  assert.ok(selected.onQuickChatWindowSpawned)
  assert.equal(launch.mock.callCount(), 0)
  selected.onQuickChatWindowSpawned(73, "owned-chrome.exe", "127.0.0.1_/")
  selected.onQuickChatWindowSpawned(74, "later.exe")
  assert.equal(launch.mock.callCount(), 1)
  const [, argv, options] = launch.mock.calls[0].arguments as unknown as [string, string[], { windowsHide: boolean; timeout: number }]
  const script = argv.findIndex(arg => arg.endsWith("quick-chat-foreground.ps1"))
  assert.ok(script > 0)
  assert.deepEqual(argv.slice(script + 1, script + 4), ["41", "73", "owned-chrome.exe"])
  assert.deepEqual(argv.slice(script + 6), ["127.0.0.1_/"])
  assert.equal(options.windowsHide, true)
  assert.equal(options.timeout, 10_000)
  click({ seq_id: 0 })
  adapter.abandon()
  actions[3].onQuickChatWindowSpawned!(75, "stale.exe")
  assert.equal(launch.mock.callCount(), 1)
})
