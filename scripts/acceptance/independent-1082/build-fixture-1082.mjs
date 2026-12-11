// Build-only for the independent non-author acceptance of PR #1082 (#723).
// Compiles fixture-1082.c twice (target page, foreign notice board) with the
// toolchain discovery of the verified product worktree. Imports only; it never
// downloads desktop SDKs and it launches nothing that was built.
import fs from "node:fs"
import path from "node:path"
import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { fileURLToPath, pathToFileURL } from "node:url"

export const TARGET_BASENAME = "ledger-page-1082.exe"
export const FOREIGN_BASENAME = "notice-board-1082.exe"
const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROLES = [["target", TARGET_BASENAME, []], ["foreign", FOREIGN_BASENAME, ["/DIND1082_ROLE_FOREIGN"]]]

export function compilePlan1082({ cl, source, output, defines }) {
  const p = path.win32
  return [cl, ["/nologo", "/std:c11", "/MT", "/DUNICODE", "/D_UNICODE", ...defines,
    p.join(source), "/link", "/MACHINE:X64", "user32.lib", "gdi32.lib", `/OUT:${p.join(output)}`]]
}

function regular(file) {
  const value = fs.lstatSync(file)
  if (!value.isFile() || value.isSymbolicLink() || value.nlink !== 1) throw new Error("IND1082_FILE")
  return value
}
function digest(file) {
  return createHash("sha256").update(fs.readFileSync(file)).digest("hex")
}

/** @returns {{ target: {basename, sha256, bytes}, foreign: {...}, compiler: string, sourceSha256: string }} */
export async function buildFixture1082({ productCompanionRoot, output }) {
  if (process.platform !== "win32" || process.arch !== "x64") throw new Error("IND1082_REQUIRES_WINDOWS_X64")
  if (!path.isAbsolute(productCompanionRoot) || !path.isAbsolute(output)) throw new Error("IND1082_DIRECTORY")
  const dir = fs.lstatSync(output)
  if (!dir.isDirectory() || dir.isSymbolicLink()) throw new Error("IND1082_DIRECTORY")
  const source = path.join(HERE, "fixture-1082.c")
  regular(source)
  // The product's own discovery (vswhere -> cl + INCLUDE/LIB env). Import only.
  const discovery = await import(pathToFileURL(path.join(productCompanionRoot, "scripts", "build-desktop-windows.mjs")).href)
  const { cl, env } = discovery.desktopWindowsToolchain()
  const work = fs.mkdtempSync(path.join(output, "fixture-build-"))
  const built = {}
  try {
    for (const [role, basename, defines] of ROLES) {
      const compiled = path.join(work, basename)
      const [binary, args] = compilePlan1082({ cl, source, output: compiled, defines })
      const r = spawnSync(binary, args, { env, cwd: work, encoding: "utf8", timeout: 180_000, maxBuffer: 4 * 1024 * 1024 })
      if (r.error || r.status !== 0 || !fs.existsSync(compiled)) {
        // Compiler text is not a receipt field: only the C-error codes are kept.
        const codes = [...`${r.stdout || ""}${r.stderr || ""}`.matchAll(/\b(error|warning) (C\d+|LNK\d+)\b/g)].map(m => `${m[1]} ${m[2]}`)
        throw Object.assign(new Error("IND1082_BUILD_FAILED_" + role.toUpperCase()), { codes: [...new Set(codes)] })
      }
      const target = path.join(output, basename)
      fs.copyFileSync(compiled, target, fs.constants.COPYFILE_EXCL)
      const value = regular(target)
      built[role] = { basename, sha256: digest(target), bytes: value.size }
    }
  } finally {
    fs.rmSync(work, { recursive: true, force: true })
  }
  return { ...built, compiler: path.win32.basename(String(cl)), sourceSha256: digest(source) }
}

let direct = false
try { direct = !!process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url)) } catch { /* import is inert */ }
if (direct) {
  try {
    if (process.argv.length !== 4) throw new Error("IND1082_BUILD_ARGS")
    const out = await buildFixture1082({ productCompanionRoot: path.resolve(process.argv[2]), output: path.resolve(process.argv[3]) })
    process.stdout.write(JSON.stringify(out) + "\n")
  } catch (error) {
    process.stdout.write(JSON.stringify({ ok: false, code: /^IND1082_[A-Z_]+$/.test(String(error?.message || "")) ? String(error.message) : "IND1082_BUILD_FAILED", compilerCodes: Array.isArray(error?.codes) ? error.codes : [] }) + "\n")
    process.exitCode = 1
  }
}
