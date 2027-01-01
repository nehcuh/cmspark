import { sameModelEndpoint } from "../llm/protocol"
import * as fs from 'fs'
import * as path from 'path'
import { createHash, randomUUID } from 'crypto'
import { ActivityError, DEFAULT_ACTIVITY_CONFIG, type ActivityRecognition, type ActivityConfig, type ActivityState, type ActivitySource, type PersonalTodo, type TodoCandidate, type TaskEvidence } from './types'
import { iso, validateConfig, validateTask } from './validation'
import { evidencedDeadline } from './deadline-evidence'
const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v))
const digest = (v: string | Buffer): string => createHash('sha256').update(v).digest('hex')
export function resolveDedicatedVision(previous: ActivityConfig['dedicated_vision'], model: ActivityConfig['dedicated_vision']) {
  if (!model) return previous
  const keepKey = !model.api_key || /^\*+$/.test(model.api_key)
  const same = sameModelEndpoint(previous?.base_url, model.base_url ?? previous?.base_url)
  return { ...previous, ...model, api_key: keepKey ? (same && previous?.api_key || '') : model.api_key }
}
export class ActivityStore {
  private value: ActivityState
  readonly root: string
  constructor(dataDir: string) {
    this.root = path.join(dataDir, 'personal-activity')
    fs.mkdirSync(this.root, { recursive: true, mode: 0o700 })
    if (fs.lstatSync(this.root).isSymbolicLink()) throw new ActivityError('UNSAFE_STORAGE', '活动目录不能是符号链接')
    fs.chmodSync(this.root, 0o700)
    this.value = { version: 1, revision: 0, config: { ...DEFAULT_ACTIVITY_CONFIG, allowed_apps: [] }, sources: [], candidates: [], todos: [] }
    const file = path.join(this.root, 'state.json')
    if (fs.existsSync(file)) {
      const stat = fs.lstatSync(file)
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 16 * 1024 * 1024) throw new ActivityError('CORRUPT_STORAGE', '活动存储不可读')
      const saved = JSON.parse(fs.readFileSync(file, 'utf8')) as ActivityState
      if (saved.version !== 1 || !Number.isSafeInteger(saved.revision) || !Array.isArray(saved.sources) || !Array.isArray(saved.candidates) || !Array.isArray(saved.todos) || saved.sources.length > 2000 || saved.todos.length > 3000 || saved.candidates.length > 3000) throw new ActivityError('CORRUPT_STORAGE', '活动存储版本或结构无效')
      validateConfig(saved.config)
      this.value = { ...saved, config: { ...DEFAULT_ACTIVITY_CONFIG, ...saved.config } }
      // A crash between durable claim and callback cannot prove notification delivery.
      if (saved.todos.some(t => t.reminder.status === 'attempting')) this.mutate(s => { for (const t of s.todos) if (t.reminder.status === 'attempting') { t.reminder.status = 'unknown'; t.revision++ } })
    }
    // No pending capture survives startup. Such files were never committed provenance.
    for (const name of fs.readdirSync(this.root)) {
      const orphan = /^[a-f0-9-]{36}\.png$/.test(name) && !this.value.sources.some(s => `${s.id}.png` === name)
      if (/^pending-[a-f0-9-]+\.png$/.test(name) || /^state-[a-f0-9-]{36}\.tmp$/.test(name) || orphan) fs.rmSync(path.join(this.root, name), { force: true })
    }
  }
  revision(): number { return this.value.revision }
  state(): ActivityState { return clone(this.value) }
  /** Exclude raw OCR before cloning the state sent to the workspace. */
  stateMetadata(): Omit<ActivityState, 'sources'> & { sources: Array<Omit<ActivitySource, 'ocr_text'>> } {
    const { sources, ...metadata } = this.value
    const projected = clone(metadata)
    if (projected.config.dedicated_vision) {
      const model = projected.config.dedicated_vision
      projected.config.dedicated_vision = { ...model, api_key: '', api_key_set: !!model.api_key }
    }
    for (const candidate of projected.candidates) if (candidate.status === 'pending') candidate.due_at = this.candidateDeadline(candidate)
    return { ...projected, sources: sources.map(({ ocr_text: _privateText, ...source }) => clone(source)) }
  }
  private candidateDeadline(candidate: TodoCandidate): string | null {
    const evidence = candidate.evidence
    if (!evidence || typeof evidence.source_id !== 'string') return null
    const source = this.value.sources.find(item => item.id === evidence.source_id && !item.deleted)
    const quote = evidence.quote
    return source && source.origin !== 'manual_import' && typeof source.ocr_text === 'string' && typeof quote === 'string' && quote && source.ocr_text.includes(quote) ? evidencedDeadline(source.ocr_text, quote, candidate.due_at) : null
  }
  /** Scheduler reads must not serialize retained screenshots' OCR every second. */
  config(): ActivityConfig { return clone(this.value.config) }
  dueReminders(now: number): PersonalTodo[] {
    return clone(this.value.todos.filter(todo =>
      todo.reminder.status === 'scheduled' && todo.remind_at !== null &&
      Date.parse(todo.remind_at) <= now &&
      (todo.handling_status !== 'done' || todo.feedback_status === 'pending'),
    ))
  }
  private mutate(action: (s: ActivityState) => void): void {
    const next = clone(this.value)
    action(next); next.revision++
    const bytes = JSON.stringify(next)
    if (Buffer.byteLength(bytes) > 16 * 1024 * 1024) throw new ActivityError('QUOTA_EXCEEDED', '活动元数据已达上限，请清理记录')
    const pending = path.join(this.root, `state-${randomUUID()}.tmp`)
    try {
      const fd = fs.openSync(pending, 'wx', 0o600)
      try { fs.writeFileSync(fd, bytes); fs.fsyncSync(fd) } finally { fs.closeSync(fd) }
      fs.renameSync(pending, path.join(this.root, 'state.json'))
      this.value = next
    } finally { fs.rmSync(pending, { force: true }) }
  }
  configure(revision: number, patch: unknown): boolean {
    const update = { ...validateConfig(patch) } as Partial<ActivityConfig>
    if (update.dedicated_vision) update.dedicated_vision = resolveDedicatedVision(this.value.config.dedicated_vision, update.dedicated_vision)
    const affectsJobs = (Object.keys(update) as Array<keyof ActivityConfig>).some(key =>
      !['interval_ms', 'image_output_tokens', 'title_ai_consent', 'title_ai_enabled'].includes(key) &&
      JSON.stringify(update[key]) !== JSON.stringify(this.value.config[key]))
    if (revision !== this.value.revision) throw new ActivityError('REVISION_CONFLICT', '活动设置已变化，请刷新后重试')
    this.mutate(s => {
      // Revoke the old queue in the same durable write as the configuration.
      // A crash between saving settings and aborting a request cannot revive old work.
      if (affectsJobs) for (const source of s.sources) {
        if (source.recognition?.status === 'queued' || source.recognition?.status === 'running')
          source.recognition = { status: 'saved', reason: '设置已变化，请核对后重新识别' }
      }
      Object.assign(s.config, update)
      s.config.allowed_apps = [...new Set(s.config.allowed_apps)] })
    return affectsJobs
  }
  unfinishedRecognition(): ActivitySource['id'][] {
    return this.value.sources.filter(s => s.recognition?.status === 'queued' || s.recognition?.status === 'running').map(s => s.id).reverse()
  }
  setRecognition(id: string, receipt: ActivityRecognition): void {
    if (!this.value.sources.some(s => s.id === id)) return
    this.mutate(s => { s.sources.find(item => item.id === id)!.recognition = receipt })
  }
  addSource(input: Omit<ActivitySource, 'id' | 'bytes' | 'sha256'>, image: Buffer, reuseExisting = false): ActivitySource | null {
    if (image.length === 0 || image.length > 16 * 1024 * 1024) throw new ActivityError('QUOTA_EXCEEDED', '截图大小不合适')
    const sha256 = digest(image)
    const same = this.value.sources.find(s => !s.deleted && s.binding_id === input.binding_id && s.app_id === input.app_id && s.window_title === input.window_title && (s.conversation_title || '') === (input.conversation_title || '') && (s.sha256 === sha256 || (input.ocr_text.trim().length > 0 && s.ocr_text === input.ocr_text)))
    if (same) return reuseExisting ? clone(same) : null
    if (this.value.sources.length >= 2000) throw new ActivityError('QUOTA_EXCEEDED', '活动记录数已达上限')
    const source: ActivitySource = { ...input, id: randomUUID(), bytes: image.length, sha256 }
    const file = this.imagePath(source.id)
    fs.writeFileSync(file, image, { flag: 'wx', mode: 0o600 })
    try { this.mutate(s => {
      const index = s.sources.findIndex(row => row.captured_at <= source.captured_at)
      s.sources.splice(index < 0 ? s.sources.length : index, 0, source)
    }) } catch (e) { fs.rmSync(file, { force: true }); throw e }
    return clone(source)
  }
  saveVisualTranscript(source: ActivitySource, transcript: string): ActivitySource {
    if (typeof transcript !== 'string' || !transcript.trim() || transcript.length > 24000) throw new ActivityError('INVALID_MODEL_OUTPUT', '图像模型未返回有效转录')
    const canonical = this.sourceMetadata(source.id)
    if (canonical.sha256 !== source.sha256 || canonical.ocr_text !== source.ocr_text || canonical.deleted) throw new ActivityError('SOURCE_EXPIRED', '来源已变化')
    if (source.ocr_text.includes(transcript)) return canonical
    const text = source.ocr_text ? source.ocr_text + '\n\n[图像模型转录，待核对]\n' + transcript : transcript
    if (text.length > 48000) throw new ActivityError('INVALID_MODEL_OUTPUT', '来源转录过长')
    this.mutate(s => { s.sources.find(item => item.id === source.id)!.ocr_text = text })
    return this.sourceMetadata(source.id)
  }
  addCandidates(source: ActivitySource, entries: Array<Omit<TodoCandidate, 'id' | 'revision' | 'created_at' | 'status'>>, completion?: { target: string; completed_at: string }): void {
    const canonical = this.value.sources.find(s => s.id === source.id)
    if (!canonical || canonical.sha256 !== source.sha256 || canonical.ocr_text !== source.ocr_text) throw new ActivityError('SOURCE_EXPIRED', '来源已清理，本次抽取结果不再接纳')
    this.mutate(s => {
      const sourceById = new Map(s.sources.map(row => [row.id, row]))
      const savedSource = sourceById.get(source.id)!
      if (completion && savedSource.origin === 'manual_import' && savedSource.last_completed_target !== completion.target) {
        s.candidates = s.candidates.filter(row => row.evidence?.source_id !== source.id || row.status !== 'pending')
      }
      const actions = new Set<string>(), titles = new Set<string>(), legacyTitles = new Set<string>()
      function seen(row: Pick<TodoCandidate, 'title' | 'evidence'> & { id?: string }): boolean {
        const e = row.evidence, origin = sourceById.get(e?.source_id)
        const message = [e?.app_id, origin?.binding_id, origin?.conversation_title || e?.source_id || row.id || '',
          e?.sender, e?.message_time, (e?.quote || '').replace(/\s+/g, '')]
        const title = JSON.stringify([...message, row.title.replace(/\s+/g, '')])
        const action = e?.action_quote && JSON.stringify([...message, e.action_quote.replace(/\s+/g, '')])
        const duplicate = action ? actions.has(action) || legacyTitles.has(title) : titles.has(title)
        if (action) actions.add(action)
        else legacyTitles.add(title)
        titles.add(title)
        return duplicate
      }
      s.candidates.forEach(seen)
      for (const item of entries.slice(0, 12)) {
        if (seen(item)) continue
        if (s.candidates.length >= 3000) throw new ActivityError('QUOTA_EXCEEDED', '候选已达上限，请清理来源后重试')
        s.candidates.unshift({ ...item, id: randomUUID(), revision: 0, created_at: source.captured_at, status: 'pending' })
      }
      if (completion) {
        savedSource.last_completed_target = completion.target
        savedSource.recognition = { status: 'complete', completed_at: completion.completed_at, candidates: entries.length }
      }
    })
  }
  confirm(id: string, revision: number, task: unknown, now: string): PersonalTodo {
    const patch = validateTask(task, true)
    const candidate = this.value.candidates.find(c => c.id === id)
    if (!candidate) throw new ActivityError('NOT_FOUND', '候选已删除')
    // A repeated confirmation returns the original identity; it can never create two tasks.
    if (candidate.status === 'confirmed') return clone(this.value.todos.find(t => t.id === candidate.todo_id)!)
    if (candidate.status !== 'pending' || candidate.revision !== revision) throw new ActivityError('REVISION_CONFLICT', '候选已变化，请刷新')
    if (this.value.todos.length >= 3000) throw new ActivityError('QUOTA_EXCEEDED', '待办数已达上限')
    const feedback = typeof patch.feedback_required === 'boolean' ? patch.feedback_required : candidate.feedback_required
    const remind_at = patch.remind_at === undefined ? null : iso(patch.remind_at)
    const todo: PersonalTodo = {
      id: randomUUID(), revision: 0, created_at: now, updated_at: now,
      title: String(patch.title).trim(), owner: String(patch.owner).trim(), due_at: patch.due_at === undefined ? this.candidateDeadline(candidate) : iso(patch.due_at), remind_at,
      tracker: typeof patch.tracker === 'string' ? patch.tracker.trim() : candidate.tracker || '',
      feedback_to: typeof patch.feedback_to === 'string' ? patch.feedback_to.trim() : candidate.feedback_to, feedback_required: feedback,
      kind: patch.kind === 'supervise' ? 'supervise' : 'own', handling_status: 'open', feedback_status: feedback ? 'pending' : 'not_required', evidence: candidate.evidence == null ? candidate.evidence : clone(candidate.evidence), reminder: { status: remind_at ? 'scheduled' : 'none' },
    }
    this.mutate(s => { s.todos.unshift(todo); const c = s.candidates.find(c => c.id === id)!; c.status = 'confirmed'; c.todo_id = todo.id; c.revision++ })
    return clone(todo)
  }
  create(sourceId: string, revision: number, input: unknown, now: string): PersonalTodo {
    const patch = validateTask(input, true)
    if (this.value.revision !== revision) throw new ActivityError('REVISION_CONFLICT', '活动记录已变化，请刷新')
    const source = this.value.sources.find(s => s.id === sourceId)
    if (!source) throw new ActivityError('NOT_FOUND', '来源已删除')
    if (this.value.todos.length >= 3000) throw new ActivityError('QUOTA_EXCEEDED', '待办数已达上限')
    const feedback = patch.feedback_required === true
    const remind_at = patch.remind_at === undefined ? null : iso(patch.remind_at)
    const todo: PersonalTodo = {
      id: randomUUID(), revision: 0, created_at: now, updated_at: now,
      title: String(patch.title).trim(), owner: String(patch.owner).trim(), due_at: patch.due_at === undefined ? null : iso(patch.due_at), remind_at,
      tracker: typeof patch.tracker === 'string' ? patch.tracker.trim() : '',
      feedback_to: typeof patch.feedback_to === 'string' ? patch.feedback_to.trim() : '', feedback_required: feedback,
      kind: patch.kind === 'supervise' ? 'supervise' : 'own', handling_status: 'open', feedback_status: feedback ? 'pending' : 'not_required',
      evidence: { source_id: source.id, app_id: source.app_id, group: '', sender: '', message_time: '', quote: source.ocr_text.slice(0, 2000) },
      reminder: { status: remind_at ? 'scheduled' : 'none' },
    }
    this.mutate(s => { s.todos.unshift(todo) })
    return clone(todo)
  }
  update(id: string, revision: number, input: unknown, now: string): void {
    const patch = validateTask(input)
    const current = this.value.todos.find(t => t.id === id)
    if (!current) throw new ActivityError('NOT_FOUND', '待办不存在')
    if (current.revision !== revision) throw new ActivityError('REVISION_CONFLICT', '待办已变化，请刷新')
    this.mutate(s => {
      const t = s.todos.find(t => t.id === id)!
      const previousReminderAt = t.remind_at === null ? null : iso(t.remind_at)
      Object.assign(t, patch)
      if (typeof patch.tracker === 'string') t.tracker = patch.tracker.trim()
      if (patch.due_at !== undefined) t.due_at = iso(patch.due_at)
      if (patch.remind_at !== undefined) {
        t.remind_at = iso(patch.remind_at)
        // Full-form saves and equivalent timezone encodings are not a request to notify again.
        if (t.remind_at !== previousReminderAt) t.reminder = { status: t.remind_at ? 'scheduled' : 'none' }
      }
      // Keep feedback state consistent after partial updates.
      if (t.feedback_required === false) t.feedback_status = 'not_required'
      if (patch.feedback_required === true && t.feedback_status === 'not_required') t.feedback_status = 'pending'
      if (t.feedback_required && t.feedback_status === 'not_required') throw new ActivityError('INVALID_REQUEST', '需反馈事项不能设为无需反馈')
      t.updated_at = now; t.revision++
    })
  }
  dismiss(id: string, revision: number): void {
    this.mutate(s => { const c = s.candidates.find(c => c.id === id); if (!c) throw new ActivityError('NOT_FOUND', '候选不存在'); if (c.revision !== revision || c.status !== 'pending') throw new ActivityError('REVISION_CONFLICT', '候选已变化'); c.status = 'dismissed'; c.revision++ })
  }
  private imagePath(id: string): string {
    if (!/^[a-f0-9-]{36}$/.test(id)) throw new ActivityError('INVALID_REQUEST', '来源身份无效')
    return path.join(this.root, `${id}.png`)
  }
  sourceMetadata(id: string): ActivitySource {
    const source = this.value.sources.find(s => s.id === id)
    if (!source) throw new ActivityError('NOT_FOUND', '来源不存在')
    return clone(source)
  }
  source(id: string): ActivitySource & { image_data_url: string | null } {
    const source = this.sourceMetadata(id)
    let image_data_url: string | null = null
    const file = this.imagePath(id)
    if (!source.deleted && fs.existsSync(file)) {
      const stat = fs.lstatSync(file)
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 16 * 1024 * 1024) throw new ActivityError('UNSAFE_STORAGE', '来源文件不可读')
      const image = fs.readFileSync(file)
      if (image.length !== source.bytes || digest(image) !== source.sha256) throw new ActivityError('CORRUPT_STORAGE', '来源截图校验失败')
      image_data_url = `data:image/png;base64,${image.toString('base64')}`
    }
    return { ...clone(source), image_data_url }
  }
  deleteSources(id?: string): void {
    this.deleteSourceIds(new Set(this.value.sources.filter(s => id === undefined || s.id === id).map(s => s.id)))
  }
  private deleteSourceIds(ids: Set<string>): void {
    if (!ids.size) return
    // One atomic state update, even when all 2,000 retained sources expire together.
    this.mutate(s => {
      s.sources = s.sources.filter(source => !ids.has(source.id))
      s.candidates = s.candidates.filter(c => !ids.has(c.evidence?.source_id))
      for (const t of s.todos) if (ids.has(t.evidence?.source_id)) { delete t.evidence.action_quote; delete t.evidence.context_quote; delete t.evidence.deadline_text; t.evidence.quote = ''; t.evidence.group = ''; t.evidence.sender = ''; t.evidence.message_time = ''; t.revision++ }
    })
    for (const sourceId of ids) fs.rmSync(this.imagePath(sourceId), { force: true })
  }
  prune(now: number): void {
    const s = this.value
    const cutoff = now - s.config.retention_days * 86400000
    let bytes = s.sources.reduce((n, source) => n + source.bytes, 0)
    let retained = s.sources.length
    const ids = new Set<string>()
    for (let index = s.sources.length - 1; index >= 0; index--) {
      const source = s.sources[index]
      if (Date.parse(source.captured_at) <= cutoff || bytes > s.config.max_storage_mb * 1024 * 1024 || retained >= 2000) {
        ids.add(source.id); bytes -= source.bytes; retained--
      }
    }
    this.deleteSourceIds(ids)
  }
  claimReminder(id: string, now: string): boolean {
    const t = this.value.todos.find(t => t.id === id)
    if (!t || t.reminder.status !== 'scheduled' || !t.remind_at || Date.parse(t.remind_at) > Date.parse(now) || (t.handling_status === 'done' && t.feedback_status !== 'pending')) return false
    this.mutate(s => { const target = s.todos.find(t => t.id === id)!; target.reminder = { status: 'attempting', attempted_at: now }; target.revision++ })
    return true
  }
  finishReminder(id: string, attemptedAt: string, status: 'submitted' | 'failed' | 'unknown', error?: string): void {
    this.mutate(s => { const t = s.todos.find(t => t.id === id); if (t?.reminder.status === 'attempting' && t.reminder.attempted_at === attemptedAt) { t.reminder.status = status; if (error) t.reminder.error = error; t.revision++ } })
  }
}
