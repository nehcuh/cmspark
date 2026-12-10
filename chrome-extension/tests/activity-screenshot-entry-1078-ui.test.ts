import test from 'node:test'
import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { createActivityFixture } from './helpers/activity-bulk-753'
import { uiHarness, plain, type Fixture } from './helpers/activity-ui-753'

const wait = () => new Promise<void>(resolve => setTimeout(resolve, 0))
async function waitFor(check: () => boolean) {
  for (let index = 0; index < 100; index++) { if (check()) return; await wait() }
  assert.fail('timed out waiting for the fixture service')
}
type Call = { type: string; payload: Record<string, any> }
type UI = ReturnType<typeof uiHarness>

/** Real PersonalWorkspace -> ActivityPanel -> ScreenshotTodoEntry with the real activity service. */
async function withScreenshotUI(run: (fixture: Fixture, ui: UI, calls: Call[]) => Promise<void>, { authorized = false, hash = '', miniClaim = false } = {}) {
  const fixture = await createActivityFixture(); let ui: UI | undefined
  try {
    const entries = (source: any) => [{ title: '整理报告', owner: '', tracker: '', due_at: null, feedback_to: '', feedback_required: false,
      evidence: { source_id: source.id, app_id: source.app_id, group: '', sender: '', message_time: '', quote: '请整理报告' } }]
    let failure: Error | undefined
    fixture.service.extractImage = async (source: any) => {
      if (failure) throw failure
      return { transcript: '请整理报告', entries: entries(source) }
    }
    const before = fixture.state()
    const configured = await fixture.handle({ type: 'activity.configure', id: '1078-configure', expected_revision: fixture.service.store.revision(),
      expected_model_target: before.runtime.model_target_ids.vision, patch: { extraction_mode: 'vision', ...(authorized ? { image_ai_enabled: true } : {}) } })
    assert.equal(configured.ok, true, configured.error)
    fixture.initial = fixture.state()
    assert.equal(fixture.initial.config.image_ai_enabled, authorized)
    assert.match(String(fixture.initial.runtime.model_receiver_id), /^[a-f0-9]{64}$/)
    ui = uiHarness(fixture, { hash, miniClaim, allowConfigure: true })
    ui.controller.snapshotCurrent = true
    const calls: Call[] = []
    ui.controller.mutate = async (type: string, payload: Record<string, any>, _notice: string, accept?: (reply: any) => void) => {
      calls.push({ type, payload: plain(payload) })
      const reply = await fixture.handle({ type, id: '1078-ui-' + calls.length, ...payload })
      if (reply.ok) { ui!.controller.snapshot = reply.state; accept?.(reply); return true }
      ui!.controller.error = reply.error || '操作未确认'
      return false
    }
    await run(fixture, ui, calls)
  } finally { if (ui) await ui.dispose(); fixture.dispose() }
}

/**
 * The workbench reopened on persisted data: the failed saved rows already exist in
 * the store, and the panel is mounted for the first time (no component state from
 * the import that failed). Mirrors「关闭后重新打开工作台 → 活动记录」.
 */
type StoredRow = { status: 'failed' | 'saved'; origin: 'manual_import' | 'foreground' }
async function withReopenedList(run: (fixture: Fixture, ui: UI, calls: Call[], sources: any[]) => Promise<void>,
  { authorized = false, rows = [{ status: 'failed', origin: 'manual_import' }] as StoredRow[] }: { authorized?: boolean; rows?: StoredRow[] } = {}) {
  const fixture = await createActivityFixture(); let ui: UI | undefined
  try {
    const before = fixture.state()
    const configured = await fixture.handle({ type: 'activity.configure', id: '1078-configure', expected_revision: fixture.service.store.revision(),
      expected_model_target: before.runtime.model_target_ids.vision, patch: { extraction_mode: 'vision', ...(authorized ? { image_ai_enabled: true } : {}) } })
    assert.equal(configured.ok, true, configured.error)
    const saved = rows.map((row, index) => fixture.service.store.addSource(fixture.into({
      app_id: row.origin === 'manual_import' ? 'manual.screenshot' : 'fixture.chat.wechat',
      app_name: row.origin === 'manual_import' ? '用户导入截图（应用未核实）' : '微信',
      window_title: row.origin === 'manual_import' ? '' : 'Synthetic group', origin: row.origin, ocr_text: '',
      captured_at: '2026-10-25T08:0' + index + ':00Z',
      recognition: row.status === 'failed'
        ? { status: 'failed', code: 'VISION_OUTPUT_LIMIT', reason: '模型输出被截断', completed_at: '2026-10-25T08:05:00Z' }
        : { status: 'saved', reason: '截图已保存在本机' },
    }), Buffer.from('synthetic-owned-source-bytes-' + index)))
    fixture.initial = fixture.state()
    ui = uiHarness(fixture, { allowConfigure: true })
    ui.controller.snapshotCurrent = true
    const entries = (source: any) => [{ title: '整理报告', owner: '', tracker: '', due_at: null, feedback_to: '', feedback_required: false,
      evidence: { source_id: source.id, app_id: source.app_id, group: '', sender: '', message_time: '', quote: '请整理报告' } }]
    fixture.service.extractImage = async (source: any) => ({ transcript: '请整理报告', entries: entries(source) })
    const calls: Call[] = []
    ui.controller.mutate = async (type: string, payload: Record<string, any>, _notice: string, accept?: (reply: any) => void) => {
      calls.push({ type, payload: plain(payload) })
      const reply = await fixture.handle({ type, id: '1078-list-' + calls.length, ...payload })
      if (reply.ok) { ui!.controller.snapshot = reply.state; accept?.(reply); return true }
      ui!.controller.error = reply.error || '操作未确认'
      return false
    }
    await run(fixture, ui, calls, saved)
  } finally { if (ui) await ui.dispose(); fixture.dispose() }
}

function savedState(fixture: Fixture, id: string) {
  return fixture.state().sources.find((item: any) => item.id === id)
}

function entry(ui: UI) {
  const panel = ui.render().panel
  const node = ui.find(panel, item => item.type?.name === 'ScreenshotTodoEntry')
  return ui.renderComponent('screenshot-1078', node.type, node.props)
}
/** RecentActivitySources is a function component inside ActivityPanel; render it explicitly. */
function listView(ui: UI) {
  const panel = ui.render('activity').panel
  const node = ui.find(panel, item => item.type?.name === 'RecentActivitySources')
  const list = ui.renderComponent('sources-1078', node.type, node.props)
  const confirming = ui.rows(list).some(item => item.type === 'button' && ui.text(item) === '确认并重试')
  return { list, confirming, text: ui.text(list) }
}
const manualSources = (fixture: Fixture) => fixture.state().sources.filter((source: any) => source.origin === 'manual_import')
function refresh(ui: UI, fixture: Fixture) {
  ui.controller.snapshot = fixture.state(); ui.controller.snapshotCurrent = true
}
async function chooseFile(ui: UI) {
  ui.button(entry(ui), '截图录待办').props.onClick()
  const input = ui.find(entry(ui), node => node.type === 'input' && node.props.type === 'file')
  input.props.onChange({ currentTarget: { files: [{ type: 'image/png', size: 1 }], value: 'test.png' } })
  await wait()
  return entry(ui)
}

test('screenshot entry confirms the displayed receiver once and does not persist authorization', async () => withScreenshotUI(async (fixture, ui, calls) => {
  let view = await chooseFile(ui)
  assert.equal(calls.length, 0)
  assert.ok(ui.text(view).includes(fixture.state().runtime.model_target))
  assert.equal(ui.rows(view).some(node => node.type === 'button' && ui.text(node) === '确认并识别待办'), false)
  ui.button(view, '识别待办').props.onClick()
  view = entry(ui)
  assert.ok(ui.text(view).includes('接收方'))
  assert.ok(ui.text(view).includes('仅本次'), ui.text(view))
  await ui.button(view, '确认并识别待办').props.onClick()
  assert.equal(calls.length, 1)
  assert.equal(calls[0].type, 'activity.import')
  assert.equal(calls[0].payload.once, true)
  assert.equal(calls[0].payload.expected_model_target, fixture.initial.runtime.model_receiver_id)
  assert.match(calls[0].payload.expected_model_target, /^[a-f0-9]{64}$/)
  const state = fixture.state()
  assert.equal(state.config.image_ai_enabled, false)
  assert.equal(state.config.enabled, false)
  assert.equal(manualSources(fixture).length, 1)
  await waitFor(() => manualSources(fixture)[0].recognition?.status === 'complete')
  refresh(ui, fixture)
  view = entry(ui)
  assert.ok(ui.text(view).includes('整理报告 · 核对草稿'), ui.text(view))
}))

test('the Mini ticket entry reaches the same one-time confirmation after claiming its screenshot', async () => {
  const ticket = '11111111-2222-4333-8444-555555555555'
  await withScreenshotUI(async (fixture, ui, calls) => {
    entry(ui)
    await wait()
    let view = entry(ui)
    assert.ok(ui.rows(view).some(node => node.type === 'img' && node.props.alt === '待识别的截图'))
    assert.equal(calls.length, 0)
    ui.button(view, '识别待办').props.onClick()
    view = entry(ui)
    await ui.button(view, '确认并识别待办').props.onClick()
    assert.equal(calls.length, 1)
    assert.equal(calls[0].payload.once, true)
    assert.equal(calls[0].payload.expected_model_target, fixture.initial.runtime.model_receiver_id)
  }, { hash: '#todos/capture/mini/' + ticket, miniClaim: true })
})

test('an already authorized entry submits directly without a one-time confirmation', async () => withScreenshotUI(async (fixture, ui, calls) => {
  const view = await chooseFile(ui)
  assert.equal(ui.text(view).includes('仅本次'), false)
  await ui.button(view, '识别待办').props.onClick()
  assert.equal(calls.length, 1)
  assert.equal(calls[0].payload.once, undefined)
  assert.equal(calls[0].payload.expected_model_target, fixture.initial.runtime.model_target_id)
  assert.equal(calls[0].payload.expected_model_target, fixture.initial.runtime.model_receiver_id)
  await waitFor(() => manualSources(fixture).length === 1)
}, { authorized: true }))

test('cancel and a changed receiver both clear the pending confirmation without sending', async () => withScreenshotUI(async (fixture, ui, calls) => {
  let view = await chooseFile(ui)
  ui.button(view, '识别待办').props.onClick()
  view = entry(ui)
  assert.ok(ui.button(view, '确认并识别待办'))
  ui.button(view, '取消').props.onClick()
  view = entry(ui)
  assert.ok(ui.text(view).includes('已取消，截图未发送'), ui.text(view))
  assert.equal(calls.length, 0)
  assert.equal(ui.rows(view).some(node => node.type === 'button' && ui.text(node) === '确认并识别待办'), false)

  ui.button(view, '识别待办').props.onClick()
  view = entry(ui)
  assert.equal(ui.text(view).includes('仅本次'), true)
  ui.controller.snapshot = { ...ui.controller.snapshot, runtime: { ...ui.controller.snapshot.runtime, model_receiver_id: 'f'.repeat(64) } }
  entry(ui)
  view = entry(ui)
  assert.ok(ui.text(view).includes('处理目标已变化，本次未发送'), ui.text(view))
  assert.equal(ui.rows(view).some(node => node.type === 'button' && ui.text(node) === '确认并识别待办'), false)
  assert.equal(calls.length, 0)

  // Reopening shows the new receiver; the server still refuses the stale identity if it is forged.
  ui.button(view, '识别待办').props.onClick()
  view = entry(ui)
  assert.ok(ui.text(view).includes('接收方'))
  await ui.button(view, '确认并识别待办').props.onClick()
  assert.equal(calls.length, 1)
  assert.equal(calls[0].payload.expected_model_target, 'f'.repeat(64))
  assert.equal(manualSources(fixture).length, 0)
  assert.ok(ui.text(entry(ui)).includes('尚未确认提交'), ui.text(entry(ui)))
}))

test('a failed manual source retries through the same one-time confirmation and keeps its screenshot', async () => withScreenshotUI(async (fixture, ui, calls) => {
  let failure: Error | undefined
  // The first extraction fails; the retry succeeds on the same saved source.
  ;(fixture.service as any).extractImage = async (source: any) => {
    if (failure) throw failure
    return { transcript: '请整理报告', entries: [{ title: '整理报告', owner: '', tracker: '', due_at: null, feedback_to: '', feedback_required: false,
      evidence: { source_id: source.id, app_id: source.app_id, group: '', sender: '', message_time: '', quote: '请整理报告' } }] }
  }
  failure = new Error('owned model double is unavailable')
  let view = await chooseFile(ui)
  ui.button(view, '识别待办').props.onClick()
  view = entry(ui)
  await ui.button(view, '确认并识别待办').props.onClick()
  await waitFor(() => manualSources(fixture)[0]?.recognition?.status === 'failed')
  refresh(ui, fixture)
  view = entry(ui)
  assert.ok(ui.text(view).includes('失败'), ui.text(view))
  failure = undefined
  ui.button(view, '重试识别').props.onClick()
  view = entry(ui)
  assert.ok(ui.text(view).includes('仅本次'), ui.text(view))
  await ui.button(view, '确认并重试').props.onClick()
  const retry = calls[calls.length - 1]
  assert.equal(retry.type, 'activity.analyze')
  assert.equal(retry.payload.source_id, manualSources(fixture)[0].id)
  assert.equal(retry.payload.queue_only, true)
  assert.equal(retry.payload.once, true)
  assert.equal(retry.payload.expected_model_target, fixture.initial.runtime.model_receiver_id)
  await waitFor(() => manualSources(fixture)[0].recognition?.status === 'complete')
  const saved = manualSources(fixture)
  assert.equal(saved.length, 1)
  assert.equal(fixture.state().candidates.filter((item: any) => item.evidence?.source_id === saved[0].id).length, 1)
}))

test('an older Companion without a strict receiver is named instead of pretending to send', async () => withScreenshotUI(async (_fixture, ui, calls) => {
  const view = await chooseFile(ui)
  const { model_receiver_id: _omitted, ...runtime } = ui.controller.snapshot.runtime
  ui.controller.snapshot = { ...ui.controller.snapshot, runtime }
  const current = entry(ui)
  await ui.button(current, '识别待办').props.onClick()
  assert.equal(calls.length, 0)
  assert.ok(ui.text(entry(ui)).includes('Companion'), ui.text(entry(ui)))
  assert.equal(ui.text(entry(ui)).includes('截图已提交'), false)
}))

test('the activity settings input states the 8000 default instead of the old model wording', async () => withScreenshotUI(async (_fixture, ui) => {
  let panel = ui.render('activity').panel
  ui.button(panel, '设置应用与隐私').props.onClick()
  panel = ui.render('activity').panel
  const input = ui.find(panel, node => node.type === 'input' && node.props.type === 'number' && node.props.max === 128000)
  assert.match(String(input.props.placeholder), /8000/)
  assert.ok(!String(input.props.placeholder).includes('沿用模型设置'))
}))

test('a reopened workbench retries the saved failed manual row from the source list without reselecting the file', async () => withReopenedList(async (fixture, ui, calls, [source]) => {
  const imageSha = savedState(fixture, source.id).sha256
  let view = listView(ui)
  assert.ok(view.text.includes('最近的采集来源'), view.text)
  assert.ok(view.text.includes('识别失败'), view.text)
  assert.equal(calls.length, 0)

  ui.button(view.list, '重试识别').props.onClick()
  assert.equal(calls.length, 0, 'opening the confirmation must not send anything')
  view = listView(ui)
  assert.ok(view.text.includes('接收方：'), view.text)
  assert.ok(view.text.includes('仅本次重试'), view.text)
  assert.ok(view.text.includes(String(fixture.initial.runtime.model_target)), view.text)
  assert.equal(view.text.includes('接收方：模型输出被截断'), false, 'the failure reason is not the receiver')
  assert.ok(view.confirming, 'the shared one-time confirmation is shown')

  await ui.button(view.list, '确认并重试').props.onClick()
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0], { type: 'activity.analyze', payload: {
    source_id: source.id, queue_only: true, expected_model_target: fixture.initial.runtime.model_receiver_id, once: true } })
  await waitFor(() => savedState(fixture, source.id).recognition?.status === 'complete')
  const state = fixture.state()
  assert.equal(state.sources.filter((item: any) => item.origin === 'manual_import').length, 1, 'the retry adds no second source')
  assert.deepEqual(state.sources.filter((item: any) => item.origin === 'manual_import').map((item: any) => item.sha256), [imageSha],
    'the retry keeps the original saved screenshot')
  assert.equal(state.candidates.filter((item: any) => item.evidence?.source_id === source.id).length, 1)
  assert.equal(state.config.image_ai_enabled, false)
  assert.equal(state.config.enabled, false)
  assert.equal(fixture.service.store.config().image_ai_enabled, false)
  refresh(ui, fixture)
  assert.ok(listView(ui).text.includes('已识别'), 'the row reports the completed retry')
}))

test('a saved manual row without extraction can be confirmed from the list without reselecting the file', async () => withReopenedList(async (fixture, ui, calls, [source]) => {
  let view = listView(ui)
  assert.ok(view.text.includes('截图已保存在本机'), view.text)
  ui.button(view.list, '抽取待办').props.onClick()
  assert.equal(calls.length, 0)
  view = listView(ui)
  assert.ok(view.text.includes('仅本次重试'), view.text)
  await ui.button(view.list, '确认并重试').props.onClick()
  assert.equal(calls.length, 1)
  assert.equal(calls[0].payload.source_id, source.id)
  assert.equal(calls[0].payload.once, true)
  assert.equal(calls[0].payload.expected_model_target, fixture.initial.runtime.model_receiver_id)
  await waitFor(() => savedState(fixture, source.id).recognition?.status === 'complete')
}, { rows: [{ status: 'saved', origin: 'manual_import' }] }))

test('cancel, a changed receiver, or an unavailable target send nothing and persist nothing', async () => withReopenedList(async (fixture, ui, calls, [source]) => {
  const before = plain(fixture.state())
  let view = listView(ui)
  ui.button(view.list, '重试识别').props.onClick()
  view = listView(ui)
  ui.button(view.list, '取消').props.onClick()
  view = listView(ui)
  assert.ok(view.text.includes('已取消，本次未发送'), view.text)
  assert.equal(view.confirming, false)
  assert.equal(calls.length, 0)

  ui.button(view.list, '重试识别').props.onClick()
  view = listView(ui)
  assert.ok(view.confirming)
  ui.controller.snapshot = { ...ui.controller.snapshot, runtime: { ...ui.controller.snapshot.runtime, model_receiver_id: 'f'.repeat(64) } }
  listView(ui)
  view = listView(ui)
  assert.ok(view.text.includes('处理目标已变化，本次未发送'), view.text)
  assert.equal(view.confirming, false)
  assert.equal(calls.length, 0)

  // The reason of an unavailable target is never rendered as the receiver.
  ui.controller.snapshot = { ...ui.controller.snapshot, runtime: { ...ui.controller.snapshot.runtime, model_receiver: undefined, model_unavailable: '请先在「看图与截图」开启截图视觉分析' } }
  view = listView(ui)
  ui.button(view.list, '重试识别').props.onClick()
  view = listView(ui)
  assert.ok(view.text.includes('处理目标不可用'), view.text)
  assert.ok(view.text.includes('请先在「看图与截图」开启截图视觉分析'), view.text)
  assert.equal(view.text.includes('接收方：请先在'), false, 'the unavailable reason is not a receiver')
  assert.equal(view.confirming, false)
  assert.equal(calls.length, 0)

  const after = plain(fixture.state())
  assert.equal(after.config.image_ai_enabled, before.config.image_ai_enabled)
  assert.equal(after.config.enabled, before.config.enabled)
  assert.equal(after.sources.length, before.sources.length)
  assert.equal(savedState(fixture, source.id).recognition?.status, 'failed')
  assert.equal(after.candidates.length, before.candidates.length)
  assert.equal(fixture.service.store.config().image_ai_consent || '', '')
}))

test('automatic failed rows keep the durable-consent rule in the source list', async () => withReopenedList(async (_fixture, ui) => {
  const view = listView(ui)
  assert.ok(view.text.includes('识别失败'), view.text)
  assert.equal(ui.rows(view.list).some(node => node.type === 'button' && ui.text(node) === '重试识别'), false,
    'an automatic source cannot borrow the manual one-time confirmation')
}, { rows: [{ status: 'failed', origin: 'foreground' }] }))

test('an older Companion is named instead of pretending to send from the source list', async () => withReopenedList(async (fixture, ui, calls, [source]) => {
  ui.controller.snapshot = { ...ui.controller.snapshot, runtime: { ...ui.controller.snapshot.runtime, model_receiver_id: undefined } }
  let view = listView(ui)
  ui.button(view.list, '重试识别').props.onClick()
  view = listView(ui)
  assert.ok(view.text.includes('Companion'), view.text)
  assert.equal(view.confirming, false)
  assert.equal(calls.length, 0)
  assert.equal(savedState(fixture, source.id).recognition?.status, 'failed')
}))

test('the todo entry never shows an unavailable reason as the receiver', async () => withScreenshotUI(async (fixture, ui, calls) => {
  let view = await chooseFile(ui)
  ui.controller.snapshot = { ...ui.controller.snapshot, runtime: { ...ui.controller.snapshot.runtime, model_receiver: undefined, model_unavailable: '请先在「看图与截图」开启截图视觉分析' } }
  view = entry(ui)
  assert.ok(ui.text(view).includes('当前处理目标不可用'), ui.text(view))
  assert.equal(ui.text(view).includes('接收方：请先在'), false)
  await ui.button(view, '识别待办').props.onClick()
  view = entry(ui)
  assert.ok(ui.text(view).includes('当前处理目标不可用'), ui.text(view))
  assert.ok(ui.text(view).includes('请先在「看图与截图」开启截图视觉分析'), ui.text(view))
  assert.equal(ui.text(view).includes('仅本次发送'), false)
  assert.equal(calls.length, 0)
  assert.equal(fixture.state().sources.length, 2, 'nothing was imported')
}))
