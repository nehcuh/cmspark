import test from "node:test"
import assert from "node:assert/strict"
import {attachTerminalPort, embeddedTerminalUrl} from "../src/background/terminal"

const tick = () => new Promise<void>(resolve => setTimeout(resolve,0))
function fixture() {
  const id="abcdefghijklmnopabcdefghijklmnop"
  const getURL=(path:string)=>"chrome-extension://"+id+"/"+path
  let current=true,active=true,focused=true
  Object.assign(globalThis,{chrome:{
    runtime:{id,getURL},
    tabs:{get:async()=>({active,windowId:3,url})},
    windows:{get:async()=>({focused})},
  }})
  const url=embeddedTerminalUrl()+"?readonly=1&thread_id=synthetic"
  const sent: any[]=[],received: any[]=[]
  let dispatch!:(m:any)=>void, disconnect!:()=>void
  const port={
    sender:{id,url,tab:{id:7,windowId:3},frameId:0},
    onMessage:{addListener(cb:typeof dispatch){dispatch=cb}},
    onDisconnect:{addListener(cb:typeof disconnect){disconnect=cb}},
    postMessage(m:unknown){received.push(m)},disconnect(){},
  }
  const transport={native:true,current:()=>current}
  const bind=()=>attachTerminalPort(port as never,m=>{sent.push(m);return true},()=>{},transport)
  const open={type:"terminal.open",id:"term.fixture",cols:90,rows:25,user_gesture:true,thread_id:"synthetic"}
  return {sent,received,bind,port,transport,open,send:(m:unknown)=>dispatch(m),disconnect:()=>disconnect(),
    stale:()=>current=false,background:()=>active=false,blur:()=>focused=false}
}
test("native channel pins the top-level extension tab, active window and selected conversation",async()=>{
  for(const mode of ["stale","background","blur","other","frame","transport","command"]){
    const f=fixture()
    if(mode==="frame")f.port.sender.frameId=1
    if(mode==="transport")f.transport.native=false
    const r=f.bind()
    if(mode==="frame"||mode==="transport"){assert.equal(r,null);continue}
    if(mode==="background")f.background()
    if(mode==="blur")f.blur()
    f.send({...f.open,...(mode==="other" && {thread_id:"different"}),...(mode==="command" && {argv:["inert"]})})
    if(mode==="stale")f.stale()
    await tick()
    assert.equal(f.sent.length,0,mode)
  }
})
test("only a bound projection receives data, never input, commands or review reports",async()=>{
  const f=fixture(),r=f.bind()!
  f.send(f.open)
  await tick()
  assert.equal(f.sent.length,1)
  const {channel,id}=f.sent[0]
  assert.equal(f.sent[0].read_only,true)
  assert.equal(channel.length,36)
  const opened={type:"terminal.opened",channel,id,platform:"darwin",read_only:true}
  const data={type:"terminal.data",channel,id,seq:1,b64:"eA==",truncated:true}
  r.handleWsFrame({...opened,channel:"other"})
  r.handleWsFrame({...data,id:"foreign"})
  assert.equal(f.received.length,0)
  r.handleWsFrame(opened)
  r.handleWsFrame(data)
  assert.equal(f.received[1].truncated,true)
  assert.ok(!JSON.stringify(f.received).includes(channel))
  for(const type of ["terminal.input","terminal.review.submit","terminal.open","terminal.focus"]){
    f.send({type,id,b64:"eA==",seq:1,report:{inert:true}})
  }
  assert.equal(f.sent.length,1)
  f.send({type:"terminal.focus",id,user_gesture:true})
  await tick()
  assert.deepEqual(f.sent[1],{type:"terminal.focus",channel,id,user_gesture:true})
  r.handleWsFrame({type:"terminal.heartbeat",channel,id})
  assert.deepEqual(f.sent[2],{type:"terminal.ping",id,channel})
  f.send({type:"terminal.ack",id,seq:1})
  assert.deepEqual(f.sent[3],{type:"terminal.ack",id,seq:1,channel})
  f.disconnect()
  r.handleWsFrame(data)
  assert.deepEqual(f.sent[4],{type:"terminal.close",id,channel})
  assert.equal(f.received.length,2)
})
