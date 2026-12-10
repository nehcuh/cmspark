import test from "node:test"
import assert from "node:assert/strict"
import * as fs from "node:fs"
import * as path from "node:path"
import { isParallelList, PARALLEL_LIST_MIN_ITEMS } from "../src/sidepanel/components/meeting-document-layout"

// Works from .test-dist/tests (npm test) and from tests/ (direct node --test).
const repoRoot = path.resolve(__dirname, path.basename(path.dirname(__dirname)) === ".test-dist" ? "../../.." : "../..")
const extensionRoot = path.join(repoRoot, "chrome-extension", "src", "sidepanel")
const read = (file: string) => fs.readFileSync(path.join(extensionRoot, file), "utf8")

test("parallel list rule: four or more short, non-nested siblings become columns", () => {
  const item = (text = "决议事项") => ({ text, nested: false })
  assert.equal(PARALLEL_LIST_MIN_ITEMS, 4)
  assert.equal(isParallelList([item(), item(), item()]), false, "three items stay single column")
  assert.equal(isParallelList([item(), item(), item(), item()]), true)
  assert.equal(isParallelList([item(), item(), item(), { text: "含子列表", nested: true }]), false, "nested lists need full width")
  assert.equal(isParallelList([item(), item(), item(), { text: "长".repeat(241), nested: false }]), false, "long prose needs full width")
  assert.equal(isParallelList([]), false)
})

test("minutes document columnizes parallel lists after pairing decisions with actions", () => {
  const document = read("components/MeetingMinutesDocument.tsx")
  assert.match(document, /pairMeetingLists\(container\)\s*\n\s*columnizeParallelLists\(container\)/)
  const styles = read("components/meeting-reader-styles.ts")
  assert.match(styles, /\.meeting-list-columns \{column-width:16rem/)
  assert.match(styles, /\.meeting-list-columns > li \{break-inside:avoid/)
})

test("Side Panel keeps key frames by default and remembers the choice", () => {
  const panel = read("components/MeetingPanel.tsx")
  assert.match(panel, /localStorage\.getItem\("cmspark-meeting-retain-frames"\) !== "0"/)
  assert.match(panel, /localStorage\.setItem\("cmspark-meeting-retain-frames"/)
})

test("Side Panel locks the generate button while saved minutes still match their materials", () => {
  const panel = read("components/MeetingPanel.tsx")
  assert.match(panel, /const minutesCurrent = !!minutesMd && !minutesStale && !minutesDirty && !minutesConfirmation/)
  const button = panel.slice(panel.indexOf('data-testid="meeting-include-visual"'))
  const tag = button.slice(button.indexOf("<button"), button.indexOf("</button>"))
  assert.match(tag, /disabled=\{busy \|\| minutesDirty \|\| !ack \|\| capturing \|\| minutesCurrent/)
  assert.match(tag, /minutesCurrent \? "纪要已是最新" : "重新生成纪要"/)
  assert.match(tag, /title=\{minutesCurrent \? "纪要已是最新/)
})

test("Side Panel explains why minutes are text-only and offers frame analysis", () => {
  const panel = read("components/MeetingPanel.tsx")
  assert.match(panel, /data-testid="meeting-frames-unanalyzed"/)
  assert.match(panel, /去分析画面/)
  assert.match(panel, /data-testid="meeting-no-visual-evidence"/)
  assert.match(panel, /本场没有画面证据，纪要仅为文字/)
  // Only a session that actually retained zero frames may claim "no evidence";
  // a cleared frameStatus (meeting switch / remount) must not bad-mouth local frames.
  assert.match(panel, /frameStatus\?\.saved === 0 && transcript\.trim\(\)/)
  assert.doesNotMatch(panel, /\(frameStatus\?\.saved \?\? 0\) === 0 && transcript\.trim\(\)/)
})

test("Side Panel compares current template / visual option with the inputs persisted on the minutes", () => {
  const panel = read("components/MeetingPanel.tsx")
  assert.match(panel, /const \[templateHash, setTemplateHash\] = useState<string \| null \| undefined>\(undefined\)/)
  assert.match(panel, /if \(!templateLoaded\) \{ setTemplateHash\(undefined\); return \}\s*\n\s*const text = templateMdRef\.current\.trim\(\)/)
  assert.match(panel, /setTemplateLoaded\(true\)/)
  assert.match(panel, /\}, \[templateMd, templateLoaded\]\)/)
  assert.match(panel, /crypto\.subtle\.digest\("SHA-256", new TextEncoder\(\)\.encode\(text\)\)/)
  assert.match(panel, /\}, \[templateMd\]\)/)
  assert.match(panel, /\(templateHash !== undefined && templateHash !== \(saved\.minutes\.template_sha256 \?\? null\)\) \|\| includeVisualRef\.current !== \(saved\.minutes\.include_visual !== false\)\)\)/)
  assert.match(panel, /const minutesOptionsChanged = \(templateHash !== undefined && templateHash !== \(minutesDetails\?\.template_sha256 \?\? null\)\) \|\| includeVisualRef\.current !== \(minutesDetails\?\.include_visual !== false\)/)
  assert.match(panel, /!minutesConfirmation && !minutesOptionsChanged/)
  // A template arriving from storage after the meeting must not mark the minutes stale.
  assert.match(panel, /loaded\.text === transcript && loaded\.notes === referenceNotes\) return\s*\n\s*if \(minutesMd\) setMinutesStale\(true\)\s*\n\s*\}, \[transcript, referenceNotes\]\)/)
  for (const gone of ["templateDirtyRef", "templateAtMinutesRef", "visualAtMinutesRef", "templateChangedSinceMinutesRef", "templateChangedByMeetingRef", "noteTemplateEdit"]) {
    assert.equal(panel.includes(gone), false, `${gone} must be replaced by the persisted-input comparison`)
  }
})

test("Summoner meeting page locks fresh minutes the same way", () => {
  const workflow = fs.readFileSync(path.join(repoRoot, "companion", "src", "summoner", "meeting-workflow.ts"), "utf8")
  const web = fs.readFileSync(path.join(repoRoot, "companion", "src", "summoner-web.ts"), "utf8")
  assert.match(workflow, /function meetingMinutesUpToDate\(\)\{return meetingMinutesFresh && \(typeof meetingId==="undefined" \|\| !meetingId\) && !!\(typeof lastMeetingId!=="undefined" && lastMeetingId\);\}/)
  assert.match(workflow, /minutesButton\.disabled=disabled \|\| meetingMinutesUpToDate\(\);/)
  assert.match(workflow, /minutesButton\.textContent=minutesLive\?"结束并生成纪要":meetingMinutesUpToDate\(\)\?"纪要已是最新":meetingHasMinutes\?"重新生成纪要":"生成会议纪要";/)
  assert.match(workflow, /minutesLive=!!\(\(typeof sttLive!=="undefined" && sttLive\) \|\| \(meetingContinuous&&meetingContinuous\.active\)\)/)
  assert.match(workflow, /var meetingMinutesServerFresh=false,meetingMaterialDirty=false,visualAtMinutes=true;/)
  assert.match(workflow, /function syncMinutesFresh\(\)\{\s*\n\s*meetingMinutesFresh=meetingMinutesServerFresh&&!meetingMaterialDirty&&\(\(\$\("meetingIncludeVisual"\)\.checked!==false\)===visualAtMinutes\);\s*\n\s*refreshMinutesButton\(meetingWorkBusy\);/)
  // A read of the meeting's materials leaves the material flag to the reference form: an
  // unsaved reference edit still unlocks regeneration after a transcript refresh, and a
  // form nobody edited leaves the minutes as fresh as the server says they are. The read's
  // ticket travels with the reference: a refused reply leaves the material flags alone too.
  assert.match(workflow, /meetingHasMinutes=!!\(m\.minutes&&m\.minutes\.raw_md\);meetingMinutesServerFresh=!!\(m\.minutes&&m\.minutes\.raw_md&&!m\.minutes\.stale\);\s*\n\s*applyMeetingReference\(m,rev,seq\);\s*\n\s*visualAtMinutes=m\.minutes\?\(m\.minutes\.include_visual!==false\):\(\$\("meetingIncludeVisual"\)\.checked!==false\);syncMinutesFresh\(\);/)
  assert.match(workflow, /meetingReferenceMeeting=m\.id;meetingMaterialDirty=meetingReferenceEdited\(\);/)
  assert.match(workflow, /\$\("meetingReferenceNotes"\)\.oninput=function\(\)\{meetingMaterialDirty=true;syncMinutesFresh\(\);/)
  assert.match(workflow, /\$\("meetingIncludeVisual"\)\.onchange=function\(\)\{syncMinutesFresh\(\)\};/)
  // Imports bypass oninput; every material change must unlock regeneration.
  assert.match(workflow, /if\(m\.minutes\)\{meetingMaterialDirty=true;syncMinutesFresh\(\);\} \/\/ new transcript material/)
  assert.match(workflow, /\$\("meetingReferenceSection"\)\.open=true;\s*\n\s*meetingMaterialDirty=true;syncMinutesFresh\(\); \/\/ imported notes replace the material/)
  assert.match(workflow, /await saveMeetingReference\(id\);meetingMaterialDirty=true;syncMinutesFresh\(\);selectMeetingView\(false\);/)
  const savedResult = workflow.slice(workflow.indexOf("function showMeetingMinutesResult("), workflow.indexOf("function showSavedMeetingMinutes("))
  assert.match(savedResult, /meetingMinutesServerFresh=!minutes\.stale;meetingMaterialDirty=false;visualAtMinutes=minutes\.include_visual!==false;\s*\n\s*syncMinutesFresh\(\);/)
  assert.match(workflow, /showMeetingMinutesResult\(d\.meeting,d\.minutes\);/)
  assert.equal(workflow.includes("visualChangedByMeeting"), false)
  assert.doesNotMatch(workflow, /"meetingRec","meetingMinutesBtn","meetingIncludeVisual"/)
  assert.match(web, /mins\.disabled=meetingWorkBusy \|\| !!meetingEnding \|\| meetingMinutesUpToDate\(\);/)
  assert.match(web, /meetingMinutesUpToDate\(\)\?"纪要已是最新":meetingHasMinutes\?"重新生成纪要":"生成会议纪要"/)
})
