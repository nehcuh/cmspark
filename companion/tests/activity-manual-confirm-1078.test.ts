import './helpers/require-isolated-config-825'
import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { getConfig, saveConfig } from '../src/config'
import { ActivityService } from '../src/activity/service'
import { ActivityStore } from '../src/activity/store'
import { DEFAULT_ACTIVITY_CONFIG } from '../src/activity/types'
import { ACTIVITY_IMAGE_OUTPUT_TOKENS_DEFAULT, activityVisionConfig } from '../src/activity/model-config'
import { validateActivityMessage } from '../src/activity/validation'
import { parseExtractedCandidates } from '../src/activity/adapters'

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
// Distinct trailing bytes change the sha256 without touching the decoded PNG header.
const png = (mark: number) => Buffer.concat([PNG, Buffer.from([mark, 0x74, 0x6f, 0x64])])
const fresh = () => fs.mkdtempSync(path.join(os.tmpdir(), 'activity1078-'))
const turn = () => new Promise<void>(resolve => setImmediate(resolve))
async function waitFor(check: () => boolean) {
  for (let index = 0; index < 200; index++) { if (check()) return; await turn() }
  assert.fail('timed out waiting for the activity job')
}

/** Loopback OpenAI-compatible double; records the actual wire image and output cap. */
async function visionDouble() {
  const requests: Array<{ path: string; model: string; max_tokens: number; image: string; transcript: string }> = []
  const state = { finish: 'stop' as 'stop' | 'length' }
  const server = createServer(async (request, response) => {
    let payload = ''
    for await (const chunk of request) payload += chunk
    const body = JSON.parse(payload)
    const part = body.messages[0].content[0]
    requests.push({ path: request.url!, model: body.model, max_tokens: body.max_tokens, image: part.image_url?.url ?? '', transcript: '请整理报告' })
    const content = state.finish === 'length' ? '' : JSON.stringify({ transcript: '请整理报告', candidates: [{ title: '整理报告', quote: '请整理报告' }] })
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ choices: [{ finish_reason: state.finish, message: { content } }] }))
  })
  await once(server.listen(0, '127.0.0.1'), 'listening')
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  return { requests, state, base: 'http://127.0.0.1:' + address.port, close: () => new Promise<void>(resolve => server.close(() => resolve())) }
}

test('activity image output cap defaults to decimal 8000 in both image modes and keeps explicit values', async () => {
  const directory = fresh(), original = structuredClone(getConfig()), double = await visionDouble()
  const service = new ActivityService({ dataDir: directory, recorder: { capture: async () => null } })
  const visionTarget = () => service.state().runtime.model_target_ids!.vision!
  const configure = (patch: object, expected = visionTarget()) => service.handle({ type: 'activity.configure', expected_revision: service.store.revision(), expected_model_target: expected, patch })
  const savedSource = (mark: number) => service.store.addSource({ app_id: 'manual.screenshot', app_name: '用户导入截图（应用未核实）', window_title: '',
    origin: 'manual_import', ocr_text: '', captured_at: new Date().toISOString(), recognition: { status: 'saved', reason: '' } }, png(mark))!
  const run = async (mark: number) => {
    const before = double.requests.length
    await service.analyze(savedSource(mark).id)
    await waitFor(() => double.requests.length === before + 1)
    return double.requests[double.requests.length - 1]
  }
  try {
    saveConfig({ llm: { ...original.llm, base_url: double.base + '/main/v1', api_key: 'owned-main-key', model_name: 'owned-main' },
      vision: { ...original.vision!, enabled: true, reuse_main_model: false, base_url: double.base + '/vision/v1', model_name: 'owned-vl', api_key: 'owned-vl-key', max_tokens: 1024, cache_ttl_seconds: 0 } }, { llmKey: true, visionKey: true })
    assert.equal((await configure({ extraction_mode: 'vision', image_ai_enabled: true })).ok, true)
    // Legacy installs wrote the generic 1024 into vision.max_tokens; the todo purpose still defaults to 8000.
    const legacy = await run(1)
    assert.equal(legacy.max_tokens, 8000)
    assert.equal(legacy.path, '/vision/v1/chat/completions')
    assert.equal(legacy.model, 'owned-vl')
    assert.equal(legacy.image, 'data:image/png;base64,' + png(1).toString('base64'))

    assert.equal((await configure({ image_output_tokens: 1024 })).ok, true)
    assert.equal((await run(2)).max_tokens, 1024)
    assert.equal((await configure({ image_output_tokens: 64000 })).ok, true)
    assert.equal((await run(3)).max_tokens, 64000)
    // Clearing the field persists 0 and means "use the purpose default" again.
    assert.equal((await configure({ image_output_tokens: 0 })).ok, true)
    assert.equal(new ActivityStore(directory).config().image_output_tokens, 0)
    assert.equal((await run(4)).max_tokens, 8000)

    const dedicated = { base_url: double.base + '/dedicated/v1', model_name: 'dedicated-vl', api_key: 'owned-dedicated-key', protocol: 'openai' as const }
    assert.equal((await configure({ extraction_mode: 'dedicated', dedicated_vision: dedicated, image_ai_enabled: true, image_output_tokens: 0 }, service.state().runtime.model_target_ids!.dedicated!)).ok, true)
    const dedicatedRequest = await run(5)
    assert.equal(dedicatedRequest.path, '/dedicated/v1/chat/completions')
    assert.equal(dedicatedRequest.model, 'dedicated-vl')
    assert.equal(dedicatedRequest.max_tokens, 8000, 'an unset dedicated cap also defaults to 8000')

    // Title verification and Mini image questions never pass the screenshot-todo fallback.
    const activityConfig = { ...DEFAULT_ACTIVITY_CONFIG, extraction_mode: 'vision' as const }
    assert.equal(activityVisionConfig(activityConfig, getConfig()).max_tokens, 1024)
    assert.equal(activityVisionConfig(activityConfig, getConfig(), ACTIVITY_IMAGE_OUTPUT_TOKENS_DEFAULT).max_tokens, 8000)
    assert.equal(activityVisionConfig({ ...activityConfig, image_output_tokens: 1024 }, getConfig(), ACTIVITY_IMAGE_OUTPUT_TOKENS_DEFAULT).max_tokens, 1024)
    assert.equal(ACTIVITY_IMAGE_OUTPUT_TOKENS_DEFAULT, 8000)
    assert.equal(service.state().runtime.image_output_tokens_default, 8000)
  } finally {
    await service.stop()
    await double.close()
    // Restore this isolated fixture's originally keyless endpoint after the local HTTP double.
    saveConfig({ llm: original.llm, vision: original.vision }, { llmKey: true, visionKey: true, allowEnvironmentEndpoint: !original.llm.api_key })
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

test('a manual image import can be confirmed for one request without persisting authorization', async () => {
  const directory = fresh(), original = structuredClone(getConfig()), double = await visionDouble()
  const service = new ActivityService({ dataDir: directory, recorder: { capture: async () => null } })
  try {
    saveConfig({ vision: { ...original.vision!, enabled: true, reuse_main_model: false, base_url: double.base + '/vision/v1', model_name: 'owned-vl', api_key: 'owned-vl-key', cache_ttl_seconds: 0 } }, { visionKey: true })
    assert.equal((await service.handle({ type: 'activity.configure', expected_revision: service.store.revision(), patch: { extraction_mode: 'vision' } })).ok, true)
    const state = service.state()
    assert.equal(state.config.image_ai_enabled, false)
    assert.equal(state.runtime.image_output_tokens_default, 8000)
    assert.match(String(state.runtime.model_receiver_id), /^[a-f0-9]{64}$/)
    assert.equal(state.runtime.model_receiver, state.runtime.model_target)
    const receiver = String(state.runtime.model_receiver_id)

    const first = await service.handle({ type: 'activity.import', image_base64: png(11).toString('base64'), expected_model_target: receiver, once: true })
    assert.equal(first.ok, true, String(first.error))
    assert.ok(first.source_id)
    await waitFor(() => service.state().candidates.length === 1)
    assert.equal(double.requests.length, 1)
    assert.equal(double.requests[0].max_tokens, 8000)
    assert.equal(double.requests[0].image, 'data:image/png;base64,' + png(11).toString('base64'))
    const after = service.state()
    assert.equal(after.config.image_ai_enabled, false, 'the manual confirmation must not persist consent')
    const stored = new ActivityStore(directory).config()
    assert.equal(stored.image_ai_enabled, false)
    assert.ok(!stored.image_ai_consent, 'no durable consent fingerprint is written')
    assert.equal(stored.enabled, false, 'the manual confirmation must not enable background capture')

    // Without a fresh explicit confirmation the same persisted state refuses the next upload.
    const refused = await service.handle({ type: 'activity.import', image_base64: png(12).toString('base64'), expected_model_target: service.state().runtime.model_target_id })
    assert.equal(refused.ok, false)
    assert.equal(refused.error_code, 'MODEL_TARGET_CHANGED')
    const wrong = await service.handle({ type: 'activity.import', image_base64: png(12).toString('base64'), expected_model_target: 'f'.repeat(64), once: true })
    assert.equal(wrong.ok, false)
    assert.equal(wrong.error_code, 'MODEL_TARGET_CHANGED')
    assert.equal(double.requests.length, 1)
    assert.equal(service.state().sources.length, 1)

    // A stale job cannot commit after the receiver changes underneath it.
    service.store.addCandidates(service.store.sourceMetadata(String(first.source_id)), parseExtractedCandidates(JSON.stringify({ candidates: [{ title: '旧候选', quote: '请整理报告' }] }),
      service.store.sourceMetadata(String(first.source_id))))
    const latched = service.store.addSource({ app_id: 'manual.screenshot', app_name: '用户导入截图（应用未核实）', window_title: '',
      origin: 'manual_import', ocr_text: '', captured_at: new Date().toISOString(), recognition: { status: 'saved', reason: '' } }, png(13))!
    const nextReceiver = String(service.state().runtime.model_receiver_id)
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    ;(service as any).extractImage = async (source: any, image: Buffer, config: any) => {
      await gate
      return { transcript: '请整理报告', entries: parseExtractedCandidates(JSON.stringify({ candidates: [{ title: '迟到候选', quote: '请整理报告' }] }), source) }
    }
    const pending = service.handle({ type: 'activity.analyze', source_id: latched.id, queue_only: true, once: true, expected_model_target: nextReceiver })
    await waitFor(() => service.store.sourceMetadata(latched.id).recognition?.status === 'running')
    saveConfig({ vision: { ...getConfig().vision!, model_name: 'changed-vl' } })
    const submission = await pending
    assert.equal(submission.ok, true)
    release()
    await waitFor(() => service.store.sourceMetadata(latched.id).recognition?.status === 'failed')
    const failed = service.store.sourceMetadata(latched.id).recognition
    assert.equal(failed?.status === 'failed' && failed.code, 'CANCELLED')
    assert.equal(service.state().candidates.some(item => item.title === '迟到候选'), false)

    // A restart still has no persistent authorization for that manual source.
    await service.stop()
    const reopened = new ActivityService({ dataDir: directory, recorder: { capture: async () => null } })
    try {
      const replay = await reopened.handle({ type: 'activity.analyze', source_id: String(first.source_id), queue_only: true })
      assert.equal(replay.ok, false)
      assert.equal(replay.error_code, 'SEMANTIC_CONSENT_REQUIRED')
    } finally { await reopened.stop() }
  } finally {
    await service.stop()
    await double.close()
    saveConfig({ llm: original.llm, vision: original.vision }, { llmKey: true, visionKey: true })
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

test('manual OCR intake in the new-user default can be confirmed once and never enables the switch', async () => {
  const directory = fresh(), original = structuredClone(getConfig())
  const calls: string[] = []
  const service = new ActivityService({ dataDir: directory, recorder: { capture: async () => null, ocrImage: async () => '小林，请整理报告' },
    extract: async source => { calls.push(source.id); return parseExtractedCandidates(JSON.stringify({ candidates: [{ title: '整理报告', quote: '请整理报告', owner: '小林' }] }), { ...source, ocr_text: '小林，请整理报告' }) } })
  try {
    const receiver = String(service.state().runtime.model_receiver_id)
    assert.match(receiver, /^[a-f0-9]{64}$/)
    assert.notEqual(receiver, 'ocr')
    assert.equal(service.state().runtime.model_target_id, 'ocr')
    const reply = await service.handle({ type: 'activity.import', image_base64: png(21).toString('base64'), expected_model_target: receiver, once: true })
    assert.equal(reply.ok, true, String(reply.error))
    await waitFor(() => service.store.sourceMetadata(String(reply.source_id)).recognition?.status === 'complete')
    assert.equal(calls.length, 1)
    assert.equal(service.state().config.ocr_ai_enabled, false)
    assert.equal(new ActivityStore(directory).config().ocr_ai_enabled, false)
    assert.equal(service.state().candidates.length, 1)

    const unconfirmed = await service.handle({ type: 'activity.import', image_base64: png(22).toString('base64'), expected_model_target: 'ocr' })
    assert.equal(unconfirmed.ok, false)
    assert.equal(service.state().sources.length, 1)

    // Changing the main model invalidates the receiver before a late job can commit.
    const latched = service.store.addSource({ app_id: 'manual.screenshot', app_name: '用户导入截图（应用未核实）', window_title: '',
      origin: 'manual_import', ocr_text: '已在别处识别', captured_at: new Date().toISOString(), recognition: { status: 'saved', reason: '' } }, png(23))!
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    ;(service as any).extract = async (source: any) => { await gate; return parseExtractedCandidates(JSON.stringify({ candidates: [{ title: '迟到文本候选', quote: '已在别处识别' }] }), source) }
    const pending = service.handle({ type: 'activity.analyze', source_id: latched.id, queue_only: true, once: true, expected_model_target: receiver })
    await waitFor(() => service.store.sourceMetadata(latched.id).recognition?.status === 'running')
    saveConfig({ llm: { ...getConfig().llm, model_name: 'changed-main-model' } })
    assert.equal((await pending).ok, true)
    release()
    await waitFor(() => service.store.sourceMetadata(latched.id).recognition?.status === 'failed')
    assert.equal(service.state().candidates.some(item => item.title === '迟到文本候选'), false)

    // A background/automatic source cannot borrow the manual one-time grant.
    const captured = service.store.addSource({ app_id: 'fixture.chat.wechat', app_name: '微信', window_title: 'Owned synthetic',
      origin: 'foreground', ocr_text: '', captured_at: new Date().toISOString(), recognition: { status: 'saved', reason: '' } }, png(24))!
    const foreground = await service.handle({ type: 'activity.analyze', source_id: captured.id, queue_only: true, once: true, expected_model_target: String(service.state().runtime.model_receiver_id) })
    assert.equal(foreground.ok, false)
    assert.equal(foreground.error_code, 'INVALID_REQUEST')
    assert.equal(service.state().candidates.some(item => item.title.startsWith('迟到')), false)
  } finally {
    await service.stop()
    saveConfig({ llm: original.llm, vision: original.vision }, { llmKey: true, visionKey: true })
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

test('a failed manual image extraction retries with one confirmation and the original screenshot', async () => {
  const directory = fresh(), original = structuredClone(getConfig()), double = await visionDouble()
  const service = new ActivityService({ dataDir: directory, recorder: { capture: async () => null } })
  try {
    saveConfig({ vision: { ...original.vision!, enabled: true, reuse_main_model: false, base_url: double.base + '/vision/v1', model_name: 'owned-vl', api_key: 'owned-vl-key', cache_ttl_seconds: 0 } }, { visionKey: true })
    await service.handle({ type: 'activity.configure', expected_revision: service.store.revision(), patch: { extraction_mode: 'vision' } })
    const receiver = String(service.state().runtime.model_receiver_id)
    double.state.finish = 'length'
    const intake = await service.handle({ type: 'activity.import', image_base64: png(31).toString('base64'), expected_model_target: receiver, once: true })
    assert.equal(intake.ok, true, String(intake.error))
    await waitFor(() => service.store.sourceMetadata(String(intake.source_id)).recognition?.status === 'failed')
    const failed = service.store.sourceMetadata(String(intake.source_id)).recognition
    assert.equal(failed?.status === 'failed' && failed.code, 'VISION_OUTPUT_LIMIT')
    assert.equal(double.requests.length, 1)

    double.state.finish = 'stop'
    const retry = await service.handle({ type: 'activity.analyze', source_id: String(intake.source_id), queue_only: true, once: true, expected_model_target: receiver })
    assert.equal(retry.ok, true, String(retry.error))
    await waitFor(() => service.store.sourceMetadata(String(intake.source_id)).recognition?.status === 'complete')
    assert.equal(double.requests.length, 2)
    assert.equal(double.requests[1].image, double.requests[0].image, 'retry keeps the saved screenshot')
    assert.equal(service.state().candidates.length, 1)
    assert.equal(service.state().sources.length, 1)
  } finally {
    await service.stop()
    await double.close()
    saveConfig({ llm: original.llm, vision: original.vision }, { llmKey: true, visionKey: true })
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

test('the runtime names an unavailable target instead of presenting its reason as the receiver', async () => {
  const directory = fresh(), original = structuredClone(getConfig())
  const service = new ActivityService({ dataDir: directory, recorder: { capture: async () => null } })
  try {
    saveConfig({ vision: { ...original.vision!, enabled: false } }, { visionKey: true })
    const configured = await service.handle({ type: 'activity.configure', expected_revision: service.store.revision(), patch: { extraction_mode: 'vision' } })
    assert.equal(configured.ok, true, String(configured.error))
    const state = service.state(), reason = '请先在「看图与截图」开启截图视觉分析'
    // Cast keeps this counterexample runnable on the previous head, where the field is absent.
    assert.equal((state.runtime as any).model_unavailable, reason)
    assert.equal((state.runtime as any).model_receiver, undefined, 'the unavailable reason is not a receiver label')
    assert.equal(state.runtime.model_target, reason)
    assert.match(String(state.runtime.model_receiver_id), /^[a-f0-9]{64}$/)

    const source = service.store.addSource({ app_id: 'manual.screenshot', app_name: '用户导入截图（应用未核实）', window_title: '',
      origin: 'manual_import', ocr_text: '', captured_at: new Date().toISOString(),
      recognition: { status: 'failed', code: 'VISION_OUTPUT_LIMIT', reason: '模型输出被截断', completed_at: new Date().toISOString() } }, png(51))!
    const retry = await service.handle({ type: 'activity.analyze', source_id: source.id, queue_only: true, once: true,
      expected_model_target: String(state.runtime.model_receiver_id) })
    assert.equal(retry.ok, false)
    assert.equal(retry.error_code, 'MODEL_UNAVAILABLE')
    assert.equal(service.state().sources.find(item => item.id === source.id)?.recognition?.status, 'failed', 'a refused retry leaves the saved row unchanged')
    assert.equal(service.state().candidates.length, 0)
  } finally {
    await service.stop()
    saveConfig({ llm: original.llm, vision: original.vision }, { llmKey: true, visionKey: true })
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

test('one-time confirmation is a closed protocol: boolean true, strict receiver fingerprint, manual sources only', () => {
  const image = png(41).toString('base64'), receiver = 'a'.repeat(64)
  assert.equal(validateActivityMessage({ type: 'activity.import', image_base64: image, expected_model_target: receiver, once: true }), true)
  assert.equal(validateActivityMessage({ type: 'activity.analyze', source_id: '11111111-1111-4111-8111-111111111111', queue_only: true, expected_model_target: receiver, once: true }), true)
  for (const once of ['true', 1, {}, [], null, false]) assert.equal(validateActivityMessage({ type: 'activity.import', image_base64: image, expected_model_target: receiver, once }), false)
  assert.equal(validateActivityMessage({ type: 'activity.import', image_base64: image, once: true }), false, 'no receiver means no binding')
  assert.equal(validateActivityMessage({ type: 'activity.import', image_base64: image, expected_model_target: 'ocr', once: true }), false, 'mode names are not strict receivers')
  assert.equal(validateActivityMessage({ type: 'activity.analyze', source_id: '11111111-1111-4111-8111-111111111111', queue_only: true, expected_model_target: receiver, once: true, consent: true }), false)
  assert.equal(validateActivityMessage({ type: 'activity.import', image_base64: image, expected_model_target: receiver, once: true, app_id: 'com.claimed.chat' }), false)
})
