import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

// Windows x64 Release ZIP assert (release.yml, "Assert windows zip has
// host-scripts-win + qwen worker"). test-package-gates.sh runs it on ubuntu;
// the Windows package job runs it again against this runner's real listers.
//
// First failure: Release 48328688590, job 148395850005, head 77ab19f5. Step 10
// printed only "Checking dist-package/cmspark-v1.17.0-windows-x64.zip" and
// exited 1 while the ZIP was complete. Runner image 20261207.335.1 ships Git
// for Windows 2.56.1.windows.2, which no longer carries usr/bin/unzip.exe, so
// the assert fell through to `7z l`; on Windows 7-Zip prints entry paths with
// backslashes, `grep 'host-scripts-win/.*\.ps1'` matched nothing, and pipefail
// reported that as exit 1 — the same output it gives for a missing resource
// and for a listing that could not be read. On the previous image
// (20261129.326.1, Git 2.56.1.windows.1) the same text lists with unzip and
// passes; runners hand out both.
//
// What this file keeps:
//   - the step text that failed, byte-exact (fixtures/*-77ab19f5.sh);
//   - the one-variable proof: same archive, same lister, only the separator
//     representation decides the pre-fix result;
//   - both required resources and "the listing could not be read" stay
//     mandatory, and each is now named in the failure.
// The step's PATH is built per scenario: the lister it sees is chosen here,
// and every other tool is the host's own, so the same scenarios run on ubuntu,
// on macOS and on the Windows runner's real listers.

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const fixtures = path.join(root, 'scripts/tests/fixtures');
const standinPath = path.join(fixtures, 'release-zip-lister-standin.cjs');
const PRE_FIX_SHA256 = 'aa62b9edec16883b3200557518f693bea8fde478de3d0522241975bcbf6eea72';
const STEP_NAME = 'Assert windows zip has host-scripts-win + qwen worker';
const PS1 = 'host-scripts-win/.*\\.ps1';
const QWEN = 'qwen-vl-worker\\.py';
const ZIP_NAME = 'cmspark-v1.17.0-windows-x64.zip';
const OK = 'windows-x64 zip content assert OK';
const CHECKING = `Checking dist-package/${ZIP_NAME}...\n`;
const win32 = process.platform === 'win32';

// GitHub executes the committed LF text; a checkout that converts line
// endings must not change what this test executes.
const readLF = file => fs.readFileSync(file, 'utf8').replaceAll('\r\n', '\n');
const shell = value => (win32 ? value.replaceAll('\\', '/') : value);
const quote = value => `'${value.replaceAll("'", "'\\''")}'`;

function runBlock(name) {
  const lines = readLF(path.join(root, '.github/workflows/release.yml')).split('\n');
  const starts = lines.flatMap((line, index) => (line === `      - name: ${name}` ? [index] : []));
  assert.equal(starts.length, 1, `${name} appears exactly once`);
  let index = starts[0] + 1;
  const props = {};
  for (let property; (property = /^        (shell|if): (.+)$/.exec(lines[index])); index += 1) props[property[1]] = property[2];
  assert.equal(lines[index], '        run: |');
  const body = [];
  for (index += 1; index < lines.length && lines[index].startsWith('          '); index += 1) body.push(lines[index].slice(10));
  assert.ok(body.length > 0, `${name} has a run block`);
  return { props, run: `${body.join('\n')}\n` };
}

const step = runBlock(STEP_NAME);
assert.equal(step.props.shell, 'bash', 'the Windows assert runs under bash');
assert.equal(step.props.if, "matrix.platform == 'windows-x64'", 'the Windows assert stays Windows-only');
assert.equal(step.run.split('\n')[0], 'set -euo pipefail');
for (const required of [PS1, QWEN]) {
  assert.ok(step.run.includes(`'${required}'`), `the Windows assert still requires ${required}`);
}
const preFix = fs.readFileSync(path.join(fixtures, 'release-windows-assert-77ab19f5.sh'));
assert.equal(createHash('sha256').update(preFix).digest('hex'), PRE_FIX_SHA256, 'the pre-fix text stays byte-exact');
const preFixText = preFix.toString('utf8');
for (const required of [PS1, QWEN]) {
  assert.ok(preFixText.includes(`list_zip "\${ZIP}" | grep -E '${required}'`), `the failed text required ${required}`);
}

// Minimal stored-method ZIP (local headers, central directory, EOCD): enough
// for a real `unzip -l` / `7z l` to list it, with no zip tool needed.
const CRC = new Int32Array(256);
for (let n = 0; n < 256; n += 1) {
  let value = n;
  for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  CRC[n] = value;
}
function crc32(buffer) {
  let value = 0xffffffff;
  for (const byte of buffer) value = CRC[(value ^ byte) & 0xff] ^ (value >>> 8);
  return (value ^ 0xffffffff) >>> 0;
}
function zip(entries) {
  const dosTime = (14 << 11) | (54 << 5) | (11 >> 1); // 2026-12-09 14:54:11, local fields
  const dosDate = ((2026 - 1980) << 9) | (12 << 5) | 9;
  const local = [];
  const central = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'latin1');
    const data = Buffer.alloc(entry.dir ? 0 : entry.size, 0x2e);
    const crc = crc32(data);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(dosTime, 10);
    header.writeUInt16LE(dosDate, 12);
    header.writeUInt32LE(crc, 14);
    header.writeUInt32LE(data.length, 18);
    header.writeUInt32LE(data.length, 22);
    header.writeUInt16LE(name.length, 26);
    const record = Buffer.alloc(46);
    record.writeUInt32LE(0x02014b50, 0);
    record.writeUInt16LE(20, 4);
    record.writeUInt16LE(20, 6);
    record.writeUInt16LE(dosTime, 12);
    record.writeUInt16LE(dosDate, 14);
    record.writeUInt32LE(crc, 16);
    record.writeUInt32LE(data.length, 20);
    record.writeUInt32LE(data.length, 24);
    record.writeUInt16LE(name.length, 28);
    record.writeUInt32LE(entry.dir ? 0x10 : 0x20, 38); // MS-DOS directory / archive attribute
    record.writeUInt32LE(offset, 42);
    local.push(header, name, data);
    central.push(record, name);
    offset += header.length + name.length + data.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, directory, end]);
}

const PREFIX = 'cmspark-windows-x64';
const SCRIPTS = ['hello-verify.ps1', 'tray-notice.ps1', 'computer-estop.ps1'];
const complete = [
  { name: `${PREFIX}/`, dir: true },
  { name: `${PREFIX}/README.txt`, size: 8612 },
  { name: `${PREFIX}/host-scripts-win/`, dir: true },
  ...SCRIPTS.map((name, index) => ({ name: `${PREFIX}/host-scripts-win/${name}`, size: 3832 + index * 1571 })),
  { name: `${PREFIX}/node_modules/inert/index.js`, size: 120 },
  { name: `${PREFIX}/qwen-vl-worker.py`, size: 11928 },
];
const variants = {
  complete,
  // The directory is still there, now holding a non-script file.
  'no-ps1': complete.filter(entry => !entry.name.endsWith('.ps1')).concat({ name: `${PREFIX}/host-scripts-win/README.txt`, size: 4096 }),
  // A same-named Markdown file must not satisfy the worker requirement.
  'no-qwen': complete.filter(entry => !entry.name.endsWith('/qwen-vl-worker.py')).concat({ name: `${PREFIX}/scripts/qwen-vl-worker.md`, size: 96 }),
};
assert.equal(variants.complete.filter(entry => entry.name.endsWith('.ps1')).length, SCRIPTS.length);
assert.equal(variants['no-ps1'].filter(entry => entry.name.endsWith('.ps1')).length, 0);
assert.ok(variants['no-ps1'].some(entry => entry.name === `${PREFIX}/host-scripts-win/`));
assert.equal(variants['no-qwen'].some(entry => entry.name.endsWith('/qwen-vl-worker.py')), false);
const archiveBytes = {
  ...Object.fromEntries(Object.entries(variants).map(([name, entries]) => [name, zip(entries)])),
  corrupt: Buffer.from('This is not a ZIP archive.\n'),
};

// The bash a `shell: bash` step gets, and the external tools the step calls.
const bashProbe = spawnSync('bash', ['-c', 'printf %s "$BASH"'], { encoding: 'utf8' });
assert.equal(bashProbe.status, 0, 'bash is on PATH');
const bashCommand = win32 ? 'bash' : bashProbe.stdout.trim();
const TOOLS = ['bash', 'ls', 'head', 'mktemp', 'tr', 'wc', 'grep', 'rm'];
const toolPath = Object.fromEntries(TOOLS.map(tool => {
  const found = spawnSync('bash', ['-c', `command -v ${tool}`], { encoding: 'utf8' });
  assert.equal(found.status, 0, `${tool} is on the bash PATH`);
  return [tool, found.stdout.trim()];
}));
for (const tool of TOOLS) assert.ok(toolPath[tool].startsWith('/'), `${tool} is found by absolute path`);

function findReal(names) {
  for (const name of names) {
    const found = spawnSync('bash', ['-c', `command -v ${name}`], { encoding: 'utf8' });
    if (found.status === 0 && found.stdout.trim()) return { name, at: found.stdout.trim() };
  }
  return null;
}
const realUnzip = findReal(['unzip']);
const realSevenZip = findReal(['7z', '7zz', '7za']);

// The step's PATH is built here and assigned inside bash, not handed to it: a
// bash that a native parent starts on the Windows runner finds the Git core
// tools under /usr/bin whatever PATH it is given, so a lister kept there
// (unzip on image 20261129.326.1) cannot be hidden through the environment.
// Every host starts a scenario from the PATH a bash step really starts with,
// minus the directories holding a lister the step must not be offered.
const LISTER_FILES = { unzip: ['unzip', 'unzip.exe'], '7z': ['7z', '7z.exe', '7zz', '7zz.exe', '7za', '7za.exe'] };
const LISTER_NAMES = ['unzip', '7z', '7zz', '7za'];
const stepPathProbe = spawnSync(bashCommand, ['--noprofile', '--norc', '-c', 'printf %s "$PATH"'], { encoding: 'utf8' });
assert.equal(stepPathProbe.status, 0, stepPathProbe.stderr);
const hostPathEntries = stepPathProbe.stdout.split(':');
// The entries of a PATH, without those that hold any of the given files.
function withoutListerDirectories(entries, files) {
  const probe = spawnSync(bashCommand, ['--noprofile', '--norc', '-c', [
    'files=(); while [ "$1" != -- ]; do files+=("$1"); shift; done; shift',
    'for entry in "$@"; do',
    '  [ -n "${entry}" ] || continue',
    '  for file in "${files[@]}"; do [ -e "${entry}/${file}" ] && { entry=; break; }; done',
    '  [ -n "${entry}" ] && printf \'%s\\n\' "${entry}"',
    'done; true',
  ].join('\n'), 'bash', ...files, '--', ...entries], { encoding: 'utf8' });
  assert.equal(probe.status, 0, probe.stderr);
  return probe.stdout.split('\n').filter(Boolean);
}
// Run bash under a given PATH. The outer bash is what gets a PATH handed to
// it; the inner one runs with the PATH assigned and starts like the runner
// starts a `shell: bash` step.
function underStepPath(stepPathValue, args, options) {
  return spawnSync(bashCommand, ['--noprofile', '--norc', '-c', 'PATH="$1"; export PATH; shift; exec "$@"',
    'bash', stepPathValue, 'bash', ...args], options);
}
const STEP_START = ['--noprofile', '--norc', '-e', '-o', 'pipefail'];
// What a step would see besides this test's own wrappers: the same PATH
// without the wrapper directory, one "<name>=<path>" line per name, or
// "<name>=absent".
function visible(stepPathValue, env, names) {
  const probe = underStepPath(stepPathValue.split(':').slice(1).join(':'),
    [...STEP_START, '-c', 'for name in "$@"; do path="$(command -v "${name}")" || path=absent; printf \'%s=%s\\n\' "${name}" "${path}"; done', 'bash', ...names],
    { encoding: 'utf8', env });
  assert.equal(probe.status, 0, probe.stderr);
  return Object.fromEntries(probe.stdout.trimEnd().split('\n').map(line => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]));
}
// How bash spells a directory of this test (Git Bash reports D:\x as /d/x).
function bashSpelling(hostDir) {
  if (!win32) return hostDir;
  const probe = spawnSync(bashCommand, ['--noprofile', '--norc', '-c', 'cd "$1" && pwd', 'bash', hostDir], { encoding: 'utf8' });
  assert.equal(probe.status, 0, `bash enters ${hostDir}: ${probe.stderr}`);
  assert.ok(probe.stdout.trim().startsWith('/'), `${hostDir} is spelled as a POSIX path by bash`);
  return probe.stdout.trim();
}
// The interpreter is named absolutely: the `bash` of the step's PATH is itself
// one of these wrappers, so `#!/usr/bin/env bash` would start it again and again.
function writeWrapper(file, body) {
  fs.writeFileSync(file, `#!${toolPath.bash}\n${body}\n`, { mode: 0o700 });
}
// Windows can still hold a handle for a moment after the child has exited.
const remove = dir => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });

function execute({ script = step.run, variant = 'complete', listers = null, real = null, grepError = false }) {
  assert.ok(Array.isArray(listers) !== Boolean(real), 'a scenario chooses stand-ins or one real lister');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cmspark-release-zip-win-'));
  const result = { dir, unconstructible: null };
  try {
    const work = path.join(dir, 'work');
    const bin = path.join(dir, 'bin');
    const tools = path.join(dir, 'tools');
    const scratch = path.join(dir, 'scratch');
    for (const made of [work, bin, tools, scratch]) fs.mkdirSync(made);
    fs.mkdirSync(path.join(work, 'dist-package'));
    result.zipPath = path.join(work, 'dist-package', ZIP_NAME);
    fs.writeFileSync(result.zipPath, archiveBytes[variant]);
    fs.writeFileSync(path.join(work, 'dist-package/CMspark-Setup-v1.17.0-windows-x64.exe'), 'inert fixture; not opened');
    fs.writeFileSync(path.join(dir, 'actual-run.sh'), script);
    // Every tool the step names is this host's own binary, reached by absolute
    // path: hiding a lister cannot take a tool with it, on any PATH layout.
    for (const tool of TOOLS) writeWrapper(path.join(tools, tool), `exec ${quote(toolPath[tool])} "$@"`);

    const receipt = path.join(dir, 'lister.receipt');
    const env = { TMPDIR: shell(scratch), STANDIN_RECEIPT: shell(receipt) };
    let hidden = [];
    if (listers) {
      hidden = [...LISTER_FILES.unzip, ...LISTER_FILES['7z']];
      for (const standin of listers) {
        const config = { entries: variants[variant], eol: '\n', ...standin };
        delete config.tool;
        env[`STANDIN_${standin.tool.toUpperCase()}_CONFIG`] = JSON.stringify(config);
        writeWrapper(path.join(bin, standin.tool),
          `exec ${quote(shell(process.execPath))} ${quote(shell(standinPath))} ${standin.tool} "$@"`);
      }
      // The step removes its listing through rm; record what rm was handed.
      writeWrapper(path.join(bin, 'rm'), [
        'listing="${@: -1}"',
        'if [ -e "${listing}" ]; then',
        '  printf \'{"tool":"rm","path":"%s","lines":%s}\\n\' "${listing}" "$(wc -l < "${listing}" | tr -d \' \')" >> "${STANDIN_RECEIPT}"',
        'else',
        '  printf \'{"tool":"rm","path":"%s","exists":false}\\n\' "${listing}" >> "${STANDIN_RECEIPT}"',
        'fi',
        `exec ${quote(toolPath.rm)} "$@"`,
      ].join('\n'));
      if (grepError) {
        env.STANDIN_GREP_ERROR_PATTERN = PS1;
        writeWrapper(path.join(bin, 'grep'), [
          'for argument in "$@"; do',
          '  if [ "${argument}" = "${STANDIN_GREP_ERROR_PATTERN}" ]; then',
          '    echo "grep: ${@: -1}: Input/output error" >&2',
          '    exit 2',
          '  fi',
          'done',
          `exec ${quote(toolPath.grep)} "$@"`,
        ].join('\n'));
      }
    } else if (real.tool === 'unzip' && realUnzip) {
      // Nothing hidden: the step's own choice, unzip first, is what runs.
    } else if (real.tool === '7z' && realSevenZip) {
      hidden = LISTER_FILES.unzip;
      const forced = real.separator === '\\' ? '-slsl-' : real.separator === '/' ? '-slsl' : '';
      // 7-Zip's -slsl / -slsl- switch forces the list separator; it is the one
      // changed variable when this host already prints the wanted separator.
      writeWrapper(path.join(bin, '7z'), forced
        ? `subcommand="$1"; shift\nexec ${quote(realSevenZip.at)} "$subcommand" ${forced} "$@"`
        : `exec ${quote(realSevenZip.at)} "$@"`);
    }
    const kept = withoutListerDirectories(hostPathEntries, hidden);
    const stepPath = [bashSpelling(bin), bashSpelling(tools), ...kept].join(':');
    const childEnv = win32 ? { ...process.env, ...env } : env;
    for (const name of ['BASH_ENV', 'ENV', 'GREP_OPTIONS']) delete childEnv[name];
    result.visible = visible(stepPath, childEnv, [...LISTER_NAMES, ...TOOLS]);
    if (real?.tool === 'unzip' && !realUnzip) {
      result.unconstructible = 'no real unzip on this host';
      return result;
    }
    if (real?.tool === '7z' && !realSevenZip) {
      result.unconstructible = 'no real 7-Zip (7z, 7zz or 7za) on this host';
      return result;
    }
    for (const tool of TOOLS) assert.notEqual(result.visible[tool], 'absent', `${tool} is on the PATH of a bash step`);
    if (listers) {
      for (const lister of LISTER_NAMES) assert.equal(result.visible[lister], 'absent', `a real ${lister} is not on the PATH of the stand-in scenario`);
    }

    // Where this host's mktemp hands out a file in the step's environment
    // (macOS ignores TMPDIR; Linux and Git Bash use it). This is also the
    // first run of a wrapper script, so a bash that cannot start them fails
    // here, by name.
    const probe = underStepPath(stepPath, [...STEP_START, '-c', 'listing="$(mktemp)"; printf \'%s\\n\' "${listing}"; ' + `${quote(toolPath.rm)} -f -- ` + '"${listing}"'],
      { encoding: 'utf8', env: childEnv });
    assert.equal(probe.status, 0, `this host's bash runs the test's wrapper scripts: ${probe.stderr}`);
    result.mktempDir = path.dirname(probe.stdout.trim());
    const child = underStepPath(stepPath, [...STEP_START, shell(path.join(dir, 'actual-run.sh'))],
      { cwd: work, env: childEnv, encoding: 'utf8', maxBuffer: 20 * 1024 * 1024 });
    // Save child bytes before asserting anything; failed roots are retained.
    fs.writeFileSync(path.join(dir, 'stdout'), child.stdout ?? '');
    fs.writeFileSync(path.join(dir, 'stderr'), child.stderr ?? '');
    fs.writeFileSync(path.join(dir, 'exit.json'), JSON.stringify({ status: child.status, signal: child.signal, error: child.error?.code ?? null }));
    Object.assign(result, {
      child, stdout: child.stdout ?? '', stderr: child.stderr ?? '', status: child.status,
      receipts: fs.existsSync(receipt) ? fs.readFileSync(receipt, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)) : [],
      scratchLeft: fs.readdirSync(scratch),
    });
    result.listingsRemoved = result.receipts.filter(receipt => receipt.tool === 'rm')
      .every(receipt => spawnSync(bashCommand, ['-c', 'test ! -e "$1"', 'bash', receipt.path], { env: childEnv }).status === 0);
    return result;
  } catch (error) {
    error.message += `; owned evidence retained at ${dir}`;
    throw error;
  }
}

function check(t, options, verify) {
  const r = execute(options);
  if (r.unconstructible) {
    remove(r.dir);
    t.skip(r.unconstructible);
    return;
  }
  try {
    assert.ifError(r.child.error);
    assert.equal(r.child.signal, null);
    verify(r);
  } catch (error) {
    error.message += `; owned evidence retained at ${r.dir}`;
    throw error;
  }
  remove(r.dir);
}

// Every listing the step created must be gone, whether or not this host's
// mktemp honours TMPDIR.
const cleaned = r => {
  assert.deepEqual(r.scratchLeft, [], 'nothing is left in the owned scratch directory');
  assert.equal(r.listingsRemoved, true, 'every listing the step created is gone');
};
const passed = (r, lister) => {
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stderr, '');
  assert.ok(r.stdout.includes(`Listing dist-package/${ZIP_NAME} with ${lister} at `), r.stdout);
  assert.ok(r.stdout.includes(`ZIP listing: ${lister} exit 0, `), r.stdout);
  assert.ok(r.stdout.includes(`ZIP assert ${PS1}: grep exit 0\n`), r.stdout);
  assert.ok(r.stdout.includes(`ZIP assert ${QWEN}: grep exit 0\n`), r.stdout);
  assert.ok(r.stdout.trimEnd().endsWith(OK), r.stdout);
  cleaned(r);
};
const missing = (r, pattern) => {
  assert.equal(r.status, 1, r.stdout);
  assert.ok(r.stdout.includes('ZIP listing: '), r.stdout);
  assert.ok(r.stdout.includes(`ZIP assert ${pattern}: grep exit 1\n`), r.stdout);
  assert.ok(r.stderr.includes(`ERROR: Windows package ZIP has no ${pattern}\n`), r.stderr);
  assert.ok(!r.stdout.includes(OK));
  cleaned(r);
};
const unreadable = (r, message) => {
  assert.equal(r.status, 1, r.stdout);
  assert.ok(r.stderr.includes(`ERROR: ${message}\n`), r.stderr);
  assert.ok(!r.stdout.includes(OK));
  cleaned(r);
};
const firstFailure = r => {
  assert.equal(r.status, 1, r.stdout);
  assert.equal(r.stdout, CHECKING, 'the pre-fix step printed only its first line');
  assert.equal(r.stderr, '');
};
const preFixPassed = r => {
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stderr, '');
  assert.ok(r.stdout.trimEnd().endsWith(OK), r.stdout);
};

const styles = [['unzip', 'unzip'], ['7z', '7z-win'], ['7z', '7z-posix']];
const standin = (tool, style, extra = {}) => ({ tool, style, ...(style === '7z-win' ? { eol: '\r\n' } : {}), ...extra });

test('lister census for a bash step on this host', t => {
  const version = (lister, args) => {
    const shown = spawnSync(bashCommand, ['-c', 'exec "$@"', 'bash', lister.at, ...args], { encoding: 'utf8' });
    return shown.stdout.split('\n').map(line => line.trim()).find(line => /^(unzip|7-Zip)/i.test(line)) ?? `exit ${shown.status}`;
  };
  t.diagnostic(`platform ${process.platform} ${os.release()}, node ${process.version}, bash ${bashProbe.stdout.trim()}`);
  t.diagnostic(`a bash step starts with ${hostPathEntries.length} PATH entries, beginning ${hostPathEntries.slice(0, 3).join(':')}`);
  t.diagnostic(`unzip: ${realUnzip ? `${realUnzip.at} — ${version(realUnzip, ['-v'])}` : 'absent from the bash PATH'}`);
  t.diagnostic(`7-Zip: ${realSevenZip ? `${realSevenZip.at} — ${version(realSevenZip, [])}` : 'absent from the bash PATH'}`);
  // Where the step's `mktemp` listing lands under an owned TMPDIR (macOS
  // ignores TMPDIR; Linux and Git Bash use it) — observed, not assumed.
  const owned = fs.mkdtempSync(path.join(os.tmpdir(), 'cmspark-release-zip-mktemp-'));
  try {
    const scratchDir = path.join(owned, 'scratch');
    fs.mkdirSync(scratchDir);
    const made = spawnSync(bashCommand, ['-c', 'listing="$(mktemp)"; printf \'%s\\n\' "${listing}"; test -e "${listing}" && printf \'created\\n\''],
      { encoding: 'utf8', env: { ...(win32 ? process.env : {}), PATH: process.env.PATH, TMPDIR: shell(scratchDir) } });
    assert.equal(made.status, 0, made.stderr);
    // bash may spell the owned directory its own way (Git Bash: /tmp/...).
    const [listing, created] = made.stdout.trimEnd().split('\n');
    assert.equal(created, 'created');
    const honoured = fs.existsSync(path.join(scratchDir, path.basename(listing)));
    t.diagnostic(`mktemp with an owned TMPDIR: ${honoured ? `creates the listing there, spelled ${path.dirname(listing)}` : `ignores TMPDIR and uses ${path.dirname(listing)}`}`);
  } finally {
    remove(owned);
  }
});
for (const [tool, style] of styles) {
  test(`current step: ${style} listing of the complete ZIP passes`, t => {
    check(t, { listers: [standin(tool, style)] }, r => passed(r, tool));
  });
  test(`current step: ${style} listing without host-scripts-win/*.ps1 is rejected as missing`, t => {
    check(t, { variant: 'no-ps1', listers: [standin(tool, style)] }, r => missing(r, PS1));
  });
  test(`current step: ${style} listing without qwen-vl-worker.py is rejected as missing`, t => {
    check(t, { variant: 'no-qwen', listers: [standin(tool, style)] }, r => missing(r, QWEN));
  });
  test(`current step: ${style} lister that exits 2 is reported as unreadable, not as missing`, t => {
    check(t, { listers: [standin(tool, style, { status: 2, stderr: `${tool}: ERROR: unexpected end of data\n` })] },
      r => unreadable(r, `could not list Windows package ZIP with ${tool} (exit 2)`));
  });
}
test('current step: a backslash 7z listing is normalized before it is matched and printed', t => {
  check(t, { listers: [standin('7z', '7z-win')] }, r => {
    for (const name of SCRIPTS) assert.ok(r.stdout.includes(`${PREFIX}/host-scripts-win/${name}`), r.stdout);
    assert.ok(!r.stdout.includes(`${PREFIX}\\host-scripts-win`), r.stdout);
  });
});
test('current step: a backslash 7z listing with LF line endings passes as well', t => {
  check(t, { listers: [standin('7z', '7z-win', { eol: '\n' })] }, r => passed(r, '7z'));
});
test('current step: the listing is captured before it is matched, and the lister runs once', t => {
  for (const [tool, style] of styles) {
    check(t, { listers: [standin(tool, style)] }, r => {
      assert.deepEqual(r.receipts.map(({ tool: used, args }) => [used, ...(args ?? [])]),
        [[tool, tool === 'unzip' ? '-l' : 'l', `dist-package/${ZIP_NAME}`], ['rm']], 'one listing, then its removal');
      assert.ok(r.receipts[1].lines > 0, `rm removed a listing that had content: ${JSON.stringify(r.receipts[1])}`);
      assert.equal(path.dirname(r.receipts[1].path), r.mktempDir, "the listing is a file of this host's mktemp");
      cleaned(r);
    });
  }
});
test('current step: a lister that prints nothing is unreadable, not an empty match', t => {
  check(t, { listers: [standin('7z', '7z-win', { empty: true })] }, r => unreadable(r, '7z printed no listing for Windows package ZIP'));
});
test('current step: a host without any lister is named', t => {
  check(t, { listers: [] }, r => unreadable(r, 'neither unzip nor 7z available to list Windows package ZIP'));
});
test('current step: a grep read error is unreadable, not missing', t => {
  check(t, { listers: [standin('7z', '7z-win')], grepError: true }, r => unreadable(r, 'could not inspect Windows package ZIP listing (grep exit 2)'));
});
test('current step: an unzip that fails is not silently replaced by a working 7z', t => {
  check(t, { listers: [standin('unzip', 'unzip', { status: 9 }), standin('7z', '7z-win')] }, r => {
    unreadable(r, 'could not list Windows package ZIP with unzip (exit 9)');
    assert.deepEqual(r.receipts.map(({ tool }) => tool), ['unzip', 'rm'], '7z was never run');
  });
});

test('the controlled ZIP is a valid archive for the real listers', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cmspark-release-zip-archive-'));
  try {
    const file = path.join(dir, ZIP_NAME);
    fs.writeFileSync(file, archiveBytes.complete);
    let tested = 0;
    for (const [lister, flag] of [[realUnzip, '-t'], [realSevenZip, 't']]) {
      if (!lister) continue;
      const run = spawnSync(bashCommand, ['-c', 'exec "$@"', 'bash', lister.at, flag, file], { encoding: 'utf8' });
      assert.equal(run.status, 0, `${lister.name} ${flag}: ${run.stdout}${run.stderr}`);
      t.diagnostic(`${lister.name} ${flag}: ${run.stdout.trimEnd().split('\n').at(-1).trim()}`);
      tested += 1;
    }
    if (tested === 0) t.skip('neither unzip nor 7-Zip on this host');
  } finally {
    remove(dir);
  }
});

test('pre-fix step (77ab19f5): a backslash listing of the complete ZIP reproduces the first failure, three times', t => {
  for (let round = 1; round <= 3; round += 1) {
    check(t, { script: preFixText, listers: [standin('7z', '7z-win')] }, r => {
      firstFailure(r);
      assert.deepEqual(r.receipts.map(({ tool, args }) => [tool, ...args]), [['7z', 'l', `dist-package/${ZIP_NAME}`]],
        'the first grep ended the step before a second listing');
    });
  }
});
test('pre-fix step: the same complete ZIP passes with unzip and with a forward-slash 7z', t => {
  for (const [tool, style] of [['unzip', 'unzip'], ['7z', '7z-posix']]) {
    check(t, { script: preFixText, listers: [standin(tool, style)] }, r => preFixPassed(r));
  }
});
test('pre-fix step: a missing resource and a failed listing print exactly what the separator difference printed', t => {
  for (const options of [
    { variant: 'no-ps1', listers: [standin('7z', '7z-win')] },
    { listers: [standin('7z', '7z-win', { status: 2 })] },
  ]) check(t, { script: preFixText, ...options }, r => firstFailure(r));
});

// Real listers on this host. Each reads the controlled ZIP itself, and the raw
// listing is inspected separately so the separator is observed, not assumed.
function rawListing(at, args) {
  const shown = spawnSync(bashCommand, ['-c', 'exec "$@"', 'bash', at, ...args], { maxBuffer: 20 * 1024 * 1024 });
  const text = shown.stdout.toString('latin1');
  const rows = text.split('\n').map(line => line.replace(/\r$/, ''));
  const count = separator => rows.filter(line => SCRIPTS.some(name => line.endsWith(`host-scripts-win${separator}${name}`))).length;
  return {
    status: shown.status,
    eol: text.includes('\r\n') ? 'CRLF' : 'LF',
    slash: count('/'),
    backslash: count('\\'),
    row: rows.find(line => line.endsWith(SCRIPTS[0])) ?? null,
  };
}
function realCheck(t, options, verify) {
  check(t, options, r => {
    const lister = options.real.tool === 'unzip' ? realUnzip : realSevenZip;
    const forced = options.real.separator === '\\' ? '-slsl-' : options.real.separator === '/' ? '-slsl' : '';
    const raw = rawListing(lister.at, [options.real.tool === 'unzip' ? '-l' : 'l', ...(forced ? [forced] : []), r.zipPath]);
    verify(r, raw);
  });
}

test('real unzip: forward slashes as stored; the current step passes', t => {
  realCheck(t, { real: { tool: 'unzip' } }, (r, raw) => {
    assert.equal(raw.status, 0);
    assert.equal(raw.slash, SCRIPTS.length);
    assert.equal(raw.backslash, 0);
    passed(r, 'unzip');
  });
});
test('real 7-Zip: the separator this OS prints is observed; the current step passes and names 7z', t => {
  realCheck(t, { real: { tool: '7z' } }, (r, raw) => {
    assert.equal(raw.status, 0);
    t.diagnostic(`real 7-Zip ${realSevenZip.at}: ${raw.eol} rows, ${raw.backslash} backslash row(s), ${raw.slash} slash row(s), e.g. ${JSON.stringify(raw.row)}`);
    assert.equal(raw[win32 ? 'backslash' : 'slash'], SCRIPTS.length, JSON.stringify(raw));
    assert.equal(raw[win32 ? 'slash' : 'backslash'], 0, JSON.stringify(raw));
    passed(r, '7z');
  });
});
for (const [variant, pattern] of [['no-ps1', PS1], ['no-qwen', QWEN]]) {
  test(`real 7-Zip: the ZIP without ${pattern} is rejected as missing`, t => {
    realCheck(t, { variant, real: { tool: '7z' } }, r => missing(r, pattern));
  });
}
test('real 7-Zip: a file that is not a ZIP is unreadable, not missing', t => {
  realCheck(t, { variant: 'corrupt', real: { tool: '7z' } }, r => unreadable(r, 'could not list Windows package ZIP with 7z (exit 2)'));
});
// The pre-fix outcome follows the separator the real lister prints. The forced
// runs change that one variable on the same archive with the same 7-Zip; a
// 7-Zip that ignores the switch makes that run skip with the row it printed.
const printedSeparator = raw => (raw.backslash === SCRIPTS.length && raw.slash === 0 ? '\\'
  : raw.slash === SCRIPTS.length && raw.backslash === 0 ? '/' : null);
for (const separator of [null, '/', '\\']) {
  const label = separator ? `forced to ${separator}` : 'its default separator';
  const wanted = separator ?? (win32 ? '\\' : '/');
  test(`pre-fix step with the real 7-Zip (${label}): the separator decides`, t => {
    realCheck(t, { script: preFixText, real: { tool: '7z', separator } }, (r, raw) => {
      const printed = printedSeparator(raw);
      t.diagnostic(`real 7-Zip, ${label}: ${raw.eol} rows, ${raw.backslash} backslash row(s), ${raw.slash} slash row(s) → pre-fix exit ${r.status}`);
      if (printed !== wanted) {
        t.skip(`this 7-Zip did not list with ${JSON.stringify(wanted)}: exit ${raw.status}, row ${JSON.stringify(raw.row)}`);
        return;
      }
      if (printed === '\\') firstFailure(r);
      else preFixPassed(r);
    });
  });
  test(`current step with the real 7-Zip (${label}): passes whatever separator is printed`, t => {
    realCheck(t, { real: { tool: '7z', separator } }, (r, raw) => {
      if (printedSeparator(raw) !== wanted) {
        t.skip(`this 7-Zip did not list with ${JSON.stringify(wanted)}: exit ${raw.status}, row ${JSON.stringify(raw.row)}`);
        return;
      }
      passed(r, '7z');
    });
  });
}
