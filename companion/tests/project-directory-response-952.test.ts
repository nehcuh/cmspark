import test from "node:test"
import assert from "node:assert/strict"
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { initDataDir, getConfigSnapshot, saveConfig } from "../src/config"
import { ProjectDirectoryService } from "../src/capability/project-directory-service"
import {
  handleProjectDirectoryMessage,
  __setProjectDirectoryServiceForTests,
} from "../src/message-router/handlers/project-directory"
import { validateWsMessage } from "../src/ws/validate"

// Regression: pick/use_builtin/confirm used to reply {ok, view:{…}} while get replied
// with the flattened view. The settings UI only reads the flattened shape, so after
// picking a folder it stayed on 尚未读取 / 来源：不可用 and never showed migration.
test("pick and use_builtin replies use the same flattened view shape as get", async () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), "cmspark-pd-response-data-"))
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "cmspark-pd-response-home-")))
  const previous = process.env.CMSPARK_DATA_DIR
  process.env.CMSPARK_DATA_DIR = data
  try {
    initDataDir()
    const chosen = path.join(home, "chosen")
    fs.mkdirSync(chosen, { recursive: true })
    const threads = { list: () => [], get: () => undefined, update: () => {} }
    __setProjectDirectoryServiceForTests(new ProjectDirectoryService({
      home,
      pickFolder: async () => ({ path: chosen }),
    }))
    const picked = await handleProjectDirectoryMessage(
      "project_directory.pick",
      { config_revision: getConfigSnapshot().revision, id: "resp-1" },
      { threadManager: threads as never },
    )
    assert.equal(picked.type, "project_directory.state")
    assert.equal(picked.id, "resp-1")
    assert.equal(picked.ok, true)
    assert.equal(picked.view, undefined)
    assert.equal(picked.effective, fs.realpathSync(chosen))
    assert.equal(picked.source, "default")
    assert.equal(picked.available, true)
    assert.equal(typeof picked.builtin, "string")
    assert.ok("migration" in picked)

    const restored = await handleProjectDirectoryMessage(
      "project_directory.use_builtin",
      { config_revision: getConfigSnapshot().revision },
      { threadManager: threads as never },
    )
    assert.equal(restored.ok, true)
    assert.equal(restored.view, undefined)
    assert.equal(restored.source, "builtin")
    assert.equal(restored.effective, restored.builtin)

    const status = await handleProjectDirectoryMessage("project_directory.get", {}, { threadManager: threads as never })
    assert.equal(status.effective, restored.effective)
    assert.equal(status.source, restored.source)
  } finally {
    __setProjectDirectoryServiceForTests()
    if (previous === undefined) delete process.env.CMSPARK_DATA_DIR
    else process.env.CMSPARK_DATA_DIR = previous
    fs.rmSync(data, { recursive: true, force: true })
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test("picking a new directory over a non-empty builtin surfaces migration at top level", async () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), "cmspark-pd-response-data2-"))
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "cmspark-pd-response-home2-")))
  const previous = process.env.CMSPARK_DATA_DIR
  process.env.CMSPARK_DATA_DIR = data
  try {
    initDataDir()
    const builtin = path.join(home, "CMspark-project")
    fs.mkdirSync(builtin, { recursive: true })
    fs.writeFileSync(path.join(builtin, "note.md"), "owned fixture data\n")
    const chosen = path.join(home, "destination")
    fs.mkdirSync(chosen, { recursive: true })
    const threads = { list: () => [], get: () => undefined, update: () => {} }
    __setProjectDirectoryServiceForTests(new ProjectDirectoryService({
      home,
      pickFolder: async () => ({ path: chosen }),
    }))
    const picked = await handleProjectDirectoryMessage(
      "project_directory.pick",
      { config_revision: getConfigSnapshot().revision, id: "resp-2" },
      { threadManager: threads as never },
    )
    assert.equal(picked.ok, true)
    assert.equal(picked.view, undefined)
    assert.equal(picked.effective, builtin)
    assert.equal(picked.source, "builtin")
    assert.ok(picked.migration, "migration must be visible to the settings UI")
    assert.equal(picked.migration.phase, "awaiting_copy_confirmation")
    assert.equal(picked.migration.destination, fs.realpathSync(chosen))
  } finally {
    __setProjectDirectoryServiceForTests()
    if (previous === undefined) delete process.env.CMSPARK_DATA_DIR
    else process.env.CMSPARK_DATA_DIR = previous
    fs.rmSync(data, { recursive: true, force: true })
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test("result-level error wins over view.error (stale revision with unavailable configured root)", async () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), "cmspark-pd-response-data3-"))
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "cmspark-pd-response-home3-")))
  const previous = process.env.CMSPARK_DATA_DIR
  process.env.CMSPARK_DATA_DIR = data
  try {
    initDataDir()
    const { saveConfig } = await import("../src/config")
    saveConfig({ project_directory: { default_root: path.join(home, "definitely-missing") } })
    const threads = { list: () => [], get: () => undefined, update: () => {} }
    __setProjectDirectoryServiceForTests(new ProjectDirectoryService({ home }))
    const rejected = await handleProjectDirectoryMessage(
      "project_directory.pick",
      { config_revision: "stale-revision" },
      { threadManager: threads as never },
    )
    assert.equal(rejected.ok, false)
    assert.equal(rejected.error, "CONFIG_REVISION_CONFLICT")
    assert.equal(rejected.view, undefined)
    assert.equal(rejected.available, false, "the unavailable view is still flattened, just without masking the operation error")
    assert.match(String(rejected.error), /^CONFIG_REVISION_CONFLICT$/)
  } finally {
    __setProjectDirectoryServiceForTests()
    if (previous === undefined) delete process.env.CMSPARK_DATA_DIR
    else process.env.CMSPARK_DATA_DIR = previous
    fs.rmSync(data, { recursive: true, force: true })
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test("active migration re-selection is explained in Chinese and cancel returns the flattened view", async () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), "cmspark-pd-cancel-data-"))
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "cmspark-pd-cancel-home-")))
  const previous = process.env.CMSPARK_DATA_DIR
  process.env.CMSPARK_DATA_DIR = data
  try {
    initDataDir()
    const builtin = path.join(home, "CMspark-project")
    fs.mkdirSync(builtin, { recursive: true })
    fs.writeFileSync(path.join(builtin, "note.md"), "fixture data\n")
    const chosen = path.join(home, "chosen")
    fs.mkdirSync(chosen, { recursive: true })
    let pickCalls = 0
    const threads = { list: () => [], get: () => undefined, update: () => {} }
    const journalPath = path.join(data, "project-directory-migration.json")
    __setProjectDirectoryServiceForTests(new ProjectDirectoryService({
      home,
      journalPath,
      pickFolder: async () => { pickCalls += 1; return { path: chosen } },
    }))

    const picked = await handleProjectDirectoryMessage(
      "project_directory.pick",
      { config_revision: getConfigSnapshot().revision },
      { threadManager: threads as never },
    )
    assert.equal(picked.ok, true)
    assert.ok(picked.migration)
    assert.equal(picked.migration.phase, "awaiting_copy_confirmation")
    assert.equal(pickCalls, 1)
    const migrationId = picked.migration.id
    const migrationRevision = picked.migration.revision
    const staging = path.join(
      path.dirname(chosen),
      `.${path.basename(chosen)}.cmspark-migration-${migrationId}.staging`,
    )
    assert.deepEqual(fs.readdirSync(staging), [])

    const reselect = await handleProjectDirectoryMessage(
      "project_directory.pick",
      { config_revision: getConfigSnapshot().revision },
      { threadManager: threads as never },
    )
    assert.equal(reselect.ok, false)
    assert.equal(reselect.error, "MIGRATION_ALREADY_ACTIVE")
    assert.match(reselect.message, /当前默认目录在确认切换前保持不变/)
    assert.match(reselect.message, /取消尚未复制的预检/)
    assert.equal(reselect.effective, builtin)
    assert.equal(reselect.migration.id, migrationId)
    assert.equal(pickCalls, 1, "an active migration must not open a second picker")

    const cancelled = await handleProjectDirectoryMessage(
      "project_directory.migration.cancel",
      { migration_id: migrationId, revision: migrationRevision, id: "cancel-1" },
      { threadManager: threads as never },
    )
    assert.equal(cancelled.type, "project_directory.state")
    assert.equal(cancelled.id, "cancel-1")
    assert.equal(cancelled.view, undefined)
    assert.equal(cancelled.ok, true)
    assert.equal(cancelled.migration, null)
    assert.equal(cancelled.effective, builtin)
    assert.match(cancelled.message, /已取消本次预检/)
    assert.equal(fs.existsSync(staging), false)
    assert.equal(fs.existsSync(journalPath), false)

    const reselected = await handleProjectDirectoryMessage(
      "project_directory.pick",
      { config_revision: getConfigSnapshot().revision },
      { threadManager: threads as never },
    )
    assert.equal(reselected.ok, true)
    assert.ok(reselected.migration)
    assert.notEqual(reselected.migration.id, migrationId)
    assert.equal(pickCalls, 2)
  } finally {
    __setProjectDirectoryServiceForTests()
    if (previous === undefined) delete process.env.CMSPARK_DATA_DIR
    else process.env.CMSPARK_DATA_DIR = previous
    fs.rmSync(data, { recursive: true, force: true })
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test("cancel refuses non-empty staging without deleting files or the journal", async () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), "cmspark-pd-dirty-data-"))
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "cmspark-pd-dirty-home-")))
  const previous = process.env.CMSPARK_DATA_DIR
  process.env.CMSPARK_DATA_DIR = data
  try {
    initDataDir()
    const builtin = path.join(home, "CMspark-project")
    fs.mkdirSync(builtin, { recursive: true })
    fs.writeFileSync(path.join(builtin, "note.md"), "fixture data\n")
    const chosen = path.join(home, "chosen")
    fs.mkdirSync(chosen, { recursive: true })
    const threads = { list: () => [], get: () => undefined, update: () => {} }
    const journalPath = path.join(data, "project-directory-migration.json")
    __setProjectDirectoryServiceForTests(new ProjectDirectoryService({
      home,
      journalPath,
      pickFolder: async () => ({ path: chosen }),
    }))

    const picked = await handleProjectDirectoryMessage(
      "project_directory.pick",
      { config_revision: getConfigSnapshot().revision },
      { threadManager: threads as never },
    )
    assert.ok(picked.migration)
    const staging = path.join(
      path.dirname(chosen),
      `.${path.basename(chosen)}.cmspark-migration-${picked.migration.id}.staging`,
    )
    const partial = path.join(staging, "partial.txt")
    fs.writeFileSync(partial, "partial copy\n")

    const refused = await handleProjectDirectoryMessage(
      "project_directory.migration.cancel",
      { migration_id: picked.migration.id, revision: picked.migration.revision },
      { threadManager: threads as never },
    )
    assert.equal(refused.ok, false)
    assert.equal(refused.error, "MIGRATION_STAGING_NOT_EMPTY")
    assert.match(refused.message, /未删除任何文件/)
    assert.equal(refused.view, undefined)
    assert.equal(refused.migration.id, picked.migration.id)
    assert.equal(refused.migration.phase, "awaiting_copy_confirmation")
    assert.equal(refused.effective, builtin)
    assert.equal(fs.readFileSync(partial, "utf8"), "partial copy\n")
    assert.equal(fs.existsSync(journalPath), true)
    assert.equal(fs.readFileSync(path.join(builtin, "note.md"), "utf8"), "fixture data\n")
    assert.equal(fs.existsSync(path.join(chosen, "note.md")), false)
  } finally {
    __setProjectDirectoryServiceForTests()
    if (previous === undefined) delete process.env.CMSPARK_DATA_DIR
    else process.env.CMSPARK_DATA_DIR = previous
    fs.rmSync(data, { recursive: true, force: true })
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test("selecting the current default directory returns a Chinese no-op message", async () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), "cmspark-pd-same-data-"))
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "cmspark-pd-same-home-")))
  const previous = process.env.CMSPARK_DATA_DIR
  process.env.CMSPARK_DATA_DIR = data
  try {
    initDataDir()
    const selected = path.join(home, "selected")
    fs.mkdirSync(selected, { recursive: true })
    fs.writeFileSync(path.join(selected, "kept.txt"), "kept\n")
    saveConfig({ project_directory: { default_root: selected } })
    let pickCalls = 0
    __setProjectDirectoryServiceForTests(new ProjectDirectoryService({
      home,
      pickFolder: async () => { pickCalls += 1; return { path: selected } },
    }))
    const result = await handleProjectDirectoryMessage(
      "project_directory.pick",
      { config_revision: getConfigSnapshot().revision },
      { threadManager: { list: () => [], get: () => undefined, update: () => {} } as never },
    )
    assert.equal(result.ok, true)
    assert.equal(result.message, "当前默认目录已是所选目录，无需迁移。")
    assert.equal(result.migration, null)
    assert.equal(result.effective, fs.realpathSync(selected))
    assert.equal(pickCalls, 1)
    assert.equal(fs.readFileSync(path.join(selected, "kept.txt"), "utf8"), "kept\n")
  } finally {
    __setProjectDirectoryServiceForTests()
    if (previous === undefined) delete process.env.CMSPARK_DATA_DIR
    else process.env.CMSPARK_DATA_DIR = previous
    fs.rmSync(data, { recursive: true, force: true })
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test("ws validation requires a well-formed migration cancel identity", () => {
  const migrationId = "11111111-1111-4111-8111-111111111111"
  assert.equal(validateWsMessage({
    type: "project_directory.migration.cancel",
    migration_id: migrationId,
    revision: 3,
  }).valid, true)
  assert.equal(validateWsMessage({
    type: "project_directory.migration.cancel",
    migration_id: "../outside",
    revision: 3,
  }).valid, false)
  assert.equal(validateWsMessage({
    type: "project_directory.migration.cancel",
    migration_id: migrationId,
    revision: "3",
  }).valid, false)
})
