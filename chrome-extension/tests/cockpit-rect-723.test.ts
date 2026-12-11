// GitHub: #723. The confirmation cockpit registers its own screen rect as
// self-UI so the dialog frame pair can mask it. Registration is send-only:
// nothing here hides, minimizes or approves a waiting cockpit.
import test from "node:test"
import assert from "node:assert/strict"

type Win = { id: number; type: string; tabs: Array<{ url: string }>; left: number; top: number; width: number; height: number }

function stubChrome() {
  const windows = new Map<number, Win>()
  const removed: Array<(id: number) => void> = []
  const bounds: Array<(w: Win) => void> = []
  const updates: Array<{ id: number; info: unknown }> = []
  const base = "chrome-extension://test/"
  ;(globalThis as unknown as { chrome: unknown }).chrome = {
    runtime: { getURL: (p: string) => base + p },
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
      onBoundsChanged: { addListener: (cb: (w: Win) => void) => bounds.push(cb) },
    },
  }
  return { windows, bounds, updates }
}

const settle = async () => { for (let i = 0; i < 5; i++) await new Promise(resolve => setTimeout(resolve, 0)) }

test("#723 cockpit registers its rect on open and move, and clears it on close", async () => {
  const { windows, bounds, updates } = stubChrome()
  const mod = await import("../src/background/cockpit-window")
  mod._resetCockpitWindowStateForTests()
  const frames: unknown[] = []
  mod.setCockpitRectSink(frame => frames.push(frame))
  const id = await mod.openOrFocusCockpit()
  assert.equal(id, 7)
  await settle()
  assert.deepEqual(frames.at(-1), { type: "companion.ui.rect", surface: "cockpit", x: 10, y: 20, width: 720, height: 560 })

  const moved = windows.get(7)!
  moved.left = 300
  moved.top = 400
  for (const cb of bounds) cb(moved)
  await settle()
  assert.deepEqual(frames.at(-1), { type: "companion.ui.rect", surface: "cockpit", x: 300, y: 400, width: 720, height: 560 })

  await mod.closeCockpit()
  await settle()
  assert.deepEqual(frames.at(-1), { type: "companion.ui.rect", surface: "cockpit", hidden: true })

  // Registration never changes visibility: no hidden/minimized window update.
  for (const { info } of updates) {
    const record = info as Record<string, unknown>
    assert.equal(record.hidden, undefined)
    assert.ok(record.state !== "minimized")
  }
  mod._resetCockpitWindowStateForTests()
})
