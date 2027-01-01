// Shared worker list + portal shell (SoT W1 — outside FocusBand overflow).

import { useEffect, useMemo, useRef, useState } from "react"
import { createPortal } from "react-dom"
import { useAgentStore } from "../store/agentStore"
import { threadHistoryRequestId } from "../../utils/thread-history"
import type { FleetWorkerView } from "../types"
import { tokens } from "../ui/tokens"
import { IconBranch, IconClose, IconRefresh } from "../ui/icons"
import { FleetReview } from "./FleetReview"
import { sendFleetChoice } from "./FleetFollowupChoice"
import {
  buildFleetStopAllMessage,
  resolveFleetScope,
  workersInFleetScope,
} from "../utils/thread-busy"

const TASK_STATUS_LABELS: Record<string, string> = {
  queued: "排队中", running: "运行中", not_started: "尚未启动", needs_collection: "待回收结果",
  collection_unavailable: "报告暂不可读，等待重收", collection_review: "报告待核对，可手动重新收取",
  completed: "已交还结果", partial: "部分结果", round_limit: "轮数已达上限", interrupted: "已中断",
  external_effect_unconfirmed: "外部效果待核对",
  external_effect_reviewed: "已核对外部效果",
  aborted: "已取消", error: "出错", failed: "未完成", security_halt: "安全阻断", circuit_breaker: "重复失败后停止", timeout: "已超时", closed: "已回收",
}

function statusLabel(status: string | undefined, llmActive?: boolean, mapBusy?: boolean, taskStatus?: string): string {
  if (taskStatus === "external_effect_unconfirmed" || taskStatus === "external_effect_reviewed") return TASK_STATUS_LABELS[taskStatus]
  if (taskStatus === "closed") return TASK_STATUS_LABELS.closed
  if (status === "holding_tabs") return "持锁中"
  if (status === "paused") return "已暂停"
  if (taskStatus && Object.hasOwn(TASK_STATUS_LABELS, taskStatus)) return TASK_STATUS_LABELS[taskStatus]
  if (llmActive || mapBusy) return "处理中"
  if (status === "idle") return "空闲"
  return status || "—"
}

function statusColor(status: string | undefined, busy?: boolean): string {
  if (status === "holding_tabs") return tokens.warningText
  if (status === "paused") return tokens.accent
  if (busy) return tokens.accent
  if (status === "idle") return tokens.textSecondary
  return tokens.textMuted
}

export function FleetWorkerList({
  onClose,
}: {
  onClose?: () => void
}) {
  const { state, dispatch } = useAgentStore()
  const fleet = state.fleet
  const allWorkers = fleet?.workers || []
  const activeId = state.activeThreadId
  const activeThread = state.threads.find((t) => t.id === activeId)
  const [refresh, setRefresh] = useState(0)

  const { scope, workers, scopedLocks } = useMemo(() => {
    const scope = resolveFleetScope(
      activeThread
        ? {
            id: activeThread.id,
            agent_role: activeThread.agent_role,
            parent_thread_id: activeThread.parent_thread_id,
            orchestrator_run_id: activeThread.orchestrator_run_id,
          }
        : activeId
          ? { id: activeId }
          : null,
      allWorkers,
    )
    const workers = workersInFleetScope(allWorkers, scope) as FleetWorkerView[]
    const allowed = new Set(workers.map((w) => w.id))
    if (activeId) allowed.add(activeId)
    const scopedLocks = (fleet?.locks || []).filter((l) =>
      allowed.has(l.holder_thread_id),
    )
    return { scope, workers, scopedLocks }
  }, [activeThread, activeId, allWorkers, fleet?.locks])

  const enterWorker = (w: FleetWorkerView) => {
    const id = threadHistoryRequestId(w.id)
    dispatch({ type: "SET_ACTIVE_THREAD", threadId: w.id, historyRequestId: id })
    chrome.runtime.sendMessage({ type: "thread.select", threadId: w.id, id })
    dispatch({ type: "SET_FLEET_LIST_OPEN", open: false })
    onClose?.()
  }

  // #502 E Inspect: inline drawer. Never switches the active thread — 查看 only
  // buffers this worker's stream (useWebSocket SET_INSPECT_*); 进入子任务 above
  // stays the explicit thread switch.
  const inspectWorker = (w: FleetWorkerView) => {
    if (state.inspectedWorkerId === w.id) {
      dispatch({ type: "CLEAR_INSPECT" })
      return
    }
    dispatch({ type: "SET_INSPECT_WORKER", workerId: w.id })
  }

  const stopBuilt = useMemo(() => buildFleetStopAllMessage(scope), [scope])

  const stopAll = () => {
    if (!window.confirm(stopBuilt.confirmText)) {
      return
    }
    const payload: {
      type: "fleet.stop_all"
      orchestrator_run_id?: string
      parent_thread_id?: string
    } = { type: "fleet.stop_all" }
    if (stopBuilt.orchestrator_run_id) {
      payload.orchestrator_run_id = stopBuilt.orchestrator_run_id
    }
    if (stopBuilt.parent_thread_id) {
      payload.parent_thread_id = stopBuilt.parent_thread_id
    }
    chrome.runtime.sendMessage(payload)
  }

  const review = activeThread?.cooperation_review
  const run = activeThread?.orchestrator_run_id ?? null
  const target = activeThread && !activeThread.parent_thread_id && activeThread.agent_role !== "worker" &&
    (run || review) ? {
      thread: activeThread.id, run, plan: review?.plan_id,
      stamp: JSON.stringify([activeThread.updated_at, review?.input_revision, workers.map(w =>
        [w.id, w.task_status, w.paused, w.external_effect_review_id])]),
    } : null

  return (
    <div style={styles.panel} data-fleet-worker-list>
      <style>{`
        .cm-review-task summary::-webkit-details-marker { display: none }
        .cm-review-task summary svg { align-self: center }
        .cm-review-task[open] summary svg { transform: rotate(90deg) }
        [data-fleet-worker-list] :is(button, summary):hover { text-decoration: underline }
        [data-fleet-worker-list] :is(button, summary):focus-visible { outline: 2px solid ${tokens.accent}; outline-offset: 1px }
        [data-fleet-worker-list] button:disabled { opacity: .55; cursor: default !important }
      `}</style>
      <div style={styles.panelHead}>
        <strong style={{ fontSize: 16 }}>子任务</strong>
        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <button
            type="button"
            style={styles.link}
            onClick={() => {
              setRefresh(v => v + 1)
              chrome.runtime.sendMessage({ type: "fleet.status" })
            }}
          >
            <IconRefresh size={15} /> 刷新
          </button>
          <button type="button" style={styles.link} aria-label="关闭" onClick={() => onClose?.()}>
            <IconClose size={17} />
          </button>
        </div>
      </div>
      <div style={styles.scroller}>
        {target && <FleetReview target={target} key={refresh} />}
        {workers.length === 0 && <div style={styles.empty}>这个对话还没有启动子任务。</div>}
        {workers.length > 0 && <div style={styles.kicker}>执行记录</div>}
        <ul style={styles.list}>
          {workers.map((w) => {
            const busy = !!state.threadBusyById[w.id] || !!w.llm_active
            const finished = !busy && !!w.task_status && ["completed", "partial", "closed", "aborted", "failed", "error",
              "interrupted", "security_halt", "timeout", "circuit_breaker", "round_limit", "needs_collection"].includes(w.task_status)
            const parentId = w.parent_thread_id
            const reviewId = w.external_effect_review_id
            return (
              <li key={w.id} style={styles.item}>
                <div style={styles.row}>
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 6, fontWeight: 600, fontSize: 13 }}>
                    <IconBranch size={13} /> {w.agent_role === "orchestrator" ? "主对话 · " : ""}
                    {w.alias || w.id.slice(0, 8)}
                    {w.worker_role_label ? ` · ${w.worker_role_label}` : ""}
                  </span>
                  <span style={{ fontSize: 12, color: w.task_status === "external_effect_unconfirmed" ? tokens.warningText : statusColor(w.status, busy) }}>
                    {statusLabel(w.status, w.llm_active, state.threadBusyById[w.id], w.task_status)}
                    {w.parent_wait_timed_out && w.task_status === "running" ? " · 主对话已先汇总" : ""}
                  </span>
                </div>
                <div style={styles.sub}>
                  线程 {w.id.slice(0, 8)}{w.id.length > 8 ? "…" : ""}
                  {w.tab_locks?.length
                    ? ` · 锁定标签页 ${w.tab_locks.map((t) => t.tab_id).join(",")}`
                    : ""}
                </div>
                {w.task_status === "external_effect_unconfirmed" && (
                  <div style={{ ...styles.sub, color: tokens.warningText }}>
                    {w.external_effect_tools?.join("、") || "外部工具"} 在中断前未收到回执，操作可能已经生效。请先核实外部状态，再决定是否新开尝试。
                  </div>
                )}
                {w.task_status === "external_effect_reviewed" && (
                  <div style={styles.sub}>若仍需执行，请在主对话发起新尝试。</div>
                )}
                <div style={styles.actions}>
                  {w.task_status === "external_effect_unconfirmed" && reviewId && parentId && (
                    <button type="button" style={styles.smallBtn} onClick={() => void sendFleetChoice({
                      thread_id: parentId, worker_id: w.id, offer_id: reviewId, action: "verify_external_effect",
                    })}>
                      已核对，允许新开尝试
                    </button>
                  )}
                  <button
                    type="button"
                    style={styles.smallBtn}
                    aria-expanded={state.inspectedWorkerId === w.id}
                    onClick={() => inspectWorker(w)}
                  >
                    查看
                  </button>
                  <button type="button" style={styles.smallBtn} onClick={() => enterWorker(w)}>
                    {w.task_status === "closed" ? "查看历史" : "进入子任务"}
                  </button>
                  {w.agent_role === "worker" && w.task_status !== "closed" && (!finished || w.paused) &&
                    w.task_status !== "external_effect_unconfirmed" && w.task_status !== "external_effect_reviewed" &&
                    (w.paused ? (
                      <button
                        type="button"
                        style={styles.smallBtn}
                        onClick={() =>
                          chrome.runtime.sendMessage({ type: "worker.resume", worker_id: w.id })
                        }
                      >
                        恢复
                      </button>
                    ) : (
                      <button
                        type="button"
                        style={styles.smallBtn}
                        onClick={() =>
                          chrome.runtime.sendMessage({ type: "worker.pause", worker_id: w.id })
                        }
                      >
                        暂停
                      </button>
                    ))}
                  {!finished && w.task_status !== "closed" && <button
                    type="button"
                    style={{ ...styles.smallBtn, color: tokens.dangerText }}
                    onClick={() => {
                      chrome.runtime.sendMessage({
                        type: "chat.abort",
                        threadId: w.id,
                        thread_id: w.id,
                      })
                      chrome.runtime.sendMessage({ type: "fleet.status" })
                    }}
                  >
                    停止该子任务
                  </button>}
                </div>
                {state.inspectedWorkerId === w.id && (
                  <WorkerInspectPanel
                    w={w}
                    latestTool={state.inspectLatestTool}
                    tokenTail={state.inspectTokenTail}
                  />
                )}
              </li>
            )
          })}
        </ul>
        {scopedLocks.length > 0 && (
          <div style={{ marginTop: 8 }}>
            <div style={styles.panelHead}>
              <span>标签页锁定</span>
            </div>
            <ul style={styles.list}>
              {scopedLocks.map((l) => (
                <li key={l.tab_id} style={styles.item}>
                  <div style={styles.row}>
                    <code style={{ fontSize: 10 }}>标签页 {l.tab_id}</code>
                    <span style={{ fontSize: 10 }}>{l.state}</span>
                  </div>
                  <div style={styles.sub}>持有线程 {l.holder_thread_id?.slice(0, 10)}…</div>
                  <button
                    type="button"
                    style={{ ...styles.smallBtn, marginTop: 4 }}
                    title="强制释放锁（其它 agent 可占用该 tab）"
                    onClick={() =>
                      chrome.runtime.sendMessage({
                        type: "tab.force_release",
                        tab_id: l.tab_id,
                        by: "user",
                      })
                    }
                  >
                    强制释放锁
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
      <div style={styles.footer}>
        <button
          type="button"
          style={styles.dangerBtn}
          onClick={stopAll}
          disabled={workers.filter((w) => w.agent_role === "worker").length === 0}
          title={
            workers.filter((w) => w.agent_role === "worker").length === 0
              ? "当前会话无子任务可停"
              : stopBuilt.stopTitle
          }
        >
          停止全部子任务
        </button>
        <button
          type="button"
          style={styles.link}
          onClick={() => chrome.runtime.sendMessage({ type: "cockpit.open" })}
        >
          确认台
        </button>
      </div>
    </div>
  )
}

/**
 * #502 E Inspect drawer — inline, view-only. Brief (first user ask, ≤160 chars,
 * from the fleet snapshot) + live latest tool + lock count; the 本轮输出 tail
 * (last ~800 answer chars, mono 11px) stays collapsed until asked. No system
 * prompt, no tool.progress tails, never switches the active thread.
 */
function WorkerInspectPanel({
  w,
  latestTool,
  tokenTail,
}: {
  w: FleetWorkerView
  latestTool: string
  tokenTail: string
}) {
  const [tailOpen, setTailOpen] = useState(false)
  const brief = (typeof w.brief === "string" && w.brief) || w.worker_role_label || ""
  return (
    <div style={styles.inspectPanel} data-testid="worker-inspect-panel">
      {brief ? <div style={styles.inspectBrief}>{brief}</div> : null}
      <div style={styles.inspectMeta}>
        {`最近工具 ${latestTool || w.latest_tool || "—"}`}
        {w.tab_locks?.length ? ` · 锁 ${w.tab_locks.length}` : ""}
      </div>
      {tokenTail ? (
        <div style={{ marginTop: 4 }}>
          <button
            type="button"
            style={styles.link}
            aria-expanded={tailOpen}
            onClick={() => setTailOpen((v) => !v)}
          >
            本轮输出
          </button>
          {tailOpen ? <pre style={styles.inspectTail}>{tokenTail}</pre> : null}
        </div>
      ) : (
        <div style={styles.inspectMeta}>本轮输出 · 暂无</div>
      )}
    </div>
  )
}

/** Portal overlay when state.fleetListOpen — not nested under FocusBand overflow. */
export function FleetWorkerListPortal() {
  const { state, dispatch } = useAgentStore()
  const open = state.fleetListOpen
  const rootRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (!open) return
    const previous = document.activeElement
    const buttons = () => Array.from(rootRef.current?.querySelectorAll<HTMLElement>("button:enabled,summary") ?? [])
      .filter(el => el.getClientRects().length > 0)
    buttons()[0]?.focus({ preventScroll: true })
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Tab" && rootRef.current?.contains(document.activeElement)) {
        const order = buttons()
        const end = e.shiftKey ? order[0] : order.at(-1)
        if (end && document.activeElement === end) {
          e.preventDefault()
          const start = e.shiftKey ? order.at(-1) : order[0]
          start?.focus()
        }
      }
      if (e.key === "Escape") dispatch({ type: "SET_FLEET_LIST_OPEN", open: false })
    }
    window.addEventListener("keydown", onKey)
    return () => {
      window.removeEventListener("keydown", onKey)
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true })
    }
  }, [open, dispatch])

  if (!open || typeof document === "undefined") return null

  return createPortal(
    <div
      ref={rootRef}
      style={styles.overlay}
      role="dialog"
      aria-label="子任务列表"
      aria-modal="true"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          dispatch({ type: "SET_FLEET_LIST_OPEN", open: false })
        }
      }}
    >
      <div style={styles.portalCard}>
        <FleetWorkerList
          onClose={() => dispatch({ type: "SET_FLEET_LIST_OPEN", open: false })}
        />
      </div>
    </div>,
    document.body,
  )
}

const styles: Record<string, React.CSSProperties> = {
  overlay: {
    position: "fixed",
    inset: 0,
    zIndex: 10050,
    background: "rgba(20,24,32,0.30)",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
  },
  portalCard: {
    width: "min(500px, calc(100vw - 24px))",
    borderRadius: 16,
    boxShadow: "0 14px 50px rgba(0,0,0,0.20)",
    background: tokens.bgElevated,
    color: tokens.text,
  },
  panel: {
    display: "flex", flexDirection: "column", maxHeight: "min(810px, 92vh)",
    padding: "0 16px", fontFamily: tokens.font, overflowWrap: "anywhere",
  },
  scroller: { minHeight: 0, overflowY: "auto", overscrollBehavior: "contain", margin: "0 -5px", padding: "12px 5px" },
  panelHead: {
    display: "flex", justifyContent: "space-between", alignItems: "center",
    fontSize: 13, color: tokens.text, padding: "10px 0", borderBottom: `1px solid ${tokens.border}`,
  },
  empty: { fontSize: 13, color: tokens.textSecondary, padding: "8px 0" },
  kicker: { fontSize: 13, fontWeight: 600, marginBottom: 4, color: tokens.textSecondary },
  list: {
    listStyle: "none",
    margin: 0,
    padding: 0,
    display: "flex",
    flexDirection: "column",
    gap: 6,
  },
  item: { padding: "10px 0", borderTop: `1px solid ${tokens.border}` },
  row: { display: "flex", justifyContent: "space-between", gap: 6, flexWrap: "wrap" },
  sub: { fontSize: 12, color: tokens.textSecondary, marginTop: 3, lineHeight: 1.6 },
  actions: { display: "flex", gap: 6, marginTop: 8, flexWrap: "wrap" },
  inspectPanel: {
    marginTop: 6,
    padding: "6px 8px",
    borderRadius: tokens.radiusSm,
    border: `1px solid ${tokens.border}`,
    background: tokens.bgMuted,
  },
  inspectBrief: { fontSize: 11, color: tokens.text, lineHeight: 1.45 },
  inspectMeta: { fontSize: 10, color: tokens.textMuted, marginTop: 2 },
  inspectTail: {
    margin: "4px 0 0",
    padding: "6px 8px",
    fontFamily: tokens.fontMono,
    fontSize: 11,
    lineHeight: 1.4,
    whiteSpace: "pre-wrap",
    wordBreak: "break-all",
    maxHeight: 120,
    overflowY: "auto",
    background: tokens.bgElevated,
    borderRadius: tokens.radiusSm,
    color: tokens.text,
  },
  smallBtn: {
    fontSize: 12, minHeight: 30, padding: "4px 9px", borderRadius: 7, border: `1px solid ${tokens.border}`,
    background: tokens.bg, cursor: "pointer", color: tokens.text,
  },
  link: {
    display: "inline-flex", alignItems: "center", justifyContent: "center", gap: 5, minHeight: 32,
    border: "none", background: "transparent", color: tokens.accent, cursor: "pointer", fontSize: 13, padding: "5px 7px",
  },
  footer: {
    display: "flex", gap: 8, flexWrap: "wrap", justifyContent: "space-between", padding: "10px 0",
    alignItems: "center", borderTop: `1px solid ${tokens.border}`,
  },
  dangerBtn: {
    fontSize: 13, padding: "7px 11px", borderRadius: 8, border: "none",
    background: tokens.dangerSoft, color: tokens.dangerText, cursor: "pointer",
  },
}
