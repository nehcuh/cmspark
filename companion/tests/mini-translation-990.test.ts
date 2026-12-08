import './meeting-test-data-dir'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { type AddressInfo } from 'node:net'
import test from 'node:test'
import { getConfig, type CompanionConfig } from '../src/config'
import { getLogFilePath } from '../src/logger'
import { createTranslationService } from '../src/meeting/meeting-translation'
import { createMiniTranslations } from '../src/mini/translation-service'
import { parseTranslation, translationPrompt } from '../src/mini/translation-output'

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
const payment = '注意：Payment failed，请重试。订单号 A-1042。'
const runs = [
  { s: '注意：', lang: '简体中文' }, { s: 'Payment failed', lang: 'English', t: '支付失败' },
  { s: '，请重试。订单号 ', lang: '简体中文' }, { s: 'A-1042。', lang: 'neutral' },
]
const doc = (blocks: unknown[], detected = 'English') => JSON.stringify({ version: 1, detected, blocks })
const paragraph = (text: unknown) => ({ type: 'paragraph', text })
const frame = (op: string, fields: object = {}, document = 'doc-a') => ({ id: 'fixture-' + op, document_id: document, op, ...fields })
const now = () => true
const field = (s: string, edits: unknown[] = []) => ({s, edits})
const quoted = (blocks: unknown[]) => JSON.stringify({version:2, detected:'mixed',blocks})

test('only in-place changes survive, including overlapping opaque identifiers and repeated strings', () => {
  const result = parseTranslation(doc([paragraph(runs)], 'mixed'), 'text', 'English', '简体中文', payment)
  assert.equal(result.status, 'translated')
  assert.deepEqual(result.source_blocks, [paragraph(payment)])
  assert.deepEqual(result.blocks, [paragraph('注意：支付失败，请重试。订单号 A-1042。')])
  assert.throws(() => parseTranslation(doc([paragraph(runs)]), 'text', 'English', '简体中文', payment + ' '), /完整/)
  const slicedId = [{ s: 'A-', lang: 'neutral' }, { s: '1042', lang: 'English', t: 'X' }]
  assert.throws(() => parseTranslation(doc([paragraph(slicedId)]), 'text', 'English', '简体中文', 'A-1042'), /完整/)
  const badOtherLanguage = runs.map(r => r.s === '注意：' ? { ...r, t: '伪造' } : r)
  assert.throws(() => parseTranslation(doc([paragraph(badOtherLanguage)]), 'text', 'English', '日本語', payment), /完整/)
  const mixed = parseTranslation(doc([paragraph(runs.map(({s, lang}) => ({s, lang})))], 'mixed'), 'text', 'auto', '日本語', payment)
  assert.equal(mixed.status, 'mixed')
  assert.deepEqual(mixed.blocks, [])
  assert.equal(parseTranslation(doc([paragraph([{s:'短词',lang:'ambiguous'}])], 'unknown'), 'text', 'English', '简体中文', '短词').status, 'no_match')
  const repeated = [{ s: ' gift ', lang: 'English', t: ' 礼物' }, {s:'gift',lang:'Deutsch'}, {s:'\n',lang:'neutral'},
    {s:'NEVER ',lang:'English',t:'绝不　'}]
  const changed = parseTranslation(doc([paragraph(repeated)], 'mixed'), 'text', 'English', '简体中文', ' gift gift\nNEVER ')
  assert.deepEqual(changed.blocks, [paragraph(' 礼物 gift\n绝不 ')])
})

test('table positions include empty cells and unresolved fragments, malformed output cannot become a result', () => {
  const table = { type: 'table', rows: [
    [[{s:'Area',lang:'English',t:'区域'}], []],
    [runs, [{s:'〔无法辨认〕 17:30',lang:'neutral'}]],
  ] }
  const parsed = parseTranslation(doc([table], 'mixed'), 'layout', 'English', '简体中文')
  assert.deepEqual(parsed.blocks, [{type:'table',rows:[['区域',''],['注意：支付失败，请重试。订单号 A-1042。','〔无法辨认〕 17:30']]}])
  assert.deepEqual(parsed.source_blocks, [{type:'table',rows:[['Area',''],[payment,'〔无法辨认〕 17:30']]}])
  assert.throws(() => parseTranslation(doc([{...table,rows:[table.rows[0],[runs]]}]), 'layout', 'English', '简体中文'))
  assert.throws(() => parseTranslation(doc([{type:'html',text:runs}]), 'layout', 'English', '简体中文'))
  assert.throws(() => parseTranslation(doc([paragraph([{s:'1',lang:'English',t:'17'}])]), 'layout', 'English', '简体中文'))
  assert.throws(() => parseTranslation(doc([{type:'code',text:[{s:'return',lang:'English',t:'返回'}]}]), 'layout', 'English', '简体中文'))
  assert.equal(parseTranslation(doc([], 'unknown'), 'layout', 'English', '简体中文').status, 'unreadable')
})

test('text paragraphs must cover the source lines in order, with all original separators and anchors', () => {
  const first = paragraph([{s:'Lanterns', lang:'English', t:'灯笼'}])
  const last = paragraph([{s:'Bells', lang:'English', t:'铃铛'}])
  const read = (text: string, blocks: unknown[]) => parseTranslation(doc(blocks), 'text', 'auto', '简体中文', text)
  for (const gap of ['\n', '\r\n', '\n\n', '\n \t\n\n']) {
    const input = 'Lanterns' + gap + 'Bells'
    const result = read(input, [first, last])
    assert.deepEqual(result.source_blocks, [paragraph(input)])
    assert.deepEqual(result.blocks, [paragraph('灯笼' + gap + '铃铛')])
  }
  assert.deepEqual(read('Lanterns\n\nBells', [first, paragraph([]), last]).blocks, [paragraph('灯笼\n\n铃铛')])
  assert.deepEqual(read('\nLanterns\n\n', [first]).blocks, [paragraph('\n灯笼\n\n')])
  const mixed = parseTranslation(doc([first, paragraph([{s:'青塔',lang:'简体中文'}])], 'English'),
    'text', 'auto', '简体中文', 'Lanterns\n青塔')
  assert.deepEqual(mixed.source_blocks, [paragraph('Lanterns\n青塔')])
  assert.equal(mixed.status, 'mixed')
  assert.deepEqual(mixed.blocks, [])
  for (const blocks of [[first], [last, first], [first, last, last], [first, paragraph([{s:'Bell', lang:'English', t:'铃'}])]]) {
    assert.throws(() => read('Lanterns\nBells', blocks), /完整/)
  }
  assert.throws(() => read('Lanterns Bells', [first, last]), /完整/)
  // The entire fenced literal is protected, including when its contents span several model paragraphs.
  const fence = paragraph([{s:'```', lang:'neutral'}])
  assert.throws(() => read('```\nLanterns\n```', [fence, first, fence]), /完整/)
})

test('auto layout preserves the cell boundaries and protected text of both single-run table encodings', () => {
  const ready = { s:'Ready', lang:'English', t:'就绪' }
  const time = { s:'08:30 UTC', lang:'neutral' }
  const render = (row: unknown[]) => parseTranslation(doc([{ type:'table', rows:[row] }]), 'layout', 'auto', '简体中文')
  const result = render([ready, time])
  assert.deepEqual(result, render([[ready], [time]]))
  assert.deepEqual(result.blocks, [{type:'table',rows:[['就绪','08:30 UTC']]}])
  assert.throws(() => render([ready, { ...time, t:'08:30 北京时间' }]))
  assert.throws(() => render([ready, { ...time, extra:'unknown' }]))
  assert.throws(() => render([ready, '08:30 UTC']))
  assert.throws(() => parseTranslation(doc([paragraph(ready)]), 'layout', 'auto', '简体中文'))
  assert.throws(() => parseTranslation(doc([{type:'heading',level:0,text:[ready]}]), 'layout', 'auto', '简体中文'))
})

test('text runs spanning hard breaks keep every line, language boundary and protected literal', () => {
  const read = (s: string, t: string) => parseTranslation(doc([paragraph([{s, t, lang:'English'}])]),
    'text', 'English', '简体中文', s)
  for (const gap of ['\n', '\r\n', '\n\n', '\n \t\n']) {
    const s = 'Open X-72' + gap + 'Close K-14', t = '打开 X-72' + gap + '关闭 K-14'
    assert.deepEqual(read(s, t).blocks, [paragraph(t)])
    const echoed = [{s:'Open X-72', t:'打开 X-72', lang:'English'}, {s:gap,t:gap,lang:'neutral'},
      {s:'Close K-14',t:'关闭 K-14',lang:'English'}]
    assert.deepEqual(parseTranslation(doc([paragraph(echoed)]),'text','auto','简体中文',s).blocks,[paragraph(t)])
  }
  for (const t of ['打开 X-72', '打开 X-72\n', '打开 X-72\nK-14', '打开 X-72\n关闭 K-15',
    '打开\n关闭 X-72 K-14', '打开 X-72\n\n关闭 K-14']) {
    assert.throws(() => read('Open X-72\nClose K-14', t), /完整/)
  }
  assert.throws(() => read('Open\n\nClose', '打开\n关闭'), /完整/)
  assert.throws(() => read('Open\n保留', '打开\n改写'), /完整/)
  const newline = (s: string, t: string, lang: string) => parseTranslation(doc([paragraph([
    {s:'Open',t:'打开',lang:'English'}, {s,t,lang}, {s:'Close',t:'关闭',lang:'English'},
  ])]), 'text','English','简体中文','Open' + s + 'Close')
  for (const [s,t,lang] of [['\n',' ','neutral'], ['\n','\n\n','neutral'], ['\n','\n','English']]) {
    assert.throws(() => newline(s,t,lang), /完整/)
  }
})

test('manual source selection preserves original boundary punctuation in both directions', () => {
  const zh = [{s:'注意：',lang:'简体中文',t:'Note:'}, {s:'Payment failed',lang:'English'},
    {s:'，请重试。订单号 ',lang:'简体中文',t:',please retry. Order number'}, {s:'A-1042。',lang:'neutral'}]
  const translated = (items: unknown[]) => parseTranslation(doc([paragraph(items)],'mixed'),'text','中文','English',payment)
  assert.deepEqual(translated(zh).blocks, [paragraph('Note：Payment failed，please retry。 Order number A-1042。')])
  const droppedEdges = zh.map(r => r.s === '注意：' ? {...r,t:'Note'} : r.s.startsWith('，') ? {...r,t:'Please retry。Order number'} : r)
  assert.deepEqual(translated(droppedEdges).blocks, [paragraph('Note：Payment failed，Please retry。Order number A-1042。')])
  assert.throws(() => translated(zh.map(r=>r.s.startsWith('，') ? {...r,t:'Please retry order number'} : r)))
  const changedEn = [{s:'Please retry.',lang:'English',t:'请重试。'},{s:' 保留：',lang:'简体中文'},{s:'Q-77',lang:'neutral'}]
  assert.deepEqual(parseTranslation(doc([paragraph(changedEn)],'mixed'),'text','English','简体中文','Please retry. 保留：Q-77').blocks,
    [paragraph('请重试。 保留：Q-77')])
  const wideEdge = [{s:'Retry, please！',lang:'English',t:'请重试，谢谢!'}, {s:'保留原文。',lang:'简体中文'}]
  assert.deepEqual(parseTranslation(doc([paragraph(wideEdge)],'mixed'),'text','English','简体中文','Retry, please！保留原文。').blocks,
    [paragraph('请重试，谢谢！保留原文。')])
})

test('auto mixed shows only verified original spans even when the model sent a translation or mislabelled the document', () => {
  for (const detected of ['mixed','English']) {
    const actual = parseTranslation(doc([paragraph(runs)],detected),'text','auto','简体中文',payment)
    assert.equal(actual.status,'mixed')
    assert.deepEqual(actual.blocks,[])
    assert.deepEqual(actual.source_blocks,[paragraph(payment)])
    assert.throws(()=>parseTranslation(doc([paragraph(runs)],detected),'text','auto','简体中文',payment + '!'))
  }
  const wholeCell = [{s:payment,lang:'ambiguous'}]
  const declined = parseTranslation(doc([paragraph(wholeCell)],'简体中文'),'layout','English','日本語')
  assert.equal(declined.status,'no_match')
  assert.deepEqual(declined.blocks,[])
  assert.ok(declined.warnings.length)
  assert.throws(()=>parseTranslation(doc([paragraph([{s:payment,lang:'English',t:'支払いに失敗しました'}])]),'layout','English','日本語'))
})

test('word order may cross a preserved time within a single source language only', () => {
  const safe = [{s:'Never open the north gate before ',lang:'English',t:'切勿在'},
    {s:'09:30',lang:'neutral'},{s:'.',lang:'English',t:'之前打开北门。'}]
  assert.deepEqual(parseTranslation(doc([paragraph(safe)]),'text','English','简体中文','Never open the north gate before 09:30.').blocks,
    [paragraph('切勿在 09:30之前打开北门。')])
  const source = 'Meet at 09:30 or 17:45'
  for (const changed of ['在 17:45 或 09:30 见面','在 09:30 见面','在 09:30 或 17:45 或 17:45 见面']) {
    assert.throws(()=>parseTranslation(doc([paragraph([{s:source,lang:'English',t:changed}])]),'text','English','简体中文',source))
  }
  const code = {type:'code',text:[{s:'if (x < 2) return "A|B";'}]}
  assert.deepEqual(parseTranslation(doc([paragraph(safe),code]),'layout','English','简体中文').blocks[1],{type:'code',text:code.text[0].s})
})

test('one visual response edits only exact phrases inside their own cells', () => {
  const row = '状态：Delivery pending，保留。'
  const code = {type:'code',text:field('const answer = "Delivery pending";')}
  const image = (edits: unknown[]) => quoted([{type:'table',headers:[field('状态'),field('ID')],rows:[
    [field(row,edits),field('K-77')], [field('保留原文。'),field('')],
  ]},code])
  const read = (edits: unknown[]) => parseTranslation(image(edits),'layout','English','日本語')
  const actual = read([{s:'Delivery pending',t:'配送待ち'}])
  assert.equal(actual.status,'translated')
  assert.deepEqual(actual.blocks[0],{type:'table',headers:['状态','ID'],rows:[['状态：配送待ち，保留。','K-77'],['保留原文。','']]})
  assert.deepEqual(actual.source_blocks[1],actual.blocks[1])
  assert.deepEqual(actual.warnings,[])
  const omitted = read([])
  assert.equal(omitted.status,'no_match')
  assert.ok(omitted.warnings.length)
  for (const edits of [
    [{s:'Delivery pending',t:'Delivery pending（配送待ち）'}], [{s:'K-77',t:'K-78'}],
    [{s:'状态：Delivery pending',t:'配送待ち'}], [{s:'Deli',t:'配送'}],
    [{s:'Delivery pending',t:'配送待ち'}, {s:'pending',t:'未処理'}],
    [{s:'Delivery pending',t:'配送待ち'}, {s:'keep unchanged',t:'そのまま'}],
  ]) assert.throws(()=>read(edits))
  const readField = (s:string, edits:unknown[]) => parseTranslation(quoted([paragraph(field(s,edits))]),'layout','English','简体中文')
  const repeated = 'the Gift / das Gift'
  assert.throws(()=>readField(repeated,[{s:'Gift',t:'礼物'}]))
  assert.deepEqual(readField(repeated,[{s:'Gift',t:'礼物',before:'the '}]).blocks,[paragraph('the 礼物 / das Gift')])
  assert.throws(()=>readField('Depart at 14:30',[{s:'Depart at 14:30',t:'14:45 离开'}]))
  assert.throws(()=>readField('Keep tag V-23',[{s:'V',t:'版本'}]))
  assert.throws(()=>parseTranslation(quoted([{type:'code',text:field('return x',[{s:'return',t:'返回'}])}]),'layout','English','简体中文'))
  assert.throws(()=>parseTranslation(image([]),'layout','auto','日本語'))
  const same = JSON.stringify({version:2,detected:'English',blocks:[paragraph(field('Next stop'))]})
  assert.deepEqual(parseTranslation(same,'layout','English','English').blocks,[paragraph('Next stop')])
  assert.deepEqual(parseTranslation(doc([paragraph([{s:'Next stop',lang:'English'}])]),'text','English','English','Next stop').blocks,[paragraph('Next stop')])
  const identity = read([{s:'Delivery pending',t:'Delivery pending'}])
  assert.equal(identity.status,'no_match')
  assert.ok(identity.warnings.some(w=>w.includes('相同')))
  assert.equal(read([{s:'Delivery pending',t:' Delivery pending '}]).status,'no_match')
  const accent = (s:string) => parseTranslation(quoted([paragraph(field('un cafe\u0301.',[{s,t:'コーヒー'}]))]),'layout','Français','日本語')
  assert.throws(()=>accent('cafe'))
  assert.deepEqual(accent('cafe\u0301').blocks,[paragraph('un コーヒー.')])
  assert.throws(()=>readField('Team 👩‍💻 today',[{s:'Team 👩',t:'团队 👩'}]))
  assert.deepEqual(readField('Team 👩‍💻 today',[{s:'Team',t:'团队'}]).blocks,[paragraph('团队 👩‍💻 today')])
})

test('a bare ambiguous label may stay verbatim; disambiguated opposing contexts retain their distinct senses', () => {
  const deliver = (text:string, parts:unknown[]) => parseTranslation(doc([paragraph(parts)]),'text','English','简体中文',text)
  const bare = deliver('Port at 17:00',[{s:'Port',lang:'English',uncertain:true},{s:' at ',lang:'English',t:'于'},{s:'17:00',lang:'neutral'}])
  assert.deepEqual(bare.blocks,[paragraph('Port 于 17:00')])
  assert.ok(bare.warnings.some(w=>w.includes('含义')))
  for (const [s,t] of [['Enter the network port','输入网络端口'],['Unload at the port','在港口卸货']]) {
    const grounded = deliver(s,[{s, t,lang:'English'}])
    assert.deepEqual(grounded.blocks,[paragraph(t)])
    assert.deepEqual(grounded.warnings,[])
  }
  assert.throws(()=>deliver('Port',[{s:'Port',t:'港口',lang:'English',uncertain:true}]))
  assert.ok(translationPrompt('text','English','简体中文').includes('unstated district'))
})

test('an isolated loopback model receives only the final text or one selected image; stale target, extra fields and length do not dispatch', async t => {
  const calls: any[] = []
  const previousLogLevel = process.env.OPENAI_LOG
  process.env.OPENAI_LOG = 'debug'
  t.after(() => { if (previousLogLevel === undefined) delete process.env.OPENAI_LOG; else process.env.OPENAI_LOG = previousLogLevel })
  const sdkDebug = t.mock.method(console, 'debug', () => {})
  let httpStatus = 200
  let finish = 'stop', modelReply = doc([paragraph(runs)], 'mixed')
  let reasoning = '', withholdReply = false
  const server = createServer(async (req,res) => {
    let raw = ''
    for await (const part of req) raw += part
    const body = JSON.parse(raw)
    calls.push(body)
    if (withholdReply) return
    res.setHeader('Content-Type','application/json')
    if (httpStatus !== 200) {
      res.writeHead(httpStatus)
      res.end(JSON.stringify({error:{message:'UPSTREAM_ECHO_' + payment + png}}))
      return
    }
    const lengthLimited = body.model === 'vision-fixture' && body.max_tokens < 2000
    res.end(JSON.stringify({choices:[{message:{role:'assistant',content:modelReply,reasoning_content:reasoning},
      finish_reason:lengthLimited ? 'length' : finish}]}))
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(() => { server.closeAllConnections(); server.close() })
  const url = 'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/v1'
  const llm = {...getConfig().llm, model_name:'text-fixture', api_key:'fixture', base_url:url, protocol:'openai' as const}
  const app: CompanionConfig = {...getConfig(), llm, vision:{...getConfig().vision!, enabled:false, reuse_main_model:false,
    model_name:'vision-fixture',api_key:'fixture',base_url:url,protocol:'openai',timeout_ms:3000}}
  const mini = createMiniTranslations(() => ({llm, revision:'v1',profileId:null,profileName:null}), () => app)
  const call = (op: string, fields: object) => mini.handle(frame(op,fields), 'peer', now) as Promise<any>
  const fields = {mode:'text',source_language:'English',language:'简体中文',text:payment}
  const target = (await call('translation_target',{mode:'text'})).target
  assert.ok(target.label.includes('text-fixture'))
  assert.ok((await call('translation_target',{mode:'layout'})).target.unavailable)
  assert.equal((await call('translation_run',{...fields,expected_target:'obsolete'})).ok,false)
  assert.equal((await call('translation_run',{...fields,expected_target:target.id,image_base64:png})).ok,false)
  assert.equal((await call('translation_run',{...fields,expected_target:target.id,text:'a'.repeat(16001)})).ok,false)
  assert.equal(calls.length,0)
  const translated = await call('translation_run',{...fields,expected_target:target.id})
  assert.equal(translated.ok,true,JSON.stringify(translated))
  assert.deepEqual(translated.translation.blocks,[paragraph('注意：支付失败，请重试。订单号 A-1042。')])
  assert.equal(calls[0].messages[1].content,payment)
  assert.equal(calls[0].model,'text-fixture')
  assert.equal(calls[0].tools,undefined)
  assert.ok(!JSON.stringify(calls[0]).includes(png))

  app.vision!.enabled = true
  app.vision!.base_url = url + '/tenant-a'
  const tenantA = (await call('translation_target',{mode:'layout'})).target
  app.vision!.base_url = url + '/tenant-b'
  const tenantB = (await call('translation_target',{mode:'layout'})).target
  assert.notEqual(tenantA.id,tenantB.id)
  assert.ok(tenantA.label.includes('/tenant-a') && tenantB.label.includes('/tenant-b'))
  const scoped = {mode:'layout',source_language:'English',language:'简体中文',image_base64:png}
  assert.equal((await call('translation_run',{...scoped,expected_target:tenantA.id})).ok,false)
  assert.equal(calls.length,1)
  app.vision!.base_url = url.replace('://','://private-user:private-pass@') + '/tenant-b?private-query#private-fragment'
  const display = (await call('translation_target',{mode:'layout'})).target.label
  assert.ok(display.includes('/tenant-b') && !display.includes('private-'))
  app.vision!.base_url = url
  const img = {mode:'layout',source_language:'English',language:'简体中文',image_base64:png,
    expected_target:(await call('translation_target',{mode:'layout'})).target.id}
  modelReply = quoted([paragraph(field(payment,[{s:'Payment failed',t:'支付失败'}]))])
  const visual = await call('translation_run',img)
  assert.deepEqual(visual.translation.blocks,[paragraph('注意：支付失败，请重试。订单号 A-1042。')])
  assert.equal(calls.length,2)
  assert.equal(calls[1].model,'vision-fixture')
  assert.equal(calls[1].reasoning_effort,undefined)
  assert.equal(calls[1].temperature,0.3)
  assert.equal(calls[1].max_tokens,4096)
  assert.equal(app.vision!.max_tokens,1024)
  assert.equal(calls[1].messages[0].content.filter((p:any)=> p.type === 'image_url').length,1)
  assert.equal(calls[1].messages[0].content[0].image_url.url,'data:image/png;base64,' + png)
  assert.ok(calls[1].messages[0].content[1].text.includes('"version":2'))
  finish = 'length'
  assert.match((await call('translation_run',img)).error,/截断/)
  assert.equal((await call('translation_run',{...fields,expected_target:target.id})).ok,false)
  assert.equal(calls.length,4)
  finish = 'stop'; modelReply = 'DO_NOT_LEAK_FIXTURE_BODY'
  const failed = await call('translation_run',img)
  assert.equal(failed.ok,false)
  assert.match(failed.error,/版式或原文片段未通过校验/)
  assert.ok(!JSON.stringify(failed).includes(modelReply))
  httpStatus = 400
  for (const request of [img,{...fields,expected_target:target.id}]) {
    const failure = await call('translation_run',request)
    assert.equal(failure.ok,false)
    if (request.mode === 'layout') assert.match(failure.error,/HTTP 400/)
    assert.ok(!JSON.stringify(failure).includes('UPSTREAM_ECHO_'))
  }
  httpStatus = 200
  modelReply = ''
  assert.match((await call('translation_run',img)).error,/未返回正文/)
  reasoning = 'REASONING_FIXTURE'
  assert.match((await call('translation_run',img)).error,/只返回了思考过程/)
  reasoning = ''
  modelReply = quoted([paragraph(field(payment,[{s:'Payment failed',t:'支付失败'}]))])
  app.vision!.max_tokens = 768
  assert.match((await call('translation_run',img)).error,/截断/)
  assert.equal(calls.at(-1).max_tokens,768)
  app.vision!.max_tokens = 8192
  assert.equal((await call('translation_run',img)).ok,true)
  assert.equal(calls.at(-1).max_tokens,8192)
  app.vision!.model_name = 'omlx/Qwen4-35B-A3B-4bit'
  const localImg = {...img, expected_target:(await call('translation_target',{mode:'layout'})).target.id}
  assert.equal((await call('translation_run',localImg)).ok,true)
  assert.equal(calls.at(-1).reasoning_effort,undefined)
  assert.equal(calls.at(-1).temperature,0)
  modelReply = doc([{ type:'table',rows:[[{s:'Ready',lang:'English',t:'就绪'}, {s:'08:30 UTC',lang:'neutral'}]] }])
  assert.deepEqual((await call('translation_run',{...localImg, source_language:'auto'})).translation.blocks,
    [{type:'table',rows:[['就绪','08:30 UTC']]}])
  assert.equal(calls.at(-1).reasoning_effort,'none')
  assert.equal(calls.at(-1).temperature,0)
  app.vision!.base_url = url.slice('http://'.length)
  const bareTarget = (await call('translation_target',{mode:'layout'})).target
  assert.ok(bareTarget.label.includes(url))
  const bare = await call('translation_run',{...localImg, source_language:'auto', expected_target:bareTarget.id})
  assert.deepEqual(bare.translation.blocks, [{type:'table',rows:[['就绪','08:30 UTC']]}])
  assert.equal(calls.at(-1).temperature,0)
  assert.equal(calls.at(-1).reasoning_effort,'none')
  app.vision!.base_url = url
  app.vision!.model_name = 'vision-fixture'
  withholdReply = true
  app.vision!.timeout_ms = 100
  assert.match((await call('translation_run',img)).error,/时限/)
  const log = readFileSync(getLogFilePath(),'utf8')
  assert.ok(log.includes('vision.analysis_failed'))
  for (const material of [payment,png,'DO_NOT_LEAK_FIXTURE_BODY','UPSTREAM_ECHO_','REASONING_FIXTURE']) assert.ok(!log.includes(material))
  assert.equal(sdkDebug.mock.callCount(),0)
})

test('cancellation belongs to the requesting peer, document and operation, and suppressed late results cannot win', async () => {
  const llm = {...getConfig().llm, base_url:'http://127.0.0.1:9/v1',model_name:'fixture',api_key:'fixture'}
  const receiver = () => ({llm, revision:'v1',profileId:null,profileName:null})
  const jobs: Array<{signal:AbortSignal;finish:()=>void}> = []
  const service = createTranslationService(receiver,undefined,undefined,params => new Promise(resolve => {
    jobs.push({signal:params.signal!,finish:()=>resolve({content:doc([paragraph(runs)], 'mixed'),finish_reason:'stop'})})
  }))
  const mini = createMiniTranslations(receiver,getConfig,undefined,service)
  const owner = 'peer'
  const target = await mini.handle(frame('translation_target',{mode:'text'}),owner,now) as any
  const data = {mode:'text',text:payment,source_language:'English',language:'简体中文',expected_target:target.target.id}
  const a = mini.handle(frame('translation_run',data),owner,now)
  const b = mini.handle(frame('translation_run',data,'doc-b'),owner,now)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(jobs.length,2)
  const cancel = (peer:string,docId:string,id:string) => mini.handle(frame('translation_cancel',{request_id:id},docId),peer,now)
  await cancel('foreign','doc-a','fixture-translation_run')
  await cancel(owner,'doc-a','unknown')
  assert.equal(jobs[0].signal.aborted,false)
  await cancel(owner,'doc-a','fixture-translation_run')
  assert.equal(jobs[0].signal.aborted,true)
  assert.equal(jobs[1].signal.aborted,false)
  jobs.forEach(job=>job.finish())
  assert.equal((await a).ok,false)
  assert.equal((await b).ok,true)
  let ocrSignal: AbortSignal | undefined
  let release!: () => void
  const ocr = mini.handle(frame('ocr'),owner,now,signal=>{
    ocrSignal=signal
    return new Promise(resolve=>{ release=()=>resolve({text:'late',ocr_language:'en-US'}) })
  })
  mini.disconnect(owner)
  assert.equal(ocrSignal?.aborted,true)
  release()
  assert.equal((await ocr).ok,false)
})

test('temporary workbench permits bind the explicit source; saved meeting consumers keep the original contract', async () => {
  const receiver = () => ({ llm:{ ...getConfig().llm, base_url:'http://127.0.0.1:9',api_key:'fixture' },
    revision:'v1',profileName:null,profileId:null })
  const service = createTranslationService(receiver,async()=>assert.fail('external model should never run'))
  const data = {v:1,id:'req',text:payment,language:'简体中文',source_language:'English'}
  const prepared: any = await service.handle({...data,type:'meeting.translation.prepare'}, 'peer')
  assert.ok(prepared.token)
  const rejected: any = await service.handle({...data,type:'meeting.translation.run',token:prepared.token,source_language:'日本語'},'peer')
  assert.equal(rejected.code,'consent_changed')
  const meeting: any = await service.handle({...data,text:undefined,meeting_id:'fixture',type:'meeting.translation.prepare'},'peer')
  assert.equal(meeting.code,'invalid')
})
