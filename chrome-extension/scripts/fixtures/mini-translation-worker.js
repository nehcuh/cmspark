// Offline recipient for the unmodified Mini production page. The test reads this worker's frames.
self.frames = []
self.uncertain = false
self.claimError = ''
self.unavailable = { text: false, layout: false }
self.ocrMode = 'ok'
self.targetVersion = 1
self.layoutLabel = ''
self.layoutTimeoutMs = 0
self.layoutTimeoutOnce = false
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j1XsAAAAASUVORK5CYII='
const source = [{ type: 'table', rows: [['注意', 'Payment failed'], ['请重试', 'A-1042']] }]
const translated = [{ type: 'table', rows: [['注意', '支付失败'], ['请重试', 'A-1042']] }]

function currentTarget(mode) {
  if (self.unavailable[mode]) {
    return mode === 'layout'
      ? { id: '', label: '请先在「看图与截图」开启截图视觉分析', unavailable: '请先在「看图与截图」开启截图视觉分析' }
      : { id: '', label: '文本模型未配置', unavailable: '请在模型与服务中配置翻译模型。' }
  }
  const suffix = self.targetVersion > 1 ? ':' + self.targetVersion : ''
  const base = {
    id: mode + suffix,
    label: (mode === 'layout' && self.layoutLabel ? self.layoutLabel : 'Fixture ' + mode) + suffix,
  }
  if (mode === 'layout' && self.layoutTimeoutMs > 0) base.timeout_ms = self.layoutTimeoutMs
  return base
}

function answer(frame) {
  switch (frame.op) {
    case 'claim':
      if (self.claimError) return { ok: false, error: self.claimError }
      return frame.action === 'translate_image' && frame.ticket ? { ok: true, image_base64: png } : { ok: false }
    case 'translation_target':
      return { ok: true, target: currentTarget(frame.mode) }
    case 'ocr':
      if (self.ocrMode === 'fail') return { ok: false, error: '本机 OCR 不可用，请核对识别语言和本机语言包，也可手动粘贴文字。' }
      if (self.ocrMode === 'blank') return { ok: true, text: '   ', ocr_language: 'en-US' }
      return { ok: true, text: '注意：Payment failed。', ocr_language: 'en-US' }
    case 'translation_run': {
      const target = currentTarget(frame.mode)
      if (target.unavailable || frame.expected_target !== target.id) {
        return { ok: false, target, error: '接收模型或配置已变化，请核对后再次提交。' }
      }
      const layout = frame.mode === 'layout'
      if (layout && self.layoutTimeoutOnce) {
        self.layoutTimeoutOnce = false
        const secs = Math.max(1, Math.round((self.layoutTimeoutMs || 30000) / 1000))
        return {
          ok: false,
          error_code: 'timeout',
          timeout_ms: self.layoutTimeoutMs || 30000,
          error: `截图翻译在 ${secs} 秒时限内未完成。可重试或缩小选区，或在「模型与服务 → 翻译」调整「截图翻译超时」。`,
        }
      }
      const uncertain = layout && self.uncertain
      return { ok: true, translation: {
        status: uncertain ? 'no_match' : 'translated', detected: 'English',
        source_blocks: layout ? source : [],
        blocks: uncertain ? [] : layout ? translated : [{ type: 'paragraph', text: frame.text.replace('Payment failed', '支付失败') }],
        warnings: uncertain ? ['第 1 行第 2 列：语言归属待核对'] : [],
      } }
    }
    default:
      return { ok: false, error: 'Unexpected operation: ' + frame.op }
  }
}

chrome.runtime.onConnect.addListener(port => {
  if (port.name !== 'cmspark-mini-private-request') return
  port.onMessage.addListener(frame => {
    self.frames.push(frame)
    port.postMessage(answer(frame))
  })
})
