// Offline recipient for the unmodified Mini production page. The test reads this worker's frames.
self.frames = []
self.uncertain = false
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j1XsAAAAASUVORK5CYII='
const source = [{ type: 'table', rows: [['注意', 'Payment failed'], ['请重试', 'A-1042']] }]
const translated = [{ type: 'table', rows: [['注意', '支付失败'], ['请重试', 'A-1042']] }]

function answer(frame) {
  switch (frame.op) {
    case 'claim':
      return frame.action === 'translate_image' && frame.ticket ? { ok: true, image_base64: png } : { ok: false }
    case 'translation_target':
      return { ok: true, target: { id: frame.mode, label: 'Fixture ' + frame.mode } }
    case 'ocr':
      return { ok: true, text: '注意：Payment failed。', ocr_language: 'en-US' }
    case 'translation_run': {
      if (frame.expected_target !== frame.mode) return { ok: false, error: 'Wrong recipient' }
      const layout = frame.mode === 'layout'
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
