const assert = require('node:assert/strict')
const child = require('node:child_process')
const { once } = require('node:events')
const fs = require('node:fs')
const path = require('node:path')
const { createInterface } = require('node:readline')
const vm = require('node:vm')
const { createRequire } = require('node:module')

const companion = process.cwd()
const product = createRequire(path.join(companion, 'package.json'))
const ts = product('typescript')
const { DesktopMini } = product('./src/mini/desktop-mini.ts')
const { parseMiniInvocation } = product('./src/mini/actions.ts')
const { SwiftTrayAdapter } = product('./src/tray/swift-tray-bridge.ts')
const web = product('./src/summoner-web.ts')
const code = fs.readFileSync(path.join(companion,'src/menu-bar-agent.ts'),'utf8')
function method(name, next) {
  const start = code.indexOf('async function ' + name + '(')
  const end = code.indexOf('\n' + next, start)
  assert.ok(start >= 0 && end > start)
  return code.slice(start, end)
}
async function main() {
  const actions = [method('openSummonerWebShell','async function toggleSummonerWebShell'),
    method('runMiniAction','async function handleQuickAction'), method('handleAction','function cleanup(')]
  const tray = new SwiftTrayAdapter()
  const thread = {id:'fictional-key',title:'Fixture'}
  const context = {console, parseMiniInvocation, trayInstance:tray, getPlatform:()=>'darwin',
    safeNotify:()=>assert.fail('unexpected notification'),
    reportOverlayShellUnavailable:()=>assert.fail('unavailable'),
    pollUnattendedCruiseChip:async()=>{}, handleSummonerClosed:()=>{},
    summonerClient:{getMeetingPcmObservation:()=>null}, companionClient:null,
    require:()=>web, module:{exports:{}}, dispatchSummonerWeb:async (_client, msg)=>{
      if(msg.type==='thread.list') return {threads:[thread]}
      if(msg.type==='thread.select') return {thread,messages:[{id:'fixture',role:'user',content:'Fictional key history'}],run_status:'idle'}
      assert.ok(!['thread.create','chat.create','chat.steer'].includes(msg.type),'unexpected backend mutation')
      return {}
    }}
  const bundle = ts.transpileModule(actions.join('\n')+'\nmodule.exports={handleAction,runMiniAction}',{
    compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText
  vm.runInNewContext(bundle,context)
  const {handleAction,runMiniAction} = context.module.exports
  const mini = new DesktopMini(process.env.CMSPARK_DATA_DIR,{show:async()=>tray.setMiniVisible(true),hide(){},async stop(){}},runMiniAction,()=>{},s=>assert.fail(s))
  context.desktopMini = mini
  let opens = 0
  tray.onAction(action=>{assert.deepEqual(action,{type:'mini-action',payload:{id:'chat'}});opens++;void handleAction(action)})
  const task = child.spawn('python3',[path.join(__dirname,'launch.py'),process.argv[2]],{stdio:['pipe','pipe','inherit']})
  tray.proc = task
  const ended = once(task,'exit')
  try {
    for await (const line of createInterface({input:task.stdout})) {
      if (!line.startsWith('{')) continue
      const event = JSON.parse(line)
      if(event.phase || event.failure) console.log(line)
      if(event.type==='ready') await mini.start()
      if(event.type==='click') tray.handleClick(event)
    }
    const [code] = await ended
    assert.equal(code,0)
    assert.equal(opens,process.env.REVIEW_SWITCH === 'mini' ? 5 : 3)
    console.log(JSON.stringify({miniChatActions:opens}))
  } finally { web.stopSummonerWebServer(); await mini.stop() }
}
main().catch(error=>{console.error(error);process.exitCode=1})
