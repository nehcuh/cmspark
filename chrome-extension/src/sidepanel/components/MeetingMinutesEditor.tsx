import { useEffect, useRef, useState } from "react"
import type { MeetingPersistence } from "../voice/meeting-close"
import { formatMeetingElapsed } from "../voice/meeting-caps"
import { tokens } from "../ui/tokens"

type Citation = { source: "transcript" | "minutes"; quote: string; turn_index: number | null; time_seconds?: number }
type Change = { scope: "minutes" | "transcript"; start: number; end: number; before: string; after: string }
type Proposal = {
  proposed_md: string; expected_revision: string; expected_transcript: string
  transcript_edits: { before: string; after: string }[]; matches: Change[]
}
type Turn = { question: string; answer: string; citations: Citation[] }
type Request = { mode: "ask" | "edit"; prompt: string; context_id?: string }
type Prepared = {
  request: Request; revision: string; token: string; target: string
  material: { minutes_chars: number; transcript_chars: number; prompt_chars: number; history_turns: number }
}

function MatchList({ source, changes, title }: { source: string; changes: Change[]; title: string }) {
  const [limit, setLimit] = useState(12)
  let cursor = 0
  let line = 1
  return <details open>
    <summary>{title} · {changes.length} 处</summary>
    <ul>{changes.slice(0, limit).map(change => {
      while (cursor < change.start) {
        if (source[cursor] === "\n") line++
        cursor++
      }
      const prefix = source.slice(Math.max(0, change.start - 30), change.start).split("\n").pop()
      const suffix = source.slice(change.end, change.end + 30).split("\n")[0]
      return <li key={change.start}><small>第 {line} 行</small>
        {prefix}<del>{change.before}</del> → <ins>{change.after}</ins>{suffix}
      </li>
    })}</ul>
    {changes.length > limit && <button type="button" onClick={() => setLimit(n => n + 30)}>查看更多位置</button>}
  </details>
}

export function MeetingMinutesEditor({ meetingId, markdown, revision, disabled, materialsDirty, persistence, onSaved, onGuard, onTurn }: {
  meetingId: string; markdown: string; revision: string; disabled: boolean; materialsDirty: boolean
  persistence: MeetingPersistence; onSaved: (meeting: any, sync: boolean) => void
  onGuard: (dirty: boolean) => void; onTurn: (index: number) => void
}) {
  const [draft, setDraft] = useState<null | { text: string; base: string }>(null)
  const [chat, setChat] = useState(false)
  const [mode, setMode] = useState<Request["mode"]>("ask")
  const [prompt, setPrompt] = useState("")
  const [turns, setTurns] = useState<Turn[]>([])
  const [context, setContext] = useState<string>()
  const [prepared, setPrepared] = useState<Prepared | null>(null)
  const [proposal, setProposal] = useState<Proposal | null>(null)
  const [sync, setSync] = useState(false)
  const [pending, setPending] = useState("")
  const [error, setError] = useState("")
  const [notice, setNotice] = useState("")
  const active = useRef(true)
  const lock = useRef(false)
  useEffect(() => { active.current = true; return () => { active.current = false } }, [])
  const editing = !!draft && draft.text !== markdown
  useEffect(() => { onGuard(editing || pending === "正在保存…"); return () => onGuard(false) }, [editing, pending, onGuard])
  useEffect(() => {
    if (!editing) return
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = "" }
    window.addEventListener("beforeunload", warn)
    return () => window.removeEventListener("beforeunload", warn)
  }, [editing])

  async function run(label: string, job: () => Promise<void>) {
    if (lock.current) return
    lock.current = true; setError(""); setNotice(""); setPending(label)
    try { await job() }
    catch (cause) { if (active.current) setError(cause instanceof Error ? cause.message : "会议操作失败") }
    finally { lock.current = false; if (active.current) setPending("") }
  }
  function save(text: string, base: string, changes?: Proposal) {
    void run("正在保存…", async () => {
      const updateTranscript = !!changes && sync
      const meeting = await persistence.request(meetingId, "meeting.save_minutes", "meeting.updated", {
        expected_revision: base, markdown: text,
        ...(updateTranscript ? { expected_transcript: changes.expected_transcript, transcript_edits: changes.transcript_edits } : {}),
      })
      if (!active.current) return
      if (!meeting.minutes?.revision || meeting.minutes.raw_md !== text) throw new Error("保存结果与当前稿不一致，请读取最新纪要")
      onSaved(meeting, updateTranscript); setDraft(null); setProposal(null); setSync(false)
      setNotice(updateTranscript ? "纪要和转写校订稿已保存" : "纪要已保存")
    })
  }
  function prepare() {
    const request = { mode, prompt: prompt.trim(), ...(context ? { context_id: context } : {}) }
    void run("正在核对材料…", async () => {
      const receipt = await persistence.assist(meetingId, false, request)
      if (!active.current) return
      if (!receipt.consent_token || !receipt.target?.base_url || !receipt.target?.model_name || !receipt.material) throw new Error("无法核对会议模型或发送范围")
      setPrepared({ request, revision, token: receipt.consent_token, material: receipt.material,
        target: receipt.target.model_name + " · " + receipt.target.base_url })
    })
  }
  function send(confirmed: Prepared) {
    setPrepared(null)
    void run("模型处理中…", async () => {
      const result = await persistence.assist(meetingId, true, { ...confirmed.request, consent_token: confirmed.token })
      if (!active.current) return
      if (result.mode !== confirmed.request.mode || typeof result.answer !== "string" || !Array.isArray(result.citations)) throw new Error("模型回复格式有误，请重试")
      if (result.mode === "edit" && typeof result.proposed_md === "string") {
        if (!Array.isArray(result.matches) || !Array.isArray(result.transcript_edits) || !result.expected_revision) throw new Error("无法核对修改位置")
        setProposal(result.matches.length ? result : null); setSync(false)
      }
      setTurns(old => [...old, { question: confirmed.request.prompt, answer: result.answer, citations: result.citations }])
      setContext(result.context_id); setPrompt("")
    })
  }
  function restartChat() {
    setContext(undefined); setTurns([]); setPrepared(null); setProposal(null); setSync(false); setError(""); setNotice("")
  }
  const locked = disabled || !!pending
  return <section className="meeting-editor" aria-label="校订和询问会议纪要">
    <style>{editorStyles}</style>
    <div className="meeting-editor-tools">
      {!draft && <button type="button" disabled={locked || !!proposal || !!prepared} onClick={() => {
        setDraft({ text: markdown, base: revision }); setNotice(""); setError("")
      }}>编辑纪要</button>}
      <button type="button" aria-expanded={chat} onClick={() => setChat(!chat)}>会议对话</button>
    </div>
    {draft && <fieldset disabled={locked}>
      <label>纪要正文（Markdown）<textarea rows={12} value={draft.text} onChange={e => setDraft({ ...draft, text: e.target.value })} /></label>
      {draft.base !== revision && <p role="alert">已保存纪要有新版本，请复制要保留的文字，取消后重新编辑。</p>}
      <button type="button" disabled={!editing || !draft.text.trim() || draft.base !== revision} onClick={() => save(draft.text, draft.base)}>保存纪要</button>
      <button type="button" onClick={() => { setDraft(null); setError("") }}>取消编辑</button>
    </fieldset>}
    {chat && <div className="meeting-chat">
      <div role="log" aria-label="本场会议对话">{turns.map((turn, i) => <div key={i} className="meeting-chat-turn">
        <strong>{turn.question}</strong><p>{turn.answer}</p>
        {turn.citations.map((citation, j) => <blockquote key={j}>
          {citation.turn_index !== null ? <button type="button" onClick={() => onTurn(citation.turn_index!)}>
            {typeof citation.time_seconds === "number" ? formatMeetingElapsed(citation.time_seconds * 1000) : "查看原始发言"}
          </button> : <small>{citation.source === "minutes" ? "纪要" : "转写"}</small>} {citation.quote}
        </blockquote>)}
      </div>)}</div>
      {proposal && <fieldset disabled={locked}>
        <legend>修改预览</legend>
        {proposal.expected_revision !== revision ? <p role="alert">纪要已有新版本，请重新提出修改。</p> : <>
          <MatchList title="纪要正文" source={markdown} changes={proposal.matches.filter(c => c.scope === "minutes")} />
          {proposal.transcript_edits.length > 0 && <>
            <MatchList title="转写校订稿" source={proposal.expected_transcript} changes={proposal.matches.filter(c => c.scope === "transcript")} />
            <label><input type="checkbox" disabled={materialsDirty} checked={sync} onChange={e => setSync(e.target.checked)} /> 同步修改转写校订稿</label>
          </>}
          <button type="button" disabled={!!draft || (sync ? materialsDirty : proposal.proposed_md === markdown)} onClick={() => save(proposal.proposed_md, proposal.expected_revision, proposal)}>
            {sync ? "应用到纪要和转写校订稿" : "仅应用到纪要"}
          </button>
        </>}
        <button type="button" onClick={() => { setProposal(null); setSync(false) }}>放弃建议</button>
      </fieldset>}
      {!proposal && <fieldset disabled={locked || !!draft}>
        <legend>围绕本场会议</legend>
        <label>用途 <select disabled={!!prepared} value={mode} onChange={e => setMode(e.target.value as Request["mode"])}>
          <option value="ask">提问</option><option value="edit">修改纪要</option></select></label>
        <textarea aria-label={mode === "ask" ? "会议问题" : "修改指令"} rows={2} maxLength={2000} value={prompt} disabled={!!prepared}
          placeholder={mode === "ask" ? "会上为什么做这个决定？" : "把纪要里的 SimSpark 统一改成 CMspark"}
          onChange={e => setPrompt(e.target.value)} />
        {materialsDirty && <p>请先保存当前转写和参考笔记，再使用会议对话。</p>}
        {prepared ? <div>
          <strong>确认发送给 {prepared.target}</strong>
          <p>纪要 {prepared.material.minutes_chars} 字、转写 {prepared.material.transcript_chars} 字、指令 {prepared.material.prompt_chars} 字、历史对话 {prepared.material.history_turns} 轮。</p>
          <button type="button" disabled={prepared.revision !== revision || materialsDirty} onClick={() => send(prepared)}>确认发送</button>
          <button type="button" onClick={() => setPrepared(null)}>取消</button>
        </div> : <button type="button" disabled={!prompt.trim() || materialsDirty} onClick={prepare}>{mode === "ask" ? "提问" : "预览 AI 修改"}</button>}
      </fieldset>}
      {turns.length > 0 && <button type="button" disabled={locked} onClick={restartChat}>新对话</button>}
    </div>}
    {(notice || pending) && <p role="status">{pending || notice}</p>}
    {error && <div role="alert">{error} <button type="button" disabled={locked} onClick={() => void run("正在读取…", async () => {
      const latest = await persistence.request(meetingId, "meeting.get", "meeting.get_result")
      if (active.current) { onSaved(latest, true); setNotice("已读取最新纪要") }
    })}>读取最新纪要</button></div>}
  </section>
}

const editorStyles = `
.meeting-editor {color:${tokens.text};overflow-wrap:anywhere}
.meeting-editor-tools,.meeting-editor fieldset {display:flex;flex-wrap:wrap;align-items:center;gap:8px}
.meeting-editor fieldset {min-width:0;margin:8px 0;border:1px solid ${tokens.border};border-radius:9px;padding:12px}
.meeting-editor legend {font-weight:650;padding:0 4px}
.meeting-editor textarea {display:block;width:100%;min-width:0;box-sizing:border-box;margin:4px 0;padding:8px;color:inherit;background:${tokens.bgElevated};border:1px solid ${tokens.border};border-radius:6px;font:inherit;line-height:1.6;resize:vertical}
.meeting-editor label:has(textarea),.meeting-editor details,.meeting-editor fieldset>p {width:100%}
.meeting-editor button,.meeting-editor select {border:1px solid ${tokens.border};background:${tokens.bgElevated};color:inherit;border-radius:6px;padding:5px 9px;font:inherit;cursor:pointer}
.meeting-editor button:disabled {opacity:.55;cursor:default}
.meeting-editor ins {color:${tokens.success};text-decoration:none}.meeting-editor del {color:${tokens.danger}}
.meeting-editor details ul {list-style:none;padding:0;margin:6px 0}.meeting-editor details li {padding:4px 0}
.meeting-editor details small {display:inline-block;color:${tokens.textMuted};margin-right:8px}
.meeting-chat-turn {margin-block:12px}.meeting-chat-turn p,.meeting-editor li {white-space:pre-wrap}
.meeting-chat-turn blockquote {margin:4px 0;padding-inline-start:10px;border-inline-start:2px solid ${tokens.borderStrong}}
`
