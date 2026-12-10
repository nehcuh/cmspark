const fs = require('node:fs'), path = require('node:path'), net = require('node:net')
const vm = require('node:vm'), child = require('node:child_process'), {once} = require('node:events')
const readline = require('node:readline'), assert = require('node:assert/strict')
const work = path.resolve(__dirname,'..'), kind = process.env.REVIEW_KIND
const src = path.join(work,kind,'companion/src')
const ts = require(path.join(work,'head/companion/node_modules/typescript'))
const {DesktopMini} = require(src+'/mini/desktop-mini.ts'), {parseMiniInvocation} = require(src+'/mini/actions.ts')
const {SwiftTrayAdapter} = require(src+'/tray/swift-tray-bridge.ts')
const {handleComposerLeaseFamily} = require(src+'/ws/composer-lease.ts')
const web = require(src+'/summoner-web.ts')
const menu = fs.readFileSync(src+'/menu-bar-agent.ts','utf8')
function section(a,b) {
  const start=menu.indexOf('async function '+a+'('), end=menu.indexOf('\n'+b,start)
  assert.ok(start>=0 && end>start); return menu.slice(start,end)
}
const methods = [section('openSummonerWebShell','async function toggleSummonerWebShell'),section('runMiniAction','async function handleQuickAction'),section('handleAction','function cleanup(')].join('\n')
async function freePort() {
  const s=net.createServer(); s.listen(0,'127.0.0.1'); await once(s,'listening'); const port=s.address().port
  await new Promise(r=>s.close(r)); return port
}
async function main() {
  let port = await freePort(), opts, service, openActions=0, created=0, queues=0
  const answer = () => ({id:'review-A',title:'Fictional A'})
  const tray=new SwiftTrayAdapter()
  const calls = []
  let interrupted=false, documents=0, attempts=0, inspectFailed=false
  let rotated=false, atRotate=0, recoveredPort
  const after=[], backend=[], cookiesIssued=new WeakMap()
  require('node:diagnostics_channel').subscribe('http.server.response.finish',({request,response})=>{
    if(!rotated || request.socket.localPort!==port)return
    const route=request.url.split('?')[0]
    if(!['/api/health','/api/threads','/','/api/lease','/api/chat'].includes(route))return
    const rec={method:request.method,route,status:response.statusCode}
    if(route==='/') rec.setsCurrentSession=cookiesIssued.get(response)===true
    if(route==='/api/health'||route==='/api/lease'||route==='/api/chat'){
      rec.currentCookie=String(request.headers.cookie||'').split(/;\s*/).includes('cmspark_overlay='+service.token)
      rec.currentHeader=request.headers['x-cmspark-overlay-token']===service.token
    }
    after.push(rec);console.log(JSON.stringify({httpObservation:rec}))
  })
  require('node:diagnostics_channel').subscribe('http.server.request.start',({request,response})=>{
    if(rotated && request.socket.localPort===port && request.url.split('?')[0]==='/'){
      const original=response.writeHead
      response.writeHead=function(...args){
        const headers=args.find(x=>x && typeof x==='object')
        cookiesIssued.set(this,Object.entries(headers||{}).some(([k,v])=>k.toLowerCase()==='set-cookie' && String(v).includes('cmspark_overlay='+service.token+';')))
        return Reflect.apply(original,this,args)
      }
    }
    if(request.socket.localPort===port && request.method==='GET' && request.url.split('?')[0]==='/') documents++
  })
  const localWeb={...web,startSummonerWebServer:async o=>{
    opts=o; service=await web.startSummonerWebServer({...o,preferredPort:port}); assert.equal(service.port,port)
    if(process.env.REVIEW_SCENARIO==='first-load' && !interrupted){interrupted=true;web.stopSummonerWebServer()}
    return service
  },openLoopbackPage:async()=>{throw Error('unexpected browser fallback')}}
  const context={console,parseMiniInvocation,trayInstance:tray,summonerClient:{getMeetingPcmObservation:()=>null},companionClient:null,
    getPlatform:()=>'darwin',pollUnattendedCruiseChip:async()=>{},handleSummonerClosed:()=>{},reportOverlayShellUnavailable:()=>{throw Error('unavailable')},
    safeNotify:()=>{throw Error('unexpected notification')},require:()=>localWeb,module:{exports:{}},
    dispatchSummonerWeb:async (_client,msg)=>{
      if(msg.type==='thread.list') return {threads:[answer(),{id:'review-B',title:'Fictional B'}]}
      if(msg.type==='thread.select') {calls.push(msg.thread_id);return {thread:{id:msg.thread_id||'review-A',title:'Fictional'},messages:[{id:'history',role:'user',content:'Review history'}],run_status:'llm'}}
      if(msg.type==='thread.create') created++
      if(msg.type.startsWith('composer.lease.'))return handleComposerLeaseFamily(msg.type,msg,undefined,'summoner')
      if(msg.type==='chat.create'||msg.type==='chat.steer'){
        backend.push([msg.type,msg.thread_id,msg.message,msg.enqueue===true]); attempts++; if(msg.enqueue && msg.message==='queue') queues++
        web.pushSummonerWebEvent({type:msg.enqueue?'chat.enqueued':'chat.user',id:msg.id,thread_id:msg.thread_id})
        return {type:'accepted'}
      }
      return {}
    }}
  vm.runInNewContext(ts.transpileModule(methods+'\nmodule.exports={handleAction,runMiniAction,openSummonerWebShell}', {compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,context)
  const {handleAction,runMiniAction,openSummonerWebShell}=context.module.exports
  const mini = new DesktopMini(process.env.CMSPARK_DATA_DIR,{show:async()=>tray.setMiniVisible(true),hide(){},async stop(){}},runMiniAction,()=>{},s=>{throw Error(s)})
  context.desktopMini=mini
  const useLS=process.env.REVIEW_LAUNCH_SERVICES==='1'
  const task=useLS ? child.spawn('/usr/bin/env',['uv','run','--no-project','python',path.join(work,'testsrc','launch-bundle.py'),path.join(work,'bin','MiniReview.app')],{stdio:['pipe','pipe','inherit'],env:process.env}) : child.spawn(process.env.REVIEW_BUNDLED==='1' ? path.join(work,'bin','MiniReview.app','Contents','MacOS','MiniReview') : path.join(work,'bin',kind),[],{stdio:['pipe','pipe','inherit'],env:process.env})
  tray.proc=task
  const exited=once(task,'exit'), timer=setTimeout(()=>{task.kill('SIGTERM')},90000)
  tray.onAction(action=>{assert.deepEqual(action,{type:'mini-action',payload:{id:'chat'}});openActions++;void handleAction(action)})
  try {
    for await(const line of readline.createInterface({input:task.stdout})){
      if(!line.startsWith('{'))continue
      const e=JSON.parse(line)
      if(e.review||e.failure)console.log(JSON.stringify({...e,documents}))
      if(e.review==='ordinary Mini long press recovered input in place'){assert.equal(documents,1);assert.equal(openActions,2)}
      if(e.review==='original healthy ordinary long press' || e.review?.startsWith('detached healthy ordinary long press'))assert.equal(documents,1)
      if(e.review==='same-port authentication recovered by ordinary long press'){assert.equal(port,recoveredPort);assert.equal(documents,atRotate+1);assert.equal(attempts,1)}
      if(e.review==='one queue click in recovered document')assert.deepEqual(backend.filter(m=>m[2]==='fictional retry payload'),[['chat.create','review-A','fictional retry payload',true]])
      if(e.review==='ordinary post-queue hold; no replay'){assert.equal(attempts,2);assert.equal(documents,atRotate+1)}
      if(e.type==='ready') await mini.start()
      if(e.type==='click')tray.handleClick(e)
      if(e.request==='stream')web.pushSummonerWebEvent({type:'chat.token',content:'Review stream',thread_id:'review-A'})
      if(e.request==='check-refused-compose')inspectFailed=true
      if(e.request==='explicit'){inspectFailed=false;await handleAction({type:'recent-thread',payload:{id:'review-B'}})}
      if(e.request==='port'){web.stopSummonerWebServer();port=await freePort();await openSummonerWebShell('')}
      if(e.request==='rotate' || e.request==='restore-service'){
        const previous=service
        web.stopSummonerWebServer()
        await new Promise(r=>setTimeout(r,200))
        service=await web.startSummonerWebServer({...opts,preferredPort:port})
        assert.equal(service.port,previous.port);assert.notEqual(service.token,previous.token)
        rotated=e.request==='rotate';atRotate=documents; recoveredPort=port
        console.log(JSON.stringify({serviceTransition:e.request,samePort:true,changedCredential:true,documentCountBefore:documents}))
        fs.writeFileSync(process.env.REVIEW_ROTATED,'confirmed')
      }
    }
    const [code,signal]=await exited
    console.log(JSON.stringify({kind,code,signal,miniChatActions:openActions,threadCreates:created,queued:queues,backendChatCreatesOrSteers:attempts,selected:calls}))
    if(!process.env.REVIEW_SCENARIO && code===0){
      const stale=after.findIndex(r=>r.route==='/api/health' && r.status===403 && !r.currentCookie)
      const fresh=after.findIndex((r,i)=>i>stale && r.route==='/' && r.status===200 && r.setsCurrentSession)
      assert.ok(stale>=0 && fresh>stale)
      assert.ok(after.slice(fresh+1).some(r=>r.route==='/api/lease' && r.method==='POST' && r.status===200 && r.currentHeader))
      assert.deepEqual(after.filter(r=>r.route==='/api/chat'),[{method:'POST',route:'/api/chat',status:200,currentCookie:true,currentHeader:true}])
      assert.deepEqual(backend,[['chat.create','review-A','queue',true],['chat.create','review-A','fictional retry payload',true]])
      console.log(JSON.stringify({postRotationQueueCount:1,totalBackendEnqueues:2,createdThreads:created,validatedAuthenticationChain:true}))
    }
    assert.equal(code,0);assert.equal(created,0);assert.equal(queues,process.env.REVIEW_SCENARIO?0:1)
  }finally{
    clearTimeout(timer);task.kill('SIGTERM'); web.stopSummonerWebServer();await mini.stop()
  }
}
main().catch(e=>{console.error(e); process.exitCode=1})
