// Propose-diff parse + workspace-contained apply (P3).
// Partial hunks are applied against existing file content — never truncate by
// writing only + lines (Pi REJECT 2026-08-13).

import * as fs from "fs"
import * as path from "path"
import { atomicWriteText } from "../io"
import { createHash } from "node:crypto"
import { isDeepStrictEqual } from "node:util"
import { readUnifiedHunk, validDiffPath } from "../code-review/diff"

export type ParsedDiffFile = {
  relPath: string
  hunk: string
  /** If set, write this body directly (new file or fully reconstructed). */
  newContent: string | null
  isNew: boolean
  isDelete: boolean
  /** Structured hunks for safe apply on existing files */
  hunks: DiffHunk[]
}

export type DiffHunk = {
  oldStart: number // 1-based
  oldCount: number
  newStart: number
  newCount: number
  lines: string[] // including leading + / - / space / \\
}

export function extractDiffText(handback: string): string | null {
  // The manager passes raw output, before framing. HTML and backticks in
  // patch lines are source bytes. A second patch must never disappear.
  const lines = String(handback || "").replace(/\r\n/g, "\n").split("\n")
  const fences = lines.flatMap((row, i) => /^```/.test(row) ? [i] : [])
  const header = (row: string) => /^(?:diff --git |--- )/.test(row)
  if (!fences.length) return lines.some(header) ? lines.join("\n") : null
  const [start, end] = fences
  if (fences.length !== 2 || !/^```(?:diff|patch)[ \t]*$/i.test(lines[start]) ||
      !/^```[ \t]*$/.test(lines[end]) ||
      lines.some((row, i) => (i < start || i > end) && header(row))) return null
  const patch = lines.slice(start + 1, end)
  return patch.some(header) ? patch.join("\n") : null
}

const offset = (start: number, count: number) => count ? start - 1 : start

/** Git headers are optional in ACP handbacks. Drop the whole patch on an
 * incomplete file, path disagreement, duplicate target or unsupported mode. */
export function parseUnifiedDiff(diffText: string): ParsedDiffFile[] {
  if (Buffer.byteLength(diffText) > 4 * 1024 * 1024 || diffText.includes("\0")) return []
  const rows = diffText.replace(/\r\n/g, "\n").split("\n")
  const files: ParsedDiffFile[] = []
  const seen = new Set<string>()
  let i = 0
  while (i < rows.length) {
    if (rows[i] === "") { i++; continue }
    const begin = i
    const git = /^diff --git a\/(.+) b\/(.+)$/.exec(rows[i])
    if (git) {
      i++
      while (/^(?:index [0-9a-f]+\.\.[0-9a-f]+(?: 100[0-7]{3})?|(?:new|deleted) file mode 100[0-7]{3})$/.test(rows[i] || "")) i++
    }
    const old = /^--- (.+)$/.exec(rows[i++] || "")?.[1]
    const next = /^\+\+\+ (.+)$/.exec(rows[i++] || "")?.[1]
    if (!old || !next || files.length >= 128) return []
    const isNew = old === "/dev/null", isDelete = next === "/dev/null"
    const from = old.replace(/^a\//, ""), to = next.replace(/^b\//, "")
    const relPath = isDelete ? from : to
    if (!validDiffPath(relPath) || relPath.includes(":") || (!isNew && from !== relPath) ||
        git && (git[1] !== relPath || git[2] !== relPath)) return []
    const key = relPath.normalize("NFC").toLowerCase()
    if (seen.has(key)) return []
    seen.add(key)
    const hunks: DiffHunk[] = []
    let oldEnd = 0, newEnd = 0
    while (rows[i]?.startsWith("@@")) {
      const h = readUnifiedHunk(rows, i)
      if (!h || isNew && h.oldCount || isDelete && h.newCount) return []
      const oldAt = offset(h.oldStart, h.oldCount), newAt = offset(h.newStart, h.newCount)
      if (oldAt < oldEnd || oldAt - oldEnd !== newAt - newEnd) return []
      oldEnd = oldAt + h.oldCount
      newEnd = newAt + h.newCount
      hunks.push(h)
      i += 1 + h.lines.length
    }
    if (!hunks.some(h => h.lines.some(line => /^[+-]/.test(line)))) return []
    const newContent = isNew ? applyHunksToLines([], hunks) : null
    if (isNew && newContent === null) return []
    files.push({ relPath, hunk: rows.slice(begin, i).join("\n") + "\n", isNew, isDelete, hunks, newContent })
  }
  return files
}

export function applyHunksToLines(original: string[], hunks: DiffHunk[], terminated = true, eol = "\n"): string | null {
  const lines: string[] = []
  let cursor = 0, finalNewline = false
  const copyOriginal = () => {
    lines.push(original[cursor++])
    finalNewline = cursor < original.length || terminated
  }
  for (const h of hunks) {
    const at = offset(h.oldStart, h.oldCount)
    if (at < cursor || at + h.oldCount > original.length) return null
    while (cursor < at) copyOriginal()
    if (lines.length !== offset(h.newStart, h.newCount)) return null
    for (let i = 0; i < h.lines.length; i++) {
      const raw = h.lines[i], tag = raw[0], text = raw.slice(1)
      const noEol = h.lines[i + 1]?.startsWith("\\")
      if (tag !== "+") {
        if (original[cursor++] !== text || noEol && (cursor !== original.length || terminated)) return null
      }
      if (tag !== "-") {
        lines.push(text)
        if (noEol && (h !== hunks.at(-1) || i + 2 !== h.lines.length || cursor !== original.length)) return null
        finalNewline = !noEol && (tag === "+" || cursor < original.length || terminated)
      }
      if (noEol) i++
    }
  }
  while (cursor < original.length) copyOriginal()
  return lines.join(eol) + (lines.length && finalNewline ? eol : "")
}

export type ApplyResult = {
  ok: boolean
  applied: string[]
  skipped: Array<{ path: string; reason: string }>
  error?: string
}

type Candidate = Omit<ParsedDiffFile, "hunks"> & { hunks?: DiffHunk[] }
type Target = { file: ParsedDiffFile; path: string; before: string; mode: number; body: string }
type Prepared = { ok: true; root: string; targets: Target[]; snapshot: string; skipped: ApplyResult["skipped"] } |
  { ok: false; failure: ApplyResult }

function refusal(rel: string, reason: string): Prepared {
  return { ok: false, failure: { ok: false, error: reason, applied: [], skipped: [{ path: rel, reason }] } }
}

function inspect(root: string, file: ParsedDiffFile, budget: { left: number }): Target {
  const parts = file.relPath.split("/")
  const target = path.join(root, ...parts)
  const absent = () => {
    if (!file.isNew) throw Error("missing_target")
    return { file, path: target, before: "absent", mode: 0o644, body: file.newContent! }
  }
  let dir = root
  for (const segment of parts.slice(0, -1)) {
    dir = path.join(dir, segment)
    const parent = fs.lstatSync(dir, { throwIfNoEntry: false })
    if (!parent) return absent()
    if (!parent.isDirectory() || parent.isSymbolicLink() || fs.realpathSync(dir) !== dir) throw Error("invalid_parent")
  }
  const stat = fs.lstatSync(target, { bigint: true, throwIfNoEntry: false })
  if (!stat) return absent()
  if (file.isNew) throw Error("target_exists")
  if (!stat.isFile() || stat.isSymbolicLink() || fs.realpathSync(target) !== target) throw Error("invalid_target")
  if (stat.size > 8n * 1024n * 1024n || (budget.left -= Number(stat.size)) < 0) throw Error("patch_too_large")
  const bytes = fs.readFileSync(target), content = bytes.toString("utf8")
  if (content.includes("\0") || !Buffer.from(content).equals(bytes) || /\r(?!\n)/.test(content)) throw Error("unsupported_text")
  const eol = content.includes("\r\n") ? "\r\n" : "\n"
  if (eol === "\r\n" && /(^|[^\r])\n/.test(content)) throw Error("mixed_line_endings")
  const lines = content.split(eol)
  if (lines.at(-1) === "") lines.pop()
  const body = applyHunksToLines(lines, file.hunks, content.endsWith("\n"), eol)
  if (body === null || file.isDelete && body !== "") throw Error("hunk_context_mismatch")
  const hash = createHash("sha256").update(bytes).digest("hex")
  const before = [stat.dev, stat.ino, stat.ctimeNs, stat.mtimeNs, stat.mode, hash].join(":")
  return { file, path: target, before, mode: Number(stat.mode & 0o777n), body }
}

/** The approval and writer run the same read-only preflight. No file bodies,
 * mtimes or digests are exposed to the model or stored in the transcript. */
function prepare(workspace: string, files: Candidate[], allowDelete: boolean): Prepared {
  let rel = ""
  const skipped: ApplyResult["skipped"] = []
  try {
    const root = fs.realpathSync(workspace)
    const base = fs.statSync(root, { bigint: true })
    if (!base.isDirectory() || !files.length || files.length > 128) return refusal("", "invalid_patch")
    const budget = { left: 32 * 1024 * 1024 }, targets: Target[] = []
    const paths = new Set<string>()
    for (const draft of files) {
      rel = draft.relPath
      if (!validDiffPath(rel) || rel.includes(":")) return refusal(rel, "path_escape")
      const parsed = parseUnifiedDiff(draft.hunk)
      const file = parsed[0]
      if (parsed.length !== 1 || file.relPath !== rel || file.isNew !== draft.isNew || file.isDelete !== draft.isDelete ||
          file.newContent !== draft.newContent || draft.hunks && !isDeepStrictEqual(file.hunks, draft.hunks)) return refusal(rel, "patch_changed")
      const key = rel.normalize("NFC").toLowerCase()
      if ([...paths].some(p => p === key || p.startsWith(key + "/") || key.startsWith(p + "/"))) return refusal(rel, "duplicate_target")
      paths.add(key)
      if (file.isDelete && !allowDelete) { skipped.push({ path: rel, reason: "delete_not_allowed" }); continue }
      targets.push(inspect(root, file, budget))
    }
    if (!targets.length) return refusal(rel, "delete_not_allowed")
    const snapshot = JSON.stringify([root, String(base.dev), String(base.ino), String(base.birthtimeNs), targets.map(t => [t.path, t.before, t.file.hunk])])
    return { ok: true, root, targets, skipped, snapshot }
  } catch (e) {
    return refusal(rel, e instanceof Error && /^[a-z_]+$/.test(e.message) ? e.message : "target_unavailable")
  }
}

export function patchSnapshot(workspace: string, files: Candidate[], allowDelete: boolean) {
  const plan = prepare(workspace, files, allowDelete)
  return plan.ok ? plan.snapshot : undefined
}

export function applyParsedDiffs(workspaceRoot: string, files: Candidate[],
  opts: { allowDelete?: boolean; snapshot?: string } = {}): ApplyResult {
  const plan = prepare(workspaceRoot, files, opts.allowDelete === true)
  if (!plan.ok) return plan.failure
  if (opts.snapshot !== undefined && opts.snapshot !== plan.snapshot)
    return { ok: false, applied: [], skipped: [], error: "patch_changed" }
  const applied: string[] = [], { skipped, root } = plan
  for (const [i, target] of plan.targets.entries()) {
    const { file } = target
    const check = () => {
      if (fs.realpathSync(root) !== root || inspect(root, file, { left: 8 * 1024 * 1024 }).before !== target.before)
        throw Error("patch_changed")
    }
    try {
      check()
      if (file.isDelete) fs.unlinkSync(target.path)
      else if (file.isNew) {
        let dir = root
        for (const segment of file.relPath.split("/").slice(0, -1)) {
          dir = path.join(dir, segment)
          if (!fs.lstatSync(dir, { throwIfNoEntry: false })) fs.mkdirSync(dir)
          if (!fs.lstatSync(dir).isDirectory() || fs.realpathSync(dir) !== dir) throw Error("invalid_parent")
        }
        fs.writeFileSync(target.path, target.body, { flag: "wx", mode: target.mode })
      } else atomicWriteText(target.path, target.body, target.mode, check)
      applied.push(file.relPath)
    } catch {
      skipped.push({ path: file.relPath, reason: "target_changed_or_unavailable" })
      for (const rest of plan.targets.slice(i + 1)) skipped.push({ path: rest.file.relPath, reason: "not_attempted" })
      return { ok: false, applied, skipped, error: "写入期间文件发生变化或不可用，已停止。请核对已应用的文件。" }
    }
  }
  return { ok: true, applied, skipped }
}

export function summarizeDiffFiles(files: ParsedDiffFile[]): string {
  if (!files.length) return "（未解析到可应用的 diff 文件）"
  return files
    .map((f) => {
      const tag = f.isDelete ? "D" : f.isNew ? "A" : "M"
      const note =
        !f.isNew && !f.isDelete && f.hunks.length === 0
          ? " （无 hunk）"
          : ""
      return `- ${tag} \`${f.relPath}\`${note}`
    })
    .join("\n")
}
