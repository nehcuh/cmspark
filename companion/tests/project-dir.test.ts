import test from "node:test"
import assert from "node:assert/strict"
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import {
  ensureBuiltinProjectRoot,
  ensureProjectDir,
  resolveProjectBase,
  sanitizeProjectName,
  verifyUserProjectRoot,
  cmsparkProjectRoot,
  CMSPARK_PROJECT_DIRNAME,
} from "../src/capability/project-dir"

const root = fs.mkdtempSync(path.join(os.tmpdir(), "cmspark-project-dir-"))

// Windows directory junctions are the unprivileged equivalent of a directory
// symlink. lstat() still reports them as symbolic links, so the production
// no-follow guard is exercised on every platform.
function directoryLink(target: string, link: string): void {
  fs.symlinkSync(target, link, process.platform === "win32" ? "junction" : "dir")
}

test("sanitizeProjectName strips path separators and keeps CJK", () => {
  assert.equal(sanitizeProjectName("中国量子计算_report"), "中国量子计算_report")
  assert.ok(!sanitizeProjectName("a/b\\c").includes("/"))
  assert.ok(!sanitizeProjectName("a/b\\c").includes("\\"))
})

test("built-in root is ~/CMspark-project and Windows joins %USERPROFILE%", () => {
  assert.equal(cmsparkProjectRoot("/Users/alice"), path.join("/Users/alice", CMSPARK_PROJECT_DIRNAME))
  assert.equal(path.win32.join("C:\\Users\\alice", CMSPARK_PROJECT_DIRNAME), "C:\\Users\\alice\\CMspark-project")
})

test("resolution is explicit thread root, then user default, then built-in", () => {
  const home = path.join(root, "resolve-home")
  const explicit = path.join(root, "explicit")
  const selected = path.join(root, "selected")
  fs.mkdirSync(home, { recursive: true })
  fs.mkdirSync(explicit, { recursive: true })
  fs.mkdirSync(selected, { recursive: true, mode: 0o755 })
  const before = fs.statSync(selected).mode & 0o777
  const fromThread = resolveProjectBase({ workspaceRoot: explicit, defaultRoot: selected, home })
  assert.equal(fromThread.ok && fromThread.source, "workspace")
  const fromDefault = resolveProjectBase({ workspaceRoot: null, defaultRoot: selected, home })
  assert.equal(fromDefault.ok && fromDefault.path, fs.realpathSync(selected))
  assert.equal(fromDefault.ok && fromDefault.source, "default")
  const builtin = resolveProjectBase({ workspaceRoot: "  ", defaultRoot: null, home })
  assert.equal(builtin.ok && builtin.source, "builtin")
  assert.equal(builtin.ok && builtin.path, fs.realpathSync(path.join(home, CMSPARK_PROJECT_DIRNAME)))
  assert.equal(fs.statSync(selected).mode & 0o777, before)
  if (process.platform !== "win32") assert.equal(fs.statSync(cmsparkProjectRoot(home)).mode & 0o777, 0o700)
})

test("built-in root rejects a symlink and does not follow it", () => {
  const home = path.join(root, "symlink-home")
  const outside = path.join(root, "symlink-outside")
  fs.mkdirSync(home, { recursive: true })
  fs.mkdirSync(outside, { recursive: true })
  directoryLink(outside, cmsparkProjectRoot(home))
  const ensured = ensureBuiltinProjectRoot(home)
  assert.equal(ensured.ok, false)
  assert.match(ensured.ok ? "" : ensured.error, /symbolic link|default_sandbox_unavailable/)
  assert.equal(fs.lstatSync(cmsparkProjectRoot(home)).isSymbolicLink(), true)
})

test("user-selected root is not created or chmodded", () => {
  const missing = path.join(root, "missing-user-root")
  const selected = path.join(root, "user-root")
  fs.mkdirSync(selected, { mode: 0o755 })
  assert.equal(verifyUserProjectRoot(missing).ok, false)
  assert.equal(fs.existsSync(missing), false)
  const verified = verifyUserProjectRoot(selected)
  assert.equal(verified.ok, true)
  if (process.platform !== "win32") assert.equal(fs.statSync(selected).mode & 0o777, 0o755)
  directoryLink(selected, path.join(root, "user-link"))
  assert.equal(verifyUserProjectRoot(path.join(root, "user-link")).ok, false)
})

test("ensureProjectDir stays under the temp home built-in root when nothing is selected", () => {
  const home = path.join(root, "ensure-home")
  fs.mkdirSync(home, { recursive: true })
  const created = ensureProjectDir({ name: "report", workspaceRoot: null, defaultRoot: null, home, prefer: "home" })
  assert.equal(created.ok, true)
  if (!created.ok) return
  assert.equal(created.base, fs.realpathSync(cmsparkProjectRoot(home)))
  assert.ok(created.path.startsWith(created.base + path.sep))
})
