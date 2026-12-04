import test from "node:test"
import assert from "node:assert/strict"
import * as fs from "node:fs"
import * as path from "node:path"
import {
  resolveSummonerStatusCode,
  SUMMONER_STATUS_LABELS,
} from "../src/summoner/status-labels"
import { createMeetingLiveService } from "../src/meeting/meeting-live"

function repoPath(...parts: string[]): string {
  const cwd = process.cwd()
  const direct = path.join(cwd, ...parts)
  if (fs.existsSync(direct)) return direct
  return path.join(cwd, "..", ...parts)
}

test("Batch 084 (G-036): SUMMONER_STATUS_LABELS is authoritative across lease & queue codes", () => {
  assert.equal(SUMMONER_STATUS_LABELS.OVERLAY_STANDBY, "侧栏占用了输入")
  assert.equal(SUMMONER_STATUS_LABELS.LEASE_REV_MISMATCH, "侧栏占用了输入")
  assert.equal(resolveSummonerStatusCode("error: OVERLAY_STANDBY"), "OVERLAY_STANDBY")
})

test("Batch 084 (G-036 security): summoner-web esc() escapes quotes and displayMeetingMinutes restores quotes only in DOM Text nodes", () => {
  const summonerWebSrc = fs.readFileSync(repoPath("companion/src/summoner-web.ts"), "utf8")
  // 1. esc() must escape &, <, >, ", and '
  assert.match(summonerWebSrc, /function esc\(s\)\{return String\(s\)\.replace\(\/\[&<>"'\]\/g/)
  assert.match(summonerWebSrc, /&quot;/)
  assert.match(summonerWebSrc, /&#39;/)

  // 2. displayMeetingMinutes must use per-render random prefix + TreeWalker SHOW_TEXT (never raw innerHTML regex)
  const start = summonerWebSrc.indexOf("function displayMeetingMinutes(")
  assert.ok(start >= 0)
  const block = summonerWebSrc.slice(start, start + 2600)
  assert.match(block, /crypto\.randomUUID/, "must use per-render random prefix (no static token collision)")
  assert.match(block, /createTreeWalker\(body,NodeFilter\.SHOW_TEXT\)/, "must restore citations only inside DOM Text nodes (prevents HTML attribute injection)")
  assert.match(block, /q!==undefined\?q:tok/, "must preserve unknown tokens verbatim instead of silently deleting")
  assert.doesNotMatch(block, /CMMEETINGQUOTE/, "must not use static CMMEETINGQUOTE placeholder")
  assert.doesNotMatch(block, /renderedMd\.replace\(/, "must not unmask citations via raw HTML string regex")
})

test("Batch 084 (Agent A edge case): hideSummonerWebShell must not kill shared overlay Chrome when a meeting window is open", () => {
  const summonerWebSrc = fs.readFileSync(repoPath("companion/src/summoner-web.ts"), "utf8")
  const hideStart = summonerWebSrc.indexOf("export function hideSummonerWebShell")
  assert.ok(hideStart >= 0)
  const hideBlock = summonerWebSrc.slice(hideStart, hideStart + 500)
  assert.match(
    hideBlock,
    /if \(countSseRole\("meeting"\) === 0\)\s*\{[\s\S]*killOverlayShellPid\(\)[\s\S]*closeOverlayChrome\(/,
    "killOverlayShellPid and closeOverlayChrome must be gated on countSseRole('meeting') === 0",
  )
})

test("Batch 084 (G-038): meeting-live enforces default 100k context_window when undefined and normalizes auxiliary reasoning_effort", async () => {
  let seenEffort: unknown
  const meeting: any = {
    id: "mtg_084",
    status: "ready",
    capture_epoch: 1,
    original_transcript: [{ text: "我们需要确认下周交付计划", t0: 0, t1: 1000 }],
    materials: [],
    reference_notes: "",
    reference_name: "",
  }
  const svc = createMeetingLiveService(
    () => ({
      llm: {
        base_url: "https://api.example/v1",
        api_key: "sk-test",
        model_name: "demo",
        // undefined context_window must default safely to 100_000 (not NaN/skip)
        context_window: undefined as any,
        auxiliary_reasoning_effort: "high" as any, // invalid for auxiliary -> normalized by auxiliaryReasoningEffort
      } as any,
      profileId: null,
      profileName: null,
    }),
    () =>
      ({
        async *streamChat(params: any) {
          seenEffort = params.reasoning_effort
          yield { type: "token", text: "### 草稿\n- 确认交付计划" }
        },
      }) as any,
    async () => ({ ok: true, text: "我们需要确认下周交付计划" }) as any,
    () => meeting,
  )

  const prep = await svc.handle("mtg_084", { action: "prepare" }, "peer-1")
  assert.equal(prep.type, "meeting.live.result")
  meeting.status = "recording"
  meeting.capture_epoch = 2

  const run = await svc.handle("mtg_084", { action: "run", token: (prep as any).token, run: "11111111-1111-1111-1111-111111111111" }, "peer-1")
  assert.equal(run.type, "meeting.live.result")
  assert.equal(seenEffort, "low", "auxiliaryReasoningEffort must clamp unsupported effort to low/none")
})

function validateBatch084Guards(
  winMiniSrc: string,
  summonerWebSrc: string,
  summonerClientSrc: string,
  meetingPanelSrc: string,
  meetingLiveSrc: string,
): string[] {
  const errs: string[] = []
  if (!winMiniSrc.includes("private changes = Promise.resolve()") || !winMiniSrc.includes("private enqueue(")) {
    errs.push("WindowsMini must serialize start/toggle/openHotkeySettings through private changes queue")
  }
  if (!summonerWebSrc.includes("SUMMONER_STATUS_LABELS") || !summonerClientSrc.includes("SUMMONER_STATUS_LABELS")) {
    errs.push("summoner-web.ts and summoner/client.ts must share SUMMONER_STATUS_LABELS")
  }
  if (summonerClientSrc.includes('OVERLAY_STANDBY: "侧栏占用了输入"')) {
    errs.push("summoner/client.ts must not duplicate hardcoded OVERLAY_STANDBY copy")
  }
  if (!summonerWebSrc.includes("createTreeWalker(body,NodeFilter.SHOW_TEXT)")) {
    errs.push("summoner-web.ts must mask 〔...〕 quotes and restore only via DOM Text TreeWalker")
  }
  const assistIdx = meetingPanelSrc.indexOf("const assistantChannel = useRef")
  const assistSlice = assistIdx >= 0 ? meetingPanelSrc.slice(assistIdx, assistIdx + 1400) : ""
  if (
    !assistSlice.includes("disconnectGraceMs: MEETING_DISCONNECT_FINALIZE_MS") ||
    assistSlice.includes("return () => { widget.destroy()")
  ) {
    errs.push("MeetingPanel.tsx assistant channel must pass disconnectGraceMs: MEETING_DISCONNECT_FINALIZE_MS and survive transient disconnects (G-037)")
  }
  if (!meetingLiveSrc.includes("auxiliaryReasoningEffort(") || !meetingLiveSrc.includes("Number.isFinite(contextWindow)")) {
    errs.push("meeting-live.ts must use auxiliaryReasoningEffort() and finite default contextWindow (G-038)")
  }
  return errs
}

test("Batch 084 Architecture Guard + Deletion Test negative checks", () => {
  const winMiniSrc = fs.readFileSync(repoPath("companion/src/mini/windows-mini.ts"), "utf8")
  const summonerWebSrc = fs.readFileSync(repoPath("companion/src/summoner-web.ts"), "utf8")
  const summonerClientSrc = fs.readFileSync(repoPath("companion/src/summoner/client.ts"), "utf8")
  const meetingPanelSrc = fs.readFileSync(repoPath("chrome-extension/src/sidepanel/components/MeetingPanel.tsx"), "utf8")
  const meetingLiveSrc = fs.readFileSync(repoPath("companion/src/meeting/meeting-live.ts"), "utf8")

  assert.deepEqual(
    validateBatch084Guards(winMiniSrc, summonerWebSrc, summonerClientSrc, meetingPanelSrc, meetingLiveSrc),
    [],
  )

  // Negative 1: removing WindowsMini changes queue fails
  assert.ok(validateBatch084Guards(winMiniSrc.replace("private enqueue(", "private run("), summonerWebSrc, summonerClientSrc, meetingPanelSrc, meetingLiveSrc).length > 0)
  // Negative 2: removing DOM Text-node citation restoration fails
  assert.ok(validateBatch084Guards(winMiniSrc, summonerWebSrc.replace("createTreeWalker(body,NodeFilter.SHOW_TEXT)", "removed"), summonerClientSrc, meetingPanelSrc, meetingLiveSrc).length > 0)
  // Negative 3: restoring immediate widget teardown on companionConnected flip fails
  assert.ok(validateBatch084Guards(winMiniSrc, summonerWebSrc, summonerClientSrc, meetingPanelSrc.replace("disconnectGraceMs: MEETING_DISCONNECT_FINALIZE_MS", "removed"), meetingLiveSrc).length > 0)
  // Negative 4: dropping auxiliaryReasoningEffort in meeting-live.ts fails
  assert.ok(validateBatch084Guards(winMiniSrc, summonerWebSrc, summonerClientSrc, meetingPanelSrc, meetingLiveSrc.replace("auxiliaryReasoningEffort(", "removed(")).length > 0)
})
