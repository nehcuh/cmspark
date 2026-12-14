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
  /** Registration time of the surface that heartbeats; such a rect expires when not refreshed. */
  updatedAt?: number
}

/**
 * A cockpit registration is only usable while it is fresh: the page heartbeats
 * it, so one that stopped arrives may no longer be where the window is.
 */
export const COMPANION_UI_RECT_TTL_MS = 90_000

const rects = new Map<CompanionUiSurface, CompanionUiRect>()
/** The connection that sent a surface's current registration. */
const owners = new Map<CompanionUiSurface, unknown>()

export function clearCompanionUiRects(): void {
  rects.clear()
  owners.clear()
}

const SURFACES = new Set<CompanionUiSurface>(["overlay", "hud", "tray", "pairing", "mini", "cockpit"])
const MAX_RECT_EDGE = 8192

/** Kinds of authenticated connection, as the registry is concerned. */
export type CompanionUiPeer = "extension" | "tray" | "summoner"

/**
 * The surfaces a connection may register. The cockpit rect is the extension
 * service worker's own report: only an extension connection may send or hide
 * it (#723). The tray client keeps its historical surfaces, and the summoner
 * socket stays limited to the overlay. `undefined` means every surface.
 */
export function companionUiSurfacesFor(peer: CompanionUiPeer): ReadonlySet<CompanionUiSurface> | undefined {
  if (peer === "extension") return undefined
  if (peer === "summoner") return new Set<CompanionUiSurface>(["overlay"])
  return new Set<CompanionUiSurface>([...SURFACES].filter((surface) => surface !== "cockpit"))
}

export function applyCompanionUiRectEvent(
  raw: unknown,
  opts?: { allowSurfaces?: ReadonlySet<string>; owner?: unknown },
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
    // Only the cockpit heartbeats its rect, so only its registration can go
    // stale. The other surfaces are reported when their window is shown or
    // hidden and are replaced, never left to expire.
    updatedAt: s === "cockpit" ? Date.now() : undefined,
  })
  // The registration follows its last sender.
  if (opts?.owner === undefined) owners.delete(s)
  else owners.set(s, opts.owner)
  return true
}

/** Stores an already-physical rect; `applyCompanionUiRectEvent` is the wire entry. */
export function setCompanionUiRect(
  next: CompanionUiRect | { surface: CompanionUiSurface; hidden: true },
): void {
  if ("hidden" in next && next.hidden) {
    rects.delete(next.surface)
    owners.delete(next.surface)
    return
  }
  const r = next as CompanionUiRect
  if (!(r.width > 0 && r.height > 0)) {
    rects.delete(r.surface)
    owners.delete(r.surface)
    return
  }
  rects.set(r.surface, r)
  // A direct store has no sender: it belongs to no connection.
  owners.delete(r.surface)
}

/**
 * Drops the registrations that `owner` — the connection that sent them — still
 * holds, and names the surfaces released (#723). A surface belongs to the
 * connection that last registered it, so the close of any other connection (a
 * second panel, the tray client, the superseded socket of a reconnect) leaves
 * it alone. Registrations without a sender belong to no connection and stay.
 *
 * The cockpit is the exception: Chrome suspends and restarts its worker by
 * design, so its rect stays when that worker's socket closes; only the closed
 * socket is forgotten. The registration ends on the extension's explicit hidden
 * report, on its 90 second heartbeat expiry, or on a companion restart. Every
 * other surface still leaves with its own connection.
 */
export function releaseCompanionUiRects(owner: unknown): CompanionUiSurface[] {
  const released: CompanionUiSurface[] = []
  if (owner === undefined || owner === null) return released
  for (const [surface, holder] of owners) {
    if (holder !== owner) continue
    owners.delete(surface)
    if (surface === "cockpit") continue
    rects.delete(surface)
    released.push(surface)
  }
  return released
}

export function getCompanionUiRects(now = Date.now()): CompanionUiRect[] {
  const live: CompanionUiRect[] = []
  for (const [surface, rect] of rects) {
    if (rect.updatedAt !== undefined && now - rect.updatedAt > COMPANION_UI_RECT_TTL_MS) {
      rects.delete(surface)
      owners.delete(surface)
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
