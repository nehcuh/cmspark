import test from "node:test"
import assert from "node:assert/strict"
import { attachRelatedTitles, findRelatedKnowledge, scoreRelatedKnowledge, type RelatedKnowledgeInput } from "../src/skills/knowledge-related"
import { tokenize, tokensToVec, cosineSimilarity } from "../src/skills/semantic-match"


test("findRelatedKnowledge returns at most 3 co-tag hits", () => {
  const docs = [
    { id: "a", title: "SSO 指南", tags: ["sso", "login"], description: "okta" },
    { id: "b", title: "登录排障", tags: ["sso"], description: "okta 超时" },
    { id: "c", title: "无关笔记", tags: ["hr"], description: "vacation" },
    { id: "d", title: "Okta runbook", tags: ["sso", "okta"], description: "login" },
    { id: "e", title: "另一登录", tags: ["sso", "login"], description: "mfa" },
  ]
  const hits = findRelatedKnowledge("a", docs, 3)
  assert.ok(hits.length <= 3)
  assert.ok(hits.every((h) => h.id !== "a"))
  assert.ok(hits.some((h) => h.id === "b" || h.id === "d" || h.id === "e"))
  assert.ok(!hits.some((h) => h.id === "c"))
})

test("findRelatedKnowledge hard-caps at 3 even when limit is huge", () => {
  const docs = [{ id: "seed", title: "sso", tags: ["sso"] }]
  for (let i = 0; i < 8; i++) {
    docs.push({ id: `x${i}`, title: `sso ${i}`, tags: ["sso"] })
  }
  const hits = findRelatedKnowledge("seed", docs, 99)
  assert.equal(hits.length, 3)
})

test("findRelatedKnowledge empty seed", () => {
  assert.deepEqual(findRelatedKnowledge("missing", [{ id: "a", title: "x" }]), [])
})

test("attachRelatedTitles caps at 3 and skips self", () => {
  const docs = [
    { id: "a", title: "SSO", tags: ["sso"] },
    { id: "b", title: "登录", tags: ["sso"] },
    { id: "c", title: "排障", tags: ["sso"] },
    { id: "d", title: "Okta", tags: ["sso"] },
    { id: "e", title: "HR", tags: ["hr"] },
  ]
  const out = attachRelatedTitles(docs)
  assert.ok(out[0].related.length <= 3)
  assert.ok(out[0].related.every((h) => h.id !== "a"))
  assert.equal(out[4].related.length, 0)
})

test("findRelatedKnowledge resolves legacy name when id differs", () => {
  const docs = [
    { id: "uuid-a", name: "legacy-sso", title: "SSO", tags: ["sso"] },
    { id: "uuid-b", name: "legacy-login", title: "登录", tags: ["sso"] },
  ]
  const hits = findRelatedKnowledge("legacy-sso", docs, 3)
  assert.equal(hits.length, 1)
  assert.equal(hits[0].id, "uuid-b")
})

// Baseline uses public semantic primitives and the original per-pair calculation.
test("prepared pair scores preserve shared tag order, threshold and both title fallbacks", () => {
  const docs: RelatedKnowledgeInput[] = [
    { id: "", name: "旧名", tags: ["CAT", "相同", "cat", "a", "b", "c", "d", "e", "f", "g"] },
    { id: "é", title: "旧名", tags: ["相同", "cat", "A", "b", "c", "d", "e", "f", "g"] },
    { id: "z", description: "handoff 中文 task" }, { id: "only" }, { id: "", name: "handoff" },
  ]
  for (const a of docs) for (const b of docs) {
    const tags = (d: RelatedKnowledgeInput) => new Set((d.tags || []).map(t => t.toLowerCase()).filter(Boolean))
    const shared = [...tags(a)].filter(t => tags(b).has(t))
    const union = new Set([...tags(a), ...tags(b)])
    const vec = (d: RelatedKnowledgeInput) => tokensToVec(tokenize([d.title || d.name, d.description, ...(d.tags || [])].filter(Boolean).join(" ")))
    const cos = cosineSimilarity(vec(a), vec(b))
    const expected = {
      id: b.id || b.name || "", title: b.title || b.name || b.id,
      score: (union.size ? shared.length / union.size * 3 : 0) + (cos >= 0.08 ? cos * 1.5 : 0),
      shared_tags: shared.slice(0, 8),
    }
    assert.deepEqual(scoreRelatedKnowledge(a, b), expected)
  }
})

test("list ranks ties with localeCompare and resolves the first of colliding names/IDs", () => {
  const docs = ["é", "z", "A", "a", "乙", "甲"].map(id => ({ id, title: "等分", tags: ["共同"] }))
  const result = attachRelatedTitles(docs)
  for (const row of result) {
    const ids = docs.map(d => d.id).filter(id => id !== row.id).sort((a,b) => a.localeCompare(b))
    assert.deepEqual(row.related.map(d => d.id), ids.slice(0,3))
  }
  const collision = [{id:"a", name:"alias", title:"cats"}, {id:"alias", title:"dogs"}, {id:"third", title:"cats"}]
  assert.deepEqual(attachRelatedTitles(collision)[1].related, [{id:"third",title:"cats"}])
})

