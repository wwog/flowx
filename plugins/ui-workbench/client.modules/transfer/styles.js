export const css = `
.fx-modal.fx-transfer {
  width:min(880px,94vw); height:min(680px,88dvh); padding:0; overflow:hidden; font-size:13px;
}
.fx-transfer[open] { display:flex; flex-direction:column }
.fx-transfer header,.fx-transfer footer { display:flex; align-items:center; gap:10px; padding:16px 20px; flex-wrap:wrap }
.fx-transfer header { border-bottom:1px solid var(--fx-border); justify-content:space-between }
.fx-transfer footer { border-top:1px solid var(--fx-border); margin:0 }
.fx-transfer footer .fx-transfer-note { margin-right:auto }
.fx-transfer-note,.fx-transfer small { font-size:12px; color:var(--fx-muted) }
.fx-transfer .fx-transfer-warning { color:var(--fx-amber) }
.fx-transfer .fx-transfer-ok { color:var(--fx-green) }
.fx-transfer .fx-transfer-error { color:var(--fx-red) }
.fx-transfer-banner { background:var(--fx-amber-bg); padding:10px 20px; line-height:1.6 }
.fx-transfer-main { display:grid; grid-template-columns:minmax(190px,29%) minmax(0,1fr); min-height:0; flex:1 }
.fx-transfer-list { padding:10px; border-right:1px solid var(--fx-border); background:var(--fx-panel-2); overflow:auto }
.fx-transfer-list button {
  width:100%; display:grid; text-align:left; padding:12px; border-radius:10px;
  border:1px solid transparent; background:none; gap:6px; margin-bottom:3px
}
.fx-transfer-list button:hover { background:var(--fx-hover) }
.fx-transfer-list button[aria-pressed=true] { background:var(--fx-card); border-color:var(--fx-blue) }
.fx-transfer-list small { display:flex; justify-content:space-between; gap:4px }
.fx-transfer-list strong { overflow-wrap:anywhere; font-weight:600 }
.fx-transfer-preview { padding:18px 22px; overflow:auto; line-height:1.55; user-select:text }
.fx-transfer-preview h3 { margin:0 0 6px; font-size:16px }
.fx-transfer-preview h4 { margin:18px 0 8px; font-size:13px }
.fx-transfer-preview dl { display:grid; grid-template-columns:auto 1fr; gap:4px 16px; margin:8px 0 }
.fx-transfer-preview dt { color:var(--fx-muted) }
.fx-transfer-preview dd { margin:0; white-space:pre-wrap }
.fx-transfer-preview select { width:100%; color:inherit; padding:8px; background:var(--fx-input); border:1px solid var(--fx-border); border-radius:8px }
.fx-transfer-preview pre { background:var(--fx-panel-2); padding:14px; border-radius:10px; overflow:auto; max-height:42vh; font:12px/1.6 var(--fx-mono); white-space:pre-wrap; overflow-wrap:anywhere }
.fx-transfer-preview summary { cursor:pointer; padding:9px 0; border-top:1px solid var(--fx-border) }
.fx-transfer-preview summary:hover { color:var(--fx-blue) }
@media (max-width:620px) {
  .fx-transfer-main { grid-template-columns:100%; grid-template-rows:minmax(80px,28%) minmax(0,1fr) }
  .fx-transfer-list { border-right:none; border-bottom:1px solid var(--fx-border) }
  .fx-transfer footer { padding:12px; gap:6px }
}
`
