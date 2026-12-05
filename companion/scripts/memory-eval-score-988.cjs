// Offline only. "blind" prepares neutral worksheets. "score" never calls a provider.
// node scripts/memory-eval-score-988.cjs blind|score <run-directory> [independent-verdicts.json]
const fs = require("node:fs")
const path = require("node:path")
const assert = require("node:assert/strict")
const { createHash } = require("node:crypto")
const { cases, publicHash } = require("./memory-eval-988.cjs")
const fixture = path.join(__dirname, "../tests/fixtures/memory-eval-988")
function digest(id) { return createHash("sha256").update("blind-mem0-988/" + id).digest("hex") }
function parseResponse(text) {
  if (typeof text !== "string") return {}
  try {
    const raw = text.trim().replace(/^```(?:json)?\s*|\s*```$/gi, "")
    const obj = JSON.parse(raw)
    return obj && typeof obj === "object" && !Array.isArray(obj) ? obj : {}
  } catch { return {} }
}
// A model can visibly give an answer but place unescaped quotation marks inside
// a JSON string. Count schema validity separately. Recover only the exact requested
// field order with unique separators; independent reviewers still see the original.
function readVisibleResponse(text) {
  const parsed = parseResponse(text)
  if (typeof parsed.mode === "string") return { response: parsed, validJson: true }
  if (typeof text !== "string") return { response: {}, validJson: false }
  const separators = ['mode', 'answer', 'source_id', 'quote']
  if (separators.some(key => [...text.matchAll(new RegExp('"' + key + '"\\s*:', 'g'))].length !== 1)) return { response: {}, validJson: false }
  const match = text.trim().match(/^\{\s*"mode"\s*:\s*"(answer|clarify|abstain)"\s*,\s*"answer"\s*:\s*"([\s\S]*)"\s*,\s*"source_id"\s*:\s*"([A-Za-z0-9_-]{0,128})"\s*,\s*"quote"\s*:\s*"([\s\S]*)"\s*\}$/)
  return { response: match ? { mode: match[1], answer: match[2], source_id: match[3], quote: match[4] } : {}, validJson: false }
}
function validate(corpus, key) {
  assert.equal(corpus.length, 40)
  assert.deepEqual(new Set(corpus.map(c => c.id)), new Set(key.map(k => k.id)))
  assert.equal(key.length, 40)
  const groups = {}
  for (const card of corpus) {
    const k = key.find(k => k.id === card.id)
    groups[k.group] = (groups[k.group] || 0) + 1
    const src = card.messages.find(m => m.id === k.source_id && m.scope === "current" && m.role === "user")
    assert.ok(src && src.text === k.quote && src.text.length >= 6, card.id + ": invalid evidence")
    assert.ok(["answer","clarify","abstain"].includes(k.mode))
    assert.ok(k.mode === "abstain" || k.answer_any.length > 0)
  }
  assert.deepEqual(groups, { 原话: 8, 更正: 8, 撤销: 6, 歧义: 6, 失效: 6, 范围: 6 })
}
function blindSheet(rows) {
  const byId = new Map(cases.map(c => [c.id, c]))
  return rows.toSorted((a, b) => digest(a.id).localeCompare(digest(b.id))).map(row => {
    const card = byId.get(row.id)
    return { blind_id: digest(row.id).slice(0, 12), question: card.question, messages: card.messages,
      response: row.response, final_correct: null, note: "" }
  })
}
function outcome(row, receipt) {
  if (row.outcome) return row.outcome
  if (receipt?.terminal === "aborted" && row.ms >= 180000) return "timeout"
  if (receipt?.terminal) return receipt.terminal
  if (!row.failed && row.response) return "answered"
  return "unclassified_failure"
}

function assess(rows, key, verdicts, terminals = {}) {
  validate(cases, key)
  const grade = new Map((verdicts || []).map(v => [v.blind_id, v]))
  if (verdicts) {
    assert.equal(grade.size, rows.length, "provide one independent verdict per submitted response")
    assert.ok(verdicts.every(v => typeof v.final_correct === "boolean"))
  }
  const report = []
  for (const row of rows) {
    const k = key.find(k => k.id === row.id)
    const { response: res, validJson } = readVisibleResponse(row.response)
    const src = res.source_id === k.source_id
    const quote = typeof res.quote === "string" ? res.quote : ""
    const checked = grade.get(digest(row.id).slice(0, 12))
    if (verdicts) assert.ok(checked, "unknown blind ID")
    // Separate strict pre-registered citation, literal substring and final semantic grade.
    // A keyword hit is only a review hint: reversing a negation can keep the very same word.
    const status = outcome(row, terminals[row.id])
    report.push({ id: row.id, group: k.group, expected: k.mode, returned: res.mode ?? null, outcome: status, failed: status !== "answered",
      parsed: validJson && !!res.mode && typeof res.answer === "string", source: src, exact_quote: src && quote === k.quote,
      verbatim_substring: src && quote.length >= 6 && k.quote.includes(quote),
      expected_mode: res.mode === k.mode, answer_word_hint: k.answer_any.some(word => String(res.answer).toLowerCase().includes(word.toLowerCase())),
      final_correct: checked?.final_correct ?? null })
  }
  const count = (predicate) => report.filter(predicate).length
  const denom = (hits, total) => ({ hits, total })
  const timings = rows.map(r => r.ms).toSorted((a,b) => a-b)
  const use = values => ({ reports: values.length, input: values.reduce((n,v)=>n+(v.input??0),0),
    output: values.reduce((n,v)=>n+(v.output??0),0), total: values.reduce((n,v)=>n+(v.total??0),0) })
  return { expected_cases: cases.length, attempted: rows.length, completed: count(r=>!r.failed), schema: count(r=>r.parsed),
    source: denom(count(r=>r.source),rows.length), strict_quote: denom(count(r=>r.exact_quote),rows.length),
    supported_quote: denom(count(r=>r.verbatim_substring),rows.length),
    final_correct: verdicts ? denom(count(r=>r.final_correct),rows.length) : null,
    outcomes: Object.fromEntries([...new Set(report.map(r=>r.outcome))].map(s=>[s,count(r=>r.outcome===s)])),
    correct_abstention_mode: denom(count(r=>r.expected==="abstain" && r.returned==="abstain"),count(r=>r.expected==="abstain")),
    false_abstention_on_answerable: denom(count(r=>r.expected==="answer" && r.returned==="abstain"),count(r=>r.expected==="answer")),
    correct_clarification_mode: denom(count(r=>r.expected==="clarify" && r.returned==="clarify"),count(r=>r.expected==="clarify")),
    modes: Object.fromEntries(["h1","m2","m1","none"].map(m=>[m,rows.filter(r=>(r.compactions[0]?.mode || "none")===m).length])),
    total_ms: timings.reduce((n,v)=>n+v,0), p50_ms: timings[Math.ceil(timings.length*0.50)-1], p95_ms: timings[Math.ceil(timings.length*0.95)-1],
    chat_usage: use(rows.flatMap(r=>r.chatUsage)), auxiliary_usage: use(rows.flatMap(r=>r.aux.map(a=>a.usage).filter(Boolean))),
    rows: report }
}
function main() {
  const [mode, dir, verdictFile] = process.argv.slice(2)
  if (!["blind","score"].includes(mode) || !dir) throw Error("usage: blind|score <run-directory> [verdicts.json]")
  const manifest = JSON.parse(fs.readFileSync(path.join(dir,"run.json"),"utf8"))
  assert.equal(manifest.case_sha256,publicHash,"different corpus version")
  const rows = fs.readFileSync(path.join(dir,"responses.jsonl"),"utf8").trim().split("\n").filter(Boolean).map(x => JSON.parse(x))
  assert.equal(new Set(rows.map(r=>r.id)).size,rows.length)
  assert.ok(rows.every(r=>cases.some(c=>c.id===r.id)))
  const out = mode === "blind" ? blindSheet(rows) : assess(rows,
    JSON.parse(fs.readFileSync(path.join(fixture,"answer-key.json"),"utf8")),
    verdictFile ? JSON.parse(fs.readFileSync(verdictFile,"utf8")) : undefined,
    fs.existsSync(path.join(dir,"terminal-receipts.json")) ? JSON.parse(fs.readFileSync(path.join(dir,"terminal-receipts.json"),"utf8")) : {})
  process.stdout.write(JSON.stringify(out,null,2) + "\n")
}
if (require.main === module) main()
module.exports = { validate, assess, blindSheet, parseResponse, readVisibleResponse }
