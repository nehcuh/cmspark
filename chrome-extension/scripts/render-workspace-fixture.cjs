// Synthetic transport fixture for actual App components. Never connects to live Companion.
const fs=require('fs'),path=require('path');
const root=process.cwd(),out=process.argv[2] || '/private/tmp/cmspark-workspace-ui';fs.mkdirSync(out,{recursive:true});
const store=path.join(root,'src/sidepanel/store/agentStore.tsx');
const coldHome = process.argv.includes('--cold-home')
const syntheticHook = coldHome
  ? `import {useEffect} from 'react';import {useAgentStore} from ${JSON.stringify(store)};
export const shouldApplyStreamEvent=()=>true;
export function useWebSocket(){const {state,dispatch}=useAgentStore();window.fixtureState=state;useEffect(()=>{window.dispatchUI=dispatch;dispatch({type:'SET_CONNECTION',state:'connected'});dispatch({type:'SET_THREADS',threads:window.demoThreads});},[]);return {connectionState:state.connectionState};}`
  : `import {useEffect} from 'react';import {useAgentStore} from ${JSON.stringify(store)};
export const shouldApplyStreamEvent=()=>true;
export function useWebSocket(){const {state,dispatch}=useAgentStore();window.fixtureState=state;useEffect(()=>{window.dispatchUI=dispatch;const threads=window.demoThreads;dispatch({type:'SET_CONNECTION',state:'connected'});dispatch({type:'SET_THREADS',threads});dispatch({type:'SET_ACTIVE_THREAD',threadId:threads[0].id});dispatch({type:'SET_MESSAGES',messages:[]});},[]);return {connectionState:state.connectionState};}`;
// #644 can retain the actual WS hook at the controlled runtime transport seam.
// The wrapper exposes state for assertions; it does not translate responses.
const realHookPath=path.join(root,'src/sidepanel/hooks/useWebSocket.ts');
const hook=process.argv.includes('--real-hook') ? `import {useAgentStore} from ${JSON.stringify(store)};import {useWebSocket as realHook} from ${JSON.stringify(realHookPath)};export * from ${JSON.stringify(realHookPath)};export function useWebSocket(){const {state,dispatch}=useAgentStore();window.fixtureState=state;window.dispatchUI=dispatch;return realHook();}` : syntheticHook;
const source=`import {takeCodingOperationReply} from ${JSON.stringify(path.join(root,'src/sidepanel/utils/coding-operation-send.ts'))};import {codingManualEntryAction} from ${JSON.stringify(path.join(root,'src/sidepanel/utils/coding-manual-entry-message.ts'))};import {codingControlAction} from ${JSON.stringify(path.join(root,'src/sidepanel/utils/coding-control-message.ts'))};import {recordedThreadMutationResponses} from ${JSON.stringify(path.join(root,'tests/fixtures/thread-mutation-responses.ts'))};import {CockpitRoot} from ${JSON.stringify(path.join(root,'src/cockpit/CockpitApp.tsx'))};import React from 'react';import{createRoot}from'react-dom/client';import{App}from${JSON.stringify(path.join(root,'src/sidepanel/App.tsx'))};
const event={addListener(){},removeListener(){}};window.sent=[];window.runtimeListeners=new Set();window.emitRuntime=message=>{for(const fn of window.runtimeListeners)fn(message)};const runtimeEvent={addListener:fn=>window.runtimeListeners.add(fn),removeListener:fn=>window.runtimeListeners.delete(fn)};
window.demoThreads=['发布 v2.8 · 变更材料','支付服务 · 需求与测试追溯','本周运行状态巡检','整理架构评审记录'].map((alias,i)=>({id:'demo-'+i,alias,created_at:new Date().toISOString(),updated_at:new Date().toISOString(),config_override:{},tool_whitelist:null,pinned_tabs:[],active_skill_ids:[],agent_role:'normal'}));
const tabs=[{id:1,title:'支付服务 · 版本 v2.8 — DevOps',url:'https://devops.example.test/releases/2.8',active:true}];
const respond=(value,cb)=>{if(typeof cb==='function')queueMicrotask(()=>cb(value));return Promise.resolve(value)};
window.mutationRequests=[];window.stopCallbacks=[];window.operationCallbacks=[];
window.finishOperation=(value,lastError)=>{const item=window.operationCallbacks.shift();if(!item)return;window.chrome.runtime.lastError=lastError?{message:lastError}:undefined;try{item.cb?.(value)}finally{delete window.chrome.runtime.lastError}};
window.emitCoding=message=>{if(message.type==='acp.session.event')window.dispatchUI({type:'ACP_SESSION_EVENT',event:message});else{const action=takeCodingOperationReply(message)||codingManualEntryAction(message)||codingControlAction(message);if(action)window.dispatchUI(action)}};
window.finishStop=(value,lastError)=>{const cb=window.stopCallbacks.shift();if(!cb)return;window.chrome.runtime.lastError=lastError?{message:lastError}:undefined;try{cb(value)}finally{delete window.chrome.runtime.lastError}};
window.finishThreadMutation=(m)=>{
 if(m.probe){window.emitRuntime(window.legacyEmptyProbe?{type:'error',id:m.id,error:'thread.batch_delete requires non-empty thread_ids'}:{...recordedThreadMutationResponses.capabilities,id:m.id});return;}
 const mode=m.type==='thread.restore'?'restore':m.mode;
 const ids=m.thread_ids, server=window.fixtureServerThreads || window.fixtureState.threads;
 const failed=ids.filter(id=>(window.mutationFailedIds||[]).includes(id) || (m.only_empty && server.find(t=>t.id===id)?.message_count>0)).map(id=>({id,reason:m.only_empty?'not_empty':'thread_busy'}));
 const ok=ids.filter(id=>!failed.some(f=>f.id===id));
 window.fixtureServerThreads=server.flatMap(t=>!ok.includes(t.id)?[t]:mode==='hard'?[]:[{...t,trashed_at:mode==='restore'?null:new Date().toISOString()}]);
 // Result fields come from the real companion router capture used by contract tests.
 const result={...recordedThreadMutationResponses[mode],id:m.id,failed};
 if(mode==='restore'){result.restored=ok;result.restored_count=ok.length;}
 else {result.ok=ok;result.deleted_ids=ok;result.deleted_count=ok.length;}
 window.emitRuntime(result);
};
window.chrome={runtime:{id:'preview',getURL:p=>p,onMessage:runtimeEvent,onConnect:event,sendMessage:(m,cb)=>{window.sent.push(m);if(window.fixtureResponse){const response=window.fixtureResponse(m,cb);if(response!==undefined)return response;}if(m.type==='acp.session.prepare_manual_entry'){
 window.prepareRequests=window.prepareRequests||[];window.prepareRequests.push(m);
 if(window.prepareReply==='throw')throw new Error('OWNED_PREPARE_THROW');
 if(window.prepareReply==='last-error'){window.chrome.runtime.lastError={message:'OWNED_PREPARE_LASTERROR'};try{cb?.(undefined)}finally{delete window.chrome.runtime.lastError}return;}
 if(window.prepareReply==='false')return respond({ok:false,error:'OWNED_PREPARE_REFUSED'},cb);
 return respond({ok:true},cb);
}if(['acp.session.prompt','acp.session.followup','acp.apply_diff'].includes(m.type)){
 const mode=window.operationReply;
 if(mode==='throw')throw new Error('OWNED_OPERATION_THROW');
 if(mode==='defer'){window.operationCallbacks.push({message:m,cb});return;}
 if(mode==='last-error'){window.chrome.runtime.lastError={message:'OWNED_OPERATION_LASTERROR'};try{cb?.(undefined)}finally{delete window.chrome.runtime.lastError}return;}
 if(mode==='false')return respond({ok:false,error:'OWNED_OPERATION_REFUSED'},cb);
 return respond({ok:true},cb);
}if(m.type==='acp.session.cancel'){if(window.stopReply==='throw')throw new Error('Fixture runtime context invalidated');if(window.stopReply==='defer'){window.stopCallbacks.push(cb);return;}if(window.stopReply==='last-error'){window.chrome.runtime.lastError={message:'Fixture runtime disconnected'};try{cb?.(undefined)}finally{delete window.chrome.runtime.lastError}return;}if(window.stopReply==='refused')return respond({ok:false,error:'Fixture forwarding refused'},cb);}let value={ok:true,id:m.id};if(m.type==='thread.update' && m.id && window.metadataReply!=='ack-only')setTimeout(()=>window.emitRuntime(window.metadataReply==='error'?{type:'error',id:m.id,error:'Fixture persistence failed'}:{type:'thread.updated',id:m.id,thread:{...window.fixtureState.threads.find(t=>t.id===m.thread_id),...m.updates}}),25);if(m.type==='thread.create')value={thread:{...window.demoThreads[0],id:'created-'+Date.now(),alias:''}};if(m.type==='thread.select'){
 window.pendingSelect=(window.pendingSelect||0)+1;
 setTimeout(()=>{window.dispatchUI({type:'SET_MESSAGES',threadId:m.threadId,requestId:m.id,messages:[]});window.pendingSelect--},0);
}if(m.type==='thread.batch_delete'||m.type==='thread.restore'){window.mutationRequests.push(m);if(window.mutationReply==='offline')value={ok:false,id:m.id};else if(window.mutationReply!=='defer')setTimeout(()=>window.finishThreadMutation(m),25);}if(m.type==='thread.list' && window.fixtureServerThreads)setTimeout(()=>window.dispatchUI({type:'SET_THREADS',threads:window.fixtureServerThreads.filter(t=>m.include_trashed||!t.trashed_at)}),25);return respond(value,cb)},connect:()=>({onMessage:event,onDisconnect:event,postMessage(){},disconnect(){}})},storage:{local:{get:(keys,cb)=>respond({},cb),set:(v,cb)=>respond({},cb)},onChanged:event},tabs:{create:(value,cb)=>{window.createdTab=value;return respond({id:2,...value},cb)},query:(q,cb)=>respond(tabs,cb),onActivated:event,onUpdated:event},windows:{getCurrent:(o,cb)=>respond({id:1},cb)},commands:{onCommand:event}};
createRoot(document.getElementById('root')).render(location.search.includes('cockpit') ? <CockpitRoot/> : <App/>);`;
require(path.join(root,'node_modules/esbuild')).build({stdin:{contents:source,resolveDir:root,loader:'tsx'},bundle:true,outfile:path.join(out,'app.js'),jsx:'automatic',loader:{'.css':'css','.woff2':'dataurl','.woff':'dataurl','.ttf':'dataurl'},plugins:[{name:'synthetic-transport',setup(b){b.onResolve({filter:/hooks\/useWebSocket$/},()=>({path:'fixture-hook',namespace:'fixture'}));b.onLoad({filter:/.*/,namespace:'fixture'},()=>({contents:hook,loader:'tsx',resolveDir:root}));}}]}).then(()=>{fs.writeFileSync(path.join(out,'index.html'),'<html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="app.css"><body style="margin:0"><div id="root"></div><script src="app.js"></script></body></html>');console.log(out)}).catch(e=>{console.error(e);process.exit(1)});
