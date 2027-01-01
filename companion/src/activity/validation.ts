import { isLlmProtocol } from "../llm/protocol"
import { ActivityError, isActivityAppId } from './types'
import { validateActivityRect, validateChatScopes } from './chat-scope'
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype
export function checkObject(v: unknown, allowed: string[]): asserts v is Record<string, unknown> {
  if (!object(v) || Object.keys(v).some(k => !allowed.includes(k))) throw new ActivityError('INVALID_REQUEST', '请求包含未知字段或非法对象')
}
export function text(v: unknown, max: number, required = false): string {
  if (typeof v !== 'string' || v.length > max || (required && !v.trim())) throw new ActivityError('INVALID_REQUEST', '文本字段无效')
  return v.trim()
}
export function iso(v: unknown): string | null {
  if (v === null) return null
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(v) || !Number.isFinite(Date.parse(v))) throw new ActivityError('INVALID_REQUEST', '时间须包含时区且是有效日期')
  const [year, month, day, hour, minute, second] = v.slice(0, 19).split(/[-T:]/).map(Number)
  const days = [31, year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
  if (month < 1 || month > 12 || day < 1 || day > days[month - 1] || hour > 23 || minute > 59 || second > 59) throw new ActivityError('INVALID_REQUEST', '日期或时间不存在')
  return new Date(v).toISOString()
}
export function validateConfig(patch: unknown): Record<string, unknown> {
  checkObject(patch, ['enabled', 'allowed_apps', 'interval_ms', 'ocr_ai_enabled', 'retention_days', 'max_storage_mb', 'ocr_language', 'extraction_mode', 'extraction_prompt', 'image_ai_enabled', 'image_ai_consent', 'title_ai_enabled', 'title_ai_consent', 'dedicated_vision', 'chat_scopes', 'fixed_windows', 'image_output_tokens'])
  for (const [key, value] of Object.entries(patch)) {
    if (key === 'fixed_windows') {
      if (!Array.isArray(value) || value.length > 8) throw new ActivityError('INVALID_REQUEST', '最多固定 8 个聊天窗口')
      const seen = new Set<string>()
      for (const item of value) {
        checkObject(item, ['id', 'app_id', 'title', 'paused'])
        if (item.paused !== undefined && typeof item.paused !== 'boolean') throw new ActivityError('INVALID_REQUEST', '窗口暂停开关无效')
        if (typeof item.id !== 'string' || !/^[a-f0-9-]{36}$/.test(item.id) || seen.has(item.id) || !isActivityAppId(item.app_id)) throw new ActivityError('INVALID_REQUEST', '固定窗口身份无效')
        seen.add(item.id); text(item.title, 500, true)
      }
    }
    else if (key === 'chat_scopes') validateChatScopes(value)
    else if (key === 'extraction_prompt') text(value, 2000)
    else if (key === 'extraction_mode') { if (!['ocr', 'vision', 'dedicated', 'qwen'].includes(String(value))) throw new ActivityError('INVALID_REQUEST', '图像处理方式无效') }
    else if (key === 'image_ai_consent' || key === 'title_ai_consent') { if (typeof value !== 'string' || value.length > 64) throw new ActivityError('INVALID_REQUEST', '图片授权无效') }
    else if (key === 'dedicated_vision') {
      checkObject(value, ['base_url', 'model_name', 'api_key', 'protocol'])
      for (const name of ['base_url', 'model_name', 'api_key']) if (value[name] !== undefined) text(value[name], name === 'api_key' ? 4096 : 1000)
      if (value.protocol !== undefined && !isLlmProtocol(value.protocol)) throw new ActivityError('INVALID_REQUEST', '图像模型协议无效')
      if (value.base_url) { let url: URL; try { url = new URL(String(value.base_url)) } catch { throw new ActivityError('INVALID_REQUEST', '模型地址须为 HTTP(S) URL') }; if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new ActivityError('INVALID_REQUEST', '模型地址无效') }
    }
    else if (key === 'ocr_language') { if (!['zh-Hans', 'zh-Hant', 'en-US'].includes(String(value))) throw new ActivityError('INVALID_REQUEST', 'OCR 语言无效') }
    else if (key === 'enabled' || key === 'ocr_ai_enabled' || key === 'image_ai_enabled' || key === 'title_ai_enabled') { if (typeof value !== 'boolean') throw new ActivityError('INVALID_REQUEST', '开关必须是布尔值') }
    else if (key === 'allowed_apps') {
      if (!Array.isArray(value) || value.length > 20 || !value.every(isActivityAppId)) throw new ActivityError('INVALID_REQUEST', '应用白名单无效或包含敏感应用')
    } else {
      const limits: Record<string, [number, number]> = { image_output_tokens: [0, 128_000], interval_ms: [3_000, 600_000], retention_days: [1, 90], max_storage_mb: [16, 10240] }
      const [min, max] = limits[key]
      if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) throw new ActivityError('INVALID_REQUEST', '采集参数超出范围')
    }
  }
  return patch
}
const taskKeys = ['title', 'owner', 'tracker', 'due_at', 'remind_at', 'feedback_to', 'feedback_required', 'kind', 'handling_status', 'feedback_status']
export function validateTask(patch: unknown, confirm = false): Record<string, unknown> {
  checkObject(patch, taskKeys)
  for (const [k, v] of Object.entries(patch)) {
    if (['title', 'owner', 'tracker', 'feedback_to'].includes(k)) text(v, k === 'title' ? 300 : 200, k === 'title' || k === 'owner')
    else if (k === 'due_at' || k === 'remind_at') iso(v)
    else if (k === 'feedback_required') { if (typeof v !== 'boolean') throw new ActivityError('INVALID_REQUEST', '反馈标识无效') }
    else if (k === 'kind' && !['own', 'supervise'].includes(String(v))) throw new ActivityError('INVALID_REQUEST', '事项类型无效')
    else if (k === 'handling_status' && !['open', 'done'].includes(String(v))) throw new ActivityError('INVALID_REQUEST', '处理状态无效')
    else if (k === 'feedback_status' && !['pending', 'done', 'not_required'].includes(String(v))) throw new ActivityError('INVALID_REQUEST', '反馈状态无效')
  }
  if (confirm) { text(patch.title, 300, true); text(patch.owner, 200, true) }
  return patch
}
export function validateActivityMessage(message: unknown): boolean {
  try {
    if (!object(message) || typeof message.type !== 'string') return false
    const base = ['type', 'id']
    const extras: Record<string, string[]> = {
      'activity.state': [], 'activity.apps': [], 'activity.configure': ['expected_revision', 'expected_model_target', 'patch'], 'activity.scan': [],
      'activity.bind_window': ['app_id', 'binding_id'], 'activity.unbind_window': ['binding_id'], 'activity.pause_window': ['binding_id', 'paused'], 'activity.preview': ['app_id'], 'activity.preview_ocr': ['image_base64', 'rect', 'ocr_language'],
      'activity.import': ['image_base64', 'expected_model_target', 'once'], 'activity.analyze': ['source_id', 'queue_only', 'once', 'expected_model_target'], 'activity.source': ['source_id'], 'activity.delete': ['source_id'],
      'todo.create': ['source_id', 'expected_revision', 'task'], 'todo.confirm': ['candidate_id', 'expected_revision', 'task'], 'todo.update': ['todo_id', 'expected_revision', 'patch'], 'todo.dismiss': ['candidate_id', 'expected_revision'],
    }
    if (!Object.hasOwn(extras, message.type)) return false
    checkObject(message, [...base, ...extras[message.type]])
    if (message.expected_model_target !== undefined && (typeof message.expected_model_target !== 'string' || !/^(?:ocr|[a-f0-9]{64})$/.test(message.expected_model_target))) return false
    // A one-time confirmation binds exactly one request to one strict receiver.
    // Mode names such as "ocr" are deliberately not enough.
    if (message.once !== undefined && message.once !== true) return false
    if (message.once === true && (typeof message.expected_model_target !== 'string' || !/^[a-f0-9]{64}$/.test(message.expected_model_target))) return false
    if (message.id !== undefined) text(message.id, 128, true)
    if ('expected_revision' in message && (!Number.isSafeInteger(message.expected_revision) || Number(message.expected_revision) < 0)) return false
    if (['activity.configure', 'todo.create', 'todo.confirm', 'todo.update', 'todo.dismiss'].includes(message.type) && !('expected_revision' in message)) return false
    if (['activity.import', 'activity.preview_ocr'].includes(message.type) && (typeof message.image_base64 !== 'string' || message.image_base64.length > 8_388_608 || message.image_base64.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(message.image_base64) || !message.image_base64.length)) return false
    if (message.type === 'activity.pause_window' && typeof message.paused !== 'boolean') return false
    if ((message.type === 'activity.unbind_window' || message.type === 'activity.pause_window' || message.binding_id !== undefined) && (typeof message.binding_id !== 'string' || !/^[a-f0-9-]{36}$/.test(message.binding_id))) return false
    if ((message.type === 'activity.preview' || message.type === 'activity.bind_window') && !isActivityAppId(message.app_id)) return false
    if (message.type === 'activity.preview_ocr') {
      validateActivityRect(message.rect)
      if (!['zh-Hans', 'zh-Hant', 'en-US'].includes(String(message.ocr_language))) return false
    }
    if (message.queue_only !== undefined && typeof message.queue_only !== 'boolean') return false
    if (message.type === 'activity.configure') { validateConfig(message.patch); if ('image_ai_consent' in (message.patch as object) || 'title_ai_consent' in (message.patch as object) || 'fixed_windows' in (message.patch as object)) return false }
    if ((message.type === 'todo.confirm' || message.type === 'todo.create')) validateTask(message.task, true)
    if (message.type === 'todo.update') validateTask(message.patch)
    for (const k of ['source_id', 'candidate_id', 'todo_id']) if (message[k] !== undefined && !/^[a-f0-9-]{36}$/.test(String(message[k]))) return false
    if ((message.type === 'activity.source' || message.type === 'activity.analyze' || message.type === 'todo.create') && !message.source_id) return false
    if ((message.type === 'todo.confirm' || message.type === 'todo.dismiss') && !message.candidate_id) return false
    if (message.type === 'todo.update' && !message.todo_id) return false
    return true
  } catch { return false }
}
