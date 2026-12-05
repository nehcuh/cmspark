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
  const doc = {id:"a", name:"alias", title:"标题", description:"d", tags:["A","B"]}
  const pair = [doc, { ...doc, id:"b" }]
  run(pair)[0] = 99
  assert.deepEqual(run(pair), [1])
  for (const patch of [{id:"x"}, {name:"x"}, {title:"x"}, {description:"x"}, {tags:["B","A"]}]) {
    run(pair)
    const before = calls
    run([{...doc,...patch}, pair[1]])
    assert.equal(calls,before+1)
  }
  run(pair)
  const prior = calls
  run([...pair].reverse())
  run(pair)
  assert.equal(calls, prior+2)
  for (const oversized of [Array(KNOWLEDGE_SIMILARITY_CACHE_MAX_DOCS+1).fill(doc), [{...doc, description:"x".repeat(KNOWLEDGE_SIMILARITY_CACHE_BYTES)}]]) {
    const before = calls
    run(oversized)
    run(oversized)
    run(pair)
    assert.equal(calls,before+3)
  }
  const big = new KnowledgeSimilarityCache<string>()
  let computed = 0
  for (let i=0;i<2;i++) big.get(pair, () => { computed++; return "z".repeat(KNOWLEDGE_SIMILARITY_CACHE_BYTES) })
  assert.equal(computed,2)
  const titles: RelatedTitleCache = new KnowledgeSimilarityCache()
  const first = attachRelatedTitles(pair, titles)
  first[0].related[0].title = "bad"
  assert.deepEqual(attachRelatedTitles(pair, titles),attachRelatedTitles(pair))
})

test("real list handler keeps projected fields live across edits, explicit refresh and different surfaces", async () => {
  const root = mkdtempSync(join(tmpdir(),"cmspark-knowledge-cache-test-"))
  process.env.CMSPARK_DATA_DIR = root
  const { SkillEngine } = await import("../src/skills/skill-engine")
  const { handleMessage } = await import("../src/message-router")
  const { stampCmsparkSurface } = await import("../src/ws/composer-lease")
  const { buildKnowledgeDistribution, toDistributionChannel } = await import("../src/skills/knowledge-clusters")
  const folder = join(root,"knowledge","global")
  mkdirSync(folder,{recursive:true})
  const write = (i:number, word:string) => {
    const file = join(folder,"doc-"+i+".md")
    writeFileSync(file,["---","name: doc-"+i,"title: 说明"+i,"description: "+word,"tags: ["+word+"]","type: domain_knowledge","---",word.repeat(10)].join("\n"))
    utimesSync(file,1700000000,1700000000)
  }
  for (let i=0;i<20;i++) write(i,i<10?"alpha":"omega")
  const se=new SkillEngine()
  async function frame(surface:string) {
    const msg = {type:"knowledge.list"}
    stampCmsparkSurface(msg,surface)
    return await handleMessage(msg as never,{skillEngine:se} as never,{surface} as never) as any
  }
  try {
    const original=await frame("panel")
    const expected=structuredClone(original)
    original.docs[0].related[0].title="bad"
    original.distribution.groups[0].ids.length=0
    for (let i=0;i<9;i++) assert.deepEqual(await frame("panel"),expected)
    assert.ok(!("distribution" in await frame("tray")))
    const restricted=await frame("summoner")
    assert.ok(!("distribution" in restricted) && !("folders" in restricted))
    assert.ok(restricted.docs.every((doc:object)=>!("related" in doc)))
    const fp=se.computeDiskFingerprint()
    write(0,"omega")
    assert.equal(se.computeDiskFingerprint(),fp)
    assert.deepEqual(await frame("panel"),expected)
    se.refresh()
    const current=await frame("panel")
    const rows=se.listKnowledge().map(d=>({...d,id:d.id||d.name}))
    assert.deepEqual(current.docs,attachRelatedTitles(rows))
    assert.notDeepEqual(current.docs,expected.docs)
    const indexDocs=se.getKnowledgeDocsForOrganize()
    assert.deepEqual(indexDocs.find(d=>d.name==="doc-0")?.tags,["omega"])
    assert.deepEqual(current.distribution,toDistributionChannel(buildKnowledgeDistribution(indexDocs)))
    indexDocs[0].tags.length=0
    assert.notDeepEqual(se.getKnowledgeDocsForOrganize()[0].tags,indexDocs[0].tags)
  } finally {rmSync(root,{recursive:true,force:true})}
})

