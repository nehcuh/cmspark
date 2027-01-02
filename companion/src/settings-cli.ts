// Interactive settings CLI for LLM configuration
// Usage: cmspark-agent settings                → interactive mode (web page)
//        cmspark-agent settings --set key=value → non-interactive mode
//        cmspark-agent settings --set-stdin key  → reads value from stdin (one line)
//
// Security: api_key (and other secret-like keys) cannot be set via --set
// because argv is world-readable via `ps`. Use --set-stdin or the
// CMSPARK_API_KEY env var (also CMSPARK_<UPPER_KEY> for other sensitive keys).

import * as readline from "readline"
import { LLM_PROTOCOLS, isLlmProtocol, llmProtocol } from "./llm/protocol"
import { getConfig, saveConfig, getConfigDir, isMaskedApiKey, type LlmConfig } from "./config"

const VALID_KEYS = ["api_key", "base_url", "model_name", "temperature", "context_window", "protocol"]

// Keys that must never appear in argv. They are world-readable via `ps -ef`
// and would leak for the entire process lifetime.
const SENSITIVE_KEYS = new Set(["api_key", "auth_token", "secret", "password", "token"])

function isSensitiveKey(key: string): boolean {
  const lower = key.toLowerCase()
  return SENSITIVE_KEYS.has(lower) || lower.endsWith("_api_key") || lower.includes("secret") || lower.includes("password") || lower.includes("token")
}

function maskApiKey(key: string): string {
  if (!key || key.length <= 8) return key ? "***" : ""
  return key.slice(0, 4) + "..." + key.slice(-4)
}

function validateValue(key: string, value: string): string | null {
  switch (key) {
    case "api_key":
      if (value !== "ollama" && (value.length < 8 || value.length > 4096 || /\s/.test(value) || isMaskedApiKey(value))) return "请提供有效的 API Key"
      return null
    case "protocol":
      return isLlmProtocol(value) ? null : "可用协议 " + LLM_PROTOCOLS.map(p => p.id).join(", ")
    case "base_url":
      try {
        const url = new URL(value)
        if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) return "请输入 HTTP(S) 服务地址"
      } catch {
        return "无效的 URL"
      }
      return null
    case "temperature":
      {
        const n = parseFloat(value)
        if (isNaN(n) || n < 0 || n > 2) return "temperature 应为 0.0 - 2.0 之间的数字"
      }
      return null
    case "context_window":
      {
        const n = parseInt(value, 10)
        if (isNaN(n) || n < 1000 || n > 10000000) return "context_window 应为 1000 - 10000000 之间的整数"
      }
      return null
    case "model_name":
      if (!value.trim()) return "model_name 不能为空"
      return null
    default:
      return null
  }
}

function stageSetting(llm: Partial<LlmConfig>, key: string, value: string): { ok: boolean; error?: string } {
  const validationError = validateValue(key, value)
  if (validationError) return { ok: false, error: validationError }

  if (key === "protocol") {
    llm.protocol = llmProtocol(value)
    if (llm.protocol !== "anthropic") llm.client_header_profile = "none"
  } else if (key === "api_key") {
    llm.api_key = value
  } else if (key === "base_url") {
    llm.base_url = value
  } else if (key === "model_name") {
    llm.model_name = value
  } else if (key === "temperature") {
    llm.temperature = parseFloat(value)
  } else if (key === "context_window") {
    llm.context_window = parseInt(value, 10)
  }

  return { ok: true }
}

export async function runInteractiveSettings(): Promise<void> {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout })

  let config = getConfig()
  console.log("\n=== CMspark LLM 设置 ===\n")
  console.log(`  1. API Key      : ${maskApiKey(config.llm.api_key)}`)
  console.log(`  2. Base URL     : ${config.llm.base_url}`)
  console.log(`  3. Model Name   : ${config.llm.model_name}`)
  console.log(`  4. Temperature  : ${config.llm.temperature}`)
  console.log(`  5. Context Window: ${config.llm.context_window}`)
  console.log(`  0. 退出`)
  console.log("")

  const ask = (prompt: string): Promise<string> =>
    new Promise((resolve) => rl.question(prompt, resolve))

  while (true) {
    const choice = await ask("请选择要修改的配置项 (0-6): ")
    const idx = parseInt(choice.trim(), 10)
    if (idx === 0) break
    if (!Number.isInteger(idx) || idx < 1 || idx > VALID_KEYS.length) {
      console.log("无效选项，请重新输入")
      continue
    }

    const key = VALID_KEYS[idx - 1]
    config = getConfig()
    const current =
      key === "api_key"
        ? maskApiKey(config.llm.api_key)
        : String((config.llm as any)[key])
    const value = await ask(`  当前值: ${current}\n  新值: `)
    const trimmed = value.trim()
    if (!trimmed) {
      console.log("未输入值，取消修改")
      continue
    }

    const patch: Partial<LlmConfig> = {}
    const result = stageSetting(patch, key, trimmed)
    if (result.ok) {
      try { saveConfig({ llm: patch as LlmConfig }, { llmKey: key === "api_key" }) }
      catch (e) { console.error(e instanceof Error ? e.message : "更新失败"); continue }
      console.log(`✅ ${key} 已更新`)
    } else {
      console.log(`❌ 更新失败: ${result.error}`)
    }
  }

  rl.close()
  console.log("\n设置已保存到:", getConfigDir() + "/config.json\n")
}

// Resolve a value for a sensitive key, preferring env var over stdin-supplied.
// Lookup order: CMSPARK_<UPPER_KEY> env var, then provided stdin value.
function resolveSensitiveValue(key: string, stdinValue: string | undefined): { value: string; source: string } | { error: string } {
  const envName = `CMSPARK_${key.toUpperCase()}`
  const envVal = process.env[envName]
  if (typeof envVal === "string" && envVal.length > 0) {
    return { value: envVal, source: `env ${envName}` }
  }
  if (stdinValue !== undefined && stdinValue.length > 0) {
    return { value: stdinValue, source: "stdin" }
  }
  return {
    error: `Refusing to set ${key} from argv (visible in ps). Use --set-stdin ${key} or the ${envName} env var.`,
  }
}

function readStdinLine(): Promise<string> {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: undefined, terminal: false })
    let collected = ""
    rl.on("line", (line) => {
      collected = line
      rl.close()
    })
    rl.on("close", () => resolve(collected.trim()))
    rl.on("end", () => resolve(collected.trim()))
  })
}

/** Validate the whole endpoint + credential transition before a single atomic write. */
function applyBatch(pairs: string[], secure: Array<[string, string]> = []): boolean {
  const pending: Partial<LlmConfig> = {}
  const entries: Array<[string, string]> = []
  for (const pair of pairs) {
    const eq = pair.indexOf("=")
    const key = (eq < 0 ? pair : pair.slice(0, eq)).trim()
    if (isSensitiveKey(key)) {
      console.error(`Refusing to set ${key} from argv (visible in ps). Use --set-stdin ${key} or CMSPARK_${key.toUpperCase()} env var.`)
      process.exit(2)
    }
    if (eq < 0) { console.error("格式错误，应为 key=value"); return false }
    entries.push([key, pair.slice(eq + 1).trim()])
  }
  entries.push(...secure)
  if (!entries.length) { console.error("请指定配置项"); return false }
  for (const [key, value] of entries) {
    if (!VALID_KEYS.includes(key)) { console.error("可用配置项 " + VALID_KEYS.join(", ")); return false }
    const result = stageSetting(pending, key, value)
    if (!result.ok) { console.error(result.error); return false }
  }
  try {
    saveConfig({ llm: pending as LlmConfig }, { llmKey: pending.api_key !== undefined, allowEnvironmentEndpoint: true })
  } catch (error) {
    console.error(error instanceof Error ? error.message : "更新失败")
    return false
  }
  for (const [key] of entries) console.log(`✅ ${key} 已更新`)
  return true
}

export async function runNonInteractiveSettingsCli(argv: string[]): Promise<boolean> {
  const pairs: string[] = []
  const fromStdin: string[] = []
  const secure: Array<[string, string]> = []
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i]
    if (flag.startsWith("--set=")) pairs.push(flag.slice("--set=".length))
    else if (flag === "--set") pairs.push(argv[++i] ?? "")
    else if (flag === "--set-stdin") {
      const key = argv[++i]
      if (!VALID_KEYS.includes(key)) { console.error("无效的 --set-stdin 配置项"); return false }
      fromStdin.push(key)
    } else {
      console.error("仅支持 --set 与 --set-stdin")
      return false
    }
  }
  // Reject secrets in argv before even waiting on stdin.
  for (const pair of pairs) {
    const key = pair.split("=", 1)[0].trim()
    if (isSensitiveKey(key)) return applyBatch([pair])
  }
  for (const key of fromStdin) {
    const env = process.env[`CMSPARK_${key.toUpperCase()}`]
    const resolved = resolveSensitiveValue(key, env || process.stdin.isTTY ? undefined : await readStdinLine())
    if ("error" in resolved) { console.error(resolved.error); return false }
    secure.push([key, resolved.value])
  }
  return applyBatch(pairs, secure)
}

/** Compatibility entry for callers that only pass non-sensitive key=value pairs. */
export function runNonInteractiveSettings(kvPairs: string[]): void {
  applyBatch(kvPairs)
}
