import "./_config-router-setup"
import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import vm from "node:vm"
import { EventEmitter } from "node:events"
import { createHmac } from "node:crypto"
import { createDesktopChannel } from "../src/desktop/channel"
import { DesktopIdentityRegistry } from "../src/desktop/identity"
import { ThreadManager } from "../src/threads/thread-manager"
import { getConfig, initDataDir, saveConfig } from "../src/config"
import { DESKTOP_RENDERER_METHODS } from "../src/desktop/capabilities"

const root = path.resolve(__dirname, "../..")
const tick = () => new Promise<void>(resolve => setImmediate(resolve))

test("authenticated desktop channel projects exact ready/settings frames and never grants config.set", async t => {
  await initDataDir()
  const manager = new ThreadManager()
  const registry = new DesktopIdentityRegistry()
  const channel = createDesktopChannel({
    registry,
    services: { threads: manager, skills: { list: () => [], listKnowledge: () => [] }, mcp: { listServers: () => [] } },
    maxPayload: 10 * 1024 * 1024,
  })
  const sent: any[] = []
  const socket: any = new EventEmitter()
  socket.readyState = 1
  socket.send = (body: string) => sent.push(JSON.parse(body))
  socket.terminate = socket.close = () => { if (socket.readyState === 3) return; socket.readyState = 3; socket.emit("close") }
  t.after(() => { socket.close(); channel.wss.emit("close") })
  channel.wss.emit("connection", socket)
  assert.equal(sent.shift().type, "desktop.challenge.request")
  const boot = registry.issue("conversation-font-938")
  socket.emit("message", Buffer.from(JSON.stringify({ type: "desktop.hello", capability_id: boot.capabilityId, protocol_version: 1 })))
  const challenge = sent.shift()
  socket.emit("message", Buffer.from(JSON.stringify({
    type: "desktop.authenticate", capability_id: boot.capabilityId, protocol_version: 1,
    proof: createHmac("sha256", Buffer.from(boot.secret, "hex")).update(JSON.stringify(["cmspark.desktop.auth.v1", boot.capabilityId, challenge.connection_id, 1, challenge.nonce])).digest("hex"),
  })))
  assert.deepEqual(sent.shift(), { type: "desktop.ready", protocol_version: 1, conversation_font_size: "standard" })
  saveConfig({ summoner: { ...getConfig().summoner, conversation_font_size: "large" } })
  assert.deepEqual(sent.shift(), { type: "desktop.settings", conversation_font_size: "large" })
  saveConfig({ summoner: { ...getConfig().summoner, conversation_font_size: "small" } })
  assert.deepEqual(sent.shift(), { type: "desktop.settings", conversation_font_size: "small" })
  assert.equal((DESKTOP_RENDERER_METHODS as readonly string[]).includes("config.set"), false)
  await tick()
})

test("Swift/C++ strict frame shapes, document rehydrate and macOS attributed refresh stay in lockstep", () => {
  const swift = fs.readFileSync(path.join(root, "src/desktop/native/DesktopHost.swift"), "utf8")
  const cpp = fs.readFileSync(path.join(root, "src/desktop/native/DesktopHost.cpp"), "utf8")
  for (const source of [swift, cpp]) {
    assert.match(source, /desktop\.ready/)
    assert.match(source, /conversation_font_size/)
    assert.match(source, /desktop\.settings/)
    assert.match(source, /standard/)
  }
  assert.match(swift, /Set\(f\.keys\)==\["type","protocol_version","conversation_font_size"\]/)
  assert.match(swift, /if type=="desktop\.settings",Set\(f\.keys\)==\["type","conversation_font_size"\]/)
  assert.match(swift, /deliver\(\["type":"desktop\.document","generation":generation!,"conversation_font_size":conversationFontSize\]\)/)
  assert.match(cpp, /keys\(frame,\{L"type",L"protocol_version",L"conversation_font_size"\}\)/)
  assert.match(cpp, /if\(type==L"desktop\.settings"\)\{frame=flat\(body\);if\(!keys\(frame,\{L"type",L"conversation_font_size"\}\)\)/)
  assert.match(cpp, /put\(frame,L"conversation_font_size",conversation_font_size\);deliver\(frame\);return;/)

  const overlay = fs.readFileSync(path.join(root, "src/tray/SummonerOverlay.swift"), "utf8")
  const apply = overlay.slice(overlay.indexOf("func applySettings"), overlay.indexOf("private func emitSettings"))
  assert.match(apply, /conversation_font_size/)
  assert.match(apply, /applyConversationFont\(\)/)
  assert.match(apply, /refreshLog\(\)/)
  assert.match(overlay, /textStorage\?\.setAttributedString\(out\)/)
  assert.match(overlay, /monospacedSystemFont\(ofSize: conversationCodeFontSize/)
  assert.match(overlay, /case "small": return 13[\s\S]*case "large": return 17[\s\S]*default: return 15/)
  assert.match(overlay, /case "small": return 12[\s\S]*case "large": return 15[\s\S]*default: return 13/)
})

function element(id: string): any {
  return {
    id, textContent: "", value: "", hidden: false, disabled: false, children: [], events: {}, dataset: {}, attributes: {},
    style: { values: {} as Record<string, string>, setProperty(key: string, value: string) { this.values[key] = value } },
    setAttribute(key: string, value: string) { this.attributes[key] = value },
    getAttribute(key: string) { return this.attributes[key] },
    focus() {}, click() { this.events.click?.() }, replaceChildren(...values: any[]) { this.children = values },
    append(value: any) { this.children.push(value) }, addEventListener(key: string, fn: any) { this.events[key] = fn },
  }
}

test("actual native renderer refreshes only dialog CSS variables without replaying requests or clearing drafts", () => {
  const names = ["title", "notice", "list", "preview", "status", "view", "mcp-new", "mcp-editor", "mcp-save", "mcp-cancel", "mcp-feedback", "metadata-editor", "metadata-alias", "metadata-tags", "metadata-folder", "metadata-save", "metadata-cancel", "metadata-feedback", "metadata-title", "dialog-new", "dialog-input", "dialog-send", "dialog-stop", "dialog-editor", "dialog-feedback", "dialog-history"]
  const ids: any = Object.fromEntries(names.map(id => [id, element(id)]))
  const nav = ["thread.list", "mcp.list", "skill.list", "knowledge.list"].map(page => { const e = element(page); e.dataset.page = page; return e })
  const posted: any[] = []
  const window: any = { webkit: { messageHandlers: { desktop: { postMessage: (frame: any) => posted.push(frame) } } } }
  const document: any = {
    getElementById: (id: string) => ids[id],
    querySelectorAll: (selector: string) => selector === "nav button" ? nav : [],
    createElement: (id: string) => element(id),
  }
  vm.runInNewContext(fs.readFileSync(path.join(root, "src/desktop/assets/app.js"), "utf8"), { window, document }, { timeout: 1000 })
  window.cmsparkDesktopReceive({ type: "desktop.document", generation: "font-document", conversation_font_size: "large" })
  assert.equal(ids["dialog-editor"].style.values["--conversation-font-size"], "17px")
  assert.equal(ids["dialog-editor"].style.values["--conversation-code-font-size"], "15px")
  ids["dialog-input"].value = "retained draft"
  posted.length = 0
  window.cmsparkDesktopReceive({ type: "desktop.settings", conversation_font_size: "small" })
  assert.equal(ids["dialog-editor"].style.values["--conversation-font-size"], "13px")
  assert.equal(ids["dialog-editor"].style.values["--conversation-code-font-size"], "12px")
  assert.equal(ids["dialog-input"].value, "retained draft")
  assert.deepEqual(posted, [])
  window.cmsparkDesktopReceive({ type: "desktop.settings", conversation_font_size: "invalid-legacy-value" })
  assert.equal(ids["dialog-editor"].style.values["--conversation-font-size"], "15px")
  assert.equal(ids["dialog-editor"].style.values["--conversation-code-font-size"], "13px")
  assert.equal(ids["dialog-input"].value, "retained draft")
  assert.deepEqual(posted, [])
})
