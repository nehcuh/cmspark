import * as fs from "node:fs"
import * as path from "node:path"
import * as crypto from "node:crypto"
import { atomicWriteJSON } from "../io"
import { directoryStatIdentity, fileStatIdentity } from "../desktop/filesystem-identity"
import type { SecurityConfirmationDecision, SecurityConfirmationDetails } from "../security-confirmation"
import { cmsparkProjectRoot, ensureBuiltinProjectRoot, verifyUserProjectRoot } from "./project-dir"

export type MigrationStage = "copy" | "switch" | "trash"
export type MigrationPhase =
  | "awaiting_copy_confirmation"
  | "copying"
  | "awaiting_switch_confirmation"
  | "switching"
  | "awaiting_trash_confirmation"
  | "trashing"
  | "recovery_required"
  | "complete"

export type ActivityState = "idle" | "busy" | "unknown"

type ManifestEntry = {
  path: string
  kind: "file" | "directory"
  identity: string
  size?: number
  sha256?: string
}

export type ThreadRootChange = { id: string; from: string; to: string }

type MigrationJournal = {
  version: 1
  id: string
  revision: number
  phase: MigrationPhase
  source: string
  destination: string
  staging: string
  created_at: string
  updated_at: string
  source_root_identity: string
  source_fingerprint: string
  manifest: ManifestEntry[]
  target_manifest: ManifestEntry[]
  thread_changes: ThreadRootChange[]
  total_files: number
  total_bytes: number
  config_revision_before: string
  config_revision_after?: string
  /** Configured default before switch. null means the built-in root was selected implicitly. */
  previous_default_root: string | null
  source_was_default: boolean
  last_error?: string
}

export type MigrationPublicState = {
  id: string
  revision: number
  phase: MigrationPhase
  source: string
  destination: string
  total_files: number
  total_bytes: number
  thread_count: number
  last_error?: string
}

export type MigrationConfigSnapshot = {
  revision: string
  defaultRoot: string | null
}

export type ProjectMigrationDeps = {
  journalPath: string
  home: string
  dataDir: string
  getConfigSnapshot(): MigrationConfigSnapshot
  setDefaultRoot(root: string | null, expectedRevision: string): MigrationConfigSnapshot
  listThreadRoots(): Array<{ id: string; workspaceRoot: string | null; updated_at?: string }>
  switchThreadRoots(changes: ThreadRootChange[]): void
  activity(source: string, affectedThreadIds: string[]): ActivityState
  requestConfirmation(details: SecurityConfirmationDetails): Promise<SecurityConfirmationDecision>
  trash(path: string): Promise<void>
  onProgress?(state: MigrationPublicState): void
  /** Fault-injection seams used only by temporary-directory tests. */
  copyFileSync?(source: string, destination: string, flags: number): void
  linkSync?(source: string, destination: string): void
  statfsSync?(directory: string): { bavail: number | bigint; bsize: number | bigint }
  now?(): string
}

export class MigrationError extends Error {
  constructor(public code: string, message = code, options?: ErrorOptions) {
    super(message, options)
    this.name = "MigrationError"
  }
}

function fail(code: string, message = code): never {
  throw new MigrationError(code, message)
}

function errorCode(error: unknown): string {
  return error instanceof MigrationError ? error.code : "MIGRATION_IO_FAILED"
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

const CODE_LIKE_MESSAGE = /^[A-Z0-9_]+$/

/**
 * Only MigrationError leaves this module. A plain Error whose message already is
 * a code (saveConfig throws "CONFIG_REVISION_CONFLICT") keeps that code. Every
 * other raw filesystem, copy, or dependency error becomes MIGRATION_IO_FAILED
 * with its original cause attached and the paths that were involved.
 */
function wrapFailure(error: unknown, ...paths: string[]): MigrationError {
  if (error instanceof MigrationError) return error
  const message = errorMessage(error)
  if (error instanceof Error && CODE_LIKE_MESSAGE.test(message)) return new MigrationError(message, message, { cause: error })
  const errno = (error as NodeJS.ErrnoException | null | undefined)?.code
  const involved = paths.filter(item => typeof item === "string" && item !== "")
  const detail = [
    message,
    typeof errno === "string" && errno && !message.includes(errno) ? `(${errno})` : "",
    involved.length ? `[${involved.join(" -> ")}]` : "",
  ].filter(Boolean).join(" ")
  return new MigrationError("MIGRATION_IO_FAILED", detail, { cause: error })
}

function canonicalExisting(directory: string, code: string): string {
  try {
    const absolute = path.resolve(directory)
    const lst = fs.lstatSync(absolute)
    if (lst.isSymbolicLink() || !lst.isDirectory()) fail(code)
    const real = fs.realpathSync(absolute)
    if (!fs.statSync(real).isDirectory()) fail(code)
    return real
  } catch (error) {
    if (error instanceof MigrationError) throw error
    fail(code, errorMessage(error))
  }
}

function normalizedEqual(a: string, b: string): boolean {
  const left = path.normalize(a)
  const right = path.normalize(b)
  return process.platform === "win32" ? left.toLowerCase() === right.toLowerCase() : left === right
}

function inside(root: string, candidate: string): boolean {
  const rel = path.relative(root, candidate)
  return rel === "" || (rel !== ".." && !rel.startsWith(".." + path.sep) && !path.isAbsolute(rel))
}

function relativeName(root: string, candidate: string): string {
  return path.relative(root, candidate).split(path.sep).join("/")
}

function assertRelative(relative: string): string[] {
  if (typeof relative !== "string" || !relative || relative === "." || relative.includes("\0") || relative.includes("\\")) {
    fail("MIGRATION_MANIFEST_INVALID")
  }
  const parts = relative.split("/")
  if (parts.some(part => !part || part === "." || part === ".." || part.includes("\0"))) fail("MIGRATION_MANIFEST_INVALID")
  return parts
}

/** Reject names that cannot be represented by Windows or by the journal's / separator. */
function assertPortablePath(relative: string): void {
  for (const part of relative.split("/")) {
    if (/[<>:"\\|?*\x00-\x1f]/.test(part) || /[. ]$/.test(part) ||
        /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)) {
      fail("MIGRATION_PATH_UNSUPPORTED", relative)
    }
  }
}

/** Lexical containment plus a no-symlink walk. Missing tail is allowed; missing parents are not. */
function containedPath(root: string, relative: string): string {
  const parts = assertRelative(relative)
  let current = root
  for (let i = 0; i < parts.length; i++) {
    current = path.join(current, parts[i])
    let listed: fs.Stats | undefined
    try { listed = fs.lstatSync(current) } catch { listed = undefined }
    const last = i === parts.length - 1
    if (!listed) {
      if (!last) fail("MIGRATION_MANIFEST_INVALID", relative)
      const parent = fs.lstatSync(path.dirname(current))
      if (parent.isSymbolicLink() || !parent.isDirectory()) fail("MIGRATION_SPECIAL_FILE", relative)
      if (!inside(root, current)) fail("MIGRATION_MANIFEST_INVALID", relative)
      return current
    }
    if (listed.isSymbolicLink()) fail("MIGRATION_SPECIAL_FILE", relative)
    if (!last && !listed.isDirectory()) fail("MIGRATION_TARGET_CONFLICT", relative)
  }
  if (!inside(root, current)) fail("MIGRATION_MANIFEST_INVALID", relative)
  return current
}

function rootIdentity(directory: string, stat: fs.BigIntStats): string {
  return directoryStatIdentity(directory, stat)
}

function statIdentity(stat: fs.BigIntStats): string {
  return JSON.stringify(fileStatIdentity(stat))
}

function readHash(file: string): { sha256: string; size: number; before: fs.BigIntStats; after: fs.BigIntStats } {
  const beforeOpen = fs.lstatSync(file, { bigint: true })
  if (!beforeOpen.isFile() || beforeOpen.isSymbolicLink()) fail("MIGRATION_SPECIAL_FILE")
  const noFollow = typeof fs.constants.O_NOFOLLOW === "number" ? fs.constants.O_NOFOLLOW : 0
  const fd = fs.openSync(file, fs.constants.O_RDONLY | noFollow)
  try {
    const before = fs.fstatSync(fd, { bigint: true })
    if (statIdentity(beforeOpen) !== statIdentity(before)) fail("MIGRATION_SOURCE_CHANGED")
    const hash = crypto.createHash("sha256")
    const buffer = Buffer.allocUnsafe(1024 * 1024)
    let size = 0
    for (;;) {
      const count = fs.readSync(fd, buffer, 0, buffer.length, null)
      if (count === 0) break
      hash.update(buffer.subarray(0, count))
      size += count
    }
    const after = fs.fstatSync(fd, { bigint: true })
    const afterClose = fs.lstatSync(file, { bigint: true })
    if (statIdentity(before) !== statIdentity(after) || statIdentity(before) !== statIdentity(afterClose)) {
      fail("MIGRATION_SOURCE_CHANGED")
    }
    return { sha256: hash.digest("hex"), size, before, after }
  } finally {
    fs.closeSync(fd)
  }
}

function scanManifest(root: string): { entries: ManifestEntry[]; totalFiles: number; totalBytes: number; rootIdentity: string } {
  const canonical = canonicalExisting(root, "MIGRATION_ROOT_UNAVAILABLE")
  const rootStat = fs.lstatSync(canonical, { bigint: true })
  const entries: ManifestEntry[] = []
  let totalFiles = 0
  let totalBytes = 0
  const walk = (directory: string) => {
    const names = fs.readdirSync(directory, { withFileTypes: true })
    names.sort((a, b) => a.name.localeCompare(b.name))
    for (const dirent of names) {
      const absolute = path.join(directory, dirent.name)
      const lst = fs.lstatSync(absolute, { bigint: true })
      const rel = relativeName(canonical, absolute)
      assertPortablePath(rel)
      if (lst.isSymbolicLink() || (!lst.isDirectory() && !lst.isFile())) fail("MIGRATION_SPECIAL_FILE", rel)
      if (lst.isDirectory()) {
        entries.push({ path: rel, kind: "directory", identity: statIdentity(lst) })
        walk(absolute)
      } else {
        const hashed = readHash(absolute)
        entries.push({ path: rel, kind: "file", identity: statIdentity(hashed.after), size: hashed.size, sha256: hashed.sha256 })
        totalFiles += 1
        totalBytes += hashed.size
      }
    }
  }
  walk(canonical)
  const afterRoot = fs.lstatSync(canonical, { bigint: true })
  if (rootIdentity(canonical, rootStat) !== rootIdentity(canonical, afterRoot)) fail("MIGRATION_SOURCE_CHANGED")
  return { entries, totalFiles, totalBytes, rootIdentity: rootIdentity(canonical, rootStat) }
}

function manifestFingerprint(rootId: string, entries: ManifestEntry[]): string {
  return crypto.createHash("sha256").update(JSON.stringify({ rootId, entries })).digest("hex")
}

function foldedPath(value: string): string {
  return value.normalize("NFC").toLowerCase()
}

function assertNoCaseCollisions(entries: Array<{ path: string; origin: string }>): void {
  const seen = new Map<string, { path: string; origin: string }>()
  for (const entry of entries) {
    if (!entry.path) continue
    const folded = foldedPath(entry.path)
    const previous = seen.get(folded)
    if (previous && previous.path !== entry.path) {
      fail("MIGRATION_CASE_CONFLICT", `${previous.origin}:${previous.path} <> ${entry.origin}:${entry.path}`)
    }
    seen.set(folded, entry)
  }
}

function assertMergeConflicts(source: ManifestEntry[], target: ManifestEntry[], allowInstalled = false): void {
  assertNoCaseCollisions([
    ...source.map(entry => ({ path: entry.path, origin: "source" })),
    ...target.map(entry => ({ path: entry.path, origin: "target" })),
  ])
  const targetByPath = new Map(target.map(entry => [entry.path, entry]))
  const targetFiles = target.filter(entry => entry.kind === "file")
  for (const entry of source) {
    const existing = targetByPath.get(entry.path)
    if (existing) {
      if (entry.kind === "directory" && existing.kind === "directory") continue
      if (allowInstalled && entry.kind === "file" && existing.kind === "file" && existing.sha256 === entry.sha256) continue
      fail("MIGRATION_TARGET_CONFLICT", entry.path)
    }
    if (targetFiles.some(file => entry.path.startsWith(file.path + "/"))) {
      fail("MIGRATION_TARGET_CONFLICT", entry.path)
    }
  }
}

function publicState(journal: MigrationJournal): MigrationPublicState {
  return {
    id: journal.id,
    revision: journal.revision,
    phase: journal.phase,
    source: journal.source,
    destination: journal.destination,
    total_files: journal.total_files,
    total_bytes: journal.total_bytes,
    thread_count: journal.thread_changes.length,
    ...(journal.last_error ? { last_error: journal.last_error } : {}),
  }
}

function directoryExists(directory: string): boolean {
  try { return fs.lstatSync(directory).isDirectory() && !fs.lstatSync(directory).isSymbolicLink() }
  catch { return false }
}

function removeOwnedCopyTemporary(temporary: string): void {
  let listed: fs.Stats
  try { listed = fs.lstatSync(temporary) }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return
    throw error
  }
  const ownedByUser = typeof process.getuid !== "function" || listed.uid === process.getuid()
  if (!listed.isFile() || listed.isSymbolicLink() || !ownedByUser) fail("MIGRATION_TARGET_CONFLICT", temporary)
  fs.unlinkSync(temporary)
}

export class ProjectDirectoryMigration {
  private operation = false

  constructor(private deps: ProjectMigrationDeps) {}

  private now(): string {
    return this.deps.now?.() || new Date().toISOString()
  }

  private write(journal: MigrationJournal, phase = journal.phase): MigrationJournal {
    journal.phase = phase
    journal.revision += 1
    journal.updated_at = this.now()
    fs.mkdirSync(path.dirname(this.deps.journalPath), { recursive: true, mode: 0o700 })
    atomicWriteJSON(this.deps.journalPath, journal, 0o600)
    this.deps.onProgress?.(publicState(journal))
    return journal
  }

  private read(): MigrationJournal | null {
    let raw: string
    try { raw = fs.readFileSync(this.deps.journalPath, "utf8") }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null
      throw error
    }
    let value: MigrationJournal
    try { value = JSON.parse(raw) as MigrationJournal }
    catch (error) { throw new MigrationError("MIGRATION_JOURNAL_INVALID", "MIGRATION_JOURNAL_INVALID", { cause: error }) }
    if (!value || value.version !== 1 || typeof value.id !== "string" || !/^[0-9a-f-]{36}$/.test(value.id) ||
        !Number.isSafeInteger(value.revision) || value.revision < 1 ||
        typeof value.source !== "string" || !path.isAbsolute(value.source) ||
        typeof value.destination !== "string" || !path.isAbsolute(value.destination) ||
        typeof value.staging !== "string" || !path.isAbsolute(value.staging) ||
        !Array.isArray(value.manifest) || !Array.isArray(value.target_manifest) || !Array.isArray(value.thread_changes) ||
        typeof value.source_was_default !== "boolean" ||
        !(value.previous_default_root === null || (typeof value.previous_default_root === "string" && path.isAbsolute(value.previous_default_root) && !value.previous_default_root.includes("\0")))) {
      fail("MIGRATION_JOURNAL_INVALID")
    }
    // Every shape violation of the on-disk journal is reported as one code; the
    // manifest-specific code is reserved for the in-memory containment walk.
    for (const entry of [...value.manifest, ...value.target_manifest]) {
      if (!entry || (entry.kind !== "file" && entry.kind !== "directory") || typeof entry.path !== "string") fail("MIGRATION_JOURNAL_INVALID")
      try {
        assertRelative(entry.path)
        assertPortablePath(entry.path)
      } catch { fail("MIGRATION_JOURNAL_INVALID") }
    }
    const threadIds = new Set<string>()
    for (const change of value.thread_changes) {
      if (!change || typeof change.id !== "string" || !change.id.trim() || change.id.includes("\0") || threadIds.has(change.id) ||
          typeof change.from !== "string" || !path.isAbsolute(change.from) || change.from.includes("\0") ||
          typeof change.to !== "string" || !path.isAbsolute(change.to) || change.to.includes("\0") ||
          !inside(value.source, path.resolve(change.from)) || !inside(value.destination, path.resolve(change.to))) {
        fail("MIGRATION_JOURNAL_INVALID")
      }
      threadIds.add(change.id)
    }
    const expectedStaging = path.join(
      path.dirname(value.destination),
      `.${path.basename(value.destination)}.cmspark-migration-${value.id}.staging`,
    )
    if (!normalizedEqual(value.staging, expectedStaging) || normalizedEqual(value.source, value.destination) ||
        inside(value.source, value.destination) || inside(value.destination, value.source)) {
      fail("MIGRATION_JOURNAL_INVALID")
    }
    return value
  }

  private emit(journal: MigrationJournal | null): MigrationPublicState | null {
    const state = journal ? publicState(journal) : null
    if (state) this.deps.onProgress?.(state)
    return state
  }

  status(): MigrationPublicState | null {
    try {
      return this.statusOf()
    } catch (error) {
      throw wrapFailure(error)
    }
  }

  private statusOf(): MigrationPublicState | null {
    const journal = this.read()
    if (!journal) return null
    if (this.operation) return publicState(journal)
    if (journal.phase === "copying") {
      journal.last_error = "复制在进程退出时中断；需要重新确认后继续"
      return publicState(this.write(journal, "awaiting_copy_confirmation"))
    }
    if (journal.phase === "trashing") {
      if (!directoryExists(journal.source)) {
        this.assertSwitched(journal)
        return publicState(this.write(journal, "complete"))
      }
      journal.last_error = "回收站操作结果未知；请重新确认并复核"
      return publicState(this.write(journal, "awaiting_trash_confirmation"))
    }
    if (journal.phase === "switching") return this.recoverSwitch(journal)
    return this.emit(journal)
  }

  private recoverSwitch(journal: MigrationJournal): MigrationPublicState {
    const config = this.deps.getConfigSnapshot()
    const threads = this.threadMap()
    const allTarget = journal.thread_changes.every(change => normalizedEqual(threads.get(change.id) || "", change.to))
    const allSource = journal.thread_changes.every(change => normalizedEqual(threads.get(change.id) || "", change.from))
    if (this.defaultMatches(journal.destination, config.defaultRoot) && allTarget) {
      this.verifyDestination(journal)
      this.assertSource(journal)
      return publicState(this.write(journal, "awaiting_trash_confirmation"))
    }
    if (!this.defaultMatches(journal.destination, config.defaultRoot) && allSource) {
      journal.last_error = "切换在进程退出时中断；目标副本保留，需重新确认切换"
      return publicState(this.write(journal, "awaiting_switch_confirmation"))
    }
    journal.last_error = "默认目录与显式线程处于混合状态；已禁止删除源目录，请人工核对"
    return publicState(this.write(journal, "recovery_required"))
  }

  private assertRootAllowed(root: string): void {
    const home = canonicalExisting(this.deps.home, "MIGRATION_HOME_UNAVAILABLE")
    const real = canonicalExisting(root, "MIGRATION_ROOT_UNAVAILABLE")
    if (real === path.parse(real).root || normalizedEqual(real, home)) fail("MIGRATION_FORBIDDEN_ROOT")
    const data = path.resolve(this.deps.dataDir)
    let dataReal = data
    try { dataReal = fs.realpathSync(data) } catch { /* may not exist in an isolated preflight */ }
    if (inside(dataReal, real)) fail("MIGRATION_FORBIDDEN_DATA_DIR", `migration root is inside data directory: ${real}`)
    if (inside(real, dataReal)) fail("MIGRATION_FORBIDDEN_DATA_DIR", `data directory is inside migration root: ${dataReal}`)
  }

  private prepareDestination(destination: string): string {
    const builtin = cmsparkProjectRoot(this.deps.home)
    if (normalizedEqual(path.resolve(destination), path.resolve(builtin))) {
      const ensured = ensureBuiltinProjectRoot(this.deps.home)
      if (!ensured.ok) fail("MIGRATION_TARGET_UNAVAILABLE", ensured.error)
      return ensured.path
    }
    const verified = verifyUserProjectRoot(destination)
    if (!verified.ok) fail("MIGRATION_TARGET_UNAVAILABLE", verified.error)
    return verified.path
  }

  private threadMap(): Map<string, string | null> {
    return new Map(this.deps.listThreadRoots().map(row => [row.id, row.workspaceRoot]))
  }

  private planThreadChanges(source: string, destination: string): ThreadRootChange[] {
    const changes: ThreadRootChange[] = []
    for (const row of this.deps.listThreadRoots()) {
      const root = typeof row.workspaceRoot === "string" ? row.workspaceRoot.trim() : ""
      if (!root || !inside(source, path.resolve(root))) continue
      let real: string
      try { real = fs.realpathSync(root) } catch { fail("MIGRATION_THREAD_ROOT_INVALID", row.id) }
      if (!inside(source, real)) continue
      const rel = path.relative(source, real)
      changes.push({ id: row.id, from: row.workspaceRoot!, to: path.join(destination, rel) })
    }
    return changes.sort((a, b) => a.id.localeCompare(b.id))
  }

  private sameConfiguredDefault(previous: string | null, current: string | null): boolean {
    const left = previous && previous.trim() ? path.resolve(previous.trim()) : null
    const right = current && current.trim() ? path.resolve(current.trim()) : null
    if (!left && !right) return true
    if (!left || !right) return false
    try { return normalizedEqual(fs.realpathSync(left), fs.realpathSync(right)) }
    catch { return normalizedEqual(left, right) }
  }

  private defaultMatches(destination: string, configured: string | null): boolean {
    if (!configured || !configured.trim()) {
      return normalizedEqual(destination, cmsparkProjectRoot(this.deps.home))
    }
    try { return normalizedEqual(destination, fs.realpathSync(configured)) }
    catch { return false }
  }

  private assertActivity(journal: MigrationJournal): void {
    const affected = new Set(journal.thread_changes.map(change => change.id))
    if (journal.source_was_default) {
      for (const row of this.deps.listThreadRoots()) if (!row.workspaceRoot) affected.add(row.id)
    }
    const activity = this.deps.activity(journal.source, [...affected])
    if (activity !== "idle") fail(activity === "busy" ? "MIGRATION_ACTIVITY_BUSY" : "MIGRATION_ACTIVITY_UNKNOWN")
  }

  private availableBytes(destination: string): number {
    try {
      const stat = this.deps.statfsSync ? this.deps.statfsSync(destination) : fs.statfsSync(destination)
      const available = Number(stat.bavail) * Number(stat.bsize)
      if (!Number.isSafeInteger(available) || available < 0) fail("MIGRATION_SPACE_UNKNOWN")
      return available
    } catch (error) {
      if (error instanceof MigrationError) throw error
      fail("MIGRATION_SPACE_UNKNOWN", errorMessage(error))
    }
  }

  async begin(sourceRaw: string, destinationRaw: string): Promise<MigrationPublicState | null> {
    try {
      return await this.beginMigration(sourceRaw, destinationRaw)
    } catch (error) {
      throw wrapFailure(error)
    }
  }

  private async beginMigration(sourceRaw: string, destinationRaw: string): Promise<MigrationPublicState | null> {
    if (this.operation) fail("MIGRATION_BUSY")
    const existing = this.read()
    if (existing && existing.phase !== "complete") {
      let source = ""
      let destination = ""
      try {
        source = canonicalExisting(sourceRaw, "MIGRATION_SOURCE_UNAVAILABLE")
        destination = this.prepareDestination(destinationRaw)
      } catch {
        fail("MIGRATION_ALREADY_ACTIVE")
      }
      if (normalizedEqual(existing.source, source) && normalizedEqual(existing.destination, destination)) return this.status()
      fail("MIGRATION_ALREADY_ACTIVE")
    }
    this.operation = true
    try {
    const source = canonicalExisting(sourceRaw, "MIGRATION_SOURCE_UNAVAILABLE")
    const destination = this.prepareDestination(destinationRaw)
    this.assertRootAllowed(source)
    this.assertRootAllowed(destination)
    if (normalizedEqual(source, destination) || inside(source, destination) || inside(destination, source)) {
      fail("MIGRATION_OVERLAPPING_ROOTS")
    }
    const sourceScan = scanManifest(source)
    if (sourceScan.entries.length === 0) return null
    const targetScan = scanManifest(destination)
    assertMergeConflicts(sourceScan.entries, targetScan.entries)
    if (sourceScan.totalBytes > this.availableBytes(destination)) fail("MIGRATION_INSUFFICIENT_SPACE")
    const config = this.deps.getConfigSnapshot()
    const threadChanges = this.planThreadChanges(source, destination)
    const id = crypto.randomUUID()
    const staging = path.join(path.dirname(destination), `.${path.basename(destination)}.cmspark-migration-${id}.staging`)
    if (fs.existsSync(staging)) fail("MIGRATION_STAGING_CONFLICT")
    const timestamp = this.now()
    const journal: MigrationJournal = {
      version: 1,
      id,
      revision: 0,
      phase: "awaiting_copy_confirmation",
      source,
      destination,
      staging,
      created_at: timestamp,
      updated_at: timestamp,
      source_root_identity: sourceScan.rootIdentity,
      source_fingerprint: manifestFingerprint(sourceScan.rootIdentity, sourceScan.entries),
      manifest: sourceScan.entries,
      target_manifest: targetScan.entries,
      thread_changes: threadChanges,
      total_files: sourceScan.totalFiles,
      total_bytes: sourceScan.totalBytes,
      config_revision_before: config.revision,
      previous_default_root: config.defaultRoot && config.defaultRoot.trim() ? path.resolve(config.defaultRoot.trim()) : null,
      source_was_default: this.defaultMatches(source, config.defaultRoot),
    }
    const provisional: MigrationJournal = { ...journal, thread_changes: threadChanges }
    this.assertActivity(provisional)
    fs.mkdirSync(staging, { recursive: false, mode: 0o700 })
    try {
      return publicState(this.write(journal))
    } catch (error) {
      try { fs.rmdirSync(staging) } catch { /* remove only the empty staging directory this call created */ }
      throw error
    }
    } finally {
      this.operation = false
    }
  }

  /**
   * Abandon only a preflight that has not copied anything: awaiting the first
   * confirmation, no recorded error, and an empty (or already absent) staging
   * directory. The journal is removed last so a failed cancellation can be
   * retried without losing the active-migration fence.
   */
  cancel(id: string, revision: number): null {
    if (this.operation) fail("MIGRATION_BUSY")
    this.operation = true
    try {
      const journal = this.read()
      if (!journal || journal.id !== id || journal.revision !== revision) {
        fail("MIGRATION_CANCEL_STALE", "预检状态已变化，请刷新后重试；未删除任何文件。")
      }
      if (journal.phase !== "awaiting_copy_confirmation" || journal.last_error !== undefined) {
        fail("MIGRATION_CANCEL_NOT_SAFE", "仅允许取消尚未复制且没有错误的预检；未删除任何文件。")
      }
      const journalStat = fs.lstatSync(this.deps.journalPath)
      if (!journalStat.isFile() || journalStat.isSymbolicLink()) {
        fail("MIGRATION_JOURNAL_INVALID", "迁移预检文件不是普通文件；未删除任何文件。")
      }
      let removeStaging = false
      try {
        const staging = fs.lstatSync(journal.staging)
        if (!staging.isDirectory() || staging.isSymbolicLink()) {
          fail("MIGRATION_CANCEL_NOT_SAFE", "暂存区不是本迁移创建的目录；未删除任何文件。")
        }
        if (fs.readdirSync(journal.staging).length > 0) {
          fail("MIGRATION_STAGING_NOT_EMPTY", "暂存区已有内容，不能取消预检；未删除任何文件。")
        }
        removeStaging = true
      } catch (error) {
        if (error instanceof MigrationError) throw error
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
      }
      // Re-read immediately before the only destructive step. Another writer
      // changing the journal must make this cancellation stale, not remove its state.
      const latest = this.read()
      if (!latest || latest.id !== id || latest.revision !== revision ||
          latest.phase !== "awaiting_copy_confirmation" || latest.last_error !== undefined) {
        fail("MIGRATION_CANCEL_STALE", "预检状态已变化，请刷新后重试；未删除任何文件。")
      }
      if (removeStaging) {
        try { fs.rmdirSync(journal.staging) }
        catch (error) {
          const code = (error as NodeJS.ErrnoException).code
          if (code === "ENOTEMPTY" || code === "EEXIST") {
            fail("MIGRATION_STAGING_NOT_EMPTY", "暂存区已有内容，不能取消预检；未删除任何文件。")
          }
          if (code !== "ENOENT") throw error
        }
      }
      fs.unlinkSync(this.deps.journalPath)
      return null
    } catch (error) {
      throw wrapFailure(error)
    } finally {
      this.operation = false
    }
  }

  private expectedPhase(stage: MigrationStage): MigrationPhase {
    return stage === "copy" ? "awaiting_copy_confirmation"
      : stage === "switch" ? "awaiting_switch_confirmation" : "awaiting_trash_confirmation"
  }

  private confirmationDetails(journal: MigrationJournal, stage: MigrationStage): SecurityConfirmationDetails {
    const action = stage === "copy" ? "复制到目标卷 staging"
      : stage === "switch" ? "合并副本并切换默认目录及显式线程" : "将原目录移到系统 Trash/Recycle Bin"
    return {
      toolName: `project_directory.migration.${stage}`,
      dangerousApis: ["filesystem.migration", stage === "trash" ? "filesystem.trash" : "filesystem.copy"],
      criticalApis: ["filesystem.migration"],
      riskLevel: stage === "trash" ? "high" : "medium",
      code: [
        `迁移 ${journal.id}（journal revision ${journal.revision}）：${action}`,
        `源：${journal.source}`,
        `目标：${journal.destination}`,
        `文件：${journal.total_files}，字节：${journal.total_bytes}，显式线程：${journal.thread_changes.length}`,
        stage === "copy" ? "本步只写 staging；不切换配置、不删除源。" : "",
        stage === "switch" ? "已有目标文件不覆盖；源目录仍保留。失败不会删除目标原有文件。" : "",
        stage === "trash" ? "这是第三次独立确认。只使用系统回收站，不永久删除；若源变化、配置回退或活动状态 busy/unknown 将拒绝。" : "",
      ].filter(Boolean).join("\n"),
    }
  }

  async confirm(id: string, revision: number, stage: MigrationStage): Promise<MigrationPublicState> {
    if (this.operation) fail("MIGRATION_BUSY")
    this.operation = true
    try {
      return await this.confirmed(id, revision, stage)
    } catch (error) {
      throw wrapFailure(error)
    } finally {
      this.operation = false
    }
  }

  private async confirmed(id: string, revision: number, stage: MigrationStage): Promise<MigrationPublicState> {
    let journal = this.read()
    if (!journal || journal.id !== id || journal.revision !== revision || journal.phase !== this.expectedPhase(stage)) {
      fail("MIGRATION_CONFIRMATION_STALE")
    }
    const decision = await this.deps.requestConfirmation(this.confirmationDetails(journal, stage))
    journal = this.read()
    if (!decision.approved) fail("MIGRATION_CONFIRMATION_DENIED")
    // Approval is in-memory and one-shot. A restart, retry, or journal edit makes it stale.
    if (!journal || journal.id !== id || journal.revision !== revision || journal.phase !== this.expectedPhase(stage)) {
      fail("MIGRATION_CONFIRMATION_STALE")
    }
    if (stage === "copy") return await this.copyAfterConfirmation(journal)
    if (stage === "switch") return await this.switchAfterConfirmation(journal)
    return await this.trashAfterConfirmation(journal)
  }

  private assertSource(journal: MigrationJournal): void {
    this.assertRootAllowed(journal.source)
    this.assertRootAllowed(journal.destination)
    const scan = scanManifest(journal.source)
    if (scan.rootIdentity !== journal.source_root_identity ||
        manifestFingerprint(scan.rootIdentity, scan.entries) !== journal.source_fingerprint) {
      fail("MIGRATION_SOURCE_CHANGED")
    }
  }

  private verifyStaging(journal: MigrationJournal): void {
    const scan = scanManifest(journal.staging)
    const expected = journal.manifest.map(entry => ({ ...entry }))
    const actual = scan.entries.map(entry => ({ ...entry }))
    const strip = (entries: ManifestEntry[]) => entries.map(entry => ({
      path: entry.path, kind: entry.kind, size: entry.size, sha256: entry.sha256,
    }))
    if (JSON.stringify(strip(actual)) !== JSON.stringify(strip(expected))) fail("MIGRATION_VERIFY_FAILED")
    if (scan.totalBytes !== journal.total_bytes || scan.totalFiles !== journal.total_files) fail("MIGRATION_VERIFY_FAILED")
  }

  /** Copy errors are reported as MIGRATION_IO_FAILED with the cause and both paths. */
  private copyFile(source: string, destination: string, exclusive: boolean): void {
    try {
      this.copyFileRaw(source, destination, exclusive)
    } catch (error) {
      throw wrapFailure(error, source, destination)
    }
  }

  private copyFileRaw(source: string, destination: string, exclusive: boolean): void {
    const flags = exclusive ? fs.constants.COPYFILE_EXCL : 0
    const copy = this.deps.copyFileSync || fs.copyFileSync
    try {
      copy(source, destination, flags)
      return
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EXDEV") throw error
    }
    // Only the exact, current-process temporary can be removed before a wx create.
    // Exclusive publication uses a same-volume hard link: it atomically fails on
    // EEXIST instead of overwriting a destination created after an exists check.
    const temporary = `${destination}.${process.pid}.cmspark-copying`
    const input = fs.openSync(source, "r")
    let output: number | undefined
    let opened = false
    try {
      removeOwnedCopyTemporary(temporary)
      output = fs.openSync(temporary, "wx", 0o600)
      opened = true
      const buffer = Buffer.allocUnsafe(1024 * 1024)
      for (;;) {
        const count = fs.readSync(input, buffer, 0, buffer.length, null)
        if (!count) break
        fs.writeSync(output, buffer, 0, count)
      }
      fs.fsyncSync(output)
      fs.closeSync(output)
      output = undefined
      if (exclusive) {
        try { (this.deps.linkSync || fs.linkSync)(temporary, destination) }
        catch (error) {
          if ((error as NodeJS.ErrnoException).code === "EEXIST") fail("MIGRATION_TARGET_CONFLICT", destination)
          throw error
        }
        fs.unlinkSync(temporary)
      } else {
        fs.renameSync(temporary, destination)
      }
      opened = false
    } catch (error) {
      if (output !== undefined) {
        try { fs.closeSync(output) } catch { /* preserve original error */ }
        output = undefined
      }
      if (opened) {
        try { fs.unlinkSync(temporary) } catch { /* incomplete temp only; never the source or an existing target */ }
      }
      throw error
    } finally {
      fs.closeSync(input)
      if (output !== undefined) fs.closeSync(output)
    }
  }

  private async copyAfterConfirmation(journal: MigrationJournal): Promise<MigrationPublicState> {
    this.write(journal, "copying")
    try {
      this.assertActivity(journal)
      this.assertSource(journal)
      const directories = journal.manifest.filter(entry => entry.kind === "directory").sort((a, b) => a.path.localeCompare(b.path))
      for (const entry of directories) {
        const target = containedPath(journal.staging, entry.path)
        if (!fs.existsSync(target)) fs.mkdirSync(target, { recursive: false, mode: 0o700 })
        const lst = fs.lstatSync(target)
        if (lst.isSymbolicLink() || !lst.isDirectory()) fail("MIGRATION_STAGING_CONFLICT", entry.path)
      }
      for (const entry of journal.manifest.filter(item => item.kind === "file")) {
        const source = containedPath(journal.source, entry.path)
        const target = containedPath(journal.staging, entry.path)
        this.copyFile(source, target, false)
        const copied = readHash(target)
        if (copied.sha256 !== entry.sha256 || copied.size !== entry.size) fail("MIGRATION_HASH_MISMATCH", entry.path)
      }
      this.assertSource(journal)
      this.verifyStaging(journal)
      return publicState(this.write(journal, "awaiting_switch_confirmation"))
    } catch (error) {
      journal.last_error = `${errorCode(error)}: ${errorMessage(error)}`
      this.write(journal, "awaiting_copy_confirmation")
      throw error
    }
  }

  private verifyDestination(journal: MigrationJournal): void {
    const sourceScan = scanManifest(journal.destination)
    const byPath = new Map(sourceScan.entries.map(entry => [entry.path, entry]))
    for (const entry of journal.manifest) {
      const actual = byPath.get(entry.path)
      if (!actual || actual.kind !== entry.kind) fail("MIGRATION_VERIFY_FAILED", entry.path)
      if (entry.kind === "file" && (actual.sha256 !== entry.sha256 || actual.size !== entry.size)) {
        fail("MIGRATION_HASH_MISMATCH", entry.path)
      }
    }
    // Every pre-existing target file must still have its original bytes.
    for (const entry of journal.target_manifest) {
      if (entry.kind !== "file") continue
      const actual = byPath.get(entry.path)
      if (!actual || actual.sha256 !== entry.sha256 || actual.size !== entry.size) {
        fail("MIGRATION_TARGET_ORIGINAL_CHANGED", entry.path)
      }
    }
  }

  private installDestination(journal: MigrationJournal): void {
    let targetScan = scanManifest(journal.destination)
    assertMergeConflicts(journal.manifest, targetScan.entries, true)
    for (const entry of journal.manifest.filter(item => item.kind === "directory")) {
      const destination = containedPath(journal.destination, entry.path)
      if (!fs.existsSync(destination)) fs.mkdirSync(destination, { recursive: false, mode: 0o700 })
      const lst = fs.lstatSync(destination)
      if (lst.isSymbolicLink() || !lst.isDirectory()) fail("MIGRATION_TARGET_CONFLICT", entry.path)
    }
    const remaining = journal.manifest.filter(item => item.kind === "file").reduce((sum, item) => {
      if (!fs.existsSync(containedPath(journal.destination, item.path))) return sum + (item.size || 0)
      return sum
    }, 0)
    if (remaining > this.availableBytes(journal.destination)) fail("MIGRATION_INSUFFICIENT_SPACE")
    for (const entry of journal.manifest.filter(item => item.kind === "file")) {
      const destination = containedPath(journal.destination, entry.path)
      if (fs.existsSync(destination)) {
        const current = readHash(destination)
        if (current.sha256 !== entry.sha256 || current.size !== entry.size) fail("MIGRATION_TARGET_CONFLICT", entry.path)
        continue // an interrupted earlier switch already installed these exact bytes
      }
      const staging = containedPath(journal.staging, entry.path)
      this.copyFile(staging, destination, true)
      const installed = readHash(destination)
      if (installed.sha256 !== entry.sha256 || installed.size !== entry.size) fail("MIGRATION_HASH_MISMATCH", entry.path)
    }
    targetScan = scanManifest(journal.destination)
    assertNoCaseCollisions(targetScan.entries.map(entry => ({ path: entry.path, origin: "target" })))
    this.verifyDestination(journal)
  }

  private assertThreadRoots(journal: MigrationJournal, key: "from" | "to"): void {
    const roots = this.threadMap()
    for (const change of journal.thread_changes) {
      if (!normalizedEqual(roots.get(change.id) || "", change[key])) fail("MIGRATION_THREAD_CONFIG_CHANGED", change.id)
    }
  }

  private async switchAfterConfirmation(journal: MigrationJournal): Promise<MigrationPublicState> {
    this.write(journal, "switching")
    let threadsChanged = false
    let configChanged = false
    try {
      this.assertActivity(journal)
      this.assertSource(journal)
      this.verifyStaging(journal)
      this.assertThreadRoots(journal, "from")
      const config = this.deps.getConfigSnapshot()
      if (!this.sameConfiguredDefault(journal.previous_default_root, config.defaultRoot)) fail("CONFIG_REVISION_CONFLICT")
      this.installDestination(journal)
      if (journal.thread_changes.length) {
        this.deps.switchThreadRoots(journal.thread_changes)
        threadsChanged = true
      }
      const fresh = this.deps.getConfigSnapshot()
      if (!this.sameConfiguredDefault(journal.previous_default_root, fresh.defaultRoot)) fail("CONFIG_REVISION_CONFLICT")
      if (!this.defaultMatches(journal.destination, fresh.defaultRoot)) {
        const committed = this.deps.setDefaultRoot(journal.destination, fresh.revision)
        configChanged = true
        journal.config_revision_after = committed.revision
      } else {
        journal.config_revision_after = fresh.revision
      }
      this.assertSwitched(journal)
      return publicState(this.write(journal, "awaiting_trash_confirmation"))
    } catch (error) {
      if (errorCode(error) === "MIGRATION_SWITCH_UNKNOWN") {
        journal.last_error = "MIGRATION_SWITCH_UNKNOWN: 切换结果未知，源目录已禁止删除"
        this.write(journal, "recovery_required")
        throw error
      }
      if (configChanged || threadsChanged) {
        // Roll back only references. Never remove destination files: some predate migration.
        try {
          if (threadsChanged) {
            this.deps.switchThreadRoots(journal.thread_changes.map(change => ({ id: change.id, from: change.to, to: change.from })))
            threadsChanged = false
          }
          if (configChanged) {
            const current = this.deps.getConfigSnapshot()
            this.deps.setDefaultRoot(journal.previous_default_root, current.revision)
            configChanged = false
          }
        } catch {
          journal.last_error = "MIGRATION_SWITCH_UNKNOWN: 配置回滚失败，源目录已禁止删除"
          this.write(journal, "recovery_required")
          throw error
        }
      }
      journal.last_error = `${errorCode(error)}: ${errorMessage(error)}`
      this.write(journal, "awaiting_switch_confirmation")
      throw error
    }
  }

  private assertSwitched(journal: MigrationJournal): void {
    const config = this.deps.getConfigSnapshot()
    if (!this.defaultMatches(journal.destination, config.defaultRoot)) fail("MIGRATION_CONFIG_ROLLED_BACK")
    this.assertThreadRoots(journal, "to")
  }

  private async trashAfterConfirmation(journal: MigrationJournal): Promise<MigrationPublicState> {
    this.write(journal, "trashing")
    try {
      this.assertSwitched(journal)
      this.assertActivity(journal)
      this.assertSource(journal)
      this.verifyDestination(journal)
      // Staging contains only our verified duplicate. It is processed before the source,
      // also through the OS trash adapter; there is no permanent-delete fallback.
      if (directoryExists(journal.staging)) {
        await this.deps.trash(journal.staging)
        if (directoryExists(journal.staging)) fail("MIGRATION_TRASH_FAILED", "staging still exists")
      }
      // Re-read every safety predicate after the staging await: source is always last.
      this.assertSwitched(journal)
      this.assertActivity(journal)
      this.assertSource(journal)
      this.verifyDestination(journal)
      await this.deps.trash(journal.source)
      if (directoryExists(journal.source)) fail("MIGRATION_TRASH_FAILED", "source still exists")
      return publicState(this.write(journal, "complete"))
    } catch (error) {
      journal.last_error = `${errorCode(error)}: ${errorMessage(error)}`
      if (directoryExists(journal.source)) this.write(journal, "awaiting_trash_confirmation")
      else this.write(journal, "recovery_required")
      throw error
    }
  }
}
