import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { getConfigDir, getConfigSnapshot, saveConfig } from "../config"
import type { SecurityConfirmationDecision, SecurityConfirmationDetails } from "../security-confirmation"
import { CMSPARK_PROJECT_DIRNAME, cmsparkProjectRoot, ensureBuiltinProjectRoot, verifyUserProjectRoot } from "./project-dir"
import { projectDirectoryActivity } from "./project-directory-activity"
import { moveDirectoryToTrash } from "./project-directory-trash"
import {
  MigrationError,
  ProjectDirectoryMigration,
  type MigrationConfigSnapshot,
  type MigrationPublicState,
  type MigrationStage,
  type ProjectMigrationDeps,
} from "./project-dir-migration"

export type ProjectDirectorySource = "default" | "builtin"

export type ProjectDirectoryView = {
  builtin: string
  configured: string | null
  effective: string | null
  source: ProjectDirectorySource | null
  available: boolean
  config_revision: string
  migration: MigrationPublicState | null
  error?: string
}

export type ProjectDirectoryResult = {
  ok: boolean
  error?: string
  message?: string
  view: ProjectDirectoryView
}

type PickResult = { path?: string; error?: string; cancelled?: boolean }

export type ProjectDirectoryServiceDeps = {
  home?: string
  journalPath?: string
  dataDir?: string
  pickFolder?: (prompt: string, initialPath?: string) => Promise<PickResult>
  requestConfirmation?: (details: SecurityConfirmationDetails) => Promise<SecurityConfirmationDecision>
  trash?: (directory: string) => Promise<void>
  activity?: ProjectMigrationDeps["activity"]
  listThreadRoots?: ProjectMigrationDeps["listThreadRoots"]
  switchThreadRoots?: ProjectMigrationDeps["switchThreadRoots"]
  getConfigSnapshot?: ProjectMigrationDeps["getConfigSnapshot"]
  setDefaultRoot?: ProjectMigrationDeps["setDefaultRoot"]
  now?: () => string
  copyFileSync?: ProjectMigrationDeps["copyFileSync"]
  statfsSync?: ProjectMigrationDeps["statfsSync"]
  onProgress?: (state: MigrationPublicState) => void
}

const PROMPT = "选择 CMspark 默认工作目录。这不会授权 ACP、命令、MCP 或下载写入该目录。"
const MIGRATION_ACTIVE_MESSAGE = "已有目录迁移尚未完成，当前默认目录在确认切换前保持不变。请先完成三步迁移，或取消尚未复制的预检后再重新选择目录。"
const DUPLICATE_SELECTION_MESSAGE = "当前默认目录已是所选目录，无需迁移。"
const MIGRATION_CANCEL_DONE_MESSAGE = "已取消本次预检；当前默认目录未改变，可以重新选择目录。"

function pathsEqual(a: string, b: string): boolean {
  const left = path.normalize(a)
  const right = path.normalize(b)
  return process.platform === "win32" ? left.toLowerCase() === right.toLowerCase() : left === right
}

function errorCode(error: unknown): string {
  if (error instanceof MigrationError) return error.code
  if (error instanceof Error && /^[A-Z0-9_]+$/.test(error.message)) return error.message
  return "MIGRATION_IO_FAILED"
}

function errorMessage(error: unknown): string | undefined {
  const code = errorCode(error)
  if (code === "MIGRATION_ALREADY_ACTIVE") return MIGRATION_ACTIVE_MESSAGE
  if (error instanceof Error && error.message && error.message !== code) return error.message
  return undefined
}

function configuredRoot(snapshot: MigrationConfigSnapshot): string | null {
  return typeof snapshot.defaultRoot === "string" && snapshot.defaultRoot.trim() ? snapshot.defaultRoot.trim() : null
}

function liveConfigSnapshot(): MigrationConfigSnapshot {
  const snap = getConfigSnapshot()
  const root = snap.config.project_directory?.default_root
  return { revision: snap.revision, defaultRoot: typeof root === "string" ? root : null }
}

export function writeDefaultRoot(root: string | null, expectedRevision: string): MigrationConfigSnapshot {
  let stored: string | null = null
  if (root !== null) {
    const verified = verifyUserProjectRoot(root)
    if (!verified.ok) throw new MigrationError("MIGRATION_TARGET_UNAVAILABLE", verified.error)
    stored = verified.path
  }
  saveConfig({ project_directory: { default_root: stored } }, undefined, expectedRevision)
  return liveConfigSnapshot()
}

function directoryEmpty(directory: string): boolean {
  try { return fs.readdirSync(directory).length === 0 } catch { return false }
}

export class ProjectDirectoryService {
  private migration: ProjectDirectoryMigration | null = null

  constructor(private deps: ProjectDirectoryServiceDeps = {}) {}

  private home(): string {
    return this.deps.home || os.homedir()
  }

  private snapshot(): MigrationConfigSnapshot {
    return this.deps.getConfigSnapshot ? this.deps.getConfigSnapshot() : liveConfigSnapshot()
  }

  private commit(root: string | null, revision: string): MigrationConfigSnapshot {
    const builtin = cmsparkProjectRoot(this.home())
    const stored = root && pathsEqual(path.resolve(root), path.resolve(builtin)) ? null : root
    return this.deps.setDefaultRoot ? this.deps.setDefaultRoot(stored, revision) : writeDefaultRoot(stored, revision)
  }

  private engine(): ProjectDirectoryMigration {
    if (this.migration) return this.migration
    const home = this.home()
    const dataDir = this.deps.dataDir || getConfigDir()
    const deps: ProjectMigrationDeps = {
      journalPath: this.deps.journalPath || path.join(dataDir, "project-directory-migration.json"),
      home,
      dataDir,
      getConfigSnapshot: () => this.snapshot(),
      setDefaultRoot: (root, expectedRevision) => this.commit(root, expectedRevision),
      listThreadRoots: this.deps.listThreadRoots || (() => []),
      switchThreadRoots: this.deps.switchThreadRoots || (() => {}),
      activity: this.deps.activity || projectDirectoryActivity,
      requestConfirmation: async details => this.deps.requestConfirmation
        ? this.deps.requestConfirmation(details)
        : { confirmationId: "missing", approved: false, reason: "denied" },
      trash: directory => this.deps.trash ? this.deps.trash(directory) : moveDirectoryToTrash(directory),
      onProgress: state => this.deps.onProgress?.(state),
      ...(this.deps.now ? { now: this.deps.now } : {}),
      ...(this.deps.copyFileSync ? { copyFileSync: this.deps.copyFileSync } : {}),
      ...(this.deps.statfsSync ? { statfsSync: this.deps.statfsSync } : {}),
    }
    this.migration = new ProjectDirectoryMigration(deps)
    return this.migration
  }

  view(): ProjectDirectoryView {
    const snap = this.snapshot()
    const builtin = cmsparkProjectRoot(this.home())
    const configured = configuredRoot(snap)
    let migration: MigrationPublicState | null = null
    try { migration = this.engine().status() } catch (error) {
      return { builtin, configured, effective: null, source: null, available: false, config_revision: snap.revision, migration: null, error: errorCode(error) }
    }
    if (!configured) {
      return { builtin, configured: null, effective: builtin, source: "builtin", available: true, config_revision: snap.revision, migration }
    }
    const verified = verifyUserProjectRoot(configured)
    if (!verified.ok) {
      return { builtin, configured, effective: null, source: "default", available: false, config_revision: snap.revision, migration, error: verified.error }
    }
    return { builtin, configured, effective: verified.path, source: "default", available: true, config_revision: snap.revision, migration }
  }

  private currentSource(): { path: string; empty: boolean } | { error: string } {
    const current = this.view()
    if (!current.available || !current.effective) return { error: current.error || "MIGRATION_SOURCE_UNAVAILABLE" }
    if (current.source === "builtin") {
      const ensured = ensureBuiltinProjectRoot(this.home())
      if (!ensured.ok) return { error: ensured.error }
      return { path: ensured.path, empty: directoryEmpty(ensured.path) }
    }
    return { path: current.effective, empty: directoryEmpty(current.effective) }
  }

  /**
   * A preflight/switch/trash journal keeps the current default until the switch
   * confirmation succeeds. Re-selecting a directory must explain that instead of
   * surfacing the internal MIGRATION_ALREADY_ACTIVE code or opening a second picker.
   */
  private activeMigrationResult(): ProjectDirectoryResult | null {
    try {
      const active = this.engine().status()
      if (!active || active.phase === "complete") return null
      return { ok: false, error: "MIGRATION_ALREADY_ACTIVE", message: MIGRATION_ACTIVE_MESSAGE, view: this.view() }
    } catch (error) {
      return { ok: false, error: errorCode(error), message: errorMessage(error), view: this.view() }
    }
  }

  async pick(configRevision: string): Promise<ProjectDirectoryResult> {
    const snap = this.snapshot()
    if (!configRevision || snap.revision !== configRevision) return { ok: false, error: "CONFIG_REVISION_CONFLICT", view: this.view() }
    const active = this.activeMigrationResult()
    if (active) return active
    if (!this.deps.pickFolder) return { ok: false, error: "PROJECT_DIRECTORY_PICKER_UNAVAILABLE", view: this.view() }
    const picked = await this.deps.pickFolder(PROMPT, this.view().effective || cmsparkProjectRoot(this.home()))
    if (picked.cancelled || picked.error === "cancelled") return { ok: false, error: "PROJECT_DIRECTORY_PICK_CANCELLED", view: this.view() }
    if (!picked.path) return { ok: false, error: picked.error || "PROJECT_DIRECTORY_PICK_FAILED", view: this.view() }
    const verified = verifyUserProjectRoot(picked.path)
    if (!verified.ok) return { ok: false, error: verified.error, view: this.view() }
    return this.retarget(verified.path, snap.revision)
  }

  async useBuiltin(configRevision: string): Promise<ProjectDirectoryResult> {
    const snap = this.snapshot()
    if (!configRevision || snap.revision !== configRevision) return { ok: false, error: "CONFIG_REVISION_CONFLICT", view: this.view() }
    const active = this.activeMigrationResult()
    if (active) return active
    const ensured = ensureBuiltinProjectRoot(this.home())
    if (!ensured.ok) return { ok: false, error: ensured.error, view: this.view() }
    if (!this.view().configured) return { ok: true, view: this.view() }
    return this.retarget(ensured.path, snap.revision)
  }

  private async retarget(destination: string, revision: string): Promise<ProjectDirectoryResult> {
    const active = this.activeMigrationResult()
    if (active) return active
    const latest = this.snapshot()
    const configured = configuredRoot(latest)
    if (configured && !verifyUserProjectRoot(configured).ok) {
      // An unavailable configured source cannot be migrated. Allow an explicit
      // new selection to replace only that reference; never block it behind the
      // dead source, and never bypass an unfinished migration journal.
      try {
        this.commit(destination, latest.revision)
        return { ok: true, view: this.view() }
      } catch (error) {
        return { ok: false, error: errorCode(error), message: errorMessage(error), view: this.view() }
      }
    }
    const source = this.currentSource()
    if ("error" in source) return { ok: false, error: source.error, view: this.view() }
    if (pathsEqual(source.path, destination)) {
      try {
        this.commit(destination, this.snapshot().revision || revision)
        return { ok: true, message: DUPLICATE_SELECTION_MESSAGE, view: this.view() }
      } catch (error) {
        return { ok: false, error: errorCode(error), message: errorMessage(error), view: this.view() }
      }
    }
    if (source.empty) {
      try {
        this.commit(destination, this.snapshot().revision || revision)
        return { ok: true, view: this.view() }
      } catch (error) {
        return { ok: false, error: errorCode(error), message: errorMessage(error), view: this.view() }
      }
    }
    try {
      const started = await this.engine().begin(source.path, destination)
      if (!started) this.commit(destination, this.snapshot().revision)
      return { ok: true, view: this.view() }
    } catch (error) {
      return { ok: false, error: errorCode(error), message: errorMessage(error), view: this.view() }
    }
  }

  async confirm(id: string, revision: number, stage: MigrationStage): Promise<ProjectDirectoryResult> {
    try {
      await this.engine().confirm(id, revision, stage)
      return { ok: true, view: this.view() }
    } catch (error) {
      return { ok: false, error: errorCode(error), message: errorMessage(error), view: this.view() }
    }
  }

  async cancel(id: string, revision: number): Promise<ProjectDirectoryResult> {
    try {
      this.engine().cancel(id, revision)
      return { ok: true, message: MIGRATION_CANCEL_DONE_MESSAGE, view: this.view() }
    } catch (error) {
      return { ok: false, error: errorCode(error), message: errorMessage(error), view: this.view() }
    }
  }
}

let singleton: ProjectDirectoryService | null = null

export function getProjectDirectoryService(): ProjectDirectoryService {
  if (!singleton) singleton = new ProjectDirectoryService()
  return singleton
}

export function __resetProjectDirectoryServiceForTests(): void {
  singleton = null
}

export function builtinProjectLabel(): string {
  return `~/${CMSPARK_PROJECT_DIRNAME}`
}
