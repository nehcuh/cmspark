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
