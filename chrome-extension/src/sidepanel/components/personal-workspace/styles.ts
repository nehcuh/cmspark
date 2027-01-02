import { tokens as t } from '../../ui/tokens'
export const personalWorkspaceCSS = `
.cm-workbench-meeting {box-sizing:border-box;max-width:980px;width:100%;margin-inline:auto}
.cm-workbench-page {box-sizing:border-box;width:100%;max-width:980px;margin-inline:auto;padding:clamp(16px,3vw,32px);font:14px/1.5 ${t.font}}
.cm-workbench-page>h2,.cm-workbench-page>h3 {font-size:22px;margin:0}
.cm-workbench-tool .cm-workbench-meeting {min-height:100%}
.cm-workbench-meeting summary {cursor:pointer;font-size:13px;color:${t.text}}
.cm-workbench-meeting summary+ul {line-height:1.65}
.cm-workbench-actions {align-items:center;border-bottom:1px solid ${t.border}}
.cm-shell-bottom[hidden]{display:none}.cm-workbench-recent{margin-top:24px}.cm-workbench-actions{flex-shrink:0}.cm-personal .cm-workbench-actions{padding-inline:clamp(16px,4vw,36px)}.cm-workbench-recent>button{display:block;margin-top:8px}.cm-workbench-actions{display:flex;gap:8px;flex-wrap:wrap;padding:12px 16px}.cm-workbench-tool{flex:1;min-height:0;overflow:auto}.cm-workbench-tool[hidden]{display:none}.cm-personal-mount{display:flex;flex:1;min-height:0}.cm-personal-mount[hidden]{display:none}.cm-chat-mount{display:flex;flex:1;min-height:0;flex-direction:column}.cm-chat-mount[hidden]{display:none}
.cm-personal{display:flex;flex-direction:column;flex:1;min-height:0;overflow:auto;background:${t.bg};font-family:${t.font};color:${t.text};font-size:14px}
.cm-connection-label{display:inline-flex;align-items:center;gap:6px}.cm-connection-label::before{content:"";width:6px;height:6px;border-radius:50%;background:${t.danger}}.cm-connection-label[data-connected=true]::before{background:${t.success}}
.cm-personal *{box-sizing:border-box}.cm-personal button,.cm-personal input,.cm-personal select,.cm-personal textarea{font:inherit;color:inherit}.cm-personal button{cursor:pointer}.cm-personal button:disabled{opacity:.55;cursor:not-allowed}
.cm-personal-head{display:flex;align-items:flex-start;justify-content:space-between;gap:16px;padding:32px 36px 24px;border-bottom:1px solid ${t.border};flex-shrink:0}.cm-personal-head h1{margin:0 0 5px;font-size:clamp(25px,3vw,34px);line-height:1.3;font-weight:600;letter-spacing:-.035em}.cm-personal-head p{margin:0;color:${t.textSecondary};line-height:1.6;max-width:650px;font-size:13px}
.cm-personal-actions{display:flex;gap:8px;align-items:center;flex-wrap:wrap}:is(.cm-personal,.cm-workbench-actions,.cm-workbench-tool) button.cm-p-button{min-height:36px;padding:8px 12px;border:1px solid ${t.borderStrong};background:${t.bg};border-radius:${t.radiusMd}px;font-size:13px;display:inline-flex;align-items:center;justify-content:center;gap:6px}.cm-personal button.cm-p-primary{background:${t.actionPrimary};color:${t.actionInk};border-color:${t.actionPrimary}}:is(.cm-personal,.cm-workbench-actions,.cm-workbench-tool) button.cm-p-link{background:none;border:0;padding:6px 0;color:${t.accent};text-align:left;min-height:32px}.cm-personal button.cm-p-danger{color:${t.danger}}
.cm-personal-banner{padding:10px 36px;border-bottom:1px solid ${t.border};font-size:13px;line-height:1.6;background:${t.bgMuted};display:flex;justify-content:space-between;align-items:center;gap:12px}.cm-personal-banner[role=alert]{background:${t.dangerSoft};color:${t.danger}}.cm-personal-banner[role=status]{color:${t.textSecondary}}
.cm-personal-body{padding:28px 36px;min-height:0;flex:1}.cm-personal-eyebrow{font-size:12px;color:${t.textSecondary};margin:0 0 10px}.cm-personal-section-title{display:flex;align-items:center;justify-content:space-between;gap:12px;margin:0 0 14px}.cm-personal-section-title h2{font-size:16px;margin:0;font-weight:600}.cm-personal-count{font-size:12px;color:${t.textSecondary}}
.cm-personal-empty{padding:36px 24px;background:${t.bgMuted};border-radius:${t.radiusLg}px;max-width:780px}.cm-personal-empty h2{font-size:17px;margin:0 0 10px}.cm-personal-empty p{font-size:13px;color:${t.textSecondary};line-height:1.8;margin:0 0 16px;max-width:520px}
.cm-personal-filters{display:flex;align-items:center;gap:6px;flex-wrap:wrap;padding-bottom:20px}.cm-personal-filters button{border:1px solid transparent;padding:7px 11px;min-height:34px;border-radius:${t.radiusPill}px;background:none;font-size:13px;color:${t.textSecondary}}.cm-personal-filters button[aria-pressed=true]{background:${t.navSelected};color:${t.text};border-color:${t.border}}.cm-personal-search{margin-left:auto;border:1px solid ${t.border};border-radius:${t.radiusMd}px;background:${t.bg};padding:8px 10px;min-width:140px;max-width:100%;font-size:13px!important}
.cm-personal-split[data-detail=false]{grid-template-columns:minmax(0,1fr)}.cm-personal-split{display:grid;grid-template-columns:minmax(260px,1fr) minmax(320px, .85fr);gap:28px;align-items:start}.cm-personal-ledger{border-top:1px solid ${t.border};min-width:0}.cm-personal-row{width:100%;background:transparent;border:0;border-bottom:1px solid ${t.border};padding:18px 4px;display:flex;align-items:flex-start;gap:12px;text-align:left;border-radius:0}.cm-personal-row:hover,.cm-personal-row[aria-current=true]{background:${t.bgMuted}}.cm-personal-row-main{display:flex;flex-direction:column;min-width:0;flex:1;gap:7px}.cm-personal-row-title{font-weight:500;line-height:1.55;overflow-wrap:anywhere}.cm-personal-source-line{font-size:12px;color:${t.textSecondary};line-height:1.6;overflow-wrap:anywhere}.cm-personal-row-status{display:flex;flex-direction:column;align-items:flex-end;gap:6px;font-size:12px;flex-shrink:0;max-width:100px}.cm-personal-tag{display:inline-flex;border-radius:4px;font-size:12px;padding:3px 6px;background:${t.bgMuted};color:${t.textSecondary}}.cm-personal-tag[data-warning=true]{background:${t.warningSoft};color:${t.warningText}}.cm-personal-candidate{border-left:2px solid ${t.warningBorder};padding-left:12px}
.cm-personal-selectable{display:flex;align-items:flex-start;gap:8px;min-width:0}.cm-personal-selectable>.cm-personal-row{flex:1;min-width:0}.cm-personal-selectable>input{width:18px;height:18px;flex:none;margin:20px 0 0;accent-color:${t.actionPrimary}}.cm-personal-bulk{padding:0 0 18px;margin-bottom:16px;border-bottom:1px solid ${t.border};display:flex;flex-direction:column;gap:10px}.cm-personal-bulk-results{list-style:none;margin:8px 0 0;padding:0}.cm-personal-bulk-results li{display:flex;justify-content:space-between;gap:12px;padding:7px 0;font-size:12px;line-height:1.6;border-bottom:1px solid ${t.border}}.cm-personal-bulk-results li span{min-width:0;overflow-wrap:anywhere}.cm-personal-bulk-results li span:last-child{color:${t.textSecondary}}
.cm-personal-detail{border:1px solid ${t.border};border-radius:${t.radiusLg}px;padding:22px;min-width:0;background:${t.bg}}.cm-personal-detail h2{font-size:17px;line-height:1.55;margin:0 0 8px;overflow-wrap:anywhere}.cm-personal-detail-top{display:flex;justify-content:space-between;gap:8px;align-items:center;margin-bottom:14px}.cm-personal-detail p{line-height:1.7}.cm-personal-detail blockquote{margin:16px 0;padding:10px 14px;border-left:2px solid ${t.borderStrong};background:${t.bgMuted};white-space:pre-wrap;overflow-wrap:anywhere;font-size:13px;line-height:1.75}.cm-personal-detail dl{display:grid;grid-template-columns:75px minmax(0,1fr);font-size:12px;line-height:1.65;gap:8px;margin:16px 0}.cm-personal-detail dt{color:${t.textSecondary}}.cm-personal-detail dd{margin:0;overflow-wrap:anywhere}
.cm-personal-form{display:grid;grid-template-columns:1fr 1fr;gap:14px;margin-top:20px}.cm-personal-form label{display:flex;flex-direction:column;gap:7px;font-size:12px;color:${t.textSecondary};min-width:0}.cm-personal-form input,.cm-personal-form textarea,.cm-personal-form select{border:1px solid ${t.borderStrong};border-radius:${t.radiusSm}px;min-height:36px;background:${t.bg};padding:8px 9px;font-size:13px;color:${t.text};min-width:0;width:100%}.cm-personal-form textarea{min-height:88px;resize:vertical}.cm-personal-form .cm-personal-wide{grid-column:1/-1}.cm-personal-form label.cm-personal-check{display:flex;flex-direction:row;align-items:flex-start;font-size:13px;line-height:1.6}.cm-personal-form label.cm-personal-check input{width:16px;min-height:16px;margin:3px 0 0;flex-shrink:0;accent-color:${t.actionPrimary}}.cm-personal-fieldnote{font-size:12px;line-height:1.7;color:${t.textSecondary};margin:0}.cm-personal-save{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-top:20px;flex-wrap:wrap}.cm-personal-save button{flex-shrink:0}.cm-personal-progress{border-top:1px solid ${t.border};margin-top:22px;padding-top:18px;display:flex;gap:10px;flex-wrap:wrap}.cm-personal-progress label{font-size:13px;display:flex;align-items:center;gap:7px;line-height:1.6}
.cm-personal-app-picker{border:1px solid ${t.border};border-radius:${t.radiusMd}px;padding:16px}.cm-personal-app-picker>.cm-p-button{margin:12px 0}.cm-personal-app-choices{display:flex;flex-direction:column;gap:12px;max-height:280px;overflow:auto;padding:8px 0 16px}.cm-personal-app-choices label{overflow-wrap:anywhere}.cm-personal-advanced{border-top:1px solid ${t.border};padding-top:10px;margin-top:8px}.cm-personal-advanced summary{min-height:32px;cursor:pointer;font-size:12px;color:${t.textSecondary}}.cm-personal-advanced label{margin-top:8px}
.cm-personal-config{max-width:780px}.cm-personal-config h2{font-size:16px;margin:0}.cm-personal-config-section{padding:22px 0;border-bottom:1px solid ${t.border}}.cm-personal-runtime{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:16px;border-top:1px solid ${t.border};border-bottom:1px solid ${t.border};padding:18px 0;margin:22px 0}.cm-personal-runtime div{min-width:0}.cm-personal-runtime span{font-size:12px;color:${t.textSecondary};display:block;margin-bottom:8px}.cm-personal-runtime strong{font-size:13px;font-weight:500;overflow-wrap:anywhere}.cm-personal-source-image{display:block;width:100%;height:auto;border:1px solid ${t.border};margin-top:12px;border-radius:4px}.cm-personal-sources{margin-top:28px;max-width:900px}.cm-personal-sources summary{font-size:14px;cursor:pointer;min-height:36px}.cm-personal-sources ul{list-style:none;padding:0;margin:0}.cm-personal-source-entry{border-bottom:1px solid ${t.border};padding:12px 0;display:flex;justify-content:space-between;gap:12px;font-size:13px;line-height:1.6}.cm-personal-source-entry span{overflow-wrap:anywhere}
.cm-personal[data-destination=materials] :is(.cm-personal-head,.cm-personal-body){width:100%;max-width:1032px;margin-inline:auto}
.cm-personal[data-destination=materials] .cm-personal-head{padding-bottom:0;border:0}
.cm-personal[data-destination=materials] .cm-personal-body{padding-top:18px;flex:none}
.cm-directory-search{display:flex;gap:10px;align-items:center;background:${t.bgElevated};border:1px solid ${t.borderStrong};border-radius:12px;padding:0 14px;color:${t.textSecondary}}
.cm-directory-search:focus-within{outline:2px solid ${t.accent};outline-offset:2px}
.cm-personal .cm-directory-search input{flex:1;min-width:0;padding:12px 0;border:0;outline:none;background:transparent;color:${t.text}}
.cm-personal-materials{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:22px;margin-top:24px;align-items:start}
.cm-personal-material h2{font-size:13px;color:${t.textSecondary};font-weight:600;margin:0 0 8px 4px}
.cm-personal-material button{display:grid;align-items:center;grid-template-columns:auto minmax(0,1fr) auto;gap:12px;text-align:left;padding:13px;width:100%;background:${t.bgElevated};border:1px solid ${t.border};color:${t.textSecondary}}
.cm-personal-material button:first-of-type{border-radius:14px 14px 0 0}
.cm-personal-material button:last-of-type{border-radius:0 0 14px 14px}
.cm-personal-material button:only-of-type{border-radius:14px}
.cm-personal-material button+button{border-top:0}
.cm-personal-material button:is(:hover,:focus-visible){background:${t.bgHover}}
.cm-personal-material strong{display:block;font-size:14px;font-weight:600;color:${t.text}}
.cm-personal-material small{display:block;font-size:12px;line-height:1.5;margin-top:3px}
.cm-directory-icon{display:grid;place-items:center;width:36px;height:36px;border-radius:11px;color:${t.accentText};background:${t.accentSoft}}

.cm-sidebar-summary{flex-shrink:0;display:flex;gap:8px;align-items:center;justify-content:space-between;padding:8px 16px;border-bottom:1px solid ${t.border};font-size:12px;color:${t.textSecondary};background:${t.bgMuted}}.cm-sidebar-summary button{font:inherit;min-height:28px;border:0;background:none;color:${t.accent};cursor:pointer;padding:2px 0;text-align:right}.cm-workspace-destinations{display:flex;flex-direction:column;gap:2px;margin-bottom:14px}.cm-workspace-full .cm-nav-resources{grid-template-columns:1fr}.cm-personal-mobile-nav{display:none}
.cm-chat-scopes{border-top:1px solid ${t.border};padding-top:18px}.cm-chat-scopes h2{font-size:15px;margin:0 0 8px}.cm-chat-scope-app{border-bottom:1px solid ${t.border};padding:14px 0}.cm-chat-scope-app>.cm-p-button{margin-top:8px}.cm-chat-scope-profile{display:flex;justify-content:space-between;align-items:start;gap:12px;padding:10px 0;font-size:13px}.cm-chat-scope-profile strong{font-weight:500;overflow-wrap:anywhere}.cm-chat-scope-profile p{margin:4px 0}.cm-chat-scope-calibration{margin-top:18px;padding:16px;border:1px solid ${t.borderStrong};border-radius:${t.radiusMd}px;background:${t.bgMuted}}.cm-chat-scope-calibration h3{font-size:14px;margin:0}.cm-chat-scope-calibration>label{display:flex;flex-direction:column;gap:8px;margin:12px 0}.cm-chat-scope-steps{display:flex;gap:8px;flex-wrap:wrap;margin:16px 0 12px}.cm-chat-scope-steps button[aria-pressed=true]{border-color:${t.accent};color:${t.accentText};background:${t.accentSoft}}.cm-chat-scope-preview{position:relative;touch-action:none;user-select:none;cursor:crosshair}.cm-chat-scope-preview img{display:block;width:100%;height:auto;user-select:none}.cm-chat-scope-box{position:absolute;pointer-events:none;border:2px solid ${t.accent};color:${t.accentText};font-size:10px;line-height:14px;font-weight:600;text-shadow:0 1px ${t.bg}}.cm-chat-scope-box-title{border-color:${t.warning};color:${t.text}}.cm-chat-scope-coordinates{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px;border:0;padding:12px 0;margin:0}.cm-chat-scope-coordinates legend{font-size:12px}.cm-chat-scope-coordinates label{display:flex;flex-direction:column;gap:4px;font-size:12px}.cm-chat-scope-coordinates input{width:100%;min-width:0}.cm-chat-scope-calibration details{margin:14px 0}.cm-chat-scope-calibration summary{font-size:12px;cursor:pointer;min-height:28px}
@media(max-width:1100px){.cm-personal-head{padding:24px}.cm-personal-body{padding:24px}.cm-personal-banner{padding:10px 24px}.cm-personal-split{grid-template-columns:1fr}.cm-personal-split[data-detail=true]>.cm-personal-list{display:none}}
@media(max-width:759px){.cm-personal-mobile-nav{display:flex;flex-shrink:0;padding:8px 12px;border-bottom:1px solid ${t.border};gap:6px;align-items:center;overflow:auto}.cm-personal-mobile-nav button{min-height:32px;padding:6px 10px;font:inherit;font-size:12px;color:${t.textSecondary};background:none;border:0;border-radius:${t.radiusSm}px;white-space:nowrap}.cm-personal-mobile-nav button[aria-current=page]{background:${t.navSelected};color:${t.text}}.cm-personal-head{padding:22px 18px 18px;flex-wrap:wrap}.cm-personal-head h1{font-size:22px}.cm-personal-body{padding:20px 18px}.cm-personal-banner{padding:10px 18px}.cm-personal-form{grid-template-columns:1fr}.cm-personal-form .cm-personal-wide{grid-column:auto}.cm-personal-detail{padding:16px}.cm-personal-search{margin-left:0;width:100%}.cm-personal-runtime{grid-template-columns:1fr 1fr}.cm-personal-materials{grid-template-columns:1fr}.cm-personal-row-status{max-width:76px}.cm-sidebar-summary{padding:7px 12px}}
.cm-today-actions,.cm-workbench-more summary{display:flex;align-items:center;gap:6px}
.cm-workbench-more{position:relative;flex:none}
.cm-workbench-more summary{box-sizing:border-box;min-height:38px;padding:8px 14px;cursor:pointer;list-style:none;border-radius:24px;background:${t.bgHover};color:${t.text};font:600 13px/1.4 ${t.font}}
.cm-workbench-more summary::-webkit-details-marker{display:none}
.cm-workbench-more[open] summary svg{transform:rotate(180deg)}
.cm-workbench-more>div{position:absolute;z-index:8;right:0;top:calc(100% + 4px);display:grid;min-width:144px;padding:5px;border-radius:14px;background:${t.bgElevated};border:1px solid ${t.border};box-shadow:${t.shadowMd}}
.cm-workbench-more>div button{color:${t.text};font:14px/1.5 ${t.font};background:transparent;border:0;border-radius:9px;text-align:left;padding:9px 12px;cursor:pointer}
.cm-workbench-more button:hover,.cm-workbench-more button:focus-visible{background:${t.bgHover}}
.cm-workbench-actions{justify-content:space-between;padding-block:6px}
.cm-personal[data-destination=today]{
  --today-gutter:clamp(16px,4.2vw,64px);
  --today-gap:clamp(20px,3.5vw,48px);
  background:${t.bgElevated};
}
.cm-personal[data-destination=today] :is(.cm-personal-head,.cm-personal-body){width:100%;max-width:1232px;margin-inline:auto;padding-inline:var(--today-gutter)}
.cm-personal[data-destination=today] .cm-personal-head{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:center;padding-block:clamp(24px,3.8vw,52px) clamp(24px,3.5vw,44px);gap:4px 16px;border:0}
.cm-today-title{display:flex;align-items:center;gap:16px;grid-row:1/3}
.cm-today-calendar{flex:none;width:58px;text-align:center;font-variant-numeric:tabular-nums;border-radius:14px;background:${t.accentSoft};color:${t.accentText};overflow:hidden}
.cm-today-calendar span{display:block;font-weight:600;font-size:12px;line-height:23px;background:${t.actionPrimary};color:${t.actionInk}}
.cm-today-calendar strong{display:block;font-weight:650;font-size:26px;line-height:38px;letter-spacing:-.04em}
.cm-personal[data-destination=today] .cm-personal-head h1{font-size:clamp(24px,2.25vw,32px);margin:0 0 4px;line-height:1.25;letter-spacing:-.025em;font-weight:650}
.cm-personal[data-destination=today] .cm-personal-head p{font-size:13px;font-weight:500;color:${t.textSecondary}}
.cm-personal[data-destination=today] .cm-personal-sync{grid-column:2;grid-row:2;justify-self:end;gap:14px}
.cm-personal[data-destination=today] .cm-personal-sync button{min-height:30px;background:transparent;border:0;padding:4px;color:${t.textSecondary}}
.cm-personal[data-destination=today] .cm-personal-sync button:hover{color:${t.accent}}
.cm-personal[data-destination=today] .cm-personal-body{padding-block:0 32px}
.cm-personal .cm-today-actions{gap:10px}
.cm-personal .cm-today-actions .cm-p-primary{padding:9px 17px;min-height:42px;border-radius:11px;font-weight:600;gap:8px;box-shadow:${t.shadowSm}}
.cm-personal .cm-today-actions .cm-p-primary:hover{background:${t.accentHover}}
.cm-today-actions .cm-workbench-more summary{border-radius:11px;background:${t.bgMuted};border:1px solid transparent;min-height:42px;font-weight:500}
.cm-today-actions .cm-workbench-more summary:hover{background:${t.bgHover}}
.cm-personal[data-destination=today] .cm-personal-split[data-detail=false] .cm-personal-list{display:grid;grid-template-columns:minmax(0,1.38fr) minmax(0,1fr);gap:var(--today-gap);align-items:start}
.cm-personal[data-destination=today] .cm-todo-ledger-section{min-width:0;padding-block:20px 0}
.cm-personal[data-destination=today] .cm-candidates-section{
  min-width:0;padding:20px clamp(16px,1.8vw,26px);border-radius:18px;background:${t.accentSoft};
}
.cm-personal[data-destination=today] .cm-personal-section-title{gap:12px;flex-wrap:wrap;margin-bottom:16px}
.cm-personal[data-destination=today] .cm-personal-section-title h2{font-size:18px;display:flex;align-items:center;gap:10px;line-height:1.45;margin-right:auto}
.cm-personal[data-destination=today] .cm-personal-section-title h2 svg{color:${t.actionPrimary}}
.cm-personal[data-destination=today] .cm-personal-section-title .cm-personal-count{font-variant-numeric:tabular-nums;font-size:13px;font-weight:500}
.cm-personal[data-destination=today] .cm-candidates-section .cm-personal-count{color:${t.accentText}}
.cm-personal[data-destination=today] .cm-personal-row{border:0;padding:18px 0 12px;gap:16px}
.cm-personal[data-destination=today] .cm-personal-row:is(:hover,[aria-current=true]) .cm-personal-row-title{color:${t.accentText};text-decoration:underline;text-underline-offset:4px}
.cm-personal[data-destination=today] .cm-personal-row:hover{background:transparent}
.cm-personal[data-destination=today] .cm-personal-selectable+.cm-personal-selectable{border-top:1px solid ${t.border}}
.cm-today-deadline{flex:none;display:grid;gap:6px;font-size:16px;font-weight:600;font-variant-numeric:tabular-nums;line-height:1.45;color:${t.accentText}}
.cm-today-deadline small{font-size:12px;font-weight:500;color:${t.textSecondary}}
.cm-today-deadline[data-overdue=true],.cm-today-deadline[data-overdue=true] small{color:${t.warningText}}
.cm-personal[data-destination=today] .cm-personal-row-title{font-size:15px;font-weight:600}
.cm-personal[data-destination=today] .cm-personal-tag{border-radius:7px;padding:4px 8px}
.cm-personal[data-destination=today] .cm-personal-fieldnote{font-size:13px;margin:0;line-height:1.75}
.cm-personal[data-destination=today] .cm-personal-candidate .cm-personal-tag{flex:none;background:transparent;color:${t.accentText};padding-inline:0;font-weight:600}
.cm-personal[data-destination=today] .cm-personal-empty{background:none;padding:16px 0 0}
.cm-personal[data-destination=today] .cm-workbench-recent{margin-top:var(--today-gap)}
.cm-personal[data-destination=today] .cm-workbench-recent .cm-p-link{display:inline-flex;align-items:center;gap:6px;font-size:13px;overflow-wrap:anywhere}
.cm-personal[data-destination=today] .cm-workbench-recent [role=status]:not(:empty){padding:18px 0 6px;border-top:1px solid ${t.border};color:${t.textMuted};font-size:13px}
.cm-recent-empty{display:flex;align-items:center;gap:20px;padding:22px 0;justify-content:center}
.cm-recent-empty svg{color:${t.actionPrimary};flex:none}
.cm-recent-empty strong{display:block;color:${t.text};font-size:15px;margin-bottom:6px}
.cm-recent-empty span{line-height:1.6}
.cm-personal[data-destination=today] .cm-recent-meeting-row{display:flex;flex-wrap:wrap;gap:4px 12px;align-items:center;border-top:1px solid ${t.border};padding-block:8px}
.cm-personal[data-destination=today] .cm-recent-meeting-row button:first-child{margin-right:auto;color:${t.text};font-size:14px}
.cm-personal[data-destination=today] .cm-personal-split[data-detail=true] .cm-candidates-section{margin-top:var(--today-gap)}
@media(max-width:1040px){.cm-personal[data-destination=today] .cm-personal-split[data-detail=false] .cm-personal-list{grid-template-columns:minmax(0,1fr)}.cm-personal[data-destination=today] .cm-todo-ledger-section{padding-top:0}}
@media(max-width:650px){
  .cm-personal[data-destination=today] .cm-personal-head{display:flex;align-items:flex-start;gap:12px;flex-wrap:wrap;padding-block:20px}
  .cm-personal[data-destination=today] .cm-personal-sync{flex-basis:100%;justify-content:space-between}
  .cm-today-title{gap:12px}
  .cm-today-calendar{width:46px;border-radius:10px}
  .cm-today-calendar span{font-size:11px;line-height:20px}
  .cm-today-calendar strong{font-size:21px;line-height:30px}
  .cm-personal[data-destination=today] .cm-personal-row{gap:10px;padding-block:14px}
  .cm-personal[data-destination=today] .cm-personal-section-title{margin-bottom:10px}
  .cm-personal[data-destination=today] .cm-personal-section-title h2{font-size:16px}
  .cm-recent-empty{gap:14px;padding-block:4px}
  .cm-recent-empty svg{width:56px}
  .cm-workbench-more>div{right:0;left:auto}
}
`
