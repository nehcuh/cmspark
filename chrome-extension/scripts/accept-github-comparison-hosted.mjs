// #464: hosted real Chromium acceptance, not a synthetic DOM recorder.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { spawn, execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { once } from 'node:events'
import { PIN, SOURCE_PIN_SHA256, SUPPLIER_ROLLBACK_FAILED, supplyFixedCft, displayReadyProjection, observeDisplayReady, prepareXvfbWarm } from './cft-linux-supplier-732.mjs'

export const BASE = '30f4aa867ca1b9970f0fa4d72fc993a13af49972'
export const HEAD = 'e40857d70c58cdd50ad52f0f78efbce35ffbac48'
export const PAGE = `https://github.com/nehcuh/cmspark/compare/${BASE}..${HEAD}`
export const BOUNDS = Object.freeze({ navigation: 60_000, outer: 120_000 })
const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '../..')
const REPO = ROOT
const hash = x => crypto.createHash('sha256').update(x).digest('hex')
function refusal(code) { throw new Error(code) }
export function preflight(env, platform, stat = fs.lstatSync, realpath = fs.realpathSync, uid = process.getuid?.()) {
  if (platform !== 'linux' || env.GITHUB_ACTIONS !== 'true' || env.RUNNER_OS !== 'Linux' || env.RUNNER_ENVIRONMENT !== 'github-hosted' || env.ImageOS !== 'ubuntu22' || !env.RUNNER_TEMP || !path.isAbsolute(env.RUNNER_TEMP)) refusal('HOSTED_ONLY')
  const temp = path.resolve(env.RUNNER_TEMP), s = stat(temp)
  if (!s.isDirectory() || s.isSymbolicLink() || s.uid !== uid || realpath(temp) !== temp) refusal('RUNNER_TEMP_NOT_OWNED')
  return temp
}
export function childEnvironment(owned, env, display) {
  const out = { PATH: '/usr/bin:/bin', HOME: path.join(owned, 'home'), TMPDIR: path.join(owned, 'tmp'),
    XDG_CONFIG_HOME: path.join(owned, 'config'), XDG_CACHE_HOME: path.join(owned, 'cache'),
    LANG: 'C.UTF-8', TZ: 'UTC', CMSPARK_DATA_DIR: path.join(owned, 'data') }
  if (display !== undefined) { if (!/^:[0-9]{1,5}$/.test(display)) refusal('INVALID_DISPLAY'); out.DISPLAY = display }
  if (typeof env.RUNNER_TRACKING_ID === 'string') out.RUNNER_TRACKING_ID = env.RUNNER_TRACKING_ID
  return out
}
export function chromeArgs(owned, extension) {
  if (path.dirname(extension) !== owned) refusal('EXTENSION_OUTSIDE_OWNED')
  return [`--user-data-dir=${path.join(owned, 'profile')}`, '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0',
    `--disable-extensions-except=${extension}`, `--load-extension=${extension}`, '--password-store=basic', '--no-first-run', '--no-default-browser-check', 'about:blank']
}
export function compareProduced(actual, expected, parse) {
  assert.deepEqual(parse(actual.diff_text), parse(expected))
  const hunks = s => [...s.matchAll(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm)].map(x => [Number(x[1]), Number(x[2] ?? 1), Number(x[3]), Number(x[4] ?? 1)])
  assert.deepEqual(hunks(actual.diff_text), hunks(expected))
  assert.equal(actual.base, BASE); assert.equal(actual.head, HEAD)
  assert.equal(actual.repository, 'https://github.com/nehcuh/cmspark')
  assert.equal(actual.file_count, 4); assert.equal(actual.additions, 33); assert.equal(actual.deletions, 4)
}
export function profileMarkers464(owned, lstat = fs.lstatSync) {
  if (!path.isAbsolute(owned)) refusal('INVALID_OWNED')
  const markers = [['profile', 1, false], ['profile/Local State', 2, false], ['profile/Default', 4, false], ['profile/Default/Preferences', 8, false], ['profile/First Run', 16, false],
    ['profile/SingletonLock', 32, true], ['profile/SingletonSocket', 64, true], ['profile/SingletonCookie', 128, true]]
  let profileMarkerMask = 0, profileMarkerErrorMask = 0
  for (const [relative, bit, allowLink] of markers) {
    try { if (lstat(path.join(owned, relative)).isSymbolicLink() && !allowLink) profileMarkerErrorMask |= bit; else profileMarkerMask |= bit }
    catch { profileMarkerErrorMask |= bit }
  }
  return { profileMarkerMask, profileMarkerErrorMask }
}
export function displayProbe464(display, ms = 2000, run = execFileSync) {
  if (!/^:[0-9]{1,5}$/.test(display) || !Number.isInteger(ms) || ms <= 0 || ms > 2000) refusal('INVALID_DISPLAY_PROBE')
  try {
    run('/usr/bin/xdpyinfo', ['-display', display], { env: { PATH: '/usr/bin:/bin', DISPLAY: display, LANG: 'C.UTF-8', TZ: 'UTC' }, timeout: ms, stdio: ['ignore', 'ignore', 'ignore'] })
    return 'ACCEPTED'
  } catch (error) {
    let code
    try { const d = Object.getOwnPropertyDescriptor(error, 'code'); if (d && Object.hasOwn(d, 'value')) code = d.value } catch {}
    return code === 'ENOENT' ? 'MISSING' : 'REFUSED'
  }
}
// Only finite constants are ever emitted, including on assertion/CDP/network failures.
const STAGES = new Set(['PREFLIGHT', 'SUPPLY', 'GIT', 'BUNDLE', 'XVFB', 'CHROMIUM', 'WORKER', 'AUTH', 'NAVIGATION', 'POSITIVE', 'NEGATIVES', 'CLEANUP', 'COMPLETE'])
// Last-entered test operation only, never a failure cause or pass/authority input.
const ACCEPTANCE_OPERATIONS = new Set([
  'PREFLIGHT','SUPPLY_FIXED_CFT','GIT_EXPECTATION','BUNDLE','XVFB_READY','CHROMIUM_IDENTITY','CHROMIUM_PORT','CHROMIUM_CONNECT',
  'WORKER_DISCOVER_FETCH','WORKER_DISCOVER_PARSE','WORKER_FOUND','WORKER_CONNECT','WORKER_API','WORKER_CREATE','WORKER_TAB_ID','WORKER_TARGET','WORKER_TARGET_ID',
  'AUTH_LISTEN','AUTH_BAD_PROOF','AUTH_PREAUTH_RESULT','AUTH_CONFIGURE','AUTH_CONNECTED',
  'NAV_LOAD','NAV_CONNECT','NAV_DOM_READY',
  'POSITIVE_DISPATCH','POSITIVE_PROVENANCE','POSITIVE_COMPARE','POSITIVE_CAPTURE','POSITIVE_CREATE','POSITIVE_RELOAD','POSITIVE_FILES',
  'NEG_IDENTITY','NEG_OWNER','NEG_MANUAL','NEG_FOREIGN_AUTH','NEG_FOREIGN_PENDING','NEG_FOREIGN_SETTLE','NEG_REPLAY','NEG_FOLDED_SETUP','NEG_FOLDED_DISPATCH','NEG_FOLDED_CAPTURE','NEG_FOLDED_REFUSE','NEG_FOLDED_RESTORE','NEG_LOADING_SETUP','NEG_LOADING_DISPATCH','NEG_LOADING_CAPTURE','NEG_LOADING_REFUSE','NEG_LOADING_RESTORE','NEG_MOVED_SETUP','NEG_MOVED_DISPATCH','NEG_MOVED_PROVENANCE','NEG_MOVED_CAPTURE','NEG_MOVED_RESTORE',
  'COMPLETE',
])
function acceptanceOperationProjection464(runtime) {
  try {
    const d=Object.getOwnPropertyDescriptor(runtime,'acceptanceOperation')
    return d&&Object.hasOwn(d,'value')&&typeof d.value==='string'&&ACCEPTANCE_OPERATIONS.has(d.value)?d.value:undefined
  } catch { return undefined }
}
const CLEANUP_ERRORS = new Set(['FORWARD_REJECT','ESBUILD_STOP','BUILD_SETTLE','BUILD_UNSETTLED','SOCKET_TERMINATE','SERVER_CLOSE','CLIENT_ABORT','CHILD_CLOSE','SUPPLIER_ROLLBACK','SUPPLIER_DISPOSE','DIRECTORY_REMOVE','DEADLINE'])
function cleanupErrorProjection464(runtime) {
  try {
    const d=Object.getOwnPropertyDescriptor(runtime,'cleanupError')
    return d&&Object.hasOwn(d,'value')&&typeof d.value==='string'&&CLEANUP_ERRORS.has(d.value)?d.value:undefined
  } catch { return undefined }
}

function displayStartupProjection464(runtime) {
  try {
    const d=Object.getOwnPropertyDescriptor(runtime,'xvfbDisplay')
    return d&&Object.hasOwn(d,'value')&&d.value&&typeof d.value==='object'?displayReadyProjection(d.value):undefined
  } catch { return undefined }
}
const PROC_STATES = ['R','S','D','Z','T','t','I','OTHER','MISSING']
const WCHAN_CLASSES = ['ZERO','WAIT_CHILD','IO_WAIT','POLL','SLEEP','OTHER','UNAVAILABLE']
const DISPLAY_STATES = ['PENDING','READY','PIPE_ERROR','PIPE_EOF','PIPE_CLOSED','CHILD_ERROR','CHILD_CLOSED','INVALID']
function xvfbWaitProjection464(runtime) {
  try {
    const d=Object.getOwnPropertyDescriptor(runtime,'xvfbWait')
    if(!d||!Object.hasOwn(d,'value')||!d.value||typeof d.value!=='object')return undefined
    const own=k=>{const p=Object.getOwnPropertyDescriptor(d.value,k);return p&&Object.hasOwn(p,'value')?p.value:undefined}
    const procState=own('procState'),childState=own('childState'),wchanClass=own('wchanClass')
    const cpuTicks=own('cpuTicks'),threads=own('threads'),children=own('children'),fdCount=own('fdCount'),elapsedMs=own('elapsedMs')
    if(!PROC_STATES.includes(procState)||!['NONE',...PROC_STATES].includes(childState)||!WCHAN_CLASSES.includes(wchanClass))return undefined
    if(!(cpuTicks===null||Number.isInteger(cpuTicks)&&cpuTicks>=0&&cpuTicks<=1000000))return undefined
    if(!(threads===null||Number.isInteger(threads)&&threads>=0&&threads<=256))return undefined
    if(!(children===null||Number.isInteger(children)&&children>=0&&children<=16))return undefined
    if(!(fdCount===null||Number.isInteger(fdCount)&&fdCount>=0&&fdCount<=1024))return undefined
    if(!Number.isInteger(elapsedMs)||elapsedMs<0||elapsedMs>10000)return undefined
    return {procState,cpuTicks,threads,children,childState,wchanClass,fdCount,elapsedMs}
  } catch { return undefined }
}
// Readiness latency and the bounded post-deadline drain are finite timings only;
// neither carries a display number, pipe body, path or process identifier.
function xvfbTimingProjection464(runtime,key) {
  try {
    const d=Object.getOwnPropertyDescriptor(runtime,key)
    if(!d||!Object.hasOwn(d,'value')||!Number.isInteger(d.value)||d.value<0||d.value>10000)return undefined
    return d.value
  } catch { return undefined }
}
const WARM_STATES = ['FRAME','TIMEOUT','SPAWN_REFUSED']
function xvfbWarmProjection464(runtime) {
  try {
    const d=Object.getOwnPropertyDescriptor(runtime,'xvfbWarm')
    if(!d||!Object.hasOwn(d,'value')||!d.value||typeof d.value!=='object')return undefined
    const own=k=>{const p=Object.getOwnPropertyDescriptor(d.value,k);return p&&Object.hasOwn(p,'value')?p.value:undefined}
    const settled=own('settled'),ms=own('ms')
    if(!WARM_STATES.includes(settled)||!Number.isInteger(ms)||ms<0||ms>10000)return undefined
    return {settled,ms}
  } catch { return undefined }
}
function xvfbLateProjection464(runtime) {
  try {
    const d=Object.getOwnPropertyDescriptor(runtime,'xvfbLate')
    if(!d||!Object.hasOwn(d,'value')||!d.value||typeof d.value!=='object')return undefined
    const own=k=>{const p=Object.getOwnPropertyDescriptor(d.value,k);return p&&Object.hasOwn(p,'value')?p.value:undefined}
    const state=own('state'),ms=own('ms')
    if(!DISPLAY_STATES.includes(state)||!Number.isInteger(ms)||ms<0||ms>10000)return undefined
    return {state,ms}
  } catch { return undefined }
}

function startupProjection464(value) {
  if (!value || typeof value !== 'object') return undefined
  const keys=['step','spawnError','exitObserved','exitCode','signal','sandboxUnavailable','namespaceDenied','displayUnavailable','stderrTruncated','stderrRetainedBytes','devToolsListening','portFileRead','stderrSiteMask','stderrSeverityMask'], out={}
  for(const key of keys) { const d=Object.getOwnPropertyDescriptor(value,key);if(!d||!Object.hasOwn(d,'value'))return undefined;out[key]=d.value }
  if (!['SPAWN','DISPLAY_FD','DISPLAY_PARTIAL','DISPLAY_INVALID','DISPLAY_READY','PORT_FILE','PORT_PARSE','CDP_CONNECT','CONNECTED'].includes(out.step) ||
      !['NONE','SIGABRT','SIGTRAP','SIGSEGV','SIGTERM','SIGKILL','OTHER'].includes(out.signal) ||
      !(out.exitCode===null||Number.isInteger(out.exitCode)&&out.exitCode>=0&&out.exitCode<=255) ||
      !Number.isInteger(out.stderrRetainedBytes) || out.stderrRetainedBytes<0 || out.stderrRetainedBytes>8192 ||
      !Number.isInteger(out.stderrSiteMask) || out.stderrSiteMask<0 || out.stderrSiteMask>1023 ||
      !Number.isInteger(out.stderrSeverityMask) || out.stderrSeverityMask<0 || out.stderrSeverityMask>15 ||
      !['NOT_ATTEMPTED','READ','ENOENT','EACCES','EPERM','EISDIR','OTHER'].includes(out.portFileRead) ||
      keys.filter(k=>!['step','exitCode','signal','stderrRetainedBytes','portFileRead','stderrSiteMask','stderrSeverityMask'].includes(k)).some(k=>typeof out[k]!=='boolean')) return undefined
  return out
}
export function receipt(stage, passed, cases, runtime = {}) {
  if (!STAGES.has(stage) || typeof passed !== 'boolean' || !Number.isSafeInteger(cases) || cases < 0 || cases > 32) refusal('INVALID_RECEIPT')
  const startup=startupProjection464(runtime.chromiumStartup), xvfbStartup=startupProjection464(runtime.xvfbStartup)
  const acceptanceOperation=acceptanceOperationProjection464(runtime), cleanupError=cleanupErrorProjection464(runtime)
  const xvfbDisplay=displayStartupProjection464(runtime), xvfbWait=xvfbWaitProjection464(runtime)
  const xvfbReadyMs=xvfbTimingProjection464(runtime,'xvfbReadyMs'), xvfbLate=xvfbLateProjection464(runtime), xvfbWarm=xvfbWarmProjection464(runtime)
  return { schema: 1, stage, passed, cases, browserAcceptance: passed ? 'REAL_HOSTED_CHROMIUM' : 'NOT_PASSED',
    authBoundary: 'FIXTURE_PRIMITIVES_AND_PRODUCTION_PENDING', fullStartServer: false, reviewReady: false,
    ...(startup?{chromiumStartup:startup}:{}),
    ...(xvfbStartup?{xvfbStartup}:{}),
    ...(xvfbDisplay?{xvfbDisplay}:{}),
    ...(xvfbWait?{xvfbWait}:{}),
    ...(xvfbReadyMs===undefined?{}:{xvfbReadyMs}),
    ...(xvfbLate?{xvfbLate}:{}),
    ...(xvfbWarm?{xvfbWarm}:{}),
    ...(acceptanceOperation?{acceptanceOperation}:{}),
    ...(cleanupError?{cleanupError}:{}),
    ...Object.fromEntries(Object.keys(runtime).filter(k=>!['acceptanceOperation','cleanupError','xvfbDisplay','xvfbWait','xvfbReadyMs','xvfbLate','xvfbWarm'].includes(k)).map(k=>[k,runtime[k]]).filter(([k,v]) => ['node', 'chromium', 'image', 'source', 'sourcePinSHA256', 'base', 'head', 'expectedDiffSHA256', 'producedDiffSHA256', 'fileCount', 'additions', 'deletions', 'profileMarkerMask', 'profileMarkerErrorMask', 'displayProbe'].includes(k) &&
      (typeof v === 'string' && !['profileMarkerMask', 'profileMarkerErrorMask'].includes(k) && (k !== 'displayProbe' || ['ACCEPTED', 'REFUSED', 'MISSING'].includes(v)) && v.length <= 200 && /^[A-Za-z0-9 ._:/+-]+$/.test(v) || typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && (!['profileMarkerMask', 'profileMarkerErrorMask'].includes(k) || v <= 255)))) }
}
function deferred() { let resolve, reject; const promise = new Promise((a,b) => { resolve=a;reject=b }); return { promise, resolve, reject } }
function limit(promise, ms, code) {
  let timer; return Promise.race([promise, new Promise((_,reject) => { timer = setTimeout(() => reject(new Error(code)), ms) })]).finally(() => clearTimeout(timer))
}
async function waitForFile(filename, ms, observe = () => {}) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    let text
    try { text = fs.readFileSync(filename, 'utf8') }
    catch (error) {
      let code = 'OTHER'
      try { const d=Object.getOwnPropertyDescriptor(error,'code');if(d&&Object.hasOwn(d,'value')&&['ENOENT','EACCES','EPERM','EISDIR'].includes(d.value))code=d.value } catch {}
      observe(code)
      await new Promise(r => setTimeout(r, 25));continue
    }
    observe('READ');return text
  }
  refusal('STARTUP_FILE_MISSING')
}
// Diagnostics only: shared owned-child observation, never stderr text/paths or success authority.
// Continue draining the pipe after the memory cap. Snapshot before cleanup so an
// owned SIGTERM during retirement cannot be reported as the startup result.
export function observeChromiumStartup464() {
  let step='SPAWN',spawnError=false,exitObserved=false,exitCode=null,signal='NONE',text='',bytes=0,stderrTruncated=false,portFileRead='NOT_ATTEMPTED'
  // Fixed source/severity token observations only; never a root-cause or pass signal.
  // Keep bit order stable. Unsupported/textual prefixes, sites and severities stay unclassified.
  const sites=['dbus/bus.cc','ui/ozone/platform/x11/ozone_platform_x11.cc','ui/gtk/gtk_ui.cc','ui/gl/init/gl_factory.cc','content/browser/gpu/gpu_process_host.cc','components/crash/core/app/crashpad_linux.cc','components/os_crypt/async/browser/freedesktop_secret_key_provider.cc','chrome/browser/process_singleton_posix.cc','chrome/browser/chrome_browser_main.cc','content/browser/devtools/devtools_http_handler.cc']
  function logMasks() {
    let stderrSiteMask=0,stderrSeverityMask=0
    for(const line of text.split('\n')) {
      const m=/^\[(?:[0-9]+:){0,2}(?:[0-9]{4}\/[0-9]{6}\.[0-9]{6}:)?(?:[0-9]+:)?(INFO|WARNING|ERROR|FATAL):([^:\r\n\]]+):[0-9]{1,10}\] /.exec(line)
      if(!m)continue
      const site=sites.indexOf(m[2]);if(site<0)continue
      stderrSiteMask|=1<<site;stderrSeverityMask|=1<<['INFO','WARNING','ERROR','FATAL'].indexOf(m[1])
    }
    return {stderrSiteMask,stderrSeverityMask}
  }
  return {
    step(value) { if(!['SPAWN','DISPLAY_FD','DISPLAY_PARTIAL','DISPLAY_INVALID','DISPLAY_READY','PORT_FILE','PORT_PARSE','CDP_CONNECT','CONNECTED'].includes(value))throw new Error('INVALID_STARTUP_STEP');step=value },
    portFile(value) { if(!['NOT_ATTEMPTED','READ','ENOENT','EACCES','EPERM','EISDIR','OTHER'].includes(value))throw new Error('INVALID_PORT_FILE_OBSERVATION');portFileRead=value },
    track(child) {
      child.on('error',()=>{spawnError=true})
      child.on('exit',(code,sig)=>{exitObserved=true;exitCode=Number.isInteger(code)&&code>=0&&code<=255?code:null;signal=sig==null?'NONE':['SIGABRT','SIGTRAP','SIGSEGV','SIGTERM','SIGKILL'].includes(sig)?sig:'OTHER'})
      child.stderr.on('error',()=>{stderrTruncated=true})
      child.stderr.on('data',chunk=>{
        if(!Buffer.isBuffer(chunk)){stderrTruncated=true;return}
        const count=Math.min(8192-bytes,chunk.length)
        if(count>0){text+=chunk.subarray(0,count).toString('utf8');bytes+=count}
        if(count<chunk.length)stderrTruncated=true
      })
    },
    snapshot() { return {step,spawnError,exitObserved,exitCode,signal,sandboxUnavailable:text.includes('No usable sandbox!'),namespaceDenied:text.includes('Failed to move to new namespace'),displayUnavailable:text.includes('Missing X server or $DISPLAY'),stderrTruncated,stderrRetainedBytes:bytes,devToolsListening:text.includes('DevTools listening on ws://'),portFileRead,...logMasks()} },
  }
}
class CDP {
  constructor(socket) { this.socket=socket;this.id=0;this.pending=new Map();this.workerLoaded=false;this.workerWaiter=undefined;this.closed=false;socket.on('error',()=>socket.terminate());socket.on('message', data => {
    let m; try { m=JSON.parse(data.toString()) } catch { return }
    if(m.method==='Inspector.workerScriptLoaded'&&!this.closed){this.workerLoaded=true;this.workerWaiter?.resolve(true);return}
    const p=this.pending.get(m.id);if (!p) return;this.pending.delete(m.id);m.error?p.reject(new Error('CDP_REFUSED')):p.resolve(m.result)
  }); socket.on('close', () => { this.closed=true;this.workerWaiter?.reject(new Error('CDP_CLOSED'));for (const p of this.pending.values()) p.reject(new Error('CDP_CLOSED'));this.pending.clear() }) }
  static async connect(WebSocket, url, timeout=5000) { const s=new WebSocket(url), client=new CDP(s);try { await limit(once(s,'open'),Math.min(5000,timeout),'CDP_CONNECT');return client } catch { s.terminate();throw new Error('CDP_CONNECT') } }
  workerScriptReady(ms) {
    if(!Number.isInteger(ms)||ms<=0||ms>BOUNDS.navigation)return Promise.reject(new Error('INVALID_WORKER_READY_BUDGET'))
    if(this.closed)return Promise.reject(new Error('CDP_CLOSED'))
    if(this.workerLoaded)return Promise.resolve(true)
    if(this.workerWaiter)return Promise.reject(new Error('WORKER_READY_ALREADY_PENDING'))
    const waiter=deferred();this.workerWaiter=waiter
    return limit(waiter.promise,ms,'WORKER_SCRIPT_TIMEOUT').finally(()=>{if(this.workerWaiter===waiter)this.workerWaiter=undefined})
  }
  call(method, params={}, timeout=BOUNDS.navigation) { const id=++this.id, p=deferred(); this.pending.set(id,p);this.socket.send(JSON.stringify({id,method,params}));return limit(p.promise,timeout,'CDP_TIMEOUT').finally(()=>this.pending.delete(id)) }
  async evaluate(expression, awaitPromise=false, timeout=BOUNDS.navigation) { const r=await this.call('Runtime.evaluate',{expression,awaitPromise,returnByValue:true},timeout);if(r.exceptionDetails) refusal('PAGE_EVALUATION_REFUSED');return r.result?.value }
  close() { this.socket.close() }
  abort() {
    this.closed=true;this.workerWaiter?.reject(new Error('CDP_CLOSED'))
    for(const p of this.pending.values())p.reject(new Error('CDP_CLOSED'))
    this.pending.clear();this.socket.terminate()
  }
}
function cleanupRemaining(deadline) {
  // The X server stage and the fixed supply run before the business deadline
  // exists. Their cleanup keeps a fixed 5s bound instead of an NaN one.
  if(deadline===undefined)return 5000
  const n=deadline-Date.now();if(n<=0)refusal('OUTER_TIMEOUT');return n
}
function observeXvfbWait464(child, readFile = fs.readFileSync, readdir = fs.readdirSync) {
  try {
    const pid=child&&Object.getOwnPropertyDescriptor(child,'pid')?.value
    if(!Number.isSafeInteger(pid)||pid<=0)return undefined
    const statState=text=>{
      const at=text.lastIndexOf(') ');if(at<0)return {state:'OTHER'}
      const fields=text.slice(at+2).trim().split(/\s+/),s=fields[0]
      return {state:['R','S','D','Z','T','t','I'].includes(s)?s:'OTHER',utime:Number(fields[11]),stime:Number(fields[12]),threads:Number(fields[17])}
    }
    let main
    try { main=statState(String(readFile(`/proc/${pid}/stat`,'utf8'))) }
    catch { return {procState:'MISSING',cpuTicks:null,threads:null,children:null,childState:'NONE',wchanClass:'UNAVAILABLE',fdCount:null} }
    const cpuTicks=Number.isSafeInteger(main.utime)&&main.utime>=0&&Number.isSafeInteger(main.stime)&&main.stime>=0&&main.utime+main.stime<=1000000?main.utime+main.stime:null
    const threads=Number.isInteger(main.threads)&&main.threads>=0&&main.threads<=256?main.threads:null
    let children=null,childState='NONE'
    try {
      const pids=String(readFile(`/proc/${pid}/task/${pid}/children`,'utf8')).trim().split(/\s+/).filter(x=>/^\d+$/.test(x))
      children=Math.min(16,pids.length)
      if(pids.length>0){try{childState=statState(String(readFile(`/proc/${pids[0]}/stat`,'utf8'))).state}catch{childState='MISSING'}}
    } catch {}
    let wchanClass='UNAVAILABLE'
    try {
      const w=String(readFile(`/proc/${pid}/wchan`,'utf8')).trim()
      wchanClass=w===''||w==='0'?'ZERO':/wait/i.test(w)?'WAIT_CHILD':/dirty|blk|io_|folio|page|bit/i.test(w)?'IO_WAIT':/poll|epoll|select/i.test(w)?'POLL':/sleep|hrtimer|futex|pipe|mutex|lock/i.test(w)?'SLEEP':'OTHER'
    } catch {}
    // Descriptor count only: a server that reached its event loop holds several
    // descriptors, a server still inside startup holds almost none.
    let fdCount=null
    try { const list=readdir(`/proc/${pid}/fd`); fdCount=Array.isArray(list)?Math.min(1024,list.length):null } catch {}
    return {procState:main.state,cpuTicks,threads,children,childState,wchanClass,fdCount}
  } catch { return undefined }
}
async function stopped(child, deadline) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return
  const exited=once(child,'exit')
  child.kill('SIGTERM')
  try { await limit(exited,Math.min(5000,cleanupRemaining(deadline)),'CHILD_CLOSE') } catch { child.kill('SIGKILL');await limit(exited,cleanupRemaining(deadline),'CHILD_CLOSE') }
}
export async function main() {
  const envInput=process.env, platform=process.platform
  let stage='PREFLIGHT', cases=0, owned, supplier, chromium, chromiumStartup, xvfb, xvfbStartup, xvfbSpawnedAt, display, displayProof, server, browser, peer, timer, esbuild, forward, buildTask, buildSettled=true, expired=false, profileRead=false, runtime={sourcePinSHA256:SOURCE_PIN_SHA256}, cleanupOkay=true
  let operation='PREFLIGHT'
  const active = new Set(), sockets = new Set()
  let deadline
  const remaining=()=>{const n=deadline-Date.now();if(deadline===undefined||n<=0||expired)refusal('OUTER_TIMEOUT');return n}
  try {
    const runnerTemp=preflight(envInput,platform)
    if (process.versions.node.split('.')[0] !== '22') refusal('NODE_22_REQUIRED')
    if (process.arch !== 'x64') refusal('LINUX_X64_REQUIRED')
    owned=fs.mkdtempSync(path.join(runnerTemp,'cmspark-github-464-'));fs.chmodSync(owned,0o700)
    const imageVersion=String(envInput.ImageVersion||'UNKNOWN')
    const env=childEnvironment(owned,envInput)
    for (const k of ['HOME','TMPDIR','XDG_CONFIG_HOME','XDG_CACHE_HOME','CMSPARK_DATA_DIR']) fs.mkdirSync(env[k],{recursive:true,mode:0o700})
    // This occurs before ANY Companion module import, including logger/config.
    // Only this isolated harness process is retargeted. No inherited credential
    // reaches a backend import, bundler subprocess or browser child.
    for(const key of Object.keys(process.env)) delete process.env[key]
    Object.assign(process.env,env)
    // The X server is the one cold start whose readiness is bounded by a fixed
    // deadline, and it is started before the harness writes anything heavy
    // (fixed CFT supply, git fetch, bundle) so the deadline measures the server
    // rather than the host's write-back queue. The deadline and the observation
    // are unchanged; only the order of the surrounding work moved.
    stage='XVFB'
    operation='XVFB_READY'
    // Preparation, not a readiness attempt: one discarded start of the same
    // server, bounded by the same 5s window, pages in its image, libraries, GL
    // driver, font path and XKB data so the measured start below is warm. Its
    // frame is never accepted and no bound is added or relaxed.
    runtime.xvfbWarm=await prepareXvfbWarm({spawn,limit,once,env,stdio:['ignore','ignore','pipe','pipe']})
    xvfbStartup=observeChromiumStartup464()
    xvfbSpawnedAt=Date.now()
    xvfb=spawn('/usr/bin/Xvfb',['-displayfd','3','-screen','0','1280x800x24','-nolisten','tcp'],{env,stdio:['ignore','ignore','pipe','pipe']})
    xvfbStartup.track(xvfb);xvfbStartup.step('DISPLAY_FD')
    displayProof=observeDisplayReady(xvfb)
    xvfb.stdio[3].on('data',()=>{const state=displayProof.snapshot().state;if(state==='PENDING')xvfbStartup.step('DISPLAY_PARTIAL');else if(state==='INVALID')xvfbStartup.step('DISPLAY_INVALID')})
    display=await limit(displayProof.ready,5000,'XVFB_START_TIMEOUT')
    if(!displayProof.isLive())refusal('XVFB_START_FAILED')
    runtime.xvfbReadyMs=Math.min(10000,Math.max(0,Date.now()-xvfbSpawnedAt))
    xvfbStartup.step('DISPLAY_READY');runtime.xvfbStartup=xvfbStartup.snapshot();runtime.xvfbDisplay=displayProof.snapshot()
    stage='SUPPLY'
    operation='SUPPLY_FIXED_CFT'
    try{supplier=await supplyFixedCft(owned)}catch(error){if(error?.message===SUPPLIER_ROLLBACK_FAILED){runtime.cleanupError='SUPPLIER_ROLLBACK';cleanupOkay=false}throw error}
    deadline=Date.now()+BOUNDS.outer
    const require=createRequire(path.join(REPO,'companion/package.json'))
    const { WebSocket, WebSocketServer }=require('ws');esbuild=require('esbuild')
    const auth=require(path.join(REPO,'companion/dist/ws-auth.js'))
    const protocol=require(path.join(REPO,'companion/dist/protocol.js'))
    const { surfaceFromOrigin }=require(path.join(REPO,'companion/dist/ws/handshake-surface.js'))
    forward=require(path.join(REPO,'companion/dist/ws/tool-forward.js'))
    const { captureLocalPageResult }=require(path.join(REPO,'companion/dist/business-evidence/executor.js'))
    const { CodeReviewService }=require(path.join(REPO,'companion/dist/code-review/service.js'))
    const { parseUnifiedDiff }=require(path.join(REPO,'companion/dist/code-review/diff.js'))
    assert.equal(auth.AUTH_TIMEOUT_MS,5000);assert.equal(forward.TOOL_EXECUTION_TIMEOUT_MS,15000)
    timer=setTimeout(() => { expired=true;for(const c of active)c.abort();for (const s of sockets) s.terminate();for(const c of [chromium,xvfb]) c?.kill('SIGTERM') },remaining())
    stage='GIT'
    operation='GIT_EXPECTATION'
    const gitEnv={...env,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',GIT_OPTIONAL_LOCKS:'0'}
    const git=(...args)=>execFileSync('/usr/bin/git',['-C',REPO,...args],{env:gitEnv,encoding:'utf8',timeout:5000,maxBuffer:1024*1024,stdio:['ignore','pipe','ignore']})
    git('fetch','--no-tags','--depth=1','origin',BASE,HEAD)
    assert.equal(git('rev-parse',BASE+'^{commit}').trim(),BASE);assert.equal(git('rev-parse',HEAD+'^{commit}').trim(),HEAD)
    const expected=git('diff','--no-ext-diff','--no-textconv','--no-color','--unified=3',BASE,HEAD,'--').normalize('NFC')
    const expectedFiles=parseUnifiedDiff(expected);assert.equal(expectedFiles.length,4)
    // Merge, never replace: the X server observation facts are already in runtime.
    Object.assign(runtime,{node:process.versions.node,image:imageVersion,source:git('rev-parse','HEAD').trim(),sourcePinSHA256:SOURCE_PIN_SHA256,base:BASE,head:HEAD,expectedDiffSHA256:hash(expected)})
    stage='BUNDLE'
    operation='BUNDLE'
    const extension=path.join(owned,'extension');fs.mkdirSync(extension)
    buildSettled=false
    buildTask=esbuild.build({entryPoints:[path.join(HERE,'fixtures/github-comparison-hosted-worker.ts')],bundle:true,platform:'browser',format:'iife',outfile:path.join(extension,'worker.js'),logLevel:'silent'})
    buildTask.then(()=>{buildSettled=true},()=>{buildSettled=true})
    await limit(buildTask,remaining(),'BUNDLE_TIMEOUT')
    fs.writeFileSync(path.join(extension,'manifest.json'),JSON.stringify({manifest_version:3,name:'Owned comparison acceptance',version:'1.0.0',
      background:{service_worker:'worker.js'},permissions:['tabs','debugger','scripting','storage','alarms'],host_permissions:['https://github.com/*','http://127.0.0.1/*']}))
    stage='CHROMIUM'
    operation='CHROMIUM_IDENTITY'
    chromiumStartup=observeChromiumStartup464()
    supplier.check(remaining)
    const binary=supplier.binary
    const version=execFileSync(binary,['--version'],{env,encoding:'utf8',timeout:5000,stdio:['ignore','pipe','ignore']}).trim()
    if(version!==`Google Chrome for Testing ${PIN.version}`)refusal('CHROMIUM_IDENTITY_REFUSED')
    runtime.chromium=version
    remaining();chromium=spawn(binary,chromeArgs(owned,extension),{env:childEnvironment(owned,env,display),stdio:['ignore','ignore','pipe']})
    operation='CHROMIUM_PORT'
    chromiumStartup.track(chromium);chromiumStartup.step('PORT_FILE')
    const portText=await waitForFile(path.join(owned,'profile/DevToolsActivePort'),10000,value=>chromiumStartup.portFile(value)), parts=portText.trim().split('\n')
    chromiumStartup.step('PORT_PARSE')
    if(parts.length!==2||!/^\d{1,5}$/.test(parts[0])||!/^\/devtools\/browser\/[a-f0-9-]+$/.test(parts[1]))refusal('CDP_IDENTITY_REFUSED')
    const endpoint='http://127.0.0.1:'+parts[0]
    operation='CHROMIUM_CONNECT'
    chromiumStartup.step('CDP_CONNECT')
    browser=await CDP.connect(WebSocket,'ws://127.0.0.1:'+parts[0]+parts[1]);active.add(browser)
    operation='CHROMIUM_IDENTITY'
    const identity=await browser.call('Browser.getVersion',{},Math.min(5000,remaining()))
    if(identity?.product!==`Chrome/${PIN.version}`)refusal('CHROMIUM_IDENTITY_REFUSED')
    chromiumStartup.step('CONNECTED');runtime.chromiumStartup=chromiumStartup.snapshot()
    stage='WORKER'
    let workerInfo
    const end=Date.now()+10000
    while(Date.now()<end) { operation='WORKER_DISCOVER_FETCH';const r=await fetch(endpoint+'/json/list',{signal:AbortSignal.timeout(Math.min(5000,remaining()))});operation='WORKER_DISCOVER_PARSE';const targets=await r.json();workerInfo=targets.find(x=>x.type==='service_worker'&&/^chrome-extension:\/\/[a-p]{32}\/worker.js$/.test(x.url));if(workerInfo)break;await new Promise(r=>setTimeout(r,50)) }
    operation='WORKER_FOUND'
    if(!workerInfo)refusal('OWNED_WORKER_MISSING')
    const origin=new URL(workerInfo.url).origin==='null'?'chrome-extension://'+workerInfo.url.split('/')[2]:new URL(workerInfo.url).origin
    operation='WORKER_CONNECT'
    const worker=await CDP.connect(WebSocket,workerInfo.webSocketDebuggerUrl);active.add(worker)
    operation='WORKER_API'
    // An inspectable worker target can precede evaluation of its entry script.
    // Chrome emits this event after evaluation, including failed evaluation;
    // the original API assertion must still succeed after the barrier.
    const workerApiDeadline=Date.now()+Math.min(BOUNDS.navigation,remaining())
    const workerApiRemaining=()=>{const ms=Math.min(workerApiDeadline-Date.now(),remaining());if(ms<=0)refusal('WORKER_API_TIMEOUT');return ms}
    await worker.workerScriptReady(workerApiRemaining())
    assert.equal(await worker.evaluate('typeof globalThis.cmspark464.configure',false,workerApiRemaining()), 'function')
    workerApiRemaining()
    operation='WORKER_CREATE'
    const tabId=await worker.evaluate('globalThis.cmspark464.createTab()',true);operation='WORKER_TAB_ID';assert.ok(Number.isSafeInteger(tabId))
    // Chrome's actual debugger target/tab mapping retains the exact created tab,
    // including its initial about:blank. URL selection would race navigation.
    operation='WORKER_TARGET'
    const targetId=await worker.evaluate('globalThis.cmspark464.pageTarget()',true)
    operation='WORKER_TARGET_ID'
    if(typeof targetId!=='string'||!/^[A-Za-z0-9-]+$/.test(targetId))refusal('OWNED_PAGE_TARGET_MISSING')
    const openPage=async(timeout=5000)=>{const page=await CDP.connect(WebSocket,`ws://127.0.0.1:${parts[0]}/devtools/page/${targetId}`,timeout);active.add(page);return page}
    stage='AUTH'
    const secret=crypto.randomBytes(32).toString('hex'), authenticated=new Set(), connected=deferred()
    operation='AUTH_LISTEN'
    server=new WebSocketServer({host:'127.0.0.1',port:0,maxPayload:1024*1024});await limit(once(server,'listening'),remaining(),'SERVER_LISTEN')
    server.on('connection',(ws,req)=>{
      sockets.add(ws);ws.on('error',()=>ws.terminate());const nonce=auth.issueChallenge(), timeout=setTimeout(()=>ws.terminate(),auth.AUTH_TIMEOUT_MS)
      if(req.headers.origin!==origin||!surfaceFromOrigin(req.headers.origin,undefined).ok){ws.terminate();return}
      ws.on('close',()=>{clearTimeout(timeout);authenticated.delete(ws);sockets.delete(ws)})
      ws.on('message',data=>{
        let m;try{m=JSON.parse(data.toString())}catch{ws.terminate();return}
        if(!m||typeof m!=='object'||Array.isArray(m)){ws.terminate();return}
        if(!authenticated.has(ws)){
          if(m.type!=='auth.handshake'||!auth.verifyProof(secret,nonce,String(m.proof))||!protocol.negotiateProtocolVersion(m.protocol_version).ok){ws.terminate();return}
          authenticated.add(ws);clearTimeout(timeout);ws.send(JSON.stringify({type:'auth.ok',...protocol.authOkProtocolFields()}));if(!peer){peer=ws;connected.resolve()}return
        }
        if(m.type==='tool.result')forward.handleToolResult(m,ws)
      });ws.send(JSON.stringify({type:'auth.challenge',nonce}))
    })
    const serverPort=server.address().port
    // Negative proof reaches the same actual verifier but cannot become the dispatch peer.
    operation='AUTH_BAD_PROOF'
    const bad=new WebSocket('ws://127.0.0.1:'+serverPort,{origin});bad.on('error',()=>bad.terminate());bad.on('message',()=>bad.send(JSON.stringify({type:'auth.handshake',proof:'0'.repeat(64),protocol_version:1})))
    await limit(once(bad,'close'),5000,'BAD_PROOF_ACCEPTED');assert.equal(peer,undefined);cases++
    operation='AUTH_PREAUTH_RESULT'
    const early=new WebSocket('ws://127.0.0.1:'+serverPort,{origin});early.on('error',()=>early.terminate())
    early.on('message',()=>early.send(JSON.stringify({type:'tool.result',tool_call_id:'owned464-0',result:{success:true}})))
    await limit(once(early,'close'),5000,'PREAUTH_APP_ACCEPTED');assert.equal(peer,undefined);cases++
    operation='AUTH_CONFIGURE'
    assert.equal(await worker.evaluate(`globalThis.cmspark464.configure(${serverPort},${JSON.stringify(secret)})`),true)
    operation='AUTH_CONNECTED'
    await limit(connected.promise,5000,'AUTH_TIMEOUT')
    const getWire=async()=>{ remaining();const id='owned464-'+(++getWire.counter);return forward.dispatchToExtension(id,'get_page_text',{tabId},peer,{threadId:'owned-hosted464',tabId}) };getWire.counter=0
    stage='NAVIGATION'
    operation='NAV_LOAD'
    const navigationDeadline=Date.now()+Math.min(BOUNDS.navigation,remaining())
    const navigationRemaining=()=>{const ms=Math.min(navigationDeadline-Date.now(),remaining());if(ms<=0)refusal('NAVIGATION_TIMEOUT');return ms}
    assert.equal(await worker.evaluate(`globalThis.cmspark464.navigateToPage(${navigationRemaining()})`,true,navigationRemaining()),true)
    navigationRemaining()
    operation='NAV_CONNECT'
    let page=await openPage(navigationRemaining())
    operation='NAV_DOM_READY'
    const ready=await page.evaluate(`new Promise(resolve=>{let done=false;const check=()=>{if(location.href!==${JSON.stringify(PAGE)})return;const b=document.getElementById('files_bucket'),t=document.getElementById('toc'),f=document.getElementById('files');if(document.readyState==='complete'&&b&&t&&f&&!b.querySelector('include-fragment')&&f.querySelectorAll('.file.js-file').length===4){done=true;o.disconnect();clearTimeout(timer);resolve(true)}};const o=new MutationObserver(check);o.observe(document,{childList:true,subtree:true,attributes:true});const timer=setTimeout(()=>{o.disconnect();resolve(false)},${navigationRemaining()});check()})`,true,navigationRemaining())
    navigationRemaining()
    assert.equal(ready,true);page.close();active.delete(page)
    stage='POSITIVE'
    operation='POSITIVE_DISPATCH'
    const wire=await getWire();operation='POSITIVE_PROVENANCE';assert.equal(wire.success,true);assert.equal(wire.data?.provenance?.channel,'cdp');assert.equal(wire.data?.provenance?.capture_status,'eligible')
    operation='POSITIVE_COMPARE'
    compareProduced(wire.data.codeComparison,expected,parseUnifiedDiff)
    operation='POSITIVE_CAPTURE'
    const scope={kind:'chat',threadId:'owned-hosted464'}, captured=captureLocalPageResult(env.CMSPARK_DATA_DIR,scope,'positive','get_page_text',wire)
    assert.equal(captured.data.evidence_capture.capture_status,'captured');assert.equal(captured.data.codeComparison,undefined)
    const input={request_id:'positive',repository:'https://github.com/nehcuh/cmspark',base:BASE,head:HEAD,comparison_observation_id:captured.data.observation_id}
    operation='POSITIVE_CREATE'
    const service=new CodeReviewService(env.CMSPARK_DATA_DIR,scope),view=service.create(input)
    assert.equal(view.adapter,'github_compare_two_dot.v1');assert.equal(view.coverage,'complete');assert.equal(view.identity_state,'host_comparison_verified');assert.equal(view.review_ready,false);assert.equal(view.untrusted,true)
    operation='POSITIVE_RELOAD'
    assert.deepEqual(new CodeReviewService(env.CMSPARK_DATA_DIR,scope).read({review_id:view.review_id}),view)
    operation='POSITIVE_FILES'
    assert.deepEqual(view.files,expectedFiles);cases++
    runtime={...runtime,producedDiffSHA256:hash(wire.data.codeComparison.diff_text),fileCount:4,additions:33,deletions:4}
    stage='NEGATIVES'
    operation='NEG_IDENTITY'
    assert.throws(()=>service.create({...input,request_id:'wrong-base',base:'a'.repeat(40)}),/IDENTITY_MISMATCH/)
    operation='NEG_OWNER'
    assert.throws(()=>new CodeReviewService(env.CMSPARK_DATA_DIR,{kind:'chat',threadId:'foreign'}).create(input),/CAPTURE_REQUIRED/);cases+=2
    operation='NEG_MANUAL'
    const manual={review_id:view.review_id,repository:view.repository,base:view.base,head:view.head,diff_hash:view.diff_hash,status:'completed',summary:'Owned manual assessment',findings:[],reviewed_files:view.files.map(x=>x.new_path||x.old_path),mappings:[]}
    assert.equal(service.receive(manual).origin,'user_confirmed_external_assessment');assert.equal(service.read({review_id:view.review_id}).review_ready,false);cases++
    // A real foreign socket may replay real wire data; only originWs can settle.
    operation='NEG_FOREIGN_AUTH'
    const foreign=new WebSocket('ws://127.0.0.1:'+serverPort,{origin});foreign.on('error',()=>foreign.terminate())
    const foreignAuthed=deferred();foreign.on('message',data=>{const m=JSON.parse(data.toString());if(m.type==='auth.challenge')foreign.send(JSON.stringify({type:'auth.handshake',protocol_version:1,proof:crypto.createHmac('sha256',secret).update(m.nonce).digest('hex')}));if(m.type==='auth.ok')foreignAuthed.resolve()})
    await limit(foreignAuthed.promise,5000,'FOREIGN_AUTH_TIMEOUT')
    const foreignServer=[...authenticated].find(x=>x!==peer);assert.ok(foreignServer)
    operation='NEG_FOREIGN_PENDING'
    const nextId='owned464-'+(getWire.counter+1), actualPromise=getWire()
    forward.handleToolResult({tool_call_id:nextId,result:wire},foreignServer);assert.ok(forward.pendingToolCalls.has(nextId))
    operation='NEG_FOREIGN_SETTLE'
    assert.equal((await actualPromise).success,true);assert.equal(forward.pendingToolCalls.has(nextId),false)
    operation='NEG_REPLAY'
    forward.handleToolResult({tool_call_id:nextId,result:wire},peer);assert.equal(forward.pendingToolCalls.has(nextId),false);foreign.close();cases+=2
    for(const kind of ['folded','loading']){
      operation=kind==='folded'?'NEG_FOLDED_SETUP':'NEG_LOADING_SETUP'
      page=await openPage()
      const changed=await page.evaluate(`(()=>{const key='__owned464Restore';if(window[key])return false;${kind==='folded'?`const n=document.querySelector('#files .file-header button[aria-label="Toggle diff contents"]');if(!n||n.getAttribute('aria-expanded')!=='true')return false;window[key]=()=>n.setAttribute('aria-expanded','true');n.setAttribute('aria-expanded','false');`:`const b=document.getElementById('files_bucket');if(!b||b.querySelector('include-fragment'))return false;const n=document.createElement('include-fragment');window[key]=()=>n.remove();b.append(n);`}return true})()`)
      assert.equal(changed,true);page.close();active.delete(page)
      try{operation=kind==='folded'?'NEG_FOLDED_DISPATCH':'NEG_LOADING_DISPATCH';const refused=await getWire();assert.equal(refused.success,true);assert.equal(refused.data?.codeComparison,undefined);assert.ok(refused.data?.comparison_refusal)
        operation=kind==='folded'?'NEG_FOLDED_CAPTURE':'NEG_LOADING_CAPTURE'
        const c=captureLocalPageResult(env.CMSPARK_DATA_DIR,scope,kind,'get_page_text',refused)
        operation=kind==='folded'?'NEG_FOLDED_REFUSE':'NEG_LOADING_REFUSE'
        assert.throws(()=>service.create({...input,request_id:kind,comparison_observation_id:c.data.observation_id||'00000000-0000-4000-8000-000000000000'}),/CAPTURE_REQUIRED/)
      }finally{operation=kind==='folded'?'NEG_FOLDED_RESTORE':'NEG_LOADING_RESTORE';page=await openPage();assert.equal(await page.evaluate(`(()=>{const f=window.__owned464Restore;if(typeof f!=='function')return false;f();delete window.__owned464Restore;return true})()`),true);page.close();active.delete(page)}cases++
    }
    operation='NEG_MOVED_SETUP'
    page=await openPage()
    assert.equal(await page.evaluate(`(()=>{if(Object.hasOwn(document.body,'innerText'))return false;const value=document.body.innerText;Object.defineProperty(document.body,'innerText',{configurable:true,get(){history.replaceState(null,'',${JSON.stringify(PAGE+'?owned464=changed')});return value}});return true})()`),true)
    page.close();active.delete(page)
    try{operation='NEG_MOVED_DISPATCH';const moved=await getWire();operation='NEG_MOVED_PROVENANCE';assert.equal(moved.data?.provenance?.capture_status,'TARGET_CHANGED');assert.equal(moved.data?.codeComparison,undefined);operation='NEG_MOVED_CAPTURE';assert.equal(captureLocalPageResult(env.CMSPARK_DATA_DIR,scope,'moved','get_page_text',moved).data.evidence_capture.capture_status,'skipped')}
    finally{operation='NEG_MOVED_RESTORE';page=await openPage();await page.evaluate(`delete document.body.innerText;history.replaceState(null,'',${JSON.stringify(PAGE)});true`);page.close();active.delete(page)}cases++
    operation='COMPLETE'
    remaining();profileRead=true;stage='COMPLETE'
    runtime.acceptanceOperation=operation
  } catch { /* Nothing from an untrusted page/transport exception is reflected. */
    runtime.acceptanceOperation=operation
    if(chromiumStartup){
      Object.assign(runtime,profileMarkers464(owned))
      runtime.chromiumStartup=chromiumStartup.snapshot()
      if(display){let budget;try{budget=Math.min(2000,remaining())}catch{}if(budget!==undefined)runtime.displayProbe=displayProbe464(display,budget)}
    }
    if(xvfbStartup){runtime.xvfbStartup=xvfbStartup.snapshot();if(displayProof)runtime.xvfbDisplay=displayProof.snapshot()}
    if(xvfb&&displayProof&&displayProof.snapshot().state!=='READY'){
      const elapsedMs=xvfbSpawnedAt===undefined?undefined:Math.min(10000,Math.max(0,Date.now()-xvfbSpawnedAt)),waited=observeXvfbWait464(xvfb)
      if(waited&&elapsedMs!==undefined)runtime.xvfbWait={...waited,elapsedMs}
      // A refused readiness deadline is already final. This bounded drain only
      // distinguishes "frame arrives late" from "no frame is ever produced".
      const lateStart=Date.now()
      await Promise.race([displayProof.ready.then(()=>true,()=>false),new Promise(resolve=>setTimeout(resolve,1500))])
      runtime.xvfbLate={state:displayProof.snapshot().state,ms:Math.min(10000,Math.max(0,Date.now()-lateStart))}
      runtime.xvfbDisplay=displayProof.snapshot()
    }
  }
  finally {
    // Cleanup is bounded by the absolute 120s deadline once it exists, and by a
    // fixed 5s before it does (X server stage, fixed supply). Unknown closure
    // retains the owned directory; a late build/child may never touch a deleted root.
    if(forward)try{forward.rejectPendingForThread('owned-hosted464','OWNED_ACCEPTANCE_CLOSED')}catch{if(!runtime.cleanupError)runtime.cleanupError='FORWARD_REJECT';cleanupOkay=false}
    if(esbuild)try{esbuild.stop()}catch{if(!runtime.cleanupError)runtime.cleanupError='ESBUILD_STOP';cleanupOkay=false}
    if(buildTask&&!buildSettled)try{await limit(buildTask,cleanupRemaining(deadline),'BUILD_SETTLE')}catch{if(!buildSettled){if(!runtime.cleanupError)runtime.cleanupError='BUILD_SETTLE';cleanupOkay=false}}
    for(const s of sockets){try{s.terminate()}catch{if(!runtime.cleanupError)runtime.cleanupError='SOCKET_TERMINATE';cleanupOkay=false}}
    if(server)try{const closing=new Promise(resolve=>server.close(resolve));await limit(closing,cleanupRemaining(deadline),'SERVER_CLOSE')}catch{if(!runtime.cleanupError)runtime.cleanupError='SERVER_CLOSE';cleanupOkay=false}
    for(const c of active){try{if(c!==browser)c.abort()}catch{if(!runtime.cleanupError)runtime.cleanupError='CLIENT_ABORT';cleanupOkay=false}}
    if(browser)try{await browser.call('Browser.close',{},cleanupRemaining(deadline))}catch{/* Actual child termination below is still required; no late ACK can grant success. */}
    for(const c of active)try{c.abort()}catch{if(!runtime.cleanupError)runtime.cleanupError='CLIENT_ABORT';cleanupOkay=false}
    for(const child of [chromium,xvfb])try{await stopped(child,deadline)}catch{if(!runtime.cleanupError)runtime.cleanupError='CHILD_CLOSE';cleanupOkay=false}
    if(Date.now()>=deadline||expired||!buildSettled){if(!runtime.cleanupError)runtime.cleanupError=!buildSettled?'BUILD_UNSETTLED':'DEADLINE';cleanupOkay=false}
    if(supplier&&cleanupOkay)try{supplier.dispose()}catch{if(!runtime.cleanupError)runtime.cleanupError='SUPPLIER_DISPOSE';cleanupOkay=false}
    if(owned&&cleanupOkay)try{fs.rmSync(owned,{recursive:true,force:true})}catch{if(!runtime.cleanupError)runtime.cleanupError='DIRECTORY_REMOVE';cleanupOkay=false}
    if(Date.now()>=deadline||expired){if(!runtime.cleanupError)runtime.cleanupError='DEADLINE';cleanupOkay=false}
    if(!cleanupOkay)stage='CLEANUP'
    clearTimeout(timer)
  }
  const out=receipt(stage,stage==='COMPLETE'&&profileRead&&cleanupOkay,cases,runtime)
  console.log(JSON.stringify(out));return out.passed?0:1
}
if(process.argv[1]&&pathToFileURL(path.resolve(process.argv[1])).href===import.meta.url) process.exitCode=await main()
