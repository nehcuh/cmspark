import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { trayArtwork } from "../lib/brand-icon.mjs"

const read = path => readFileSync(new URL("../../" + path, import.meta.url))

test("every distributed Mini icon has the target pixel size", () => {
  for (const size of [16, 32, 48, 64, 128]) {
    const icon = read("chrome-extension/assets/icon" + size + ".png")
    assert.equal(icon.readUInt32BE(16), size)
    assert.equal(icon.readUInt32BE(20), size)
    assert.equal(icon[25], 6, "has alpha")
  }
  const png = read("companion/assets/cmspark.png")
  assert.equal(png.readUInt32BE(16), 256)
  assert.deepEqual(png, read("chrome-extension/assets/CMspark.iconset/icon_256x256.png"))
  const ico = read("companion/assets/cmspark.ico")
  assert.equal(ico.readUInt16LE(4), 7)
  assert.deepEqual(ico.subarray(ico.readUInt32LE(6 + 6 * 16 + 12)), png)
})

test("Mini tray badges match the native status shapes and all shipped ICO frames", () => {
  const mini = read("chrome-extension/assets/brand-mark.svg").toString().trim()
  const native = read("companion/src/tray/Tray.swift").toString().split("func makeStatusIcon(")[1].split("\n}")[0]
  const badges = [["green", "running"], ["red", "stopped"], ["yellow", "unknown"]]
  const pixels = new Set()
  for (const [scheme, status] of badges) {
    const svg = trayArtwork(mini, scheme)
    const badge = native.split("case ." + status + ":")[1].match(/badge = ##"(.+)"##/)[1]
    assert.equal(svg, mini.replace("</svg>", badge + "</svg>"))
    if (scheme === "red") assert.equal(badge.match(/<circle/g)?.length, 2)
    if (scheme === "green") assert.equal(badge.match(/<circle/g)?.length, 1)
    if (scheme === "yellow") assert.match(badge, /<path/)
    const base = "companion/assets/tray-icon-" + scheme
    const png = read(base + ".png")
    pixels.add(png.toString("base64"))
    const ico = read(base + ".ico")
    assert.equal(ico.readUInt16LE(4), 4)
    for (const [i, size] of [16, 24, 32, 48].entries()) {
      const header = 6 + 16*i
      const start = ico.readUInt32LE(header+12)
      const frame = ico.subarray(start, start+ico.readUInt32LE(header+8))
      assert.equal(ico[header], size)
      assert.equal(frame.readUInt32BE(16), size)
      assert.equal(frame.readUInt32BE(20), size)
      if (size === 32) assert.deepEqual(frame, png)
    }
  }
  assert.equal(pixels.size, badges.length)
  assert.throws(() => trayArtwork(mini, "unknown"))
})
