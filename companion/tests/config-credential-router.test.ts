import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

test("config.set preserves inherited credentials without persisting them on unrelated vision edits", async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "cmspark-credential-router-")))
  const identity = fs.lstatSync(root)
  process.env.CMSPARK_DATA_DIR = root
  process.env.DEEPSEEK_API_KEY = "owned-router-env"
  delete process.env.CMSPARK_API_KEY
  try {
    const config = await import("../src/config")
    const { handleConfigFamily } = await import("../src/message-router/handlers/config")
    config.clearConfigCache()
    const existing = config.getConfig().llm.base_url
    const seed = await handleConfigFamily("config.set", { config: {
      llm: { base_url: existing, model_name: "owned", protocol: "openai" },
      vision: { enabled: true, base_url: existing, model_name: "owned", api_key: "ollama" },
    } })
    assert.equal(seed.type, "config.updated")
    assert.equal(config.getConfig().vision?.api_key, "owned-router-env")
    const edited = await handleConfigFamily("config.set", { config: { vision_enabled: false } })
    assert.equal(edited.type, "config.updated")
    const disk = JSON.parse(fs.readFileSync(path.join(root, "config.json"), "utf8"))
    assert.equal(disk.llm.api_key, "")
    assert.equal(disk.vision.api_key, "")
    assert.equal(config.getConfig().vision?.api_key, "owned-router-env")
    const explicit = await handleConfigFamily("config.set", { config: { api_key: "owned-router-env" } })
    assert.equal(explicit.type, "config.updated")
    assert.equal(JSON.parse(fs.readFileSync(path.join(root, "config.json"), "utf8")).llm.api_key, "owned-router-env")
    const visionExplicit = await handleConfigFamily("config.set", { config: { vision_api_key: "owned-router-env" } })
    assert.equal(visionExplicit.type, "config.updated")
    assert.equal(JSON.parse(fs.readFileSync(path.join(root, "config.json"), "utf8")).vision.api_key, "owned-router-env")
  } finally {
    delete process.env.DEEPSEEK_API_KEY
    const current = fs.lstatSync(root)
    assert.equal(current.isSymbolicLink(), false)
    assert.equal(current.dev, identity.dev)
    assert.equal(current.ino, identity.ino)
    fs.rmSync(root, { recursive: true })
  }
})

test("both unversioned WS editors refuse to redirect environment and saved keys", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cmspark-key-move-"))
  process.env.CMSPARK_DATA_DIR = root
  process.env.CMSPARK_SKIP_LOGIN_ENV = "1"
  process.env.DEEPSEEK_API_KEY = "owned-unrelated-environment"
  const config = await import("../src/config")
  const { handleConfigFamily } = await import("../src/message-router/handlers/config")
  t.after(() => {
    config.clearConfigCache()
    delete process.env.DEEPSEEK_API_KEY
    delete process.env.CMSPARK_DATA_DIR
    fs.rmSync(root, { recursive: true, force: true })
  })
  config.clearConfigCache()
  const base_url = "https://moved.invalid/other"
  const original = config.getConfig().llm.base_url
  const submit = async (llm: object) => {
    const result = await handleConfigFamily("config.set", { config: { llm }, config_revision: config.getConfigSnapshot().revision })
    config.clearConfigCache()
    return result.type
  }
  for (const protocol of ["gemini", "openai-responses"]) {
    assert.equal(await submit({ protocol, base_url }), "error")
    assert.equal(await submit({ protocol }), "config.updated")
    assert.equal(await submit({ base_url }), "error")
    assert.equal(await submit({ protocol: "openai" }), "config.updated")
    assert.equal(config.getConfig().llm.base_url, original)
    assert.equal(config.getConfig().llm.api_key, "owned-unrelated-environment")
  }
  for (const stored of [false, true]) {
    if (stored) config.saveConfig({ llm: { ...config.getConfig().llm, api_key: "owned-stored" } }, { llmKey: true })
    const { config: before, revision } = config.getConfigSnapshot()
    for (const patch of [{ base_url }, { base_url, api_key: "" }, { base_url, api_key: "***" }]) {
      for (const route of ["config.set", "settings.set"] as const) {
        const reply = await handleConfigFamily(route, route === "settings.set" ? { settings: patch } : { config: { llm: patch } })
        assert.equal(reply.type, "error", route)
        assert.match(reply.error, /服务地址/)
        assert.equal(config.getConfigSnapshot().revision, revision)
        assert.equal(config.getConfig().llm.base_url, before.llm.base_url)
        assert.doesNotMatch(JSON.stringify(reply), /owned-unrelated-environment|owned-stored/)
      }
    }
  }
  const saved = await handleConfigFamily("config.set", { config: { llm: { base_url, api_key: "owned-new" } } })
  assert.equal(saved.type, "config.updated")
  config.clearConfigCache()
  assert.equal(config.getConfig().llm.api_key, "owned-new")
})

test("vision inheritance distinguishes tenant path case immediately and on reload", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cmspark-path-case-"))
  process.env.CMSPARK_DATA_DIR = root
  const config = await import("../src/config")
  const { handleConfigFamily } = await import("../src/message-router/handlers/config")
  t.after(() => {
    config.clearConfigCache()
    delete process.env.CMSPARK_DATA_DIR
    fs.rmSync(root, { recursive: true, force: true })
  })
  config.clearConfigCache()
  const shared = { model_name: "gemini-model", base_url: "https://EXAMPLE.invalid/Tenant-A", protocol: "gemini" }
  const saved = await handleConfigFamily("config.set", { config: {
    llm: { ...shared, api_key: "owned-tenant" },
    vision: { ...shared, base_url: "https://example.invalid/Tenant-A/", api_key: "", enabled: true },
  } })
  assert.equal(saved.type, "config.updated")
  assert.equal(config.getConfig().vision?.api_key, "owned-tenant")
  const changed = await handleConfigFamily("config.set", { config: {
    vision_base_url: "https://example.invalid/tenant-a", vision_use_main_auth: false,
  } })
  assert.equal(changed.type, "config.updated")
  assert.equal(config.getConfig().vision?.api_key, "")
  config.clearConfigCache()
  assert.equal(config.getConfig().vision?.api_key, "")
})
