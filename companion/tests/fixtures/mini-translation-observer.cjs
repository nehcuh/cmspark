const fs = require('node:fs')
const path = require('node:path')

const service = require(path.resolve(process.env.CMSPARK_MINI990_SERVICE))
const original = service.miniTranslations.handle
service.miniTranslations.handle = function (request, ...rest) {
  if (request?.op === 'translation_run' || request?.op === 'ocr') {
    fs.appendFileSync(process.env.CMSPARK_MINI990_EVENTS, JSON.stringify({ op: request.op, mode: request.mode ?? null }) + '\n')
  }
  return original.call(this, request, ...rest)
}
