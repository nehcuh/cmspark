import test, { after } from "node:test"
import assert from "node:assert/strict"
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { MigrationError, ProjectDirectoryMigration } from "../src/capability/project-dir-migration"
import { ProjectDirectoryService } from "../src/capability/project-directory-service"
import { moveDirectoryToTrash } from "../src/capability/project-directory-trash"

const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "cmspark-migration-safety-938-")))
let serial = 0
after(() => fs.rmSync(scratch, { recursive: true, force: true }))

function codeOf(error: unknown): string {
  if (error instanceof MigrationError) return error.code
  if (error instanceof Error && /^[A-Z0-9_]+$/.test(error.message)) return error.message
  return ""
}

async function expectCode(run: () => Promise<unknown>, code: string): Promise<unknown> {
  let caught: unknown
  await assert.rejects(run, (error: unknown) => {
    caught = error
    return codeOf(error) === code
  })
  return caught
}

function createHarness(options: { dataDirInSource?: boolean } = {}) {
  const base = path.join(scratch, `migration-${serial++}`)
  const home = path.join(base, "home")
  const source = path.join(base, "source")
  const destination = path.join(base, "destination")
  const dataDir = options.dataDirInSource ? path.join(source, "data") : path.join(base, "data")
  const journalPath = path.join(dataDir, "journal.json")
  fs.mkdirSync(source, { recursive: true })
  fs.mkdirSync(destination, { recursive: true })
  fs.mkdirSync(home, { recursive: true })
  fs.mkdirSync(dataDir, { recursive: true })
  fs.writeFileSync(path.join(source, "note.txt"), "alpha")
  const config = { revision: "rev-1", defaultRoot: null as string | null }
  const threads: Array<{ id: string; workspaceRoot: string | null }> = []
  let copyImpl: ((source: string, destination: string, flags: number) => void) | undefined
  let linkImpl: ((source: string, destination: string) => void) | undefined
  const migration = new ProjectDirectoryMigration({
    journalPath,
    home,
    dataDir,
    getConfigSnapshot: () => ({ ...config }),
    setDefaultRoot: (root, expected) => {
      if (expected !== config.revision) throw new Error("CONFIG_REVISION_CONFLICT")
      config.defaultRoot = root
      config.revision = `${config.revision}-next`
      return { ...config }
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
    activity: () => "idle",
    requestConfirmation: async () => ({ confirmationId: "safety", approved: true, reason: "approved" }),
    trash: async directory => { fs.renameSync(directory, `${directory}.trashed`) },
    copyFileSync: (sourcePath, destinationPath, flags) => (copyImpl || fs.copyFileSync)(sourcePath, destinationPath, flags),
    linkSync: (sourcePath, destinationPath) => (linkImpl || fs.linkSync)(sourcePath, destinationPath),
    statfsSync: () => ({ bavail: 1_000_000_000, bsize: 1 }),
  })
  return {
    migration, source, destination, home, dataDir, journalPath, config, threads,
    stagingFor: (id: string) => path.join(
      path.dirname(destination), `.${path.basename(destination)}.cmspark-migration-${id}.staging`),
    setCopy: (next: typeof copyImpl) => { copyImpl = next },
    setLink: (next: typeof linkImpl) => { linkImpl = next },
  }
}

function crossDevice(): NodeJS.ErrnoException {
  const error = new Error("cross device") as NodeJS.ErrnoException
  error.code = "EXDEV"
  return error
}

test("Windows trash mock requires recycle-only Shell flags and an actual disappearance receipt", async () => {
  const directory = fs.mkdtempSync(path.join(scratch, "windows-recycle-'quoted-"))
  fs.writeFileSync(path.join(directory, "note.txt"), "keep")
  let decoded = ""
  await moveDirectoryToTrash(directory, {
    platform: "win32",
    execFile: async (file, args, options) => {
      assert.equal(file, "powershell.exe")
      assert.deepEqual(args.slice(0, -1), ["-NoProfile", "-NonInteractive", "-Sta", "-EncodedCommand"])
      assert.equal(options.timeout, 60_000)
      decoded = Buffer.from(args[args.length - 1], "base64").toString("utf16le")
      fs.renameSync(directory, `${directory}.trashed`)
    },
  })
  assert.match(decoded, /IFileOperation/)
  assert.match(decoded, /FOFX_RECYCLEONDELETE\s*=\s*0x00080000/)
  assert.match(decoded, /FOFX_EARLYFAILURE\s*=\s*0x00100000/)
  assert.match(decoded, /GetAnyOperationsAborted/)
  assert.match(decoded, /GetDriveTypeW/)
  assert.match(decoded, /Network directory cannot be recycled safely/)
  assert.match(decoded, /operation\.DeleteItem\(item/)
  assert.doesNotMatch(decoded, /DeleteDirectory|SendToRecycleBin|Microsoft\.VisualBasic|Directory\.Delete|Remove-Item/)
  assert.equal(fs.existsSync(directory), false)
  assert.equal(fs.readFileSync(path.join(`${directory}.trashed`, "note.txt"), "utf8"), "keep")

  const sourceRoot = path.resolve(__dirname, path.basename(path.dirname(__dirname)) === ".test-dist" ? "../../src" : "../src")
  const source = fs.readFileSync(path.join(sourceRoot, "capability/project-directory-trash.ts"), "utf8")
  assert.doesNotMatch(source, /SendToRecycleBin|Microsoft\.VisualBasic|DeleteDirectory|fs\.rmSync|fs\.unlinkSync/)
})

test("Windows trash shell failure and silent no-op both fail without removing the source", async () => {
  const failed = fs.mkdtempSync(path.join(scratch, "windows-recycle-error-"))
  await assert.rejects(
    moveDirectoryToTrash(failed, { platform: "win32", execFile: async () => { throw new Error("shell failed") } }),
    /MIGRATION_TRASH_FAILED/,
  )
  assert.equal(fs.existsSync(failed), true)

  const noReceipt = fs.mkdtempSync(path.join(scratch, "windows-recycle-no-receipt-"))
  await assert.rejects(
    moveDirectoryToTrash(noReceipt, { platform: "win32", execFile: async () => undefined }),
    /MIGRATION_TRASH_FAILED/,
  )
  assert.equal(fs.existsSync(noReceipt), true)
})

test("thread planning realpaths only lexical source roots and still rejects an invalid internal root", async () => {
  const h = createHarness()
  const nested = path.join(h.source, "nested")
  fs.mkdirSync(nested)
  h.threads.push(
    { id: "external-missing", workspaceRoot: path.join(scratch, "missing-external-root") },
    { id: "internal", workspaceRoot: nested },
  )
  const started = await h.migration.begin(h.source, h.destination)
  assert.ok(started)
  assert.equal(started.thread_count, 1)
  const journal = JSON.parse(fs.readFileSync(h.journalPath, "utf8"))
  assert.deepEqual(journal.thread_changes, [{ id: "internal", from: nested, to: path.join(h.destination, "nested") }])

  const invalid = createHarness()
  invalid.threads.push({ id: "internal-missing", workspaceRoot: path.join(invalid.source, "missing") })
  await expectCode(() => invalid.migration.begin(invalid.source, invalid.destination), "MIGRATION_THREAD_ROOT_INVALID")
  assert.equal(fs.existsSync(invalid.journalPath), false)
})

test("an unavailable configured root can be replaced directly by picker or built-in", async () => {
  const base = path.join(scratch, "invalid-config")
  const home = path.join(base, "home")
  const dataDir = path.join(base, "data")
  const selected = path.join(base, "selected")
  fs.mkdirSync(home, { recursive: true })
  fs.mkdirSync(dataDir, { recursive: true })
  fs.mkdirSync(selected, { recursive: true })
  fs.writeFileSync(path.join(selected, "existing.txt"), "untouched")
  const config = { revision: "rev-1", defaultRoot: path.join(base, "missing") as string | null }
  const deps = {
    home,
    dataDir,
    getConfigSnapshot: () => ({ ...config }),
    setDefaultRoot: (root: string | null, expected: string) => {
      assert.equal(expected, config.revision)
      config.defaultRoot = root
      config.revision = `${config.revision}-next`
      return { ...config }
    },
  }
  const picker = new ProjectDirectoryService({
    ...deps,
    journalPath: path.join(dataDir, "picker-journal.json"),
    pickFolder: async () => ({ path: selected }),
  })
  const picked = await picker.pick(config.revision)
  assert.equal(picked.ok, true)
  assert.equal(config.defaultRoot, selected)
  assert.equal(picked.view.migration, null)
  assert.equal(fs.readFileSync(path.join(selected, "existing.txt"), "utf8"), "untouched")

  config.defaultRoot = path.join(base, "still-missing")
  const builtin = new ProjectDirectoryService({
    ...deps,
    journalPath: path.join(dataDir, "builtin-journal.json"),
  })
  const used = await builtin.useBuiltin(config.revision)
  assert.equal(used.ok, true)
  assert.equal(config.defaultRoot, null)
  assert.equal(used.view.effective, path.join(home, "CMspark-project"))
  assert.equal(used.view.migration, null)
})

test("journal thread changes require unique valid IDs and roots inside source and destination", async () => {
  const h = createHarness()
  h.threads.push({ id: "thread-a", workspaceRoot: h.source })
  const started = await h.migration.begin(h.source, h.destination)
  assert.ok(started)
  const valid = JSON.parse(fs.readFileSync(h.journalPath, "utf8"))
  const change = valid.thread_changes[0]
  const invalidChanges = [
    [{ ...change }, { ...change, to: path.join(h.destination, "other") }],
    [{ ...change, id: "" }],
    [{ ...change, to: path.join(path.dirname(h.destination), "outside") }],
    [{ ...change, from: path.join(path.dirname(h.source), "outside") }],
  ]
  for (const threadChanges of invalidChanges) {
    fs.writeFileSync(h.journalPath, JSON.stringify({ ...valid, thread_changes: threadChanges }))
    assert.throws(() => h.migration.status(), error => codeOf(error) === "MIGRATION_JOURNAL_INVALID")
  }
  fs.writeFileSync(h.journalPath, JSON.stringify(valid))
  assert.equal(h.migration.status()?.id, started.id)
})

test("dataDir nested inside the source is refused during preflight with a clear error", async () => {
  const h = createHarness({ dataDirInSource: true })
  const error = await expectCode(() => h.migration.begin(h.source, h.destination), "MIGRATION_FORBIDDEN_DATA_DIR")
  assert.ok(error instanceof MigrationError)
  assert.match(error.message, /data directory is inside migration root/)
  assert.equal(fs.existsSync(h.journalPath), false)
})

test("EXDEV retry removes a stale current-process temporary before copying", async () => {
  const h = createHarness()
  h.setCopy(() => { throw crossDevice() })
  const started = await h.migration.begin(h.source, h.destination)
  assert.ok(started)
  const staging = h.stagingFor(started.id)
  const temporary = path.join(staging, `note.txt.${process.pid}.cmspark-copying`)
  fs.writeFileSync(temporary, "stale")
  const copied = await h.migration.confirm(started.id, started.revision, "copy")
  assert.equal(copied.phase, "awaiting_switch_confirmation")
  assert.equal(fs.readFileSync(path.join(staging, "note.txt"), "utf8"), "alpha")
  assert.equal(fs.existsSync(temporary), false)
})

test("EXDEV exclusive publication atomically refuses a late destination conflict", async () => {
  const h = createHarness()
  h.setCopy(() => { throw crossDevice() })
  let conflict = ""
  h.setLink((temporary, destination) => {
    conflict = destination
    fs.writeFileSync(destination, "intruder", { flag: "wx" })
    fs.linkSync(temporary, destination)
  })
  const started = await h.migration.begin(h.source, h.destination)
  assert.ok(started)
  const copied = await h.migration.confirm(started.id, started.revision, "copy")
  await expectCode(() => h.migration.confirm(copied.id, copied.revision, "switch"), "MIGRATION_TARGET_CONFLICT")
  assert.equal(fs.readFileSync(conflict, "utf8"), "intruder")
  assert.equal(fs.existsSync(`${conflict}.${process.pid}.cmspark-copying`), false)
  assert.equal(fs.readFileSync(path.join(h.source, "note.txt"), "utf8"), "alpha")
  assert.equal(h.config.defaultRoot, null)
})

test("preflight rejects Windows-unrepresentable entry names with an explicit code", {
  skip: process.platform === "win32" ? "POSIX-only invalid-name fixtures" : false,
}, async () => {
  for (const name of ["bad\\name.txt", "NUL.txt", "trailing.", "colon:name"]) {
    const h = createHarness()
    fs.writeFileSync(path.join(h.source, name), "invalid")
    const error = await expectCode(() => h.migration.begin(h.source, h.destination), "MIGRATION_PATH_UNSUPPORTED")
    assert.ok(error instanceof MigrationError)
    assert.ok(error.message.includes(name), `${name}: ${error.message}`)
    assert.equal(fs.existsSync(h.journalPath), false)
  }
})
