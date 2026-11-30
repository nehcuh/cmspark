import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { SETTINGS_DESTINATIONS } from "../src/sidepanel/utils/settings-navigation"
import {
  projectDirectoryConfirmAction,
  projectDirectoryPhaseCopy,
  projectDirectorySourceLabel,
} from "../src/sidepanel/utils/project-directory-settings"

test("settings exposes the default project directory and migration actions", () => {
  assert.equal(SETTINGS_DESTINATIONS["data-project-directory"].title, "默认工作目录")
  assert.equal(projectDirectorySourceLabel("builtin"), "内置 ~/CMspark-project")
  assert.equal(projectDirectorySourceLabel("default"), "用户选择的目录")
  assert.match(projectDirectoryPhaseCopy("awaiting_copy_confirmation"), /预检/)
  assert.match(projectDirectoryPhaseCopy("copying"), /复制/)
  assert.match(projectDirectoryPhaseCopy("recovery_required"), /停止删除/)
  assert.equal(projectDirectoryConfirmAction("awaiting_copy_confirmation")?.retryLabel, "重试复制")
  assert.equal(projectDirectoryConfirmAction("awaiting_switch_confirmation")?.stage, "switch")
  assert.equal(projectDirectoryConfirmAction("awaiting_trash_confirmation")?.label, "确认移到回收站")
  assert.equal(projectDirectoryConfirmAction("trashing"), null)
  assert.match(projectDirectoryPhaseCopy("awaiting_trash_confirmation"), /不会永久删除/)
})

test("every project_directory frame the settings page sends is forwarded by the background allowlist", () => {
  const read = (relative: string) => readFileSync(join(process.cwd(), relative), "utf8")
  const section = read("src/sidepanel/components/ProjectDirectorySettingsSection.tsx")
  const background = read("src/background/index.ts")
  const sent = new Set([...section.matchAll(/type:\s*"(project_directory\.[a-z_.]+)"/g)].map(match => match[1]))
  assert.deepEqual([...sent].sort(), [
    "project_directory.get",
    "project_directory.migration.confirm",
    "project_directory.pick",
    "project_directory.use_builtin",
  ])
  // The service worker forwards an explicit case list; a missing case is reported
  // to the page as「扩展版本过旧」instead of reaching the companion.
  for (const type of sent) assert.ok(background.includes(`case "${type}":`), `${type} is not forwarded by the background`)
  assert.match(section, /project_directory\.state/)
  assert.match(section, /project_directory\.progress/)
})
