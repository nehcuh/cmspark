// Run with one or more Companion log files or log directories. Rows from older
// versions may lack routing and cache fields. Keep them visible as unknown.
import { createReadStream } from "node:fs"
import { readdir, stat } from "node:fs/promises"
import { join, resolve } from "node:path"
import { createInterface } from "node:readline"
import { parseArgs } from "node:util"

async function logFiles(paths) {
  const files = new Set()
  for (const path of paths.map(name => resolve(name))) {
    if ((await stat(path)).isDirectory()) {
      for (const entry of await readdir(path, { withFileTypes: true })) {
        if (entry.isFile() && /^companion-\d{4}-\d{2}-\d{2}(?:\.1)?\.log$/.test(entry.name)) {
          files.add(join(path, entry.name))
        }
      }
    } else {
      files.add(path)
    }
  }
  return files
}

function usageGroup({ kind, round }) {
  if (kind !== "chat") return kind ?? "unknown"
  if (round === 1) return "chat.round_1"
  if (round > 1) return "chat.round_2_plus"
  return "chat.round_unknown"
}

function instant(name, value, fallback) {
  if (value === undefined) return fallback
  if (/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d)$/.test(value)
      && Number.isFinite(Date.parse(value))) return Date.parse(value)
  throw new Error("--" + name + " requires an ISO timestamp with timezone")
}

function percent(part, sum) {
  return sum > 0 ? Number((100 * part / sum).toFixed(2)) : null
}

async function report(paths, options) {
  const from = instant("from", options.from, -Infinity)
  const until = instant("until", options.until, Infinity)
  if (until <= from) throw new Error("--until must be later than --from")
  const groups = new Map()
  const samples = []
  const byGap = options["by-gap"]
  const previous = new Map()
  function aggregate({ ts, route, thread, read, written, input, retry, dimensions }) {
    let gap
    if (byGap) {
      gap = "unknown"
      if (thread && Number.isFinite(ts)) {
        const scope = JSON.stringify([...route.slice(0, 3), thread])
        const last = previous.get(scope)
        previous.set(scope, ts)
        gap = last === undefined ? "first_seen"
          : ts - last <= 300_000 ? "0-5m" : ts - last <= 3600_000 ? "5-60m" : "over_60m"
      }
    }
    if (ts < from) return // Earlier files can establish the first interval.
    const key = JSON.stringify([...route, gap, dimensions])
    let row = groups.get(key)
    if (!row) {
      row = {
        base_host: route[0], protocol: route[1], model: route[2], group: route[3],
        ...(byGap ? { gap } : {}), ...dimensions,
        reported_requests: 0, unknown_requests: 0, hit_requests: 0,
        cached_input_tokens: 0, measured_input_tokens: 0,
        ...(options.details ? { repeated_round_requests: 0, unknown_repeat_requests: 0,
          write_reported_requests: 0, cache_creation_input_tokens: 0 } : {}),
      }
      groups.set(key, row)
    }
    if (options.details && typeof retry !== "boolean") row.unknown_repeat_requests++
    else if (options.details && retry) row.repeated_round_requests++
    if (options.details && Number.isSafeInteger(written) && written >= 0 &&
        Number.isSafeInteger(input) && written <= input &&
        (!Number.isSafeInteger(read) || read >= 0 && read + written <= input)) {
      row.write_reported_requests++
      row.cache_creation_input_tokens += written
    }
    if (!Number.isSafeInteger(read) || !Number.isSafeInteger(input) || read < 0 || input < read) {
      row.unknown_requests++
      return
    }
    row.reported_requests++
    if (read > 0) row.hit_requests++
    row.cached_input_tokens += read
    row.measured_input_tokens += input
  }
  let undated = 0
  let malformed = 0
  for (const file of await logFiles(paths)) {
    const lines = createInterface({ input: createReadStream(file), crlfDelay: Infinity })
    for await (const line of lines) {
      if (!line.trim()) continue
      let event
      try {
        event = JSON.parse(line)
      } catch {
        malformed++
        continue
      }
      if (event?.event !== "llm.usage") continue
      const data = event.data ?? {}
      const route = [data.base_host ?? "unknown", data.protocol ?? "unknown", data.model ?? "unknown", usageGroup(data)]
      const ts = typeof event.ts === "string" ? Date.parse(event.ts) : NaN
      if (!Number.isFinite(ts) && (options.from || options.until)) {
        undated++
        continue
      }
      if (ts >= until) continue
      const sample = { ts, route, read: data.cached_input_tokens, input: data.prompt_tokens,
        written: data.cache_creation_input_tokens, retry: data.repeat_round,
        thread: data.kind === "chat" && typeof data.thread_id === "string" ? data.thread_id : null,
        dimensions: {
          ...(options["by-source"] ? {
            surface: data.surface ?? "unknown", companion_version: data.companion_version ?? "unknown",
          } : {}),
          ...(options["by-setup"] ? { setup_change: data.setup_change ?? "unknown", setup_scope: data.setup_scope ?? "unknown" } : {}),
        },
      }
      if (byGap) samples.push(sample)
      else aggregate(sample)
    }
  }
  if (byGap) {
    // File order and rotation order are arbitrary. Keep only usage fields in memory.
    samples.sort((a, b) => (a.ts || 0) - (b.ts || 0)).forEach(aggregate)
  }
  if (malformed) console.error(`Skipped ${malformed} malformed JSONL line(s).`)
  if (undated) console.error(`Skipped ${undated} undated usage event(s).`)
  return Array.from(groups.keys()).sort().map(key => {
    const row = groups.get(key)
    return { ...row, token_hit_rate_percent: percent(row.cached_input_tokens, row.measured_input_tokens),
      ...(options.details ? {
        request_hit_rate_percent: percent(row.hit_requests, row.reported_requests),
        coverage_percent: percent(row.reported_requests, row.reported_requests + row.unknown_requests),
        uncached_input_tokens: row.measured_input_tokens - row.cached_input_tokens,
      } : {}) }
  })
}

try {
  const { positionals: paths, values } = parseArgs({ allowPositionals: true, options: {
    help: { type: "boolean" }, from: { type: "string" }, until: { type: "string" },
    details: { type: "boolean" }, "by-gap": { type: "boolean" },
    "by-source": { type: "boolean" }, "by-setup": { type: "boolean" },
  } })
  if (!paths.length || values.help) {
    console.log("Usage: node scripts/prompt-cache-report.mjs [--from ISO] [--until ISO] [--details] [--by-gap] [--by-source] [--by-setup] <log file or directory> [...]")
    console.log("Use timestamps with timezone, start inclusive and end exclusive. Gaps compare chat usage events on the same route and thread.")
    process.exitCode = values.help ? 0 : 1
  } else {
    console.log(JSON.stringify(await report(paths, values), null, 2))
  }
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
