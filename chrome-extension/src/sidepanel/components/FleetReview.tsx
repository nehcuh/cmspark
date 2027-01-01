import { useEffect, useState, type CSSProperties } from "react"
import type { ReviewCriterion, ReviewPlan, ReviewTask } from "../../shared/orchestrator/fleet-review"
import { IconChevronRight } from "../ui/icons"
import { tokens } from "../ui/tokens"

const gateLabels: Record<string, string> = {
  CONFLICTING_EVIDENCE: "支持与反证冲突", REFUTED: "发现反证",
  INPUT_VERSION_MISMATCH: "证据版本不符", REQUIRED_QUOTE_MISSING: "缺少指定原文",
  NO_VERIFIED_SUPPORT: "缺少可核对的证据", REVIEW_REQUIRED: "等待评审",
  OBSERVATION_REFERENCE_REQUIRED: "评审未引用有效记录", INSUFFICIENT_INDEPENDENT_SOURCES: "独立来源不足",
  SUPPORTED: "证据条件已满足",
}

export function reviewState(t: ReviewTask): string {
  if (t.accepted) return "已通过"
  if (t.next_action === "verify_external_effect") return "需核实外部操作"
  if (t.inputs_stale) return "输入已变更"
  if (t.blocked_by.length) return "等待上游"
  if (t.resource_blockers.length) return "资源占用中"
  if (!t.required_capabilities_available) return "缺少工具权限"
  if (t.runtime_status === "running") return "执行中"
  if (t.runtime_status === "paused") return "已暂停"
  if (t.next_action === "collect_handback") return "待收取结果"
  if (t.conflicts.length || t.criteria.some(c => c.gate?.counterexamples)) return "需复核"
  if (t.next_action === "review_result") return "等待评审"
  if (!t.attempts_remaining) return "尝试已用完"
  return t.attempts_remaining === 3 ? "尚未开始" : "需补证"
}

function Criterion({ check }: { check: ReviewCriterion }) {
  const { decision, gate, observations } = check
  const alternative = check.any_of && !check.missing && (!decision?.passed || (gate && gate.reason !== "SUPPORTED"))
  return <div style={styles.check}>
    <div style={{ fontWeight: 550 }}>条件 · {check.description}</div>
    <div style={{ color: check.missing ? tokens.warningText : tokens.textSecondary }}>
      {alternative ? "同组已有其他条件通过" : gate ? gateLabels[gate.reason] || "待核对"
        : decision ? decision.passed ? "评审通过" : "评审未通过" : "等待评审"}
      {gate && <> · 目标版本 <bdi>{gate.expected_version}</bdi></>}
    </div>
    {gate && <div style={styles.meta}>
      {`有效支持 ${gate.cited} 条 · 独立来源 ${gate.independent_sources}/${gate.required}`}
      {gate.cited > gate.independent_sources ? "（同源或来源未明已合并）" : ""}
      {gate.counterexamples > 0 && <strong style={{ color: tokens.dangerText }}> · 反证 {gate.counterexamples} 条</strong>}
    </div>}
    {observations.map((o, i) => {
      const stale = gate && gate.expected_version !== o.version
      const valid = o.verification === "traced"
      const label = !valid ? "未核实" : stale ? "版本不符" : o.relation === "refutes" ? "反证"
        : o.literal_matched === false ? "原文不符" : o.relation === "supports" ? "支持" : "未定"
      return <div key={i} style={styles.proof}>
        <span style={{ color: label === "反证" ? tokens.dangerText : tokens.textSecondary }}>{label}</span>
        <div>
          <bdi style={styles.mono}>{o.locator}</bdi>
          <div style={styles.meta}>第 {o.attempt} 次 · <bdi>{o.version}</bdi> · {o.cited ? "评审已引用" : "未引用"}</div>
        </div>
      </div>
    })}
    {decision && <div style={styles.meta}>
      {`第 ${decision.attempt} 次评审${decision.passed ? "认可" : "未通过"} · `}
      <bdi>{decision.reason}</bdi>
      {!gate && `（${decision.references} 条依据）`}
    </div>}
  </div>
}

export function ReviewContents({ plan, checkedAt }: { plan: ReviewPlan; checkedAt: string }) {
  const accepted = plan.tasks.filter(t => t.accepted).length
  const label = plan.accepted ? "已通过" : plan.outcome === "stopped" ? "已停止"
    : plan.outcome === "needs_review" ? "需复核" : "待验收"
  const firstGap = plan.tasks.find(t => !t.accepted && t.attempts_remaining < 3)
  return <section aria-label="协作验收" style={styles.section}>
    <div style={styles.heading}>
      <strong>验收进度　{accepted}/{plan.tasks.length}</strong>
      <span style={{ color: plan.accepted ? tokens.successText : tokens.warningText }}>{label}</span>
    </div>
    {plan.objective && <div style={{ marginBottom: 4 }}><bdi>{plan.objective}</bdi></div>}
    <div style={styles.meta}>第 {plan.input_revision + 1} 版输入 · {new Date(checkedAt).toLocaleTimeString("zh-CN", { hour12: false })} 核对</div>
    <div style={{ marginTop: 10 }}>
      {plan.tasks.map(t => <details key={t.id} open={t === firstGap} className="cm-review-task" style={styles.row}>
        <summary style={styles.summary}>
          <IconChevronRight size={14} />
          <span><bdi>{t.goal}</bdi></span>
          <span style={{ color: t.accepted ? tokens.successText : t === firstGap ? tokens.warningText : tokens.textSecondary }}>{reviewState(t)}</span>
        </summary>
        <div style={styles.detail}>
          <div style={styles.meta}>
            <bdi>{t.id}</bdi>{!t.accepted && <> · 剩余 {t.attempts_remaining} 次尝试</>}
            {t.worker_id && <> · 线程 <bdi>{t.worker_id.slice(0, 8)}</bdi></>}
          </div>
          {t.inputs_stale && <div>输入已变更，旧结果已失效。</div>}
          {t.blocked_by.length > 0 && <div>等待 {t.blocked_by.join("、")} 通过验收</div>}
          {t.resource_blockers.length > 0 && <div>等待 {t.resource_blockers.join("、")} 释放资源</div>}
          {t.conflicts.map((v, i) => <div key={i} style={{ color: tokens.dangerText }}>冲突 · <bdi>{v}</bdi></div>)}
          {t.criteria.map(c => <Criterion key={c.id} check={c} />)}
        </div>
      </details>)}
    </div>
    <p style={{ ...styles.meta, margin: "10px 0 0" }}>系统核对记录、版本和来源。结论是否合理仍需人工判断。</p>
  </section>
}

type Target = { thread: string; run: string | null; plan?: string; stamp: string }
type Reply = { plan: ReviewPlan | null; checkedAt: string } | "pending" | "error"

/** One pull per open or explicit refresh. The regular fleet feed may
 * invalidate the snapshot but must never start another transcript scan. */
export function FleetReview({ target }: { target: Target }) {
  const [opened] = useState(target)
  const [reply, setReply] = useState<Reply>("pending")
  useEffect(() => {
    const id = crypto.randomUUID()
    let active = true
    const dispose = () => {
      active = false
      clearTimeout(timer)
      chrome.runtime.onMessage.removeListener(receive)
    }
    const finish = (value: Reply) => {
      if (!active) return
      dispose()
      setReply(value)
    }
    const receive = (msg: any, sender: chrome.runtime.MessageSender) => {
      if (sender?.id !== chrome.runtime.id || sender.tab || msg?.id !== id) return
      if (msg.type === "error") return finish("error")
      if (msg.type !== "fleet.review" || msg.thread_id !== opened.thread || msg.run_id !== opened.run ||
          !Object.hasOwn(msg, "plan")) return
      if (msg.plan && opened.plan && msg.plan.id !== opened.plan) return finish("error")
      finish({ plan: msg.plan, checkedAt: msg.checked_at })
    }
    const timer = setTimeout(() => finish("error"), 10_000)
    chrome.runtime.onMessage.addListener(receive)
    try {
      chrome.runtime.sendMessage({ type: "fleet.review", thread_id: opened.thread, run_id: opened.run,
        plan_id: opened.plan, id, user_gesture: true }, ack => {
        if (chrome.runtime.lastError || ack?.ok !== true) finish("error")
      })
    } catch { finish("error") }
    return dispose
  }, [opened])

  if (opened.thread !== target.thread || opened.run !== target.run || opened.plan !== target.plan || opened.stamp !== target.stamp) {
    return <div role="status" style={styles.note}>子任务状态已变更，刷新后查看最新验收结果。</div>
  }
  if (reply === "pending") return <div role="status" style={styles.note}>正在核对依据…</div>
  if (reply === "error") return <div role="status" style={styles.note}>暂时无法核对验收结果，请刷新重试。</div>
  return reply.plan ? <ReviewContents plan={reply.plan} checkedAt={reply.checkedAt} /> : null
}

const styles: Record<string, CSSProperties> = {
  section: { marginBottom: 16, lineHeight: 1.6, fontSize: 13, overflowWrap: "anywhere" },
  heading: { display: "flex", alignItems: "baseline", justifyContent: "space-between", marginBottom: 6, fontSize: 14, fontVariantNumeric: "tabular-nums" },
  row: { borderTop: `1px solid ${tokens.border}` },
  summary: { listStyle: "none", display: "grid", gridTemplateColumns: "14px minmax(0,1fr) auto", gap: 8, alignItems: "baseline", cursor: "pointer", padding: "10px 0" },
  detail: { background: tokens.bgMuted, padding: "10px 12px", marginBottom: 10, borderRadius: 8 },
  check: { marginTop: 8, display: "grid", gap: 4 },
  proof: { display: "grid", gridTemplateColumns: "4.25em minmax(0,1fr)", gap: 8, padding: "6px 0", borderTop: `1px solid ${tokens.border}` },
  mono: { font: `12px ${tokens.fontMono}` },
  meta: { color: tokens.textSecondary, fontSize: 12, fontVariantNumeric: "tabular-nums" },
  note: { color: tokens.textSecondary, fontSize: 13, margin: "0 0 12px" },
}
