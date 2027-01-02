// Atomic file-write helpers.
//
// Used for config.json and per-thread JSON: a direct fs.writeFileSync overwrite leaves a
// TRUNCATED file if the process crashes / loses power mid-write, and the load side then
// silently falls back to defaults — wiping the user's api_key, trusted_domains, MCP servers,
// or an entire conversation with no signal (audit H3). Writing to a temp file and renaming
// is atomic on POSIX (rename(2) is atomic) and on Windows (MoveFileEx with REPLACE_EXISTING
// is atomic for same-volume renames), so a crash can leave either the OLD good file or the
// NEW complete file, never a torn one.
//
// Mode defaults to 0o600 (owner-only): these files hold secrets (llm.api_key) and private
// conversation history.

import * as fs from "fs"

const RENAME_RETRY_DELAYS_MS = [10, 20, 40, 80] as const

function renameAtomicSync(from: string, to: string, beforeReplace?: () => void): void {
  for (let retries = 0; ; retries++) {
    beforeReplace?.()
    try {
      fs.renameSync(from, to)
      return
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code
      if (process.platform !== "win32" || retries === RENAME_RETRY_DELAYS_MS.length ||
        (code !== "EPERM" && code !== "EACCES" && code !== "EBUSY")) throw err
      // Keep config/thread read-modify-write synchronous. Yield the OS thread
      // with 150 ms total scheduled waits, retrying only this same replacement.
      // Persistent refusals still fail; never unlink or overwrite the target.
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, RENAME_RETRY_DELAYS_MS[retries])
    }
  }
}

export function atomicWriteJSON(filePath: string, data: unknown, mode: number = 0o600): void {
  atomicWriteText(filePath, JSON.stringify(data, null, 2), mode)
}

export function atomicWriteText(filePath: string, contents: string, mode: number = 0o600, beforeReplace?: () => void): void {
  const tmp = `${filePath}.tmp-${beforeReplace ? globalThis.crypto.randomUUID() : process.pid}`
  fs.writeFileSync(tmp, contents, { mode, ...(beforeReplace ? { flag: "wx" } : {}) })
  try {
    renameAtomicSync(tmp, filePath, beforeReplace)
  } catch (err) {
    try { fs.unlinkSync(tmp) } catch { /* ignore */ }
    throw err
  }
  try { fs.chmodSync(filePath, mode) } catch { /* ignore */ }
}
