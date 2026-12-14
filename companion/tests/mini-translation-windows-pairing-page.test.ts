import assert from 'node:assert/strict'
import test from 'node:test'
import vm from 'node:vm'
import {
  describePairingPage,
  isPairingPageReady,
  pairingPageStateExpression,
  probePairingPage,
  readPairingPageState,
  type PairingPageState,
} from './helpers/mini-pairing-page'

const EXTENSION_ID = 'a'.repeat(32)
const PAIRING_URL = `chrome-extension://${EXTENSION_ID}/sidepanel.html`
const ready = (state: PairingPageState) => isPairingPageReady({ state, problem: null }, PAIRING_URL, EXTENSION_ID)

// Closed fields of the documents a pairing tab was observed in (Chrome for Testing 155.0.8059.84, the
// browser's network service killed right before the tab was created).
const INITIAL_EMPTY_DOCUMENT: PairingPageState = { href: 'about:blank', readyState: 'complete', runtimeId: null }
const COMMITTED_LOADING: PairingPageState = { href: PAIRING_URL, readyState: 'loading', runtimeId: EXTENSION_ID }
const COMMITTED_COMPLETE: PairingPageState = { href: PAIRING_URL, readyState: 'complete', runtimeId: EXTENSION_ID }

// Run the tab expression against a stand-in document: `chrome` absent from the stand-in is absent in the page.
function answerFrom(document: { href: string; readyState: string; chrome?: unknown }): unknown {
  const page: Record<string, unknown> = { location: { href: document.href }, document: { readyState: document.readyState } }
  if (document.chrome !== undefined) page.chrome = document.chrome
  return vm.runInNewContext(pairingPageStateExpression(), page)
}

test('#1090 the initial empty document satisfies the previous readiness check and is not the pairing page', () => {
  const state = readPairingPageState(answerFrom({ href: 'about:blank', readyState: 'complete', chrome: {} }))
  assert.deepEqual(state, INITIAL_EMPTY_DOCUMENT)
  // The check the acceptance test used before this change: already true while the tab still shows about:blank.
  assert.equal(state.readyState === 'complete', true)
  assert.equal(ready(state), false)
})

test('#1090 the tab expression answers without window.chrome and without a runtime id', () => {
  assert.deepEqual(readPairingPageState(answerFrom({ href: 'about:blank', readyState: 'complete' })), INITIAL_EMPTY_DOCUMENT)
  const noId = readPairingPageState(answerFrom({ href: 'about:blank', readyState: 'loading', chrome: { runtime: {} } }))
  assert.deepEqual(noId, { href: 'about:blank', readyState: 'loading', runtimeId: null })
})

test('#1090 the committed pairing page is ready only once it has finished loading', () => {
  const loading = readPairingPageState(answerFrom({ href: PAIRING_URL, readyState: 'loading', chrome: { runtime: { id: EXTENSION_ID } } }))
  assert.deepEqual(loading, COMMITTED_LOADING)
  assert.equal(ready(loading), false)
  assert.equal(ready({ ...COMMITTED_LOADING, readyState: 'interactive' }), false)
  assert.deepEqual(readPairingPageState(answerFrom({ href: PAIRING_URL, readyState: 'complete', chrome: { runtime: { id: EXTENSION_ID } } })), COMMITTED_COMPLETE)
  assert.equal(ready(COMMITTED_COMPLETE), true)
})

test('#1090 another page, another extension or an error page is never the pairing page', () => {
  const OTHER_EXTENSION = 'b'.repeat(32)
  for (const state of [
    { ...COMMITTED_COMPLETE, href: `chrome-extension://${EXTENSION_ID}/tabs/mini.html?view=translate` },
    { ...COMMITTED_COMPLETE, href: `chrome-extension://${OTHER_EXTENSION}/sidepanel.html` },
    { ...COMMITTED_COMPLETE, runtimeId: OTHER_EXTENSION },
    { ...COMMITTED_COMPLETE, href: `${PAIRING_URL}#fragment` },
    { href: 'chrome-error://chromewebdata/', readyState: 'complete', runtimeId: null },
    { href: 'https://example.invalid/', readyState: 'complete', runtimeId: null },
    { ...COMMITTED_COMPLETE, runtimeId: null },
  ]) {
    assert.equal(ready(state), false, JSON.stringify(state))
  }
  assert.equal(isPairingPageReady(undefined, PAIRING_URL, EXTENSION_ID), false)
  assert.equal(isPairingPageReady({ state: undefined, problem: 'NO_STATE Execution context was destroyed.' }, PAIRING_URL, EXTENSION_ID), false)
})

test('#1090 an answer that is not a page state is refused instead of being read as ready or not ready', () => {
  for (const bad of [undefined, null, '', 'not json', '{}', 42, '[]', '{"href":"about:blank"}', '{"href":"about:blank","readyState":"complete"}', '{"href":1,"readyState":"complete","runtimeId":null}', '{"href":"about:blank","readyState":"complete","runtimeId":7}']) {
    assert.throws(() => readPairingPageState(bad), { message: 'PAIRING_PAGE_STATE_UNREADABLE' }, String(bad))
  }
})

test('#1090 a probe the tab does not answer with a state is recorded as not ready, with a closed token', async () => {
  assert.deepEqual(await probePairingPage(async expression => vm.runInNewContext(expression, { location: { href: PAIRING_URL }, document: { readyState: 'complete' }, chrome: { runtime: { id: EXTENSION_ID } } })),
    { state: COMMITTED_COMPLETE, problem: null })
  // What CDP answers when the probe lands while the document is being replaced; the URL of the page is not kept.
  const destroyed = JSON.stringify({
    exceptionId: 1, text: 'Execution context was destroyed.', lineNumber: 0, columnNumber: 0,
    url: `${PAIRING_URL}?probe`, exception: { description: `Error: x\n    at ${PAIRING_URL}:1:1` },
  })
  const probe = await probePairingPage(async () => { throw new Error(destroyed) })
  assert.deepEqual(probe, { state: undefined, problem: 'NO_STATE Execution context was destroyed.' })
  const timeout = await probePairingPage(async () => { throw new Error('CDP_TIMEOUT:Runtime.evaluate') })
  assert.deepEqual(timeout, { state: undefined, problem: 'NO_STATE CDP_TIMEOUT:Runtime.evaluate' })
  const garbage = await probePairingPage(async () => 'not json')
  assert.deepEqual(garbage, { state: undefined, problem: 'NO_STATE PAIRING_PAGE_STATE_UNREADABLE' })
  const plain = await probePairingPage(async () => { throw new Error(`cannot read ${PAIRING_URL}\nsecond line`) })
  assert.equal(plain.problem, 'NO_STATE cannot read <url>')
  assert.equal(isPairingPageReady(garbage, PAIRING_URL, EXTENSION_ID), false)
})

test('#1090 the failure description names the kind of document in closed fields and carries no URL', () => {
  const seen = (state: PairingPageState) => describePairingPage({ state, problem: null }, PAIRING_URL)
  assert.equal(seen(INITIAL_EMPTY_DOCUMENT), 'PAIRING_PAGE_STATE document=initial-empty readyState=complete runtime=absent')
  assert.equal(seen(COMMITTED_LOADING), 'PAIRING_PAGE_STATE document=pairing-page readyState=loading runtime=present')
  assert.equal(seen({ ...COMMITTED_LOADING, href: `chrome-extension://${'b'.repeat(32)}/sidepanel.html` }), 'PAIRING_PAGE_STATE document=another-extension-page readyState=loading runtime=present')
  assert.equal(seen({ href: 'chrome-error://chromewebdata/', readyState: 'complete', runtimeId: null }), 'PAIRING_PAGE_STATE document=error-page readyState=complete runtime=absent')
  assert.equal(seen({ href: 'https://example.invalid/', readyState: 'complete', runtimeId: null }), 'PAIRING_PAGE_STATE document=other readyState=complete runtime=absent')
  assert.equal(describePairingPage(undefined, PAIRING_URL), 'PAIRING_PAGE_STATE document=none (the tab was not probed)')
  assert.equal(describePairingPage({ state: undefined, problem: 'NO_STATE CDP_TIMEOUT:Runtime.evaluate' }, PAIRING_URL), 'PAIRING_PAGE_STATE document=unknown NO_STATE CDP_TIMEOUT:Runtime.evaluate')
  for (const state of [INITIAL_EMPTY_DOCUMENT, COMMITTED_LOADING, { href: 'https://example.invalid/?q=1', readyState: 'complete', runtimeId: null }, { href: 'data:text/plain,abc', readyState: 'loading', runtimeId: null }]) {
    const line = seen(state)
    assert.doesNotMatch(line, /:\/\//)
    assert.doesNotMatch(line, new RegExp(EXTENSION_ID.slice(0, 8)))
  }
})
