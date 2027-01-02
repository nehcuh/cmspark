/** #465 strict, bounded text unified-diff reader. Syntax is not host coverage. */
export interface DiffLine { text: string; old_line: number | null; new_line: number | null }
export interface DiffFile { old_path: string | null; new_path: string | null; lines: DiffLine[] }

export function validDiffPath(value: string): boolean {
  return value.length > 0 && value.length <= 8192 && !/[\x00-\x1f\x7f-\x9f\\"]/u.test(value)
    && !value.startsWith("/") && !value.split("/").some(part => !part || part === "." || part === "..")
}

/** Consume exactly one hunk, shared with ACP. A terminal event alone does
 * not imply that both sides of a patch were received in full. */
export function readUnifiedHunk(rows: string[], start: number) {
  const header = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(?:.*)$/.exec(rows[start])
  if (!header) return
  const oldStart = Number(header[1]), oldCount = Number(header[2] ?? 1)
  const newStart = Number(header[3]), newCount = Number(header[4] ?? 1)
  if (![oldStart, newStart, oldCount, newCount, oldStart + oldCount, newStart + newCount].every(Number.isSafeInteger) ||
      !oldCount && !newCount || oldCount > 65536 || newCount > 65536 ||
      oldCount && !oldStart || newCount && !newStart) return
  let i = start + 1, oldLeft = oldCount, newLeft = newCount
  while (oldLeft || newLeft) {
    const row = rows[i++]
    if (!row || ![" ", "+", "-"].includes(row[0])) return
    if (row[0] !== "+" && --oldLeft < 0 || row[0] !== "-" && --newLeft < 0) return
    if (rows[i] === "\\ No newline at end of file") i++
  }
  return { oldStart, oldCount, newStart, newCount, lines: rows.slice(start + 1, i) }
}

export function parseUnifiedDiff(text: string): DiffFile[] {
  function fail(): never { throw new Error("UNSUPPORTED_OR_INCOMPLETE_UNIFIED_DIFF") }
  if (Buffer.byteLength(text, "utf8") > 65536) throw new Error("CODE_REVIEW_CAPACITY")
  const rows = text.split("\n")
  if (rows.at(-1) === "") rows.pop()
  let i = 0
  const files: DiffFile[] = []
  while (i < rows.length) {
    const header = /^diff --git a\/(.+) b\/(.+)$/.exec(rows[i++])
    if (!header || !validDiffPath(header[1]) || !validDiffPath(header[2]) || files.length >= 128) fail()
    // Explicit text renames bind both metadata paths to the same header; copy,
    // binary, mode-only, pure rename and quoted names remain unsupported.
    const renamed = header[1] !== header[2]
    if (renamed) {
      if (!/^similarity index (?:100|[1-9]?\d)%$/.test(rows[i++] || "")
        || rows[i++] !== `rename from ${header[1]}` || rows[i++] !== `rename to ${header[2]}`) fail()
      if (/^index [0-9a-f]+\.\.[0-9a-f]+(?: [0-7]{6})?$/.test(rows[i] || "")) i++
    } else {
      while (/^(index [0-9a-f]+\.\.[0-9a-f]+(?: [0-7]{6})?|(?:new|deleted) file mode [0-7]{6})$/.test(rows[i] || "")) i++
    }
    const old = rows[i++], next = rows[i++]
    if (old !== `--- a/${header[1]}` && old !== "--- /dev/null") fail()
    if (next !== `+++ b/${header[2]}` && next !== "+++ /dev/null") fail()
    if (renamed && (old === "--- /dev/null" || next === "+++ /dev/null")) fail()
    const file: DiffFile = { old_path: old === "--- /dev/null" ? null : header[1], new_path: next === "+++ /dev/null" ? null : header[2], lines: [] }
    if (!file.old_path && !file.new_path) fail()
    if (files.some(item => file.old_path !== null && item.old_path === file.old_path
      || file.new_path !== null && item.new_path === file.new_path)) fail()
    let previousOldEnd = -1, previousNewEnd = -1, hunks = 0
    while (i < rows.length && !rows[i].startsWith("diff --git ")) {
      const parsed = readUnifiedHunk(rows, i)
      if (!parsed || parsed.oldStart < previousOldEnd || parsed.newStart < previousNewEnd ||
          (!file.old_path && parsed.oldCount) || (!file.new_path && parsed.newCount)) fail()
      let oldLine = parsed.oldStart, newLine = parsed.newStart
      for (const row of parsed.lines) {
        if (row.startsWith("\\")) continue
        file.lines.push({ text: row.slice(1), old_line: row[0] !== "+" ? oldLine++ : null,
          new_line: row[0] !== "-" ? newLine++ : null })
      }
      i += 1 + parsed.lines.length
      previousOldEnd = oldLine; previousNewEnd = newLine; hunks++
    }
    if (!hunks || !file.lines.some(line => line.old_line === null || line.new_line === null)) fail()
    files.push(file)
  }
  if (!files.length) fail()
  return files
}
