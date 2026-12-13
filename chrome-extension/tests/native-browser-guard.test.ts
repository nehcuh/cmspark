import test from "node:test"
import assert from "node:assert/strict"
import {runConnectedTool, withToolConnection} from "../src/background/native-browser-guard"
import {BrowserBridge} from "../src/background/browser-bridge"

const original = {id:41,url:"https://fixture.test/page?secret=1#private",title:"Fixture",active:true}
const connection = {current:()=>true,native:true}

test("native listing protects URLs and read evidence checks the same Chrome target before and after", async () => {
  const previous = (globalThis as any).chrome
  let tab: any = original
  ;(globalThis as any).chrome = {tabs:{get:async()=>tab, query:async()=>[
    original, {...original,id:42,url:"https://user:pw@fixture.test/"}, {...original,id:43,incognito:true},
    {...original,id:44,url:"chrome://settings"}, {...original,id:45,pendingUrl:"https://changed.test"},
  ]}}
  try {
    let count = 0
    const run = async () => {count++; return {success:true,data:"secret readout"}}
    const read = async (key:unknown) => withToolConnection({...connection,navigationKey:key},"get_page_text",{tabId:41},run)
    const listing = await withToolConnection(connection,"list_tabs",{},run)
    assert.equal(listing.data.length,1)
    assert.ok(!JSON.stringify(listing).includes("secret") && !JSON.stringify(listing).includes("private"))
    const key = listing.data[0].navigation_key
    assert.match(key,/^[a-f0-9]{64}$/)
    for(const invalid of [undefined,42,"","0".repeat(64),key+"a"]) assert.equal((await read(invalid)).success,false)
    for(tab of [{...original,url:"https://fixture.test/page?secret=1#new"}, {...original,url:"https://fixture.test/page?secret=2#private"},
      {...original,url:"https://other.test/page"}, {...original,id:42}, {...original,incognito:true}, {...original,pendingUrl:"https://other.test/"}]) {
      assert.equal((await read(key)).success,false)
    }
    assert.equal(count,0)
    tab = original
    assert.equal((await read(key)).success,true)
    assert.equal(count,1)
    const stale = await withToolConnection({...connection,navigationKey:key},"get_page_text",{tabId:41},async () => {
      tab = {...original,url:"https://other.test/page"}
      return run()
    })
    assert.equal(stale.success,false)
    assert.ok(!JSON.stringify(stale).includes("secret"))
    assert.equal(count,2)
  } finally { (globalThis as any).chrome = previous }
})

test("queued browser work checks target after waiting, before browser events", async () => {
  const previous = (globalThis as any).chrome
  let tab = original, events = 0
  ;(globalThis as any).chrome = {debugger:{onDetach:{addListener(){}},attach:async()=>{events++}},
    tabs:{query:async()=>[tab],get:async()=>tab},storage:{local:{get:async()=>({})}}}
  let release!:()=>void
  try {
    const bridge = new BrowserBridge()
    const listing = await bridge.execute("list_tabs",{},undefined,undefined,connection)
    const queue = (bridge as any).tabQueue
    const gate = new Promise<void>(resolve => { release = resolve })
    const held = queue.run(41, () => gate)
    let queued!: () => void
    const enqueued = new Promise<void>(resolve => { queued = resolve })
    const run = queue.run.bind(queue)
    queue.run = (id:number, fn:any) => { const task=run(id,fn); queued(); return task }
    const pending = bridge.execute("press_key",{tabId:41,key:"PageDown"},undefined,undefined,
      {...connection,navigationKey:listing.data[0].navigation_key})
    await enqueued
    tab = {...original,url:"https://other.test/"}
    release()
    await held
    const result = await pending
    assert.equal(result.success,false)
    assert.equal(result.error,"SITE_TARGET_UNAVAILABLE")
    assert.equal(events,0)
  } finally { release?.(); (globalThis as any).chrome = previous }
})

test("a dropped authenticated socket cannot pass a pending page response, exception or log detail to its successor",async()=>{
  for (const fail of [false,true]) {
    let active = true
    const wire:object[] = [], log:unknown[] = []
    const client = {desktopBrowserConnectionCurrent:()=>()=>active, isNativeDesktop:()=>true,
      send(value:object){wire.push(value);return true}}
    const bridge = {execute:async()=>{
      active=false
      if(fail) throw Error("private")
      return {success:true,data:"private"}
    }}
    await runConnectedTool(client,bridge,{tool_name:"get_page_text",tool_call_id:"s"},(...args)=>log.push(args))
    assert.equal(wire.length,0)
    assert.ok(!JSON.stringify(log).includes("private"))
  }
})
