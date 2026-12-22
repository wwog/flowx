export const css = `
.fx-shell:has(.fx-agent) {
  --ag-paper:#f9f7f5; --ag-ink:#191a1d; --ag-label:#525255; --ag-muted:#919193;
  --ag-line:#eee; --ag-tint:#efece9; --ag-width:min(738px,calc(100% - 48px));
  color-scheme:light;
}
.fx-shell:has(.fx-agent) ::-webkit-scrollbar { width:6px; height:6px }
.fx-shell:has(.fx-agent) ::-webkit-scrollbar-thumb { background:#0002; border:0 }
.fx-shell:has(.fx-agent) .fx-shell-nav {
  background:var(--ag-paper); color:var(--ag-label); width:249px; flex-basis:249px;
  padding:16px 8px 0; border-right:1px solid #f0eeee; gap:8px;
}
.fx-shell:has(.fx-agent) .fx-nav-brand { padding:0 8px 4px; font-size:18px; font-weight:650; letter-spacing:-.5px }
.fx-shell:has(.fx-agent) .fx-nav-list { display:flex; flex:none; flex-direction:row; overflow-x:auto; gap:2px; padding:0 0 8px; border-bottom:1px solid var(--ag-line) }
.fx-shell:has(.fx-agent) :is(.fx-nav-children,.fx-nav-chevron) { display:none }
.fx-shell:has(.fx-agent) .fx-nav-item {
  padding:6px 3px; flex:1 0 49px; width:auto; flex-direction:column; gap:2px; font-size:11px;
  border:0; font-weight:500; color:var(--ag-label); box-shadow:none; background:transparent;
}
.fx-shell:has(.fx-agent) .fx-nav-item-icon { color:inherit; height:19px }
.fx-shell:has(.fx-agent) .fx-nav-item:is(.active,:hover) { background:var(--ag-tint); color:var(--ag-ink) }
.fx-shell:has(.fx-agent) .fx-page-sidebar { flex:1; min-height:0 }
.fx-agent,.ag-side { height:100%; width:100%; color:var(--ag-ink); font:14px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC",sans-serif }
.fx-agent { min-width:0; background:white }
.ag-main,.ag-side { display:flex; flex-direction:column; min-height:0 }
.ag-main { height:100%; position:relative }
:is(.fx-agent,.ag-side) button {
  display:inline-flex; align-items:center; justify-content:center; gap:6px; border:none; padding:5px 7px;
  background:transparent; color:inherit; border-radius:8px; line-height:20px; text-align:left; min-width:0; font-weight:400;
}
:is(.fx-agent,.ag-side) button:not(:disabled):hover { background:#0000000b }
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
.ag-nested { padding-left:24px }
.ag-nested .ag-more { color:var(--ag-muted); padding-left:8px }
.ag-spacer { flex:1 }
.ag-spin,.ag-wait { display:inline-block; width:11px; height:11px; margin:0 5px; border:1.5px solid #ddd; border-right-color:#727274; border-bottom-color:#727274; border-radius:50%; animation:ag-spin .8s linear infinite }
.ag-wait { animation:none; border:2px solid #eda23b }
@keyframes ag-spin { to { transform:rotate(360deg) } }
.ag-head { padding:9px 16px; height:48px; flex:none; gap:9px; font-size:13px }
.ag-head span { font-weight:550 }
.ag-head button,.ag-head small { color:var(--ag-muted) }
.ag-head .ag-mobile { display:none }
.ag-empty { flex:1; min-height:0; display:flex; align-items:center; justify-content:center; flex-direction:column; gap:26px; padding:0 18px 27px }
.ag-empty > svg { color:#c5c5c6 }
.ag-empty h1 { margin:0; font-size:28px; font-weight:400; line-height:1.36; text-align:center; text-wrap:balance }
.ag-title { display:inline-block; vertical-align:baseline }
.ag-title > button { display:inline-block; padding:0; line-height:1.1; max-width:35vw; border-radius:0; border-bottom:1px dotted #999; vertical-align:bottom }
.ag-compose { width:var(--ag-width); margin:0 auto 15px; flex:none; position:relative; filter:drop-shadow(0px 1px 20px #00000007) }
.ag-context { background:#f5f5f5; margin:0 14px -17px; border-radius:16px 16px 0 0; height:57px; padding:5px 8px 22px; gap:12px; font-size:13px }
.ag-context > button,.ag-bound { color:var(--ag-muted) }
.ag-bound { white-space:nowrap; overflow:hidden; text-overflow:ellipsis; font-size:12px }
.ag-context > .ag-menu { min-width:0 }
.ag-context > .ag-menu > button { max-width:100%; white-space:nowrap }
.ag-box { background:white; border-radius:23px; border:1px solid #ebebeb; box-shadow:0 1px 4px #00000003,0 12px 38px #00000003; padding:13px 8px 8px }
.ag-box:focus-within { border-color:#e4e4e4; box-shadow:0 2px 9px #00000007 }
.ag-box textarea { display:block; width:100%; resize:none; border:0; outline:0; field-sizing:content; min-height:46px;
  max-height:28vh; background:none; padding:0 5px; font-size:14px; line-height:22px; color:var(--ag-ink) }
.ag-box textarea::placeholder { color:#999 }
.ag-bottom { height:30px; margin-top:2px; font-size:13px; gap:6px }
.ag-bottom small,.ag-mode > button { color:#999; font-size:inherit }
.ag-bottom .ag-send { background:black; color:white; width:28px; height:28px; border-radius:50%; flex:none; padding:0; margin-left:2px }
.ag-bottom .ag-send:not(:disabled):hover { background:#303034 }
.ag-menu { position:relative }
.ag-model { min-width:0 }
.ag-model > button { gap:4px; max-width:100%; white-space:nowrap }
.ag-popup {
  position:absolute; z-index:5; bottom:calc(100% + 6px); left:0; min-width:176px; width:max-content;
  max-width:min(280px,70vw); max-height:min(360px,52vh); overflow:auto; background:white; border-radius:15px;
  padding:5px; font-size:13px; border:1px solid #0001; box-shadow:0 4px 20px #0001,0 2px 5px #0001;
}
.ag-model .ag-popup { left:auto; right:0 }
.ag-title .ag-popup { top:calc(100% + 6px); bottom:auto; left:50%; transform:translateX(-50%); max-height:35vh }
.ag-popup > button { display:flex; width:100%; justify-content:space-between; padding:6px 9px; overflow-wrap:anywhere }
.ag-popup > small { display:block; padding:5px 9px; font-size:12px; color:var(--ag-muted) }
.ag-images { gap:5px; overflow:auto }
.ag-images img { height:54px; width:54px; object-fit:cover; border-radius:9px }
.ag-messages { min-height:0; flex:1; overflow:auto; overflow-anchor:none }
.ag-messages > div { width:var(--ag-width); margin:0 auto; padding:22px 6px; line-height:1.65; overflow-wrap:anywhere }
.ag-messages article { margin-bottom:24px }
.ag-user { background:#f4f4f4; padding:9px 15px; margin:0 0 24px auto; max-width:85%; width:fit-content; white-space:pre-wrap; border-radius:18px }
.ag-user img { display:block; max-width:100%; max-height:230px; border-radius:9px }
.ag-message { white-space:pre-wrap; margin:10px 0 }
.ag-message > button { color:#999; padding:4px 0 }
.ag-message section,.ag-plan,.ag-messages code { background:#f6f6f6; border-radius:10px; margin:9px 0 }
.ag-message section header { display:flex; align-items:center; justify-content:space-between; padding:6px 10px; color:#666; font-size:12px }
.ag-messages a { color:#2662a0 }
.ag-message h3 { margin:6px 0 }
.ag-messages code { padding:2px 5px; border-radius:4px; font:13px var(--fx-mono) }
.ag-plan { white-space:pre-wrap; padding:12px }
.ag-messages details,.ag-working,.ag-messages small { color:#818183; font-size:13px; padding:5px 0 }
.ag-messages summary { cursor:pointer; overflow:hidden; white-space:nowrap; text-overflow:ellipsis }
.fx-agent pre { margin:0; max-height:280px; overflow:auto; padding:10px; white-space:pre-wrap; font:12px/1.55 var(--fx-mono) }
.ag-dialog,.ag-request { color:var(--ag-ink); border:1px solid #e8e8e8; border-radius:20px; background:white; padding:20px; box-shadow:0 12px 44px #0001; width:min(460px,95vw); overflow:auto }
.ag-dialog::backdrop { background:#24272b36 }
.ag-dialog header,.ag-dialog footer,.ag-request footer { display:flex; justify-content:space-between; align-items:center; gap:8px }
.ag-dialog header { font-size:17px; font-weight:550 }
.ag-dialog p,.ag-dialog small { color:#848487; overflow-wrap:anywhere }
.ag-dialog form { border-top:1px solid var(--ag-line); margin-top:14px; padding-top:14px }
.ag-line { gap:8px; font-size:13px }
.ag-line span,.ag-line input { flex:1; min-width:0 }
.ag-line button { flex:none }
.ag-dialog footer,.ag-request footer { margin-top:12px; justify-content:flex-end }
.fx-agent .ag-danger { color:#bf3535; margin-right:auto }
.fx-agent .ag-primary { padding:7px 13px; color:white; background:var(--ag-ink); border-radius:10px }
.fx-agent .ag-primary:not(:disabled):hover { background:#37373a }
.ag-request { width:var(--ag-width); max-height:38vh; margin:0 auto 12px; padding:14px }
.ag-request label { display:block; margin-top:10px }
.ag-request label button { margin:0 3px; background:#eee }
.ag-error { width:var(--ag-width); color:#b44437; margin:8px auto; font-size:13px; overflow-wrap:anywhere; max-height:20vh; overflow:auto }
.ag-dialog .ag-error { width:100% }
.ag-error button { text-decoration:underline }
:is(.ag-dialog,.ag-request,.ag-side) :is(input,select) { width:100%; border-radius:9px; padding:8px 10px; margin:7px 0; border:1px solid #ddd; background:white; color:var(--ag-ink); font-size:13px }
@media(max-width:850px){
  .fx-shell:has(.fx-agent) { --ag-width:calc(100% - 24px) }
  .fx-shell:has(.fx-agent) .fx-shell-nav { width:60px; flex-basis:60px; padding:12px 6px }
  .fx-shell:has(.fx-agent) .fx-nav-list { flex-direction:column; border:0 }
  .fx-shell:has(.fx-agent) .fx-nav-brand { padding:4px 0; text-align:center; font-size:14px }
  .fx-shell:has(.fx-agent) .fx-nav-item { flex-basis:auto; padding:10px 4px }
  .fx-shell:has(.fx-agent) .fx-nav-item-label { display:none }
  .ag-side { display:none; position:fixed; left:60px; top:0; width:min(249px,calc(100vw - 60px)); z-index:12; background:var(--ag-paper); padding:12px 8px }
  .ag-side.visible,.ag-head .ag-mobile { display:flex }
  .ag-backdrop { position:absolute; inset:0; z-index:11; background:#0003 }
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
