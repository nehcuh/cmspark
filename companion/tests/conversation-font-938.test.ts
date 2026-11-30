import "./_config-router-setup"
import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import {
  CONVERSATION_FONT_METRICS,
  conversationFontSizeFromConfig,
  normalizeConversationFontSize,
  projectSummonerConversationSettings,
} from "../src/conversation-font"
import {
  clearConfigCache,
  getConfig,
  getConfigDir,
  getConfigSnapshot,
  initDataDir,
} from "../src/config"
import { handleConfigFamily } from "../src/message-router/handlers/config"
import {
  decodeSummonerOutbound,
  encodeSummonerSettings,
} from "../src/summoner/protocol"

test("conversation font is Companion SoT and saves independently of send_shortcut with revision receipts", async () => {
  await initDataDir()
  assert.equal(getConfig().summoner?.conversation_font_size, "standard")
  const shortcut = await handleConfigFamily("config.set", {
    id: "settings-save:font-shortcut",
    config_revision: getConfigSnapshot().revision,
    config: { summoner: { send_shortcut: "Cmd+Enter" } },
  }) as any
  assert.equal(shortcut.type, "config.updated")
  assert.equal(shortcut.config_applied_revision, shortcut.config_revision)

  // This used to fail INVALID_SEND_SHORTCUT because the handler treated it as required.
  const fontOnly = await handleConfigFamily("config.set", {
    id: "settings-save:font-only",
    config_revision: shortcut.config_revision,
    config: { summoner: { conversation_font_size: "small" } },
  }) as any
  assert.equal(fontOnly.type, "config.updated")
  assert.equal(fontOnly.config_applied_revision, fontOnly.config_revision)
  assert.equal(fontOnly.config.summoner.conversation_font_size, "small")
  assert.equal(fontOnly.config.summoner.send_shortcut, "Cmd+Enter")

  const shortcutOnly = await handleConfigFamily("config.set", {
    id: "settings-save:shortcut-only",
    config_revision: fontOnly.config_revision,
    config: { summoner: { send_shortcut: "Ctrl+Enter" } },
  }) as any
  assert.equal(shortcutOnly.type, "config.updated")
  assert.equal(shortcutOnly.config.summoner.conversation_font_size, "small")
  assert.equal(shortcutOnly.config.summoner.send_shortcut, "Ctrl+Enter")

  const beforeInvalid = getConfigSnapshot().revision
  const invalid = await handleConfigFamily("config.set", {
    id: "settings-save:invalid-font",
    config_revision: beforeInvalid,
    config: { summoner: { conversation_font_size: "huge" } },
  }) as any
  assert.equal(invalid.type, "error")
  assert.equal(invalid.error, "INVALID_CONVERSATION_FONT_SIZE")
  assert.equal(getConfigSnapshot().revision, beforeInvalid)
  assert.equal(getConfig().summoner?.conversation_font_size, "small")

  const stale = await handleConfigFamily("config.set", {
    id: "settings-save:stale-font",
    config_revision: shortcut.config_revision,
    config: { summoner: { conversation_font_size: "large" } },
  }) as any
  assert.equal(stale.type, "config.conflict")
  assert.equal(stale.config_revision, beforeInvalid)
  assert.equal(stale.config_applied_revision, undefined)
  assert.equal(getConfig().summoner?.conversation_font_size, "small")

  const disk = JSON.parse(fs.readFileSync(path.join(getConfigDir(), "config.json"), "utf8"))
  assert.equal(disk.summoner.conversation_font_size, "small")
  assert.equal(disk.summoner.send_shortcut, "Ctrl+Enter")
})

test("invalid and missing legacy values fall back to standard without a load-time migration", async () => {
  await initDataDir()
  const file = path.join(getConfigDir(), "config.json")
  const disk = JSON.parse(fs.readFileSync(file, "utf8"))
  disk.summoner = { send_shortcut: "Enter", conversation_font_size: "gigantic", resume_idle_minutes: 10 }
  fs.writeFileSync(file, JSON.stringify(disk, null, 2))
  clearConfigCache()
  assert.equal(getConfig().summoner?.conversation_font_size, "standard")
  assert.equal(getConfig().summoner?.send_shortcut, "Enter")
  assert.equal(getConfig().summoner?.resume_idle_minutes, 10)
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).summoner.conversation_font_size, "gigantic")

  assert.equal(normalizeConversationFontSize(undefined), "standard")
  assert.equal(normalizeConversationFontSize(15), "standard")
  assert.equal(conversationFontSizeFromConfig({ summoner: { conversation_font_size: "large" } }), "large")
  assert.deepEqual(CONVERSATION_FONT_METRICS, {
    small: { message: 13, code: 12 },
    standard: { message: 15, code: 13 },
    large: { message: 17, code: 15 },
  })
})

test("narrow Quick Chat payload and native Summoner settings remain backward compatible", () => {
  assert.deepEqual(projectSummonerConversationSettings({ summoner: { send_shortcut: "bad", conversation_font_size: "bad", api_key: "never" } }), {
    send_shortcut: "Enter",
    conversation_font_size: "standard",
  })
  const settings = encodeSummonerSettings({
    resume_idle_minutes: 10,
    chrome_foreground: false,
    conversation_font_size: "large",
  })
  assert.deepEqual(decodeSummonerOutbound(settings), settings)
  for (const legacy of [undefined, "old-invalid-value"]) {
    const decoded = decodeSummonerOutbound({
      cmd: "summoner.settings",
      resume_idle_minutes: 10,
      chrome_foreground: false,
      ...(legacy === undefined ? {} : { conversation_font_size: legacy }),
    })
    assert.equal(decoded?.cmd, "summoner.settings")
    assert.equal(decoded && "conversation_font_size" in decoded ? decoded.conversation_font_size : undefined, "standard")
  }
})
