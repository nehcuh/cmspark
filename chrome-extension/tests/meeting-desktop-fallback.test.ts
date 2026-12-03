// 桌面会议无共享声音的显式麦克风回退 — MeetingPanel 接线契约。
// 行为本体（typed errors / 单次 getUserMedia / audioSource）由
// desktop-meeting-media.test.ts 与 meeting-desktop-input.test.ts 真实驱动；
// 本文件按 sheet-family-pr5 的源码断言约定钉住面板接线：
// 1) 回退只能由真实点击回答，不静默扩采、不双开；
// 2) audioSource 诚实展示实际声音范围；
// 3) 所有选择失败回 idle，停止/生成可达；
// 4) macOS 整屏无系统声音说明。

import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"

const src = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8")
const panel = src("src/sidepanel/components/MeetingPanel.tsx")

test("the no-shared-audio fallback is stored for a real click, never auto-answered", () => {
  // The offer callback stores the answer callback into state; it must not resolve it.
  const offer = panel.slice(
    panel.indexOf("}, includeMicrophone ? answer => {"),
    panel.indexOf("} : undefined, store).then(media => {"),
  )
  assert.ok(offer.length > 0, "fallback offer wiring exists")
  assert.match(offer, /setMicrophoneFallback\(\(\) => answer\)/)
  assert.doesNotMatch(offer, /answer\(true\)/, "the offer itself must never confirm")
  assert.doesNotMatch(offer, /setTimeout|queueMicrotask|Promise\.resolve/, "no automatic answer")
  // Only offered when the user already allowed microphone capture.
  assert.match(panel, /}, includeMicrophone \? answer => \{/)
})

test("both fallback buttons answer only inside onClick and are labelled explicitly", () => {
  const section = panel.slice(
    panel.indexOf('data-testid="meeting-microphone-fallback"'),
    panel.indexOf("{pendingTarget && externalLive &&"),
  )
  assert.ok(section.length > 0, "fallback section renders")
  assert.match(section, /仅画面\+我的麦克风/)
  assert.match(section, /取消重选/)
  assert.match(section, /不会录到对方声音/)
  const confirm = section.slice(
    section.indexOf('data-testid="meeting-microphone-fallback-confirm"'),
    section.indexOf('data-testid="meeting-microphone-fallback-cancel"'),
  )
  assert.match(confirm, /onClick=\{\(\) => \{[\s\S]*?answer\(true\)/)
  const cancel = section.slice(section.indexOf('data-testid="meeting-microphone-fallback-cancel"'))
  assert.match(cancel, /onClick=\{\(\) => \{[\s\S]*?answer\(false\)/)
  assert.match(cancel, /fallbackDeclinedRef\.current = true/)
  // The panel never opens a device itself; getUserMedia lives behind the click in the media module.
  assert.doesNotMatch(panel, /getUserMedia\(/)
  assert.doesNotMatch(panel, /getDisplayMedia\(/)
})

test("audioSource is shown honestly from the actual media, not the requested checkbox scope", () => {
  assert.match(panel, /desktopAudioLabel\(media\.audioSource\)/)
  assert.match(panel, /desktopAudioScopeRef\.current = scope/)
  assert.match(panel, /const scope = desktopAudioScopeRef\.current \?\? audioScope/)
  assert.match(panel, /本次仅录制画面和我的麦克风，不含对方声音/)
  assert.match(panel, /实际声音：\$\{desktopAudioScope\}/)
  const label = panel.slice(panel.indexOf("function desktopAudioLabel"), panel.indexOf("const DESKTOP_SELECTION_FAILURE_CODES"))
  assert.match(label, /仅我的麦克风（画面无共享声音）/)
  assert.match(label, /共享来源声音和麦克风音频/)
})

test("every desktop selection failure returns the panel to idle so stop/generate stay reachable", () => {
  const codes = panel.slice(
    panel.indexOf("const DESKTOP_SELECTION_FAILURE_CODES"),
    panel.indexOf("]", panel.indexOf("const DESKTOP_SELECTION_FAILURE_CODES")),
  )
  for (const code of ["capture_cancelled", "desktop_permission_denied", "desktop_no_shared_audio",
    "desktop_no_media", "desktop_selection_failed", "desktop_source_lost"]) {
    assert.ok(codes.includes(`"${code}"`), `${code} must reset to idle`)
  }
  assert.match(panel, /DESKTOP_SELECTION_FAILURE_CODES\.includes\(code\) \|\| phaseRef\.current === "starting"/)
  // Declining the fallback keeps a re-selection hint instead of a silent clear.
  assert.match(panel, /已取消本次选择。请重新选择共享来源并勾选共享声音，或改用仅麦克风。/)
})

test("the pending fallback is cleared on error, end, context change and a fresh start", () => {
  assert.match(panel, /onError: code => \{[\s\S]*?setMicrophoneFallback\(null\)/)
  assert.match(panel, /onEnd: status => \{[\s\S]*?setMicrophoneFallback\(null\)/)
  const contextEffect = panel.slice(
    panel.indexOf("if (phaseRef.current === \"starting\" && startupContext.current !== contextKey)"),
    panel.indexOf("cancelStartingRef.current = true"),
  )
  assert.match(contextEffect, /setMicrophoneFallback\(null\)/)
  assert.match(panel, /setChooseDesktop\(null\); setMicrophoneFallback\(null\); fallbackDeclinedRef\.current = false/)
})

test("macOS whole-screen sharing carries an explicit no-system-audio note", () => {
  assert.match(panel, /desktopMeetingSystemAudioNote/)
  assert.match(panel, /const macSystemAudioNote = desktopMeetingSystemAudioNote\(typeof navigator !== "undefined" \? navigator\.userAgent : ""\)/)
  assert.match(panel, /macSystemAudioNote\r?\n\s*\? `保存后可在「会议回放」播放录屏。\$\{macSystemAudioNote\}`/)
  assert.match(panel, /macOS 整屏共享不含系统声音/)
  assert.match(panel, /macOS 窗口共享不含系统声音/)
})
