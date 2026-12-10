import assert from "node:assert/strict"
import test from "node:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"

import { MetalCandidateNotice } from "../src/sidepanel/components/MetalCandidateNotice"
import { parseMetalCandidate } from "../src/sidepanel/voice/whisper-acceleration-state"

test("Metal candidate copy stays unpublished and the choice is explicit", () => {
  let chosen = 0
  const html = renderToStaticMarkup(createElement(MetalCandidateNotice, { onChoose: () => { chosen += 1 } }))
  assert.match(html, /Metal 候选/)
  assert.match(html, /公开安装包尚未包含/)
  assert.match(html, /不会加载可选后端/)
  assert.match(html, /-ng/)
  assert.match(html, /选择 Metal 候选/)
  assert.equal(chosen, 0)
})

test("only the unpublished candidate shape is accepted", () => {
  const candidate = { candidate: true, published: false, selected: false, reason: "unpublished" }
  assert.deepEqual(parseMetalCandidate(candidate), candidate)
  assert.equal(parseMetalCandidate({ ...candidate, published: true }), undefined)
  assert.equal(parseMetalCandidate({ ...candidate, selected: true }), undefined)
  assert.equal(parseMetalCandidate({ ...candidate, reason: "ready" }), undefined)
})
