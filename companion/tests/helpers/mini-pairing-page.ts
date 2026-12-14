/**
 * Which document the pairing tab shows, and when it is the pairing page.
 *
 * Used by companion/tests/mini-translation-windows-990.test.ts (stage PAIR): the extension is paired with the
 * daemon from its side panel page, opened with Target.createTarget.
 */
export type PairingPageState = {
  /** location.href of the document the tab shows right now */
  href: string
  /** document.readyState of that document */
  readyState: string
  /** chrome.runtime.id when the document is an extension page, else null */
  runtimeId: string | null
}

/** One answer of the pairing tab: a readable state, or a closed token naming what came instead. */
export type PairingPageProbe = {
  state: PairingPageState | undefined
  problem: string | null
}

/**
 * Expression evaluated in the tab (plain JavaScript: it runs in the page, not in this process).
 * It answers a JSON string. A new tab's initial empty document has no chrome.runtime and may not define
 * window.chrome at all, so every field is read without assuming either exists.
 */
export function pairingPageStateExpression(): string {
  return 'JSON.stringify({href: location.href, readyState: document.readyState, runtimeId: (globalThis.chrome && globalThis.chrome.runtime && globalThis.chrome.runtime.id) || null})'
}

/** Parse the tab's answer. Anything that is not a complete state is refused, never read as a state. */
export function readPairingPageState(answer: unknown): PairingPageState {
  let value: unknown = answer
  if (typeof answer === 'string') {
    try { value = JSON.parse(answer) } catch { value = undefined }
  }
  const state = value as Partial<PairingPageState> | null | undefined
  if (!state || typeof state.href !== 'string' || typeof state.readyState !== 'string'
    || !(state.runtimeId === null || typeof state.runtimeId === 'string')) {
    throw new Error('PAIRING_PAGE_STATE_UNREADABLE')
  }
  return { href: state.href, readyState: state.readyState, runtimeId: state.runtimeId }
}

// The first line of a failure without URLs. CDP reports an exception as JSON whose text names the cause
// ("Execution context was destroyed."); a method timeout and an unreadable answer already are one line.
function closedProblem(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error)
  let text = raw
  try {
    const detail = JSON.parse(raw) as { text?: unknown } | null
    if (detail && typeof detail === 'object' && typeof detail.text === 'string') text = detail.text
  } catch { /* not a CDP exception: the message itself */ }
  text = text.replace(/[a-z-]+:\/\/\S*/gi, '<url>').split('\n')[0].trim().slice(0, 80)
  return `NO_STATE ${text || 'unknown'}`
}

/**
 * Ask the tab once for its state. A probe that lands while the document is being replaced, or that the tab
 * does not answer, is not a state: it is recorded as a problem and the tab counts as not ready.
 */
export async function probePairingPage(evaluate: (expression: string) => Promise<unknown>): Promise<PairingPageProbe> {
  try {
    return { state: readPairingPageState(await evaluate(pairingPageStateExpression())), problem: null }
  } catch (error) {
    return { state: undefined, problem: closedProblem(error) }
  }
}

/**
 * A new tab shows its initial empty document (about:blank, readyState "complete", no chrome.runtime) until its
 * navigation commits, so `document.readyState === 'complete'` holds before the extension page exists. The
 * pairing page is ready only when the committed document is the expected page of the expected extension and
 * has finished loading.
 */
export function isPairingPageReady(probe: PairingPageProbe | undefined, pairingUrl: string, extensionId: string): boolean {
  const state = probe?.state
  return state !== undefined && state.href === pairingUrl && state.readyState === 'complete' && state.runtimeId === extensionId
}

type PairingPageKind = 'pairing-page' | 'initial-empty' | 'another-extension-page' | 'error-page' | 'other'

function kindOf(state: PairingPageState, pairingUrl: string): PairingPageKind {
  if (state.href === pairingUrl) return 'pairing-page'
  if (state.href === 'about:blank') return 'initial-empty'
  if (state.href.startsWith('chrome-error://')) return 'error-page'
  if (state.href.startsWith('chrome-extension://')) return 'another-extension-page'
  return 'other'
}

/** Closed fields for a failure message: which kind of document, its readyState, whether chrome.runtime exists. No URLs. */
export function describePairingPage(probe: PairingPageProbe | undefined, pairingUrl: string): string {
  if (!probe) return 'PAIRING_PAGE_STATE document=none (the tab was not probed)'
  const state = probe.state
  if (!state) return `PAIRING_PAGE_STATE document=unknown ${probe.problem}`
  const readyState = /^[a-z]+$/.test(state.readyState) ? state.readyState : 'unknown'
  return `PAIRING_PAGE_STATE document=${kindOf(state, pairingUrl)} readyState=${readyState} runtime=${state.runtimeId === null ? 'absent' : 'present'}`
}
