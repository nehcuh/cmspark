// #944 历史面板的纯逻辑与单事件导出通道（node:test）。
//
// 覆盖消费者可见的行为：筛选、事件链关联、旧数据与读取失败的可分辨状态，
// 以及「事件包回执 vs 列表刷新回执」的分路。组件渲染不在这里测。

import test from "node:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import assert from "node:assert/strict"
import {
  DEFAULT_HISTORY_FILTERS,
  attemptErrorLabel,
  attemptErrorTextLabel,
  attributionLabel,
  eventForOperation,
  eventsQuery,
  filterEvents,
  evidenceLines,
  failureClassLabel,
  filterOperations,
  isLegacyOperation,
  operationsQuery,
  operationErrorCodeLabel,
  operationErrorTextLabel,
  operationResultLabel,
  operationEvidenceLines,
  outcomeLabel,
  readBanner,
  readStateFromMessage,
  stageLabel,
  terminalLabel,
  toIsoBound,
} from "../src/sidepanel/components/history-panel-model"
import {
  cancelHistoryExport,
  cancelHistoryRangeExport,
  deliverHistoryExport,
  deliverHistoryRangeExport,
  exportFailureText,
  exportText,
  isExportFailure,
  isRangeExportFailure,
  rangeExportFailureText,
  rangeExportText,
  requestHistoryExport,
  requestHistoryRangeExport,
} from "../src/sidepanel/components/history-export-channel"
import type { FailureEvent, OperationRecord } from "../src/sidepanel/types"

const operation = (over: Partial<OperationRecord> = {}): OperationRecord => ({
  id: 1,
  thread_id: "t1",
  tool_name: "close_tab",
  params: "{}",
  result_summary: "",
  error: null,
  success: 0,
  duration_ms: 5,
  created_at: "2026-12-08T10:00:00.000Z",
  ...over,
})

const failureEvent = (over: Partial<FailureEvent> = {}): FailureEvent => ({
  event_id: "e1",
  schema_version: 1,
  thread_id: "t1",
  worker_id: "w1",
  run_id: "r1",
  execution_id: "x1",
  tool_name: "close_tab",
  outcome: "failed",
  stage: "execution",
  attempt_count: 3,
  first_at: "2026-12-08T10:00:00.000Z",
  last_at: "2026-12-08T10:00:20.000Z",
  last_error_code: "NOT_FOUND",
  failure_class: "not_found",
  attempts: [{
    operation_id: 1,
    tool_call_id: "call-1",
    started_at: "2026-12-08T10:00:00.000Z",
    duration_ms: 5,
    error_code: "NOT_FOUND",
    error_code_known: true,
    error_code_fingerprint: null,
    error_fingerprint: "sha256:abc123:42",
    outcome: "failed",
    failure_class: "not_found",
    stage: "execution",
    tab_id: "77",
  }],
  attribution: "correlated",
  final_terminal: "error",
  terminal_source: "current_execution",
  auto_retry: false,
  evidence: {
    source: "history.db operations",
    params_included: false,
    result_summary_included: false,
    error_text_included: false,
    error_fingerprint_only: true,
    retention_days: 30,
  },
  ...over,
})

/** datetime-local 输入是本机时间；测试里按本机时区构造，避免依赖运行机器的时区。 */
function localInput(iso: string): string {
  const at = new Date(iso)
  const pad = (value: number) => String(value).padStart(2, "0")
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}T${pad(at.getHours())}:${pad(at.getMinutes())}`
}

test("筛选：仅失败、工具子串与时间窗", () => {
  const rows = [
    operation({ id: 1, tool_name: "close_tab", success: 0 }),
    operation({ id: 2, tool_name: "get_page_text", success: 1 }),
    operation({ id: 3, tool_name: "close_tab", success: 0, created_at: "2026-12-08T09:00:00.000Z" }),
  ]
  assert.deepEqual(filterOperations(rows, { ...DEFAULT_HISTORY_FILTERS, failedOnly: true }).map(r => r.id), [1, 3])
  assert.deepEqual(filterOperations(rows, { ...DEFAULT_HISTORY_FILTERS, tool: "CLOSE" }).map(r => r.id), [1, 3])
  assert.deepEqual(
    filterOperations(rows, {
      ...DEFAULT_HISTORY_FILTERS,
      from: localInput("2026-12-08T09:30:00.000Z"),
      to: localInput("2026-12-08T10:30:00.000Z"),
    }).map(r => r.id),
    [1, 2],
  )
  // 成功行在「仅失败」下必须被排除，失败行不能因为有错误文本就漏掉。
  assert.equal(filterOperations(rows, { ...DEFAULT_HISTORY_FILTERS, failedOnly: true, tool: "page" }).length, 0)
})

test("查询参数：只有「当前线程」才带 thread_id，止界取整分钟末", () => {
  const current = operationsQuery({ ...DEFAULT_HISTORY_FILTERS, threadId: "t1" }, "t1")
  assert.equal(current.thread_id, "t1")
  assert.equal(operationsQuery(DEFAULT_HISTORY_FILTERS, "t1").thread_id, undefined)
  // 线程已切换时不能拿旧 id 去查。
  assert.equal(operationsQuery({ ...DEFAULT_HISTORY_FILTERS, threadId: "t1" }, null).thread_id, undefined)

  const bounds = toIsoBound("2026-12-08T10:00", true)
  assert.ok(bounds && bounds.endsWith(":59.999Z"), `止界应落在整分钟末：${bounds}`)
  assert.equal(toIsoBound("not-a-date", false), undefined)

  const events = eventsQuery({ ...DEFAULT_HISTORY_FILTERS, minAttempts: 0 }, "t1")
  assert.equal(events.min_attempts, 1, "最小连续次数不能低于 1")
  assert.equal(eventsQuery({ ...DEFAULT_HISTORY_FILTERS, minAttempts: 3 }, "t1").min_attempts, 3)
})

test("事件链：按操作主键归属；无调用号的旧行不猜归属", () => {
  const events = [failureEvent()] // 尝试 operation_id 1 / call-1
  assert.equal(eventForOperation(events, operation({ id: 1, tool_call_id: "call-1" }))?.event_id, "e1")
  // #944：没有 tool_call_id 就没有直接证据，不得按 thread+execution+tool 回退关联；
  // 即使主键命中也不关联——缺失或不明旧数据保持 fail-closed。
  assert.equal(eventForOperation(events, operation({ id: 1, tool_call_id: null, execution_id: "x1" })), null)
  assert.equal(eventForOperation(events, operation({ tool_call_id: null, execution_id: null })), null)
  // 主键不同、调用号也不在事件里：不关联。
  assert.equal(eventForOperation(events, operation({ id: 9, tool_call_id: "call-9" })), null)
  assert.equal(eventForOperation([failureEvent({ execution_id: "other" })], operation({ id: 9, tool_call_id: null, execution_id: "x1" })), null)
  // 尝试带可比对主键却不等于本行主键：不属于它，不按调用号回退。
  assert.equal(eventForOperation(events, operation({ id: 9, tool_call_id: "call-1" })), null)
})

test("旧数据与归属：缺关联列必须标出来", () => {
  assert.equal(isLegacyOperation(operation({ tool_call_id: null, execution_id: null })), true)
  assert.equal(isLegacyOperation(operation({ tool_call_id: "call-1" })), false)
  assert.equal(attributionLabel(failureEvent({ attribution: "legacy_unattributed" })), "旧数据·未归属执行")
  assert.equal(attributionLabel(failureEvent()), null)
  assert.ok(operationEvidenceLines(operation({ tool_call_id: null, execution_id: null })).some(line => line.includes("未猜归属")))
})

test("阶段文案：确认阶段与「其余阶段」必须分开，不能暗示工具一定执行过", () => {
  assert.match(stageLabel("confirmation"), /确认阶段（工具未执行）/)
  assert.match(stageLabel("execution"), /其余阶段（非确认通道失败）/)
  assert.equal(stageLabel(null), "—")
})

test("终态文案：被取代的执行不能借用新终态", () => {
  assert.equal(terminalLabel(failureEvent()), "终态 error")
  assert.match(terminalLabel(failureEvent({ terminal_source: "execution_superseded", final_terminal: "aborted" })), /已被取代/)
  assert.equal(terminalLabel(failureEvent({ terminal_source: "unknown", final_terminal: null })), "终态未知")
})

test("错误码与错误文本：未知码只显示指纹，脱敏文本不伪装成原文", () => {
  const attempt = failureEvent().attempts[0]
  assert.equal(attemptErrorLabel(attempt), "NOT_FOUND")
  assert.match(attemptErrorLabel({ ...attempt, error_code: null, error_code_known: false, error_code_fingerprint: "sha256:dead:7" }), /未知码.*sha256:dead:7/)
  assert.equal(attemptErrorLabel({ ...attempt, error_code: null, error_code_known: false, error_code_fingerprint: null }), "无错误码")
  assert.match(attemptErrorTextLabel(attempt), /已脱敏/)
  assert.equal(attemptErrorTextLabel({ ...attempt, error_fingerprint: null }), "无错误文本")
  assert.equal(outcomeLabel("denied"), "已拒绝")
  assert.equal(outcomeLabel("cancelled"), "已取消")
  assert.equal(failureClassLabel("timeout"), "超时")
})

test("读取失败与空列表必须可分辨", () => {
  assert.equal(readBanner({ status: "ready" }), null)
  assert.equal(readBanner({ status: "idle" }), null)
  assert.equal(readBanner({ status: "loading" })?.tone, "muted")
  const unreadable = readBanner({ status: "unreadable", error: "history.db 不可读" })
  assert.equal(unreadable?.tone, "danger")
  assert.match(unreadable?.text ?? "", /读取历史失败.*这不是「暂无记录」/)
  assert.equal(readStateFromMessage({ unreadable: true, error: "x" }).status, "unreadable")
  assert.equal(readStateFromMessage({ error: "boom" }).status, "error")
  assert.equal(readStateFromMessage({}).status, "ready")
})

test("证据边界：事件与操作行都写明不含哪些内容", () => {
  const lines = evidenceLines(failureEvent())
  assert.ok(lines.some(line => line.includes("schema_version 1")))
  assert.ok(lines.some(line => line.includes("不含 params、result 与错误原文")))
  assert.ok(lines.some(line => line.includes("无（拒绝与取消不得重试）")))
})

test("导出通道：单事件回执归导出，列表回执留给列表", async () => {
  cancelHistoryExport()
  const pending = requestHistoryExport("e1", "json", 200)
  // 列表刷新回执（多个事件）不能被当成导出结果。
  assert.equal(deliverHistoryExport({ events: [failureEvent(), failureEvent({ event_id: "e2" })] }), false)
  // 事件 id 不匹配也不能交付。
  assert.equal(deliverHistoryExport({ events: [failureEvent({ event_id: "e2" })] }), false)
  assert.equal(deliverHistoryExport({ events: [failureEvent()] }), true)
  const result = await pending
  assert.equal(isExportFailure(result), false)
  assert.equal(result.ok && result.events[0].event_id, "e1")
  assert.equal(result.ok && result.schema_version, 1)
  cancelHistoryExport()
})

test("导出通道：读取失败优先交给等待中的导出", async () => {
  cancelHistoryExport()
  const pending = requestHistoryExport("e1", "markdown", 200)
  assert.equal(deliverHistoryExport({ events: [], unreadable: true, error: "history.db 不可读" }), true)
  const result = await pending
  assert.equal(isExportFailure(result), true)
  assert.equal(result.ok === false && result.unreadable, true)
  assert.match(exportFailureText(result), /读取失败，导出未生成/)
  assert.equal(exportText(result), "")
  cancelHistoryExport()
})

test("导出通道：超时给出可见失败", async () => {
  cancelHistoryExport()
  const result = await requestHistoryExport("e1", "json", 5)
  assert.equal(isExportFailure(result), true)
  assert.match(exportFailureText(result), /导出失败.*超时/)
  cancelHistoryExport()
})

test("导出文本：JSON 带 schema_version，Markdown 用后端渲染", () => {
  const json = exportText({ ok: true, format: "json", events: [failureEvent()], schema_version: 1 })
  const parsed = JSON.parse(json)
  assert.equal(parsed.schema_version, 1)
  assert.equal(parsed.events[0].event_id, "e1")
  assert.equal(parsed.events[0].attempts[0].error_code, "NOT_FOUND")
  assert.equal("params" in parsed.events[0], false)
  assert.equal(exportText({ ok: true, format: "markdown", events: [failureEvent()], markdown: "# 事件包", schema_version: 1 }), "# 事件包")
})


test("时间范围导出通道：回执只交给等待中的导出", async () => {
  cancelHistoryRangeExport()
  assert.equal(deliverHistoryRangeExport({ data: [] }), false, "没有等待者时不接管")
  const pending = requestHistoryRangeExport("json", 200)
  const row = {
    id: 1, thread_id: "t1", tool_name: "close_tab", success: false, duration_ms: 5,
    created_at: "2026-12-08T10:00:00.000Z", tool_call_id: "call-1", execution_id: "x1",
    run_id: null, worker_id: null, tab_id: "77", outcome: "failed" as const,
    failure_class: "not_found" as const, stage: "execution" as const, error_code: "NOT_FOUND",
    error_code_known: true, error_code_fingerprint: null, error_fingerprint: "sha256:abc:9",
    attribution: "correlated" as const,
  }
  const evidence = {
    source: "history.db operations" as const, params_included: false as const,
    result_summary_included: false as const, error_text_included: false as const,
    error_fingerprint_only: true as const, retention_days: 30,
  }
  assert.equal(deliverHistoryRangeExport({ data: [row], schema_version: 1, evidence }), true)
  const result = await pending
  assert.equal(isRangeExportFailure(result), false)
  assert.equal(result.ok && result.data.length, 1)
  const text = rangeExportText(result)
  const parsed = JSON.parse(text)
  assert.equal(parsed.schema_version, 1)
  assert.equal(parsed.evidence.params_included, false)
  assert.equal("params" in parsed.data[0], false)
  assert.equal("error" in parsed.data[0], false)
  cancelHistoryRangeExport()
})

test("时间范围导出通道：读取失败与超时都给出可见失败", async () => {
  cancelHistoryRangeExport()
  const pending = requestHistoryRangeExport("markdown", 200)
  assert.equal(deliverHistoryRangeExport({ data: [], unreadable: true, error: "history.db 不可读" }), true)
  const unreadable = await pending
  assert.equal(isRangeExportFailure(unreadable), true)
  assert.match(rangeExportFailureText(unreadable), /读取失败，导出未生成/)
  assert.equal(rangeExportText(unreadable), "")

  const timedOut = await requestHistoryRangeExport("json", 5)
  assert.equal(isRangeExportFailure(timedOut), true)
  assert.match(rangeExportFailureText(timedOut), /导出失败.*超时/)
  cancelHistoryRangeExport()
})

test("时间范围导出通道：Markdown 用后端渲染结果", async () => {
  cancelHistoryRangeExport()
  const pending = requestHistoryRangeExport("markdown", 200)
  assert.equal(deliverHistoryRangeExport({
    data: [], markdown: "# 操作历史导出", schema_version: 1,
    evidence: {
      source: "history.db operations", params_included: false, result_summary_included: false,
      error_text_included: false, error_fingerprint_only: true, retention_days: 30,
    },
  }), true)
  const result = await pending
  assert.equal(rangeExportText(result), "# 操作历史导出")
  cancelHistoryRangeExport()
})

test("展开操作行只渲染安全字段：错误原文与未知码不进视图", () => {
  const FICTIONAL_BODY = "FICTIONAL-ERROR-BODY-9f3a: 页面正文 <p>虚构会话值</p>"
  const FICTIONAL_CODE = "FICTIONAL_CODE_9f3a"
  const row = operation({
    error: FICTIONAL_BODY,
    error_code: FICTIONAL_CODE,
    error_fingerprint: "sha256=1a2b3c4d:len=41",
    error_code_known: false,
    error_code_fingerprint: "sha256=5e6f7a8b:len=19",
  })
  const code = operationErrorCodeLabel(row)
  const text = operationErrorTextLabel(row)
  const evidence = operationEvidenceLines(row).join("\n")
  for (const rendered of [code, text, evidence]) {
    assert.equal(rendered.includes("FICTIONAL-ERROR-BODY-9f3a"), false)
    assert.equal(rendered.includes("FICTIONAL_CODE_9f3a"), false)
    assert.equal(rendered.includes("虚构会话值"), false)
  }
  assert.match(code, /未知码.*sha256=5e6f7a8b:len=19/)
  assert.match(text, /已脱敏.*sha256=1a2b3c4d:len=41/)
  // 已知诊断码仍显示明文，供用户定位。
  assert.equal(operationErrorCodeLabel(operation({ error_code: "NOT_FOUND", error_code_known: true })), "NOT_FOUND")
  // 旧行没有 known / 指纹标记：有内容但不给明文。
  const legacy = operation({ error: FICTIONAL_BODY, error_code: FICTIONAL_CODE })
  assert.equal(operationErrorCodeLabel(legacy).includes(FICTIONAL_CODE), false)
  assert.equal(operationErrorTextLabel(legacy).includes("FICTIONAL-ERROR-BODY-9f3a"), false)
  assert.equal(operationErrorTextLabel(operation()), "无错误文本")
  assert.equal(operationErrorCodeLabel(operation()), "无错误码")
  // 展开行的组件源码不得再直接渲染原文与原始错误码。
  const panelSource = readFileSync(join(__dirname, "../../src/sidepanel/components/HistoryPanel.tsx"), "utf8")
  assert.equal(panelSource.includes("op.error ?? "), false)
  assert.equal(panelSource.includes("op.error_code ?? "), false)
  assert.match(panelSource, /operationErrorCodeLabel\(op\)/)
  assert.match(panelSource, /operationErrorTextLabel\(op\)/)
})

test("混合事件显示为「混合」，各次尝试仍保留自己的分类", () => {
  assert.equal(failureClassLabel("mixed"), "混合")
  assert.equal(failureClassLabel("timeout"), "超时")
  assert.equal(failureClassLabel("network"), "网络")
  assert.equal(failureClassLabel("unknown"), "未知")
})

test("失败事件与操作列表共用「工具名筛选」：混合工具、无匹配、清空恢复", () => {
  const navigate = failureEvent({ event_id: "e-nav", tool_name: "navigate" })
  const closeTab = failureEvent({ event_id: "e-close", tool_name: "close_tab" })
  const events = [navigate, closeTab]

  // 查询参数：只有非空工具名才下发 tool_name。
  assert.equal(eventsQuery({ ...DEFAULT_HISTORY_FILTERS, tool: "navig" }, null).tool_name, "navig")
  assert.equal(eventsQuery({ ...DEFAULT_HISTORY_FILTERS, tool: "  " }, null).tool_name, undefined)
  assert.equal(eventsQuery(DEFAULT_HISTORY_FILTERS, null).tool_name, undefined)

  // 界面收窄：与操作列表同一套字面子串语义。
  assert.deepEqual(filterEvents(events, { ...DEFAULT_HISTORY_FILTERS, tool: "navig" }).map(e => e.event_id), ["e-nav"])
  assert.deepEqual(filterEvents(events, { ...DEFAULT_HISTORY_FILTERS, tool: "NAVIG" }).map(e => e.event_id), ["e-nav"])
  assert.deepEqual(filterEvents(events, { ...DEFAULT_HISTORY_FILTERS, tool: "no-such-tool" }), [])
  assert.equal(filterEvents(events, DEFAULT_HISTORY_FILTERS).length, 2, "清空筛选恢复全部事件")
  assert.equal(filterEvents(events, { ...DEFAULT_HISTORY_FILTERS, tool: "   " }).length, 2)
})

test("原始首个反例：成功行不得关联到只含失败调用的事件", () => {
  // 真实父线程形状：同一 thread + execution + tool，一条成功与一条失败是两个不同调用。
  const event = failureEvent({
    event_id: "1cbc8e4961193119",
    tool_name: "collect_handback",
    execution_id: "bc8af5b0-0602-4a06-a379-b7e5fb36b33e",
    attempt_count: 1,
    attempts: [{ ...failureEvent().attempts[0], operation_id: 9, tool_call_id: "fleet-handback-dd62d6b8" }],
  })
  const success = operation({
    id: 8, success: 1, tool_name: "collect_handback",
    tool_call_id: "fleet-handback-8740c5c9", execution_id: "bc8af5b0-0602-4a06-a379-b7e5fb36b33e",
  })
  const failure = operation({
    id: 9, success: 0, tool_name: "collect_handback",
    tool_call_id: "fleet-handback-dd62d6b8", execution_id: "bc8af5b0-0602-4a06-a379-b7e5fb36b33e",
  })
  assert.equal(eventForOperation([event], success), null, "成功行不属于任何失败组")
  assert.equal(eventForOperation([event], failure)?.event_id, "1cbc8e4961193119")
  // 按行展开的交互回归：成功行的「结果」永远是成功，即使传入事件也不借用它的结果。
  assert.equal(operationResultLabel(success, null), "成功")
  assert.equal(operationResultLabel(success, event), "成功")
  assert.equal(operationResultLabel(failure, event), outcomeLabel(event.outcome))
  assert.equal(operationResultLabel(failure, null), "失败")
})

test("成功中断连续失败、多个相邻同上下文失败组与缺调用号的旧行", () => {
  const base = failureEvent()
  const confirmationGroup = failureEvent({
    event_id: "e-confirm", stage: "confirmation", outcome: "denied",
    attempts: [{ ...base.attempts[0], operation_id: 11, tool_call_id: "call-confirm-1", stage: "confirmation", outcome: "denied" }],
  })
  const executionGroup = failureEvent({
    event_id: "e-exec", stage: "execution", outcome: "failed",
    attempts: [{ ...base.attempts[0], operation_id: 12, tool_call_id: "call-exec-1", stage: "execution", outcome: "failed" }],
  })
  const groups = [confirmationGroup, executionGroup]

  // 成功行（会关闭连续失败）不关联到任何一组。
  assert.equal(eventForOperation(groups, operation({ id: 12, success: 1, tool_call_id: "call-exec-1" })), null)

  // 多个相邻同上下文失败组：按自己的主键落到正确的一组，不落第一组。
  assert.equal(eventForOperation(groups, operation({ id: 12, tool_call_id: "call-exec-1" }))?.event_id, "e-exec")
  assert.equal(eventForOperation(groups, operation({ id: 11, tool_call_id: "call-confirm-1" }))?.event_id, "e-confirm")

  // 调用号不在任何事件里（被阈值或筛选排除）不得回退关联。
  assert.equal(eventForOperation(groups, operation({ id: 13, tool_call_id: "call-not-in-event" })), null)

  // 旧记录缺调用号：没有直接证据，不关联。
  assert.equal(eventForOperation(groups, operation({ id: 14, tool_call_id: null, execution_id: "x1" })), null)
  assert.equal(eventForOperation(groups, operation({ id: 15, tool_call_id: null, execution_id: null })), null)
})

test("真实反例：同线程跨执行复用同一调用号时按操作主键归属", () => {
  const base = failureEvent()
  const superseded = failureEvent({
    event_id: "7dcb7060f2cbb46f",
    execution_id: "286d7dbb-d056-4ec9-94df-8e0ca7564025",
    terminal_source: "execution_superseded",
    attempt_count: 1,
    attempts: [{ ...base.attempts[0], operation_id: 1, tool_call_id: "call-reuse-same", tab_id: "35500163" }],
  })
  const current = failureEvent({
    event_id: "3c01c44f1661d126",
    execution_id: "0a9b806b-52b1-4082-8d03-22df44caf434",
    terminal_source: "current_execution",
    attempt_count: 1,
    attempts: [{ ...base.attempts[0], operation_id: 2, tool_call_id: "call-reuse-same", tab_id: "35500164" }],
  })
  // 面板实际顺序：较新的事件在前；两行都叫 call-reuse-same。
  const events = [current, superseded]
  const first = operation({ id: 1, tool_call_id: "call-reuse-same", execution_id: "286d7dbb-d056-4ec9-94df-8e0ca7564025", tab_id: "35500163" })
  const second = operation({ id: 2, tool_call_id: "call-reuse-same", execution_id: "0a9b806b-52b1-4082-8d03-22df44caf434", tab_id: "35500164" })
  assert.equal(eventForOperation(events, first)?.event_id, "7dcb7060f2cbb46f", "第一条执行归到它自己的事件")
  assert.equal(eventForOperation(events, second)?.event_id, "3c01c44f1661d126", "第二条执行归到它自己的事件")
  // 两次都不能借用对方的终态来源。
  assert.equal(eventForOperation(events, first)?.terminal_source, "execution_superseded")
  assert.equal(eventForOperation(events, second)?.terminal_source, "current_execution")
})

test("旧事件尝试没有可比对主键（后端写 0）：调用号唯一才关联，重复则不猜", () => {
  const base = failureEvent()
  const legacyAttempt = (callId: string) => ({ ...base.attempts[0], operation_id: 0, tool_call_id: callId })

  // 唯一出现 → 关联，旧数据仍可用。
  const single = failureEvent({ event_id: "e-legacy", attempts: [legacyAttempt("call-legacy-1")] })
  assert.equal(eventForOperation([single], operation({ id: 7, tool_call_id: "call-legacy-1" }))?.event_id, "e-legacy")

  // 同一调用号在两个无主键尝试里出现 → 无法分辨，不关联。
  const dupA = failureEvent({ event_id: "e-a", attempts: [legacyAttempt("call-dup")] })
  const dupB = failureEvent({ event_id: "e-b", attempts: [legacyAttempt("call-dup")] })
  assert.equal(eventForOperation([dupA, dupB], operation({ id: 8, tool_call_id: "call-dup" })), null)

  // 主键在多个事件里重复出现（异常数据）→ 不猜。
  const pkA = failureEvent({ event_id: "e-pk-a", attempts: [{ ...base.attempts[0], operation_id: 5, tool_call_id: "call-5" }] })
  const pkB = failureEvent({ event_id: "e-pk-b", attempts: [{ ...base.attempts[0], operation_id: 5, tool_call_id: "call-5" }] })
  assert.equal(eventForOperation([pkA, pkB], operation({ id: 5, tool_call_id: "call-5" })), null)

  // 主键命中但本行没有调用号：缺失或不明旧数据保持不关联。
  assert.equal(eventForOperation([pkA], operation({ id: 5, tool_call_id: null })), null)
})
