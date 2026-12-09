/** Source lineage only. Restores the closed ACP phase sentences before any older hash. */
'use strict'
const assert = require('node:assert/strict')
const pairs = [["/*OBS788_JOIN_BEGIN*/import {createLocalAcpObservation795,installLocalAcpPhaseNotes,openLocalAcpPhase} from './fixtures/local-acp-observation-795'", "/*OBS788_JOIN_BEGIN*/import {createLocalAcpObservation795} from './fixtures/local-acp-observation-795'"], [" const childClosures:Promise<void>[]=[],realStart=protocol.tryStartProtocolSession;/*OBS788_JOIN_BEGIN*/const acpWin=await import('../src/acp/win-spawn'),acpRpc=await import('../src/acp/jsonrpc-stdio');installLocalAcpPhaseNotes(localAcpObservation795,acpWin,acpRpc,(object:object,method:string,impl:(...args:any[])=>unknown)=>{t.mock.method(object as never,method as never,impl as never)});/*OBS788_JOIN_END*/t.mock.method(protocol,'tryStartProtocolSession',async (opts:Parameters<typeof protocol.tryStartProtocolSession>[0])=>{localProgress.attempt();const handle=await /*OBS788_JOIN_BEGIN*/openLocalAcpPhase(localAcpObservation795,opts,()=>/*OBS788_JOIN_END*/realStart(opts)/*OBS788_JOIN_BEGIN*/)/*OBS788_JOIN_END*/;if(handle){localProgress.handle();protocolStarts++;childClosures.push(new Promise<void>(r=>{if(handle.child.exitCode!==null||handle.child.signalCode!==null)r();else handle.child.once('close',()=>r())}))}return handle})", " const childClosures:Promise<void>[]=[],realStart=protocol.tryStartProtocolSession;t.mock.method(protocol,'tryStartProtocolSession',async (opts:Parameters<typeof protocol.tryStartProtocolSession>[0])=>{localProgress.attempt();const handle=await /*OBS788_JOIN_BEGIN*/localAcpObservation795.track(/*OBS788_JOIN_END*/realStart(opts)/*OBS788_JOIN_BEGIN*/)/*OBS788_JOIN_END*/;if(handle){localProgress.handle();protocolStarts++;childClosures.push(new Promise<void>(r=>{if(handle.child.exitCode!==null||handle.child.signalCode!==null)r();else handle.child.once('close',()=>r())}))}return handle})"]]
function restoreLocalAcpPhase476(raw) {
  if (typeof raw !== 'string') throw new Error('LOCAL_ACP_PHASE_SOURCE_REQUIRED')
  const eol = raw.includes('\r\n') ? '\r\n' : '\n'
  let value = raw.replace(/\r\n/g, '\n')
  for (const [current, prior] of pairs) {
    assert.equal(value.split(current).length, 2, 'LOCAL_ACP_PHASE_ONCE')
    value = value.replace(current, prior)
  }
  return value.replace(/\n/g, eol)
}
module.exports = { restoreLocalAcpPhase476, pairs }
