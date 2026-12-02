import * as path from "node:path"
import type { ThreadManager } from "../../threads/thread-manager"
import type { SecurityConfirmationDetails, SecurityConfirmationDecision } from "../../security-confirmation"
import { MigrationError, type ThreadRootChange } from "../../capability/project-dir-migration"
import { ProjectDirectoryService, type ProjectDirectoryServiceDeps, type ProjectDirectoryResult } from "../../capability/project-directory-service"
import { pickFolderNative } from "../../obsidian/folder-picker"

type Holder = {
  threads: ThreadManager | null
  requestConfirmation?: (details: SecurityConfirmationDetails) => Promise<SecurityConfirmationDecision>
  broadcast?: (data: unknown) => void
  pickFolder?: ProjectDirectoryServiceDeps["pickFolder"]
}

const holder: Holder = { threads: null }
let service: ProjectDirectoryService | null = null

function same(a: string, b: string): boolean {
  const left = path.normalize(a)
  const right = path.normalize(b)
  return process.platform === "win32" ? left.toLowerCase() === right.toLowerCase() : left === right
}

function switchThreadRoots(changes: ThreadRootChange[]): void {
  const threads = holder.threads
  if (!threads) throw new MigrationError("MIGRATION_THREAD_CONFIG_CHANGED")
  const applied: ThreadRootChange[] = []
  try {
    for (const change of changes) {
      const thread = threads.get(change.id) as { workspace_root?: string | null } | undefined
      const current = typeof thread?.workspace_root === "string" ? thread.workspace_root : ""
      if (!thread || !same(current, change.from)) throw new MigrationError("MIGRATION_THREAD_CONFIG_CHANGED", change.id)
      threads.update(change.id, { workspace_root: change.to })
      applied.push(change)
    }
  } catch (error) {
    let rollbackFailed = false
    for (const change of applied.reverse()) {
      try { threads.update(change.id, { workspace_root: change.from }) } catch { rollbackFailed = true }
    }
    if (rollbackFailed) throw new MigrationError("MIGRATION_SWITCH_UNKNOWN")
    throw error
  }
}

function productionService(): ProjectDirectoryService {
  if (!service) {
    service = new ProjectDirectoryService({
      pickFolder: (prompt, initial) => holder.pickFolder ? holder.pickFolder(prompt, initial) : pickFolderNative(prompt, initial),
      requestConfirmation: details => holder.requestConfirmation
        ? holder.requestConfirmation(details)
        : Promise.resolve({ confirmationId: "missing", approved: false, reason: "denied" }),
      listThreadRoots: () => (holder.threads?.list({ include_trashed: true }) || []).map(thread => ({
        id: thread.id,
        workspaceRoot: thread.workspace_root ?? null,
        updated_at: thread.updated_at,
      })),
      switchThreadRoots,
      onProgress: state => holder.broadcast?.({ type: "project_directory.progress", migration: state }),
    })
  }
  return service
}

export function __setProjectDirectoryServiceForTests(next?: ProjectDirectoryService): void {
  service = next || null
}

export async function handleProjectDirectoryMessage(
  type: string,
  rest: any,
  ctx: {
    threadManager: ThreadManager
    requestConfirmation?: Holder["requestConfirmation"]
    broadcast?: Holder["broadcast"]
    pickFolder?: ProjectDirectoryServiceDeps["pickFolder"]
  },
): Promise<any> {
  holder.threads = ctx.threadManager
  holder.requestConfirmation = ctx.requestConfirmation
  holder.broadcast = ctx.broadcast
  holder.pickFolder = ctx.pickFolder
  const id = typeof rest?.id === "string" ? rest.id : undefined
  const reply = (body: Record<string, unknown>) => ({ type: "project_directory.state", ...(id ? { id } : {}), ...body })
  // get/status already answer with the flattened view. pick/use_builtin/confirm
  // must use the same wire shape: the settings UI reads effective/source/migration
  // at top level, so a nested {view:{…}} leaves it stuck on 尚未读取 / 来源：不可用.
  const replyResult = (result: ProjectDirectoryResult) => {
    const { view, ...rest } = result
    // Result-level error/message must win over view.error (e.g. CONFIG_REVISION_CONFLICT
    // must not be masked by an unrelated unavailable configured root).
    return reply({ ...view, ...rest })
  }
  const directory = productionService()
  try {
    if (type === "project_directory.get" || type === "project_directory.migration.status") return reply({ ok: true, ...directory.view() })
    if (type === "project_directory.pick" || type === "project_directory.use_builtin") {
      if (typeof rest?.config_revision !== "string" || !rest.config_revision || rest.config_revision.length > 128) {
        return reply({ ...directory.view(), ok: false, error: "INVALID_CONFIG_REVISION" })
      }
      const result = type === "project_directory.pick"
        ? await directory.pick(rest.config_revision)
        : await directory.useBuiltin(rest.config_revision)
      return replyResult(result)
    }
    if (type === "project_directory.migration.confirm") {
      const stage = rest?.stage
      const migrationId = rest?.migration_id
      if ((stage !== "copy" && stage !== "switch" && stage !== "trash") || typeof migrationId !== "string" || !/^[0-9a-f-]{36}$/.test(migrationId) || !Number.isSafeInteger(rest?.revision)) {
        return reply({ ...directory.view(), ok: false, error: "MIGRATION_CONFIRMATION_STALE" })
      }
      const result = await directory.confirm(migrationId, rest.revision, stage)
      return replyResult(result)
    }
    if (type === "project_directory.migration.cancel") {
      const migrationId = rest?.migration_id
      if (typeof migrationId !== "string" || !/^[0-9a-f-]{36}$/.test(migrationId) || !Number.isSafeInteger(rest?.revision)) {
        return reply({
          ...directory.view(),
          ok: false,
          error: "MIGRATION_CANCEL_STALE",
          message: "取消请求已过期，请刷新后重试；未删除任何文件。",
        })
      }
      const result = await directory.cancel(migrationId, rest.revision)
      return replyResult(result)
    }
    return reply({ ...directory.view(), ok: false, error: "PROJECT_DIRECTORY_UNKNOWN" })
  } catch (error) {
    const code = error instanceof MigrationError ? error.code : "MIGRATION_IO_FAILED"
    return reply({ ok: false, error: code, message: error instanceof Error ? error.message : String(error) })
  }
}
