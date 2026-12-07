import { randomUUID } from "node:crypto"
import { CONFIG_CHANGE_EVENT, configEvents, getConfig, type CompanionConfig, type LlmConfig } from "../config"
import { isValidSecurityArmPhrase } from "../security-arm"
import { logger } from "../logger"
import { assertCoordinateAllowed } from "./policy"
import { UNATTENDED_HARD_TTL_MS, isUnattendedArmed } from "./unattended-grant"
import { modelRouteIdentity } from "../llm/recipient"
import { isMainModelVisionReuseAllowed } from "../llm/vision-config"
import { shortHash } from "../security/redact-rules"
import { DESKTOP_IMAGE_RETENTION_DISCLOSURE } from "./image-retention-disclosure"

function applicationIdentity(cfg: CompanionConfig, token: string): string | undefined {
  try {
    const app = assertCoordinateAllowed(cfg, token)
    if (app.binary_drift) return
    return JSON.stringify([app.token, app.display_name, app.added_at, app.bundleId, app.aumid, app.exe])
  } catch { return }
}

function receiver(cfg: CompanionConfig) {
  if (!isMainModelVisionReuseAllowed(cfg.vision)) return null
  try {
    const url = new URL(cfg.llm.base_url)
    if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) return null
    return { model: cfg.llm.model_name, endpoint: url.href }
  } catch { return null }
}

function snapshot(cfg: CompanionConfig) {
  const apps = Object.keys(cfg.apps?.entries ?? {}).sort().flatMap(token => {
    const identity = applicationIdentity(cfg, token)
    return identity ? [{ token, name: cfg.apps!.entries[token].display_name, identity }] : []
  })
  return { apps, receiver: receiver(cfg), route: modelRouteIdentity(cfg.llm) }
}

type Offer = ReturnType<typeof snapshot> & { id: string; until: number }
const offers = new WeakMap<object, Offer>()
type Grant = { peer: object; offer: Offer; images: boolean; expiresAt: number; appStops: Map<string, AbortController>;
  onSettingsChange: (cfg: CompanionConfig) => void; timer: NodeJS.Timeout }
let active: Grant | undefined

export function revokeDesktopMaximum(peer?: object): boolean {
  if (peer) offers.delete(peer)
  if (!active || (peer && active.peer !== peer)) return false
  const grant = active
  active = undefined
  clearTimeout(grant.timer)
  configEvents.off(CONFIG_CHANGE_EVENT, grant.onSettingsChange)
  for (const stop of grant.appStops.values()) stop.abort()
  logger.info("computer.maximum.revoked", {})
  return true
}

function live() {
  if (active && active.expiresAt <= Date.now()) revokeDesktopMaximum()
  return active
}

export function desktopMaximumStatus(peer: object) {
  const grant = live()
  return { type: "computer.maximum.status", expiresAt: grant?.peer === peer ? grant.expiresAt : null }
}

export function reviewDesktopMaximum(peer: object, cfg = getConfig()) {
  const offer = { ...snapshot(cfg), id: randomUUID(), until: Date.now() + 300000 }
  offers.set(peer, offer)
  return { type: "computer.maximum.reviewed", review_id: offer.id, apps: offer.apps.map(({ token, name }) => ({ token, name })),
    receiver: offer.receiver,
    // #364: the image checkbox must carry the same retention disclosure as a
    // per-frame confirmation. Server-side SoT; the panel renders it verbatim.
    retention_disclosure: DESKTOP_IMAGE_RETENTION_DISCLOSURE }
}

export function armDesktopMaximum(peer: object, input: Record<string, unknown>, cfg = getConfig(), onEnded?: () => void) {
  const offer = offers.get(peer)
  offers.delete(peer)
  const now = Date.now()
  if (!offer || input.review_id !== offer.id || offer.until <= now || !isValidSecurityArmPhrase(input.confirmation_phrase) ||
      typeof input.images !== "boolean" || !offer.apps.length || (input.images && !offer.receiver) ||
      isUnattendedArmed() || live()) return { type: "computer.maximum.error", error: "授权未生效，请先解除已有桌面值守，再重新查看并确认范围。" }
  const current = snapshot(cfg)
  if (JSON.stringify(offer.apps) !== JSON.stringify(current.apps) ||
      (input.images && (!current.receiver || current.route !== offer.route))) {
    return { type: "computer.maximum.error", error: "应用或主模型配置已变更，请重新查看授权范围。" }
  }
  const appStops = new Map(offer.apps.map(app => [app.token, new AbortController()]))
  const end = () => { if (revokeDesktopMaximum(peer)) onEnded?.() }
  const onSettingsChange = (next: CompanionConfig) => {
    for (const app of offer.apps) {
      if (applicationIdentity(next, app.token) !== app.identity) appStops.get(app.token)!.abort()
    }
    if (offer.apps.every(app => appStops.get(app.token)!.signal.aborted)) end()
  }
  const timer = setTimeout(end, UNATTENDED_HARD_TTL_MS)
  timer.unref()
  active = { peer, offer, images: input.images, expiresAt: now + UNATTENDED_HARD_TTL_MS, appStops, onSettingsChange, timer }
  configEvents.on(CONFIG_CHANGE_EVENT, onSettingsChange)
  logger.info("computer.maximum.armed", { app_count: offer.apps.length, images: input.images, expires_at: active.expiresAt })
  return desktopMaximumStatus(peer)
}

export function hasDesktopMaximum() { return !!live() }

export interface DesktopMaximumPermit {
  current(): boolean
  allowsModel(model: LlmConfig): boolean
  signal: AbortSignal
  /**
   * #364: correlation reference for the send audit. Hashed review id — it can
   * neither re-arm the grant nor answer a confirmation.
   */
  auditRef(): string
}

export function desktopMaximumPermit(peer: object, token: string, ownerCurrent: () => boolean,
  configuration = getConfig): DesktopMaximumPermit | undefined {
  const grant = live()
  if (grant?.peer !== peer) return
  const app = grant.offer.apps.find(item => item.token === token)
  const signal = grant.appStops.get(token)?.signal
  if (!app || !signal) return
  const current = () => live() === grant && !signal.aborted && ownerCurrent() && applicationIdentity(configuration(), token) === app.identity
  if (!current()) return
  return { current, signal, auditRef: () => shortHash(grant.offer.id), allowsModel(model) {
    const cfg = configuration()
    return current() && grant.images && !!receiver(cfg) && modelRouteIdentity(cfg.llm) === grant.offer.route &&
      modelRouteIdentity(model) === grant.offer.route
  } }
}
