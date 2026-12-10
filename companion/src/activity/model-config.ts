import { createHash } from 'node:crypto'
import { activityVisionRecipientId, displayModelEndpoint, modelRecipient } from '../llm/recipient'
import { getConfig, type CompanionConfig, type VisionConfig } from '../config'
import type { ActivityConfig } from './types'
import { resolveVisionLlmConfig } from '../llm/vision-config'
import { visionConfigForAnalyze } from '../llm/likely-multimodal'

/**
 * Activity screenshots-to-todo need room for a full, long chat capture. The
 * generic vision default (often a legacy 1024) must not squeeze candidates into
 * a truncation. Explicit `image_output_tokens` still wins, and provider hard
 * caps remain in the adapters.
 */
export const ACTIVITY_IMAGE_OUTPUT_TOKENS_DEFAULT = 8000

export interface ActivityModelTarget { id: string; label: string; unavailable?: string; receiver: string }

export function activityModelTarget(config: ActivityConfig, snapshot?: CompanionConfig): ActivityModelTarget {
  const mode = config.extraction_mode || 'ocr'
  const app = snapshot ?? getConfig()
  // OCR keeps its historical mode-level id, but the strict receiver is the
  // current main model: a queued job must not follow a changed endpoint.
  if (mode === 'ocr') return { id: 'ocr', label: 'OCR 文本 → 主对话模型', receiver: modelRecipient('ocr', app.llm) }
  if (mode === 'qwen') {
    const variant = app.computer?.modelVariant || '2b'
    const id = createHash('sha256').update(JSON.stringify([mode, variant, app.computer?.modelRootDir, app.computer?.pythonMode, app.computer?.pythonPath])).digest('hex')
    return { id, label: `本机 Qwen3-VL ${variant} · 内容不离机`, receiver: id }
  }
  const model = activityVisionConfig(config, app)
  // Include effective gateway auth in the binding without exposing it to the renderer.
  const auth = resolveVisionLlmConfig(model, app.llm)
  const id = activityVisionRecipientId(mode, model, auth)
  const unavailable = !model.enabled ? '请先在「看图与截图」开启截图视觉分析' :
    !model.base_url || !model.model_name ? '请先填写所选图像模型的服务地址和模型名称' : undefined
  if (unavailable) return { id, label: unavailable, unavailable, receiver: id }
  const endpoint = displayModelEndpoint(auth.base_url) || '未配置端点'
  return { id, receiver: id, label: `${mode === 'dedicated' ? '专用图像模型' : '复用视觉配置'} · ${endpoint} · ${model.model_name} · ${model.protocol || 'openai'}` }
}

function consentMatches(config: ActivityConfig, consent: string | undefined, snapshot?: CompanionConfig): boolean {
  const target = activityModelTarget(config, snapshot)
  return !target.unavailable && consent === target.id
}

export function hasActivityTitleConsent(config: ActivityConfig, snapshot?: CompanionConfig): boolean {
  return config.title_ai_enabled === true && (config.extraction_mode === 'vision' || config.extraction_mode === 'dedicated') &&
    consentMatches(config, config.title_ai_consent, snapshot)
}

export function hasActivityImageConsent(config: ActivityConfig, snapshot?: CompanionConfig): boolean {
  return config.extraction_mode !== undefined && config.extraction_mode !== 'ocr' &&
    config.image_ai_enabled === true && consentMatches(config, config.image_ai_consent, snapshot)
}

// Persist only a fingerprint. A queued OCR job must not follow a changed main endpoint.
export function recognitionTarget(config: ActivityConfig): string {
  return activityModelTarget(config).receiver
}

export function activityVisionConfig(config: ActivityConfig, app = getConfig(), fallbackMaxTokens?: number): VisionConfig {
  const dedicated = config.extraction_mode === 'dedicated'
  const model = dedicated ? config.dedicated_vision : visionConfigForAnalyze(app.llm, app.vision)
  // The purpose fallback (screenshot -> todo) is deliberately applied after the
  // inherited model settings so a legacy generic 1024 cannot truncate intake.
  // An explicit activity value, including an explicit 1024, still wins.
  const budget = config.image_output_tokens || fallbackMaxTokens
  return {
    enabled: dedicated || !!model, base_url: '', model_name: '', api_key: '', timeout_ms: 120_000,
    max_tokens: 4000, cache_ttl_seconds: 0, ...model, ...(budget ? { max_tokens: budget } : {}), fallback: 'error',
  }
}
