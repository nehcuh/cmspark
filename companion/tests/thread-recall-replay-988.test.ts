import test from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

// Normal chat, same persisted inputs, one controlled recall and the actual next provider turn.
// The stub observes the evidence the model receives. It does not grade a real model's behavior.
test("three delivery failures in MEM0 expose chronological sources on the next chat turn", async t => {
  const dir = mkdtempSync(join(tmpdir(),"cmspark-recall-wire-"))
  const previous = process.env.CMSPARK_DATA_DIR
  process.env.CMSPARK_DATA_DIR = dir
  try {
    const { initDataDir } = await import("../src/config")
    await initDataDir()
    const { seedThreadManagerForTests, createToolExecutor } = await import("../src/server")
    const { OpenAIProvider } = await import("../src/llm/providers/openai")
    const { SkillEngine } = await import("../src/skills/skill-engine")
    const { chatCreate } = await import("../src/llm/adapter")
    const { searchThreadArchive } = await import("../src/threads/thread-recall")
    const corpus = JSON.parse(readFileSync(join(process.cwd(),"tests/fixtures/memory-eval-988/cases.json"),"utf8"))
    const tm = seedThreadManagerForTests(), execute = createToolExecutor({send(){}} as any)
    const book = new Map([["case-432","雁塔"],["case-572","北廊"],["case-559","纸卡"]])
    let keyword = "", result: any, readCount = 0
    t.mock.method(OpenAIProvider.prototype, "streamChat", async function* (p: any) {
      if (p.messages.at(-1).role === "tool") {
        const body = String(p.messages.at(-1).content)
        assert.match(body, /^<untrusted-/)
        result = JSON.parse(body.slice(body.indexOf(">")+1, body.lastIndexOf("</")).trim())
        yield {type:"token",text:"Controlled response."}
      } else {
        const tool = p.tools.find((tool: any)=>tool.function.name === "thread_recall")
        assert.match(tool.function.description,/source_order/)
        readCount++
        yield {type:"tool_call_delta",index:0,id:"owned-recall",name:"thread_recall",arguments:JSON.stringify({query:keyword})}
        yield {type:"done",finish_reason:"tool_calls"}
        return
      }
      yield {type:"done",finish_reason:"stop"}
    })
    for (const [id, query] of book) {
      const card = corpus.find((c: any)=>c.id===id), thread = tm.create("owned replay")
      tm.update(thread.id,{tool_whitelist:["thread_recall"]})
      for (const m of card.messages) tm.addMessage(thread.id,{id:m.id,thread_id:thread.id,role:m.role,content:m.text})
      tm.addMessage(thread.id,{thread_id:thread.id,role:"tool",content:"private-hidden-"+query,
        tool_calls:[{id:"cookie",tool_name:"get_cookies"}] as any})
      keyword = query; result = null
      await chatCreate({threadId:thread.id,message:card.question,skillIds:[],config:{
        api_key:"owned",base_url:"http://127.0.0.1:9/v1",model_name:"owned",context_window:24576,temperature:0.7},
        threadManager:tm,skillEngine:new SkillEngine(),historyStore:{record() {}} as any,
        sendToExtension:()=>{},executeTool:execute})
      assert.equal(result.success,true)
      assert.doesNotMatch(JSON.stringify(result), /private-hidden/)
      const gold = card.messages.at(-1)
      const hit = result.data.hits.find((h:any)=>h.message_id === gold.id)
      assert.ok(hit.excerpt.includes(gold.text) && Number.isInteger(hit.source_order))
      const prior = result.data.hits.find((h:any)=>h.message_id === card.messages[0].id)
      if (prior && prior !== hit) assert.ok(hit.source_order>prior.source_order)
      const opaque = searchThreadArchive(tm.getMessages(thread.id),"get_cookies").hits
      assert.ok(opaque.every(h=>h.role!=="tool" || h.source_order===undefined))
    }
    assert.equal(readCount, 3)
  } finally {
    if (previous === undefined) delete process.env.CMSPARK_DATA_DIR
    else process.env.CMSPARK_DATA_DIR = previous
    rmSync(dir,{recursive:true,force:true})
  }
})
