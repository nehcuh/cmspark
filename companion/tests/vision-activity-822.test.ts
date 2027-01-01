import './helpers/require-isolated-config-825'
import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import fs from 'node:fs'
import { createServer } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { analyzeImage } from '../src/llm/vision-pipeline'
import { getConfig, saveConfig } from '../src/config'
import { ActivityService } from '../src/activity/service'
import { ActivityStore } from '../src/activity/store'
import { activityModelTarget } from '../src/activity/model-config'
import { ACTIVITY_IMAGE_PROMPT, parseActivityImage, extractActivityImage } from '../src/activity/model-extract'
import { QwenVlSession } from '../src/computer/qwen-vl-session'
import { validateActivityMessage } from '../src/activity/validation'

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
const IMAGE = { base64: PNG, width: 1, height: 1, url: '', title: 'owned fixture' }

test('local Gemma extraction disables reasoning and a truncated response keeps its screenshot accessible', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'cmspark-gemma-'))
  const fetchBefore = globalThis.fetch
  const visionBefore = getConfig().vision!
  const service = new ActivityService({ dataDir: directory, recorder: { capture: async () => null } })
  const requests: Array<{ reasoning_effort: string; max_tokens: number; messages: Array<{ content: Array<{ type: string; text?: string }> }> }> = []
  globalThis.fetch = async (_input, init) => {
    requests.push(JSON.parse(String(init?.body)))
    const choice = requests.length === 1
      ? { finish_reason: 'length', message: { content: '', reasoning_content: 'fixture reasoning' } }
      : { finish_reason: 'stop', message: { content: '{"transcript":"请交报告","candidates":[{"title":"交报告","quote":"请交报告"}]}' } }
    return new Response(JSON.stringify({ choices: [choice] }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }
  try {
    saveConfig({ vision: { ...visionBefore, enabled: true, reuse_main_model: false, base_url: 'http://127.0.0.1:1234', model_name: 'google/gemma-4-12b-qat', protocol: 'openai', max_tokens: 1024 } })
    const configured = await service.handle({ type: 'activity.configure', expected_revision: 0,
      expected_model_target: service.state().runtime.model_target_ids?.vision,
      patch: { extraction_mode: 'vision', image_ai_enabled: true, interval_ms: 3000 },
    })
    assert.equal(configured.ok, true)
    const failed = await service.handle({ type: 'activity.import', image_base64: PNG })
    assert.equal(failed.error_code, 'VISION_OUTPUT_LIMIT')
    assert.deepEqual(failed.state, service.state())
    assert.equal(service.state().config.interval_ms, 3000)
    const receipt = new ActivityStore(directory).state().sources[0].recognition
    assert.equal(receipt?.status, 'failed')
    assert.equal(receipt?.status === 'failed' && receipt.code, 'VISION_OUTPUT_LIMIT')
    const sourceId = service.state().sources[0].id
    const source = await service.handle({ type: 'activity.source', source_id: sourceId })
    assert.equal(source.ok, true)
    assert.equal((source.source as { image_data_url: string }).image_data_url, 'data:image/png;base64,' + PNG)
    const customPrompt = '优先提取明确要求群内反馈的任务'
    assert.equal((await service.handle({ type: 'activity.configure', expected_revision: service.state().revision, patch: { extraction_prompt: customPrompt, image_output_tokens: 4096 } })).ok, true)
    assert.equal(service.state().config.image_ai_enabled, true)
    assert.equal((await service.handle({ type: 'activity.analyze', source_id: sourceId })).ok, true)
    assert.equal(service.state().candidates.length, 1)
    // #1078: an unset activity cap defaults to 8000, overriding the legacy generic
    // 1024; the local Gemma floor stays a floor, and an explicit 4096 still wins.
    assert.deepEqual(requests.map(body => [body.reasoning_effort, body.max_tokens]), [['none', 8000], ['none', 4096]])
    const [original, customized] = requests.map(body => body.messages[0].content.find(part => part.type === 'text')?.text)
    assert.equal(original, ACTIVITY_IMAGE_PROMPT)
    assert.ok(customized?.includes(customPrompt))
    assert.ok(customized?.endsWith(ACTIVITY_IMAGE_PROMPT))
  } finally {
    globalThis.fetch = fetchBefore
    saveConfig({ vision: visionBefore })
    await service.stop()
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

test('saved activity rules reach the OCR model and clearing them restores the original request', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'cmspark-extraction-prompt-'))
  const service = new ActivityService({ dataDir: directory, recorder: { capture: async () => null, ocrImage: async () => '小林，请提交报告' } })
  const llm = getConfig().llm
  const requests: Array<{ role: string; content: string }[]> = []
  const server = createServer(async (request, response) => {
    request.setEncoding('utf8')
    let body = ''
    for await (const chunk of request) body += chunk
    requests.push(JSON.parse(body).messages)
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: '{"candidates":[{"title":"提交报告","quote":"请提交报告"},{"title":"虚构事项","quote":"截图中没有这句话"}]}' } }] }))
  })
  try {
    await once(server.listen(0, '127.0.0.1'), 'listening')
    const address = server.address()
    assert.ok(address && typeof address === 'object')
    saveConfig({ llm: { ...llm, base_url: `http://127.0.0.1:${address.port}/v1`, api_key: 'owned-test-key', model_name: 'owned-text', protocol: 'openai' } })
    const configure = (patch: object) => service.handle({ type: 'activity.configure', expected_revision: service.state().revision, patch })
    assert.equal((await configure({ ocr_ai_enabled: true })).ok, true)
    assert.equal((await service.handle({ type: 'activity.import', image_base64: PNG })).ok, true)
    assert.equal(requests.length, 0)
    const analyze = () => service.handle({ type: 'activity.analyze', source_id: service.state().sources[0].id })
    assert.equal((await analyze()).ok, true)
    const rules = '我在群里的昵称是小林。\n只提取分配给我的任务。'
    assert.equal((await configure({ extraction_prompt: rules })).ok, true)
    assert.equal(new ActivityStore(directory).config().extraction_prompt, rules)
    assert.equal(requests.length, 1)
    assert.equal((await configure({ extraction_prompt: 'x'.repeat(2001) })).error_code, 'INVALID_REQUEST')
    assert.equal((await analyze()).ok, true)
    assert.equal(requests[1][0].role, 'system')
    assert.ok(requests[1][0].content.includes(JSON.stringify(rules)))
    assert.ok(requests[1][0].content.endsWith(requests[0][0].content))
    assert.deepEqual(requests[1][1], requests[0][1])
    assert.deepEqual(service.state().candidates.map(candidate => candidate.evidence.quote), ['请提交报告'])
    assert.equal(service.state().todos.length, 0)
    assert.equal((await configure({ extraction_prompt: '' })).ok, true)
    assert.equal((await analyze()).ok, true)
    assert.deepEqual(requests[2], requests[0])
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()))
    saveConfig({ llm })
    await service.stop()
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

test('Anthropic vision sends image blocks with its auth; prompt changes cannot reuse cached descriptions', async () => {
  const previous = globalThis.fetch
  const bodies: any[] = [], requests: any[] = []
  globalThis.fetch = async (input, init) => {
    requests.push({ url: String(input), headers: init?.headers })
    bodies.push(JSON.parse(String(init?.body)))
    return new Response(JSON.stringify({ content: [{ type: 'text', text: `result-${bodies.length}` }], stop_reason: 'end_turn' }), { status: 200 })
  }
  try {
    const config = { enabled: true, base_url: 'https://127.0.0.1:8220/v1', protocol: 'anthropic' as const, api_key: 'owned-test-key', model_name: 'claude-owned-test', timeout_ms: 1000, max_tokens: 4000, cache_ttl_seconds: 60, fallback: 'error' as const }
    assert.equal((await analyzeImage(IMAGE, config, 'Describe')).description, 'result-1')
    assert.equal((await analyzeImage(IMAGE, config, 'Extract tasks')).description, 'result-2')
    assert.equal((await analyzeImage(IMAGE, config, 'Extract tasks')).cached, true)
    assert.equal(requests.length, 2)
    assert.equal(requests[0].url, 'https://127.0.0.1:8220/v1/messages')
    assert.equal(requests[0].headers['x-api-key'], 'owned-test-key')
    assert.equal(requests[0].headers.Authorization, undefined)
    assert.deepEqual(bodies[0].messages[0].content[0], { type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG } })
    assert.equal(bodies[1].messages[0].content[1].text, 'Extract tasks')
    assert.equal(bodies[1].max_tokens, 4000)
  } finally { globalThis.fetch = previous }
})

test('image import goes directly to the selected extractor, binds consent, redacts keys, and keeps candidate evidence', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'cmspark-822-'))
  let calls = 0
  const service = new ActivityService({ dataDir: directory, recorder: { capture: async () => assert.fail('capture not requested'), ocrImage: async () => assert.fail('image mode must not require OCR') },
    extract: async () => assert.fail('image mode must not call main text LLM'),
    extractImage: async (source, image, config) => {
      calls++; assert.deepEqual(image, Buffer.from(PNG, 'base64')); assert.equal(config.dedicated_vision?.api_key, 'private-image-key')
      return parseActivityImage(JSON.stringify({ transcript: '项目群\n小王：请提交方案', candidates: [{ title: '提交方案', quote: '请提交方案', sender: '小王', group: '项目群' }, { title: '编造', quote: '截图里没有这句话' }] }), source)
    },
  })
  try {
    const configure = async (patch: object) => service.handle({ type: 'activity.configure', expected_revision: service.state().revision, patch })
    assert.equal((await configure({ extraction_mode: 'dedicated', dedicated_vision: { base_url: 'https://private.example/v1', model_name: 'private-vl', api_key: 'private-image-key', protocol: 'anthropic' }, image_ai_enabled: false, ocr_ai_enabled: true })).ok, true)
    assert.equal((await service.handle({ type: 'activity.import', image_base64: PNG })).ok, true)
    assert.equal(calls, 0, 'OCR consent cannot authorize images')
    assert.equal((await configure({ image_ai_enabled: true })).ok, true)
    const source = service.state().sources[0]
    assert.equal((await service.handle({ type: 'activity.analyze', source_id: source.id })).ok, true)
    assert.equal(calls, 1)
    assert.equal(service.state().candidates.length, 1)
    assert.equal(service.state().todos.length, 0)
    assert.ok(service.store.source(source.id).ocr_text.includes('请提交方案'))
    assert.equal(service.state().candidates[0].evidence.quote, '请提交方案')
    assert.equal(service.state().candidates[0].due_at, null)
    assert.equal(JSON.stringify(await service.handle({ type: 'activity.state' })).includes('private-image-key'), false)
    assert.equal(service.state().config.dedicated_vision?.api_key_set, true)
    assert.equal((await configure({ dedicated_vision: { base_url: 'https://private.example/v1', model_name: 'private-vl', api_key: '', protocol: 'anthropic' } })).ok, true)
    assert.equal(service.store.config().dedicated_vision?.api_key, 'private-image-key', 'same endpoint preserves saved credential')
    assert.equal((await configure({ dedicated_vision: { base_url: 'https://other.example/v1', model_name: 'other-vl', api_key: '', protocol: 'openai' } })).ok, true)
    assert.equal(service.state().config.image_ai_enabled, false)
    assert.equal((await service.handle({ type: 'activity.analyze', source_id: source.id })).ok, false)
    assert.equal(service.store.config().dedicated_vision?.api_key, '', 'another endpoint must never receive the saved credential')
    assert.equal(service.state().config.dedicated_vision?.api_key_set, false)
    assert.equal(validateActivityMessage({ type: 'activity.configure', expected_revision: 0, patch: { image_ai_consent: 'forged' } }), false)
  } finally { await service.stop(); fs.rmSync(directory, { recursive: true, force: true }) }
})

test('authorized Qwen import skips OCR and cloud text paths; changing reused global target expires consent', async () => {
  const original = getConfig().vision!
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'cmspark-822-local-'))
  let calls = 0
  const service = new ActivityService({ dataDir: directory, recorder: { capture: async () => null }, extract: async () => assert.fail('cloud text path used'),
    extractImage: async (source, _image, config) => { calls++; assert.equal(config.extraction_mode, 'qwen'); return parseActivityImage('{"transcript":"请提交方案","candidates":[{"title":"交方案","quote":"请提交方案"}]}', source) },
  })
  try {
    let reply = await service.handle({ type: 'activity.configure', expected_revision: service.state().revision, expected_model_target: service.state().runtime.model_target_ids?.qwen, patch: { extraction_mode: 'qwen', image_ai_enabled: true } })
    assert.equal(reply.ok, true)
    reply = await service.handle({ type: 'activity.import', image_base64: PNG })
    assert.equal(reply.ok, true); assert.equal(calls, 1); assert.equal(service.state().candidates.length, 1)
    saveConfig({ vision: { ...original, enabled: true, reuse_main_model: false } })
    assert.equal((await service.handle({ type: 'activity.configure', expected_revision: service.state().revision, expected_model_target: service.state().runtime.model_target_ids?.vision, patch: { extraction_mode: 'vision', image_ai_enabled: true } })).ok, true)
    const before = activityModelTarget(service.store.config()).id
    saveConfig({ vision: { ...getConfig().vision!, model_name: 'changed-after-image-consent' } })
    assert.notEqual(activityModelTarget(service.store.config()).id, before)
    assert.equal(service.state().config.image_ai_enabled, false)
    assert.equal((await service.handle({ type: 'activity.analyze', source_id: service.state().sources[0].id })).ok, false)
  } finally { saveConfig({ vision: original }); await service.stop(); fs.rmSync(directory, { recursive: true, force: true }) }
})

test('revoking image consent cancels the active result before transcript/candidate persistence', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'cmspark-822-cancel-'))
  let release!: () => void, started!: () => void
  const ready = new Promise<void>(resolve => { started = resolve })
  const hold = new Promise<void>(resolve => { release = resolve })
  const service = new ActivityService({ dataDir: directory, recorder: { capture: async () => null }, extractImage: async source => {
    started(); await hold; return parseActivityImage('{"transcript":"请提交方案","candidates":[{"title":"交方案","quote":"请提交方案"}]}', source)
  } })
  try {
    await service.handle({ type: 'activity.configure', expected_revision: 0, expected_model_target: service.state().runtime.model_target_ids?.qwen, patch: { extraction_mode: 'qwen', image_ai_enabled: true } })
    const pending = service.handle({ type: 'activity.import', image_base64: PNG })
    await ready
    assert.equal((await service.handle({ type: 'activity.configure', expected_revision: service.state().revision, patch: { image_ai_enabled: false } })).ok, true)
    release()
    assert.equal((await pending).ok, false)
    assert.equal(service.state().candidates.length, 0)
    assert.equal(service.store.source(service.state().sources[0].id).ocr_text, '')
  } finally { release(); await service.stop(); fs.rmSync(directory, { recursive: true, force: true }) }
})

test('production Qwen extraction uses only its local session and cleans up the temporary image', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'cmspark-822-worker-'))
  const previous = { prepare: QwenVlSession.prototype.prepare, analyze: QwenVlSession.prototype.analyze, dispose: QwenVlSession.prototype.dispose, fetch: globalThis.fetch }
  let imageFile = '', disposed = 0
  QwenVlSession.prototype.prepare = async () => {}
  QwenVlSession.prototype.analyze = async (file, prompt) => {
    imageFile = file; assert.deepEqual(fs.readFileSync(file), Buffer.from(PNG, 'base64'))
    assert.ok(prompt.includes('关注明确分派的任务'))
    assert.ok(prompt.endsWith(ACTIVITY_IMAGE_PROMPT))
    return '{"transcript":"请提交方案","candidates":[{"title":"交方案","quote":"请提交方案"}]}'
  }
  QwenVlSession.prototype.dispose = async () => { disposed++ }
  globalThis.fetch = async () => assert.fail('local Qwen may not use a cloud provider')
  try {
    const config = { enabled: false, allowed_apps: [], interval_ms: 30000, ocr_ai_enabled: false, retention_days: 14, max_storage_mb: 512, extraction_mode: 'qwen' as const, extraction_prompt: '关注明确分派的任务', image_ai_enabled: true, image_ai_consent: '' }
    config.image_ai_consent = activityModelTarget(config).id
    const result = await extractActivityImage({ id: 'owned', app_id: 'manual.screenshot', app_name: 'owned', origin: 'manual_import', window_title: '', captured_at: new Date().toISOString(), ocr_text: '', sha256: '', bytes: 0 }, Buffer.from(PNG, 'base64'), config, directory, new AbortController().signal)
    assert.equal(result.entries.length, 1); assert.equal(disposed, 1); assert.equal(fs.existsSync(imageFile), false)
  } finally {
    Object.assign(QwenVlSession.prototype, { prepare: previous.prepare, analyze: previous.analyze, dispose: previous.dispose })
    globalThis.fetch = previous.fetch; fs.rmSync(directory, { recursive: true, force: true })
  }
})

test('an open consent form cannot authorize a globally changed vision endpoint', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'cmspark-822-stale-target-'))
  const service = new ActivityService({ dataDir: directory })
  const original = getConfig().vision!
  try {
    saveConfig({ vision: { ...original, enabled: true, reuse_main_model: false } })
    const state = service.state(), shownTarget = state.runtime.model_target_ids!.vision
    saveConfig({ vision: { ...getConfig().vision!, base_url: 'https://changed-with-form-open.example/v1' } })
    assert.equal(service.state().revision, state.revision, 'global config writes do not revise activity state')
    const reply = await service.handle({ type: 'activity.configure', expected_revision: state.revision, expected_model_target: shownTarget, patch: { extraction_mode: 'vision', image_ai_enabled: true, interval_ms: 60000 } })
    assert.equal(reply.ok, false); assert.equal(reply.error_code, 'MODEL_TARGET_CHANGED')
    assert.equal(service.state().config.image_ai_enabled, false)
    assert.equal((await service.handle({ type: 'activity.configure', expected_revision: state.revision, expected_model_target: service.state().runtime.model_target_ids!.vision, patch: { extraction_mode: 'vision', image_ai_enabled: true } })).ok, true)
  } finally { saveConfig({ vision: original }); await service.stop(); fs.rmSync(directory, { recursive: true, force: true }) }
})

test('strict vision recognition distinguishes a provider timeout from an empty model reply', async () => {
  const original = globalThis.fetch
  const timer = setTimeout(() => {}, 2000)
  try {
    globalThis.fetch = async (_url, init) => new Promise((_resolve, reject) => {
      const signal = init?.signal!
      if (signal.aborted) reject(signal.reason)
      else signal.addEventListener('abort', () => reject(signal.reason), { once: true })
    })
    const model = { ...getConfig().vision!, base_url: 'http://127.0.0.1:9009/v1', model_name: 'owned-timeout',
      timeout_ms: 50, cache_ttl_seconds: 0, fallback: 'error' as const }
    await assert.rejects(analyzeImage(IMAGE, model, 'owned timeout fixture', undefined, { requireComplete: true }), { code: 'timeout' })
  } finally { clearTimeout(timer); globalThis.fetch = original }
})
