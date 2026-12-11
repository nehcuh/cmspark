import { ComputerError, type ComputerErrorCode } from "./types"

export const COMPANION_UI_CLICK_DENIED = "COMPANION_UI_CLICK_DENIED" as const satisfies ComputerErrorCode

export type CompanionUiSurface = "overlay" | "hud" | "tray" | "pairing" | "mini" | "cockpit"

export type CompanionUiRect = {
  surface: CompanionUiSurface
  /** Physical screen pixels; converted from the emitter's DIP at registration. */
  x: number
  y: number
  width: number
  height: number
  /** Device pixel ratio the emitter measured the registration in; absent = unplaced. */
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
  // The emitter may state the coordinate basis it measured in. When it does, the
  // registration arrives in device-independent pixels and every consumer (click
  // guard, capture occluders) works in physical screen pixels, so it is converted
  // here. The cockpit MUST state it: an unplaceable registration must never deny
  // a legitimate click and must never let a protected one through. Existing
  // summoner surfaces keep their historical scale-less wire shape.
  const scale = o.scale === undefined ? undefined : Number(o.scale)
  if (scale !== undefined && !(Number.isFinite(scale) && scale > 0.25 && scale < 8)) return false
  if (s === "cockpit" && scale === undefined) return false
  setCompanionUiRect({
    surface: s,
    x: scale === undefined ? x : x * scale,
    y: scale === undefined ? y : y * scale,
    width: scale === undefined ? width : width * scale,
    height: scale === undefined ? height : height * scale,
    scale,
    updatedAt: Date.now(),
  })
  return true
}

/** Stores an already-physical rect; `applyCompanionUiRectEvent` is the wire entry. */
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
 * Registrations usable for the dialog frame-pair proof: live, and carrying the
 * coordinate basis they were measured in. A scale-less registration cannot be
 * placed against capture geometry, so it never suppresses detection.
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
