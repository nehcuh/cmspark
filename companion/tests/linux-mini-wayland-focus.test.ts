import test from "node:test"
import assert from "node:assert/strict"
import * as fs from "node:fs"
import * as path from "node:path"

const orbPath = [
  path.resolve(__dirname, "../src/mini/linux-mini-orb.py"),
  path.resolve(__dirname, "../../src/mini/linux-mini-orb.py"),
].find(candidate => fs.existsSync(candidate))
if (!orbPath) throw new Error("linux-mini-orb.py not found")
const orb = fs.readFileSync(orbPath, "utf8").replace(/\r\n/g, "\n")

test("a restored Wayland orb stays clickable and does not take keyboard focus", () => {
  assert.match(orb, /def enable_wayland_overlay\(window\):/)
  assert.match(orb, /if display is None or "X11" in display\.__gtype__\.name:\n\s+return False/)
  assert.match(orb, /GtkLayerShell\.set_keyboard_mode\(window, mode\)/)
  assert.match(orb, /GtkLayerShell\.set_keyboard_interactivity\(window, False\)/)
  assert.match(orb, /GtkLayerShell\.set_exclusive_zone\(window, 0\)/)
  assert.match(orb, /self\.wayland_overlay = False if self\.x11 else enable_wayland_overlay\(self\.window\)/)
  assert.match(orb, /if self\.wayland_overlay:\n\s+self\.button\.set_can_focus\(False\)/)
  assert.match(orb, /if action\.partition\(":"\)\[0\] in CAPTURES:\n\s+self\.hide\(\)/)
})
