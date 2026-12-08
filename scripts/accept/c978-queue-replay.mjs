// Isolated, native X11 replay. Only the text projection of this run is retained.
import {spawn, execFileSync} from 'node:child_process'
import fs from 'node:fs'
import assert from 'node:assert/strict'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import net from 'node:net'

const root = '/tmp/c978-replay-run'
const data = path.join(root, 'data')
const output = '/tmp/c978-queue-result.json'
const scripts = path.dirname(fileURLToPath(import.meta.url))
const env = {...process.env, CMSPARK_DATA_DIR: data, FAKE_LLM_ROOT: root, FAKE_LLM_PORT: '35542', FAKE_FAIL_TEXT: 'Rose cloud'}
const stems = ['Amber finch','Indigo kite','Lilac moon','Paper comet','Tin plum','Silver moth','Mint leaf','Lemon raft','Copper pine','Rose cloud','Pearl boat']
const [A,Q1,Q2,D,N,S,SQ,SD,F,FQ,FD] = stems
const r = {head:'c978390de008e784e640bb8634ff42f902aeb7c9',fixture:process.env.GITHUB_SHA,
  companion_tree:execFileSync('git',['rev-parse','HEAD:companion'],{encoding:'utf8'}).trim(),
  checkpoints:[],input_actions:[],outcome:'incomplete'}
const delay = ms => new Promise(resolve=>setTimeout(resolve,ms))
const save = ()=>fs.writeFileSync(output,JSON.stringify(r,null,2))
const file = name=>path.join(root,name)
const read = name=>fs.existsSync(file(name))?fs.readFileSync(file(name),'utf8'):''
const control = (name,value)=>fs.writeFileSync(file(name),value)
const children=[]
function start(cmd,args,name) {
  const fd=fs.openSync(file(name+'.log'),'a')
  const cp=spawn(cmd,args,{env,cwd:path.resolve('companion'),stdio:['ignore',fd,fd]})
  cp.on('error',e=>{r.child_error=String(e);save()})
  children.push(cp)
  fs.closeSync(fd)
}
const xdo=(...args)=>execFileSync('xdotool',args.map(String),{encoding:'utf8'}).trim()
let stage='startup'
async function wait(label, fn, ms=17000){
  stage=label
  let detail=''
  for(const until=Date.now()+ms;Date.now()<until;){
    try{const value=await fn(); if(value)return value}catch(e){detail=e.message}
    await delay(100)
  }
  throw new Error(label+' timed out '+detail)
}
function portOpen(port) {
  return new Promise(resolve=>{
    const s=net.connect(port,'127.0.0.1')
    s.on('connect',()=>{s.destroy();resolve(true)})
    s.on('error',()=>resolve(false))
  })
}
function rows(){
  const dir=path.join(data,'threads')
  if(!fs.existsSync(dir))return []
  return fs.readdirSync(dir).filter(n=>n.endsWith('.json')&&n!=='index.json').flatMap(n=>{
    const content=JSON.parse(fs.readFileSync(path.join(dir,n),'utf8'))
    return (Array.isArray(content)?content:content.messages||[]).filter(m=>m.role==='user').map(m=>({
      thread:n.slice(0,-5),id:m.client_message_id??null,message_id:m.id??m.message_id??null,text:m.content}))
  })
}
function model(){
  const requests=read('llm-requests.jsonl').split('\n').filter(Boolean).map(s=>JSON.parse(s))
  return requests.filter(e=>e.method==='POST').map(e=>{
    const messages=e.messages||[]
    const users=messages.filter(m=>m.role==='user').map(m=>m.content)
    const quick=e.stream===true && messages.some(m=>m.role==='system' && String(m.content).includes('CMspark Quick Chat'))
    // Auxiliary requests can include quoted conversation excerpts. Only exact, last user messages count.
    const last=users.at(-1)
    return {at:e.at,stream:e.stream,quick,last:stems.includes(last)?last:null,history:users.slice(0,-1).filter(u=>stems.includes(u))}
  })
}
let client,call,ev
async function attach(){
  const list=await (await fetch('http://127.0.0.1:9222/json/list')).json()
  const target=list.find(p=>p.type==='page' && /^http:\/\/127\.0\.0\.1[:/]/.test(p.url))
  if(!target)return false
  client=new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((resolve,reject)=>{client.onopen=resolve;client.onerror=reject})
  const replies=new Map()
  let seq=0
  client.onmessage=event=>{const m=JSON.parse(event.data); const done=replies.get(m.id); if(done){replies.delete(m.id);m.error?done.reject(new Error(m.error.message)):done.resolve(m.result)}}
  call=(method,params={})=>new Promise((resolve,reject)=>{const id=++seq;replies.set(id,{resolve,reject});client.send(JSON.stringify({id,method,params}))})
  ev=async expression=>{
    const res=await call('Runtime.evaluate',{expression,returnByValue:true})
    if(res.exceptionDetails)throw new Error(res.exceptionDetails.exception?.description||res.exceptionDetails.text)
    return res.result.value
  }
  r.window={title:target.title,origin:new URL(target.url).origin}
  return true
}
async function observe(){
  await call('Runtime.enable')
  const proto=(await call('Runtime.evaluate',{expression:'EventSource.prototype'})).result.objectId
  const arr=(await call('Runtime.queryObjects',{prototypeObjectId:proto})).objects.objectId
  const status=await call('Runtime.callFunctionOn',{objectId:arr,returnByValue:true,functionDeclaration:`function(){
    const streams = Array.from(this).filter(e=>e.readyState!==2 && new URL(e.url).pathname==='/api/events');
    if(streams.length!==1)return streams.length;
    window.__replayEvents=[];
    window.__replayKeys=[];
    streams[0].addEventListener('message',e=>{
      const d=JSON.parse(e.data);
      if(!['chat.enqueued','chat.user','chat.done','chat.error','error','file.upload_error'].includes(d.type))return;
      window.__replayEvents.push({at:new Date().toISOString(),type:d.type,id:d.id??null,client_message_id:d.client_message_id??null,
        thread:d.thread_id??null,message_id:d.message_id??null,depth:d.depth??null,content:d.type==='chat.user'?d.content:null,
        error:d.error??d.message??null});
    });
    document.addEventListener('keydown',e=>{
      if(e.key==='Enter')window.__replayKeys.push({at:new Date().toISOString(),trusted:e.isTrusted,shift:e.shiftKey,
        target:e.target.id,text:e.target.value,busy:!document.querySelector('#stopGo').hidden});
    },{capture:true,passive:true});
    return streams.length;
  }`})
  return status.result.value===1
}
async function ui(){
  return ev(`(()=>({status:document.querySelector('#status').textContent,input:document.querySelector('#text').value,
    busy:!document.querySelector('#stopGo').hidden,hint:document.querySelector('#sendHint').textContent,
    title:document.title,thread:typeof threadId==='string'?threadId:null}))()`)
}
async function live(){
  const [v,frames,keys]=await Promise.all([ui(),ev('window.__replayEvents'),ev('window.__replayKeys')])
  return {at:new Date().toISOString(),...v,frames,keys,rows:rows(),model:model()}
}
async function point(selector){
  const p=await ev(`(()=>{const el=document.querySelector(${JSON.stringify(selector)});if(!el)return null;
    const b=el.getBoundingClientRect();return b.width&&b.height?{x:b.x+b.width/2,y:b.y+b.height/2}:null})()`)
  if(!p)throw new Error('control not visible '+selector)
  await call('Input.dispatchMouseEvent',{type:'mousePressed',button:'left',clickCount:1,...p})
  await call('Input.dispatchMouseEvent',{type:'mouseReleased',button:'left',clickCount:1,...p})
}
function stay(text){control('hold-match.txt',text)}
async function type(text){
  await point('#text')
  xdo('key','--clearmodifiers','ctrl+a')
  xdo('type','--clearmodifiers','--delay','8',text)
  await wait('input '+text,async()=>(await ui()).input===text)
}
async function key(text,shift){
  await type(text)
  const v=await ui()
  assert.equal(v.busy,shift,text+' keyboard mode')
  const before=await ev('window.__replayKeys.length')
  xdo('key','--clearmodifiers',shift?'shift+Return':'Return')
  const k=await wait('trusted key '+text,async()=> (await ev('window.__replayKeys'))[before])
  assert.deepEqual([k.trusted,k.target,k.text,k.shift,k.busy],[true,'text',text,shift,shift])
  r.input_actions.push(k);save()
}
function enqs(s){return s.frames.filter(f=>f.type==='chat.enqueued')}
function users(s,text){return s.frames.filter(f=>f.type==='chat.user' && f.content===text)}
function counts(s,text,tid){
  return [s.rows.filter(row=>row.text===text&&(!tid||row.thread===tid)).length,
    s.model.filter(req=>req.quick&&req.last===text).length]
}
async function snap(label,ready,verify){
  // Wait for receipts/disk/model to arrive, then assert the stable view independently.
  const s=await wait(label, async()=>{const s=await live();return ready(s)?s:null})
  r.checkpoints.push({name:label,...s});save()
  if(verify)verify(s)
  return s
}
function state(s,status,input){assert.equal(s.status,status);assert.equal(s.input,input)}
function assertCounts(s,text,n,tid){assert.deepEqual(counts(s,text,tid),[n,n],text)}
function receipt(s,text,id,tid){
  const us=users(s,text)
  assert.equal(us.length,1,text)
  assert.equal(us[0].id,null)
  assert.equal(us[0].client_message_id,id)
  assert.equal(us[0].thread,tid)
  assert.deepEqual(s.rows.filter(row=>row.text===text).map(row=>[row.id,row.thread]),[[id,tid]])
  assertCounts(s,text,1,tid)
}
async function enqueue(text,depth,status){
  const old=(await ev('window.__replayEvents')).filter(f=>f.type==='chat.enqueued').length
  await key(text,true)
  const take=await snap('enqueue '+text,s=>enqs(s).length>old,s=>{
    assert.equal(enqs(s).length,old+1)
    const f=enqs(s).at(-1)
    assert.equal(f.depth,depth);assert.match(f.id,/^quick-/);assert.equal(f.client_message_id,null)
    assertCounts(s,text,0,f.thread);state(s,status,'')
  })
  return enqs(take).at(-1)
}
async function newThread(){
  await point('#newChat')
  await wait('new thread selected',async()=>ev("document.activeElement?.id==='text'"))
  await delay(350)
}
async function active(text){
  stay(text)
  await key(text,false)
  const s=await snap('active '+text,s=>s.busy && counts(s,text)[1]===1 && users(s,text).length===1)
  const f=users(s,text)[0]
  receipt(s,text,f.client_message_id,f.thread)
  return f.thread
}
async function delivered(text,q,status,draft,verify){
  return snap('delivered '+text,s=>users(s,text).length>0 && counts(s,text,q.thread).every(n=>n>0),s=>{
    receipt(s,text,q.id,q.thread);state(s,status,draft);if(verify)verify(s)
  })
}
async function completed(text,q,draft){
  return snap('idle '+text,s=>!s.busy && s.frames.some(f=>f.type==='chat.done'&&f.thread===q.thread)&&counts(s,text,q.thread)[1]===1,
    s=>{receipt(s,text,q.id,q.thread);state(s,'已发送',draft);assertCounts(s,draft,0)})
}
async function main(){
  fs.mkdirSync(path.join(data,'threads'),{recursive:true})
  fs.writeFileSync(path.join(data,'config.json'),JSON.stringify({port:35541,llm:{base_url:'http://127.0.0.1:35542/v1',model_name:'controlled-c978',api_key:'fake-local-test',protocol:'openai'}}),{mode:0o600})
  fs.writeFileSync(path.join(data,'.paired'),'paired\n',{mode:0o600})
  control('mode.txt','ok');stay('')
  start('openbox',[],'wm')
  start('/usr/bin/python3',[path.join(scripts,'c978-sni-host.py')],'host')
  await wait('native host ready',()=>read('sni.json'))
  start(process.execPath,[path.join(scripts,'c978-fake-llm.mjs')],'model')
  await wait('model online',()=>portOpen(35542))
  start(process.execPath,['dist/index.js','start'],'companion')
  await wait('companion online',()=>portOpen(35541))
  start(process.execPath,['dist/index.js','tray'],'tray')
  const native=()=>JSON.parse(read('sni.json'))
  const item=await wait('native SNI item',()=>{const s=native();return s.item&&s.button?s:null})
  await delay(3000)
  assert.equal(await portOpen(9222),false)
  const liveItem=native()
  xdo('mousemove',...liveItem.button,'click','1')
  r.native_pointer=xdo('getmouselocation','--shell')
  const menu=await wait('visible native menu item 快速对话',()=>{const s=native();return s.row?s:null})
  xdo('mousemove',...menu.row,'click','1')
  r.entry={item:menu.item,menu_path:menu.menu_path,mouse:[liveItem.button,menu.row],label:'快速对话',exported_labels:menu.labels}
  await wait('production summoner action',()=>read('tray.log').includes('Mapped action: summoner'))
  await wait('tray-opened Chrome',attach)
  const wid=await wait('X11 window',()=>xdo('search','--onlyvisible','--name','CMspark 快速对话').split('\n')[0])
  xdo('windowactivate','--sync',wid)
  await wait('attach read-only SSE listener',observe)
  await newThread()
  const tid=await active(A)
  const one=await enqueue(Q1,1,'已排队')
  const two=await enqueue(Q2,2,'已排队（2 条）')
  assert.equal(one.thread,tid);assert.equal(two.thread,tid);assert.notEqual(one.id,two.id)
  await type(D)
  await snap('double queued with draft',()=>true,s=>{state(s,'已排队（2 条）',D);for(const t of [Q1,Q2,D])assertCounts(s,t,0)})
  stay(Q1)
  await delivered(Q1,one,'已送达 1 条，仍有 1 条排队中',D,s=>{assertCounts(s,Q2,0);assert.equal(users(s,Q2).length,0);assertCounts(s,D,0)})
  stay(Q2)
  await delivered(Q2,two,'已发送',D,s=>{receipt(s,Q1,one.id,tid);assertCounts(s,D,0)})
  const fresh=await enqueue(N,1,'已排队')
  assert.equal(fresh.thread,tid);assert(![one.id,two.id].includes(fresh.id))
  await type(D)
  stay(N)
  await delivered(N,fresh,'已发送',D)
  stay('')
  await completed(N,fresh,D)

  await newThread()
  const single=await active(S)
  assert.notEqual(single,tid)
  const q=await enqueue(SQ,1,'已排队')
  await type(SD)
  await snap('single queued with draft',()=>true,s=>{state(s,'已排队',SD);assertCounts(s,SQ,0)})
  stay(SQ)
  await delivered(SQ,q,'已发送',SD)
  stay('')
  await completed(SQ,q,SD)

  await newThread()
  const errThread=await active(F)
  assert(![tid,single].includes(errThread))
  const failed=await enqueue(FQ,1,'已排队')
  await type(FD)
  stay(FQ)
  await delivered(FQ,failed,'已发送',FD)
  stay('')
  await snap('controlled model error',s=>s.frames.some(f=>f.type==='chat.error' && f.thread===errThread) && s.status.includes('controlled-fail'),s=>{
    receipt(s,FQ,failed.id,errThread);assert.equal(s.input,FD);assertCounts(s,FD,0)
    const err=s.frames.find(f=>f.type==='chat.error'&&f.thread===errThread)
    assert.equal(err.id,null);assert.equal(err.client_message_id,null)
    assert.equal(s.frames.filter(f=>['chat.error','error','file.upload_error'].includes(f.type)).length,1)
  })
  r.outcome='pass'
}
try{await main()}catch(e){
  r.failure={stage,message:e.message,stack:String(e.stack)}
  if(ev){try{r.failure.live=await live()}catch{}}
  r.outcome='failed';process.exitCode=1
}finally{
  r.diagnostics={host:read('host.log').split('\n').slice(-15),tray:read('tray.log').split('\n').filter(l=>/Mapped action|Platform:|systray2 backend|Invalid seq_id/.test(l)).slice(-15),sni:read('sni.json')}
  save()
  console.log(JSON.stringify({outcome:r.outcome,stage,reason:r.failure?.message,checkpoints:r.checkpoints.map(s=>s.name)}))
  for(const p of children.reverse())p.kill()
  if(client)client.close()
  // The runner owns the ephemeral desktop and remaining application descendants.
  setTimeout(()=>process.exit(process.exitCode||0),300)
}

