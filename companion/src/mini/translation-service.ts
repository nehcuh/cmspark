import { createTextModelConfig, DEFAULT_VISION_MAX_TOKENS, getConfig, type CompanionConfig, type VisionConfig } from '../config'
import { modelRecipient } from '../llm/recipient'
import type { ReasoningEffort } from '../llm/reasoning-effort'
import { analyzeImage, normalizeVisionBaseUrl, VisionOutputError, VisionRequestError } from '../llm/vision-pipeline'
import { configuredTranslationReceiver, createTranslationService } from '../meeting/meeting-translation'
import {
  displayModelEndpoint,
  effectiveTranslationLayoutTimeout,
  isTranslationLoopback,
  probeLoopbackModelCapability,
} from '../model-center'
import { assertLlmEndpointUrlAllowed } from '../security'
import { activityModelTarget, activityVisionConfig } from '../activity/model-config'
import { DEFAULT_ACTIVITY_CONFIG } from '../activity/types'
import { miniPng } from './capture-handoff'
import { validMiniTranslationRequest, type TranslationMode,
  type TranslationSource, type TranslationLanguage } from './translation-contract'
import { parseTranslation, translationPrompt } from './translation-output'

type Target = { id: string; label: string; unavailable?: string; timeout_ms?: number }
const visionSelection = { ...DEFAULT_ACTIVITY_CONFIG, extraction_mode: 'vision' as const }
const layoutOutputErrors: Record<Exclude<VisionOutputError['code'], 'timeout'>, string> = {
  truncated: '看图模型已用完输出额度，版式译文被截断。请缩小选区，或选择「只译文字」。',
  reasoning_only: '看图模型只返回了思考过程。请调整模型的思考设置，或选择「只译文字」。',
  empty: '看图模型未返回正文。请检查模型服务，或选择「只译文字」。',
}
const invalid = () => ({ ok: false, error: '翻译请求无效，请重新打开窗口。' })
const stopped = () => ({ ok: false, error: '本次请求已停止。' })

function textTarget(receiver: typeof configuredTranslationReceiver): Target {
  const target = receiver()
  if (!target) return { id: '', label: '文本模型未配置', unavailable: '请在模型与服务中配置翻译模型。' }
  return { id: modelRecipient('mini-translate-text', target.llm),
    label: [target.profileName, displayModelEndpoint(target.llm.base_url), target.llm.model_name].filter(Boolean).join(' · ') }
}

function localLayoutLlm(app: CompanionConfig) {
  const translation = app.model_center?.translation
  if (translation?.layout_receiver !== 'local') return null
  const local = translation.mode === 'local' ? translation.local : null
  const baseUrl = local?.base_url?.trim() ?? ''
  const modelName = local?.model_name?.trim() ?? ''
  if (!baseUrl || !modelName || !isTranslationLoopback(baseUrl) || assertLlmEndpointUrlAllowed(baseUrl)) return null
  return {
    local: local!,
    llm: createTextModelConfig({
      protocol: 'openai',
      base_url: normalizeVisionBaseUrl(baseUrl),
      model_name: modelName,
      api_key: 'ollama',
    }),
  }
}

function syncLayoutTargetId(app: CompanionConfig): string {
  if (app.model_center?.translation?.layout_receiver === 'local') {
    const resolved = localLayoutLlm(app)
    return resolved ? modelRecipient('mini-translate-layout-local', resolved.llm) : ''
  }
  return activityModelTarget(visionSelection, app).id
}

export function createMiniTranslations(
  receiver = configuredTranslationReceiver,
  readApp = getConfig,
  analyze = analyzeImage,
  textService = createTranslationService(receiver),
  probeLocal = probeLoopbackModelCapability,
) {
  type Active = { peer: string; id: string; controller: AbortController }
  const active = new Map<string, Active>()
  async function resolveLayout(app: CompanionConfig): Promise<{
    target: Target
    visionConfig?: VisionConfig
    isLocal: boolean
    omitDefaultTemperature?: boolean
    temperature?: number
    reasoningEffort?: ReasoningEffort | 'model_default'
    reasoningWireOverride?: 'reasoning_effort' | 'enable_thinking' | 'thinking_switch'
    effectiveTimeoutMs: number
  }> {
    const { timeout_ms: effectiveTimeoutMs } = effectiveTranslationLayoutTimeout(app)
    if (app.model_center?.translation?.layout_receiver === 'local') {
      const resolved = localLayoutLlm(app)
      if (!resolved) {
        return {
          isLocal: true,
          effectiveTimeoutMs,
          target: {
            id: '',
            label: '本地多模态模型未配置',
            unavailable: '请在「模型与服务 → 翻译」配置支持图像的本地多模态模型，或将「保留版式」接收方改回看图模型。',
            timeout_ms: effectiveTimeoutMs,
          },
        }
      }
      const { local, llm } = resolved
      const cap = await probeLocal(llm.base_url, llm.model_name)
      if (cap.vision !== 'supported') {
        return {
          isLocal: true,
          effectiveTimeoutMs,
          target: {
            id: '',
            label: '本地纯文本模型不支持保留版式',
            unavailable: '当前本地翻译模型不支持图像输入，不能用于「保留版式」。请在「模型与服务 → 翻译」更换支持图像的本地多模态模型，或将「保留版式」接收方改回看图模型。',
            timeout_ms: effectiveTimeoutMs,
          },
        }
      }
      const visionConfig: VisionConfig = {
        enabled: true,
        protocol: 'openai',
        base_url: llm.base_url,
        api_key: 'ollama',
        model_name: llm.model_name,
        timeout_ms: effectiveTimeoutMs,
        max_tokens: 4096,
        fallback: 'error',
        cache_ttl_seconds: 0,
      }
      const temperature = cap.temperature_supported && typeof local.temperature === 'number' && Number.isFinite(local.temperature)
        ? local.temperature
        : undefined
      let reasoningEffort: ReasoningEffort | 'model_default' = 'model_default'
      let reasoningWireOverride: 'reasoning_effort' | 'enable_thinking' | 'thinking_switch' | undefined
      if (local.reasoning_effort && cap.reasoning_levels.includes(local.reasoning_effort) && cap.reasoning_wire !== 'none') {
        reasoningEffort = local.reasoning_effort
        reasoningWireOverride = cap.reasoning_wire === 'catalog' ? undefined : cap.reasoning_wire
      }
      return {
        isLocal: true,
        effectiveTimeoutMs,
        visionConfig,
        omitDefaultTemperature: true,
        temperature,
        reasoningEffort,
        reasoningWireOverride,
        target: {
          id: modelRecipient('mini-translate-layout-local', llm),
          label: ['本地多模态模型', displayModelEndpoint(llm.base_url), llm.model_name].filter(Boolean).join(' · '),
          timeout_ms: effectiveTimeoutMs,
        },
      }
    }
    const baseTarget = activityModelTarget(visionSelection, app)
    const visionConfig = activityVisionConfig(visionSelection, app)
    visionConfig.cache_ttl_seconds = 0
    visionConfig.timeout_ms = effectiveTimeoutMs
    // Layout JSON carries the original text, translations and structure for every cell.
    if (visionConfig.max_tokens === DEFAULT_VISION_MAX_TOKENS) visionConfig.max_tokens = 4096
    return {
      isLocal: false,
      effectiveTimeoutMs,
      visionConfig,
      target: { ...baseTarget, timeout_ms: effectiveTimeoutMs },
    }
  }
  async function target(mode: TranslationMode): Promise<Target> {
    return mode === 'text' ? textTarget(receiver) : (await resolveLayout(readApp())).target
  }
  function cancel(key: string, job: Active) {
    active.delete(key)
    job.controller.abort()
  }
  return {
    disconnect(peer: string) {
      for (const [key, job] of active) if (job.peer === peer) cancel(key, job)
    },
    async handle(m: Record<string, unknown>, peer: string, current: () => boolean,
      ocr?: (signal: AbortSignal) => Promise<{ text: string; ocr_language: string }>) {
      if (!current() || !peer || typeof m.document_id !== 'string' || !m.document_id || typeof m.id !== 'string' || !m.id) return invalid()
      if (m.op !== 'ocr' && !validMiniTranslationRequest(m)) return invalid()
      const key = JSON.stringify([peer, m.document_id])
      const previous = active.get(key)
      if (m.op === 'translation_cancel') {
        if (previous && previous.id === m.request_id) cancel(key, previous)
        return { ok: true }
      }
      if (m.op === 'translation_target')
        return m.mode === 'text' || m.mode === 'layout' ? { ok: true, target: await target(m.mode) } : invalid()
      const mode = m.mode
      if (previous || active.size >= 128) return { ok: false, error: '已有请求在进行中，请稍候。' }
      const controller = new AbortController()
      const job = { peer, id: m.id, controller }
      active.set(key, job)
      const live = () => !controller.signal.aborted && active.get(key) === job && current()
      let lastLayoutTimeoutMs = effectiveTranslationLayoutTimeout(readApp()).timeout_ms
      try {
        if (m.op === 'ocr') {
          if (!ocr) return invalid()
          const data = await ocr(AbortSignal.any([controller.signal, AbortSignal.timeout(40_000)]))
          return live() ? { ok: true, ...data } : stopped()
        }
        if (mode !== 'text' && mode !== 'layout') return invalid()
        const owner = JSON.stringify([peer, m.document_id, m.id])
        const app = readApp()
        const layout = mode === 'layout' ? await resolveLayout(app) : undefined
        if (layout) lastLayoutTimeoutMs = layout.effectiveTimeoutMs
        const destination = mode === 'text' ? textTarget(receiver) : layout!.target
        const changed = async () => ({ ok: false, target: await target(mode), error: '接收模型或配置已变化，请核对后再次提交。' })
        if (destination.unavailable || destination.id !== m.expected_target) return await changed()
        const allowed = () => live() && (mode === 'text' ? textTarget(receiver).id : syncLayoutTargetId(readApp())) === destination.id
        const source = m.source_language as TranslationSource, language = m.language as TranslationLanguage
        if (mode === 'text') {
          const frame = { v: 1, id: m.id, text: m.text, language, source_language: source }
          const prepared = await textService.handle({ ...frame, type: 'meeting.translation.prepare' }, owner)
          if (prepared.type !== 'meeting.translation.prepared' || !('token' in prepared)) return { ok: false, error: '未能准备文字翻译。' }
          const revoke = () => textService.disconnect(owner)
          controller.signal.addEventListener('abort', revoke, { once: true })
          try {
            if (!live()) return stopped()
            if (!allowed()) return await changed()
            const reply = await textService.handle({ ...frame, type: 'meeting.translation.run', token: prepared.token }, owner, () => {
              if (!allowed()) throw new Error('Translation target changed')
            })
            if (!live()) return stopped()
            if (!allowed()) return await changed()
            if ('translation' in reply) return { ok: true, translation: reply.translation }
            return { ok: false, error: '未能取得完整的文字译文，请核对原文或缩短范围后重试。' }
          } finally {
            controller.signal.removeEventListener('abort', revoke)
            revoke()
          }
        }
        let bytes: Buffer
        try { bytes = miniPng(m.image_base64) }
        catch { return { ok: false, error: '选区 PNG 无效或超过大小限制，请重新框选。' } }
        if (!layout?.visionConfig || syncLayoutTargetId(readApp()) !== destination.id) return await changed()
        const config = layout.visionConfig
        // This local oMLX family on configured vision otherwise spends its entire output allowance on reasoning.
        const localOmlxQwen = !layout.isLocal && (config.protocol ?? 'openai') === 'openai' &&
          isTranslationLoopback(normalizeVisionBaseUrl(config.base_url)) &&
          /^omlx\/qwen4(?:-|$)/i.test(config.model_name)
        const result = await analyze(
          { base64: bytes.toString('base64'), width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20), title: '用户框选的截图', url: '' },
          config,
          translationPrompt(mode, source, language),
          controller.signal,
          layout.isLocal
            ? {
                requireComplete: true,
                omitDefaultTemperature: true,
                temperature: layout.temperature,
                reasoningEffort: layout.reasoningEffort,
                reasoningWireOverride: layout.reasoningWireOverride,
                consent: { main: app.llm, current: allowed },
              }
            : {
                requireComplete: true,
                disableReasoning: localOmlxQwen && source === 'auto',
                temperature: localOmlxQwen ? 0 : undefined,
                consent: { main: app.llm, current: allowed },
              },
        )
        if (!live()) return stopped()
        if (!allowed()) return await changed()
        if (result.error || !['stop','end_turn'].includes(result.finish_reason ?? '')) return { ok: false, error: '本次未能完整还原，请缩小选区后重试。' }
        try { return { ok: true, translation: parseTranslation(result.description, mode, source, language) } }
        catch { return { ok: false, error: '看图模型返回的版式或原文片段未通过校验。请缩小选区，或选择「只译文字」。' } }
      } catch (cause) {
        if (!live()) return stopped()
        if (mode === 'layout' || mode === 'text') {
          const currentTarget = await target(mode)
          if (currentTarget.id !== m.expected_target) {
            return { ok: false, target: currentTarget, error: '接收模型已变化，请核对后再次提交。' }
          }
        }
        if (mode === 'layout' && cause instanceof VisionOutputError) {
          if (cause.code === 'timeout') {
            const secs = Math.max(1, Math.round(lastLayoutTimeoutMs / 1000))
            return {
              ok: false,
              error_code: 'timeout',
              timeout_ms: lastLayoutTimeoutMs,
              error: `截图翻译在 ${secs} 秒时限内未完成。可重试或缩小选区，或在「模型与服务 → 翻译」调整「截图翻译超时」。`,
            }
          }
          return { ok: false, error: layoutOutputErrors[cause.code] }
        }
        if (mode === 'layout' && cause instanceof VisionRequestError) return { ok: false, error: cause.reason }
        return { ok: false, error: m.op === 'ocr' ? '本机 OCR 不可用，请核对识别语言和本机语言包，也可手动粘贴文字。' : '本次未能完整还原翻译，请核对模型设置或缩小范围后重试。' }
      } finally {
        if (active.get(key) === job) active.delete(key)
      }
    },
  }
}

export const miniTranslations = createMiniTranslations()
export const disconnectMiniTranslations = (peerId: string) => miniTranslations.disconnect(peerId)
