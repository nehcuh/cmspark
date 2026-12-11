import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { validateWindowsCiFeedback750, condition750, parseWorkflow750, printWorkflow750, projectActivityFirst826, ACTIVITY826_NAME, ACTIVITY826_CONTROLS, OCR_LANGUAGE_364_NAME, OCR_LANGUAGE_364_STEP, projectOcrLanguage364 } from './windows-ci-feedback-750-contract.mjs'

const workflow = fs.readFileSync(new URL('../../.github/workflows/ci.yml', import.meta.url), 'utf8').replaceAll('\r\n', '\n')

test('#806 settings cache gate preserves its command and failure boundaries', () => {
  validateWindowsCiFeedback750(workflow)
  const name = 'Settings cache commit boundary (#806)'
  const gate = doc => doc.jobs.build.steps.find(step => step.name === name)
  const cases = [
    doc => { doc.jobs.build.steps = doc.jobs.build.steps.filter(step => step.name !== name) },
    doc => { doc.jobs.build.steps.push(structuredClone(gate(doc))) },
    doc => { gate(doc).name = 'Renamed settings cache gate' },
    doc => { gate(doc).run = 'echo omitted' },
    doc => { gate(doc).run += '\necho unreviewed' },
    doc => { gate(doc)['continue-on-error'] = true },
    doc => { gate(doc).if = 'false' },
    doc => { gate(doc)['timeout-minutes'] = 1 },
    doc => { const steps = doc.jobs.build.steps; const step = steps.splice(steps.findIndex(s => s.name === name), 1)[0]; steps.push(step) },
  ]
  for (const mutate of cases) {
    const doc = parseWorkflow750(workflow); mutate(doc)
    const changed = printWorkflow750(doc)
    for (const value of [changed, changed.replaceAll('\n', '\r\n')]) assert.throws(() => validateWindowsCiFeedback750(value), { code: 'ERR_ASSERTION' })
  }
})
for (const [label, source] of [['LF', workflow], ['CRLF', workflow.replaceAll('\n', '\r\n')]]) {
  test('#750 actual parsed workflow conserves every original gate and independent lane: ' + label, () => {
    validateWindowsCiFeedback750(source)
  })
}
const pickerEvidence = 'Upload picker failure evidence (#476)'
const interaction476 = 'Native desktop interaction acceptance (#476)'
const sharedCompile = 'Compile shared companion test inputs (#650)'
for (const [label, mutate] of [
  ['missing', d => { d.jobs['smoke-os'].steps = d.jobs['smoke-os'].steps.filter(s => s.name !== pickerEvidence) }],
  ['duplicate', d => { d.jobs['smoke-os'].steps.push(structuredClone(find(d, pickerEvidence))) }],
  ['before interaction', d => { const steps = d.jobs['smoke-os'].steps; const step = steps.splice(steps.findIndex(s => s.name === pickerEvidence), 1)[0]; steps.splice(steps.findIndex(s => s.name === interaction476), 0, step) }],
  ['after shared compile', d => { const steps = d.jobs['smoke-os'].steps; const step = steps.splice(steps.findIndex(s => s.name === pickerEvidence), 1)[0]; steps.splice(steps.findIndex(s => s.name === sharedCompile) + 1, 0, step) }],
  ['changed if', d => { find(d, pickerEvidence).if = "success() && matrix.os == 'macos-latest'" }],
  ['changed path', d => { find(d, pickerEvidence).with.path = 'picker-failure-evidence/' }],
  ['changed retention', d => { find(d, pickerEvidence).with['retention-days'] = 1 }],
  ['changed ignore', d => { find(d, pickerEvidence).with['if-no-files-found'] = 'error' }],
  ['continue-on-error', d => { find(d, pickerEvidence)['continue-on-error'] = true }],
]) test('#476 picker evidence upload refuses: ' + label, () => {
  validateWindowsCiFeedback750(workflow)
  const doc = parseWorkflow750(workflow); mutate(doc)
  const source = printWorkflow750(doc)
  for (const value of [source, source.replaceAll('\n', '\r\n')]) assert.throws(() => validateWindowsCiFeedback750(value), { code: 'ERR_ASSERTION' })
})
test('#750 finite condition grammar retains status and refuses unknown syntax', () => {
  const context = { success: false, cancelled: false, values: { 'matrix.lane': 'census' } }
  assert.equal(condition750("matrix.lane == 'census'", context), false)
  assert.equal(condition750("always() && !cancelled() && matrix.lane == 'census'", context), true)
  assert.equal(condition750("always() && !cancelled()", { ...context, cancelled: true }), false)
  assert.equal(condition750(undefined, { ...context, success: true }), true)
  assert.throws(() => condition750('unknown()', context))
  assert.throws(() => condition750('true; process.exit()', context))
})

const find = (doc, name) => doc.jobs['smoke-os'].steps.find(step => step.name === name)
test('#826 actual current workflow requires the front five-file form, never the complete historical form', () => {
  for (const source of [workflow, workflow.replaceAll('\n', '\r\n')]) {
    validateWindowsCiFeedback750(source)
    const doc = parseWorkflow750(source), projected = projectActivityFirst826(doc.jobs['smoke-os'].steps)
    doc.jobs['smoke-os'].steps = projected
    assert.throws(() => validateWindowsCiFeedback750(printWorkflow750(doc)), { code: 'ERR_ASSERTION' }, 'moving back and removing both new operands is not current CI')
    assert.throws(() => projectActivityFirst826(projected), { code: 'ERR_ASSERTION' }, 'projection cannot silently adopt the historical form')
  }
})
const activityOperands826 = ['activity-platform-native-758', 'activity-apps-825', 'activity-scope825-native'].map(name => ' .test-dist/tests/' + name + '.test.js').concat(ACTIVITY826_CONTROLS)
for (const operand of activityOperands826) for (const change of ['missing', 'duplicate', 'substitute']) test('#826 current Activity operand refuses ' + change + ': ' + operand.trim(), () => {
  validateWindowsCiFeedback750(workflow)
  const doc = parseWorkflow750(workflow), step = find(doc, ACTIVITY826_NAME)
  const replacement = change === 'missing' ? '' : change === 'duplicate' ? operand + operand : ' .test-dist/tests/foreign.test.js'
  assert.equal(step.run.split(operand).length, 2); step.run = step.run.replace(operand, replacement)
  const source = printWorkflow750(doc)
  for (const value of [source, source.replaceAll('\n', '\r\n')]) assert.throws(() => validateWindowsCiFeedback750(value), { code: 'ERR_ASSERTION' })
})
for (const [label, mutate] of [
  ['duplicated Activity', doc => doc.jobs['smoke-os'].steps.push(structuredClone(find(doc, ACTIVITY826_NAME)))],
  ['missing original environment', doc => { delete find(doc, ACTIVITY826_NAME).env }],
  ['changed environment', doc => { find(doc, ACTIVITY826_NAME).env.CMSPARK_ACTIVITY_NATIVE_758 = '0' }],
  ['always after failure', doc => { find(doc, ACTIVITY826_NAME).if = 'always()' }],
  ['new timeout', doc => { find(doc, ACTIVITY826_NAME)['timeout-minutes'] = 99 }],
  ['after bootstrap', doc => { const steps = doc.jobs['smoke-os'].steps, step = steps.splice(steps.findIndex(s => s.name === ACTIVITY826_NAME), 1)[0]; steps.splice(steps.findIndex(s => s.name === 'Native desktop bootstrap and process acceptance (#480)') + 1, 0, step) }],
  ['unknown Activity interleave', doc => { const steps = doc.jobs['smoke-os'].steps; steps.splice(steps.findIndex(s => s.name === ACTIVITY826_NAME), 0, { name: 'unowned UI', run: 'echo ignored' }) }],
]) test('#826 current front contract rejects ' + label, () => {
  validateWindowsCiFeedback750(workflow)
  const doc = parseWorkflow750(workflow); mutate(doc)
  const source = printWorkflow750(doc)
  for (const value of [source, source.replaceAll('\n', '\r\n')]) assert.throws(() => validateWindowsCiFeedback750(value), { code: 'ERR_ASSERTION' })
})
const census = 'Complete Windows Companion census (#650)'
const artifact = 'Windows census finite public receipts (#650)'
const office = 'Office compatibility and relocated runtime (#611)'
const native = 'Build native desktop fixtures (#480)'
const nativeCompile = 'Compile native desktop acceptance tests (#480)'
const front = 'Install native-lane frontend dependencies (#750)'
const headersMac = 'Pinned runtime header controls (macOS)'
const mutations = [
  ['CPU runtime operand missing before historical projection', d => { const s=find(d,'Native desktop bootstrap and process acceptance (#480)');s.run=s.run.replace(' .test-dist/tests/desktop-mcp-snapshot-cpu-825.test.js','') }],
  ['CPU runtime operand duplicated', d => { const s=find(d,'Native desktop bootstrap and process acceptance (#480)');s.run=s.run.replace(' .test-dist/tests/desktop-mcp-snapshot-cpu-825.test.js',' .test-dist/tests/desktop-mcp-snapshot-cpu-825.test.js .test-dist/tests/desktop-mcp-snapshot-cpu-825.test.js') }],
  ['CPU runtime operand substituted', d => { const s=find(d,'Native desktop bootstrap and process acceptance (#480)');s.run=s.run.replace('desktop-mcp-snapshot-cpu-825.test.js','foreign-cpu.test.js') }],
  ['#759 security contract omitted', d => { find(d, 'Pinned NSIS dependency transport and integrity (#633)').run = find(d, 'Pinned NSIS dependency transport and integrity (#633)').run.replace(' scripts/tests/node-security-runtime-759.test.mjs', '') }],
  ...['build', 'smoke-os', 'acp-history-restart', 'activity-linux-x11'].map(job => ['#759 vulnerable or floating Node in ' + job, d => { d.jobs[job].steps.find(s => s.uses?.startsWith('actions/setup-node@')).with['node-version'] = '22.23.2' }]),
  ['missing runtime header control', d => { d.jobs['smoke-os'].steps = d.jobs['smoke-os'].steps.filter(s => s.name !== headersMac) }],
  ['duplicate runtime header control', d => { d.jobs['smoke-os'].steps.push(structuredClone(find(d, headersMac))) }],
  ['runtime header wrong lane', d => { find(d, headersMac).if = "matrix.os == 'windows-latest'" }],
  ['runtime header weakened command', d => { find(d, headersMac).run = 'echo ok' }],
  ['runtime header moved', d => { const a = d.jobs['smoke-os'].steps; a.push(a.splice(a.findIndex(s => s.name === headersMac), 1)[0]) }],
  ['missing activity native addition', d => { d.jobs['smoke-os'].steps = d.jobs['smoke-os'].steps.filter(s => s.name !== 'Actual passive activity capture and local OCR (#758)') }],
  ['activity native runs on census desktop', d => { find(d, 'Actual passive activity capture and local OCR (#758)').if = "matrix.os == 'windows-latest'" }],
  ['activity native failure waived', d => { find(d, 'Actual passive activity capture and local OCR (#758)')['continue-on-error'] = true }],
  ['activity native original case removed', d => { const s = find(d, 'Actual passive activity capture and local OCR (#758)'); s.run = s.run.replace(' .test-dist/tests/activity-platform-native-758.test.js', '') }],
  ['activity native process case removed', d => { const s = find(d, 'Actual passive activity capture and local OCR (#758)'); s.run = s.run.replace(' .test-dist/tests/activity-apps-825.test.js', '') }],
  ['activity native scope case removed', d => { const s = find(d, 'Actual passive activity capture and local OCR (#758)'); s.run = s.run.replace(' .test-dist/tests/activity-scope825-native.test.js', '') }],
  ['activity native runs before compilation', d => { const a = d.jobs['smoke-os'].steps; a.unshift(a.splice(a.findIndex(s => s.name === 'Actual passive activity capture and local OCR (#758)'), 1)[0]) }],
  ['activity X11 job removed', d => { delete d.jobs['activity-linux-x11'] }],
  ['activity X11 unknown command', d => { d.jobs['activity-linux-x11'].steps.at(-1).run += 'echo ignored\n' }],
  ['activity X11 failure waived', d => { d.jobs['activity-linux-x11']['continue-on-error'] = true }],
  ['activity bundle regression omitted', d => { const a = d.jobs.build.steps.find(s => s.name === 'Package fail-closed gates (P0-D nits)'); a.run = a.run.replace('node --test scripts/tests/activity-notifier-package.test.cjs\n', '') }],
  ['missing original census', d => { d.jobs['smoke-os'].steps = d.jobs['smoke-os'].steps.filter(s => s.name !== census) }],
  ['duplicate directed native', d => { d.jobs['smoke-os'].steps.push(structuredClone(find(d, native))) }],
  ['wrong census lane', d => { find(d, census).if = find(d, census).if.replace("'census'", "'native'") }],
  ['directed tests leak to census', d => { delete find(d, office).if }],
  ['native body changed', d => { find(d, native).run = find(d, native).run.replace('--test-fixtures', '') }],
  ['test compile deleted', d => { find(d, nativeCompile).run = find(d, nativeCompile).run.replace('./node_modules/.bin/tsc -p tsconfig.test.json\n', '') }],
  ['census body changed', d => { find(d, census).run += '\nexit 0\n' }],
  ['waived test failure', d => { find(d, native)['continue-on-error'] = true }],
  ['waived whole job', d => { d.jobs['smoke-os']['continue-on-error'] = true }],
  ['broad artifact paths', d => { find(d, artifact).with.path = '${{ runner.temp }}/**' }],
  ['artifact loss silently accepted', d => { find(d, artifact).with['if-no-files-found'] = 'ignore' }],
  ['artifact runs on both Windows lanes', d => { find(d, artifact).if = "always() && matrix.os == 'windows-latest'" }],
  ['post diagnostic detached from seal', d => { delete find(d, 'Post-census isolated module-scope diagnostic (#650)').env }],
  ['post diagnostic also native', d => { find(d, 'Post-census isolated module-scope diagnostic (#650)').if = "always() && !cancelled() && matrix.os == 'windows-latest'" }],
  ['lost always failure artifact', d => { find(d, artifact).if = "matrix.lane == 'census' && steps.windows-census.outputs.public_dir != ''" }],
  ['cancelled census is run', d => { find(d, census).if = find(d, census).if.replace('!cancelled()', 'always()') }],
  ['missing native staged scripts', d => { d.jobs['smoke-os'].steps = d.jobs['smoke-os'].steps.filter(s => s.name !== 'Stage native-lane Windows scripts (#750)') }],
  ['native script stage wrong lane', d => { find(d, 'Stage native-lane Windows scripts (#750)').if = "matrix.lane == 'census'" }],
  ['native script stage omitted command', d => { find(d, 'Stage native-lane Windows scripts (#750)').run = 'echo not-staged' }],
  ['missing frontend dependency', d => { d.jobs['smoke-os'].steps = d.jobs['smoke-os'].steps.filter(s => s.name !== front) }],
  ['frontend is not native only', d => { find(d, front).if = "matrix.os == 'windows-latest'" }],
  ['frontend skips lifecycle scripts', d => { find(d, front).run = 'cd chrome-extension\nnpm ci --ignore-scripts\n' }],
  ['frontend moves after original tests', d => { const a = d.jobs['smoke-os'].steps; a.push(a.splice(a.findIndex(s => s.name === front), 1)[0]) }],
  ['CPU preflight remains late', d => { const a = d.jobs['smoke-os'].steps; a.push(a.splice(a.findIndex(s => s.name === 'Pinned NSIS dependency transport and integrity (#633)'), 1)[0]) }],
  ['contract is not CI invoked', d => { find(d, 'Pinned NSIS dependency transport and integrity (#633)').run = 'node --test scripts/tests/nsis-ci-setup.test.mjs' }],
  ['matrix omits fresh native desktop', d => { d.jobs['smoke-os'].strategy.matrix.include.pop() }],
  ['matrix duplicate check name', d => { const a = d.jobs['smoke-os'].strategy.matrix.include; a[3].name = a[2].name }],
  ['matrix native not Windows', d => { d.jobs['smoke-os'].strategy.matrix.include[3].os = 'ubuntu-latest' }],
  ['native waits for census job', d => { d.jobs['smoke-os'].needs = 'build' }],
  ['matrix cancels other evidence', d => { d.jobs['smoke-os'].strategy['fail-fast'] = true }],
  ['credential free Windows removed', d => { d.jobs['smoke-os'].steps[0].with['persist-credentials'] = true }],
  ['wrong download cache key closure', d => { find(d, 'Setup Node.js').with['cache-dependency-path'] = 'companion/package-lock.json' }],
  ['unrelated build tests lost', d => { d.jobs.build.steps = d.jobs.build.steps.filter(s => s.name !== 'Run companion tests') }],
  ['tray CPU controls missing', d => { d.jobs.build.steps = d.jobs.build.steps.filter(s => s.name !== 'Swift tray packaging CPU controls') }],
  ['tray CPU controls duplicated', d => { const a = d.jobs.build.steps; a.push(structuredClone(a.find(s => s.name === 'Swift tray packaging CPU controls'))) }],
  ['tray CPU controls command changed', d => { d.jobs.build.steps.find(s => s.name === 'Swift tray packaging CPU controls').run = 'echo skipped\n' }],
  ['tray CPU controls failure waived', d => { d.jobs.build.steps.find(s => s.name === 'Swift tray packaging CPU controls')['continue-on-error'] = true }],
  ['tray CPU controls moved', d => { const a = d.jobs.build.steps; a.push(a.splice(a.findIndex(s => s.name === 'Swift tray packaging CPU controls'), 1)[0]) }],
  ['history dependency weakened', d => { delete d.jobs['acp-history-restart'].needs }],
]
for (const [label, mutate] of mutations) {
  test('#750 actual parsed YAML mutation refuses: ' + label, () => {
    // Validate the genuine source before mutating. A broken baseline cannot
    // manufacture a passing negative by failing for an unrelated old defect.
    validateWindowsCiFeedback750(workflow)
    const doc = parseWorkflow750(workflow); mutate(doc)
    const source = printWorkflow750(doc)
    for (const value of [source, source.replaceAll('\n', '\r\n')]) assert.throws(() => validateWindowsCiFeedback750(value))
  })
}

const cockpitScalar = 'Windows cockpit Node scalar selection (#723)'
const retiredCockpit = JSON.parse(fs.readFileSync(new URL('./windows-ci-feedback-748-supplement.json', import.meta.url), 'utf8')).steps.slice(1)
const cockpitMutations = [
  ['missing prepared handoff control', d => { find(d, cockpitScalar).run = find(d, cockpitScalar).run.replace(' scripts/tests/cockpit-bridge-prepared-build.test.mjs', '') }],
  ['duplicate prepared handoff control', d => { find(d, cockpitScalar).run = find(d, cockpitScalar).run.replace(' scripts/tests/cockpit-bridge-prepared-build.test.mjs', ' scripts/tests/cockpit-bridge-prepared-build.test.mjs scripts/tests/cockpit-bridge-prepared-build.test.mjs') }],
  ['unreviewed prepared test argument', d => { find(d, cockpitScalar).run = find(d, cockpitScalar).run.replace(' scripts/tests/cockpit-bridge-prepared-build.test.mjs', ' scripts/tests/cockpit-bridge-other.test.mjs') }],
  ['missing scalar', d => { d.jobs['smoke-os'].steps = d.jobs['smoke-os'].steps.filter(s => s.name !== cockpitScalar) }],
  ['duplicate scalar', d => { d.jobs['smoke-os'].steps.push(structuredClone(find(d, cockpitScalar))) }],
  ['scalar no longer checks census VM', d => { find(d, cockpitScalar).if += " && matrix.lane == 'native'" }],
  ['missing newly required lifecycle control', d => { find(d, cockpitScalar).run = find(d, cockpitScalar).run.replace(' scripts/tests/cockpit-bridge-cdp-lifecycle.test.mjs', '') }],
  ['duplicate lifecycle control argument', d => { find(d, cockpitScalar).run = find(d, cockpitScalar).run.replace(' scripts/tests/cockpit-bridge-cdp-lifecycle.test.mjs', ' scripts/tests/cockpit-bridge-cdp-lifecycle.test.mjs scripts/tests/cockpit-bridge-cdp-lifecycle.test.mjs') }],
  ['extra scalar command', d => { find(d, cockpitScalar).run += 'echo unreviewed\n' }],
  ['scalar exit guard omitted', d => { find(d, cockpitScalar).run = find(d, cockpitScalar).run.replace('if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }\n', '') }],
  ['scalar after Registry', d => { const a = d.jobs['smoke-os'].steps, s = a.splice(a.findIndex(s => s.name === cockpitScalar), 1)[0]; a.splice(a.findIndex(s => s.name === 'Native Windows read-only Registry discovery (#644)') + 1, 0, s) }],
  ...retiredCockpit.map(step => ['restored retired step: ' + step.name, d => { d.jobs['smoke-os'].steps.push(structuredClone(step)) }]),
  ['renamed retired gate', d => { d.jobs['smoke-os'].steps.push({ ...structuredClone(retiredCockpit[0]), name: 'renamed', id: 'renamed' }) }],
  ['dangling finite output', d => { d.jobs['smoke-os'].steps.push({ name: 'renamed upload', uses: 'actions/upload-artifact@v4', with: { path: '${{ steps.cockpit-first-identity.outputs.finite_summary }}' } }) }],

]
for (const [label, mutate] of cockpitMutations) {
  test('#748 source-derived cockpit union refuses: ' + label, () => {
    validateWindowsCiFeedback750(workflow)
    const doc = parseWorkflow750(workflow); mutate(doc)
    const source = printWorkflow750(doc)
    for (const value of [source, source.replaceAll('\n', '\r\n')]) assert.throws(() => validateWindowsCiFeedback750(value))
  })
}

// Use the genuine parsed producer first; rejection cannot be manufactured by
// an unrelated broken baseline. No workflow command or MCP entry is executed.
test('#796 clean staged filesystem CI gate preserves exact command and failure boundaries', () => {
  validateWindowsCiFeedback750(workflow)
  const name = 'Clean staged filesystem MCP closure (#796)'
  const gate = doc => doc.jobs.build.steps.find(step => step.name === name)
  const cases = [
    ['missing', doc => { doc.jobs.build.steps = doc.jobs.build.steps.filter(step => step.name !== name) }],
    ['duplicate', doc => { doc.jobs.build.steps.push(structuredClone(gate(doc))) }],
    ['renamed', doc => { gate(doc).name += ' renamed' }],
    ['omitted test command', doc => { gate(doc).run = gate(doc).run.replace('--test --experimental-test-isolation=none scripts/tests/filesystem-staged-handshake-794.test.mjs', 'echo omitted') }],
    ['extra command', doc => { gate(doc).run += 'echo unreviewed\n' }],
    ['waived failure', doc => { gate(doc)['continue-on-error'] = true }],
    ['conditional omission', doc => { gate(doc).if = 'false' }],
    ['larger timeout', doc => { gate(doc)['timeout-minutes'] = 4 }],
    ['timeout omitted', doc => { delete gate(doc)['timeout-minutes'] }],
    ['inherited credentials', doc => { gate(doc).run = gate(doc).run.replace('/usr/bin/env -i ', '/usr/bin/env ') }],
    ['child admission omitted', doc => { gate(doc).run = gate(doc).run.replace('CMSPARK_STAGED_FILESYSTEM_CI=1 ', '') }],
    ['before build', doc => { const steps = doc.jobs.build.steps; const step = steps.splice(steps.findIndex(s => s.name === name), 1)[0]; steps.splice(steps.findIndex(s => s.name === 'Build companion'), 0, step) }],
    ['after original tests', doc => { const steps = doc.jobs.build.steps; const step = steps.splice(steps.findIndex(s => s.name === name), 1)[0]; steps.splice(steps.findIndex(s => s.name === 'Run companion tests') + 1, 0, step) }],
    ['locked install omitted', doc => { doc.jobs.build.steps = doc.jobs.build.steps.filter(step => step.name !== 'Install dependencies') }],
    ['locked install weakened', doc => { const step = doc.jobs.build.steps.find(s => s.name === 'Install dependencies'); step.run = step.run.replaceAll('npm ci', 'npm install') }],
  ]
  for (const [label, mutate] of cases) {
    const doc = parseWorkflow750(workflow)
    mutate(doc)
    const source = printWorkflow750(doc)
    for (const value of [source, source.replaceAll('\n', '\r\n')]) {
      assert.throws(() => validateWindowsCiFeedback750(value), { code: 'ERR_ASSERTION' }, label)
    }
  }
})

// #364: the ordinary-chat read fails closed without the zh-Hans recognizer that the
// hosted image does not carry. Both formal Windows lanes provision it through one
// script and prove it before the sealed acceptance step may run. The genuine parsed
// workflow is validated first; a rejection cannot be manufactured by a broken baseline.
const ocrLanguage = OCR_LANGUAGE_364_NAME
const ocrMutations = [
  ['missing OCR language provision', d => { d.jobs['smoke-os'].steps = d.jobs['smoke-os'].steps.filter(s => s.name !== ocrLanguage) }],
  ['duplicate OCR language provision', d => { d.jobs['smoke-os'].steps.push(structuredClone(find(d, ocrLanguage))) }],
  ['OCR language provision before checkout', d => { const a = d.jobs['smoke-os'].steps; a.unshift(a.splice(a.findIndex(s => s.name === ocrLanguage), 1)[0]) }],
  ['OCR language provision before the WebView2 provision', d => { const a = d.jobs['smoke-os'].steps; a.splice(1, 0, a.splice(a.findIndex(s => s.name === ocrLanguage), 1)[0]) }],
  ['OCR language provision after a build', d => { const a = d.jobs['smoke-os'].steps; a.splice(a.findIndex(s => s.name === 'Setup Node.js') + 1, 0, a.splice(a.findIndex(s => s.name === ocrLanguage), 1)[0]) }],
  ['OCR language provision on the census desktop', d => { find(d, ocrLanguage).if = "matrix.os == 'windows-latest'" }],
  ['OCR language provision without its lane', d => { delete find(d, ocrLanguage).if }],
  ['OCR language provision after failure', d => { find(d, ocrLanguage).if = "always() && matrix.os == 'windows-latest' && matrix.lane == 'native'" }],
  ['OCR language provision longer timeout', d => { find(d, ocrLanguage)['timeout-minutes'] = 45 }],
  ['OCR language provision without a timeout', d => { delete find(d, ocrLanguage)['timeout-minutes'] }],
  ['OCR language provision other host', d => { find(d, ocrLanguage).shell = 'pwsh' }],
  ['OCR language provision inline command', d => { find(d, ocrLanguage).run = 'Add-WindowsCapability -Online -Name Language.OCR~~~zh-CN~0.0.1.0' }],
  ['OCR language provision other script', d => { find(d, ocrLanguage).run = './scripts/ci/ensure-webview2.ps1' }],
  ['OCR language provision failure waived', d => { find(d, ocrLanguage)['continue-on-error'] = true }],
  ['OCR language provision renamed', d => { find(d, ocrLanguage).name = 'Provision hosted OCR language' }],
]
test('#364 OCR language provision is one fully checked step of the directed lane', () => {
  validateWindowsCiFeedback750(workflow)
  assert.deepEqual(find(parseWorkflow750(workflow), ocrLanguage), OCR_LANGUAGE_364_STEP)
  for (const [label, mutate] of ocrMutations) {
    const doc = parseWorkflow750(workflow); mutate(doc)
    const source = printWorkflow750(doc)
    for (const value of [source, source.replaceAll('\n', '\r\n')]) assert.throws(() => validateWindowsCiFeedback750(value), { code: 'ERR_ASSERTION' }, label)
  }
  const doc = parseWorkflow750(workflow), projected = projectOcrLanguage364(doc.jobs['smoke-os'].steps)
  assert.equal(projected.length, doc.jobs['smoke-os'].steps.length - 1)
  assert.throws(() => projectOcrLanguage364(projected), { code: 'ERR_ASSERTION' }, 'projection removes one checked step and cannot adopt a historical form')
})

const provisioning = fs.readFileSync(new URL('../../scripts/ci/ensure-ocr-zh-hans.ps1', import.meta.url), 'utf8')
test('#364 OCR language script keeps the product language, the official capability, a bounded install and a closed token set', () => {
  assert.equal(/^[\x00-\x7F]*$/.test(provisioning), true, 'ASCII only: no host code page can change the proof text')
  const tokens = [...new Set([...provisioning.matchAll(/'(OCR_[A-Z_]+)'|(OCR_[A-Z_]+) (?:chars|exit|stage|exact)=/g)].map(m => m[1] ?? m[2]))].sort()
  assert.deepEqual(tokens, [
    'OCR_CAP_ABSENT', 'OCR_CAP_FAILED', 'OCR_CAP_INSTALLED', 'OCR_CAP_PRESENT', 'OCR_CAP_RESTART', 'OCR_CAP_TIMEOUT', 'OCR_CAP_WAIT',
    'OCR_HOST_UNSUPPORTED', 'OCR_PROBE_FAILED', 'OCR_PROBE_LIST_FAILED', 'OCR_PROBE_READ_FAILED', 'OCR_PROBE_SCRIPT_MISSING',
    'OCR_STEP_FAILED', 'OCR_ZH_ABSENT', 'OCR_ZH_FONT_ABSENT', 'OCR_ZH_LISTED', 'OCR_ZH_MISREAD',
    'OCR_ZH_RECOGNIZED', 'OCR_ZH_RENDERED', 'OCR_ZH_RENDER_FAILED',
  ])
  for (const kept of [
    "[string] $Capability = 'Language.OCR~~~zh-CN~0.0.1.0'",
    "[int] $InstallSeconds = 1200",
    "$Language = 'zh-Hans'",
    "'companion', 'src', 'host-use', 'win', 'scripts', 'computer-ocr.ps1'",
    "($reader + '-ListLanguages')",
    "@('-ImagePath', $Image, '-Language', $Language)",
    "-Seconds $InstallSeconds -WaitToken 'OCR_CAP_WAIT'",
    "if ($last -cnotlike 'OCR_ZH_RECOGNIZED chars=*' -or $probe.ExitCode -ne 0 -or $probe.TimedOut) { exit 1 }",
    'Add-Type -AssemblyName System.Drawing',
  ]) assert.equal(provisioning.includes(kept), true, kept)
  // The proof window is drawn before the long install, and a drawing fault is fatal.
  const drawAt = provisioning.indexOf('Save-FictionalWindow $image')
  const installAt = provisioning.indexOf("-Mode', 'Add'")
  assert.ok(drawAt > 0 && installAt > drawAt, 'the proof window is drawn before the install')
  assert.equal(provisioning.includes("if ($rendered -cne 'OCR_ZH_RENDERED') { exit 1 }"), true, 'a drawing fault fails the step')
  // Refusals are about executable lines; a comment may still name what the image offers.
  const code = provisioning.split('\n').filter(line => !/^\s*#/.test(line)).join('\n')
  for (const refused of [
    'Restart-Computer', 'Set-Win', 'Install-Language', 'en-US', 'tesseract', 'Remove-WindowsCapability', '-ActivityText',
    'Get-WindowsCapability -Online |', 'Invoke-WebRequest', 'Start-BitsTransfer', '$ErrorActionPreference = \'SilentlyContinue\'', 'PresentationCore',
  ]) assert.equal(code.includes(refused), false, refused)
  // A fault leaves its closed stage and failure code only: never an exception message.
  assert.deepEqual(code.match(/\$_\.Exception\.Message|\$Error\[\d+\]|\$_\.ToString\(\)/g), null)
  // The product's text never reaches the log: only closed tokens and counts are written.
  assert.deepEqual(code.match(/Write-(?:Output|Host) [^\n]*\$(?:list|read|add|probe)\.(?:Out|ErrorText)\b/g), null)
  assert.deepEqual(code.match(/Write-(?:Output|Host) [^\n]*\$text\b/g), null)
})

const special364 = fs.readFileSync(new URL('../../.github/workflows/desktop-image-364.yml', import.meta.url), 'utf8').replaceAll('\r\n', '\n')
const checkSpecial364 = source => {
  const doc = parseWorkflow750(source)
  assert.deepEqual(Object.keys(doc.jobs), ['windows-ordinary-chat'], 'one special job')
  assert.deepEqual(doc.on, { pull_request: { branches: ['main'] }, push: { branches: ['main'] } }, 'trigger is exact')
  assert.deepEqual(doc.permissions, { contents: 'read' }, 'read only')
  const job = doc.jobs['windows-ordinary-chat']
  assert.equal(job.name, 'Ordinary chat desktop image confirmation (#364)')
  assert.equal(job['runs-on'], 'windows-latest')
  assert.equal(job['timeout-minutes'], 45)
  assert.deepEqual(job.steps[0], { uses: 'actions/checkout@v4', with: { 'persist-credentials': false } }, 'no inherited checkout credentials')
  const provision = structuredClone(OCR_LANGUAGE_364_STEP); delete provision.if
  const acceptance = structuredClone(find(parseWorkflow750(workflow), 'Ordinary chat desktop image confirmation (#364)')); delete acceptance.if
  assert.deepEqual(job.steps.slice(-2), [provision, acceptance], 'the special entry ends with the same provision and the sealed acceptance step')
}
test('#364 special entry provisions and proves the same language, then runs the sealed acceptance step unchanged', () => {
  const provisionAt = d => d.jobs['windows-ordinary-chat'].steps.findIndex(s => s.name === ocrLanguage)
  const refused = [
    ['job renamed', d => { d.jobs['windows-ordinary-chat'].name = 'renamed' }],
    ['other runner', d => { d.jobs['windows-ordinary-chat']['runs-on'] = 'windows-2022' }],
    ['longer job timeout', d => { d.jobs['windows-ordinary-chat']['timeout-minutes'] = 90 }],
    ['credentials persisted', d => { d.jobs['windows-ordinary-chat'].steps[0].with['persist-credentials'] = true }],
    ['OCR language provision removed', d => { d.jobs['windows-ordinary-chat'].steps = d.jobs['windows-ordinary-chat'].steps.filter(s => s.name !== ocrLanguage) }],
    ['OCR language provision duplicated', d => { const a = d.jobs['windows-ordinary-chat'].steps; a.push(structuredClone(a[provisionAt(d)])) }],
    ['OCR language provision after the acceptance', d => { const a = d.jobs['windows-ordinary-chat'].steps; a.push(a.splice(provisionAt(d), 1)[0]) }],
    ['OCR language provision waived', d => { d.jobs['windows-ordinary-chat'].steps[provisionAt(d)]['continue-on-error'] = true }],
    ['OCR language provision skippable', d => { d.jobs['windows-ordinary-chat'].steps[provisionAt(d)].if = 'false' }],
    ['OCR language provision longer timeout', d => { d.jobs['windows-ordinary-chat'].steps[provisionAt(d)]['timeout-minutes'] = 45 }],
    ['acceptance step changed', d => { d.jobs['windows-ordinary-chat'].steps.at(-1).run += 'echo unreviewed\n' }],
    ['acceptance timeout changed', d => { d.jobs['windows-ordinary-chat'].steps.at(-1)['timeout-minutes'] = 45 }],
    ['acceptance waived', d => { d.jobs['windows-ordinary-chat'].steps.at(-1)['continue-on-error'] = true }],
    ['acceptance runs after a failed proof', d => { d.jobs['windows-ordinary-chat'].steps.at(-1).if = 'always()' }],
    ['trigger widened', d => { d.on.workflow_dispatch = {} }],
    ['permissions widened', d => { d.permissions.contents = 'write' }],
  ]
  for (const source of [special364, special364.replaceAll('\n', '\r\n')]) {
    assert.doesNotThrow(() => checkSpecial364(source))
    for (const [label, mutate] of refused) {
      const doc = parseWorkflow750(source); mutate(doc)
      assert.throws(() => checkSpecial364(printWorkflow750(doc)), { code: 'ERR_ASSERTION' }, label)
    }
  }
})
