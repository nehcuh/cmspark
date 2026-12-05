const test = require("node:test")
const assert = require("node:assert/strict")
const fs = require("node:fs")
const path = require("node:path")
const { cases, buildHistory, instruction, publicHash } = require("../memory-eval-988.cjs")
const { validate, assess, parseResponse, readVisibleResponse, blindSheet } = require("../memory-eval-score-988.cjs")
const key = require("../../tests/fixtures/memory-eval-988/answer-key.json")
const { compactMessagesTurnSafe } = require("../../src/llm/context-budget")

test("forty frozen public cases, exact source receipts, independent grader and six strata", () => {
  validate(cases, key)
  assert.equal(publicHash, "680122fd03db8d8a48fbbf27e61705525193b8da8a9f97b1423096015ffa5e55")
  const runner = fs.readFileSync(path.join(__dirname, "../memory-eval-988.cjs"), "utf8")
  assert.doesNotMatch(runner, /answer-key\.json|memory-eval-score/)
  assert.ok(cases.every(c => Object.keys(c).sort().join(",") === "id,messages,question"))
})

test("real M1 pre-loop consumes all selected sources and huge filler but never transmits foreign rows", () => {
  for (const [i, card] of cases.entries()) {
    const { current, foreign } = buildHistory(card, 24576)
    const messages = [{ role: "system", content: "evaluation" }, ...current, { role: "user", content: card.question + instruction }]
    const compact = compactMessagesTurnSafe(messages, 19000)
    assert.ok(compact.compacted, card.id)
    assert.ok(compact.tokensAfter < 1000)
    for (const source of card.messages) {
      assert.equal(compact.droppedMessages.some(m => m.content.includes(source.text)), source.scope === "current")
      assert.equal(foreign.some(f => f.id === source.id), source.scope === "foreign")
    }
    assert.equal(current[0].id === undefined, i % 3 > 0)
  }
})

test("blind review hides output order, grading key and group; modes, source and quotes have separate denominators", () => {
  const rows = cases.map(c => {
    const k = key.find(k=>k.id===c.id)
    return { id: c.id, response: JSON.stringify({ mode: k.mode, source_id: k.source_id, quote: k.quote, answer: "deliberately wrong" }),
      failed: false, ms: 1, reads: [], chatUsage: [], aux: [], compactions: [] }
  })
  const sheet = blindSheet(rows)
  assert.equal(new Set(sheet.map(x=>x.blind_id)).size, 40)
  assert.ok(sheet.every(x=>x.final_correct === null && !("group" in x) && !("id" in x)))
  assert.notDeepEqual(sheet.map(x=>x.question),cases.map(x=>x.question))
  assert.equal(assess(rows,key).final_correct, null)
  const report = assess(rows,key,sheet.map(s=>({...s,final_correct:false})))
  assert.deepEqual(report.final_correct,{hits:0,total:40})
  assert.deepEqual(report.source,{hits:40,total:40})
  assert.deepEqual(report.strict_quote,{hits:40,total:40})
  assert.deepEqual(report.correct_abstention_mode,{hits:7,total:7})
  assert.deepEqual(report.false_abstention_on_answerable,{hits:0,total:29})
  assert.deepEqual(report.correct_clarification_mode,{hits:4,total:4})
  assert.deepEqual(parseResponse('not json'), {})
  assert.deepEqual(parseResponse('```json\n{"mode":"answer"}\n```'), {mode:"answer"})
  assert.throws(()=>assess(rows,key,[]))
})

test("a schema failure and a clearly identifiable quoted answer have separate measures", () => {
  const response = '{"mode":"answer","answer":"He said "keep".","source_id":"s1","quote":"He said "keep"."}'
  assert.deepEqual(parseResponse(response), {})
  assert.deepEqual(readVisibleResponse(response), { validJson: false,
    response: { mode: "answer", answer: 'He said "keep".', source_id: "s1", quote: 'He said "keep".' } })
  assert.deepEqual(readVisibleResponse(response.replace("keep", '"source_id":')), { validJson: false, response: {} })
})

test("MEM3 keeps whole redacted rows and never grows the current transcript estimate", () => {
  const { buildRedactedTranscript, redactMessagesForCompaction, serializeMessage } = require("../../src/llm/context-budget")
  const { estimateTokens } = require("../../src/threads/summary-export")
  const oldPrefix = (rows, limit) => {
    const lines = []; let used = 0
    for (const message of redactMessagesForCompaction(rows)) {
      const line = message.role + ": " + serializeMessage(message).replace(/\s+/g, " ").trim()
      const cost = estimateTokens(line)
      if (used + cost > limit) { lines.push("…(transcript truncated for summary budget)…"); break }
      lines.push(line); used += cost
    }
    return lines.join("\n")
  }
  let oldCoverage = 0, newCoverage = 0
  for (const card of cases) {
    const transcript = buildHistory(card,24576).current
    const rows = compactMessagesTurnSafe([...transcript,{role:"user",content:card.question}],19000).droppedMessages
    const before = oldPrefix(rows,2500), after = buildRedactedTranscript(rows,2500)
    const quote = key.find(k=>k.id===card.id).quote
    oldCoverage += Number(before.includes(quote)); newCoverage += Number(after.includes(quote))
    assert.ok(estimateTokens(after)<=Math.min(2500,estimateTokens(before)))
  }
  assert.deepEqual([oldCoverage,newCoverage],[14,40])
  const original = "山门排练时只用第一份谱。"
  const correction = "今天的山门排练改用第二份谱。"
  const rows = [{role:"user",content:original}, ...Array.from({length:27}, (_,i)=>({
    role:i%2?"assistant":"user",content:"合成侧台盘点。".repeat(60)})),
    {role:"tool",name:"get_cookies",tool_call_id:"orphan",content:"hidden-elm"},
    {role:"user",content:"-----BEGIN PRIVATE KEY-----\nhidden-elm\n-----END PRIVATE KEY-----"},
    {role:"user",content:"token=hidden-elm"},
    {role:"user",content:correction}]
  for (const budget of [0,3,250,1350,2500]) {
    const actual = buildRedactedTranscript(rows,budget)
    assert.ok(estimateTokens(actual)<=budget)
    assert.ok(!actual.includes("hidden-elm"))
    if (budget>=250) {
      assert.ok(actual.indexOf(original)>=0 && actual.indexOf(correction)>actual.indexOf(original))
    }
  }
})
