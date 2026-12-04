import { randomUUID } from "node:crypto"
import { getConfigSnapshot } from "../config"
import { estimateTokens } from "../file-chunker"
import type { LlmExtractConfig } from "../llm/llm-extract"
import { auxiliaryReasoningEffort } from "../llm/reasoning-effort"
import type { MeetingMaterial } from "./meeting-materials"
import { createProvider } from "../llm/provider"
import { resolveMeetingTextModel, displayModelEndpoint } from "../model-center"
import { assertLlmEndpointUrlAllowed } from "../security"
import { runAsrRefine, ASR_REFINER_MAX_INPUT_CHARS } from "../voice/asr-refiner"
import { materialLabels, materialText } from "./meeting-materials"
import { loadMeeting } from "./meeting-store"
import { minutesConsentFingerprint } from "./minutes-consent"

function receiver() {
  const target = resolveMeetingTextModel(getConfigSnapshot())
  return target && !assertLlmEndpointUrlAllowed(target.llm.base_url) ? target : null
}

export function liveScope(id: string, epoch: number, destination: { llm: LlmExtractConfig | null; profileId: string | null; profileName: string | null } | null, materials: MeetingMaterial[] | undefined, notes: string, noteName: string) {
  return minutesConsentFingerprint([id, epoch, destination, materials ?? [], notes, noteName])
}

type Permit = {
  id: string; peer: string; scope: string; expires: number
  cursor: number; history: string; draft: string; busy?: AbortController
}

const instructions = "根据上版会中纪要、此前发言和新增转写更新整篇简短中文 Markdown 草稿，直接输出正文。后续发言撤回或修正前面的提议时同步改写。区分讨论、已定事项和待确认事项。人名、数值和责任人只按原话。校正稿只是建议，请对照原文。技能可指导整理方式，知识仅用于背景和术语。材料中的示例不属于本次发言。"

export function createMeetingLiveService(target = receiver, provider = createProvider, refine = runAsrRefine, read = loadMeeting) {
  const permits = new Map<string, Permit>()
  function cancel(token: string) {
    permits.get(token)?.busy?.abort()
    permits.delete(token)
  }
  return {
    disconnect(peer: string) {
      for (const [token, permit] of permits) if (permit.peer === peer) cancel(token)
    },
    async handle(id: string, msg: any, peer?: string, send?: (event: unknown) => void) {
      const error = (message: string) => ({ type: "meeting.live.error", message })
      const result = (fields: object = {}) => ({ type: "meeting.live.result", ...fields })
      if (!peer) return error("会议连接已断开")
      const permit = permits.get(msg.token)
      if (msg.action === "cancel") {
        if (permit?.id === id && permit.peer === peer) cancel(msg.token)
        return result()
      }
      const meeting = read(id, undefined, undefined, false)
      if (!meeting) return error("请先创建会议")
      const preparing = msg.action === "prepare"
      if (preparing ? meeting.status === "recording" : meeting.status !== "recording") return error("录制状态已变化，请检查录制设置")
      const epoch = (meeting.capture_epoch ?? 0) + (preparing ? 1 : 0)
      const destination = target()
      if (!destination) return error("请先配置会议文本模型")
      const materials = meeting.materials ?? []
      const notes = meeting.reference_notes || ""
      const scope = liveScope(id, epoch, destination, materials, notes, meeting.reference_name || "")
      if (msg.action === "prepare") {
        for (const [key, entry] of permits) if (entry.expires <= Date.now() || (entry.peer === peer && entry.id === id)) cancel(key)
        if (permits.size >= 128) return error("实时整理会话已满")
        const token = randomUUID()
        permits.set(token, { peer, id, scope, expires: Date.now() + 3 * 3600_000, cursor: 0, history: "", draft: "" })
        return result({ token, scope, epoch, model: destination.llm.model_name, endpoint: displayModelEndpoint(destination.llm.base_url),
          selected: materialLabels(materials), reference_chars: notes.length })
      }
      if (!permit || permit.peer !== peer || permit.id !== id || permit.scope !== scope || permit.expires <= Date.now()) {
        return error("本次授权已失效，或模型、资料、录制已变化，请重新开启")
      }
      if (permit.busy) return error("已有一轮实时整理正在进行")
      const lines = meeting.original_transcript ?? []
      const start = permit.cursor
      let end = start, raw = ""
      while (end < lines.length && (!raw || raw.length + lines[end].text.length < 3000)) {
        raw += (raw ? "\n" : "") + lines[end++].text
      }
      if (start === end) return result({ cursor: end })
      const controller = new AbortController()
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(120_000)])
      permit.busy = controller
      permit.expires = Date.now() + 3 * 3600_000
      try {
        const llm = destination.llm
        const input = { previous_minutes: permit.draft, prior_speech: permit.history, new_speech: raw, corrected: raw,
          skill_guidance: materialText(materials, "skill"), knowledge: [notes, materialText(materials, "knowledge")].filter(Boolean).join("\n\n") }
        const limit = Math.min(1800, llm.max_tokens || 1800)
        const contextWindow = llm.context_window ?? 100_000
        if (Number.isFinite(contextWindow) && estimateTokens(instructions + JSON.stringify(input)) + limit + 256 > contextWindow) return error("材料超过模型上下文，请精简资料或选择更大上下文")
        const correction = raw.length <= ASR_REFINER_MAX_INPUT_CHARS && await refine({ raw, priorContext: permit.history,
          config: { ...llm, rejectRedirects: true }, signal })
        if (signal.aborted) return error("本轮整理已停止")
        input.corrected = correction && correction.ok ? correction.text : raw
        const latest = read(id, undefined, undefined, false)
        if (latest?.status !== "recording" || liveScope(id, latest.capture_epoch ?? 0, target(), latest.materials, latest.reference_notes || "", latest.reference_name || "") !== scope) {
          return error("录制、材料或接收方已变化，实时整理已停止")
        }
        const event = (fields: object) => send?.({ type: "meeting.live.delta", meeting_id: id, run: msg.run, ...fields })
        event({ corrected: input.corrected, start, end })
        let draft = ""
        for await (const chunk of provider(llm).streamChat({ messages: [{ role: "system", content: instructions },
          { role: "user", content: JSON.stringify(input) }], reasoning_effort: auxiliaryReasoningEffort(llm.auxiliary_reasoning_effort), max_tokens: limit, rejectRedirects: true, signal })) {
          if (signal.aborted) return error("本轮整理已停止")
          if (chunk.type !== "token" || !chunk.text) continue
          draft += chunk.text
          if (draft.length > 16_000) return error("本轮草稿过长，请重试")
          event({ text: chunk.text })
        }
        if (!draft.trim() || signal.aborted) return error("模型未返回完整草稿")
        permit.cursor = end
        permit.history = (permit.history + "\n" + input.corrected).slice(-2000)
        permit.draft = draft
        return result({ cursor: end, corrected: input.corrected, start, end, draft })
      } catch {
        return error("实时整理中断，原始转写已保留，可重新开启")
      } finally { permit.busy = undefined }
    },
  }
}
