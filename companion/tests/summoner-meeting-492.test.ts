import "./meeting-test-data-dir"
import test from "node:test"
import assert from "node:assert/strict"
import vm from "node:vm"
import fs from "node:fs"
import path from "node:path"
import AdmZip from "adm-zip"
import { DATA_DIR } from "../src/config"
import { startSummonerWebServer, stopSummonerWebServer, SUMMONER_WEB_DISPATCH_ALLOW } from "../src/summoner-web"
import { assertSummonerAllowed } from "../src/ws/summoner-acl"
import { ComposerLeaseRegistry, gateChatCreateOnLease, handleComposerLeaseFamily } from "../src/ws/composer-lease"
import { handleMeetingMessage } from "../src/meeting/meeting-handlers"
import { MEETING_MINUTES_TIMEOUT_MS } from "../src/meeting/minutes-prompt"
import { deleteMeeting, loadMeeting } from "../src/meeting/meeting-store"
import { writeMeetingVisualEvidence } from "../src/meeting/meeting-visual-store"
import { SUMMONER_MEETING_WORKFLOW_JS } from "../src/summoner/meeting-workflow"
import { handleUiOpenSidepanel, handleUiOpenSidepanelResult } from "../src/message-router/handlers/ui-open-sidepanel"

function workflowContext(api: (path: string, options?: any) => Promise<any>, fastTimers = false) {
  const elements = new Map<string, any>()
  const element = () => ({ value: "", textContent: "", hidden: false, innerHTML: "", appendChild() {} })
  const context = vm.createContext({
    $: (id: string) => { if (!elements.has(id)) elements.set(id, element()); return elements.get(id) },
    document: { createElement: element }, api, AbortController,
    setTimeout: fastTimers ? (callback: () => void) => setTimeout(callback, 5) : setTimeout,
    clearTimeout, setStatus() {},
  })
  vm.runInContext(SUMMONER_MEETING_WORKFLOW_JS, context)
  return context
}

test("opening meeting records leaves the side panel composer available until returning to chat", async () => {
  const leases = new ComposerLeaseRegistry()
  const threadId = "recent-thread"
  const calls: string[] = []
  const { port, token } = await startSummonerWebServer({
    preferredPort: 23584,
    dispatch: async msg => {
      assert.ok(typeof msg.type === "string")
      calls.push(msg.type)
      if (msg.type === "thread.list") return { threads: [{ id: threadId, title: "Recent thread" }] }
      if (msg.type === "meeting.list") return { meetings: [] }
      if (msg.type === "thread.select") return { messages: [] }
      const reply = handleComposerLeaseFamily(msg.type, msg, leases, "summoner")
      assert.ok(reply, `unexpected request: ${msg.type}`)
      return reply
    },
  })
  const origin = `http://127.0.0.1:${port}`
  try {
    const html = await (await fetch(origin)).text()
    const script = html.match(/<script[^>]*>([\s\S]*?)<\/script>/)?.[1]
    assert.ok(script)
    type Child = { className: string; textContent: string; dataset: Record<string, string>; children: Child[]; onclick?: () => void }
    const element = (value = "") => ({
      value, hidden: true, textContent: "", className: "", dataset: {}, style: { setProperty() {} },
      children: [] as Child[],
      get childElementCount() { return this.children.length },
      append(...nodes: Child[]) { this.children.push(...nodes) },
      appendChild(node: Child) { this.append(node); return node },
      replaceChildren(...nodes: Child[]) { this.children = nodes },
      set innerHTML(_html: string) { this.replaceChildren() },
      classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
      add() {}, addEventListener() {}, focus() {},
      cloneNode() { return element(value) },
      parentNode: { parentNode: { appendChild() {} } },
      setAttribute() {}, removeAttribute() {}, querySelector: (selector: string) => selector.startsWith("[data-") ? element() : null, querySelectorAll: () => [],
      onclick: undefined as (() => void) | undefined,
    })
    const elements = new Map<string, ReturnType<typeof element>>()
    const get = (id: string) => {
      if (!elements.has(id)) elements.set(id, element(id === "projectFilter" ? "*" : ""))
      return elements.get(id)!
    }
    const pending: Promise<unknown>[] = []
    const request = (route: string, options: RequestInit) => {
      const headers = { ...options.headers, Origin: origin, Cookie: "cmspark_overlay=" + token }
      const response = fetch(origin + route, { ...options, headers }).then(async reply => {
        const body = await reply.text()
        return { text: () => Promise.resolve(body) }
      })
      pending.push(response)
      return response
    }
    const settle = async () => {
      while (pending.length) {
        await Promise.all(pending.splice(0))
        await new Promise(resolve => setImmediate(resolve))
      }
      assert.equal(get("status").textContent, "")
    }
    const document = { getElementById: get, createElement: () => element(), addEventListener() {}, querySelectorAll: () => [] }
    vm.runInNewContext(script, {
      document,
      window: {
        document,
        matchMedia: () => ({ matches: false }), addEventListener() {},
      },
      location: { hash: "#meeting", search: "" },
      navigator: {}, Option: class {}, EventSource: class {}, fetch: request,
      setTimeout, clearTimeout, setInterval, clearInterval,
    })
    await settle()
    assert.equal(get("meetingDesk").hidden, false)
    assert.ok(calls.includes("meeting.list"))
    assert.equal(gateChatCreateOnLease(threadId, "tray", leases), null)
    assert.ok(!calls.includes("composer.lease.claim"))

    assert.ok(get("meetingBack").onclick)
    get("meetingBack").onclick!()
    await settle()
    assert.equal(get("meetingDesk").hidden, true)
    assert.equal(leases.get(threadId).holder, "overlay")
    assert.equal(calls.filter(type => type === "composer.lease.claim").length, 1)

    const history = get("threads").children
    assert.ok(!history.some(node => node.className === "resource-note"))
    const rows = history.filter(node => node.className === "trow")
    assert.equal(rows.length, 1)
    const [select, actions] = rows[0].children
    assert.equal(typeof select.onclick, "function")
    const [more, tools] = actions.children
    assert.equal(more.dataset.threadId, threadId)
    assert.deepEqual(tools.children.map(button => button.textContent), ["分类", "重命名", "移到回收站"])
    assert.ok(tools.children.every(button => typeof button.onclick === "function"))
  } finally {
    await stopSummonerWebServer()
  }
})

test("Mini opens a saved meeting only after the authenticated request and exact workbench receipt", async () => {
  const id = "mtg_history_955"
  const frames: Record<string, unknown>[] = []
  let reportedMeeting: string | undefined = id
  let connected = true
  const { port, token } = await startSummonerWebServer({
    preferredPort: 23583, dispatch: async () => { throw new Error("editing is not dispatched on the Mini surface") },
    hasExtensionPeer: () => connected,
    requestOpenSidePanel: async meetingId => {
      const result = await handleUiOpenSidepanel({ destination: "mini_meeting", meeting_id: meetingId }, {
        surface: "tray", origin: "cmspark-tray://local", broadcast: () => assert.fail("only the selected extension receives this request"),
        miniPanel: () => ({ id: "owner", send: frame => {
          frames.push(frame)
          handleUiOpenSidepanelResult({ id: frame.id, ok: true, destination: "mini_meeting",
            meeting_opened: true, meeting_id: reportedMeeting }, { surface: "panel", panelId: "owner" })
        } }),
      })
      return { meetingOpened: result.type === "ui.open_sidepanel.opened" && result.destination === "mini_meeting" }
    },
  })
  const origin = `http://127.0.0.1:${port}`
  const open = (owner: string, authenticated = true) => fetch(origin + "/api/meeting/open-workbench", {
    method: "POST", headers: { Origin: origin, "Content-Type": "application/json", ...(authenticated ? { Cookie: "cmspark_overlay=" + token } : {}) },
    body: JSON.stringify({ id: owner }),
  })
  try {
    assert.equal((await open(id, false)).status, 403)
    assert.equal((await open("../other")).status, 400)
    connected = false
    assert.equal((await open(id)).status, 503)
    assert.equal(frames.length, 0)
    connected = true
    for (reportedMeeting of [undefined, "mtg_someone_else", id]) {
      const response = await open(id)
      assert.equal(response.status, reportedMeeting === id ? 200 : 503)
      assert.equal(frames.at(-1)?.meeting_id, id)
    }
  } finally { await stopSummonerWebServer() }
})

test("#492 native retry reconciles real stored transcripts after failed write or lost ACK", async () => {
  const origin = { origin: "cmspark-tray://local", surface: "summoner" }
  for (const lostAck of [false, true]) {
    const created = await handleMeetingMessage({ type: "meeting.create", title: "Retry fixture" }, origin)
    const id = created.meeting.id
    let appendAttempts = 0
    const context = workflowContext(async (url, options) => {
      assert.equal(url, "/api/meeting/append")
      appendAttempts++
      const payload = JSON.parse(options.body)
      if (!lostAck && appendAttempts === 1) throw new Error("synthetic write failure before persistence")
      const reply = await handleMeetingMessage({ type: "meeting.append_transcript", ...payload, source: "stt" }, origin)
      if (lostAck && appendAttempts === 1) throw new Error("synthetic ACK lost after persistence")
      return reply
    })
    context.segment = { owner: id, text: "真正保存的末段", sid: "native-retry-segment" }
    try {
      await assert.rejects(vm.runInContext("saveMeetingSegment(segment)", context))
      await vm.runInContext("saveMeetingSegment(segment)", context)
      assert.equal(appendAttempts, 2)
      const saved = loadMeeting(id)!
      assert.deepEqual(saved.transcript.map(line => line.text), ["真正保存的末段"])
      assert.deepEqual(saved.original_transcript?.map(line => line.text), ["真正保存的末段"])
      assert.equal(saved.original_transcript?.[0].segment_id, context.segment.sid)
    } finally { deleteMeeting(id) }
  }
})

test("#492 native HTTP deadline aborts pending requests with an explicit recovery message", async () => {
  const context = workflowContext(async (_path, options) => new Promise((_resolve, reject) => {
    options.signal.addEventListener("abort", () => { const error = new Error("aborted"); error.name = "AbortError"; reject(error) })
  }), true)
  for (const route of ["/api/meeting/append", "/api/meeting/minutes/prepare", "/api/meeting/minutes"]) {
    await assert.rejects(vm.runInContext(`meetingPost(${JSON.stringify(route)}, {})`, context), /请求超时/)
  }
  await assert.rejects(vm.runInContext('meetingPost("/api/meeting/minutes", {})', context), /仅转写生成.*减少画面材料.*1–3 分钟/)
})

test("minutes client deadline outlasts the companion budget; other routes keep theirs", async () => {
  // The server allows the minutes model 180s (measured 89.6s for a 2-minute meeting at reasoning=high,
  // which sat exactly on the old 90s budget). The client must wait longer so the server's explicit
  // llm_timeout / llm_unavailable reply is what the user sees; the old 100000 did not cover 180000.
  const deadlines = [...SUMMONER_MEETING_WORKFLOW_JS.matchAll(/path==="(\/api\/[^"]+)"(?:&&!\(body&&body\.queue_contract===1\))?\?(\d+)/g)]
    .map((m) => ({ path: m[1], ms: Number(m[2]) }))
  const minutes = deadlines.find((d) => d.path === "/api/meeting/minutes")
  assert.ok(minutes, "minutes route must have an explicit client deadline")
  assert.equal(minutes.ms, 190_000)
  assert.ok(minutes.ms > MEETING_MINUTES_TIMEOUT_MS, "client deadline must be strictly greater than the server budget")
  assert.ok(minutes.ms - MEETING_MINUTES_TIMEOUT_MS <= 15_000, "only slightly longer: a dropped reply must still surface promptly")
  assert.deepEqual(deadlines.filter((d) => d.path !== "/api/meeting/minutes"), [
    { path: "/api/stt/end", ms: 305_000 },
  ])
  assert.match(SUMMONER_MEETING_WORKFLOW_JS, /:15000;/, "unlisted routes keep the 15s default")
  // The companion itself must not time out below the measured band.
  assert.ok(MEETING_MINUTES_TIMEOUT_MS >= 2 * 90_000)
})

test("native minutes UI says generation may take 1–3 minutes while the request is in flight and never resubmits", async () => {
  const calls: { path: string; status: string; hint: string }[] = []
  let inFlight: (() => void) | undefined
  const context = workflowContext(async (path) => {
    calls.push({ path, status: context.$("meetingWorkflowStatus").textContent, hint: context.$("meetingHint").textContent })
    if (path === "/api/meeting/minutes/prepare") {
      return { type: "meeting.minutes_prepared", consent_token: "11111111-2222-3333-4444-555555555555", target: {},
        material: { transcript_chars: 4, reference_chars: 0, reference_name: "", template_chars: 0 } }
    }
    if (path === "/api/meeting/minutes") {
      await new Promise<void>((resolve) => { inFlight = resolve })
      return { type: "meeting.minutes_result", meeting: { title: "Slow model", original_transcript: [] },
        minutes: { raw_md: "### TL;DR\n- 纪要", generated_at: "2026-12-02T00:00:00.000Z", stale: false } }
    }
    throw new Error("unexpected request " + path)
  })
  vm.runInContext(`
    meetingAck=true;voiceAck=true;lastMeetingId="mtg_slow_model";meetingReferenceMeeting="mtg_slow_model";
    endMeetingCapture=async function(){};
    saveMeetingReference=async function(){return {reference_notes:"",reference_name:""}};
    confirmMeetingMinutes=async function(){return true};
    displayMeetingMinutes=function(){};
  `, context)
  const pending = vm.runInContext("requestMeetingMinutes()", context)
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(calls.length, 2)
  assert.equal(calls[1].path, "/api/meeting/minutes")
  assert.match(calls[1].status, /正在生成纪要，可能需要 1–3 分钟/)
  assert.match(calls[1].hint, /正在生成纪要，可能需要 1–3 分钟/)
  assert.equal(context.$("meetingMinutesBtn").disabled, true, "a second click must not resubmit while generating")
  await vm.runInContext("requestMeetingMinutes()", context)
  assert.equal(calls.length, 2, "no automatic or double submission")
  inFlight!()
  await pending
  assert.equal(calls.length, 2)
  // Fresh minutes need no regeneration: the button stays locked until materials change.
  assert.equal(context.$("meetingMinutesBtn").disabled, true)
  assert.equal(context.$("meetingMinutesBtn").textContent, "纪要已是最新")
  // Editing the reference notes is a material change and must bring the button back.
  context.$("meetingReferenceNotes").oninput()
  assert.equal(context.$("meetingMinutesBtn").disabled, false)
  assert.equal(context.$("meetingMinutesBtn").textContent, "重新生成纪要")
  assert.match(context.$("meetingHint").textContent, /AI 纪要草稿/)
})

test("Mini reconciles a lost minutes reply and reopens the saved result on retry without sending materials again", async () => {
  for (const savedAtReadback of [false, true]) {
    let generations = 0, confirmations = 0, reads = 0, referenceWrites = 0, committed = false
    const id = "mtg_retry_minutes"
    const meeting = () => ({ id, status: committed ? "done" : "generating", reference_notes: "", reference_name: "",
      minutes: committed ? { raw_md: "已保存的草稿", revision: "revision", stale: false, include_visual: true } : null })
    const context = workflowContext(async route => {
      if (route === "/api/meeting/reference") { referenceWrites++; return { meeting: meeting() } }
      if (route === "/api/meeting/minutes/prepare") return { consent_token: "token", material: {} }
      if (route === "/api/meeting/minutes") {
        generations++
        committed = savedAtReadback
        throw new Error("lost response")
      }
      if (route === "/api/meeting?id=" + id) { reads++; return { meeting: meeting() } }
      throw new Error("unexpected request " + route)
    })
    // This page holds the meeting's unedited form: minutes generation reads the meeting as
    // it is now and never writes the reference back.
    context.lastMeetingId = id
    context.meetingReferenceMeeting = id
    context.meetingAck = context.voiceAck = true
    context.endMeetingCapture = async () => {}
    context.confirmMeetingMinutes = async () => { confirmations++; return true }
    let rendered = ""
    context.displayMeetingMinutes = (md: string) => { rendered = md }
    await vm.runInContext("requestMeetingMinutes()", context)
    // One read before preparing, one to reconcile the lost reply.
    assert.equal(reads, 2)
    if (!savedAtReadback) {
      assert.match(context.$("meetingHint").textContent, /未收到生成结果/)
      committed = true
      await vm.runInContext("requestMeetingMinutes()", context)
    }
    assert.equal(referenceWrites, 0, "an unedited form is never written back")
    assert.equal(rendered, "已保存的草稿")
    assert.equal(context.$("meetingMinutesBtn").textContent, "纪要已是最新")
    assert.equal(generations, 1)
    assert.equal(confirmations, 1)
  }
})

test("Mini shows the backend reason or missing minutes body and keeps generation available", async () => {
  for (const [reply, message] of [
    [{ type: "meeting.error", code: "llm_timeout", message: "模型超时，请稍后重试" }, "模型超时，请稍后重试"],
    [{ type: "meeting.minutes_result", minutes: {} }, "纪要生成失败：未返回正文"],
  ] as const) {
    const context = workflowContext(async route => {
      if (route === "/api/meeting/minutes/prepare") return { material: {}, consent_token: "token" }
      if (route === "/api/meeting/minutes") return reply
      assert.fail("unexpected request " + route)
    })
    context.lastMeetingId = "mtg_fixture"
    context.meetingReferenceMeeting = "mtg_fixture"
    context.meetingAck = context.voiceAck = true
    context.endMeetingCapture = async () => {}
    context.saveMeetingReference = async () => ({ reference_notes: "", reference_name: "" })
    context.confirmMeetingMinutes = async () => true
    context.displayMeetingMinutes = () => assert.fail("no draft was returned")
    await vm.runInContext("requestMeetingMinutes()", context)
    assert.equal(context.$("meetingHint").textContent, message)
    assert.equal(context.$("meetingWorkflowStatus").textContent, message)
    assert.equal(context.$("meetingMinutesBtn").disabled, false)
  }
})

test("native minutes checkbox flows the same include_visual snapshot through prepare and generate", async () => {
  const calls: { path: string; body: any }[] = []
  const context = workflowContext(async (path, options) => {
    const body = JSON.parse(options.body)
    calls.push({ path, body })
    assert.equal(context.$("meetingIncludeVisual").disabled, true)
    if (path === "/api/meeting/minutes/prepare") {
      return { type: "meeting.minutes_prepared", consent_token: "fixture-token", target: {},
        material: { transcript_chars: 4, reference_chars: 0, reference_name: "", template_chars: 0,
          ...(body.include_visual ? { visual_frames: 1 } : {}) } }
    }
    if (path === "/api/meeting/minutes") {
      return { type: "meeting.minutes_result", meeting: { title: "Native option", original_transcript: [] },
        minutes: { raw_md: "### TL;DR\n- 纪要", generated_at: "2026-11-24T00:00:00.000Z", stale: false } }
    }
    throw new Error("unexpected request " + path)
  })
  vm.runInContext(`
    meetingAck=true;voiceAck=true;lastMeetingId="mtg_native_option";meetingReferenceMeeting="mtg_native_option";
    endMeetingCapture=async function(){};
    saveMeetingReference=async function(){return {reference_notes:"",reference_name:""}};
    confirmMeetingMinutes=async function(){return true};
    displayMeetingMinutes=function(){};
  `, context)
  context.$("meetingIncludeVisual").checked = true
  await vm.runInContext("requestMeetingMinutes()", context)
  context.$("meetingIncludeVisual").checked = false
  await vm.runInContext("requestMeetingMinutes()", context)

  assert.equal(calls.length, 4)
  assert.equal(calls[0].body.include_visual, true)
  assert.equal(calls[1].body.include_visual, true)
  assert.equal(calls[1].body.visual_frames_confirmed, 1)
  assert.equal(calls[2].body.include_visual, false)
  assert.equal(calls[3].body.include_visual, false)
  assert.equal("visual_frames_confirmed" in calls[3].body, false)
  assert.equal(context.$("meetingIncludeVisual").disabled, false)
})

test("#492 native reference HTTP uses actual handlers, bounded files and exact ACL", async () => {
  const dispatched: Record<string, unknown>[] = []
  const { port, token } = await startSummonerWebServer({ preferredPort: 23580, dispatch: async msg => {
    dispatched.push(msg)
    return handleMeetingMessage(msg, { origin: "cmspark-tray://local", surface: "summoner" }, {
      getLlmConfig: () => ({ base_url: "https://owned.invalid/v1", model_name: "minutes-fixture", api_key: "owned-fixture-key", temperature: 0.2 }),
      generate: async ({ transcriptText }) => ({ ok: true, minutes: { raw_md: `### TL;DR\n${transcriptText}`, generated_at: "2026-11-21T00:00:00Z" } }),
    })
  } })
  let id = ""
  async function post(route: string, body: unknown, authenticated = true) {
    const response = await fetch(`http://127.0.0.1:${port}${route}`, { method: "POST", headers: {
      "Content-Type": "application/json", Origin: `http://127.0.0.1:${port}`,
      ...(authenticated ? { Cookie: `cmspark_overlay=${token}` } : {}),
    }, body: JSON.stringify(body) })
    return { status: response.status, data: await response.json().catch(() => null) as any }
  }
  try {
    const document = await fetch(`http://127.0.0.1:${port}/`)
    const html = await document.text()
    assert.match(document.headers.get("content-security-policy") || "", /script-src 'nonce-/)
    const script = html.match(/<script[^>]*>([\s\S]*?)<\/script>/)?.[1]
    assert.ok(script)
    assert.doesNotThrow(() => new vm.Script(script))
    assert.match(html, /id="meetingIncludeVisual" checked> 生成时包含画面证据（更完整但更慢）/)
    const denied = await post("/api/meeting/reference/import", {}, false)
    assert.equal(denied.status, 403)
    const created = await post("/api/meeting/create", { title: "Native fixture" })
    assert.equal(created.data.type, "meeting.created")
    id = created.data.meeting.id
    const segment = { id, text: "原生末段", segment_id: "native-partial-segment" }
    const appended = await post("/api/meeting/append", segment)
    assert.equal(appended.data.meeting.original_transcript[0].segment_id, segment.segment_id)
    const originalPath = path.join(DATA_DIR, "meetings", id, "original-transcript.json")
    fs.writeFileSync(originalPath, "[]")
    const recovered = await post("/api/meeting/append", segment)
    assert.equal(recovered.data.meeting.transcript.length, 1)
    assert.equal(recovered.data.meeting.original_transcript.length, 1)
    assert.equal(recovered.data.meeting.original_transcript[0].segment_id, segment.segment_id)
    assert.deepEqual(JSON.parse(fs.readFileSync(originalPath, "utf8")), recovered.data.meeting.original_transcript)
    const replayed = await post("/api/meeting/append", segment)
    assert.equal(replayed.data.meeting.transcript.length, 1)
    assert.equal(replayed.data.meeting.original_transcript.length, 1)
    const invalidSegment = await post("/api/meeting/append", { ...segment, segment_id: "../../bad" })
    assert.equal(invalidSegment.data.code, "invalid_segment_id")
    const imported = await post("/api/meeting/reference/import", { file: { name: "notes.md", type: "text/markdown", content: Buffer.from("Python 用于本项目").toString("base64") }, path: "/not-readable" })
    assert.equal(imported.data.type, "meeting.reference_imported")
    assert.equal(imported.data.reference.text, "Python 用于本项目")
    assert.equal(dispatched.at(-1)?.path, undefined)
    const zip = new AdmZip()
    zip.addFile("[Content_Types].xml", Buffer.from('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'))
    zip.addFile("_rels/.rels", Buffer.from('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'))
    zip.addFile("word/document.xml", Buffer.from('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Python 参考</w:t></w:r></w:p></w:body></w:document>'))
    for (const [name, bytes] of [["notes.docx", zip.toBuffer()], ["notes.txt", Buffer.from("Python 参考")]] as const) {
      const response = await post("/api/meeting/reference/import", { file: { name, content: bytes.toString("base64") } })
      assert.equal(response.data.type, "meeting.reference_imported")
      assert.ok(response.data.reference.text.includes("Python 参考"))
    }
    const noConsent = await post("/api/meeting/minutes", { id })
    assert.equal(noConsent.data.code, "need_privacy_ack")
    const unauthenticated = await post("/api/meeting/minutes/prepare", { id, privacy_ack_v1: true }, false)
    assert.equal(unauthenticated.status, 403)
    const missingToken = await post("/api/meeting/minutes", { id, privacy_ack_v1: true })
    assert.equal(missingToken.data.code, "minutes_consent_required")
    const prepared = await post("/api/meeting/minutes/prepare", { id, privacy_ack_v1: true })
    assert.equal(prepared.data.type, "meeting.minutes_prepared")
    assert.equal(prepared.data.target.model_name, "minutes-fixture")
    assert.equal(prepared.data.target.base_url, "https://owned.invalid/v1")
    const generated = await post("/api/meeting/minutes", { id, privacy_ack_v1: true, consent_token: prepared.data.consent_token })
    assert.equal(generated.data.type, "meeting.minutes_result")
    assert.match(generated.data.minutes.raw_md, /原生末段/)
    writeMeetingVisualEvidence(id, { meetingId: id, recordingId: "native-recording", frameId: "native-frame",
      timeMs: 4500, sha256: "b".repeat(64), mime: "image/png", width: 800, height: 600, status: "completed",
      model: "image-fixture", profileId: "fixture", endpoint: "http://127.0.0.1", analyzedAt: "2026-11-24T00:00:00.000Z",
      recognizedText: "2.35", description: "表中数值", uncertainties: [] })
    const enhanced = await post("/api/meeting/minutes/prepare", { id, privacy_ack_v1: true })
    const ui = workflowContext(async () => { throw new Error("confirmation must not generate") })
    ui.prepared = enhanced.data
    vm.runInContext('$("meetingMinutesCancel").focus = function(){}', ui)
    const confirmed = vm.runInContext("confirmMeetingMinutes(prepared)", ui)
    assert.match(ui.$("meetingMinutesMaterial").textContent, /1 张画面/)
    assert.match(ui.$("meetingMinutesDestination").textContent, /minutes-fixture/)
    ui.$("meetingMinutesSend").onclick()
    assert.equal(await confirmed, true)
    const withVisual = await post("/api/meeting/minutes", { id, privacy_ack_v1: true, consent_token: enhanced.data.consent_token,
      visual_frames_confirmed: enhanced.data.material.visual_frames })
    assert.equal(withVisual.data.type, "meeting.minutes_result")
    assert.equal(dispatched.at(-1)?.visual_frames_confirmed, 1)
    const textOnly = await post("/api/meeting/minutes/prepare", { id, privacy_ack_v1: true, include_visual: false })
    assert.equal(textOnly.data.type, "meeting.minutes_prepared", JSON.stringify(textOnly.data))
    assert.equal(Object.keys(textOnly.data.material).some(key => key.startsWith("visual_")), false)
    assert.equal(dispatched.at(-1)?.include_visual, false)
    const textOnlyGenerated = await post("/api/meeting/minutes", { id, privacy_ack_v1: true,
      include_visual: false, consent_token: textOnly.data.consent_token })
    assert.equal(textOnlyGenerated.data.type, "meeting.minutes_result", JSON.stringify(textOnlyGenerated.data))
    assert.equal(dispatched.at(-1)?.include_visual, false)
    assert.equal("visual_frames_confirmed" in dispatched.at(-1)!, false)
    assert.equal(textOnlyGenerated.data.minutes.include_visual, false)
    const invalidVisualOption = await post("/api/meeting/minutes/prepare", { id, privacy_ack_v1: true, include_visual: "false" })
    assert.equal(invalidVisualOption.data.code, "invalid_material")
    const saved = await post("/api/meeting/reference", { id, reference_notes: imported.data.reference.text, reference_name: "notes.md", tool: "not-allowed" })
    assert.equal(saved.data.type, "meeting.updated")
    assert.equal(loadMeeting(id)?.reference_notes, "Python 用于本项目")
    assert.equal(dispatched.at(-1)?.tool, undefined)
    // A field-level save reaches the handler only when the page marks it, and writes only
    // the field it sends: the stored file name stays.
    const noteOnly = await post("/api/meeting/reference", { id, reference_partial: true, reference_notes: "fictional new annotation" })
    assert.equal(noteOnly.data.type, "meeting.updated")
    assert.equal(dispatched.at(-1)?.reference_partial, true)
    assert.equal(loadMeeting(id)?.reference_notes, "fictional new annotation")
    assert.equal(loadMeeting(id)?.reference_name, "notes.md")
    const unmarked = await post("/api/meeting/reference", { id, reference_notes: "Python 用于本项目", reference_name: "notes.md", reference_partial: "true" })
    assert.equal(unmarked.data.type, "meeting.updated")
    assert.equal("reference_partial" in dispatched.at(-1)!, false, "any other value is not the mark")
    const invalid = await post("/api/meeting/reference/import", { file: { name: "notes.docx", type: "text/plain", content: Buffer.from("corrupt").toString("base64") } })
    assert.equal(invalid.data.type, "meeting.error")
    const large = await post("/api/meeting/reference/import", { file: { name: "notes.txt", content: Buffer.alloc(7 * 1024 * 1024 + 1, 65).toString("base64") } })
    assert.equal(large.data.code, "reference_file_too_large")
    const atLimit = Buffer.alloc(7 * 1024 * 1024, 32)
    atLimit.write("Python")
    const acceptedLimit = await post("/api/meeting/reference/import", { file: { name: "notes.txt", content: atLimit.toString("base64") } })
    assert.equal(acceptedLimit.data.reference.text, "Python")
    for (const type of ["meeting.import_reference", "meeting.set_reference"]) {
      assert.equal(SUMMONER_WEB_DISPATCH_ALLOW.has(type), true)
      assert.equal(assertSummonerAllowed("summoner", type).ok, true)
    }
    for (const type of ["meeting.import_text", "meeting.auto_diarize", "meeting.set_transcript"]) {
      assert.equal(SUMMONER_WEB_DISPATCH_ALLOW.has(type), false)
      assert.equal(assertSummonerAllowed("summoner", type).ok, false)
      assert.equal((await handleMeetingMessage({ type }, { origin: "cmspark-tray://local", surface: "summoner" })).code, "origin_denied")
    }
  } finally { if (id) deleteMeeting(id); stopSummonerWebServer() }
})

type CaptureTimer = { fn: () => void; at: number; cleared: boolean; ran: boolean }

function captureStopContext(api: (path: string, options?: any) => Promise<any>) {
  const elements = new Map<string, any>()
  const element = () => ({ value: "", textContent: "", hidden: false, disabled: false, innerHTML: "", appendChild() {} })
  const timers: CaptureTimer[] = []
  let now = 0
  const context = vm.createContext({
    $: (id: string) => { if (!elements.has(id)) elements.set(id, element()); return elements.get(id) },
    document: { createElement: element, querySelectorAll: () => [] },
    api, AbortController,
    setTimeout(fn: () => void, ms: number) {
      const item: CaptureTimer = { fn, at: now + Number(ms), cleared: false, ran: false }
      timers.push(item)
      return item
    },
    clearTimeout(item: CaptureTimer | null) { if (item) item.cleared = true },
    setStatus() {},
    crypto: { randomUUID: () => "00000000-0000-4000-8000-000000000001" },
    window: {},
    meetingAck: true, voiceAck: true, summonerVoice: null,
    meetingId: "", lastMeetingId: "mtg_stop_fix",
    voiceSettings: { sttEngine: "local", localModelId: "medium" },
    loadVoiceSettings: async () => true,
    showMeetingDesk() {}, setRecordingUi() {}, startRecClock() {}, stopRecClock() {},
    loadRecordingFiles() {}, loadMeetingHistory() {},
    CMsparkMeetingPcm: {
      createMeetingContinuousCapture: () => { throw new Error("capture should not start") },
      meetingSourceRangeLabel: () => "",
      meetingCaptureErrorMessage: (code: string) => String(code),
      meetingCaptureStopLabel: (code: string) => String(code),
    },
  })
  vm.runInContext(SUMMONER_MEETING_WORKFLOW_JS, context)
  context.$("meetingRecordingMode").value = "audio"
  return {
    context,
    advance(ms: number) {
      now += ms
      for (const item of timers) {
        if (!item.cleared && !item.ran && item.at <= now) { item.ran = true; item.fn() }
      }
    },
  }
}

test("beginContinuousMeeting and startMeetingCapture explain early returns instead of disappearing", async () => {
  const cases: [string, unknown, RegExp][] = [
    ["meetingEnding", Promise.resolve(), /会议正在结束/],
    ["meetingWorkBusy", true, /请等待当前会议操作完成/],
    ["meetingContinuous", { lost: false }, /连续采集仍在进行/],
    ["meetingId", "mtg_stop_fix", /会议正在录制/],
  ]
  for (const [flag, value, message] of cases) {
    let calls = 0
    const { context } = captureStopContext(async () => { calls += 1; throw new Error("should not reach the server") })
    context[flag] = value
    await vm.runInContext("beginContinuousMeeting()", context)
    await vm.runInContext("startMeetingCapture()", context)
    assert.equal(calls, 0, flag)
    assert.match(context.$("meetingHint").textContent, message)
    assert.match(context.$("meetingWorkflowStatus").textContent, message)
  }
})

test("a meeting.start that succeeds after the session is lost still ends the server recording", async () => {
  const calls: string[] = []
  const { context } = captureStopContext(async (url, options) => {
    if (url.startsWith("/api/meeting?id=")) { calls.push("get"); return { meeting: { id: "mtg_stop_fix", capture_epoch: 0, privacy: { audio_retained: false }, original_transcript: [] } } }
    if (url === "/api/meeting/start") {
      calls.push("start")
      const session = context.meetingContinuous
      session.lost = true
      context.meetingContinuous = null
      const body = JSON.parse(options.body)
      return { type: "meeting.started", meeting: { id: "mtg_stop_fix", original_transcript: [] },
        continuous_capture: { capture_id: body.capture_id, meeting_id: "mtg_stop_fix", queue_contract: 1, capture_epoch: 1 } }
    }
    if (url === "/api/meeting/end") {
      calls.push("end")
      const body = JSON.parse(options.body)
      assert.equal(body.id, "mtg_stop_fix")
      return { type: "meeting.ended", meeting: { id: body.id } }
    }
    throw new Error("unexpected " + url)
  })
  await vm.runInContext("beginContinuousMeeting()", context)
  assert.deepEqual(calls, ["get", "start", "end"])
  assert.equal(context.meetingId, "")
})

test("SSE onerror waits out the shell reconnect grace before stopping continuous capture", async () => {
  const shell = fs.readFileSync(path.join(__dirname, path.basename(path.dirname(__dirname)) === ".test-dist" ? "../../src/summoner-web.ts" : "../src/summoner-web.ts"), "utf8")
  const grace = Number(/OVERLAY_SSE_RECONNECT_GRACE_MS_DEFAULT = (\d+)/.exec(shell)?.[1])
  assert.equal(grace, 8_000)
  const { context, advance } = captureStopContext(async () => { throw new Error("unused") })
  assert.equal(context.MEETING_SSE_RECONNECT_GRACE_MS, grace)
  const session = () => ({ owner: "mtg_stop_fix", mode: "audio", lost: false, started: true, capture: { destroy() {} }, reject() {} })

  context.meetingContinuous = session()
  vm.runInContext("noteMeetingSseError()", context)
  advance(grace - 1)
  assert.equal(context.meetingContinuous.lost, false, "4999-style: still inside the grace")
  advance(1)
  assert.equal(context.meetingContinuous, null)
  assert.match(context.$("meetingWorkflowStatus").textContent, /连接中断/)
  assert.match(context.$("meetingHint").textContent, /采集已停止/)

  const recovered = session()
  context.meetingContinuous = recovered
  vm.runInContext("noteMeetingSseError();noteMeetingSseOpen()", context)
  advance(grace + 1)
  assert.equal(context.meetingContinuous, recovered, "reconnect inside the grace cancels the stop")

  const repeated = session()
  context.meetingContinuous = repeated
  vm.runInContext("noteMeetingSseError()", context)
  advance(3_000)
  vm.runInContext("noteMeetingSseError()", context)
  advance(5_000)
  assert.equal(context.meetingContinuous, null, "a second onerror must not extend the grace")
  assert.equal(repeated.lost, true)
})
