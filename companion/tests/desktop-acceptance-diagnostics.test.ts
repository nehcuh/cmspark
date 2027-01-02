import test from "node:test"
import assert from "node:assert/strict"
import { acceptanceDiagnostic,observeAcceptanceResponses,acceptancePaceCheckpoints,acceptancePaceBucket,createAcceptancePace } from "./fixtures/desktop-480/native-acceptance-controller"
import {EventEmitter,once} from "node:events"
import {createHmac} from "node:crypto"
import {DesktopIdentityRegistry} from "../src/desktop/identity"
import {attachDesktopUpgrade,createDesktopChannel} from "../src/desktop/channel"
import fs from "node:fs"
import http from "node:http"
import path from "node:path"
import vm from "node:vm"
import {WebSocket,WebSocketServer} from "ws"
import {DESKTOP_NATIVE_ORIGIN} from "../src/desktop/capabilities"
import {nativePhaseNames,observeNativePhaseResponses} from "./fixtures/desktop-480/native-phase-observation"

test("480 coordinator pace keeps one bounded 250 ms domain over a fixed checkpoint set", () => {
  assert.deepEqual([...acceptancePaceCheckpoints], ["leased", "launched", "opened", "metadata", "released", "relaunched", "reauthed", "complete"])
  assert.equal(Object.isFrozen(acceptancePaceCheckpoints), true)
  // Same closed numeric domain as the native first-hook buckets; no raw millisecond value.
  for (const [elapsed, bucket] of [[0, 0], [249.999, 0], [250, 1], [17749.999, 70], [17750, 71], [19999.999, 79], [20000, 80], [89999.999, 359], [90000, 361], [1e12, 361]] as const) assert.equal(acceptancePaceBucket(elapsed), bucket)
  for (const elapsed of [-1, -0.001, NaN, Infinity, -Infinity]) assert.equal(acceptancePaceBucket(elapsed), null)
})

test("480 coordinator pace records each checkpoint once, in checkpoint order, since the action was entered", () => {
  let clock = 1000
  const pace = createAcceptancePace(() => clock)
  assert.deepEqual(pace.snapshot(), {})
  clock = 1249.999; pace.mark("leased")
  clock = 18000; pace.mark("launched")          // 17 s after entry: the launch call itself returned late
  clock = 18249.999; pace.mark("opened")
  pace.mark("launched")                          // first occurrence only
  pace.mark("reauthed")                          // checkpoint order, not arrival order, fixes the output
  clock = 18250; pace.mark("metadata")
  const early = pace.snapshot()
  assert.deepEqual(early, { leased: 0, launched: 68, opened: 68, reauthed: 68, metadata: 69 })
  assert.deepEqual(Object.keys(early), ["leased", "launched", "opened", "metadata", "reauthed"])
  assert.doesNotMatch(JSON.stringify(early), /\d{4,}|[A-Za-z]{20,}/)
  clock = 91000.5; pace.mark("released")
  pace.mark("launched"); pace.mark("opened"); pace.mark("metadata") // a later repeat lands in another bucket and is still ignored
  assert.deepEqual(early, { leased: 0, launched: 68, opened: 68, reauthed: 68, metadata: 69 }, "an issued snapshot is not rewritten by later checkpoints")
  assert.deepEqual(pace.snapshot(), { leased: 0, launched: 68, opened: 68, metadata: 69, released: 361, reauthed: 68 })
})

test("480 coordinator pace ignores unknown checkpoints, unreadable clocks and backwards readings", () => {
  const pace = createAcceptancePace(() => NaN)
  pace.mark("leased"); pace.mark("complete")
  assert.deepEqual(pace.snapshot(), {})
  let clock = 50
  const backwards = createAcceptancePace(() => clock)
  clock = 49; backwards.mark("leased")
  clock = NaN; backwards.mark("launched")
  assert.deepEqual(backwards.snapshot(), {})
  clock = 300; backwards.mark("launched")
  backwards.mark("unknown" as never)
  clock = 260; backwards.mark("leased")
  assert.deepEqual(backwards.snapshot(), { leased: 0, launched: 1 })
  // The default clock is the Node monotonic clock: immediate checkpoints land in bucket 0.
  const immediate = createAcceptancePace()
  immediate.mark("leased"); immediate.mark("complete")
  assert.deepEqual(immediate.snapshot(), { leased: 0, complete: 0 })
})

test("480 coordinator transit counts only the fixed inbound handshake attempts this channel saw", () => {
  const registry = new DesktopIdentityRegistry(), owned = registry.issue("owned-transit-observer"), receipts: unknown[] = []
  let observer!: ReturnType<typeof observeAcceptanceResponses>
  const channel = createDesktopChannel({ registry, maxPayload: 10240, services: { threads: {}, skills: {}, mcp: {} } as any, onAuthenticated: host => { observer.authenticated(host) } })
  observer = observeAcceptanceResponses(channel.wss, () => ({ host: "owned-transit-observer", capabilityId: owned.capabilityId }), registry, r => receipts.push(r), () => {})
  // Fake sockets carry only what the actual channel uses: connection, message, patched send and close.
  const open = () => {
    const ws: any = new EventEmitter(), sent: any[] = []
    ws.readyState = 1
    ws.send = (raw: string) => { sent.push(JSON.parse(raw)); return "original-send" }
    ws.close = ws.terminate = () => { if (ws.readyState === 3) return; ws.readyState = 3; ws.emit("close") }
    const emit = (frame: unknown) => ws.emit("message", Buffer.from(typeof frame === "string" ? frame : JSON.stringify(frame)))
    channel.wss.emit("connection", ws); assert.equal(sent.shift().type, "desktop.challenge.request")
    return { ws, emit, sent }
  }
  const hello = { type: "desktop.hello", capability_id: owned.capabilityId, protocol_version: 1 }
  const authenticate = (connection: ReturnType<typeof open>) => {
    connection.emit(hello); const challenge = connection.sent.shift(); assert.equal(challenge.type, "desktop.challenge")
    connection.emit({ type: "desktop.authenticate", capability_id: owned.capabilityId, protocol_version: 1, proof: createHmac("sha256", Buffer.from(owned.secret, "hex")).update(JSON.stringify(["cmspark.desktop.auth.v1", owned.capabilityId, challenge.connection_id, 1, challenge.nonce])).digest("hex") })
    assert.equal(connection.sent.shift().type, "desktop.ready")
  }
  try {
    assert.deepEqual(observer.transit(), { connections: 0, hello: 0, authenticate: 0 })
    // Noise, non-object JSON and every other frame stay uncounted; the actual channel closes each probe.
    for (const frame of ["not json", "null", "[1,2]", "42", { type: "desktop.view" }, { type: "system.ping", id: "D480A_AUTH_2" }]) { const noise = open(); noise.emit(frame); assert.equal(noise.ws.readyState, 3) }
    assert.deepEqual(observer.transit(), { connections: 6, hello: 0, authenticate: 0 }); assert.deepEqual(receipts, [])
    const first = open(); authenticate(first)
    assert.deepEqual(observer.transit(), { connections: 7, hello: 1, authenticate: 1 }); assert.equal(observer.currentSocket(), first.ws)
    first.emit({ type: "system.ping", id: "D480A_AUTH_1" })
    assert.deepEqual(observer.transit(), { connections: 7, hello: 1, authenticate: 1 }); assert.deepEqual(receipts, [{ kind: "fixed", name: "AUTH_1" }])
    // The coordinator drops the owned socket and nothing rejoins: a deadline reads "never came back".
    first.ws.terminate(); assert.equal(observer.currentSocket(), undefined)
    assert.deepEqual(observer.transit(), { connections: 7, hello: 1, authenticate: 1 })
    const rejoined = open()
    assert.deepEqual(observer.transit(), { connections: 8, hello: 1, authenticate: 1 }, "rejoined without hello")
    rejoined.emit({ ...hello, capability_id: "0".repeat(32) })
    assert.equal(rejoined.ws.readyState, 3); assert.deepEqual(observer.transit(), { connections: 8, hello: 2, authenticate: 1 }, "an unknown capability is still one attempt")
    const replay = open(); replay.emit({ type: "desktop.authenticate", capability_id: owned.capabilityId, protocol_version: 1, proof: "0".repeat(64) })
    assert.equal(replay.ws.readyState, 3); assert.deepEqual(observer.transit(), { connections: 9, hello: 2, authenticate: 2 }, "authenticate without hello is refused after being counted")
    const renewed = open(); authenticate(renewed)
    assert.deepEqual(observer.transit(), { connections: 10, hello: 3, authenticate: 3 }); assert.notEqual(observer.currentSocket(), first.ws)
    // Closed bounded domain: a count past the bound is null, never a raw number.
    for (let i = 0; i < 998; i++) { const probe = open(); probe.emit({ ...hello, capability_id: "0".repeat(32) }) }
    assert.deepEqual(observer.transit(), { connections: null, hello: null, authenticate: 3 })
    assert.deepEqual(receipts, [{ kind: "fixed", name: "AUTH_1" }])
  } finally { registry.revokeAll(); for (const ws of channel.wss.clients) ws.terminate(); channel.wss.emit("close") }
})

test("480 coordinator transit counts an actual dropped and rejoined owned socket on the real desktop channel", { timeout: 10000 }, async t => {
  const registry = new DesktopIdentityRegistry(), owned = registry.issue("owned-transit-socket")
  let observer!: ReturnType<typeof observeAcceptanceResponses>
  const channel = createDesktopChannel({ registry, maxPayload: 10240, services: { threads: {}, skills: {}, mcp: {} } as any, onAuthenticated: host => { observer.authenticated(host) } })
  observer = observeAcceptanceResponses(channel.wss, () => ({ host: "owned-transit-socket", capabilityId: owned.capabilityId }), registry, () => {}, () => {})
  const legacy = new WebSocketServer({ noServer: true }), server = http.createServer(), sockets = new Set<WebSocket>(), waiters = new Set<() => void>()
  attachDesktopUpgrade(server, legacy, channel.wss, () => false)
  const until = (predicate: () => boolean) => new Promise<void>((resolve, reject) => {
    const wake = () => { if (!predicate()) return; waiters.delete(wake); t.signal.removeEventListener("abort", abort); resolve() }
    const abort = () => { waiters.delete(wake); reject(t.signal.reason) }
    waiters.add(wake); t.signal.addEventListener("abort", abort, { once: true }); if (t.signal.aborted) abort(); else wake()
  })
  try {
    server.listen(0, "127.0.0.1"); await once(server, "listening", { signal: t.signal })
    const endpoint = `ws://127.0.0.1:${(server.address() as any).port}/desktop`
    // Only the fixed native answers to the actual channel: hello on challenge.request, and the kept challenge.
    const connect = (answerHello: boolean) => {
      const client = new WebSocket(endpoint, { origin: DESKTOP_NATIVE_ORIGIN }), frames: any[] = []
      sockets.add(client); client.on("error", () => {}); client.on("open", () => { for (const wake of waiters) wake() })
      client.on("message", bytes => {
        frames.push(JSON.parse(String(bytes)))
        if (answerHello && frames.at(-1).type === "desktop.challenge.request") client.send(JSON.stringify({ type: "desktop.hello", capability_id: owned.capabilityId, protocol_version: 1 }))
        for (const wake of waiters) wake()
      })
      return { client, challenge: () => frames.find(f => f.type === "desktop.challenge") }
    }
    const authenticate = (challenge: any) => ({ type: "desktop.authenticate", capability_id: owned.capabilityId, protocol_version: 1, proof: createHmac("sha256", Buffer.from(owned.secret, "hex")).update(JSON.stringify(["cmspark.desktop.auth.v1", owned.capabilityId, challenge.connection_id, 1, challenge.nonce])).digest("hex") })
    const first = connect(true)
    await until(() => observer.transit().hello === 1 && !!first.challenge())
    assert.deepEqual(observer.transit(), { connections: 1, hello: 1, authenticate: 0 })
    first.client.send(JSON.stringify(authenticate(first.challenge())))
    await until(() => observer.currentSocket() !== undefined)
    assert.deepEqual(observer.transit(), { connections: 1, hello: 1, authenticate: 1 })
    // The coordinator's reconnect step: the server side drops the owned socket.
    const ownedSocket = observer.currentSocket()!, closed = once(first.client, "close", { signal: t.signal })
    ownedSocket.terminate(); await closed
    assert.equal(observer.currentSocket(), undefined); assert.deepEqual(observer.transit(), { connections: 1, hello: 1, authenticate: 1 })
    const second = connect(false)
    await until(() => observer.transit().connections === 2)
    assert.deepEqual(observer.transit(), { connections: 2, hello: 1, authenticate: 1 }, "rejoined without hello")
    second.client.send(JSON.stringify({ type: "desktop.hello", capability_id: owned.capabilityId, protocol_version: 1 }))
    await until(() => !!second.challenge())
    assert.deepEqual(observer.transit(), { connections: 2, hello: 2, authenticate: 1 })
    second.client.send(JSON.stringify(authenticate(second.challenge())))
    await until(() => observer.currentSocket() !== undefined)
    assert.deepEqual(observer.transit(), { connections: 2, hello: 2, authenticate: 2 }); assert.notEqual(observer.currentSocket(), ownedSocket)
  } finally {
    registry.revokeAll(); for (const ws of [...sockets, ...channel.wss.clients, ...legacy.clients]) ws.terminate()
    await Promise.all([new Promise<void>(r => channel.wss.close(() => r())), new Promise<void>(r => legacy.close(() => r())), new Promise<void>(r => server.close(() => r()))])
  }
})

test("480 deadline projection separates timelines that the existing receipt alone reports identically", () => {
  const source = fs.readFileSync(path.resolve("tests/fixtures/desktop-480/native-acceptance-controller.ts"), "utf8").replace(/\r\n/g, "\n")
  const deadline = /DESKTOP_480_ACCEPTANCE_PHASE " \+ JSON\.stringify\((\{.*\})\) \+ "\\n"\)/.exec(source), success = /console\.log\("DESKTOP_480_ACCEPTANCE " \+ JSON\.stringify\((\{.*\})\)\)/.exec(source)
  assert.ok(deadline && success, "both actual projections are required")
  const names = ["acceptanceDiagnostic", "reason", "diagnosticPhase", "mode", "auths", "issues", "launches", "exits", "listReads", "lastExitCode", "observations", "observer", "pace"]
  // The success projection keeps one TypeScript-only cast; only that cast is lowered for evaluation.
  const cast = "(r as { name: string }).name"
  assert.equal(success[1].split(cast).length, 2); assert.equal(deadline[1].includes(" as "), false)
  const atDeadline = new Function(...names, "return " + deadline[1]), atSuccess = new Function(...names, "return " + success[1].replace(cast, "r.name"))
  const paced = (marks: Record<string, number>) => { let clock = 0; const pace = createAcceptancePace(() => clock); for (const [checkpoint, time] of Object.entries(marks)) { clock = time; pace.mark(checkpoint as never) } return pace }
  // The receipt both 20 s reconnect deadlines printed: one authenticated process, alive, no second authentication.
  const lifetime = { scope: "mode-union" as const, producerScope: "process-lifetime-once" as const, reconnectEpochAttributed: false, processInstanceAttributed: false, phases: [...nativePhaseNames], navigation: null }
  type Transit = ReturnType<ReturnType<typeof observeAcceptanceResponses>["transit"]>
  const observer = (transit: Transit) => ({ nativeLifetime: () => lifetime, transit: () => transit, bootstrapObservation773: () => { assert.fail("a reconnect deadline projects no native rows") } })
  const observations: any[] = [{ kind: "fixed", name: "AUTH_1" }, { kind: "window", view: "compact" }, { kind: "window", view: "compact" }]
  const report = (marks: Record<string, number>, transit: Transit) => atDeadline(acceptanceDiagnostic, "deadline", "waiting-reconnect-auth", "reconnect", 1, 1, 1, 0, 1, null, observations, observer(transit), paced(marks))
  const slowFirstLifecycle = report({ leased: 0, launched: 11000, opened: 11050, metadata: 14500, released: 14510 }, { connections: 1, hello: 1, authenticate: 1 })
  const neverRejoined = report({ leased: 0, launched: 300, opened: 900, metadata: 1300, released: 1310 }, { connections: 1, hello: 1, authenticate: 1 })
  const rejoinedUnauthenticated = report({ leased: 0, launched: 300, opened: 900, metadata: 1300, released: 1310 }, { connections: 2, hello: 2, authenticate: 1 })
  const existing = (value: any) => { const { pace, transit, ...receipt } = value; return receipt }
  const printed = { ...acceptanceDiagnostic("deadline", "waiting-reconnect-auth", "reconnect", { auths: 1, issues: 1, launches: 1, exits: 0, listReads: 1 }, observations), nativeLifetime: lifetime, bootstrap773: null }
  for (const value of [slowFirstLifecycle, neverRejoined, rejoinedUnauthenticated]) {
    assert.deepEqual(existing(value), printed, "the original receipt fields are unchanged")
    assert.deepEqual(Object.keys(value), ["reason", "phase", "mode", "auths", "issues", "launches", "exits", "listReads", "lastExitCode", "fixed", "inheritance", "identity", "windows", "nativeLifetime", "bootstrap773", "pace", "transit"])
    assert.doesNotMatch(JSON.stringify(value), /\d{4,}/, "no raw millisecond, path or text")
  }
  // Same printed receipt; the first lifecycle and the rejoin state now read differently.
  assert.deepEqual(slowFirstLifecycle.pace, { clock: "coordinator-250ms", leased: 0, launched: 44, opened: 44, metadata: 58, released: 58 })
  assert.deepEqual(neverRejoined.pace, { clock: "coordinator-250ms", leased: 0, launched: 1, opened: 3, metadata: 5, released: 5 })
  assert.deepEqual(rejoinedUnauthenticated.pace, neverRejoined.pace); assert.deepEqual(slowFirstLifecycle.transit, neverRejoined.transit)
  assert.deepEqual(rejoinedUnauthenticated.transit, { connections: 2, hello: 2, authenticate: 1 })
  // The success receipt carries the same two bounded projections.
  const done = atSuccess(acceptanceDiagnostic, "cleanup", "complete", "reconnect", 2, 1, 1, 0, 2, null, [{ kind: "fixed", name: "AUTH_1" }, { kind: "fixed", name: "AUTH_2" }], observer({ connections: 3, hello: 3, authenticate: 3 }), paced({ leased: 0, launched: 300, opened: 900, metadata: 1300, released: 1310, reauthed: 6900, complete: 7100 }))
  assert.deepEqual(Object.keys(done), ["mode", "auths", "issues", "launches", "actualStoreReads", "nativeLifetime", "bootstrap773", "pace", "transit", "fixed", "windows"])
  assert.deepEqual(done.pace, { clock: "coordinator-250ms", leased: 0, launched: 1, opened: 3, metadata: 5, released: 5, reauthed: 27, complete: 28 }); assert.deepEqual(done.transit, { connections: 3, hello: 3, authenticate: 3 })
  // Each checkpoint stays attached to its original statement; no wait, limit, identity or rejection is added.
  for (const statement of [
    'pace.mark("leased")',
    'pace.mark(auths === 1 ? "opened" : "reauthed")',
    'launches++; pace.mark(launches === 1 ? "launched" : "relaunched"); return child',
    'await until(() => has("AUTH_1") && listReads > 0)\n    pace.mark("metadata")',
    'old.terminate(); pace.mark("released")',
    'launcher.close(); pace.mark("released"); await until(() => exits === 1)',
    'diagnosticPhase = "complete"; pace.mark("complete")',
  ]) assert.equal(source.split(statement).length, 2, statement)
  // Pacing adds no timer: the only one is the existing cleanup guard.
  assert.equal(source.split("setTimeout").length, 2); assert.equal(source.includes("setInterval"), false)
})

test("native acceptance diagnostics admit only fixed phases, names and bounded counts", () => {
  const counts = { auths: 1, issues: 1, launches: 1, exits: 0, listReads: 4 }
  const observations: any[] = [{ kind: "fixed", name: "AUTH_1", proof: "never-log" }, { kind: "fixed", name: "raw-proof-never-log" }, { kind: "fixed", name: "AUTH_1" }, { kind: "window", secret: "never-log", view: "compact" }]
  const value = acceptanceDiagnostic("deadline", "waiting-reconnect-auth", "reconnect", counts, observations)
  assert.deepEqual(value, { reason: "deadline", phase: "waiting-reconnect-auth", mode: "reconnect", ...counts, lastExitCode: null, fixed: ["AUTH_1"], inheritance: [], identity: [], windows: 1 })
  assert.doesNotMatch(JSON.stringify(value), /never-log|proof|secret|endpoint/)
  const unknown = acceptanceDiagnostic("raw-proof-never-log", "raw-proof-never-log", "raw-proof-never-log", { auths: Infinity, issues: -1, launches: 1.5, exits: 1001, listReads: 0 }, [])
  assert.deepEqual(unknown, { reason: "unknown", phase: "unknown", mode: "unknown", auths: null, issues: null, launches: null, exits: null, listReads: 0, lastExitCode: null, fixed: [], inheritance: [], identity: [], windows: 0 })
})

test("native acceptance exit codes preserve bounded 32-bit callback values without coercion", () => {
  const counts = { auths: 1, issues: 1, launches: 1, exits: 1, listReads: 1 }
  const report = (lastExitCode: unknown) => acceptanceDiagnostic("cleanup", "waiting-reconnect-auth", "reconnect", { ...counts, lastExitCode: lastExitCode as number }, [])
  // The existing N-API int32 callback represents high-bit Windows statuses as negative.
  for (const code of [0, 41, 45, 177, -1, -0x80000000, -1073741819, 0xc0000005, 0xffffffff]) assert.equal(report(code).lastExitCode, code)
  for (const code of [undefined, null, -0x80000001, 0x100000000, NaN, Infinity, 1.5, "45", { valueOf() { throw Error("must-not-coerce") } }]) assert.equal(report(code).lastExitCode, null)
})


function actualNativePhaseProducer480(send:(frame:unknown)=>void){
 const cpp=fs.readFileSync(path.resolve('src/desktop/native/DesktopHost.cpp'),'utf8'),body=(name:string)=>{const start=cpp.indexOf('void '+name+'(');assert.ok(start>=0);assert.equal(cpp.indexOf('void '+name+'(',start+1),-1);const open=cpp.indexOf('{',start),end=cpp.indexOf('\n }',open);assert.ok(end>open);return cpp.slice(open+1,end)}
 const note=body('test_note'),navigation=body('test_navigation'),decl=/static wchar_t const\* names\[\]=\{([^}]+)\};/.exec(note);assert.ok(decl);assert.deepEqual([...decl[1].matchAll(/L"([a-z_]+)"/g)].map(m=>m[1]),[...nativePhaseNames])
 const replace=(text:string,old:string,next:string)=>{assert.equal(text.split(old).length,2);return text.replace(old,next)}
 const common=(text:string)=>{text=replace(text,'JsonObject frame;','const frame={};');text=replace(text,'(void)send(frame);','send(frame);');return text.replace(/\bL(["'])/g,'$1').replace(/\b(\d+)u\b/g,'$1').replace('catch(...)','catch')}
 let n=replace(note,'auto index=static_cast<unsigned>(value);','const index=value;');n=replace(n,decl[0],'const names=['+decl[1]+'];');n=replace(n,'std::wstring(L"DESKTOP_480_PHASE_")','"DESKTOP_480_PHASE_"');n=common(n)
 let v=replace(navigation,'constexpr unsigned index=3;','const index=3;');v=replace(v,'COREWEBVIEW2_WEB_ERROR_STATUS status=COREWEBVIEW2_WEB_ERROR_STATUS_UNKNOWN;auto error_hr=args->get_WebErrorStatus(&status);','let status=0;const error_hr=args.get_WebErrorStatus(value=>{status=value});');v=replace(v,'std::wstring id=L"DESKTOP_480_NAV_H";','let id="DESKTOP_480_NAV_H";');v=replace(v,'auto code=static_cast<int>(status);','const code=status;');v=replace(v,'std::to_wstring(code)','String(code)');v=common(v)
 for(const text of[n,v])assert.doesNotMatch(text,/static_cast|JsonObject|std::|constexpr|wchar_t|->|\(void\)|\b\d+u\b/)
 const scope={ready:true,test_phase_attempts:0,SUCCEEDED:(hr:number)=>hr>=0,put:(frame:Record<string,unknown>,key:string,value:unknown)=>{frame[key]=value},send};vm.createContext(scope);vm.runInContext('globalThis.note=value=>{'+n+'};globalThis.navigation=(success_hr,ok,source_hr,own,ready_sample,args)=>{'+v+'}',scope)
 return{note:(value:number)=>(scope as any).note(value),navigation:(bits:boolean[],status=0)=>(scope as any).navigation(bits[0]?0:-1,bits[1],bits[2]?0:-1,bits[3],bits[4],{get_WebErrorStatus(write:(value:number)=>void){write(status);return bits[5]?0:-1}}),setReady:(value:boolean)=>{scope.ready=value}}
}

test('acceptance native lifetime phases use actual HMAC-owned pong responses and never become success receipts',()=>{
 const registry=new DesktopIdentityRegistry(),owned=registry.issue('owned-phase-observer'),foreign=registry.issue('foreign-phase-observer'),receipts:unknown[]=[],proofs:string[]=[]
 let observer!:ReturnType<typeof observeAcceptanceResponses>
 const channel=createDesktopChannel({registry,maxPayload:10240,services:{threads:{},skills:{},mcp:{}} as any,onAuthenticated:host=>{observer.authenticated(host)}})
 observer=observeAcceptanceResponses(channel.wss,()=>({host:'owned-phase-observer',capabilityId:owned.capabilityId}),registry,r=>receipts.push(r),value=>proofs.push(value))
 const open=(boot?:{capabilityId:string;secret:string})=>{const ws:any=new EventEmitter(),sent:any[]=[];ws.readyState=1;ws.send=(raw:string)=>{if(ws.sendError)throw ws.sendError;sent.push(JSON.parse(raw));return 'original-send'};ws.close=ws.terminate=()=>{if(ws.readyState===3)return;ws.readyState=3;ws.emit('close')};const emit=(frame:unknown)=>ws.emit('message',Buffer.from(JSON.stringify(frame)));channel.wss.emit('connection',ws);assert.equal(sent.shift().type,'desktop.challenge.request');if(boot){emit({type:'desktop.hello',capability_id:boot.capabilityId,protocol_version:1});const challenge=sent.shift();assert.equal(challenge.type,'desktop.challenge');emit({type:'desktop.authenticate',capability_id:boot.capabilityId,protocol_version:1,proof:createHmac('sha256',Buffer.from(boot.secret,'hex')).update(JSON.stringify(['cmspark.desktop.auth.v1',boot.capabilityId,challenge.connection_id,1,challenge.nonce])).digest('hex')});assert.equal(sent.shift().type,'desktop.ready')}return{ws,emit,sent}}
 const ready='DESKTOP_480_PHASE_ready_accepted',env='DESKTOP_480_PHASE_env_callback',nav='DESKTOP_480_NAV_H1B1S1O1R1E1W00'
 try{
  const unauthed=open();unauthed.emit({type:'system.ping',id:ready});assert.equal(unauthed.ws.readyState,3);assert.deepEqual(observer.nativeLifetime().phases,[])
  const other=open(foreign);other.emit({type:'system.ping',id:ready});assert.deepEqual(observer.nativeLifetime().phases,[])
  let failedSends=0;const failedProducer=actualNativePhaseProducer480(()=>{failedSends++;throw Error('OWNED_DIAGNOSTIC_SEND')});failedProducer.note(0);failedProducer.note(0);assert.equal(failedSends,1,'actual producer marks before failed send without retry');const good=open(owned),producer=actualNativePhaseProducer480(frame=>good.emit(frame));producer.setReady(false);producer.note(0);assert.deepEqual(observer.nativeLifetime().phases,[]);producer.setReady(true);producer.note(0);producer.note(0);producer.navigation([true,true,true,true,true,true]);const first=observer.nativeLifetime();assert.deepEqual(first.phases,['ready_accepted','navigation_callback']);assert.equal(first.navigation?.webErrorStatus,0);assert.equal(first.scope,'mode-union');assert.equal(first.producerScope,'process-lifetime-once');assert.equal(first.reconnectEpochAttributed,false);assert.equal(first.processInstanceAttributed,false);assert.deepEqual(receipts,[])
  for(const id of [env+'_PRIVATE',env+'\n','DESKTOP_480_PHASE_navigation_callback','DESKTOP_480_NAV_H1B1S1O1R1E1W19'])good.emit({type:'system.ping',id});good.emit({type:'system.ping',id:env,extra:true});assert.equal(good.sent.at(-1).type,'desktop.error');assert.equal(good.sent.at(-1).error_code,'DESKTOP_METHOD_DENIED');assert.equal(good.ws.readyState,1);assert.equal(observer.currentSocket(),good.ws);good.ws.send(JSON.stringify({type:'system.pong',id:env,extra:true}));good.ws.send(JSON.stringify({type:'desktop.error',id:env}));assert.deepEqual(observer.nativeLifetime(),first);const originalFailure=Error('OWNED_SEND');good.ws.sendError=originalFailure;assert.throws(()=>good.ws.send(JSON.stringify({type:'system.pong',id:env})),error=>error===originalFailure);good.ws.sendError=undefined;assert.deepEqual(observer.nativeLifetime(),first)
  const retired=observer.currentSocket();assert.ok(retired);good.ws.terminate();const renewed=open(owned),secondProcess=actualNativePhaseProducer480(frame=>renewed.emit(frame));secondProcess.note(0);secondProcess.navigation([false,false,false,false,false,false]);assert.deepEqual(observer.nativeLifetime(),first,'reconnect cannot re-attribute/reset lifetime-once producer slots')
  assert.equal(retired.send(JSON.stringify({type:'system.pong',id:env})),'original-send');assert.deepEqual(observer.nativeLifetime(),first,'retired socket late output is ignored')
  secondProcess.note(1);assert.deepEqual(observer.nativeLifetime().phases,['ready_accepted','env_callback','navigation_callback']);assert.equal(observer.nativeLifetime().navigation?.isSuccess,true)
  const active=observer.currentSocket();assert.ok(active);registry.revoke(owned.capabilityId);assert.equal(observer.currentSocket(),undefined);active.send(JSON.stringify({type:'system.pong',id:'DESKTOP_480_PHASE_renderer_callback'}));assert.deepEqual(observer.nativeLifetime().phases,['ready_accepted','env_callback','navigation_callback']);assert.deepEqual(receipts,[]);assert.equal(proofs.length,2)
 }finally{registry.revokeAll();for(const ws of channel.wss.clients)ws.terminate();channel.wss.emit('close')}
})


// #773: interpret only the actual unshipped record/format bodies, not a shadow producer.
function actualBootstrapProducer773(cpp:string,emitSource:string,send:(frame:unknown)=>void,format:(value:number)=>string=String,owner='D480Acceptance'){
 const between=(start:string,end:string)=>{assert.equal(cpp.split(start).length,2);const a=cpp.indexOf(start)+start.length,b=cpp.indexOf(end,a);assert.ok(b>a);return cpp.slice(a,b)}
 const replace=(text:string,old:string,next:string)=>{assert.equal(text.split(old).length,2);return text.replace(old,next)}
 let record=between(`void ${owner}::obRecord773(unsigned point,unsigned ordinal,unsigned edge,unsigned code,unsigned present){`,`\n}\nvoid ${owner}::obFlush773`)
 record=replace(record,'auto elapsed=GetTickCount64()-obStart773;','const elapsed=GetTickCount64()-obStart773;')
 record=replace(record,'unsigned bucket=elapsed<90000?static_cast<unsigned>(elapsed/250):361;','const bucket=elapsed<90000?Math.floor(elapsed/250):361;')
 record=replace(record,'ObRow773 row{point,ordinal,edge,bucket,code,present};','const row={point,ordinal,edge,bucket,code,present};')
 record=replace(record,'catch(...)','catch')
 let flush=between(`void ${owner}::obFlush773(){`,'\n}\n')
 const observation='D476Snapshot825::Observation observation825(2,row.point,row.edge);'
 // Bind the actual MCP-only numeric hook without translating or shadowing its
 // native state machine (the compiled C++ worker/reader test covers that).
 if(flush.includes(observation))flush=replace(flush,observation,'observations825.push([2,row.point,row.edge]);')
 flush=replace(flush,'auto const& row=','const row=');flush=replace(flush,'emit(*obHost773,','emit(')
 for(const field of ['point','ordinal','edge','bucket','code','present'])flush=replace(flush,'std::to_wstring(row.'+field+')','String(row.'+field+')')
 flush=replace(flush,'catch(...)','catch');flush=flush.replace(/\bL"/g,'"')
 let emit:string,rawEmit=''
 if(owner==='D476Acceptance'){
  const methodBody=(signature:string)=>{
   assert.equal(emitSource.split(signature).length,2,'one actual C++ method')
   const start=emitSource.indexOf(signature)+signature.length
   let depth=1,quote='',line=false,block=false
   for(let i=start;i<emitSource.length;i++){
    const c=emitSource[i],next=emitSource[i+1]
    if(line){if(c==='\n')line=false;continue}
    if(block){if(c==='*'&&next==='/'){block=false;i++}continue}
    if(quote){if(c==='\\'){i++;continue}if(c===quote)quote='';continue}
    if(c==='/'&&next==='/'){line=true;i++;continue}
    if(c==='/'&&next==='*'){block=true;i++;continue}
    if(c==='"'||c==="'"){quote=c;continue}
    if(c==='{')depth++
    if(c==='}'&&--depth===0)return emitSource.slice(start,i)
   }
   assert.fail('actual C++ method closing brace is required')
  }
  emit=methodBody('void D476Acceptance::emit(Desktop& h,std::wstring const& value){');emit=replace(emit,'emit(h,','emitRaw(');emit=replace(emit,'.c_str()','');emit=emit.replace(/\bL"/g,'"')
  rawEmit=methodBody('void D476Acceptance::emit(Desktop& h,wchar_t const* id){');rawEmit=replace(rawEmit,'JsonObject frame;','const frame={};');rawEmit=replace(rawEmit,'h.send(frame);','send(frame);');rawEmit=rawEmit.replace(/\bL"/g,'"')
 }else{
  const a=emitSource.indexOf('void D480Acceptance::emit(Desktop& h,std::wstring const& value){'),b=emitSource.indexOf('\nvoid D480Acceptance::script',a);assert.ok(a>=0&&b>a)
  emit=emitSource.slice(a+'void D480Acceptance::emit(Desktop& h,std::wstring const& value){'.length,b).trimEnd();assert.ok(emit.endsWith('}'));emit=emit.slice(0,-1)
  emit=replace(emit,'JsonObject out;','const out={};');emit=replace(emit,'(void)h.send(out);','send(out);');emit=replace(emit,'catch(...)','catch');emit=emit.replace(/\bL"/g,'"')
 }
 for(const value of [record,flush,emit])assert.doesNotMatch(value,/std::|static_cast|JsonObject|\(void\)|auto const&|ObRow773/)
 let clock=1000
 const scope:any={observations825:[],String:format,obRows773:[],obSeen773:Array.from({length:31},()=>Array.from({length:9},()=>Array(3).fill(false))),obCount773:0,obSent773:0,obStarted773:false,obStart773:0,obHost773:false,GetTickCount64:()=>clock,put:(out:Record<string,unknown>,key:string,value:unknown)=>{out[key]=value},send}
 vm.createContext(scope);vm.runInContext('globalThis.emitRaw=id=>{'+rawEmit+'};globalThis.emit=value=>{'+emit+'};globalThis.obFlush773=()=>{'+flush+'};globalThis.record=(point,ordinal,edge,code,present)=>{'+record+'}',scope)
 return{record:(point:number,ordinal:number,edge:number,code=0,present=2)=>scope.record(point,ordinal,edge,code,present),host:(value:boolean)=>{scope.obHost773=value;scope.obFlush773()},clock:(value:number)=>{clock=value},counts:()=>({stored:scope.obCount773,sent:scope.obSent773}),observations:()=>JSON.parse(JSON.stringify(scope.observations825))}
}

test('773 bootstrap observations use actual producer bodies and HMAC-owned responses without manufacturing metadata',async()=>{
 const build=require(path.resolve('scripts/build-desktop-windows.mjs')),observed=require(path.resolve('scripts/desktop-bootstrap-observation-fixture.mjs'))
 const original=fs.readFileSync(path.resolve('src/desktop/native/DesktopHost.cpp'),'utf8'),fixture=fs.readFileSync(path.resolve('tests/fixtures/desktop-480/native-acceptance.cpp'),'utf8')
 const base=build.desktopAcceptanceVariant('cpp',original,fixture),generated=observed.desktopBootstrapObservationFixture773(base.source);assert.equal(generated.inverse,base.source)
 const registry=new DesktopIdentityRegistry(),owned=registry.issue('owned-bootstrap-observer'),foreign=registry.issue('foreign-bootstrap-observer'),receipts:unknown[]=[],proofs:string[]=[]
 let observer!:ReturnType<typeof observeAcceptanceResponses>
 const channel=createDesktopChannel({registry,maxPayload:10240,services:{threads:{},skills:{},mcp:{}} as any,onAuthenticated:host=>{observer.authenticated(host)}})
 observer=observeAcceptanceResponses(channel.wss,()=>({host:'owned-bootstrap-observer',capabilityId:owned.capabilityId}),registry,r=>receipts.push(r),value=>proofs.push(value))
 const open=(boot?:{capabilityId:string;secret:string})=>{const ws:any=new EventEmitter(),sent:any[]=[];ws.readyState=1;ws.send=(raw:string)=>{if(ws.sendError)throw ws.sendError;sent.push(JSON.parse(raw));return 'original-send'};ws.close=ws.terminate=()=>{if(ws.readyState===3)return;ws.readyState=3;ws.emit('close')};const emit=(frame:unknown)=>ws.emit('message',Buffer.from(JSON.stringify(frame)));channel.wss.emit('connection',ws);assert.equal(sent.shift().type,'desktop.challenge.request');if(boot){emit({type:'desktop.hello',capability_id:boot.capabilityId,protocol_version:1});const challenge=sent.shift();assert.equal(challenge.type,'desktop.challenge');emit({type:'desktop.authenticate',capability_id:boot.capabilityId,protocol_version:1,proof:createHmac('sha256',Buffer.from(boot.secret,'hex')).update(JSON.stringify(['cmspark.desktop.auth.v1',boot.capabilityId,challenge.connection_id,1,challenge.nonce])).digest('hex')});assert.equal(sent.shift().type,'desktop.ready')}return{ws,emit,sent}}
 const cpuFrames:any[]=[];const native=actualBootstrapProducer773(generated.source,fixture,frame=>cpuFrames.push(frame))
 try{
  native.record(8,1,0);assert.equal(cpuFrames.length,0);native.host(true);assert.equal(cpuFrames.length,1)
  const goodFrame=cpuFrames[0];assert.equal(goodFrame.type,'system.ping')
  const unauthed=open();unauthed.emit(goodFrame);assert.equal(unauthed.ws.readyState,3);assert.deepEqual(observer.bootstrapObservation773().rows,[])
  const other=open(foreign);other.emit(goodFrame);assert.deepEqual(observer.bootstrapObservation773().rows,[])
  const good=open(owned);const producer=actualBootstrapProducer773(generated.source,fixture,frame=>good.emit(frame))
  producer.record(8,1,0);producer.host(true);producer.record(8,1,2,0,1);producer.record(8,1,2,5,0)
  assert.deepEqual(observer.bootstrapObservation773().rows,[[8,1,0,0,0,2],[8,1,2,0,0,1]])
  // Invoke the actual generated navigation hook and recorder. Only an owned
  // #480 pong can contribute its first decision. The MCP grammar is unchanged.
  const hook = /static void obNavigation773\(HRESULT result,bool matched\) noexcept\{([^{}]+)\}/.exec(generated.source)
  assert.ok(hook)
  const body = hook[1].replace("static_cast<unsigned>(result)", "(result>>>0)")
  const emitStart = (matched: boolean, result: number, obRecord773 = native.record) => {
    vm.runInNewContext(body, { matched, result, obRecord773 })
  }
  emitStart(false, -2147467259); emitStart(true, 0)
  assert.equal(cpuFrames.length,2)
  const start=cpuFrames[1]
  assert.equal(start.id,'D480A_BOOT_16_1_2_0_2147500037_0')
  const mcpRows: number[][]=[]
  const mcp={send(_raw: string){}}
  observeNativePhaseResponses(mcp,new Set(),{},{rows:mcpRows,seen:new Set()})
  mcp.send(JSON.stringify({type:'system.pong',id:start.id}))
  mcp.send(JSON.stringify({type:'system.pong',id:goodFrame.id}))
  assert.deepEqual(mcpRows,[[8,1,0,0,0,2]])
  other.emit(start)
  for(const id of [start.id.replace('_16_1_','_16_2_'),start.id.replace('_16_1_','_17_1_'),start.id.slice(0,-1)+'2',start.id+'_PRIVATE']){
   good.emit({type:'system.ping',id})
  }
  assert.equal(observer.bootstrapObservation773().rows.length,2)
  good.emit(start)
  emitStart(true, 0, producer.record)
  assert.equal(good.sent.at(-1).id, 'D480A_BOOT_16_1_2_0_0_1')
  assert.deepEqual(observer.bootstrapObservation773().rows.slice(2),[[16,1,2,0,2147500037,0]])
  producer.clock(1251);producer.record(9,1,0);producer.record(9,1,1,0x80004005)
  const first=observer.bootstrapObservation773();assert.deepEqual(first.rows.slice(-2),[[9,1,0,1,0,2],[9,1,1,1,0x80004005,2]])
  assert.equal(first.clock,'native-first-hook-250ms');assert.equal(first.processInstanceAttributed,false)
  // Every invalid wire derives from the actual native formatter; no invented successful snapshot.
  const id=goodFrame.id as string
  for(const bad of [id.replace('_8_1_0_','_31_1_0_'),id.replace('_8_1_0_','_8_9_0_'),id.replace('_8_1_0_','_8_1_3_'),id.replace('_0_0_2','_362_0_2'),id.replace('_0_0_2','_0_4294967296_2'),id.replace('_0_0_2','_0_0_3'),id+'_PRIVATE',id+'\n'])good.emit({type:'system.ping',id:bad})
  good.emit({...goodFrame,extra:true});good.ws.send(JSON.stringify({type:'system.pong',id,extra:true}));good.ws.send(JSON.stringify({type:'desktop.error',id}));assert.deepEqual(observer.bootstrapObservation773(),first)
  const originalError=Error('OWNED_BOOTSTRAP_SEND');good.ws.sendError=originalError;assert.throws(()=>good.ws.send(JSON.stringify({type:'system.pong',id})),error=>error===originalError);good.ws.sendError=undefined;assert.deepEqual(observer.bootstrapObservation773(),first)
  let failed=0;const failedProducer=actualBootstrapProducer773(generated.source,fixture,()=>{failed++;throw Error('OWNED_OBSERVATION_SEND')});failedProducer.host(true);failedProducer.record(1,1,0);failedProducer.record(1,1,0);assert.equal(failed,1)
  // The actual auth path invokes flush directly, outside record's catch. Formatter failure must be inert there too.
  let formatterCalls=0,originalCallerContinued=0
  const formatterFailure=actualBootstrapProducer773(generated.source,fixture,()=>{throw Error('UNREACHABLE_SEND')},()=>{formatterCalls++;throw Error('OWNED_FORMATTER_FAILURE')})
  formatterFailure.record(1,1,0)
  assert.doesNotThrow(()=>{formatterFailure.host(true);originalCallerContinued++})
  assert.equal(originalCallerContinued,1);assert.equal(formatterCalls,1);assert.deepEqual(formatterFailure.counts(),{stored:1,sent:1})
  formatterFailure.host(true);assert.equal(formatterCalls,1,'failed formatting consumes the original slot without retry')
  const retired=observer.currentSocket();assert.ok(retired);good.ws.terminate();const renewed=open(owned);retired.send(JSON.stringify({type:'system.pong',id:id.replace('_8_1_0_','_10_1_0_')}));assert.deepEqual(observer.bootstrapObservation773(),first)
  registry.revoke(owned.capabilityId);renewed.emit(goodFrame);assert.deepEqual(observer.bootstrapObservation773(),first);assert.deepEqual(receipts,[]);assert.equal(proofs.length,2)
 }finally{registry.revokeAll();for(const ws of channel.wss.clients)ws.terminate();channel.wss.emit('close')}
})

test('825 actual MCP 773 recorder and both emit bodies feed only authenticated bounded pong observations',()=>{
 const {desktopMcpFixture}=require(path.resolve('scripts/desktop-mcp-fixture.mjs')),{desktopMcpBootstrapObservationFixture773}=require(path.resolve('scripts/desktop-bootstrap-observation-fixture.mjs'))
 const original=fs.readFileSync(path.resolve('src/desktop/native/DesktopHost.cpp'),'utf8'),fixture=fs.readFileSync(path.resolve('tests/fixtures/desktop-476/native-acceptance.cpp'),'utf8'),form=fs.readFileSync(path.resolve('tests/fixtures/desktop-476/native-form.js'),'utf8')
 const base=desktopMcpFixture('cpp',original,fixture,form),generated=desktopMcpBootstrapObservationFixture773(base.source)
 assert.equal(generated.inverse,base.source)
 const registry=new DesktopIdentityRegistry(),owned=registry.issue('owned-mcp-bootstrap'),rows:number[][]=[],seen=new Set<string>(),phases=new Set<string>()
 const channel=createDesktopChannel({registry,maxPayload:10240,services:{threads:{},skills:{},mcp:{}} as any})
 const open=(boot?:typeof owned)=>{
  const ws:any=new EventEmitter(),sent:any[]=[];ws.readyState=1;ws.send=(raw:string)=>{if(ws.sendError)throw ws.sendError;sent.push(JSON.parse(raw));return 'owned-send'};ws.close=ws.terminate=()=>{ws.readyState=3;ws.emit('close')}
  const emit=(frame:unknown)=>ws.emit('message',Buffer.from(JSON.stringify(frame)))
  channel.wss.emit('connection',ws);observeNativePhaseResponses(ws,phases,{}, {rows,seen});assert.equal(sent.shift().type,'desktop.challenge.request')
  if(boot){emit({type:'desktop.hello',capability_id:boot.capabilityId,protocol_version:1});const challenge=sent.shift();emit({type:'desktop.authenticate',capability_id:boot.capabilityId,protocol_version:1,proof:createHmac('sha256',Buffer.from(boot.secret,'hex')).update(JSON.stringify(['cmspark.desktop.auth.v1',boot.capabilityId,challenge.connection_id,1,challenge.nonce])).digest('hex')});assert.equal(sent.shift().type,'desktop.ready')}
  return{ws,emit,sent}
 }
 const frames:any[]=[],producer=actualBootstrapProducer773(generated.source,generated.source,frame=>frames.push(frame),String,'D476Acceptance')
 try{
  producer.record(8,1,0);assert.equal(frames.length,0);producer.host(true);producer.record(8,1,2,0,1);producer.clock(1251);producer.record(29,1,0);producer.record(29,1,1,0x80070057)
  assert.equal(frames[0].type,'system.ping');assert.equal(frames[0].id,'D480A_BOOT_8_1_0_0_0_2')
  const unauth=open();unauth.emit(frames[0]);assert.equal(unauth.ws.readyState,3);assert.deepEqual(rows,[])
  const active=open(owned);for(const frame of frames)active.emit(frame)
  assert.deepEqual(rows,[[8,1,0,0,0,2],[8,1,2,0,0,1],[29,1,0,1,0,2],[29,1,1,1,0x80070057,2]])
  const before=JSON.stringify(rows),id=frames[0].id
  for(const bad of [id.replace('_8_1_0_','_31_1_0_'),id.replace('_8_1_0_','_8_9_0_'),id.replace('_8_1_0_','_8_1_3_'),id.replace('_0_0_2','_362_0_2'),id.replace('_0_0_2','_0_4294967296_2'),id.replace('_0_0_2','_0_0_3'),id+'_PRIVATE',id+'\n'])active.emit({type:'system.ping',id:bad})
  active.emit({...frames[0],extra:true});active.ws.send(JSON.stringify({type:'desktop.error',id}));active.ws.send(JSON.stringify({type:'system.pong',id,extra:true}));assert.equal(JSON.stringify(rows),before)
  const failure=Error('owned-original-send-failure');active.ws.sendError=failure;assert.throws(()=>active.ws.send(JSON.stringify({type:'system.pong',id:id.replace('_8_1_0_','_9_1_0_')})),error=>error===failure);assert.equal(JSON.stringify(rows),before);active.ws.sendError=undefined
  // Even after all eight old phases are seen, boot rows retain their own bound.
  for(const phase of nativePhaseNames)phases.add(phase)
  const fill=actualBootstrapProducer773(generated.source,generated.source,frame=>active.emit(frame),String,'D476Acceptance');fill.host(true)
  for(let point=1;point<=30;point++)for(let ordinal=1;ordinal<=9;ordinal++)for(let edge=0;edge<2;edge++)fill.record(point,ordinal,edge)
  assert.equal(fill.counts().stored,192);assert.equal(rows.length,192);assert.equal(seen.size,192)
  let attempted=0;const sendFail=actualBootstrapProducer773(generated.source,generated.source,()=>{attempted++;throw Error('owned-diagnostic-send')},String,'D476Acceptance');sendFail.host(true);sendFail.record(9,1,0);sendFail.record(9,1,0);assert.equal(attempted,1)
  let formatted=0,continued=0;const formatFail=actualBootstrapProducer773(generated.source,generated.source,()=>{throw Error('unreachable-send')},()=>{formatted++;throw Error('owned-diagnostic-format')},'D476Acceptance');formatFail.record(8,1,0);assert.doesNotThrow(()=>{formatFail.host(true);continued++});formatFail.host(true);assert.equal(formatted,1);assert.equal(continued,1)
 }finally{registry.revokeAll();for(const ws of channel.wss.clients)ws.terminate();channel.wss.emit('close')}
})

for(const sampled of [false,true])for(const hostEol of ['\n','\r\n'])for(const fixtureEol of ['\n','\r\n'])test(`825 actual MCP consumer ${sampled?'with independent snapshot':'legacy'} handles host ${hostEol==='\n'?'LF':'CRLF'} and fixture ${fixtureEol==='\n'?'LF':'CRLF'} without reading the next C++ method`,()=>{
 const {desktopMcpFixture}=require(path.resolve('scripts/desktop-mcp-fixture.mjs')),{desktopMcpBootstrapObservationFixture773}=require(path.resolve('scripts/desktop-bootstrap-observation-fixture.mjs'))
 const original=fs.readFileSync(path.resolve('src/desktop/native/DesktopHost.cpp'),'utf8'),fixture=fs.readFileSync(path.resolve('tests/fixtures/desktop-476/native-acceptance.cpp'),'utf8'),form=fs.readFileSync(path.resolve('tests/fixtures/desktop-476/native-form.js'),'utf8')
 // Only derived inputs vary EOL; production and build evidence are never rewritten.
 const snapshot=sampled?fs.readFileSync(path.resolve('tests/fixtures/desktop-476/mcp-snapshot-825.h'),'utf8'):undefined
 const base=desktopMcpFixture('cpp',original.replace(/\r?\n/g,hostEol),fixture.replace(/\r?\n/g,fixtureEol),form),generated=desktopMcpBootstrapObservationFixture773(base.source,snapshot)
 assert.equal(generated.inverse,base.source)
 const frames:any[]=[],producer=actualBootstrapProducer773(generated.source,generated.source,frame=>frames.push(frame),String,'D476Acceptance')
 producer.record(8,1,0);assert.equal(frames.length,0);producer.host(true);producer.record(8,1,2,0,1);producer.clock(1251);producer.record(29,1,0);producer.record(29,1,1,0x80070057)
 assert.deepEqual(frames.map(frame=>[frame.type,frame.id]),[
  ['system.ping','D480A_BOOT_8_1_0_0_0_2'],['system.ping','D480A_BOOT_8_1_2_0_0_1'],
  ['system.ping','D480A_BOOT_29_1_0_1_0_2'],['system.ping','D480A_BOOT_29_1_1_1_2147942487_2'],
 ])
 assert.deepEqual(producer.observations(),sampled?[[2,8,0],[2,8,2],[2,29,0],[2,29,1]]:[])
 for(const row of [[8,1,0],[31,1,0],[8,9,0],[8,1,3],[8,2,0,0,3]])producer.record(row[0],row[1],row[2],row[3],row[4])
 assert.equal(frames.length,4);assert.deepEqual(producer.counts(),{stored:4,sent:4})
 const raw='void D476Acceptance::emit(Desktop& h,wchar_t const* id){'
 for(const changed of [generated.source.replace(raw,'void MissingRawEmit(){'),generated.source+'\n'+raw+'}\n'])assert.throws(()=>actualBootstrapProducer773(generated.source,changed,()=>{},String,'D476Acceptance'))
 let sends=0;const failed=actualBootstrapProducer773(generated.source,generated.source,()=>{sends++;throw Error('owned-diagnostic-send')},String,'D476Acceptance')
 failed.host(true);failed.record(8,1,0);failed.record(8,1,0);assert.equal(sends,1)
})
