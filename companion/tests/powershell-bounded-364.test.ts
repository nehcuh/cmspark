/** #364: window enumeration must not read every title before the image path matches. */
import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"

test("window enumeration reads a title only after the image path matches, and the read cannot wait forever", () => {
  const root = path.resolve(__dirname, "../../src/host-use/win/scripts")
  const windows = fs.readFileSync(path.join(root, "computer-windows.ps1"), "utf8")
  const capture = fs.readFileSync(path.join(root, "computer-capture.ps1"), "utf8")
  assert.equal(windows.includes("GetWindowText"), false)
  assert.equal(capture.includes("GetWindowText"), false)
  assert.equal(windows.includes("SMTO_ABORTIFHUNG"), true)
  assert.equal(capture.includes("SMTO_ABORTIFHUNG"), true)
  const loop = windows.slice(windows.indexOf('if ($ExePath -ne "")'))
  const exe = loop.indexOf("Get-ExePath")
  const title = loop.indexOf("Get-WindowInfo")
  assert.ok(exe >= 0 && title > exe)
})
