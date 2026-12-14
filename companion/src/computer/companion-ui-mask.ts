/** #723: proof that a dialog frame pair differs only inside our own self-UI.
 *
 * The dialog detector keeps its original, unmasked decision. This module only
 * answers one stricter question: after masking the occluders the CAPTURE itself
 * reported for our registered self-UI, are the two frames identical? A "yes"
 * needs every one of:
 *   - both frames are screen captures (`bitblt`), never the target rendering
 *     itself (`printwindow`), because a self-rendered frame cannot contain our
 *     cockpit and must keep the original detection;
 *   - the capture's own trusted occluder rows overlap a fresh, basis-tagged
 *     self-UI registration — never a rect converted from another coordinate
 *     space, and never a foreign occluder;
 *   - the window behind every such row is proven to host our own UI. Geometry
 *     alone is not a proof: a foreign window can sit exactly on the registered
 *     rect, so the caller answers for each row (`isOwnOccluder`) and anything
 *     it does not affirm is a foreign occluder;
 *   - the masked frames are byte-identical, so nothing outside our UI moved.
 * Everything is computed in memory: no plaintext frame copy is written, so
 * there is no unmanaged temporary resource to clean up.
 */
import { decodePngToRgba } from "./png-decode"
import type { CaptureObservation } from "./observation"
import type { RectPx } from "./types"
import type { CompanionUiRect } from "./companion-ui-rects"

export type MaskFrame = { path: string; rect: RectPx; observation: CaptureObservation | null }
/** One occluder row as the capture reported it: window handle, screen rect, window class. */
export type OccluderRow = CaptureObservation["occludedBy"][number]
/**
 * Answers whether the window behind a capture-reported occluder row hosts our
 * own UI. Only called for a row that already coincides with a registration.
 * Unknown, unreadable or dead is "not ours".
 */
export type IsOwnOccluder = (row: OccluderRow) => boolean | Promise<boolean>

function area(r: RectPx): number {
  return Math.max(0, r.width) * Math.max(0, r.height)
}
function intersection(a: RectPx, b: RectPx): number {
  const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)
  const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y)
  return w > 0 && h > 0 ? w * h : 0
}
function iou(a: RectPx, b: RectPx): number {
  const inter = intersection(a, b)
  if (inter <= 0) return 0
  const union = area(a) + area(b) - inter
  return union > 0 ? inter / union : 0
}

/**
 * A capture occluder row only counts as ours when its geometry essentially
 * coincides with a registration. Lying inside the registered area is NOT
 * enough: a foreign window that opens wholly or mostly inside our cockpit's
 * rect must keep the original pause and human confirmation.
 */
export const SELF_UI_ROW_MATCH_IOU = 0.85

/**
 * The rows of one frame that are our own UI: geometry coincides with a
 * registration AND the window behind the row is affirmed by `isOwn`.
 */
export async function selfUiOccluderRows(
  observation: CaptureObservation | null,
  rects: readonly CompanionUiRect[],
  isOwn: IsOwnOccluder,
): Promise<RectPx[]> {
  if (!observation) return []
  const rows: RectPx[] = []
  for (const row of observation.occludedBy) {
    if (area(row.rect) <= 0) continue
    if (!rects.some((rect) => iou(row.rect, rect) >= SELF_UI_ROW_MATCH_IOU)) continue
    if (await isOwn(row)) rows.push(row.rect)
  }
  return rows
}

function fillRects(rgba: Uint8Array, width: number, height: number, rects: readonly RectPx[]): void {
  for (const r of rects) {
    const x0 = Math.max(0, Math.round(r.x))
    const y0 = Math.max(0, Math.round(r.y))
    const x1 = Math.min(width, Math.round(r.x + r.width))
    const y1 = Math.min(height, Math.round(r.y + r.height))
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const i = (y * width + x) * 4
        rgba[i] = 0
        rgba[i + 1] = 0
        rgba[i + 2] = 0
        rgba[i + 3] = 255
      }
    }
  }
}

/**
 * True only when the pair is eligible and identical outside proven self-UI.
 * Each frame's occluder rows are matched against the registrations that were
 * live when that frame was captured, so a cockpit that moved during the action
 * is proven on both sides without ever trusting a stale rect for a later frame.
 */
export async function framesEqualOutsideSelfUi(input: {
  before: MaskFrame
  after: MaskFrame
  rectsBefore: readonly CompanionUiRect[]
  rectsAfter: readonly CompanionUiRect[]
  /** Vouches for the window behind a coinciding row; see `IsOwnOccluder`. */
  isOwnOccluder: IsOwnOccluder
  read: (path: string) => Promise<Uint8Array>
}): Promise<boolean> {
  try {
    const frames = [input.before, input.after]
    // A frame that renders the target itself cannot contain our cockpit.
    if (frames.some(frame => frame.observation?.capture_method !== "bitblt")) return false
    // Every occluder the capture reported must be accounted for as ours. An
    // unexplained occluder — a foreign window that opened inside or on our
    // registered rect, or one whose window cannot be proven — means ownership
    // is uncertain, so the original detection and the human confirmation stay.
    // The frames are checked in turn, so no owner is read for the second one
    // once the first already has an unexplained row.
    const proven = async (frame: MaskFrame, rects: readonly CompanionUiRect[]): Promise<RectPx[] | null> => {
      const ours = await selfUiOccluderRows(frame.observation, rects, input.isOwnOccluder)
      return ours.length === (frame.observation?.occludedBy.length ?? 0) ? ours : null
    }
    const rowsBefore = await proven(input.before, input.rectsBefore)
    if (!rowsBefore) return false
    const rowsAfter = await proven(input.after, input.rectsAfter)
    if (!rowsAfter) return false
    if (rowsBefore.length === 0 && rowsAfter.length === 0) return false
    const rows = [...rowsBefore, ...rowsAfter]
    const decoded = await Promise.all(frames.map(async frame => decodePngToRgba(await input.read(frame.path))))
    for (const [index, frame] of frames.entries()) {
      const image = decoded[index]
      if (image.width !== frame.rect.width || image.height !== frame.rect.height) return false
      // Both frames are masked with the SAME screen-space rows, mapped through
      // each frame's own trusted rect.
      fillRects(image.rgba, image.width, image.height, rows.map(row => ({
        x: row.x - frame.rect.x, y: row.y - frame.rect.y, width: row.width, height: row.height,
      })))
    }
    const [a, b] = decoded
    if (a.width !== b.width || a.height !== b.height) return false
    for (let i = 0; i < a.rgba.length; i++) if (a.rgba[i] !== b.rgba[i]) return false
    return true
  } catch {
    // Any doubt keeps the original detection.
    return false
  }
}
