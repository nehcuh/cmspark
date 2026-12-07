/**
 * Actual external listen timer: one candidate that reaches both caps shows both reasons.
 */
import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import vm from "node:vm"
import ts from "typescript"
import { externalStopNotice } from "../src/sidepanel/voice/external-asr-ui"

test("a candidate chunk that crosses duration and size names both limits and the kept prefix", () => {
  const notice = externalStopNotice({
    committedWavBytes: 44,
    candidatePcmBytes: 100000,
    maxDurationMs: 1000,
    maxBytes: 32100,
  })
  assert.match(notice, /已到录音时长上限/)
  assert.match(notice, /已到文件大小上限/)
  assert.match(notice, /正在转写已录的这一段/)
})

function harness(permissions?: { query: () => Promise<{ state: string }> }) {
  const root = path.resolve(process.cwd(), "src/sidepanel")
  const at = (relative: string) => path.resolve(root, relative)
  const modules = new Map<string, any>()
  const timers: Array<{ fn: () => void; ms: number }> = []
  const browserLanguages: string[] = []
  const sent: Array<{ type: string }> = []
  let microphoneOpens = 0
  let composerState: any
  const slots = new Map<string, { cells: any[]; effects: any[] }>()
  let frame: { cells: any[]; effects: any[] } | undefined
  let cursor = 0
  let effectCursor = 0
  const effectQueue: Array<() => void> = []
  const flushEffects = () => { while (effectQueue.length) effectQueue.shift()!() }
  const react: any = {
    useState: (initial: any) => {
      const owned = frame!, index = cursor++
      if (!(index in owned.cells)) owned.cells[index] = typeof initial === "function" ? initial() : initial
      return [owned.cells[index], (value: any) => { owned.cells[index] = typeof value === "function" ? value(owned.cells[index]) : value }]
    },
    useRef: (initial: any) => {
      const owned = frame!, index = cursor++
      if (!(index in owned.cells)) owned.cells[index] = { current: initial }
      return owned.cells[index]
    },
    useCallback: (fn: any, deps: any[]) => react.useMemo(() => fn, deps),
    useMemo: (fn: any, deps: any[]) => {
      const owned = frame!, index = cursor++, old = owned.cells[index]
      if (!old || deps.length !== old.deps.length || deps.some((value: any, i: number) => value !== old.deps[i])) owned.cells[index] = { deps, value: fn() }
      return owned.cells[index].value
    },
    useEffect: (effect: () => any, deps: any[]) => {
      const owned = frame!, index = effectCursor++, old = owned.effects[index]
      if (!old || !deps || deps.length !== old.deps.length || deps.some((value: any, i: number) => value !== old.deps[i])) {
        const next = { deps: deps ?? [], cleanup: undefined as any }
        owned.effects[index] = next
        effectQueue.push(() => { old?.cleanup?.(); next.cleanup = effect() })
      }
    },
  }
  const runtime = { jsx: (type: any, props: any) => ({ type, props }), jsxs: (type: any, props: any) => ({ type, props }), Fragment: "fragment" }
  function load(filename: string): any {
    filename = path.resolve(filename)
    if (modules.has(filename)) return modules.get(filename)
    const output: any = {}
    modules.set(filename, output)
    const code = ts.transpileModule(fs.readFileSync(filename, "utf8"), {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
    }).outputText
    const loadDependency = (id: string) => {
      if (id === "react") return react
      if (id === "react/jsx-runtime") return runtime
      if (id === "../store/agentStore") return { useAgentStore: () => ({ state: composerState, dispatch() {} }) }
      assert.ok(id.startsWith("."), `unexpected nonlocal dependency ${id}`)
      const target = path.resolve(path.dirname(filename), id)
      const actual = [target + ".ts", target + ".tsx", target + "/index.ts", target + "/index.tsx"].find(file => fs.existsSync(file))
      assert.ok(actual, `missing dependency ${id}`)
      return load(actual!)
    }
    vm.runInNewContext(code, {
      exports: output, require: loadDependency,
      SpeechRecognition: class {
        lang = ""
        start() { browserLanguages.push(this.lang) }
        abort() {}
      },
      chrome: {
        storage: { local: {
          get(key: string, cb?: (result: Record<string, unknown>) => void) {
            const result = key === "voice_privacy_ack_external_v1" ? { [key]: true } : {}
            if (typeof cb === "function") cb(result)
            return Promise.resolve(result)
          },
          set() {},
        } },
        runtime: { sendMessage(msg: { type: string }) { sent.push(msg) }, onMessage: { addListener() {}, removeListener() {} } },
      },
      navigator: {
        permissions,
        mediaDevices: {
          getUserMedia: async () => { microphoneOpens++; return { getTracks: () => [{ stop() {} }] } },
        },
        userAgent: "test",
      },
      MediaRecorder: Object.assign(function MediaRecorder(this: { state: string; onstop?: () => void }) {
        this.state = "inactive"
      }, {
        prototype: {
          start(this: { state: string }) { this.state = "recording" },
          stop(this: { state: string; onstop?: () => void }) {
            this.state = "inactive"
            this.onstop?.()
          },
        },
        isTypeSupported: () => false,
      }),
      window: {},
      document: { querySelector: () => null },
      URL, URLSearchParams, AbortController, TextEncoder, TextDecoder, Blob,
      setTimeout: (fn: () => void, ms: number) => { timers.push({ fn, ms }); return timers.length },
      clearTimeout() {},
      setInterval: () => 1,
      clearInterval() {},
      console,
    }, { timeout: 5000, filename })
    return output
  }
  const hook = load(at("hooks/useVoiceInput.ts"))
  function renderHook(key: string, run: () => any) {
    if (!slots.has(key)) slots.set(key, { cells: [], effects: [] })
    frame = slots.get(key); cursor = 0; effectCursor = 0
    const api = run()
    frame = undefined
    flushEffects()
    return api
  }
  function renderComposer(state: any) {
    composerState = state
    return renderHook("composer", () => load(at("hooks/useComposerVoice.ts")).useComposerVoice({ textRef: { current: "" } }))
  }
  return { render: (props: any) => renderHook("voice", () => hook.useVoiceInput(props)), renderComposer, timers, sent, browserLanguages, microphoneOpens: () => microphoneOpens }
}

test("the composer refreshes the external recipient once on connect and on reconnect with a cached voice model", () => {
  for (const identity of [undefined, "a".repeat(64)]) {
    const ui = harness()
    const count = () => ui.sent.filter(msg => msg.type === "voice.model.get_state").length
    const voiceModel = { sttEngine: "external", external: { targetIdentity: identity } }
    ui.renderComposer({ connectionState: "disconnected", voiceModel })
    assert.equal(count(), 0)
    ui.renderComposer({ connectionState: "connected", voiceModel })
    assert.equal(count(), 1)
    ui.renderComposer({ connectionState: "connected", voiceModel: { ...voiceModel } })
    assert.equal(count(), 1, "a state receipt must not retrigger its own request")
    ui.renderComposer({ connectionState: "disconnected", voiceModel })
    ui.renderComposer({ connectionState: "connected", voiceModel })
    assert.equal(count(), 2, "cached state belongs to the previous process")
    ui.renderComposer({ connectionState: "connected", voiceModel: { ...voiceModel, external: { targetIdentity: identity && "b".repeat(64) } } })
    assert.equal(count(), 2)
  }
})

test("chat hook starts browser recognition in the selected locale and defaults older profiles to Mandarin", () => {
  for (const language of [undefined, "en-US"]) {
    const ui = harness()
    const api = ui.render({ getBaseText: () => "", onDraft() {}, allowStart: true, enabled: true, privacyAck: true, language })
    api.toggle()
    assert.deepEqual(ui.browserLanguages, [language ?? "zh-CN"])
  }
})

test("the listen timer shows both limit sentences when the stop reaches both caps", async () => {
  const ui = harness()
  const props = {
    getBaseText: () => "",
    onDraft: () => {},
    allowStart: true,
    enabled: true,
    companionConnected: true,
    sttEngine: "external",
    externalState: { keyConfigured: true, normalizedUrl: "https://asr.example/v1/audio/transcriptions", style: "openai", model: "asr" },
    externalMaxDurationMs: 1000,
    externalMaxBytes: 32044,
    privacyAckV2: true,
    onNeedPrivacyAck: () => {},
  }
  let api = ui.render(props)
  api.toggle()
  for (let i = 0; i < 30 && ui.microphoneOpens() === 0; i += 1) await Promise.resolve()
  await new Promise((resolve) => setTimeout(resolve, 0))
  const timer = ui.timers.find((item) => item.ms === 1000)
  assert.ok(timer, "external stop timer is armed at the duration cap")
  timer!.fn()
  api = ui.render(props)
  assert.match(api.banner ?? "", /已到录音时长上限/)
  assert.match(api.banner ?? "", /已到文件大小上限/)
  assert.match(api.banner ?? "", /正在转写已录的这一段/)
})

test("a target change while microphone permission is pending blocks capture with new and older Companions", async () => {
  for (const hasIdentity of [false, true]) {
    let grant!: (status: { state: string }) => void
    const ui = harness({ query: () => new Promise(resolve => { grant = resolve }) })
    const external = {
      keyConfigured: true, style: "openai", model: "asr", normalizedUrl: "https://first.example/v1/audio/transcriptions",
      ...(hasIdentity ? { targetIdentity: "a".repeat(64) } : {}),
    }
    const props = { enabled: true, allowStart: true, sttEngine: "external", companionConnected: true, externalState: external }
    ui.render(props).toggle()
    const changed = { ...props, externalState: { ...external, ...(hasIdentity
      ? { targetIdentity: "b".repeat(64) } : { normalizedUrl: "https://second.example/v1/audio/transcriptions" }) } }
    ui.render(changed)
    grant({ state: "granted" })
    await Promise.resolve()
    assert.match(ui.render(changed).banner, /本段音频未发送，请核对接收方并重新开始听写/)
    assert.equal(ui.microphoneOpens(), 0)
  }
})

test("stopping external chat during recording keeps the not-sent sentence and sends no audio", async () => {
  const ui = harness()
  const props = {
    enabled: true, allowStart: true, sttEngine: "external", companionConnected: true,
    getBaseText: () => "", onDraft() {},
    externalState: { keyConfigured: true, style: "openai", model: "asr", normalizedUrl: "https://first.example/v1/audio/transcriptions" },
  }
  ui.render(props).toggle()
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.equal(ui.render(props).listening, true)
  ui.render(props).abortForChatStop()
  await new Promise((resolve) => setTimeout(resolve, 0))
  const api = ui.render(props)
  assert.equal(api.phase, "idle")
  assert.match(api.banner ?? "", /已取消，没有发送音频/)
  assert.doesNotMatch(api.banner ?? "", /语音识别错误/)
  assert.deepEqual(ui.sent.filter((msg) => msg.type === "voice.stt.start" || msg.type === "voice.stt.chunk" || msg.type === "voice.stt.end"), [])
})

test("external chat refuses capture when the selected destination cannot be verified", () => {
  const ui = harness()
  const props = { enabled: true, allowStart: true, sttEngine: "external", companionConnected: true }
  ui.render(props).toggle()
  assert.match(ui.render(props).banner, /刷新.*核对地址和密钥/)
  assert.equal(ui.microphoneOpens(), 0)
})

test("a changed public address on an older Companion discards the active capture before opening an STT session", async () => {
  const ui = harness()
  const props = {
    enabled: true, allowStart: true, sttEngine: "external", companionConnected: true,
    getBaseText: () => "", onDraft() {},
    externalState: { keyConfigured: true, style: "openai", model: "asr", normalizedUrl: "https://first.example/v1/audio/transcriptions" },
  }
  ui.render(props).toggle()
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.equal(ui.render(props).listening, true)
  const changed = { ...props, externalState: { ...props.externalState, normalizedUrl: "https://second.example/v1/audio/transcriptions" } }
  ui.render(changed).toggle()
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.match(ui.render(changed).banner, /本段音频未发送，请核对接收方并重新开始听写/)
  assert.equal(ui.microphoneOpens(), 1)
  assert.deepEqual(ui.sent.filter(msg => msg.type.startsWith("voice.stt.")), [])
})
