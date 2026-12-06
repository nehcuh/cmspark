import test from 'node:test'
import assert from 'node:assert/strict'
import type { TranslationBlock } from '../src/shared/mini/translation-contract'
import { formatTranslation, copyTranslation } from '../src/utils/mini-translation-output'

test('one structured result retains literal text and table layout across clipboard formats', async () => {
  const blocks: TranslationBlock[] = [{ type: 'table', headers: ['Region', 'Time'], rows: [['West | A', '17:30'], ['', '<b> & ![keep](x)\nnext']] }, { type: 'code', text: '  ```\n    1' }]
  const html = formatTranslation(blocks, 'html'), plain = formatTranslation(blocks, 'text'), md = formatTranslation(blocks, 'markdown')
  assert.match(html, /<td>West \| A<\/td><td>17:30<\/td>/)
  assert.match(html, /&lt;b&gt; &amp; !\[keep\]\(x\)<br>next/)
  assert.match(plain, /West \| A\t17:30/)
  assert.match(md, /West &#124; A/)
  assert.match(md, /`{4}\n  `{3}\n    1\n`{4}$/)
  const old = [Object.getOwnPropertyDescriptor(globalThis, 'navigator'), Object.getOwnPropertyDescriptor(globalThis, 'ClipboardItem')]
  let strings: string[] = [], data: Record<string, Blob>[] = []
  try {
    Object.defineProperty(globalThis, 'ClipboardItem', { configurable: true, value: class { constructor(parts: Record<string, Blob>) { data.push(parts) } } })
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { clipboard: {
      write: async (items: unknown[]) => assert.equal(items.length, 1), writeText: async (s: string) => { strings.push(s) },
    } } })
    for (const format of ['markdown', 'html'] as const) {
      await copyTranslation(blocks, format, 'rendered')
      await copyTranslation(blocks, format, 'source')
    }
    await copyTranslation(blocks, 'text', 'rendered')
    assert.deepEqual(strings, [md, html, plain])
    assert.equal(data.length, 2)
    for (const parts of data) {
      assert.deepEqual(Object.keys(parts).sort(), ['text/html', 'text/plain'])
      assert.equal(await parts['text/html'].text(), html)
      assert.equal(await parts['text/plain'].text(), plain)
    }
    const denied = new Error('clipboard denied')
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { clipboard: { write: async () => { throw denied } } } })
    let caught: unknown
    try { await copyTranslation(blocks, 'html', 'rendered') } catch (error) { caught = error }
    assert.equal(caught, denied)
  } finally {
    for (const [i, key] of ['navigator', 'ClipboardItem'].entries()) {
      if (old[i]) Object.defineProperty(globalThis, key, old[i]!)
      else Reflect.deleteProperty(globalThis, key)
    }
  }
})

test('a Markdown consumer reads literal thematic breaks and indentation as paragraph text', async () => {
  const { marked } = await import('marked')
  const blocks: TranslationBlock[] = [{ type: 'paragraph', text: '---' }, { type: 'paragraph', text: '    file' }]
  const html = await marked.parse(formatTranslation(blocks, 'markdown'))
  assert.ok(!/<hr|<pre|<code/.test(html), html)
  assert.match(html, /<p>--&#45;<\/p>/)
  assert.match(html, /<p>(?:&#32;){4}file<\/p>/)
})
