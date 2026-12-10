import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createActivityFixture } from './helpers/activity-bulk-753'
import { uiHarness, withUI, plain } from './helpers/activity-ui-753'


test('screenshot intake only offers drafts after the current recognition completes', async () => withUI(async (fixture, ui) => {
  const draft = fixture.candidates[0]
  const source = ui.controller.snapshot.sources.find((item: { id: string }) => item.id === draft.evidence.source_id)
  ui.controller.snapshotCurrent = true
  // This test owns the intake transport, not the one-time confirmation (#1078).
  ui.controller.snapshot = { ...ui.controller.snapshot, config: { ...ui.controller.snapshot.config, ocr_ai_enabled: true } }
  ui.controller.mutate = async (type: string, _payload: unknown, _notice: string, accept: (reply: unknown) => void) => {
    assert.equal(type, 'activity.import')
    accept({ source_id: source.id })
    return true
  }
  function intake() {
    const entry = ui.find(ui.render().panel, node => node.type?.name === 'ScreenshotTodoEntry')
    return ui.renderComponent('screenshot-intake', entry.type, entry.props)
  }
  ui.button(intake(), '截图录待办').props.onClick()
  const input = ui.find(intake(), node => node.type === 'input' && node.props.type === 'file')
  input.props.onChange({ currentTarget: { files: [{ type: 'image/png', size: 1 }], value: 'test.png' } })
  await new Promise<void>(resolve => setTimeout(resolve, 0))
  await ui.button(intake(), '识别待办').props.onClick()

  for (const status of ['queued', 'running', 'failed', 'complete']) {
    source.recognition = { status, completed_at: source.captured_at, reason: '模型不可用', candidates: 1 }
    const rendered = intake()
    assert.equal(ui.text(rendered).includes(draft.title + ' · 核对草稿'), status === 'complete', status)
    assert.equal(ui.find(rendered, node => node.type?.name === 'ManualScreenshotTodo').props.sourceId, source.id)
  }
}))

test('753 actual full-page rows select explicit identities with sibling controls and preserve filtered selection preview', async () => withUI(async (fixture, ui) => {
  let panel = ui.render().panel
  const firstBox = ui.box(panel, 'todo', fixture.todos[0])
  const parent = ui.find(panel, node => node.type === 'div' && Array.isArray(node.props.children) && node.props.children.includes(firstBox))
  assert.equal(parent.props.className, 'cm-personal-selectable')
  assert.equal(parent.props.children.some((node: any) => node?.type === 'button'), true)
  for (const button of ui.rows(panel).filter(node => node.type === 'button')) assert.equal(ui.rows(button).some(node => node.type === 'input'), false)
  ui.select(fixture.todos[0]); panel = ui.select(fixture.todos[1])
  assert.equal(ui.calls.length, 0); assert.ok(ui.text(panel).includes('已选择 2 项'))
  ui.find(panel, node => node.props?.['aria-label'] === '搜索待办及来源').props.onChange({ target: { value: 'no-row-matches-this' } })
  panel = ui.render().panel
  assert.equal(ui.rows(panel).filter(node => node.type === 'input' && node.props.type === 'checkbox').length, 0)
  const preview = ui.find(panel, node => node.type === 'details' && ui.text(node).includes('核对所选'))
  for (const item of fixture.todos.slice(0, 2)) assert.ok(ui.text(preview).includes(item.title))
  assert.ok(ui.text(preview).includes('包含当前筛选外的选择')); assert.equal(ui.calls.length, 0)
  const call = ui.begin(); assert.equal(call.action, 'handling_done')
  assert.deepEqual(plain(call.items), fixture.todos.slice(0, 2).map((item: any) => ({ kind: 'todo', id: item.id, revision: item.revision, title: item.title })))
  assert.equal(call.current(), true)
}))

test('753 actual Today and sidebar do not expose bulk processing controls', async () => {
  const fixture = await createActivityFixture(); let today: ReturnType<typeof uiHarness> | undefined, sidebar: ReturnType<typeof uiHarness> | undefined
  try {
    today = uiHarness(fixture, { initialView: 'today' }); sidebar = uiHarness(fixture, { full: false })
    const panel = today.render('today').panel
    assert.equal(today.rows(panel).some(node => node.props?.['aria-label'] === '批量整理个人事项'), false)
    assert.equal(today.rows(panel).filter(node => node.type === 'input' && node.props.type === 'checkbox').length, 0)
    const side = sidebar.render()
    assert.equal(side.panel, null); assert.equal(side.personal, null)
    assert.equal(sidebar.rows(side.root).some(node => node.props?.['aria-label'] === '批量整理个人事项'), false)
    assert.equal(today.calls.length, 0); assert.equal(sidebar.calls.length, 0)
  } finally { if (today) await today.dispose(); if (sidebar) await sidebar.dispose(); fixture.dispose() }
})

test('900 reloaded legacy candidates stay visible and processable without inventing evidence', async () => {
  const fixture = await createActivityFixture()
  let ui: ReturnType<typeof uiHarness> | undefined
  try {
    const stored = fixture.service.store.state(), normal = stored.candidates[0]
    stored.candidates = [
      { ...normal, id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', title: '缺证据旧候选', evidence: undefined },
      { ...normal, id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', title: '空证据旧候选', evidence: null },
      ...stored.candidates,
    ]
    fs.writeFileSync(path.join(fixture.directory, 'personal-activity', 'state.json'), JSON.stringify(stored))
    const Store = fixture.service.store.constructor as new (root: string) => { state(): any; stateMetadata(): any }
    fixture.initial = new Store(fixture.directory).stateMetadata()
    fixture.service.store.value = new Store(fixture.directory).state()
    fixture.candidates = fixture.initial.candidates
    assert.equal(fixture.initial.candidates.length, 4)
    ui = uiHarness(fixture)
    assert.equal(ui.controller.snapshot.candidates.length, 4)
    const view = ui
    const today = view.render('today').panel
    for (const title of ['缺证据旧候选', '空证据旧候选', 'First candidate', 'Second candidate']) assert.ok(ui.text(today).includes(title), ui.text(today))
    assert.ok(ui.text(today).includes('4 项待确认'))
    ui.button(ui.render().panel, '待整理 4').props.onClick()
    for (const title of ['缺证据旧候选', '空证据旧候选']) {
      ui.find(view.render().panel, node => node.type === 'button' && view.text(node).includes(title)).props.onClick()
      const detail = ui.render().panel
      const source = ui.find(detail, node => node.type?.name === 'SourceEvidence')
      const evidenceView = ui.renderComponent('legacy-evidence-' + title, source.type, source.props)
      assert.ok(ui.text(evidenceView).includes('来源未知（旧记录）'))
      assert.ok(ui.text(evidenceView).includes('没有来源标识或引用文本'))
      assert.equal(ui.text(evidenceView).includes('来源已清理'), false)
      ui.button(detail, '返回列表').props.onClick()
    }
    ui.controller.mutate = async (type: string, payload: any) => {
      assert.equal(type, 'todo.confirm')
      const reply = await fixture.handle({ type, id: 'legacy-ui-confirm', ...payload })
      assert.equal(reply.ok, true, reply.error)
      if (reply.ok) ui!.controller.snapshot = reply.state
      return reply.ok
    }
    ui.find(view.render().panel, node => node.type === 'button' && view.text(node).includes('First candidate')).props.onClick()
    const normalDetail = ui.render().panel
    const normalSource = ui.find(normalDetail, node => node.type?.name === 'SourceEvidence')
    const normalEvidence = ui.renderComponent('normal-evidence', normalSource.type, normalSource.props)
    assert.equal(ui.button(normalEvidence, '查看原始截图').props.disabled, false)
    const editor = ui.find(normalDetail, node => node.type?.name === 'TaskEditor')
    const editorView = ui.renderComponent('normal-editor', editor.type, editor.props)
    ui.find(editorView, node => node.type === 'input' && node.props.required === true && node.props.value === '').props.onChange({ target: { value: '核对负责人' } })
    const updatedEditor = ui.renderComponent('normal-editor', editor.type, editor.props)
    const confirm = ui.button(updatedEditor, '确认并加入待办')
    assert.equal(confirm.props.disabled, false)
    await ui.find(updatedEditor, node => node.type === 'form').props.onSubmit({ preventDefault() {} })
    assert.equal(fixture.state().todos.some((item: any) => item.title === 'First candidate' && item.owner === '核对负责人'), true)
    const pending = fixture.state().candidates.filter((item: any) => item.status === 'pending').length
    assert.equal(pending, 3)
    assert.ok(ui.text(ui.render().panel).includes(`待整理 ${pending}`), ui.text(ui.render().panel))
    assert.equal(fixture.state().todos.some((item: any) => item.title === 'First candidate' && item.owner === '核对负责人'), true)
    ui.find(view.render().panel, node => node.type === 'button' && view.text(node).includes('缺证据旧候选')).props.onClick()
    const legacyDetail = ui.render().panel
    const legacyEditor = ui.find(legacyDetail, node => node.type?.name === 'TaskEditor')
    const legacyEditorView = ui.renderComponent('legacy-editor', legacyEditor.type, legacyEditor.props)
    ui.find(legacyEditorView, node => node.type === 'input' && node.props.required === true && node.props.value === '').props.onChange({ target: { value: '旧记录负责人' } })
    const updatedLegacyEditor = ui.renderComponent('legacy-editor', legacyEditor.type, legacyEditor.props)
    assert.equal(ui.button(updatedLegacyEditor, '确认并加入待办').props.disabled, false)
    await ui.find(updatedLegacyEditor, node => node.type === 'form').props.onSubmit({ preventDefault() {} })
    const confirmedLegacy = fixture.state().todos.find((item: any) => item.title === '缺证据旧候选' && item.owner === '旧记录负责人')
    assert.ok(confirmedLegacy)
    assert.equal(confirmedLegacy.evidence, undefined)
    const remaining = fixture.state().candidates.filter((item: any) => item.status === 'pending').length
    assert.equal(remaining, 2)
    assert.ok(ui.text(ui.render().panel).includes(`待整理 ${remaining}`), ui.text(ui.render().panel))
  } finally { if (ui) await ui.dispose(); fixture.dispose() }
})

test('753 actual bulk actions distinguish handled feedback and candidate dismissal without confirming unknown owners', async () => withUI(async (fixture, ui) => {
  ui.select(fixture.todos[0])
  ui.button(ui.render().panel, '记录所选已处理').props.onClick()
  assert.ok(ui.text(ui.render().panel).includes('需要反馈的事项仍保持待反馈'))
  ui.button(ui.render().panel, '取消').props.onClick(); assert.equal(ui.calls.length, 0)
  const feedback = ui.begin('记录所选已反馈')
  assert.equal(feedback.action, 'feedback_done'); assert.equal(feedback.items[0].id, fixture.todos[0].id)
  assert.ok(ui.text(ui.render().panel).includes('不会向来源聊天发送消息'))
  await ui.settle(feedback, feedback.items.map(item => ({ ...item, status: 'not_sent', message: 'Controlled UI boundary' })))
  ui.button(ui.render().panel, '清除选择').props.onClick()
  ui.find(ui.render().panel, node => node.type === 'button' && ui.text(node).startsWith('待整理 ')).props.onClick()
  assert.equal(fixture.candidates.every((item: any) => item.owner === ''), true)
  ui.select(fixture.candidates[0], 'candidate'); ui.select(fixture.candidates[1], 'candidate')
  let panel = ui.render().panel
  assert.equal(ui.rows(panel).some(node => node.type === 'button' && /记录所选已处理|记录所选已反馈/.test(ui.text(node))), false)
  ui.button(panel, '忽略所选候选').props.onClick(); panel = ui.render().panel
  assert.ok(ui.text(panel).includes('来源记录保留'))
  ui.button(panel, '确认逐项保存').props.onClick()
  const dismiss = ui.calls[1]; assert.equal(dismiss.action, 'dismiss')
  assert.deepEqual(plain(dismiss.items).map((item: any) => item.id), fixture.candidates.map((item: any) => item.id))
  assert.equal(ui.calls.some(call => /confirm|create|remind/.test(call.action)), false)
  assert.equal(fixture.state().todos.length, 3); assert.equal(fixture.state().candidates.every((item: any) => item.status === 'pending'), true)
}))

test('753 actual mounted TodoPanel cancels continuation on hidden view safety priority selection ABA and unmount', async () => {
  for (const mode of ['hidden', 'security', 'computer', 'settings', 'selection-aba', 'unmount']) await withUI(async (fixture, ui) => {
    ui.select(fixture.todos[0]); const call = ui.begin(); assert.equal(call.current(), true)
    ui.defer()
    if (mode === 'hidden') ui.navigate('chat')
    if (mode === 'security') ui.setState({ pendingSecurityConfirmations: [{ id: 'controlled-UI-only-blocker' }] })
    if (mode === 'computer') ui.setState({ computerTask: { status: 'running' } })
    if (mode === 'settings') ui.setState({ settingsOpen: true })
    if (mode === 'selection-aba') ui.selectionABA()
    if (mode === 'unmount') ui.unmount(); else ui.render()
    assert.equal(call.current(), false, mode)
    ui.flush()
    assert.equal(call.current(), false, mode)
  })
})

test('753 actual clear and changed list invalidate continuation while expired item selection remains visible until explicit clear', async () => withUI(async (fixture, ui) => {
  ui.select(fixture.todos[0]); const call = ui.begin(); assert.equal(call.current(), true)
  ui.button(ui.render().panel, '清除选择').props.onClick(); ui.render(); assert.equal(call.current(), false)
  await ui.settle(call, call.items.map(item => ({ ...item, status: 'not_sent', message: 'Selection cleared at controlled UI port' })))
  ui.select(fixture.todos[1]); const filtered = ui.begin()
  ui.find(ui.render().panel, node => node.props?.['aria-label'] === '搜索待办及来源').props.onChange({ target: { value: 'retained-selection' } })
  ui.render(); assert.equal(filtered.current(), false)
  await ui.settle(filtered, filtered.items.map(item => ({ ...item, status: 'not_sent', message: 'List changed at controlled UI port' })))
  ui.button(ui.render().panel, '清除选择').props.onClick()
  ui.find(ui.render().panel, node => node.props?.['aria-label'] === '搜索待办及来源').props.onChange({ target: { value: '' } })
  ui.select(fixture.todos[2])
  const changed = await fixture.handle({ type: 'todo.update', id: 'ui-source-stale', todo_id: fixture.todos[2].id, expected_revision: fixture.todos[2].revision, patch: { handling_status: 'done' } })
  assert.equal(changed.ok, true); ui.controller.snapshot = changed.state
  const panel = ui.render().panel
  assert.ok(ui.text(panel).includes('选择中的事项或连接已有变化'))
  assert.ok(ui.text(panel).includes(fixture.todos[2].title))
  assert.equal(ui.button(panel, '记录所选已处理').props.disabled, true)
  ui.button(panel, '清除选择').props.onClick()
  assert.ok(ui.text(ui.render().panel).includes('已选择 0 项'))
}))

test('753 actual UI retains distinct per-item results and the original selection without automatic resubmission', async () => withUI(async (fixture, ui) => {
  for (const todo of fixture.todos) ui.select(todo)
  const call = ui.begin()
  // Real service creates the acknowledged persisted item. Remaining statuses are
  // controlled UI-port outcomes, not fabricated service replies or native proof.
  const reply = await fixture.handle({ type: 'todo.update', id: 'ui-confirmed-source', todo_id: call.items[0].id, expected_revision: call.items[0].revision, patch: { handling_status: 'done' } })
  assert.equal(reply.ok, true)
  const saved = reply.state.todos.find((item: any) => item.id === call.items[0].id)
  assert.equal(saved.revision, call.items[0].revision + 1); assert.equal(saved.handling_status, 'done')
  ui.controller.snapshot = reply.state
  const outcomes = call.items.map((item: any, index: number) => ({ ...item, status: index === 0 ? 'confirmed' : index === 1 ? 'unconfirmed' : 'not_sent', message: ['后台已确认保存', '已发送但回执未确认', '未发送'][index] }))
  await ui.settle(call, outcomes)
  const panel = ui.render().panel, text = ui.text(panel)
  assert.ok(text.includes('后台确认 1 项，未确认 1 项，未发送 1 项'))
  assert.ok(text.includes('选择保留，不会自动重试'))
  assert.ok(text.includes('已选择 3 项'))
  for (const todo of fixture.todos) assert.ok(text.includes(todo.title))
  assert.equal(ui.calls.length, 1); assert.equal(ui.controller.snapshot.revision, reply.state.revision)
  assert.ok(text.includes('选择中的事项或连接已有变化'))
}))


test('752 actual real-source APP search retains only matching todos and pending candidates', async () => withUI(async (fixture, ui) => {
  const sources = fixture.initial.sources
  assert.equal(sources.length, 2)
  for (const source of sources) for (const query of [source.app_name, source.app_id]) {
    let panel = ui.render().panel
    ui.find(panel, node => node.props?.['aria-label'] === '搜索待办及来源').props.onChange({ target: { value: query } })
    panel = ui.render().panel
    const selected = ui.rows(panel).filter(node => node.props?.className === 'cm-personal-row-title').map(node => ui.text(node))
    const expected = fixture.todos.filter((todo: any) => todo.evidence.app_id === source.app_id).map((todo: any) => todo.title)
    assert.ok(expected.length > 0); assert.deepEqual(selected.sort(), expected.sort())
    ui.find(panel, node => node.type === 'button' && ui.text(node).startsWith('待整理 ')).props.onClick()
    panel = ui.render().panel
    const candidates = ui.rows(panel).filter(node => node.props?.className === 'cm-personal-row-title').map(node => ui.text(node))
    const expectedCandidates = fixture.candidates.filter((candidate: any) => candidate.evidence.app_id === source.app_id).map((candidate: any) => candidate.title)
    assert.ok(expectedCandidates.length > 0); assert.deepEqual(candidates.sort(), expectedCandidates.sort())
    ui.button(panel, '全部待处理').props.onClick()
  }
  assert.equal(ui.calls.length, 0)
}))

test('796 running app picker reaches all 20 apps across pages and preserves cross-page selection', async () => withUI(async (fixture, ui) => {
  let panel = ui.render('activity').panel
  ui.button(panel, '设置应用与隐私').props.onClick()
  panel = ui.render('activity').panel
  assert.ok(ui.text(panel).includes('选择正在运行的应用'), ui.text(panel))
  ui.button(panel, '选择正在运行的应用').props.onClick()
  await new Promise(resolve => setTimeout(resolve, 0))
  await new Promise(resolve => setTimeout(resolve, 0))
  panel = ui.render('activity').panel

  const visible = () => ui.rows(panel).filter(node => node.type === 'label' && node.props.className === 'cm-personal-check').map(node => ui.text(node))
  const checkbox = (name: string) => {
    const label = ui.find(panel, node => node.type === 'label' && ui.text(node).includes(name))
    return ui.rows(label).find(node => node.type === 'input')
  }
  const next = () => { ui.button(panel, '下一页').props.onClick(); panel = ui.render('activity').panel }
  const previous = () => { ui.button(panel, '上一页').props.onClick(); panel = ui.render('activity').panel }

  assert.equal(visible().length, 6)
  assert.ok(visible().some(name => name.includes('应用 01')))
  assert.ok(visible().some(name => name.includes('应用 06')))
  assert.equal(visible().some(name => name.includes('应用 07')), false)
  assert.ok(ui.text(panel).includes('第 1 / 4 页 · 共 20 个应用'))
  assert.equal(ui.button(panel, '上一页').props.disabled, true)

  next()
  assert.ok(ui.text(panel).includes('第 2 / 4 页'))
  assert.ok(visible().some(name => name.includes('应用 07')))
  assert.ok(visible().some(name => name.includes('应用 12')))
  checkbox('应用 12').props.onChange({ target: { checked: true } })
  panel = ui.render('activity').panel

  next()
  assert.ok(ui.text(panel).includes('第 3 / 4 页'))
  checkbox('应用 18').props.onChange({ target: { checked: true } })
  panel = ui.render('activity').panel

  next()
  assert.equal(visible().length, 2)
  assert.ok(visible().some(name => name.includes('应用 19')))
  assert.ok(visible().some(name => name.includes('应用 20')))
  assert.ok(ui.text(panel).includes('第 4 / 4 页'))
  assert.ok(ui.text(panel).includes('已选择 2 / 20 个'))
  assert.equal(ui.button(panel, '下一页').props.disabled, true)

  // The original first/last-page and selection assertions remain above.
  // Saving must also pass the actual UI validator and real service/store.
  checkbox('应用 20').props.onChange({ target: { checked: true } })
  panel = ui.render('activity').panel
  previous()
  assert.equal(checkbox('应用 18').props.checked, true)
  previous()
  assert.equal(checkbox('应用 12').props.checked, true)
  assert.equal(ui.activityApps.length, 20)
  assert.equal(new Set(ui.activityApps.map(app => app.app_id)).size, 20)
  assert.equal(ui.activityApps.every(app => /^linux\.[a-f0-9]{64}$/.test(app.app_id)), true)
  assert.equal(ui.configurationCalls.length, 0, 'selection alone must not save')
  const before = fixture.state()
  let prevented = 0
  const form = ui.find(panel, node => node.type === 'form')
  form.props.onSubmit({ preventDefault() { prevented++ } })
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.equal(prevented, 1)
  assert.equal(ui.configurationCalls.length, 1, 'actual form validation must reach the controlled service')
  const call = ui.configurationCalls[0], reply = await call.promise
  assert.equal(call.action, 'activity.configure')
  assert.equal(call.payload.expected_revision, before.revision)
  assert.equal(reply.ok, true)
  const expected = [11, 17, 19].map(index => ui.activityApps[index].app_id)
  assert.deepEqual(plain(call.payload.patch.allowed_apps), expected)
  assert.equal(reply.state.revision, before.revision + 1)
  assert.deepEqual(reply.state.config.allowed_apps, expected)
  assert.equal(reply.state.config.enabled, false, 'saving scope must not start collection')
  assert.deepEqual(fixture.state().config.allowed_apps, expected)
  assert.equal(fixture.state().revision, reply.state.revision)
  const persisted = JSON.parse(fs.readFileSync(path.join(fixture.directory, 'personal-activity/state.json'), 'utf8'))
  assert.deepEqual(persisted.config.allowed_apps, expected)
  assert.equal(persisted.revision, reply.state.revision)
  assert.equal(persisted.config.enabled, false)
  const refreshed = await fixture.handle({ type: 'activity.state', id: 'controlled-read-saved-scope' })
  assert.equal(refreshed.ok, true)
  assert.deepEqual(refreshed.state.config, persisted.config)
  assert.equal(ui.configurationCalls.length, 1, 'no automatic second save')
}, { allowConfigure: true }))


test('822 actual model form separates image consent, clears it on mode changes, and submits the displayed target', async () => withUI(async (fixture, ui) => {
  ui.controller.snapshot.runtime.chat_scope_supported = true
  let panel = ui.render('activity').panel
  ui.button(panel, '设置应用与隐私').props.onClick()
  panel = ui.render('activity').panel
  const mode = () => ui.find(panel, node => node.type === 'select' && ui.rows(node).some(child => child.type === 'option' && child.props.value === 'qwen'))
  const consent = () => ui.find(panel, node => node.type === 'input' && node.props.type === 'checkbox' && ui.rows(panel).some(label => label.type === 'label' && ui.text(label).includes('允许所选图像模型读取') && ui.rows(label).includes(node)))
  const titleConsent = () => ui.find(panel, node => node.type === 'input' && node.props.type === 'checkbox' && ui.rows(panel).some(label => label.type === 'label' && ui.text(label).includes('辅助核验聊天标题') && ui.rows(label).includes(node)))
  assert.equal(mode().props.value, 'ocr')
  mode().props.onChange({ target: { value: 'vision' } }); panel = ui.render('activity').panel
  assert.equal(titleConsent().props.checked, false)
  titleConsent().props.onChange({ target: { checked: true } }); panel = ui.render('activity').panel
  assert.equal(titleConsent().props.checked, true)
  const shownTarget = ui.controller.snapshot.runtime.model_target_ids.vision
  assert.equal(consent().props.checked, false)
  consent().props.onChange({ target: { checked: true } }); panel = ui.render('activity').panel
  assert.equal(consent().props.checked, true)
  mode().props.onChange({ target: { value: 'qwen' } }); panel = ui.render('activity').panel
  assert.equal(consent().props.checked, false, 'changing image mode requires a fresh decision')
  mode().props.onChange({ target: { value: 'vision' } }); panel = ui.render('activity').panel
  consent().props.onChange({ target: { checked: true } }); panel = ui.render('activity').panel
  assert.equal(titleConsent().props.checked, false, 'new model selection requires separate title consent')
  const snapshot = ui.controller.snapshot
  ui.controller.snapshot = { ...snapshot, runtime: { ...snapshot.runtime, model_target_ids: { ...snapshot.runtime.model_target_ids, vision: '0'.repeat(64) }, model_targets: { ...snapshot.runtime.model_targets, vision: 'changed while the form was open' } } }
  panel = ui.render('activity').panel
  assert.equal(ui.text(panel).includes('changed while the form was open'), false)
  ui.find(panel, node => node.type === 'form').props.onSubmit({ preventDefault() {} })
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.equal(ui.configurationCalls.length, 0, 'changed target metadata cannot authorize the open form')
  panel = ui.render('activity').panel
  assert.ok(ui.text(panel).includes('设置或图像处理目标已变化'))
  ui.controller.snapshot = snapshot
  panel = ui.render('activity').panel
  ui.find(panel, node => node.type === 'form').props.onSubmit({ preventDefault() {} })
  await new Promise(resolve => setTimeout(resolve, 0))
  const call = ui.configurationCalls[0], reply = await call.promise
  assert.equal(call.payload.patch.extraction_mode, 'vision')
  assert.equal(call.payload.patch.image_ai_enabled, true)
  assert.equal(call.payload.patch.title_ai_enabled, false)
  assert.equal(call.payload.patch.ocr_ai_enabled, false)
  assert.equal(call.payload.expected_model_target, shownTarget)
  assert.equal(reply.ok, true)
  assert.equal(fixture.state().config.extraction_mode, 'vision')
}, { initialView: 'activity', allowConfigure: true }))
