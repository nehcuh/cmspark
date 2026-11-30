import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import {
  CONVERSATION_FONT_METRICS,
  conversationFontSizeFromConfig,
  conversationFontStyle,
  normalizeConversationFontSize,
} from "../src/sidepanel/utils/conversation-font"
import { agentReducer, initialState } from "../src/sidepanel/store/agentStore"

const root = path.resolve(__dirname, "../..")

test("Side Panel uses exact conversation-only CSS metrics and standard fallback", () => {
  assert.deepEqual(CONVERSATION_FONT_METRICS, {
    small: { message: 13, code: 12 },
    standard: { message: 15, code: 13 },
    large: { message: 17, code: 15 },
  })
  assert.deepEqual(conversationFontStyle("small"), {
    "--cm-conversation-font-size": "13px",
    "--cm-conversation-code-font-size": "12px",
  })
  assert.deepEqual(conversationFontStyle("standard"), {
    "--cm-conversation-font-size": "15px",
    "--cm-conversation-code-font-size": "13px",
  })
  assert.deepEqual(conversationFontStyle("large"), {
    "--cm-conversation-font-size": "17px",
    "--cm-conversation-code-font-size": "15px",
  })
  assert.equal(normalizeConversationFontSize("old-value"), "standard")
  assert.equal(conversationFontSizeFromConfig({ summoner: { conversation_font_size: "large" } }), "large")
  assert.equal(conversationFontSizeFromConfig({ summoner: { conversation_font_size: 17 } }), "standard")

  const chat = fs.readFileSync(path.join(root, "src/sidepanel/components/ChatView.tsx"), "utf8")
  const app = fs.readFileSync(path.join(root, "src/sidepanel/App.tsx"), "utf8")
  const settings = fs.readFileSync(path.join(root, "src/sidepanel/components/SettingsSlideout.tsx"), "utf8")
  assert.match(chat, /cm-conversation-surface/)
  assert.match(chat, /\.markdown-body code \{[\s\S]*?font-size: var\(--cm-conversation-code-font-size, 13px\)/)
  assert.match(chat, /userBubble: \{[\s\S]*?fontSize: "var\(--cm-conversation-font-size, 15px\)"/)
  assert.match(chat, /agentBubble: \{[\s\S]*?fontSize: "var\(--cm-conversation-font-size, 15px\)"/)
  assert.match(app, /textarea:[\s\S]*?fontSize: "var\(--cm-conversation-font-size, 15px\)"/)
  assert.match(settings, /id="settings-conversation-font-size"/)
  assert.match(settings, /config: \{ summoner: summonerPatch \}/)
  // The global app container and Settings styles do not opt into conversation scaling.
  const globalContainer = app.slice(app.indexOf("  container: {"), app.indexOf("  composerCapsule: {"))
  assert.match(globalContainer, /fontSize: 13/)
  assert.doesNotMatch(globalContainer, /--cm-conversation-font-size/)
})

test("conversation font follows accepted config revisions and stale snapshots cannot roll it back", () => {
  const large = agentReducer(initialState, {
    type: "SET_CONFIG_SNAPSHOT",
    config: {},
    conversationFontSize: "large",
    revision: "epoch:1",
  })
  assert.equal(large.conversationFontSize, "large")
  assert.equal(large.configRevision, "epoch:1")

  const current = { ...large, configRevision: "epoch:2" }
  const older = agentReducer(current, {
    type: "SET_CONFIG_SNAPSHOT",
    config: {},
    conversationFontSize: "small",
    revision: "epoch:1",
  })
  assert.equal(older.conversationFontSize, "large")
  assert.equal(older.configRevision, "epoch:2")

  const unordered = agentReducer(current, {
    type: "SET_CONFIG_SNAPSHOT",
    config: {},
    conversationFontSize: "small",
    revision: "other:1",
  })
  assert.equal(unordered.conversationFontSize, "large")
  assert.equal(unordered.configEpochInvalid, true)
  assert.equal(unordered.configRevision, null)
})

test("confirmed font updates do not write a second chrome.storage SoT", () => {
  const next = agentReducer(initialState, { type: "SET_CONVERSATION_FONT_SIZE", size: "small" })
  assert.equal(next.conversationFontSize, "small")
  assert.equal(initialState.conversationFontSize, "standard")
})
