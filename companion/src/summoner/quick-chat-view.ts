const paths = {
  history: '<rect x="3" y="4" width="18" height="16" rx="3"/><path d="M9 4v16"/>',
  clock: '<path d="M3 5v5h5M3 10a9 9 0 1 1 2 8M12 7v5l3 2"/>',
  back: '<path d="m14 6-6 6 6 6"/>',
  search: '<circle cx="10.5" cy="10.5" r="6.8"/><path d="m16 16 4.5 4.5"/>',
  chevron: '<path d="m7 10 5 5 5-5"/>',
  browser: '<rect x="3" y="4" width="18" height="16" rx="3"/><path d="M3 9h18M7 6.5h.1M10 6.5h.1"/>',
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
  --app-icon:url("data:image/svg+xml,${encodeURIComponent(mark)}");
  --desk:#f6f4ff; --paper:#fff; --canvas:#eeebf6; --rail-bg:#f1f3f8;
  --text:#211f32; --secondary:#504b62; --faint:#605a70; --line:#d8d3e5;
  --tint:#e7e2f7; --accent:#4c3ac0; --accent-ink:white; --keyline:#b5aec8;
  --indigo:var(--accent); --indigo-soft:var(--tint); --press:#d8d1fa;
  --record:#a13749; --record-soft:#f4dce2; --record-ink:#85243c;
  --menu-shadow:0 8px 22px rgba(39,32,65,.15);
  --inset:clamp(16px,4vw,28px);
}
@media(prefers-color-scheme:dark){
  :root{color-scheme:dark;--desk:#1b1923;--paper:#25232e;--canvas:#302c3b;--rail-bg:#1c1f27;
    --text:#eeeafa;--secondary:#d2cce0;--faint:#b5aec4;--line:#484253;--tint:#3d3655;
    --accent:#cabdff;--accent-ink:#281b69;--keyline:#797086;--press:#4c426e;
    --record:#a13950;--record-soft:#502d39;--record-ink:#ffb4c0;--menu-shadow:0 12px 32px rgba(0,0,0,.32)}
  #attachSilent,#openConfirm,.privacy-sheet .cta-actions button,#meetingRec{background:var(--indigo);color:#211e32}
  .cta-box,.privacy-sheet{background:var(--canvas);color:var(--text)}
}
/* Keep the meeting desk on its existing palette. */
.body,.composer{
  --desk:#f8f9fc;--paper:#fff;--canvas:#edf0f5;
  --text:#1b2132;--secondary:#515b70;--faint:#606b81;--line:#e1e5ed;
  --accent:#5146d6;--accent-ink:#fff;--tint:#eceeff;--press:#e1e5ff;--keyline:#cbd1de;
  --indigo:var(--accent);--indigo-soft:var(--tint);--focus:0 0 0 2px var(--paper),0 0 0 4px var(--accent);
  color:var(--text);background:var(--desk);
}
@media(prefers-color-scheme:dark){
  .body,.composer{
    --desk:#16181e;--paper:#20232b;--canvas:#2a2e37;
    --text:#f1f3fa;--secondary:#c1c9da;--faint:#aab4c7;--line:#373e4b;
    --accent:#b9b4ff;--accent-ink:#242052;--tint:#2c3050;--press:#343963;--keyline:#515a6b;
  }
}
body,.hud,.main{background:var(--desk)}
.main{position:relative}
.brand{padding:9px var(--inset);min-height:56px;flex-wrap:nowrap;gap:8px;border-bottom:1px solid var(--line)}
.brand-identity,.brand-caption,.brand-actions{display:flex;align-items:center;white-space:nowrap}
.brand-identity{gap:6px}
.brand-identity::before,.speaker::before{content:"";flex:none;background:var(--accent);mask:var(--app-icon) center/contain no-repeat}
.brand-identity::before{width:23px;height:23px}
.brand-caption{gap:10px}
.wordmark{font:670 16px/1.3 system-ui,sans-serif;letter-spacing:-.03em}
.brand-id{padding-left:10px;border-left:1px solid var(--keyline);color:var(--secondary);font-size:13px;font-weight:450;line-height:1.25}
.brand-actions{gap:3px;flex-wrap:nowrap;margin:0}
.chat-icon,.composer-actions .icon-btn svg,.list .rail-btn svg{width:18px;height:18px;flex:none;fill:none;stroke:currentColor;stroke-width:1.75;stroke-linecap:round;stroke-linejoin:round}
.brand-actions>button{display:inline-flex;align-items:center;justify-content:center;gap:6px;height:36px;min-width:36px;padding:0 8px;border-radius:20px;background:transparent;color:var(--secondary);font:inherit;font-weight:500;font-size:13px}
.brand-actions>button[hidden]{display:none}
.brand-actions>button:hover,#moreActions[aria-expanded="true"],#historyOpen[aria-expanded="true"]{background:var(--canvas);color:var(--text)}
#newChat{padding:0 12px;background:var(--tint);color:var(--accent);font-weight:550}
#newChat:hover,.workspace-tools .rail-btn[aria-current="true"]{background:var(--press);color:var(--accent)}
#quickActions{position:absolute;right:var(--inset);top:58px;z-index:6;display:grid;width:min(216px,calc(100% - 24px));max-height:calc(100% - 64px);overflow:auto;padding:5px;gap:1px;border:1px solid var(--line);border-radius:14px;background:var(--paper);box-shadow:var(--menu-shadow)}
#quickActions[hidden],#quickActions button[hidden],#fileSummary[hidden],#pinnedNotice[hidden],#jumpLatest[hidden]{display:none}
#quickActions button{display:flex;align-items:center;gap:11px;color:var(--text);background:transparent;font:inherit;font-weight:450;min-height:35px;text-align:left;padding:7px 11px;border:0;border-radius:8px}
#quickActions .chat-icon{color:var(--secondary)}
#quickActions button:hover,#quickActions button:focus-visible{background:var(--canvas)}
#quickActions .cruise-chip{max-width:none;background:transparent!important;color:var(--text)!important}
.menu-rule{height:1px;background:var(--line);margin:3px 8px}
#pinnedNotice{height:100%;display:grid;place-content:center;justify-items:center;gap:14px;color:var(--secondary)}
#returnChat,#jumpLatest{display:inline-flex;align-items:center;justify-content:center;gap:6px;padding:8px 13px;color:var(--text);background:var(--paper);border:1px solid var(--line);border-radius:20px;font:inherit;cursor:pointer}
#jumpLatest{position:absolute;bottom:10px;align-self:center;font-size:12px;box-shadow:var(--menu-shadow);z-index:1}
.thread-heading,.log{width:100%;max-width:740px;margin-inline:auto;padding-inline:var(--inset)}
.thread-heading{flex:none;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;padding-top:18px;font-size:clamp(18px,4vw,23px);font-weight:650;line-height:1.45;letter-spacing:-.015em}
.main:not(:has(.msg)) .thread-heading{display:none}
.log{padding-block:18px;gap:20px;scrollbar-width:thin;overscroll-behavior:contain}
.msg{flex:none;min-width:0;max-width:100%;font-size:var(--conversation-font-size,15px);line-height:1.75;overflow-wrap:anywhere}
.msg.user{max-width:88%;background:transparent;color:var(--text);border:0;padding:0}
.msg.user .message-body{width:fit-content;margin-left:auto;background:var(--tint);border-radius:18px 18px 5px 18px;padding:10px 15px;text-wrap:pretty}
.msg.assistant{width:100%;padding:0}
.speaker{display:flex;align-items:center;gap:6px;margin:0 0 10px;font:600 13px/1.4 system-ui,sans-serif;color:var(--secondary)}
.speaker::before{width:18px;height:18px}
.msg.assistant p{margin:0 0 .65em;text-wrap:pretty}
.msg.assistant :is(h1,h2,h3){font-size:1.15em;line-height:1.5;margin:1em 0 .45em}
.msg.assistant .speaker+:is(h1,h2,h3),.msg.assistant .reply>:first-child{margin-top:0}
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
.empty strong{margin-bottom:0;color:var(--text);font-size:clamp(22px,5vw,28px);line-height:1.4;font-weight:650;letter-spacing:-.015em}
.starters{display:flex;gap:8px;flex-wrap:wrap}
.starters button{display:inline-flex;align-items:center;gap:7px;min-height:36px;padding:7px 12px;border:1px solid var(--line);border-radius:20px;color:var(--secondary);background:var(--paper);font:inherit;font-size:13px;cursor:pointer}
.starters .chat-icon{color:var(--accent)}
.starters button:hover,#returnChat:hover,#jumpLatest:hover{background:var(--tint);border-color:var(--keyline)}
.composer{gap:6px;padding:8px var(--inset) max(16px,env(safe-area-inset-bottom));background:var(--desk)}
.composer-row{max-width:calc(740px - 2 * var(--inset));margin-inline:auto}
.field{padding:12px 10px 8px;gap:5px;border:1px solid var(--keyline);border-radius:18px;background:var(--paper);box-shadow:0 2px 6px rgba(27,33,50,.04)}
.field:focus-within{border-color:var(--accent);background:var(--paper);box-shadow:0 0 0 3px var(--tint)}
.field textarea{padding:0 4px;font:inherit;font-size:var(--conversation-font-size,15px);line-height:1.5;min-height:38px;height:2.8em;color:var(--text)}
.field textarea:focus-visible{outline:0}
.composer-actions{gap:4px}
.composer-actions .icon-btn{width:36px;height:36px;color:var(--secondary);border-radius:12px}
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
/* History. Let the list span the composer row without covering the chat controls. */
.list{flex:none;min-height:0;min-width:0;flex-direction:column;background:var(--rail-bg);font-size:13px}
.list-head{display:flex;align-items:center;gap:10px 4px;padding:10px 12px 6px;flex-wrap:wrap}
.list-head button,.workspace-tools .rail-btn,.thread-actions button{
  display:flex;align-items:center;justify-content:center;gap:8px;min-width:36px;min-height:36px;
  padding:0 6px;border:0;border-radius:8px;background:transparent;color:var(--secondary);font:inherit;cursor:pointer;
}
.list-head .rail-btn{margin-right:auto;color:var(--text);font-size:15px;font-weight:620}
.list-head .rail-btn[aria-current] svg:last-of-type,.list-head .rail-btn:not([aria-current]) svg:first-of-type{display:none}
.list-head .rail-btn svg,#historyClose{color:var(--accent)}
.list-head button:hover,.workspace-tools :is(button,summary):hover,.thread-more:hover,.thread-actions button:hover,.thread-view:hover,#projectOrganization summary:hover{background:var(--paper)}
.list-scroll{flex:1;min-height:0;padding:0 10px 14px;overflow:auto;scrollbar-width:thin;overscroll-behavior:contain}
.list :is(summary,select,button):focus-visible{outline:2px solid var(--accent);outline-offset:-2px}
.list summary{display:flex;align-items:center;cursor:pointer;list-style:none}
.list summary::-webkit-details-marker{display:none}
#threadOrganization{display:grid;grid-template-columns:auto minmax(0,1fr);align-items:center;gap:6px;padding:0 2px}
#threadSearchLabel:not([hidden]){position:relative;display:flex;align-items:center;flex-basis:100%;min-width:0}
#threadSearchLabel svg{position:absolute;left:10px;width:16px;color:var(--faint);pointer-events:none}
#threadSearch{width:100%;min-width:0;height:36px;border:1px solid var(--line);border-radius:10px;padding:0 8px 0 32px;background:var(--paper);color:var(--text);font:inherit;font-size:12px}
#threadSearch::placeholder{color:var(--faint);opacity:1}
.thread-view{display:flex;align-items:center;position:relative;border-radius:8px;color:var(--secondary)}
#threadView{appearance:none;border:0;border-radius:8px;background:transparent;color:inherit;font:inherit;min-height:32px;padding:0 22px 0 6px;cursor:pointer}
.thread-view svg{position:absolute;right:4px;width:14px;pointer-events:none}
#projectOrganization{padding:0;min-width:0;max-width:100%;justify-self:end;font:inherit}
#projectOrganization summary{justify-content:flex-end;gap:8px;padding:0 8px;border-radius:8px}
#projectOrganization summary:after{content:"";width:5px;height:5px;border-right:1.5px solid;border-bottom:1.5px solid;transform:translateY(-1px) rotate(45deg)}
#projectSummary{min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#projectOrganization[open],#threadMetadata{grid-column:1/-1;width:100%;padding:6px;border-radius:10px;background:var(--paper)}
#projectOrganization[open] summary{justify-content:space-between}
#projectOrganization[open] summary:after{transform:translateY(1px) rotate(225deg)}
.project-controls button{cursor:pointer;border:1px solid var(--line);background:var(--desk);border-radius:8px;color:var(--text)}
.project-controls [role=alert]{color:var(--record-ink)}
#threadMetadata{padding:10px;border:0}
.metadata-actions{justify-content:flex-end;margin-top:6px}
#metadataSave{background:var(--accent);color:var(--accent-ink);border-color:transparent}
.thread-group-heading{padding:15px 9px 4px;font-size:12px;font-weight:500;color:var(--faint);overflow-wrap:anywhere}
.thread-group-heading:first-child{padding-top:8px}
.trow{position:relative;border-radius:10px;--row-height:38px}
.trow+.trow{margin-top:2px}
.trow:hover,.trow:has(.thread-actions[open]){background:var(--paper)}
.trow:has(.active){background:var(--press)}
.item{position:relative;display:block;min-height:var(--row-height);width:100%;padding:9px 46px 9px 10px;border:0;border-radius:inherit;background:transparent;color:var(--text);cursor:pointer;text-align:left;font:inherit}
.item strong,.item small{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;line-height:20px;font-size:13px;font-weight:400}
.item.active strong{color:var(--accent);font-weight:600}
.item small,.item time{font-size:12px;color:var(--secondary);font-weight:400}
.item time{display:none;position:absolute;right:9px;top:0;line-height:var(--row-height);font-variant-numeric:tabular-nums;color:var(--faint)}
.active time{color:var(--secondary)}
.thread-more{position:absolute;top:3px;right:4px;justify-content:center;height:32px;width:32px;border-radius:8px;color:var(--secondary)}
.thread-actions>div{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;padding:0 4px 4px;font-size:12px}
.thread-actions button{min-height:32px}
.thread-actions button:hover,.thread-actions button:focus-visible,.thread-actions[open] .thread-more{background:var(--canvas)}
.thread-actions .thread-trash{color:var(--record-ink)}
@media(hover:hover) and (pointer:fine){
  .trow:not(:hover,:focus-within,:has(.thread-actions[open])) .thread-more{opacity:0}
  .trow:not(:hover,:focus-within,:has(.thread-actions[open])) time{display:block}
}
.workspace-tools{margin:0 10px;padding:6px 0;border-top:1px solid var(--line);flex:none;color:var(--secondary)}
.workspace-tools[open]{max-height:34vh;overflow:auto;scrollbar-width:thin}
.workspace-tools summary,.workspace-tools .rail-btn{justify-content:flex-start;gap:10px;width:100%;min-height:36px;padding:0 10px;border-radius:8px}
.workspace-tools summary svg:last-child{margin-left:auto;transform:rotate(-90deg)}
.workspace-tools[open] summary svg:last-child{transform:none}
.list .pack-choice summary{display:block;position:relative;padding-right:30px}
.pack-choice summary:after{content:"";position:absolute;right:14px;top:calc(50% - 4px);width:6px;height:6px;border-right:1.5px solid;border-bottom:1.5px solid;transform:rotate(45deg)}
.pack-choice[open] summary:after{transform:rotate(225deg)}
.pack-choice[open] summary:hover{background:transparent}
.pack-choice[open]{margin-block:4px;border-radius:10px;background:var(--paper);padding-bottom:8px}
.pack-choice p{font-size:12px;line-height:1.6;overflow-wrap:anywhere;color:var(--secondary);padding:0 10px 8px}
.pack-choice button{width:calc(100% - 16px);font:inherit;cursor:pointer;min-height:36px;margin:0 8px;padding:0 12px;border:0;border-radius:8px;background:var(--accent);color:var(--accent-ink)}
.pack-choice button:disabled{opacity:.65;cursor:wait}
button:active:not(:disabled){filter:brightness(.93)}
@media(min-width:760px){
  .hud.expanded{display:grid;grid-template-columns:220px minmax(0,1fr);grid-template-rows:minmax(0,1fr) auto}
  .hud.expanded .body{display:contents}
  .list{display:flex;grid-row:1/3;border-right:1px solid var(--line)}
  .brand-actions>#historyOpen{display:none}
  .composer{grid-column:2;max-width:none}
}
@media(max-width:759px){
  .hud.history .list{display:flex;max-height:36dvh;border-bottom:1px solid var(--line)}
  .list-head{padding:6px 10px;flex-wrap:nowrap}.list-head .rail-btn{font-size:14px}
  #historyClose{display:block}
  #threadSearchLabel:not([hidden]){flex:1}
  #threadSearch{font-size:13px}
  .thread-group-heading:first-child{padding-top:0}
  .workspace-tools{padding:0}
  .workspace-tools[open]{max-height:16dvh}
  .workspace-tools .rail-btn{display:inline-flex;width:auto}
  .thread-actions>div{justify-content:flex-end;gap:8px}
}
@media(max-width:420px){
  .list-head .rail-btn[aria-current] #secHead{display:none}
  .list-head{padding-inline:6px}
  #threadSearch{font-size:12px;padding-right:3px}
}
@media(max-width:759px) and (max-height:560px){
  .hud.history .list{max-height:28dvh;overflow:auto}
  .list-scroll{flex:none;overflow:visible;padding-bottom:6px}
  .workspace-tools[open]{max-height:none}
  #threads[data-view="recent"] .thread-group-heading:first-child{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);padding:0}
}
.message-body[hidden],.message-actions[hidden]{display:none}
.message-actions{display:flex;align-items:center;flex-wrap:wrap;gap:2px;margin-top:4px;color:var(--faint)}
.msg.user .message-actions{justify-content:flex-end;margin-right:-6px}
.msg.assistant .message-actions{margin-left:-6px}
.message-action{display:inline-flex;align-items:center;justify-content:center;min-height:32px;padding:4px 7px;border:0;border-radius:7px;background:transparent;color:var(--faint);font:inherit;font-size:12px;line-height:1.35;cursor:pointer}
.message-action:hover,.message-action:focus-visible{background:var(--canvas);color:var(--text)}
.message-action:disabled{opacity:.45;cursor:default}
.message-action.primary{background:var(--accent);color:var(--accent-ink)}
.message-action.primary:hover,.message-action.primary:focus-visible{color:var(--accent-ink);filter:brightness(.96)}
.message-editor{display:grid;gap:8px;width:100%}
.message-editor textarea{width:100%;min-height:82px;max-height:220px;resize:vertical;padding:9px 10px;border:1px solid var(--keyline);border-radius:10px;background:var(--paper);color:var(--text);font:inherit;font-size:var(--conversation-font-size,15px);line-height:1.55}
.message-edit-actions{display:flex;justify-content:flex-end;gap:6px}
.msg.assistant .message-actions{margin-bottom:2px}
@media(pointer:coarse){.brand-actions>button,.composer-actions .icon-btn,.starters button,#quickActions button{min-height:44px;min-width:44px}.message-action{min-height:36px;padding-inline:10px}}

/* Keep every toolbar action and the live size label accessible at 320px. */
@media(max-width:539px){.brand-id{display:none}}
@media(max-width:469px){
  .brand{padding-inline:12px;gap:4px}
  .brand-actions{gap:2px}
  #historyOpen .brand-label,#windowMode .brand-label{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}
  #newChat{padding-inline:9px}
}
@media(max-width:359px),(pointer:coarse) and (max-width:409px){.brand-caption{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}}
@media(max-height:500px){
  .brand{min-height:46px;padding-block:5px}
  #quickActions{top:48px;max-height:calc(100% - 54px)}
  .thread-heading{padding-top:9px;font-size:17px}
  .log{padding-block:8px;gap:12px}
  .msg{line-height:1.6}
  .msg.user .message-body{padding-block:8px}
  .speaker{margin-bottom:6px}
  .empty{padding:4px 0;gap:10px}
  .composer{padding-block:5px 8px}
  .field textarea{min-height:32px;height:2.2em}
}
.meeting-back{border-radius:20px}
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
@media(prefers-reduced-motion:reduce){.meeting-desk.recording .meeting-dot{animation:none}}
`
