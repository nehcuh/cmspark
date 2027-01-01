import test from "node:test"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"

test("reports weighted reads on known rows and separates routes, kinds and legacy logs", t => {
  const dir = mkdtempSync(path.join(tmpdir(), "cmspark-cache-report-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const endpoint = { base_host: "gateway.test", protocol: "anthropic", model: "model-a" }
  const chat = { ...endpoint, kind: "chat", round: 1 }
  function writeLog(name: string, rows: Record<string, unknown>[]) {
    writeFileSync(path.join(dir, name), rows.map(data => JSON.stringify({ event: "llm.usage", data })).join("\r\n"))
  }
  writeLog("companion-2026-11-24.1.log", [
    { ...chat, prompt_tokens: 1000, cached_input_tokens: 900 },
    { ...chat, prompt_tokens: 10, cached_input_tokens: 0 },
    { ...chat, prompt_tokens: 10000 },
    { ...chat, round: 3, prompt_tokens: 22, cached_input_tokens: 0 },
    { kind: "title", model: "model-a", prompt_tokens: 20 },
  ])
  writeLog("companion-2026-11-24.log", [
    { ...chat, protocol: "openai", prompt_tokens: 3, cached_input_tokens: 2 },
    { ...chat, base_host: "other.test", prompt_tokens: 5, cached_input_tokens: 1 },
    { ...chat, model: "model-b", prompt_tokens: 7, cached_input_tokens: 2 },
    { ...endpoint, kind: "fleet_assess", prompt_tokens: 0, cached_input_tokens: 0 },
  ])
  writeLog("unrelated.log", [{ ...chat, prompt_tokens: 1000, cached_input_tokens: 900 }])
  const script = path.join(__dirname, "../../../scripts/prompt-cache-report.mjs")
  const output = execFileSync(process.execPath, [script, dir, path.join(dir, "companion-2026-11-24.log")], { encoding: "utf8" })
  const rows: Array<Record<string, unknown>> = JSON.parse(output)
  assert.equal(rows.length, 7)
  const first = rows.find(row => row.base_host === endpoint.base_host && row.protocol === endpoint.protocol
    && row.model === endpoint.model && row.group === "chat.round_1")
  assert.deepEqual(first, {
    ...endpoint, group: "chat.round_1", reported_requests: 2, unknown_requests: 1, hit_requests: 1,
    cached_input_tokens: 900, measured_input_tokens: 1010, token_hit_rate_percent: 89.11,
  })
  assert.equal(rows.find(row => row.group === "chat.round_2_plus")?.token_hit_rate_percent, 0)
  assert.deepEqual(rows.find(row => row.group === "title"), {
    base_host: "unknown", protocol: "unknown", model: "model-a", group: "title",
    reported_requests: 0, unknown_requests: 1, hit_requests: 0,
    cached_input_tokens: 0, measured_input_tokens: 0, token_hit_rate_percent: null,
  })
  assert.equal(rows.find(row => row.group === "fleet_assess")?.token_hit_rate_percent, null)
})

test("intervals use only prior chat usage on this route and thread, including pre-window rows", t => {
  const dir = mkdtempSync(path.join(tmpdir(), "cmspark-cache-gap-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const script = path.join(__dirname, "../../../scripts/prompt-cache-report.mjs")
  const log = path.join(dir, "usage.log")
  const row = (ts: string, extra: Record<string, unknown> = {}) => JSON.stringify({
    ts: "2026-12-05T" + ts + "Z", event: "llm.usage",
    data: { thread_id: "never-expose", model: "A", kind: "chat", round: 1,
      prompt_tokens: 1000, cached_input_tokens: 300, ...extra },
  })
  writeFileSync(log, [
    row("02:30"), row("01:21"), row("00:15", { surface: "desktop", companion_version: "1.2.3", setup_change: "system", setup_scope: "turn", cache_creation_input_tokens: 125 }), row("00:16", { model: "B" }),
    row("00:20", { kind: "title" }), row("01:15", { cached_input_tokens: 0 }),
    row("00:16", { thread_id: "another" }), row("00:10", { round: 2 }),
    row("01:22", { cached_input_tokens: 1200, repeat_round: true }),
  ].join("\n"))
  const output = execFileSync(process.execPath, [script, "--by-gap", "--details", "--from",
    "2026-12-05T08:15+08:00", "--until", "2026-12-05T02:30Z", log], { encoding: "utf8" })
  assert.ok(!output.includes("never-expose"))
  const rows: Array<Record<string, unknown>> = JSON.parse(output)
  const get = (gap: string) => rows.find(r => r.model === "A" && r.group === "chat.round_1" && r.gap === gap)
  assert.equal(rows.length, 5)
  assert.equal(get("first_seen")?.reported_requests, 1)
  assert.equal(get("0-5m")?.uncached_input_tokens, 700)
  assert.equal(get("0-5m")?.coverage_percent, 50)
  assert.equal(get("0-5m")?.repeated_round_requests, 1)
  assert.equal(get("0-5m")?.unknown_repeat_requests, 1)
  assert.equal(get("5-60m")?.request_hit_rate_percent, 50)
  assert.equal(get("5-60m")?.token_hit_rate_percent, 15)
  assert.equal(rows.find(r => r.model === "B")?.gap, "first_seen")
  assert.equal(rows.find(r => r.group === "title")?.gap, "unknown")
  const run = (...args: string[]) => execFileSync(process.execPath, [script, ...args, log], { stdio: "pipe" })
  const detail: Array<Record<string, unknown>> = JSON.parse(run("--by-source", "--by-setup").toString())
  const native = detail.find(r => r.surface === "desktop")
  assert.equal(native?.companion_version, "1.2.3")
  assert.equal(native?.setup_change, "system")
  assert.equal(native?.setup_scope, "turn")
  const write = JSON.parse(run("--by-setup", "--details").toString()).find((r: any) => r.setup_scope === "turn")
  assert.equal(write.write_reported_requests, 1)
  assert.equal(write.cache_creation_input_tokens, 125)
  assert.equal(native?.reported_requests, 1)
  assert.equal(detail.find(r => r.surface === "unknown")?.setup_change, "unknown")
  assert.throws(() => run("--from=2026-12-05"), /timezone/)
  assert.throws(() => run("--from=2026-12-06T00:00Z", "--until=2026-12-05T00:00Z"), /later/)
})
