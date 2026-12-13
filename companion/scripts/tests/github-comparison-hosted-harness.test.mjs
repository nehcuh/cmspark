import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import { EventEmitter, once } from 'node:events'
import { BASE, HEAD, PAGE, BOUNDS, preflight, childEnvironment, chromeArgs, compareProduced, profileMarkers464, displayProbe464, receipt } from '../../../chrome-extension/scripts/accept-github-comparison-hosted.mjs'
import { PIN, SOURCE_PIN_SHA256, SUPPLIER_ROLLBACK_FAILED, observeDisplayReady } from '../../../chrome-extension/scripts/cft-linux-supplier-732.mjs'
const repo=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../../..')
const harness=fs.readFileSync(path.join(repo,'chrome-extension/scripts/accept-github-comparison-hosted.mjs'),'utf8')
const worker=fs.readFileSync(path.join(repo,'chrome-extension/scripts/fixtures/github-comparison-hosted-worker.ts'),'utf8')
const require=createRequire(path.join(repo,'companion/package.json'))
const ts=require('typescript')
const sample='diff --git a/hello.ts b/hello.ts\n--- a/hello.ts\n+++ b/hello.ts\n@@ -1 +1 @@\n-old\n+new\n'
const parse = text => text.split('\n') // Test seam exposes every line, not a canned success boolean.
test('actual main body refuses nonhosted context before any spawn/config/owned output',async()=>{
  let printed,spawned=0
  const forbidden=()=>{spawned++;throw Error('DENIED')}
  const body=harness.slice(harness.indexOf('async function stopped('),harness.indexOf("if(process.argv[1]"))
  const context={process:{env:{},platform:'linux'},BOUNDS,preflight,receipt,SOURCE_PIN_SHA256,clearTimeout,console:{log:x=>{printed=JSON.parse(x)}},spawn:forbidden,fs:{mkdtempSync:forbidden}}
  vm.createContext(context);vm.runInContext(body.replace('export async function','async function'),context)
  assert.equal(await context.main(),1);assert.equal(spawned,0)
  assert.equal(printed.stage,'PREFLIGHT');assert.equal(printed.browserAcceptance,'NOT_PASSED')
})
async function actualSupplyFailure464(rollback=false){
  const body=harness.slice(harness.indexOf('async function stopped('),harness.indexOf("if(process.argv[1]"))
  const calls=[];let printed
  const context={process:{env:{},platform:'linux',arch:'x64',versions:{node:'22.23.4'}},BOUNDS,path,Date,receipt,clearTimeout,SOURCE_PIN_SHA256,SUPPLIER_ROLLBACK_FAILED,
    childEnvironment(){calls.push('environment');return{HOME:'/owned/case/home',TMPDIR:'/owned/case/tmp',XDG_CONFIG_HOME:'/owned/case/config',XDG_CACHE_HOME:'/owned/case/cache',CMSPARK_DATA_DIR:'/owned/case/data'}},
    preflight(){calls.push('preflight');return'/owned'},fs:{mkdtempSync(prefix){calls.push('owned');assert.equal(prefix,'/owned/cmspark-github-464-');return'/owned/case'},chmodSync(){},mkdirSync(){},rmSync(root){calls.push('remove');assert.equal(root,'/owned/case')}},
    async supplyFixedCft(parent){calls.push('supply');assert.equal(parent,'/owned/case');throw Error(rollback?SUPPLIER_ROLLBACK_FAILED:'INERT_SUPPLY_REFUSED')},
    createRequire(){calls.push('import');throw Error('IMPORT_MUST_NOT_RUN')},console:{log(text){printed=JSON.parse(text)}},
    // The X server now starts before the supply; keep that ordered start inert.
    observeChromiumStartup464:()=>({track(){},step(){},snapshot(){return{step:'DISPLAY_READY',spawnError:false,exitObserved:false,exitCode:null,signal:'NONE',sandboxUnavailable:false,namespaceDenied:false,displayUnavailable:false,stderrTruncated:false,stderrRetainedBytes:0,devToolsListening:false,portFileRead:'NOT_ATTEMPTED',stderrSiteMask:0,stderrSeverityMask:0}}}),
    once:()=>new Promise(()=>{}),
    async prepareXvfbWarm(io){calls.push('xvfb-warmup');assert.equal(io.timeout,undefined);assert.deepEqual(Array.from(io.stdio),['ignore','ignore','pipe','pipe']);return{settled:'FRAME',state:'READY'}},
    spawn(){calls.push('xvfb');return{stdio:[null,null,null,{on(){}}]}},
    observeDisplayReady:()=>({ready:Promise.resolve(':27'),isLive:()=>true,snapshot:()=>({state:'READY',bytes:3,eof:false,closed:false,exitCode:null,signal:'NONE'})}),
    limit:async p=>p}
  vm.createContext(context);vm.runInContext(body.replace('export async function','async function'),context)
  return{code:await context.main(),calls,printed}
}
test('actual entry supplies the fixed browser before imports and starts no business timer on refusal',async()=>{
  const {code,calls,printed}=await actualSupplyFailure464()
  assert.equal(code,1);assert.deepEqual(calls,['preflight','owned','environment','xvfb-warmup','xvfb','supply','remove'],JSON.stringify(printed))
  assert.equal(printed.stage,'SUPPLY');assert.equal(printed.acceptanceOperation,'SUPPLY_FIXED_CFT');assert.equal(printed.passed,false);assert.equal(printed.cases,0)
  assert.equal(printed.sourcePinSHA256,SOURCE_PIN_SHA256);assert.equal(printed.cleanupError,undefined);assert.equal(JSON.stringify(printed).includes('INERT'),false)
  const supply=harness.indexOf('supplier=await supplyFixedCft(owned)'),deadline=harness.indexOf('deadline=Date.now()+BOUNDS.outer'),imports=harness.indexOf("const require=createRequire(path.join(REPO,'companion/package.json'))")
  assert.ok(supply>0&&supply<deadline&&deadline<imports)
  // The X server readiness deadline must precede every heavy harness write.
  const xvfbStage=harness.indexOf("    stage='XVFB'"),xvfbAwait=harness.indexOf("display=await limit(displayProof.ready,5000,'XVFB_START_TIMEOUT')"),bundle=harness.indexOf("    stage='BUNDLE'")
  assert.ok(xvfbStage>0&&xvfbStage<xvfbAwait&&xvfbAwait<supply&&supply<bundle,'Xvfb readiness must be awaited before the fixed supply, git fetch and bundle')
  assert.equal(harness.indexOf("    stage='XVFB';remaining()"),-1,'the readiness window must not depend on the post-supply business deadline')
})
test('actual rollback failure retains the owned parent and reports cleanup with the fixed pin',async()=>{
  const {code,calls,printed}=await actualSupplyFailure464(true)
  assert.equal(code,1);assert.deepEqual(calls,['preflight','owned','environment','xvfb-warmup','xvfb','supply'],JSON.stringify(printed))
  assert.equal(printed.stage,'CLEANUP');assert.equal(printed.acceptanceOperation,'SUPPLY_FIXED_CFT');assert.equal(printed.cleanupError,'SUPPLIER_ROLLBACK')
  assert.equal(printed.sourcePinSHA256,SOURCE_PIN_SHA256);assert.equal(printed.passed,false);assert.equal(printed.cases,0);assert.equal(JSON.stringify(printed).includes('INERT'),false)
})
test('hosted preflight requires exact OS, actual owned nonsymlink temp and UID',()=>{
  const env={GITHUB_ACTIONS:'true',RUNNER_OS:'Linux',RUNNER_ENVIRONMENT:'github-hosted',ImageOS:'ubuntu22',RUNNER_TEMP:'/owned'}
  const stat=()=>({isDirectory:()=>true,isSymbolicLink:()=>false,uid:42})
  assert.equal(preflight(env,'linux',stat,x=>x,42),'/owned')
  for(const patch of [{GITHUB_ACTIONS:'false'},{RUNNER_OS:'macOS'},{RUNNER_ENVIRONMENT:'self-hosted'},{RUNNER_ENVIRONMENT:undefined},{RUNNER_TEMP:'relative'}])assert.throws(()=>preflight({...env,...patch},'linux',stat,x=>x,42))
  assert.throws(()=>preflight(env,'darwin',stat,x=>x,42))
  assert.throws(()=>preflight(env,'linux',stat,x=>x,43))
  assert.throws(()=>preflight(env,'linux',stat,()=>'/foreign',42))
  assert.throws(()=>preflight(env,'linux',()=>({...stat(),isSymbolicLink:()=>true}),x=>x,42))
})
test('fresh child env excludes keys/providers/profiles and inherits only existing tracking',()=>{
  const env=childEnvironment('/owned',{API_KEY:'private-marker',HOME:'/foreign',DISPLAY:':99',RUNNER_TRACKING_ID:'opaque-tracking'},':12')
  assert.equal(env.RUNNER_TRACKING_ID,'opaque-tracking');assert.equal(env.DISPLAY,':12');assert.equal(env.HOME,'/owned/home')
  assert.equal(env.API_KEY,undefined);assert.equal(childEnvironment('/owned',{}).RUNNER_TRACKING_ID,undefined)
  assert.throws(()=>childEnvironment('/owned',{},':1;command'))
})
test('owned Chromium args keep sandbox, fresh profile and an isolated secret backend',()=>{
  const args=chromeArgs('/owned','/owned/extension')
  assert.ok(args.includes('--user-data-dir=/owned/profile'));assert.ok(args.includes('--remote-debugging-address=127.0.0.1'))
  assert.deepEqual(args.filter(x=>x.startsWith('--password-store=')),['--password-store=basic'])
  assert.equal(args.some(x=>/no-sandbox|disable-setuid|headless|\/foreign/.test(x)),false)
  assert.throws(()=>chromeArgs('/owned','/foreign/extension'))
  assert.deepEqual(BOUNDS,{navigation:60000,outer:120000})
})
test('immutable full40 public two-dot URL; merged commit replaces equivalent historical PRhead',()=>{
  assert.match(BASE,/^[a-f0-9]{40}$/);assert.match(HEAD,/^[a-f0-9]{40}$/)
  assert.equal(PAGE,`https://github.com/nehcuh/cmspark/compare/${BASE}..${HEAD}`)
  assert.equal(new URL(PAGE).search,'');assert.equal(new URL(PAGE).hash,'')
})
test('shallow hosted checkouts fetch only the two fixed public commits before deriving expectations',()=>{
  const fetch="git('fetch','--no-tags','--depth=1','origin',BASE,HEAD)"
  assert.ok(harness.includes(fetch))
  assert.ok(harness.indexOf(fetch)<harness.indexOf("git('rev-parse',BASE"))
})
test('Git expectation compares actual complete lines plus hunk coordinates, not aggregate counts',()=>{
  const value={repository:'https://github.com/nehcuh/cmspark',base:BASE,head:HEAD,file_count:4,additions:33,deletions:4,diff_text:sample}
  compareProduced(value,sample,parse)
  for(const diff_text of [sample.replace('+new','+lie'),sample.replace('@@ -1 +1','@@ -2 +1'),sample+'+cut\n'])assert.throws(()=>compareProduced({...value,diff_text},sample,parse))
  assert.throws(()=>compareProduced({...value,base:'f'.repeat(40)},sample,parse))
  assert.throws(()=>compareProduced({...value,file_count:3},sample,parse))
})
test('finite receipt refuses arbitrary errors/secrets/objects and does not grant readiness',()=>{
  const r=receipt('POSITIVE',false,1,{error:'private-marker',RUNNER_TRACKING_ID:'opaque',node:'22.23.2',source:'a'.repeat(40),image:'private\nvalue',chromium:{value:'secret'}})
  assert.equal(r.reviewReady,false);assert.equal(r.fullStartServer,false);assert.equal(r.node,'22.23.2')
  assert.equal(JSON.stringify(r).includes('private'),false);assert.equal(JSON.stringify(r).includes('opaque'),false)
  assert.throws(()=>receipt('arbitrary-error',false,0));assert.throws(()=>receipt('AUTH',false,NaN))
})
test('owned startup profile observation emits only fixed marker and error bits',()=>{
  const present=new Set(['profile','profile/Local State','profile/Default','profile/SingletonSocket']),errors=new Set(['profile/Default/Preferences','profile/SingletonCookie']),links=new Set(['profile/First Run','profile/SingletonLock']),calls=[]
  const observed=profileMarkers464('/owned',file=>{
    const relative=file.slice('/owned/'.length);calls.push(relative)
    if(errors.has(relative))throw Error('private-io-error')
    if(!present.has(relative)&&!links.has(relative))throw Error('private-absent')
    return {isSymbolicLink:()=>links.has(relative)}
  })
  assert.deepEqual(observed,{profileMarkerMask:103,profileMarkerErrorMask:152})
  assert.deepEqual(calls,['profile','profile/Local State','profile/Default','profile/Default/Preferences','profile/First Run','profile/SingletonLock','profile/SingletonSocket','profile/SingletonCookie'])
  assert.throws(()=>profileMarkers464('relative',()=>{throw Error('private-must-not-read')}))
  const r=receipt('CHROMIUM',false,0,observed);assert.equal(r.profileMarkerMask,103);assert.equal(r.profileMarkerErrorMask,152)
  assert.equal(r.passed,false);assert.equal(JSON.stringify(r).includes('private'),false)
  for(const key of ['profileMarkerMask','profileMarkerErrorMask'])for(const value of [-1,256,NaN,'private-marker'])assert.equal(receipt('CHROMIUM',false,0,{[key]:value})[key],undefined)
})
test('failed startup display probe emits only a fixed result without output or error bodies',()=>{
  let actual
  const accepted=displayProbe464(':12',2000,(binary,args,options)=>{actual={binary,args,options};return 'private-display-contents'})
  assert.equal(accepted,'ACCEPTED');assert.equal(actual.binary,'/usr/bin/xdpyinfo');assert.deepEqual(actual.args,['-display',':12'])
  assert.equal(actual.options.timeout,2000);assert.deepEqual(actual.options.env,{PATH:'/usr/bin:/bin',DISPLAY:':12',LANG:'C.UTF-8',TZ:'UTC'});assert.deepEqual(actual.options.stdio,['ignore','ignore','ignore'])
  assert.equal(displayProbe464(':12',2000,()=>{throw Object.assign(Error('private-missing'),{code:'ENOENT'})}),'MISSING')
  assert.equal(displayProbe464(':12',2000,()=>{throw Error('private-refused')}),'REFUSED')
  for(const display of [':1;command','private-marker',':123456'])assert.throws(()=>displayProbe464(display))
  for(const ms of [0,-1,2001,1.5,NaN])assert.throws(()=>displayProbe464(':12',ms))
  assert.equal(receipt('CHROMIUM',false,0,{displayProbe:accepted}).displayProbe,'ACCEPTED')
  assert.equal(receipt('CHROMIUM',false,0,{displayProbe:'private-marker'}).displayProbe,undefined)
})
function actualWorker(){
  const effects={execute:0,send:[],configured:0,created:0}
  class BrowserBridge{async execute(name,params){effects.execute++;return {success:true,data:{public:true}}}}
  class WSClient{constructor(o){effects.options=o}setSecret(){effects.configured++}send(m){effects.send.push(m)}}
  const source=worker.replace(/^import .+$/gm,'')
  const js=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None},reportDiagnostics:true})
  assert.equal(js.diagnostics.length,0)
  const ctx={BrowserBridge,PageSanitizer:class{},WSClient,chrome:{runtime:{onInstalled:{addListener(){}}},debugger:{async getTargets(){return[{id:'ACTUAL-OWNED',type:'page',tabId:41},{id:'FOREIGN',type:'page',tabId:42}]}},tabs:{async create(options){effects.created++;assert.equal(options.url,'about:blank');return{id:41}}}}}
  vm.createContext(ctx);vm.runInContext(js.outputText,ctx)
  return {api:ctx.cmspark464,effects}
}
test('actual worker body uses only owned tab get_page_text and actual result handler',async()=>{
  const {api,effects}=actualWorker();assert.equal(await api.createTab(),41);assert.equal(await api.pageTarget(),'ACTUAL-OWNED')
  assert.equal(api.configure(23401,'a'.repeat(64)),true);assert.equal(effects.configured,1)
  for(const m of [{type:'tool.execute',tool_name:'evaluate',tool_call_id:'owned464-1',params:{tabId:41}},
    {type:'tool.execute',tool_name:'get_page_text',tool_call_id:'owned464-1',params:{tabId:42}},
    {type:'tool.execute',tool_name:'get_page_text',tool_call_id:'owned464-1',params:{tabId:41,code:'bad'}},
    {type:'tool.execute',tool_name:'get_page_text',tool_call_id:'foreign',params:{tabId:41}}])await effects.options.onMessage(m)
  assert.equal(effects.execute,0)
  await effects.options.onMessage({type:'tool.execute',tool_name:'get_page_text',tool_call_id:'owned464-1',params:{tabId:41}})
  assert.equal(effects.execute,1);assert.equal(effects.send[0].type,'tool.result');assert.equal(effects.send[0].result.data.public,true)
  assert.throws(()=>api.configure(23401,'a'.repeat(64)));await assert.rejects(()=>api.createTab())
})
test('worker imports production implementations; workflow discovers CPU and hosted gates',()=>{
  for(const text of ['../../src/background/browser-bridge','../../src/background/page-sanitizer','../../src/background/ws-client'])assert.ok(worker.includes(text))
  const ci=fs.readFileSync(path.join(repo,'.github/workflows/ci.yml'),'utf8')
  assert.ok(ci.includes('node --test companion/scripts/tests/github-comparison-hosted-harness.test.mjs'))
  assert.ok(ci.includes('node chrome-extension/scripts/accept-github-comparison-hosted.mjs'))
  const acceptance=ci.slice(ci.indexOf('  github-comparison-acceptance:'))
  assert.ok(acceptance.indexOf('name: Build companion')<acceptance.indexOf('node --test companion/scripts/tests/github-comparison-hosted-harness.test.mjs'))
  assert.equal(/continue-on-error:/.test(ci.slice(ci.indexOf('name: Hosted GitHub comparison acceptance'),ci.indexOf('name: Hosted GitHub comparison acceptance')+300)),false)
  assert.ok(harness.indexOf('Object.assign(process.env,env)')<harness.indexOf("require(path.join(REPO,'companion/dist/ws-auth.js'))"))
})

test('actual preflight rejects self-hosted runner even with valid Linux owned temp',()=>{
  assert.throws(()=>preflight({GITHUB_ACTIONS:'true',RUNNER_OS:'Linux',RUNNER_ENVIRONMENT:'self-hosted',RUNNER_TEMP:'/owned'},'linux',()=>({isDirectory:()=>true,isSymbolicLink:()=>false,uid:42}),x=>x,42))
})

// Actual cleanup body/receipt tail with inert clock/resources. No browser or IO.
function actualCleanup464({closeMs=1,pendingBuild=false,disposeFails=false,removeError=false}={}){
 const start=harness.indexOf('  finally {',harness.indexOf('export async function main()')),end=harness.indexOf('\n}',start)
 assert.ok(start>0&&end>start)
 const actual=harness.slice(start+'  finally {'.length,end),bodyEnd=actual.indexOf('\n  }\n  const out=');assert.ok(bodyEnd>0)
 const receipts=harness.slice(harness.indexOf('const STAGES ='),harness.indexOf('\nfunction deferred()')).replace('export function','function')
 const helperStart=harness.indexOf('function cleanupRemaining('),helpers=helperStart<0?'':harness.slice(helperStart,harness.indexOf('export async function main()'))
 let now=119000,printed,deleted=false,timerCleared=false,closeBudget,clearedAtClose,resolveBuild,disposals=0
 const buildTask=pendingBuild?new Promise(r=>{resolveBuild=r}):undefined
 const browser={async call(method,params,ms){assert.equal(method,'Browser.close');closeBudget=ms;clearedAtClose=timerCleared;now+=closeMs;if(closeMs===60000)throw Error('INERT_CLOSE_TIMEOUT')},abort(){}}
 const c={Set,JSON,Error,Date:{now:()=>now},stage:'COMPLETE',cases:11,owned:'/OWNED_INERT',chromium:undefined,xvfb:undefined,server:undefined,browser,
  esbuild:{stop(){}},buildTask,buildSettled:!pendingBuild,forward:undefined,expired:false,profileRead:true,runtime:{},cleanupOkay:true,deadline:120000,timer:{},sockets:new Set(),active:new Set([browser]),
  supplier:{dispose(){disposals++;if(disposeFails)throw Error('INERT_DISPOSE_REFUSED')}},
  clearTimeout(){timerCleared=true},fs:{rmSync(){deleted=true;if(removeError)throw Error('private-remove')}},stopped:async()=>{},limit(p,ms){if(p===buildTask)return Promise.reject(Error('INERT_BUILD_UNSETTLED'));return p},refusal(){throw Error('INERT_REFUSAL')},console:{log(s){printed=JSON.parse(s)}}}
 vm.createContext(c);const task=vm.runInContext(receipts+'\n'+helpers+'\nasync function actualCleanup(){'+actual.slice(0,bodyEnd)+actual.slice(bodyEnd+'\n  }'.length)+'}\nactualCleanup()',c)
 return {async finish(){const code=await task;return{code,receipt:printed,deleted,now,closeBudget,clearedAtClose,disposals}},async lateBuild(){resolveBuild?.();await Promise.resolve();return deleted}}
}
test('actual finally keeps absolute deadline armed and cannot pass after a late Browser.close',async()=>{
 const fast=await actualCleanup464().finish();assert.equal(fast.receipt.passed,true);assert.equal(fast.deleted,true);assert.equal(fast.disposals,1)
 const late=await actualCleanup464({closeMs:60000}).finish();assert.equal(late.receipt.passed,false);assert.equal(late.receipt.stage,'CLEANUP');assert.equal(late.receipt.cleanupError,'DEADLINE');assert.equal(late.deleted,false)
 assert.equal(late.clearedAtClose,false);assert.ok(late.closeBudget>0&&late.closeBudget<=1000);assert.equal(late.disposals,0)
})
test('actual finally disposes the fixed bundle before deleting its parent and retains it on refusal',async()=>{
 const refused=await actualCleanup464({disposeFails:true}).finish();assert.equal(refused.receipt.passed,false);assert.equal(refused.receipt.stage,'CLEANUP');assert.equal(refused.receipt.cleanupError,'SUPPLIER_DISPOSE')
 assert.equal(refused.disposals,1);assert.equal(refused.deleted,false);assert.equal(refused.code,1)
})
test('actual cleanup reports a directory removal failure without private error bodies',async()=>{
 const failed=await actualCleanup464({removeError:true}).finish()
 assert.equal(failed.receipt.passed,false);assert.equal(failed.receipt.stage,'CLEANUP');assert.equal(failed.receipt.cleanupError,'DIRECTORY_REMOVE')
 assert.equal(failed.deleted,true);assert.equal(JSON.stringify(failed.receipt).includes('private-remove'),false)
})
test('cleanup receipt admits only fixed error codes without invoking hostile accessors',()=>{
 for(const cleanupError of ['FORWARD_REJECT','ESBUILD_STOP','BUILD_SETTLE','BUILD_UNSETTLED','SOCKET_TERMINATE','SERVER_CLOSE','CLIENT_ABORT','CHILD_CLOSE','SUPPLIER_ROLLBACK','SUPPLIER_DISPOSE','DIRECTORY_REMOVE','DEADLINE'])assert.equal(receipt('CLEANUP',false,11,{cleanupError}).cleanupError,cleanupError)
 for(const cleanupError of ['PRIVATE',null,1,undefined])assert.equal(receipt('CLEANUP',false,11,{cleanupError}).cleanupError,undefined)
 let getters=0;const fake=Object.defineProperty({},'cleanupError',{get(){getters++;return'DEADLINE'}})
 assert.equal(receipt('CLEANUP',false,11,fake).cleanupError,undefined);assert.equal(getters,0)
})
test('actual CDP call uses supplied remaining budget and abort settles pending without waiting60s',async()=>{
 const code=harness.slice(harness.indexOf('class CDP {'),harness.indexOf('async function stopped('))
 let budget,terminated=0,events={},send=0
 const c={Map,Error,BOUNDS,limit(p,ms){budget=ms;return p},once(){throw Error('UNUSED')},WebSocket:class{},refusal(){throw Error('REFUSED')}}
 vm.createContext(c);vm.runInContext(harness.slice(harness.indexOf('function deferred()'),harness.indexOf('function limit('))+code+'\nthis.CDP=CDP',c)
 const socket={on(name,f){events[name]=f},send(){send++},close(){},terminate(){terminated++}},client=new c.CDP(socket)
 const promise=client.call('Browser.close',{},1000);assert.equal(send,1);assert.equal(budget,1000)
 assert.equal(typeof client.abort,'function');client.abort();await assert.rejects(promise);assert.equal(client.pending.size,0);assert.equal(terminated,1)
})
test('actual cleanup retains owned directory until build settles and a late promise cannot delete it',async()=>{
 const run=actualCleanup464({pendingBuild:true}),out=await run.finish();assert.equal(out.receipt.passed,false);assert.equal(out.deleted,false)
 assert.equal(await run.lateBuild(),false)
})


test('actual hosted path declarations bind imports and Git to this checkout',()=>{
  const actualURL=new URL('../../../chrome-extension/scripts/accept-github-comparison-hosted.mjs',import.meta.url).href
  const start=harness.indexOf('const HERE ='), end=harness.indexOf('const hash =',start)
  assert.ok(start>=0&&end>start)
  const actual=vm.runInNewContext(harness.slice(start,end).replaceAll('import.meta.url','actualURL')+'\n;({REPO})',{path,fileURLToPath,actualURL})
  assert.equal(actual.REPO,repo)
  assert.equal(fs.existsSync(path.join(actual.REPO,'companion/package.json')),true)
})

function actualStartupObserver464() {
  const start=harness.indexOf('export function observeChromiumStartup464()'),end=harness.indexOf('\nclass CDP {',start)
  assert.ok(start>=0&&end>start,'actual startup observation producer is present')
  const c={Buffer,Set,Error,Object,Number};vm.createContext(c)
  vm.runInContext(harness.slice(start,end).replace('export function','function')+'\nthis.observe=observeChromiumStartup464',c)
  return c.observe()
}
test('actual startup producer classifies split sandbox stderr without publishing body or cleanup exit',()=>{
  const observer=actualStartupObserver464(),child=new EventEmitter();child.stderr=new EventEmitter()
  observer.track(child);observer.step('PORT_FILE')
  child.stderr.emit('data',Buffer.from('private-owned-path No usable sand'))
  child.stderr.emit('data',Buffer.from('box! Failed to move to new namespace'))
  child.emit('exit',1,null)
  const snapshot=observer.snapshot();child.emit('exit',null,'SIGTERM')
  assert.equal(snapshot.sandboxUnavailable,true);assert.equal(snapshot.namespaceDenied,true)
  assert.equal(snapshot.exitCode,1);assert.equal(snapshot.signal,'NONE');assert.equal(snapshot.step,'PORT_FILE')
  assert.equal(JSON.stringify(snapshot).includes('private-owned-path'),false)
  const r=receipt('CHROMIUM',false,0,{chromiumStartup:snapshot})
  assert.equal(r.passed,false);assert.equal(r.chromiumStartup.exitCode,1)
})
test('startup pipe continues draining after memory cap and reports only finite categories',()=>{
  const observer=actualStartupObserver464(),child=new EventEmitter();child.stderr=new EventEmitter();observer.track(child)
  for(let i=0;i<64;i++)child.stderr.emit('data',Buffer.from('private-marker'.repeat(1024)))
  child.stderr.emit('data',Buffer.from('No usable sandbox!'))
  child.emit('error',new Error('private-error'));child.emit('exit',null,'UNRECOGNIZED_SIGNAL')
  const s=observer.snapshot();assert.equal(s.stderrTruncated,true);assert.equal(s.sandboxUnavailable,false)
  assert.equal(s.spawnError,true);assert.equal(s.signal,'OTHER');assert.equal(JSON.stringify(s).includes('private'),false)
  assert.throws(()=>observer.step('private-step'))
  let getters=0
  const fake=Object.defineProperty({},'step',{get(){getters++;return 'CONNECTED'}})
  assert.equal(receipt('CHROMIUM',false,0,{chromiumStartup:fake}).chromiumStartup,undefined)
  assert.equal(getters,0)
})
async function actualChromiumPhase464({fail=false,expired=false,product=`Chrome/${PIN.version}`,supplierFails=false}={}) {
  const observer=actualStartupObserver464(),child=new EventEmitter();child.stderr=new EventEmitter()
  const start=harness.indexOf("    stage='CHROMIUM'"),end=harness.indexOf("    stage='WORKER'",start)
  assert.ok(start>0&&end>start)
  let calls=0,port=false,probeCalls=0,expiredNow=false,supplierChecks=0,versionChecks=0
  const c={stage:'CHROMIUM',chromiumStartup:undefined,xvfbStartup:undefined,xvfb:undefined,displayProof:undefined,xvfbSpawnedAt:undefined,observeXvfbWait464,Date,observeChromiumStartup464:()=>observer,chromium:undefined,browser:undefined,portText:undefined,parts:undefined,PIN,
    path,refusal(){throw Error('REFUSED')},execFileSync(binary){assert.equal(binary,'/owned/fixed/chrome');return`Google Chrome for Testing ${PIN.version}`},runtime:{},remaining(){if(expiredNow)throw Error('OUTER_TIMEOUT');return 10000},owned:'/owned',extension:'/owned/extension',env:{},display:':1',chromeArgs,childEnvironment,
    supplier:{binary:'/owned/fixed/chrome',check(remaining){supplierChecks++;assert.equal(remaining,c.remaining);if(supplierFails)throw Error('INERT_PIN_REFUSED')}},
    profileMarkers464:()=>({profileMarkerMask:19,profileMarkerErrorMask:4}),displayProbe464:()=>{probeCalls++;return'ACCEPTED'},
    spawn(binary,args,options){calls++;assert.equal(binary,'/owned/fixed/chrome');assert.equal(options.stdio[2],'pipe');return child},
    async waitForFile(){port=true;if(fail){if(expired)expiredNow=true;child.stderr.emit('data',Buffer.from('Missing X server or $DISPLAY private-marker'));child.emit('exit',1,null);throw Error('STARTUP_FILE_MISSING')}return'12345\n/devtools/browser/a-b-c\n'},
    CDP:{async connect(){return{async call(method,params,ms){versionChecks++;assert.equal(method,'Browser.getVersion');assert.equal(ms,5000);return{product}}}}},WebSocket:class{},active:new Set()}
  vm.createContext(c)
  const catchStart=harness.indexOf('  } catch { /* Nothing from an untrusted page/transport exception'),catchEnd=harness.indexOf('\n  finally {',catchStart)
  assert.ok(catchStart>0&&catchEnd>catchStart)
  const actualCatch=harness.slice(catchStart,catchEnd)
  let thrown
  try{await vm.runInContext('async function phase(){try{'+harness.slice(start,end)+actualCatch+'}\nphase()',c)}catch(error){thrown=error}
  child.emit('exit',null,'SIGTERM')
  assert.equal(calls,supplierFails?0:1);assert.equal(port,!supplierFails)
  const out=receipt('CHROMIUM',false,0,c.runtime)
  return {out,thrown,probeCalls,supplierChecks,versionChecks}
}
test('actual main Chromium failure snapshots before finally without changing launch or pass policy',async()=>{
  const {out:r,supplierChecks,versionChecks}=await actualChromiumPhase464({fail:true})
  assert.equal(r.passed,false);assert.equal(r.cases,0);assert.equal(r.chromiumStartup.step,'PORT_FILE')
  assert.equal(r.chromiumStartup.displayUnavailable,true);assert.equal(r.chromiumStartup.exitCode,1);assert.equal(r.chromiumStartup.signal,'NONE')
  assert.equal(r.profileMarkerMask,19);assert.equal(r.profileMarkerErrorMask,4);assert.equal(r.displayProbe,'ACCEPTED')
  assert.equal(JSON.stringify(r).includes('private-marker'),false);assert.equal(supplierChecks,1);assert.equal(versionChecks,0)
})
test('expired outer budget skips the display probe and preserves startup evidence without throwing past catch',async()=>{
  const {out,thrown,probeCalls}=await actualChromiumPhase464({fail:true,expired:true})
  assert.equal(thrown,undefined);assert.equal(probeCalls,0)
  assert.equal(out.displayProbe,undefined);assert.equal(out.chromiumStartup.step,'PORT_FILE')
  assert.equal(out.profileMarkerMask,19);assert.equal(out.profileMarkerErrorMask,4)
})
test('actual main CDP-ready phase verifies the exact pinned product without claiming acceptance passed',async()=>{
  const {out:r,supplierChecks,versionChecks}=await actualChromiumPhase464()
  assert.equal(r.chromiumStartup.step,'CONNECTED');assert.equal(r.passed,false);assert.equal(r.chromiumStartup.exitObserved,false)
  assert.equal(supplierChecks,1);assert.equal(versionChecks,1)
})
test('actual connected browser with a different product never reaches WORKER',async()=>{
  const {out,versionChecks}=await actualChromiumPhase464({product:'Chromium 158.0.8127.0'})
  assert.equal(out.passed,false);assert.equal(out.cases,0);assert.equal(out.chromiumStartup.step,'CDP_CONNECT')
  assert.equal(out.acceptanceOperation,'CHROMIUM_IDENTITY');assert.equal(versionChecks,1)
})
test('actual browser startup rechecks the fixed artifact before any spawn',async()=>{
  const {out,supplierChecks,versionChecks}=await actualChromiumPhase464({supplierFails:true})
  assert.equal(out.passed,false);assert.equal(out.chromiumStartup.step,'SPAWN');assert.equal(out.acceptanceOperation,'CHROMIUM_IDENTITY')
  assert.equal(supplierChecks,1);assert.equal(versionChecks,0)
})
async function actualStartupFailureEntry464(mode){
  const chromiumObserver=actualStartupObserver464(),xvfbObserver=actualStartupObserver464()
  chromiumObserver.step('PORT_FILE');xvfbObserver.step('DISPLAY_READY')
  const ca=harness.indexOf('  } catch { /* Nothing from an untrusted page/transport exception'),cb=harness.indexOf('\n  finally {',ca),actualCatch=harness.slice(ca,cb)
  const a=harness.indexOf('  finally {',harness.indexOf('export async function main()')),tail=harness.slice(a,harness.indexOf('\n}\nif(process.argv',a))
  const helpers=harness.slice(harness.indexOf('function cleanupRemaining('),harness.indexOf('async function stopped('))
  const outputs=[],budgets=[];let probes=0,stops=0,deleted=0,cleared=0
  const c={stage:'CHROMIUM',cases:0,runtime:{},operation:'CHROMIUM_PORT',owned:'/INERT_ONLY',display:':1',displayProof:undefined,chromiumStartup:chromiumObserver,xvfbStartup:xvfbObserver,xvfbSpawnedAt:undefined,observeXvfbWait464,
   profileMarkers464:()=>({profileMarkerMask:19,profileMarkerErrorMask:4}),remaining(){if(mode==='expired')throw Error('OUTER_TIMEOUT');return 5000},displayProbe464(display,budget){budgets.push(budget);probes++;return mode==='refused'?'REFUSED':'ACCEPTED'},
   profileRead:false,cleanupOkay:true,supplier:undefined,forward:undefined,esbuild:undefined,buildTask:undefined,buildSettled:true,server:undefined,browser:undefined,chromium:undefined,xvfb:undefined,sockets:new Set(),active:new Set(),deadline:mode==='expired'?1000:120000,expired:mode==='expired',timer:{},Date:{now:()=>1000},fs:{rmSync(){deleted++}},clearTimeout(){cleared++},refusal(){throw Error('INERT_DEADLINE')},stopped:async()=>{stops++},console:{log(text){outputs.push(JSON.parse(text))}}}
  vm.createContext(c);vm.runInContext(harness.slice(harness.indexOf('const STAGES ='),harness.indexOf('\nfunction deferred()')).replace('export function','function'),c)
  const code=await vm.runInContext(helpers+'\nasync function actual(){try{throw Error("STARTUP_FILE_MISSING")'+actualCatch+'\n'+tail+'};actual()',c)
  return{outputs,code,probes,stops,deleted,cleared,budgets}
}
test('actual startup failure entry always emits one bounded receipt with both startup snapshots',async()=>{
  for(const [mode,stage,probe]of [['available','CHROMIUM','ACCEPTED'],['expired','CLEANUP',undefined],['refused','CHROMIUM','REFUSED']]){
   const r=await actualStartupFailureEntry464(mode);assert.equal(r.code,1);assert.equal(r.outputs.length,1)
   const out=r.outputs[0];assert.equal(out.stage,stage);assert.equal(out.passed,false);assert.equal(out.cases,0);assert.equal(out.acceptanceOperation,'CHROMIUM_PORT')
   assert.equal(out.chromiumStartup.step,'PORT_FILE');assert.equal(out.xvfbStartup.step,'DISPLAY_READY');assert.equal(out.profileMarkerMask,19);assert.equal(out.profileMarkerErrorMask,4)
   assert.equal(out.displayProbe,probe);assert.equal(out.cleanupError,mode==='expired'?'DEADLINE':undefined);assert.equal(r.probes,mode==='expired'?0:1);assert.deepEqual(r.budgets,mode==='expired'?[]:[2000])
   assert.equal(r.stops,2);assert.equal(r.cleared,1);assert.equal(r.deleted,mode==='expired'?0:1);assert.equal(JSON.stringify(out).includes('OUTER_TIMEOUT'),false)
  }
})

test('hosted acceptance uses an isolated Ubuntu22 job without changing existing native OS selections or sandbox flags',()=>{
 const ci=fs.readFileSync(path.join(repo,'.github/workflows/ci.yml'),'utf8')
 const build=ci.slice(ci.indexOf('\n  build:'),ci.indexOf('\n  smoke-os:'))
 assert.match(build,/build:\r?\n    runs-on: ubuntu-latest/)
 assert.equal(build.includes('Hosted GitHub comparison acceptance'),false)
 assert.match(ci,/github-comparison-acceptance:\r?\n    name: Hosted GitHub comparison acceptance \(#464\)\r?\n    runs-on: ubuntu-22\.04/)
 for(const os of ['ubuntu-latest','macos-latest','windows-latest'])assert.ok(ci.includes(`- os: ${os}`),os)
 const helper=(harness.match(/installedSandboxHelper464/g)||[]).length;assert.equal(helper,0)
 assert.equal(harness.includes('CHROME_DEVEL_SANDBOX'),false)
 assert.equal(/no-sandbox|disable-setuid-sandbox|apparmor_restrict|sysctl|sudo /.test(harness),false)
})
test('actual preflight rejects other or unreported images despite hosted Linux admission',()=>{
 const env={GITHUB_ACTIONS:'true',RUNNER_OS:'Linux',RUNNER_ENVIRONMENT:'github-hosted',ImageOS:'ubuntu22',RUNNER_TEMP:'/owned'}
 const stat=()=>({isDirectory:()=>true,isSymbolicLink:()=>false,uid:42})
 assert.equal(preflight(env,'linux',stat,x=>x,42),'/owned')
 for(const ImageOS of [undefined,'ubuntu24','ubuntu26','ubuntu-22.04','private-marker'])assert.throws(()=>preflight({...env,ImageOS},'linux',stat,x=>x,42))
 assert.equal(childEnvironment('/owned',{CHROME_DEVEL_SANDBOX:'/foreign'}).CHROME_DEVEL_SANDBOX,undefined)
})


test('startup retains only capped byte count and a DevTools-listening boolean',()=>{
 const observer=actualStartupObserver464(),child=new EventEmitter();child.stderr=new EventEmitter();observer.track(child)
 child.stderr.emit('data',Buffer.from('private-owned-path DevTools list'))
 child.stderr.emit('data',Buffer.from('ening on ws://127.0.0.1:1234/private-session'))
 observer.portFile('ENOENT');const before=observer.snapshot()
 assert.equal(before.stderrRetainedBytes,76);assert.equal(before.devToolsListening,true);assert.equal(before.portFileRead,'ENOENT')
 child.stderr.emit('data',Buffer.alloc(9000,120));const capped=observer.snapshot();assert.equal(capped.stderrRetainedBytes,8192);assert.equal(capped.stderrTruncated,true)
 const r=receipt('CHROMIUM',false,0,{chromiumStartup:before});assert.equal(r.chromiumStartup.portFileRead,'ENOENT');assert.equal(r.chromiumStartup.devToolsListening,true)
 assert.equal(/private|1234|127\.0\.0\.1/.test(JSON.stringify(r)),false)
 for(const stderrRetainedBytes of [-1,8193,NaN,'private-marker'])assert.equal(receipt('CHROMIUM',false,0,{chromiumStartup:{...before,stderrRetainedBytes}}).chromiumStartup,undefined)
 assert.equal(receipt('CHROMIUM',false,0,{chromiumStartup:{...before,portFileRead:'private-marker'}}).chromiumStartup,undefined)
 assert.throws(()=>observer.portFile('private-marker'))
})
test('actual port polling observes closed IO categories without changing25ms deadline or leaking errors',async()=>{
 const start=harness.indexOf('async function waitForFile('),end=harness.indexOf('// Diagnostics only:',start);assert.ok(start>0&&end>start)
 const values=[],seen=[],bytes='12345\n/devtools/browser/a-b\n';let now=0,getters=0,reads=0
 const getter=Object.defineProperty({},'code',{get(){getters++;return 'private-marker'}})
 const errors=[{code:'ENOENT'},{code:'EACCES'},{code:'EPERM'},{code:'EISDIR'},{code:'private-marker'},getter,new Proxy({},{getOwnPropertyDescriptor(){throw Error('private-marker')}})]
 const context={Date:{now:()=>now},Object,Promise,Error,fs:{readFileSync(file,encoding){assert.equal(file,'/owned/profile/DevToolsActivePort');assert.equal(encoding,'utf8');reads++;if(errors.length)throw errors.shift();return bytes}},setTimeout(fn,ms){assert.equal(ms,25);now+=ms;fn()},refusal(code){throw Error(code)}};vm.createContext(context);vm.runInContext(harness.slice(start,end)+'\nthis.poll=waitForFile',context)
 assert.equal(await context.poll('/owned/profile/DevToolsActivePort',10000,x=>values.push(x)),bytes);assert.deepEqual(values,['ENOENT','EACCES','EPERM','EISDIR','OTHER','OTHER','OTHER','READ']);assert.equal(getters,0);assert.equal(reads,8)
 now=0;reads=0;context.fs.readFileSync=()=>{reads++;throw{code:'ENOENT'}}
 await assert.rejects(()=>context.poll('/owned/profile/DevToolsActivePort',10000,x=>seen.push(x)),/STARTUP_FILE_MISSING/);assert.equal(now,10000);assert.equal(reads,400);assert.equal(seen.length,400)
})

// The actual main Xvfb block and catch execute with inert child/clock schedules.
function actualXvfbWaitReader464(files, dirs = {}) {
  const start=harness.indexOf('function observeXvfbWait464('),end=harness.indexOf('async function stopped(',start)
  assert.ok(start>0&&end>start)
  const c={fs:{
    readFileSync(file,encoding){assert.equal(encoding,'utf8');if(!(file in files))throw Object.assign(Error('INERT_MISSING'),{code:'ENOENT'});const v=files[file];if(v instanceof Error)throw v;return v},
    readdirSync(dir){if(!(dir in dirs))throw Object.assign(Error('INERT_MISSING'),{code:'ENOENT'});const v=dirs[dir];if(v instanceof Error)throw v;return v},
  }}
  vm.createContext(c);vm.runInContext(harness.slice(start,end)+'\nthis.read=observeXvfbWait464',c)
  return (...args)=>{const value=c.read(...args);return value===undefined?undefined:JSON.parse(JSON.stringify(value))}
}
function observeXvfbWait464(child){return actualXvfbWaitReader464({})(child)}
function statLine464(pid,comm,state,utime=12,stime=34,threads=3) {
  return `${pid} (${comm}) ${state} 1 ${pid} ${pid} 0 -1 4194560 100 0 0 0 ${utime} ${stime} 0 0 20 0 ${threads} 0 999 100000 10`
}
async function actualXvfbPhase464(kind) {
  const child=new EventEmitter();child.pid=4242;child.stderr=new EventEmitter();child.stdio=[null,null,child.stderr,new EventEmitter()];child.stdio[3].resume=()=>{};child.exitCode=null;child.signalCode=null
  const start=harness.indexOf("    stage='XVFB'"),end=harness.indexOf("    stage='SUPPLY'",start)
  const catchStart=harness.indexOf('  } catch { /* Nothing from an untrusted page/transport exception'),catchEnd=harness.indexOf('\n  finally {',catchStart)
  assert.ok(start>0&&end>start&&catchStart>0&&catchEnd>catchStart)
  let calls=0,budget,displayValue,lateWaits=0,warmups=0
  const c={stage:'BUNDLE',xvfb:undefined,xvfbStartup:undefined,xvfbSpawnedAt:undefined,displayProof:undefined,chromiumStartup:undefined,observeChromiumStartup464:actualStartupObserver464,observeDisplayReady,Date,
    setTimeout(fn,ms){lateWaits++;assert.equal(ms,1500);queueMicrotask(fn);return 0},
    once:()=>new Promise(()=>{}),
    async prepareXvfbWarm(io){warmups++;assert.deepEqual(Array.from(io.stdio),['ignore','ignore','pipe','pipe']);return{settled:'FRAME',state:'READY'}},
    observeXvfbWait464:actualXvfbWaitReader464({'/proc/4242/stat':statLine464(4242,'Xvfb','S'),'/proc/4242/task/4242/children':'4243\n','/proc/4243/stat':statLine464(4243,'xkbcomp','D'),'/proc/4242/wchan':'do_wait'},{'/proc/4242/fd':['0','1','2','3','4','5','6','7']}),
    deferred(){let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b});return{promise,resolve,reject}},runtime:{},remaining(){return 10000},env:{FIXED:'INERT'},
    spawn(exe,args,options){calls++;if(kind==='spawnthrow')throw Error('INERT_PRIVATE_SYNC_ERROR');assert.equal(exe,'/usr/bin/Xvfb');assert.deepEqual(Array.from(args),['-displayfd','3','-screen','0','1280x800x24','-nolisten','tcp']);assert.equal(options.env,c.env);assert.equal(options.stdio[3],'pipe');return child},
    limit(p,ms){budget=ms;assert.equal(ms,5000)
      if(kind==='exit'||kind==='timeout'||kind==='partial')return Promise.resolve().then(()=>{if(kind==='exit'){child.exitCode=7;child.emit('exit',7,null)}if(kind==='partial')child.stdio[3].emit('data',Buffer.from('27'));throw Error('INERT_XVFB_TIMEOUT')})
      queueMicrotask(()=>{
        if(kind==='error'){child.stderr.emit('data',Buffer.from('INERT_PRIVATE_ERROR'));child.emit('error',new Error('INERT_PRIVATE_MESSAGE'))}
        else if(kind==='invalid')child.stdio[3].emit('data',Buffer.from('123456789'))
        else if(kind==='pipe-eof')child.stdio[3].emit('end')
        else if(kind==='pipe-close')child.stdio[3].emit('close')
        else if(kind==='pipe-error')child.stdio[3].emit('error',Error('INERT_PRIVATE_PIPE'))
        else if(kind==='close'){child.exitCode=1;child.emit('exit',1,null);child.emit('close',1,null)}
        else if(kind==='split'){child.stdio[3].emit('data',Buffer.from('2'));child.stdio[3].emit('data',Buffer.from('7\n'))}
        else child.stdio[3].emit('data',Buffer.from('27\n'))
      });return p},
    Buffer,Promise,Error}
  vm.createContext(c)
  await vm.runInContext('async function phase(){try{'+harness.slice(start,end)+'\nthis.actualDisplay=display;'+harness.slice(catchStart,catchEnd)+'}\nphase.call(this)',c)
  displayValue=c.actualDisplay
  const out=receipt('XVFB',false,0,c.runtime)
  child.emit('exit',null,'SIGTERM') // After catch/success snapshot: cleanup cannot rewrite it.
  return{out,calls,budget,displayValue,child,c,lateWaits,warmups}
}
test('actual Xvfb spawn-error observation remains false and excludes stderr/error bodies',async()=>{
 const {out,calls,budget,warmups}=await actualXvfbPhase464('error');assert.equal(calls,1);assert.equal(budget,5000);assert.equal(warmups,1,'one bounded preparation execution per measured start')
 const noSpawn=await actualXvfbPhase464('spawnthrow');assert.equal(noSpawn.warmups,1);assert.equal(noSpawn.calls,1)
 assert.equal(out.passed,false);assert.equal(out.cases,0);assert.equal(out.xvfbStartup.step,'DISPLAY_FD');assert.equal(out.xvfbStartup.spawnError,true)
 const sync=await actualXvfbPhase464('spawnthrow');assert.equal(sync.calls,1);assert.equal(sync.budget,undefined);assert.equal(sync.out.passed,false);assert.equal(sync.out.xvfbStartup.step,'SPAWN');assert.equal(sync.out.xvfbStartup.spawnError,false);assert.equal(sync.out.xvfbStartup.exitObserved,false)
 assert.equal(out.xvfbStartup.stderrRetainedBytes,19);assert.equal(out.xvfbStartup.signal,'NONE');assert.equal(out.xvfbDisplay.state,'CHILD_ERROR');assert.equal(sync.out.xvfbDisplay,undefined);assert.equal(JSON.stringify(out).includes('INERT_PRIVATE'),false)
})
test('actual Xvfb pre-ready exit and timeout retain original refusal without claiming readiness',async()=>{
 const exit=await actualXvfbPhase464('exit');assert.equal(exit.out.passed,false);assert.equal(exit.out.xvfbStartup.exitCode,7);assert.equal(exit.out.xvfbStartup.exitObserved,true);assert.equal(exit.out.xvfbStartup.signal,'NONE');assert.equal(exit.out.xvfbDisplay.exitCode,7)
 const timeout=await actualXvfbPhase464('timeout');assert.equal(timeout.budget,5000);assert.equal(timeout.out.xvfbStartup.step,'DISPLAY_FD');assert.equal(timeout.out.xvfbStartup.exitObserved,false);assert.equal(timeout.out.passed,false);assert.deepEqual(timeout.out.xvfbDisplay,{state:'PENDING',bytes:0,eof:false,closed:false,exitCode:null,signal:'NONE'})
 const partial=await actualXvfbPhase464('partial');assert.equal(partial.budget,5000);assert.equal(partial.out.xvfbStartup.step,'DISPLAY_PARTIAL');assert.equal(partial.out.passed,false);assert.equal(partial.out.xvfbDisplay.state,'PENDING');assert.equal(partial.out.xvfbDisplay.bytes,2)
})
test('actual Xvfb invalid display FD remains refused with only closed lifecycle fields',async()=>{
 const {out,displayValue}=await actualXvfbPhase464('invalid');assert.equal(displayValue,undefined);assert.equal(out.passed,false);assert.equal(out.xvfbStartup.step,'DISPLAY_INVALID');assert.equal(out.xvfbDisplay.state,'INVALID');assert.equal(out.xvfbDisplay.bytes,9);assert.equal(JSON.stringify(out).includes('123456789'),false)
})
test('actual Xvfb display ready does not grant acceptance and late cleanup cannot replace snapshot',async()=>{
 for(const kind of ['ready','split']){
  const {out,displayValue}=await actualXvfbPhase464(kind);assert.equal(displayValue,':27');assert.equal(out.passed,false);assert.equal(out.xvfbStartup.step,'DISPLAY_READY');assert.equal(out.xvfbStartup.portFileRead,'NOT_ATTEMPTED');assert.equal(out.xvfbStartup.exitObserved,false);assert.equal(out.xvfbStartup.signal,'NONE');assert.deepEqual(out.xvfbDisplay,{state:'READY',bytes:3,eof:false,closed:false,exitCode:null,signal:'NONE'})
 }
})
test('actual Xvfb terminal pipe states refuse before Chromium with finite diagnostics',async()=>{
 for(const [kind,state]of [['pipe-eof','PIPE_EOF'],['pipe-close','PIPE_CLOSED'],['pipe-error','PIPE_ERROR'],['close','CHILD_CLOSED']]){
  const {out,budget,displayValue}=await actualXvfbPhase464(kind);assert.equal(displayValue,undefined);assert.equal(budget,5000)
  assert.equal(out.passed,false);assert.equal(out.cases,0);assert.equal(out.xvfbDisplay.state,state);assert.equal(out.xvfbDisplay.bytes,0)
  assert.equal(out.xvfbDisplay.eof,kind==='pipe-eof');assert.equal(out.xvfbDisplay.closed,kind==='close');assert.equal(JSON.stringify(out).includes('INERT_PRIVATE'),false)
 }
})
test('actual Xvfb PENDING timeout projects owned proc wait facts before cleanup without PIDs or raw wchan',async()=>{
 const {out,lateWaits}=await actualXvfbPhase464('timeout')
 assert.equal(out.xvfbStartup.step,'DISPLAY_FD');assert.equal(out.xvfbDisplay.state,'PENDING');assert.equal(out.xvfbDisplay.bytes,0)
 assert.deepEqual(out.xvfbWait,{procState:'S',cpuTicks:46,threads:3,children:1,childState:'D',wchanClass:'WAIT_CHILD',fdCount:8,elapsedMs:out.xvfbWait.elapsedMs})
 assert.ok(Number.isInteger(out.xvfbWait.elapsedMs)&&out.xvfbWait.elapsedMs>=0&&out.xvfbWait.elapsedMs<=10000)
 assert.equal(lateWaits,1,'one bounded post-deadline drain');assert.deepEqual(out.xvfbLate,{state:'PENDING',ms:out.xvfbLate.ms})
 assert.ok(Number.isInteger(out.xvfbLate.ms)&&out.xvfbLate.ms>=0&&out.xvfbLate.ms<=10000)
 for(const raw of ['4242','4243','do_wait','xkbcomp','INERT_PRIVATE'])assert.equal(JSON.stringify(out).includes(raw),false,raw)
 const ready=await actualXvfbPhase464('ready');assert.equal(ready.out.xvfbWait,undefined);assert.equal(ready.out.xvfbLate,undefined);assert.equal(ready.lateWaits,0)
 assert.ok(Number.isInteger(ready.out.xvfbReadyMs)&&ready.out.xvfbReadyMs>=0&&ready.out.xvfbReadyMs<=10000)
})
test('actual Xvfb terminal states still drain once and keep the refusal as the final display fact',async()=>{
 for(const [kind,state] of [['pipe-eof','PIPE_EOF'],['pipe-error','PIPE_ERROR'],['invalid','INVALID']]){
  const {out,lateWaits}=await actualXvfbPhase464(kind)
  assert.equal(lateWaits,1,kind);assert.equal(out.xvfbLate.state,state,kind);assert.equal(out.xvfbDisplay.state,state,kind)
 }
})
test('owned Xvfb proc reader handles comm spaces/parens, missing proc, and never leaks child identifiers',()=>{
 const read=actualXvfbWaitReader464({
  '/proc/4242/stat':statLine464(4242,'Xvfb (64) worker','D',7,9,2),
  '/proc/4242/task/4242/children':'',
  '/proc/4242/wchan':'balance_dirty_pages',
 },{'/proc/4242/fd':['0','1','2','3']})
 const got=read({pid:4242})
 assert.deepEqual(got,{procState:'D',cpuTicks:16,threads:2,children:0,childState:'NONE',wchanClass:'IO_WAIT',fdCount:4})
 assert.equal(JSON.stringify(got).includes('4242'),false)
 assert.equal(read({}),undefined);assert.equal(read({pid:0}),undefined);assert.equal(read(null),undefined)
 const gone=actualXvfbWaitReader464({})({pid:4242})
 assert.deepEqual(gone,{procState:'MISSING',cpuTicks:null,threads:null,children:null,childState:'NONE',wchanClass:'UNAVAILABLE',fdCount:null})
 const noDir=actualXvfbWaitReader464({'/proc/4242/stat':statLine464(4242,'Xvfb','S'),'/proc/4242/task/4242/children':'','/proc/4242/wchan':'0'})({pid:4242})
 assert.equal(noDir.fdCount,null,'an unreadable descriptor directory stays unknown, never zero')
})
test('xvfbWait receipt projection is closed, bounded and getter-safe',()=>{
 const valid={procState:'R',cpuTicks:0,threads:1,children:0,childState:'NONE',wchanClass:'ZERO',fdCount:4,elapsedMs:5000}
 assert.deepEqual(receipt('XVFB',false,0,{xvfbWait:valid}).xvfbWait,valid)
 let gets=0;const hostile=Object.defineProperty({},'xvfbWait',{get(){gets++;return valid}})
 assert.equal(receipt('XVFB',false,0,hostile).xvfbWait,undefined);assert.equal(gets,0)
 for(const patch of [{procState:'PRIVATE'},{cpuTicks:-1},{cpuTicks:1000001},{threads:257},{children:17},{childState:'4243'},{wchanClass:'do_wait'},{fdCount:1025},{fdCount:-1},{elapsedMs:10001},{elapsedMs:-1}]){
  const out=receipt('XVFB',false,0,{xvfbWait:{...valid,...patch}});assert.equal(out.xvfbWait,undefined,JSON.stringify(patch));assert.equal(JSON.stringify(out).includes('PRIVATE'),false)
 }
})
test('the X server observation facts survive every later runtime rebuild',()=>{
  const xvfbStage=harness.indexOf("    stage='XVFB'")
  assert.ok(xvfbStage>0)
  // A wholesale runtime reassignment after the X server block would drop
  // xvfbStartup/xvfbDisplay/xvfbReadyMs from the success receipt.
  const later=harness.slice(xvfbStage)
  const rebuilds=[...later.matchAll(/runtime=\{/g)]
  assert.ok(rebuilds.length>0)
  for(const m of rebuilds)assert.ok(later.startsWith('runtime={...runtime',m.index),'a runtime rebuild after the X server block must spread the existing facts')
  assert.ok(later.includes('Object.assign(runtime,{node:process.versions.node'))
})
// The X server stage and the fixed supply run before the business deadline
// exists. A refusal there must keep the original stage, send only SIGTERM,
// report no CHILD_CLOSE and still remove the owned directory.
function processShapedXvfbChild464(){
  const child=new EventEmitter()
  child.pid=4242;child.stderr=new EventEmitter();child.stdio=[null,null,child.stderr,new EventEmitter()];child.stdio[3].resume=()=>{}
  child.exitCode=null;child.signalCode=null;child.signals=[]
  child.kill=signal=>{child.signals.push(signal);setTimeout(()=>{if(child.exitCode===null&&child.signalCode===null){child.signalCode=signal;child.emit('exit',null,signal)}},signal==='SIGKILL'?3:20);return true}
  return child
}
async function actualPreDeadlineRefusal464({ready}){
  const between=(from,to)=>harness.slice(harness.indexOf(from),harness.indexOf(to))
  const helpers=between('function limit(promise, ms, code) {','async function waitForFile(')+'\n'
    +between('function refusal(code)','export function preflight(')+'\n'
    +between('function cleanupRemaining(deadline) {','function observeXvfbWait464(')+'\n'
    +between('function observeXvfbWait464(','export async function main() {')+'\n'
    +'this.limit=limit;this.refusal=refusal;this.stopped=stopped;this.cleanupRemaining=cleanupRemaining;this.observeXvfbWait464=observeXvfbWait464'
  const calls=[],child=processShapedXvfbChild464();let printed
  const context={process:{env:{},platform:'linux',arch:'x64',versions:{node:'22.23.4'}},BOUNDS,path,Date,Math,Number,Promise,Object,JSON,Error,Buffer,
    receipt,SOURCE_PIN_SHA256,SUPPLIER_ROLLBACK_FAILED:'SUPPLIER_ROLLBACK_FAILED',clearTimeout,
    setTimeout(fn,ms){return setTimeout(fn,ms===1500?20:ms)},
    childEnvironment(){calls.push('environment');return{HOME:'/owned/case/home',TMPDIR:'/owned/case/tmp',XDG_CONFIG_HOME:'/owned/case/config',XDG_CACHE_HOME:'/owned/case/cache',CMSPARK_DATA_DIR:'/owned/case/data'}},
    preflight(){calls.push('preflight');return'/owned'},
    fs:{mkdtempSync(){calls.push('owned');return'/owned/case'},chmodSync(){},mkdirSync(){},rmSync(){calls.push('remove')},readFileSync:fs.readFileSync,readdirSync:fs.readdirSync},
    async supplyFixedCft(){calls.push('supply');throw Error('INERT_SUPPLY_REFUSED')},
    createRequire(){calls.push('import');throw Error('IMPORT_MUST_NOT_RUN')},console:{log(text){printed=JSON.parse(text)}},
    observeChromiumStartup464:()=>({track(){},step(){},snapshot(){return{step:'DISPLAY_FD',spawnError:false,exitObserved:false,exitCode:null,signal:'NONE'}}}),
    once:(emitter,event)=>new Promise(resolve=>emitter.once(event,resolve)),
    async prepareXvfbWarm(){calls.push('xvfb-warmup');return{settled:'FRAME',state:'READY',ms:12}},
    spawn(){calls.push('xvfb');return child},
    observeDisplayReady:()=>({ready:ready?Promise.resolve(':27'):new Promise(()=>{}),isLive:()=>ready,snapshot:()=>({state:ready?'READY':'PENDING',bytes:ready?3:0,eof:false,closed:false,exitCode:null,signal:'NONE'})}),
  }
  vm.createContext(context);vm.runInContext(helpers,context)
  vm.runInContext(harness.slice(harness.indexOf('export async function main() {'),harness.indexOf('if(process.argv[1]')).replace('export async function','async function'),context)
  const code=await context.main()
  return{code,calls,printed,child}
}
test('a refusal before the business deadline keeps its stage, sends only SIGTERM and removes the owned directory',async()=>{
  const supply=await actualPreDeadlineRefusal464({ready:true})
  assert.equal(supply.code,1);assert.equal(supply.printed.stage,'SUPPLY');assert.equal(supply.printed.acceptanceOperation,'SUPPLY_FIXED_CFT')
  assert.equal(supply.printed.cleanupError,undefined);assert.deepEqual(supply.child.signals,['SIGTERM'])
  assert.ok(supply.calls.includes('remove'),'the owned directory must still be removed')
  const refused=await actualPreDeadlineRefusal464({ready:false})
  assert.equal(refused.code,1);assert.equal(refused.printed.stage,'XVFB');assert.equal(refused.printed.acceptanceOperation,'XVFB_READY')
  assert.equal(refused.printed.cleanupError,undefined);assert.deepEqual(refused.child.signals,['SIGTERM'])
  assert.ok(refused.calls.includes('remove'),'the owned directory must still be removed')
  assert.equal(refused.printed.xvfbDisplay.state,'PENDING');assert.ok(refused.printed.xvfbWait);assert.ok(refused.printed.xvfbLate)
  assert.equal(refused.printed.xvfbWarm.settled,'FRAME')
})
test('xvfbWarm receipt projection is closed, bounded and never passes through raw runtime keys',()=>{
  assert.deepEqual(receipt('XVFB',false,0,{xvfbWarm:{settled:'FRAME',ms:0}}).xvfbWarm,{settled:'FRAME',ms:0})
  assert.deepEqual(receipt('XVFB',false,0,{xvfbWarm:{settled:'SPAWN_REFUSED',ms:10000}}).xvfbWarm,{settled:'SPAWN_REFUSED',ms:10000})
  for(const patch of [{settled:'PRIVATE'},{settled:'4242'},{ms:-1},{ms:10001},{ms:1.5},{ms:'1'},{ms:null}]){
    assert.equal(receipt('XVFB',false,0,{xvfbWarm:{settled:'FRAME',ms:1,...patch}}).xvfbWarm,undefined,JSON.stringify(patch))
  }
  // Unknown keys are dropped, never passed through.
  assert.deepEqual(receipt('XVFB',false,0,{xvfbWarm:{settled:'FRAME',ms:1,state:'READY',display:':27'}}).xvfbWarm,{settled:'FRAME',ms:1})
  let gets=0;const hostile=Object.defineProperty({},'xvfbWarm',{get(){gets++;return{settled:'FRAME',ms:1}}})
  assert.equal(receipt('XVFB',false,0,hostile).xvfbWarm,undefined);assert.equal(gets,0)
  const leaking=receipt('XVFB',false,0,{xvfbWarm:{settled:'FRAME',ms:1,private:'INERT_PRIVATE_BODY'},xvfbWarmRaw:'INERT_PRIVATE'})
  assert.equal(JSON.stringify(leaking).includes('INERT_PRIVATE'),false);assert.equal(Object.hasOwn(leaking,'xvfbWarmRaw'),false)
})
test('xvfb timing and late-drain projections are closed, bounded and never pass through raw runtime keys',()=>{
 assert.equal(receipt('XVFB',false,0,{xvfbReadyMs:123}).xvfbReadyMs,123)
 for(const value of [-1,10001,1.5,'123',null,undefined])assert.equal(receipt('XVFB',false,0,{xvfbReadyMs:value}).xvfbReadyMs,undefined,JSON.stringify(value))
 let gets=0;const hostile=Object.defineProperty({},'xvfbReadyMs',{get(){gets++;return 1}})
 assert.equal(receipt('XVFB',false,0,hostile).xvfbReadyMs,undefined);assert.equal(gets,0)
 assert.deepEqual(receipt('XVFB',false,0,{xvfbLate:{state:'READY',ms:1500}}).xvfbLate,{state:'READY',ms:1500})
 for(const patch of [{state:'PRIVATE'},{state:'4242'},{ms:-1},{ms:10001},{ms:'1'},{ms:null}]){
  assert.equal(receipt('XVFB',false,0,{xvfbLate:{state:'PENDING',ms:1,...patch}}).xvfbLate,undefined,JSON.stringify(patch))
 }
 const leaking=receipt('XVFB',false,0,{xvfbReadyMs:5,xvfbLate:{state:'PENDING',ms:5},xvfbWait:{procState:'S',cpuTicks:1,threads:1,children:0,childState:'NONE',wchanClass:'ZERO',fdCount:1,elapsedMs:5},xvfbReadyMsRaw:'PRIVATE'})
 assert.equal(JSON.stringify(leaking).includes('PRIVATE'),false);assert.equal(Object.hasOwn(leaking,'xvfbReadyMsRaw'),false)
})
test('display receipt skips hostile accessors and emits no raw pipe contents',()=>{
 let gets=0;const runtime=Object.defineProperty({},'xvfbDisplay',{get(){gets++;throw Error('INERT_PRIVATE_GETTER')}})
 assert.equal(receipt('XVFB',false,0,runtime).xvfbDisplay,undefined);assert.equal(gets,0)
 const out=receipt('XVFB',false,0,{xvfbDisplay:{state:'PIPE_ERROR',bytes:0,eof:false,closed:false,exitCode:null,signal:'NONE',private:'INERT_PRIVATE_BODY'}})
 assert.deepEqual(out.xvfbDisplay,{state:'PIPE_ERROR',bytes:0,eof:false,closed:false,exitCode:null,signal:'NONE'});assert.equal(JSON.stringify(out).includes('INERT_PRIVATE'),false)
})
test('Xvfb optional DTO preserves capped drain/privacy and rejects accessors or invalid steps',()=>{
 const observer=actualStartupObserver464(),child=new EventEmitter();child.stderr=new EventEmitter();observer.track(child);observer.step('DISPLAY_FD');child.stderr.emit('data',Buffer.alloc(9000,120));const s=observer.snapshot()
 const out=receipt('XVFB',false,0,{xvfbStartup:s});assert.equal(out.xvfbStartup.stderrRetainedBytes,8192);assert.equal(out.xvfbStartup.stderrTruncated,true);assert.equal(out.chromiumStartup,undefined);assert.equal(out.passed,false)
 let gets=0;const fake={...s};Object.defineProperty(fake,'step',{get(){gets++;return'DISPLAY_READY'}});assert.equal(receipt('XVFB',false,0,{xvfbStartup:fake}).xvfbStartup,undefined);assert.equal(gets,0)
 assert.equal(receipt('XVFB',false,0,{xvfbStartup:{...s,step:'INERT_PRIVATE'}}).xvfbStartup,undefined);assert.equal(receipt('XVFB',false,0).xvfbStartup,undefined)
})


// Literal native Chromium155 prefix observations are never error-cause/pass authority.
const startupSites464=['dbus/bus.cc','ui/ozone/platform/x11/ozone_platform_x11.cc','ui/gtk/gtk_ui.cc','ui/gl/init/gl_factory.cc','content/browser/gpu/gpu_process_host.cc','components/crash/core/app/crashpad_linux.cc','components/os_crypt/async/browser/freedesktop_secret_key_provider.cc','chrome/browser/process_singleton_posix.cc','chrome/browser/chrome_browser_main.cc','content/browser/devtools/devtools_http_handler.cc']
function observedLog464(chunks){const observer=actualStartupObserver464(),child=new EventEmitter();child.stderr=new EventEmitter();observer.track(child);for(const chunk of chunks)child.stderr.emit('data',Buffer.from(chunk));return observer.snapshot()}
test('all ten fixed native log sites and four severities produce only stable bitmasks',()=>{
 for(let i=0;i<startupSites464.length;i++)for(let severity=0;severity<4;severity++){
  const name=['INFO','WARNING','ERROR','FATAL'][severity],state=observedLog464([`[12:34:1019/060102.123456:${name}:${startupSites464[i]}:123] PRIVATE_BODY_TOKEN\n`])
  assert.equal(state.stderrSiteMask,1<<i);assert.equal(state.stderrSeverityMask,1<<severity)
  const r=receipt('CHROMIUM',false,0,{chromiumStartup:state});assert.equal(r.chromiumStartup.stderrSiteMask,1<<i);assert.equal(r.passed,false);assert.equal(r.cases,0);assert.equal(r.reviewReady,false)
  for(const value of ['PRIVATE_BODY_TOKEN',startupSites464[i],'1019/060102','12:34'])assert.equal(JSON.stringify(r).includes(value),false)
 }
})
test('log categories accumulate split native prefixes and remain pre-cleanup immutable',()=>{
 const observer=actualStartupObserver464(),child=new EventEmitter();child.stderr=new EventEmitter();observer.track(child)
 for(const part of ['[1:2:ER','ROR:dbus/bus.cc:4] PRIVATE_A\n[WARNING:ui/gtk/gtk_ui.cc:5] PRIVATE_B\n'])child.stderr.emit('data',Buffer.from(part))
 const before=observer.snapshot();assert.equal(before.stderrSiteMask,5);assert.equal(before.stderrSeverityMask,6)
 child.stderr.emit('data',Buffer.from('[FATAL:chrome/browser/chrome_browser_main.cc:6] PRIVATE_AFTER\n'));child.emit('exit',null,'SIGTERM')
 assert.equal(before.stderrSiteMask,5);assert.equal(before.signal,'NONE');assert.equal(JSON.stringify(before).includes('PRIVATE'),false)
})
test('unknown malformed old-format custom-prefix and body-embedded sites stay unclassified',()=>{
 const lines=['body [ERROR:dbus/bus.cc:1] PRIVATE','[ERROR:private/site.cc:1] PRIVATE','[VERBOSE1:dbus/bus.cc:1] PRIVATE','[ERROR:dbus/bus.cc(1)] PRIVATE','[custom-prefix:ERROR:dbus/bus.cc:1] PRIVATE','[ERROR:dbus/bus.cc:1]','[ERROR:/private/dbus/bus.cc:1] PRIVATE','[ERROR:../dbus/bus.cc:1] PRIVATE','[ERROR:dbus/bus.cc:12345678901] PRIVATE','[1:ERROR:dbus/bus.cc:1]PRIVATE']
 for(const line of lines){const state=observedLog464([line]);assert.equal(state.stderrSiteMask,0);assert.equal(state.stderrSeverityMask,0);assert.equal(JSON.stringify(state).includes('PRIVATE'),false)}
})
test('cap boundary partial prefixes and later drained megabytes cannot classify or escape',()=>{
 const prefix='[ERROR:dbus/bus.cc:1] PRIVATE';const state=observedLog464(['x'.repeat(8188)+'\n'+prefix,'\n'+prefix.repeat(100000)])
 assert.equal(state.stderrRetainedBytes,8192);assert.equal(state.stderrTruncated,true);assert.equal(state.stderrSiteMask,0);assert.equal(state.stderrSeverityMask,0)
 const all=observedLog464(startupSites464.map(s=>`[ERROR:${s}:1] PRIVATE\n`));assert.equal(all.stderrSiteMask,1023);assert.equal(all.stderrSeverityMask,4)
})
test('both receipt projections reject nonfinite masks and never invoke mask accessors',()=>{
 const state=observedLog464(['[ERROR:dbus/bus.cc:1] PRIVATE'])
 for(const field of ['chromiumStartup','xvfbStartup'])for(const [key,max]of [['stderrSiteMask',1023],['stderrSeverityMask',15]]){
  for(const value of [-1,max+1,NaN,Infinity,0.5,'PRIVATE'])assert.equal(receipt('CHROMIUM',false,0,{[field]:{...state,[key]:value}})[field],undefined)
  let getters=0;const fake={...state};Object.defineProperty(fake,key,{get(){getters++;return 1}});assert.equal(receipt('CHROMIUM',false,0,{[field]:fake})[field],undefined);assert.equal(getters,0)
 }
})

test('canonical native prefix has at most two IDs then one timestamp then one tick',()=>{
 const positives=['[','[1:','[1:2:','[1:2:3:','[1019/060102.123456:','[1:1019/060102.123456:','[1:2:1019/060102.123456:3:']
 const negatives=['[1:2:3:4:','[1019/060102.123456:1019/060102.123456:','[1019/060102.123456:1:2:','[1:2:1019/060102.123456:3:4:','[1:1019/060102.123456:2:1019/060102.123456:']
 for(const prefix of positives){const state=observedLog464([prefix+'ERROR:dbus/bus.cc:1] PRIVATE\n']);assert.equal(state.stderrSiteMask,1);assert.equal(state.stderrSeverityMask,4)}
 for(const prefix of negatives){const state=observedLog464([prefix+'ERROR:dbus/bus.cc:1] PRIVATE\n']);assert.equal(state.stderrSiteMask,0);assert.equal(state.stderrSeverityMask,0)}
})


// Actual TypeScript worker body under inert Chrome events and a virtual clock.
// These controls do not create tabs, sockets, browsers, or real timers.
function navigationWorker464({update}={}) {
 const listeners=()=>{const set=new Set();return{addListener:f=>set.add(f),removeListener:f=>set.delete(f),emit(...a){for(const f of [...set])f(...a)},get size(){return set.size}}}
 const onUpdated=listeners(),onRemoved=listeners(),timers=new Map(),calls=[];let now=1000,next=0,resolveUpdate,rejectUpdate
 const pending=new Promise((resolve,reject)=>{resolveUpdate=resolve;rejectUpdate=reject})
 const chrome={runtime:{onInstalled:{addListener(){}}},tabs:{onUpdated,onRemoved,
  async create(options){calls.push(['create',options]);return{id:41}},
  update(id,options){calls.push(['update',id,options]);assert.equal(onUpdated.size,1);assert.equal(onRemoved.size,1);return update?update():pending}}}
 const c={chrome,BrowserBridge:class{},PageSanitizer:class{},WSClient:class{},Date:{now:()=>now},
  setTimeout(f,ms){const id=++next;timers.set(id,{f,ms});return id},clearTimeout:id=>timers.delete(id)}
 const compiled=ts.transpileModule(worker.replace(/^import .+$/gm,''),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None},reportDiagnostics:true});assert.equal(compiled.diagnostics.length,0)
 vm.createContext(c);vm.runInContext(compiled.outputText,c)
 return{api:c.cmspark464,calls,onUpdated,onRemoved,timers,resolveUpdate,rejectUpdate,
  complete(patch={}){onUpdated.emit(41,{status:'complete'},{id:41,url:PAGE,status:'complete',...patch})},
  now(value){now=value},timeout(){const tasks=[...timers.values()];for(const t of tasks)t.f()},
  clean(){assert.equal(onUpdated.size,0);assert.equal(onRemoved.size,0);assert.equal(timers.size,0)}}
}
const flushNavigation464=async()=>{for(let i=0;i<8;i++)await Promise.resolve()}
async function startNavigation464(options={}){
 const run=navigationWorker464(options);assert.equal(await run.api.createTab(),41)
 assert.equal(run.calls[0][1].url,'about:blank');assert.equal(run.calls[0][1].active,true)
 let outcome='pending';const done=run.api.navigateToPage(100).then(v=>{outcome=v;return v},()=>{outcome=false;return false})
 return{...run,done,outcome:()=>outcome}
}
test('owned navigation requires actual update success after an exact complete event; later rejection wins',async()=>{
 const good=await startNavigation464();good.complete();await flushNavigation464();assert.equal(good.outcome(),'pending')
 good.resolveUpdate({id:41,status:'loading'});assert.equal(await good.done,true);good.clean()
 assert.equal(good.calls.filter(x=>x[0]==='update').length,1);assert.equal(good.calls[1][1],41);assert.equal(good.calls[1][2].url,PAGE)
 const bad=await startNavigation464();bad.complete();bad.rejectUpdate(Error('INERT_PRIVATE'));assert.equal(await bad.done,false);bad.clean()
})
test('API returned complete cannot replace a real exact tab URL status complete event',async()=>{
 const run=await startNavigation464();run.resolveUpdate({id:41,url:PAGE,status:'complete'});await flushNavigation464();assert.equal(run.outcome(),'pending')
 for(const [id,info,tab]of [[42,{status:'complete'},{id:42,url:PAGE,status:'complete'}],[41,{}, {id:41,url:PAGE,status:'complete'}],[41,{status:'complete'},{id:41,url:'about:blank',status:'complete'}],[41,{status:'complete'},{id:42,url:PAGE,status:'complete'}],[41,{status:'complete'},{id:41,url:PAGE,status:'loading'}]]){
  run.onUpdated.emit(id,info,tab);await flushNavigation464();assert.equal(run.outcome(),'pending')
 }
 run.complete();assert.equal(await run.done,true);run.clean()
})
test('navigation loading after complete invalidates that candidate until a new exact event',async()=>{
 const run=await startNavigation464();run.complete();run.onUpdated.emit(41,{status:'loading'},{id:41,url:PAGE,status:'loading'})
 run.resolveUpdate({id:41});await flushNavigation464();assert.equal(run.outcome(),'pending');run.complete();assert.equal(await run.done,true);run.clean()
})
test('owned removal, API rejection and synchronous throw refuse once and release listeners and timer',async()=>{
 for(const mode of ['remove','reject','throw','wrong-api-id']){
  const run=await startNavigation464(mode==='throw'?{update(){throw Error('INERT_PRIVATE')}}:{})
  run.onRemoved.emit(42);if(mode!=='throw'){await flushNavigation464();assert.equal(run.outcome(),'pending')}
  if(mode==='remove')run.onRemoved.emit(41)
  if(mode==='reject')run.rejectUpdate(Error('INERT_PRIVATE'))
  if(mode==='wrong-api-id')run.resolveUpdate({id:42})
  assert.equal(await run.done,false);run.clean();run.complete();run.resolveUpdate({id:41});await flushNavigation464();assert.equal(run.outcome(),false)
 }
})
test('virtual absolute navigation deadline refuses at boundary, after it and on timeout with no late completion',async()=>{
 for(const now of [1100,1101]){
  const run=await startNavigation464();run.complete();run.now(now);run.resolveUpdate({id:41});assert.equal(await run.done,false);run.clean()
 }
 const run=await startNavigation464();assert.equal([...run.timers.values()][0].ms,100);run.timeout();assert.equal(await run.done,false);run.clean()
 run.resolveUpdate({id:41});run.complete();await flushNavigation464();assert.equal(run.outcome(),false)
 const lateEvent=await startNavigation464();lateEvent.resolveUpdate({id:41});await flushNavigation464();lateEvent.now(1100);lateEvent.complete();assert.equal(await lateEvent.done,false);lateEvent.clean()
})
test('navigation has one owned invocation and refuses absent tab, duplicate and invalid budgets without another update',async()=>{
 const absent=navigationWorker464();await assert.rejects(()=>absent.api.navigateToPage(100));absent.clean()
 const run=navigationWorker464();await run.api.createTab()
 for(const ms of [0,-1,60001,NaN,Infinity,1.5,'100',undefined])await assert.rejects(()=>run.api.navigateToPage(ms))
 assert.equal(run.calls.filter(x=>x[0]==='update').length,0)
 const first=run.api.navigateToPage(100).catch(()=>false);await assert.rejects(()=>run.api.navigateToPage(100));assert.equal(run.calls.filter(x=>x[0]==='update').length,1)
 run.timeout();assert.equal(await first,false);await assert.rejects(()=>run.api.navigateToPage(100));run.clean()
})
async function actualNavigationBudget464({loadMs=40000,domMs=1,domReady=true}={}){
 let now=1000,loadBudget,domBudget,connectBudget,expression,positive=false
 const start=harness.indexOf("    stage='NAVIGATION'"),end=harness.indexOf("    stage='POSITIVE'",start);assert.ok(start>0&&end>start)
 const c={stage:'AUTH',BOUNDS,PAGE,active:new Set(),Date:{now:()=>now},Math,assert,remaining:()=>120000-now,refusal(){throw Error('NAVIGATION_REFUSED')},
  worker:{async evaluate(code,awaited,ms){assert.equal(awaited,true);loadBudget=ms;assert.match(code,/cmspark464\.navigateToPage/);now+=loadMs;return true}},
  async openPage(ms){connectBudget=ms;return{close(){},async evaluate(code,awaited,budget){assert.equal(awaited,true);expression=code;domBudget=budget;now+=domMs;return domReady}}}}
 vm.createContext(c);let refused=false
 try{await vm.runInContext('async function actual(){'+harness.slice(start,end)+'\nreturn true};actual()',c);positive=true}catch{refused=true}
 return{loadBudget,domBudget,connectBudget,expression,positive,refused,now}
}
test('actual NAVIGATION shares one absolute 60s across load, connect and original DOM ready',async()=>{
 const out=await actualNavigationBudget464();assert.equal(out.positive,true);assert.equal(out.loadBudget,60000);assert.equal(out.domBudget,20000);assert.equal(out.connectBudget,20000)
 assert.match(out.expression,/setTimeout\(\(\)=>\{o\.disconnect\(\);resolve\(false\)\},20000\)/)
 const late=await actualNavigationBudget464({domMs:20000});assert.equal(late.refused,true);assert.equal(late.positive,false)
 const expired=await actualNavigationBudget464({loadMs:60000});assert.equal(expired.refused,true);assert.equal(expired.domBudget,undefined)
 const notReady=await actualNavigationBudget464({domReady:false});assert.equal(notReady.refused,true)
})
test('actual CDP evaluate and connection accept only supplied remaining time while defaults stay unchanged',async()=>{
 const code=harness.slice(harness.indexOf('class CDP {'),harness.indexOf('async function stopped('));let budget,terminated=0
 const c={Map,Error,Math,BOUNDS,limit(p,ms){budget=ms;return p},once:()=>Promise.reject(Error('INERT_CONNECT')),refusal(){throw Error('REFUSED')}}
 vm.createContext(c);vm.runInContext(harness.slice(harness.indexOf('function deferred()'),harness.indexOf('function limit('))+code+'\nthis.CDP=CDP',c)
 class Socket extends EventEmitter{terminate(){terminated++}}
 await assert.rejects(()=>c.CDP.connect(Socket,'INERT',321));assert.equal(budget,321);assert.equal(terminated,1)
 let message;const socket={on(){},send(text){message=JSON.parse(text)},close(){},terminate(){}}
 const client=new c.CDP(socket),first=client.evaluate('true',true,123);assert.equal(budget,123);assert.equal(message.params.awaitPromise,true);client.abort();await assert.rejects(first)
 const second=client.evaluate('true');assert.equal(budget,60000);client.abort();await assert.rejects(second)
})

// Actual worker/CDP/NAVIGATION/catch source; protocol/DOM schedule is inert, not a browser recording.
function crossDocumentEvent464(){const set=new Set();return{addListener(f){set.add(f)},removeListener(f){set.delete(f)},emit(...args){for(const f of [...set])f(...args)},size:()=>set.size}}
async function actualCrossDocument464(){
 const state={createdBeforeLoad:false,loaded:false,createURL:null,updates:0,contextDestroyed:false,pageEvaluations:0,workerEvaluations:0},updated=crossDocumentEvent464(),removed=crossDocumentEvent464();
 const chrome={runtime:{onInstalled:{addListener(){}}},debugger:{async getTargets(){return[{id:'OWNED-TARGET',tabId:41,type:'page'}]}},tabs:{onUpdated:updated,onRemoved:removed,
  async create(options){state.createURL=options.url;state.createdBeforeLoad=true;return{id:41,status:options.url==='about:blank'?'complete':'loading',url:'about:blank',pendingUrl:options.url}},
  async update(id,options){assert.equal(id,41);assert.equal(options.url,PAGE);state.updates++;await Promise.resolve();state.loaded=true;updated.emit(41,{status:'complete'},{id:41,url:PAGE,status:'complete'});return{id:41,url:PAGE,status:'complete'}}}};
 class Bridge{constructor(){}async execute(){throw Error('UNEXPECTED_BRIDGE')}}class Client{}
 const wc={BrowserBridge:Bridge,PageSanitizer:class{},WSClient:Client,chrome,console:{log(){}},setTimeout,clearTimeout,Date,Promise,Error,Number};vm.createContext(wc);const compiled=ts.transpileModule(worker.replace(/^import .+$/gm,''),{fileName:'github-comparison-hosted-worker.ts',compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None},reportDiagnostics:true});assert.equal(compiled.diagnostics.length,0);vm.runInContext(compiled.outputText,wc);const api=wc.cmspark464;
 assert.equal(await api.createTab(),41);assert.equal(await api.pageTarget(),'OWNED-TARGET');assert.equal(state.loaded,false);
 const helperStart=harness.indexOf('function deferred()'),helperEnd=harness.indexOf('async function waitForFile(',helperStart),cdpStart=harness.indexOf('class CDP {'),cdpEnd=harness.indexOf('function cleanupRemaining(',cdpStart);
 const cc={Map,Error,Promise,setTimeout,clearTimeout,once,BOUNDS:{navigation:60000},refusal(){throw Error('INERT_REFUSAL')}};vm.createContext(cc);vm.runInContext(harness.slice(helperStart,helperEnd)+harness.slice(cdpStart,cdpEnd)+'\nthis.CDP=CDP',cc);
 function client(kind){const sock=new EventEmitter();sock.close=()=>{};sock.terminate=()=>{};sock.send=wire=>{const req=JSON.parse(wire);assert.equal(req.method,'Runtime.evaluate');assert.equal(req.params.awaitPromise,true);
  if(kind==='worker'){state.workerEvaluations++;Promise.resolve(vm.runInContext(req.params.expression,wc)).then(value=>sock.emit('message',Buffer.from(JSON.stringify({id:req.id,result:{result:{value}}}))),()=>sock.emit('message',Buffer.from(JSON.stringify({id:req.id,error:{code:-32000,message:'INERT_WORKER_REFUSAL'}}))));return}
  state.pageEvaluations++;const file={querySelector:()=>null,querySelectorAll:()=>Array(4).fill({})};const dom={location:{href:state.loaded?PAGE:'about:blank'},document:{readyState:state.loaded?'complete':'loading',getElementById:()=>file},MutationObserver:class{observe(){}disconnect(){}},setTimeout:()=>1,clearTimeout(){},Promise};vm.createContext(dom);const value=vm.runInContext(req.params.expression,dom);
  if(!state.loaded){queueMicrotask(()=>{state.loaded=true;state.contextDestroyed=true;sock.emit('message',Buffer.from(JSON.stringify({id:req.id,error:{code:-32000,message:'Execution context was destroyed.'}})))});return}
  Promise.resolve(value).then(v=>sock.emit('message',Buffer.from(JSON.stringify({id:req.id,result:{result:{value:v}}}))))};return new cc.CDP(sock)}
 const page=client('page'),workerClient=client('worker'),c={stage:'AUTH',cases:2,runtime:{},chromiumStartup:undefined,xvfbStartup:undefined,xvfb:undefined,displayProof:undefined,xvfbSpawnedAt:undefined,observeXvfbWait464,PAGE,BOUNDS:{navigation:60000},Date,Math,assert,Error,remaining:()=>120000,profileRead:false,cleanupOkay:true,active:new Set(),worker:workerClient,openPage:async()=>page,console:{log(x){c.output=JSON.parse(x)}}};vm.createContext(c);
 const receipts=harness.slice(harness.indexOf('const STAGES ='),harness.indexOf('\nfunction deferred()')).replace('export function','function');const start=harness.indexOf("    stage='NAVIGATION'"),end=harness.indexOf("    stage='POSITIVE'",start),ca=harness.indexOf('  } catch { /* Nothing from an untrusted page/transport exception'),cb=harness.indexOf('\n  finally {',ca),tail=harness.slice(harness.indexOf('  const out=receipt(stage'),harness.indexOf('\n}\nif(process.argv'));
 vm.runInContext(receipts,c);const code=await vm.runInContext('async function actual(){try{'+harness.slice(start,end)+'\nthis.navCompleted=true;'+harness.slice(ca,cb)+'\n'+tail+'}\nactual.call(this)',c);
 const result={kind:'ACTUAL_SOURCE_INERT_CROSS_DOCUMENT_SCHEDULE',createdCallbackBeforeLoad:state.createdBeforeLoad,initialCreateURLWasPage:state.createURL===PAGE,updateCalls:state.updates,contextDestroyed:state.contextDestroyed,pageEvaluations:state.pageEvaluations,workerEvaluations:state.workerEvaluations,navigationCompleted:c.navCompleted===true,actualTailCode:code,actualStage:c.output.stage,actualCases:c.output.cases,actualPassed:c.output.passed,pendingCDP:page.pending.size+workerClient.pending.size,nativeBrowser:false};assert.equal(result.navigationCompleted,true,'created Tab must not let pending cross-document navigation destroy the ready promise');assert.equal(result.pendingCDP,0);assert.equal(result.actualPassed,false,'partial phase producer is never a whole hosted pass');return result;
}
test('actual worker load barrier prevents a permitted cross-document context-destroyed navigation failure',async()=>{const out=await actualCrossDocument464();assert.equal(out.contextDestroyed,false);assert.equal(out.initialCreateURLWasPage,false);assert.equal(out.updateCalls,1);assert.equal(out.actualCases,2)})


// Diagnostics-only controls execute actual harness/worker source in inert realms.
function actualOperationProjection464(){
 const start=harness.indexOf('const STAGES ='),end=harness.indexOf('\nfunction deferred()');assert.ok(start>0&&end>start)
 const c={};vm.createContext(c);vm.runInContext(harness.slice(start,end).replace('export function','function')+'\nthis.api={receipt,project:acceptanceOperationProjection464,operations:[...ACCEPTANCE_OPERATIONS]}',c);return c.api
}
test('all fixed acceptance operations project as closed own-data scalars without readiness authority',()=>{
 const api=actualOperationProjection464();assert.equal(api.operations.length,55)
 for(const acceptanceOperation of api.operations){const r=receipt('WORKER',false,0,{acceptanceOperation});assert.equal(r.acceptanceOperation,acceptanceOperation);assert.equal(r.passed,false);assert.equal(r.reviewReady,false);assert.equal(r.cases,0)}
 for(const value of ['PRIVATE_BODY_PATH',undefined,null,0,NaN,{},[],new String('WORKER_API'),'WORKER_API\nPRIVATE'])assert.equal(receipt('WORKER',false,0,{acceptanceOperation:value}).acceptanceOperation,undefined)
 assert.equal(receipt('WORKER',false,0,Object.create({acceptanceOperation:'WORKER_API'})).acceptanceOperation,undefined)
})
test('actual receipt skips the new getter before legacy metadata enumeration and preserves old values',()=>{
 let operationGets=0,nodeGets=0
 const runtime={get acceptanceOperation(){operationGets++;throw Error('PRIVATE_GETTER')},get node(){nodeGets++;return'22.23.2'},image:'20261012.322.1',unrelated:'PRIVATE_DATA'}
 const out=receipt('WORKER',false,0,runtime);assert.equal(operationGets,0);assert.equal(nodeGets,1);assert.equal(out.node,'22.23.2');assert.equal(out.image,'20261012.322.1');assert.equal(out.acceptanceOperation,undefined);assert.equal(JSON.stringify(out).includes('PRIVATE'),false)
})
test('operation descriptor failures and hostile values are omitted without invoking their contents',()=>{
 const api=actualOperationProjection464();let gets=0
 const runtime=new Proxy({acceptanceOperation:'WORKER_API'},{getOwnPropertyDescriptor(){throw Error('PRIVATE_DESCRIPTOR')},get(){gets++;throw Error('PRIVATE_GET')}})
 assert.equal(api.project(runtime),undefined);assert.equal(gets,0)
 const value=Object.defineProperty({},'toString',{get(){gets++;throw Error('PRIVATE_COERCION')}})
 assert.equal(receipt('WORKER',false,0,{acceptanceOperation:value}).acceptanceOperation,undefined);assert.equal(gets,0)
 // Legacy runtime enumeration can still throw for a hostile whole Proxy; no new blanket claim.
 assert.throws(()=>receipt('WORKER',false,0,runtime));assert.equal(JSON.stringify(receipt('WORKER',false,0,{})).includes('PRIVATE'),false)
})
async function actualOperationWorker464(mode){
 let now=0,created=0,targetCalls=0
 const chrome={runtime:{onInstalled:{addListener(){}}},tabs:{async create(options){created++;assert.equal(options.url,'about:blank');if(mode==='CREATE')throw Error('PRIVATE_CREATE');return{id:41}}},debugger:{async getTargets(){targetCalls++;return mode==='TARGET'?[]:[{id:'OWNED-TARGET',tabId:41,type:'page',url:'about:blank'}]}}}
 const wc={BrowserBridge:class{},PageSanitizer:class{},WSClient:class{},chrome};vm.createContext(wc)
 vm.runInContext(ts.transpileModule(worker.replace(/^import .+$/gm,''),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText,wc)
 const realWorker={async workerScriptReady(){return true},async evaluate(expression){if(mode==='API'&&expression.startsWith('typeof'))return'undefined';return await vm.runInContext(expression,wc)}}
 const c={BOUNDS,stage:'CHROMIUM',cases:0,runtime:{},chromiumStartup:undefined,xvfbStartup:undefined,xvfb:undefined,displayProof:undefined,xvfbSpawnedAt:undefined,observeXvfbWait464,Date:{now:()=>now},Math,URL,Number,assert,endpoint:'http://127.0.0.1:1',AbortSignal:{timeout(){return{}}},remaining:()=>120000,profileRead:false,cleanupOkay:true,active:new Set(),parts:['1'],WebSocket:class{},
  async fetch(){if(mode==='FETCH')throw Error('PRIVATE_FETCH');return{async json(){if(mode==='PARSE')throw Error('PRIVATE_PARSE');return mode==='MISSING'?[]:[{type:'service_worker',url:'chrome-extension://'+'a'.repeat(32)+'/worker.js',webSocketDebuggerUrl:'ws://127.0.0.1/OWNED'}]}}},
  setTimeout(f){now+=10001;f()},CDP:{async connect(){if(mode==='CONNECT')throw Error('PRIVATE_CONNECT');return realWorker}},console:{log(text){c.out=JSON.parse(text)}}}
 vm.createContext(c);vm.runInContext(harness.slice(harness.indexOf('const STAGES ='),harness.indexOf('\nfunction deferred()')).replace('export function','function'),c)
 const a=harness.indexOf("    stage='WORKER'"),b=harness.indexOf('    const secret=',a),ca=harness.indexOf('  } catch { /* Nothing'),cb=harness.indexOf('\n  finally {',ca),tail=harness.slice(harness.indexOf('  const out=receipt(stage'),harness.indexOf('\n}\nif(process.argv'))
 const code=await vm.runInContext('async function phase(){try{'+harness.slice(a,b)+harness.slice(ca,cb)+'\n'+tail+'};phase()',c)
 return{out:c.out,code,created,targetCalls}
}
test('actual WORKER and catch distinguish seven original same-DTO refusal sites without reflecting errors',async()=>{
 const results=[]
 for(const [mode,operation]of [['FETCH','WORKER_DISCOVER_FETCH'],['PARSE','WORKER_DISCOVER_PARSE'],['MISSING','WORKER_FOUND'],['CONNECT','WORKER_CONNECT'],['API','WORKER_API'],['CREATE','WORKER_CREATE'],['TARGET','WORKER_TARGET']]){
  const r=await actualOperationWorker464(mode);assert.equal(r.code,1);assert.equal(r.out.stage,'WORKER');assert.equal(r.out.cases,0);assert.equal(r.out.passed,false);assert.equal(r.out.acceptanceOperation,operation);assert.equal(JSON.stringify(r.out).includes('PRIVATE'),false);results.push(r.out.acceptanceOperation)
 }
 assert.equal(new Set(results).size,7)
})
test('actual AST operation writes use only the complete fixed catalog; cleanup never updates it',()=>{
 const source=ts.createSourceFile('actual-hosted.mjs',harness,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS),written=new Set()
 const add=node=>{if(ts.isStringLiteral(node))written.add(node.text);else if(ts.isConditionalExpression(node)){add(node.whenTrue);add(node.whenFalse)}else assert.fail('operation assignment must be closed literal')}
 function visit(node){if(ts.isVariableDeclaration(node)&&node.name.getText(source)==='operation')add(node.initializer);if(ts.isBinaryExpression(node)&&node.operatorToken.kind===ts.SyntaxKind.EqualsToken&&ts.isIdentifier(node.left)&&node.left.text==='operation')add(node.right);ts.forEachChild(node,visit)}visit(source)
 assert.deepEqual([...written].sort(),Array.from(actualOperationProjection464().operations).sort())
 const a=harness.indexOf('  finally {',harness.indexOf('export async function main()')),b=harness.indexOf('\n  const out=receipt(stage',a)
 const cleanup=ts.createSourceFile('cleanup.js','async function actual(){'+harness.slice(a+'  finally {'.length,b),ts.ScriptTarget.Latest,true,ts.ScriptKind.JS)
 let writes=0;function check(node){if(ts.isBinaryExpression(node)&&node.operatorToken.kind===ts.SyntaxKind.EqualsToken&&node.left.getText(cleanup).includes('operation'))writes++;ts.forEachChild(node,check)}check(cleanup);assert.equal(writes,0)
})
async function actualOperationRestore464(mode){
 const a=mode==='moved'?harness.indexOf("    operation='NEG_MOVED_SETUP'"):harness.indexOf("    for(const kind of ['folded','loading'])"),b=mode==='moved'?harness.indexOf("    operation='COMPLETE'",a):harness.indexOf("    operation='NEG_MOVED_SETUP'",a)
 assert.ok(a>0&&b>a);let dispatch=0,opened=0,closed=0,evaluated=0
 const c={stage:'NEGATIVES',cases:0,runtime:{},chromiumStartup:undefined,xvfbStartup:undefined,xvfb:undefined,displayProof:undefined,xvfbSpawnedAt:undefined,observeXvfbWait464,Date,profileRead:false,cleanupOkay:true,active:new Set(),PAGE,assert,env:{CMSPARK_DATA_DIR:'/INERT_ONLY'},scope:{},input:{},
 async openPage(){opened++;return{async evaluate(){evaluated++;return true},close(){closed++}}},async getWire(){dispatch++;if(mode!=='loading'||dispatch===2)throw Error('PRIVATE_PRIMARY');return{success:true,data:{comparison_refusal:true}}},captureLocalPageResult(){return{data:{}}},service:{create(){throw Error('CAPTURE_REQUIRED')}},console:{log(text){c.out=JSON.parse(text)}}}
 vm.createContext(c);vm.runInContext(harness.slice(harness.indexOf('const STAGES ='),harness.indexOf('\nfunction deferred()')).replace('export function','function'),c)
 const ca=harness.indexOf('  } catch { /* Nothing'),cb=harness.indexOf('\n  finally {',ca),tail=harness.slice(harness.indexOf('  const out=receipt(stage'),harness.indexOf('\n}\nif(process.argv'))
 const code=await vm.runInContext('async function phase(){let page;try{'+harness.slice(a,b)+harness.slice(ca,cb)+'\n'+tail+'};phase()',c)
 return{out:c.out,code,dispatch,opened,closed,evaluated}
}
test('actual negative finally restoration remains last-entered and never disguises failure as first-failure evidence',async()=>{
 for(const [mode,operation,dispatch,opened]of [['folded','NEG_FOLDED_RESTORE',1,2],['loading','NEG_LOADING_RESTORE',2,4],['moved','NEG_MOVED_RESTORE',1,2]]){
  const r=await actualOperationRestore464(mode);assert.equal(r.out.acceptanceOperation,operation);assert.equal(r.out.passed,false);assert.equal(r.code,1);assert.equal(r.dispatch,dispatch);assert.equal(r.opened,opened);assert.equal(r.closed,opened);assert.equal(r.evaluated,opened);assert.equal(JSON.stringify(r.out).includes('PRIVATE_PRIMARY'),false)
 }
})
async function actualOperationCleanup464(late){
 const a=harness.indexOf('  finally {',harness.indexOf('export async function main()')),b=harness.indexOf('\n}',a),part=harness.slice(a+'  finally {'.length,b),split=part.indexOf('\n  }\n  const out=')
 const helpers=harness.slice(harness.indexOf('function cleanupRemaining('),harness.indexOf('export async function main()'))
 let deleted=0,cleared=0
 const c={stage:'COMPLETE',cases:11,runtime:{acceptanceOperation:'COMPLETE'},operation:'COMPLETE',profileRead:true,cleanupOkay:true,supplier:undefined,forward:undefined,esbuild:undefined,buildTask:undefined,buildSettled:true,server:undefined,browser:undefined,chromium:undefined,xvfb:undefined,owned:'/INERT_ONLY',sockets:new Set(),active:new Set(),deadline:120000,expired:false,timer:{},Date:{now:()=>late?120000:1000},fs:{rmSync(){deleted++}},clearTimeout(){cleared++},refusal(){throw Error('INERT_DEADLINE')},console:{log(text){c.out=JSON.parse(text)}}}
 vm.createContext(c);vm.runInContext(harness.slice(harness.indexOf('const STAGES ='),harness.indexOf('\nfunction deferred()')).replace('export function','function'),c)
 const code=await vm.runInContext(helpers+'\nasync function actual(){'+part.slice(0,split)+part.slice(split+'\n  }'.length)+'};actual()',c)
 return{out:c.out,code,operation:c.operation,deleted,cleared}
}
test('actual outer cleanup preserves operation snapshot and original pass/fail and directory retention decisions',async()=>{
 const fast=await actualOperationCleanup464(false);assert.equal(fast.out.passed,true);assert.equal(fast.code,0);assert.equal(fast.deleted,1);assert.equal(fast.out.acceptanceOperation,'COMPLETE')
 const late=await actualOperationCleanup464(true);assert.equal(late.out.passed,false);assert.equal(late.out.stage,'CLEANUP');assert.equal(late.out.cleanupError,'DEADLINE');assert.equal(late.code,1);assert.equal(late.deleted,0);assert.equal(late.out.acceptanceOperation,'COMPLETE')
 assert.equal(fast.operation,'COMPLETE');assert.equal(late.operation,'COMPLETE');assert.equal(fast.cleared,1);assert.equal(late.cleared,1)
})
test('actual main preflight catch attaches finite operation without process or owned filesystem activity',async()=>{
 let printed,effects=0;const forbidden=()=>{effects++;throw Error('DENIED')}
 const a=harness.indexOf('async function stopped('),b=harness.indexOf('if(process.argv[1]')
 const c={process:{env:{},platform:'linux'},BOUNDS,preflight,receipt,SOURCE_PIN_SHA256,clearTimeout,console:{log:s=>{printed=JSON.parse(s)}},spawn:forbidden,fs:{mkdtempSync:forbidden}}
 vm.createContext(c);vm.runInContext(harness.slice(a,b).replace('export async function','async function'),c)
 assert.equal(await c.main(),1);assert.equal(printed.acceptanceOperation,'PREFLIGHT');assert.equal(printed.passed,false);assert.equal(effects,0)
})


// Worker entry evaluation can finish after its inspectable target is connected.
function actualWorkerScriptClient464(reply=()=>({})) {
 const sockets=[],timers=new Map();let timerId=0
 class Socket extends EventEmitter {
  constructor(){super();sockets.push(this)}
  send(text){const message=JSON.parse(text);this.emit('message',Buffer.from(JSON.stringify({id:message.id,result:reply(message)})))}
  terminate(){this.emit('close')}
  close(){this.emit('close')}
 }
 const c={Map,Error,BOUNDS,once,refusal(code){throw Error(code)},setTimeout(fn,ms){timers.set(++timerId,{fn,ms});return timerId},clearTimeout(id){timers.delete(id)}}
 vm.createContext(c)
 vm.runInContext(harness.slice(harness.indexOf('function deferred()'),harness.indexOf('async function waitForFile('))+'\n'+harness.slice(harness.indexOf('class CDP {'),harness.indexOf('function cleanupRemaining('))+'\nthis.CDP=CDP',c)
 return{CDP:c.CDP,Socket,sockets,timers,loaded(socket){socket.emit('message',Buffer.from(JSON.stringify({method:'Inspector.workerScriptLoaded',params:{}})))}}
}
const workerScriptFlush464=async()=>{for(let i=0;i<20;i++)await Promise.resolve()}
test('actual CDP captures script-completion notification before connect continuation',async()=>{
 const a=actualWorkerScriptClient464(),connecting=a.CDP.connect(a.Socket,'ws://OWNED')
 assert.equal(a.sockets.length,1);a.sockets[0].emit('open');a.loaded(a.sockets[0])
 const client=await connecting;assert.equal(await client.workerScriptReady(40),true);assert.equal(a.timers.size,0)
 client.abort();await assert.rejects(()=>client.workerScriptReady(40),/CDP_CLOSED/)
})
test('actual worker readiness waits only for its own script-completion event',async()=>{
 const a=actualWorkerScriptClient464(),socket=new a.Socket(),client=new a.CDP(socket);let outcome='pending'
 const waiting=client.workerScriptReady(40).then(()=>{outcome='ready'})
 socket.emit('message',Buffer.from(JSON.stringify({method:'Runtime.executionContextCreated',params:{}})))
 await workerScriptFlush464();assert.equal(outcome,'pending');assert.equal(a.timers.size,1)
 a.loaded(socket);await waiting;assert.equal(outcome,'ready');assert.equal(a.timers.size,0);assert.equal(client.workerWaiter,undefined)
})
test('actual worker readiness closes, aborts and times out without leaving a waiter or late success',async()=>{
 for(const kind of ['close','abort','timeout']){
  const a=actualWorkerScriptClient464(),socket=new a.Socket(),client=new a.CDP(socket)
  const promise=client.workerScriptReady(40),rejected=assert.rejects(promise)
  if(kind==='close')socket.emit('close');else if(kind==='abort')client.abort();else{const timer=[...a.timers.values()].find(x=>x.ms===40);assert.ok(timer);timer.fn()}
  await rejected;assert.equal(a.timers.size,0);assert.equal(client.workerWaiter,undefined)
  a.loaded(socket);await assert.rejects(promise)
 }
})
test('actual worker readiness refuses invalid and duplicate pending budgets without extra waits',async()=>{
 const a=actualWorkerScriptClient464(),socket=new a.Socket(),client=new a.CDP(socket)
 for(const ms of [undefined,0,-1,NaN,Infinity,0.5,60001])await assert.rejects(()=>client.workerScriptReady(ms),/INVALID_WORKER_READY_BUDGET/)
 assert.equal(a.timers.size,0)
 const waiting=client.workerScriptReady(40);await assert.rejects(()=>client.workerScriptReady(40),/WORKER_READY_ALREADY_PENDING/);assert.equal(a.timers.size,1)
 a.loaded(socket);await waiting;assert.equal(a.timers.size,0)
})
async function actualWorkerEntryOrder464(mode){
 const realm=vm.createContext({});let evaluations=0,apiBeforeLoaded=0,loaded=false,printed
 const a=actualWorkerScriptClient464(message=>{
  assert.equal(message.method,'Runtime.evaluate');evaluations++;if(!loaded)apiBeforeLoaded++
  try{const value=vm.runInContext(message.params.expression,realm);return{result:{type:typeof value,value}}}
  catch{return{exceptionDetails:{text:'INERT_ENTRY_NOT_EXECUTED'}}}
 })
 const c={BOUNDS,Date:{now:()=>0},Math,Number,URL,assert,stage:'CHROMIUM',operation:'CHROMIUM_CONNECT',cases:0,runtime:{},chromiumStartup:undefined,xvfbStartup:undefined,xvfb:undefined,displayProof:undefined,xvfbSpawnedAt:undefined,observeXvfbWait464,profileRead:false,cleanupOkay:true,remaining:()=>120000,endpoint:'http://127.0.0.1:1',parts:['1'],active:new Set(),WebSocket:a.Socket,CDP:a.CDP,AbortSignal:{timeout:()=>({})},refusal(code){throw Error(code)},receipt,console:{log(text){printed=JSON.parse(text)}},async fetch(){return{async json(){return[{type:'service_worker',url:'chrome-extension://'+'a'.repeat(32)+'/worker.js',webSocketDebuggerUrl:'ws://127.0.0.1/OWNED'}]}}}}
 vm.createContext(c)
 const start=harness.indexOf("    stage='WORKER'"),end=harness.indexOf("    operation='WORKER_CREATE'",start),ca=harness.indexOf('  } catch { /* Nothing'),cb=harness.indexOf('\n  finally {',ca),tail=harness.slice(harness.indexOf('  const out=receipt(stage'),harness.indexOf('\n}\nif(process.argv'))
 const task=vm.runInContext('async function phase(){try{'+harness.slice(start,end)+'this.apiCheckCompleted=true;'+harness.slice(ca,cb)+'\n'+tail+'};phase()',c)
 await workerScriptFlush464();assert.equal(a.sockets.length,1)
 const finishScript=()=>{loaded=true;if(mode!=='missing-api')vm.runInContext('globalThis.cmspark464={configure(){return true}}',realm);a.loaded(a.sockets[0])}
 if(mode==='cached'){loaded=true;vm.runInContext('globalThis.cmspark464={configure(){return true}}',realm)}
 a.sockets[0].emit('open')
 if(mode==='cached')a.loaded(a.sockets[0]);else{await workerScriptFlush464();assert.equal(evaluations,0);if(mode==='close')a.sockets[0].emit('close');else finishScript()}
 const code=await task;assert.equal(code,1);assert.equal(printed.passed,false);assert.equal(printed.cases,0);assert.equal(printed.acceptanceOperation,mode==='late'||mode==='cached'?undefined:'WORKER_API');assert.equal(JSON.stringify(printed).includes('INERT_ENTRY'),false);assert.equal(a.timers.size,0)
 return{apiCheckCompleted:c.apiCheckCompleted===true,evaluations,apiBeforeLoaded,printed}
}
test('actual WORKER API waits for script evaluation and still refuses a loaded script with no API',async()=>{
 for(const mode of ['late','cached','missing-api','close']){
  const r=await actualWorkerEntryOrder464(mode);assert.equal(r.apiCheckCompleted,mode==='late'||mode==='cached');assert.equal(r.apiBeforeLoaded,0);assert.equal(r.evaluations,mode==='close'?0:1)
 }
})
test('actual WORKER readiness and API evaluation share the original60s and remaining outer budget',async()=>{
 const start=harness.indexOf('    const workerApiDeadline='),end=harness.indexOf("    operation='WORKER_CREATE'",start);assert.ok(start>0&&end>start)
 for(const [readyCost,evalCost,outer,expected]of [[40000,19999,120000,true],[40000,20000,120000,false],[25000,4999,30000,true],[25000,5000,30000,false],[60000,0,120000,false]]){
  let now=0,readyBudget,evalBudget,evaluated=0
  const c={BOUNDS,Date:{now:()=>now},Math,assert,remaining:()=>outer-now,refusal(code){throw Error(code)},worker:{async workerScriptReady(ms){readyBudget=ms;now+=readyCost;return true},async evaluate(expression,awaited,ms){evaluated++;assert.equal(expression,'typeof globalThis.cmspark464.configure');assert.equal(awaited,false);evalBudget=ms;now+=evalCost;return'function'}}}
  vm.createContext(c);let okay=true;try{await vm.runInContext('async function phase(){'+harness.slice(start,end)+'};phase()',c)}catch{okay=false}
  assert.equal(okay,expected);assert.equal(readyBudget,Math.min(60000,outer));if(evaluated)assert.equal(evalBudget,Math.min(60000,outer)-readyCost);else assert.equal(readyCost,60000)
 }
})


// Execute the complete actual fixture require statement with native path dialects.
// These are source/layout controls, not a recorded Windows test execution.
function actualComparisonFixture464(source, dialect, dirname) {
  const ast=ts.createSourceFile('github-comparison-464.test.ts',source,ts.ScriptTarget.Latest,true)
  const declarations=ast.statements.filter(n=>ts.isVariableStatement(n)&&n.declarationList.declarations.some(d=>d.name.getText(ast)==='fixture'))
  assert.equal(declarations.length,1)
  const statement=declarations[0].getText(ast);let resolved,calls=0
  vm.runInNewContext(statement,{path:dialect,__dirname:dirname,require(file){calls++;resolved=file;return Object.freeze({inert:true})}},{timeout:1000})
  assert.equal(calls,1);return resolved
}
test('actual comparison fixture require resolves Win32 and POSIX source/compiled layouts on LF and CRLF',()=>{
  const source=fs.readFileSync(path.join(repo,'companion/tests/github-comparison-464.test.ts'),'utf8')
  const cases=[
    [path.win32,'D:\\owned\\cmspark\\companion','tests'],
    [path.win32,'D:\\owned\\cmspark\\companion','.test-dist\\tests'],
    [path.posix,'/owned/cmspark/companion','tests'],
    [path.posix,'/owned/cmspark/companion','.test-dist/tests'],
    [path.posix,'/owned/.test-dist/archive/companion','tests'],
    [path.win32,'D:\\owned\\.test-dist\\archive\\companion','tests'],
    [path.posix,'/owned/.test-dist-copy/companion','tests'],
    [path.win32,'D:\\owned\\with space 中文\\companion','.test-dist\\tests'],
  ]
  for(const newline of ['\n','\r\n'])for(const [dialect,companion,relative]of cases){
    const dirname=dialect.join(companion,relative),expected=dialect.join(companion,'tests','fixtures','github-comparison-dom-464.cjs')
    assert.equal(actualComparisonFixture464(source.replace(/\r?\n/g,newline),dialect,dirname),expected,JSON.stringify({dirname,newline}))
  }
})
test('source-only CJS fixture retains actual repository root on both native path dialects',()=>{
  const source=fs.readFileSync(path.join(repo,'companion/tests/fixtures/github-comparison-dom-464.cjs'),'utf8')
  const statement=source.split(/\r?\n/).find(line=>line.startsWith('const repo=path.resolve('));assert.ok(statement)
  for(const [dialect,root]of [[path.win32,'D:\\owned\\cmspark'],[path.posix,'/owned/cmspark']]){
    const dirname=dialect.join(root,'companion','tests','fixtures'),context={path:dialect,__dirname:dirname,Map}
    vm.runInNewContext(statement+'\nthis.actual=repo;',context,{timeout:1000});assert.equal(context.actual,root)
  }
})

test('actual extension comparison root resolves Win32 and POSIX source/compiled layouts on LF and CRLF',()=>{
  const source=fs.readFileSync(path.join(repo,'chrome-extension/tests/github-comparison-464.test.ts'),'utf8')
  const cases=[
    [path.win32,'D:\\owned\\cmspark','tests'],[path.win32,'D:\\owned\\cmspark','.test-dist\\tests'],
    [path.posix,'/owned/cmspark','tests'],[path.posix,'/owned/cmspark','.test-dist/tests'],
    [path.posix,'/owned/.test-dist/archive','tests'],[path.win32,'D:\\owned\\.test-dist\\archive','tests'],
    [path.posix,'/owned/.test-dist-copy','tests'],[path.win32,'D:\\owned\\with space 中文','.test-dist\\tests'],
  ]
  for(const newline of ['\n','\r\n'])for(const [dialect,root,relative]of cases){
    const text=source.replace(/\r?\n/g,newline),ast=ts.createSourceFile('extension.ts',text,ts.ScriptTarget.Latest,true)
    const declarations=ast.statements.filter(n=>ts.isVariableStatement(n)&&n.declarationList.declarations.some(d=>d.name.getText(ast)==='repoRoot'));assert.equal(declarations.length,1)
    const dirname=dialect.join(root,'chrome-extension',relative),context={path:dialect,__dirname:dirname}
    vm.runInNewContext(declarations[0].getText(ast)+'\nthis.actual=repoRoot;',context,{timeout:1000});assert.equal(context.actual,root,JSON.stringify({dirname,newline}))
  }
})
