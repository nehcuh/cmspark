import test from "node:test"
import assert from "node:assert/strict"
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { initDataDir, getConfigSnapshot } from "../src/config"
import { ProjectDirectoryService } from "../src/capability/project-directory-service"
import {
  handleProjectDirectoryMessage,
  __setProjectDirectoryServiceForTests,
} from "../src/message-router/handlers/project-directory"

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
