// Used only on this disposable measurement branch, on separate fresh Windows VMs.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const crypto = require('node:crypto')
const { spawnSync } = require('node:child_process')
const { observeOfficeIntegrationParse } = require('./office-smoke-observer.cjs')
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex')
assert.equal(process.env.RUNNER_ENVIRONMENT, 'github-hosted')
assert.equal(process.platform, 'win32')
const mode = process.argv[2]
assert.ok(['default', 'owned-empty'].includes(mode))
if (process.argv[3] === 'parse') {
  const { parseFile } = require(path.resolve('.test-dist/src/file-parser.js'))
  const bytes = fs.readFileSync('tests/fixtures/office-611/one-page.doc')
  assert.equal(hash(bytes), '2483a8cafde92910a0ea857cce49c07e6fa6bf58ab4a4f0852dfd2f488dedba1')
  observeOfficeIntegrationParse(async () => {
    const result = await parseFile(bytes, 'one-page.doc', 'application/octet-stream')
    console.log(JSON.stringify({mode, success:result.success, timeout30: !result.success && result.error.includes('解析超时 (30s)')}))
    assert.equal(result.success, true)
    assert.equal(result.filename, 'one-page.doc')
    assert.equal(result.fileSize, bytes.length)
    assert.equal(result.mimeType, 'application/msword')
    assert.match(result.text, /Office preview 中文文档/)
    assert.notEqual(result.requiresVision, true)
    console.log('DOC_TO_DOCX_BILINGUAL_METADATA_PASS')
  }).catch(() => { process.exitCode = 1 })
} else {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'office-611-control-'))
  const trace = path.join(root, 'measurements')
  const source = name => path.resolve('node_modules/@deepseek-ai/libreoffice-kit/lib', name)
  function change(file, digest, edits) {
    let input = fs.readFileSync(file, 'utf8')
    assert.equal(hash(input), digest)
    for (const [from, to] of edits) {
      assert.equal(input.split(from).length, 2)
      input = input.replace(from, () => to)
    }
    fs.writeFileSync(file, input)
  }
  try {
    const dirs = { cache: path.join(root,'cache'), fonts: path.join(root,'fonts') }
    fs.mkdirSync(dirs.fonts)
    change(source('index.js'), '5583ce1754084cb63be913e67821282f484a14b43744f777fd10731af67e3c60', [
      ['const callerOptions = input;', 'input = {...input, fontMetadataCacheDirectory: '+JSON.stringify(dirs.cache)+(mode === 'owned-empty' ? ', fontDirectories: ['+JSON.stringify(dirs.fonts)+']' : '')+'}; const callerOptions = input;']
    ])
    // Record only fixed phases, elapsed times, and file counts; never log a font name or contents.
    change(source('font-snapshot-worker.js'), 'd9b1830baab80a06101c13e50c3b9ee4e67f75d402566ce0a6fc04a8836e673a', [
      ['function scanFontSnapshot(options, previous = []) {', `import {appendFileSync} from 'node:fs'; const zero=performance.now(); let inspections=0, readMs=0, parseMs=0;
       function mark(phase) {appendFileSync(${JSON.stringify(trace)}, JSON.stringify({phase,elapsed:Math.round(performance.now()-zero),inspections,readMs:Math.round(readMs),parseMs:Math.round(parseMs)})+'\\n')}
       function scanFontSnapshot(options, previous = []) { mark('scan-start');`],
      ['return paths;', "mark('paths-return'); return paths;"],
      ['function inspect(path, maxBytes, observed) {', "function inspect(path, maxBytes, observed) { const start = performance.now();"],
      ['let faces;', 'const afterRead=performance.now(); readMs+=afterRead-start; let faces;'],
      ['observed?.set(path, {', "parseMs+=performance.now()-afterRead; if (++inspections % 50===0) mark('inspect'); observed?.set(path, {"],
      ['let faces = primary;', "mark('primary-done'); let faces = primary;"],
      ['const snapshot = scanFontSnapshot(options, previous);', "const snapshot = scanFontSnapshot(options, previous); mark('snapshot-ready');"],
      ['parentPort.postMessage({\n\t\tok: true,', "mark('reply'); parentPort.postMessage({\n\t\tok: true,"]
    ])
    const result = spawnSync(process.execPath, ['--require','./scripts/test-data-dir.cjs',__filename,mode,'parse'], {
      stdio:'inherit', env:{...process.env,CMSPARK_TEST_RUN_DIR:root}
    })
    if (fs.existsSync(trace)) console.log(fs.readFileSync(trace, 'utf8'))
    console.log(JSON.stringify({mode, status:result.status, signal:result.signal}))
    assert.equal(result.status,0)
  } finally { fs.rmSync(root,{force:true,recursive:true}) }
}
