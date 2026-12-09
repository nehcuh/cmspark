/** Real ACP peers and the original manual confirmation. The observer only stores closed phase tokens. */
import test from 'node:test'
import assert from 'node:assert/strict'
import {EventEmitter} from 'node:events'
import {createHmac} from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {createLocalAcpObservation795,installLocalAcpPhaseNotes,openLocalAcpPhase} from './fixtures/local-acp-observation-795'

test('fictional ACP phases stay distinct from denial, and an unannotated null stays UNKNOWN',{timeout:40000},async t=>{
 const dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'acp-phase-476-'))),previous=process.env.CMSPARK_DATA_DIR,skip=process.env.CMSPARK_SKIP_LOGIN_ENV
 process.env.CMSPARK_DATA_DIR=dir;process.env.CMSPARK_SKIP_LOGIN_ENV='1'
 const sessionScript=path.join(dir,'session-refuse.cjs')
 fs.writeFileSync(sessionScript,"'use strict';const readline=require('node:readline');const send=f=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',...f})+'\\n');readline.createInterface({input:process.stdin}).on('line',line=>{const frame=JSON.parse(line);if(frame.method==='initialize')send({id:frame.id,result:{protocolVersion:1}});else if(frame.method==='session/new')send({id:frame.id,error:{code:-32603,message:'owned'}})})\n")
 const win=await import('../src/acp/win-spawn'),rpc=await import('../src/acp/jsonrpc-stdio'),protocol=await import('../src/acp/protocol-session')
 let current=createLocalAcpObservation795(true)
 const box={note(kind:unknown){current.note(kind)}}
 installLocalAcpPhaseNotes(box,win,rpc,(object,method,impl)=>t.mock.method(object as never,method as never,impl as never))
 const realStart=protocol.tryStartProtocolSession
 t.mock.method(protocol,'tryStartProtocolSession',(opts:Parameters<typeof realStart>[0])=>openLocalAcpPhase(current,opts,()=>realStart(opts)))
 t.after(()=>{if(previous===undefined)delete process.env.CMSPARK_DATA_DIR;else process.env.CMSPARK_DATA_DIR=previous;if(skip===undefined)delete process.env.CMSPARK_SKIP_LOGIN_ENV;else process.env.CMSPARK_SKIP_LOGIN_ENV=skip;fs.rmSync(dir,{recursive:true,force:true})})
 async function run(command:string,args:string[],annotated:boolean){
  current=createLocalAcpObservation795(true)
  const opts={command,args,cwd:dir,env:{},session:{} as any,hooks:{onTimeline(){}}}
  const handle=annotated?await protocol.tryStartProtocolSession(opts):await current.track(realStart(opts))
  assert.equal(handle,null)
  const detail=current.detail();assert.equal(JSON.stringify(detail).includes('owned'),false);assert.ok(Buffer.byteLength(JSON.stringify(detail),'utf8')<512)
  return detail.phase
 }
 // Direct protocol start prepares Windows process ownership first, the same prerequisite the manager uses before spawn.
 if(process.platform==='win32'){const {prepareWindowsJob}=await import('../src/process/windows-job');await prepareWindowsJob()}
 const quiet=box.note;box.note=()=>{}
 assert.equal(await run(process.execPath,['-e','process.exit(0)'],false),'UNKNOWN')
 box.note=quiet
 const spawnFault=process.platform==='win32'?{command:path.join(dir,'missing-owned-acp.exe'),args:[]}:{command:process.execPath,args:['\0']}
 assert.deepEqual([
  await run(spawnFault.command,spawnFault.args,true),
  await run(process.execPath,['-e','process.exit(0)'],true),
  await run(process.execPath,[sessionScript],true),
 ],['SPAWN','INITIALIZE','SESSION'])

 const {initDataDir,saveConfig}=await import('../src/config'),acp=await import('../src/acp/manager'),{createNativeLocalWorkRuntime}=await import('../src/desktop/local-work-runtime'),{commitNativeLocalHandback}=await import('../src/desktop/local-handback'),{formatHandbackChatMessage}=await import('../src/acp/handback-format'),{SecurityConfirmationManager}=await import('../src/security-confirmation'),{ThreadManager}=await import('../src/threads/thread-manager'),{DesktopIdentityRegistry}=await import('../src/desktop/identity'),{createDesktopChannel}=await import('../src/desktop/channel')
 const agentScript=path.resolve(__dirname,'../../tests/fixtures/desktop-476/local-agent.cjs'),permissionFile=path.join(dir,'permission-outcome')
 await initDataDir();saveConfig({modules:{'devsec-workspace':{available:true,enabled:true}},embedded_terminal:{enabled:true},acp:{enabled:true,policy:{require_workspace:true,force_confirm_session_start:true,default_profile:'review_readonly'},servers:{owned:{enabled:true,display_name:'Owned controlled ACP',transport:'stdio',command:process.execPath,args:[agentScript],protocol:'acp',env:{OWNED_LOCAL_PERMISSION_FILE:permissionFile},policy:{profile:'review_readonly'}}}},coding_handoff:{open_local_terminal:true}} as any)
 const seen:{command:string;args:string[];child:any}[]=[]
 const realSpawn=win.spawnAcpChild
 t.mock.method(win,'spawnAcpChild',(command:string,args:string[],options:any)=>{const child=realSpawn(command,args,options);seen.push({command,args:[...args],child});return child})
 async function desktop(mode:'deny'|'allow'){
  acp._resetAcpManagerForTests();const threads=new ThreadManager();threads.create('Native local A','native-local-A');threads.create('Unchanged sibling','native-local-B');threads.update('native-local-A',{workspace_root:dir})
  const runtime=createNativeLocalWorkRuntime({threads,activity:()=>'idle'}),manager=acp.getAcpManager();let saved=0
  manager.setHandbackSink(({session,handback})=>{saved++;assert.equal(commitNativeLocalHandback(session,formatHandbackChatMessage({agentId:session.agent_id,mode:session.mode||'review_readonly',partial:session.partial,handback,diffSummary:session.diff_summary||null,paths:[]})),true)})
  const registry=new DesktopIdentityRegistry(),confirmations=new SecurityConfirmationManager(),ws:any=new EventEmitter(),sent:any[]=[];ws.readyState=1;ws.send=(s:string)=>sent.push(JSON.parse(s));ws.close=ws.terminate=()=>{ws.readyState=3;ws.emit('close')}
  const channel=createDesktopChannel({registry,securityConfirmations:confirmations,services:{threads,skills:{list:()=>[],listKnowledge:()=>[]},mcp:{listServers:()=>[]}},maxPayload:10485760,localRuntime:runtime} as any)
  try{
   channel.wss.emit('connection',ws);assert.equal(sent.shift().type,'desktop.challenge.request');const cap=registry.issue('owned-phase-476'),emit=(v:any)=>ws.emit('message',Buffer.from(JSON.stringify(v)))
   emit({type:'desktop.hello',capability_id:cap.capabilityId,protocol_version:1});const challenge=sent.shift()
   emit({type:'desktop.authenticate',capability_id:cap.capabilityId,protocol_version:1,proof:createHmac('sha256',Buffer.from(cap.secret,'hex')).update(JSON.stringify(['cmspark.desktop.auth.v1',cap.capabilityId,challenge.connection_id,1,challenge.nonce])).digest('hex')});assert.equal(sent.shift().type,'desktop.ready')
   const wait=async(pred:()=>any)=>{const start=Date.now();while(Date.now()-start<10000){const found=pred();if(found)return found;await new Promise(r=>setTimeout(r,20))}throw Error('OWNED_PHASE_WAIT')}
   const decide=async(approved:boolean)=>{const frame=await wait(()=>sent.find(v=>v.type==='desktop.confirmation.request'&&v.purpose==='local-work'&&!v.answered));frame.answered=true;assert.equal(frame.timeout_ms,45000);assert.ok(Math.abs(frame.deadline_ms-Date.now()-45000)<2000);const decision={type:'desktop.confirmation.decision',purpose:'local-work',confirmation_id:frame.confirmation_id,thread_id:'native-local-A',action_digest:frame.action_digest,approved};assert.deepEqual(Object.keys(decision).sort(),['action_digest','approved','confirmation_id','purpose','thread_id','type']);emit(decision)}
   emit({type:'desktop.local.state',id:'state',thread_id:'native-local-A'});const state=await wait(()=>sent.find(v=>v.type==='desktop.local.state.result'));assert.equal(state.ok,true)
   const started=Date.now();emit({type:'desktop.agent.start',id:'agent',thread_id:'native-local-A',revision:state.state.revision,agent_id:'owned',goal:mode==='deny'?'deny':'PHASE_PRIVATE_GOAL_795'})
   await decide(mode==='allow')
   if(mode==='deny'){const result=await wait(()=>sent.find(v=>v.type==='desktop.agent.start.result'));assert.equal(result.ok,false);assert.equal(result.error_code,'LOCAL_DENIED');assert.equal(seen.length,0);assert.equal(fs.existsSync(permissionFile),false);assert.equal(current.snapshot().attempts,0);assert.equal(current.detail().phase,null);assert.equal(new ThreadManager().readDesktopDialog('native-local-A').messages.length,0);assert.equal(new ThreadManager().readDesktopDialog('native-local-B').messages.length,0);assert.ok(Date.now()-started<45000);return}
   const startedResult=await wait(()=>sent.find(v=>v.type==='desktop.agent.start.result'));assert.equal(startedResult.ok,true)
   await decide(false);await wait(()=>saved===1)
   assert.equal(seen.length,1);assert.equal(seen[0].command,process.execPath);assert.deepEqual(seen[0].args,[agentScript])
   if(process.platform!=='win32'){assert.equal(seen[0].child.spawnfile,process.execPath);assert.deepEqual(seen[0].child.spawnargs,[process.execPath,agentScript])}
   assert.equal(fs.readFileSync(permissionFile,'utf8'),'DENIED');const disk=new ThreadManager().readDesktopDialog('native-local-A');assert.equal(disk.messages.length,1);assert.ok(disk.messages.some((m:{content:string})=>m.content.includes('D476_AGENT_PERMISSION_DENIED')));assert.equal(new ThreadManager().readDesktopDialog('native-local-B').messages.length,0)
   const detail=current.detail();assert.equal(detail.phase,'DENIED');assert.equal(detail.outcome,'HANDLE');assert.equal(detail.attempts,1);assert.equal(JSON.stringify(detail).includes('PHASE_PRIVATE'),false);assert.equal(JSON.stringify(detail).includes('forbidden'),false);assert.equal(saved,1)
  }finally{await manager.shutdown();confirmations.rejectAll('disconnect');ws.terminate()}
 }
 current=createLocalAcpObservation795(true);seen.length=0;await desktop('deny')
 current=createLocalAcpObservation795(true);seen.length=0;await desktop('allow')
})
