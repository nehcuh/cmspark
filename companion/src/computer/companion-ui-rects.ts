import { ComputerError, type ComputerErrorCode } from "./types"

export const COMPANION_UI_CLICK_DENIED = "COMPANION_UI_CLICK_DENIED" as const satisfies ComputerErrorCode

export type CompanionUiSurface = "overlay" | "hud" | "tray" | "pairing" | "mini" | "cockpit"

export type CompanionUiRect = {
  surface: CompanionUiSurface
  x: number
  y: number
  width: number
  height: number
  /** Device pixel ratio the emitter measured; absent = not trusted for masking. */
  scale?: number
  /** Registration time; a rect that is not refreshed expires. */
  updatedAt?: number
}

/** A registration is only usable for masking while it is fresh. */
export const COMPANION_UI_RECT_TTL_MS = 90_000

const rects = new Map<CompanionUiSurface, CompanionUiRect>()

export function clearCompanionUiRects(): void {
  rects.clear()
}

const SURFACES = new Set<CompanionUiSurface>(["overlay", "hud", "tray", "pairing", "mini", "cockpit"])
const MAX_RECT_EDGE = 8192

export function applyCompanionUiRectEvent(
  raw: unknown,
  opts?: { allowSurfaces?: ReadonlySet<string> },
): boolean {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false
  const o = raw as Record<string, unknown>
  if (o.type !== "companion.ui.rect") return false
  const surface = o.surface
  if (typeof surface !== "string" || !SURFACES.has(surface as CompanionUiSurface)) return false
  const allow = opts?.allowSurfaces ?? SURFACES
  if (!allow.has(surface)) return false
  const s = surface as CompanionUiSurface
  if (o.hidden === true) {
    setCompanionUiRect({ surface: s, hidden: true })
    return true
  }
  const x = Number(o.x)
  const y = Number(o.y)
  const width = Number(o.width)
  const height = Number(o.height)
  if (![x, y, width, height].every((n) => Number.isFinite(n))) return false
  if (width > MAX_RECT_EDGE || height > MAX_RECT_EDGE) return false
  // The emitter must state the coordinate basis it measured in; a rect without
  // one cannot be compared with capture geometry and is never trusted for masking.
  const scale = o.scale === undefined ? undefined : Number(o.scale)
  if (scale !== undefined && !(Number.isFinite(scale) && scale > 0.25 && scale < 8)) return false
  setCompanionUiRect({ surface: s, x, y, width, height, scale, updatedAt: Date.now() })
  return true
}

export function setCompanionUiRect(
  next: CompanionUiRect | { surface: CompanionUiSurface; hidden: true },
): void {
  if ("hidden" in next && next.hidden) {
    rects.delete(next.surface)
    return
  }
  const r = next as CompanionUiRect
  if (!(r.width > 0 && r.height > 0)) {
    rects.delete(r.surface)
    return
  }
  rects.set(r.surface, r)
}

export function getCompanionUiRects(now = Date.now()): CompanionUiRect[] {
  const live: CompanionUiRect[] = []
  for (const [surface, rect] of rects) {
    if (rect.updatedAt !== undefined && now - rect.updatedAt > COMPANION_UI_RECT_TTL_MS) {
      rects.delete(surface)
      continue
    }
    live.push(rect)
  }
  return live
}

/**
 * Registrations that may be used to mask a dialog frame pair: fresh, and
 * carrying the coordinate basis the emitter measured. Anything else stays
 * click-guard-only and never suppresses detection.
 */
export function getTrustedCompanionUiRects(now = Date.now()): CompanionUiRect[] {
  return getCompanionUiRects(now).filter((rect) => rect.scale !== undefined)
}

export function screenPointHitsCompanionUi(x: number, y: number): CompanionUiSurface | null {
  for (const r of rects.values()) {
    if (x >= r.x && x < r.x + r.width && y >= r.y && y < r.y + r.height) {
      return r.surface
    }
  }
  return null
}

export function assertClickClearsCompanionUi(screenX: number, screenY: number): void {
  const hit = screenPointHitsCompanionUi(screenX, screenY)
  if (!hit) return
  throw new ComputerError(
    COMPANION_UI_CLICK_DENIED,
    `computer: click lands on ${hit} — hard-denied (S23)`,
    { surface: hit, x: screenX, y: screenY },
  )
}
