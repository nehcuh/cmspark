import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import ts from "typescript"
import React from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { AppsPanel } from "../src/sidepanel/components/AppsPanel"
import * as storeModule from "../src/sidepanel/store/agentStore"
import { projectMetadataSenderAllowed } from "../src/background/project-metadata"

test("native app list renders only fixed targets and confirmation controls, never implicit app actions", () => {
  const store=storeModule as any
  const original=store.useAgentStore
  const state=store.agentReducer({...store.initialState,connectionState:"connected"},{
    type:"SET_APPS_STATE",native:true,enabled:true,platform:"darwin",entries:[{
      token:"mac.app.calculator",bundleId:"com.apple.calculator",display_name:"<synthetic>",
      kind:"gui",enabled:true,policy:"manual",source:"user",
    }],
  })
  store.useAgentStore=()=>({state,dispatch(){throw Error("render cannot submit a proposal")}})
  try {
    const body=renderToStaticMarkup(React.createElement(AppsPanel))
    assert.match(body,/&lt;synthetic&gt;/)
    assert.match(body,/打开或切换/)
    assert.match(body,/允许模型申请启动/)
    assert.match(body,/确认执行/)
    assert.doesNotMatch(body,/手动输入|全局坐标|坐标操作|自动执行/)
    assert.equal(store.agentReducer(state,{type:"SET_APPS_STATE",native:false,entries:[],enabled:true}).nativeApps,false)
  } finally { store.useAgentStore=original }
})

test("actual service worker sends window proposals only from an owned panel while authenticated",()=>{
  const file="src/background/index.ts"
  const tree=ts.createSourceFile(file,readFileSync(file,"utf8"),ts.ScriptTarget.Latest,true)
  const handler=tree.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==="handleRuntimeMessage")
  if(!handler) throw Error("missing application router")
  const source=ts.transpileModule(handler.getText(tree)+"\nreturn handleRuntimeMessage",{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText
  const id="fixture", origin="chrome-extension://"+id
  let connected=true
  const frames:unknown[]=[]
  const forward=new Function("wsClient","chrome","projectMetadataSenderAllowed",source)(
    {getState:()=>connected?"connected":"connecting",send:(m:unknown)=>{frames.push(m);return true}},
    {runtime:{id}},projectMetadataSenderAllowed)
  function route(message:unknown,url:string,frameId=0){
    let accepted=false
    forward(message,(reply:{ok:boolean})=>{accepted=reply.ok},{id,url,frameId})
    return accepted
  }
  const request={type:"apps.window",intent:"visibility",token:"mac.app.calculator",user_gesture:true}
  assert.equal(route(request,origin+"/sidepanel.html"),true)
  assert.equal(route(request,origin+"/tabs/workspace.html"),true)
  assert.equal(route(request,origin+"/tabs/embedded-terminal.html"),false)
  assert.equal(route(request,origin+"/sidepanel.html",1),false)
  assert.equal(route(request,"https://example.invalid/"),false)
  connected=false
  for(const type of ["apps.window","apps.set_policy","apps.add","computer.task.abort","computer.evidence.open"]){
    assert.equal(route({type},origin+"/sidepanel.html"),false)
  }
  assert.deepEqual(frames,[request,request])
})
