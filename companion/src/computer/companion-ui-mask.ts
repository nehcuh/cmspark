/** #723: common self-UI masking for the dialog frame pair.
 *
 * The dialog detector diffs two frames of the same window. Our own UI — the
 * confirmation cockpit above all — repaints and moves while a human decides, so
 * an unmasked diff reports a large change that is not a task-induced dialog.
 * Masking fills every registered self-UI rect with one constant in BOTH frames
 * before the diff. The sealed frames are never touched, no threshold or channel
 * changes, and any failure falls back to the unmasked diff so detection never
 * gets weaker than today.
 */
import { decodePngToRgba } from "./png-decode"
import { encodePngRgba } from "../llm/image-preview"
import type { RectPx } from "./types"
import type { CompanionUiRect } from "./companion-ui-rects"

/** Screen rects → image rects for one captured frame (clamped, non-empty only). */
export function imageRectsForFrame(frame: RectPx, rects: readonly CompanionUiRect[]): RectPx[] {
  const out: RectPx[] = []
  for (const r of rects) {
    const x0 = Math.max(0, Math.round(r.x - frame.x))
    const y0 = Math.max(0, Math.round(r.y - frame.y))
    const x1 = Math.min(frame.width, Math.round(r.x + r.width - frame.x))
    const y1 = Math.min(frame.height, Math.round(r.y + r.height - frame.y))
    if (x1 > x0 && y1 > y0) out.push({ x: x0, y: y0, width: x1 - x0, height: y1 - y0 })
  }
  return out
}

/** Fill every rect with one constant; returns the number of masked pixels. */
export function fillRects(rgba: Uint8Array, width: number, height: number, rects: readonly RectPx[]): number {
  let filled = 0
  for (const r of rects) {
    const x0 = Math.max(0, r.x)
    const y0 = Math.max(0, r.y)
    const x1 = Math.min(width, r.x + r.width)
    const y1 = Math.min(height, r.y + r.height)
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const i = (y * width + x) * 4
        rgba[i] = 0
        rgba[i + 1] = 0
        rgba[i + 2] = 0
        rgba[i + 3] = 255
        filled++
      }
    }
  }
  return filled
}

export type MaskedFramePair = { before: string; after: string }

/**
 * Build masked copies of both frames. `null` means "use the originals": no
 * registered rect, no overlap with either frame, an unreadable frame, a size
 * that disagrees with the frame rect, or any I/O failure.
 */
export async function maskCompanionUiFrames(input: {
  before: { path: string; rect: RectPx }
  after: { path: string; rect: RectPx }
  rects: readonly CompanionUiRect[]
  read: (path: string) => Promise<Uint8Array>
  write: (tag: "before" | "after", bytes: Uint8Array) => Promise<string>
}): Promise<MaskedFramePair | null> {
  if (input.rects.length === 0) return null
  try {
    const out: Partial<MaskedFramePair> = {}
    let maskedAny = false
    for (const tag of ["before", "after"] as const) {
      const frame = input[tag]
      const rects = imageRectsForFrame(frame.rect, input.rects)
      if (rects.length === 0) {
        // Nothing of ours inside this frame: the original already is the masked view.
        out[tag] = frame.path
        continue
      }
      maskedAny = true
      const { rgba, width, height } = decodePngToRgba(await input.read(frame.path))
      // A frame whose bitmap disagrees with its reported rect cannot be mapped
      // safely; masking it could hide a real change, so fall back instead.
      if (width !== frame.rect.width || height !== frame.rect.height) return null
      fillRects(rgba, width, height, rects)
      out[tag] = await input.write(tag, encodePngRgba(rgba, width, height))
    }
    if (!maskedAny) return null
    return { before: out.before!, after: out.after! }
  } catch {
    return null
  }
}
