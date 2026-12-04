import test from "node:test"
import assert from "node:assert/strict"
import * as fs from "node:fs"
import * as path from "node:path"
import {
  renderMeetingMinutesHtml,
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

test("Batch 084 (G-036): renderMeetingMinutesHtml preserves 〔...〕 quotes containing markdown metacharacters", () => {
  const fakeRenderMd = (s: string) =>
    s
      .replace(/\*([^*]+)\*/g, "<em>$1</em>")
      .replace(/_([^_]+)_/g, "<i>$1</i>")
      .replace(/`([^`]+)`/g, "<code>$1</code>")
  const esc = (s: string) => s.replace(/[&<>]/g, (c) => (c === "&" ? "&amp;" : c === "<" ? "&lt;" : "&gt;"))

  const md = "- 结论 *重要* 〔原话包含 *星号* 和 _下划线_ 以及 `code` <tag>〕"
  const html = renderMeetingMinutesHtml(md, fakeRenderMd, esc)
  assert.match(html, /<em>重要<\/em>/, "markdown outside quotes still renders")
  assert.ok(
    html.includes("〔原话包含 *星号* 和 _下划线_ 以及 `code` &lt;tag&gt;〕"),
    `quote inside 〔...〕 must survive intact & escaped without tag splitting, got: ${html}`,
  )
})

test("Batch 084 (G-036): SUMMONER_STATUS_LABELS is authoritative across lease & queue codes", () => {
  assert.equal(SUMMONER_STATUS_LABELS.OVERLAY_STANDBY, "侧栏占用了输入")
  assert.equal(SUMMONER_STATUS_LABELS.LEASE_REV_MISMATCH, "侧栏占用了输入")
  assert.equal(resolveSummonerStatusCode("error: OVERLAY_STANDBY"), "OVERLAY_STANDBY")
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
  if (!summonerWebSrc.includes("CMMEETINGQUOTE")) {
    errs.push("summoner-web.ts must mask 〔...〕 quotes before renderMd")
  }
  if (!meetingPanelSrc.includes("assistant.current?.stopped(), { disconnectGraceMs: MEETING_DISCONNECT_FINALIZE_MS }")) {
    errs.push("MeetingPanel.tsx assistant channel must pass disconnectGraceMs: MEETING_DISCONNECT_FINALIZE_MS (G-037)")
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

  // Negative checks
  assert.ok(validateBatch084Guards(winMiniSrc.replace("private enqueue(", "private runNow("), summonerWebSrc, summonerClientSrc, meetingPanelSrc, meetingLiveSrc).length > 0)
  assert.ok(validateBatch084Guards(winMiniSrc, summonerWebSrc.replace(/CMMEETINGQUOTE/g, "RAW"), summonerClientSrc, meetingPanelSrc, meetingLiveSrc).length > 0)
  assert.ok(validateBatch084Guards(winMiniSrc, summonerWebSrc, summonerClientSrc, meetingPanelSrc.replace("{ disconnectGraceMs: MEETING_DISCONNECT_FINALIZE_MS }", "{}"), meetingLiveSrc).length > 0)
  assert.ok(validateBatch084Guards(winMiniSrc, summonerWebSrc, summonerClientSrc, meetingPanelSrc, meetingLiveSrc.replace("auxiliaryReasoningEffort(", "rawEffort(")).length > 0)
})
