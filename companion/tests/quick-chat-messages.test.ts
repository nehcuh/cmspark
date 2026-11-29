import test from "node:test"
import assert from "node:assert/strict"
import vm from "node:vm"
import { QUICK_CHAT_MESSAGES_JS } from "../src/summoner/quick-chat-messages"
import { QUICK_CHAT_RUN_JS } from "../src/summoner/quick-chat-run"

class FakeElement {
  tagName: string
  className = ""
  children: FakeElement[] = []
  parentNode: FakeElement | null = null
  dataset: Record<string, string> = {}
  style: Record<string, string> = {}
  attributes: Record<string, string> = {}
  textContent = ""
  innerHTML = ""
  value = ""
  hidden = false
  disabled = false
  readOnly = false
  focused = false
  rows = 0
  type = ""
  title = ""
  onclick: (() => void) | null = null
  oninput: (() => void) | null = null

  constructor(tagName: string) { this.tagName = tagName.toUpperCase() }
  appendChild<T extends FakeElement>(child: T): T {
    child.parentNode = this
    this.children.push(child)
    return child
  }
  removeChild<T extends FakeElement>(child: T): T {
    const index = this.children.indexOf(child)
    if (index >= 0) this.children.splice(index, 1)
    child.parentNode = null
    return child
  }
  setAttribute(name: string, value: string) { this.attributes[name] = value }
  focus() { this.focused = true }
  setSelectionRange() {}
}

function findAll(node: FakeElement, predicate: (node: FakeElement) => boolean, found: FakeElement[] = []): FakeElement[] {
  if (predicate(node)) found.push(node)
  for (const child of node.children) findAll(child, predicate, found)
  return found
}

function button(root: FakeElement, label: string): FakeElement {
  const match = findAll(root, node => node.tagName === "BUTTON" && node.textContent === label)[0]
  assert.ok(match, `missing button: ${label}`)
  return match
}

const settle = async () => { for (let i = 0; i < 12; i++) await Promise.resolve() }

function fixture(overrides: {
  regenerate?: (id: string, text: string) => Promise<boolean>
  fork?: (id: string) => Promise<boolean>
  copy?: (text: string) => Promise<void>
  canEdit?: () => boolean
} = {}) {
  const copied: string[] = []
  const regenerated: Array<{ id: string; text: string }> = []
  const forked: string[] = []
  const statuses: string[] = []
  const context = vm.createContext({
    document: { createElement: (tag: string) => new FakeElement(tag) },
    Promise,
  })
  vm.runInContext(QUICK_CHAT_MESSAGES_JS, context)
  const renderer = context.createQuickChatMessageRenderer({
    speaker: '<span class="speaker">CMspark</span>',
    renderMd: (text: string) => `<p>${text}</p>`,
    copy: overrides.copy || (async (text: string) => { copied.push(text) }),
    regenerate: overrides.regenerate || (async (id: string, text: string) => {
      regenerated.push({ id, text })
      return true
    }),
    fork: overrides.fork || (async (id: string) => { forked.push(id); return true }),
    canEdit: overrides.canEdit,
    status: (text: string) => { statuses.push(text) },
  })
  return { renderer, copied, regenerated, forked, statuses }
}

test("Quick Chat copy action copies the complete normalized user message", async () => {
  const f = fixture()
  const root = f.renderer.render({
    id: "u1",
    role: "user",
    content: [{ type: "text", text: "第一段" }, { type: "image_url" }, { text: "第二段" }],
  }) as FakeElement
  assert.equal(root.dataset.messageId, "u1")
  assert.ok(button(root, "编辑"))
  assert.ok(button(root, "新建分支"))
  button(root, "复制").onclick!()
  await settle()
  assert.deepEqual(f.copied, ["第一段\n\n第二段"])
  assert.deepEqual(f.statuses, ["已复制"])
})

test("assistant messages expose copy and branch but not user editing", async () => {
  const f = fixture()
  const root = f.renderer.render({ id: "a1", role: "assistant", content: "**回答**" }) as FakeElement
  assert.equal(findAll(root, node => node.tagName === "BUTTON" && node.textContent === "编辑").length, 0)
  assert.match(root.children[0].innerHTML, /CMspark/)
  assert.match(root.children[0].innerHTML, /<p>\*\*回答\*\*<\/p>/)
  button(root, "新建分支").onclick!()
  await settle()
  assert.deepEqual(f.forked, ["a1"])
  assert.equal(button(root, "新建分支").disabled, false)
})

test("inline user edit strips generated attachment metadata, supports cancel, and submits the edited caption", async () => {
  const f = fixture()
  const root = f.renderer.render({
    id: "u2",
    role: "user",
    content: "原始说明\n\n📎 picture.png\n\n<!-- 用户附图分析 -->\n[图片: picture.png] 生成描述",
  }) as FakeElement
  button(root, "编辑").onclick!()
  let textarea = findAll(root, node => node.tagName === "TEXTAREA")[0]
  assert.ok(textarea)
  assert.equal(textarea.value, "原始说明")
  button(root, "取消").onclick!()
  assert.equal(root.children[0].hidden, false)
  assert.equal(findAll(root, node => node.tagName === "TEXTAREA").length, 0)
  assert.equal(f.regenerated.length, 0)

  button(root, "编辑").onclick!()
  textarea = findAll(root, node => node.tagName === "TEXTAREA")[0]
  textarea.value = "修改后的说明"
  button(root, "重新生成").onclick!()
  await settle()
  assert.deepEqual(f.regenerated, [{ id: "u2", text: "修改后的说明" }])
  assert.equal(button(root, "重新生成").disabled, true, "successful submit waits for authoritative rerender")
})

test("a rejected edit submission restores the editor instead of trapping it disabled", async () => {
  const f = fixture({ regenerate: async () => false })
  const root = f.renderer.render({ id: "u3", role: "user", content: "原文" }) as FakeElement
  button(root, "编辑").onclick!()
  button(root, "重新生成").onclick!()
  await settle()
  assert.equal(button(root, "重新生成").disabled, false)
  assert.equal(button(root, "取消").disabled, false)
  assert.equal(findAll(root, node => node.tagName === "TEXTAREA")[0].readOnly, false)
})

test("an unsubmitted edit draft and its dirty value survive an authoritative full rerender", async () => {
  const f = fixture()
  const message = { id: "u4", role: "user", content: "原文" }
  let root = f.renderer.render(message) as FakeElement
  button(root, "编辑").onclick!()
  let textarea = findAll(root, node => node.tagName === "TEXTAREA")[0]
  textarea.value = "尚未提交的修改"
  textarea.oninput!()

  root = f.renderer.render(message) as FakeElement
  textarea = findAll(root, node => node.tagName === "TEXTAREA")[0]
  assert.ok(textarea)
  assert.equal(textarea.value, "尚未提交的修改")
  assert.equal(textarea.readOnly, false)
  assert.equal(root.children[0].hidden, true)
  assert.equal(button(root, "重新生成").disabled, false)
})

test("busy messages refuse entry into editing instead of exposing a draft to a running regeneration", async () => {
  const f = fixture({ canEdit: () => false })
  const root = f.renderer.render({ id: "u5", role: "user", content: "原文" }) as FakeElement
  button(root, "编辑").onclick!()
  assert.equal(findAll(root, node => node.tagName === "TEXTAREA").length, 0)
  assert.deepEqual(f.statuses, ["请先停止本轮回复，再修改消息"])
})

test("a busy-poll rerender followed by regenerate failure restores the latest editor controls and text", async () => {
  let finish!: (started: boolean) => void
  const pending = new Promise<boolean>(resolve => { finish = resolve })
  const f = fixture({ regenerate: async () => pending })
  const message = { id: "u6", role: "user", content: "原文" }
  let root = f.renderer.render(message) as FakeElement
  button(root, "编辑").onclick!()
  let textarea = findAll(root, node => node.tagName === "TEXTAREA")[0]
  textarea.value = "修改中的草稿"
  textarea.oninput!()
  button(root, "重新生成").onclick!()

  root = f.renderer.render(message) as FakeElement
  textarea = findAll(root, node => node.tagName === "TEXTAREA")[0]
  assert.equal(textarea.value, "修改中的草稿")
  assert.equal(textarea.readOnly, true)
  assert.equal(button(root, "重新生成").disabled, true)

  finish(false)
  await settle()
  textarea = findAll(root, node => node.tagName === "TEXTAREA")[0]
  assert.equal(textarea.value, "修改中的草稿")
  assert.equal(textarea.readOnly, false)
  assert.equal(button(root, "重新生成").disabled, false)
  assert.equal(button(root, "取消").disabled, false)
})

test("confirming one regeneration does not discard another message's unsubmitted draft", async () => {
  const f = fixture()
  const first = { id: "u7", role: "user", content: "第一条" }
  const second = { id: "u8", role: "user", content: "第二条" }
  let firstRoot = f.renderer.render(first) as FakeElement
  let secondRoot = f.renderer.render(second) as FakeElement
  button(firstRoot, "编辑").onclick!()
  button(firstRoot, "重新生成").onclick!()
  button(secondRoot, "编辑").onclick!()
  let secondText = findAll(secondRoot, node => node.tagName === "TEXTAREA")[0]
  secondText.value = "保留这份未提交草稿"
  secondText.oninput!()
  await settle()
  f.renderer.receive({ type: "run_status", status: "llm" })

  firstRoot = f.renderer.render(first) as FakeElement
  secondRoot = f.renderer.render(second) as FakeElement
  assert.equal(findAll(firstRoot, node => node.tagName === "TEXTAREA").length, 0)
  secondText = findAll(secondRoot, node => node.tagName === "TEXTAREA")[0]
  assert.equal(secondText.value, "保留这份未提交草稿")
  assert.equal(secondText.readOnly, false)
})

test("accepted regeneration, busy polling, and chat.error reconciliation preserve another edit draft", async () => {
  const context = vm.createContext({
    document: { createElement: (tag: string) => new FakeElement(tag) },
    Promise,
    Error,
    setTimeout,
    clearTimeout,
  })
  vm.runInContext(QUICK_CHAT_MESSAGES_JS, context)
  vm.runInContext(QUICK_CHAT_RUN_JS, context)
  const state = { busy: false, owner: "t1", revision: 1 }
  const reads: Array<{ resolve: (value: any) => void }> = []
  const latest = new Map<string, FakeElement>()
  const statuses: string[] = []
  let run: any
  const renderer = context.createQuickChatMessageRenderer({
    speaker: '<span class="speaker">CMspark</span>',
    renderMd: (text: string) => `<p>${text}</p>`,
    copy: async () => {},
    status: (text: string) => { statuses.push(text) },
    owner: () => state.owner,
    canEdit: () => !state.busy,
    regenerate: (id: string, text: string) => run.regenerate(id, text),
    fork: async () => true,
  })
  run = context.createQuickChatRunCoordinator({
    owner: () => state.owner,
    revision: () => state.revision,
    busy: () => state.busy,
    setBusy: (next: boolean) => { state.busy = next },
    status: (text: string) => { statuses.push(text) },
    statusFromEvent: (value: any) => value?.error || "出错了",
    stopDisabled: () => {},
    clearStream: () => {},
    streaming: () => false,
    render: (messages: any[], running: boolean) => {
      latest.clear()
      renderer.history(messages, running)
      for (const message of messages) latest.set(message.id, renderer.render(message))
    },
    post: async (route: string) => {
      assert.equal(route, "/api/regenerate")
      return { type: "accepted" }
    },
    read: () => new Promise(resolve => { reads.push({ resolve }) }),
    refresh: async () => {},
    select: async () => {},
  })
  const first = { id: "u9", role: "user", content: "重新生成这条" }
  const second = { id: "u10", role: "user", content: "保留这条" }
  let firstRoot = renderer.render(first) as FakeElement
  let secondRoot = renderer.render(second) as FakeElement

  button(secondRoot, "编辑").onclick!()
  let draft = findAll(secondRoot, node => node.tagName === "TEXTAREA")[0]
  draft.value = "异步错误也不能丢的内容"
  draft.oninput!()
  button(firstRoot, "编辑").onclick!()
  button(firstRoot, "重新生成").onclick!()
  await settle()
  assert.equal(state.busy, true, "accepted regeneration enters busy state")

  const busyPoll = run.reconcile("t1", 1)
  reads[0].resolve({ run_status: "llm", messages: [first, second] })
  await busyPoll
  secondRoot = latest.get("u10")!
  draft = findAll(secondRoot, node => node.tagName === "TEXTAREA")[0]
  assert.equal(draft.value, "异步错误也不能丢的内容")
  assert.equal(draft.readOnly, false)
  assert.equal(findAll(latest.get("u9")!, node => node.tagName === "TEXTAREA").length, 0)

  // This is the summoner-web chat.error path: report, then reconcile the SoT.
  statuses.push("regeneration failed")
  renderer.receive({ type: "chat.error", thread_id: "t1", error: "regeneration failed" })
  const errorReconcile = run.reconcile("t1", 1)
  reads[1].resolve({ run_status: "idle", messages: [first, second] })
  await errorReconcile
  assert.equal(state.busy, false)
  secondRoot = latest.get("u10")!
  draft = findAll(secondRoot, node => node.tagName === "TEXTAREA")[0]
  assert.equal(draft.value, "异步错误也不能丢的内容")
  assert.equal(button(secondRoot, "重新生成").disabled, false)
  firstRoot = latest.get("u9")!
  assert.equal(findAll(firstRoot, node => node.tagName === "TEXTAREA").length, 0)
})

test("accepted regeneration keeps its draft through async error, but a confirmed run retires it", async () => {
  const f = fixture()
  const message = { id: "u11", role: "user", content: "原文" }
  f.renderer.history([message], false)
  let root = f.renderer.render(message) as FakeElement
  button(root, "编辑").onclick!()
  let textarea = findAll(root, node => node.tagName === "TEXTAREA")[0]
  textarea.value = "不能丢的提交草稿"
  textarea.oninput!()
  button(root, "重新生成").onclick!()
  await settle()

  root = f.renderer.render(message) as FakeElement
  textarea = findAll(root, node => node.tagName === "TEXTAREA")[0]
  assert.ok(textarea, "transport accepted must not discard the submitted draft")
  assert.equal(textarea.value, "不能丢的提交草稿")
  assert.equal(textarea.readOnly, true, "an unconfirmed submission remains pending")

  f.renderer.receive({ type: "chat.error", thread_id: "t1", error: "regeneration failed" })
  f.renderer.history([message], false)
  root = f.renderer.render(message) as FakeElement
  textarea = findAll(root, node => node.tagName === "TEXTAREA")[0]
  assert.ok(textarea, "the original-history redraw must restore the submitted draft")
  assert.equal(textarea.value, "不能丢的提交草稿")
  assert.equal(textarea.readOnly, false)
  assert.equal(button(root, "重新生成").disabled, false)
  assert.equal(button(root, "取消").disabled, false)

  button(root, "重新生成").onclick!()
  await settle()
  f.renderer.receive({ type: "run_status", thread_id: "t1", status: "llm" })
  root = f.renderer.render(message) as FakeElement
  assert.equal(findAll(root, node => node.tagName === "TEXTAREA").length, 0,
    "a real run confirms the submission and retires its draft")
  f.renderer.receive({ type: "chat.error", thread_id: "t1", error: "late failure" })
  root = f.renderer.render(message) as FakeElement
  assert.equal(findAll(root, node => node.tagName === "TEXTAREA").length, 0,
    "a late error must not resurrect a draft after authoritative confirmation")
})

test("changed authoritative history retires a pending draft without a run event", async () => {
  const f = fixture()
  const original = { id: "u12", role: "user", content: "原文" }
  const updated = { id: "u12", role: "user", content: "已写入历史的修改" }
  f.renderer.history([original], false)
  let root = f.renderer.render(original) as FakeElement
  button(root, "编辑").onclick!()
  const textarea = findAll(root, node => node.tagName === "TEXTAREA")[0]
  textarea.value = "已写入历史的修改"
  textarea.oninput!()
  button(root, "重新生成").onclick!()
  await settle()

  f.renderer.history([updated], false)
  root = f.renderer.render(updated) as FakeElement
  assert.equal(findAll(root, node => node.tagName === "TEXTAREA").length, 0)
  f.renderer.receive({ type: "chat.error", error: "late failure" })
  f.renderer.history([original], false)
  root = f.renderer.render(original) as FakeElement
  assert.equal(findAll(root, node => node.tagName === "TEXTAREA").length, 0,
    "an old tape or late error must not revive an authoritatively committed draft")
})

test("clipboard failures give an actionable status", async () => {
  const f = fixture({ copy: async () => { throw new Error("denied") } })
  const root = f.renderer.render({ id: "a2", role: "assistant", content: "回答" }) as FakeElement
  button(root, "复制").onclick!()
  await settle()
  assert.deepEqual(f.statuses, ["复制失败，请选中文本后重试"])
})
