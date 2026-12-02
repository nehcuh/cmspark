import test from "node:test"
import assert from "node:assert/strict"
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { MigrationError, ProjectDirectoryMigration, type MigrationStage } from "../src/capability/project-dir-migration"
import { ProjectDirectoryService } from "../src/capability/project-directory-service"
import { combineDirectoryActivity } from "../src/capability/project-directory-activity"
import { consumeNativePick, setWorkspaceRoot } from "../src/capability/workspace"
import { resolveAcpWorkspaceRoot } from "../src/acp/workspace-bind"
import { normalizeShellCwd } from "../src/capability/shell"
import { prepareBrowserDownloadParams } from "../src/path-sandbox"
import { defaultFilesystemServerConfig } from "../src/mcp/filesystem-home"
import { handleConfigFamily } from "../src/message-router/handlers/config"
import { getConfigSnapshot, initDataDir, saveConfig } from "../src/config"

// Canonicalize the scratch root: macOS TMPDIR (/var → /private/var) would otherwise
// make realpath-based journal paths differ from the lexical fixture paths.
const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "cmspark-migration-938-")))
let serial = 0

function codeOf(error: unknown): string {
  if (error instanceof MigrationError) return error.code
  if (error instanceof Error && /^[A-Z0-9_]+$/.test(error.message)) return error.message
  return ""
}

/** Resolve the rejected error so callers can assert more than the code alone. */
async function expectCode(run: () => Promise<unknown>, code: string): Promise<unknown> {
  let caught: unknown
  await assert.rejects(run, (error: unknown) => {
    caught = error
    return codeOf(error) === code
  })
  return caught
}

type Harness = ReturnType<typeof createHarness>

function createHarness(options?: { files?: boolean }) {
  const id = `${serial++}`
  const base = path.join(scratch, id)
  const home = path.join(base, "home")
  const source = path.join(base, "source")
  const destination = path.join(base, "destination")
  const dataDir = path.join(base, "data")
  fs.mkdirSync(source, { recursive: true, mode: 0o755 })
  fs.mkdirSync(destination, { recursive: true, mode: 0o755 })
  fs.mkdirSync(home, { recursive: true })
  fs.mkdirSync(dataDir, { recursive: true })
  if (options?.files !== false) fs.writeFileSync(path.join(source, "note.txt"), "alpha")
  const config = { revision: "rev-1", defaultRoot: null as string | null }
  const threads: Array<{ id: string; workspaceRoot: string | null }> = []
  const trashed: string[] = []
  let activity: "idle" | "busy" | "unknown" = "idle"
  let approve = true
  let failNextSet: Error | null = null
  let copyFileSync: ((source: string, destination: string, flags: number) => void) | undefined
  let statfsSync: (() => { bavail: number; bsize: number }) | undefined
  const migration = new ProjectDirectoryMigration({
    journalPath: path.join(dataDir, "journal.json"),
    home,
    dataDir,
    getConfigSnapshot: () => ({ revision: config.revision, defaultRoot: config.defaultRoot }),
    setDefaultRoot: (root, expected) => {
      if (failNextSet) { const error = failNextSet; failNextSet = null; throw error }
      if (expected !== config.revision) throw new Error("CONFIG_REVISION_CONFLICT")
      config.defaultRoot = root
      config.revision += "x"
      return { revision: config.revision, defaultRoot: config.defaultRoot }
    },
    listThreadRoots: () => threads.map(thread => ({ ...thread })),
    switchThreadRoots: changes => {
      for (const change of changes) {
        const thread = threads.find(item => item.id === change.id)
        if (!thread || path.resolve(thread.workspaceRoot || "") !== path.resolve(change.from)) {
          throw new MigrationError("MIGRATION_THREAD_CONFIG_CHANGED")
        }
        thread.workspaceRoot = change.to
      }
    },
    activity: () => activity,
    requestConfirmation: async () => ({ confirmationId: "test", approved: approve, reason: approve ? "approved" : "denied" }),
    trash: async directory => { trashed.push(directory); fs.renameSync(directory, `${directory}.trashed`) },
    copyFileSync: (sourcePath, destinationPath, flags) => (copyFileSync || fs.copyFileSync)(sourcePath, destinationPath, flags),
    statfsSync: () => statfsSync ? statfsSync() : { bavail: 1_000_000_000, bsize: 1 },
  })
  return {
    migration, source, destination, home, dataDir, config, threads, trashed,
    /** The staging sibling `begin` creates next to the destination. */
    stagingFor: (migrationId: string) => path.join(
      path.dirname(destination), `.${path.basename(destination)}.cmspark-migration-${migrationId}.staging`),
    setActivity: (next: typeof activity) => { activity = next },
    setApprove: (next: boolean) => { approve = next },
    setCopy: (next: typeof copyFileSync) => { copyFileSync = next },
    setStatfs: (next: typeof statfsSync) => { statfsSync = next },
    failNextSet: (error?: Error) => { failNextSet = error || new Error("CONFIG_REVISION_CONFLICT") },
  }
}

async function copyAndSwitch(h: Harness) {
  const started = await h.migration.begin(h.source, h.destination)
  assert.ok(started)
  if (!started) return started
  const copied = await h.migration.confirm(started.id, started.revision, "copy")
  return h.migration.confirm(copied.id, copied.revision, "switch")
}

test("preflight records manifest and refuses conflicts, case collisions, special files, space, and forbidden roots", async () => {
  const conflict = createHarness()
  fs.writeFileSync(path.join(conflict.destination, "note.txt"), "different")
  await expectCode(() => conflict.migration.begin(conflict.source, conflict.destination), "MIGRATION_TARGET_CONFLICT")
  assert.equal(fs.readFileSync(path.join(conflict.destination, "note.txt"), "utf8"), "different")

  const folded = createHarness()
  fs.writeFileSync(path.join(folded.destination, "readme"), "target")
  fs.writeFileSync(path.join(folded.source, "Readme"), "source")
  await expectCode(() => folded.migration.begin(folded.source, folded.destination), "MIGRATION_CASE_CONFLICT")

  const special = createHarness()
  let linked = true
  try { fs.symlinkSync(path.join(special.source, "note.txt"), path.join(special.source, "link")) }
  catch { linked = false /* host without symlink privilege: nothing to assert */ }
  if (linked) {
    await expectCode(() => special.migration.begin(special.source, special.destination), "MIGRATION_SPECIAL_FILE")
  }

  const tight = createHarness()
  tight.setStatfs(() => { throw new Error("statfs down") })
  await expectCode(() => tight.migration.begin(tight.source, tight.destination), "MIGRATION_SPACE_UNKNOWN")
  const small = createHarness()
  small.setStatfs(() => ({ bavail: 1, bsize: 1 }))
  await expectCode(() => small.migration.begin(small.source, small.destination), "MIGRATION_INSUFFICIENT_SPACE")

  const root = createHarness()
  await expectCode(() => root.migration.begin(path.parse(root.source).root, root.destination), "MIGRATION_FORBIDDEN_ROOT")
  await expectCode(() => root.migration.begin(root.home, root.destination), "MIGRATION_FORBIDDEN_ROOT")
  await expectCode(() => root.migration.begin(root.dataDir, root.destination), "MIGRATION_FORBIDDEN_DATA_DIR")
  const nested = path.join(root.source, "nested")
  fs.mkdirSync(nested)
  await expectCode(() => root.migration.begin(root.source, nested), "MIGRATION_OVERLAPPING_ROOTS")
  assert.equal(fs.existsSync(path.join(root.destination, "note.txt")), false)
})

test("copy, verify, switch, and trash are idempotent and use only the mock trash", async () => {
  const h = createHarness()
  fs.mkdirSync(path.join(h.source, "dir"))
  fs.writeFileSync(path.join(h.source, "dir", "child.txt"), "child")
  h.threads.push({ id: "thread-1", workspaceRoot: path.join(h.source, "dir") })
  const started = await h.migration.begin(h.source, h.destination)
  assert.ok(started)
  if (!started) return
  const again = await h.migration.begin(h.source, h.destination)
  assert.equal(again?.id, started.id)
  const staging = h.stagingFor(started.id)
  const copied = await h.migration.confirm(started.id, started.revision, "copy")
  assert.equal(copied.phase, "awaiting_switch_confirmation")
  // Copy only fills the staging sibling. The target directory is read after switch.
  assert.equal(fs.readFileSync(path.join(staging, "note.txt"), "utf8"), "alpha")
  assert.equal(fs.readFileSync(path.join(staging, "dir", "child.txt"), "utf8"), "child")
  assert.equal(fs.existsSync(path.join(copied.destination, "note.txt")), false)
  assert.equal(fs.existsSync(h.source), true)
  const switched = await h.migration.confirm(copied.id, copied.revision, "switch")
  assert.equal(switched.phase, "awaiting_trash_confirmation")
  assert.equal(fs.readFileSync(path.join(switched.destination, "note.txt"), "utf8"), "alpha")
  assert.equal(fs.readFileSync(path.join(switched.destination, "dir", "child.txt"), "utf8"), "child")
  assert.equal(h.threads[0].workspaceRoot, path.join(h.destination, "dir"))
  assert.equal(h.config.defaultRoot, h.destination)
  assert.equal(fs.existsSync(staging), true)
  const done = await h.migration.confirm(switched.id, switched.revision, "trash")
  assert.equal(done.phase, "complete")
  assert.equal(fs.existsSync(h.source), false)
  assert.equal(fs.existsSync(staging), false)
  assert.equal(fs.readFileSync(path.join(h.destination, "dir", "child.txt"), "utf8"), "child")
  assert.deepEqual(h.trashed.map(item => path.basename(item)).sort(), [path.basename(h.source), path.basename(staging)].sort())
})

test("failure, stale confirmation, source change, rollback, and activity block deletion without removing originals", async () => {
  const denied = createHarness()
  denied.setApprove(false)
  const deniedStart = await denied.migration.begin(denied.source, denied.destination)
  assert.ok(deniedStart)
  if (!deniedStart) return
  await expectCode(() => denied.migration.confirm(deniedStart.id, deniedStart.revision, "copy"), "MIGRATION_CONFIRMATION_DENIED")
  await expectCode(() => denied.migration.confirm(deniedStart.id, deniedStart.revision - 1, "copy"), "MIGRATION_CONFIRMATION_STALE")

  const changed = createHarness()
  const changedStart = await changed.migration.begin(changed.source, changed.destination)
  assert.ok(changedStart)
  if (!changedStart) return
  fs.appendFileSync(path.join(changed.source, "note.txt"), " mutated")
  await expectCode(() => changed.migration.confirm(changedStart.id, changedStart.revision, "copy"), "MIGRATION_SOURCE_CHANGED")
  assert.equal(fs.existsSync(path.join(changed.destination, "note.txt")), false)

  const rollback = createHarness()
  fs.writeFileSync(path.join(rollback.destination, "original.txt"), "keep-me")
  fs.writeFileSync(path.join(rollback.source, "fresh.txt"), "new")
  const originalMode = fs.statSync(rollback.destination).mode & 0o777
  rollback.failNextSet()
  const started = await rollback.migration.begin(rollback.source, rollback.destination)
  assert.ok(started)
  if (!started) return
  const copied = await rollback.migration.confirm(started.id, started.revision, "copy")
  await expectCode(() => rollback.migration.confirm(copied.id, copied.revision, "switch"), "CONFIG_REVISION_CONFLICT")
  assert.equal(fs.readFileSync(path.join(rollback.destination, "original.txt"), "utf8"), "keep-me")
  assert.equal(fs.readFileSync(path.join(rollback.destination, "fresh.txt"), "utf8"), "new")
  assert.equal(fs.existsSync(rollback.source), true)
  assert.equal(fs.statSync(rollback.destination).mode & 0o777, originalMode)
  assert.equal(rollback.trashed.length, 0)

  const busy = createHarness()
  const switched = await copyAndSwitch(busy)
  assert.ok(switched)
  if (!switched) return
  busy.setActivity("busy")
  await expectCode(() => busy.migration.confirm(switched.id, switched.revision, "trash"), "MIGRATION_ACTIVITY_BUSY")
  // A refused attempt still records last_error and advances the journal revision.
  // The next confirmation must quote the refreshed revision, as the UI does from
  // the view it receives; the pre-refusal revision is now genuinely stale.
  busy.setActivity("unknown")
  const afterBusy = busy.migration.status()
  assert.equal(afterBusy?.phase, "awaiting_trash_confirmation")
  assert.match(afterBusy?.last_error || "", /MIGRATION_ACTIVITY_BUSY/)
  await expectCode(() => busy.migration.confirm(switched.id, switched.revision, "trash"), "MIGRATION_CONFIRMATION_STALE")
  await expectCode(() => busy.migration.confirm(afterBusy!.id, afterBusy!.revision, "trash"), "MIGRATION_ACTIVITY_UNKNOWN")
  assert.equal(fs.existsSync(busy.source), true)
  assert.equal(busy.trashed.length, 0)
  const afterUnknown = busy.migration.status()
  assert.equal(afterUnknown?.phase, "awaiting_trash_confirmation")
  assert.match(afterUnknown?.last_error || "", /MIGRATION_ACTIVITY_UNKNOWN/)
  busy.setActivity("idle")
  const resumed = await busy.migration.confirm(afterUnknown!.id, afterUnknown!.revision, "trash")
  assert.equal(resumed.phase, "complete")
  assert.equal(fs.existsSync(busy.source), false)

  // Independent scenario: activity is already non-idle when preflight starts.
  const fresh = createHarness()
  fresh.setActivity("busy")
  await expectCode(() => fresh.migration.begin(fresh.source, fresh.destination), "MIGRATION_ACTIVITY_BUSY")
  fresh.setActivity("unknown")
  await expectCode(() => fresh.migration.begin(fresh.source, fresh.destination), "MIGRATION_ACTIVITY_UNKNOWN")
  assert.equal(fresh.migration.status(), null)
  assert.equal(fs.readdirSync(path.dirname(fresh.destination)).filter(name => name.includes(".staging")).length, 0)
  fresh.setActivity("idle")
  assert.ok(await fresh.migration.begin(fresh.source, fresh.destination))

  // A raw (non-code) config write failure during switch keeps its cause, rolls
  // thread roots back, keeps both directories, and can be retried.
  const rawConfig = createHarness()
  rawConfig.threads.push({ id: "thread-raw", workspaceRoot: rawConfig.source })
  const rawStart = await rawConfig.migration.begin(rawConfig.source, rawConfig.destination)
  assert.ok(rawStart)
  if (!rawStart) return
  const rawCopied = await rawConfig.migration.confirm(rawStart.id, rawStart.revision, "copy")
  const configError = new Error("config disk full")
  rawConfig.failNextSet(configError)
  const rawFailure = await expectCode(
    () => rawConfig.migration.confirm(rawCopied.id, rawCopied.revision, "switch"), "MIGRATION_IO_FAILED")
  assert.ok(rawFailure instanceof MigrationError)
  assert.equal(rawFailure.cause, configError)
  assert.match(rawFailure.message, /config disk full/)
  assert.equal(rawConfig.threads[0].workspaceRoot, rawConfig.source)
  assert.equal(rawConfig.config.defaultRoot, null)
  assert.equal(fs.existsSync(path.join(rawConfig.source, "note.txt")), true)
  assert.equal(fs.readFileSync(path.join(rawConfig.destination, "note.txt"), "utf8"), "alpha")
  const rawStatus = rawConfig.migration.status()
  assert.equal(rawStatus?.phase, "awaiting_switch_confirmation")
  assert.match(rawStatus?.last_error || "", /MIGRATION_IO_FAILED: config disk full/)
  const rawDone = await rawConfig.migration.confirm(rawStatus!.id, rawStatus!.revision, "switch")
  assert.equal(rawDone.phase, "awaiting_trash_confirmation")
  assert.equal(rawConfig.threads[0].workspaceRoot, rawConfig.destination)

  const reverted = createHarness()
  const ready = await copyAndSwitch(reverted)
  assert.ok(ready)
  if (!ready) return
  reverted.config.defaultRoot = reverted.source
  await expectCode(() => reverted.migration.confirm(ready.id, ready.revision, "trash"), "MIGRATION_CONFIG_ROLLED_BACK")
  assert.equal(fs.existsSync(reverted.source), true)
})

test("interrupted copy can be retried, EXDEV falls back, and a bad journal cannot escape", async () => {
  const retry = createHarness()
  const diskFull = new Error("disk full")
  let failed = false
  retry.setCopy((source, destination, flags) => {
    if (!failed) { failed = true; throw diskFull }
    fs.copyFileSync(source, destination, flags)
  })
  const started = await retry.migration.begin(retry.source, retry.destination)
  assert.ok(started)
  if (!started) return
  // The raw copy error surfaces as MIGRATION_IO_FAILED, keeping the cause and
  // the source → staging paths it happened on.
  const failure = await expectCode(() => retry.migration.confirm(started.id, started.revision, "copy"), "MIGRATION_IO_FAILED")
  assert.ok(failure instanceof MigrationError)
  assert.equal(failure.cause, diskFull)
  assert.match(failure.message, /^disk full \[/)
  assert.ok(failure.message.includes(path.join(retry.source, "note.txt")), failure.message)
  assert.ok(failure.message.includes(path.join(retry.stagingFor(started.id), "note.txt")), failure.message)
  const status = retry.migration.status()
  assert.equal(status?.phase, "awaiting_copy_confirmation")
  assert.match(status?.last_error || "", /MIGRATION_IO_FAILED: disk full \[.*note\.txt -> .*note\.txt\]/)
  const copied = await retry.migration.confirm(status!.id, status!.revision, "copy")
  assert.equal(copied.phase, "awaiting_switch_confirmation")

  const cross = createHarness()
  cross.setCopy(() => { const error = new Error("cross device") as NodeJS.ErrnoException; error.code = "EXDEV"; throw error })
  const crossStart = await cross.migration.begin(cross.source, cross.destination)
  assert.ok(crossStart)
  if (!crossStart) return
  const crossCopied = await cross.migration.confirm(crossStart.id, crossStart.revision, "copy")
  assert.equal(crossCopied.phase, "awaiting_switch_confirmation")
  const staging = path.join(path.dirname(cross.destination), `.${path.basename(cross.destination)}.cmspark-migration-${crossStart.id}.staging`, "note.txt")
  assert.equal(fs.readFileSync(staging, "utf8"), "alpha")

  const crashed = createHarness()
  const crashStart = await crashed.migration.begin(crashed.source, crashed.destination)
  assert.ok(crashStart)
  const journalPath = path.join(crashed.dataDir, "journal.json")
  const journal = JSON.parse(fs.readFileSync(journalPath, "utf8"))
  journal.phase = "copying"
  fs.writeFileSync(journalPath, JSON.stringify(journal))
  assert.equal(crashed.migration.status()?.phase, "awaiting_copy_confirmation")
  journal.phase = "trashing"
  journal.revision = crashed.migration.status()!.revision
  fs.writeFileSync(journalPath, JSON.stringify({ ...JSON.parse(fs.readFileSync(journalPath, "utf8")), phase: "trashing" }))
  assert.equal(crashed.migration.status()?.phase, "awaiting_trash_confirmation")

  journal.manifest = [{ path: "../outside", kind: "file", identity: "x", size: 1, sha256: "00" }]
  fs.writeFileSync(journalPath, JSON.stringify(journal))
  assert.throws(() => crashed.migration.status(), error => codeOf(error) === "MIGRATION_JOURNAL_INVALID")
  fs.writeFileSync(journalPath, "{ truncated")
  assert.throws(() => crashed.migration.status(), error => codeOf(error) === "MIGRATION_JOURNAL_INVALID")
})

test("restart during switch or trash fails closed and rollback keeps the previous default", async () => {
  const mixed = createHarness()
  mixed.threads.push({ id: "thread-a", workspaceRoot: mixed.source })
  const switched = await copyAndSwitch(mixed)
  assert.ok(switched)
  const journalPath = path.join(mixed.dataDir, "journal.json")
  const journal = JSON.parse(fs.readFileSync(journalPath, "utf8"))
  journal.phase = "switching"
  mixed.threads[0].workspaceRoot = mixed.source
  mixed.config.defaultRoot = null
  fs.writeFileSync(journalPath, JSON.stringify(journal))
  assert.equal(mixed.migration.status()?.phase, "awaiting_switch_confirmation")

  const half = createHarness()
  half.threads.push({ id: "thread-b", workspaceRoot: half.source })
  const halfSwitched = await copyAndSwitch(half)
  assert.ok(halfSwitched)
  const halfJournal = JSON.parse(fs.readFileSync(path.join(half.dataDir, "journal.json"), "utf8"))
  halfJournal.phase = "switching"
  half.threads[0].workspaceRoot = half.destination
  half.config.defaultRoot = null
  fs.writeFileSync(path.join(half.dataDir, "journal.json"), JSON.stringify(halfJournal))
  assert.equal(half.migration.status()?.phase, "recovery_required")
  await expectCode(() => half.migration.confirm(halfSwitched.id, half.migration.status()!.revision, "trash"), "MIGRATION_CONFIRMATION_STALE")
  assert.equal(fs.existsSync(half.source), true)

  const removed = createHarness()
  const removedSwitched = await copyAndSwitch(removed)
  assert.ok(removedSwitched)
  fs.renameSync(removed.source, `${removed.source}.trashed`)
  const removedJournal = JSON.parse(fs.readFileSync(path.join(removed.dataDir, "journal.json"), "utf8"))
  removedJournal.phase = "trashing"
  fs.writeFileSync(path.join(removed.dataDir, "journal.json"), JSON.stringify(removedJournal))
  assert.equal(removed.migration.status()?.phase, "complete")
})

test("activity unknown dominates, and the migration code never shells out to rm", () => {
  assert.equal(combineDirectoryActivity(["idle", "idle", "idle"]), "idle")
  assert.equal(combineDirectoryActivity(["idle", "busy", "idle"]), "busy")
  assert.equal(combineDirectoryActivity(["busy", "unknown"]), "unknown")
  // Compiled tests live in .test-dist/tests; source runs live in tests/.
  const sourceRoot = path.resolve(__dirname, path.basename(path.dirname(__dirname)) === ".test-dist" ? "../../src" : "../src")
  const migration = fs.readFileSync(path.join(sourceRoot, "capability/project-dir-migration.ts"), "utf8")
  const trash = fs.readFileSync(path.join(sourceRoot, "capability/project-directory-trash.ts"), "utf8")
  assert.equal(migration.includes("fs.rmSync"), false)
  assert.equal(migration.includes("rm -rf"), false)
  assert.equal(trash.includes("fs.rmSync"), false)
  assert.equal(trash.includes("unlinkSync"), false)
  assert.match(trash, /SendToRecycleBin|Finder|gio/)
  assert.match(migration, /cmspark-copying/)
})

test("picker uses config revision, does not chmod or create, and does not widen ACP shell MCP or downloads", async () => {
  const home = path.join(scratch, "service-home")
  const selected = path.join(scratch, "service-selected")
  const data = path.join(scratch, "service-data")
  fs.mkdirSync(home, { recursive: true })
  fs.mkdirSync(selected, { mode: 0o755 })
  fs.writeFileSync(path.join(selected, "already.txt"), "kept")
  fs.mkdirSync(path.join(home, "CMspark-project"), { recursive: true })
  fs.writeFileSync(path.join(home, "CMspark-project", "old.txt"), "old")
  fs.mkdirSync(data, { recursive: true })
  const previousData = process.env.CMSPARK_DATA_DIR
  process.env.CMSPARK_DATA_DIR = data
  await initDataDir()
  saveConfig({ project_directory: { default_root: null } })
  const mode = fs.statSync(selected).mode & 0o777
  let config = getConfigSnapshot()
  const mcpBefore = JSON.stringify(defaultFilesystemServerConfig("darwin", home))
  const service = new ProjectDirectoryService({
    home,
    dataDir: data,
    journalPath: path.join(data, "journal.json"),
    pickFolder: async () => ({ path: selected }),
    requestConfirmation: async () => ({ confirmationId: "svc", approved: true, reason: "approved" }),
    trash: async () => { throw new Error("trash must not run for preflight") },
    activity: () => "idle",
    getConfigSnapshot: () => {
      const snap = getConfigSnapshot()
      config = snap
      const root = snap.config.project_directory?.default_root
      return { revision: snap.revision, defaultRoot: typeof root === "string" ? root : null }
    },
    setDefaultRoot: (root, expected) => {
      saveConfig({ project_directory: { default_root: root } }, undefined, expected)
      const snap = getConfigSnapshot()
      const stored = snap.config.project_directory?.default_root
      return { revision: snap.revision, defaultRoot: typeof stored === "string" ? stored : null }
    },
  })
  const conflict = await service.pick("not-the-revision")
  assert.equal(conflict.ok, false)
  assert.equal(conflict.error, "CONFIG_REVISION_CONFLICT")
  const picked = await service.pick(getConfigSnapshot().revision)
  assert.equal(picked.ok, true)
  assert.equal(picked.view.migration?.phase, "awaiting_copy_confirmation")
  assert.equal(getConfigSnapshot().config.project_directory?.default_root ?? null, null)
  assert.equal(fs.statSync(selected).mode & 0o777, mode)
  assert.equal(fs.readFileSync(path.join(selected, "already.txt"), "utf8"), "kept")
  assert.equal(consumeNativePick(selected), false)
  assert.equal(setWorkspaceRoot(selected).ok, false)
  assert.equal(resolveAcpWorkspaceRoot(null).ok, false)
  assert.equal(normalizeShellCwd({}, null), path.resolve(process.cwd()))
  const download = prepareBrowserDownloadParams({
    params: { downloadPath: path.join(selected, "file.bin") },
    isWorker: false,
    platform: "darwin",
    homedir: () => home,
    fsOps: { existsSync: () => true, realpathSync: candidate => path.resolve(candidate) },
  })
  assert.equal(download.ok, false)
  assert.equal(JSON.stringify(defaultFilesystemServerConfig("darwin", home)), mcpBefore)
  const rejected = await handleConfigFamily("config.set", { config: { project_directory: { default_root: selected } }, config_revision: getConfigSnapshot().revision })
  assert.equal(rejected.error, "PROJECT_DIRECTORY_PICKER_REQUIRED")
  const missing = path.join(scratch, "does-not-exist")
  const missingService = new ProjectDirectoryService({
    home,
    dataDir: data,
    pickFolder: async () => ({ path: missing }),
    getConfigSnapshot: () => {
      const snap = getConfigSnapshot()
      const root = snap.config.project_directory?.default_root
      return { revision: snap.revision, defaultRoot: typeof root === "string" ? root : null }
    },
  })
  const unavailable = await missingService.pick(getConfigSnapshot().revision)
  assert.equal(unavailable.ok, false)
  assert.equal(fs.existsSync(missing), false)
  if (previousData === undefined) delete process.env.CMSPARK_DATA_DIR
  else process.env.CMSPARK_DATA_DIR = previousData
  void config
})

test("preflight cancel removes only empty staging and fails closed for every unsafe state", async () => {
  const journalFor = (h: Harness) => path.join(h.dataDir, "journal.json")
  const empty = createHarness()
  const started = await empty.migration.begin(empty.source, empty.destination)
  assert.ok(started)
  if (!started) return
  const staging = empty.stagingFor(started.id)
  assert.deepEqual(fs.readdirSync(staging), [])
  assert.equal(empty.migration.cancel(started.id, started.revision), null)
  assert.equal(empty.migration.status(), null)
  assert.equal(fs.existsSync(staging), false)
  assert.equal(fs.existsSync(journalFor(empty)), false)
  assert.equal(fs.readFileSync(path.join(empty.source, "note.txt"), "utf8"), "alpha")
  assert.equal(fs.existsSync(path.join(empty.destination, "note.txt")), false)
  assert.deepEqual(empty.trashed, [])

  // A missing staging directory has nothing to delete; the journal is still safe to clear.
  const missing = createHarness()
  const missingStart = await missing.migration.begin(missing.source, missing.destination)
  assert.ok(missingStart)
  if (!missingStart) return
  fs.rmdirSync(missing.stagingFor(missingStart.id))
  assert.equal(missing.migration.cancel(missingStart.id, missingStart.revision), null)
  assert.equal(missing.migration.status(), null)
  assert.equal(fs.existsSync(journalFor(missing)), false)
  assert.equal(fs.existsSync(path.join(missing.source, "note.txt")), true)

  const dirty = createHarness()
  const dirtyStart = await dirty.migration.begin(dirty.source, dirty.destination)
  assert.ok(dirtyStart)
  if (!dirtyStart) return
  const partial = path.join(dirty.stagingFor(dirtyStart.id), "partial.txt")
  fs.writeFileSync(partial, "copied bytes")
  assert.throws(
    () => dirty.migration.cancel(dirtyStart.id, dirtyStart.revision),
    error => codeOf(error) === "MIGRATION_STAGING_NOT_EMPTY",
  )
  assert.equal(fs.readFileSync(partial, "utf8"), "copied bytes")
  assert.equal(fs.existsSync(journalFor(dirty)), true)
  assert.equal(dirty.migration.status()?.phase, "awaiting_copy_confirmation")
  assert.equal(fs.existsSync(path.join(dirty.source, "note.txt")), true)
  assert.equal(fs.existsSync(path.join(dirty.destination, "note.txt")), false)

  const stale = createHarness()
  const staleStart = await stale.migration.begin(stale.source, stale.destination)
  assert.ok(staleStart)
  if (!staleStart) return
  assert.throws(
    () => stale.migration.cancel(staleStart.id, staleStart.revision - 1),
    error => codeOf(error) === "MIGRATION_CANCEL_STALE",
  )
  assert.throws(
    () => stale.migration.cancel("00000000-0000-4000-8000-000000000000", staleStart.revision),
    error => codeOf(error) === "MIGRATION_CANCEL_STALE",
  )
  assert.equal(fs.existsSync(stale.stagingFor(staleStart.id)), true)
  assert.equal(fs.existsSync(journalFor(stale)), true)
  assert.equal(stale.migration.cancel(staleStart.id, staleStart.revision), null)

  const later = createHarness()
  const laterStart = await later.migration.begin(later.source, later.destination)
  assert.ok(laterStart)
  if (!laterStart) return
  const copied = await later.migration.confirm(laterStart.id, laterStart.revision, "copy")
  assert.throws(
    () => later.migration.cancel(copied.id, copied.revision),
    error => codeOf(error) === "MIGRATION_CANCEL_NOT_SAFE",
  )
  assert.equal(later.migration.status()?.phase, "awaiting_switch_confirmation")
  assert.equal(fs.readFileSync(path.join(later.stagingFor(laterStart.id), "note.txt"), "utf8"), "alpha")

  // A failed copy records last_error, so the partial/unknown staging must not be abandoned.
  const failedCopy = createHarness()
  failedCopy.setCopy(() => { throw new Error("disk full") })
  const failedStart = await failedCopy.migration.begin(failedCopy.source, failedCopy.destination)
  assert.ok(failedStart)
  if (!failedStart) return
  await expectCode(() => failedCopy.migration.confirm(failedStart.id, failedStart.revision, "copy"), "MIGRATION_IO_FAILED")
  const failedStatus = failedCopy.migration.status()
  assert.equal(failedStatus?.phase, "awaiting_copy_confirmation")
  assert.match(failedStatus?.last_error || "", /disk full/)
  assert.throws(
    () => failedCopy.migration.cancel(failedStatus!.id, failedStatus!.revision),
    error => codeOf(error) === "MIGRATION_CANCEL_NOT_SAFE",
  )
  assert.equal(fs.existsSync(journalFor(failedCopy)), true)
  assert.equal(fs.existsSync(failedCopy.stagingFor(failedStart.id)), true)
  assert.equal(fs.existsSync(path.join(failedCopy.source, "note.txt")), true)
  assert.equal(fs.existsSync(path.join(failedCopy.destination, "note.txt")), false)
  assert.deepEqual(failedCopy.trashed, [])
})

test("empty source switches without copy and a stage type is closed", async () => {
  const h = createHarness({ files: false })
  assert.equal(await h.migration.begin(h.source, h.destination), null)
  const stages: MigrationStage[] = ["copy", "switch", "trash"]
  assert.deepEqual(stages, ["copy", "switch", "trash"])
})
