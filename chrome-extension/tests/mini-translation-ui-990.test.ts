import test from 'node:test'
import assert from 'node:assert/strict'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { MiniTranslationPage, defaultTranslationLanguage } from '../src/mini/MiniTranslationPage'
import { MiniTranslationNotice, MiniTranslationResult } from '../src/mini/MiniTranslationResult'
import type { TranslationResult } from '../src/shared/mini/translation-contract'

test('both Mini translation entries show the independent language selectors before opening any material', () => {
  for (const screenshot of [false, true]) {
    const html = renderToStaticMarkup(createElement(MiniTranslationPage, { screenshot }))
    assert.match(html, /原文语言<select/)
    assert.match(html, /译为<select/)
    assert.match(html, /<option value="auto" selected="">自动识别<\/option>/)
    assert.equal((html.match(/<option /g) || []).length, 16)
    assert.equal(html.includes('保留版式'), screenshot)
    assert.equal(html.includes('只译文字'), screenshot)
    assert.equal(html.includes('id="mini-translation-input"'), !screenshot)
  }
  assert.equal(defaultTranslationLanguage('zh-Hant-HK'), '繁體中文')
  assert.equal(defaultTranslationLanguage('en-GB'), 'English')
  assert.equal(defaultTranslationLanguage('pt-BR'), '简体中文')
})

test('rendered layout opens with actionable copy, safe table cells, and review markers; OCR is plain text', () => {
  const translation: TranslationResult = {
    status: 'translated', detected: 'English', source_blocks: [], warnings: ['第 1 行：排版待核对'],
    blocks: [{ type: 'table', rows: [['<input>', '〔无法辨认〕']] }],
  }
  const result = (layout: boolean) => renderToStaticMarkup(createElement(MiniTranslationResult, { layout, translation }))
  assert.match(result(true), /<td>&lt;input&gt;<\/td><td>〔无法辨认〕<\/td>/)
  assert.match(result(true), /复制渲染结果/)
  assert.match(result(true), /排版待核对/)
  assert.doesNotMatch(result(true), /<input[ >]/)
  assert.match(result(false), /复制译文/)
  assert.match(result(false), /排版待核对/)
  assert.doesNotMatch(result(false), /<table>|结果格式/)
})

test('a legible mixed table with uncertain attribution offers source verification before another submission', () => {
  const translation: TranslationResult = {
    status: 'no_match', detected: 'mixed', blocks: [], warnings: ['第 2 行第 1 列：语言归属待核对'],
    source_blocks: [{ type: 'table', rows: [['注意', 'Payment failed'], ['请重试', 'A-1042']] }],
  }
  const html = renderToStaticMarkup(createElement(MiniTranslationNotice, { translation, layout: true, sourceLabel: '英语' }))
  assert.match(html, /模型未能确认可翻译的英语片段/)
  assert.match(html, /只译文字.*修改.*再提交/)
  assert.match(html, /语言归属待核对/)
  assert.match(html, /查看识别原文.*Payment failed/)
  assert.doesNotMatch(html, /未找到可翻译|复制/)
})
