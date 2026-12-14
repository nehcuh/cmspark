// Build-only test fixture for the #723 two-frame acceptance. Imports discovery,
// never downloads desktop SDKs. Mirrors build-session-lock-holder-windows.mjs.
import fs from "node:fs"
import path from "node:path"
import { spawnSync } from "node:child_process"
import { fileURLToPath } from "node:url"
import { desktopWindowsToolchain } from "./build-desktop-windows.mjs"

export const twoframe723Basename = "twoframe-723.exe"
export function twoframe723CompilePlan({ cl, root, output }) {
  const p = path.win32
  return [cl, ["/nologo", "/std:c11", "/MT", "/DUNICODE", "/D_UNICODE",
    p.join(root, "tests/fixtures/win/twoframe-723.c"), "/link", "/MACHINE:X64",
    "user32.lib", "gdi32.lib", `/OUT:${p.join(output, twoframe723Basename)}`]]
}
function regular(file) {
  const value = fs.lstatSync(file)
  if (!value.isFile() || value.isSymbolicLink() || value.nlink !== 1) throw new Error("TWOFRAME_723_FILE")
  return value
}
export function buildTwoframe723Windows({ root, output }) {
  if (process.platform !== "win32" || process.arch !== "x64") throw new Error("TWOFRAME_723_REQUIRES_WINDOWS_X64")
  if (!path.isAbsolute(root) || !path.isAbsolute(output)) throw new Error("TWOFRAME_723_DIRECTORY")
  const dir = fs.lstatSync(output)
  if (!dir.isDirectory() || dir.isSymbolicLink()) throw new Error("TWOFRAME_723_DIRECTORY")
  regular(path.join(root, "tests/fixtures/win/twoframe-723.c"))
  const { cl, env } = desktopWindowsToolchain()
  const work = fs.mkdtempSync(path.join(output, "twoframe-723-build-"))
  try {
    const [binary, args] = twoframe723CompilePlan({ cl, root, output: work })
    const r = spawnSync(binary, args, { env, cwd: work, encoding: "utf8", timeout: 180_000, maxBuffer: 4 * 1024 * 1024 })
    if (r.error || r.status !== 0) {
      process.stderr.write(`${r.stdout || ""}${r.stderr || ""}`)
      throw new Error("TWOFRAME_723_BUILD_FAILED")
    }
    const compiled = path.join(work, twoframe723Basename)
    if (!regular(compiled).size) throw new Error("TWOFRAME_723_FILE")
    const target = path.join(output, twoframe723Basename)
    fs.copyFileSync(compiled, target, fs.constants.COPYFILE_EXCL)
    regular(target)
  } finally {
    fs.rmSync(work, { recursive: true, force: true })
  }
}
let direct = false
try { direct = !!process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url)) } catch { /* import is inert */ }
if (direct) {
  if (process.argv.length !== 3 || !path.isAbsolute(process.argv[2])) throw new Error("TWOFRAME_723_BUILD_ARGS")
  buildTwoframe723Windows({ root: path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."), output: process.argv[2] })
}
