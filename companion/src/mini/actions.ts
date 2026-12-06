import type { CompanionClient } from '../tray/companion-client'

const captureActions = ['todo', 'ask', 'ocr', 'capture', 'translate_image'] as const
type MiniCaptureAction = typeof captureActions[number]
export type MiniAction = MiniCaptureAction | 'search' | 'meeting' | 'translate'

export function isMiniCapture(action: string): action is MiniCaptureAction {
  return captureActions.some(key => key === action)
}

export function isMiniAction(key: string): key is MiniAction {
  return key === 'search' || key === 'meeting' || key === 'translate' || isMiniCapture(key)
}

export type MiniTiming = { seconds: 3 | 5 | 10; region?: string }

/** Native menu actions without a suffix keep their original immediate behavior.
 * AppKit also supplies the rectangle selected before starting the countdown. */
export function parseMiniInvocation(id: string): { action: MiniAction | "chat"; timing?: MiniTiming } | null {
  if (id === 'chat' || isMiniAction(id)) return { action: id, timing: undefined }
  const match = /^([a-z_]+):(3|5|10)(?::(-?\d+,-?\d+,[1-9]\d*,[1-9]\d*))?$/.exec(id)
  if (!match || !isMiniCapture(match[1])) return null
  return { action: match[1], timing: { seconds: Number(match[2]) as MiniTiming['seconds'], region: match[3] } }
}

/** Capture actions carry the PNG from the completed region selection. */
export async function openMiniAction(client: Pick<CompanionClient, 'sendAppRequest'>, action: MiniAction, png?: Buffer): Promise<void> {
  if (isMiniCapture(action) && !png?.length) throw new Error('未取得选区截图')
  const result = await client.sendAppRequest('ui.open_sidepanel', {
    destination: 'mini_' + action,
    ...(isMiniCapture(action) && png ? { image_base64: png.toString('base64') } : {}),
  }, 8_000)
  if (result?.type !== 'ui.open_sidepanel.opened' || result.destination !== 'mini_' + action) throw new Error(result?.error || '请使用支持 Mini 的 Companion 和 Chrome 扩展')
}
