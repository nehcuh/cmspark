# Design

## Source of truth
Active · 2026-12-12 · [Desktop visual direction #957](https://github.com/nehcuh/cmspark/issues/957) · [Design comparisons and interaction references](docs/design/desktop-957/README.md). Existing capability contracts follow [#752](https://github.com/nehcuh/cmspark/issues/752), [#753](https://github.com/nehcuh/cmspark/issues/753), [#754](https://github.com/nehcuh/cmspark/issues/754), [#481](https://github.com/nehcuh/cmspark/issues/481), [#488](https://github.com/nehcuh/cmspark/issues/488), [#490](https://github.com/nehcuh/cmspark/issues/490), [#497](https://github.com/nehcuh/cmspark/issues/497).
This is the current UI/UX contract for the extension workspace, summoner, settings,
code panel, terminal, confirmation cockpit, meetings, graphs and tray. It consolidates
#469 / #471 / #473 / #474 / #476 / #477 instead of appending competing layout rules.
`docs/DESIGN.md` retains capability/safety contracts; its older mascot-first,
tiny-chrome and narrow-only presentation is superseded.

Evidence: [workspace audit](docs/audit/2026-09-08-workspace-ux-audit.md).
Scope and proposal: [current repairs and projects](docs/superpowers/plans/2026-09-08-workspace-projects-ux.md).
Native prerequisites: [#476 plan](docs/superpowers/plans/2026-09-08-desktop-workbench.md).
The user prefers Codex's quiet hierarchy. No current Codex screenshot was inspected
for this revision; this is not a pixel-matching or feature-parity claim.

## Brand
CMspark uses Google Material 3 Expressive across launcher, meeting and workbench surfaces.
Indigo marks the primary action. Tonal containers group related controls, and a filled
indicator with a label identifies the active destination. Keep the document on a quiet
reading surface, use sans-serif type with explicit headline/body/label roles, and use
tabular digits for elapsed time. Preserve contrast in dark mode and visible keyboard focus.
Use stable shapes for persistent controls. Apply motion to direct interaction and respect
reduced motion. Native window controls follow their host. Error, recording and service
state retain independent semantic colors, icons and text.
The static app/extension mark is owned by `scripts/lib/brand-icon.mjs`. The tray
alone represents Companion process state: green solid center running, red hollow
stopped, amber unknown. No tray title or redundant menu header; tooltip and native
accessibility retain words. WebSocket connectivity is separate. Keep macOS,
Windows and extension assets aligned.

## Product goals
Make conversation, prior work and the next action easy to find. Input, recording
feedback, stop and pending confirmation remain reachable. A coding run belongs to
its originating conversation; changing views does not transfer ownership.
The complete #476 desktop workbench supports work without Codex, with optional
programming agents and existing Chrome for web tasks. This is a product goal;
the current Chromium summoner is transitional, not that complete native product.

Current #481 delivery: voice reliability/feedback (#482), coding-session scope
(#483), summoner manual tags/groups using existing metadata, and conversation-first
navigation. #641 adds optional name-only Project metadata and explicit conversation
membership. Project directory defaults, a global activity center, merged code/terminal
workspace and native management remain future work. No copied Codex assets, mandatory
external agent, blanket permission or automatic live-configuration migration.

Quick Chat (#917) opens as a compact, chat-first window from the first tray item. The desktop workbench keeps its own entry and shortcut. Secondary meeting, browser and sizing commands share one disclosure. [Interaction design](docs/superpowers/specs/2026-11-27-tray-quick-chat.md).

## Personas and jobs
Change managers assemble sourced requirements, versions, artifacts, architecture,
runtime, code and test evidence. Developers continue across conversations and
repositories with optional programming agents. Others read websites, dictate a
message or record meetings. Ordinary conversations require no repository or project.

## Information architecture
[Task paths and settings map #1092](docs/superpowers/specs/2026-12-12-workspace-navigation.md)
and [interactive screenshots](docs/design/workspace-1092/index.html) cover the current release candidate.
The full workspace starts in Today and offers Todos, Chat, Meetings, Resources & Tools
and Activity Records. The browser side panel opens in Chat with a brief todo projection
and an explicit full-workspace entry (#752–#754). Preserve all existing capabilities below. Personal todos have independent handling and feedback states, confirmed source provenance and persistent reminders. Candidate extraction never silently commits a todo. Activity capture is off by default, selected visible frontmost apps only; OCR model processing has a separate opt-in.

Quick Chat prioritizes recent titles, local calendar groups and search. Move row
management into a keyboard-accessible menu. Keep the macOS Mini cat exclusive to the
floating control. Preserve its 46 pt target, solid accessibility variant, pointer and
menu interactions. The tray remains the process indicator.

Use one tool catalogue across the resources directory, chat shortcuts and composer.
Scene and Expert are two ways to find one active conversation template. Preview the
replacement before applying it. Expert delegation has its own proposal and confirmation.
Search settings locally. Enter navigates locally. Require an explicit request for AI
suggestions and keep the original view on dismissal.

Semantic settings use the configured AI to generate constrained alternatives with old/new values, reasons and prerequisites. Input/voice-end never applies changes. Users select changes and explicitly apply; stale proposals are rejected and saved values are read back. No secrets or privilege changes through model-generated keys. [Approved design](docs/superpowers/specs/2026-10-21-workspace-and-semantic-settings-design.md).

Wide extension navigation (#497): new conversation; supporting resources above
conversations, expanded by default; collapsible recent conversations with visible
management; settings. Resource and conversation sections can be independently
collapsed using semantic controls. Collapsing conversations hides only its filter
and recent rows, retaining new conversation and management. Preserve filter text
and active selection across collapse/expand; never select or delete on collapse.
Narrow extension navigation retains conversations before resources, with resources
initially collapsed to preserve vertical space. This wide-only override does not
change the summoner's current navigation. Preserve every existing capability entry.
Name browser tabs “浏览器标签页”; conversation categories remain “标签 / 分组”.
Wide screens have left navigation and one main conversation. Narrow navigation is
a text-triggered, nonmodal, in-flow disclosure. StatusRail is the single header:
title, narrow navigation/new-conversation controls, existing popout/management/
status/more. FocusBand owns priority feedback; its coding slot shows only the
current conversation's session. A background event cannot open another thread's panel.

ThreadList owns extension history, time/tags/manual/AI views, trash and bulk actions.
Recent navigation projects the same store. Summoner uses persisted `user_tags` and
`topic_folder`, not a second grouping store. AI grouping derives from extracted tags
and never rewrites manual grouping. Keep AI extraction, cleanup and graph entries.
Full selection uses the current search/tag/trash view and excludes busy threads.
Cleanup suggestions own a separate selection. An empty selection never expands
into a delete-all action. Confirmations show actual targets; only server-confirmed
results update the list. Partial failures stay visible and unknown outcomes require
refresh before retry. Empty cleanup requires server-side content revalidation.
The entire history panel scrolls on short screens; its list cannot collapse to zero.
Meeting close and navigation wait for final transcript persistence and end receipt;
failures retain the panel with a retry action.
Knowledge graph (#490) has a real canvas lifecycle tied to asynchronous data,
an always available searchable document list, explicit fit/zoom/refresh, and
selected-document relations. The list and notices occupy layout space rather
than covering the canvas. Canvas labels are readable by default; collision
suppression never removes list entries. Selection explores in place; opening
the existing knowledge panel is explicit. Isolated documents stay visible.
Color is a grouping aid; solid similarity edges and dashed AI relations retain
their provenance. Search never triggers AI; refresh preserves the user's existing
naming preference (off by default, enabled preference permits existing on-demand
label completion). Organization still requires an explicit action. Existing AI
naming, organization, lock/unlock and relation reasons remain discoverable.
Below 760px, graph and browser stack in a scrollable page; zero documents,
disconnected transport and loading failures have distinct recovery copy.
Existing resource panels use ContextPanelHost above the composer; summoner resource
attachments retain their current surface until native management lands. Label
“used in this conversation” separately from global configuration. Read-only lists
must not imply edit/install/connect capability. Settings uses one named dialog,
category pages (wide rail/narrow select), stable deep links and mounted forms that
preserve drafts. Pairing/elevated trust remains visible; independent saves stay explicit.

Implemented metadata: optional Project → Conversation membership; conversations may
remain outside projects. Optional Project directory defaults and Project-linked
Execution records remain future extensions. Project UI uses its real metadata model,
not a renamed manual folder.

## Design principles
One dominant action per area; supporting controls on demand. Preserve existing
data/execution/confirmation owners. Fix state scope before adding task controls.
Keep completed code results reachable in their conversation; an old run cannot seize
a new conversation's header. Current scope repair does not delete results to simplify UI.
Layout does not grant trust. Confirmation handlers, order/roles, initial focus,
timeout, whitelist, auto-approve defaults and critical evidence retain their contracts.
FocusBand's confirmation/stop priority is authoritative. Cockpit confirmation
DOM/handlers are outside this visual batch. Resizing never grants desktop privileges.

## Visual language
[Workspace and Quick Chat refresh #1087](docs/design/desktop-1087/index.html)
keeps the brand mark and indigo actions. Use cool neutral surfaces, slate text
and pale indigo for selected destinations and user messages. The Today heading
scales from 26 to 34px. Keep the meeting action and the local connection state
visible. Group secondary tools without removing their accessible labels.

`chrome-extension/src/sidepanel/ui/tokens.ts` owns new React colors; Companion HTML
mirrors the palette without a new bundler. Use a white reading
surface, dark ink and accessible indigo primary/on-primary pairs. System sans,
14–16px body, 12–14px control labels and a larger responsive headline for the
active meeting or today. Use 4/8/12/16/24/32px spacing, rounded primary actions,
connected secondary actions and tonal grouped surfaces. Keep long replies
unboxed, with elevation reserved for floating surfaces. Render icons locally.
Terminal uses existing dark tokens. Respect reduced motion.

## Components
Reuse WorkspaceFrame/WorkspaceNavigation, StatusRail, ThreadList/metadata editor,
Modal/tokens, ChatView, ComposerDock, ContextPanelHost and settings pages. Session
selection belongs in shared typed selectors/reducers, not divergent component filters.
Voice state explains preparing/listening/processing/failure next to the mic.
Use explicit scoped classes, not arbitrary inline-style selectors. Share navigation,
copy and data projections with transport adapters when practical; no forced full
React/native rewrite, duplicated thread cache, Agent or confirmation manager.

## Accessibility
Target WCAG 2.2 AA practices: new ordinary text contrast at least 4.5:1, visible
focus, semantic buttons, text alongside risk colors, Enter/Space, Escape and focus
return, no nested interactive elements. Essential controls at least 32px, primary
36px. Preserve live status/destructive copy. Voice animation supplements text and
respects reduced motion. Automated checks are not a conformance certification.

## Responsive behavior
320–759px: full-width conversation, no fixed wide columns; nonmodal navigation
bounded to 36dvh (28dvh below 560px height), independently scrollable. At 760px+:
persistent 220px navigation (244px in the full workspace from 1200px);
conversation reading width up to 780px. ContextPanelHost
is bounded to min(36dvh, 360px), or 28dvh at short height, and yields to confirmation.
Wide settings use a bounded centered dialog. Only message/supporting content shrinks;
composer/stop remain reachable. Long titles wrap/truncate without hiding actions.
Verify 320/390/759/760/1040/1440px widths, 420/480px heights and 200% equivalent reflow.
Quick Chat opens at 520×620 and expands to 1040×760. The host places it on screen.

## Interaction states

Meeting workflow (#492): arrange recording/imported audio, original transcript,
reference notes and minutes as distinct user materials. Word/Markdown/text notes
never replace the transcript. Show raw recognition immediately; optional AI
correction suggestions cannot delay it. Primary stop action explicitly generates
minutes; stop-only and close retain their local-only intent. Confirm current
material saves before generation; retain drafts on failure and label older minutes
as needing an update. Keep corrected transcript and source excerpts reviewable,
with note-only supplements and conflicts separate from audio evidence. Preserve
speaker tools, templates and export under clear, discoverable controls.

Empty suggestions fill, never send. Loading shows the pending action at its source,
never a silent mic. Listening begins only when capture is ready; partial recognition
is distinct from final text. Processing stays visible after stop; failure keeps drafts.
Do not promise hardware-independent transcription latency: record cold/warm setup,
first partial and finalization separately. Save success requires matching persisted
fields/identity, not transport ACK. Switching threads cannot redirect an in-flight
save, transcript, report, approval or session event. Offline offers recovery without
invented completion. Process exit, report import and review approval are distinct.

## Content voice
Chinese product chrome, clear verbs, short labels. Use 对话, 项目 (real entity only),
标签, 分组, 浏览器标签页, 知识, 场景, 设置. Code work may become “代码与终端”;
ACP/PTY details belong inside technical disclosure. Errors point to current settings
labels (“输入与语音”), not stale “设置 → 听写” navigation.

## Implementation constraints
React 18/Plasmo, existing styles/tokens; no new production dependency for this batch.
#481 narrowly expands the authenticated overlay's payload ACL for existing
`thread.update`: only alias/user_tags/topic_folder, using the shared HTTP/WS metadata
patch validator. Unknown fields (including alias plus config) reject the whole patch.
This is an ACL change and a T3 review focus, not an unchanged-policy claim. It
supersedes only #476's scheduling of these low-risk metadata fields; workspace,
trust/config, MCP writes, terminal, install/import and approval remain denied.
Native identity and native confirmation remain prerequisites for privileged #476
work. Current Chrome actions connect/open the existing browser; they are not a
per-operation background guarantee. No profile copying or silent foreground fallback.
Issue-first, owning machine/contract tests, real-render synthetic UI checks, build
and actual independent Grok + DeepSeek gates. Native host behavior, signatures,
microphone performance and Windows runtime need separate evidence. Reports distinguish
current delivery, reviewed design and future capabilities.

Optional name-only Project metadata uses one canonical ProjectStore with stable IDs
and explicit Thread.project_id membership (#641). Both conversation surfaces share
that organization metadata; manual tags/groups and explicit thread workspace bindings
remain separate. Project selection does not create directories or grant permissions.

## Open questions
- [ ] Project directory defaults/suggestions, automatic history migration and Fork
  project inheritance remain follow-ups; the metadata schema does not implement them.
- [ ] Native #476 management, Windows host visuals and task-level Chrome visibility
  remain owned by their slices; current repairs cannot close them.
- [ ] Voice #482: measure installed engine/model cold/warm timing before claiming
  the user's performance issue resolved.
- [ ] Resource/settings/meeting/graph improvements in the audit need separately
  tracked changes and surface-specific acceptance; an audit is not implementation.
