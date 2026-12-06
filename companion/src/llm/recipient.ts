import { createHash } from "node:crypto"
import type { LlmConfig, VisionConfig } from "../config"

/**
 * Deterministic locale-independent header key ordering (code-unit comparison).
 * Avoids locale-dependent string sort variance across OS locales when hashing model recipients.
 */
export function sortedExtraHeaderEntries(
  extraHeaders?: Record<string, string> | null,
): Array<[string, string]> {
  return Object.entries(extraHeaders || {}).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
}

/**
 * Authoritative recipient fingerprint for a purpose-scoped LLM route
 * (e.g. OCR text handoff, meeting minutes/assist consent).
 */
export function modelRecipient(purpose: string, model: LlmConfig): string {
  const {
    base_url,
    model_name,
    protocol,
    api_key,
    auth_style,
    client_header_profile,
    claude_code_compat_version,
    anthropic_version,
    extra_headers,
  } = model
  const headers = sortedExtraHeaderEntries(extra_headers)
  return createHash("sha256")
    .update(
      JSON.stringify([
        purpose,
        base_url,
        model_name,
        protocol,
        api_key,
        auth_style,
        client_header_profile,
        claude_code_compat_version,
        anthropic_version,
        headers,
      ]),
    )
    .digest("hex")
}

/**
 * Authoritative private route identity for ephemeral in-memory grant binding
 * (used by `computer/desktop-maximum.ts`). Never crosses the socket.
 */
export function modelRouteIdentity(model: LlmConfig): string {
  const headers = sortedExtraHeaderEntries(model.extra_headers)
  return JSON.stringify([
    model.model_name,
    model.base_url,
    model.protocol ?? "openai",
    model.api_key,
    model.auth_style,
    model.client_header_profile,
    headers,
    model.claude_code_compat_version,
    model.anthropic_version,
  ])
}

/**
 * Authoritative Activity-center vision consent fingerprint. Preserves the
 * existing persisted consent hash tuple while centralizing header sorting and
 * SHA-256 hashing in `llm/recipient.ts`.
 */
export function activityVisionRecipientId(
  mode: string,
  model: VisionConfig,
  effectiveAuth: LlmConfig,
): string {
  const headers =
    effectiveAuth.extra_headers === undefined
      ? undefined
      : Object.fromEntries(sortedExtraHeaderEntries(effectiveAuth.extra_headers))
  return createHash("sha256")
    .update(
      JSON.stringify([
        mode,
        model.base_url,
        model.model_name,
        model.protocol,
        model.api_key,
        effectiveAuth.auth_style,
        effectiveAuth.client_header_profile,
        effectiveAuth.claude_code_compat_version,
        headers,
        effectiveAuth.anthropic_version,
      ]),
    )
    .digest("hex")
}

/** Expose the address without credentials, query parameters, or a fragment. */
export function displayModelEndpoint(address: string): string {
  try {
    const url = new URL(address)
    return url.origin + url.pathname
  } catch { return "" }
}
