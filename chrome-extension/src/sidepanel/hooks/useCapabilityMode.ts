import { useEffect, useRef, useMemo, useState } from "react"
import { useAgentStore } from "../store/agentStore"
import {
  DEFAULT_QUIESCENCE_MS,
  deriveCapabilityLevel,
  levelBadgeLabel,
  levelEscalateToast,
  type ModeInput,
} from "../mode/mode-controller"
import type { CapabilityLevel } from "../types"

function useStateTick(ms: number): number {
  const [tick, setTick] = useState(0)
  useEffect(() => {
    const id = setInterval(() => setTick((t) => t + 1), ms)
    return () => clearInterval(id)
  }, [ms])
  return tick
}

export function useCapabilityMode(
  onEscalate?: (msg: string) => void,
): { level: CapabilityLevel; badgeLabel: string } {
  const { state } = useAgentStore()
  const tick = useStateTick(5000)

  const level = useMemo(() => {
    const task = state.computerTask
    const input: ModeInput = {
      now: Date.now(),
      computerTaskStatus: task?.status ?? null,
      computerTaskFinishedAt: task?.finishedAt ?? null,
      pendingConfirmToolNames: Array.isArray(state.pendingSecurityConfirmations)
        ? state.pendingSecurityConfirmations.map((c) => c.tool_name)
        : [],
      lastBrowserToolAt: state.lastBrowserToolAt,
      quiescenceMs: DEFAULT_QUIESCENCE_MS,
      modePin: state.modePin,
    }
    return deriveCapabilityLevel(input)
  }, [
    state.computerTask?.status,
    state.computerTask?.finishedAt,
    state.pendingSecurityConfirmations,
    state.lastBrowserToolAt,
    state.modePin,
    tick,
  ])

  // A pending confirmation can precede a real desktop task or be denied.
  // Only a running task supplies the start notification, even after a pin.
  const status = state.computerTask?.status ?? null
  const runningId = status === "running" || status === "paused" ? state.computerTask?.taskId : undefined
  const prevRef = useRef<{ level: CapabilityLevel; runningId?: string } | null>(null)
  useEffect(() => {
    const prev = prevRef.current
    prevRef.current = { level, runningId }
    if (!prev) return
    if ((level === "browser" && prev.level === "chat") ||
        (level === "computer" && runningId && prev.runningId !== runningId)) {
      const msg = levelEscalateToast(level, status)
      if (msg) onEscalate?.(msg)
    }
  }, [level, runningId, status, onEscalate])

  const live =
    state.computerTask?.status === "running" ||
    state.computerTask?.status === "paused"
  return { level, badgeLabel: levelBadgeLabel(level, { live }) }
}
