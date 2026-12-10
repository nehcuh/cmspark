#!/usr/bin/env node
'use strict';
// Stand-in lister for scripts/tests/release-zip-listing-windows.test.mjs.
//
// The test decides which lister the release assert sees, the path separator
// that lister prints, its line ending and its exit status, independently of
// what this host has installed. This program reproduces the entry-row,
// separator and footer shapes of the two real listers (Info-ZIP unzip `-l`,
// 7-Zip 26.06 `l`) from the test's entry list. It never reads the archive.
//
//   node release-zip-lister-standin.cjs <unzip|7z> <lister args...>
//
// Configuration arrives through the environment, one JSON object per tool:
//   STANDIN_UNZIP_CONFIG / STANDIN_7Z_CONFIG
//     entries  [{ name, dir?, size? }]   POSIX entry names
//     style    "unzip" | "7z-win" | "7z-posix"
//     eol      "\n" | "\r\n"             (default "\n")
//     status   exit status after printing (default 0)
//     empty    print no listing
//     stderr   text for stderr
// Each invocation appends one JSON line to STANDIN_RECEIPT:
//   {"tool":"7z","args":["l","<archive>"]}

const fs = require('node:fs');

const [tool, ...args] = process.argv.slice(2);
const config = JSON.parse(process.env[`STANDIN_${tool.toUpperCase()}_CONFIG`] || '{}');
const status = Number(config.status || 0);

fs.appendFileSync(process.env.STANDIN_RECEIPT, `${JSON.stringify({ tool, args })}\n`);

const listFlag = tool === 'unzip' ? '-l' : tool === '7z' ? 'l' : null;
if (!listFlag || args.length !== 2 || args[0] !== listFlag) {
  process.stderr.write(`standin ${tool}: unexpected arguments ${JSON.stringify(args)}\n`);
  process.exit(64);
}

if (config.stderr) process.stderr.write(config.stderr);
if (config.empty) process.exit(status);

const eol = config.eol || '\n';
const archive = args[1];
const entries = config.entries || [];
const bytes = entry => entry.size || 0;

// Info-ZIP unzip 6.00: names as stored, so directories keep their tail slash.
function unzipListing() {
  const lines = [`Archive:  ${archive}`, '  Length      Date    Time    Name', '---------  ---------- -----   ----'];
  for (const entry of entries) {
    lines.push(`${String(bytes(entry)).padStart(9)}  12-09-2026 14:54   ${entry.name}`);
  }
  const total = entries.reduce((sum, entry) => sum + bytes(entry), 0);
  lines.push('---------                     -------');
  lines.push(`${String(total).padStart(9)}                     ${entries.length} files`);
  return lines;
}

// 7-Zip 26.06: the path carries the OS separator unless -slsl says otherwise,
// and a directory row has no tail separator.
function sevenZipListing() {
  const windows = config.style === '7z-win';
  const shown = entry => (entry.dir ? entry.name.replace(/\/$/, '') : entry.name);
  const path = entry => (windows ? shown(entry).replaceAll('/', '\\') : shown(entry));
  const size = String(entries.reduce((sum, entry) => sum + bytes(entry), 0));
  const files = entries.filter(entry => !entry.dir).length;
  const folders = entries.length - files;
  const archiveBytes = fs.statSync(archive).size;
  const lines = [
    '',
    '7-Zip 26.06 (x64) : Copyright (c) 1999-2026 Igor Pavlov : 2026-11-06',
    '64-bit Windows : stand-in banner',
    '',
    'Scanning the drive for archives:',
    `1 file, ${archiveBytes} bytes (${Math.ceil(archiveBytes / 1048576)} MiB)`,
    '',
    `Listing archive: ${archive}`,
    '',
    '--',
    `Path = ${archive}`,
    'Type = zip',
    `Physical Size = ${archiveBytes}`,
    '',
    '   Date      Time    Attr         Size   Compressed  Name',
    '------------------- ----- ------------ ------------  ------------------------',
  ];
  for (const entry of entries) {
    const width = String(bytes(entry)).padStart(12);
    lines.push(`2026-12-09 14:54:11 ${entry.dir ? 'D....' : '....A'}${width}${width}  ${path(entry)}`);
  }
  lines.push('------------------- ----- ------------ ------------  ------------------------');
  lines.push(`2026-12-09 14:54:11       ${size.padStart(12)} ${size.padStart(12)}  ${files} files${folders ? `, ${folders} folders` : ''}`);
  return lines;
}

fs.writeSync(1, `${(tool === 'unzip' ? unzipListing() : sevenZipListing()).join(eol)}${eol}`);
process.exit(status);
