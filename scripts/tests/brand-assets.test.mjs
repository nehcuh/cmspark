import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"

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
