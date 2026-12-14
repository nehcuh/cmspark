import test, { after, before } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import os from "node:os"
import type { Services } from "../src/message-router"

const owned = fs.mkdtempSync(path.join(os.tmpdir(), "cmspark-save-receipt-"))
process.env.CMSPARK_DATA_DIR = owned
process.env.CMSPARK_SKIP_LOGIN_ENV = "1"
let services: Services
let handleMessage: typeof import("../src/message-router").handleMessage
before(async () => {
  await (await import("../src/config")).initDataDir()
  const { ThreadManager } = await import("../src/threads/thread-manager")
  const { SkillEngine } = await import("../src/skills/skill-engine")
  services = { threadManager: new ThreadManager(), skillEngine: new SkillEngine() } as Services
  handleMessage = (await import("../src/message-router")).handleMessage
})
after(() => fs.rmSync(owned, { recursive: true, force: true }))

const save = (fields: Record<string, unknown>) => handleMessage({
  type: "pack.save_user", name: "文稿校对", system_prompt_append: "校对文字。", user_gesture: true, ...fields,
}, services)

test("#1092 generated template id survives transport id projection on save, apply and refused apply", async () => {
  const created = await save({ request_id: "panel:A_1-2" })
  assert.equal(created.type, "pack.saved_user")
  assert.ok(created.id && created.packs.some((pack: { id: string }) => pack.id === created.id))
  // The lifecycle envelope echoes msg.id. A create has no incoming template id.
  const wire = JSON.parse(JSON.stringify({ ...created, id: undefined }))
  assert.equal(wire.pack_id, created.id)
  assert.equal(wire.request_id, "panel:A_1-2")

  const thread = services.threadManager.create("校对预览")
  const applied = await save({ id: created.id, request_id: "b", apply_thread_id: thread.id })
  assert.equal(applied.type, "pack.saved_user")
  assert.equal(applied.applied, true)
  assert.equal(applied.thread.mission_pack_id, created.id)
  assert.equal(applied.pack_id, created.id)
  assert.equal(applied.request_id, "b")

  const refused = await save({ id: created.id, request_id: "C".repeat(100), disabled: true, apply_thread_id: thread.id })
  assert.equal(refused.type, "pack.saved_user")
  assert.equal(refused.apply_code, "pack_disabled")
  assert.equal(refused.applied, undefined)
  assert.equal(refused.id, created.id)
  assert.equal(refused.pack_id, created.id)
  assert.equal(refused.request_id, "C".repeat(100))
})

test("#1092 correlate router errors without reflecting malformed or missing request ids", async () => {
  for (const fields of [{ name: "" }, { user_gesture: false }]) {
    const denied = await save({ request_id: "panel:bad", ...fields })
    assert.equal(denied.type, "error")
    assert.equal(denied.request_id, "panel:bad")
    assert.ok(!("pack_id" in denied))
  }
  const legacy = await save({})
  assert.equal(legacy.type, "pack.saved_user")
  assert.ok(legacy.id)
  assert.ok(!("request_id" in legacy))
  for (const request_id of ["", "a".repeat(101), "x y", "a\n", "a.b", "中文", 7, ["a"], null]) {
    const result = await save({ id: legacy.id, request_id })
    assert.equal(result.type, "pack.saved_user")
    assert.equal(result.id, legacy.id)
    assert.ok(!("request_id" in result))
  }
})
