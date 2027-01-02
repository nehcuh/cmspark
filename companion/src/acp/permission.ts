// ACP permissions describe an external program's request, not an OS sandbox.
// Only a current, unambiguous, one-file read can reach the human approval surface.
import * as fs from "node:fs"
import * as path from "node:path"
import { isPathInsideWorkspace } from "./workspace-bind"

type Row = Record<string, unknown>
export function isAcpObject(value: unknown): value is Row {
  return !!value && typeof value === "object" && !Array.isArray(value)
}
export function acpIdentifier(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 512 &&
    value.trim() === value && !/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/.test(value)
}

function options(value: unknown) {
  if (!Array.isArray(value) || value.length > 16) return
  const ids = new Set<string>()
  let allow: string | undefined, deny: string | undefined
  for (const row of value) {
    if (!isAcpObject(row) || !acpIdentifier(row.optionId) || ids.has(row.optionId) ||
        Object.keys(row).some(k => !["optionId", "name", "kind", "_meta"].includes(k))) return
    ids.add(row.optionId)
    switch (row.kind) {
      case "allow_once":
        if (allow || /always|persist|remember|reject|deny/i.test(row.optionId)) return
        allow = row.optionId
        break
      case "reject_once":
        if (deny || /always|persist|remember|allow|approve/i.test(row.optionId)) return
        deny = row.optionId
        break
      case "allow_always":
      case "reject_always":
        break // Never turn a single confirmation into lasting trust.
      default: return
    }
  }
  if (allow) return { allow, deny }
}

type Scope = {
  read: boolean
  invalid: boolean
  target?: string
  description?: string
  status?: string
}

function merge(scope: Scope, call: Row, cwd: string) {
  const next = { ...scope }
  function target(p: unknown) {
    if (!acpIdentifier(p) || p.split(/[\\/]/).includes("..") || /[*?]/.test(p) ||
        process.platform === "win32" && /:/.test(p.replace(/^[a-z]:[\\/]/i, ""))) {
      next.invalid = true
      return
    }
    const absolute = path.resolve(cwd, p)
    if (next.target && next.target !== absolute) next.invalid = true
    next.target = absolute
  }
  if (call.kind !== undefined) {
    if (call.kind !== "read") next.invalid = true
    else next.read = true
  }
  if (call.name !== undefined && (typeof call.name !== "string" || !/^(read|read_file|readfile|read_text_file)$/i.test(call.name))) next.invalid = true
  if (call.status !== undefined) {
    if (call.status !== "pending" && call.status !== "in_progress") next.invalid = true
    if (typeof call.status === "string") next.status = call.status
  }
  if (call.rawInput !== undefined) {
    if (!isAcpObject(call.rawInput)) next.invalid = true
    else for (const [key, value] of Object.entries(call.rawInput)) {
      if (["path", "filePath", "file_path"].includes(key)) target(value)
      else if (!["offset", "limit"].includes(key) || typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) next.invalid = true
    }
  }
  if (call.locations !== undefined) {
    if (!Array.isArray(call.locations) || call.locations.length > 1) next.invalid = true
    else if (call.locations.length) {
      const location = call.locations[0]
      if (!isAcpObject(location) || Object.keys(location).some(k => !["path", "line"].includes(k))) next.invalid = true
      else target(location.path)
    }
  }
  if (call.content !== undefined) {
    // A Kimi description may corroborate the structured path. It must never
    // supply or override it. Unknown rich content, terminals and diffs fail closed.
    if (!Array.isArray(call.content) || call.content.length > 1) next.invalid = true
    else if (call.content.length) {
      const item = call.content[0], body = item?.content
      const prefix = "Requesting approval to Reading "
      if (item?.type !== "content" || body?.type !== "text" || typeof body.text !== "string" ||
          !body.text.startsWith(prefix) || !acpIdentifier(body.text.slice(prefix.length))) next.invalid = true
      else {
        const described = path.resolve(cwd, body.text.slice(prefix.length))
        if (next.description && described !== next.description) next.invalid = true
        next.description = described
      }
    }
  }
  if (Object.keys(call).some(key => !["sessionUpdate", "toolCallId", "title", "kind", "status",
    "locations", "content", "rawInput", "name", "_meta"].includes(key))) next.invalid = true
  return next
}

function fileVersion(cwd: string, file: string) {
  try {
    if (fs.realpathSync(cwd) !== cwd || fs.realpathSync(file) !== file || !isPathInsideWorkspace(cwd, file)) return
    const stat = fs.lstatSync(file, { bigint: true })
    if (stat.isFile() && stat.nlink === 1n)
      return [stat.dev, stat.ino, stat.size, stat.ctimeNs, stat.mtimeNs].join("/")
  } catch { /* A disappeared file cannot be approved. */ }
}

/** Per-turn, bounded evidence from tool_call and its partial tool_call_updates. */
export class AcpReadScopes {
  private readonly calls = new Map<string, Scope>()
  private exhausted = false
  constructor(private readonly cwd: string) {}

  observe(update: Row) {
    const id = update.toolCallId
    if (!acpIdentifier(id) || this.exhausted) return
    const prior = this.calls.get(id)
    if (!prior && this.calls.size >= 256) { this.exhausted = true; return }
    const next = merge(prior || { read: false, invalid: false }, update, this.cwd)
    if (prior && update.sessionUpdate === "tool_call") next.invalid = true
    this.calls.set(id, next)
  }

  prepare(params: Row) {
    const call = params.toolCall
    if (this.exhausted || !isAcpObject(call) || !acpIdentifier(call.toolCallId) ||
        Object.keys(params).some(k => !["sessionId", "toolCall", "options", "_meta"].includes(k))) return
    const choice = options(params.options)
    if (!choice) return
    const id = call.toolCallId
    const prior = this.calls.get(id)
    const scope = merge(prior || { read: false, invalid: false }, call, this.cwd)
    const file = scope.target
    if (scope.invalid || !scope.read || !file || scope.description && scope.description !== file) return
    const version = fileVersion(this.cwd, file)
    if (!version) return
    return {
      ...choice,
      title: "仅本次读取一个文件",
      detail: `工作区：${this.cwd}\n文件：${path.relative(this.cwd, file)}\n仅答复本次权限请求，程序仍以本机账户运行。`,
      current: () => !this.exhausted && this.calls.get(id) === prior && fileVersion(this.cwd, file) === version,
    }
  }
}
