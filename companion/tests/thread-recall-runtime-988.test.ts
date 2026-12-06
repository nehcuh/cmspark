import test from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

test("chat's normal local tool executor binds scope, reports partial coverage, and honors the whitelist", async () => {
  const root = mkdtempSync(join(tmpdir(), "cmspark-recall-988-"))
  const previous = process.env.CMSPARK_DATA_DIR
  process.env.CMSPARK_DATA_DIR = root
  try {
    const { seedThreadManagerForTests, createToolExecutor } = await import("../src/server")
    const tm = seedThreadManagerForTests()
    const mine = tm.create("owned chat"), other = tm.create("other chat")
    const empty = tm.create("empty archive")
    const archiveRead = createToolExecutor({ send() {} } as any)
    const readEmpty = () => archiveRead("owned-read", "thread_recall", { __thread_id: empty.id, query: "local marker" })
    assert.deepEqual((await readEmpty()).data.hits, [])
    writeFileSync(join(root, "threads", empty.id + ".json"), "{invalid")
    const unavailable = await readEmpty()
    assert.equal(unavailable.success, false)
    assert.equal(unavailable.error, "Source thread history unavailable")
    assert.equal(unavailable.data?.hits, undefined)
    tm.addMessage(other.id, { role: "user", thread_id: other.id, content: "[foreign] CEDAR ONLY IN ANOTHER THREAD" })
    tm.addMessage(mine.id, { role: "user", thread_id: mine.id, content: "x".repeat(4600) + " CEDAR 更正为周一。" })
    const execute = createToolExecutor({ send() {} } as any)
    const query = (q: string) => execute("owned-recall", "thread_recall", { __thread_id: mine.id, thread_id: other.id, query: q })
    const result = await query("CEDAR")
    assert.equal(result.success, true)
    assert.equal(result.data.thread_id, mine.id)
    assert.equal(result.data.scan_limited, false)
    assert.equal(result.data.hits.length, 1)
    assert.match(result.data.hits[0].excerpt, /CEDAR 更正为周一/)
    assert.doesNotMatch(JSON.stringify(result.data.hits), /foreign/)
    assert.equal((await query(" ")).data.error_code, "READ_QUERY_INPUT_INVALID")
    assert.equal((await query("a".repeat(201))).data.error_code, "READ_QUERY_INPUT_INVALID")
    tm.addMessage(mine.id, { role: "user", thread_id: mine.id, content: "x".repeat(18000) })
    assert.equal((await query("unseen")).data.scan_limited, true)
    tm.update(mine.id, { tool_whitelist: ["list_tabs"] })
    const denied = await query("CEDAR")
    assert.equal(denied.success, false)
    assert.doesNotMatch(JSON.stringify(denied), /更正为周一/)
  } finally {
    if (previous === undefined) delete process.env.CMSPARK_DATA_DIR
    else process.env.CMSPARK_DATA_DIR = previous
    rmSync(root, { recursive: true, force: true })
  }
})
