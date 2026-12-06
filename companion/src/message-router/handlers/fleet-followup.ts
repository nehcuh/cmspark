import { buildFleetSnapshot } from "../../orchestrator/fleet"
import { chooseFleetFollowup, fleetFollowupView, retryFleetReads, type FleetFollowupAction } from "../../orchestrator/fleet-continuity"
import { stopThreadWork } from "../../threads/stop-thread-work"
import { verifyWorkerExternalEffect } from "../../orchestrator/worker-external-effect"
import type { ThreadManager } from "../../threads/thread-manager"

type Session = { surface?: string; isCurrentSession?: () => boolean; broadcast?: (frame: unknown) => void }

export async function handleFleetFollowupChoice(
  request: { thread_id: string; offer_id: string; worker_id?: string; action: FleetFollowupAction | "stop" | "reread" | "verify_external_effect"; user_gesture?: boolean },
  tm: ThreadManager,
  session?: Session,
) {
  if (session?.surface !== "panel" || session.isCurrentSession?.() !== true || request.user_gesture !== true) {
    return { type: "error", error: "需要在主对话中选择子任务的后续处理方式" }
  }
  let ok = false
  if (request.action === "verify_external_effect") {
    ok = !!request.worker_id && verifyWorkerExternalEffect(tm, request.thread_id, request.worker_id, request.offer_id)
  } else if (request.action === "stop" || request.action === "reread") {
    const parent = tm.get(request.thread_id)
    if (parent && fleetFollowupView(tm, parent)?.control_id === request.offer_id) {
      if (request.action === "stop") {
        await stopThreadWork(parent.id, { threadManager: tm, reason: "fleet.followup.stop" })
        ok = true
      } else ok = retryFleetReads(tm, parent.id)
    }
  } else ok = chooseFleetFollowup(tm, request.thread_id, request.offer_id, request.action)
  const snapshot = buildFleetSnapshot(tm)
  if (ok) session.broadcast?.(snapshot)
  return ok ? snapshot : { ...snapshot, followup_error: { thread_id: request.thread_id, message: "子任务状态已更新，请使用当前选项。" } }
}
