import test from "node:test"
import assert from "node:assert/strict"
import * as fs from "node:fs"
import * as path from "node:path"
import { linuxMiniLimitation } from "../src/mini/linux-mini"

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
  assert.match(orb, /self\.button\.set_tooltip_text\("单击或右键打开操作 · 长按快速对话 · 拖动移动"\)/)
  assert.match(orb, /def set_overlay_margins\(self, right, bottom\):/)
  assert.match(orb, /GtkLayerShell\.set_margin\(self\.window, GtkLayerShell\.Edge\.RIGHT, right\)/)
  assert.match(orb, /if self\.wayland_overlay:\n\s+self\.restore_overlay\(\)/)
  assert.match(orb, /def expand_overlay\(self\):/)
  assert.match(orb, /GtkLayerShell\.set_anchor\(self\.window, edge, True\)/)
  assert.match(orb, /def collapse_overlay\(self, point\):/)
  assert.match(orb, /GtkLayerShell\.set_anchor\(self\.window, GtkLayerShell\.Edge\.TOP, False\)/)
  assert.match(orb, /def present\(self\):[\s\S]*self\.catcher\.hide\(\)/)
  assert.doesNotMatch(orb, /self\.window\.show_all\(\)/)
  assert.doesNotMatch(orb, /device\.grab\(/)
})

test("a layer-shell click opens the menu on the resting orb", () => {
  const press = orb.slice(orb.indexOf("    def press("), orb.indexOf("    def motion("))
  const motion = orb.slice(orb.indexOf("    def motion("), orb.indexOf("    def release("))
  const release = orb.slice(orb.indexOf("    def release("), orb.indexOf("    def overlay_geometry("))
  assert.equal(press.includes("expand_overlay"), false)
  assert.match(motion, /self\.expand_overlay\(\)\n\s+if self\.overlay_expanded:/)
  assert.match(release, /if self\.overlay_expanded:[\s\S]*self\.collapse_overlay\([\s\S]*return True\n\s+if self\.start:\n\s+self\.popup\(event\)/)
  assert.equal(release.slice(0, release.indexOf("if self.start:")).includes("popup"), false)
})

test("the selection frame outlines the pixels the preview keeps", () => {
  const regionPath = [
    path.resolve(__dirname, "../src/mini/linux-mini-region.py"),
    path.resolve(__dirname, "../../src/mini/linux-mini-region.py"),
  ].find(candidate => fs.existsSync(candidate))
  if (!regionPath) throw new Error("linux-mini-region.py not found")
  const region = fs.readFileSync(regionPath, "utf8").replace(/\r\n/g, "\n")
  assert.match(region, /def pixel_bounds\(ax, ay, bx, by\):\n(?:\s+"""[^"]+"""\n)?\s+x, y = math\.floor\(min\(ax, bx\)\), math\.floor\(min\(ay, by\)\)\n\s+return x, y, math\.ceil\(max\(ax, bx\)\) - x, math\.ceil\(max\(ay, by\)\) - y/)
  assert.match(region, /x, y, w, h = pixel_bounds\(ax, ay, bx, by\)/)
  assert.match(region, /x, y, w, h = pixel_bounds\(\*drag\[0\], \*drag\[1\]\)/)
  assert.match(region, /pad = 1 \/ scale\n\s+if w > 2 \* pad and h > 2 \* pad:\n\s+cr\.rectangle\(x \+ pad, y \+ pad, w - 2 \* pad, h - 2 \* pad\)/)
  assert.match(region, /cr\.set_line_width\(2 \/ scale\)/)
  assert.doesNotMatch(region, /fill_preserve\(\)/)
})

test("a missing layer shell is reported while the orb is still running", () => {
  const warning = "Linux Mini: GtkLayerShell 不可用，Wayland 浮球恢复时可能抢走截图窗口焦点。"
  assert.equal(linuxMiniLimitation(`Gtk-WARNING: unrelated\n${warning}\n`), warning)
  assert.equal(linuxMiniLimitation("Gtk-WARNING: something else"), null)
  const hostPath = [
    path.resolve(__dirname, "../src/mini/linux-mini.ts"),
    path.resolve(__dirname, "../../src/mini/linux-mini.ts"),
  ].find(candidate => fs.existsSync(candidate))
  if (!hostPath) throw new Error("linux-mini.ts not found")
  const host = fs.readFileSync(hostPath, "utf8").replace(/\r\n/g, "\n")
  assert.match(host, /child\.stderr\.on\("data", data => \{[\s\S]*linuxMiniLimitation\(detail\)[\s\S]*console\.warn\("\[mini\] " \+ line\)/)
  assert.doesNotMatch(host, /console\.warn\("\[mini\] " \+ detail/)
})
