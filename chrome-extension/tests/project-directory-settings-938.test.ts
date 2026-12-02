import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { SETTINGS_DESTINATIONS } from "../src/sidepanel/utils/settings-navigation"
import {
  projectDirectoryCanCancel,
  projectDirectoryConfirmAction,
  projectDirectoryErrorMessage,
  projectDirectoryMigrationActive,
  projectDirectoryPhaseCopy,
  projectDirectorySourceLabel,
} from "../src/sidepanel/utils/project-directory-settings"

test("settings exposes the three-step migration copy and actions", () => {
  assert.equal(SETTINGS_DESTINATIONS["data-project-directory"].title, "默认工作目录")
  assert.equal(projectDirectorySourceLabel("builtin"), "内置 ~/CMspark-project")
  assert.equal(projectDirectorySourceLabel("default"), "用户选择的目录")
  assert.match(projectDirectoryPhaseCopy("awaiting_copy_confirmation"), /第 1\/3 步/)
  assert.match(projectDirectoryPhaseCopy("awaiting_copy_confirmation"), /当前默认目录在确认切换前保持不变/)
  assert.match(projectDirectoryPhaseCopy("copying"), /第 1\/3 步/)
  assert.match(projectDirectoryPhaseCopy("awaiting_switch_confirmation"), /第 2\/3 步/)
  assert.match(projectDirectoryPhaseCopy("recovery_required"), /停止删除/)
  assert.equal(projectDirectoryConfirmAction("awaiting_copy_confirmation")?.label, "1/3 确认复制")
  assert.equal(projectDirectoryConfirmAction("awaiting_copy_confirmation")?.retryLabel, "1/3 重试复制")
  assert.equal(projectDirectoryConfirmAction("awaiting_switch_confirmation")?.stage, "switch")
  assert.equal(projectDirectoryConfirmAction("awaiting_switch_confirmation")?.label, "2/3 确认切换")
  assert.equal(projectDirectoryConfirmAction("awaiting_trash_confirmation")?.label, "3/3 移入回收站")
  assert.equal(projectDirectoryConfirmAction("trashing"), null)
  assert.match(projectDirectoryPhaseCopy("awaiting_trash_confirmation"), /不会永久删除/)
})

test("active migrations disable re-selection and cancellation is limited to a clean preflight", () => {
  assert.equal(projectDirectoryMigrationActive("awaiting_copy_confirmation"), true)
  assert.equal(projectDirectoryMigrationActive("complete"), false)
  assert.equal(projectDirectoryCanCancel("awaiting_copy_confirmation", undefined), true)
  assert.equal(projectDirectoryCanCancel("awaiting_copy_confirmation", "MIGRATION_IO_FAILED: disk full"), false)
  assert.equal(projectDirectoryCanCancel("awaiting_copy_confirmation", ""), false)
  assert.equal(projectDirectoryCanCancel("awaiting_switch_confirmation", undefined), false)
  assert.match(projectDirectoryErrorMessage("MIGRATION_ALREADY_ACTIVE"), /当前默认目录在确认切换前保持不变/)
  assert.match(projectDirectoryErrorMessage("MIGRATION_ALREADY_ACTIVE"), /取消尚未复制的预检/)
  assert.match(projectDirectoryErrorMessage("MIGRATION_STAGING_NOT_EMPTY"), /未删除任何文件/)
  assert.equal(projectDirectoryErrorMessage("MIGRATION_CANCEL_STALE", "服务端中文说明"), "服务端中文说明")
})

test("every project_directory frame the settings page sends is forwarded by the background allowlist", () => {
  const read = (relative: string) => readFileSync(join(process.cwd(), relative), "utf8")
  const section = read("src/sidepanel/components/ProjectDirectorySettingsSection.tsx")
  const background = read("src/background/index.ts")
  const sent = new Set([...section.matchAll(/type:\s*"(project_directory\.[a-z_.]+)"/g)].map(match => match[1]))
  assert.deepEqual([...sent].sort(), [
    "project_directory.get",
    "project_directory.migration.cancel",
    "project_directory.migration.confirm",
    "project_directory.pick",
    "project_directory.use_builtin",
  ])
  // The service worker forwards an explicit case list; a missing case is reported
  // to the page as「扩展版本过旧」instead of reaching the companion.
  for (const type of sent) assert.ok(background.includes(`case "${type}":`), `${type} is not forwarded by the background`)
  assert.match(section, /project_directory\.state/)
  assert.match(section, /project_directory\.progress/)
  assert.match(section, /取消预检/)
  assert.match(section, /当前默认目录在确认切换前保持不变/)
})
