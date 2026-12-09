/** Source/formatter/inverse contracts only. No Swift/C/C++ compiler or native execution. */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import {createHash} from 'node:crypto'
import {desktopLocalFixture} from '../desktop-mcp-fixture.mjs'
import {restoreCloseObservation476} from './observation-788-inverse.mjs'
import {restoreHostTick} from './host-tick-inverse.cjs'
import {restoreSuccessTiming476} from './success-timing-inverse.cjs'
import {pairs as localAcpPhasePairs} from './local-acp-phase-inverse.cjs'
const root=new URL('../../',import.meta.url),read=rel=>fs.readFileSync(new URL(rel,root),'utf8')
const methods=['desktop.local.state','desktop.terminal.open','desktop.terminal.input','desktop.terminal.resize','desktop.terminal.ack','desktop.terminal.ping','desktop.terminal.close','desktop.terminal.return','desktop.agent.start','desktop.agent.prompt','desktop.agent.cancel']
test('both native finite method grammars agree with exactly eleven approved local methods',()=>{
 const cpp=read('src/desktop/native/DesktopHost.cpp'),swift=read('src/desktop/native/DesktopHost.swift'),c=cpp.match(/static bool local_method[^\n]+/)[0],s=swift.match(/static let localMethods[^\n]+/)[0]
 for(const body of [c,s])assert.deepEqual([...body.matchAll(/"(desktop\.[a-z.]+)"/g)].map(v=>v[1]),methods)
 assert.match(cpp,/local_requests\[native\]=\{pending,type,operation\}/);assert.match(swift,/localRequests\[native\]=\(pending,type,operation\)/)
 assert.match(cpp,/kind!=L"agent-permission"&&!std::any_of\(local_requests/);assert.match(swift,/kind != "agent-permission" \{guard localRequests.values.contains/)
})
test('actual launcher snprintf formats emit version10 while malformed controls retain their intentional protocol faults',()=>{
 for(const file of ['src/desktop/native/launcher.c','tests/fixtures/desktop-480/synchronize-handle-probe.c','tests/fixtures/desktop-480/windows-inheritance.c','tests/fixtures/desktop-480/windows-malformed-bootstrap.c']){
  const formats=[...read(file).matchAll(/"((?:\\.|[^"\\])*)"/g)].map(m=>JSON.parse('"'+m[1]+'"')).filter(s=>s.includes('"issued_method_set_version"'))
  assert.ok(formats.length>=1);for(const format of formats){assert.equal(/"issued_method_set_version":10/.test(format),true);for(const old of [7,8,9])assert.equal(new RegExp('"issued_method_set_version":'+old+'(?=[,}])').test(format),false);assert.ok(format.includes('"protocol_version"'))}
 }
})
test('native local acceptance generation is reversible over both source and controller newline conventions',()=>{
 for(const language of ['cpp','swift'])for(const sourceEol of ['\n','\r\n'])for(const fixtureEol of ['\n','\r\n']){
  const source=read('src/desktop/native/DesktopHost.'+language).replace(/\r\n/g,'\n').replace(/\n/g,sourceEol),fixture=read('tests/fixtures/desktop-476/local-acceptance.'+language).replace(/\r\n/g,'\n').replace(/\n/g,fixtureEol),form=read('tests/fixtures/desktop-476/local-form.js'),actual=desktopLocalFixture(language,source,fixture,form)
  assert.equal(actual.inverse,source);assert.ok(actual.source.includes('D476_LOCAL_DONE'));assert.ok(actual.source.includes('D476.local.complete'));assert.ok(actual.source.includes('77'));assert.ok(actual.source.includes(language==='cpp'?'D476LocalAcceptance::confirmation(*this)':'D476LocalAcceptance.confirmation(self)'))
  assert.throws(()=>desktopLocalFixture(language,source+source,fixture,form),/ANCHOR/)
 }
})
test('style-only HTML placeholders are unique and all other original CSP directives are unchanged',()=>{
 const html=read('src/desktop/assets/index.html'),csp=html.match(/http-equiv="Content-Security-Policy" content="([^"]+)"/)[1]
 for(const token of ['__CMSPARK_STYLE_NONCE_CSP__','__CMSPARK_STYLE_NONCE_META__'])assert.equal(html.split(token).length,2)
 for(const part of ["default-src 'none'","script-src 'self'","connect-src 'none'","frame-src 'none'","object-src 'none'","base-uri 'none'","form-action 'none'"])assert.ok(csp.split(';').map(s=>s.trim()).includes(part))
 assert.ok(csp.includes("style-src-elem 'self' 'nonce-__CMSPARK_STYLE_NONCE_CSP__'"));assert.equal(csp.includes('unsafe-inline'),false);assert.equal(csp.includes('unsafe-eval'),false)
 const cpp=read('src/desktop/native/DesktopHost.cpp'),swift=read('src/desktop/native/DesktopHost.swift');assert.match(cpp,/style_nonce=random_id\(\)\+random_id\(\)/);assert.match(cpp,/data.find\(marker,at\+1\)!=std::string::npos/);assert.match(swift,/bundledScheme\?\.newDocument\(\)/);assert.match(swift,/UUID\(\).uuidString\+UUID\(\).uuidString/);assert.match(swift,/components\(separatedBy:\$0\).count==2/)
})

test('composed picker and local-work families preserve every normal host byte in both EOL conventions',async()=>{
 const hooks=await import('../desktop-mcp-fixture.mjs'),{desktopAcceptanceVariant}=await import('../build-desktop-windows.mjs')
 for(const language of ['cpp','swift'])for(const eol of ['\n','\r\n']){
  const source=read('src/desktop/native/DesktopHost.'+language).replace(/\r?\n/g,eol),fixture=n=>read('tests/fixtures/desktop-476/'+n+'.'+language),form=n=>read('tests/fixtures/desktop-476/'+n+'-form.js')
  const base=fixture('native-acceptance')
  const variants=[
   hooks.desktopMcpFixture(language,source,base,form('native')),
   hooks.desktopMetadataFixture(language,source,base,form('metadata'),fixture('metadata-acceptance')),
   hooks.desktopDialogFixture(language,source,base,form('dialog'),fixture('dialog-acceptance')),
   hooks.desktopResourceFixture(language,source,fixture('resource-acceptance'),form('resource')),
   hooks.desktopWorkspaceFixture(language,source,fixture('workspace-acceptance'),form('workspace')),
   hooks.desktopLocalFixture(language,source,fixture('local-acceptance'),form('local')),
   desktopAcceptanceVariant(language,source,read('tests/fixtures/desktop-480/native-acceptance.'+language))
  ]
  for(const actual of variants){assert.equal(actual.inverse,source);assert.ok(actual.source.length>source.length)}
  const picker=language==='cpp'?'picker_current(workspace_selection)':'pickerCurrent(selection)',local=language==='cpp'?'void retire_local()':'func retireLocal()',deadline=language==='cpp'?'WM_TIMER&&w==workspace_picker_timer':'p.timer=Timer.scheduledTimer'
  for(const token of [picker,local,deadline])assert.ok(source.includes(token))
  assert.equal(source.includes('pickFolderNative('),false)
 }
})


// Fixed first-failure observations only. No native module/GUI or parent callback imports.
import vm from 'node:vm'
import {types as observationTypes772} from 'node:util'
import {createRequire} from 'node:module'
const ts705=createRequire(import.meta.url)('typescript')
const localForm705=()=>read('tests/fixtures/desktop-476/local-form.js')
const localMeta705=()=>read('tests/desktop-native-thread-metadata-476.test.ts')
// Complete the projected receiver/finally closure with its actual inert observer.
// Extract only this factory; never import or execute the owning native test module.
function confirmationScope772(scope){
 const source=read('tests/fixtures/native-confirmation-observer-772.ts'),ast=ts705.createSourceFile('observer772.ts',source,ts705.ScriptTarget.Latest,true)
 assert.equal(ast.parseDiagnostics.length,0)
 const factories=ast.statements.filter(node=>ts705.isFunctionDeclaration(node)&&node.name?.text==='createConfirmationObservation772')
 assert.equal(factories.length,1,'actual observation factory')
 const code=ts705.transpileModule(factories[0].getText(ast).replace(/^export /,''),{compilerOptions:{target:ts705.ScriptTarget.ES2022}}).outputText
 scope.types=observationTypes772
 vm.runInNewContext(code+';globalThis.confirmationObservation772=createConfirmationObservation772("LOCAL",()=>0,()=>{});',scope)
 return scope
}
function assertProjectedObservation772(scope){
 assert.equal(scope.confirmationObservation772.snapshot('ABORT').native.length,0)
 scope.receive(JSON.stringify({type:'system.ping',id:'D476_CF_LOCAL_1_1_0_1'}))
 assert.deepEqual(JSON.parse(JSON.stringify(scope.confirmationObservation772.snapshot('ABORT').native)),[[1,1,0,true]])
}

function firstParser705(){const text=localMeta705(),ast=ts705.createSourceFile('metadata.ts',text,ts705.ScriptTarget.Latest,true),fn=ast.statements.find(n=>ts705.isFunctionDeclaration(n)&&n.name?.text==='parseLocalFirstSite705');assert.ok(fn,'actual closed parser');const js=ts705.transpileModule(fn.getText(ast).replace('export ',''),{compilerOptions:{target:ts705.ScriptTarget.ES2022}}).outputText,scope={};vm.runInNewContext(js+';globalThis.actual=parseLocalFirstSite705',scope);return scope.actual}
function renderer705(source,kind,loggerFault=false){const out=[],events={},button={disabled:kind==='disabled',focus(){},getAttribute(){return 'native-local-A'}},nodes={status:{textContent:''},list:{querySelectorAll(){return kind==='row'?[]:[button]}},'local-terminal-open':kind==='missing'?undefined:button,'local-terminals':{querySelector(){return kind==='textarea'?null:button}}};const scope={documentGeneration:'owned',Uint8Array,TextDecoder,atob,document:{getElementById:id=>nodes[id],addEventListener:(n,f)=>events[n]=f},window:{cmsparkDesktopReceive(){return true},chrome:{webview:{postMessage:f=>{if(loggerFault&&f.id.startsWith('D476_LOCAL_FIRST_'))throw Error('OWNED_LOGGER');out.push(f.id)}}}}};vm.runInNewContext(source,scope);const receive=scope.window.cmsparkDesktopReceive;receive({type:'thread.list'});if(kind==='key')events.keydown({key:'Enter',isTrusted:false});if(!['row','key'].includes(kind)){receive({type:'desktop.local.state.result',ok:kind!=='state',state:{bound:kind!=='unbound'}});if(!['state','unbound','disabled','missing'].includes(kind)){receive({type:'desktop.terminal.open.result',ok:kind!=='open',thread_id:'native-local-A',operation_id:'owned-op'});if(kind==='data')receive({type:'desktop.terminal.data',thread_id:'native-local-A',operation_id:'owned-op',seq:1,b64:'!invalid!'})}}return{out,receive,events}}
test('705 actual renderer first sites distinguish early failures and never suppress the original FAIL',()=>{
 const expected={row:2,key:3,state:5,unbound:5,disabled:1,missing:1,open:7,textarea:8,data:9}
 for(const source of [localForm705(),localForm705().replace(/\r?\n/g,'\r\n')])for(const [kind,site]of Object.entries(expected)){
  const f=renderer705(source,kind);assert.deepEqual(f.out.filter(x=>x.startsWith('D476_LOCAL_FIRST_')),[`D476_LOCAL_FIRST_R_${site}`]);assert.equal(f.out.filter(x=>x==='D476_LOCAL_FAIL').length,1,kind)
  f.events.keydown({key:'Enter',isTrusted:false});assert.equal(f.out.filter(x=>x.startsWith('D476_LOCAL_FIRST_')).length,1);assert.equal(f.out.filter(x=>x==='D476_LOCAL_FAIL').length,2)
  const bad=renderer705(source,kind,true);assert.equal(bad.out.filter(x=>x==='D476_LOCAL_FAIL').length,1,'logger fault must retain original FAIL')
 }
})
test('705 actual Node first-site parser is closed for all origins and never coerces inputs',()=>{
 const parse=firstParser705();for(const [origin,max]of [['R',17],['W',13],['M',8]])for(let site=1;site<=max;site++){const out=parse(`D476_LOCAL_FIRST_${origin}_${site}`);assert.equal(out.origin,origin);assert.equal(out.site,site)}
 let traps=0;const proxy=new Proxy({},{get(){traps++;throw 1},getPrototypeOf(){traps++;throw 1}}),revoked=Proxy.revocable({},{});revoked.revoke();const getter=Object.defineProperty({},'toString',{get(){traps++;throw 1}})
 for(const v of [undefined,null,proxy,revoked.proxy,getter,{},[],1,'','D476_LOCAL_FIRST_R_0','D476_LOCAL_FIRST_R_18','D476_LOCAL_FIRST_W_14','D476_LOCAL_FIRST_M_9','D476_LOCAL_FIRST_X_1','D476_LOCAL_FIRST_R_01','D476_LOCAL_FIRST_R_1\n','D476_LOCAL_FIRST_R_1\r','D476_LOCAL_FIRST_R_1\u2028','D476_LOCAL_FIRST_R_1_PRIVATE','D476_LOCAL_FIRST_R_1'.repeat(10)])assert.equal(parse(v),null);assert.equal(traps,0)
})
function cppFirst705(){const source=read('tests/fixtures/desktop-476/local-acceptance.cpp'),pick=name=>{const start=source.indexOf(`${name}(Desktop& h,wchar_t const* id) noexcept {`);assert.ok(start>=0,'actual native fixed helper '+name);return source.slice(start+source.slice(start).indexOf('{')+1,source.indexOf('\n}',start))};const lower=s=>s.replace(/static wchar_t const\* known\[\]=\{/g,'const known=[').replace(/\};/g,'];').replace(/\bL"/g,'"').replace(/std::wstring\(id\)/g,'allocate705(id)').replace(/std::wcscmp\(id,name\)==0/g,'compare705(id,name)===0').replace(/for\(auto name:known\)/g,'for(const name of known)').replace(/bool accepted=/g,'let accepted=').replace(/catch\(\.\.\.\)/g,'catch');return{source,observe:lower(pick('D476LocalAcceptance::observe')),forward:lower(pick('D476LocalAcceptance::rendererSite'))}}
test('705 actual native first-site helpers are single-shot closed and preserve literal FAIL emissions',()=>{
 const c=cppFirst705();for(const fault of [false,true]){const calls=[],s={firstNative:false,firstRenderer:false,allocate705:id=>String(id),compare705:(id,name)=>id===name?0:1,emit(_,id){if(fault&&id!=='D476_LOCAL_FAIL')throw Error('OWNED_SINK');calls.push(id)}};vm.runInNewContext('globalThis.observe=(h,id)=>{'+c.observe+'};globalThis.forward=(h,id)=>{'+c.forward+'}',s);s.observe({},'D476_LOCAL_FIRST_W_1');s.observe({},'D476_LOCAL_FIRST_W_2');s.emit({},'D476_LOCAL_FAIL');assert.equal(calls.filter(x=>x==='D476_LOCAL_FAIL').length,1);assert.equal(calls.filter(x=>x.startsWith('D476_LOCAL_FIRST_W_')).length,fault?0:1);assert.equal(s.forward({},'D476_LOCAL_FIRST_R_1_PRIVATE'),false);assert.equal(s.forward({},'D476_LOCAL_FIRST_W_1'),false);assert.equal(s.forward({},'D476_LOCAL_FIRST_R_2'),true);assert.equal(s.forward({},'D476_LOCAL_FIRST_R_3'),true);assert.equal(calls.filter(x=>x.startsWith('D476_LOCAL_FIRST_R_')).length,fault?0:1)}
 assert.equal([...c.source.matchAll(/emit\(h,L"D476_LOCAL_FAIL"\)/g)].length,13);for(let n=1;n<=13;n++)assert.ok(c.source.includes(`observe(h,L"D476_LOCAL_FIRST_W_${n}"),emit(h,L"D476_LOCAL_FAIL")`));assert.match(c.source,/if\(rendererSite\(h,id\.c_str\(\)\)\)return;/)
 const swift=read('tests/fixtures/desktop-476/local-acceptance.swift');assert.equal([...swift.matchAll(/emit\(h,"D476_LOCAL_FAIL"\)/g)].length,8);for(let n=1;n<=8;n++)assert.ok(swift.includes(`observe(h,"D476_LOCAL_FIRST_M_${n}");emit(h,"D476_LOCAL_FAIL")`));assert.match(swift,/if rendererSite\(h,id\)\{return\}/);assert.match(swift,/try\? JSONSerialization.data/);assert.match(swift,/task.send\(\.string\(text\)\)\{_ in\}/);assert.doesNotMatch(swift,/D476_LOCAL_FIRST_.*\\\(/)
})
test('705 actual authenticated receiver keeps the first closed site and does not manufacture FAIL or receipts',()=>{
 const source=localMeta705(),ast=ts705.createSourceFile('metadata.ts',source,ts705.ScriptTarget.Latest,true),nodes=[];function visit(n){if(ts705.isCallExpression(n)&&ts705.isPropertyAccessExpression(n.expression)&&n.expression.name.text==='on'&&n.arguments[0]?.text==='message'&&n.arguments[1]?.getText(ast).includes('parseLocalFirstSite705(frame.id)'))nodes.push(n.arguments[1]);ts705.forEachChild(n,visit)}visit(ast);assert.equal(nodes.length,1);const code=ts705.transpileModule('globalThis.receive='+nodes[0].getText(ast),{compilerOptions:{target:ts705.ScriptTarget.ES2022}}).outputText;const parse=firstParser705();for(const platform of ['win32','darwin']){let fails=0;const s=confirmationScope772({process:{platform},authenticated:true,parseLocalFocus705:focusParser705(false),localFocusResult:null,parseLocalFirstSite705:parse,localFirstSite:{R:null,W:null,M:null},required:[],receipts:new Set(),fail(){fails++}});vm.runInNewContext(code,s);const send=f=>s.receive(JSON.stringify(f));send({type:'system.ping',id:'D476_LOCAL_FIRST_R_1',extra:'OWNED_PRIVATE'});assert.equal(s.localFirstSite.R,null);s.authenticated=false;send({type:'system.ping',id:'D476_LOCAL_FIRST_R_1'});assert.equal(s.localFirstSite.R,null);s.authenticated=true;send({type:'wrong',id:'D476_LOCAL_FIRST_R_1'});assert.equal(s.localFirstSite.R,null);send({type:'system.ping',id:'D476_LOCAL_FIRST_R_2'});send({type:'system.ping',id:'D476_LOCAL_FIRST_R_3'});assert.equal(s.localFirstSite.R,2);send({type:'system.ping',id:'D476_LOCAL_FIRST_R_1',extra:'OWNED_PRIVATE'});assert.equal(s.localFirstSite.R,2);send({type:'system.ping',id:'D476_LOCAL_FIRST_'+(platform==='win32'?'M':'W')+'_1'});assert.equal(s.localFirstSite[platform==='win32'?'M':'W'],null);assert.equal(fails,0);assert.equal(s.receipts.size,0);send({type:'system.ping',id:'D476_LOCAL_FAIL'});assert.equal(fails,1);assertProjectedObservation772(s);assert.equal(fails,1);assert.equal(s.receipts.size,0);assert.deepEqual(Object.keys(s.localFirstSite).sort(),['M','R','W'])}
})

test('705 actual Swift first-site guards independently latch native and exact renderer origins',()=>{
 const source=read('tests/fixtures/desktop-476/local-acceptance.swift'),a=/static func observe\(_ h:NativeDesktop,_ id:String\)\{([^\n]+)\}/.exec(source),b=/static func rendererSite\(_ h:NativeDesktop,_ id:String\)->Bool\{([^\n]+)\}/.exec(source);assert.ok(a&&b)
 const native=a[1].replace(/guard !firstNative,(\[.*?\])\.contains\(id\) else\{return\}/,'if(firstNative||!$1.includes(id)){return}'),renderer=b[1].replace(/guard (\[.*?\])\.contains\(id\) else\{return false\}/,'if(!$1.includes(id)){return false}').replace('if !firstRenderer{','if(!firstRenderer){')
 assert.doesNotMatch(native+renderer,/guard |\.contains\(|if !/);const rows=[],scope={firstNative:false,firstRenderer:false,observation(_,id){rows.push(id)}};vm.runInNewContext('globalThis.native=(h,id)=>{'+native+'};globalThis.renderer=(h,id)=>{'+renderer+'}',scope)
 scope.native({},'D476_LOCAL_FIRST_M_9');assert.equal(scope.firstNative,false);scope.native({},'D476_LOCAL_FIRST_M_4');scope.native({},'D476_LOCAL_FIRST_M_1');assert.equal(scope.renderer({},'D476_LOCAL_FIRST_R_1_PRIVATE'),false);assert.equal(scope.renderer({},'D476_LOCAL_FIRST_W_1'),false);assert.equal(scope.renderer({},'D476_LOCAL_FIRST_R_2'),true);assert.equal(scope.renderer({},'D476_LOCAL_FIRST_R_3'),true);assert.deepEqual(rows,['D476_LOCAL_FIRST_M_4','D476_LOCAL_FIRST_R_2'])
})

// Source-derived allocation boundary model; never a C++ compiler/native exception run.
function noAllocHelpers705(){const c=cppFirst705(),calls=[],s={firstNative:false,firstRenderer:false,allocate705(){throw Error('OWNED_BAD_ALLOC')},compare705:(id,name)=>id===name?0:1,emit(_,id){calls.push(id)}};vm.runInNewContext('globalThis.observe=(h,id)=>{'+c.observe+'};globalThis.forward=(h,id)=>{'+c.forward+'}',s);return{c,calls,s}}
test('705 actual diagnostic observe comparison cannot allocate before noexcept sink or suppress original FAIL',()=>{
 const {c,calls,s}=noAllocHelpers705();assert.match(c.source,/observe\(Desktop& h,wchar_t const\* id\) noexcept/);try{s.observe({},'D476_LOCAL_FIRST_W_1');s.emit({},'D476_LOCAL_FAIL')}catch{}
 assert.equal(calls.filter(id=>id==='D476_LOCAL_FAIL').length,1,'comparison allocation must not suppress original FAIL');assert.deepEqual(calls,['D476_LOCAL_FIRST_W_1','D476_LOCAL_FAIL']);
});
test('705 actual rendererSite comparison cannot allocate for ordinary or closed diagnostic ping',()=>{
 const {c,calls,s}=noAllocHelpers705();assert.match(c.source,/rendererSite\(Desktop& h,wchar_t const\* id\) noexcept/);assert.equal(s.forward({},'D476_LOCAL_KEY'),false);assert.equal(s.forward({},'D476_LOCAL_FIRST_R_1_PRIVATE'),false);assert.equal(s.forward({},'D476_LOCAL_FIRST_R_2'),true);assert.equal(s.forward({},'D476_LOCAL_FIRST_R_3'),true);assert.deepEqual(calls,['D476_LOCAL_FIRST_R_2']);
});

function focusParser705(required=true){const source=localMeta705(),ast=ts705.createSourceFile('metadata.ts',source,ts705.ScriptTarget.Latest,true),fn=ast.statements.find(n=>ts705.isFunctionDeclaration(n)&&n.name?.text==='parseLocalFocus705');if(!fn&&!required)return()=>null;assert.ok(fn,'actual closed focus parser');const code=ts705.transpileModule(fn.getText(ast),{compilerOptions:{target:ts705.ScriptTarget.ES2022}}).outputText,scope={};vm.runInNewContext(code+';globalThis.parse=parseLocalFocus705',scope);return scope.parse}
function focusBranch705(source){const begin=source.indexOf(' const BOOL activation=SetForegroundWindow(h.window);'),end=source.indexOf('GUITHREADINFO info{};',begin);assert.ok(begin>=0&&end>begin);const body=source.slice(begin,end).replace(/h\.controller->/g,'h.controller.').replace(/COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC/g,'0').replace(/const auto /g,'const ').replace(/const bool /g,'const ').replace(/const (?:BOOL|HWND|wchar_t\*) /g,'const ').replace(/observedForeground==nullptr/g,'!observedForeground').replace(/\bnullptr\b/g,'null').replace(/\bL"/g,'"').replace(/catch\(\.\.\.\)/g,'catch').replace(/\b([0-9]+)u\b/g,'$1');return vm.compileFunction(body+';return true',['h','SetForegroundWindow','FAILED','GetForegroundWindow','observe','emit'])}
function runFocus705(source,{status=0,foreground=1,fault=false}={}){const events=[],sent=[],sites=[];let foregroundReads=0,moveCalls=0,inputEffects=0;const fn=focusBranch705(source),accepted=fn({window:1,controller:{MoveFocus(){events.push('MoveFocus');moveCalls++;return status}}},()=>events.push('SetForegroundWindow'),v=>v<0,()=>{events.push('GetForegroundWindow');foregroundReads++;return foreground},(_,id)=>{events.push('observe');sites.push(id)},(_,id)=>{events.push(id);if(id.startsWith('D476_LOCAL_FOCUS_')&&fault==='throw')throw Error('OWNED_PRIVATE');sent.push(id);return fault!=='false'});if(accepted)inputEffects++;return{accepted:!!accepted,events,sent,sites,foregroundReads,moveCalls,inputEffects}}
test('705 actual W8 focus split preserves short circuit and unchanged rejection while recording finite cause',()=>{
 const source=read('tests/fixtures/desktop-476/local-acceptance.cpp')
 for(const actual of[source,source.replace(/\r?\n/g,'\r\n')])for(const status of[-1,-2147467259,0,1])for(const foreground of[0,1,99]){
  const result=runFocus705(actual,{status,foreground}),failed=status<0||foreground!==1;assert.equal(result.accepted,!failed);assert.equal(result.moveCalls,1);assert.equal(result.foregroundReads,status<0?0:1);assert.equal(result.events[0],'SetForegroundWindow');assert.equal(result.events[1],'MoveFocus');assert.equal(result.inputEffects,failed?0:1);assert.deepEqual(result.sites,failed?['D476_LOCAL_FIRST_W_8']:[]);assert.equal(result.sent.filter(x=>x==='D476_LOCAL_FAIL').length,failed?1:0)
  assert.deepEqual(result.sent.filter(x=>x.startsWith('D476_LOCAL_FOCUS_')),failed?[status<0?'D476_LOCAL_FOCUS_MOVE_FOCUS_FAILED':'D476_LOCAL_FOCUS_FOREGROUND_MISMATCH']:[])
 }
})
test('705 actual W8 diagnostic false or throw cannot change primary failure or create input',()=>{
 const source=read('tests/fixtures/desktop-476/local-acceptance.cpp');for(const fault of['false','throw'])for(const status of[-1,0]){const actual=runFocus705(source,{status,foreground:99,fault});assert.equal(actual.accepted,false);assert.deepEqual(actual.sites,['D476_LOCAL_FIRST_W_8']);assert.equal(actual.sent.filter(x=>x==='D476_LOCAL_FAIL').length,1);assert.equal(actual.inputEffects,0);assert.equal(actual.moveCalls,1);assert.equal(actual.foregroundReads,status<0?0:1)}
 const a=source.indexOf(' const BOOL activation=SetForegroundWindow(h.window);'),b=source.indexOf('GUITHREADINFO info{};',a),branch=source.slice(a,b);assert.doesNotMatch(branch,/std::wstring|new |to_wstring|sleep|SetFocus|SetActiveWindow|\.activate/)
})
test('705 actual focus parser admits two exact enums only without coercion or reflection',()=>{
 const parse=focusParser705();assert.equal(parse('D476_LOCAL_FOCUS_MOVE_FOCUS_FAILED'),'MOVE_FOCUS_FAILED');assert.equal(parse('D476_LOCAL_FOCUS_FOREGROUND_MISMATCH'),'FOREGROUND_MISMATCH');let reads=0;const trap=Object.defineProperty({},'toString',{get(){reads++;throw Error('OWNED_PRIVATE')}}),proxy=new Proxy({},{get(){reads++;throw 1}}),revoked=Proxy.revocable({},{});revoked.revoke()
 for(const value of[undefined,null,1,[],trap,proxy,revoked.proxy,'','D476_LOCAL_FIRST_W_8','D476_LOCAL_FOCUS_UNKNOWN','D476_LOCAL_FOCUS_MOVE_FOCUS_FAILED\n','D476_LOCAL_FOCUS_MOVE_FOCUS_FAILED\r','D476_LOCAL_FOCUS_MOVE_FOCUS_FAILED_PRIVATE','D476_LOCAL_FOCUS_FOREGROUND_MISMATCH\u2028','D476_LOCAL_FOCUS_FOREGROUND_MISMATCH'.repeat(10)])assert.equal(parse(value),null);assert.equal(reads,0)
})
test('705 actual authenticated receiver keeps first Windows focus enum separate from W8 failure and receipts',()=>{
 const source=localMeta705(),ast=ts705.createSourceFile('metadata.ts',source,ts705.ScriptTarget.Latest,true),nodes=[];function visit(n){if(ts705.isCallExpression(n)&&ts705.isPropertyAccessExpression(n.expression)&&n.expression.name.text==='on'&&n.arguments[0]?.text==='message'&&n.arguments[1]?.getText(ast).includes('parseLocalFirstSite705(frame.id)'))nodes.push(n.arguments[1]);ts705.forEachChild(n,visit)}visit(ast);assert.equal(nodes.length,1);const code=ts705.transpileModule('globalThis.receive='+nodes[0].getText(ast),{compilerOptions:{target:ts705.ScriptTarget.ES2022}}).outputText
 for(const platform of['win32','darwin','linux']){let failCount=0;const s=confirmationScope772({process:{platform},authenticated:true,parseLocalFocus705:focusParser705(),parseLocalFirstSite705:firstParser705(),localFocusResult:null,localFirstSite:{R:null,W:null,M:null},required:[],receipts:new Set(),fail(){failCount++}});vm.runInNewContext(code,s);const send=f=>s.receive(JSON.stringify(f));for(const frame of[{type:'wrong',id:'D476_LOCAL_FOCUS_MOVE_FOCUS_FAILED'},{type:'system.ping',id:'D476_LOCAL_FOCUS_UNKNOWN'},{type:'system.ping',id:'D476_LOCAL_FOCUS_MOVE_FOCUS_FAILED',extra:'OWNED_PRIVATE'}])send(frame);assert.equal(s.localFocusResult,null);s.authenticated=false;send({type:'system.ping',id:'D476_LOCAL_FOCUS_MOVE_FOCUS_FAILED'});assert.equal(s.localFocusResult,null);s.authenticated=true;send({type:'system.ping',id:'D476_LOCAL_FOCUS_MOVE_FOCUS_FAILED'});send({type:'system.ping',id:'D476_LOCAL_FOCUS_FOREGROUND_MISMATCH'});assert.equal(s.localFocusResult,platform==='win32'?'MOVE_FOCUS_FAILED':null);assert.equal(failCount,0);assert.equal(s.receipts.size,0);send({type:'system.ping',id:'D476_LOCAL_FIRST_W_8'});assert.equal(s.localFirstSite.W,platform==='win32'?8:null);send({type:'system.ping',id:'D476_LOCAL_FAIL'});assert.equal(failCount,1);assertProjectedObservation772(s);assert.equal(failCount,1);assert.equal(s.receipts.size,0);assert.equal(s.localFocusResult,platform==='win32'?'MOVE_FOCUS_FAILED':null)}
 const text=localMeta705();assert.match(text,/childExited:settled,localFirstSite,localFocusResult/)
})


test('705 local data observation uses actual renderer and bounded Node producer without granting success',()=>{
 const source=localForm705(),f=renderer705(source,'ok'),frame={type:'desktop.terminal.data',thread_id:'native-local-A',operation_id:'owned-op',seq:1,b64:Buffer.from('owned non-marker').toString('base64')}
 f.receive(frame);f.receive(frame);assert.equal(f.out.filter(id=>id==='D476_LOCAL_DATA_SEEN').length,1);assert.equal(f.out.includes('D476_LOCAL_OUTPUT'),false);assert.equal(f.out.includes('D476_LOCAL_DONE'),false)
 const text=localMeta705(),ast=ts705.createSourceFile('metadata.ts',text,ts705.ScriptTarget.Latest,true),fn=ast.statements.find(n=>ts705.isFunctionDeclaration(n)&&n.name?.text==='createLocalDataObservation705');assert.ok(fn)
 const js=ts705.transpileModule(fn.getText(ast).replace('export ',''),{compilerOptions:{target:ts705.ScriptTarget.ES2022}}).outputText,scope={Buffer};vm.runInNewContext(js+';globalThis.actual=createLocalDataObservation705',scope)
 const observed=scope.actual();assert.equal(JSON.stringify(observed.snapshot()),JSON.stringify({rendererFirstData:false,terminalDataFrames:0,terminalDataBytes:0,terminalDataIncomplete:false}));observed.frame({type:'terminal.heartbeat',b64:frame.b64});observed.frame({type:'terminal.data',b64:Buffer.from('中').toString('base64')});observed.renderer();assert.equal(JSON.stringify(observed.snapshot()),JSON.stringify({rendererFirstData:true,terminalDataFrames:1,terminalDataBytes:3,terminalDataIncomplete:false}));assert.equal(JSON.stringify(observed.snapshot()).includes('中'),false)
 for(let i=0;i<65536;i++)observed.frame({type:'terminal.data',b64:''});assert.equal(observed.snapshot().terminalDataFrames,65535);assert.equal(observed.snapshot().terminalDataIncomplete,true)
 const byteObserved=scope.actual(),chunk=Buffer.alloc(4096).toString('base64');for(let i=0;i<4097;i++)byteObserved.frame({type:'terminal.data',b64:chunk});assert.equal(byteObserved.snapshot().terminalDataBytes,16777216);assert.equal(byteObserved.snapshot().terminalDataIncomplete,true)
 const observers=[];function visit(n){if(ts705.isCallExpression(n)&&ts705.isPropertyAccessExpression(n.expression)&&n.expression.name.text==='on'&&n.arguments[0]?.text==='message'&&n.arguments[1]?.getText(ast).includes('parseLocalFirstSite705(frame.id)'))observers.push(n.arguments[1]);ts705.forEachChild(n,visit)}visit(ast);assert.equal(observers.length,1)
 const received=scope.actual(),nodeScope=confirmationScope772({authenticated:true,dataObservation:received});vm.runInNewContext(ts705.transpileModule('globalThis.receive='+observers[0].getText(ast),{compilerOptions:{target:ts705.ScriptTarget.ES2022}}).outputText,nodeScope)
 for(const invalid of [{type:'wrong',id:'D476_LOCAL_DATA_SEEN'},{type:'system.ping',id:'D476_LOCAL_DATA_SEEN',extra:'PRIVATE'}])nodeScope.receive(JSON.stringify(invalid));nodeScope.authenticated=false;nodeScope.receive(JSON.stringify({type:'system.ping',id:'D476_LOCAL_DATA_SEEN'}));assert.equal(received.snapshot().rendererFirstData,false);nodeScope.authenticated=true;nodeScope.receive(JSON.stringify({type:'system.ping',id:'D476_LOCAL_DATA_SEEN'}));assert.equal(received.snapshot().rendererFirstData,true)
 const cpp=read('tests/fixtures/desktop-476/local-acceptance.cpp'),cppLine=cpp.split('\n').find(line=>line.includes('if(id==L"D476_LOCAL_DATA_SEEN")'));assert.ok(cppLine)
 const swift=read('tests/fixtures/desktop-476/local-acceptance.swift'),swiftStart=swift.indexOf('if id=="D476_LOCAL_DATA_SEEN"'),swiftEnd=swift.indexOf('if id=="D476_LOCAL_KEY"',swiftStart);assert.ok(swiftStart>=0&&swiftEnd>swiftStart)
 const forwards=[cppLine.replace(/L"/g,'"').replace('catch(...)','catch'),swift.slice(swiftStart,swiftEnd).replace('if id=="D476_LOCAL_DATA_SEEN"','if(id==="D476_LOCAL_DATA_SEEN")').replace('if !dataSeen','if(!dataSeen)')]
 for(const code of forwards)for(const sinkThrows of [false,true]){let calls=0;const forwarding={id:'D476_LOCAL_DATA_SEEN',dataSeen:false,h:{},emit(){calls++;if(sinkThrows)throw Error('OWNED_OBSERVATION_SINK')},observation(){calls++;return}};vm.runInNewContext('globalThis.forward=()=>{'+code+'}',forwarding);forwarding.forward();forwarding.forward();assert.equal(calls,1);assert.equal(forwarding.dataSeen,true)}
 const callback=ast.statements.find(n=>ts705.isExpressionStatement(n)&&ts705.isCallExpression(n.expression)&&n.expression.arguments[0]?.text?.startsWith('#476 native local-work keys'));assert.ok(callback);const body=callback.getText(ast),required=/required=\[([^\]]+)\]/.exec(body);assert.ok(required);assert.equal(required[1].includes('DATA_SEEN'),false);assert.match(body,/Object.keys\(frame\).sort\(\).join\(\)===\x27id,type\x27/);assert.match(body,/input.send\(frame\)/)
})


test('705 actual local teardown reconciles confirmed owned closes after the original deadline without hiding primary failure',async()=>{
 const source=localMeta705(),ast=ts705.createSourceFile('metadata.ts',source,ts705.ScriptTarget.Latest,true),candidates=[];
 function walk(n){if(ts705.isCallExpression(n)&&n.expression.getText(ast)==='test'&&n.arguments[0]?.text==='#476 native local-work keys→real PTY/ACP→explicit handback→same history')candidates.push(n);ts705.forEachChild(n,walk)}walk(ast);assert.equal(candidates.length,1);
 const outer=candidates[0].arguments.at(-1),action=outer.body.arguments.at(-1),original=action.body.statements.filter(ts705.isTryStatement).find(n=>n.finallyBlock?.getText(ast).includes("t.diagnostic('D476_LOCAL_NATIVE_PHASE '"));assert.ok(original?.catchClause&&original.finallyBlock);
 const helper=ast.statements.find(n=>ts705.isFunctionDeclaration(n)&&n.name?.text==='createLocalDataObservation705');assert.ok(helper);
 // Only replace the scenario's try body. Keep its real catch and entire finally.
 const actual=original.getText(ast),start=original.tryBlock.getStart(ast)-original.getStart(ast),end=original.tryBlock.end-original.getStart(ast),program=helper.getText(ast).replace(/^export /,'')+'\nglobalThis.run=async()=>{'+actual.slice(0,start)+'{throw primary}'+actual.slice(end)+'};';
 const code=ts705.transpileModule(program,{compilerOptions:{target:ts705.ScriptTarget.ES2022}}).outputText;
 let controls=0;
 for(const [ownExited,closedFact,busy,matchingCounts,shouldSettle]of[[true,true,false,true,true],[false,true,false,true,false],[true,false,false,true,false],[true,true,true,true,false],[true,true,false,false,false]]){
  const primary=Error('OWNED_ORIGINAL_TIMEOUT'),deadline=Promise.reject(Error('OWNED_ALREADY_ABORTED'));deadline.catch(()=>{});let deletes=0,settlements=0,foreignKills=0;
  const own={exited:ownExited,kill(){}},scope=confirmationScope772({assert,Buffer,Promise,Error,primary,primaryFailed:false,
   t:{diagnostic(){}},surfaceLease:{retain(){},settled(){settlements++}},failed:false,required:[],receipts:new Set(),protocolStarts:0,saved:0,inputUnicode:false,resizeCalls:0,terminalStops:0,authenticated:true,windowRequested:true,connections:1,settled:true,localFirstSite:{R:null,W:null,M:null},localFocusResult:null,
   native:{terminate(){}},exited:Promise.resolve(77),channel:{wss:{clients:new Set([{terminate(){}}]),close(done){done()}}},confirmations:{rejectAll(){}},manager:{async shutdown(){},setHandbackSink(){},hasProjectThreadActivity(){return false}},
   actualHandles:[own],ptyExits:[Promise.resolve()],ptyClosed:[Promise.resolve()],ptyClosedStates:matchingCounts?[{closed:closedFact}]:[],deadline,pty:{isPtyBusy(){return busy}},legacy:{close(done){done()}},server:{close(done){done()}},previous:undefined,skipLogin:undefined,process:{env:{}},dir:'/owned/cpu-local',fs:{rmSync(file,options){assert.equal(file,'/owned/cpu-local');assert.equal(options.recursive,true);assert.equal(options.force,true);assert.equal(own.exited,true);assert.equal(closedFact,true);assert.equal(busy,false);deletes++}},foreign:{kill(){foreignKills++}}});
  vm.createContext(scope);vm.runInContext(code,scope);scope.dataObservation=vm.runInContext('createLocalDataObservation705()',scope);let caught=false;try{await scope.run()}catch(error){caught=true;assert.strictEqual(error,primary)}assert.equal(caught,true);assert.equal(scope.primaryFailed,true);assert.equal(settlements,shouldSettle?1:0);assert.equal(deletes,shouldSettle?1:0);assert.equal(foreignKills,0);controls++;
 }
 assert.equal(controls,5);
});

// Project exact fixed C++ input bodies, never evaluate COM/DOM/Win32 APIs.
function localInputBlock705(text,start){
 const begin=text.indexOf('{',start);assert.ok(begin>=0);let depth=0,quote='',comment=false
 for(let i=begin;i<text.length;i++){
  const c=text[i];if(comment){if(c==='\n')comment=false;continue}
  if(quote){if(c==='\\')i++;else if(c===quote)quote='';continue}
  if(c==='/'&&text[i+1]==='/'){comment=true;i++;continue}
  if(c==='"'||c==="'"){quote=c;continue}
  if(c==='{')depth++;if(c==='}'&&!--depth)return text.slice(begin+1,i)
 }throw Error('UNTERMINATED_LOCAL_INPUT_SOURCE')
}
function localInputMember705(name,text=read('tests/fixtures/desktop-476/local-acceptance.cpp')){
 const marker='D476LocalAcceptance::'+name+'(';assert.equal(text.split(marker).length,2,marker);return localInputBlock705(text,text.indexOf(marker))
}
function localInputLower705(text){return text.replace(/\bL(?=["'])/g,'').replace(/owner==&h/g,'owner===h').replace(/for\(auto c:command\(\)\)/g,'for(const c of command())').replace(/command\(\)\.size\(\)/g,'command().length').replace(/std::wstring\(1,c\)/g,'c').replace(/const size_t /g,'const ').replace(/size_t (count|at)=/g,'let $1=').replace(/JsonObject payload;/g,'const payload=new JsonObject();').replace(/JsonValue::CreateNumberValue\(/g,'Number(').replace(/throw std::runtime_error\(/g,'throw Error(').replace(/input_web\.Reset\(\)/g,'input_web=null').replace(/FAILED\((\w+)\)/g,'($1<0)')}
function localCommand705(text=read('tests/fixtures/desktop-476/local-acceptance.cpp')){const match=/static const std::wstring value=L("[^\n]+");return value;/.exec(localInputMember705('command',text));assert.ok(match);return JSON.parse(match[1])}
function localPayload705(cursor,text=read('tests/fixtures/desktop-476/local-acceptance.cpp')){
 class JsonObject{Insert(k,v){this[k]=v}}
 const s={JsonObject,VK_RETURN:13,command:()=>localCommand705(text),put:(o,k,v)=>{assert.equal(typeof v,'string');o.Insert(k,v)}}
 vm.runInNewContext('globalThis.payload=function(cursor){'+localInputLower705(localInputMember705('input_payload',text))+'}',s)
 return JSON.parse(JSON.stringify(s.payload(cursor)))
}
function localInputContext705(extra={}){
 const h={web:{owned:'web'},controller:{},window:'owned-window',generation:'owned-document',epoch:7,ready:true,closing:false},calls=[]
 const s={h,owner:h,documentId:'owned-document',epoch:7,input_failed:false,input_active:false,input_typed:false,input_pending_key:false,input_cursor:0,input_web:null,done:false,done_emitted:false,
  GetForegroundWindow:()=>h.window,IsWindowVisible:()=>true,command:()=>localCommand705(),observe:(_,id)=>calls.push(['observe',id]),emit:(_,id)=>calls.push(['emit',id]),input_step:()=>calls.push(['step']),key:(_,type)=>calls.push(['key',type]),...extra}
 vm.createContext(s)
 for(const [name,args]of [['current','h'],['input_failure','h'],['input_length',''],['input_request','h'],['input_finished','h']])vm.runInContext('globalThis.'+name+'=function('+args+'){'+localInputLower705(localInputMember705(name))+'}',s)
 return{s,h,calls}
}
function localInputCallback705(extra={}){
 const f=localInputContext705(),raw=localInputMember705('input_step'),mark='](HRESULT status,LPCWSTR result)->HRESULT',at=raw.indexOf(mark);assert.ok(at>=0)
 const body=localInputLower705(localInputBlock705(raw,at)).replace(/\(LONG_PTR\)expected/g,'expected').replace(/auto& target=\*expected;/g,'const target=expected;').replace(/(target\.web|input_web|web)\.Get\(\)/g,'$1').replace(/JsonObject::Parse\(result\)\.Size\(\)/g,'parseResult(result)').replace(/catch\(\.\.\.\)/g,'catch(error)')
 Object.assign(f.s,{expected:f.h,window:f.h.window,web:f.h.web,cursor:0,IsWindow:()=>true,GetWindowLongPtrW:()=>f.h,GWLP_USERDATA:0,S_OK:0,parseResult:value=>{const x=JSON.parse(value);if(!x||typeof x!=='object'||Array.isArray(x))throw Error('NOT_JSON_OBJECT');return Object.keys(x).length},input_active:true,input_typed:true,input_web:f.h.web,...extra})
 vm.runInContext('globalThis.completeCallback=function(status,result){'+body+'}',f.s);return f
}
function localInputContract705(text){
 const step=localInputMember705('input_step',text)
 assert.equal(step.split('web->CallDevToolsProtocolMethod(L"Input.dispatchKeyEvent",payload.c_str(),Callback<ICoreWebView2CallDevToolsProtocolMethodCompletedHandler>').length,2)
 for(const token of ['GetForegroundWindow()!=h.window','input_web.Get()!=h.web.Get()','input_cursor>=input_length()','[expected,window,web,cursor]','owner!=expected','!IsWindow(window)','GetWindowLongPtrW(window,GWLP_USERDATA)!=(LONG_PTR)expected','FAILED(status)','!current(target)','GetForegroundWindow()!=window','target.web.Get()!=web.Get()','input_web.Get()!=web.Get()','!input_active','input_cursor!=cursor','JsonObject::Parse(result).Size()!=0','++input_cursor','input_finished(target);else input_step(target)','if(FAILED(submitted))input_failure(h)'])assert.ok(step.includes(token),token)
 assert.ok(step.indexOf('GetWindowLongPtrW')<step.indexOf('auto& target=*expected'))
 assert.ok(step.indexOf('JsonObject::Parse(result)')<step.indexOf('++input_cursor'))
 for(const token of ['owner==&h','!input_failed','!h.closing','h.generation==documentId','h.epoch==epoch','h.web&&h.controller&&h.window'])assert.ok(localInputMember705('current',text).includes(token),token)
 assert.equal(text.includes('WM_CHAR'),false);assert.equal(text.includes('Input.insertText'),false)
 assert.ok(localInputMember705('key',text).includes('PostMessageW(info.hwndFocus,WM_KEYDOWN,VK_RETURN'))
 assert.ok(localInputMember705('key',text).includes('PostMessageW(info.hwndFocus,WM_KEYUP,VK_RETURN'))
 assert.ok(localInputMember705('complete',text).includes('!done_emitted||input_active||input_pending_key'))
}
test('705 local actual engine stream preserves both original lines and expands only CR into Enter down/up',()=>{
 const command=localCommand705();assert.equal(command,"#中\rWrite-Output ('D476_' + 'LOCAL_' + [char]0x4e2d)\r");assert.equal(command.includes('D476_LOCAL_中'),false)
 let cursor=0,reconstructed='',enters=0
 for(const c of command){if(c==='\r'){
  assert.deepEqual(localPayload705(cursor++),{type:'keyDown',key:'Enter',code:'Enter',windowsVirtualKeyCode:13,nativeVirtualKeyCode:13,text:'\r',unmodifiedText:'\r'})
  assert.deepEqual(localPayload705(cursor++),{type:'keyUp',key:'Enter',code:'Enter',windowsVirtualKeyCode:13,nativeVirtualKeyCode:13});enters++
 }else assert.deepEqual(localPayload705(cursor++),{type:'char',text:c,unmodifiedText:c});reconstructed+=c}
 const f=localInputContext705();assert.equal(cursor,f.s.input_length());assert.equal(enters,2);assert.equal(reconstructed,command);assert.throws(()=>localPayload705(cursor),/LOCAL_INPUT_STATE/)
})
test('705 local actual input has current owner, epoch and captured WebView serial fences with old button Enter retained',()=>{
 const source=read('tests/fixtures/desktop-476/local-acceptance.cpp');for(const text of [source,source.replace(/\r?\n/g,'\r\n')])localInputContract705(text)
 for(const [before,after]of [['input_cursor!=cursor','false'],['target.web.Get()!=web.Get()','false'],['JsonObject::Parse(result).Size()!=0','false'],['if(FAILED(submitted))input_failure(h)',''],['h.epoch==epoch','true']]){assert.equal(source.split(before).length,2,before);assert.throws(()=>localInputContract705(source.replace(before,after)),{name:'AssertionError'})}
})
test('705 local actual typing admission is single shot and refuses stale owner, epoch and foreground before input',()=>{
 for(const fault of ['none','owner','generation','epoch','closing','foreground']){const f=localInputContext705();if(fault==='owner')f.s.owner={};if(fault==='generation')f.h.generation='other';if(fault==='epoch')f.h.epoch++;if(fault==='closing')f.h.closing=true;if(fault==='foreground')f.s.GetForegroundWindow=()=> 'other';f.s.input_request(f.h);assert.equal(f.calls.filter(x=>x[0]==='step').length,fault==='none'?1:0);assert.equal(f.s.input_failed,fault!=='none');if(fault==='none'){f.s.input_request(f.h);assert.equal(f.s.input_failed,true);assert.equal(f.calls.filter(x=>x[0]==='step').length,1)}}
})
test('705 local actual callback advances exactly once only after successful protocol return',()=>{
 const f=localInputCallback705();assert.equal(f.s.completeCallback(0,'{}'),0);assert.equal(f.s.input_cursor,1);assert.equal(f.calls.filter(x=>x[0]==='step').length,1)
 // A duplicate queued callback cannot replay an input event.
 f.s.completeCallback(0,'{}');assert.equal(f.s.input_failed,true);assert.equal(f.s.input_cursor,1);assert.equal(f.calls.filter(x=>x[0]==='step').length,1)
})
test('705 local actual callback refuses protocol, stale WebView and lifetime failures without another input effect',()=>{
 for(const fault of ['status','null','json','array','nonempty','owner','window','userdata','epoch','foreground','web','cursor','inactive']){const f=localInputCallback705();let status=0,result='{}';if(fault==='status')status=-1;if(fault==='null')result=null;if(fault==='json')result='bad';if(fault==='array')result='[]';if(fault==='nonempty')result='{"fixed":1}';if(fault==='owner')f.s.owner={};if(fault==='window')f.s.IsWindow=()=>false;if(fault==='userdata')f.s.GetWindowLongPtrW=()=>({});if(fault==='epoch')f.h.epoch++;if(fault==='foreground')f.s.GetForegroundWindow=()=> 'other';if(fault==='web')f.h.web={};if(fault==='cursor')f.s.input_cursor++;if(fault==='inactive')f.s.input_active=false;f.s.completeCallback(status,result);assert.equal(f.s.input_failed,true,fault);assert.equal(f.calls.filter(x=>x[0]==='step').length,0,fault)}
})
test('705 local actual last callback drains before pending original button Enter and one DONE receipt',()=>{
 const f=localInputCallback705({done:true,input_pending_key:true}),last=f.s.input_length()-1;f.s.cursor=last;f.s.input_cursor=last;f.s.completeCallback(0,'{}');assert.equal(f.s.input_active,false);assert.equal(f.s.input_pending_key,false);assert.equal(f.s.done_emitted,true);assert.deepEqual(f.calls,[['key',false],['emit','D476_LOCAL_DONE']]);f.s.input_finished(f.h);assert.equal(f.calls.filter(x=>x[1]==='D476_LOCAL_DONE').length,1)
 const key=localInputMember705('key');assert.ok(key.includes('if(input_active){if(input_pending_key){input_failure(h);return;}input_pending_key=true;return;}'))
 const renderer=localInputMember705('renderer');assert.ok(renderer.includes('done=true;if(input_active||input_pending_key)return;done_emitted=true;emit(h,L"D476_LOCAL_DONE")'))
})

// Reverse only the test-host readiness increment; the full prior fixture remains byte-bound.
const readiness808Pairs=[[" let phase=0,output='',keyCount=0,firstSite=false,dataSeen=false;const $=id=>document.getElementById(id),send=f=>window.chrome?.webview?window.chrome.webview.postMessage(f):window.webkit.messageHandlers.desktop.postMessage(f),post=id=>send({type:'system.ping',id,generation:documentGeneration}),fail=site=>{let id;switch(site){case 1:id='D476_LOCAL_FIRST_R_1';break;case 2:id='D476_LOCAL_FIRST_R_2';break;case 3:id='D476_LOCAL_FIRST_R_3';break;case 4:id='D476_LOCAL_FIRST_R_4';break;case 5:id='D476_LOCAL_FIRST_R_5';break;case 6:id='D476_LOCAL_FIRST_R_6';break;case 7:id='D476_LOCAL_FIRST_R_7';break;case 8:id='D476_LOCAL_FIRST_R_8';break;case 9:id='D476_LOCAL_FIRST_R_9';break;case 10:id='D476_LOCAL_FIRST_R_10';break;case 11:id='D476_LOCAL_FIRST_R_11';break;case 12:id='D476_LOCAL_FIRST_R_12';break;case 13:id='D476_LOCAL_FIRST_R_13';break;case 14:id='D476_LOCAL_FIRST_R_14';break;case 15:id='D476_LOCAL_FIRST_R_15';break;case 16:id='D476_LOCAL_FIRST_R_16';break;case 17:id='D476_LOCAL_FIRST_R_17';break;}if(id&&!firstSite){firstSite=true;try{post(id)}catch{/* Observation cannot suppress the original FAIL. */}}post('D476_LOCAL_FAIL')};", " let phase=0,output='',keyCount=0,firstSite=false,dataSeen=false,ownedTerminal=null,dataFrames=0,ackFrames=0;const ackIds=new Set();const $=id=>document.getElementById(id),send=f=>window.chrome?.webview?window.chrome.webview.postMessage(f):window.webkit.messageHandlers.desktop.postMessage(f),post=id=>send({type:'system.ping',id,generation:documentGeneration}),fail=site=>{let id;switch(site){case 1:id='D476_LOCAL_FIRST_R_1';break;case 2:id='D476_LOCAL_FIRST_R_2';break;case 3:id='D476_LOCAL_FIRST_R_3';break;case 4:id='D476_LOCAL_FIRST_R_4';break;case 5:id='D476_LOCAL_FIRST_R_5';break;case 6:id='D476_LOCAL_FIRST_R_6';break;case 7:id='D476_LOCAL_FIRST_R_7';break;case 8:id='D476_LOCAL_FIRST_R_8';break;case 9:id='D476_LOCAL_FIRST_R_9';break;case 10:id='D476_LOCAL_FIRST_R_10';break;case 11:id='D476_LOCAL_FIRST_R_11';break;case 12:id='D476_LOCAL_FIRST_R_12';break;case 13:id='D476_LOCAL_FIRST_R_13';break;case 14:id='D476_LOCAL_FIRST_R_14';break;case 15:id='D476_LOCAL_FIRST_R_15';break;case 16:id='D476_LOCAL_FIRST_R_16';break;case 17:id='D476_LOCAL_FIRST_R_17';break;}if(id&&!firstSite){firstSite=true;try{post(id)}catch{/* Observation cannot suppress the original FAIL. */}}post('D476_LOCAL_FAIL')};"], [" const key=id=>{const button=$(id);if(!button||button.disabled){fail(1);return}button.focus();post('D476_LOCAL_KEY')},pick=kind=>{const button=[...$('list').querySelectorAll('[data-thread-'+kind+']')].find(b=>b.getAttribute('data-thread-'+kind)==='native-local-A');if(!button){fail(2);return}button.focus();post('D476_LOCAL_KEY')};", " const outputReady=()=>{if(phase===3&&output.includes('D476_LOCAL_\u4e2d')&&dataFrames>0&&ackFrames===dataFrames){phase=4;post('D476_LOCAL_OUTPUT');post('D476_LOCAL_RESIZE')}};\n const key=id=>{const button=$(id);if(!button||button.disabled){fail(1);return}button.focus();post('D476_LOCAL_KEY')},pick=kind=>{const button=[...$('list').querySelectorAll('[data-thread-'+kind+']')].find(b=>b.getAttribute('data-thread-'+kind)==='native-local-A');if(!button){fail(2);return}button.focus();post('D476_LOCAL_KEY')};"], ["  if(f.type==='desktop.terminal.open.result'){if(phase!==2||!f.ok){fail(7);return}phase=3;const text=$('local-terminals').querySelector('.xterm-helper-textarea');if(!text){fail(8);return}text.focus();post('D476_LOCAL_TYPE');return}", "  if(f.type==='desktop.terminal.open.result'){if(phase!==2||!f.ok||f.thread_id!=='native-local-A'||typeof f.operation_id!=='string'||!f.operation_id){fail(7);return}ownedTerminal=f.operation_id;phase=3;const text=$('local-terminals').querySelector('.xterm-helper-textarea');if(!text){fail(8);return}text.focus();post('D476_LOCAL_TYPE');return}"], ["  if(f.type==='desktop.terminal.data'){if(!dataSeen){dataSeen=true;try{post('D476_LOCAL_DATA_SEEN')}catch{/* Observation cannot suppress original data handling. */}}try{output+=new TextDecoder().decode(Uint8Array.from(atob(f.b64),c=>c.charCodeAt(0)))}catch{fail(9);return}if(output.length>256*1024){fail(10);return}if(phase===3&&output.includes('D476_LOCAL_\u4e2d')){phase=4;post('D476_LOCAL_OUTPUT');post('D476_LOCAL_RESIZE')}return}", "  if(f.type==='desktop.terminal.data'){if(f.thread_id!=='native-local-A'||!ownedTerminal||f.operation_id!==ownedTerminal)return;dataFrames++;if(!dataSeen){dataSeen=true;try{post('D476_LOCAL_DATA_SEEN')}catch{/* Observation cannot suppress original data handling. */}}try{output+=new TextDecoder().decode(Uint8Array.from(atob(f.b64),c=>c.charCodeAt(0)))}catch{fail(9);return}if(output.length>256*1024){fail(10);return}outputReady();return}\n  if(f.type==='desktop.terminal.ack.result'){if(f.thread_id!=='native-local-A'||!ownedTerminal||f.operation_id!==ownedTerminal)return;if(f.ok!==true||typeof f.id!=='string'||!f.id||ackIds.has(f.id)||ackFrames>=dataFrames){post('D476_LOCAL_FAIL');return}ackIds.add(f.id);ackFrames++;outputReady();return}"], ["if(!f.ok||!f.history.messages.some(m=>m.content.includes('D476_LOCAL_\u4e2d'))||!$('dialog-history').textContent.includes('D476_LOCAL_\u4e2d')){fail(14);return}", "if(!f.ok){try{post('D476_LOCAL_R14_1')}catch{}fail(14);return}\n   if(!f.history.messages.some(m=>m.content.includes('D476_LOCAL_\u4e2d'))){try{post('D476_LOCAL_R14_2')}catch{}fail(14);return}\n   if(!$('dialog-history').textContent.includes('D476_LOCAL_\u4e2d')){try{post('D476_LOCAL_R14_3')}catch{}fail(14);return}"]];
function restoreReadiness808(source){let out=source;for(const [before,after] of [...readiness808Pairs].reverse()){assert.equal(out.split(after).length,2);out=out.replace(after,before)}return out}
test('local output readiness increment is fully reversible under LF/CRLF',()=>{
 const current=read('tests/fixtures/desktop-476/local-form.js').replace(/\r\n/g,'\n'),old=restoreReadiness808(current)
 assert.equal(createHash('sha256').update(old).digest('hex'),'2193c03bc6b28cc8b048e754548410a8b158a39c7bb52b22398edd43bf13a936')
 for(const eol of ['\n','\r\n']){let base=old.replace(/\n/g,eol),patched=base;for(const [before,after] of readiness808Pairs){const b=before.replace(/\n/g,eol),a=after.replace(/\n/g,eol);assert.equal(patched.split(b).length,2);patched=patched.replace(b,a)}assert.equal(patched,current.replace(/\n/g,eol));for(const [before,after] of [...readiness808Pairs].reverse()){const b=before.replace(/\n/g,eol),a=after.replace(/\n/g,eol);assert.equal(patched.split(a).length,2);patched=patched.replace(a,b)}assert.equal(patched,base)}
})

// Execute the actual acceptance form with an inert document and owned frame shapes.
function fixture(form,observationFault=false){let focused='';const sent=[],handlers={},nodes={};const node=id=>nodes[id]??=({id,textContent:'',disabled:false,value:'',focus(){focused=id},querySelector(){return{focus(){focused='textarea'}}},querySelectorAll(){return[{focus(){},getAttribute(){return'native-local-A'}}]}});node('status').textContent='';const document={getElementById:node,addEventListener:(type,fn)=>{handlers[type]=fn}},window={webkit:{messageHandlers:{desktop:{postMessage:f=>{if(observationFault&&String(f.id).startsWith('D476_LOCAL_R14_'))throw Error('OWNED_OBSERVATION_FAILURE');sent.push(f)}}}},cmsparkDesktopReceive:()=>true};vm.runInNewContext("const documentGeneration='owned-doc';"+form,{window,document,TextDecoder,Uint8Array,atob:s=>Buffer.from(s,'base64').toString('binary')});const receive=window.cmsparkDesktopReceive;receive({type:'thread.list'});receive({type:'desktop.local.state.result',ok:true,state:{bound:true}});receive({type:'desktop.terminal.open.result',thread_id:'native-local-A',operation_id:'owned-op',ok:true});assert.equal(focused,'textarea');return{receive,sent,node,handlers};}
function data(f,seq,text='D476_LOCAL_中',op='owned-op'){f.receive({type:'desktop.terminal.data',thread_id:'native-local-A',operation_id:op,seq,b64:Buffer.from(text).toString('base64')})}
function ack(f,id,op='owned-op',ok=true){f.receive({type:'desktop.terminal.ack.result',id,thread_id:'native-local-A',operation_id:op,ok})}
const has=(f,id)=>f.sent.filter(x=>x.id===id).length;
test('old form advances on marker before actual renderer ACK',()=>{const f=fixture(restoreReadiness808(read('tests/fixtures/desktop-476/local-form.js').replace(/\r\n/g,'\n')));data(f,1);assert.equal(has(f,'D476_LOCAL_OUTPUT'),1)});
test('new form waits for owned ACK and then advances exactly once',()=>{const f=fixture(read('tests/fixtures/desktop-476/local-form.js'));data(f,1);assert.equal(has(f,'D476_LOCAL_OUTPUT'),0);ack(f,'ack-1');assert.equal(has(f,'D476_LOCAL_OUTPUT'),1);assert.equal(has(f,'D476_LOCAL_RESIZE'),1)});
test('unowned data and acknowledgements cannot unlock current operation',()=>{const f=fixture(read('tests/fixtures/desktop-476/local-form.js'));data(f,1);ack(f,'foreign','other-op');data(f,2,'D476_LOCAL_中','other-op');assert.equal(has(f,'D476_LOCAL_OUTPUT'),0);ack(f,'ack-1');assert.equal(has(f,'D476_LOCAL_OUTPUT'),1)});
test('multiple received frames require all unique owned ACKs',()=>{const f=fixture(read('tests/fixtures/desktop-476/local-form.js'));data(f,1,'prefix');data(f,2);ack(f,'ack-1');assert.equal(has(f,'D476_LOCAL_OUTPUT'),0);ack(f,'ack-2');assert.equal(has(f,'D476_LOCAL_OUTPUT'),1)});
test('duplicate ACK cannot unlock pending output and reports failure',()=>{const f=fixture(read('tests/fixtures/desktop-476/local-form.js'));data(f,1,'prefix');data(f,2);ack(f,'ack-1');ack(f,'ack-1');assert.equal(has(f,'D476_LOCAL_OUTPUT'),0);assert.equal(has(f,'D476_LOCAL_FAIL'),1)});
test('rejected ACK reports failure without success',()=>{const f=fixture(read('tests/fixtures/desktop-476/local-form.js'));data(f,1);ack(f,'ack-1','owned-op',false);assert.equal(has(f,'D476_LOCAL_OUTPUT'),0);assert.equal(has(f,'D476_LOCAL_FAIL'),1)});
test('ACK without marker cannot advance',()=>{const f=fixture(read('tests/fixtures/desktop-476/local-form.js'));data(f,1,'prefix');ack(f,'ack-1');assert.equal(has(f,'D476_LOCAL_OUTPUT'),0)});
test('CRLF fixture also waits for the owned terminal render ACK',()=>{
 const f=fixture(read('tests/fixtures/desktop-476/local-form.js').replace(/\r?\n/g,'\r\n'));data(f,1);assert.equal(has(f,'D476_LOCAL_OUTPUT'),0);ack(f,'foreign','other-op');assert.equal(has(f,'D476_LOCAL_OUTPUT'),0);ack(f,'ack-1');assert.equal(has(f,'D476_LOCAL_OUTPUT'),1)
});
function actualAcpObserver808(){
 const source=read('tests/fixtures/local-acp-observation-795.ts');const js=ts705.transpileModule(source,{compilerOptions:{module:ts705.ModuleKind.CommonJS,target:ts705.ScriptTarget.ES2022}}).outputText;const exports={};vm.runInNewContext('(function(exports,require){'+js+'\n})',{Number,Math,Object})(exports,name=>{assert.equal(name,'node:util');return {types:observationTypes772}});return exports.createLocalAcpObservation795
}
test('ACP observer preserves original promise and safely projects fixed rejection and abort buckets',async()=>{
 const make=actualAcpObserver808();let n=1000,calls=0;const f=make(true,()=>{calls++;return n});n=1750;const error=Object.assign(new Error('OWNED_PRIVATE'),{code:'EPIPE'});await assert.rejects(f.track(Promise.reject(error)),e=>e===error);n=2000;f.markAbort();assert.deepEqual(JSON.parse(JSON.stringify(f.snapshot())),{schema:1,attempts:1,outcome:'THREW'});assert.deepEqual(JSON.parse(JSON.stringify(f.detail())),{schema:1,attempts:1,outcome:'THREW',rejectionBucket:3,abortBucket:4,errorClass:'EPIPE',messageClass:'OTHER',phase:'THREW'});assert.equal(JSON.stringify(f.detail()).includes('OWNED_PRIVATE'),false);assert.ok(calls>=3)
 const disabled=make(false,()=>{throw Error('must not read clock')}),raw=Promise.resolve(7);assert.equal(disabled.track(raw),raw);disabled.markAbort();assert.equal(await raw,7)
});
test('ACP observer handles traps, clock failure and overlapping attempts without altering rejection',async()=>{
 const make=actualAcpObserver808();let traps=0;const trap=new Proxy({},{getOwnPropertyDescriptor(){traps++;throw Error('PRIVATE')}}),f=make(true,()=>1);await assert.rejects(f.track(Promise.reject(trap)),e=>e===trap);assert.equal(f.detail().errorClass,'UNKNOWN');assert.equal(traps,0)
 const clock=make(true,()=>{throw Error('PRIVATE')}),error=Error('owned');await assert.rejects(clock.track(Promise.reject(error)),e=>e===error);clock.markAbort();assert.equal(clock.detail().rejectionBucket,null);assert.equal(clock.detail().abortBucket,null)
 const multi=make(true,()=>1);await Promise.all([multi.track(Promise.resolve({})),multi.track(Promise.resolve(null))]);assert.equal(multi.snapshot().outcome,'AMBIGUOUS');assert.equal(multi.detail().phase,'AMBIGUOUS');assert.equal(multi.detail().rejectionBucket,null);assert.equal(multi.detail().errorClass,null);assert.equal(multi.detail().messageClass,null)
});
function reachReopen808(form,logFault=false){
 const f=fixture(form,logFault);f.node('local-feedback').textContent='已选择';data(f,1);ack(f,'ack-1');f.receive({type:'desktop.terminal.resize.result',ok:true});f.receive({type:'desktop.terminal.close.result',ok:true});f.handlers.keyup({key:'Enter',target:{id:'local-select'},isTrusted:true});f.receive({type:'desktop.terminal.return.result',status:'saved'});assert.equal(has(f,'D476_LOCAL_SAVED'),1);return f
}
test('R14 first-failed predicate projects fixed enums and preserves original failure under LF/CRLF',()=>{
 for(const eol of ['\n','\r\n'])for(const mode of [1,2,3,0]){const f=reachReopen808(read('tests/fixtures/desktop-476/local-form.js').replace(/\r?\n/g,eol));f.node('dialog-history').textContent=mode===3?'no marker':'D476_LOCAL_中';f.receive({type:'desktop.thread.open.result',ok:mode!==1,history:{messages:mode===2?[]:[{content:'D476_LOCAL_中'}]}});if(mode){assert.equal(has(f,'D476_LOCAL_R14_'+mode),1);assert.equal(has(f,'D476_LOCAL_FIRST_R_14'),1);assert.equal(has(f,'D476_LOCAL_FAIL'),1)}else{assert.equal(has(f,'D476_LOCAL_FAIL'),0);assert.equal(has(f,'D476_LOCAL_REOPENED'),1)}}
});
test('native R14 forwarding whitelists only the fixed predicates and retains the original FAIL',()=>{
 const cpp=read('tests/fixtures/desktop-476/local-acceptance.cpp'),swift=read('tests/fixtures/desktop-476/local-acceptance.swift');for(const name of ['D476_LOCAL_R14_1','D476_LOCAL_R14_2','D476_LOCAL_R14_3']){assert.ok(cpp.includes('L"'+name+'"'));assert.ok(swift.includes('"'+name+'"'))}assert.match(cpp,/if\(!r14Seen\)\{r14Seen=true;try\{emit\(h,id\.c_str\(\)\);\}catch/);assert.match(swift,/if !r14Seen\{r14Seen=true;observation\(h,id\)\}/);assert.ok(cpp.includes('L"D476_LOCAL_FAIL"'));assert.ok(swift.includes('"D476_LOCAL_FAIL"'))
});
test('R14 observation failure cannot suppress the original first-site and failure',()=>{
 const f=reachReopen808(read('tests/fixtures/desktop-476/local-form.js'),true);f.receive({type:'desktop.thread.open.result',ok:false,history:{messages:[]}});assert.equal(has(f,'D476_LOCAL_R14_1'),0);assert.equal(has(f,'D476_LOCAL_FIRST_R_14'),1);assert.equal(has(f,'D476_LOCAL_FAIL'),1)
});
test('actual local Node receiver accepts only authenticated exact fixed R14 observations',()=>{
 const text=localMeta705(),ast=ts705.createSourceFile('metadata.ts',text,ts705.ScriptTarget.Latest,true),nodes=[];function visit(n){if(ts705.isCallExpression(n)&&ts705.isPropertyAccessExpression(n.expression)&&n.expression.name.text==='on'&&n.arguments[0]?.text==='message'&&n.arguments[1]?.getText(ast).includes('parseLocalFirstSite705(frame.id)'))nodes.push(n.arguments[1]);ts705.forEachChild(n,visit)}visit(ast);assert.equal(nodes.length,1)
 const code=ts705.transpileModule('globalThis.receive='+nodes[0].getText(ast),{compilerOptions:{target:ts705.ScriptTarget.ES2022}}).outputText;let fails=0;const s=confirmationScope772({process:{platform:'darwin'},authenticated:false,parseLocalFocus705:focusParser705(false),parseLocalFirstSite705:firstParser705(),localR14:null,localFocusResult:null,localFirstSite:{R:null,W:null,M:null},required:[],receipts:new Set(),fail(){fails++}});vm.runInNewContext(code,s);const send=f=>s.receive(JSON.stringify(f));send({type:'system.ping',id:'D476_LOCAL_R14_1'});assert.equal(s.localR14,null);s.authenticated=true;send({type:'system.ping',id:'D476_LOCAL_R14_1',extra:'PRIVATE'});send({type:'system.ping',id:'D476_LOCAL_R14_4'});assert.equal(s.localR14,null);send({type:'system.ping',id:'D476_LOCAL_R14_2'});send({type:'system.ping',id:'D476_LOCAL_R14_3'});assert.equal(s.localR14,2);assert.equal(fails,0);assert.equal(s.receipts.size,0)
});

const hostObservation808=[{"path": "tests/fixtures/desktop-476/local-acceptance.cpp", "sha": "f29801b4a6f4103d04a06da324719e38c69234d23b52c2220f2dca27b80500ad", "pairs": [["static bool firstNative,firstRenderer,dataSeen;", "static bool firstNative,firstRenderer,dataSeen/*OBS788_JOIN_BEGIN*/,r14Seen/*OBS788_JOIN_END*/;"], ["bool D476LocalAcceptance::firstNative=false;bool D476LocalAcceptance::firstRenderer=false;bool D476LocalAcceptance::dataSeen=false;", "bool D476LocalAcceptance::firstNative=false;bool D476LocalAcceptance::firstRenderer=false;bool D476LocalAcceptance::dataSeen=false;/*OBS788_JOIN_BEGIN*/bool D476LocalAcceptance::r14Seen=false;/*OBS788_JOIN_END*/"], ["if(text(f,L\"type\")!=L\"system.ping\"||!current(h))return;auto id=text(f,L\"id\");if(rendererSite(h,id.c_str()))return;", "if(text(f,L\"type\")!=L\"system.ping\"||!current(h))return;auto id=text(f,L\"id\");if(rendererSite(h,id.c_str()))return;/*OBS788_JOIN_BEGIN*/\n if(id==L\"D476_LOCAL_R14_1\"||id==L\"D476_LOCAL_R14_2\"||id==L\"D476_LOCAL_R14_3\"){if(!r14Seen){r14Seen=true;try{emit(h,id.c_str());}catch(...){}}return;}/*OBS788_JOIN_END*/"]]}, {"path": "tests/fixtures/desktop-476/local-acceptance.swift", "sha": "b608c449395809fce3bd566562cd70ee718f5df60b6531ff15c0664201254699", "pairs": [["static var firstNative=false;static var firstRenderer=false;static var dataSeen=false", "static var firstNative=false;static var firstRenderer=false;static var dataSeen=false/*OBS788_JOIN_BEGIN*/;static var r14Seen=false/*OBS788_JOIN_END*/"], ["if rendererSite(h,id){return};if id==\"D476_LOCAL_DATA_SEEN\"", "if rendererSite(h,id){return};/*OBS788_JOIN_BEGIN*/if [\"D476_LOCAL_R14_1\",\"D476_LOCAL_R14_2\",\"D476_LOCAL_R14_3\"].contains(id){if !r14Seen{r14Seen=true;observation(h,id)};return};/*OBS788_JOIN_END*/if id==\"D476_LOCAL_DATA_SEEN\""]]}, {"path": "tests/desktop-native-thread-metadata-476.test.ts", "sha": "04b5b5edcaf59cfe666f5e84de6a1a386ea4f48d493023e13ef75bd7a9c084f2", "pairs": [["/*OBS788_JOIN_BEGIN*/ const localAcpObservation795=createLocalAcpObservation795(process.platform==='win32')\n/*OBS788_JOIN_END*/ manager.setHandbackSink", "/*OBS788_JOIN_BEGIN*/ const localAcpObservation795=createLocalAcpObservation795(process.platform==='win32');if(process.platform==='win32')t.signal.addEventListener('abort',()=>{try{localAcpObservation795.markAbort()}catch{}},{once:true})\n/*OBS788_JOIN_END*/ manager.setHandbackSink"], ["const localFirstSite:{R:number|null;W:number|null;M:number|null}={R:null,W:null,M:null}", "const localFirstSite:{R:number|null;W:number|null;M:number|null}={R:null,W:null,M:null}/*OBS788_JOIN_BEGIN*/;let localR14:1|2|3|null=null/*OBS788_JOIN_END*/"], ["if(frame.id==='D476_LOCAL_DATA_SEEN'){", "/*OBS788_JOIN_BEGIN*/if(frame.id==='D476_LOCAL_R14_1'||frame.id==='D476_LOCAL_R14_2'||frame.id==='D476_LOCAL_R14_3'){if(Object.keys(frame).sort().join()==='id,type'&&localR14===null)localR14=Number(frame.id.slice(-1)) as 1|2|3;return}/*OBS788_JOIN_END*/if(frame.id==='D476_LOCAL_DATA_SEEN'){"], ["if(Buffer.byteLength(line,'utf8')<=512)process.stdout.write(line)}}catch{};/*OBS788_JOIN_END*/surfaceLease.retain();", "if(Buffer.byteLength(line,'utf8')<=512)process.stdout.write(line)}}catch{};try{if(primaryFailed&&process.platform==='win32'){const line='D476_LOCAL_ACP_DETAIL_808 '+JSON.stringify(localAcpObservation795.detail())+'\\n';if(Buffer.byteLength(line,'utf8')<=512)process.stdout.write(line)}}catch{};try{if(primaryFailed){const line='D476_LOCAL_R14_DETAIL_808 '+JSON.stringify({schema:1,first:localR14})+'\\n';if(Buffer.byteLength(line,'utf8')<=128)process.stdout.write(line)}}catch{};/*OBS788_JOIN_END*/surfaceLease.retain();"]]}];
// Source-only lineage: the new close observation applies to this exact consumer.
function hostObservationSource808(file,source){
 if(file!=='tests/desktop-native-thread-metadata-476.test.ts')return source
 assert.ok(source.includes('/*OBS476_CLOSE_BEGIN*/'),'current owned close observation required')
 return restoreCloseObservation476('native',restoreHostTick(restoreSuccessTiming476(source)))
}
test('host observation source consumer rejects missing duplicated and altered close layer in both EOL profiles',()=>{
 const file='tests/desktop-native-thread-metadata-476.test.ts',marker='/*OBS476_CLOSE_BEGIN*/',end='/*OBS476_CLOSE_END*/',actual=read(file).replace(/\r\n/g,'\n')
 for(const eol of ['\n','\r\n']){
  const source=actual.replace(/\n/g,eol),begin=source.indexOf(marker),finish=source.indexOf(end,begin);assert.ok(begin>=0&&finish>begin)
  assert.doesNotThrow(()=>hostObservationSource808(file,source))
  if(eol==='\n')assert.throws(()=>hostObservationSource808(file,source.replace(localAcpPhasePairs[0][0],localAcpPhasePairs[0][1])),/LOCAL_ACP_PHASE_ONCE/)
  for(const bad of [source.slice(0,begin)+source.slice(finish+end.length),source.replace(marker,marker+marker),source.replace(marker,'/*OBS475_CLOSE_BEGIN*/'),source+eol])assert.throws(()=>hostObservationSource808(file,bad),{code:'ERR_ASSERTION'})
  assert.equal(hostObservationSource808('tests/fixtures/desktop-476/local-acceptance.cpp',source),source,'other consumer paths remain unchanged')
 }
})
test('host observation increment preserves complete preceding fixture bytes under LF/CRLF',()=>{
 for(const entry of hostObservation808){const current=hostObservationSource808(entry.path,read(entry.path)).replace(/\r\n/g,'\n');let original=current;for(const [before,after] of [...entry.pairs].reverse()){assert.equal(original.split(after).length,2,entry.path);original=original.replace(after,before)}assert.equal(createHash('sha256').update(original).digest('hex'),entry.sha);for(const eol of ['\n','\r\n']){const base=original.replace(/\n/g,eol);let candidate=base;for(const [before,after] of entry.pairs){const b=before.replace(/\n/g,eol),a=after.replace(/\n/g,eol);assert.equal(candidate.split(b).length,2);candidate=candidate.replace(b,a)}assert.equal(candidate,current.replace(/\n/g,eol));for(const [before,after] of [...entry.pairs].reverse()){const b=before.replace(/\n/g,eol),a=after.replace(/\n/g,eol);assert.equal(candidate.split(a).length,2);candidate=candidate.replace(a,b)}assert.equal(candidate,base)}}
});
test('ACP error projection never invokes accessors or serializes unrecognized values',async()=>{
 const make=actualAcpObserver808();let getters=0;const accessor=Object.defineProperty({},'code',{get(){getters++;throw Error('PRIVATE')}}),observer=make(true,()=>10);await assert.rejects(observer.track(Promise.reject(accessor)),e=>e===accessor);assert.equal(observer.detail().errorClass,'UNKNOWN');assert.equal(getters,0)
 const revoked=Proxy.revocable({},{});revoked.revoke();const obs=make(true,()=>10);let same=false;try{await obs.track(Promise.reject(revoked.proxy))}catch(e){same=e===revoked.proxy}assert.equal(same,true);assert.equal(obs.detail().errorClass,'UNKNOWN');assert.equal(obs.detail().messageClass,'UNKNOWN')
 const unknown=make(true,()=>10),err=Object.assign(new Error('SECRET_PATH'),{code:'SECRET_UNRECOGNIZED'});await assert.rejects(unknown.track(Promise.reject(err)),e=>e===err);const json=JSON.stringify(unknown.detail());assert.equal(unknown.detail().errorClass,'OTHER');assert.equal(json.includes('SECRET'),false);assert.ok(Buffer.byteLength(json,'utf8')<512)
 for(const [error,code,message] of [[new Error('ACP subprocess teardown timed out'),'UNKNOWN','MESSAGE_MATCH_TEARDOWN'],[Object.assign(new Error('ACP subprocess teardown timed out'),{code:'EPIPE'}),'EPIPE','MESSAGE_MATCH_TEARDOWN']]){const o=make(true,()=>10);let same=false;try{await o.track(Promise.reject(error))}catch(e){same=e===error}assert.equal(same,true);assert.equal(o.detail().errorClass,code);assert.equal(o.detail().messageClass,message)}
 let messages=0;const messageTrap=Object.defineProperty({},'message',{get(){messages++;throw Error('PRIVATE')}}),m=make(true,()=>10);let messageSame=false;try{await m.track(Promise.reject(messageTrap))}catch(e){messageSame=e===messageTrap}assert.equal(messageSame,true);assert.equal(m.detail().messageClass,'UNKNOWN');assert.equal(messages,0)
 assert.ok(read('src/acp/win-spawn.ts').includes('reject(new Error("ACP subprocess teardown timed out"))'))
});
