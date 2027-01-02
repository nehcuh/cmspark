// Vision pipeline — local vision model integration for screenshot/image analysis

import { createProvider, type CompleteParams } from "./provider"
import type { LlmConfig, VisionConfig } from "../config"
import { resolveVisionLlmConfig } from "./vision-config"
export { normalizeVisionBaseUrl, resolveVisionLlmConfig } from "./vision-config"
import * as crypto from "crypto"
import { logger } from "../logger"
import { sniffRasterImage } from "./image-sniff"
import { shouldBlockVisionRequest } from "./vision-reuse-inherit"
import { reasoningSupport, reasoningWireEffort, type ReasoningEffort } from "./reasoning-effort"
import { formatProbeHttpError } from "./connection-test"

const DEFAULT_VISION_PROMPT =
  "You are a browser screenshot analyzer. Describe what you see in this image in detail. Include: " +
  "1) The overall page layout and purpose, " +
  "2) Visible text content and headings, " +
  "3) Interactive elements like buttons, links, and forms, " +
  "4) Any error messages or alerts, " +
  "5) The current state of any visible data or content. " +
  "Be precise and factual. Respond in the same language as the visible content."

const MAX_IMAGE_SIZE_BYTES = 20 * 1024 * 1024 // 20MB
const MAX_CACHE_SIZE = 50

export interface VisionResult {
  description: string
  cached: boolean
  model_used: string
  latency_ms: number
  finish_reason?: string | null
  attempted_model?: string
  error?: string
}

export class VisionOutputError extends Error {
  constructor(readonly code: "empty" | "reasoning_only" | "truncated" | "timeout") {
    super({ empty: "Vision model returned no description", reasoning_only: "Vision model returned reasoning without a description", truncated: "Vision model exhausted its output token budget", timeout: "Vision request timed out" }[code])
  }
}

export class VisionRequestError extends Error {
  constructor(readonly reason: string, readonly attemptedModel?: string, readonly latencyMs = 0, detail = reason) {
    super(`Vision analysis failed: ${detail}`)
  }
}

interface VisionAnalysisOptions {
  requireComplete?: boolean
  disableReasoning?: boolean
  temperature?: number
  /** When true, omit temperature on wire when `temperature` is undefined instead of using 0.3. */
  omitDefaultTemperature?: boolean
  /** Explicit reasoning effort ("model_default" omits reasoning params on wire). */
  reasoningEffort?: ReasoningEffort | "model_default"
  /** Verified wire parameter encoding for local/custom reasoning effort. */
  reasoningWireOverride?: CompleteParams["reasoningWireOverride"]
  /** Bind the user's click to one transport snapshot through both asynchronous endpoint checks. */
  consent?: { main: LlmConfig; current(): boolean }
}

function checkVisionConsent(options?: VisionAnalysisOptions): void {
  if (options?.consent && !options.consent.current()) throw new VisionRequestError("图像处理目标或授权已变化，请重新确认")
}

interface CacheEntry {
  description: string
  model_used: string
  timestamp: number
}

// LRU cache keyed by SHA-256 of endpoint + model + base64 data — the same
// image described by two different endpoints/models must never share an entry
// (the native track and the vision track both call analyzeImage).
const cache = new Map<string, CacheEntry>()

// Dedup map for concurrent requests
const inflight = new Map<string, Promise<VisionResult>>()

function hashBase64(base64: string): string {
  return crypto.createHash("sha256").update(base64).digest("hex")
}

function getCached(key: string, ttlSeconds: number): CacheEntry | null {
  const entry = cache.get(key)
  if (!entry) return null
  if (Date.now() - entry.timestamp > ttlSeconds * 1000) {
    cache.delete(key)
    return null
  }
  // Move to end (LRU refresh)
  cache.delete(key)
  cache.set(key, entry)
  return entry
}

function setCache(key: string, description: string, modelUsed: string): void {
  cache.set(key, { description, model_used: modelUsed, timestamp: Date.now() })
  // Evict oldest entries if over limit
  while (cache.size > MAX_CACHE_SIZE) {
    const firstKey = cache.keys().next().value
    if (firstKey !== undefined) cache.delete(firstKey)
  }
}

export interface ImageInput {
  base64: string
  width: number
  height: number
  url: string
  title: string
}

/** Omit `NxNpx` when either edge is missing/zero — never interpolate 0x0. */
export function formatVisionFallbackDims(width?: number, height?: number): string {
  if (typeof width === "number" && typeof height === "number" && width > 0 && height > 0) {
    return `, ${width}x${height}px`
  }
  return ""
}

/** Subject line for vision fallback. Omit empty `(url)` and `0x0px`. */
export function formatVisionFallbackSubject(title: string, url: string, width?: number, height?: number): string {
  const loc = url ? ` (${url})` : ""
  return `Screenshot of "${title}"${loc}${formatVisionFallbackDims(width, height)}`
}

/**
 * Build the vision data URL from sniffed magic bytes only.
 * Returns null when the payload is not PNG/JPEG/GIF/WebP — never wrap
 * SVG/HTML/unknown as jpeg, never trust a declared mime.
 */
export function visionImageDataUrl(image: { base64: string }): string | null {
  let sniffed: ReturnType<typeof sniffRasterImage> = null
  try {
    sniffed = sniffRasterImage(Buffer.from(image.base64, "base64"))
  } catch {
    sniffed = null
  }
  if (!sniffed) return null
  return `data:${sniffed};base64,${image.base64}`
}

export async function probeVisionConnection(config: VisionConfig): Promise<void> {
  await analyzeImage({ base64: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", width: 1, height: 1, title: "connection probe", url: "" },
    { ...config, fallback: "error", cache_ttl_seconds: 0, max_tokens: 32 }, "Briefly describe this image.")
}

export async function analyzeImage(
  image: ImageInput,
  config: VisionConfig,
  customPrompt?: string,
  signal?: AbortSignal,
  options?: VisionAnalysisOptions,
): Promise<VisionResult> {
  // Scope the image hash to endpoint + model so two models (or the native
  // track vs the vision track) never share a cached description — and
  // model_used on a cache hit names the model that actually produced it.
  checkVisionConsent(options)
  const providerConfig = resolveVisionLlmConfig(config, options?.consent?.main)
  providerConfig.temperature = options?.temperature ?? providerConfig.temperature
  const key = hashBase64(JSON.stringify([providerConfig, customPrompt || config.prompt || DEFAULT_VISION_PROMPT, config.max_tokens,
    options?.requireComplete, options?.disableReasoning, options?.omitDefaultTemperature, options?.reasoningEffort, options?.reasoningWireOverride, !!options?.consent, image.base64]))

  // Check cache
  const cached = config.cache_ttl_seconds > 0 ? getCached(key, config.cache_ttl_seconds) : null
  if (cached) {
    return { description: cached.description, cached: true, model_used: cached.model_used, latency_ms: 0 }
  }

  // Check dedup — if same image is already being analyzed, wait for it
  const existing = inflight.get(key)
  if (existing) return existing

  // Check image size
  const decodedSize = Math.ceil(image.base64.length * 0.75)
  if (decodedSize > MAX_IMAGE_SIZE_BYTES) {
    logger.warn("vision.image_too_large", { size_mb: Math.round(decodedSize / 1024 / 1024) })
    return buildFallback(image, config, "Image too large for local model")
  }

  const promise = doAnalyze(image, config, providerConfig, key, customPrompt, signal, options)
  // Each consent-bound caller owns its own final permission check and abort signal.
  if (options?.consent) return promise
  inflight.set(key, promise)

  try {
    return await promise
  } finally {
    inflight.delete(key)
  }
}

async function doAnalyze(
  image: ImageInput,
  config: VisionConfig,
  providerConfig: LlmConfig,
  cacheKey: string,
  customPrompt?: string,
  signal?: AbortSignal,
  options?: VisionAnalysisOptions,
): Promise<VisionResult> {
  const startTime = Date.now()
  let timeout: AbortSignal | undefined
  let attemptedModel: string | undefined

  try {
    const apiKey = config.api_key || "ollama"
    // Multi-adversarial S-V2/S-V9: never POST image bytes to non-loopback with placeholder key
    const gate = shouldBlockVisionRequest({ baseUrl: config.base_url, apiKey })
    if (gate.block) {
      logger.warn("vision.blocked_placeholder_key", {
        base_url: config.base_url,
        reason: gate.reason,
      })
      return buildFallback(image, config, gate.reason || "Vision key missing for remote endpoint")
    }

    const { assertLlmEndpointAllowedAsync } = await import("../security")
    const blocked = await assertLlmEndpointAllowedAsync(providerConfig.base_url)
    if (blocked) {
      logger.warn("vision.blocked_llm_endpoint", {
        base_url: config.base_url,
        reason: blocked,
      })
      return buildFallback(image, config, blocked)
    }

    const prompt = customPrompt || config.prompt || DEFAULT_VISION_PROMPT
    const dataUrl = visionImageDataUrl(image)
    if (!dataUrl) {
      return buildFallback(image, config, "Image is not a recognized raster")
    }

    timeout = AbortSignal.timeout(config.timeout_ms)
    const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout
    const support = reasoningSupport(providerConfig.protocol, providerConfig.base_url, config.model_name)
    const explicitReasoning = options?.reasoningEffort !== undefined
    const disableReasoning = options?.disableReasoning || reasoningWireEffort(support, "none") === "none"
    const reasoningEffort = explicitReasoning
      ? (options.reasoningEffort === "model_default" ? undefined : options.reasoningEffort)
      : (disableReasoning ? "none" : undefined)
    const response = await createProvider(providerConfig).complete({
      model: config.model_name,
      messages: [{ role: "user", content: [
        { type: "image_url", image_url: { url: dataUrl } },
        { type: "text", text: prompt },
      ] }],
      max_tokens: config.max_tokens,
      reasoning_effort: reasoningEffort,
      omitDefaultReasoning: explicitReasoning,
      reasoningWireOverride: options?.reasoningWireOverride,
      temperature: options?.omitDefaultTemperature ? options.temperature : providerConfig.temperature,
      omitDefaultTemperature: options?.omitDefaultTemperature,
      timeoutMs: config.timeout_ms,
      signal: requestSignal,
      rejectRedirects: !!options?.consent,
      beforeSend: () => {
        requestSignal.throwIfAborted()
        checkVisionConsent(options)
        attemptedModel = config.model_name
      },
    })
    const description = response.content.trim()
    const latencyMs = Date.now() - startTime

    if ((options?.requireComplete || !description) && ["length", "max_tokens", "max_output_tokens"].includes(response.finish_reason ?? "")) {
      throw new VisionOutputError("truncated")
    }
    if (!description) {
      logger.warn("vision.empty_response", { model: config.model_name,  })
      throw new VisionOutputError(response.reasoning?.trim() || response.usage?.reasoning_tokens ? "reasoning_only" : "empty")
    }

    if (config.cache_ttl_seconds > 0) setCache(cacheKey, description, config.model_name)
    logger.info("vision.analyzed", { model: config.model_name, latency_ms: latencyMs, cached: false })

    return { description, cached: false, model_used: config.model_name, latency_ms: latencyMs, finish_reason: response.finish_reason }
  } catch (err: any) {
    if (err instanceof VisionRequestError) throw err
    if (options?.requireComplete && err instanceof VisionOutputError) throw err
    if (options?.requireComplete && timeout?.aborted && !signal?.aborted) throw new VisionOutputError("timeout")
    const latencyMs = Date.now() - startTime
    logger.warn("vision.analysis_failed", {
      // Gateway error bodies can echo the submitted image, prompt or recognized text.
      status: Number.isInteger(err.status) ? err.status : undefined,
      model: config.model_name,
      latency_ms: latencyMs,
    })
    const reason = err instanceof VisionOutputError ? err.message : Number.isInteger(err.status)
      ? formatProbeHttpError(err.status, config.protocol ?? "openai")
      : "图像请求失败，请核对服务连接、协议和模型名称"
    return buildFallback(image, config, err.message, attemptedModel, latencyMs, reason)
  }
}

/** Cap server-controlled text that lands in the transcript / main-model context. */
const MAX_SERVER_ERROR_CHARS = 300

/**
 * Best-effort human message from a non-standard 2xx error body.
 * LM Studio double-encodes engine errors, e.g.
 * `{"error":"Engine protocol predict request returned 400: {\"error\":{\"message\":\"…\"}}"}`.
 */
export function extractServerErrorMessage(err: unknown): string | undefined {
  const raw = extractRawServerError(err)
  if (!raw) return undefined
  return raw.length > MAX_SERVER_ERROR_CHARS
    ? `${raw.slice(0, MAX_SERVER_ERROR_CHARS)}…`
    : raw
}

function extractRawServerError(err: unknown): string | undefined {
  if (!err) return undefined
  if (typeof err !== "string") {
    const msg = (err as { message?: unknown })?.message
    return typeof msg === "string" && msg ? msg : undefined
  }
  const jsonPart = err.match(/\{[\s\S]*\}/)
  if (jsonPart) {
    try {
      const inner = JSON.parse(jsonPart[0]) as { error?: { message?: unknown } | string }
      // Flat shape: {"error":"plain message"}.
      if (typeof inner?.error === "string" && inner.error) return inner.error
      const msg = (inner?.error as { message?: unknown } | undefined)?.message
      if (typeof msg === "string" && msg) return msg
    } catch {
      /* fall through to the raw string */
    }
  }
  return err
}

function buildFallback(image: ImageInput, config: VisionConfig, error: string, attemptedModel?: string, latencyMs = 0, reason = error): VisionResult {
  if (config.fallback === "error") {
    throw new VisionRequestError(reason, attemptedModel, latencyMs, error)
  }

  const subject = formatVisionFallbackSubject(image.title, image.url, image.width, image.height)
  if (config.fallback === "passthrough") {
    // Return minimal metadata — caller will keep original base64
    return {
      description: `${subject}. Vision unavailable: ${error}`,
      cached: false,
      model_used: "none",
      latency_ms: latencyMs, error: reason, attempted_model: attemptedModel,
    }
  }

  // Default: metadata fallback
  return {
    description: `${subject}. Vision model unavailable: ${error}`,
    cached: false,
    model_used: "none",
    latency_ms: latencyMs, error: reason, attempted_model: attemptedModel,
  }
}
