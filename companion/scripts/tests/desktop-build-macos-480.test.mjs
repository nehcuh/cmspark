import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import test from "node:test"
import { desktopIntegrity } from "../desktop-artifacts.mjs"
import { DESKTOP_ASSET_NAMES } from "../desktop-assets.mjs"

// Exercise the real CLI, method table, copy and hash chain in a disposable checkout.
// Stub only external compilers, signing, headers and vendor assets.
function build(t, failSwift = false) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "cmspark-swift-build-")))
  t.after(() => fs.rmSync(root, { force: true, recursive: true }))
  const scripts = path.join(root, "companion/scripts")
  const desktop = path.join(root, "companion/src/desktop")
  const dest = path.join(root, "companion/dist/desktop-native")
  fs.mkdirSync(scripts, { recursive: true })
  fs.mkdirSync(path.join(desktop, "native"), { recursive: true })
  for (const name of ["build-desktop-native", "desktop-mcp-fixture", "desktop-terminal-fixture", "desktop-artifacts"]) {
    fs.copyFileSync(new URL("../" + name + ".mjs", import.meta.url), path.join(scripts, name + ".mjs"))
  }
  fs.copyFileSync(new URL("../../src/desktop/capabilities.ts", import.meta.url), path.join(desktop, "capabilities.ts"))
  fs.writeFileSync(path.join(desktop, "native/DesktopHost.swift"), "inert")
  fs.writeFileSync(path.join(scripts, "build-desktop-windows.mjs"), "export function prepareDesktopNodeHeaders() { return 'headers' }")
  fs.writeFileSync(path.join(scripts, "desktop-assets.mjs"), `
    import fs from "node:fs"
    import path from "node:path"
    export const DESKTOP_ASSET_NAMES = ${JSON.stringify(DESKTOP_ASSET_NAMES)}
    export function copyDesktopAssets(_, dest) {
      for (const name of DESKTOP_ASSET_NAMES) fs.writeFileSync(path.join(dest, name), name)
    }
  `)
  const mock = path.join(root, "mock.mjs")
  fs.writeFileSync(mock, `
    import fs from "node:fs"
    import path from "node:path"
    import child from "node:child_process"
    import { syncBuiltinESMExports } from "node:module"
    Object.defineProperty(process, "platform", { value: "darwin" })
    child.spawnSync = (bin, args) => {
      fs.appendFileSync("calls", JSON.stringify([bin, ...args]) + "\\n")
      if (bin === "/usr/bin/swiftc" && ${failSwift}) return { status: 17 }
      if (bin === "/usr/bin/codesign") {
        fs.appendFileSync(args.at(-1), "-signed")
      } else {
        fs.writeFileSync(args.at(-1), path.basename(bin))
      }
      return { status: 0 }
    }
    syncBuiltinESMExports()
  `)
  const result = spawnSync(process.execPath, ["--import", "./mock.mjs", "companion/scripts/build-desktop-native.mjs"], {
    cwd: root, encoding: "utf8"
  })
  const calls = fs.existsSync(path.join(root, "calls"))
    ? fs.readFileSync(path.join(root, "calls"), "utf8").trim().split("\n").map(line => JSON.parse(line))
    : []
  return { dest, calls, result }
}

test("macOS signs the Swift desktop and launcher before hashing both files", t => {
  const { dest, calls, result } = build(t)
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(calls.map(call => call[0]), ["/usr/bin/clang", "/usr/bin/swiftc", "/usr/bin/codesign", "/usr/bin/codesign"])
  assert.equal(fs.readFileSync(path.join(dest, "cmspark-desktop"), "utf8"), "swiftc-signed")
  assert.equal(fs.readFileSync(path.join(dest, "desktop-launcher.node"), "utf8"), "clang-signed")
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dest, "integrity.json"))), desktopIntegrity(dest, "darwin"))
})

test("failed Swift compilation cannot mint an integrity manifest", t => {
  const { dest, calls, result } = build(t, true)
  assert.equal(result.status, 17, result.stderr)
  assert.deepEqual(calls.map(call => call[0]), ["/usr/bin/clang", "/usr/bin/swiftc"])
  assert.ok(!fs.existsSync(path.join(dest, "integrity.json")))
})
