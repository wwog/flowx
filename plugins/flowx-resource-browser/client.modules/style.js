export const css = `
.rb-panel { position:relative; flex:none; min-width:0; min-height:0; color:var(--fx-ink);
  background:var(--fx-bg); border-left:1px solid var(--fx-border); container:resources / inline-size }
.rb-panel:not([hidden]) { display:flex; flex-direction:column }
/* A collapsed browser keeps a live, non-interactive viewport for the inline activity card. */
.rb-panel[hidden]:has(.rb-agent-live),.rb-panel .rb-pane[hidden]:has(> .rb-page > .rb-agent-live) {
  display:flex !important; flex-direction:column; position:fixed; inset:0 auto auto 0; width:1280px !important;
  height:848px; border:0; opacity:0; interactivity:inert; pointer-events:none; z-index:-1 }
/* The guest size must not depend on the height of the tab strip, find bar or status bar. */
:is(.rb-panel[hidden],.rb-pane[hidden]) .rb-page:has(> .rb-agent-live) .rb-stage {
  flex:0 0 720px; width:1280px }
.rb-annotate { position:absolute; inset:0; z-index:4; touch-action:none; cursor:crosshair; background:#388bff0c }
.rb-annotate > span { position:absolute; top:8px; left:50%; transform:translateX(-50%); pointer-events:none;
  font-size:12px; width:max-content; max-width:90%; border-radius:12px; padding:5px 10px; color:var(--fx-ink); background:var(--fx-card) }
.rb-annotate > div { position:absolute; pointer-events:none; background:#388bff22; outline:1px solid var(--fx-blue) }
.rb-agent-bar { display:flex; align-items:center; flex:none; gap:8px; height:34px; padding:0 12px; font-size:12px;
  color:var(--fx-muted); border-bottom:1px solid var(--fx-border) }
.rb-agent-bar::before { content:""; width:7px; height:7px; border-radius:50%; background:var(--fx-blue); flex:none }
.rb-agent-bar.rb-agent-paused::before { background:var(--fx-muted) }
.rb-agent-bar span { flex:1; overflow:hidden; text-overflow:ellipsis; white-space:nowrap }
.rb-panel .rb-agent-bar button { padding:4px 9px; border-radius:12px; color:var(--fx-ink); background:var(--fx-panel-2); flex:none }
.rb-panel .rb-agent-bar button:hover { background:var(--fx-hover) }
.rb-agent-cursor,.ag-browser-pointer { position:absolute; z-index:1; width:19px; height:22px; pointer-events:none;
  filter:drop-shadow(0 1px 2px #0005) }
.rb-agent-cursor::before,.ag-browser-pointer::before { content:""; display:block; width:100%; height:100%; background:var(--fx-blue);
  clip-path:polygon(0 0,100% 57%,55% 63%,31% 100%) }
@media (prefers-reduced-motion:no-preference) {
  .rb-agent-cursor,.ag-browser-pointer { transition:left .16s ease-out,top .16s ease-out }
}
.rb-panel[data-panel-cover] { border:0 }
.rb-panel [hidden],.rb-tool[hidden] { display:none !important }
.rb-panel svg,.rb-tool svg { flex:none; pointer-events:none }
.rb-panel button,.rb-tool { border:0; background:transparent; padding:0; color:inherit; font:inherit }
.rb-panel :is(button,a),.rb-tool { -webkit-user-select:none; user-select:none }
.rb-panel button:disabled { opacity:.35 }
.rb-panel .rb-tool,.rb-tool { display:grid; place-items:center; width:30px; height:30px; border-radius:9px; flex:none;
  color:var(--fx-label); text-decoration:none }
.rb-panel .rb-tool:is(:enabled:hover,[aria-pressed=true]),.rb-panel a.rb-tool:hover,.rb-tool:enabled:hover {
  color:var(--fx-ink); background:var(--fx-hover) }
.rb-panel .rb-tool[aria-pressed=true] { color:var(--fx-blue) }
.rb-panel .rb-resize { left:-5px; right:auto; display:block }
.rb-panel .rb-resize.rb-drag { width:100vw; left:auto; right:0; position:fixed }
.rb-panel .rb-resize.rb-drag::after { display:none }
.rb-panel[data-panel-cover] .rb-resize { display:none }
.rb-bar,.rb-tools,.rb-tabs,.rb-tab,.rb-tab > button,.rb-field,.rb-tiles,.rb-row,.rb-find,.rb-path {
  display:flex; align-items:center; min-width:0; gap:4px }
.rb-bar { padding:0 var(--fx-title-end) 0 7px; height:calc(var(--fx-title-height) + 1px); flex:none; gap:6px; border-bottom:1px solid var(--fx-border); user-select:none }
.fx-desktop.fx-compact .rb-bar { padding-left:var(--fx-title-start) }
.rb-bar > .rb-tool,.rb-tool.fx-panel-toggle { width:28px; height:28px; border-radius:50% }
.rb-tool.fx-panel-toggle { color:var(--fx-muted) }
.rb-bar > .rb-tool[aria-expanded=true] { color:var(--fx-ink); background:var(--fx-panel-2) }
.rb-tabs + .rb-tool { margin-left:-4px }
.rb-bar > .rb-chat-tab { display:flex; align-items:center; gap:5px; height:28px; border-radius:8px;
  flex:none; padding:0 6px 0 11px; max-width:min(200px,31%); color:var(--fx-faint); font-size:13px }
.rb-chat-tab span { overflow:hidden; white-space:nowrap; text-overflow:ellipsis; margin-right:12px }
.rb-bar .rb-chat-tab:hover { color:var(--fx-ink); background:var(--fx-hover) }
.rb-full .rb-bar > .rb-tool:has(span) { display:flex; gap:5px; border-radius:16px; width:auto;
  padding:0 10px 0 8px; font-size:13px; white-space:nowrap; color:var(--fx-ink); background:var(--fx-panel-2) }
.rb-full .rb-bar > .rb-tool:has(span):hover { background:var(--fx-hover) }
.rb-full:has(.rb-pane:not([hidden]) .rb-start) .rb-bar { border-bottom-color:transparent }
@container resources (width < 520px) {
  .rb-full .rb-bar > .rb-tool:has(span) { padding:0 6px }
  .rb-full .rb-bar > .rb-tool span { display:none }
  .rb-chat-tab span { margin-right:0 }
  .rb-full .rb-bar .rb-space { min-width:0 }
}
@container resources (width < 405px) {
  .rb-bar > .rb-chat-tab { padding:0 4px; gap:2px; max-width:20% }
  .rb-chat-tab > svg:last-child { display:none }
}
.rb-bar .rb-space { flex:1; min-width:29px; margin-left:-6px }
.rb-tabs { position:relative; flex:0 1 auto; gap:0; height:100%; overflow:auto hidden; scrollbar-width:none;
  overscroll-behavior:contain; scroll-padding-inline:var(--rb-edge,0px);
  mask-image:linear-gradient(to right,transparent,black var(--rb-left,0px) calc(100% - var(--rb-right,0px)),transparent) }
.rb-tab { position:relative; flex:0 1 auto; width:240px; min-width:min(90px,100%); height:28px;
  overflow:clip; font-size:13px; color:var(--fx-muted) }
.rb-hold > .rb-tab { width:var(--rb-held-width); transition:none }
.rb-tab.rb-exit { flex:none; width:0; min-width:0; transition:none; pointer-events:none }
@media (prefers-reduced-motion:no-preference) {
  .rb-tab { transition:width 100ms cubic-bezier(.333,.667,.667,1) }
  .rb-tab.rb-enter { transition:width 200ms cubic-bezier(.333,.667,.667,1),min-width 200ms cubic-bezier(.333,.667,.667,1) }
  @starting-style { .rb-tab.rb-enter { width:0; min-width:0 } }
  .rb-tab.rb-enter-keyframes { animation:rb-tab-open 200ms cubic-bezier(.333,.667,.667,1) }
  .rb-tab.rb-exit { animation:rb-tab-close 100ms cubic-bezier(.333,.667,.667,1) }
}
@keyframes rb-tab-open { from { width:0; min-width:0 } }
@keyframes rb-tab-close { from { width:var(--rb-exit-width) } }
.rb-tab::before { content:''; position:absolute; inset:0 1px; border-radius:8px; pointer-events:none }
.rb-tab:has([aria-selected=true]) { color:var(--fx-ink); font-weight:500 }
.rb-tab:has([aria-selected=true])::before { background:var(--fx-panel-2) }
.rb-tab:has([aria-selected=false]):not(:hover):has(+ .rb-tab:not(:hover) [aria-selected=false])::after {
  content:''; position:absolute; right:0; height:12px; width:1px; background:var(--fx-border); pointer-events:none }
@media (forced-colors:active) { .rb-tab:has([aria-selected=true]) { outline:1px solid Highlight; outline-offset:-1px } }
.rb-tab:has([aria-selected=false]):hover::before { background:var(--fx-hover) }
.rb-tab > button[role=tab] { position:relative; gap:4px; width:100%; height:100%; padding:0 27px 0 10px; text-align:left }
@media (hover:hover) {
  .rb-tab:not(:hover,:focus-within) > [aria-selected=false] { padding-right:8px }
  .rb-tab:not(:hover,:focus-within) > [aria-selected=false] + .rb-tool { opacity:0; pointer-events:none }
}
.rb-tab span,.rb-path,.rb-row span,.rb-note { overflow:hidden; text-overflow:ellipsis; white-space:nowrap }
.rb-tab span.rb-truncated { text-overflow:clip; mask-image:linear-gradient(to right,black calc(100% - 16px),transparent) }
.rb-tab .rb-tool { position:absolute; right:7px; width:20px; height:20px; border-radius:6px; color:var(--fx-muted) }
.rb-tab .rb-tool svg { width:14px; opacity:.75 }
.rb-tab > button[role=tab] svg { width:17px; height:17px }
.rb-content,.rb-pane,.rb-tree,.rb-view,.rb-web,.rb-terminal,.rb-split { position:relative; flex:1; min-width:0; min-height:0; display:flex; flex-direction:column }
.rb-content,.rb-pane,.rb-web,.rb-terminal { overflow:clip }
.rb-scroll { overscroll-behavior:contain; min-height:0; min-width:0 }
.rb-start { flex:1; display:flex; flex-direction:column; padding:0 clamp(14px,4cqi,28px) 20px }
.rb-launch { width:100%; max-width:560px; margin-inline:auto; margin-top:max(16px, calc(50dvh - 164px)); flex:none }
.rb-field,.rb-find { border:1px solid var(--fx-border); border-radius:10px; padding:0 9px; color:var(--fx-muted); gap:7px; height:30px; flex:1 }
.rb-panel .rb-field input,.rb-panel .rb-find input { flex:1; min-width:0; height:100%; padding:0; color:var(--fx-ink); border:none; background:transparent }
.rb-launch .rb-field { border-radius:28px; height:50px; padding:0 15px; box-shadow:0 3px 18px var(--fx-shadow) }
.rb-launch input::placeholder { font-size:13px; color:color-mix(in srgb,var(--fx-ink) 45%,var(--fx-bg)) }
.rb-launch h3 { margin:33px 0 15px; color:var(--fx-muted); font-size:13px; font-weight:500 }
.rb-tiles { gap:8px }
.rb-tiles button { display:flex; flex:1; flex-direction:column; align-items:flex-start; justify-content:center;
  height:88px; border-radius:16px; padding-inline:clamp(14px,4cqi,25px); gap:11px; background:var(--fx-panel-2);
  font-size:var(--fx-nav-label-size); font-weight:500 }
.rb-tiles button:hover { background:var(--fx-tint) }
.rb-with-chat .rb-start { padding-bottom:88px }
.rb-with-chat .rb-launch { max-width:576px; margin-top:max(12px, calc(50dvh - 183px)) }
.rb-with-chat .rb-launch h3 { margin:35px 0 16px; display:flex; align-items:center; justify-content:space-between; height:19px }
.rb-with-chat .rb-launch h3 .rb-tool { min-width:28px; width:auto; padding:0 6px; font-size:12px; height:26px }
.rb-with-chat .rb-tiles button[aria-pressed] { position:relative }
.rb-with-chat .rb-tiles button[aria-pressed] svg:last-child { position:absolute; top:9px; right:9px }
.rb-with-chat .rb-tiles button[aria-pressed=false] { background:var(--fx-card); color:var(--fx-muted) }
.rb-with-chat .rb-launch .rb-field { background:var(--fx-card); box-shadow:0 3px 14px var(--fx-shadow) }
.rb-with-chat .rb-launch input:placeholder-shown + button { display:none }
.rb-with-chat .rb-tiles button { font-size:13px; font-weight:400; padding-inline:clamp(12px,2.8cqi,24px) }
.rb-full .rb-tab:has([aria-selected=true]) { font-weight:400 }
@container resources (width < 410px) {
  .rb-with-chat .rb-tiles { display:grid; grid-template-columns:repeat(auto-fit,minmax(80px,1fr)) }
  .rb-with-chat .rb-tiles button { height:58px; flex-direction:row; align-items:center }
}
.rb-tools { flex:none; gap:2px; height:43px; padding:6px 9px; border-bottom:1px solid var(--fx-border) }
.rb-path { display:block; flex:1; text-align:left; font-weight:500; padding-inline:6px !important }

.rb-row { padding:0 9px !important; width:100%; height:30px; gap:7px; border-radius:7px; text-align:left }
.rb-row span { flex:1 }
.rb-row svg { color:var(--fx-muted) }
.rb-row:hover { background:var(--fx-hover) }
.rb-row[aria-current=true],.rb-row[aria-pressed=true] { background:var(--fx-panel-2); font-weight:550 }
.rb-results { margin-top:4px; padding:4px; max-height:48dvh;
  border:1px solid var(--fx-border); border-radius:16px; background:var(--fx-bg) }
.rb-results .rb-row,.rb-visit { height:36px; gap:10px; border-radius:12px; font-size:13px }
.rb-results [aria-selected=true],.rb-visit[aria-selected=true] { background:var(--fx-panel-2) }
.rb-results .rb-row:hover,.rb-visit:hover { background:var(--fx-hover) }
.rb-favicon { display:block; flex:none; width:16px; height:16px; object-fit:contain; border-radius:3px; pointer-events:none }
.rb-visit { padding:0 9px 0 10px !important }
.rb-visit span { flex:0 1 auto; max-width:55%; min-width:0 }
.rb-visit small,.rb-suggestions .rb-visit small { flex:1; min-width:0; max-width:none; margin-left:-6px; font:inherit;
  color:color-mix(in srgb,var(--fx-ink) 48%,var(--fx-bg)); overflow:hidden; white-space:nowrap; text-overflow:ellipsis }
.rb-panel .rb-visit .rb-tool { height:22px; width:22px; border-radius:50% }
.rb-panel .rb-visit .rb-tool svg { width:14px }
@media (hover:hover) {
  .rb-visit:not([aria-selected=true],:hover,:focus-within) .rb-tool { visibility:hidden }
}
.rb-note,.rb-panel [role=alert].rb-error { color:var(--fx-muted); font-size:12px; padding:9px; text-align:center }
.rb-panel [role=alert].rb-error { color:var(--fx-red); overflow-wrap:anywhere }
.rb-panel .rb-error:empty { display:none }
.rb-filebar { display:flex; align-items:center; gap:6px; flex:none; padding:0 4px 0 8px; height:49px;
  border-bottom:1px solid var(--fx-border); min-width:0 }
.rb-filebar .rb-space { flex:1 0 0 }
.rb-filebar > .rb-tool,.rb-filebar > .rb-crumb { border-radius:20px; height:32px; width:32px; color:var(--fx-ink);
  background:var(--fx-bg); box-shadow:0 0 0 1px color-mix(in srgb,var(--fx-ink) 5%,transparent),0 3px 14px var(--fx-shadow) }
.rb-filebar .rb-tool svg { width:18px; height:18px }
.rb-panel .rb-filebar .rb-tool[aria-pressed=true],.rb-panel .rb-filebar .rb-tool[aria-expanded=true] {
  color:var(--fx-blue); background:color-mix(in srgb,var(--fx-blue) 10%,var(--fx-bg)) }
.rb-filebar > .rb-crumb { width:auto; flex:0 1 auto; min-width:24px; padding:0 9px; font-size:14px; overflow:hidden;
  white-space:nowrap; text-overflow:ellipsis; text-align:left }
.rb-filebar .rb-crumb:enabled:hover { background:var(--fx-hover) }
.rb-filebar .rb-crumb:disabled { opacity:1 }
.rb-files > .rb-error { position:absolute; z-index:10; bottom:8px; inset-inline:8px; border-radius:10px;
  background:var(--fx-bg); box-shadow:0 2px 20px var(--fx-shadow) }
.rb-menu { position:absolute; z-index:20; top:44px; right:76px; width:184px; max-height:calc(100% - 58px); padding:4px;
  border-radius:12px; border:1px solid var(--fx-border); background:var(--fx-bg); box-shadow:0 6px 24px var(--fx-shadow) }
.rb-split { flex-direction:row }
.rb-browser { position:relative; flex:none; display:flex; flex-direction:column; min-height:0; border-left:1px solid var(--fx-border) }
.rb-view[hidden] + .rb-browser { flex:1; border:0 }
.rb-browser .rb-divider { display:block; left:-5px; right:auto }
.rb-browser .rb-field,.rb-browser > input { flex:none; margin:8px 4px 1px 8px; border:1px solid var(--fx-border);
  border-radius:16px; padding:0 6px 0 11px; height:28px; gap:4px; font-size:13px; background:transparent; min-width:0 }
.rb-browser .rb-field input { font-size:13px }
.rb-browser input::placeholder { color:var(--fx-muted); opacity:.7 }
.rb-browser .rb-field .rb-tool { width:20px; height:20px; border-radius:50% }
.rb-browser > input { margin-top:4px; color:var(--fx-ink) }
.rb-tree { display:block; padding:0 0 6px 4px; flex:1; font-size:13px; overflow-anchor:none }
.rb-branch { padding-left:9px; min-width:100px }
.rb-tree .rb-row { height:28px; gap:6px; padding-inline:4px !important; border-radius:6px }
.rb-tree .rb-row svg { color:var(--fx-faint); opacity:.8 }
.rb-tree .rb-row[aria-expanded=true] > svg:first-child { transform:rotate(90deg) }
.rb-group { position:relative; border-top:1px solid var(--fx-border); border-radius:6px 0 0 }
.rb-group .rb-tool { position:absolute; right:5px; top:2px; width:24px; height:24px; opacity:0 }
.rb-group:is(:hover,:focus-within) .rb-tool { opacity:1 }
@media (hover:none) { .rb-group .rb-tool { opacity:1 } }
.rb-tree .rb-row[aria-current=true] { color:var(--fx-blue); background:color-mix(in srgb,var(--fx-blue) 9%,transparent) }
.rb-tree .rb-match { height:46px }
.rb-tree small { display:block; font-size:12px; margin-right:5px; color:var(--fx-muted); overflow:hidden; text-overflow:ellipsis }
.rb-tree small[data-status=A] { color:var(--fx-green) }
.rb-tree small[data-status=D] { color:var(--fx-red) }
.rb-view { overflow:clip; container:viewer / inline-size }
.rb-empty { display:flex; flex:1; min-height:0; flex-direction:column; align-items:center; justify-content:center;
  padding:12px 16px; text-align:center; color:var(--fx-muted); gap:8px; font:13px/1.45 var(--fx-sans); overflow-wrap:anywhere }
.rb-empty strong { font-size:16px; font-weight:500; color:var(--fx-ink); margin-top:5px }
.rb-document { display:flex; min-height:0; flex:1 }
.rb-preview { flex:1; min-height:0; min-width:0 }
@container viewer (width < 520px) {
  .rb-document:has(.cm-editor:not([hidden]) + .rb-preview:not([hidden])) { flex-direction:column }
  .rb-view .cm-editor:not([hidden]) + .rb-preview { border-left:0; border-top:1px solid var(--fx-border) }
}
.rb-preview iframe,.rb-image,.rb-preview video { display:block; width:100%; height:100%; border:0 }
.rb-preview audio { width:100%; display:block; margin-block:28px }
.cm-editor:not([hidden]) + .rb-preview { border-left:1px solid var(--fx-border) }
.rb-preview table { border-spacing:0; font-size:12px; white-space:pre; width:100% }
.rb-preview :is(th,td) { border-bottom:1px solid var(--fx-border); border-right:1px solid var(--fx-border);
  padding:5px 8px; text-align:left; max-width:340px; overflow:hidden; text-overflow:ellipsis; user-select:text }
.rb-preview th { background:var(--fx-panel-2); font-weight:500 }
.rb-preview thead { position:sticky; top:0; z-index:1 }
.rb-preview tbody th { position:sticky; left:0; color:var(--fx-muted) }
.rb-archive { padding:8px }
.rb-office { padding:14px; font-size:14px; line-height:1.7; user-select:text; overflow-wrap:anywhere }
.rb-office select { position:sticky; top:0; left:0; background:var(--fx-bg); padding:4px 8px;
  border-radius:8px; border:1px solid var(--fx-border); margin-bottom:8px }
.rb-office section { max-width:760px; margin:auto }
.rb-office section + section { border-top:1px solid var(--fx-border); margin-top:16px }
.rb-office section p { white-space:pre-wrap; margin-block:8px }
.rb-office section p:first-child { font-size:17px; font-weight:550 }
.rb-image { position:relative }
.rb-picture { display:flex; height:100%; padding:12px }
.rb-picture img { flex:none; margin:auto; max-height:100%; max-width:100%; object-fit:contain }
.rb-zoom { position:absolute; left:50%; transform:translateX(-50%); bottom:12px; display:flex; align-items:center;
  background:var(--fx-bg); border-radius:18px; box-shadow:0 3px 14px var(--fx-shadow); padding:2px }
.rb-zoom .rb-scale { font-size:12px; width:40px }
.rb-view .cm-editor { flex:1; min-width:0; min-height:0; font-size:12.5px }
.rb-history { position:absolute; bottom:14px; left:50%; transform:translateX(-50%); display:flex; align-items:center;
  gap:4px; font-size:12px; color:var(--fx-muted); background:var(--fx-bg); border-radius:18px;
  box-shadow:0 1px 8px var(--fx-shadow); border:1px solid var(--fx-border); padding:2px; z-index:4 }
.rb-history span { white-space:nowrap; padding-left:8px }
.rb-history .rb-tool { border-radius:50% }
.rb-view .cm-editor.cm-focused { outline:none }
.rb-view .cm-scroller { line-height:1.65; font-family:var(--fx-mono); overscroll-behavior:contain; scrollbar-gutter:stable }
.rb-view .cm-gutters { background:var(--fx-bg); color:var(--fx-faint); border:0 }
.rb-view .cm-lineNumbers .cm-gutterElement { padding-inline:10px 14px }
.rb-view :is(.cm-activeLine,.cm-activeLineGutter) { background:var(--fx-hover) }
.rb-view .cm-cursor { border-color:var(--fx-ink) }
.rb-history { position:absolute; bottom:14px; left:50%; transform:translateX(-50%); display:flex; align-items:center;
  gap:4px; font-size:12px; color:var(--fx-muted); background:var(--fx-bg); border-radius:18px;
  box-shadow:0 1px 8px var(--fx-shadow); border:1px solid var(--fx-border); padding:2px; z-index:4 }
.rb-history span { white-space:nowrap; padding-left:8px }
.rb-history .rb-tool { border-radius:50% }
.rb-view .cm-editor.cm-focused .cm-selectionBackground,.rb-view .cm-selectionBackground { background:var(--fx-border-strong) }
.rb-view .cm-panels { background:var(--fx-panel-2); color:var(--fx-label) }
.rb-view .cm-panels .cm-search { font:12px/2.2 var(--fx-sans); padding:7px 24px 7px 8px }
.rb-view .cm-search .cm-textfield { border-radius:6px; width:min(35%,155px); min-width:70px; padding:3px 6px }
.rb-view .cm-search label { white-space:nowrap }
.rb-view .cm-search :is(.cm-button,.cm-textfield,label) { font:12px/1.5 var(--fx-sans) }
.rb-view .cm-search .cm-button { padding:2px 5px; border:1px solid var(--fx-border); border-radius:6px; background:var(--fx-card) }
.rb-view .cm-textfield { background:var(--fx-bg); color:var(--fx-ink); border-color:var(--fx-border) }

.rb-tab > input { position:absolute; inset:2px 27px 2px 24px; width:calc(100% - 51px); font:inherit;
  padding:0 3px; background:var(--fx-card); border:0; border-radius:4px }
.rb-panel .rb-popup { position:fixed; inset:auto; margin:0; z-index:95; box-sizing:border-box; padding:5px;
  width:min(236px,calc(100vw - 12px)); max-height:calc(100dvh - 12px); color:var(--fx-ink); font:13px/1.45 var(--fx-sans);
  background:var(--fx-card); border:1px solid var(--fx-border); border-radius:14px;
  box-shadow:0 4px 12px var(--fx-shadow),0 12px 36px var(--fx-shadow) }
.rb-popup hr { margin:4px 6px; border:0; border-top:1px solid var(--fx-border) }
.rb-popup .rb-row { gap:9px; height:32px; text-decoration:none; color:inherit }
.rb-popup .rb-row svg { color:var(--fx-ink) }
.rb-popup .rb-row kbd { font:12px var(--fx-sans); color:var(--fx-muted) }
.rb-popup .rb-row:disabled:hover { background:none }
.rb-site { padding:6px 10px 9px; display:grid; overflow-wrap:anywhere }
.rb-site small { color:var(--fx-muted); font-size:12px }
.rb-zoom-row { display:flex; align-items:center; gap:4px; padding:1px 5px 1px 9px }
.rb-zoom-row span { margin-right:auto }
.rb-zoom-row .rb-percentage { padding:5px; min-width:49px; font-size:12px; border-radius:7px }
.rb-zoom-row .rb-percentage:hover { background:var(--fx-hover) }
.rb-toast { position:absolute; z-index:9; top:8px; left:50%; transform:translateX(-50%); max-width:95%;
  width:max-content; padding:6px 11px; border-radius:11px; background:var(--fx-ink); color:var(--fx-inverse);
  font-size:12px; pointer-events:none; box-shadow:0 4px 14px var(--fx-shadow) }
.rb-terminal { padding:8px 0 12px 16px; background:var(--fx-bg); letter-spacing:normal; overflow:clip }
.rb-terminal .xterm { height:100%; contain:layout size }
.rb-terminal .xterm-viewport { overscroll-behavior:contain }
.rb-terminal .xterm-rows { user-select:none; -webkit-user-select:none }
.rb-terminal-status { min-height:24px; padding:2px 8px; display:flex; gap:8px; flex:none; align-items:center;
  color:var(--fx-muted); font-size:12px }
.rb-terminal-status span { flex:1; white-space:nowrap; overflow:hidden; text-overflow:ellipsis }
.rb-shell > .rb-tool { position:absolute; right:8px; top:6px; z-index:5; border-radius:50%; width:26px; height:26px;
  background:var(--fx-bg); box-shadow:0 0 0 1px var(--fx-border),0 2px 6px var(--fx-shadow); opacity:0 }
.rb-shell > .rb-tool:is(:hover,:focus-visible,[aria-expanded=true]) { opacity:1 }
@media (hover:none) { .rb-shell > .rb-tool { opacity:1 } }
.rb-panel .rb-find { flex:none; height:36px; padding:3px 4px 3px 10px; gap:3px; font-size:13px; background:var(--fx-card);
  border-radius:12px; z-index:6; width:min(348px,calc(100% - 16px)); margin:0 8px 6px auto; box-shadow:0 2px 9px var(--fx-shadow) }
.rb-panel .rb-shell .rb-find { position:absolute; right:0; top:6px; margin-bottom:0 }
.rb-find .rb-tool { width:26px; height:26px; border-radius:50% }
.rb-find span { flex:none; font-size:12px; padding:0 5px; color:var(--fx-muted); font-variant-numeric:tabular-nums }
.rb-panel .rb-page .rb-tools { flex:none; position:relative; height:49px; padding:8px; gap:6px;
  border-bottom:1px solid var(--fx-border); align-items:center; justify-content:center }
.rb-page .rb-toast { top:9px }
.rb-navigation,.rb-navigation-bar .rb-address,.rb-navigation-bar > .rb-tool {
  display:flex; align-items:center; background:var(--fx-bg); border:0; border-radius:18px; height:32px;
  box-shadow:0 0 0 1px color-mix(in srgb,var(--fx-ink) 6%,transparent),0 3px 14px var(--fx-shadow) }
.rb-navigation { flex:none; padding:0 2px; gap:1px }
.rb-navigation i { height:14px; width:1px; background:var(--fx-border); margin:0 2px }
.rb-navigation-bar .rb-tool { color:var(--fx-ink); width:28px; height:28px; border-radius:50%; justify-content:center }
.rb-navigation-bar .rb-tool[aria-expanded=true] { background:var(--fx-hover) }
.rb-navigation-bar > .rb-tool { width:32px; height:32px }
.rb-navigation-bar .rb-address { position:relative; flex:1; min-width:0; max-width:770px; padding:0 2px; gap:0; margin-inline:4px }
.rb-navigation-bar .rb-address input { font-size:13px; text-align:center; text-overflow:ellipsis; border-radius:16px }
.rb-navigation-bar .rb-address input:focus { text-align:left }
.rb-navigation-bar .rb-address > .rb-tool[hidden] + input { padding-inline:12px }
.rb-address .rb-tool svg { width:16px; height:16px }
@media (hover:hover) {
  .rb-navigation-bar .rb-address:hover:not(:focus-within) { background:var(--fx-panel-2) }
  .rb-address:not(:hover,:focus-within):not(:has(> .rb-tool[aria-expanded=true])) .rb-tool {
    opacity:0; pointer-events:none }
}
.rb-navigation-bar.rb-busy::after { content:''; position:absolute; z-index:3; inset:auto 0 0; height:2px;
  background:linear-gradient(90deg,transparent,var(--fx-blue),transparent) 0 0 / 50% 100% no-repeat; animation:rb-progress 1.4s infinite ease-in-out }
@keyframes rb-progress { from { background-position:-100% 0 } to { background-position:200% 0 } }
@media (prefers-reduced-motion:reduce) { .rb-navigation-bar.rb-busy::after { animation:none; background:var(--fx-blue) } }
.rb-page .rb-suggestions { position:absolute; z-index:8; top:46px; left:8px; right:8px; padding:5px;
  max-height:min(350px,calc(100% - 54px)); border-radius:14px; border:1px solid var(--fx-border);
  box-shadow:0 6px 26px var(--fx-shadow-deep); background:var(--fx-card) }
.rb-suggestions small { max-width:32%; font-size:12px; color:var(--fx-muted); overflow:hidden; text-overflow:ellipsis; white-space:nowrap }
.rb-suggestions .rb-tool { width:23px; height:23px; border-radius:50% }
.rb-suggestions .rb-row[aria-selected=true] { background:var(--fx-hover) }
.rb-page-error { position:absolute; inset:50px 0 0; display:flex; flex-direction:column; align-items:center; justify-content:center;
  gap:10px; padding:18px; text-align:center; background:var(--fx-bg); color:var(--fx-muted) }
.rb-page-error strong { color:var(--fx-ink); font-size:16px; font-weight:500 }
.rb-page-error span { overflow-wrap:anywhere }
.rb-page-error > div { display:flex; align-items:center; gap:8px }
.rb-page-error .rb-row { background:var(--fx-panel-2); width:auto }
.rb-stage { flex:1; min-width:0; min-height:0; position:relative; overflow:clip; display:flex; justify-content:center }
.rb-viewport { position:relative; flex:none; height:100%; width:100% }
.rb-web { height:100%; background:var(--fx-bg) }
.rb-transfer { display:flex; align-items:center; gap:8px; padding:4px 10px; font-size:12px; border-bottom:1px solid var(--fx-border) }
.rb-transfer span { flex:1; white-space:nowrap; overflow:hidden; text-overflow:ellipsis }
.rb-panel .rb-transfer button { padding:4px 8px; border-radius:10px; background:var(--fx-panel-2) }
.rb-panel .rb-transfer button:first-of-type { color:var(--fx-blue) }
.rb-stream-status { position:relative; display:flex; flex:none; align-items:center; gap:5px;
  height:30px; padding:0 6px 0 11px; border-top:1px solid var(--fx-border); background:var(--fx-bg);
  color:var(--fx-muted); font-size:12px; font-variant-numeric:tabular-nums; white-space:nowrap; user-select:none }
.rb-stream-status .rb-space { flex:1; min-width:0 }
.rb-panel .rb-stream-menu { width:min(158px,calc(100vw - 12px)) }
.rb-stream-status .rb-route { min-width:0; overflow:hidden; text-overflow:ellipsis }
.rb-signal { display:flex; gap:1.5px; align-items:flex-end; color:var(--fx-green) }
.rb-signal i { width:2.5px; border-radius:1px; background:currentColor; height:4px }
.rb-signal i:nth-child(2) { height:6px }
.rb-signal i:nth-child(3) { height:9px }
.rb-signal i:nth-child(4) { height:12px }
.rb-signal[data-strength="0"] { color:var(--fx-muted) }
.rb-signal[data-strength="1"],.rb-signal[data-strength="2"] { color:var(--fx-orange,var(--fx-muted)) }
.rb-signal[data-strength="0"] i,.rb-signal[data-strength="1"] i:nth-child(n+2),
.rb-signal[data-strength="2"] i:nth-child(n+3),.rb-signal[data-strength="3"] i:last-child { opacity:.24 }
.rb-panel .rb-stream-status button { display:flex; flex:none; align-items:center; gap:4px; height:24px;
  padding:0 6px; border-radius:7px; color:var(--fx-ink) }
.rb-stream-status button svg { color:var(--fx-muted) }
.rb-panel .rb-stream-status button:is(:hover,[aria-expanded=true]) { background:var(--fx-hover) }
@media (pointer:coarse) {
  .rb-stream-status { height:38px }
  .rb-panel .rb-stream-status button { height:34px; padding:0 9px }
}
@container resources (width < 300px) {
  .rb-stream-status .rb-route { display:none }
  .rb-panel .rb-stream-status button { padding:0 3px }
}
.rb-remote { position:absolute; inset:0; touch-action:none; user-select:none; -webkit-user-select:none }
.rb-remote-video { position:absolute; inset:0; object-fit:fill }
.rb-remote-image, .rb-remote-video { display:block; width:100%; height:100%; pointer-events:none }
.rb-remote-keyboard { position:absolute; inset:0 auto auto 0; margin:0; padding:0; width:1px; height:1px;
  font-size:16px; opacity:0; pointer-events:none; resize:none; border:0 }
.rb-web > webview { display:flex; width:100%; height:100%; min-width:0; min-height:0; border:0 }
.rb-web iframe { display:block; position:absolute; inset:0 auto auto 0; transform-origin:top left; border:0; background:white }
.rb-page .rb-devices { font-size:12px; color:var(--fx-muted) }
.rb-devices :is(input,select) { background:var(--fx-panel-2); color:var(--fx-ink); height:28px; min-width:0;
  border:0; border-radius:8px; padding:0 5px }
.rb-devices select { max-width:220px; flex:1 }
.rb-devices input { appearance:textfield; width:46px; text-align:center; font-variant-numeric:tabular-nums }
.rb-devices input::-webkit-inner-spin-button { -webkit-appearance:none }
.rb-devices .rb-tool { border-radius:50%; width:28px; height:28px }
.rb-ratio { min-width:37px; text-align:center; font-size:12px }
.rb-emulate { background:var(--fx-panel-2); padding-top:12px }
.rb-emulate .rb-web { box-shadow:0 0 0 1px var(--fx-border),0 1px 6px var(--fx-shadow) }
.rb-grip.fx-nav-resizer { display:none }
.rb-emulate .rb-grip { display:block; width:18px; inset:0 auto 0 -18px }
.rb-emulate .rb-grip.right { inset:0 -18px 0 auto }
.rb-emulate .rb-grip.bottom { inset:100% 0 auto; width:auto; height:20px; cursor:ns-resize }
.rb-emulate .rb-grip.sw { inset:100% auto auto -18px; height:20px; cursor:nesw-resize }
.rb-emulate .rb-grip.se { inset:100% -18px auto auto; height:20px; cursor:nwse-resize }
.rb-emulate .rb-grip::after { content:''; position:absolute; inset:50% 7px auto; height:22px;
  transform:translateY(-50%); border-radius:2px; background:var(--fx-border-strong) }
.rb-emulate .rb-grip.bottom::after { inset:8px auto auto 50%; width:22px; height:4px; transform:translateX(-50%) }
.rb-emulate .rb-grip:is(.sw,.se)::after { display:none }
.rb-emulate .rb-grip:hover::after { background:var(--fx-focus) }
@container resources (width < 430px) {
  .rb-panel .rb-page .rb-devices { padding-inline:4px; gap:3px }
  .rb-ratio { display:none }
  .rb-navigation-bar .rb-address { margin-inline:0 }
  .rb-address .rb-tool { width:24px }
}
.rb-panel .rb-text { padding:4px 10px; border-radius:7px; background:var(--fx-panel-2); flex:none }
.rb-panel .rb-text:hover { background:var(--fx-tint) }
@container resources (width < 390px) {
  .rb-tools { gap:0; padding-inline:5px }
  .rb-tools .rb-tool { width:27px }
  .rb-tiles button { height:77px }
}
@container resources (width < 340px) { .rb-bar .rb-space { min-width:0 } }
`
