/**
 * C-thin summoner-web: loopback HTML shell (settings-web token/Host/Origin).
 * Browser never talks WS — Origin allowlist stays chrome-extension + cmspark-tray.
 */
import test, { after, describe } from "node:test"
import assert from "node:assert/strict"
import * as fs from "node:fs"
import * as http from "node:http"
import * as child_process from "node:child_process"
import { runInNewContext } from "node:vm"
import * as path from "node:path"
import {
  startSummonerWebServer,
  stopSummonerWebServer,
  summonerWebPageUrl,
  pushSummonerWebEvent,
  pushSummonerWebSettings,
  requestSummonerWebClose,
  revealSummonerMeeting,
  summonerWebHasPage,
  summonerWebEventStatus,
  hideSummonerWebShell,
  openLoopbackPage,
  __testSetOverlayLaunchGraceMs,
  __testSetOverlaySseReconnectGraceMs,
  projectSummonerMcpList,
  SUMMONER_WEB_DISPATCH_ALLOW,
  SUMMONER_WEB_EVENT_ALLOW,
} from "../src/summoner-web"
import { isAllowedWsOrigin } from "../src/ws/lifecycle"
import { getConfig, saveConfig } from "../src/config"

const ROOT = path.resolve(__dirname, "..", "..")

function srcFile(...parts: string[]): string {
  const candidates = [
    path.join(ROOT, "src", ...parts),
    path.join(__dirname, "..", "src", ...parts),
  ]
  for (const p of candidates) {
    if (fs.existsSync(p)) return p
  }
  return candidates[0]
}

function request(opts: {
  method: string
  path: string
  port: number
  headers?: http.OutgoingHttpHeaders
  body?: string
}): Promise<{ status: number; body: string; headers: http.IncomingHttpHeaders }> {
  return new Promise((resolve, reject) => {
    let path = opts.path
    const headers: http.OutgoingHttpHeaders = { ...(opts.headers || {}) }
    try {
      const u = new URL(path, "http://127.0.0.1")
      const tok = u.searchParams.get("token")
      if (tok) {
        headers.Cookie = headers.Cookie || `cmspark_overlay=${tok}`
        if (!headers.Origin) headers.Origin = `http://127.0.0.1:${opts.port}`
        u.searchParams.delete("token")
        const q = u.searchParams.toString()
        path = u.pathname + (q ? `?${q}` : "")
      }
    } catch {
      /* keep path */
    }
    const req = http.request(
      {
        method: opts.method,
        host: "127.0.0.1",
        port: opts.port,
        path,
        headers,
      },
      (res) => {
        let body = ""
        res.on("data", (c) => (body += c.toString()))
        res.on("end", () =>
          resolve({ status: res.statusCode || 0, body, headers: res.headers }),
        )
      },
    )
    req.on("error", reject)
    if (opts.body) req.write(opts.body)
    req.end()
  })
}

describe("summoner-web server", { concurrency: 1 }, () => {
  const dispatched: Record<string, unknown>[] = []
  let port = 0
  let token = ""

  const attachCalls: Array<{ foreground?: boolean }> = []

  test("start with dispatch", async () => {
    dispatched.length = 0
    attachCalls.length = 0
    const started = await startSummonerWebServer({
      preferredPort: 23510,
      attachChrome: (opts) => {
        attachCalls.push({ foreground: opts?.foreground })
        return opts?.foreground
          ? "已打开并前置浏览器。我们不能替你打开侧栏。要盯着页面，请点工具栏的 CMspark。"
          : "已在后台打开浏览器。我们不能替你打开侧栏。要盯着页面，请点工具栏的 CMspark。"
      },
      dispatch: async (msg) => {
        dispatched.push(msg)
        if (msg.type === "thread.list") return { type: "thread.list", threads: [{ id: "t1", title: "One" }] }
        if (msg.type === "thread.update") return { type: "thread.updated", thread: { id: msg.thread_id, ...(msg.updates as any) } }
        if (msg.type === "thread.delete") return { type: "thread.trashed", thread_id: msg.thread_id, mode: msg.mode }
        if (msg.type === "file.upload") return { type: "file.uploaded", thread_id: msg.thread_id, files: ["a.txt"] }
        if (msg.type === "pack.apply") return { type: "pack.applied", pack_id: msg.pack_id }
        if (msg.type === "composer.lease.get") {
          return { type: "composer.lease", thread_id: msg.thread_id, holder: "panel", rev: 3 }
        }
        if (msg.type === "composer.lease.claim") {
          return { type: "composer.lease", thread_id: msg.thread_id, holder: msg.holder, rev: 4 }
        }
        if (msg.type === "composer.lease.release") {
          return { type: "composer.lease", thread_id: msg.thread_id, holder: "panel", rev: 5 }
        }
        if (msg.type === "chat.create" || msg.type === "chat.steer") {
          return { type: "chat.started", thread_id: msg.thread_id }
        }
        if (msg.type === "chat.regenerate") return { type: "accepted", thread_id: msg.thread_id }
        if (msg.type === "thread.fork") {
          return { type: "thread.forked", thread: { id: "branch-1", title: "Branch" }, messages: [] }
        }
        return { type: "ok", echo: msg.type }
      },
    })
    port = started.port
    token = started.token
    assert.ok(port >= 23510)
    assert.equal(token.length, 64)
    assert.match(summonerWebPageUrl(port, token), new RegExp(`http://127\\.0\\.0\\.1:${port}/$`))
    assert.doesNotMatch(summonerWebPageUrl(port, token), /token=/)
  })

  test("GET / Host-gated first paint Set-Cookie, no query token", async () => {
    const r = await request({ method: "GET", port, path: "/" })
    assert.equal(r.status, 200)
    assert.match(String(r.headers["set-cookie"] || ""), /cmspark_overlay=/)
    assert.match(String(r.headers["set-cookie"] || ""), /HttpOnly/)
  })

  test("GET / with query token → 403", async () => {
    const r = await new Promise<{ status: number }>((resolve, reject) => {
      const req = http.request(
        { method: "GET", host: "127.0.0.1", port, path: `/?token=${token}` },
        (res) => {
          res.resume()
          res.on("end", () => resolve({ status: res.statusCode || 0 }))
        },
      )
      req.on("error", reject)
      req.end()
    })
    assert.equal(r.status, 403)
  })

  test("#1087 compact header retains actionable buttons, live size label and focus", async () => {
    const { body } = await request({ method: "GET", port, path: "/" })
    const css = body.match(/<style>([\s\S]*?)<\/style>/)?.[1]
    assert.ok(css)
    assert.match(body, /id="windowMode"[^>]*>[\s\S]*?id="sizeLabel" class="brand-label"/)
    // The live button must not depend on a resize notification from the native host.
    const button = { title: "", onclick: () => {} }
    const caption = { textContent: "" }
    const resize = body.slice(body.indexOf("var windowExpanded="), body.indexOf("const pinButton="))
    runInNewContext(resize, {
      window: { matchMedia: () => ({ matches: false }) },
      $: (id: string) => id === "windowMode" ? button : caption,
      placeWindow() {}, showHistory() {}, setStatus() {},
    })
    for (const expected of ["展开", "收起", "展开"]) {
      assert.equal(caption.textContent, expected)
      assert.equal(button.title, caption.textContent)
      button.onclick()
    }
    assert.match(css, /\.field:focus-within\{[^}]*border-color:var\(--accent\)/)
    assert.doesNotMatch(css, /\.thread-heading[^{}]*\{[^}]*background:/)

    // At narrow widths hiding the button or its accessible name breaks keyboard resizing.
    const compact = [...css.matchAll(/@media\s*\(max-width:\s*(\d+)px\)\s*\{((?:[^{}]|\{[^{}]*\})*)\}/g)]
      .filter(([, width]) => Number(width) >= 320)
      .map(([, , block]) => block).join("\n")
    assert.match(compact, /#windowMode \.brand-label\s*\{[^}]*position:\s*absolute/)
    assert.doesNotMatch(compact, /#(?:historyOpen|windowMode|newChat|meetingOpen|moreActions)[^{]*\{[^}]*display:\s*none/)
  })

  test("#1087 text, message actions and send controls retain contrast on both chat surfaces", async () => {
    const { body } = await request({ method: "GET", port, path: "/" })
    const css = body.match(/<style>([\s\S]*?)<\/style>/)?.[1]
    assert.ok(css)
    const palettes = [...css.matchAll(/\.body\s*,\s*\.composer\s*\{([^}]*)\}/g)]
    assert.equal(palettes.length, 2, "expected light and dark chat palettes")
    function luminance(hex: string) {
      const digits = hex.length === 3 ? hex.replace(/./g, "$&$&") : hex
      const linear = (i: number) => {
        const channel = Number.parseInt(digits.slice(i, i + 2), 16) / 255
        return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
      }
      return 0.2126 * linear(0) + 0.7152 * linear(2) + 0.0722 * linear(4)
    }
    for (const [, block] of palettes) {
      const colors = new Map([...block.matchAll(/--([\w-]+):\s*#([\da-f]{3}|[\da-f]{6})\s*;/gi)]
        .map(([, name, hex]) => [name, luminance(hex)]))
      const legible = (fg: string, bg: string) => {
        const a = colors.get(fg), b = colors.get(bg)
        assert.ok(a !== undefined && b !== undefined, `missing ${fg} or ${bg}`)
        return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05) >= 4.5
      }
      for (const [fg, bg] of [["text", "desk"], ["text", "tint"], ["secondary", "desk"],
        ["faint", "desk"], ["faint", "paper"], ["accent", "tint"], ["accent-ink", "accent"]]) {
        assert.ok(legible(fg, bg), `${fg} on ${bg} must reach 4.5:1`)
      }
      colors.set("accent-ink", colors.get("accent")!)
      assert.equal(legible("accent-ink", "accent"), false)
    }
  })

  test("GET / with token → 200 HTML workbench", async () => {
    const r = await request({ method: "GET", port, path: "/" })
    assert.equal(r.status, 200)
    assert.match(r.headers["content-type"] || "", /text\/html/)
    assert.doesNotMatch(r.body, /主界面/)
    assert.match(r.body, /--paper:#fff/)
    assert.match(r.body, /--indigo:#4f46e5/)
    assert.match(r.body, /class="rail-btn"/)
    assert.match(r.body, /data-sec="threads"[^>]*aria-current="true"/)
    assert.doesNotMatch(r.body, /data-sec="mcp"[^>]*\bhidden\b/)
    assert.doesNotMatch(r.body, /＋ 添加 MCP|＋ 导入知识/)
    assert.match(r.body, /html,body\{height:100%;width:100%;overflow:hidden\}/)
    assert.match(r.body, /class="list-scroll"/)
    assert.match(r.body, /\.composer\{[^}]*flex-shrink:0/)
    assert.doesNotMatch(r.body, /#12141c/)
    assert.match(r.body, /class="hud expanded"/)
    assert.match(r.body, /setExpanded\(true\)/)
    assert.doesNotMatch(r.body, /placeWindow\(false\);/)
    assert.match(r.body, /var w=520,h=620/)
    assert.match(r.body, /id="empty"/)
    assert.doesNotMatch(r.body, /class="mark"/)
    assert.doesNotMatch(r.body, />山<\/div>/)
    assert.match(r.body, /#chev\{[^}]*display:none|#chev\[hidden\]/)
    assert.match(r.body, /#newThreadBar\{[^}]*display:none/)
    assert.match(r.body, /id="historyOpen"/)
    assert.match(r.body, /id="newChat"/)
    assert.match(r.body, /id="historyOpen"[^>]*aria-label="历史对话"/)
    assert.match(r.body, /id="newChat"[^>]*title="新对话"/)
    assert.match(r.body, /id="historyClose"/)
    assert.match(r.body, /\.hud\.history \.list\{[^}]*display:flex/)
    assert.match(r.body, /function showHistory/)
    assert.match(r.body, /id="hud"[\s\S]*id="meetingDesk"/)
    assert.match(r.body, /id="meetingDesk"/)
    assert.match(r.body, /id="meetingRec"/)
    assert.match(r.body, />开始录制</)
    assert.match(r.body, /结束录制/)
    assert.match(r.body, /生成会议纪要/)
    assert.match(r.body, /历史会议/)
    assert.doesNotMatch(r.body, /自动标说话人/)
    assert.match(r.body, /说话人标注请在侧栏会议面板使用/)
    assert.match(r.body, /id="meetingHistToggle"/)
    assert.match(r.body, /STT_MEETING_MS=8000/)
    assert.match(r.body, /\/api\/stt\/partial/)
    assert.match(r.body, /\/api\/meetings/)
    assert.doesNotMatch(r.body, /\/api\/meeting\/diarize/)
    assert.match(r.body, /\/api\/voice-settings/)
    assert.match(r.body, /voiceSettings\.localModelId/)
    assert.match(r.body, /\/api\/meeting\/append/)
    assert.match(r.body, /\/api\/meeting\/minutes/)
    assert.match(r.body, /function showMeetingDesk/)
    assert.match(r.body, /\.privacy-sheet\{[^}]*position:absolute/)
    assert.match(r.body, /\.status:empty\{[^}]*display:none/)
    assert.match(r.body, /正在打开侧栏/)
    assert.match(r.body, /已请浏览器打开侧栏/)
    assert.match(r.body, /shell\.close/)
    assert.match(r.body, /window\.close\(\)/)
    assert.match(r.body, /id="sendGo"/)
    assert.match(r.body, /发送中/)
    assert.match(r.body, /function ensureThread/)
    assert.match(r.body, /function ensureThread\(\)\{[\s\S]{0,240}?wait\.catch\(function\(\)\{\}\)\.then/)
    assert.match(r.body, /keyCode===229/)
    assert.match(r.body, /min-width:0/)
    assert.match(r.body, /sendShortcut==="Cmd\+Enter"/)
    assert.match(r.body, /\/api\/send-shortcut/)
    assert.match(r.body, /conversationFontMetrics=\{small:\[13,12\],standard:\[15,13\],large:\[17,15\]\}/)
    assert.match(r.body, /applyConversationSettings/)
    assert.match(r.body, /t==="overlay\.settings"/)
    assert.match(r.body, /font-size:var\(--conversation-font-size,15px\)/)
    assert.match(r.body, /font-size:var\(--conversation-code-font-size,13px\)/)
    const csp = String(r.headers["content-security-policy"] || "")
    assert.match(csp, /script-src 'nonce-[A-Za-z0-9+/=]+'/)
    assert.doesNotMatch(csp, /script-src 'unsafe-inline'/)
    const nonce = (csp.match(/script-src 'nonce-([^']+)'/) || [])[1]
    assert.ok(nonce)
    assert.match(r.body, new RegExp(`<script nonce="${nonce.replace(/[+/]/g, "\\$&")}">`))
    assert.equal((r.body.match(/<script\b/g) || []).length, 1)
    const script = r.body.match(/<script[^>]*>([\s\S]*)<\/script>/)
    assert.ok(script, "inline script missing")
    new Function(script[1])
    assert.match(r.body, /function renderMd/)
    assert.match(r.body, /\.msg\.assistant\{[^}]*white-space:normal/)
    assert.match(r.body, /body\.innerHTML=o\.speaker\+o\.renderMd\(text\)/)
    assert.match(r.body, /messageRenderer\.render\(m\)/)
    assert.match(r.body, /createQuickChatMessageRenderer/)
    assert.match(r.body, /function showStreamMsg/)
    assert.match(r.body, /function clearStreamMsg/)
    assert.match(r.body, /var streamMsg=null/)
    assert.match(r.body, /msg assistant streaming/)
    assert.match(r.body, /\.msg\.assistant\.streaming::after\{[^}]*animation:streamBlink/)
    assert.match(r.body, /@keyframes streamBlink/)
    assert.match(r.body, /streamMsg\.lastElementChild\.innerHTML=renderMd\(text\)/)
    assert.match(r.body, /if\(t==="chat\.token"\)\{/)
    assert.match(r.body, /if\(threadId&&tok\)\{setBusy\(true\);showStreamMsg\(tok\)\}/)
    assert.doesNotMatch(r.body, /t==="chat\.token"\|\|t==="chat\.done"/)
    assert.match(r.body, /o\.clearStream\(d\.type==="chat\.done"\)/)
    assert.match(r.body, /t==="error"\|\|t==="chat\.error"\|\|t==="file\.upload_error"\)\{[\s\S]{0,80}?clearStreamMsg\(\)/)
    assert.match(r.body, /t==="error"\|\|t==="chat\.error"\|\|t==="file\.upload_error"\)\{[\s\S]{0,360}?reconcileThread\(threadId,selectionRevision\)/)
    assert.match(r.body, /function reconcileThread\(owner,revision\)\{return quickChatRun\.reconcile\(owner,revision\)\}/)
    assert.match(r.body, /function selectThread\(id\)\{[\s\S]{0,120}?quickChatRun\.resetSelection\(id\)/)
    assert.match(r.body, /messageRenderer\.receive\(d\)/)
    assert.match(r.body, /messageRenderer\.history\(messages\|\|\[\],!!running\)/)
    assert.match(r.body, /threadId && \(t==="chat\.user"\|\|t==="file\.uploaded"\)/)
    assert.match(r.body, /composer\.receive\(d\)/)
    // Review fixes (2026-08-31): cross-thread token guard, poll must not wipe the
    // streaming bubble, thread switch clears it, recreated empty state keeps its id
    assert.match(r.body, /if\(t==="chat\.token"\)\{\s*if\(d\.thread_id&&threadId&&d\.thread_id!==threadId\) return;/)
    assert.match(r.body, /if\(d\.thread_id&&threadId&&d\.thread_id!==threadId\) return;\s*quickChatRun\.terminal\(d\)/)
    assert.match(r.body, /function selectThread\(id\)\{[\s\S]{0,280}?threadId=id;\s*clearStreamMsg\(\)/)
    assert.match(r.body, /if\(!\(o\.streaming\(\)&&next\)\)o\.render/)
    assert.match(r.body, /log\.appendChild\(welcome\.cloneNode\(true\)\)/)
    assert.match(r.body, /\.hint\{[^}]*display:none/)
    assert.doesNotMatch(r.body, /grid-template-columns:var\(--rail\) var\(--list\)/)
    assert.match(r.body, /\.rail,\.list\{[^}]*display:none/)
    assert.match(r.body, /id="operateOpen"/)
    assert.match(r.body, /打开浏览器侧栏/)
    assert.match(r.body, /\/api\/operate/)
    assert.match(r.body, /请点工具栏 C/)
    assert.doesNotMatch(r.body, /ui\.open_sidepanel/)
    assert.match(r.body, /id="meetingStart"/)
    assert.doesNotMatch(r.body, /要对这页做什么|当前页：|听写在侧栏|召唤器（实验）/)
    assert.match(r.body, /问 CMspark/)
    assert.match(r.body, /id="fileSummary"/)
    assert.match(r.body, /<title>CMspark 快速对话</)
    assert.match(r.body, /\.hud\.expanded \.ghosts\{[^}]*display:none/)
    assert.match(r.body, /\.hud\.expanded \.hint\{[^}]*display:none/)
    assert.doesNotMatch(r.body, /max-width:720px/)
    assert.match(r.body, /type="file"/)
    assert.match(r.body, /id="attachFile"[^>]*aria-label="添加附件"/)
    assert.match(r.body, /id="attachFile"/)
    assert.match(r.body, /\$\("files"\)\.click\(\)/)
    assert.doesNotMatch(r.body, /%%OVERLAY_SESSION%%/)
    assert.match(r.body, /credentials:"include"/)
    assert.match(r.body, new RegExp(`X-CMspark-Overlay-Token":"${token}"`))
    assert.match(r.body, /r\.text\(\)\.then/)
    assert.doesNotMatch(r.body, /去侧栏处理/)
    assert.match(r.body, /收起对话/)
    assert.doesNotMatch(r.body, /展开工作台|收起工作台/)
    assert.match(r.body, /打开浏览器/)
    assert.match(r.body, /打开并前置浏览器/)
    assert.match(r.body, /打开确认台/)
    assert.match(r.body, /需要确认才能继续/)
    assert.match(r.body, /id="openConfirm"/)
    assert.match(r.body, /可以继续聊/)
    assert.match(r.body, /打开侧栏/)
    assert.doesNotMatch(r.body, /可以继续聊。要操作网页，需要打开浏览器。/)
    assert.doesNotMatch(r.body, /网页操作需要浏览器（扩展已配对的 Chrome）。/)
    assert.doesNotMatch(r.body, /编程助手要看你的页面，但浏览器没在。/)
    assert.match(r.body, /我们不能替你打开侧栏。要盯着页面，请点工具栏的 CMspark。/)
    assert.match(r.body, /\/api\/attach/)
    assert.match(r.body, /id="attachSilent"|id="attachFront"/)
    assert.match(r.body, /Shift\+Enter 排队/)
    assert.match(r.body, /id="sendHint"/)
    assert.match(r.body, /id="settings"/)
    // #1092: quick creation moved from a second captioned row into the history header.
    assert.match(r.body, /<button id="newThread"[^>]+aria-label="新对话"[^>]*><svg/)
    assert.match(r.body, /data-sec="packs"[^>]+aria-label="场景与专家"/)
    assert.match(r.body, /重命名/)
    assert.match(r.body, /移到回收站/)
    assert.doesNotMatch(r.body, /Raycast|uTools|启动器|第二大脑|图谱|双链/)
    assert.match(r.body, /pagehide|visibilitychange/)
    assert.match(r.body, /\/api\/lease\/release/)
    assert.match(r.body, /EventSource/)
    assert.match(r.body, /\/api\/events/)
    assert.match(r.body, /等待接收/)
    assert.match(r.body, /侧栏占用了输入/)
    assert.match(r.body, /data\.error_code/)
    assert.match(r.body, /statusFromEvent/)
    assert.doesNotMatch(r.body, /mode==="enqueue"\?"已排队"/)
    // Microphone permission copy may say 允许. The overlay must not render approval controls.
    assert.doesNotMatch(r.body, /<button\b[^>]*>\s*(?:允许|拒绝|Allow|Deny)\s*<\/button>/i)
    assert.doesNotMatch(r.body, /\/api\/(?:approve|deny|confirmation\/respond)/)
    assert.match(r.body, /id="cruiseChip"/)
    assert.doesNotMatch(r.body, /%%CRUISE_LABEL%%/)
    assert.match(r.body, /在侧栏调整执行档位/)
    assert.match(r.body, /overlay\.cruise/)
    assert.match(r.body, /确认台/)
    assert.doesNotMatch(r.body, /confirmation_id/)
    assert.doesNotMatch(r.body, /ws:\/\//)
    assert.equal(r.headers["referrer-policy"], "no-referrer")
  })

  test("GET /api/send-shortcut returns the narrow shortcut/font projection", async () => {
    const r = await request({ method: "GET", port, path: `/api/send-shortcut?token=${token}` })
    assert.equal(r.status, 200, r.body)
    const data = JSON.parse(r.body)
    assert.ok(["Enter", "Cmd+Enter", "Ctrl+Enter"].includes(data.send_shortcut))
    assert.ok(["small", "standard", "large"].includes(data.conversation_font_size))
    assert.deepEqual(Object.keys(data).sort(), ["conversation_font_size", "send_shortcut"])
  })

  test("GET /api/send-shortcut follows persisted conversation font without exposing full config", async () => {
    const previous = structuredClone(getConfig().summoner)
    try {
      saveConfig({ summoner: { ...previous, send_shortcut: "Cmd+Enter", conversation_font_size: "large" } })
      const r = await request({ method: "GET", port, path: `/api/send-shortcut?token=${token}` })
      assert.equal(r.status, 200, r.body)
      assert.deepEqual(JSON.parse(r.body), { send_shortcut: "Cmd+Enter", conversation_font_size: "large" })
    } finally {
      saveConfig({ summoner: { ...previous, conversation_font_size: "standard" } })
    }
  })

  test("GET /api/voice-settings returns extension SoT engine/model/lang", async () => {
    const r = await request({ method: "GET", port, path: `/api/voice-settings?token=${token}` })
    assert.equal(r.status, 200, r.body)
    const data = JSON.parse(r.body)
    assert.ok(data.sttEngine === "browser" || data.sttEngine === "local")
    assert.ok(["small", "medium", "large-v3-turbo"].includes(data.localModelId))
    assert.equal(data.lang, "zh-CN")
  })

  test("GET / with malformed token percent → 403 not hang", async () => {
    const r = await new Promise<{ status: number }>((resolve, reject) => {
      const req = http.request(
        { method: "GET", host: "127.0.0.1", port, path: "/?token=%" },
        (res) => {
          res.resume()
          res.on("end", () => resolve({ status: res.statusCode || 0 }))
        },
      )
      req.on("error", reject)
      req.end()
    })
    assert.equal(r.status, 403)
  })

  test("POST Origin null with session is allowed (Chrome --app / WebView attach)", async () => {
    dispatched.length = 0
    const r = await request({
      method: "POST",
      port,
      path: `/api/chat?token=${token}`,
      headers: { "Content-Type": "application/json", Origin: "null" },
      body: JSON.stringify({ thread_id: "t1", message: "hi", mode: "create" }),
    })
    assert.equal(r.status, 200, r.body)
    assert.equal(dispatched[0]?.type, "chat.create")
  })

  test("POST Origin null without session → 403", async () => {
    const r = await new Promise<{ status: number; body: string }>((resolve, reject) => {
      const req = http.request(
        {
          method: "POST",
          host: "127.0.0.1",
          port,
          path: "/api/chat",
          headers: { "Content-Type": "application/json", Origin: "null" },
        },
        (res) => {
          let body = ""
          res.on("data", (c) => (body += c.toString()))
          res.on("end", () => resolve({ status: res.statusCode || 0, body }))
        },
      )
      req.on("error", reject)
      req.write(JSON.stringify({ thread_id: "t1", message: "hi" }))
      req.end()
    })
    assert.equal(r.status, 403)
    assert.match(r.body, /Forbidden/)
  })

  test("OPTIONS preflight without cookie → 204 (file attach CORS)", async () => {
    const r = await new Promise<{ status: number }>((resolve, reject) => {
      const req = http.request(
        {
          method: "OPTIONS",
          host: "127.0.0.1",
          port,
          path: "/api/files",
          headers: {
            Origin: "null",
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "content-type, x-cmspark-overlay-token",
          },
        },
        (res) => {
          res.resume()
          res.on("end", () => resolve({ status: res.statusCode || 0 }))
        },
      )
      req.on("error", reject)
      req.end()
    })
    assert.equal(r.status, 204)
  })

  test("POST /api/files Origin null with session dispatches file.upload", async () => {
    dispatched.length = 0
    const r = await request({
      method: "POST",
      port,
      path: `/api/files?token=${token}`,
      headers: { "Content-Type": "application/json", Origin: "null" },
      body: JSON.stringify({
        thread_id: "t1",
        files: [{ name: "a.txt", type: "text/plain", content: "aGVsbG8=" }],
      }),
    })
    assert.equal(r.status, 200, r.body)
    assert.equal(dispatched[0]?.type, "file.upload")
  })

  test("POST with bad Origin → 403", async () => {
    const r = await request({
      method: "POST",
      port,
      path: `/api/chat?token=${token}`,
      headers: { "Content-Type": "application/json", Origin: "http://evil.com" },
      body: JSON.stringify({ thread_id: "t1", message: "hi", mode: "create" }),
    })
    assert.equal(r.status, 403)
  })

  test("POST with bad Host → 403", async () => {
    const r = await request({
      method: "POST",
      port,
      path: `/api/chat?token=${token}`,
      headers: {
        "Content-Type": "application/json",
        Origin: `http://127.0.0.1:${port}`,
        Host: "evil.example",
      },
      body: JSON.stringify({ thread_id: "t1", message: "hi", mode: "create" }),
    })
    assert.equal(r.status, 403)
  })

  test("GET /api/threads dispatches thread.list only", async () => {
    dispatched.length = 0
    const r = await request({ method: "GET", port, path: `/api/threads?token=${token}` })
    assert.equal(r.status, 200, r.body)
    const data = JSON.parse(r.body)
    assert.equal(data.type, "thread.list")
    assert.equal(dispatched.length, 1)
    assert.equal(dispatched[0].type, "thread.list")
  })

  test("PATCH /api/thread renames via alias-only thread.update", async () => {
    dispatched.length = 0
    const r = await request({
      method: "PATCH",
      port,
      path: `/api/thread?token=${token}&id=t1`,
      headers: {
        "Content-Type": "application/json",
        Origin: `http://127.0.0.1:${port}`,
      },
      body: JSON.stringify({ alias: "周报" }),
    })
    assert.equal(r.status, 200, r.body)
    const data = JSON.parse(r.body)
    assert.equal(data.type, "thread.updated")
    assert.equal(dispatched.length, 1)
    assert.equal(dispatched[0].type, "thread.update")
    assert.equal(dispatched[0].thread_id, "t1")
    assert.deepEqual(dispatched[0].updates, { alias: "周报" })
  })

  test("PATCH metadata persists tags and folder through the existing owner; rejects mixed policy fields", async () => {
    dispatched.length = 0
    const updates = { user_tags: ["  支付  ", "支付", "Review"], topic_folder: "变更" }
    const send = (body: unknown) => request({ method: "PATCH", port, path: `/api/thread?token=${token}&id=t1`, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
    const saved = await send(updates)
    assert.equal(saved.status, 200)
    assert.deepEqual(JSON.parse(saved.body).thread, { id: "t1", user_tags: ["支付", "Review"], topic_folder: "变更" })
    assert.deepEqual(dispatched[0].updates, { user_tags: ["支付", "Review"], topic_folder: "变更" })
    for (const payload of [{ alias: "safe", config_override: {} }, { user_tags: ["safe"], workspace_root: "/tmp" }, { topic_folder: 5 }, { user_tags: "tag" }, {}]) {
      dispatched.length = 0
      assert.equal((await send(payload)).status, 400)
      assert.equal(dispatched.length, 0)
    }
  })

  test("DELETE /api/thread always trashes and ignores hard", async () => {
    dispatched.length = 0
    const body = JSON.stringify({ mode: "hard", thread_id: "other" })
    const r = await request({
      method: "DELETE",
      port,
      path: `/api/thread?token=${token}&id=t1&mode=hard`,
      headers: {
        "Content-Type": "application/json",
        "Content-Length": Buffer.byteLength(body),
        Origin: `http://127.0.0.1:${port}`,
      },
      body,
    })
    assert.equal(r.status, 200, r.body)
    const data = JSON.parse(r.body)
    assert.equal(data.type, "thread.trashed")
    assert.equal(dispatched.length, 1)
    assert.equal(dispatched[0].type, "thread.delete")
    assert.equal(dispatched[0].thread_id, "t1")
    assert.equal(dispatched[0].mode, "trash")
  })

  test("POST /api/chat create strips hostname and does not enqueue", async () => {
    dispatched.length = 0
    const r = await request({
      method: "POST",
      port,
      path: `/api/chat?token=${token}`,
      headers: {
        "Content-Type": "application/json",
        Origin: `http://127.0.0.1:${port}`,
      },
      body: JSON.stringify({
        thread_id: "t1",
        message: "hello",
        mode: "create",
        hostname: "evil.example",
        url: "https://evil.example/",
      }),
    })
    assert.equal(r.status, 200, r.body)
    assert.equal(dispatched.length, 1)
    assert.equal(dispatched[0].type, "chat.create")
    assert.equal(dispatched[0].thread_id, "t1")
    assert.equal(dispatched[0].message, "hello")
    assert.equal(dispatched[0].hostname, undefined)
    assert.equal(dispatched[0].url, undefined)
    assert.equal(dispatched[0].enqueue, undefined)
  })

  test("POST /api/chat steer and enqueue map correctly", async () => {
    dispatched.length = 0
    const steer = await request({
      method: "POST",
      port,
      path: `/api/chat?token=${token}`,
      headers: {
        "Content-Type": "application/json",
        Origin: `http://127.0.0.1:${port}`,
      },
      body: JSON.stringify({ thread_id: "t1", message: "steer me", mode: "steer" }),
    })
    assert.equal(steer.status, 200, steer.body)
    const enq = await request({
      method: "POST",
      port,
      path: `/api/chat?token=${token}`,
      headers: {
        "Content-Type": "application/json",
        Origin: `http://127.0.0.1:${port}`,
      },
      body: JSON.stringify({ thread_id: "t1", message: "later", mode: "enqueue" }),
    })
    assert.equal(enq.status, 200, enq.body)
    assert.equal(dispatched[0].type, "chat.steer")
    assert.equal(dispatched[1].type, "chat.create")
    assert.equal(dispatched[1].enqueue, true)
  })

  test("Quick Chat edit and branch routes use the existing scoped backend methods", async () => {
    dispatched.length = 0
    const headers = { "Content-Type": "application/json", Origin: `http://127.0.0.1:${port}` }
    const regenerated = await request({
      method: "POST", port, path: `/api/regenerate?token=${token}`, headers,
      body: JSON.stringify({ thread_id: "t1", message_id: "u1", message: "edited", hostname: "evil.example" }),
    })
    assert.equal(regenerated.status, 200, regenerated.body)
    assert.equal(JSON.parse(regenerated.body).type, "accepted")
    const forked = await request({
      method: "POST", port, path: `/api/thread/fork?token=${token}`, headers,
      body: JSON.stringify({ thread_id: "t1", message_id: "a1", mode: "hard" }),
    })
    assert.equal(forked.status, 200, forked.body)
    assert.equal(JSON.parse(forked.body).thread.id, "branch-1")
    assert.deepEqual(dispatched.map(msg => [msg.type, msg.thread_id, msg.message_id]), [
      ["chat.regenerate", "t1", "u1"],
      ["thread.fork", "t1", "a1"],
    ])
    assert.equal(dispatched[0].message, "edited")
    assert.equal(dispatched[0].hostname, undefined)
    assert.equal(dispatched[1].mode, undefined)
  })

  test("Quick Chat edit and branch routes reject missing message identity without dispatch", async () => {
    dispatched.length = 0
    for (const pathName of ["/api/regenerate", "/api/thread/fork"]) {
      const response = await request({
        method: "POST", port, path: `${pathName}?token=${token}`,
        headers: { "Content-Type": "application/json", Origin: `http://127.0.0.1:${port}` },
        body: JSON.stringify({ thread_id: "t1", message: "missing id" }),
      })
      assert.equal(response.status, 400, response.body)
    }
    assert.equal(dispatched.length, 0)
  })

  test("POST /api/files dispatches file.upload and drops hostname", async () => {
    dispatched.length = 0
    const r = await request({
      method: "POST",
      port,
      path: `/api/files?token=${token}`,
      headers: {
        "Content-Type": "application/json",
        Origin: `http://127.0.0.1:${port}`,
      },
      body: JSON.stringify({
        thread_id: "t1",
        hostname: "intranet.local",
        files: [{ name: "a.txt", type: "text/plain", content: "aGVsbG8=" }],
      }),
    })
    assert.equal(r.status, 200, r.body)
    assert.equal(dispatched.length, 1)
    assert.equal(dispatched[0].type, "file.upload")
    assert.equal(dispatched[0].hostname, undefined)
    assert.equal(dispatched[0].url, undefined)
    const files = dispatched[0].files as Array<{ name: string }>
    assert.equal(files[0].name, "a.txt")
  })

  test("POST /api/lease claims overlay holder from get rev", async () => {
    dispatched.length = 0
    const r = await request({
      method: "POST",
      port,
      path: `/api/lease?token=${token}`,
      headers: {
        "Content-Type": "application/json",
        Origin: `http://127.0.0.1:${port}`,
      },
      body: JSON.stringify({ thread_id: "t1" }),
    })
    assert.equal(r.status, 200, r.body)
    const types = dispatched.map((d) => d.type)
    assert.deepEqual(types, ["composer.lease.get", "composer.lease.claim"])
    assert.equal(dispatched[1].holder, "overlay")
    assert.equal(dispatched[1].rev, 3)
    const data = JSON.parse(r.body)
    assert.equal(data.holder, "overlay")
  })

  test("POST /api/lease/release returns holder to panel from get rev", async () => {
    dispatched.length = 0
    const r = await request({
      method: "POST",
      port,
      path: `/api/lease/release?token=${token}`,
      headers: {
        "Content-Type": "application/json",
        Origin: `http://127.0.0.1:${port}`,
      },
      body: JSON.stringify({ thread_id: "t1" }),
    })
    assert.equal(r.status, 200, r.body)
    const types = dispatched.map((d) => d.type)
    assert.deepEqual(types, ["composer.lease.get", "composer.lease.release"])
    assert.equal(dispatched[1].rev, 3)
    const data = JSON.parse(r.body)
    assert.equal(data.holder, "panel")
  })

  test("POST /api/packs/apply forces user_gesture and strips allowTrust", async () => {
    dispatched.length = 0
    const r = await request({
      method: "POST",
      port,
      path: `/api/packs/apply?token=${token}`,
      headers: {
        "Content-Type": "application/json",
        Origin: `http://127.0.0.1:${port}`,
      },
      body: JSON.stringify({
        pack_id: "meeting-minutes",
        thread_id: "t1",
        allowTrust: true,
        workspace_path: "/tmp/x",
        force_takeover: true,
      }),
    })
    assert.equal(r.status, 200, r.body)
    assert.equal(dispatched[0].type, "pack.apply")
    assert.equal(dispatched[0].user_gesture, true)
    assert.equal(dispatched[0].allowTrust, undefined)
    assert.equal(dispatched[0].workspace_path, undefined)
    assert.equal(dispatched[0].force_takeover, undefined)
  })

  test("POST /api/attach silent uses attachChromeOnly path, never openSidePanel", async () => {
    attachCalls.length = 0
    const silent = await request({
      method: "POST",
      port,
      path: `/api/attach?token=${token}`,
      headers: {
        "Content-Type": "application/json",
        Origin: `http://127.0.0.1:${port}`,
      },
      body: JSON.stringify({ foreground: false }),
    })
    assert.equal(silent.status, 200, silent.body)
    const silentData = JSON.parse(silent.body)
    assert.match(String(silentData.message || silentData.copy || ""), /我们不能替你打开侧栏/)
    assert.deepEqual(attachCalls, [{ foreground: false }])
    assert.doesNotMatch(silent.body, /openSidePanel|sidePanel\.open/)

    attachCalls.length = 0
    const front = await request({
      method: "POST",
      port,
      path: `/api/attach?token=${token}`,
      headers: {
        "Content-Type": "application/json",
        Origin: `http://127.0.0.1:${port}`,
      },
      body: JSON.stringify({ foreground: true }),
    })
    assert.equal(front.status, 200, front.body)
    const frontData = JSON.parse(front.body)
    assert.match(String(frontData.message || frontData.copy || ""), /我们不能替你打开侧栏/)
    assert.deepEqual(attachCalls, [{ foreground: true }])
    assert.doesNotMatch(front.body, /openSidePanel|sidePanel\.open/)
    assert.equal(dispatched.some((d) => String(d.type).includes("sidePanel")), false)
  })

  test("unknown / config.set is not dispatched", async () => {
    dispatched.length = 0
    const r = await request({
      method: "POST",
      port,
      path: `/api/config?token=${token}`,
      headers: {
        "Content-Type": "application/json",
        Origin: `http://127.0.0.1:${port}`,
      },
      body: JSON.stringify({ type: "config.set" }),
    })
    assert.equal(r.status, 404)
    assert.equal(dispatched.length, 0)
  })

  test("HTML mic is enabled with hidden v2 privacy sheet; no generic dispatch", async () => {
    const r = await request({ method: "GET", port, path: `/?token=${token}` })
    assert.equal(r.status, 200)
    assert.match(r.body, /id="mic"/)
    assert.doesNotMatch(r.body, /id="mic"[^>]*\bdisabled\b/)
    assert.match(r.body, /privacy_ack_v2/)
    assert.match(r.body, /音频经本机 Companion 写入临时文件/)
    assert.match(r.body, /id="voicePrivacy"/)
    assert.match(r.body, /id="voicePrivacy"[^>]*\bhidden\b/)
    assert.doesNotMatch(r.body, /\/api\/dispatch/)
  })

  test("HTML meeting start is hidden privacy + five clauses; v2 present if unacked", async () => {
    const r = await request({ method: "GET", port, path: `/?token=${token}` })
    assert.equal(r.status, 200)
    assert.match(r.body, /id="meetingStart"/)
    assert.match(r.body, />开始会议</)
    assert.match(r.body, /id="meetingPrivacy"/)
    assert.match(r.body, /id="meetingPrivacy"[^>]*\bhidden\b/)
    assert.match(r.body, /会创建本地会话产物/)
    assert.match(r.body, /小窗默认保存本地录音.*仅转写/)
    assert.match(r.body, /生成纪要将把转写文本发给你已配置的 LLM/)
    assert.match(r.body, /会议录音在本机转写；不会自动开始录音。/)
    assert.match(r.body, /多方录音法律合规由你负责/)
    assert.match(r.body, /生成会议纪要/)
    assert.match(r.body, /id="meetingVoiceSection"/)
    assert.match(r.body, /id="meetingVoiceSection"[\s\S]*音频经本机 Companion/)
    assert.match(r.body, /if\(!voiceAck\)/)
    assert.match(r.body, /开始录制/)
    assert.match(r.body, /结束录制/)
    assert.match(r.body, /id="meetingRec"/)
    assert.doesNotMatch(r.body, /\/api\/dispatch/)
  })

  test("POST /api/stt/start with token dispatches voice.stt.start", async () => {
    dispatched.length = 0
    const r = await request({
      method: "POST",
      port,
      path: `/api/stt/start?token=${token}`,
      headers: {
        "Content-Type": "application/json",
        Origin: `http://127.0.0.1:${port}`,
      },
      body: JSON.stringify({ sessionId: "s1", modelId: "medium" }),
    })
    assert.equal(r.status, 200, r.body)
    assert.equal(dispatched.length, 1)
    assert.equal(dispatched[0].type, "voice.stt.start")
    assert.equal(dispatched[0].v, 1)
    assert.equal(dispatched[0].privacy_ack_v2, true)
    assert.equal(dispatched[0].sessionId, "s1")
    assert.equal(dispatched[0].modelId, "medium")
    assert.equal(dispatched[0].lang, "zh")
    assert.equal(dispatched[0].format, "pcm_s16le")
    assert.equal(dispatched[0].sampleRate, 16000)
    assert.equal(dispatched[0].channels, 1)
  })

  test("POST /api/stt/chunk with token dispatches voice.stt.chunk quickly", async () => {
    dispatched.length = 0
    const t0 = Date.now()
    const r = await request({
      method: "POST",
      port,
      path: `/api/stt/chunk?token=${token}`,
      headers: {
        "Content-Type": "application/json",
        Origin: `http://127.0.0.1:${port}`,
      },
      body: JSON.stringify({ sessionId: "s1", seq: 0, data: "AA==", type: "list_tabs" }),
    })
    const ms = Date.now() - t0
    assert.equal(r.status, 200, r.body)
    assert.ok(ms < 1500, `chunk HTTP hung ${ms}ms`)
    assert.equal(dispatched.length, 1)
    assert.equal(dispatched[0].type, "voice.stt.chunk")
    assert.equal(dispatched[0].sessionId, "s1")
    assert.equal(dispatched[0].seq, 0)
    assert.equal(dispatched[0].v, 1)
  })

  test("POST /api/meeting/start server fills type meeting.start and audio_retained false", async () => {
    dispatched.length = 0
    const r = await request({
      method: "POST",
      port,
      path: `/api/meeting/start?token=${token}`,
      headers: {
        "Content-Type": "application/json",
        Origin: `http://127.0.0.1:${port}`,
      },
      body: JSON.stringify({
        type: "generate_minutes",
        audio_retained: true,
        retain_days: 7,
        title: "overlay meet",
      }),
    })
    assert.equal(r.status, 200, r.body)
    assert.equal(dispatched.length, 1)
    assert.equal(dispatched[0].type, "meeting.start")
    assert.equal(dispatched[0].v, 1)
    assert.equal(dispatched[0].privacy_ack_v1, true)
    assert.equal(dispatched[0].audio_retained, false)
    assert.equal(dispatched[0].retain_days, undefined)
    assert.equal(dispatched[0].title, "overlay meet")
    assert.equal(dispatched.some((d) => String(d.type).includes("generate_minutes")), false)
  })

  test("GET /api/meetings dispatches meeting.list", async () => {
    dispatched.length = 0
    const r = await request({
      method: "GET",
      port,
      path: `/api/meetings?token=${token}`,
      headers: { Origin: `http://127.0.0.1:${port}` },
    })
    assert.equal(r.status, 200, r.body)
    assert.equal(dispatched.length, 1)
    assert.equal(dispatched[0].type, "meeting.list")
    assert.equal(dispatched[0].v, 1)
  })

  test("POST /api/stt/partial dispatches voice.stt.partial_request", async () => {
    dispatched.length = 0
    const r = await request({
      method: "POST",
      port,
      path: `/api/stt/partial?token=${token}`,
      headers: {
        "Content-Type": "application/json",
        Origin: `http://127.0.0.1:${port}`,
      },
      body: JSON.stringify({ sessionId: "s1" }),
    })
    assert.equal(r.status, 200, r.body)
    assert.equal(dispatched.length, 1)
    assert.equal(dispatched[0].type, "voice.stt.partial_request")
    assert.equal(dispatched[0].sessionId, "s1")
    assert.equal(dispatched[0].v, 1)
  })

  test("POST /api/meeting/diarize is gone — overlay auto_diarize denied", async () => {
    dispatched.length = 0
    const r = await request({
      method: "POST",
      port,
      path: `/api/meeting/diarize?token=${token}`,
      headers: {
        "Content-Type": "application/json",
        Origin: `http://127.0.0.1:${port}`,
      },
      body: JSON.stringify({
        id: "mtg_abc",
        mode: "audio_cluster",
        k: 2,
        features: [[1, 0, 0], [0, 1, 0]],
      }),
    })
    assert.equal(r.status, 404, r.body)
    assert.equal(dispatched.length, 0)
  })

  test("POST /api/meeting/end server fills type meeting.end", async () => {
    dispatched.length = 0
    const r = await request({
      method: "POST",
      port,
      path: `/api/meeting/end?token=${token}`,
      headers: {
        "Content-Type": "application/json",
        Origin: `http://127.0.0.1:${port}`,
      },
      body: JSON.stringify({ type: "generate_minutes", id: "m1" }),
    })
    assert.equal(r.status, 200, r.body)
    assert.equal(dispatched.length, 1)
    assert.equal(dispatched[0].type, "meeting.end")
    assert.equal(dispatched[0].v, 1)
    assert.equal(dispatched[0].id, "m1")
  })

  test("POST /api/stt/start with type=generate_minutes still dispatches voice.stt.start", async () => {
    dispatched.length = 0
    const r = await request({
      method: "POST",
      port,
      path: `/api/stt/start?token=${token}`,
      headers: {
        "Content-Type": "application/json",
        Origin: `http://127.0.0.1:${port}`,
      },
      body: JSON.stringify({
        type: "generate_minutes",
        sessionId: "s-min",
        modelId: "medium",
      }),
    })
    assert.equal(r.status, 200, r.body)
    assert.equal(dispatched.length, 1)
    assert.equal(dispatched[0].type, "voice.stt.start")
    assert.equal(dispatched.some((d) => String(d.type).includes("generate_minutes")), false)
  })

  test("POST /api/stt with type=list_tabs in body still cannot set type", async () => {
    dispatched.length = 0
    const start = await request({
      method: "POST",
      port,
      path: `/api/stt/start?token=${token}`,
      headers: {
        "Content-Type": "application/json",
        Origin: `http://127.0.0.1:${port}`,
      },
      body: JSON.stringify({
        type: "list_tabs",
        sessionId: "s-tab",
        modelId: "medium",
      }),
    })
    assert.equal(start.status, 200, start.body)
    assert.equal(dispatched.length, 1)
    assert.equal(dispatched[0].type, "voice.stt.start")
    assert.equal(dispatched.some((d) => d.type === "list_tabs"), false)

    dispatched.length = 0
    const raw = await request({
      method: "POST",
      port,
      path: `/api/stt?token=${token}`,
      headers: {
        "Content-Type": "application/json",
        Origin: `http://127.0.0.1:${port}`,
      },
      body: JSON.stringify({ type: "list_tabs" }),
    })
    assert.notEqual(raw.status, 200)
    assert.equal(dispatched.some((d) => d.type === "list_tabs"), false)
  })

  test("POST unknown path and /api/dispatch are 404", async () => {
    dispatched.length = 0
    const unknown = await request({
      method: "POST",
      port,
      path: `/api/nope?token=${token}`,
      headers: {
        "Content-Type": "application/json",
        Origin: `http://127.0.0.1:${port}`,
      },
      body: JSON.stringify({ type: "list_tabs" }),
    })
    assert.equal(unknown.status, 404)
    const dispatch = await request({
      method: "POST",
      port,
      path: `/api/dispatch?token=${token}`,
      headers: {
        "Content-Type": "application/json",
        Origin: `http://127.0.0.1:${port}`,
      },
      body: JSON.stringify({ type: "voice.stt.start" }),
    })
    assert.equal(dispatch.status, 404)
    assert.equal(dispatched.length, 0)
  })

  test("dispatch allowlist is summoner-safe", () => {
    assert.ok(SUMMONER_WEB_DISPATCH_ALLOW.has("file.upload"))
    assert.ok(SUMMONER_WEB_DISPATCH_ALLOW.has("chat.create"))
    assert.ok(SUMMONER_WEB_DISPATCH_ALLOW.has("chat.regenerate"))
    assert.ok(SUMMONER_WEB_DISPATCH_ALLOW.has("thread.fork"))
    assert.equal(SUMMONER_WEB_DISPATCH_ALLOW.has("config.set"), false)
    assert.equal(SUMMONER_WEB_DISPATCH_ALLOW.has("mcp.add"), false)
    assert.equal(SUMMONER_WEB_DISPATCH_ALLOW.has("security.confirmation.response"), false)
    assert.equal(SUMMONER_WEB_DISPATCH_ALLOW.has("knowledge.import"), false)
    assert.equal(SUMMONER_WEB_DISPATCH_ALLOW.has("knowledge.preview"), false)
    assert.equal(SUMMONER_WEB_DISPATCH_ALLOW.has("knowledge.related"), false)
    assert.equal(SUMMONER_WEB_DISPATCH_ALLOW.has("knowledge.get"), false)
    assert.equal(SUMMONER_WEB_DISPATCH_ALLOW.has("knowledge.update"), false)
    assert.equal(SUMMONER_WEB_DISPATCH_ALLOW.has("knowledge.export"), false)
    assert.equal(SUMMONER_WEB_DISPATCH_ALLOW.has("thread.distill_preview"), false)
    assert.ok(SUMMONER_WEB_DISPATCH_ALLOW.has("knowledge.list"))
    assert.equal(SUMMONER_WEB_DISPATCH_ALLOW.has("voice.stt.start"), true)
    assert.ok(SUMMONER_WEB_DISPATCH_ALLOW.has("voice.stt.chunk"))
    assert.ok(SUMMONER_WEB_DISPATCH_ALLOW.has("voice.stt.end"))
    assert.ok(SUMMONER_WEB_DISPATCH_ALLOW.has("voice.stt.abort"))
    assert.ok(SUMMONER_WEB_DISPATCH_ALLOW.has("voice.stt.partial_request"))
    assert.ok(SUMMONER_WEB_EVENT_ALLOW.has("voice.stt.partial"))
    assert.ok(SUMMONER_WEB_EVENT_ALLOW.has("voice.stt.result"))
    assert.ok(SUMMONER_WEB_EVENT_ALLOW.has("voice.stt.error"))
    assert.equal(SUMMONER_WEB_DISPATCH_ALLOW.has("meeting.start"), true)
    assert.ok(SUMMONER_WEB_DISPATCH_ALLOW.has("meeting.create"))
    assert.ok(SUMMONER_WEB_DISPATCH_ALLOW.has("meeting.end"))
    assert.equal(SUMMONER_WEB_DISPATCH_ALLOW.has("meeting.generate_minutes"), true)
    assert.equal(SUMMONER_WEB_DISPATCH_ALLOW.has("meeting.append_transcript"), true)
    assert.equal(SUMMONER_WEB_DISPATCH_ALLOW.has("meeting.list"), true)
    assert.equal(SUMMONER_WEB_DISPATCH_ALLOW.has("meeting.get"), true)
    assert.equal(SUMMONER_WEB_DISPATCH_ALLOW.has("meeting.auto_diarize"), false)
    assert.equal(SUMMONER_WEB_EVENT_ALLOW.has("meeting.minutes_result"), true)
    assert.equal(SUMMONER_WEB_EVENT_ALLOW.has("meeting.list_result"), true)
    assert.equal(SUMMONER_WEB_EVENT_ALLOW.has("meeting.diarized"), true)
    assert.equal(SUMMONER_WEB_DISPATCH_ALLOW.has("ui.open_sidepanel"), false)
    assert.equal(SUMMONER_WEB_DISPATCH_ALLOW.has("mcp.toggle_server"), false)
    assert.equal(SUMMONER_WEB_EVENT_ALLOW.has("ui.open_sidepanel"), false)
    assert.ok(SUMMONER_WEB_EVENT_ALLOW.has("meeting.started"))
    assert.ok(SUMMONER_WEB_EVENT_ALLOW.has("meeting.ended"))
    assert.ok(SUMMONER_WEB_EVENT_ALLOW.has("meeting.error"))
  })

  test("POST /api/mcp/toggle is 4xx and does not dispatch", async () => {
    dispatched.length = 0
    const r = await request({
      method: "POST",
      port,
      path: `/api/mcp/toggle?token=${token}`,
      headers: {
        "Content-Type": "application/json",
        Origin: `http://127.0.0.1:${port}`,
      },
      body: JSON.stringify({ name: "fs", enabled: false }),
    })
    assert.ok(r.status >= 400 && r.status < 500, `expected 4xx, got ${r.status} ${r.body}`)
    assert.equal(dispatched.some((d) => d.type === "mcp.toggle_server"), false)
  })

  test("GET /api/events without token → 403", async () => {
    const r = await request({ method: "GET", port, path: "/api/events" })
    assert.equal(r.status, 403)
  })

  test("SSE forwards run_active and drops confirmation chrome", async () => {
    assert.equal(SUMMONER_WEB_EVENT_ALLOW.has("error"), true)
    assert.equal(SUMMONER_WEB_EVENT_ALLOW.has("security.confirmation.request"), false)
    assert.equal(SUMMONER_WEB_EVENT_ALLOW.has("overlay.cruise"), true)
    assert.equal(SUMMONER_WEB_EVENT_ALLOW.has("overlay.settings"), true)
    assert.equal(SUMMONER_WEB_EVENT_ALLOW.has("config.updated"), false)
    const buf = await new Promise<string>((resolve, reject) => {
      const req = http.request(
        {
          method: "GET",
          host: "127.0.0.1",
          port,
          path: `/api/events`,
          headers: { Cookie: `cmspark_overlay=${token}` },
        },
        (res) => {
          assert.equal(res.statusCode, 200)
          assert.match(String(res.headers["content-type"] || ""), /text\/event-stream/)
          let acc = ""
          const timer = setTimeout(() => {
            req.destroy()
            reject(new Error("sse timeout: " + acc))
          }, 2000)
          res.on("data", (c) => {
            acc += c.toString()
            if (acc.includes("run_active")) {
              clearTimeout(timer)
              req.destroy()
              resolve(acc)
            }
          })
        },
      )
      req.on("error", (err) => {
        if ((err as NodeJS.ErrnoException).message === "socket hang up") return
      })
      req.end()
      setTimeout(() => {
        assert.equal(
          pushSummonerWebEvent({
            type: "security.confirmation.request",
            toolName: "evaluate",
            summary: "Allow this?",
          }),
          false,
        )
        assert.equal(
          pushSummonerWebEvent({ type: "error", error: "run_active", thread_id: "t1" }),
          true,
        )
      }, 40)
    })
    assert.match(buf, /run_active/)
    assert.doesNotMatch(buf, /security.confirmation.request/)
    assert.doesNotMatch(buf, /Allow this/)
  })

  test("SSE refreshes the narrow conversation settings payload", async () => {
    const buf = await new Promise<string>((resolve, reject) => {
      const req = http.request({ method: "GET", host: "127.0.0.1", port, path: "/api/events", headers: { Cookie: `cmspark_overlay=${token}` } }, (res) => {
        assert.equal(res.statusCode, 200)
        let acc = ""
        const timer = setTimeout(() => { req.destroy(); reject(new Error("settings SSE timeout: " + acc)) }, 2000)
        res.on("data", (chunk) => {
          acc += chunk.toString()
          if (acc.includes("overlay.settings") && acc.includes("conversation_font_size")) {
            clearTimeout(timer); req.destroy(); resolve(acc)
          }
        })
      })
      req.on("error", (error) => { if ((error as NodeJS.ErrnoException).message !== "socket hang up") reject(error) })
      req.end()
      setTimeout(() => {
        assert.equal(pushSummonerWebSettings({ summoner: { send_shortcut: "Cmd+Enter", conversation_font_size: "large", api_key: "must-not-leak" } }), true)
      }, 40)
    })
    assert.match(buf, /"type":"overlay.settings"/)
    assert.match(buf, /"send_shortcut":"Cmd\+Enter"/)
    assert.match(buf, /"conversation_font_size":"large"/)
    assert.doesNotMatch(buf, /must-not-leak|api_key|config_updated|config\.updated/)
  })

  test("requestSummonerWebClose pushes shell.close; hasPage tracks SSE", async () => {
    const buf = await new Promise<string>((resolve, reject) => {
      const req = http.request(
        {
          method: "GET",
          host: "127.0.0.1",
          port,
          path: `/api/events`,
          headers: { Cookie: `cmspark_overlay=${token}` },
        },
        (res) => {
          assert.equal(res.statusCode, 200)
          let acc = ""
          const timer = setTimeout(() => {
            req.destroy()
            reject(new Error("sse close timeout: " + acc))
          }, 2000)
          res.on("data", (c) => {
            acc += c.toString()
            if (acc.includes("shell.close")) {
              clearTimeout(timer)
              req.destroy()
              resolve(acc)
            }
          })
        },
      )
      req.on("error", (err) => {
        if ((err as NodeJS.ErrnoException).message === "socket hang up") return
      })
      req.end()
      setTimeout(() => {
        assert.equal(summonerWebHasPage(), true)
        assert.equal(revealSummonerMeeting(), true)
        assert.equal(requestSummonerWebClose(), true)
      }, 40)
    })
    assert.match(buf, /shell\.meeting/)
    assert.equal(SUMMONER_WEB_EVENT_ALLOW.has("shell.meeting"), false)
    assert.match(buf, /shell\.close/)
    assert.equal(SUMMONER_WEB_EVENT_ALLOW.has("shell.close"), false)
  })

  test("POST /api/operate without opener is 503 请点工具栏 C", async () => {
    attachCalls.length = 0
    const r = await request({
      method: "POST",
      port,
      path: `/api/operate?token=${token}`,
      headers: {
        "Content-Type": "application/json",
        Origin: `http://127.0.0.1:${port}`,
      },
    })
    assert.equal(r.status, 503, r.body)
    const data = JSON.parse(r.body)
    assert.equal(data.type, "error")
    assert.equal(data.error, "请点工具栏 C")
    assert.equal(data.error_code, "OPERATE_SIDEPANEL_UNAVAILABLE")
    assert.doesNotMatch(r.body, /ui\.open_sidepanel/)
    assert.doesNotMatch(r.body, /允许/)
    assert.deepEqual(attachCalls, [{ foreground: true }])
  })

  test("#477 browser status requires authentication and follows the real peer predicate", async () => {
    let connected = false
    await startSummonerWebServer({ preferredPort: 23510,
      dispatch: async () => ({ type: "ok" }), hasExtensionPeer: () => connected })
    const denied = await request({ method: "GET", port, path: "/api/browser-status" })
    assert.equal(denied.status, 403)
    for (const value of [false, true, false]) {
      connected = value
      const r = await request({ method: "GET", port, path: `/api/browser-status?token=${token}` })
      assert.equal(r.status, 200)
      assert.deepEqual(JSON.parse(r.body), { connected: value })
    }
  })

  test("POST /api/operate no extension peer is 503 not ok", async () => {
    attachCalls.length = 0
    let opened = 0
    await startSummonerWebServer({
      preferredPort: 23510,
      attachChrome: (opts) => {
        attachCalls.push({ foreground: opts?.foreground })
        return "attached"
      },
      dispatch: async (msg) => ({ type: "ok", echo: msg.type }),
      requestOpenSidePanel: async () => {
        opened += 1
        return {}
      },
      hasExtensionPeer: () => false,
    })
    const r = await request({
      method: "POST",
      port,
      path: `/api/operate?token=${token}`,
      headers: {
        "Content-Type": "application/json",
        Origin: `http://127.0.0.1:${port}`,
      },
    })
    assert.equal(r.status, 503, r.body)
    const data = JSON.parse(r.body)
    assert.notEqual(data.type, "ok")
    assert.equal(data.error, "请点工具栏 C")
    assert.equal(data.error_code, "OPERATE_SIDEPANEL_UNAVAILABLE")
    assert.equal(opened, 0)
    assert.deepEqual(attachCalls, [{ foreground: true }])
  })

  test("POST /api/operate sendAppRequest reject maps to 请点工具栏 C", async () => {
    attachCalls.length = 0
    await startSummonerWebServer({
      preferredPort: 23510,
      attachChrome: (opts) => {
        attachCalls.push({ foreground: opts?.foreground })
        return "attached"
      },
      dispatch: async (msg) => ({ type: "ok", echo: msg.type }),
      requestOpenSidePanel: async () => {
        throw new Error("side panel refused")
      },
      hasExtensionPeer: () => true,
    })
    const r = await request({
      method: "POST",
      port,
      path: `/api/operate?token=${token}`,
      headers: {
        "Content-Type": "application/json",
        Origin: `http://127.0.0.1:${port}`,
      },
    })
    assert.equal(r.status, 503, r.body)
    const data = JSON.parse(r.body)
    assert.equal(data.error, "请点工具栏 C")
    assert.equal(data.error_code, "OPERATE_SIDEPANEL_UNAVAILABLE")
    assert.doesNotMatch(r.body, /ui\.open_sidepanel/)
  })

  test("POST /api/operate rebind opener succeeds after attachChrome foreground", async () => {
    attachCalls.length = 0
    let opened = 0
    await startSummonerWebServer({
      preferredPort: 23510,
      attachChrome: (opts) => {
        attachCalls.push({ foreground: opts?.foreground })
        return "attached"
      },
      dispatch: async (msg) => ({ type: "ok", echo: msg.type }),
      requestOpenSidePanel: async () => {
        opened += 1
        return {}
      },
      hasExtensionPeer: () => true,
    })
    const r = await request({
      method: "POST",
      port,
      path: `/api/operate?token=${token}`,
      headers: {
        "Content-Type": "application/json",
        Origin: `http://127.0.0.1:${port}`,
      },
    })
    assert.equal(r.status, 200, r.body)
    const data = JSON.parse(r.body)
    assert.equal(data.type, "ok")
    assert.equal(data.message, "attached")
    assert.equal(opened, 1)
    assert.deepEqual(attachCalls, [{ foreground: true }])
    assert.doesNotMatch(r.body, /ui\.open_sidepanel/)
  })

  test("hideSummonerWebShell invokes onShellClosed; twice is safe", async () => {
    let n = 0
    await startSummonerWebServer({
      preferredPort: 23510,
      dispatch: async (msg) => ({ type: "ok", echo: msg.type }),
      onShellClosed: () => {
        n += 1
      },
    })
    hideSummonerWebShell()
    hideSummonerWebShell()
    assert.ok(n >= 1, "hide must invoke onShellClosed")
    assert.ok(n <= 2, "hide twice must not storm closed")
  })

  test("last SSE client close invokes onShellClosed after reconnect grace", async () => {
    let n = 0
    await startSummonerWebServer({
      preferredPort: 23510,
      dispatch: async (msg) => ({ type: "ok", echo: msg.type }),
      onShellClosed: () => {
        n += 1
      },
    })
    __testSetOverlaySseReconnectGraceMs(60)
    try {
      await new Promise<void>((resolve, reject) => {
        const req = http.request(
          {
            method: "GET",
            host: "127.0.0.1",
            port,
            path: `/api/events`,
            headers: { Cookie: `cmspark_overlay=${token}` },
          },
          (res) => {
            assert.equal(res.statusCode, 200)
            res.resume()
            setTimeout(() => req.destroy(), 40)
          },
        )
        req.on("error", () => {})
        req.end()
        const started = Date.now()
        const tick = () => {
          if (n >= 1) return resolve()
          if (Date.now() - started > 2000) {
            return reject(new Error("last SSE close did not invoke onShellClosed"))
          }
          setTimeout(tick, 20)
        }
        setTimeout(tick, 80)
      })
      assert.ok(n >= 1)
    } finally {
      __testSetOverlaySseReconnectGraceMs(8000)
    }
  })

  test("last SSE close during overlay launch grace does not invoke onShellClosed", async () => {
    let n = 0
    await startSummonerWebServer({
      preferredPort: 23510,
      dispatch: async (msg) => ({ type: "ok", echo: msg.type }),
      onShellClosed: () => {
        n += 1
      },
    })
    const tmp = path.join(path.resolve("/tmp"), "cmspark-overlay-a2-grace")
    const opened = await openLoopbackPage(`http://127.0.0.1:${port}/`, {
      spawn: () => ({ unref() {} }),
      browserPath: "/usr/bin/true",
      userDataDir: tmp,
    })
    assert.equal(opened, true)
    await new Promise<void>((resolve) => {
      const req = http.request(
        {
          method: "GET",
          host: "127.0.0.1",
          port,
          path: `/api/events`,
          headers: { Cookie: `cmspark_overlay=${token}` },
        },
        (res) => {
          assert.equal(res.statusCode, 200)
          res.resume()
          setTimeout(() => req.destroy(), 40)
        },
      )
      req.on("error", () => {})
      req.on("close", () => setTimeout(resolve, 40))
      req.end()
    })
    assert.equal(n, 0, "launch grace must not treat last SSE drop as closed")
    hideSummonerWebShell()
    assert.ok(n >= 1, "explicit hide still closes after grace skip")
  })

  test("last SSE close during grace schedules onShellClosed after grace if still empty", async () => {
    let n = 0
    await startSummonerWebServer({
      preferredPort: 23510,
      dispatch: async (msg) => ({ type: "ok", echo: msg.type }),
      onShellClosed: () => {
        n += 1
      },
    })
    __testSetOverlayLaunchGraceMs(60)
    try {
      const tmp = path.join(path.resolve("/tmp"), "cmspark-overlay-a2-grace-defer")
      const opened = await openLoopbackPage(`http://127.0.0.1:${port}/`, {
        spawn: () => ({ unref() {} }),
        browserPath: "/usr/bin/true",
        userDataDir: tmp,
      })
      assert.equal(opened, true)
      await new Promise<void>((resolve) => {
        const req = http.request(
          {
            method: "GET",
            host: "127.0.0.1",
            port,
            path: `/api/events`,
          headers: { Cookie: `cmspark_overlay=${token}` },
          },
          (res) => {
            assert.equal(res.statusCode, 200)
            res.resume()
            req.destroy()
          },
        )
        req.on("error", () => {})
        req.on("close", () => setTimeout(resolve, 5))
        req.end()
      })
      assert.equal(n, 0, "spawn-flicker guard: must not close immediately during grace")
      const deadline = Date.now() + 400
      while (n < 1 && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 15))
      }
      assert.ok(n >= 1, "after launch grace with no SSE clients, last-SSE must still close")
    } finally {
      __testSetOverlayLaunchGraceMs(2000)
    }
  })

  test("hide aborts overlay STT and ends overlay meeting without pagehide", async () => {
    const seen: Record<string, unknown>[] = []
    await startSummonerWebServer({
      preferredPort: 23510,
      dispatch: async (msg) => {
        seen.push(msg)
        if (msg.type === "meeting.start") {
          return { type: "meeting.started", v: 1, meeting: { id: "mtg_hide_a2" } }
        }
        return { type: "ok", echo: msg.type }
      },
    })
    const stt = await request({
      method: "POST",
      port,
      path: `/api/stt/start?token=${token}`,
      headers: {
        "Content-Type": "application/json",
        Origin: `http://127.0.0.1:${port}`,
      },
      body: JSON.stringify({ sessionId: "ov-stt-hide", modelId: "medium" }),
    })
    assert.equal(stt.status, 200, stt.body)
    const meet = await request({
      method: "POST",
      port,
      path: `/api/meeting/start?token=${token}`,
      headers: {
        "Content-Type": "application/json",
        Origin: `http://127.0.0.1:${port}`,
      },
      body: JSON.stringify({ title: "hide-meet" }),
    })
    assert.equal(meet.status, 200, meet.body)
    seen.length = 0
    hideSummonerWebShell()
    const deadline = Date.now() + 500
    while (Date.now() < deadline) {
      if (
        seen.some((m) => m.type === "voice.stt.abort") &&
        seen.some((m) => m.type === "meeting.end")
      ) {
        break
      }
      await new Promise((r) => setTimeout(r, 10))
    }
    const abort = seen.find((m) => m.type === "voice.stt.abort")
    const ended = seen.find((m) => m.type === "meeting.end")
    assert.ok(abort, `hide must dispatch voice.stt.abort, got ${seen.map((m) => m.type)}`)
    assert.equal(abort?.sessionId, "ov-stt-hide")
    assert.ok(ended, `hide must dispatch meeting.end, got ${seen.map((m) => m.type)}`)
    assert.equal(ended?.id, "mtg_hide_a2")
    const abortN = seen.filter((m) => m.type === "voice.stt.abort").length
    const endN = seen.filter((m) => m.type === "meeting.end").length
    hideSummonerWebShell()
    await new Promise((r) => setTimeout(r, 40))
    assert.equal(
      seen.filter((m) => m.type === "voice.stt.abort").length,
      abortN,
      "second hide must not abort STT again",
    )
    assert.equal(
      seen.filter((m) => m.type === "meeting.end").length,
      endN,
      "second hide must not end meeting again",
    )
  })

  test("#482 STT tracker is cleanup state: JSON errors clear it, thrown end retains fallback abort", async () => {
    for (const mode of ["json-error", "throw"] as const) {
      const seen: Record<string, unknown>[] = []
      await startSummonerWebServer({
        preferredPort: 23510,
        dispatch: async (msg) => {
          seen.push(msg)
          if (msg.type === "voice.stt.end") {
            if (mode === "throw") throw new Error("synthetic transport timeout")
            return { type: "voice.stt.error", sessionId: msg.sessionId, code: "session_unknown", message: "no matching session" }
          }
          return { type: "ok" }
        },
      })
      const post = (route: string, body: Record<string, unknown>) => request({
        method: "POST", port, path: `${route}?token=${token}`,
        headers: { "Content-Type": "application/json", Origin: `http://127.0.0.1:${port}` },
        body: JSON.stringify(body),
      })
      await post("/api/stt/start", { sessionId: "cleanup-old", modelId: "medium" })
      const ended = await post("/api/stt/end", { sessionId: "cleanup-old", totalSeq: 0 })
      assert.equal(ended.status, mode === "throw" ? 500 : 200)
      hideSummonerWebShell()
      await Promise.resolve()
      assert.equal(seen.filter((m) => m.type === "voice.stt.abort" && m.sessionId === "cleanup-old").length, mode === "throw" ? 1 : 0)
      // The tracker never gates a subsequent start; it adopts the new cleanup target.
      assert.equal((await post("/api/stt/start", { sessionId: "cleanup-new", modelId: "medium" })).status, 200)
      hideSummonerWebShell()
      await Promise.resolve()
      assert.equal(seen.filter((m) => m.type === "voice.stt.abort" && m.sessionId === "cleanup-new").length, 1)
    }
  })

  test("SSE reconnect during grace cancels the pending shell close", async () => {
    let n = 0
    await startSummonerWebServer({
      preferredPort: 23510,
      dispatch: async (msg) => ({ type: "ok", echo: msg.type }),
      onShellClosed: () => {
        n += 1
      },
    })
    const openSse = (): Promise<http.ClientRequest> =>
      new Promise((resolve, reject) => {
        const req = http.request(
          {
            method: "GET",
            host: "127.0.0.1",
            port,
            path: `/api/events`,
            headers: { Cookie: `cmspark_overlay=${token}` },
          },
          (res) => {
            if (res.statusCode !== 200) {
              reject(new Error(`sse status ${res.statusCode}`))
              return
            }
            res.resume()
            resolve(req)
          },
        )
        req.on("error", () => {})
        req.end()
      })
    __testSetOverlaySseReconnectGraceMs(400)
    try {
      const first = await openSse()
      first.destroy()
      await new Promise((r) => setTimeout(r, 120))
      assert.equal(n, 0, "transient SSE drop must not kill the shell")
      const second = await openSse() // reconnect inside the grace window
      await new Promise((r) => setTimeout(r, 600))
      assert.equal(n, 0, "reconnect within grace must cancel the pending close")
      second.destroy()
      const deadline = Date.now() + 1500
      while (n < 1 && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 15))
      }
      assert.ok(n >= 1, "grace expiry with no clients must still close")
    } finally {
      __testSetOverlaySseReconnectGraceMs(8000)
    }
  })

  test("hide with a live SSE client defers onShellClosed until the SSE drops", async () => {
    let n = 0
    await startSummonerWebServer({
      preferredPort: 23510,
      dispatch: async (msg) => ({ type: "ok", echo: msg.type }),
      onShellClosed: () => {
        n += 1
      },
    })
    const req = await new Promise<http.ClientRequest>((resolve, reject) => {
      const r = http.request(
        {
          method: "GET",
          host: "127.0.0.1",
          port,
          path: `/api/events`,
          headers: { Cookie: `cmspark_overlay=${token}` },
        },
        (res) => {
          if (res.statusCode !== 200) {
            reject(new Error(`sse status ${res.statusCode}`))
            return
          }
          res.resume()
          resolve(r)
        },
      )
      r.on("error", () => {})
      r.end()
    })
    hideSummonerWebShell()
    assert.equal(n, 0, "hide must not release leases synchronously while the page lives")
    req.destroy()
    const deadline = Date.now() + 2500
    while (n < 1 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 15))
    }
    assert.ok(n >= 1, "SSE drop after hide must release within the close-request grace")
  })

  test("openLoopbackPage saves the spawned pid; win32 hide terminates it", async () => {
    let spawned: import("node:child_process").ChildProcess | undefined
    const tmp = path.join(path.resolve("/tmp"), "cmspark-overlay-win32-kill")
    const opened = await openLoopbackPage(`http://127.0.0.1:${port}/`, {
      platform: "win32",
      browserPath: "C:\\fake\\chrome.exe",
      userDataDir: tmp,
      spawn: () => {
        const c = child_process.spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], {
          detached: true,
          stdio: "ignore",
          windowsHide: true,
        })
        spawned = c
        return c
      },
    })
    assert.equal(opened, true)
    assert.ok(spawned, "spawn must be called")
    const kid = spawned
    assert.ok(typeof kid.pid === "number" && kid.pid > 0)
    let exited = false
    kid.on("exit", () => {
      exited = true
    })
    hideSummonerWebShell()
    const deadline = Date.now() + 3000
    while (!exited && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 20))
    }
    if (!exited) kid.kill("SIGKILL")
    assert.ok(exited, "win32 hide must process.kill the saved overlay pid")
  })

  after(() => {
    stopSummonerWebServer()
  })
})

test("summonerWebEventStatus maps router OVERLAY_STANDBY and claim mismatch", () => {
  assert.equal(
    summonerWebEventStatus({
      type: "chat.error",
      error: "OVERLAY_STANDBY: composer is on the other surface",
      data: { error_code: "OVERLAY_STANDBY", holder: "panel" },
    }),
    "侧栏占用了输入",
  )
  assert.equal(
    summonerWebEventStatus({
      type: "composer.lease.error",
      error: "LEASE_REV_MISMATCH",
      error_code: "LEASE_REV_MISMATCH",
    }),
    "侧栏占用了输入",
  )
  assert.equal(
    summonerWebEventStatus({ type: "error", error: "run_active" }),
    "本轮还在跑 · 回车纠偏或排队",
  )
})

test("WS origin allowlist is not weakened for loopback HTML", () => {
  assert.equal(isAllowedWsOrigin("http://127.0.0.1:23403"), false)
  assert.equal(isAllowedWsOrigin("http://localhost:23403"), false)
  assert.equal(isAllowedWsOrigin("cmspark-tray://local"), true)
})

test("summoner ACL allows file.upload after HTML client exists", async () => {
  const { assertSummonerAllowed } = await import("../src/ws/summoner-acl")
  assert.equal(assertSummonerAllowed("summoner", "file.upload").ok, true)
  assert.equal(assertSummonerAllowed("summoner", "mcp.add").ok, false)
  assert.equal(assertSummonerAllowed("summoner", "knowledge.related").ok, false)
  assert.equal(assertSummonerAllowed("summoner", "thread.distill_preview").ok, false)
  assert.equal(assertSummonerAllowed("summoner", "knowledge.import").ok, false)
  for (const t of SUMMONER_WEB_DISPATCH_ALLOW) {
    assert.equal(assertSummonerAllowed("summoner", t).ok, true, t)
  }
})

test("systray2 and readline expose 召唤器 menu and openSummoner emits summoner", () => {
  const systray = fs.readFileSync(srcFile("tray", "systray2-bridge.ts"), "utf8")
  const readline = fs.readFileSync(srcFile("tray", "readline-tray.ts"), "utf8")
  const adapter = fs.readFileSync(srcFile("tray", "tray-adapter.ts"), "utf8")
  assert.match(adapter, /"summoner"/)
  assert.match(systray, /快速对话/)
  assert.match(systray, /type:\s*"summoner"/)
  assert.match(systray, /openSummoner[\s\S]{0,400}type:\s*"summoner"/)
  assert.match(readline, /快速对话/)
  assert.doesNotMatch(systray, /跨平台召唤窗开发中/)
})

test("menu-bar-agent opens summoner-web from summoner action", () => {
  const src = fs.readFileSync(srcFile("menu-bar-agent.ts"), "utf8")
  assert.match(src, /startSummonerWebServer/)
  assert.match(src, /case "summoner"/)
  assert.match(src, /case "summoner-toggle"/)
  assert.match(src, /toggleSummonerWebShell/)
  assert.match(src, /surface:\s*"summoner"/)
  assert.match(src, /pushSummonerWebEvent/)
  assert.match(src, /pushSummonerWebSettings\(msg\.config\)/)
  assert.match(src, /pushSummonerSettings\(msg\.config\)/)
})

test("hideSummonerWebShell and last SSE close share onShellClosed", () => {
  const src = fs.readFileSync(srcFile("summoner-web.ts"), "utf8")
  assert.match(src, /onShellClosed/)
  const hideStart = src.indexOf("export function hideSummonerWebShell")
  assert.ok(hideStart >= 0, "hideSummonerWebShell missing")
  const hide = src.slice(hideStart, hideStart + 400)
  assert.match(hide, /[Oo]nShellClosed/)
  const sseClose = src.slice(src.indexOf('req.on("close"'), src.indexOf('req.on("close"') + 350)
  assert.match(sseClose, /sseClients\.delete/)
  assert.match(sseClose, /onShellClosed|invokeOnShellClosed|size === 0/)
})

test("last SSE close defers onShellClosed behind a reconnect grace", () => {
  const src = fs.readFileSync(srcFile("summoner-web.ts"), "utf8")
  assert.match(src, /OVERLAY_SSE_RECONNECT_GRACE_MS_DEFAULT = 8000/)
  const closeStart = src.indexOf('req.on("close"')
  assert.ok(closeStart >= 0)
  const close = src.slice(closeStart, closeStart + 400)
  assert.match(close, /scheduleOnShellClosed/)
  assert.doesNotMatch(close, /^\s+invokeOnShellClosed\(\)/m)
})

test("win32 hide kills the saved overlay pid instead of ps; kill is fault-tolerant", () => {
  const src = fs.readFileSync(srcFile("summoner-web.ts"), "utf8")
  assert.match(src, /plan\.kind === "app-window" && typeof child\.pid === "number" && child\.pid > 0 \? child\.pid : 0/)
  const killStart = src.indexOf("function killOverlayShellPid")
  assert.ok(killStart >= 0, "killOverlayShellPid missing")
  const kill = src.slice(killStart, killStart + 400)
  assert.match(kill, /overlayShellPid = 0/)
  assert.match(kill, /process\.kill\(pid\)/)
  assert.match(kill, /catch/)
  const hideStart = src.indexOf("export function hideSummonerWebShell")
  assert.ok(hideStart >= 0)
  const hide = src.slice(hideStart, hideStart + 600)
  assert.match(hide, /win32/)
  assert.match(hide, /closeOverlayChrome/)
})

test("#230 overlay-acl：HTML 技能列表只读；知识挂载仍非 replace-all", () => {
  const src = fs.readFileSync(srcFile("summoner-web.ts"), "utf8")
  // 浮窗不再挂/摘技能：页面没有 toggle 调用，也不派发管理方法，只留侧栏指引。
  assert.doesNotMatch(src, /skill_name:s\.name,on:!on/)
  assert.doesNotMatch(src, /skill\.activate/)
  assert.doesNotMatch(src, /skill\.deactivate/)
  assert.match(src, /输入 \/技能名 可把该技能挂到当前对话/)
  assert.match(src, /停用请在侧栏技能列表取消勾选/)
  assert.doesNotMatch(src, /启用或停用/)
  // B4：被拒管理动作按 SUMMONER_ACL 显示侧栏引导——服务返回的 error 字段本身就是
  // 用户可读文本（旧缓存页面没有 api() 映射，渲染的就是 d.error）。
  assert.match(src, /error_code==="SUMMONER_ACL"/)
  assert.match(src, /请在侧栏操作/)
  assert.match(src, /error: "请在侧栏操作", error_code: "SUMMONER_ACL"/)
  assert.match(src, /\/api\/skills\/toggle/)
  // 知识挂载语义不变：逐项增删，不是整表替换。
  assert.match(src, /ids:next/)
  assert.doesNotMatch(src, /ids:\[id\]/)
})

test("HTML empty uses ChatShell NO-PAGE title", () => {
  const html = fs.readFileSync(srcFile("summoner-web.ts"), "utf8")
  assert.match(html, /CHAT_SHELL_TITLE_NONE/)
  assert.doesNotMatch(html, /要对这页做什么/)
  assert.doesNotMatch(html, /当前页：/)
  assert.doesNotMatch(html, /正在看/)
  assert.doesNotMatch(html, /正在分享/)
  assert.match(html, /SUMMONER_ATTACH_FOOTNOTE/)
  assert.match(html, /SUMMONER_OPEN_CONFIRM/)
})

test("HTML default expands the face (not 120px bar)", () => {
  const html = fs.readFileSync(srcFile("summoner-web.ts"), "utf8")
  assert.match(html, /setExpanded\(true\)/)
  assert.doesNotMatch(html, /placeWindow\(false\);/)
})

test("#477 MCP rail is visible and remains read-only", () => {
  const html = fs.readFileSync(srcFile("summoner-web.ts"), "utf8")
  assert.doesNotMatch(html, /data-sec="mcp"[^>]*\bhidden\b|hidden[^>]*data-sec="mcp"/)
  assert.doesNotMatch(html, /mcp\.toggle_server/)
})

test("HTML mcp.toggle does not ride tray companionClient", () => {
  const src = fs.readFileSync(srcFile("menu-bar-agent.ts"), "utf8")
  assert.doesNotMatch(src, /type === "mcp\.toggle_server" && companionClient/)
})

test("quick chat regeneration streams while abort waits for its bounded router reply", () => {
  const src = fs.readFileSync(srcFile("menu-bar-agent.ts"), "utf8")
  const start = src.indexOf("function dispatchSummonerWeb(")
  const end = src.indexOf("function reportOverlayShellUnavailable", start)
  assert.ok(start >= 0 && end > start)
  const body = src.slice(start, end)
  assert.match(body, /type === "chat\.regenerate"/)
  const branch = body.slice(body.indexOf('type === "chat.create"'), body.indexOf("const timeout ="))
  assert.match(branch, /type === "chat\.regenerate"[\s\S]*sendAppMessage\(type, params\)/)
  assert.doesNotMatch(branch, /type === "chat\.abort"/)
  assert.doesNotMatch(branch, /sendAppRequest\(type, params/)
  assert.match(body, /return client\.sendAppRequest\(type, params, timeout\)/)
})

test("quick chat receipts correlate chat, steering and file sends without accepting arbitrary RPC IDs", async () => {
  const seen: Record<string, unknown>[] = []
  const { port, token } = await startSummonerWebServer({ dispatch: async msg => { seen.push(msg); return { type: "accepted" } } })
  try {
    const id = "quick-8cff4381-2161-4823-a860-122fd5ba3e2c"
    for (const [route, body] of [["chat", {message:"# 标题"}], ["chat", {mode:"steer",message:"继续"}], ["files", {files:[]}]] as const) {
      await request({ method:"POST", port, path:"/api/"+route+"?token="+token, body:JSON.stringify({...body,thread_id:"t",submission_id:id}) })
    }
    assert.deepEqual(seen.map(m => [m.type,m.id,m.clientMessageId ?? m.client_message_id]), [
      ["chat.create",id,id], ["chat.steer",id,id], ["file.upload",id,id],
    ])
    await request({method:"POST",port,path:"/api/chat?token="+token,body:JSON.stringify({thread_id:"t",message:"text",submission_id:"tray-1"})})
    assert.equal(seen.at(-1)?.id, undefined)
  } finally { stopSummonerWebServer() }
})

// Input is the actual production broadcast serializer's output, with deliberately
// rich metadata; the overlay response must not retain unused sensitive fields.
test("#477 MCP read projection drops config, headers/env names and tool definitions", async () => {
  const { redactMcpServersForBroadcast } = await import("../src/message-router/handlers/mcp")
  const servers = redactMcpServersForBroadcast([{ name: "fixture", connection: { status: "connected" },
    config: { env: { TOKEN: "test-only" }, headers: { Authorization: "test-only" } }, tools: [{ name: "unused" }] }])
  const result = projectSummonerMcpList({ type: "mcp.list", servers })
  assert.deepEqual(result, { type: "mcp.list", servers: [{ name: "fixture", connection: { status: "connected" } }] })
  for (const field of ["config", "TOKEN", "Authorization", "tools", "test-only"]) assert.equal(JSON.stringify(result).includes(field), false)
  assert.deepEqual(projectSummonerMcpList({ type: "error", error: "offline", config: "private" }), { type: "error", error: "offline" })
})
