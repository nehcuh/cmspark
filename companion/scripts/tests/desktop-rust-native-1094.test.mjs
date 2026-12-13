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
function build(t, args, platform = "darwin", failCargo = false) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "cmspark-rust-build-")))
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
    Object.defineProperty(process, "platform", { value: ${JSON.stringify(platform)} })
    child.spawnSync = (bin, args) => {
      fs.appendFileSync("calls", JSON.stringify([bin, ...args]) + "\\n")
      if (bin === "cargo") {
        if (${failCargo}) return { status: 17 }
        const target = args[args.indexOf("--target-dir") + 1]
        fs.writeFileSync(path.join(target, "release/cmspark-native"), "rust", { mode: 0o755 })
      } else if (bin === "/usr/bin/codesign") {
        fs.appendFileSync(args.at(-1), "-signed")
      } else {
        fs.writeFileSync(args.at(-1), path.basename(bin))
      }
      return { status: 0 }
    }
    syncBuiltinESMExports()
  `)
  const result = spawnSync(process.execPath, ["--import", "./mock.mjs", "companion/scripts/build-desktop-native.mjs", ...args], {
    cwd: root, encoding: "utf8"
  })
  const calls = fs.existsSync(path.join(root, "calls"))
    ? fs.readFileSync(path.join(root, "calls"), "utf8").trim().split("\n").map(line => JSON.parse(line))
    : []
  return { root, dest, calls, result }
}

test("the Rust desktop is opt-in and both macOS hosts sign before hashing", t => {
  for (const rust of [false, true]) {
    const { root, dest, calls, result } = build(t, rust ? ["--rust-desktop"] : [])
    assert.equal(result.status, 0, result.stderr)
    assert.deepEqual(calls.map(call => call[0]), ["/usr/bin/clang", rust ? "cargo" : "/usr/bin/swiftc", "/usr/bin/codesign", "/usr/bin/codesign"])
    if (rust) {
      const crate = path.join(root, "rust/desktop")
      // The optional integrated tray client must not start a second native runtime.
      assert.deepEqual(calls[1], ["cargo", "build", "--release", "--locked", "--no-default-features", "--bin", "cmspark-native",
        "--manifest-path", path.join(crate, "Cargo.toml"), "--target-dir", path.join(crate, "target")])
      assert.equal(fs.readFileSync(path.join(crate, "target/release/cmspark-native"), "utf8"), "rust")
    }
    assert.equal(fs.readFileSync(path.join(dest, "cmspark-desktop"), "utf8"), rust ? "rust-signed" : "swiftc-signed")
    assert.equal(fs.readFileSync(path.join(dest, "desktop-launcher.node"), "utf8"), "clang-signed")
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dest, "integrity.json"))), desktopIntegrity(dest, "darwin"))
  }
})

test("Rust rejects non-macOS and acceptance builds before creating the destination", t => {
  for (const [platform, flags, error] of [
    ["darwin", ["--test-fixtures"], /DESKTOP_RUST_FIXTURES_UNSUPPORTED/],
    ["win32", [], /DESKTOP_RUST_MACOS_ONLY/],
    ["linux", [], /DESKTOP_RUST_MACOS_ONLY/],
  ]) {
    const { dest, result, calls } = build(t, ["--rust-desktop", ...flags], platform)
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, error)
    assert.deepEqual(calls, [])
    assert.ok(!fs.existsSync(dest))
  }
})

test("failed Rust compilation cannot fall back to Swift or mint an integrity manifest", t => {
  const { dest, calls, result } = build(t, ["--rust-desktop"], "darwin", true)
  assert.equal(result.status, 17, result.stderr)
  assert.deepEqual(calls.map(call => call[0]), ["/usr/bin/clang", "cargo"])
  assert.ok(!fs.existsSync(path.join(dest, "integrity.json")))
})

test("package and tray agree on the Rust switch and refuse non-Mac hosts or targets", { skip: process.platform === "win32" }, t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cmspark-package-rust-"))
  t.after(() => fs.rmSync(root, { force: true, recursive: true }))
  const bin = path.join(root, "bin")
  for (const dir of ["scripts", "companion/src/tray", "companion/dist/host-scripts", "bin"]) {
    fs.mkdirSync(path.join(root, dir), { recursive: true })
  }
  for (const file of ["scripts/package.sh", "companion/src/tray/build-tray.sh", ".nvmrc"]) {
    fs.copyFileSync(new URL("../../../" + file, import.meta.url), path.join(root, file))
  }
  for (const file of ["scripts/release-guard.sh", "scripts/win-vendor-bins.sh", "companion/dist/cmspark-host", "companion/dist/host-scripts/test.scpt"]) {
    fs.writeFileSync(path.join(root, file), "")
  }
  // Stop at the desktop command. Both shell scripts run as shipped, all build tools are inert.
  function stub(name, script) {
    fs.writeFileSync(path.join(bin, name), "#!/bin/bash\n" + script + "\n", { mode: 0o755 })
  }
  stub("uname", 'if [[ $1 == -s ]]; then echo "$TEST_HOST"; else echo arm64; fi')
  stub("npm", "exit 0")
  stub("xcrun", "exit 0")
  stub("swiftc", 'echo "$*" > "$TEST_ROOT/flags"; while (($#)); do if [[ $1 == -o ]]; then touch "$2"; fi; shift; done')
  stub("node", 'if [[ $1 == scripts/build-desktop-native.mjs ]]; then echo "$*" > "$TEST_ROOT/call"; exit 42; fi')
  for (const [flag, host, platform, ok] of [
    ["", "Darwin", "macos-arm64", true],
    ["1", "Darwin", "macos-arm64", true],
    ["0", "Darwin", "macos-arm64", true],
    ["1", "Darwin", "windows-x64", false],
    ["1", "Linux", "macos-arm64", false],
  ]) {
    const call = path.join(root, "call")
    const flags = path.join(root, "flags")
    for (const output of [call, flags]) fs.rmSync(output, { force: true })
    const result = spawnSync("bash", ["scripts/package.sh", platform], {
      cwd: root, encoding: "utf8",
      env: {
        PATH: bin + path.delimiter + process.env.PATH, TEST_HOST: host, TEST_ROOT: root,
        CMSPARK_SKIP_EXTENSION_BUILD: "1", CMSPARK_RUST_DESKTOP: flag,
      }
    })
    if (ok) {
      assert.equal(result.status, 42, result.stderr)
      const rust = flag === "1"
      assert.equal(fs.readFileSync(call, "utf8").trim(), "scripts/build-desktop-native.mjs --target=" + platform + (rust ? " --rust-desktop" : ""))
      assert.equal(fs.readFileSync(flags, "utf8").includes("-D CMSPARK_RUST_DESKTOP"), rust)
    } else {
      assert.equal(result.status, 1)
      assert.match(result.stderr, /requires a macOS host and target/)
      assert.ok(!fs.existsSync(call) && !fs.existsSync(flags))
    }
  }
})
