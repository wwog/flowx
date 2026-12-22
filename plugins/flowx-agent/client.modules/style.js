export const css = `
.fx-agent, .ag-side {
  --ag-ink:var(--fx-ink); --ag-label:var(--fx-label); --ag-muted:var(--fx-faint);
  --ag-line:var(--fx-border); --ag-tint:var(--fx-tint); --ag-width:min(738px,calc(100% - 48px));
}
.fx-agent ::-webkit-scrollbar { width:6px; height:6px }
.fx-agent ::-webkit-scrollbar-thumb { background:var(--fx-scroll); border:0 }
.fx-agent,.ag-side { height:100%; width:100%; color:var(--ag-ink); font:14px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC",sans-serif }
.fx-agent { min-width:0; background:var(--fx-bg) }
.ag-main,.ag-side { display:flex; flex-direction:column; min-height:0 }
.ag-main { height:100%; position:relative }
:is(.fx-agent,.ag-side) button {
  display:inline-flex; align-items:center; justify-content:center; gap:6px; border:none; padding:5px 7px;
  background:transparent; color:inherit; border-radius:8px; line-height:20px; text-align:left; min-width:0; font-weight:400;
}
:is(.fx-agent,.ag-side) button:not(:disabled):hover { background:var(--fx-hover) }
:is(.fx-agent,.ag-side) button:disabled { cursor:default; opacity:.35 }
:is(.fx-agent,.ag-side) svg { flex:none }
.ag-side { color:var(--ag-label) }
.ag-tools,.ag-section,.ag-row,.ag-head,.ag-line,.ag-context,.ag-bottom,.ag-working,.ag-images { display:flex; align-items:center }
.ag-tools { padding:4px 0 14px }
.ag-tools button:first-child { margin-right:auto; font-weight:500; gap:8px }
.ag-section { padding:8px; height:37px; justify-content:space-between; color:var(--ag-muted) }
.ag-section button { margin-right:-7px }
.ag-tree { overflow-y:auto; padding-bottom:18px; min-height:0; flex:1 }
.ag-group { margin-bottom:10px }
.ag-row { height:31px; border-radius:10px; gap:2px; padding:0 8px }
.ag-row:hover,.ag-row.selected { background:var(--ag-tint); color:var(--ag-ink) }
.ag-row button { padding:0; height:100% }
.ag-row .ag-label { flex:1; justify-content:start; gap:7px }
:is(.ag-label,.ag-model,.ag-context,.ag-head,.ag-line) span,.ag-title > button { white-space:nowrap; overflow:hidden; text-overflow:ellipsis }
.ag-row .ag-label:not(:disabled):hover { background:none }
.ag-row .ag-hover { display:none; padding:3px; height:auto }
.ag-row:is(:hover,:focus-within) .ag-hover { display:flex }
@media(hover:none){ .ag-row .ag-hover { display:flex } }
.ag-nested .ag-chat .ag-label { padding-left:24px }
.ag-nested .ag-more { color:var(--ag-muted); padding-left:32px }
.ag-origin { display:block; text-align:right; color:var(--ag-muted); overflow-wrap:anywhere; margin-bottom:5px }
.ag-spacer { flex:1 }
.ag-spin,.ag-wait { display:inline-block; width:11px; height:11px; margin:0 5px; border:1.5px solid var(--fx-border-strong); border-right-color:var(--fx-muted); border-bottom-color:var(--fx-muted); border-radius:50%; animation:ag-spin .8s linear infinite }
.ag-wait { animation:none; border:2px solid #eda23b }
@keyframes ag-spin { to { transform:rotate(360deg) } }
.ag-head { padding:9px 16px; height:48px; flex:none; gap:9px; font-size:13px }
.ag-head span { font-weight:550 }
.ag-head button,.ag-head small { color:var(--ag-muted) }
.ag-empty { flex:1; min-height:0; display:flex; align-items:center; justify-content:center; flex-direction:column; gap:26px; padding:0 18px 27px }
.ag-empty > svg { color:light-dark(#c5c5c6, #656872) }
.ag-empty h1 { margin:0; font-size:28px; font-weight:400; line-height:1.36; text-align:center; text-wrap:balance }
.ag-title { display:inline-block; vertical-align:baseline }
.ag-title > button { display:inline-block; padding:0; line-height:1.1; max-width:35vw; border-radius:0; border-bottom:1px dotted var(--fx-faint); vertical-align:bottom }
.ag-compose { width:var(--ag-width); margin:0 auto 15px; flex:none; position:relative; filter:drop-shadow(0px 1px 20px #00000007) }
.ag-context { background:var(--fx-panel-2); margin:0 14px -17px; border-radius:16px 16px 0 0; height:57px; padding:5px 8px 22px; gap:12px; font-size:13px }
.ag-context > button,.ag-bound { color:var(--ag-muted) }
.ag-bound { white-space:nowrap; overflow:hidden; text-overflow:ellipsis; font-size:12px }
.ag-context > .ag-menu { min-width:0 }
.ag-context > .ag-menu > button { max-width:100%; white-space:nowrap }
.ag-box { background:var(--fx-card); border-radius:23px; border:1px solid var(--fx-border); box-shadow:0 1px 4px #00000003,0 12px 38px #00000003; padding:13px 8px 8px }
.ag-box:focus-within { border-color:var(--fx-border-strong); box-shadow:0 2px 9px #00000007 }
.ag-box textarea { display:block; width:100%; resize:none; border:0; outline:0; field-sizing:content; min-height:46px;
  max-height:28vh; background:none; padding:0 5px; font-size:14px; line-height:22px; color:var(--ag-ink) }
.ag-box textarea::placeholder { color:var(--fx-faint) }
.ag-bottom { height:30px; margin-top:2px; font-size:13px; gap:6px }
.ag-bottom small,.ag-mode > .ag-menu > button { color:var(--fx-faint); font-size:inherit }
.ag-mode { flex:none }
.ag-mode .ag-popup small { display:block; color:var(--fx-muted); font-size:12px; font-weight:400 }
.ag-mode .ag-menu .ag-popup button { justify-content:space-between; width:100%; gap:14px }
.ag-unrestricted > .ag-menu > button { color:var(--fx-amber); background:var(--fx-amber-bg); border-radius:16px }
.ag-bottom .ag-send { background:var(--ag-ink); color:var(--fx-inverse); width:28px; height:28px; border-radius:50%; flex:none; padding:0; margin-left:2px }
.ag-bottom .ag-send:not(:disabled):hover { background:var(--fx-primary-hover) }
.ag-menu { position:relative }
.ag-model { min-width:0 }
.ag-model > button { gap:4px; max-width:100%; white-space:nowrap; border-radius:16px; padding:4px 9px }
.ag-model > button[aria-expanded=true] { background:var(--fx-panel-2) }
.ag-popup {
  position:absolute; z-index:5; bottom:calc(100% + 6px); left:0; min-width:176px; width:max-content;
  max-width:min(280px,70vw); max-height:min(360px,52vh); overflow:auto; background:var(--fx-card); border-radius:15px;
  padding:5px; font-size:13px; border:1px solid var(--fx-border); box-shadow:0 4px 20px var(--fx-shadow),0 2px 5px var(--fx-shadow);
}
.ag-model .ag-popup { left:auto; right:0; bottom:calc(100% + 8px); padding:0; border-radius:16px;
  width:255px; max-width:calc(100vw - 92px); border-color:var(--fx-border-strong); box-shadow:0 8px 18px var(--fx-shadow),0 1px 3px #00000004 }
.ag-tuning { padding:8px 11px 12px; text-align:center; color:var(--fx-muted) }
.ag-tuning-head { display:flex; align-items:center; justify-content:center; position:relative; margin:0 -6px; height:23px }
.ag-tuning-head strong { font-size:14px; font-weight:550; color:var(--fx-blue) }
.ag-tuning-head button { position:absolute; right:0; padding:4px; color:var(--fx-faint) }
.ag-tuning button.ag-model-name { gap:2px; padding:0 4px; height:18px; font-size:12px; max-width:100%; vertical-align:top }
.ag-model-name svg { color:var(--fx-faint) }
.ag-effort { --offset:calc((100% - 28px) * var(--level)); height:24px; background:var(--fx-border-strong); margin:10px 1px 0; position:relative; border-radius:20px }
.ag-effort::before { content:''; position:absolute; inset:0; width:calc(14px + var(--offset)); border-radius:20px 0 0 20px; background:#0785ff }
.ag-effort::after { content:''; position:absolute; top:-2px; left:var(--offset); width:28px; height:28px; box-sizing:border-box; border-radius:50%;
  border:1px solid #00000016; background:white; box-shadow:0 1px 4px var(--fx-shadow); pointer-events:none }
@media(prefers-reduced-motion:no-preference){
  .ag-effort:not(.dragging)::before { transition:width 150ms cubic-bezier(.2,.8,.2,1) }
  .ag-effort:not(.dragging)::after { transition:left 150ms cubic-bezier(.2,.8,.2,1) }
}
.ag-effort:has(input:focus-visible) { outline:2px solid #0785ff; outline-offset:3px }
.ag-effort > div { display:flex; justify-content:space-between; align-items:center; position:absolute; inset:0 12px }
.ag-effort i { width:4px; height:4px; border-radius:100%; background:light-dark(#bdbec2, #848795) }
.ag-effort i.lit { background:#ffffff50 }
.ag-effort input[type=range] { position:absolute; inset:-2px 0; width:100%; height:28px; margin:0; padding:0; border:none;
  cursor:pointer; appearance:none; opacity:0; touch-action:none }
.ag-effort input::-webkit-slider-thumb { appearance:none; width:28px; height:28px }
.ag-effort input::-moz-range-thumb { border:none; width:28px; height:28px }
.ag-model-list { padding:5px }
.ag-model-list button { display:flex; width:100%; justify-content:space-between; padding:5px 9px }
.ag-model-list button:first-child { justify-content:start; color:var(--fx-muted) }
.ag-model-list small { display:block; padding:6px 9px 2px; border-top:1px solid var(--ag-line); font-size:12px }
.ag-title .ag-popup { top:calc(100% + 6px); bottom:auto; left:50%; transform:translateX(-50%); max-height:35vh }
.ag-popup > button { display:flex; width:100%; justify-content:space-between; padding:6px 9px; overflow-wrap:anywhere }
.ag-popup > small { display:block; padding:5px 9px; font-size:12px; color:var(--ag-muted) }
.ag-commands { width:370px; max-width:100%; bottom:calc(100% + 8px) }
.ag-commands button { justify-content:start; gap:12px }
.ag-commands button[aria-selected=true] { background:var(--fx-tint) }
.ag-commands strong { min-width:70px; font-weight:550 }
.ag-commands small,.ag-hint { font-size:12px; color:var(--fx-muted) }
.ag-hint { display:flex; align-items:center; padding:0 5px 7px; gap:4px }
.ag-hint button { padding:1px }
.ag-images { gap:5px; overflow:auto }
.ag-images img { height:54px; width:54px; object-fit:cover; border-radius:9px }
.ag-messages { min-height:0; flex:1; overflow:auto; overflow-anchor:none }
.ag-messages > div { width:var(--ag-width); margin:0 auto; padding:22px 6px; line-height:1.65; overflow-wrap:anywhere }
.ag-messages article { margin-bottom:24px }
.ag-user { background:var(--fx-panel-2); padding:9px 15px; margin:0 0 24px auto; max-width:85%; width:fit-content; white-space:pre-wrap; border-radius:18px }
.ag-user img { display:block; max-width:100%; max-height:230px; border-radius:9px }
.ag-message { white-space:pre-wrap; margin:10px 0 }
.ag-message > button { color:var(--fx-faint); padding:4px 0 }
.ag-message section,.ag-plan,.ag-messages code { background:var(--fx-panel-2); border-radius:10px; margin:9px 0 }
.ag-message section header { display:flex; align-items:center; justify-content:space-between; padding:6px 10px; color:var(--fx-label); font-size:12px }
.ag-messages a { color:var(--fx-blue) }
.ag-message h3 { margin:6px 0 }
.ag-messages code { padding:2px 5px; border-radius:4px; font:13px var(--fx-mono) }
.ag-plan { white-space:pre-wrap; padding:12px }
.ag-messages details,.ag-working,.ag-messages small { color:var(--fx-muted); font-size:13px; padding:5px 0 }
.ag-messages summary { cursor:pointer; overflow:hidden; white-space:nowrap; text-overflow:ellipsis }
.fx-agent pre { margin:0; max-height:280px; overflow:auto; padding:10px; white-space:pre-wrap; font:12px/1.55 var(--fx-mono) }
.ag-dialog,.ag-request { color:var(--ag-ink); border:1px solid var(--fx-border); border-radius:20px; background:var(--fx-card); padding:20px; box-shadow:0 12px 44px var(--fx-shadow); width:min(460px,95vw); overflow:auto }
.ag-dialog::backdrop { background:var(--fx-scrim) }
.ag-dialog header,.ag-dialog footer,.ag-request footer { display:flex; justify-content:space-between; align-items:center; gap:8px }
.ag-dialog header { font-size:17px; font-weight:550 }
.ag-dialog p,.ag-dialog small { color:var(--fx-muted); overflow-wrap:anywhere }
.ag-dialog form { border-top:1px solid var(--ag-line); margin-top:14px; padding-top:14px }
.ag-line { gap:8px; font-size:13px }
.ag-line span,.ag-line input { flex:1; min-width:0 }
.ag-line button { flex:none }
.ag-dialog footer,.ag-request footer { margin-top:12px; justify-content:flex-end }
.fx-agent .ag-danger { color:var(--fx-red); margin-right:auto }
.fx-agent .ag-primary { padding:7px 13px; color:var(--fx-inverse); background:var(--ag-ink); border-radius:10px }
.fx-agent .ag-primary:not(:disabled):hover { background:var(--fx-primary-hover) }
.ag-request { width:var(--ag-width); max-height:38vh; margin:0 auto 12px; padding:14px }
.ag-request label { display:block; margin-top:10px }
.ag-request label button { margin:0 3px; background:var(--fx-border) }
.ag-error { width:var(--ag-width); color:var(--fx-red); margin:8px auto; font-size:13px; overflow-wrap:anywhere; max-height:20vh; overflow:auto }
.ag-dialog .ag-error { width:100% }
.ag-error button { text-decoration:underline }
:is(.ag-dialog,.ag-request,.ag-side) :is(input,select) { width:100%; border-radius:9px; padding:8px 10px; margin:7px 0; border:1px solid var(--fx-border-strong); background:var(--fx-input); color:var(--ag-ink); font-size:13px }
@media(max-width:850px){
  .fx-agent { --ag-width:calc(100% - 24px) }
  .ag-empty h1 { font-size:23px }
}
@media(max-width:540px){
  .ag-context,.ag-bottom { gap:0; font-size:12px }
  .ag-context { margin-inline:7px }
  .ag-context > .ag-menu:nth-child(2) { flex:1 }
  .ag-bound { display:none }
  .ag-bottom button { padding-inline:4px }
  .ag-mode { flex:none }
  .ag-model .ag-popup { right:-42px }
  .ag-context .ag-popup { left:-40px }
  .ag-context .ag-menu:first-child .ag-popup { left:-10px }
  .ag-mode .ag-popup { left:-20px }
  .ag-empty h1 { font-size:20px }
}
@media(max-height:500px){
  .ag-empty { gap:6px; padding:0 }
  .ag-empty > svg { display:none }
  .ag-box textarea { max-height:14vh }
}
`
