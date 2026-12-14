// GitHub: #723. The confirmation cockpit registers its own screen rect as
// self-UI so the dialog frame pair can prove a change belongs to us. Only the
// cockpit PAGE may register (it knows the display scale it measured in), the
// registration is re-published on reconnect, and closing clears it. Who else is
// refused is in cockpit-rect-sender-723.test.ts. Sending a
// registration never hides, minimizes or approves a waiting cockpit.
import test from "node:test"
import assert from "node:assert/strict"

type Win = { id: number; type: string; tabs: Array<{ url: string }>; left: number; top: number; width: number; height: number }

function stubChrome() {
  const windows = new Map<number, Win>()
  const removed: Array<(id: number) => void> = []
  const updates: Array<{ id: number; info: unknown }> = []
  const base = "chrome-extension://test/"
  ;(globalThis as unknown as { chrome: unknown }).chrome = {
    runtime: { id: "test", getURL: (p: string) => base + p },
    storage: { session: { get: async () => ({}), set: async () => {}, remove: async () => {} } },
    windows: {
      create: async () => {
        const w: Win = { id: 7, type: "popup", tabs: [{ url: base + "tabs/cockpit.html" }], left: 10, top: 20, width: 720, height: 560 }
        windows.set(7, w)
        return w
      },
      get: async (id: number) => windows.get(id),
      getAll: async () => [...windows.values()],
      update: async (id: number, info: unknown) => { updates.push({ id, info }); return windows.get(id) },
      remove: async (id: number) => { windows.delete(id); for (const cb of removed) cb(id) },
      onRemoved: { addListener: (cb: (id: number) => void) => removed.push(cb) },
    },
  }
  return { windows, updates }
}

const settle = async () => { for (let i = 0; i < 5; i++) await new Promise(resolve => setTimeout(resolve, 0)) }
/** The cockpit page in the window the background opened: the only sender that is heard (#723). */
const page = { id: "test", url: "chrome-extension://test/tabs/cockpit.html", tab: { id: 3, windowId: 7 } }

test("#723 only the cockpit page registers a basis-tagged rect; reconnect republishes, close clears", async () => {
  const { updates } = stubChrome()
  const mod = await import("../src/background/cockpit-window")
  mod._resetCockpitWindowStateForTests()
  const frames: unknown[] = []
  mod.setCockpitRectSink(frame => frames.push(frame))

  const id = await mod.openOrFocusCockpit()
  assert.equal(id, 7)
  await settle()
  // The background alone has no trusted coordinate basis: nothing is registered.
  assert.deepEqual(frames, [])

  assert.equal(await mod.reportCockpitPageRect({ x: 10, y: 20, width: 720, height: 560, scale: 1.5 }, page), true)
  assert.deepEqual(frames.at(-1), { type: "companion.ui.rect", surface: "cockpit", x: 10, y: 20, width: 720, height: 560, scale: 1.5 })

  assert.equal(await mod.reportCockpitPageRect({ x: 300, y: 400, width: 720, height: 560, scale: 1.5 }, page), true)
  const moved = { type: "companion.ui.rect", surface: "cockpit", x: 300, y: 400, width: 720, height: 560, scale: 1.5 }
  assert.deepEqual(frames.at(-1), moved)

  // A reconnect must restore the registration the companion dropped.
  frames.length = 0
  mod.republishCockpitRect()
  assert.deepEqual(frames, [moved])

  // An unusable rect or scale is refused, and the previous registration stands.
  assert.equal(await mod.reportCockpitPageRect({ x: 0, y: 0, width: 0, height: 10, scale: 1.5 }, page), false)
  assert.equal(await mod.reportCockpitPageRect({ x: 0, y: 0, width: 10, height: 10, scale: 0 }, page), false)
  frames.length = 0
  mod.republishCockpitRect()
  assert.deepEqual(frames, [moved])

  await mod.closeCockpit()
  await settle()
  assert.deepEqual(frames.at(-1), { type: "companion.ui.rect", surface: "cockpit", hidden: true })
  frames.length = 0
  mod.republishCockpitRect()
  assert.deepEqual(frames, [], "a closed cockpit must not re-register on reconnect")

  // Registration never changes visibility: no hidden/minimized window update.
  for (const { info } of updates) {
    const record = info as Record<string, unknown>
    assert.equal(record.hidden, undefined)
    assert.ok(record.state !== "minimized")
  }
  mod._resetCockpitWindowStateForTests()
})
