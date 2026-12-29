export const css = `
.rb-panel { position:relative; flex:none; min-width:0; min-height:0; color:var(--fx-ink);
  background:var(--fx-bg); border-left:1px solid var(--fx-border); container:resources / inline-size }
.rb-panel:not([hidden]) { display:flex; flex-direction:column }
.rb-panel.rb-full { position:fixed; inset:0; z-index:85; width:auto !important; border:0 }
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
.rb-panel.rb-full .rb-resize { display:none }
.rb-bar,.rb-tools,.rb-tabs,.rb-tab,.rb-tab > button,.rb-field,.rb-tiles,.rb-row,.rb-find,.rb-path {
  display:flex; align-items:center; min-width:0; gap:4px }
.rb-bar { padding:0 9px; height:48px; flex:none; border-bottom:1px solid var(--fx-border); user-select:none }
.fx-desktop .rb-full .rb-bar { padding-left:91px; height:54px }
.rb-tabs { position:relative; flex:1; height:100%; overflow:auto hidden; scrollbar-width:none; overscroll-behavior:contain }
.rb-tab { position:relative; flex:1 1 238px; min-width:min(108px,100%); max-width:238px; height:30px;
  border-radius:8px; overflow:clip; color:var(--fx-muted) }
.rb-tab:has([aria-selected=true]) { color:var(--fx-ink); background:var(--fx-panel-2) }
.rb-tab:has([aria-selected=false]):hover { background:var(--fx-hover) }
.rb-tab > button[role=tab] { gap:6px; width:100%; height:100%; padding:0 30px 0 10px; text-align:left }
.rb-tab [aria-selected=true]::after { content:''; position:absolute; bottom:0; left:10px; right:10px; border-bottom:1px solid var(--fx-border-strong) }
.rb-tab span,.rb-path,.rb-row span,.rb-note { overflow:hidden; text-overflow:ellipsis; white-space:nowrap }
.rb-tab .rb-tool { position:absolute; right:4px; width:22px; height:22px; border-radius:6px; color:var(--fx-muted) }
.rb-tab .rb-tool svg { width:14px }
.rb-content,.rb-pane,.rb-tree,.rb-view,.rb-web,.rb-terminal,.rb-split { position:relative; flex:1; min-width:0; min-height:0; display:flex; flex-direction:column }
.rb-content,.rb-pane,.rb-web,.rb-terminal { overflow:clip }
.rb-scroll { overscroll-behavior:contain; min-height:0; min-width:0 }
.rb-start { flex:1; display:flex; flex-direction:column; padding:0 clamp(14px,4cqi,28px) 20px }
.rb-launch { width:100%; max-width:560px; margin-inline:auto; margin-top:max(16px, calc(50dvh - 164px)); flex:none }
.rb-field,.rb-find { border:1px solid var(--fx-border); border-radius:10px; padding:0 9px; color:var(--fx-muted); gap:7px; height:30px; flex:1 }
.rb-panel .rb-field input,.rb-panel .rb-find input { flex:1; min-width:0; height:100%; padding:0; color:var(--fx-ink); border:none; background:transparent }
.rb-launch .rb-field { border-radius:28px; height:50px; padding:0 15px; box-shadow:0 3px 18px var(--fx-shadow) }
.rb-launch h3 { margin:33px 0 15px; color:var(--fx-muted); font-size:13px; font-weight:500 }
.rb-tiles { gap:8px }
.rb-tiles button { display:flex; flex:1; flex-direction:column; align-items:flex-start; justify-content:center;
  height:88px; border-radius:16px; padding-inline:clamp(14px,4cqi,25px); gap:11px; background:var(--fx-panel-2); font-weight:500 }
.rb-tiles button:hover { background:var(--fx-tint) }
.rb-tools { flex:none; gap:2px; height:43px; padding:6px 9px; border-bottom:1px solid var(--fx-border) }
.rb-path { display:block; flex:1; text-align:left; font-weight:500; padding-inline:6px !important }
.rb-tools button.rb-path:hover { text-decoration:underline }
.rb-row { padding:0 9px !important; width:100%; height:30px; gap:7px; border-radius:7px; text-align:left }
.rb-row span { flex:1 }
.rb-row svg { color:var(--fx-muted) }
.rb-row:hover { background:var(--fx-hover) }
.rb-row[aria-current=true],.rb-row[aria-pressed=true] { background:var(--fx-panel-2); font-weight:550 }
.rb-results { margin-top:14px; min-height:173px; max-height:36dvh }
.rb-note,.rb-panel [role=alert].rb-error { color:var(--fx-muted); font-size:12px; padding:9px; text-align:center }
.rb-panel [role=alert].rb-error { color:var(--fx-red); overflow-wrap:anywhere }
.rb-panel .rb-error:empty { display:none }
.rb-split { flex-direction:row }
.rb-tree { display:block; padding:7px; flex:1; font-size:12.5px }
.rb-branch { padding-left:14px; min-width:120px }
.rb-split:has(.rb-view:not([hidden])) .rb-tree { flex:0 0 clamp(170px,32%,300px); border-right:1px solid var(--fx-border) }
.rb-split .rb-branch .rb-row { padding-left:6px !important }
.rb-tree .rb-leaf::before { content:''; flex:none; width:13px }
.rb-tree .rb-row[aria-expanded=true] > svg:first-child { transform:rotate(90deg) }
.rb-tree .rb-row[aria-expanded] > svg:nth-child(2) { color:var(--fx-blue) }
.rb-view { overflow:clip }
.rb-view .cm-editor { flex:1; min-height:0; font-size:12.5px }
.rb-view .cm-editor.cm-focused { outline:none }
.rb-view .cm-scroller { font-family:var(--fx-mono); overscroll-behavior:contain; scrollbar-gutter:stable }
.rb-view .cm-gutters { background:var(--fx-bg); color:var(--fx-faint); border:0 }
.rb-view .cm-lineNumbers .cm-gutterElement { padding-inline:10px 14px }
.rb-view :is(.cm-activeLine,.cm-activeLineGutter) { background:var(--fx-hover) }
.rb-view .cm-cursor { border-color:var(--fx-ink) }
.rb-view .cm-editor.cm-focused .cm-selectionBackground,.rb-view .cm-selectionBackground { background:var(--fx-border-strong) }
.rb-view .cm-panels { background:var(--fx-panel-2); color:var(--fx-label) }
.rb-view .cm-panels .cm-search { font:12px/2.2 var(--fx-sans); padding:7px 24px 7px 8px }
.rb-view .cm-search .cm-textfield { border-radius:6px; width:min(35%,155px); min-width:70px; padding:3px 6px }
.rb-view .cm-search label { white-space:nowrap }
.rb-view .cm-search :is(.cm-button,.cm-textfield,label) { font:12px/1.5 var(--fx-sans) }
.rb-view .cm-search .cm-button { padding:2px 5px; border:1px solid var(--fx-border); border-radius:6px; background:var(--fx-card) }
.rb-view .cm-textfield { background:var(--fx-bg); color:var(--fx-ink); border-color:var(--fx-border) }
.rb-view img { width:100%; height:100%; min-height:0; object-fit:contain }
.rb-web iframe { display:block; flex:1; width:100%; border:0; background:white }
.rb-web.rb-busy::before { content:''; position:absolute; inset:0 0 auto; height:2px; background:var(--fx-blue) }
.rb-terminal { padding:10px 6px 6px 12px; background:var(--fx-bg) }
.rb-terminal .xterm { height:100% }
.rb-terminal .xterm-viewport { overscroll-behavior:contain }
.rb-panel .rb-find { margin-inline-start:auto; max-width:260px; padding-inline-end:3px; gap:0 }
.rb-find .rb-tool { width:23px; height:24px }
.rb-panel .rb-text { padding:4px 10px; border-radius:7px; background:var(--fx-panel-2); flex:none }
.rb-panel .rb-text:hover { background:var(--fx-tint) }
@container resources (width < 390px) {
  .rb-tools { gap:0; padding-inline:5px }
  .rb-tools .rb-tool { width:27px }
  .rb-bar { gap:1px; padding-inline-end:5px }
  .rb-tiles button { height:77px }
}
`
