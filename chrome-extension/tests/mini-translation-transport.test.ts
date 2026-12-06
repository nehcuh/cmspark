import assert from 'node:assert/strict'
import test from 'node:test'
import { createMiniRelay } from '../src/background/mini-actions'
import { validMiniTranslationRequest as valid } from '../src/shared/mini/translation-contract'

test('Mini translation requires one material and scopes cancellation to the sending document', () => {
  const runtime = { id: 'test', getURL: (path: string) => 'chrome-extension://test/' + path }
  const base = { type: 'mini.request', id: 'mini-a', document_id: 'doc-a', op: 'translation_run', mode: 'text', language: '日本語', source_language: 'English', expected_target: 'consented', text: 'Hello' }
  assert.ok(valid(base))
  for (const change of [{ image_base64: 'extra' }, { document_id: '' }, { mode: 'layout' }, { source_language: 'wrong' }, { text: 'a'.repeat(16001) }]) assert.equal(valid({ ...base, ...change }), false)
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'chrome')
  Object.defineProperty(globalThis, 'chrome', { configurable: true, value: { runtime } })
  try {
    const relay = createMiniRelay(), outbound: any[] = [], replies: any[] = [], retire: (() => void)[] = []
    const request = (op: string, documentId: string) => relay.request({ ...base, op, document_id: 'impersonated' },
      { id: 'test', url: runtime.getURL('tabs/mini.html'), frameId: 0, documentId }, r => replies.push(r),
      f => { outbound.push(f); return true }, release => retire.push(release))
    assert.equal(request('translation_run', ''), false)
    assert.equal(request('translation_cancel', 'doc-a'), false)
    assert.equal(outbound.length, 0)
    assert.equal(request('translation_run', 'doc-a'), true)
    assert.equal(request('ocr', 'doc-b'), true)
    assert.deepEqual(outbound.map(f => f.document_id), ['doc-a', 'doc-b'])
    retire[0](); retire[0]()
    assert.equal(outbound.length, 3)
    assert.equal(outbound[2].request_id, outbound[0].id)
    assert.equal(outbound[2].document_id, 'doc-a')
    assert.ok(valid(outbound[2]))
    assert.ok(relay.receive({ type: 'mini.result', id: outbound[0].id, ok: true }))
    assert.equal(replies.length, 2)
    relay.receive({ type: 'mini.result', id: outbound[1].id, ok: true, text: 'B' })
    retire[1]()
    assert.equal(outbound.length, 3)
    assert.equal(replies.at(-1).text, 'B')
  } finally {
    if (previous) Object.defineProperty(globalThis, 'chrome', previous)
    else Reflect.deleteProperty(globalThis, 'chrome')
  }
})
