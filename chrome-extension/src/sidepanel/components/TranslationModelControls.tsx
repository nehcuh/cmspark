import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react"
import { useAgentStore } from "../store/agentStore"
import { requestLocalTranslationModels, requestModelCenter, type ModelCenterAction, type ModelCenterState, type ModelProfile, type TranslationModelView } from "../utils/model-center"
import type { ModelCenterSyncReceipt } from "./ModelCenterControls"
import { tokens } from "../ui/tokens"

type Draft =
  | { mode: "inherit" }
  | { mode: "profile"; profile_id: string }
  | { mode: "local"; base_url: string; model_name: string }
  | { mode: "custom"; protocol: "openai" | "anthropic"; base_url: string; model_name: string; api_key: string }

const localDefault = "http://127.0.0.1:11434/v1"
const blankCustom = (): Draft => ({ mode: "custom", protocol: "openai", base_url: "", model_name: "", api_key: "" })

function fromView(translation: TranslationModelView | undefined): Draft {
  if (translation?.mode === "profile") return { mode: "profile", profile_id: translation.profile_id ?? "" }
  if (translation?.mode === "local") return { mode: "local", base_url: translation.local?.base_url || localDefault, model_name: translation.local?.model_name || "" }
  if (translation?.mode === "custom" && translation.custom) {
    return { mode: "custom", protocol: translation.custom.protocol, base_url: translation.custom.base_url, model_name: translation.custom.model_name, api_key: "" }
  }
  return { mode: "inherit" }
}

function sameDraft(draft: Draft, saved: Draft): boolean {
  if (draft.mode !== saved.mode) return false
  if (draft.mode === "profile" && saved.mode === "profile") return draft.profile_id === saved.profile_id
  if (draft.mode === "local" && saved.mode === "local") return draft.base_url.trim() === saved.base_url && draft.model_name.trim() === saved.model_name
  if (draft.mode === "custom" && saved.mode === "custom") {
    return !draft.api_key.trim() && draft.protocol === saved.protocol && draft.base_url.trim() === saved.base_url && draft.model_name.trim() === saved.model_name
  }
  return draft.mode === "inherit"
}

function toAction(draft: Draft, profiles: ModelProfile[]): ModelCenterAction | null {
  if (draft.mode === "inherit") return { kind: "set_translation", mode: "inherit" }
  if (draft.mode === "profile") {
    return draft.profile_id && profiles.some(profile => profile.id === draft.profile_id)
      ? { kind: "set_translation", mode: "profile", profile_id: draft.profile_id }
      : null
  }
  if (draft.mode === "local") {
    const base_url = draft.base_url.trim()
    const model_name = draft.model_name.trim()
    return base_url && model_name ? { kind: "set_translation", mode: "local", base_url, model_name } : null
  }
  const api_key = draft.api_key.trim()
  const base_url = draft.base_url.trim()
  const model_name = draft.model_name.trim()
  if (!api_key || !base_url || !model_name) return null
  return { kind: "set_translation", mode: "custom", provider: { protocol: draft.protocol, base_url, model_name, api_key } }
}

export type ConfigSaveReceipt = { baseRevision: string; appliedRevision: string }
export type TranslationFooterControl = { dirty: boolean; busy: boolean; save: (receipt?: ConfigSaveReceipt) => Promise<ModelCenterState | false>; error?: string }

export function TranslationModelControls({ active, onFooterSave, syncedModelCenter }: {
  active: boolean
  onFooterSave?: (control: TranslationFooterControl | null) => void
  syncedModelCenter?: ModelCenterSyncReceipt | null
}) {
  const { state } = useAgentStore()
  const connected = state.connectionState === "connected"
  const [snapshot, setSnapshot] = useState<ModelCenterState | null>(null)
  const snapshotRef = useRef<ModelCenterState | null>(null)
  snapshotRef.current = snapshot
  const baseRevisionRef = useRef<string | null>(null)
  const [draft, setDraft] = useState<Draft>({ mode: "inherit" })
  const [error, setError] = useState("")
  const [status, setStatus] = useState("")
  const [busy, setBusy] = useState(false)
  const [discovery, setDiscovery] = useState<{ models: string[]; message: string; failed?: boolean } | null>(null)
  const discoveryRequest = useRef<AbortController | null>(null)
  const request = useRef<AbortController | null>(null)
  const view = snapshot?.model_center
  const saved = fromView(view?.translation)
  const dirty = !!view && !sameDraft(draft, saved)

  const dirtyRef = useRef(false)
  dirtyRef.current = dirty
  const localAddress = draft.mode === "local" ? draft.base_url.trim() : null

  const updateDraft = (next: Draft) => {
    setDraft(next)
    setError("")
    setStatus("")
  }

  useEffect(() => {
    setDiscovery(null)
    return () => discoveryRequest.current?.abort()
  }, [localAddress, active, connected])

  useEffect(() => {
    if (!syncedModelCenter || !snapshotRef.current) return
    const current = snapshotRef.current
    const { baseRevision, state: next } = syncedModelCenter
    if (next.config_revision === current.config_revision) return
    const bindingsUnchanged =
      JSON.stringify(current.model_center.translation) === JSON.stringify(next.model_center.translation) &&
      current.model_center.chat_profile_id === next.model_center.chat_profile_id &&
      current.model_center.meeting_minutes_profile_id === next.model_center.meeting_minutes_profile_id
    const canAdvanceBaseline = baseRevisionRef.current === baseRevision && bindingsUnchanged
    snapshotRef.current = next
    setSnapshot(next)
    if (!dirtyRef.current) {
      baseRevisionRef.current = next.config_revision
      setDraft(fromView(next.model_center.translation))
    } else if (canAdvanceBaseline) {
      baseRevisionRef.current = next.config_revision
    }
  }, [syncedModelCenter])

  const run = useCallback(async (action?: ModelCenterAction, receipt?: ConfigSaveReceipt, options?: { preserveBaseline?: boolean }) => {
    request.current?.abort()
    const controller = new AbortController()
    request.current = controller
    setBusy(true); setError(""); setStatus("")
    try {
      const base = baseRevisionRef.current ?? snapshotRef.current?.config_revision
      let next = await requestModelCenter(controller.signal)
      if (controller.signal.aborted) return
      if (action) {
        const followsOwnSave = receipt && receipt.baseRevision === base && receipt.appliedRevision === next.config_revision
        if (base !== next.config_revision && !followsOwnSave) {
          snapshotRef.current = next
          baseRevisionRef.current = next.config_revision
          setSnapshot(next)
          throw new Error("模型配置已在别处更改，请核对后重试。")
        }
        next = await requestModelCenter(controller.signal, { action, config_revision: next.config_revision })
      }
      if (controller.signal.aborted) return
      snapshotRef.current = next
      setSnapshot(next)
      if (action || !dirtyRef.current) {
        baseRevisionRef.current = next.config_revision
        setDraft(fromView(next.model_center.translation))
      } else if (!options?.preserveBaseline) {
        baseRevisionRef.current = next.config_revision
        if (base !== next.config_revision) setStatus("配置已更新，已保留翻译草稿，请核对后保存。")
      } else if (base !== next.config_revision) {
        setStatus("配置已在别处更新，已保留翻译草稿，请核对后刷新再保存。")
      }
      if (action) setStatus("已保存并核对翻译模型。")
      return next
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "未确认配置结果。")
    } finally {
      if (request.current === controller) { request.current = null; setBusy(false) }
    }
  }, [])

  useEffect(() => {
    if (!state.settingsOpen || !connected) {
      request.current?.abort()
      if (!state.settingsOpen) {
        setDraft(fromView(snapshotRef.current?.model_center.translation))
        setError("")
        setStatus("")
        baseRevisionRef.current = snapshotRef.current?.config_revision ?? null
      }
    } else if (active && !request.current) {
      void run(undefined, undefined, { preserveBaseline: dirtyRef.current })
    }
  }, [active, connected, run, state.settingsOpen])
  useEffect(() => () => { request.current?.abort(); request.current = null }, [])

  const submit = async (receipt?: ConfigSaveReceipt): Promise<ModelCenterState | false> => {
    const profiles = snapshotRef.current?.model_center.profiles ?? []
    const action = toAction(draft, profiles)
    if (!action || !connected || busy || !snapshotRef.current) {
      setError(draft.mode === "custom" ? "请填写模型名称、服务地址和密钥。" : draft.mode === "local" ? "请填写本机地址和模型名称。" : "请选择一个已保存的模型配置。")
      return false
    }
    return await run(action, receipt) ?? false
  }

  useEffect(() => {
    if (!onFooterSave) return
    onFooterSave(dirty ? { dirty: true, busy: busy || !connected || !snapshot, error, save: submit } : null)
    return () => onFooterSave(null)
  }, [onFooterSave, dirty, busy, connected, snapshot, error, draft])

  const loadLocal = async () => {
    if (localAddress === null) return
    discoveryRequest.current?.abort()
    const controller = new AbortController()
    discoveryRequest.current = controller
    setDiscovery(null)
    try {
      const models = await requestLocalTranslationModels(localAddress || localDefault, controller.signal)
      if (!controller.signal.aborted) setDiscovery({ models, message: models.length ? `读到 ${models.length} 个本机模型。` : "没有读到模型列表，可以手动填写名称。" })
    } catch (cause) {
      if (!controller.signal.aborted) setDiscovery({ models: [], message: cause instanceof Error ? cause.message : "未能读取本机模型。", failed: true })
    } finally {
      if (discoveryRequest.current === controller) discoveryRequest.current = null
    }
  }

  const savedProfile = view?.translation?.mode === "profile"
    ? view.profiles.find(profile => profile.id === view.translation?.profile_id)
    : undefined
  const summary = view?.translation?.mode === "profile"
    ? (savedProfile?.has_key ? savedProfile.name : "所选配置未就绪")
    : view?.translation?.mode === "local"
      ? (view.translation.local?.base_url && view.translation.local?.model_name ? `本地模型 · ${view.translation.local.model_name}` : "本地模型未就绪")
    : view?.translation?.mode === "custom"
      ? (view.translation.custom?.has_key && view.translation.custom.model_name ? `其他模型 · ${view.translation.custom.model_name}` : "其他模型未就绪")
    : "复用当前文本模型"
  const selectedProfileId = draft.mode === "profile" && view?.profiles.some(profile => profile.id === draft.profile_id)
    ? draft.profile_id
    : ""

  return <div style={styles.root} data-model-center="translation">
    <p style={styles.note}>文字翻译、快速翻译和会议分段翻译使用这里的模型。截图里的「保留版式」仍把图片发给看图模型。</p>
    <p style={styles.note}>当前 {summary}</p>
    {!connected && <p role="status">连接 Companion 后可配置翻译模型。</p>}
    {connected && <button type="button" onClick={() => void run()} disabled={busy}>刷新配置</button>}
    {busy && <span role="status"> 正在核对配置…</span>}
    {error && <p role="alert">{error}</p>}
    {status && <p role="status">{status}</p>}
    {view && <fieldset style={styles.group} disabled={busy || !connected}>
      <legend>翻译用什么模型</legend>
      <label style={styles.field}>来源
        <select style={styles.input} value={draft.mode} onChange={event => {
          const mode = event.target.value
          if (mode === "profile") {
            const savedProfileId = view.translation?.mode === "profile" && view.profiles.some(profile => profile.id === view.translation?.profile_id)
              ? view.translation.profile_id ?? ""
              : ""
            updateDraft({ mode: "profile", profile_id: savedProfileId })
          }
          else if (mode === "local") updateDraft({ mode: "local", base_url: view.translation?.local?.base_url || localDefault, model_name: view.translation?.local?.model_name || "" })
          else if (mode === "custom") updateDraft(view.translation?.custom ? { ...fromView(view.translation), mode: "custom" } as Draft : blankCustom())
          else updateDraft({ mode: "inherit" })
        }}>
          <option value="inherit">复用当前文本模型</option>
          <option value="profile">复用已保存的模型配置</option>
          <option value="local">本地模型</option>
          <option value="custom">配置其他模型</option>
        </select>
      </label>
      {draft.mode === "inherit" && <p style={styles.note}>沿用会议纪要所用的文本模型。纪要没单独指定时，就是当前对话模型。更换后只影响之后的翻译。</p>}
      {draft.mode === "profile" && <>
        <label style={styles.field}>已保存的配置
          <select style={styles.input} value={selectedProfileId} onChange={event => updateDraft({ mode: "profile", profile_id: event.target.value })}>
            <option value="">{view.profiles.length ? "请选择已保存的配置" : "还没有可复用的配置"}</option>
            {view.profiles.map(profile => <option key={profile.id} value={profile.id}>{profile.name} · {profile.model_name}</option>)}
          </select>
        </label>
        <p style={styles.note}>只把这条配置用于翻译，不会改掉对话或纪要。</p>
      </>}
      {draft.mode === "local" && <>
        <label style={styles.field}>本机服务地址
          <input style={styles.input} type="url" value={draft.base_url} onChange={event => updateDraft({ ...draft, base_url: event.target.value })} placeholder={localDefault} />
        </label>
        <label style={styles.field}>模型名称
          <input style={styles.input} list="translation-local-models" value={draft.model_name} onChange={event => updateDraft({ ...draft, model_name: event.target.value })} placeholder="qwen2.5:7b" />
        </label>
        <datalist id="translation-local-models">{discovery?.models.map(name => <option key={name} value={name} />)}</datalist>
        <button type="button" onClick={() => void loadLocal()}>读取本机模型</button>
        {discovery && <p role={discovery.failed ? "alert" : "status"}>{discovery.message}</p>}
        <p style={styles.note}>只接受本机地址，例如 Ollama 或 LM Studio。密钥留在本机，不会写成云端密钥。</p>
      </>}
      {draft.mode === "custom" && <>
        <label style={styles.field}>模型名称<input style={styles.input} maxLength={160} value={draft.model_name} onChange={event => updateDraft({ ...draft, model_name: event.target.value })} /></label>
        <label style={styles.field}>服务地址<input style={styles.input} type="url" placeholder="https://…" value={draft.base_url} onChange={event => updateDraft({ ...draft, base_url: event.target.value })} /></label>
        <label style={styles.field}>API Key<input style={styles.input} type="password" autoComplete="off" value={draft.api_key} onChange={event => updateDraft({ ...draft, api_key: event.target.value })} /></label>
        <label style={styles.field}>协议
          <select style={styles.input} value={draft.protocol} onChange={event => updateDraft({ ...draft, protocol: event.target.value === "anthropic" ? "anthropic" : "openai" })}>
            <option value="openai">OpenAI 兼容</option>
            <option value="anthropic">Anthropic Messages</option>
          </select>
        </label>
        <p style={styles.note}>这条配置只给翻译用，不会替换当前对话模型。保存时需要重新填写密钥。</p>
      </>}
      <button type="button" disabled={!dirty} onClick={() => void submit()}>保存翻译模型</button>
    </fieldset>}
  </div>
}

const styles: Record<string, CSSProperties> = {
  root: { minWidth: 0, fontSize: 13 },
  group: { margin: "12px 0", padding: 10, minWidth: 0, border: `1px solid ${tokens.border}`, borderRadius: 8 },
  field: { display: "grid", gap: 5, marginBottom: 8, fontSize: 12 },
  input: { width: "100%", minWidth: 0, boxSizing: "border-box", padding: 6, border: `1px solid ${tokens.borderStrong}`, borderRadius: 5, background: tokens.bgElevated, color: tokens.text },
  note: { margin: "6px 0", color: tokens.textMuted, overflowWrap: "anywhere" },
}
