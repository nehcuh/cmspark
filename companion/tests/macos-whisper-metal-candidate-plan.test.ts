import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import test from "node:test"

// npm test runs the compiled file from companion/.test-dist/tests.
const companionRoot = path.join(__dirname, "..", "..")
const script = path.join(companionRoot, "scripts", "package-macos-whisper.py")
const repo = path.join(companionRoot, "..")

function plan(args: string[]) {
  return spawnSync("python3", [script, "/dev/null", ...args], {
    encoding: "utf8",
    env: { ...process.env, CMSPARK_WHISPER_PLAN_ONLY: "1" },
  })
}

function withoutExtendedPrefix(dir: string): string {
  if (dir.startsWith("\\\\?\\UNC\\")) return `\\\\${dir.slice(8)}`
  if (dir.startsWith("\\\\?\\")) return dir.slice(4)
  return dir
}

function canonicalDir(dir: string): string {
  // Windows TEMP is often an 8.3 path. The JS realpath keeps that short name,
  // while Python's resolved directory is the long path. Native realpath matches them.
  const resolved = fs.realpathSync.native(withoutExtendedPrefix(dir))
  const plain = withoutExtendedPrefix(resolved)
  return process.platform === "win32" ? plain.toLowerCase() : plain
}

test("the default plan stays the pinned CPU archive", () => {
  const result = plan(["arm64"])
  assert.equal(result.status, 0, result.stderr)
  const value = JSON.parse(result.stdout) as { metal: boolean; cmake_metal: string; libs: string[]; output: string }
  assert.equal(value.metal, false)
  assert.equal(value.cmake_metal, "OFF")
  assert.deepEqual(value.libs, ["libwhisper.1.dylib", "libggml.1.dylib", "libggml-cpu.1.dylib", "libggml-base.1.dylib"])
  assert.equal(value.output, path.join(repo, "companion/vendor/whisper/whisper-darwin-arm64-b5907.zip"))
})

test("the Metal candidate plan uses the requested outside directory", () => {
  const outsideDir = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), "cmspark-metal-plan-"))
  try {
    const outside = plan(["arm64", "metal-candidate", outsideDir])
    assert.equal(outside.status, 0, outside.stderr)
    const value = JSON.parse(outside.stdout) as { metal: boolean; cmake_metal: string; libs: string[]; output: string }
    assert.equal(value.metal, true)
    assert.equal(value.cmake_metal, "ON")
    assert.ok(value.libs.includes("libggml-metal.1.dylib"))
    const plannedName = "whisper-darwin-arm64-b5907-metal-candidate.zip"
    assert.equal(path.basename(value.output), plannedName)
    assert.equal(canonicalDir(path.dirname(value.output)), canonicalDir(outsideDir))
  } finally {
    fs.rmSync(outsideDir, { recursive: true, force: true })
  }
})

test("the Metal candidate plan rejects a repository output directory", () => {
  const inside = plan(["arm64", "metal-candidate", path.join(repo, "companion/vendor/whisper")])
  assert.notEqual(inside.status, 0)
  assert.match(inside.stderr ?? "", /outside the repository/)
})

const plannedName = "whisper-darwin-arm64-b5907-metal-candidate.zip"

test("an existing archive symlink cannot point into the repository", () => {
  const outsideDir = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), "cmspark-metal-plan-"))
  try {
    fs.symlinkSync(path.join(repo, "companion", "vendor", "whisper", plannedName), path.join(outsideDir, plannedName), "file")
    const result = plan(["arm64", "metal-candidate", outsideDir])
    assert.notEqual(result.status, 0)
    assert.match(result.stderr ?? "", /outside the repository/)
  } finally {
    fs.rmSync(outsideDir, { recursive: true, force: true })
  }
})

test("an existing archive symlink keeps the resolved outside directory", () => {
  const outsideDir = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), "cmspark-metal-plan-"))
  const targetDir = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), "cmspark-metal-plan-"))
  try {
    fs.symlinkSync(path.join(targetDir, plannedName), path.join(outsideDir, plannedName), "file")
    const result = plan(["arm64", "metal-candidate", outsideDir])
    assert.equal(result.status, 0, result.stderr)
    const value = JSON.parse(result.stdout) as { output: string }
    assert.equal(path.basename(value.output), plannedName)
    assert.equal(canonicalDir(path.dirname(value.output)), canonicalDir(targetDir))
  } finally {
    fs.rmSync(outsideDir, { recursive: true, force: true })
    fs.rmSync(targetDir, { recursive: true, force: true })
  }
})

test("the Metal candidate plan rejects x64", () => {
  const outsideDir = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), "cmspark-metal-plan-"))
  try {
    const intel = plan(["x64", "metal-candidate", outsideDir])
    assert.notEqual(intel.status, 0)
    assert.match(intel.stderr ?? "", /arm64 only/)
  } finally {
    fs.rmSync(outsideDir, { recursive: true, force: true })
  }
})
