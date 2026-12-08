/**
 * #798 representative isolated acceptance:
 * - Authorized isolated shell capability (normal + save failure/unknown + recovery)
 * - Translation model settings #1038 (normal + revision conflict / fail-closed text-only rejection + recovery)
 * - NetSec capability (community deny + enterprise enable + allowlist/gesture validation + recovery)
 *
 * Strictly isolated to a fresh os.tmpdir() CMSPARK_DATA_DIR; never touches live ~/.cmspark-agent.
 */
import { after, describe, test } from "node:test"
import assert from "node:assert/strict"
import { once } from "node:events"
import fs from "node:fs"
import http from "node:http"
import type { AddressInfo } from "node:net"
import os from "node:os"
import path from "node:path"

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "cmspark-798-accept-")))
process.env.CMSPARK_DATA_DIR = root

type Loaded = {
  config: typeof import("../src/config")
  checkShellScope: typeof import("../src/capability/shell").checkShellScope
  handleConfigFamily: typeof import("../src/message-router/handlers/config").handleConfigFamily
  handleMessage: typeof import("../src/message-router").handleMessage
}

let loaded: Loaded | undefined
async function mods(): Promise<Loaded> {
  if (!loaded) {
    const [config, shell, configHandler, router] = await Promise.all([
      import("../src/config"),
      import("../src/capability/shell"),
      import("../src/message-router/handlers/config"),
      import("../src/message-router"),
    ])
    loaded = {
      config,
      checkShellScope: shell.checkShellScope,
      handleConfigFamily: configHandler.handleConfigFamily,
      handleMessage: router.handleMessage,
    }
  }
  return loaded
}

function makeThreadManager(initialId = "thread-798") {
  const store = new Map<string, any>([[initialId, { id: initialId, title: "798 acceptance thread" }]])
  return {
    get: (id: string) => store.get(id),
    update: (id: string, patch: Record<string, unknown>) => {
      const current = store.get(id)
      if (!current) return null
      const updated = { ...current, ...patch }
      store.set(id, updated)
      return updated
    },
  }
}

function routerContext(threadManager = makeThreadManager()) {
  return {
    threadManager: threadManager as never,
    skillEngine: {} as never,
    historyStore: { record: () => 0 } as never,
  }
}

function writeDiskConfig(payload: Record<string, unknown>) {
  fs.mkdirSync(root, { recursive: true })
  if (process.platform !== "win32") fs.chmodSync(root, 0o700)
  fs.writeFileSync(path.join(root, "config.json"), JSON.stringify(payload, null, 2))
}

function readDiskConfig(): any {
  return JSON.parse(fs.readFileSync(path.join(root, "config.json"), "utf8"))
}

after(() => {
  try {
    if (process.platform !== "win32") fs.chmodSync(root, 0o700)
  } catch { /* best-effort cleanup */ }
  fs.rmSync(root, { recursive: true, force: true })
})

describe("#798 representative isolated acceptance", { concurrency: 1 }, () => {
  test("isolated shell path: community deny, shell_switch_removed, authorized enterprise upgrade, save-failure unknown, and recovery", async () => {
    const { config, checkShellScope, handleConfigFamily, handleMessage } = await mods()
    writeDiskConfig({
      capability_profile: "community",
      trusted_domains: ["keep-798.example"],
      modules: {
        shell: { available: true, enabled: false, enabled_at: null, enabled_by: null, policy: "confirm_per_command", allowlist_commands: ["echo"] },
        netsec: { available: true, enabled: false, enabled_at: null, enabled_by: null, target_allowlist: [], require_task_auth: true },
      },
    })
    config.clearConfigCache()
    const ctx = routerContext()

    // 1. Community baseline: shell blocked without teaching legacy modules.set_enabled; legacy power switch rejected.
    const communityScope = checkShellScope("echo hi")
    assert.equal(communityScope.ok, false)
    assert.match(String(communityScope.error), /enterprise_profile_required/)
    assert.doesNotMatch(String(communityScope.error), /modules\.set_enabled/)

    const legacyEnable = await handleMessage({ type: "modules.set_enabled", module: "shell", enabled: true }, ctx)
    assert.equal(legacyEnable.type, "error")
    assert.match(String(legacyEnable.error), /shell_switch_removed/)

    const legacyConfigSet = await handleConfigFamily("config.set", {
      config: { modules: { shell: { enabled: true } } },
    })
    assert.equal(legacyConfigSet.type, "error")
    assert.match(String(legacyConfigSet.error), /shell_switch_removed/)

    // 2. Authorized upgrade to enterprise: shell becomes provided while netsec stays off.
    const upgraded = await handleMessage({ type: "modules.set_profile", id: "prof-up-1", profile: "enterprise" }, ctx)
    assert.equal(upgraded.type, "modules.updated")
    assert.equal(upgraded.capability_profile, "enterprise")
    assert.equal(upgraded.shell_provision, "provided")
    assert.equal(upgraded.modules?.shell?.enabled, true)
    assert.equal(upgraded.modules?.netsec?.enabled, false)
    assert.equal(readDiskConfig().modules?.shell?.enabled, true)
    assert.equal(readDiskConfig().modules?.netsec?.enabled, false)

    // Scope precheck now passes (command execution still gated by policy + L2 token).
    const enterpriseScope = checkShellScope("echo hi")
    assert.equal(enterpriseScope.ok, true)

    // 3. Failure & recovery: stale legacy disk state + unwritable dir (POSIX) -> SHELL_PROVISION_RESULT_UNKNOWN -> restore -> modules.list recovers.
    if (process.platform !== "win32" && typeof process.getuid === "function" && process.getuid() !== 0) {
      writeDiskConfig({
        capability_profile: "enterprise",
        trusted_domains: ["keep-798.example"],
        modules: {
          shell: { available: true, enabled: false, enabled_at: null, enabled_by: null, policy: "confirm_per_command", allowlist_commands: ["echo"] },
          netsec: { available: true, enabled: false, enabled_at: null, enabled_by: null, target_allowlist: [], require_task_auth: true },
        },
      })
      config.clearConfigCache()
      fs.chmodSync(root, 0o500)
      try {
        const failedScope = checkShellScope("echo hi")
        assert.equal(failedScope.ok, false)
        assert.equal(failedScope.error, "SHELL_PROVISION_RESULT_UNKNOWN")

        const unknownList = await handleMessage({ type: "modules.list", id: "modules-list-fail" }, ctx)
        assert.equal(unknownList.type, "error")
        assert.equal(unknownList.error, "SHELL_PROVISION_RESULT_UNKNOWN")
      } finally {
        fs.chmodSync(root, 0o700)
      }

      // Recovery via explicit modules.list once storage is writable again.
      const recovered = await handleMessage({ type: "modules.list", id: "modules-list-recover" }, ctx)
      assert.equal(recovered.type, "modules.list")
      assert.equal(recovered.shell_provision, "provided")
      assert.equal(recovered.modules?.shell?.enabled, true)
      const afterRecover = readDiskConfig()
      assert.equal(afterRecover.modules?.shell?.enabled, true)
      assert.deepEqual(afterRecover.modules?.shell?.allowlist_commands, ["echo"])
      assert.deepEqual(afterRecover.trusted_domains, ["keep-798.example"])
      assert.equal(checkShellScope("echo hi").ok, true)
    }

    // 4. Downgrade back to community removes shell provision cleanly.
    const downgraded = await handleMessage({ type: "modules.set_profile", id: "prof-down-1", profile: "community" }, ctx)
    assert.equal(downgraded.type, "modules.updated")
    assert.equal(downgraded.capability_profile, "community")
    assert.equal(downgraded.shell_provision, "community")
    assert.equal(downgraded.modules?.shell?.enabled, false)
  })

  test("isolated translation model (#1038) path: normal save, revision conflict & fail-closed text-only local rejection, and recovery", async t => {
    const { config, handleConfigFamily } = await mods()
    writeDiskConfig({
      capability_profile: "community",
      llm: {
        protocol: "openai",
        base_url: "https://chat.example.test/v1",
        model_name: "main-chat-model",
        api_key: "fixture-main-chat-key",
      },
    })
    config.clearConfigCache()

    // Loopback Ollama-style fixture advertising a misleadingly named text-only model (no vision capability).
    const localServer = http.createServer(async (req, res) => {
      res.setHeader("Content-Type", "application/json")
      if (req.url === "/api/tags") {
        res.end(JSON.stringify({ models: [{ name: "llava-text-only:7b" }] }))
        return
      }
      if (req.url === "/api/show") {
        res.end(JSON.stringify({ capabilities: ["completion"] }))
        return
      }
      res.statusCode = 404
      res.end(JSON.stringify({ error: "not_found" }))
    })
    localServer.listen(0, "127.0.0.1")
    await once(localServer, "listening")
    const port = (localServer.address() as AddressInfo).port
    const localBaseUrl = `http://127.0.0.1:${port}/v1`
    t.after(() => new Promise<void>(resolve => {
      localServer.closeAllConnections()
      localServer.close(() => resolve())
    }))

    // 1. Read baseline model center revision.
    const initial = await handleConfigFamily("model.center.get", { id: "tr-read-1" })
    assert.equal(initial.type, "model.center.state")
    const rev1 = initial.config_revision
    assert.ok(typeof rev1 === "string" && rev1.length > 0)

    // 2. Normal save: dedicated remote translation model with explicit temperature 0 and 90s screenshot timeout.
    const saved = await handleConfigFamily("model.center.save", {
      id: "tr-save-1",
      config_revision: rev1,
      action: {
        kind: "set_translation",
        mode: "custom",
        provider: {
          protocol: "openai",
          base_url: "https://translate.example.test/v1",
          model_name: "deepseek-chat",
          api_key: "fixture-translate-key",
          temperature: 0,
        },
        layout_receiver: "vision",
        layout_timeout_ms: 90_000,
      },
    })
    assert.equal(saved.type, "model.center.state")
    assert.notEqual(saved.config_revision, rev1)
    assert.equal(saved.model_center.translation.mode, "custom")
    assert.equal(saved.model_center.translation.custom.model_name, "deepseek-chat")
    assert.equal(saved.model_center.translation.custom.temperature, 0)
    assert.equal(saved.model_center.translation.layout_timeout_ms, 90_000)

    // Verify disk persistence and zero pollution of main chat config.llm.
    const afterSave = readDiskConfig()
    assert.equal(afterSave.llm.model_name, "main-chat-model")
    assert.equal(afterSave.llm.base_url, "https://chat.example.test/v1")
    assert.equal(afterSave.model_center.translation.layout_timeout_ms, 90_000)

    // 3. Failure #1: stale revision conflict must reject and keep saved config intact.
    const conflict = await handleConfigFamily("model.center.save", {
      id: "tr-save-stale",
      config_revision: rev1,
      action: {
        kind: "set_translation",
        mode: "inherit",
        inherit_target: "chat",
        layout_receiver: "vision",
        layout_timeout_ms: 45_000,
      },
    })
    assert.equal(conflict.type, "error")
    assert.equal(readDiskConfig().model_center.translation.mode, "custom")
    assert.equal(readDiskConfig().model_center.translation.layout_timeout_ms, 90_000)

    // 4. Failure #2: local text-only model selected as layout_receiver="local" must fail-closed.
    const rev2 = saved.config_revision
    const rejectedLocal = await handleConfigFamily("model.center.save", {
      id: "tr-save-local-bad",
      config_revision: rev2,
      action: {
        kind: "set_translation",
        mode: "local",
        base_url: localBaseUrl,
        model_name: "llava-text-only:7b",
        layout_receiver: "local",
        layout_timeout_ms: 120_000,
      },
    })
    assert.equal(rejectedLocal.type, "error")
    assert.equal(readDiskConfig().model_center.translation.mode, "custom")
    assert.equal(readDiskConfig().model_center.translation.layout_timeout_ms, 90_000)

    // 5. Recovery: re-read latest revision and save valid local text translation with layout_receiver="vision".
    const refreshed = await handleConfigFamily("model.center.get", { id: "tr-read-2" })
    assert.equal(refreshed.type, "model.center.state")
    const recovered = await handleConfigFamily("model.center.save", {
      id: "tr-save-recover",
      config_revision: refreshed.config_revision,
      action: {
        kind: "set_translation",
        mode: "local",
        base_url: localBaseUrl,
        model_name: "llava-text-only:7b",
        layout_receiver: "vision",
        layout_timeout_ms: 120_000,
      },
    })
    assert.equal(recovered.type, "model.center.state")
    assert.equal(recovered.model_center.translation.mode, "local")
    assert.equal(recovered.model_center.translation.layout_receiver, "vision")
    assert.equal(recovered.model_center.translation.layout_timeout_ms, 120_000)
    assert.equal(readDiskConfig().llm.model_name, "main-chat-model")
  })

  test("isolated NetSec path: community deny, enterprise enable, invalid target/gesture reject, and allowlist + task auth recovery", async () => {
    const { config, handleMessage } = await mods()
    writeDiskConfig({
      capability_profile: "community",
      modules: {
        shell: { available: true, enabled: false, enabled_at: null, enabled_by: null, policy: "confirm_per_command", allowlist_commands: [] },
        netsec: { available: true, enabled: false, enabled_at: null, enabled_by: null, target_allowlist: [], require_task_auth: true },
      },
    })
    config.clearConfigCache()
    const tm = makeThreadManager("thread-netsec-798")
    const ctx = routerContext(tm)

    // 1. Failure in community: netsec enable rejected.
    const deniedInCommunity = await handleMessage({ type: "modules.set_enabled", module: "netsec", enabled: true }, ctx)
    assert.equal(deniedInCommunity.type, "error")
    assert.match(String(deniedInCommunity.error), /enterprise_profile_required/)
    assert.equal(readDiskConfig().modules?.netsec?.enabled, false)

    // 2. Upgrade to enterprise: netsec stays off until explicitly enabled.
    const up = await handleMessage({ type: "modules.set_profile", id: "netsec-prof-1", profile: "enterprise" }, ctx)
    assert.equal(up.type, "modules.updated")
    assert.equal(up.modules?.netsec?.enabled, false)

    const enabled = await handleMessage({ type: "modules.set_enabled", module: "netsec", enabled: true }, ctx)
    assert.equal(enabled.type, "modules.updated")
    assert.equal(enabled.modules?.netsec?.enabled, true)

    // 3. Failure paths: wildcard allowlist rejected; auth without user_gesture rejected; unallowlisted target rejected.
    const badAllowlist = await handleMessage({
      type: "modules.update",
      module: "netsec",
      patch: { target_allowlist: ["*"] },
    }, ctx)
    assert.equal(badAllowlist.type, "error")

    const noGesture = await handleMessage({
      type: "netsec.authorize_task",
      thread_id: "thread-netsec-798",
      authorized: true,
      targets: ["10.10.0.5"],
    }, ctx)
    assert.equal(noGesture.type, "error")
    assert.match(String(noGesture.error), /user_gesture required/)

    const outOfScope = await handleMessage({
      type: "netsec.authorize_task",
      thread_id: "thread-netsec-798",
      authorized: true,
      user_gesture: true,
      targets: ["10.10.0.5"],
    }, ctx)
    assert.equal(outOfScope.type, "error")

    // 4. Recovery: add valid allowlist target, then authorize with explicit user_gesture.
    const updated = await handleMessage({
      type: "modules.update",
      module: "netsec",
      patch: { target_allowlist: ["10.10.0.5"] },
    }, ctx)
    assert.equal(updated.type, "modules.updated")
    assert.deepEqual(updated.module?.target_allowlist, ["10.10.0.5"])

    const authed = await handleMessage({
      type: "netsec.authorize_task",
      thread_id: "thread-netsec-798",
      authorized: true,
      user_gesture: true,
      targets: ["10.10.0.5"],
    }, ctx)
    assert.equal(authed.type, "netsec.authorized")
    assert.deepEqual(authed.thread?.netsec_task_auth?.targets, ["10.10.0.5"])
    assert.equal(tm.get("thread-netsec-798")?.netsec_task_auth?.authorized, true)
  })
})
