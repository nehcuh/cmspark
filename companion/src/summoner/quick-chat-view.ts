const paths = {
  history: '<rect x="3" y="4" width="18" height="16" rx="3"/><path d="M9 4v16"/>',
  compose: '<path d="M12 5H6a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2v-6M15.5 5.5l3 3M10 15l3.5-.8L21 6.7a1.7 1.7 0 0 0-3-3l-7.5 7.5z"/>',
  more: '<circle cx="5" cy="12" r="1" fill="currentColor"/><circle cx="12" cy="12" r="1" fill="currentColor"/><circle cx="19" cy="12" r="1" fill="currentColor"/>',
  tasks: '<rect x="4" y="4.5" width="16" height="16" rx="3"/><path d="m8 12 2.5 2.5 5.5-6"/>',
  notes: '<path d="M6 3.5h8l4 4v13H6zM13.5 3.5V8H18M9 12h6M9 15.5h4"/>',
  mic: '<rect x="9" y="3" width="6" height="12" rx="3"/><path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3"/>',
  folder: '<path d="M3.5 7V5.5a1 1 0 0 1 1-1h5l2 2h8a1 1 0 0 1 1 1V18a1.5 1.5 0 0 1-1.5 1.5H5A1.5 1.5 0 0 1 3.5 18z"/>',
  controls: '<path d="M4 8h4m5 0h7M4 16h9m5 0h2"/><circle cx="10.5" cy="8" r="2.5"/><circle cx="15.5" cy="16" r="2.5"/>',
  pin: '<path d="m8 3 9 0-2 3v5l3 3v1H6v-1l3-3V6zM12 15v6"/>',
  resize: '<path d="M14 4h6v6M20 4l-7 7M10 20H4v-6m0 6 7-7"/>',
  down: '<path d="M12 4v15m-6-6 6 6 6-6"/>',
} as const

export function chatIcon(name: keyof typeof paths): string {
  return `<svg class="chat-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">${paths[name]}</svg>`
}

// A single-color mask lets the product mark follow the active color scheme.
const mark = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M5 5 12 12 5 19M12 12H20" fill="none" stroke="black" stroke-width="2.3" stroke-linecap="round"/><circle cx="5" cy="5" r="2.3"/><circle cx="5" cy="19" r="2.3"/><circle cx="20" cy="12" r="2.3"/><path d="m12 7.5 4.5 4.5-4.5 4.5L7.5 12Z"/></svg>'

export const QUICK_CHAT_CSS = `
:root {
  --app-icon:url("data:image/svg+xml,${encodeURIComponent(mark)}"); --hero:#483ab1;
  --desk:#f6f4ff; --paper:#fff; --canvas:#eeebf6; --rail-bg:#eae7f7; --input:#f0edf8;
  --text:#211f32; --secondary:#504b62; --faint:#605a70; --line:#d8d3e5;
  --tint:#e7e2f7; --accent:#4c3ac0; --accent-ink:white; --keyline:#b5aec8;
  --indigo:var(--accent); --indigo-soft:var(--tint); --press:#d8d1fa;
  --record:#a13749; --record-soft:#f4dce2; --record-ink:#85243c;
  --menu-shadow:0 8px 22px rgba(39,32,65,.15);
  --inset:clamp(16px,4vw,28px);
}
@media(prefers-color-scheme:dark){
  :root{color-scheme:dark;--desk:#1b1923;--paper:#25232e;--canvas:#302c3b;--rail-bg:#211e2b;--input:#302d39;
    --text:#eeeafa;--secondary:#d2cce0;--faint:#b5aec4;--line:#484253;--tint:#3d3655;
    --accent:#cabdff;--accent-ink:#281b69;--keyline:#797086;--press:#4c426e;
    --record:#a13950;--record-soft:#502d39;--record-ink:#ffb4c0;--menu-shadow:0 12px 32px rgba(0,0,0,.32)}
  #attachSilent,#openConfirm,.privacy-sheet .cta-actions button,#meetingRec{background:var(--indigo);color:#211e32}
  .cta-box,.privacy-sheet{background:var(--canvas);color:var(--text)}
  .rail-btn[aria-current="true"],.item.active{background:var(--canvas);color:var(--text)}
}
body,.hud,.main,.composer{background:var(--desk)}
.main{position:relative}
.brand{padding:10px var(--inset);min-height:64px;flex-wrap:nowrap;gap:12px;border-bottom:1px solid var(--line);background:var(--desk)}
.brand-identity{display:flex;align-items:center;min-width:0;flex:1;gap:10px}
.brand-identity::before{content:"";width:31px;height:31px;flex:none;background:var(--app-icon) center/contain no-repeat}
.brand-caption{min-width:0}
.wordmark{display:block;font:650 16px/1.15 system-ui,sans-serif;letter-spacing:-.045em}
.brand-id{display:block;margin-top:3px;color:var(--faint);font-size:12px;font-weight:450;line-height:1.35}
.brand-actions{display:flex;align-items:center;gap:3px;flex-wrap:nowrap;margin:0}
.chat-icon{width:18px;height:18px;flex:none;fill:none;stroke:currentColor;stroke-width:1.65;stroke-linecap:round;stroke-linejoin:round}
.brand-actions>button{display:inline-flex;align-items:center;justify-content:center;gap:6px;height:36px;min-width:36px;padding:0 8px;background:transparent;color:var(--secondary);font:inherit;font-weight:500;font-size:13px}
.brand-actions>button:hover,#moreActions[aria-expanded="true"],#historyOpen[aria-expanded="true"]{background:var(--canvas);color:var(--text)}
#newChat{padding:0 10px;background:var(--paper);border:1px solid var(--line);border-radius:9px;color:var(--text)}
#quickActions{position:absolute;right:var(--inset);top:58px;z-index:6;display:grid;width:min(216px,calc(100% - 24px));max-height:calc(100% - 64px);overflow:auto;padding:5px;gap:1px;border:1px solid var(--line);border-radius:14px;background:var(--paper);box-shadow:var(--menu-shadow)}
#quickActions[hidden],#quickActions button[hidden],#fileSummary[hidden],#pinnedNotice[hidden],#jumpLatest[hidden]{display:none}
#quickActions button{display:flex;align-items:center;gap:11px;color:var(--text);background:transparent;font:inherit;font-weight:450;min-height:35px;text-align:left;padding:7px 11px;border:0;border-radius:8px}
#quickActions .chat-icon{width:16px;height:16px;color:var(--faint)}
#quickActions button:hover,#quickActions button:focus-visible{background:var(--canvas)}
#quickActions .cruise-chip{max-width:none;background:transparent!important;color:var(--text)!important}
.menu-rule{height:1px;background:var(--line);margin:3px 8px}
#pinnedNotice{height:100%;display:grid;place-content:center;justify-items:center;gap:14px;color:var(--secondary)}
#returnChat,#jumpLatest{display:inline-flex;align-items:center;justify-content:center;gap:6px;padding:8px 13px;color:var(--text);background:var(--paper);border:1px solid var(--line);border-radius:20px;font:inherit;cursor:pointer}
#jumpLatest{position:absolute;bottom:10px;align-self:center;font-size:12px;box-shadow:var(--menu-shadow);z-index:1}
#jumpLatest .chat-icon{width:14px;height:14px}
.log{width:100%;max-width:740px;margin-inline:auto;padding:24px var(--inset);gap:26px;scrollbar-width:thin;overscroll-behavior:contain}
.msg{flex:none;min-width:0;max-width:100%;font-size:var(--conversation-font-size,15px);line-height:1.75;overflow-wrap:anywhere}
.msg.user{max-width:86%;background:var(--tint);color:var(--text);border:0;border-radius:16px 16px 5px 16px;padding:10px 15px}
.msg.assistant{width:100%;padding:0}
.speaker{display:flex;align-items:center;gap:7px;margin:0 0 9px;font:600 12px/1.3 system-ui,sans-serif;letter-spacing:.01em;color:var(--secondary)}
.speaker::before{content:"";width:17px;height:17px;background:var(--app-icon) center/contain no-repeat}
.msg.assistant p{margin:0 0 .65em}
.msg.assistant h1,.msg.assistant h2,.msg.assistant h3{font-size:var(--conversation-font-size,15px);line-height:1.45;margin:1em 0 .45em}
.msg.assistant li+li{margin-top:.35em}
.msg.assistant pre{white-space:pre;max-width:100%;box-sizing:border-box;padding:12px 14px;border:1px solid var(--line);background:var(--paper);font-size:var(--conversation-code-font-size,13px)}
.msg.assistant code{font-size:var(--conversation-code-font-size,13px)}
.msg.assistant blockquote{border-color:var(--keyline)}
.msg.assistant table{display:block;max-width:100%;overflow-x:auto;border-collapse:collapse;margin:.6em 0}
.msg.assistant :is(th,td){border:1px solid var(--line);padding:.35em .65em}
.msg.assistant th{background:var(--canvas)}
.msg.assistant.streaming::after{content:none}
.msg.streaming .reply::after{content:"▍";color:var(--accent);animation:streamBlink 1s steps(2) infinite}
.empty{align-items:flex-start;text-align:left;width:100%;max-width:480px;margin:auto;padding:18px 0;gap:20px}
.starters{display:flex;gap:8px;flex-wrap:wrap}
.starters button{display:inline-flex;align-items:center;gap:7px;min-height:36px;padding:7px 12px;border:1px solid var(--line);border-radius:10px;color:var(--secondary);background:var(--paper);font:inherit;font-size:13px;cursor:pointer}
.starters .chat-icon{width:16px;height:16px;color:var(--accent)}
.starters button:hover,#newChat:hover,#returnChat:hover,#jumpLatest:hover{background:var(--tint);border-color:var(--keyline)}
.composer{gap:6px;padding:8px var(--inset) max(16px,env(safe-area-inset-bottom));background:var(--desk)}
.composer-row{max-width:calc(740px - 2 * var(--inset));margin-inline:auto}
.field{padding:12px 12px 8px;gap:5px;border:1px solid var(--line);border-radius:18px;background:var(--paper);box-shadow:0 3px 10px rgba(18,39,23,.05)}
.field:focus-within{border-color:var(--keyline);background:var(--paper);box-shadow:0 0 0 2px var(--tint)}
.field textarea{padding:0 4px;font:inherit;font-size:var(--conversation-font-size,15px);line-height:1.5;min-height:38px;height:2.8em;color:var(--text)}
.field textarea:focus-visible{outline:0}
.composer-actions{gap:4px}
.composer-actions .icon-btn{width:34px;height:34px;color:var(--secondary);border-radius:9px}
#mic{margin-left:auto}
#sendGo{background:var(--accent);color:var(--accent-ink);border-radius:11px}
#sendGo:disabled{background:var(--canvas);color:var(--faint);opacity:1;cursor:default}
#stopGo{border:1px solid var(--keyline);color:var(--text)}
.input-feedback{flex:1;min-width:0;color:var(--faint);font-size:12px;line-height:1.45}
#status{margin:0;padding:0;width:auto;max-height:5em;overflow:auto;color:var(--secondary);background:transparent;border:0;border-radius:0;font-size:inherit;overflow-wrap:anywhere}
#status:not(:empty)+#sendHint{display:none}
#fileSummary{display:flex;align-items:center;gap:6px;background:var(--canvas);color:var(--secondary);padding:4px 8px;border-radius:8px;font-size:12px}
#fileNames{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
#clearFiles{margin-left:auto;flex:none;border:0;background:transparent;color:var(--indigo);min-height:28px;cursor:pointer}
.list-head{font-size:13px;font-weight:600;color:var(--text)}.list-scroll{scrollbar-width:thin}
button:active:not(:disabled){filter:brightness(.93)}
@media(min-width:760px){.brand-actions>#historyOpen{display:none}.composer{padding-inline:var(--inset)}.hud{background:var(--rail-bg)}}
@media(max-width:759px){.hud.history .list{max-height:48vh}.hud.history .list-scroll{overflow:auto}}
@media(max-height:500px){.brand{min-height:50px;padding-block:5px}#quickActions{top:48px;max-height:calc(100% - 54px)}.log{padding-block:12px;gap:16px}.empty{padding:4px 0;gap:10px}.composer{padding-block:5px 8px}}
.message-body[hidden],.message-actions[hidden]{display:none}
.message-actions{display:flex;align-items:center;gap:3px;margin-top:7px;color:var(--faint)}
.msg.user .message-actions{justify-content:flex-end}
.message-action{display:inline-flex;align-items:center;justify-content:center;min-height:32px;padding:4px 9px;border:0;border-radius:7px;background:transparent;color:var(--faint);font:inherit;font-size:12px;line-height:1.35;cursor:pointer}
.message-action:hover,.message-action:focus-visible{background:var(--canvas);color:var(--text)}
.message-action:disabled{opacity:.45;cursor:default}
.message-action.primary{background:var(--accent);color:var(--accent-ink)}
.message-action.primary:hover,.message-action.primary:focus-visible{color:var(--accent-ink);filter:brightness(.96)}
.message-editor{display:grid;gap:8px;width:100%}
.message-editor textarea{width:100%;min-height:82px;max-height:220px;resize:vertical;padding:9px 10px;border:1px solid var(--keyline);border-radius:10px;background:var(--paper);color:var(--text);font:inherit;font-size:var(--conversation-font-size,15px);line-height:1.55}
.message-edit-actions{display:flex;justify-content:flex-end;gap:6px}
.msg.assistant .message-actions{margin-bottom:2px}
@media(pointer:coarse){.brand-actions>button,.composer-actions .icon-btn,.starters button,#quickActions button{min-height:44px;min-width:44px}.message-action{min-height:36px;padding-inline:10px}}

/* Keep this layout on the existing Summoner surface at both desktop and overlay sizes. */
.thread-heading,.empty strong{
  isolation:isolate;position:relative;overflow:hidden;background:var(--hero);color:white;
  border-radius:23px 23px 8px 23px;font:720 clamp(22px,5vw,32px)/1.27 system-ui,"Microsoft YaHei UI",sans-serif;
  letter-spacing:-.035em;padding:16px 22px;text-align:left;
}
.thread-heading{margin:2px var(--inset) 0;flex:none;white-space:nowrap;text-overflow:ellipsis}
.thread-heading:after,.empty strong:after{
  content:"";position:absolute;z-index:-1;pointer-events:none;width:132px;height:132px;
  top:-78px;right:-55px;border:16px solid #a498ed;border-radius:50%;
  box-shadow:0 0 0 13px #7368d3,0 0 0 29px #5a50c3;
}
.main:not(:has(.msg)) .thread-heading{display:none}
.empty{margin:0 auto;width:100%;max-width:640px}.empty strong{width:100%;margin:0}
.brand{min-height:56px;border:0;padding-block:8px}.brand-caption{display:flex;align-items:center;gap:8px}
.wordmark{font-size:18px;color:var(--accent);font-weight:700}
.brand-id{margin:0;padding-left:8px;border-left:1px solid var(--line);font-size:13px}
.brand-identity,.brand-actions{gap:5px}.brand-identity::before,.speaker::before{
  background:var(--accent);mask:var(--app-icon) center/contain no-repeat;
}
.brand-identity::before{width:24px;height:24px}.brand-actions>button{border-radius:20px}
#newChat{border-radius:20px;background:transparent;border-color:transparent}
.log{padding-block:16px;gap:16px}.msg.user{border-radius:20px 20px 6px 20px}
.msg.assistant{padding:15px 18px;background:var(--paper);border-radius:7px 20px 20px 20px}
.msg.assistant :is(h1,h2,h3){font-size:1.18em}.speaker{color:var(--accent)}
.starters button,.meeting-back{border-radius:20px}.item.active,.rail-btn[aria-current="true"]{background:var(--press);color:var(--accent)}
.field{background:var(--input);border:1px solid var(--keyline);box-shadow:none;border-radius:19px 19px 9px 19px}
.field:focus-within{border-color:var(--accent)}#sendGo{border-radius:12px}
#meetingDesk{background:var(--desk)}
.meeting-head{border:0;padding:12px var(--inset)}
.meeting-head strong{display:flex;align-items:center;gap:8px;color:var(--accent);font-size:18px}
.meeting-head strong:before{content:"";width:23px;height:23px;background:var(--accent);mask:var(--app-icon) center/contain no-repeat}
.meeting-back{background:var(--tint);color:var(--accent);font-size:13px}
.meeting-status{margin:0 var(--inset) 5px;padding:12px 16px;column-gap:10px;row-gap:8px;align-items:center;background:var(--paper);border-radius:20px 20px 7px 20px}
#meetingHint{font-size:clamp(17px,4vw,23px);font-weight:680;color:var(--text);font-variant-numeric:tabular-nums}
#meetingVoiceMeta{flex:auto;color:var(--secondary);font-size:12px}
.meeting-status [hidden],.meeting-desk.recording .meeting-status label{display:none!important}
#recordingScope{width:100%;font-size:13px;color:var(--record-ink)}
.meeting-status label{display:flex;align-items:center;gap:5px}.meeting-status select,.meeting-tools select{max-width:100%;min-width:0;color:var(--text);background:var(--paper);border:1px solid var(--line);border-radius:10px;min-height:30px;font:inherit;padding:3px 6px}
.meeting-desk.recording .meeting-status{background:var(--record-soft)}
.meeting-desk.recording #meetingHint{color:var(--record-ink)}.meeting-desk.recording .meeting-dot{background:var(--record)}
.meeting-tools,#meetingWorkflowStatus{padding-inline:var(--inset)}.meeting-tools button,#meetingReferenceSave{background:var(--tint);color:var(--accent);border-radius:13px;min-height:32px;font:inherit;font-size:12px}
#meetingMaterials,#meetingProgress,#meetingReferenceSection,#meetingOriginal,#meetingEvidence,#meetingRecordings{margin-inline:var(--inset)}
#meetingDesk>.meeting-live,#meetingDesk>.meeting-minutes{margin:8px var(--inset) 0;background:var(--paper);border:0;border-radius:9px 20px 20px 20px;padding:14px 17px}
.meeting-live p{line-height:1.6;padding:7px 0;margin:0}.meeting-live p+p{border-top:1px solid var(--line)}
.meeting-live p small{font-size:12px;color:var(--accent)}
.meeting-desk>label:has(#meetingIncludeVisual){margin:6px var(--inset);color:var(--secondary);font-size:12px}
#meetingViews{gap:6px;margin:5px var(--inset) 0;padding:0;border:0}#meetingViews button{border:0;border-radius:18px;padding:6px 12px}
#meetingViews button[aria-pressed="true"]{color:var(--accent);background:var(--press)}
.meeting-actions{padding:9px var(--inset);background:var(--desk)}
.meeting-actions button{min-height:38px;border-radius:22px;font-size:13px}
#meetingRec{flex:initial;margin-left:auto;background:var(--accent);color:var(--accent-ink);font-weight:640}
.meeting-desk.recording #meetingRec{background:var(--record);color:white}
#meetingCancel{order:-1;color:var(--record-ink);background:transparent}
#meetingMinutesBtn{background:var(--tint);color:var(--accent)}
.meeting-minutes header h2{font:700 23px/1.4 system-ui,sans-serif}.meeting-minutes header{background:var(--tint);border-radius:16px}
.meeting-minutes header button{min-height:34px;border:0;border-radius:20px;background:var(--accent);color:var(--accent-ink);padding:5px 12px;cursor:pointer}
@media(max-height:500px){.thread-heading{font-size:20px;padding-block:9px}.empty strong{font-size:22px;padding:12px 15px}.log{padding-block:10px}.brand{min-height:46px}}
@media(max-width:380px){.brand-caption{gap:4px}.brand-id{display:none}.brand-identity{flex:0 1 auto}.brand{justify-content:space-between}}
@media(prefers-reduced-motion:reduce){.meeting-desk.recording .meeting-dot{animation:none}}
`
