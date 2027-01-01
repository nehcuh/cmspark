import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const cwd = fileURLToPath(new URL('../../', import.meta.url))
function git(args, input) {
  const result = spawnSync('git', args, { cwd, input, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 })
  assert.ok(result.status === 0 || (args[0] === 'check-ignore' && result.status === 1), result.stderr)
  return result.stdout
}

test('generated review context stays local while evidence and runtime fixtures remain trackable', () => {
  const disposable = ['run.patch', 'nested/log.log.gz', 'nested/verdict.err', 'work.diff'].map(name => 'docs/audit/reviews/' + name)
  const evidence = ['docs/audit/reviews/panel.md', 'docs/audit/reviews/run-verdict.json',
    'docs/audit/reviews/preserved.patch.gz', 'companion/tests/fixtures/code-review-rename-464.patch']
  const input = [...disposable, ...evidence, ''].join('\0')
  assert.deepEqual(git(['check-ignore', '-z', '--no-index', '--stdin'], input).split('\0').filter(Boolean), disposable)
})

test('the index stays within 100 MB including source, docs and bundled assets', t => {
  // Use Git object sizes to measure the same payload with LF and CRLF checkouts.
  const entries = git(['ls-files', '--stage', '-z']).split('\0').filter(Boolean)
  const ids = entries.map(line => line.split(' ')[1])
  const sizes = git(['cat-file', '--batch-check=%(objectsize)'], ids.join('\n') + '\n').trim().split('\n')
  assert.equal(sizes.length, entries.length)
  const bytes = sizes.reduce((sum, size) => sum + Number(size), 0)
  t.diagnostic(`${entries.length} tracked files, ${bytes} bytes`)
  assert.ok(entries.some(line => line.endsWith('\tcompanion/tests/fixtures/code-review-rename-464.patch')))
  assert.ok(!entries.some(line => /\tdocs\/audit\/reviews\/.*\.(patch|diff|err|log(\.gz)?)$/.test(line)))
  assert.ok(bytes <= 100_000_000, 'Check large new assets and generated artifacts before committing')
})
