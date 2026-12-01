import test from "node:test"
import assert from "node:assert/strict"
import * as fs from "node:fs"
import * as path from "node:path"

const SRC = path.resolve(__dirname, "..", "..", "src", "tray", "MiniActionFan.swift")

test("delayed region selection forces a crosshair even while the tray is inactive", () => {
  const src = fs.readFileSync(SRC, "utf8")
  const start = src.indexOf("final class MiniRegionSelection")
  assert.ok(start >= 0)
  const body = src.slice(start)
  assert.match(body, /NSTrackingArea\(rect: bounds, options: \[\.activeAlways, \.mouseEnteredAndExited, \.inVisibleRect\]/)
  assert.match(body, /override func mouseEntered\(with event: NSEvent\) \{ NSCursor\.crosshair\.set\(\) \}/)
  assert.match(body, /override func mouseExited\(with event: NSEvent\) \{ NSCursor\.arrow\.set\(\) \}/)
  assert.match(body, /active\?\.makeKey\(\)\s*\n\s*NSCursor\.crosshair\.set\(\)/)
  assert.match(body, /panels\.removeAll\(\)\s*\n\s*NSCursor\.arrow\.set\(\)/)
  assert.match(body, /resetCursorRects\(\) \{ addCursorRect\(bounds, cursor: \.crosshair\) \}/)
})