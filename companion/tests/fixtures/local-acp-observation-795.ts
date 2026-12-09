// Test-only observation of the existing ACP promise. It grants no lifecycle authority.
import {types} from 'node:util'
type Outcome = 'NOT_STARTED' | 'PENDING' | 'HANDLE' | 'NULL' | 'THREW' | 'AMBIGUOUS'
type ErrorClass = 'ENOENT' | 'EACCES' | 'EPERM' | 'EPIPE' | 'ECONNRESET' | 'ERR_STREAM_DESTROYED' | 'OTHER' | 'UNKNOWN'
type MessageClass = 'MESSAGE_MATCH_TEARDOWN' | 'OTHER' | 'UNKNOWN'
type Phase = 'UNKNOWN' | 'SPAWN' | 'INITIALIZE' | 'SESSION' | 'HANDLE' | 'DENIED' | 'ALLOWED' | 'THREW' | 'AMBIGUOUS'
type Stage = 'SPAWN_THREW' | 'SPAWN_OK' | 'INIT_FAIL' | 'INIT_OK'
type Decision = 'DENIED' | 'ALLOWED'
export function createLocalAcpObservation795(enabled: boolean, clock: () => number = () => performance.now()) {
  let attempts = 0
  let outcome: Outcome = 'NOT_STARTED'
  let rejectionBucket: number | null = null, abortBucket: number | null = null, errorClass: ErrorClass | null = null, messageClass: MessageClass | null = null
  let origin: number | null = null
  let armed = false, conflicted = false, stage: Stage | null = null, decision: Decision | null = null
  function now(): number | null { try { const n=clock(); return Number.isFinite(n) && n>=0 ? n : null } catch { return null } }
  if (enabled) origin=now()
  function bucket(): number | null {const n=now();if(origin===null||n===null||n<origin)return null;return Math.min(65535,Math.floor((n-origin)/250))}
  function classify(error: unknown): ErrorClass {
    try {
      if ((typeof error!=='object' && typeof error!=='function')||error===null||types.isProxy(error))return 'UNKNOWN'
      const d=Object.getOwnPropertyDescriptor(error,'code');if(!d||!('value' in d)||typeof d.value!=='string')return 'UNKNOWN'
      switch(d.value){case 'ENOENT':case 'EACCES':case 'EPERM':case 'EPIPE':case 'ECONNRESET':case 'ERR_STREAM_DESTROYED':return d.value;default:return 'OTHER'}
    } catch {return 'UNKNOWN'}
  }
  function classifyMessage(error: unknown): MessageClass {
    try {
      if ((typeof error!=='object' && typeof error!=='function')||error===null||types.isProxy(error))return 'UNKNOWN'
      const d=Object.getOwnPropertyDescriptor(error,'message');if(!d||!('value' in d)||typeof d.value!=='string')return 'UNKNOWN'
      return d.value==='ACP subprocess teardown timed out'?'MESSAGE_MATCH_TEARDOWN':'OTHER'
    } catch {return 'UNKNOWN'}
  }
  function markAbort() { if(enabled && abortBucket===null) abortBucket=bucket() }
  function conflict() { conflicted = true; armed = false; stage = null; decision = null }
  function begin() {
    if (!enabled) return
    if (attempts !== 0 || armed || conflicted) conflict()
    else armed = true
  }
  function note(kind: unknown) {
    if (!enabled || !armed || conflicted || attempts > 1) return
    if (kind === 'SPAWN_THREW') { if (stage === null) stage = 'SPAWN_THREW'; else conflict() ; return }
    if (kind === 'SPAWN_OK') { if (stage === null) stage = 'SPAWN_OK'; else conflict(); return }
    if (kind === 'INIT_FAIL') { if (stage === 'SPAWN_OK') stage = 'INIT_FAIL'; else conflict(); return }
    if (kind === 'INIT_OK') { if (stage === 'SPAWN_OK') stage = 'INIT_OK'; else conflict(); return }
    if (kind === 'DENIED') { if (decision === null) decision = 'DENIED'; else conflict(); return }
    if (kind === 'ALLOWED') { if (decision === null) decision = 'ALLOWED'; else conflict(); return }
    if (typeof kind === 'string') conflict()
  }
  function phase(): Phase | null {
    if (!enabled || attempts === 0) return null
    if (attempts !== 1 || conflicted) return 'AMBIGUOUS'
    if (outcome === 'NOT_STARTED' || outcome === 'PENDING') return null
    if (outcome === 'THREW' || outcome === 'AMBIGUOUS') return outcome
    if (outcome === 'HANDLE') return decision === 'DENIED' || decision === 'ALLOWED' ? decision : 'HANDLE'
    if (decision !== null) return 'AMBIGUOUS'
    if (stage === 'SPAWN_THREW') return 'SPAWN'
    if (stage === 'INIT_FAIL') return 'INITIALIZE'
    if (stage === 'INIT_OK') return 'SESSION'
    return 'UNKNOWN'
  }
  function track<T>(original: Promise<T>): Promise<T> {
    if (!enabled) return original
    attempts = Math.min(attempts + 1, 2)
    if (attempts !== 1 || conflicted) { outcome = 'AMBIGUOUS'; conflict(); return original }
    outcome = 'PENDING'
    return original.then(value => {
      if (attempts === 1) outcome = value ? 'HANDLE' : 'NULL'
      return value
    }, error => {
      if (attempts === 1) { outcome = 'THREW'; rejectionBucket=bucket(); errorClass=classify(error); messageClass=classifyMessage(error) }
      throw error
    })
  }
  function snapshot() { return { schema: 1, attempts, outcome } }
  function detail() { return { schema: 1, attempts, outcome, rejectionBucket: attempts===1 ? rejectionBucket : null, abortBucket, errorClass: attempts===1 ? errorClass : null, messageClass: attempts===1 ? messageClass : null, phase: phase() } }
  return { track, markAbort, snapshot, detail, begin, note }
}

type PhaseObservation = { begin(): void; note(kind: unknown): void; track<T>(original: Promise<T>): Promise<T> }
/** Records closed phase tokens around the caller's existing functions. It does not choose a command or read a stream. */
export function installLocalAcpPhaseNotes(
  observation: { note(kind: unknown): void },
  win: { spawnAcpChild: (...args: any[]) => any },
  rpc: { tryAcpInitialize: (...args: any[]) => Promise<{ ok?: boolean }> },
  mockMethod: (object: object, method: string, impl: (...args: any[]) => unknown) => void,
): void {
  const realSpawn = win.spawnAcpChild as (...args: any[]) => any
  const realInit = rpc.tryAcpInitialize as (...args: any[]) => Promise<{ ok?: boolean }>
  mockMethod(win, 'spawnAcpChild', (...args: any[]) => {
    try {
      const child = realSpawn(...args)
      try { observation.note('SPAWN_OK') } catch { /* Keep the original child. */ }
      return child
    } catch (error) {
      try { observation.note('SPAWN_THREW') } catch { /* Keep the original throw. */ }
      throw error
    }
  })
  mockMethod(rpc, 'tryAcpInitialize', async (...args: any[]) => {
    const result = await realInit(...args)
    try { observation.note(result && result.ok === true ? 'INIT_OK' : 'INIT_FAIL') } catch { /* Keep the original result. */ }
    return result
  })
}
/** Arms one observation, then returns the original decision and promise. */
export function openLocalAcpPhase<T>(observation: PhaseObservation, opts: { hooks: { onPermission?: (req: { id: string | number; title: string; detail?: string }) => Promise<'allow' | 'deny'> } }, start: () => Promise<T>): Promise<T> {
  try { observation.begin() } catch { /* Observation cannot replace the original start. */ }
  const prior = opts.hooks.onPermission
  if (typeof prior === 'function') opts.hooks.onPermission = async req => {
    const decision = await prior(req)
    try { if (decision === 'allow' || decision === 'deny') observation.note(decision === 'allow' ? 'ALLOWED' : 'DENIED') } catch { /* Keep the original decision. */ }
    return decision
  }
  return observation.track(start())
}
