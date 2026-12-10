import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';import os from 'node:os';import {createRequire} from 'node:module';import {fileURLToPath} from 'node:url';import {verifyWhisperPin} from '../whisper-pin-bundle-proof.mjs';
const sourceRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const require = createRequire(path.join(sourceRoot, 'package.json'));
const ts = require('typescript');
const names = ['whisper-binary-pins', 'binary-resolve', 'whisper-binary-download', 'whisper-prewarm', 'whisper-state', 'stt-session-service'];
function fixture(t, omitIntelPin=false){const root=fs.mkdtempSync(path.join(os.tmpdir(),'cmspark-pin-proof-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));fs.mkdirSync(root+'/src/voice',{recursive:true});fs.mkdirSync(root+'/dist/voice',{recursive:true});fs.copyFileSync(sourceRoot+'/tsconfig.json',root+'/tsconfig.json');const cfg=ts.readConfigFile(root+'/tsconfig.json',ts.sys.readFile),o=ts.parseJsonConfigFileContent(cfg.config,ts.sys,root).options;for(const n of names){const f=root+'/src/voice/'+n+'.ts';let source=fs.readFileSync(sourceRoot+'/src/voice/'+n+'.ts','utf8');if(omitIntelPin&&n==='whisper-binary-pins'){source=source.replace(/^  "darwin-x64": "[0-9a-f]{64}",$/m,'')}fs.writeFileSync(f,source);fs.writeFileSync(root+'/dist/voice/'+n+'.js',ts.transpileModule(fs.readFileSync(f,'utf8'),{compilerOptions:o,fileName:f}).outputText)}const dest='dist/voice/whisper-binary-pins.js',inputs={[dest]:{imports:[]}};for(const n of names.slice(1))inputs['dist/voice/'+n+'.js']={imports:[{path:dest,kind:'require-call'}]};return{root,typescript:ts,metafile:{inputs,outputs:{'out.js':{entryPoint:'dist/index.js',bytes:6,inputs:Object.fromEntries(names.map(n=>['dist/voice/'+n+'.js',{bytesInOutput:1}]))}}},bundle:Buffer.from('bundle'),replay:Buffer.from('bundle'),arch:'darwin-arm64'}}
test('checks the fixture against the application source graph and extracts both CPU pins', t => {
  // The synthetic graph below also drives the negative controls. Detect a new
  // production consumer even when the guard and fixture still agree with each other.
  const { platform, target, externals } = require('./scripts/esbuild-bundle-args.json');
  const { metafile } = require('esbuild').buildSync({
    absWorkingDir: sourceRoot, entryPoints: ['src/index.ts'], platform, target,
    external: externals, bundle: true, metafile: true, write: false,
  });
  const pinPath = 'src/voice/whisper-binary-pins.ts';
  const consumers = Object.entries(metafile.inputs)
    .filter(([, input]) => input.imports.some(edge => edge.path === pinPath))
    .map(([file]) => file);
  assert.deepEqual(consumers.sort(), names.slice(1).map(name => `src/voice/${name}.ts`).sort());

  const f = fixture(t);
  assert.equal(verifyWhisperPin(f), '0a350c600a91be8d7afa68aa046b9906802c02392f1f1a546768a6685059649d');
  f.arch = 'darwin-x64';
  assert.equal(verifyWhisperPin(f), 'b911433748f8e6a2b8b2714a92059c948ad016b42505ec332f4083c58a44840b');
});
test('rejects a mismatched replayed bundle',t=>{const f=fixture(t);f.replay=Buffer.from('other');assert.throws(()=>verifyWhisperPin(f),/BUNDLE_MISMATCH/)});
test('rejects stale compiled consumers', t => {
  for (const consumer of ['stt-session-service', 'binary-resolve']) {
    const f = fixture(t);
    fs.appendFileSync(path.join(f.root, 'dist', 'voice', consumer + '.js'), '\n// changed');
    assert.throws(() => verifyWhisperPin(f), /WHISPER_PIN_PROOF_STALE/);
  }
});
test('requires the CPU resolver edge and rejects an additional consumer edge', t => {
  const missing = fixture(t);
  missing.metafile.inputs['dist/voice/binary-resolve.js'].imports = [];
  assert.throws(() => verifyWhisperPin(missing), /WHISPER_PIN_PROOF_GRAPH/);

  const extra = fixture(t);
  extra.metafile.inputs['dist/other.js'] = { imports: [{path: 'dist/voice/whisper-binary-pins.js', kind: 'require-call'}] };
  assert.throws(() => verifyWhisperPin(extra), /WHISPER_PIN_PROOF_GRAPH/);
});
test('rejects modified pin resolution semantics',t=>{const f=fixture(t),file=f.root+'/src/voice/whisper-binary-pins.ts';let s=fs.readFileSync(file,'utf8').replace('pin.trim().toLowerCase()','pin.trim()');fs.writeFileSync(file,s);const cfg=ts.readConfigFile(f.root+'/tsconfig.json',ts.sys.readFile),o=ts.parseJsonConfigFileContent(cfg.config,ts.sys,f.root).options;fs.writeFileSync(f.root+'/dist/voice/whisper-binary-pins.js',ts.transpileModule(s,{compilerOptions:o,fileName:file}).outputText);assert.throws(()=>verifyWhisperPin(f),/FUNCTION_CONTRACT/)});
test('rejects missing macOS architecture pin',t=>{const f=fixture(t,true);f.arch='darwin-x64';assert.throws(()=>verifyWhisperPin(f),/MISSING/)});
test('rejects a graph whose output does not contain the pin module',t=>{const f=fixture(t);delete f.metafile.outputs['out.js'].inputs['dist/voice/whisper-binary-pins.js'];assert.throws(()=>verifyWhisperPin(f),/GRAPH/)});
test('rejects an extra top-level pin mutation even when compiled output is fresh',t=>{const f=fixture(t),file=f.root+'/src/voice/whisper-binary-pins.ts';const s=fs.readFileSync(file,'utf8')+'\nWHISPER_BINARY_SHA256["darwin-arm64"] = "'+ '0'.repeat(64) +'"\n';fs.writeFileSync(file,s);const cfg=ts.readConfigFile(f.root+'/tsconfig.json',ts.sys.readFile),o=ts.parseJsonConfigFileContent(cfg.config,ts.sys,f.root).options;fs.writeFileSync(f.root+'/dist/voice/whisper-binary-pins.js',ts.transpileModule(s,{compilerOptions:o,fileName:file}).outputText);assert.throws(()=>verifyWhisperPin(f),/SOURCE/)});
