import test from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { fileURLToPath } from 'node:url'
import { EventEmitter } from 'node:events'
import { spawnSync } from 'node:child_process'
import { PIN,observeSupplierChild,observeDisplayReady } from '../cft-linux-supplier-732.mjs'
import * as supplierLifecycle from '../cft-linux-supplier-732.mjs'
const {awaitSupplierChildClosed}=supplierLifecycle
import { BOUNDS,preflight,childEnvironment,chromeArgs,manifestPaths,choosePanel,finiteReceipt,CDP,reloadDocument,restartSequence,historyObservationExpression,closeOwnedChild,loadedExpression,privateRead,limit,observeBrowserStartup,businessSupplierProjection,reconnectProjection } from '../accept-acp-history-hosted-732.mjs'
const root='/owned',url='chrome-extension://'+'a'.repeat(32)+'/sidepanel.html'
const defer=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b});return {promise,resolve,reject}}
const hosted={GITHUB_ACTIONS:'true',RUNNER_OS:'Linux',RUNNER_ENVIRONMENT:'github-hosted',ImageOS:'ubuntu22',RUNNER_TEMP:root}
const directory={isDirectory:()=>true,isSymbolicLink:()=>false,uid:1000}
test('hosted admission rejects local invocation before any startup',()=>{assert.throws(()=>preflight({},'darwin'));assert.throws(()=>preflight(hosted,'win32'));assert.equal(preflight(hosted,'linux',()=>directory,x=>x,1000),root)})
test('hosted root requires exact owner and canonical non-link directory',()=>{for(const s of [{...directory,uid:1},{...directory,isSymbolicLink:()=>true},{...directory,isDirectory:()=>false}])assert.throws(()=>preflight(hosted,'linux',()=>s,x=>x,1000));assert.throws(()=>preflight(hosted,'linux',()=>directory,()=>'/other',1000))})
test('child env has no HOME or inherited credentials and keeps tracking opaque',()=>{const e=childEnvironment(root,{HOME:'/private',OPENAI_API_KEY:'PRIVATE',RUNNER_TRACKING_ID:'opaque'});assert.equal(e.HOME,undefined);assert.equal(e.OPENAI_API_KEY,undefined);assert.equal(e.RUNNER_TRACKING_ID,'opaque');assert.equal(e.CMSPARK_SKIP_LOGIN_ENV,'1');assert.equal(e.CMSPARK_DATA_DIR,'/owned/data')})
test('display and extension paths are admitted without relaxing browser sandbox flags',()=>{assert.throws(()=>childEnvironment(root,{},'remote:0'));assert.throws(()=>chromeArgs(root,'/foreign/extension'));const a=chromeArgs(root,'/owned/extension');assert.equal(a.some(x=>/no-sandbox|headless|disable-setuid/.test(x)),false);assert.equal(a.at(-1),'about:blank')})
const manifest={manifest_version:3,background:{service_worker:'static/background/index.js'},side_panel:{default_path:'sidepanel.html'},permissions:['sidePanel','tabs','storage','debugger']}
test('ordinary manifest supplies exact worker and native panel paths',()=>{assert.deepEqual(manifestPaths(manifest),{worker:'static/background/index.js',page:'sidepanel.html'});for(const p of ['../sidepanel.html','/sidepanel.html','x//panel.html'])assert.throws(()=>manifestPaths({...manifest,side_panel:{default_path:p}}));assert.throws(()=>manifestPaths({...manifest,permissions:['tabs']}))})
test('pairing tab cannot masquerade as actual native SidePanel',()=>{const old=[{targetId:'pair',type:'page',url,browserContextId:'owned'}],after=[...old,{targetId:'panel',type:'page',url,browserContextId:'owned'}];assert.equal(choosePanel(old,after,url,[{id:'pair',type:'page',url,tabId:7},{id:'panel',type:'page',url,extensionId:'a'.repeat(32)}]),'panel');assert.throws(()=>choosePanel([],old,url,[{id:'pair',type:'page',url,tabId:7}]))})
test('panel ambiguity, old target, or wrong URL refuse',()=>{const pair={targetId:'pair',type:'page',url,browserContextId:'owned'},p={targetId:'p',type:'page',url,browserContextId:'owned'},d={id:'p',type:'page',url,extensionId:'a'.repeat(32)},anchor={id:'pair',type:'page',url,tabId:7};assert.throws(()=>choosePanel([pair],[pair,p,{...p,targetId:'q'}],url,[anchor,d,{...d,id:'q'}]));assert.throws(()=>choosePanel([pair,p],[pair,p],url,[anchor,d]));assert.throws(()=>choosePanel([pair],[pair,{...p,url:'/wrong'}],url,[anchor,d]))})
function sequence(overrides={}){const calls=[],first={},second={},io={first:async()=>{calls.push('first');return first},second:async()=>{calls.push('second');return second}};for(const k of ['durable','crash','closed','peerClosed','existing','reload','fresh','terminal'])io[k]=async()=>{calls.push(k)};return {io:{...io,...overrides},calls,first,second}}
test('actual lifecycle sequence requires durable, real close, peer quiescence before restart',async()=>{const {io,calls}=sequence();await restartSequence(io);assert.deepEqual(calls,['first','durable','crash','closed','peerClosed','second','existing','reload','fresh','terminal'])})
for(const point of ['durable','closed','peerClosed','existing','reload','fresh'])test('failed '+point+' cannot advance or pass',async()=>{const s=sequence({[point]:async()=>{s.calls.push(point);throw Error('PRIVATE_ERROR')}});await assert.rejects(restartSequence(s.io));assert.equal(s.calls.at(-1),point);assert.equal(s.calls.includes('terminal'),false);if(['durable','closed','peerClosed'].includes(point))assert.equal(s.calls.includes('second'),false)})
test('second process cannot be same retained daemon handle',async()=>{const s=sequence();s.io.second=async()=>s.first;await assert.rejects(restartSequence(s.io));assert.equal(s.calls.includes('existing'),false)})
test('late old close cannot trigger second start before exact first close',async()=>{const gate=defer(),s=sequence({closed:()=>gate.promise});const p=restartSequence(s.io);await Promise.resolve();await Promise.resolve();await Promise.resolve();assert.equal(s.calls.includes('second'),false);gate.resolve();await p;assert.equal(s.calls.includes('second'),true)})
function reloadSeam(mode='good'){const events=new Map(),off=[],f={frame:{id:'main',loaderId:'old'}},send=(n,v)=>{for(const fn of events.get(n)||[])fn(v)},view={on(n,fn){events.set(n,[...(events.get(n)||[]),fn]);return ()=>{off.push(n);events.set(n,events.get(n).filter(x=>x!==fn))}},async call(name){if(name==='Page.getFrameTree')return {frameTree:f};if(name==='Page.reload'){if(mode==='reject')throw Error('PRIVATE');send('Runtime.executionContextsCleared',{});if(mode!=='old')f.frame.loaderId='new';send('Page.frameNavigated',{frame:f.frame});if(mode!=='missing-context')send('Runtime.executionContextCreated',{context:{id:2,auxData:{isDefault:true,frameId:'main'}}});send('Page.lifecycleEvent',{frameId:'main',loaderId:f.frame.loaderId,name:'load'});return {}}return {}}};return {view,off,events}}
test('real reload helper waits changed loader, retired realm, new default context and load plus API ACK',async()=>{const s=reloadSeam();assert.equal(await reloadDocument(s.view,()=>100),true);assert.equal(s.off.length,4);assert.equal([...s.events.values()].every(x=>!x.length),true)})
for(const mode of ['old','missing-context','reject'])test('reload '+mode+' never fresh and always removes listeners',async()=>{const s=reloadSeam(mode);await assert.rejects(reloadDocument(s.view,()=>1));assert.equal(s.off.length,4)})
test('CDP abort rejects every actual pending request without reflecting errors',async()=>{const socket=new EventEmitter();socket.send=()=>{};socket.terminate=()=>{};const c=new CDP(socket),p=c.call('Runtime.evaluate',{},100);c.abort();await assert.rejects(p,/CDP_CLOSED/);assert.equal(c.pending.size,0)})
test('exact child close is awaited; child kill dispatch alone is insufficient',async()=>{const gate=defer(),signals=[],child={exitCode:null,signalCode:null,closed:gate.promise,kill:s=>signals.push(s)};let settled=false;const p=closeOwnedChild(child,()=>100).then(()=>{settled=true});await Promise.resolve();assert.deepEqual(signals,['SIGTERM']);assert.equal(settled,false);gate.resolve();await p;assert.equal(settled,true)})
test('closed child never receives a new signal',async()=>{const signals=[];await closeOwnedChild({exitCode:0,signalCode:null,closed:Promise.resolve(),kill:s=>signals.push(s)},()=>100);assert.deepEqual(signals,[])})
test('actual serialized observation only returns interrupted/noGhost fixed booleans',()=>{const row={textContent:'date · OWNED_SESSION',parentElement:{textContent:'已中断；无法恢复原进程关联'}},history={querySelectorAll:()=>[row]};const run=live=>vm.runInNewContext(historyObservationExpression('OWNED_SESSION'),{document:{querySelectorAll:()=>[history],querySelector:s=>s==='[data-agent-live-log]'&&live?{}:null}});assert.equal(run(false).interrupted,true);assert.equal(run(false).noGhost,true);assert.equal(run(true).noGhost,false);assert.deepEqual(Object.keys(run(false)).sort(),['interrupted','noGhost'])})
test('closed receipt does not invoke getters or return supplied private fields',()=>{let calls=0;const c={private:'SECRET'};Object.defineProperty(c,'durable',{get(){calls++;throw Error('SECRET')}});const r=finiteReceipt('DURABLE',c);assert.equal(calls,0);assert.equal(r.checks.durable,false);assert.equal(JSON.stringify(r).includes('SECRET'),false);assert.equal(r.passed,false);assert.throws(()=>finiteReceipt('SECRET',{}))})
function completeBusinessFacts(){
  const children=Array.from({length:2},()=>{const c=Object.assign(new EventEmitter(),{exitCode:null,signalCode:null,stdio:[null,null,null,new EventEmitter()]});c.stdio[3].resume=()=>{};for(const k of ['stdout','stderr']){c[k]=new EventEmitter();c[k].resume=()=>{}}return c})
  const states=children.map(observeSupplierChild),display=observeDisplayReady(children[0]);children[0].stdio[3].emit('data',Buffer.from('23\n'));const snapshot=display.snapshot()
  for(const child of children){child.stdout.emit('end');child.stderr.emit('end');child.exitCode=0;child.emit('close',0,null)}
  return {versionObserved:true,display:snapshot,xvfb:states[0],browser:states[1]}
}
test('full success requires every declared check; UNKNOWN is not success',()=>{const r=finiteReceipt('COMPLETE',{});assert.equal(r.passed,false);const c=Object.fromEntries(Object.keys(r.checks).map(k=>[k,true]));assert.equal(finiteReceipt('COMPLETE',c).passed,false);assert.equal(finiteReceipt('COMPLETE',c,undefined,completeBusinessFacts()).passed,true);assert.equal(finiteReceipt('CLEANUP',c,undefined,completeBusinessFacts()).passed,false)})
test('source preserves canonical daemon, HMAC, strict file bounds, real fixture and hard budgets',()=>{const s=fs.readFileSync(fileURLToPath(new URL('../accept-acp-history-hosted-732.mjs',import.meta.url)),'utf8');for(const literal of ["'daemon','start'","'SIGKILL'","'acp.sessions.list'","crypto.createHmac('sha256',secret)","fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK","'companion/tests/fixtures/acp-lifecycle.cjs'","'ws_secret'"])assert.equal(s.includes(literal),true,literal);assert.deepEqual(BOUNDS,{outer:120000,navigation:60000,auth:5000,tool:15000});assert.equal(s.includes('createTransport('),false);assert.equal(s.includes('WebSocketServer'),false)})
test('load expression is native chrome API, rejects foreign tab/url and keeps one bounded timer',()=>{assert.throws(()=>loadedExpression(-1,url,10));assert.throws(()=>loadedExpression(1,'https://foreign.example/',10));const s=loadedExpression(1,url,10,'navigate');assert.equal(s.includes('chrome.tabs.onUpdated.addListener(updated)'),true);assert.equal(s.includes('chrome.tabs.update(id,{url:expected})'),true);assert.equal(s.includes('remaining'),true)})

test('private reader keeps actual owner/kind/link/bounded-file checks (POSIX receipt is not NTFS proof)',{skip:process.platform==='win32'},()=>{
  const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'owned-history732-cpu-')))
  fs.chmodSync(root,0o700)
  try {
    const file=path.join(root,'fixture');fs.writeFileSync(file,'PUBLIC',{mode:0o600})
    assert.equal(privateRead(root,'fixture',6),'PUBLIC')
    assert.throws(()=>privateRead(root,'fixture',5))
    fs.chmodSync(file,0o644);assert.throws(()=>privateRead(root,'fixture',6));fs.chmodSync(file,0o600)
    fs.linkSync(file,path.join(root,'second'));assert.throws(()=>privateRead(root,'fixture',6));fs.unlinkSync(path.join(root,'second'))
    fs.symlinkSync(file,path.join(root,'link'));assert.throws(()=>privateRead(root,'link',6))
    fs.mkdirSync(path.join(root,'directory'),{mode:0o700});assert.throws(()=>privateRead(root,'directory',6))
  } finally {fs.rmSync(root,{recursive:true,force:true})}
})

// Test-only projection: scope to the actual exported main, not the first cleanup statement.
function extractMainFinally(source) {
  assert.equal(typeof source,'string')
  const text=source.replace(/\r\n/g,'\n'),declaration='export async function main() {\n',tail='\n}\nlet directEntry=false\n',boundary='\n  Object.assign(console,originalConsole)'
  const start=text.indexOf(declaration),close=text.indexOf(tail,start),end=text.indexOf(boundary,start)
  assert.ok(start>=0&&start===text.lastIndexOf(declaration)&&close>start&&end>start&&end<close)
  assert.equal(end,text.lastIndexOf(boundary))
  const begin=text.lastIndexOf('\n  finally {',end)
  assert.ok(begin>start)
  const block=text.slice(begin+'\n  finally {'.length,end)
  assert.match(block,/\n  }$/)
  return block.slice(0,-4).trim()
}
function actualFinally(overrides={},source=fs.readFileSync(fileURLToPath(new URL('../accept-acp-history-hosted-732.mjs',import.meta.url)),'utf8')) {
  const finallyBlock=extractMainFinally(source)
  let deletes=0,aborts=0
  const sameOwnedRoot=source.includes('export function sameOwnedRoot(')?vm.runInNewContext('('+source.slice(source.indexOf('export function sameOwnedRoot(')+'export '.length,source.indexOf('export async function main()',source.indexOf('export function sameOwnedRoot('))).trim()+')',{fs:{},process:{getuid:()=>1000}}):()=>{throw Error('ABSENT_ROOT_FENCE')}
  const rootStat={dev:1,ino:2,uid:1000,mode:0o40700,isDirectory:()=>true,isSymbolicLink:()=>false}
  const context={versionObserved:false,display:undefined,displayProof:undefined,supplierProof:undefined,supplierStates:new Map(),activeSupplier:undefined,browserPhase:'PORT_FILE',browserStartup:undefined,chromium:{exitCode:65},xvfb:{exitCode:null},observeBrowserStartup,ownedIdentity:rootStat,sameOwnedRoot:(r,i)=>sameOwnedRoot(r,i,()=>({...rootStat,mtimeMs:999,...overrides.currentRootStat}),x=>overrides.rootRealpath??x,1000),observer:{terminate(){aborts++}},observers:new Set([{terminate(){aborts++},closed:Promise.resolve()}]),clients:new Set([{abort(){aborts++},settled:Promise.resolve()}]),pending:new Set(),children:new Set(),remaining:()=>10,deadline:Date.now()+1000,abort:{signal:{aborted:false}},timer:undefined,secret:'PRIVATE',owned:'/owned',fs:{rmSync(){deletes++}},checks:{},stage:'COMPLETE',reconnectTrace:undefined,reconnectFailure:undefined,closeOwnedChild,limit,clearTimeout,Date,Promise,...overrides}
  if(overrides.pending)context.clients=new Set([{abort(){},settled:Promise.allSettled([...overrides.pending])}])
  return {run:()=>vm.runInNewContext(`(async()=>{${finallyBlock};return {checks,stage,secret,browserStartup,reconnectFailure}})()`,context),deletes:()=>deletes,aborts:()=>aborts}
}
test('actual main finally closes owned endpoints and clears secret before deleting scratch',async()=>{
  const s=actualFinally(),r=await s.run();assert.equal(r.checks.cleanup,true);assert.equal(r.secret,undefined);assert.equal(s.deletes(),1);assert.equal(s.aborts(),2)
})
test('actual main finally preserves scratch while exact child close or pending request is unknown',async()=>{
  for(const overrides of [{children:new Set([{exitCode:null,signalCode:null,closed:new Promise(()=>{}),kill(){}}]),remaining:()=>1},{pending:new Set([new Promise(()=>{})]),remaining:()=>1},{abort:{signal:{aborted:true}}}]){
    const s=actualFinally(overrides),r=await s.run();assert.equal(r.checks.cleanup,false);assert.equal(r.stage,'CLEANUP');assert.equal(s.deletes(),0)
  }
})

function factoryProjection(kind,remaining) {
  const source=fs.readFileSync(fileURLToPath(new URL('../accept-acp-history-hosted-732.mjs',import.meta.url)),'utf8')
  const declaration=kind==='child'?source.slice(source.indexOf('  const child='),source.indexOf('\n  const connect=')):source.slice(source.indexOf('    const auth='),source.indexOf('\n    await auth();'))
  let count=0
  class Socket extends EventEmitter {constructor(){super();count++}send(){}}
  const child=new EventEmitter();child.stderr=new EventEmitter()
  const context={remaining,spawn(){count++;return child},children:new Set(),deferred:defer,WebSocket:Socket,origin:url,secret:'PUBLIC',observer:undefined,observers:new Set(),BOUNDS,limit:async p=>true,crypto:{},Math}
  return {run:()=>vm.runInNewContext(`(()=>{${declaration};return ${kind==='child'?'child':'auth'}})()`,context)(),count:()=>count}
}
test('actual child factory refuses expired/aborted continuation before any new spawn',()=>{
  for(const reason of ['EXPIRED','ABORTED']){const s=factoryProjection('child',()=>{throw Error(reason)});assert.throws(()=>s.run());assert.equal(s.count(),0,reason)}
  const s=factoryProjection('child',()=>100);s.run();assert.equal(s.count(),1)
})
test('actual authentication factory refuses expired/aborted continuation before any new socket',async()=>{
  for(const reason of ['EXPIRED','ABORTED']){const s=factoryProjection('auth',()=>{throw Error(reason)});await assert.rejects(s.run());assert.equal(s.count(),0,reason)}
  const s=factoryProjection('auth',()=>100);await s.run();assert.equal(s.count(),1)
})

test('actual finally refuses deletion when root identity changed but accepts ordinary directory mtime drift',async()=>{
  for(const currentRootStat of [{ino:3},{dev:9},{uid:0},{mode:0o40701},{isDirectory:()=>false},{isSymbolicLink:()=>true}]){const s=actualFinally({currentRootStat}),r=await s.run();assert.equal(r.checks.cleanup,false);assert.equal(s.deletes(),0)}
  const replaced=actualFinally({rootRealpath:'/foreign'}),result=await replaced.run();assert.equal(result.checks.cleanup,false);assert.equal(replaced.deletes(),0)
  const okay=actualFinally(),good=await okay.run();assert.equal(good.checks.cleanup,true);assert.equal(okay.deletes(),1)
})

const CLI_GUARD="data:text/javascript;base64,aW1wb3J0IGZzIGZyb20gJ25vZGU6ZnMnO2ltcG9ydCBjcCBmcm9tICdub2RlOmNoaWxkX3Byb2Nlc3MnO2ltcG9ydCBuZXQgZnJvbSAnbm9kZTpuZXQnO2ltcG9ydCB0bHMgZnJvbSAnbm9kZTp0bHMnO2ltcG9ydCBodHRwIGZyb20gJ25vZGU6aHR0cCc7aW1wb3J0IGh0dHBzIGZyb20gJ25vZGU6aHR0cHMnO2ltcG9ydCBkZ3JhbSBmcm9tICdub2RlOmRncmFtJztpbXBvcnQgZG5zIGZyb20gJ25vZGU6ZG5zJztpbXBvcnQge3N5bmNCdWlsdGluRVNNRXhwb3J0c30gZnJvbSAnbm9kZTptb2R1bGUnO2NvbnN0IHdyaXRlPWZzLndyaXRlRmlsZVN5bmMuYmluZChmcyk7bGV0IGRlbmllZD0wO2NvbnN0IGRlbnk9KCk9PntkZW5pZWQrKzt0aHJvdyBFcnJvcignT1dORURfQ0xJX0VGRkVDVF9ERU5JRUQnKX07Zm9yKGNvbnN0IGsgb2YgWydzcGF3bicsJ3NwYXduU3luYycsJ2V4ZWMnLCdleGVjU3luYycsJ2V4ZWNGaWxlJywnZXhlY0ZpbGVTeW5jJywnZm9yayddKWNwW2tdPWRlbnk7Y3AuQ2hpbGRQcm9jZXNzLnByb3RvdHlwZS5zcGF3bj1kZW55O3Byb2Nlc3Mua2lsbD1kZW55O3Byb2Nlc3MuZGxvcGVuPWRlbnk7Z2xvYmFsVGhpcy5mZXRjaD1kZW55O2Zvcihjb25zdCBtIG9mIFtuZXQsdGxzLGh0dHAsaHR0cHMsZGdyYW0sZG5zXSlmb3IoY29uc3QgayBvZiBbJ2Nvbm5lY3QnLCdjcmVhdGVDb25uZWN0aW9uJywnY3JlYXRlU2VydmVyJywncmVxdWVzdCcsJ2dldCcsJ2NyZWF0ZVNvY2tldCcsJ2xvb2t1cCcsJ3Jlc29sdmUnXSlpZih0eXBlb2YgbVtrXT09PSdmdW5jdGlvbicpbVtrXT1kZW55O3N5bmNCdWlsdGluRVNNRXhwb3J0cygpO3Byb2Nlc3Mub24oJ2V4aXQnLCgpPT57d3JpdGUocHJvY2Vzcy5lbnYuT1dORURfRUZGRUNUU19GSUxFLEpTT04uc3RyaW5naWZ5KHtkZW5pZWQsc3VicHJvY2VzczowLG5hdGl2ZTowLG5ldHdvcms6MH0pKydcbicpO2lmKGRlbmllZClwcm9jZXNzLmV4aXRDb2RlPTk5fSk7"
test('real CLI canonical and owned directory alias both refuse local startup with the same finite receipt',()=>{
  const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'owned-history732-cli-')))
  fs.chmodSync(root,0o700)
  try {
    const canonical=path.join(root,'canonical');fs.mkdirSync(canonical,{mode:0o700})
    fs.copyFileSync(fileURLToPath(new URL('../accept-acp-history-hosted-732.mjs',import.meta.url)),path.join(canonical,'harness.mjs'))
    fs.copyFileSync(fileURLToPath(new URL('../cft-linux-supplier-732.mjs',import.meta.url)),path.join(canonical,'cft-linux-supplier-732.mjs'))
    fs.mkdirSync(path.join(canonical,'fixtures'));fs.copyFileSync(fileURLToPath(new URL('../fixtures/cft-linux64-732.json',import.meta.url)),path.join(canonical,'fixtures/cft-linux64-732.json'))
    fs.symlinkSync(canonical,path.join(root,'alias'),process.platform==='win32'?'junction':'dir')
    const results=[]
    for(const name of ['canonical','alias']) {
      const effect=path.join(root,name+'.effects.json')
      const child=spawnSync(process.execPath,['--import',CLI_GUARD,path.join(root,name,'harness.mjs')],{encoding:'utf8',timeout:5000,maxBuffer:65536,env:{PATH:'/usr/local/bin:/usr/bin:/bin',OWNED_EFFECTS_FILE:effect}})
      assert.equal(child.error,undefined);assert.equal(child.signal,null);assert.equal(child.status,1,name)
      assert.equal(child.stderr,'');const receipt=JSON.parse(child.stdout.trim());assert.equal(receipt.stage,'PREFLIGHT');assert.equal(receipt.passed,false)
      assert.deepEqual(JSON.parse(fs.readFileSync(effect,'utf8')),{denied:0,subprocess:0,native:0,network:0});results.push(receipt)
    }
    assert.deepEqual(results[0],results[1])
  } finally {fs.rmSync(root,{recursive:true,force:true})}
})

for(const mode of ['timeout','open-error','success-no-close','success-close'])test('actual connect/finally retains known socket until real close: '+mode,async()=>{
  const source=fs.readFileSync(fileURLToPath(new URL('../accept-acp-history-hosted-732.mjs',import.meta.url)),'utf8')
  const declaration=source.slice(source.indexOf('  const connect='),source.indexOf('\n  let WebSocket'))
  const body=extractMainFinally(source)
  const clients=new Set();let socket,terminated=0,observedClose=false,deleted=0,rejected=false
  class OwnedSocket extends EventEmitter {
    constructor(){super();socket=this;this.once('close',()=>{observedClose=true});if(mode==='open-error')queueMicrotask(()=>this.emit('error',Error('PRIVATE_ERROR')));if(mode.startsWith('success'))queueMicrotask(()=>this.emit('open'))}
    terminate(){terminated++;if(mode==='success-close')queueMicrotask(()=>this.emit('close'))}
  }
  try {
    const connect=vm.runInNewContext(`(()=>{${declaration};return connect})()`,{CDP,WebSocket:OwnedSocket,clients,BOUNDS,remaining:()=>2})
    try{await connect('ws://owned-inert')}catch{rejected=true}
    const context={versionObserved:false,display:undefined,displayProof:undefined,supplierProof:undefined,supplierStates:new Map(),activeSupplier:undefined,browserPhase:'PORT_FILE',browserStartup:undefined,chromium:{exitCode:65},xvfb:{exitCode:null},observeBrowserStartup,observers:new Set(),clients,children:new Set(),remaining:()=>5,deadline:Date.now()+100,abort:{signal:{aborted:false}},timer:undefined,secret:'PUBLIC',owned:'/owned',ownedIdentity:{},sameOwnedRoot:()=>true,fs:{rmSync(){deleted++}},checks:{},stage:'BROWSER',reconnectTrace:undefined,reconnectFailure:undefined,closeOwnedChild,limit,clearTimeout,Date,Promise}
    const result=await vm.runInNewContext(`(async()=>{${body};return checks.cleanup})()`,context)
    assert.equal(rejected,mode==='timeout'||mode==='open-error')
    assert.equal(clients.size,1,'every already-created client must be retained, including failed open')
    assert.equal(terminated>=1,true)
    assert.equal(observedClose,mode==='success-close')
    assert.equal(result,mode==='success-close')
    assert.equal(deleted,mode==='success-close'?1:0,'terminate dispatch is not actual close')
  } finally {socket?.emit('close')}
})

// #735 finite browser progress: actual published startup segment, inert transports.
import * as startupHarness from '../accept-acp-history-hosted-732.mjs'
const hostedSource=()=>fs.readFileSync(fileURLToPath(new URL('../accept-acp-history-hosted-732.mjs',import.meta.url)),'utf8')
function browserSegment(fault='none',source=hostedSource()) {
  // The X server block now runs before the prepared child, the extension copy and
  // the daemon; the browser segment below it is unchanged.
  const xvfbBegin=source.indexOf("    stage='BROWSER';browserPhase='XVFB_REQUEST';")
  const xvfbEnd=source.indexOf('\n',source.indexOf("browserPhase='DISPLAY_OBSERVED'",xvfbBegin))
  const begin=source.indexOf("    stage='BROWSER';if(!activeSupplier)"),end=source.indexOf("stage='PANEL';",begin)
  assert.ok(xvfbBegin>0&&xvfbEnd>xvfbBegin&&begin>xvfbEnd&&end>begin)
  const body=source.slice(xvfbBegin,xvfbEnd)+'\n'+source.slice(begin,end),cleanup=source.slice(source.indexOf('  finally {\n',end),source.indexOf('    let clean=true',end))
  const capture=cleanup.includes('browserStartup=observeBrowserStartup(browserPhase,chromium,xvfb)')?'browserStartup=observeBrowserStartup(browserPhase,chromium,xvfb)':''
  const receiptCall=source.match(/const out=(finiteReceipt\(stage,checks(?:,browserStartup)?(?:,supplierProof)?(?:,panelStep)?(?:,reconnectFailure)?(?:,xvfbWarm)?\));/)
  assert.ok(receiptCall)
  const marker='OWNED_ERROR_DO_NOT_REFLECT_PATH_PID_BODY',fail=()=>{throw Error(marker)}
  const origin='chrome-extension://'+'a'.repeat(32),workerPath='static/background/index.js'
  const xvfb=Object.assign(new EventEmitter(),{exitCode:null,signalCode:null,stdio:[null,null,null,new EventEmitter()]}),chrome={exitCode:null}
  xvfb.stdio[3].resume=()=>{}
  let connectCount=0,limitCount=0,fetchCount=0
  const worker={workerScriptReady:async()=>{if(fault==='workerready')fail();return true},call:async()=>{if(fault==='runtimeenable')fail();return {}},evaluate:async expression=>{
    if(expression.startsWith('chrome.tabs.create')){if(fault==='tabcreate')fail();return 7}
    if(expression.startsWith('chrome.debugger.getTargets')){if(fault==='pairtarget')fail();return 'pair'}
    if(fault==='navigate')fail();return true
  }}
  const browserCalls=[]
  const browser={call:async name=>{browserCalls.push(name);if(name==='Browser.getVersion')return {product:fault==='version'?'Chrome/0':fault==='missingversion'?undefined:'Chrome/'+PIN.version};return {targetInfos:fault==='workerdiscovery'?[]:[{targetId:'worker',type:'service_worker',url:origin+'/'+workerPath}]}}}
  const pair={evaluate:async()=>{if(fault==='pairsecret')fail();return true}}
  class Socket extends EventEmitter {
    static OPEN=1
    constructor(){super();this.readyState=1;queueMicrotask(()=>fault==='auth'?this.emit('error',Error(marker)):this.emit('message',JSON.stringify({type:'auth.challenge',nonce:'public'})))}
    send(){queueMicrotask(()=>this.emit('message',JSON.stringify({type:'auth.ok'})))}
  }
  const inertChild=exe=>{if(exe==='/usr/bin/Xvfb'){queueMicrotask(()=>xvfb.stdio[3].emit('data',Buffer.from('23\n')));return xvfb}return chrome}
  const context={browserCalls,child:inertChild,supplierChild:inertChild,versionObserved:false,supplierProof:undefined,display:undefined,activeSupplier:{binary:'/owned/fixed/chrome',check(){if(fault==='binary')fail()}},stage:'BROWSER',panelStep:undefined,browserPhase:null,browserStartup:undefined,chromium:undefined,xvfb:undefined,browser:undefined,worker:undefined,observer:undefined,secret:'PUBLIC_SYNTHETIC_ONLY',owned:'/owned',paths:{worker:workerPath,page:'sidepanel.html'},navigationDeadline:undefined,
    PIN,env:{},input:{},extension:'/owned/extension',chromeArgs:startupHarness.chromeArgs,childEnvironment:()=>({}),remaining:()=>1000,nav:()=>1000,BOUNDS,
    deferred:defer,observeDisplayReady,limit:async promise=>{if(++limitCount===1&&fault==='display')fail();return promise},
    poll:async fn=>{const v=await fn();if(!v)fail();return v},
    connect:async()=>{connectCount++;if(fault===['browserconnect','workerconnect','pairconnect'][connectCount-1])fail();return [browser,worker,pair][connectCount-1]},
    fs:{statSync:()=>{if(fault==='binary')fail();return {isFile:()=>true}},readFileSync:()=>{if(fault==='port')fail();return '9222\n/devtools/browser/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa\n'}},
    fetch:async()=>{const which=++fetchCount===1?'worker':'pair';if(fault===which+'fetch')fail();return {json:async()=>{if(fault===which+'json')fail();return ['worker','pair'].map(id=>({id,webSocketDebuggerUrl:'ws://127.0.0.1:9222/devtools/page/'+id}))}}},
    WebSocket:Socket,observers:new Set(),crypto:{createHmac:()=>({update:()=>({digest:()=> 'PUBLIC_PROOF'})})},AbortSignal,loadedExpression:()=> 'OWNED_NAVIGATION_EXPRESSION',Math,Date,path,fail,
    observeBrowserStartup:startupHarness.observeBrowserStartup,finiteReceipt:startupHarness.finiteReceipt,devToolsPortSnapshot:startupHarness.devToolsPortSnapshot,
  }
  context.reconnectFailure=undefined
  context.xvfbWarm={settled:'FRAME',state:'READY',ms:12}
  context.prepareXvfbWarm=async()=>({settled:'FRAME',state:'READY',ms:12})
  return vm.runInNewContext(`(async()=>{let startupError=false;try{${body}}catch{startupError=true} ${capture}; const checks={cleanup:true};return {receipt:${receiptCall[1]},startupError,browserCalls,versionObserved}})()`,context)
}
test('#735 actual browser awaits report only the last observed fixed phase and never pass a failed startup',async()=>{
  const cases={display:'XVFB_REQUEST',binary:'DISPLAY_OBSERVED',port:'BINARY_SELECTED',browserconnect:'PORT_FILE',version:'CDP_CONNECTED',missingversion:'CDP_CONNECTED',workerdiscovery:'CDP_CONNECTED',workerconnect:'WORKER_FOUND',workerfetch:'WORKER_FOUND',workerjson:'WORKER_FOUND',workerready:'WORKER_FOUND',runtimeenable:'WORKER_READY',tabcreate:'WORKER_READY',navigate:'WORKER_READY',pairtarget:'PAIR_PAGE',pairconnect:'PAIR_PAGE',pairfetch:'PAIR_PAGE',pairjson:'PAIR_PAGE',pairsecret:'PAIR_PAGE',auth:'PAIRED',none:'AUTH_DONE'}
  for(const [fault,phase]of Object.entries(cases)){const r=await browserSegment(fault);assert.equal(r.receipt.browserPhase,phase,fault);assert.equal(r.startupError,fault!=='none',fault);assert.equal(r.receipt.passed,false,fault);assert.equal(r.receipt.stage,'BROWSER');assert.equal(r.receipt.checks.cleanup,true);assert.equal(JSON.stringify(r).includes('DO_NOT_REFLECT'),false)}
})
test('#735 browser receipt projection refuses unknown scalars, getters, proxies and unrelated text',()=>{
  assert.equal(typeof startupHarness.browserStartupProjection,'function')
  let getters=0;const input={browserPhase:'PORT_FILE',browserPresent:true,browserExitCode:65,xvfbPresent:true,xvfbExitCode:null,raw:'SECRET_PATH_BODY'}
  Object.defineProperty(input,'xvfbExitCode',{get(){getters++;throw Error('SECRET')}})
  const r=startupHarness.browserStartupProjection(input);assert.equal(getters,0);assert.deepEqual(r,{browserPhase:'PORT_FILE',browserPresent:true,browserExitCode:65,xvfbPresent:true,xvfbExitCode:null});assert.equal(JSON.stringify(r).includes('SECRET'),false)
  for(const value of [null,[],new Proxy({},{getOwnPropertyDescriptor(){throw Error('SECRET')}}),{browserPhase:['PORT_FILE'],browserExitCode:'65',browserPresent:'true'},{browserPhase:'UNKNOWN_PRIVATE',browserExitCode:NaN},{browserPhase:'PORT_FILE',browserExitCode:Infinity},{browserPhase:'PORT_FILE',browserExitCode:2147483648}]){const r=startupHarness.browserStartupProjection(value);assert.equal(r.browserExitCode,null);assert.equal(JSON.stringify(r).includes('SECRET'),false);assert.equal(JSON.stringify(r).includes('UNKNOWN_PRIVATE'),false)}
})
test('#735 actual main snapshots before cleanup and exit observations cannot become cleanup kill outcomes',()=>{
  const s=fs.readFileSync(fileURLToPath(new URL('../accept-acp-history-hosted-732.mjs',import.meta.url)),'utf8'),start=s.lastIndexOf('  finally {\n')
  const snapshot=s.indexOf('browserStartup=observeBrowserStartup(browserPhase,chromium,xvfb)',start),terminate=s.indexOf('for(const socket of observers)socket.terminate()',start)
  assert.ok(snapshot>start&&snapshot<terminate)
  assert.equal(typeof startupHarness.observeBrowserStartup,'function')
  const browser={exitCode:65},xvfb={exitCode:null},before=startupHarness.observeBrowserStartup('WORKER_FOUND',browser,xvfb)
  browser.exitCode=143;xvfb.exitCode=143;assert.equal(before.browserExitCode,65);assert.equal(before.xvfbExitCode,null);assert.equal(before.browserPresent,true)
  const absent=startupHarness.observeBrowserStartup(null,undefined,undefined);assert.equal(absent.browserPhase,null);assert.equal(absent.browserPresent,false);assert.equal(absent.xvfbPresent,false)
})

async function activePortPublication(parts,mutateAfterRead=false) {
  const source=fs.readFileSync(fileURLToPath(new URL('../accept-acp-history-hosted-732.mjs',import.meta.url)),'utf8')
  const begin=source.indexOf("    stage='BROWSER';if(!activeSupplier)fail();activeSupplier.check(remaining);"),end=source.indexOf('    const socketBase=',begin)
  const poll=source.split('\n').find(line=>line.startsWith('  const poll=async'))
  assert.ok(begin>0&&end>begin&&poll)
  const owned=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'owned-port732-'))),profile=path.join(owned,'profile'),file=path.join(profile,'DevToolsActivePort')
  fs.mkdirSync(profile,{mode:0o700})
  let reads=0,writes=0,timer
  const deadline=Date.now()+100
  const context={versionObserved:false,supplierProof:undefined,display:undefined,activeSupplier:{binary:'/owned/fixed/chrome',check(){}},path,Date,Promise,setTimeout,deadline,owned,extension:path.join(owned,'extension'),input:{},screen:':23',chromium:undefined,browserPhase:'DISPLAY_OBSERVED',
    chromeArgs,childEnvironment,devToolsPortSnapshot:startupHarness.devToolsPortSnapshot,
    remaining:()=>{if(Date.now()>=deadline)throw Error('OWNED_TEST_DEADLINE')},fail:()=>{throw Error('OWNED_ACCEPTANCE_REFUSED')},
    fs:{statSync:()=>({isFile:()=>true}),readFileSync(p,encoding){assert.equal(p,file);assert.equal(encoding,'utf8');reads++;const text=fs.readFileSync(p,encoding);if(mutateAfterRead)fs.writeFileSync(file,'INVALID_AFTER_SNAPSHOT');return text}},
    supplierChild(_binary,args,env){assert.deepEqual(Array.from(args),chromeArgs(owned,path.join(owned,'extension')));assert.equal(env.HOME,undefined);fs.writeFileSync(file,parts[0]);writes++;if(parts.length===2)timer=setTimeout(()=>{fs.appendFileSync(file,parts[1]);writes++},5);return {exitCode:null,signalCode:null}},
  }
  try {
    const result=await vm.runInNewContext(`(async()=>{${poll};try{${source.slice(begin,end)};return {ok:true,phase:browserPhase,parts}}catch{return {ok:false,phase:browserPhase}}})()`,context)
    return {...result,reads,writes}
  } finally {clearTimeout(timer);fs.rmSync(owned,{recursive:true,force:true})}
}
test('#735 actual port prefix waits published endpoint after partial first line or UUID without final newline',async()=>{
  const endpoint='/devtools/browser/11111111-1111-4111-8111-111111111111',full='9222\n'+endpoint
  for(const offset of [2,5,20,full.length-1]) {
    const result=await activePortPublication([full.slice(0,offset),full.slice(offset)])
    assert.equal(result.ok,true);assert.equal(result.phase,'PORT_FILE');assert.deepEqual(Array.from(result.parts),['9222',endpoint]);assert.ok(result.reads>=2);assert.equal(result.writes,2)
  }
  const complete=await activePortPublication([full]);assert.equal(complete.ok,true);assert.equal(complete.reads,1)
  const same=await activePortPublication([full],true);assert.equal(same.ok,true);assert.equal(same.reads,1);assert.deepEqual(Array.from(same.parts),['9222',endpoint])
})
test('#735 complete malformed active-port content never becomes a usable endpoint',async()=>{
  for(const text of ['not-a-port\n/devtools/browser/11111111-1111-4111-8111-111111111111','9222\n/devtools/page/11111111-1111-4111-8111-111111111111','9222\n/devtools/browser/11111111-1111-4111-8111-111111111111\nEXTRA']) {
    const result=await activePortPublication([text]);assert.equal(result.ok,false);assert.equal(result.phase,'BINARY_SELECTED');assert.equal(result.parts,undefined)
  }
})
test('#735 original ten business checks remain mandatory alongside supplier attestation',()=>{
  const keys=Object.keys(finiteReceipt('COMPLETE',{}).checks),all=Object.fromEntries(keys.map(k=>[k,true]));assert.equal(keys.length,10)
  assert.equal(finiteReceipt('COMPLETE',all,{browserPhase:null}).passed,false);assert.equal(finiteReceipt('COMPLETE',all,{browserPhase:null},completeBusinessFacts()).passed,true)
  for(const key of keys){const r=finiteReceipt('COMPLETE',{...all,[key]:false},{browserPhase:'AUTH_DONE',browserPresent:true,browserExitCode:0,xvfbPresent:true,xvfbExitCode:0},completeBusinessFacts());assert.equal(r.passed,false)}
  assert.equal(finiteReceipt('BROWSER',all,{browserPhase:'AUTH_DONE'}).passed,false)
})
test('panel substep is a short enum and cannot enter stage or browserPhase',()=>{
  assert.throws(()=>finiteReceipt('native',{}))
  assert.throws(()=>finiteReceipt('session',{}))
  const known=finiteReceipt('PANEL',{},{browserPhase:'AUTH_DONE'},undefined,'session')
  assert.equal(known.stage,'PANEL');assert.equal(known.browserPhase,'AUTH_DONE');assert.equal(known.panel,'session');assert.equal(known.passed,false)
  const secret='PRIVATE_PANEL_PATH_/owned/secret'
  const dropped=finiteReceipt('PANEL',{},{browserPhase:'native',browserPresent:true},undefined,secret)
  assert.equal(dropped.panel,null);assert.equal(dropped.browserPhase,null);assert.equal(JSON.stringify(dropped).includes('PRIVATE_PANEL_PATH'),false);assert.equal(JSON.stringify(dropped).includes(secret),false)
  for(const step of ['native','identity','recent','owner','session'])assert.equal(finiteReceipt('PANEL',{},undefined,undefined,step).panel,step)
  assert.equal(finiteReceipt('PANEL',{},undefined,undefined,'ready').panel,null)
  const full=finiteReceipt('COMPLETE',Object.fromEntries(Object.keys(finiteReceipt('COMPLETE',{}).checks).map(k=>[k,true])),{browserPhase:'AUTH_DONE',browserPresent:true,browserExitCode:0,xvfbPresent:true,xvfbExitCode:0},completeBusinessFacts(),'session')
  assert.equal(full.passed,true);assert.equal(full.panel,'session');assert.ok(Buffer.byteLength(JSON.stringify(full))<=1536)
})
test('first navigation proves the project layer before recent or owner; reload only observes the restored session',()=>{
  const source=fs.readFileSync(fileURLToPath(new URL('../accept-acp-history-hosted-732.mjs',import.meta.url)),'utf8')
  assert.equal(source.includes('.cm-navigation-disclosure'),false)
  assert.equal(source.includes('.cm-nav-thread'),false)
  const first=source.slice(source.indexOf("stage='PANEL'"),source.indexOf("stage='START'"))
  const at=name=>first.indexOf(`seededThreadSelectionExpression('${name}')`)
  const home=at('home'),identity=first.indexOf('seeded.id!==OWNED_THREAD.id'),recent=at('recent'),ready=at('ready'),owner=at('owner'),session=at('session')
  assert.ok(home>0&&home<identity&&identity<recent&&recent<ready&&ready<owner&&owner<session)
  assert.ok(first.indexOf("panelStep='native'")<home)
  assert.ok(first.indexOf("panelStep='identity'")>identity&&first.indexOf("panelStep='identity'")<recent)
  assert.ok(first.indexOf("panelStep='recent'")>ready&&first.indexOf("panelStep='recent'")<owner)
  assert.ok(first.indexOf("panelStep='owner'")>owner&&first.indexOf("panelStep='owner'")<session)
  assert.ok(first.indexOf("panelStep='session'")>session)
  const fresh=source.slice(source.indexOf('fresh:async()=>{'),source.indexOf('terminal:async()=>{'))
  assert.equal(fresh.includes("seededThreadSelectionExpression('restored')"),true)
  for(const name of ['home','recent','ready','owner','session'])assert.equal(fresh.includes(`seededThreadSelectionExpression('${name}')`),false,name)
})

// #735 extractor regression controls: actual whole main, no native/browser execution.
test('actual main finally extraction accepts LF/CRLF and executes the real pre-cleanup snapshot',async()=>{
  const source=fs.readFileSync(fileURLToPath(new URL('../accept-acp-history-hosted-732.mjs',import.meta.url)),'utf8')
  for(const text of [source,source.replace(/\r?\n/g,'\r\n')]) {
    const s=actualFinally({},text),r=await s.run()
    assert.equal(r.checks.cleanup,true);assert.equal(r.secret,undefined);assert.equal(s.deletes(),1);assert.equal(s.aborts(),2)
    assert.deepEqual(JSON.parse(JSON.stringify(r.browserStartup)),{browserPhase:'PORT_FILE',browserPresent:true,browserExitCode:65,xvfbPresent:true,xvfbExitCode:null})
    assert.equal(extractMainFinally(text).includes('browserStartup=observeBrowserStartup(browserPhase,chromium,xvfb)'),true)
  }
})
test('actual main finally extraction refuses missing/duplicate/outside boundaries without selecting another finally',()=>{
  const source=fs.readFileSync(fileURLToPath(new URL('../accept-acp-history-hosted-732.mjs',import.meta.url)),'utf8'),boundary='\n  Object.assign(console,originalConsole)'
  for(const text of [source.replace('export async function main() {','async function otherMain() {'),source.replace('\n  finally {','\n  notFinally {'),source.replace(boundary,'\n  OTHER(console,originalConsole)'),source+boundary,source.replace(boundary,'\n  OTHER(console,originalConsole)')+boundary,source.replace('\n  }\n  Object.assign','\n  NOT_CLOSING\n  Object.assign'),source+'\nexport async function main() {\n'])assert.throws(()=>extractMainFinally(text))
  const outside='  finally {\n    throw Error("FOREIGN_NOT_EXECUTED")\n  }\n'
  assert.equal(extractMainFinally(outside+source),extractMainFinally(source))
})

// Normal ThreadManager and atomicWriteJSON execute on real owned files; only
// configuration-root and unused imports are inert. This is not a daemon run.
async function actualSeedStore(dir) {
  const {createRequire}=await import('node:module'),require=createRequire(new URL('../../../companion/package.json',import.meta.url)),ts=require('typescript')
  const repo=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../../..'),cache=new Map()
  const options=ts.convertCompilerOptionsFromJson(JSON.parse(fs.readFileSync(path.join(repo,'companion/tsconfig.json'),'utf8')).compilerOptions,path.join(repo,'companion')).options
  const sourceModule=(relative)=>{
    if(cache.has(relative))return cache.get(relative)
    const file=path.join(repo,'companion/src',relative),text=fs.readFileSync(file,'utf8'),out=ts.transpileModule(text,{fileName:file,compilerOptions:options,reportDiagnostics:true})
    assert.equal(out.diagnostics.length,0)
    const module={exports:{}},unused=new Proxy({},{get(){throw Error('UNUSED_STORE_IMPORT_EXECUTED')}})
    const req=id=>{
      if(id==='fs'||id==='node:fs')return fs;if(id==='path'||id==='node:path')return path;if(id==='node:crypto')return require('node:crypto')
      if(id==='../config')return {getConfigDir:()=>dir,getConfig:()=>{throw Error('UNUSED_CONFIG_READ')}}
      if(relative==='threads/thread-manager.ts'&&id==='node:util')return {isDeepStrictEqual:require('node:util').isDeepStrictEqual}
      if(relative==='threads/thread-manager.ts'&&id==='../orchestrator/worker-effects')return sourceModule('orchestrator/worker-effects.ts')
      if(relative==='threads/thread-manager.ts'&&id==='../orchestrator/worker-report')return sourceModule('orchestrator/worker-report.ts')
      if(relative==='orchestrator/worker-report.ts'&&id==='./worker-effects')return sourceModule('orchestrator/worker-effects.ts')
      if(relative==='orchestrator/worker-report.ts'&&id==='./cooperation-evidence')return sourceModule('orchestrator/cooperation-evidence.ts')
      if(relative==='orchestrator/cooperation-evidence.ts'&&id==='../security/tool-persistence-redact')return sourceModule('security/tool-persistence-redact.ts')
      if(relative==='orchestrator/cooperation-evidence.ts'&&id==='../security/redact-rules')return sourceModule('security/redact-rules.ts')
      if(relative==='orchestrator/worker-effects.ts'&&id==='../llm/tool-batch-heal')return sourceModule('llm/tool-batch-heal.ts')
      if((relative==='orchestrator/worker-effects.ts'||relative==='llm/tool-batch-heal.ts')&&id==='../tool/external-effect')return sourceModule('tool/external-effect.ts')
      if(relative==='tool/external-effect.ts'&&id==='./plan-readonly')return sourceModule('tool/plan-readonly.ts')
      if(relative==='llm/tool-batch-heal.ts'&&id==='../security/tool-persistence-redact')return sourceModule('security/tool-persistence-redact.ts')
      if(relative==='security/tool-persistence-redact.ts'&&id==='./redact-rules')return sourceModule('security/redact-rules.ts')
      if(relative==='security/redact-rules.ts'&&id==='crypto')return {createHash:require('node:crypto').createHash}
      if(relative==='security/redact-rules.ts'&&id==='../llm/text-sanitize')return sourceModule('llm/text-sanitize.ts')
      if(relative==='threads/thread-manager.ts'&&id==='../io')return sourceModule('io.ts')
      if(relative==='threads/thread-manager.ts'&&id==='./project-store')return sourceModule('threads/project-store.ts')
      if(relative==='threads/thread-manager.ts'&&id==='./thread-inspect')return sourceModule('threads/thread-inspect.ts')
      if(relative==='threads/thread-inspect.ts'&&id==='./cleanup-rules')return sourceModule('threads/cleanup-rules.ts')
      if(relative==='threads/thread-manager.ts'&&id==='../security-arm')return sourceModule('security-arm.ts')
      if(relative==='threads/thread-manager.ts'&&id==='../security/object-keys')return sourceModule('security/object-keys.ts')
      if(relative==='threads/thread-manager.ts'&&id==='./recency')return sourceModule('threads/recency.ts')
      if(relative==='threads/thread-manager.ts'&&id==='./tool-whitelist')return sourceModule('threads/tool-whitelist.ts')
      if(relative==='threads/thread-manager.ts'&&id==='./run-progress')return sourceModule('threads/run-progress.ts')
      if((relative==='threads/run-progress.ts'||relative==='threads/tool-whitelist.ts')&&id==='../orchestrator/constants')return sourceModule('orchestrator/constants.ts')
      if(['./digest','./user-tags','./metadata-patch','./distill','./thread-inspect','./runtime-context-budget','../loop/loop-state','./project-store','../tool/plan-readonly','../llm/image-sniff','./image-sidecar'].includes(id))return unused
      throw Error('UNEXPECTED_STORE_IMPORT')
    }
    new vm.Script(out.outputText,{filename:file}).runInNewContext({module,exports:module.exports,require:req,process,Buffer,console,Date,setTimeout,clearTimeout})
    cache.set(relative,module.exports);return module.exports
  }
  return {ThreadManager:sourceModule('threads/thread-manager.ts').ThreadManager,ts,repo}
}
function actualPreparationExpression(source,ts,bindings){
  const file=ts.createSourceFile('actual-hosted.mjs',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS),found=[]
  const visit=n=>{if(ts.isVariableDeclaration(n)&&n.name.getText(file)==='prepared'&&n.initializer&&ts.isCallExpression(n.initializer)){const args=n.initializer.arguments[1];if(args&&ts.isArrayLiteralExpression(args)&&args.elements.length===2&&args.elements[0].getText(file)==="'-e'")found.push(args.elements[1])}ts.forEachChild(n,visit)};visit(file);assert.equal(found.length,1)
  return new vm.Script(found[0].getText(file)).runInNewContext(bindings)
}
test('seeded preparation actual normal store serializes one prebound conversation and reloads it',async()=>{
  const dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'owned-history732-seed-'))),workspace=path.join(dir,'workspace');fs.mkdirSync(workspace,{mode:0o700})
  try {
    const h=await import('../accept-acp-history-hosted-732.mjs'),{ThreadManager,ts,repo}=await actualSeedStore(dir),configFile=path.join(repo,'companion/dist/config.js'),storeFile=path.join(repo,'companion/dist/threads/thread-manager.js'),calls=[]
    const source=fs.readFileSync(path.join(repo,'chrome-extension/scripts/accept-acp-history-hosted-732.mjs'),'utf8')
    const expression=actualPreparationExpression(source,ts,{path,ROOT:repo,cfg:{acp:{enabled:true}},workspace,OWNED_THREAD:h.OWNED_THREAD,seedOwnedThread:h.seedOwnedThread,JSON})
    new vm.Script(expression).runInNewContext({require:id=>{calls.push(id);if(id===configFile)return{saveConfig:()=>{}};if(id===storeFile)return{ThreadManager};throw Error('UNEXPECTED_PREPARATION_IMPORT')},process,Buffer})
    const reloaded=new ThreadManager(),rows=reloaded.list({include_trashed:true});assert.equal(rows.length,1);assert.equal(rows[0].id,'owned-history-732');assert.equal(rows[0].alias,'Owned history acceptance');assert.equal(rows[0].workspace_root,workspace);assert.equal(reloaded.getMessages(rows[0].id).length,0)
    const index=path.join(dir,'threads/index.json'),messages=path.join(dir,'threads',rows[0].id+'.json');assert.equal(fs.statSync(index).mode&0o777,0o600);assert.equal(fs.statSync(messages).mode&0o777,0o600);assert.equal(fs.readdirSync(path.join(dir,'threads')).length,2);assert.deepEqual(calls,[configFile,storeFile]);assert.throws(()=>h.seedOwnedThread(ThreadManager,workspace));assert.equal(new ThreadManager().list().length,1)
  }finally{fs.rmSync(dir,{recursive:true,force:true})}
})

function productionNavigationClicks(ts,repo) {
  const file=path.join(repo,'chrome-extension/src/sidepanel/components/WorkspaceFrame.tsx')
  const tree=ts.createSourceFile(file,fs.readFileSync(file,'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX)
  const clicks=[]
  const visit=n=>{
    if((ts.isJsxOpeningElement(n)||ts.isJsxSelfClosingElement(n))&&n.tagName.getText(tree)==='button'){
      const attr=n.attributes.properties.find(p=>ts.isJsxAttribute(p)&&p.name.getText(tree)==='onClick'&&p.initializer&&ts.isJsxExpression(p.initializer))
      if(attr)clicks.push(attr.initializer.expression.getText(tree))
    }
    ts.forEachChild(n,visit)
  }
  visit(tree)
  const recent=clicks.filter(text=>text.includes('setConversationsOpen(value => !value)'))
  const owner=clicks.filter(text=>text.includes('SET_ACTIVE_THREAD')&&text.includes('thread.select'))
  assert.equal(recent.length,1)
  assert.equal(owner.length,1)
  return {recent:recent[0],owner:owner[0]}
}
// The shipping owner click mints its history request id through the shared helper,
// so the click closure binds that real helper loaded from source. The closure has
// no crypto: ids come from the helper's own fallback.
function productionHistoryRequestId(ts,repo) {
  const file=path.join(repo,'chrome-extension/src/utils/thread-history.ts'),m={exports:{}}
  const out=ts.transpileModule(fs.readFileSync(file,'utf8'),{fileName:file,compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS},reportDiagnostics:true})
  assert.equal(out.diagnostics.length,0)
  new vm.Script(out.outputText,{filename:file}).runInNewContext({module:m,exports:m.exports})
  assert.equal(typeof m.exports.threadHistoryRequestId,'function')
  return m.exports.threadHistoryRequestId
}
function projectSurface({alias,onRecent,onOwner,missing=false,disabled=false,duplicate=false,listed=()=>true}) {
  let selected=false,navOpen=false,listOpen=false,allowToggle=true,recentClicks=0,activeId='owned-history-732'
  const node=extra=>({nodeType:1,hidden:false,disabled:false,textContent:'',parentElement:null,click(){},getClientRects(){return[{width:10,height:10}]},querySelectorAll(){return[]},getAttribute(){return null},...extra})
  const nav=node(),projects=node({parentElement:nav}),recentWrap=node({parentElement:nav})
  const toggle=node({getAttribute:name=>name==='aria-expanded'?String(navOpen):null,click(){navOpen=true;sync()}})
  const navRecent=node({textContent:'最近对话',parentElement:nav,getAttribute:name=>name==='aria-expanded'?String(listOpen):null,click(){recentClicks++;onRecent()}})
  const owner=node({textContent:alias,disabled,parentElement:recentWrap,click(){if(!owner.disabled)onOwner()}})
  const copy=node({textContent:alias,parentElement:recentWrap,click(){onOwner()}})
  const header=node({getAttribute:name=>name==='data-active-thread-id'?activeId:null}),title=node({textContent:alias,parentElement:header})
  header.querySelectorAll=sel=>sel==='.cm-task-title'?[title]:[]
  const sync=()=>{nav.hidden=!navOpen;recentWrap.hidden=!listOpen;header.hidden=!selected;toggle.hidden=!allowToggle}
  sync()
  const document={
    querySelector(sel){return sel==='.cm-projects'?projects:null},
    querySelectorAll(sel){
      if(sel==='button[aria-label="打开工作区导航"]')return [toggle]
      if(sel==='button'){
        const list=[navRecent]
        if(listed()&&!missing)list.push(owner)
        if(duplicate)list.push(copy)
        return list
      }
      if(sel==='.cm-status-rail[data-active-thread-id]')return [header]
      return []
    },
  }
  return {
    document,
    setSelected(value){selected=value;sync()},
    setActiveId(value){activeId=value},
    close(){navOpen=false;sync()},
    expand(set){listOpen=set(listOpen);sync()},
    disableNavigation(){allowToggle=false;sync()},
    getComputedStyle(){return{display:'block',visibility:'visible'}},
    get recentClicks(){return recentClicks},
  }
}
test('seeded UI selector uses the shipping project navigation handlers and refuses hidden or non-unique owners',async()=>{
  const dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'owned-history732-ui-')))
  try{
    const h=await import('../accept-acp-history-hosted-732.mjs'),{ts,repo}=await actualSeedStore(dir)
    const clicks=productionNavigationClicks(ts,repo),actions=[],selection=[],thread={id:h.OWNED_THREAD.id,alias:h.OWNED_THREAD.alias}
    const invoke=source=>vm.runInNewContext(`(${source})()`,{
      thread,
      threadHistoryRequestId:productionHistoryRequestId(ts,repo),
      setConversationsOpen:set=>surface.expand(set),
      onView:destination=>assert.equal(destination,'chat'),
      dispatch:action=>{actions.push(action);surface.setSelected(action.threadId===thread.id)},
      chrome:{runtime:{sendMessage:message=>selection.push(message)}},
      onNavigate:()=>surface.close(),
      focusComposer(){},
    })
    const surface=projectSurface({alias:thread.alias,onRecent:()=>invoke(clicks.recent),onOwner:()=>invoke(clicks.owner)})
    const run=operation=>vm.runInNewContext(h.seededThreadSelectionExpression(operation),{document:surface.document,getComputedStyle:surface.getComputedStyle})
    assert.equal(run('home'),true);assert.equal(run('session'),false);assert.equal(run('restored'),false)
    assert.equal(run('recent'),false);assert.equal(run('recent'),true);assert.equal(run('ready'),true)
    assert.equal(run('owner'),true)
    assert.deepEqual(actions.map(action=>[action.type,action.threadId]),[['SET_ACTIVE_THREAD',thread.id]])
    assert.deepEqual(selection.map(message=>[message.type,message.threadId]),[['thread.select',thread.id]])
    assert.equal(run('session'),true);assert.equal(run('restored'),true);assert.throws(()=>run('home'))
    surface.setActiveId('foreign')
    assert.equal(run('session'),false);assert.equal(run('restored'),false)
    const hidden=projectSurface({alias:thread.alias,onRecent(){throw Error('HIDDEN_RECENT_CLICKED')},onOwner(){throw Error('HIDDEN_OWNER_CLICKED')}})
    hidden.disableNavigation()
    assert.throws(()=>vm.runInNewContext(h.seededThreadSelectionExpression('recent'),{document:hidden.document,getComputedStyle:hidden.getComputedStyle}))
    assert.throws(()=>vm.runInNewContext(h.seededThreadSelectionExpression('owner'),{document:hidden.document,getComputedStyle:hidden.getComputedStyle}))
    for(const mode of ['disabled','duplicate']){
      const bad=projectSurface({alias:thread.alias,disabled:mode==='disabled',duplicate:mode==='duplicate',onRecent:()=>bad.expand(()=>true),onOwner(){throw Error('OWNER_CLICKED')}})
      const runBad=operation=>vm.runInNewContext(h.seededThreadSelectionExpression(operation),{document:bad.document,getComputedStyle:bad.getComputedStyle})
      assert.equal(runBad('recent'),false);assert.equal(runBad('recent'),true);assert.throws(()=>runBad('owner'))
    }
    assert.throws(()=>h.seededThreadSelectionExpression('select'))
  }finally{fs.rmSync(dir,{recursive:true,force:true})}
})
test('shipping owner click never reuses a history request id across renders when the closure has no crypto.randomUUID',async()=>{
  const dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'owned-history732-request-')))
  try{
    const {ts,repo}=await actualSeedStore(dir),mint=productionHistoryRequestId(ts,repo),owner=productionNavigationClicks(ts,repo).owner
    const thread={id:'owned-history-732',alias:'Owned history acceptance'},selection=[],actions=[]
    // One closure is one render of the entry: the frame supplies a new onNavigate each render.
    const closure=()=>({thread,onView:destination=>assert.equal(destination,'chat'),dispatch:action=>actions.push(action),chrome:{runtime:{sendMessage:message=>selection.push(message)}},onNavigate(){},focusComposer(){},threadHistoryRequestId:mint})
    const invoke=()=>vm.runInNewContext(`(${owner})()`,closure())
    assert.equal(vm.runInNewContext('typeof crypto',closure()),'undefined','this closure has no crypto, so the id comes from the helper fallback')
    invoke();invoke()
    const ids=selection.map(message=>message.id),prefix='thread-select:'+thread.id+':'
    assert.deepEqual(selection.map(message=>[message.type,message.threadId]),[['thread.select',thread.id],['thread.select',thread.id]])
    assert.deepEqual(actions.map(action=>[action.type,action.threadId,action.historyRequestId]),[['SET_ACTIVE_THREAD',thread.id,ids[0]],['SET_ACTIVE_THREAD',thread.id,ids[1]]])
    for(const id of ids)assert.ok(typeof id==='string'&&id.startsWith(prefix)&&id.length>prefix.length)
    assert.notEqual(ids[0],ids[1])
  }finally{fs.rmSync(dir,{recursive:true,force:true})}
})
test('synthetic prebound store does not bypass actual workspace.set native-pick policy',async()=>{
  const dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'owned-history732-policy-')))
  try{
    const {ThreadManager,ts,repo}=await actualSeedStore(dir),workspace=path.join(dir,'workspace');fs.mkdirSync(workspace)
    const h=await import('../accept-acp-history-hosted-732.mjs');h.seedOwnedThread(ThreadManager,workspace)
    const load=(relative,req)=>{const file=path.join(repo,'companion/src',relative),output=ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText,m={exports:{}};new vm.Script(output,{filename:file}).runInNewContext({require:req,module:m,exports:m.exports,process,Buffer,Date});return m}
    const projectDirPaths=load('capability/project-dir-paths.ts',id=>{if(id==='path'||id==='node:path')return path;throw Error('UNEXPECTED_PROJECT_DIR_PATHS_IMPORT')}).exports
    const projectDir=load('capability/project-dir.ts',id=>{if(id==='fs')return fs;if(id==='path')return path;if(id==='os')return os;if(id==='./project-dir-paths')return projectDirPaths;throw Error('UNEXPECTED_PROJECT_DIR_IMPORT')}).exports
    let configReads=0
    const req=id=>{if(id==='fs')return fs;if(id==='path')return path;if(id==='os')return os;if(id==='./modules')return {requireModule(){throw Error('UNUSED_MODULE')}};if(id==='./project-dir')return projectDir;if(id==='../config')return {getConfig(){configReads++;return{project_directory:{default_root:workspace}}}};throw Error('UNEXPECTED_WORKSPACE_IMPORT')}
    const work=load('capability/workspace.ts',req),resolved=work.exports.resolveEffectiveWorkspaceRoot(null)
    assert.equal(resolved.ok,true);assert.equal(resolved.source,'default');assert.equal(resolved.path,workspace);assert.equal(configReads,1)
    const direct=work.exports.setWorkspaceRoot(workspace);assert.equal(direct.ok,false);assert.match(direct.error,/recent workspace.pick/);assert.equal(configReads,1)
    const source=fs.readFileSync(path.join(repo,'companion/src/message-router.ts'),'utf8'),start=source.indexOf('case "workspace.set": {'),end=source.indexOf('case "workspace.clear":',start);assert.ok(start>0&&end>start)
    let body=source.slice(start+'case "workspace.set": {'.length,end).trim();assert.ok(body.endsWith('}'));body=body.slice(0,-1);assert.equal(body.split('await import("./capability/workspace")').length,2);body=body.replace('await import("./capability/workspace")','await io.workspace()')
    const compiled=ts.transpileModule('async function run(rest,threadManager,io){'+body+'}',{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText,run=new vm.Script(compiled+';run').runInNewContext({})
    const manager=new ThreadManager();let updates=0;const result=await run({thread_id:h.OWNED_THREAD.id,path:workspace},{get:id=>manager.get(id),update(){updates++;throw Error('UNAUTHORIZED_UPDATE')}},{workspace:async()=>work.exports})
    assert.equal(result.type,'error');assert.match(result.error,/recent workspace.pick/);assert.equal(updates,0);assert.equal(new ThreadManager().get(h.OWNED_THREAD.id).workspace_root,workspace)
    const main=fs.readFileSync(path.join(repo,'chrome-extension/scripts/accept-acp-history-hosted-732.mjs'),'utf8');assert.equal(main.includes("type:'workspace.set'"),false);assert.equal(main.includes('recordNativePick'),false);assert.equal(main.includes("if(fs.existsSync(path.join(env.CMSPARK_DATA_DIR,'threads')))fail()"),true)
  }finally{fs.rmSync(dir,{recursive:true,force:true})}
})

// Fresh document readiness is the committed owner, not only the header. These
// projections execute current shipping reducers/effects and real row onClick;
// the tiny DOM host supplies no browser/layout/native or history-success DTO.
async function freshOwnerControl(dir,{ready=false,deferClose=false,missing=false,disabled=false,restored=false}={}) {
  const h=await import('../accept-acp-history-hosted-732.mjs'),{ThreadManager,ts,repo}=await actualSeedStore(dir),workspace=path.join(dir,'workspace');fs.mkdirSync(workspace);h.seedOwnedThread(ThreadManager,workspace)
  const manager=new ThreadManager(),cache=new Map(),shared=vm.createContext({process,Buffer,console,Date,TextEncoder,Map,Set})
  const lower=(text,file)=>{const out=ts.transpileModule(text,{fileName:file,compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,esModuleInterop:true,jsx:ts.JsxEmit.ReactJSX},reportDiagnostics:true});assert.equal(out.diagnostics.length,0);return out.outputText}
  const actual=(relative)=>{if(cache.has(relative))return cache.get(relative);const file=path.join(repo,'chrome-extension',relative),m={exports:{}};const require=id=>{if(id==='react')return{createContext:()=>({}),useContext(){throw Error('UNUSED_MOUNT')},useReducer(){throw Error('UNUSED_MOUNT')}};if(id==='react/jsx-runtime')return{jsx(){throw Error('UNUSED_RENDER')},jsxs(){throw Error('UNUSED_RENDER')}};if(id.startsWith('.')){const base=path.resolve(path.dirname(file),id);for(const ext of ['.ts','.tsx'])if(fs.existsSync(base+ext))return actual(path.relative(path.join(repo,'chrome-extension'),base+ext))}throw Error('UNEXPECTED_FRONT_IMPORT')};const run=new vm.Script('(function(exports,require,module){'+lower(fs.readFileSync(file,'utf8'),file)+'\n})',{filename:file}).runInContext(shared);run(m.exports,require,m);cache.set(relative,m.exports);return m.exports}
  const {agentReducer,initialState,selectCodingSession}=actual('src/sidepanel/store/agentStore.tsx')
  const {decideActiveThreadList}=actual('src/sidepanel/navigation/startup-destination.ts')
  const parse=file=>ts.createSourceFile(file,fs.readFileSync(path.join(repo,file),'utf8'),ts.ScriptTarget.Latest,true,file.endsWith('tsx')?ts.ScriptKind.TSX:file.endsWith('mjs')?ts.ScriptKind.JS:ts.ScriptKind.TS)
  const exact=(sf,match)=>{const found=[];const visit=n=>{if(match(n))found.push(n);ts.forEachChild(n,visit)};visit(sf);assert.equal(found.length,1);return found[0]}
  const compile=(text,globals={})=>{const m={exports:{}};new vm.Script(lower(text,'actual.ts')).runInNewContext({module:m,exports:m.exports,process,Buffer,Date,Map,Set,...globals});return m.exports}
  const hook=parse('chrome-extension/src/sidepanel/hooks/useWebSocket.ts'),app=parse('chrome-extension/src/sidepanel/App.tsx'),host=parse('chrome-extension/scripts/accept-acp-history-hosted-732.mjs'),panel=parse('chrome-extension/src/sidepanel/components/CodingAgentPanel.tsx')
  const router=parse('companion/src/message-router.ts'),routerClause=exact(router,n=>ts.isCaseClause(n)&&n.expression.getText(router)==='"thread.list"').getText(router)
  const list=compile('export async function run(rest){switch("thread.list"){'+routerClause+'}}',{threadManager:manager,session:null,require:id=>{assert.equal(id,'./packs/pack-engine');return{isPackTrustSnapshot:()=>false,clearTrustCookieWithoutRestore(){throw Error('UNEXPECTED_TRASH')}}}}).run
  const threadClause=exact(hook,n=>ts.isCaseClause(n)&&n.expression.getText(hook)==='"thread.list"').getText(hook)
  const appBody=exact(app,n=>ts.isFunctionDeclaration(n)&&n.name?.text==='AppContent'),effects=[]
  for(const n of appBody.body.statements)if(ts.isExpressionStatement(n)&&ts.isCallExpression(n.expression)&&n.expression.expression.getText(app)==='useEffect'&&(n.getText(app).includes('cmspark:open-coding-handoff')||n.getText(app).includes('codingPanelThreadRef.current')))effects.push(n.getText(app));assert.equal(effects.length,2)
  const control=exact(app,n=>ts.isJsxSelfClosingElement(n)&&n.tagName.getText(app)==='CodingAgentPanel'),attr=control.attributes.properties.find(n=>ts.isJsxAttribute(n)&&n.name.getText(app)==='open').initializer.expression.getText(app)
  // The panel and the approval surface share AppContent's render-time owner
  // check. Evaluate the actual binding as well as the JSX prop, before effects.
  const visible=exact(appBody,n=>ts.isVariableDeclaration(n)&&n.name.getText(app)==='codingVisible')
  const panelOpen=new vm.Script(`{ const ${visible.getText(app)}; ${attr} }`)
  const fresh=exact(host,n=>ts.isPropertyAssignment(n)&&n.name.getText(host)==='fresh'&&n.getText(host).includes("seededThreadSelectionExpression('restored')")).initializer
  assert.ok(ts.isArrowFunction(fresh)&&ts.isBlock(fresh.body));const until=fresh.body.statements.findIndex(n=>ts.isVariableStatement(n)&&n.declarationList.declarations.some(d=>d.name.getText(host)==='o'));assert.ok(until>0)
  const prefix=fresh.body.statements.slice(0,until).map(n=>n.getText(host)).join('\n')
  const historyEffect=exact(panel,n=>ts.isExpressionStatement(n)&&ts.isCallExpression(n.expression)&&n.expression.expression.getText(panel)==='useEffect'&&n.getText(panel).includes('type: "acp.sessions.list"')).getText(panel)
  const owned=manager.get(h.OWNED_THREAD.id),clicks=productionNavigationClicks(ts,repo)
  let state=agentReducer(initialState,{type:'SET_CONNECTION',state:'connected'}),opened=false,pendingClose=false,owner={current:null},active={current:null},navigationRememberedRef={current:null},deps=[],events=new Map(),wire=[],historyDeps,openCalls=0,hydrations=0,actions=[],surface
  const selection=[]
  const dispatch=a=>{actions.push(a);state=agentReducer(state,a);surface.setSelected(state.activeThreadId===owned.id);render()}
  const invoke=source=>vm.runInNewContext(`(${source})()`,{
    dispatch,thread:owned,
    threadHistoryRequestId:productionHistoryRequestId(ts,repo),
    setConversationsOpen:set=>surface.expand(set),
    onView:destination=>assert.equal(destination,'chat'),
    chrome:{runtime:{sendMessage:message=>selection.push(message)}},
    onNavigate(){if(deferClose)pendingClose=true;else surface.close()},
    focusComposer(){},
  })
  surface=projectSurface({alias:owned.alias,missing,disabled,listed:()=>state.threads.some(thread=>thread.id===owned.id),onRecent:()=>invoke(clicks.recent),onOwner:()=>invoke(clicks.owner)})
  const render=()=>{active.current=state.activeThreadId;navigationRememberedRef.current=state.navigationRemembered;effects.forEach((effect,i)=>compile('export function install(){'+effect+'}',{appState:state,activeCodingSession:selectCodingSession(state),codingPanelThreadRef:owner,setCodingPanelOpen:v=>{opened=v},setCodingPanelSeed(){},window:{addEventListener:(name,fn)=>events.set(name,fn),removeEventListener:name=>events.delete(name)},useEffect:(fn,next)=>{if(!deps[i]||next.some((v,j)=>!Object.is(v,deps[i][j]))){deps[i]=next;fn()}}}).install())}
  const isOpen=(appState=state)=>panelOpen.runInNewContext({codingPanelOpen:opened,codingPanelThreadRef:owner,appState})
  const consume=compile('export function consume(msg){switch(msg.type){'+threadClause+'}}',{dispatch,creatingBlankThreadRef:{current:false},activeThreadRef:active,navigationRememberedRef,decideActiveThreadList,chrome:{runtime:{sendMessage(){}}},generateShortId(){throw Error('NO_BLANK')}}).consume
  const hydrate=async()=>{assert.equal(hydrations++,0);const reply=await list({});assert.equal(reply.type,'thread.list');assert.equal(reply.list_scope,'active');consume(JSON.parse(JSON.stringify(reply)));render()}
  const evaluate=async expression=>vm.runInNewContext(expression,{document:surface.document,getComputedStyle:surface.getComputedStyle}),waitDOM=async expression=>{if(expression.includes('("home",')&&!state.threads.length)await hydrate();if(pendingClose&&expression.includes('("session",')){assert.equal(await evaluate(expression),false);pendingClose=false;surface.close()}let value=await evaluate(expression);if(value===false&&expression.includes('("recent",'))value=await evaluate(expression);assert.equal(value,true,'exact stock UI predicate must commit');return value}
  render();if(ready)await hydrate();if(restored){state=agentReducer(state,{type:'SET_ACTIVE_THREAD',threadId:owned.id});state=agentReducer(state,{type:'NAVIGATE',layer:'session',projectId:null});surface.setSelected(true);render()}
  const openCoding=()=>{openCalls++;events.get('cmspark:open-coding-handoff')({detail:undefined})}
  const select=async()=>{await waitDOM(h.seededThreadSelectionExpression('home'));await waitDOM(h.seededThreadSelectionExpression('recent'));await waitDOM(h.seededThreadSelectionExpression('ready'));await evaluate(h.seededThreadSelectionExpression('owner'));await waitDOM(h.seededThreadSelectionExpression('session'));openCoding()}
  const reload=()=>new vm.Script('(async()=>{'+prefix+'})()').runInNewContext({evaluate,waitDOM,seededThreadSelectionExpression:h.seededThreadSelectionExpression,openPanel:async()=>openCoding()})
  const readHistory=()=>compile('export function install(){'+historyEffect+'}',{open:isOpen(),threadId:state.activeThreadId,state,session:selectCodingSession(state),storeAcpEnabled:true,dispatch,crypto:{randomUUID:()=> 'owned-fresh'},chrome:{runtime:{sendMessage:(m,done)=>{wire.push(m);done()},lastError:undefined}},useEffect:(fn,next)=>{if(!historyDeps||next.some((v,i)=>!Object.is(v,historyDeps[i]))){historyDeps=next;fn()}}}).install()
  return {select,reload,render,hydrate,dispatch,readHistory,isOpen,wire,actions,selection,get state(){return state},get openCalls(){return openCalls},get hydrated(){return hydrations>0},get recentClicks(){return surface.recentClicks}}
}
test('the coding panel hides a stale owner before the thread-change effect runs',async()=>{
  const dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'owned-history732-before-effect-')))
  try {
    const f=await freshOwnerControl(dir,{ready:true})
    await f.select()
    assert.equal(f.isOpen(),true)
    assert.equal(f.isOpen({...f.state,activeThreadId:'other-owner'}),false)
    assert.equal(f.isOpen({...f.state,activeThreadId:null}),false)
    assert.equal(f.isOpen(),true)
  } finally {fs.rmSync(dir,{recursive:true,force:true})}
})
test('fresh document waits real selected owner before opening, with late hydration and delayed navigation close',async()=>{
  for(const variant of [{ready:false},{ready:true},{ready:false,deferClose:true}]){const dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'owned-history732-fresh-')));try{const f=await freshOwnerControl(dir,variant);await f.select();if(!f.hydrated)await f.hydrate();f.render();assert.equal(f.state.activeThreadId,'owned-history-732');assert.deepEqual(f.selection.map(message=>[message.type,message.threadId]),[['thread.select','owned-history-732']]);assert.equal(f.isOpen(),true);f.readHistory();assert.equal(f.wire.length,1);assert.equal(f.wire[0].thread_id,'owned-history-732')}finally{fs.rmSync(dir,{recursive:true,force:true})}}
})
test('fresh document missing or disabled owned navigation row cannot open or query another owner',async()=>{
  for(const mode of ['missing','disabled']){const dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'owned-history732-fresh-missing-')));try{const f=await freshOwnerControl(dir,{[mode]:true});await assert.rejects(f.select());assert.equal(f.openCalls,0);assert.equal(f.selection.length,0);f.readHistory();assert.equal(f.wire.length,0)}finally{fs.rmSync(dir,{recursive:true,force:true})}}
})
test('fresh document owner changes still close panel and refuse foreign history',async()=>{
  const dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'owned-history732-fresh-owner-')));try{const f=await freshOwnerControl(dir,{ready:true});await f.select();f.render();assert.equal(f.isOpen(),true);f.dispatch({type:'SET_ACTIVE_THREAD',threadId:'foreign'});f.render();assert.equal(f.isOpen(),false);f.readHistory();assert.equal(f.wire.length,0)}finally{fs.rmSync(dir,{recursive:true,force:true})}
})
test('reloaded fresh document observes the restored session and does not click recent or owner',async()=>{
  const dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'owned-history732-reload-')));try{const f=await freshOwnerControl(dir,{restored:true});await f.reload();assert.equal(f.recentClicks,0);assert.equal(f.state.activeThreadId,'owned-history-732');assert.equal(f.selection.length,0);assert.equal(f.isOpen(),true);f.readHistory();assert.equal(f.wire[0].thread_id,'owned-history-732')}finally{fs.rmSync(dir,{recursive:true,force:true})}
})

// Current single-business contract: source-extracted factory and real supplier lifecycle helpers.
function actualBusinessChildFactory(remaining=()=>100,source=fs.readFileSync(fileURLToPath(new URL('../accept-acp-history-hosted-732.mjs',import.meta.url)),'utf8')) {
  const begin=source.indexOf('  const child='),end=source.indexOf('\n  const connect=',begin)
  assert.ok(begin>0&&end>begin)
  const handles=[],states=new Map(),context={remaining,children:new Set(),supplierStates:states,observeSupplierChild,awaitSupplierChildClosed,fail(){throw Error('UNTRACKED_CHILD')},spawn(){const child=Object.assign(new EventEmitter(),{exitCode:null,signalCode:null});for(const key of ['stdout','stderr']){child[key]=new EventEmitter();child[key].resume=()=>{}}handles.push(child);return child}}
  const actual=vm.runInNewContext(`(()=>{${source.slice(begin,end)};return {child:supplierChild,waitChildClosed:joinSupplierChild}})()`,context)
  return {actual,handles,states}
}
test('actual supplier child close remains nonrejecting and waits both real EOF facts',async()=>{
  const s=actualBusinessChildFactory(),child=s.actual.child('inert',[],{});let closed=false,done=false
  child.closed.then(()=>{closed=true},()=>{throw Error('CLOSE_MUST_NOT_REJECT')})
  const pending=s.actual.waitChildClosed(child).then(()=>{done=true})
  child.emit('close',0,null);await child.closed;assert.equal(closed,true);await Promise.resolve();assert.equal(done,false)
  child.stdout.emit('end');await Promise.resolve();assert.equal(done,false)
  child.stderr.emit('end');await pending;assert.equal(done,true)
})
for(const kind of ['child-error','stdout-error','stderr-error'])test('actual supplier close rejects '+kind+' only when explicitly awaited',async()=>{
  const s=actualBusinessChildFactory(),child=s.actual.child('inert',[],{});let closeRejected=false
  child.closed.catch(()=>{closeRejected=true})
  if(kind==='child-error')child.emit('error',Error('PRIVATE'))
  else child[kind.startsWith('stdout')?'stdout':'stderr'].emit('error',Error('PRIVATE'))
  child.stdout.emit('end');child.stderr.emit('end');child.emit('close',0,null);await child.closed
  assert.equal(closeRejected,false);await assert.rejects(s.actual.waitChildClosed(child),{message:'PINNED_SUPPLIER_REFUSED'})
})
for(const missing of ['stdout','stderr'])test('actual supplier refuses missing '+missing+' EOF despite child.close',async()=>{
  const s=actualBusinessChildFactory(()=>1),child=s.actual.child('inert',[],{});child[missing==='stdout'?'stderr':'stdout'].emit('end');child.emit('close',0,null)
  await assert.rejects(s.actual.waitChildClosed(child),{message:'PINNED_SUPPLIER_REFUSED'})
})
test('actual same business browser supplies the exact version before target discovery',async()=>{
  const positive=await browserSegment();assert.equal(positive.startupError,false);assert.equal(positive.versionObserved,true);assert.equal(positive.browserCalls[0],'Browser.getVersion');assert.ok(positive.browserCalls.includes('Target.getTargets'))
  for(const mode of ['version','missingversion']){const r=await browserSegment(mode);assert.equal(r.startupError,true);assert.deepEqual(r.browserCalls,['Browser.getVersion']);assert.equal(r.receipt.passed,false)}
})
test('actual main keeps generic close paths and only joins supplier EOF in finally',()=>{
  const source=fs.readFileSync(fileURLToPath(new URL('../accept-acp-history-hosted-732.mjs',import.meta.url)),'utf8'),main=source.slice(source.indexOf('export async function main() {'),source.indexOf('\nlet directEntry=false'))
  for(const literal of ['await limit(prepared.closed,remaining());if(prepared.exitCode!==0)fail()', 'closed:async c=>{await limit(c.closed,remaining());await poll', 'await closeOwnedChild(daemon,remaining);const records=', 'for(const c of [...children].reverse())try{await closeOwnedChild(c,remaining);if(supplierStates.has(c))await joinSupplierChild(c)}catch{clean=false}'])assert.ok(main.includes(literal),literal)
  assert.equal(main.split("xvfb=supplierChild('/usr/bin/Xvfb'").length,2);assert.equal(main.split('chromium=supplierChild(binary,').length,2);assert.equal(main.includes('waitChildClosed(prepared)'),false)
  assert.ok(main.indexOf('displayProof=display?.snapshot()')<main.indexOf('for(const socket of observers)socket.terminate()'))
})
test('schema2 requires version, precleanup display and two distinct real observer close/EOF/error facts',()=>{
  const all=Object.fromEntries(Object.keys(finiteReceipt('COMPLETE',{}).checks).map(k=>[k,true])),facts=completeBusinessFacts(),r=finiteReceipt('COMPLETE',all,undefined,facts)
  assert.equal(r.schema,2);assert.equal(r.passed,true);assert.equal(r.supplier.versionObserved,true);assert.equal(r.supplier.childCount,2);assert.equal(r.supplier.display.state,'READY');assert.equal(r.supplier.display.closed,false);assert.ok(r.supplier.children.every(c=>c.closed&&c.stdoutEOF&&c.stderrEOF&&c.error===false));assert.ok(Buffer.byteLength(JSON.stringify(r))<=1536)
  for(const bad of [undefined,{}, {...facts,versionObserved:false},{...facts,browser:undefined},{...facts,browser:facts.xvfb},{...facts,display:{...facts.display,exitCode:undefined}},{...facts,display:{...facts.display,state:'PENDING'}}])assert.equal(finiteReceipt('COMPLETE',all,undefined,bad).passed,false)
  for(const role of ['xvfb','browser'])for(const patch of [{closed:false},{stdoutEOF:false},{stderrEOF:false},{error:true},{error:undefined}])assert.equal(finiteReceipt('COMPLETE',all,undefined,{...facts,[role]:{...facts[role],...patch}}).passed,false)
})
test('supplier attestation is closed and getter-safe with unknown facts never becoming pass',()=>{
  let reads=0;const facts={private:'SECRET'};Object.defineProperty(facts,'versionObserved',{get(){reads++;throw Error('SECRET')}})
  const r=businessSupplierProjection(facts);assert.equal(reads,0);assert.equal(r.passed,false);assert.equal(r.childCount,0);assert.equal(r.allClosed,false);assert.equal(r.bothEOF,false);assert.equal(r.childError,null);assert.equal(JSON.stringify(r).includes('SECRET'),false)
  const proxy=businessSupplierProjection(new Proxy({},{getOwnPropertyDescriptor(){throw Error('SECRET')}}));assert.equal(proxy.passed,false);assert.equal(proxy.childCount,0)
})

test('actual X server readiness is awaited before the prepared child, the extension copy and the daemon start',()=>{
  const source=hostedSource()
  const xvfb=source.indexOf("    stage='BROWSER';browserPhase='XVFB_REQUEST';"),awaited=source.indexOf("const screen=await limit(display.ready,Math.min(5000,remaining()))")
  const prepared=source.indexOf('const prepared=child('),copy=source.indexOf('fs.cpSync(built,extension'),daemon=source.indexOf("stage='DAEMON';await start()")
  assert.ok(xvfb>0&&awaited>xvfb,'the readiness wait must belong to the X server block')
  for(const [name,at] of [['prepared',prepared],['extension copy',copy],['daemon start',daemon]])assert.ok(at>awaited,name+' must run after the X server readiness wait')
  assert.equal(source.indexOf("stage='BROWSER';browserPhase='XVFB_REQUEST';",awaited+1),-1,'the X server block must exist once')
  // The fixed window is unchanged: 5s, or the remaining outer budget when smaller.
  assert.ok(source.includes('await limit(display.ready,Math.min(5000,remaining()))'))
})
test('the ACP preparation start is awaited before the measured X server spawn and its facts reach the receipt',()=>{
  const source=hostedSource()
  const warm=source.indexOf('xvfbWarm=await prepareXvfbWarm(')
  const measured=source.indexOf("xvfb=supplierChild('/usr/bin/Xvfb',")
  assert.ok(warm>0,'the preparation start must be awaited, never fire-and-forget')
  assert.ok(measured>warm,'the preparation start must precede the measured X server spawn')
  assert.equal(source.indexOf('prepareXvfbWarm(',warm+'xvfbWarm=await prepareXvfbWarm('.length),-1,'exactly one preparation start')
  assert.ok(source.includes("xvfbWarm=await prepareXvfbWarm({spawn,limit,once,env,stdio:['ignore','pipe','pipe','pipe'],timeout:Math.min(5000,remaining())})"))
  assert.ok(source.includes('finiteReceipt(stage,checks,browserStartup,supplierProof,panelStep,reconnectFailure,xvfbWarm)'))
  // The measured spawn must still be the only one that can produce the display.
  assert.equal(source.split("supplierChild('/usr/bin/Xvfb',").length-1,1)
  const receipt=finiteReceipt('BROWSER',{}, {browserPhase:'XVFB_REQUEST'},undefined,undefined,undefined,{settled:'TIMEOUT',state:'PENDING',ms:5000})
  assert.deepEqual(receipt.xvfbWarm,{settled:'TIMEOUT',ms:5000})
  for(const bad of [{settled:'PRIVATE',ms:1},{settled:'FRAME',ms:10001},{settled:'FRAME',ms:-1},{settled:'FRAME',ms:1.5},{settled:'FRAME',ms:'1'},null,undefined,{},new Proxy({},{getOwnPropertyDescriptor(){throw Error('PRIVATE')}})]){
    assert.equal(Object.hasOwn(finiteReceipt('BROWSER',{},undefined,undefined,undefined,undefined,bad),'xvfbWarm'),false,JSON.stringify(bad))
  }
})
test('reconnect receipt projection is closed, bounded and getter-safe within the 1536-byte receipt',()=>{
  assert.equal(typeof reconnectProjection,'function')
  const trace={step:'HEALTH',exit:1,signal:'NONE',stderr:'ADDR_IN_USE',stderrBytes:42,auth:'NONE',close:null,healthMs:5000,authMs:null,daemon:{pid:9876},raw:'PRIVATE_PATH'}
  assert.deepEqual(reconnectProjection(trace),{step:'HEALTH',exit:1,signal:'NONE',stderr:'ADDR_IN_USE',stderrBytes:42,auth:'NONE',close:null,healthMs:5000,authMs:null})
  let gets=0;const hostile={...trace};Object.defineProperty(hostile,'step',{get(){gets++;return'SECRET'}})
  assert.equal(reconnectProjection(hostile).step,null);assert.equal(gets,0);assert.equal(JSON.stringify(reconnectProjection(hostile)).includes('SECRET'),false)
  for(const patch of [{step:'PRIVATE'},{exit:2147483648},{signal:'SIGUSR1'},{stderr:'EADDRINUSE: /private'},{stderrBytes:65537},{auth:'ws://127.0.0.1'},{close:99999},{healthMs:10001},{healthMs:-1},{authMs:1.5},{authMs:'5000'}]){
    const projected=reconnectProjection({...trace,...patch}),json=JSON.stringify(projected)
    assert.equal(json.includes('PRIVATE'),false);assert.equal(json.includes('/private'),false);assert.equal(json.includes('127.0.0.1'),false)
  }
  const all=Object.fromEntries(Object.keys(finiteReceipt('COMPLETE',{}).checks).map(k=>[k,true]))
  const passed=finiteReceipt('COMPLETE',all,undefined,completeBusinessFacts(),'session')
  assert.equal(passed.passed,true);assert.equal(Object.hasOwn(passed,'reconnect'),false)
  const failed=finiteReceipt('RECONNECT',{durable:true,crashClosed:true,peerClosed:true},{browserPhase:'AUTH_DONE'},undefined,'session',trace)
  assert.equal(failed.passed,false);assert.deepEqual(failed.reconnect,{step:'HEALTH',exit:1,signal:'NONE',stderr:'ADDR_IN_USE',stderrBytes:42,auth:'NONE',close:null,healthMs:5000,authMs:null})
  assert.ok(Buffer.byteLength(JSON.stringify(failed))<=1536)
  // Worst case: full supplier block plus the widest fixed RECONNECT projection.
  const widest=finiteReceipt('RECONNECT',{durable:true,crashClosed:true,peerClosed:true,sameData:false},{browserPhase:'AUTH_DONE',browserPresent:true,browserExitCode:null,xvfbPresent:true,xvfbExitCode:null},
    {versionObserved:true,display:{state:'READY',bytes:2,eof:true,closed:false,exitCode:null,signal:'NONE'},xvfb:{closed:true,stdoutEOF:true,stderrEOF:true,error:false},browser:{closed:true,stdoutEOF:true,stderrEOF:true,error:false}},
    'session',{step:'AUTH_WAIT',exit:null,signal:'NONE',stderr:'OTHER',stderrBytes:65536,auth:'TIMEOUT',close:4999,healthMs:5000,authMs:5000})
  assert.ok(Buffer.byteLength(JSON.stringify(widest))<=1536)
  // The widest observed RECONNECT receipt is 1019 bytes: five bytes under the
  // original 1024 cap, which is why the bound is raised rather than left to luck.
  assert.ok(Buffer.byteLength(JSON.stringify(widest))>1000)
})

function ownedArrowSource(source, marker) {
  const at=source.indexOf(marker);assert.ok(at>0,marker)
  let depth=0
  for(let i=at+marker.length-1;i<source.length;i++){
    if(source[i]==='{')depth++
    else if(source[i]==='}'){depth--;if(depth===0)return source.slice(at+marker.indexOf(':')+1,i+1)}
  }
  throw Error('UNBALANCED_OWNED_ARROW')
}
async function actualReconnectSecond464(mode) {
  const source=hostedSource(),startBegin=source.indexOf('    const start=async()=>'),startEnd=source.indexOf("    stage='DAEMON';",startBegin)
  assert.ok(startBegin>0&&startEnd>startBegin)
  const second=ownedArrowSource(source,'second:async()=>{')
  const daemon=Object.assign(new EventEmitter(),{exitCode:null,signalCode:null,stderr:new EventEmitter(),kill(){}})
  const oldObserver=Object.assign(new EventEmitter(),{readyState:3,terminate(){}})
  let nextObserver
  const context={
    stage:'START',reconnectTrace:undefined,reconnectFailure:undefined,daemon,checks:{},BOUNDS,
    process:{execPath:'/usr/bin/node'},ROOT:'/owned',path,env:{CMSPARK_DATA_DIR:'/owned/data'},Buffer,
    child(){if(mode==='spawn-abort')throw Error('OWNED_ACCEPTANCE_REFUSED');return daemon},
    poll:async(fn)=>{const v=await fn();if(mode==='health-timeout'||!v)throw Error('OWNED_ACCEPTANCE_REFUSED');return v},
    health:async()=>mode!=='health-timeout',
    fail(){throw Error('OWNED_ACCEPTANCE_REFUSED')},
    privateRead:()=>mode==='secret-mismatch'?'DIFFERENT':'PUBLIC',secret:'PUBLIC',
    observer:oldObserver,
    auth(){
      if(mode==='auth-call-abort')return Promise.reject(Error('OWNED_ACCEPTANCE_REFUSED'))
      const s=Object.assign(new EventEmitter(),{readyState:1,terminate(){}});context.observer=s;nextObserver=s
      queueMicrotask(()=>{
        if(mode==='auth-close')s.emit('close',1006)
        else if(mode==='auth-error')s.emit('error',Error('PRIVATE_WS_ERROR'))
        else if(mode==='auth-timeout'){}
        else if(mode==='auth-timeout-after-challenge')s.emit('message',JSON.stringify({type:'auth.challenge',nonce:'public'}))
        else{s.emit('message',JSON.stringify({type:'auth.challenge',nonce:'public'}));s.emit('message',JSON.stringify({type:'auth.ok'}))}
      })
      // The real auth settles through its own bounded wait: only a completed
      // handshake resolves, every terminal transport state rejects.
      return mode==='ok'?Promise.resolve(true):new Promise((_,reject)=>queueMicrotask(()=>reject(Error('OWNED_TIMEOUT'))))
    },
  }
  let thrown=false
  try{await vm.runInNewContext(`(async()=>{${source.slice(startBegin,startEnd)}\nconst second=${second};await second()})()`,context)}catch{thrown=true}
  return {thrown,context,get trace(){return context.reconnectTrace},get checks(){return context.checks},get daemon(){return daemon},get nextObserver(){return nextObserver}}
}

test('actual RECONNECT second records secret, health and auth substeps while preserving original refusal',async()=>{
  for(const [mode,step,auth] of [
    ['secret-mismatch','SECRET','NONE'],
    ['spawn-abort','SPAWN','NONE'],
    ['health-timeout','HEALTH','NONE'],
    ['auth-call-abort','AUTH_CALL','NONE'],
    ['auth-close','AUTH_WAIT','CLOSE'],
    ['auth-error','AUTH_WAIT','ERROR'],
    ['auth-timeout','AUTH_WAIT','TIMEOUT'],
    ['auth-timeout-after-challenge','AUTH_WAIT','CHALLENGE'],
  ]){
    const r=await actualReconnectSecond464(mode)
    assert.equal(r.thrown,true,mode);assert.equal(r.trace.step,step,mode);assert.equal(r.trace.auth,auth,mode)
    assert.equal(r.checks.sameData,undefined,mode);assert.equal(r.context.stage,'RECONNECT',mode)
    if(mode==='auth-close')assert.equal(r.trace.close,1006)
    if(mode==='auth-call-abort')assert.equal(r.nextObserver,undefined,'an aborted call must not install an observer')
  }
  const ok=await actualReconnectSecond464('ok')
  assert.equal(ok.thrown,false);assert.equal(ok.checks.sameData,true);assert.equal(ok.trace.step,'DONE');assert.equal(ok.trace.auth,'OK')
  assert.ok(ok.nextObserver instanceof EventEmitter);assert.equal(ok.nextObserver.readyState,1)
})

test('actual RECONNECT start classifies only fixed daemon stderr markers and caps retained byte count',async()=>{
  const r=await actualReconnectSecond464('health-timeout')
  r.daemon.stderr.emit('data',Buffer.from('EADDRINUSE /private/path '+'x'.repeat(70000)))
  assert.equal(r.trace.stderr,'ADDR_IN_USE');assert.equal(r.trace.stderrBytes,65536)
  assert.equal(JSON.stringify(r.trace).includes('/private/path'),false)
  const other=await actualReconnectSecond464('health-timeout')
  other.daemon.stderr.emit('data',Buffer.from('PRIVATE_UNCLASSIFIED_BODY'))
  assert.equal(other.trace.stderr,'OTHER');assert.equal(JSON.stringify(other.trace).includes('PRIVATE_UNCLASSIFIED_BODY'),false)
})

test('actual main finally snapshots RECONNECT failure before cleanup signals can rewrite daemon exit',async()=>{
  const daemon={exitCode:null,signalCode:null}
  const s=actualFinally({
    stage:'RECONNECT',checks:{durable:true,crashClosed:true,peerClosed:true},children:new Set([daemon]),
    reconnectTrace:{step:'HEALTH',daemon,stderr:'NONE',stderrBytes:0,auth:'NONE',close:null,healthMs:null,authMs:null},
    closeOwnedChild:async c=>{c.exitCode=null;c.signalCode='SIGTERM'},
  })
  const r=await s.run()
  assert.deepEqual(JSON.parse(JSON.stringify(r.reconnectFailure)),{step:'HEALTH',exit:null,signal:'NONE',stderr:'NONE',stderrBytes:0,auth:'NONE',close:null,healthMs:null,authMs:null})
  assert.equal(daemon.signalCode,'SIGTERM')
})
