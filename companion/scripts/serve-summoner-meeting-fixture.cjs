// #492: real summoner HTTP/ACL, meeting persistence, STT protocol, and minutes parser.
// Recognizer/model results and explicit disk-failure injection are synthetic. All data is temporary.
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const Module = require('node:module');
const [dataDir, evidenceFile] = process.argv.slice(2);
if (!dataDir || !evidenceFile) throw new Error('isolated data directory and trace path required');
fs.mkdirSync(dataDir, { recursive: true });
process.env.CMSPARK_DATA_DIR = path.resolve(dataDir);
const liveFixture = process.argv.includes('--live-minutes');
const modelUrl = liveFixture ? 'http://127.0.0.1:1/v1' : 'https://unused.invalid';
fs.writeFileSync(path.join(dataDir, 'config.json'), JSON.stringify({
  voice: { sttEngine: 'local', localModelId: 'medium' },
  llm: { api_key: 'synthetic-unused', base_url: modelUrl, model_name: 'synthetic' },
}));
const root = path.resolve(__dirname, '..');
const filename = path.join(root, 'src', '__summoner_meeting_fixture__.ts');
// Extract the exact production tray adapter without importing the menu-bar process.
const traySource = fs.readFileSync(path.join(root, 'src/menu-bar-agent.ts'), 'utf8');
const adapterStart = traySource.indexOf('function dispatchSummonerWeb(');
const adapterEnd = traySource.indexOf('\nfunction reportOverlayShellUnavailable(', adapterStart);
if (adapterStart < 0 || adapterEnd < 0) throw new Error('production tray adapter boundary changed');
const trayAdapter = traySource.slice(adapterStart, adapterEnd);
const compiled = require('esbuild').buildSync({
  stdin: { contents: `export * from './summoner-web';
    import {MEETING_MINUTES_TIMEOUT_MS} from './meeting/minutes-prompt';
    import {checkedMeetingPcmReply} from './voice/meeting-pcm-contract';
    import {summonerVoiceRequestTimeout} from './summoner/voice-input';
    export {handleMeetingMessage} from './meeting/meeting-handlers';
    export {generateMeetingMinutes} from './meeting/meeting-minutes';
    export {loadMeeting} from './meeting/meeting-store';
    export {isSafeMeetingId} from './meeting/meeting-paths';
    export {SttSessionService} from './voice/stt-session-service';
    export {handleVoiceSttMessage} from './voice/stt-handlers';
    ${trayAdapter}
    export {dispatchSummonerWeb};`,
    resolveDir: path.join(root, 'src'), loader: 'ts' },
  bundle: true, platform: 'node', format: 'cjs', packages: 'external', write: false,
});
const loaded = new Module(filename, module);
loaded.filename = filename;
loaded.paths = Module._nodeModulePaths(path.dirname(filename));
loaded._compile(compiled.outputFiles[0].text, filename);
const production = loaded.exports;
const traces = [];
const controls = { text: '配森将在周五发布。', hold: [], failLlm: false, failStt: false, partialRawOnce: false };
const pending = new Map();
let serial = 0;
function record(event) {
  traces.push({ n: ++serial, at: Date.now(), ...event });
  fs.mkdirSync(path.dirname(evidenceFile), { recursive: true });
  if (event.type !== 'voice.stt.chunk') fs.writeFileSync(evidenceFile, JSON.stringify(traces, null, 2));
}
async function gate(type) {
  if (controls.hold.includes(type)) {
    record({ phase: 'held', type });
    await new Promise(resolve => pending.set(type, resolve));
  }
}
const modelRoot = path.join(dataDir, 'fixture-model');
const sttService = new production.SttSessionService({
  dataDir, whisperRoot: modelRoot, probeModel: () => ({ status: 'ready' }),
  resolveModelPath: () => path.join(modelRoot, 'synthetic.bin'),
  resolveBinary: () => ({ ok: true, path: 'fixture-only', arch: `${process.platform}-${process.arch}`, pinned: true, sha256: 'synthetic' }),
  runWhisper: async () => {
    const result = sttService.getMeetingCapture() ? controls.liveResults?.shift() : (controls.failStt ? null : controls.text);
    if (result === null) throw new Error('synthetic recognition failure');
    return { text: result || '', ms: 1 };
  },
});
// Only the explicit live browser fixture replaces the configured synthetic model.
if (liveFixture) {
  const originalFetch = global.fetch;
  global.fetch = async (url, init) => {
    if (new URL(String(url)).origin !== new URL(modelUrl).origin) return originalFetch(url, init);
    const body = JSON.parse(init.body);
    const input = body.messages.at(-1).content;
    record({ phase: 'model', type: body.stream ? 'draft' : 'refine', input });
    if (!body.stream) return Response.json({ choices: [{ message: { content: input.split('segment text:\n').at(-1).replace('配森', 'Python') } }] });
    const emit = content => new TextEncoder().encode('data: ' + JSON.stringify({ choices: [{ delta: { content } }] }) + '\n\n');
    const previous = JSON.parse(input).previous_minutes;
    const stream = new ReadableStream({ async start(controller) {
      controller.enqueue(emit(previous ? '修订中' : '草稿生成中'));
      await gate('draft.tail');
      controller.enqueue(emit(previous ? '，发布时间待确认。' : '，周五发布。'));
      controller.enqueue(new TextEncoder().encode('data: [DONE]\n\n'));
      controller.close();
    } });
    return new Response(stream, { headers: { 'content-type': 'text/event-stream' } });
  };
}
const context = { origin: 'cmspark-tray://local', surface: 'summoner', peerId: 'isolated-native-fixture',
  send: frame => {
    if (frame.type === 'meeting.capture.status' && (frame.phase === 'finished' || frame.phase === 'failed')) {
      record({ phase: 'terminal', type: frame.type, response: frame });
    }
    production.pushSummonerWebEvent(frame);
  } };
const dependencies = {
  sttService,
  clearSttSessions() {},
  ...(liveFixture ? {} : { getLlmConfig: () => ({ api_key: 'synthetic-unused', base_url: 'https://unused.invalid', model_name: 'synthetic' }) }),
  generate: params => production.generateMeetingMinutes({ ...params, extract: async options => {
    record({ phase: 'llm', userContent: options.userContent, systemPrompt: options.systemPrompt });
    if (controls.failLlm) throw new Error('合成模型不可用');
    const minutes_md = '### TL;DR\n讨论 Python 发布。\n### 决议\n待核对日期。\n### 待办\n- [ ] 确认发布日期。\n### 风险 / 开放问题\n录音与笔记存在分歧。';
    if (!params.referenceNotes?.trim()) {
      return '### TL;DR\n- 配森计划周五发布。〔配森将在周五发布。〕\n### 决议\n无明确记录。\n### 待办\n无明确记录。\n### 风险 / 开放问题\n无明确记录。';
    }
    return JSON.stringify({ minutes_md,
      corrections: params.transcriptText.includes('配森') && params.referenceNotes.includes('Python')
        ? [{ original: '配森', replacement: 'Python', reference_excerpt: 'Python', reason: '笔记中明确的项目术语' }] : [],
      conflicts: params.transcriptText.includes('周五') && params.referenceNotes.includes('周四')
        ? [{ transcript_excerpt: '周五', reference_excerpt: '周四', reason: '日期不一致，请确认' }] : [],
      reference_supplements: params.referenceNotes.includes('负责人小王')
        ? [{ reference_excerpt: '负责人小王', reason: '仅参考笔记提供，录音未确认' }] : [],
    });
  } }),
};
async function dispatch(message) {
  // Record byte counts, not PCM/base64; fixture text is generated, never user material.
  const request = { ...message };
  if (typeof request.data === 'string') request.data = `<${Buffer.from(request.data, 'base64').length} synthetic PCM bytes>`;
  if (request.consent_token) request.consent_token = '[issued fixture token]';
  if (request.file) request.file = { name: request.file.name, type: request.file.type, bytes: Buffer.from(request.file.content, 'base64').length };
  record({ phase: 'request', type: message.type, request });
  await gate(message.type);
  let result;
  if (message.type.startsWith('meeting.')) {
    const partialId = controls.partialRawOnce && message.type === 'meeting.append_transcript' ? message.id : null;
    const before = partialId && production.isSafeMeetingId(partialId) ? production.loadMeeting(partialId) : null;
    result = await production.handleMeetingMessage(message, context, dependencies);
    if (before && result?.type === 'meeting.updated') {
      controls.partialRawOnce = false;
      // Reconstruct the real saveMeeting write boundary: transcript.json committed,
      // original-transcript.json still contains its exact previous production array.
      const rawPath = path.join(process.env.CMSPARK_DATA_DIR, 'meetings', partialId, 'original-transcript.json');
      fs.writeFileSync(rawPath, JSON.stringify(before.original_transcript || [], null, 2));
      record({ phase: 'disk-fault', kind: 'partial_write', id: partialId,
        segment_id: message.segment_id, before, after: production.loadMeeting(partialId) });
    }
  }
  else if (message.type.startsWith('voice.stt.')) {
    result = await production.handleVoiceSttMessage(message, context, { service: sttService });
    // Production service traffic can arrive through both SSE and the HTTP reply.
    if (result && !message.queue_contract) production.pushSummonerWebEvent(result);
  } else if (message.type === 'thread.list') result = { type: 'thread.list', threads: [] };
  else if (message.type === 'thread.select') result = { type: 'thread.selected', messages: [], run_status: 'idle' };
  else result = { type: 'ok' };
  const response = result?.consent_token ? { ...result, consent_token: '[issued fixture token]' } : result;
  record({ phase: 'ack', type: message.type, response: response ?? null });
  return result;
}
const controlServer = http.createServer(async (req, res) => {
  if (req.method === 'POST') {
    let body = ''; for await (const chunk of req) body += chunk;
    const changes = JSON.parse(body || '{}');
    if (changes.release) {
      controls.hold = controls.hold.filter(type => type !== changes.release);
      pending.get(changes.release)?.(); pending.delete(changes.release);
      delete changes.release;
    }
    Object.assign(controls, changes);
  }
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ traces, controls, pending: [...pending.keys()] }));
});
(async () => {
  const client = {
    sendMeetingPcmRequest: (type, params, observed) => {
      if (observed !== client) throw new Error('stale fixture connection');
      return dispatch({ ...params, type });
    },
    sendAppRequest: (type, params) => dispatch({ ...params, type }),
    sendAppMessage: (type, params) => {
      void dispatch({ ...params, type }).catch(error => record({ phase: 'transport-error', message: error.message }));
      return true;
    },
  };
  const server = await production.startSummonerWebServer({ preferredPort: 23791,
    dispatch: (message, observed) => production.dispatchSummonerWeb(client, message, observed),
    attachChrome: () => { throw new Error('fixture must never launch normal Chrome'); },
    observeMeetingPcm: async () => 1, meetingPcmConnection: () => client, hasExtensionPeer: () => false });
  await new Promise(resolve => controlServer.listen(0, '127.0.0.1', resolve));
  console.log(JSON.stringify({ port: server.port, controlPort: controlServer.address().port }));
})().catch(error => { console.error(error); process.exitCode = 1; });
process.on('SIGTERM', () => { production.stopSummonerWebServer(); controlServer.close(); process.exit(0); });
