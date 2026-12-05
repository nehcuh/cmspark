import test from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, mkdirSync, writeFileSync, utimesSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { attachRelatedTitles, KnowledgeSimilarityCache, KNOWLEDGE_SIMILARITY_CACHE_MAX_DOCS, KNOWLEDGE_SIMILARITY_CACHE_BYTES, type RelatedTitleCache } from "../src/skills/knowledge-related"

test("one cache entry, ordered input fields, bounded key and result, detached output", () => {
  const cache = new KnowledgeSimilarityCache<number[]>()
  let calls = 0
  const run = (docs: Parameters<typeof cache.get>[0]) => cache.get(docs, () => [++calls])
  const doc = { id: "a", name: "alias", title: "标题", description: "d", tags: ["A", "B"] }
  const pair = [doc, { ...doc, id: "b" }]
  run(pair)[0] = 99
  assert.deepEqual(run(pair), [1])
  for (const patch of [{ id: "x" }, { name: "x" }, { title: "x" }, { description: "x" }, { tags: ["B", "A"] }]) {
    run(pair)
    const before = calls
    run([{ ...doc, ...patch }, pair[1]])
    assert.equal(calls, before + 1)
  }
  run(pair)
  const prior = calls
  run([...pair].reverse())
  run(pair)
  assert.equal(calls, prior + 2)
  for (const oversized of [Array(KNOWLEDGE_SIMILARITY_CACHE_MAX_DOCS + 1).fill(doc), [{ ...doc, description: "x".repeat(KNOWLEDGE_SIMILARITY_CACHE_BYTES) }]]) {
    const before = calls
    run(oversized)
    run(oversized)
    run(pair)
    assert.equal(calls, before + 3)
  }
  // Legacy YAML can supply non-string tags. Lossy JSON keys must not replay another score.
  const legacy = new KnowledgeSimilarityCache<string>()
  for (const value of [NaN, null]) {
    const rows = [{ id: "legacy", tags: [value] }] as unknown as Parameters<typeof legacy.get>[0]
    assert.equal(legacy.get(rows, () => String(value)), String(value))
  }
  const big = new KnowledgeSimilarityCache<string>()
  let computed = 0
  for (let i = 0; i < 2; i++) big.get(pair, () => { computed++; return "z".repeat(KNOWLEDGE_SIMILARITY_CACHE_BYTES) })
  assert.equal(computed, 2)
  const titles: RelatedTitleCache = new KnowledgeSimilarityCache()
  const first = attachRelatedTitles(pair, titles)
  first[0].related[0].title = "bad"
  assert.deepEqual(attachRelatedTitles(pair, titles), attachRelatedTitles(pair))
})

test("real list handler keeps projected fields live across edits, explicit refresh and different surfaces", async () => {
  const root = mkdtempSync(join(tmpdir(), "cmspark-knowledge-cache-test-"))
  process.env.CMSPARK_DATA_DIR = root
  const { SkillEngine } = await import("../src/skills/skill-engine")
  const { handleMessage } = await import("../src/message-router")
  const { stampCmsparkSurface } = await import("../src/ws/composer-lease")
  const { buildKnowledgeDistribution, toDistributionChannel } = await import("../src/skills/knowledge-clusters")
  const folder = join(root, "knowledge", "global")
  mkdirSync(folder, { recursive: true })
  const write = (i: number, word: string) => {
    const file = join(folder, "doc-" + i + ".md")
    writeFileSync(file, ["---", "name: doc-" + i, "title: 说明" + i, "description: " + word, "tags: [" + word + "]", "type: domain_knowledge", "---", word.repeat(10)].join("\n"))
    utimesSync(file, 1700000000, 1700000000)
  }
  for (let i = 0; i < 20; i++) write(i, i < 10 ? "alpha" : "omega")
  const se = new SkillEngine()
  let recommendationBuilds = 0
  const getTitles = se.relatedTitleCache.get.bind(se.relatedTitleCache)
  se.relatedTitleCache.get = (rows, compute) => getTitles(rows, () => {
    recommendationBuilds++
    return compute()
  })
  // Count reads of the actual cluster vectors without changing their values or snapshot identity.
  se.getKnowledgeDocsForOrganize()
  const index = (se as unknown as { knowledgeIndex: import("../src/skills/knowledge-clusters").KnowledgeIndexFile }).knowledgeIndex
  let vectorReads = 0
  for (const doc of index.docs) {
    const vec = doc.vec
    Object.defineProperty(doc, "vec", { configurable: true, enumerable: true, get() { vectorReads++; return vec } })
  }
  async function frame(surface: string) {
    const msg = { type: "knowledge.list" }
    stampCmsparkSurface(msg, surface)
    return await handleMessage(msg as never, { skillEngine: se } as never, { surface } as never) as any
  }
  try {
    const original = await frame("panel")
    const expected = structuredClone(original)
    const readsAfterFill = vectorReads
    assert.ok(readsAfterFill > 0)
    assert.equal(recommendationBuilds, 1)
    original.docs[0].related[0].title = "bad"
    original.distribution.groups[0].ids.length = 0
    for (let i = 0; i < 9; i++) assert.deepEqual(await frame("panel"), expected)
    assert.equal(vectorReads, readsAfterFill)
    assert.equal(recommendationBuilds, 1)
    assert.ok(!("distribution" in await frame("tray")))
    const restricted = await frame("summoner")
    assert.ok(!("distribution" in restricted) && !("folders" in restricted))
    assert.ok(restricted.docs.every((doc: object) => !("related" in doc)))
    const fp = se.computeDiskFingerprint()
    write(0, "omega")
    assert.equal(se.computeDiskFingerprint(), fp)
    assert.deepEqual(await frame("panel"), expected)
    se.refresh()
    const current = await frame("panel")
    assert.equal(recommendationBuilds, 2)
    const rows = se.listKnowledge().map(d => ({ ...d, id: d.id || d.name }))
    assert.deepEqual(current.docs, attachRelatedTitles(rows))
    assert.notDeepEqual(current.docs, expected.docs)
    const indexDocs = se.getKnowledgeDocsForOrganize()
    assert.deepEqual(indexDocs.find(d => d.name === "doc-0")?.tags, ["omega"])
    assert.deepEqual(current.distribution, toDistributionChannel(buildKnowledgeDistribution(indexDocs)))
    indexDocs[0].tags.length = 0
    assert.notDeepEqual(se.getKnowledgeDocsForOrganize()[0].tags, indexDocs[0].tags)
  } finally { rmSync(root, { recursive: true, force: true }) }
})


// The selected set is chosen after applying the graph's cap and title/id ordering.
test("only graph edges are reused across labels, locks, corpus thresholds and edits", async () => {
  const { buildKnowledgeGraph } = await import("../src/skills/knowledge-graph")
  type Edge = import("../src/skills/knowledge-graph").KnowledgeGraphEdge
  type Doc = import("../src/skills/knowledge-clusters").KnowledgeIndexDoc
  let builds = 0
  class CountingEdges extends KnowledgeSimilarityCache<Edge[]> {
    override get(docs: Doc[], compute: () => Edge[]): Edge[] {
      return super.get(docs, () => { builds++; return compute() })
    }
  }
  const cache = new CountingEdges()
  const doc = (i: number): Doc => ({
    id: "id-" + i, name: "name-" + i, title: "T" + String(i).padStart(3, "0"),
    tags: ["shared", "tag" + i % 3], description: "sample", folder: "", bucket: "global", vec: { shared: 1 },
  })
  const rows = Array.from({ length: 201 }, (_, i) => doc(i))
  function check(n: number, opts?: Parameters<typeof buildKnowledgeGraph>[2]) {
    const subset = rows.slice(0, n)
    const display = { "c:id-0": { name: "人工标签" } }
    const frame = buildKnowledgeGraph(subset, display, { ...opts, edgeCache: cache })
    assert.deepEqual(frame, buildKnowledgeGraph(subset, display, opts))
    return frame
  }
  const first = check(19)
  first.edges[0].score = -1
  for (let i = 0; i < 9; i++) check(19)
  const llm = { groups: [{ ids: ["id-0", "id-1"], name: "整理" }], relations: [{ a: "id-0", b: "id-1", reason: "凭据", confidence: 0.7 }] }
  check(19, { llm, lock: { groups: [{ ids: ["id-1", "id-2"], name: "锁定" }] } })
  assert.equal(builds, 1)
  check(20)
  check(20, { llmLabels: true })
  assert.equal(builds, 2)
  check(200)
  assert.equal(builds, 3)
  // 201st title sorts after the cap: only the status/truncated fields change.
  const truncated = check(201)
  assert.ok(truncated.truncated)
  assert.equal(builds, 3)
  rows[200].title = "A enters cap"
  check(201)
  assert.equal(builds, 4)
  rows[0].description = "different score input"
  check(201)
  assert.equal(builds, 5)
  rows[0].folder = "current-folder"
  rows[0].vec = { changed: 1 }
  check(201)
  assert.equal(builds, 5)
})


test("first panel list and graph use the same Markdown after an offline edit with preserved stat metadata", async t => {
  const previous = process.env.CMSPARK_DATA_DIR
  const root = mkdtempSync(join(tmpdir(), "cmspark-knowledge-restart-"))
  process.env.CMSPARK_DATA_DIR = root
  t.after(() => {
    if (previous === undefined) delete process.env.CMSPARK_DATA_DIR
    else process.env.CMSPARK_DATA_DIR = previous
    rmSync(root, { recursive: true, force: true })
  })
  const { SkillEngine } = await import("../src/skills/skill-engine")
  const { handleMessage } = await import("../src/message-router")
  const { stampCmsparkSurface } = await import("../src/ws/composer-lease")
  const { knowledgeIndexPath } = await import("../src/skills/knowledge-clusters")
  const dir = join(root, "knowledge", "global")
  mkdirSync(dir, { recursive: true })
  function write(i: number, term: string) {
    const file = join(dir, `doc-${i}.md`)
    writeFileSync(file, [`---`, `name: doc-${i}`, `title: ${term} ${i}`, `tags: [${term}]`, "type: domain_knowledge", "---", term.repeat(15)].join("\n"))
    utimesSync(file, 1700000000, 1700000000)
  }
  async function panel(se: InstanceType<typeof SkillEngine>, type: string) {
    const request = { type }
    stampCmsparkSurface(request, "panel")
    return await handleMessage(request as never, { skillEngine: se } as never, { surface: "panel" } as never) as any
  }
  const engine = () => {
    const se = new SkillEngine()
    t.after(() => clearTimeout((se as any).knowledgeIndexTimer))
    return se
  }
  for (let i = 0; i < 20; i++) write(i, i < 10 ? "alpha" : "omega")
  const initial = engine()
  assert.equal((await panel(initial, "knowledge.graph")).nodes.find((d: any) => d.id === "doc-0").title, "alpha 0")
  const before = initial.computeDiskFingerprint()
  write(0, "omega")
  for (const persisted of [true, false]) {
    if (!persisted) rmSync(knowledgeIndexPath())
    const se = engine()
    assert.equal(se.computeDiskFingerprint(), before)
    const list = await panel(se, "knowledge.list")
    const graph = await panel(se, "knowledge.graph")
    assert.equal(list.docs.find((d: any) => d.name === "doc-0").title, "omega 0")
    assert.equal(graph.nodes.find((d: any) => d.id === "doc-0").title, "omega 0")
    assert.deepEqual(list, await panel(se, "knowledge.list"))
    assert.deepEqual(graph, await panel(se, "knowledge.graph"))
    // A subsequent restart has a valid persistent snapshot. Its debounce must not
    // rebuild that unchanged snapshot and discard the newly warmed distribution.
    const unchanged = engine()
    assert.equal((unchanged as any).knowledgeIndexTimer, null)
    assert.deepEqual(await panel(unchanged, "knowledge.list"), list)
  }
})

test("legacy scalar tags survive a real panel list alone and alongside another Markdown file", async t => {
  const previous = process.env.CMSPARK_DATA_DIR
  const root = mkdtempSync(join(tmpdir(), "cmspark-knowledge-scalar-"))
  process.env.CMSPARK_DATA_DIR = root
  t.after(() => {
    if (previous === undefined) delete process.env.CMSPARK_DATA_DIR
    else process.env.CMSPARK_DATA_DIR = previous
    rmSync(root, { recursive: true, force: true })
  })
  const { SkillEngine } = await import("../src/skills/skill-engine")
  const { handleMessage } = await import("../src/message-router")
  const { stampCmsparkSurface } = await import("../src/ws/composer-lease")
  const dir = join(root, "knowledge", "global")
  mkdirSync(dir, { recursive: true })
  const write = (name: string, tags: string) => writeFileSync(join(dir, name + ".md"), [
    "---", "name: " + name, "title: shared title", "tags: " + tags, "type: domain_knowledge", "---", "sample",
  ].join("\n"))
  write("legacy", "17")
  const se = new SkillEngine()
  t.after(() => clearTimeout((se as any).knowledgeIndexTimer))
  for (const extra of [false, true]) {
    if (extra) write("normal", "[shared]")
    const msg = { type: "knowledge.list" }
    stampCmsparkSurface(msg, "panel")
    const result = await handleMessage(msg as never, { skillEngine: se } as never, { surface: "panel" } as never) as any
    const old = result.docs.find((d: any) => d.name === "legacy")
    assert.equal(old.tags, 17)
    assert.deepEqual(old.related.map((r: any) => r.id), extra ? ["normal"] : [])
  }
})
