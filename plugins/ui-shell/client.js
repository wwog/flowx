export const inject = ['slots']

const CSS = `
:root {
  color-scheme: dark;
  --fx-bg: #0a0b0e;
  --fx-canvas: #0f1013;
  --fx-panel: #121317;
  --fx-panel-2: #17181e;
  --fx-card: #1a1b21;
  --fx-card-2: #15161b;
  --fx-border: #25272f;
  --fx-border-strong: #343744;
  --fx-ink: #eceef4;
  --fx-muted: #8c909c;
  --fx-faint: #606572;
  --fx-accent: #f5a623;
  --fx-amber: #f6ad3c;
  --fx-blue: #4c7dff;
  --fx-purple: #8b6cff;
  --fx-green: #55c98b;
  --fx-red: #f26d6d;
  --fx-mono: ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace;
  --fx-sans: "SF Pro Display", -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC",
    "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
}
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; height: 100%; background: var(--fx-bg); color: var(--fx-ink); }
body {
  font: 13px/1.5 var(--fx-sans);
  overflow: hidden;
  -webkit-font-smoothing: antialiased;
}
#flowx-root { height: 100vh; width: 100vw; }
button, input, textarea, select { font: inherit; color: inherit; }
button { cursor: pointer; }
::-webkit-scrollbar { width: 10px; height: 10px; }
::-webkit-scrollbar-track { background: transparent; }
::-webkit-scrollbar-thumb { background: #282b35; border-radius: 8px; border: 2px solid var(--fx-panel); }
.fx-shell { height: 100%; width: 100%; display: flex; flex-direction: row; min-height: 0; }
.fx-shell-main { flex: 1; min-height: 0; display: flex; min-width: 0; }
.fx-shell-nav {
  width: 288px; flex: 0 0 288px; min-height: 0; display: flex; flex-direction: column;
  gap: 4px; padding: 17px 11px 14px; background: #0b0c10; border-right: 1px solid #1b1d24;
}
.fx-nav-brand {
  padding: 0 10px 13px; font-weight: 700; font-size: 15px; line-height: 24px; letter-spacing: 0.01em;
}
.fx-nav-list { min-height: 0; overflow: auto; display: flex; flex-direction: column; gap: 4px; }
.fx-nav-item {
  flex: none; width: 100%; display: flex; align-items: center; gap: 10px; padding: 9px 10px;
  border: 1px solid transparent; border-radius: 9px; background: transparent;
  color: #8d93a3; text-align: left; font-size: 12.5px; font-weight: 600; cursor: pointer;
  transition: background .15s, border-color .15s, color .15s;
}
.fx-nav-item:hover { background: #14161b; color: #d7dbe6; }
.fx-nav-item.active { background: #191b21; border-color: #2b2e39; color: #f1f3f8; box-shadow: inset 2px 0 0 #f5a623; }
.fx-nav-item-icon { width: 18px; text-align: center; font-size: 15px; color: #7d8496; }
.fx-nav-item.active .fx-nav-item-icon { color: #f5b24a; }
.fx-nav-item-label { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.fx-nav-item-icon { display: grid; place-items: center; }
.fx-nav-chevron { margin-left: auto; display: flex; }
.fx-nav-item[aria-expanded="true"] .fx-nav-chevron { transform: rotate(90deg); }
.fx-nav-children { min-height: 84px; max-height: 50vh; display: flex; }
.fx-nav-children[hidden] { display: none; }
.fx-nav-children:empty { display: none; }
.fx-workflow-tree { width: 100%; min-width: 0; overflow-y: auto; margin: 2px 0 6px 19px; padding-left: 8px; border-left: 1px solid #30323b; }
.fx-workflow-row, .fx-workflow-new {
  border: 0; background: transparent; width: 100%; align-items: center;
  border-radius: 8px; color: #c2c6d0; text-align: left;
}
.fx-workflow-item { position: relative; margin-bottom: 3px; }
.fx-workflow-row {
  display: grid; grid-template-columns: 16px minmax(0, 1fr) 22px;
  gap: 4px 9px; padding: 10px 9px;
}
.fx-workflow-name { white-space: nowrap; text-overflow: ellipsis; overflow: hidden; font-size: 13px; font-weight: 550; }
.fx-workflow-row > svg { color: #9299aa; }
:where(.fx-workflow-item):hover .fx-workflow-row, .fx-workflow-new:hover { background: #191b21; color: #eceef4; }
.fx-workflow-row[aria-current] { background: #302619; color: #ffc161; }
.fx-workflow-row[aria-current] > svg { color: inherit; }
.fx-workflow-more {
  position: absolute; top: 6px; right: 5px; display: grid; place-items: center;
  padding: 4px; border: 0; border-radius: 6px; background: transparent; color: #9299aa;
}
.fx-workflow-more svg { stroke-width: 3; }
.fx-workflow-more:hover, .fx-workflow-more[aria-expanded="true"] { background: #ffffff14; color: var(--fx-ink); }
.fx-workflow-menu {
  position: fixed; z-index: 90; width: 168px; max-height: calc(100vh - 16px); overflow: auto;
  padding: 5px; border: 1px solid var(--fx-border-strong); border-radius: 11px;
  background: var(--fx-card); box-shadow: 0 10px 30px #0008;
}
.fx-workflow-menu button {
  display: flex; align-items: center; gap: 10px; padding: 9px 11px; width: 100%;
  border: 0; border-radius: 7px; background: transparent; color: var(--fx-ink);
}
.fx-workflow-menu button:is(:hover, :focus-visible) { background: #ffffff0e; }
.fx-workflow-menu [data-action="delete-workflow"] { color: #ff9292; }
.fx-workflow-menu [data-action="delete-workflow"]:hover { background: #f26d6d14; }
.fx-workflow-new {
  display: flex; gap: 9px; padding: 8px 9px; font-size: 12px; font-weight: 550; color: #b3b8c7;
  border: 1px solid #272a33; background: #131419; margin-bottom: 6px; position: sticky; top: 0; z-index: 1;
}
.fx-workflow-new:hover { color: var(--fx-amber); border-color: #51402a; }
.fx-workflow-status {
  grid-column: 2 / -1; display: flex; align-items: center; flex-wrap: wrap; gap: 3px 9px;
  font-size: 11px; font-variant-numeric: tabular-nums; color: #949aa9;
}
.fx-workflow-status span { display: inline-flex; align-items: center; gap: 5px; }
.fx-workflow-status span::before { content: ''; width: 5px; height: 5px; border-radius: 50%; background: currentColor; }
.fx-workflow-status .is-enabled { color: #6fd69f; }
.fx-workflow-status .is-running { color: #89b5ff; }
.fx-workflow-status .is-waiting { color: #ffbe5c; }
.fx-workflow-status time { white-space: nowrap; }
.fx-empty { color: var(--fx-muted); padding: 40px 0; text-align: center; }
.fx-error {
  margin: 12px 0; padding: 12px 14px; border: 1px solid #6e3636;
  background: #241516; color: #ffb4b4; border-radius: 10px;
  font-family: var(--fx-mono); font-size: 12px; white-space: pre-wrap; overflow: auto;
}
.fx-muted { color: var(--fx-muted); }
.fx-small { font-size: 11.5px; }
.fx-mono { font-family: var(--fx-mono); }

/* ---------- editor layout ---------- */
.fx-editor { height: 100%; width: 100%; display: flex; flex-direction: column; min-height: 0; background: var(--fx-bg); }
.fx-topbar {
  height: 58px; flex: 0 0 58px; display: flex; align-items: center; gap: 16px;
  padding: 0 18px; background: #0c0d10; border-bottom: 1px solid #1c1e24;
}
.fx-top-divider { width: 1px; height: 22px; background: #24262e; }
.fx-editor-actions { justify-content: flex-end; position: relative; z-index: 30; }
.fx-workflow-title {
  display: flex; gap: 7px; align-items: center; min-width: 0; max-width: 100%;
  margin-right: auto; padding: 6px 9px; margin-left: -9px; color: #838997; border-radius: 8px;
  cursor: text; border: 1px solid transparent;
}
.fx-workflow-title input {
  field-sizing: content; min-width: 0; border: 0; padding: 0; background: transparent; outline: none;
  text-overflow: ellipsis; color: var(--fx-ink); font-size: 15px; font-weight: 600;
}
.fx-workflow-title svg { flex: none; }
.fx-workflow-title:hover { background: #1a1b21; color: #c6cad4; }
.fx-workflow-title:focus-within { background: #17181e; border-color: #c28a37; color: var(--fx-amber); }
.fx-workflow-title:focus-within input { min-width: min(180px, calc(100% - 24px)); }
.fx-save-status { font-size: 12px; color: var(--fx-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.fx-save-status:empty { display: none; }
.fx-save-status.error { color: var(--fx-amber); }
.fx-editor-actions [data-run-slot] { position: absolute; inset: 100% 0 auto; }
.fx-editor-actions [aria-expanded="true"] { color: var(--fx-amber); background: #282218; }
.fx-trigger-switch {
  display: inline-flex; align-items: center; gap: 8px; white-space: nowrap; font-size: 12px;
  color: #b1b6c3; background: transparent; border: none; padding: 8px 7px;
}
.fx-switch-track { width: 30px; height: 17px; padding: 3px; border-radius: 10px; background: #535764; }
.fx-switch-track::before {
  content: ''; display: block; width: 11px; height: 11px; background: white; border-radius: 50%;
  transition: transform .15s;
}
.fx-trigger-switch[aria-checked="true"] .fx-switch-track { background: #3cb87d; }
.fx-trigger-switch[aria-checked="true"] .fx-switch-track::before { transform: translateX(13px); }
.fx-wf-meta { color: var(--fx-faint); font-size: 11px; font-family: var(--fx-mono); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.fx-top-spacer { flex: 1; }
.fx-top-actions { display: flex; align-items: center; gap: 9px; }
.fx-btn {
  border: 1px solid var(--fx-border-strong); background: #17181e; color: var(--fx-ink);
  border-radius: 9px; padding: 8px 13px; font-size: 12.5px; font-weight: 550;
  display: inline-flex; align-items: center; gap: 6px; transition: background .15s, border-color .15s, opacity .15s;
  white-space: nowrap;
}
.fx-btn:hover { background: #1e2028; border-color: #454a5b; }
.fx-btn:disabled { opacity: .45; cursor: default; }
.fx-btn-primary { background: linear-gradient(180deg, #f7b545, #eb9b25); border-color: #e9a02e; color: #221601; font-weight: 700; }
.fx-btn-primary:hover { background: linear-gradient(180deg, #ffc35a, #f4a632); border-color: #f4ad3b; }
.fx-btn-ghost { background: transparent; border-color: transparent; color: var(--fx-muted); padding: 7px 8px; }
.fx-btn-ghost:hover { background: #1b1d24; border-color: transparent; color: var(--fx-ink); }
.fx-btn-danger { color: #ff9b9b; border-color: #5a2e2e; background: #1e1416; }
.fx-btn-danger:hover { background: #2b191b; border-color: #7d3e3e; }
.fx-btn-sm { padding: 6px 10px; font-size: 11.5px; border-radius: 8px; }

.fx-main { position: relative; flex: 1; min-height: 0; display: flex; min-width: 0; }
.fx-canvas-wrap { position: relative; flex: 1; min-width: 0; min-height: 0; background: var(--fx-canvas); overflow: hidden; }
.fx-canvas {
  position: absolute; inset: 0; overflow: hidden; cursor: grab;
  background: #101012;
}
.fx-canvas.panning { cursor: grabbing; }
.fx-grid {
  position: absolute; inset: 0; pointer-events: none;
  background-image: radial-gradient(circle, #323237 1.1px, transparent 1.2px);
  background-size: 22px 22px;
}
.fx-world { position: absolute; left: 0; top: 0; width: 4000px; height: 2400px; transform-origin: 0 0; }
.fx-edges { position: absolute; left: 0; top: 0; width: 4000px; height: 2400px; overflow: visible; pointer-events: none; }
.fx-edge-line, .fx-edge-temp { fill: none; stroke-width: 4.2; stroke-linecap: round; vector-effect: non-scaling-stroke; pointer-events: none; }
.fx-edge-hit { fill: none; stroke: transparent; stroke-width: 16; vector-effect: non-scaling-stroke; pointer-events: stroke; cursor: pointer; }
.fx-preview-layer { z-index: 12; }


.fx-node {
  position: absolute; width: 264px; min-height: 86px; padding: 14px 16px 13px;
  background: #1c1c21; border: 1px solid #383942; border-radius: 15px;
  box-shadow: 0 8px 24px #0004; cursor: grab; user-select: none;
  z-index: 2; transition: border-color .15s, box-shadow .15s;
}
:where(.fx-editor:not(.is-connecting)) .fx-node:hover { border-color: #52535d; }
.fx-node.selected { border-color: #aa97ff; box-shadow: 0 0 0 3px #9876ff42; }
.fx-node.dragging { cursor: grabbing; z-index: 10; box-shadow: 0 22px 50px #0009; }
.fx-node.trigger-node { width: 226px; min-height: 72px; padding: 13px 15px; }
.fx-node.invalid { border-color: #ff999e; box-shadow: 0 0 0 1px #ff626d55, 0 8px 24px #0004; }
.fx-node.invalid.selected { box-shadow: 0 0 0 4px #ff626d36; }
.fx-node-errors { margin-top: 12px; padding: 6px 10px; background: #47262b; color: #ff999e; border-radius: 9px; }
.fx-node-errors > div { display: flex; gap: 6px; align-items: center; padding: 4px 0; font-size: 13px; overflow-wrap: anywhere; }
.fx-node-errors svg { flex: none; }
.fx-node.control-node { padding-right: 50px; }
.fx-port-label {
  position: absolute; right: 14px; transform: translateY(-50%); font-size: 9.5px; color: #8d93a3;
  pointer-events: none; white-space: nowrap; letter-spacing: .02em; z-index: 3;
}
.fx-node-head { display: flex; align-items: center; gap: 10px; min-width: 0; }
.fx-node-icon {
  width: 34px; height: 34px; flex: 0 0 34px; border-radius: 10px; display: flex; align-items: center; justify-content: center;
  font-size: 16px; font-weight: 700;
}
.fx-node-heading { min-width: 0; flex: 1; }
.fx-node-title { font-size: 15px; font-weight: 650; color: #f3f4f8; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; letter-spacing: .005em; }
.fx-node-type { margin-top: 2px; font-size: 11px; color: #9999a5; font-family: var(--fx-mono); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.fx-node-origin { margin-top: 6px; }
.fx-origin { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; font-family: var(--fx-mono); font-size: 9.5px; line-height: 1.35; min-width: 0; }
.fx-origin-kind { white-space: nowrap; letter-spacing: .01em; }
.fx-origin-kind.builtin { color: #7fdba6; }
.fx-origin-kind.plugin { color: #c4a5ff; }
.fx-origin-plugin { color: #878da0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 100%; }
.fx-node-tag {
  font-size: 9.5px; padding: 1px 6px; border-radius: 999px; border: 1px solid #3a3d49; color: #aeb3c2;
  white-space: nowrap; flex: 0 0 auto;
}
.fx-node-tag.trigger { border-color: #5b4524; color: #f1b85d; background: rgba(245, 166, 35, 0.08); }
.fx-node-desc { margin-top: 9px; font-size: 12px; line-height: 1.5; color: #c6c5d0; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.fx-node-config {
  margin-top: 10px; padding: 7px 9px; background: rgba(7, 8, 10, 0.48); border: 1px solid #252831;
  border-radius: 8px; font-family: var(--fx-mono); font-size: 10px; color: #9aa1b3;
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.fx-port {
  position: absolute; top: 50%; width: 15px; height: 15px; margin-top: -7.5px;
  z-index: 4; cursor: crosshair; touch-action: none; transform: scale(var(--port-scale, 1));
  display: grid; place-items: center;
}
.fx-port.in { left: -8px; }
.fx-port.out { right: -8px; }
.fx-port::before {
  content: ''; width: 11px; height: 11px; box-sizing: border-box;
  border-radius: 50%; border: 2px solid currentColor; background: #17171a;
  transition: width .12s, height .12s, box-shadow .12s;
}
.fx-port:not(.connected)::before { border-color: #ffc451; }
.fx-port.connected::before { width: 9px; height: 9px; }
.fx-port.highlight::before { box-shadow: 0 0 0 4px #b9abff55; }
.fx-port.in.available::before { border-color: #65dfbb; box-shadow: 0 0 0 3px #65dfbb30; }
:where(.fx-editor:not(.is-connecting)) .fx-port:hover::before,
.fx-port.connecting::before, .fx-port.in.snap-target::before {
  width: 15px; height: 15px; box-shadow: 0 0 0 4px #b9abff55;
}
.fx-port.in.snap-target::before { border-color: #85ffda; box-shadow: 0 0 0 6px #65dfbb59, 0 0 16px #65dfbb99; }
.fx-editor.is-connecting .fx-node:has(.snap-target) { z-index: 11; }
.fx-next-step {
  position: absolute; z-index: 5; left: 100%; margin: -11px 0 0 -11px;
  width: 22px; height: 22px; padding: 0; border-radius: 50%; display: grid; place-items: center;
  background: #302a42; border: 1px solid #aa97ff; color: #d4caff; font-size: 16px; line-height: 1;
  transform: scale(var(--port-scale, 1)) translateX(23px);
}
.fx-next-step.connected {
  transform: scale(var(--port-scale, 1));
  opacity: 0; pointer-events: none;
}
.fx-next-step.connected:is(.visible, :focus-visible) { opacity: 1; pointer-events: auto; }
.fx-next-step:hover, .fx-next-step:focus-visible { background: #7351c6; color: white; }
.fx-editor.is-connecting .fx-next-step { visibility: hidden; }
.fx-step-picker {
  width: min(440px, 92vw); padding: 20px; max-height: min(640px, 85vh);
  background: #1c1c21; color: #f2f2f5; border: 1px solid #383942; border-radius: 18px;
  box-shadow: 0 24px 80px #0009;
}
.fx-step-picker[open] { display: flex; flex-direction: column; gap: 12px; }
.fx-step-picker::backdrop { background: #06060a90; }
.fx-step-picker .fx-side-title-row { justify-content: space-between; }
.fx-step-source { color: #cabdff; font-size: 13px; overflow-wrap: anywhere; }
.fx-step-notice { padding: 9px 12px; background: #302a42; color: #d4caff; border-radius: 8px; font-size: 12px; }
.fx-step-options { overflow: auto; min-height: 0; }
.fx-step-option {
  display: flex; width: 100%; align-items: center; gap: 12px; text-align: left;
  padding: 10px; background: transparent; border: 0; border-radius: 10px;
}
.fx-step-option:hover, .fx-step-option:focus-visible { background: #302a42; }
.fx-step-type { font: 11px var(--fx-mono); color: #aaa7bc; overflow-wrap: anywhere; max-width: 40%; }

/* ---------- canvas overlays ---------- */
.fx-zoom-bar {
  position: absolute; left: 20px; bottom: 20px; display: flex; align-items: center; gap: 3px;
  padding: 5px; border-radius: 12px; background: rgba(19, 20, 25, 0.9); border: 1px solid #2c2f39;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.35); backdrop-filter: blur(10px); z-index: 20;
}
.fx-zoom-value { min-width: 44px; text-align: center; font-size: 11.5px; color: #c6cad4; font-family: var(--fx-mono); }
.fx-icon-btn {
  width: 31px; height: 31px; border-radius: 8px; border: 1px solid transparent; background: transparent;
  color: #aeb3c1; display: inline-flex; align-items: center; justify-content: center; font-size: 15px;
}
.fx-icon-btn:hover { background: #242630; color: #fff; }
.fx-zoom-sep { width: 1px; height: 18px; background: #2b2e38; margin: 0 3px; }

.fx-zoom-bar .fx-btn { margin-left: 2px; }
.fx-zoom-bar { max-width: calc(100% - 24px); flex-wrap: wrap; }
.fx-canvas-wrap:not(.fx-history-canvas-wrap) .fx-zoom-bar { left: 50%; transform: translateX(-50%); width: max-content; }
.fx-history-canvas-wrap:has(.fx-playbar) .fx-zoom-bar { bottom: 94px; }

.fx-runpanel {
  position: absolute; right: 16px; top: 6px; width: min(430px, calc(100% - 32px)); max-height: min(68vh, 560px);
  display: flex; flex-direction: column; background: rgba(19, 20, 25, 0.96); border: 1px solid #2d303a;
  border-radius: 14px; box-shadow: 0 18px 48px rgba(0, 0, 0, 0.55); backdrop-filter: blur(12px); z-index: 22; overflow: hidden;
}
.fx-run-list { flex: none; max-height: min(22vh, 180px); padding: 5px; overflow: auto; border-bottom: 1px solid var(--fx-border); }
.fx-run-row {
  width: 100%; display: flex; align-items: center; gap: 9px; background: transparent; border: none;
  text-align: left; font-size: 12px; padding: 8px; border-radius: 7px; color: #cbd0dc;
}
.fx-run-row:hover { background: #252732; }
.fx-run-source { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.fx-run-row time { margin-left: auto; white-space: nowrap; color: #969aaa; font: 11px var(--fx-mono); }
.fx-run-head { display: flex; align-items: center; gap: 8px; padding: 9px 12px; border-bottom: 1px solid #252731; background: rgba(24, 25, 31, 0.8); }
.fx-run-head-title { font-size: 11.5px; font-weight: 650; color: #d9dce5; display: flex; align-items: center; gap: 7px; min-width: 0; }
.fx-run-head-spacer { flex: 1; }
.fx-run-body { overflow: auto; padding: 11px 13px 13px; display: flex; flex-direction: column; gap: 9px; }
.fx-run-body > * { flex: 0 0 auto; }
.fx-run-output { margin: 0; padding: 8px 10px; border-radius: 8px; background: #0c0d11; border: 1px solid #242731; font-family: var(--fx-mono); font-size: 11px; color: #cdd2de; white-space: pre-wrap; word-break: break-word; max-height: 150px; overflow: auto; }
.fx-run-events { display: flex; flex-direction: column; gap: 4px; max-height: 170px; overflow: auto; }
.fx-run-event { display: flex; align-items: baseline; gap: 7px; font-size: 11px; color: #9ca2b3; min-width: 0; }
.fx-run-event .fx-run-event-type { font-family: var(--fx-mono); font-size: 10px; color: #7c8294; flex: 0 0 auto; }
.fx-run-event .fx-run-event-text { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.fx-run-event.err .fx-run-event-text { color: #ff9b9b; }
.fx-run-empty { color: var(--fx-faint); font-size: 11.5px; padding: 5px 1px; }
.fx-run-meta { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; font-size: 11px; color: var(--fx-faint); }
.fx-run-meta code { font-family: var(--fx-mono); font-size: 10.5px; color: #9da3b5; }
.fx-run-actions { display: flex; gap: 7px; flex-wrap: wrap; align-items: center; }
.fx-run-wait { padding: 9px 10px; border: 1px solid #6a5123; border-radius: 9px; background: #211c12; display: flex; flex-direction: column; gap: 7px; }
.fx-run-wait pre { margin: 0; max-height: 100px; overflow: auto; font-size: 10.5px; white-space: pre-wrap; }
.fx-run-input { width: 100%; min-height: 54px; resize: vertical; background: #0e0f13; border: 1px solid #2c2f39; border-radius: 8px; padding: 7px 9px; font-family: var(--fx-mono); font-size: 11px; color: #cfd3de; outline: none; }
.fx-run-input:focus { border-color: #555b70; }

.fx-badge { display: inline-flex; align-items: center; gap: 4px; padding: 1px 7px; border-radius: 999px; font-size: 10px; font-weight: 600; line-height: 18px; background: #252832; color: #a9afc0; white-space: nowrap; }
.fx-badge.completed { background: rgba(85, 201, 139, .13); color: #7fdba6; }
.fx-badge.failed, .fx-badge.cancelled { background: rgba(242, 109, 109, .13); color: #ff9b9b; }
.fx-badge.waiting, .fx-badge.interrupted { background: rgba(245, 166, 35, .14); color: #f3bd61; }
.fx-badge.running { background: rgba(76, 125, 255, .16); color: #8eabff; }

.fx-toast {
  position: absolute; left: 50%; top: 16px; transform: translateX(-50%); z-index: 60;
  padding: 9px 15px; border-radius: 10px; background: #20222b; border: 1px solid #3a3e4d; color: #eef0f6;
  font-size: 12px; box-shadow: 0 12px 34px rgba(0, 0, 0, 0.5); max-width: min(600px, 80%); text-align: center;
  animation: fx-toast-in .18s ease-out;
}
.fx-toast.error { border-color: #7d3e3e; background: #2a1719; color: #ffc1c1; }
.fx-toast.success { border-color: #2f5e47; background: #14231c; color: #a5e8c4; }
@keyframes fx-toast-in { from { opacity: 0; transform: translate(-50%, -6px); } to { opacity: 1; transform: translate(-50%, 0); } }

.fx-empty-canvas {
  position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center;
  gap: 10px; text-align: center; padding: 30px; z-index: 5; pointer-events: none;
}
.fx-empty-canvas > * { pointer-events: auto; }
.fx-empty-icon { font-size: 28px; opacity: .8; }
.fx-empty-title { font-size: 15px; font-weight: 650; color: #dfe2eb; }
.fx-empty-text { color: var(--fx-muted); font-size: 12px; max-width: 420px; line-height: 1.7; }

.fx-error-banner {
  position: absolute; left: 50%; top: 14px; transform: translateX(-50%); z-index: 50;
  max-width: min(680px, 84%); padding: 10px 14px; border-radius: 10px;
  border: 1px solid #7d3e3e; background: rgba(42, 23, 25, 0.96); color: #ffc1c1; font-size: 12px;
  white-space: pre-wrap; line-height: 1.5;
}

/* ---------- sidebar ---------- */
.fx-sidebar {
  width: 432px; flex: 0 0 432px; min-height: 0; background: #111216; border-left: 1px solid #20222a;
  display: flex; flex-direction: column; min-width: 0;
}
.fx-edge-panel-left {
  position: absolute; inset: 0 auto 0 0; z-index: 25; max-width: 48%;
  border-left: none; border-right: 1px solid #20222a;
}
.fx-editor-panel .fx-sidebar-inner { display: flex; flex-direction: column; min-height: 0; height: 100%; }
.fx-panel-close { margin-left: auto; }
.fx-side-head { padding: 22px 22px 14px; flex: 0 0 auto; }
.fx-side-title-row { display: flex; align-items: baseline; gap: 8px; }
.fx-side-title { font-size: 15px; font-weight: 700; color: #f0f1f5; margin: 0; letter-spacing: .01em; }
.fx-side-count { color: var(--fx-faint); font-size: 11.5px; font-family: var(--fx-mono); }
.fx-side-hint { margin: 8px 0 14px; color: #7d8290; font-size: 11.5px; line-height: 1.65; }
.fx-search {
  width: 100%; height: 42px; background: #17181e; border: 1px solid #262934; border-radius: 11px;
  padding: 0 13px; color: var(--fx-ink); font-size: 12.5px; outline: none;
}
.fx-search::placeholder { color: #646978; }
.fx-search:focus { border-color: #4a4f62; background: #1a1b22; }
.fx-side-scroll { overflow: auto; padding: 4px 16px 26px; display: flex; flex-direction: column; gap: 9px; min-height: 0; flex: 1; }
.fx-group-label { margin: 13px 6px 3px; font-size: 10px; font-weight: 700; letter-spacing: .12em; text-transform: uppercase; color: #666b7a; }
.fx-group-label:first-child { margin-top: 4px; }
.fx-palette-card {
  display: flex; align-items: flex-start; gap: 12px; padding: 13px 13px 13px 14px;
  border: 1px solid #252731; border-radius: 14px; background: linear-gradient(180deg, #1a1b21 0%, #16171c 100%);
  transition: border-color .15s, background .15s, transform .15s; cursor: default;
}
.fx-palette-card:hover { border-color: #3b3f4e; background: linear-gradient(180deg, #1e1f27 0%, #191a20 100%); }
.fx-palette-icon { width: 38px; height: 38px; flex: 0 0 38px; border-radius: 11px; display: flex; align-items: center; justify-content: center; font-size: 18px; }
.fx-palette-body { flex: 1; min-width: 0; }
.fx-palette-head { display: flex; align-items: center; gap: 7px; flex-wrap: wrap; }
.fx-palette-title { font-size: 13px; font-weight: 650; color: #f0f1f6; }
.fx-palette-kind { font-size: 9.5px; padding: 1px 6px; border-radius: 999px; color: #a3a8b8; border: 1px solid #3a3e4c; white-space: nowrap; }
.fx-palette-kind.trigger { color: #f1b85d; border-color: #5a4524; background: rgba(245, 166, 35, .07); }
.fx-palette-origin { margin-top: 4px; }
.fx-palette-origin .fx-origin-plugin { color: #969cad; }
.fx-palette-desc { margin-top: 5px; font-size: 11px; line-height: 1.55; color: #8e93a2; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.fx-palette-add {
  width: 29px; height: 29px; flex: 0 0 29px; border-radius: 9px; border: 1px solid #343846; background: #21232b;
  color: #d5d9e5; font-size: 18px; line-height: 1; display: inline-flex; align-items: center; justify-content: center; margin-top: 4px;
}
.fx-palette-add:hover { background: #2d2f3a; border-color: #4b5064; color: #fff; }
.fx-palette-empty { color: var(--fx-faint); text-align: center; padding: 34px 10px; font-size: 12px; }

.fx-inspector { display: flex; flex-direction: column; gap: 13px; padding-top: 8px; }
.fx-back-btn { align-self: flex-start; margin: 2px 0 2px; }
.fx-inspector-head { display: flex; align-items: center; gap: 11px; padding: 2px 4px 2px 2px; }
.fx-inspector-icon { width: 38px; height: 38px; flex: 0 0 38px; border-radius: 11px; display: flex; align-items: center; justify-content: center; font-size: 18px; }
.fx-inspector-title-row { display: flex; align-items: center; gap: 7px; min-width: 0; }
.fx-inspector-title { font-size: 14px; font-weight: 650; color: #f1f2f6; word-break: break-word; }
.fx-inspector-title-row .fx-inspector-title { min-width: 0; }
.fx-help-btn {
  width: 18px; height: 18px; flex: 0 0 18px; padding: 0; border-radius: 50%; border: 1px solid #3a3e4c;
  background: #181a21; color: #8f95a8; font-family: var(--fx-mono); font-size: 11px; line-height: 1;
  display: inline-flex; align-items: center; justify-content: center; cursor: pointer; transition: all .15s;
}
.fx-help-btn:hover, .fx-help-btn.active { border-color: #7a6a45; color: #f5b24a; background: #241e13; }
.fx-help-popover {
  padding: 10px 11px; border-radius: 9px; background: #17181e; border: 1px solid #2c2f3b;
  color: #9aa0b0; font-size: 11px; line-height: 1.65; display: flex; flex-direction: column; gap: 6px;
}
.fx-help-desc { color: #c3c8d5; }
.fx-help-text { color: #9399aa; }
.fx-inspector-type { font-family: var(--fx-mono); font-size: 10.5px; color: var(--fx-faint); margin-top: 2px; }
.fx-inspector-origin { margin-top: 5px; }
.fx-inspector-origin .fx-origin-plugin { color: #a2a8b9; }
.fx-inspector-note { padding: 9px 11px; border-radius: 9px; background: #17181e; border: 1px solid #252832; color: #8e93a2; font-size: 11px; line-height: 1.6; }
.fx-fields { display: flex; flex-direction: column; gap: 12px; }
.fx-field { display: flex; flex-direction: column; gap: 5px; }
.fx-field-label { display: flex; align-items: baseline; gap: 6px; font-size: 11.5px; color: #bfc4d2; font-weight: 550; }
.fx-field-req { color: var(--fx-amber); }
.fx-field-desc { font-size: 10.5px; line-height: 1.5; color: #6e7382; }
.fx-input, .fx-textarea {
  width: 100%; background: #0d0e12; border: 1px solid #2a2d38; border-radius: 9px; color: #e5e8f0;
  padding: 8px 10px; font-size: 12px; outline: none; transition: border-color .15s;
}
.fx-input:focus, .fx-textarea:focus { border-color: #555b70; }
select:is(.fx-input, .fx-play-speed) {
  appearance: none; padding-right: 34px; text-overflow: ellipsis;
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 12 12'%3E%3Cpath d='M2 4l4 4 4-4' fill='none' stroke='%23c2c6d0' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E");
  background-repeat: no-repeat; background-position: right 11px center;
}
@media (forced-colors: active) {
  select:is(.fx-input, .fx-play-speed) { appearance: auto; background-image: none; padding-right: 10px; }
}
.fx-textarea { min-height: 74px; resize: vertical; font-family: var(--fx-mono); font-size: 11px; line-height: 1.55; }
.fx-textarea.invalid { border-color: #8a4242; }
.fx-field-error { color: #ff9b9b; font-size: 10.5px; }
.fx-schedule-tabs, .fx-schedule-days, .fx-schedule-row {
  display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px;
}
.fx-schedule-tabs { padding: 3px; gap: 3px; background: #0b0c10; border: 1px solid var(--fx-border); border-radius: 10px; }
.fx-schedule-days { grid-template-columns: repeat(7, minmax(0, 1fr)); gap: 5px; }
.fx-schedule-tabs button, .fx-schedule-days button {
  padding: 6px 0; color: #a3a9ba; background: transparent; border: 1px solid transparent;
  border-radius: 7px; font-size: 12px; font-weight: 550;
}
.fx-schedule-days button { background: #0d0e12; border-color: #2a2d38; }
.fx-schedule-tabs button:hover, .fx-schedule-days button:hover { color: #fff; background: #1d1f26; }
.fx-schedule-tabs button[aria-selected="true"], .fx-schedule-days button[aria-pressed="true"] {
  color: var(--fx-amber); border-color: #574325; background: #302619;
}
.fx-schedule-days [aria-disabled="true"] { cursor: default; }
.fx-schedule-panel:not([hidden]), .fx-schedule-details { display: grid; gap: 10px; min-width: 0; }
.fx-schedule-panel { padding-top: 5px; overflow-wrap: anywhere; }
.fx-schedule-panel .fx-input { min-width: 0; min-height: 36px; }
.fx-check { display: inline-flex; align-items: center; gap: 7px; font-size: 12px; color: #cdd1dd; }
.fx-check input { accent-color: var(--fx-amber); }
.fx-inspector-actions { display: flex; gap: 8px; margin-top: 8px; flex-wrap: wrap; }
.fx-kv { display: grid; grid-template-columns: 72px minmax(0, 1fr); gap: 6px 9px; font-size: 11.5px; }
.fx-kv dt { color: var(--fx-faint); }
.fx-kv dd { margin: 0; color: #c7cbd7; word-break: break-all; font-family: var(--fx-mono); font-size: 11px; }

/* ---------- run history on the workflow canvas ---------- */
.fx-active-run { display: contents; }
.fx-history-topbar .fx-top-actions { flex: none; margin-left: auto; }
.fx-history-title { min-width: 0; display: flex; align-items: center; gap: 8px; white-space: nowrap; font-weight: 700; font-size: 13px; color: #f0f2f6; }
.fx-history-title .fx-wf-meta { color: #73798a; font-weight: 400; }
.fx-history-browse { min-width: max-content; }
.fx-history-browse span { padding-left: 8px; margin-left: 3px; border-left: 1px solid var(--fx-border-strong); color: #b1b6c3; font: 11px var(--fx-mono); }

/* ---------- execution history query ---------- */
.fx-run-picker {
  width: min(720px, 95vw); height: min(688px, 91vh); max-height: 95vh;
  padding: 0; background: var(--fx-panel); color: var(--fx-ink); border: 1px solid #373944;
  border-radius: 16px; box-shadow: 0 24px 80px #000a;
}
.fx-run-picker[open] { display: flex; flex-direction: column; }
.fx-run-picker::backdrop { background: #050608a8; }
.fx-picker-head, .fx-run-search, .fx-run-filter, .fx-run-pages {
  display: flex; align-items: center; flex: none; padding: 0 20px; gap: 8px;
}
.fx-picker-head { padding-block: 14px; gap: 12px; }
.fx-picker-head h2 { margin: 0; font-size: 16px; white-space: nowrap; }
.fx-picker-head .fx-run-source { color: var(--fx-muted); }
.fx-picker-head button { margin-left: auto; flex: none; }
.fx-run-search { margin-bottom: 10px; }
.fx-run-search input { min-width: 0; }
.fx-run-search .fx-btn { padding: 7px 14px; font-size: 12px; }
.fx-run-filter { gap: 4px; margin-block: 2px; flex-wrap: wrap; font-size: 12px; }
.fx-run-filter > span { width: 64px; color: #999fae; }
.fx-run-filter button { border: 0; background: transparent; color: #bdc2ce; padding: 4px 10px; border-radius: 6px; }
.fx-run-filter button:hover, .fx-run-result:hover { color: white; background: #21232c; }
.fx-run-filter [aria-pressed="true"], .fx-run-result[aria-current] { background: #33291b; color: #ffbe5a; }
.fx-run-columns, .fx-run-result {
  display: grid; grid-template-columns: 164px 78px minmax(0, 1fr) 100px 32px; align-items: center;
  gap: 8px; padding: 0 20px; font-size: 12px; text-align: left;
}
.fx-run-columns {
  margin-top: 14px; height: 34px; flex: none; color: #a2a7b5; background: #191a20;
  border-block: 1px solid var(--fx-border);
}
.fx-run-results { flex: 1; min-height: 84px; overflow: auto; overscroll-behavior: contain; }
.fx-run-results, .fx-run-columns { scrollbar-gutter: stable; }
.fx-run-columns { overflow: hidden; }
.fx-run-result {
  width: 100%; min-height: clamp(36px, calc(9.1vh - 28px), 41px); border: 0; border-bottom: 1px solid #22242c;
  color: #d7dbe5; background: transparent; font-variant-numeric: tabular-nums;
}
.fx-run-result .fx-badge { justify-self: start; font-size: 11px; }
.fx-run-result code { font: 12px var(--fx-mono); color: #b5bbca; }
.fx-run-result > :last-child { justify-self: end; }
.fx-run-result svg { color: #888d9c; }
.fx-run-result:focus-visible { outline-offset: -2px; }
.fx-run-message { height: 100%; display: flex; align-items: center; justify-content: center; gap: 12px; color: var(--fx-muted); }
.fx-run-pages { border-top: 1px solid var(--fx-border); padding-block: 12px; color: #b1b6c3; font-size: 12px; }
.fx-run-pages [role="status"] { margin-right: auto; }
.fx-run-pages .fx-input { width: 54px; padding: 5px 4px; text-align: center; appearance: textfield; }
.fx-run-pages input::-webkit-inner-spin-button { appearance: none; }
@media (max-width: 1050px) {
  .fx-history-browse span { display: none; }
}
@media (max-width: 600px) {
  .fx-run-filter, .fx-picker-head, .fx-run-search, .fx-run-pages { padding-inline: 12px; }
  .fx-run-filter > span { width: auto; margin-right: 4px; }
  .fx-run-filter button { padding: 4px 6px; }
  .fx-run-columns { display: none; }
  .fx-run-results { margin-top: 10px; border-top: 1px solid var(--fx-border); }
  .fx-run-result { padding: 9px 12px; grid-template-columns: minmax(0, 1fr) 76px 26px; gap: 4px; }
  .fx-run-result > :last-child { grid-area: 1 / 3 / 3; }
  .fx-run-result .fx-run-source { color: #a2a7b5; }
  .fx-run-pages { gap: 5px; flex-wrap: wrap; }
}
.fx-history-canvas .fx-node.fx-history-node { cursor: pointer; }
.fx-history-node .fx-port, .fx-history-node .fx-port-label { pointer-events: none; }
.fx-history-node.fx-hstate-unexecuted { opacity: .64; }
.fx-history-node.fx-hstate-future { opacity: .4; border-style: dashed; }
.fx-history-node.fx-hstate-unmapped { opacity: .82; border-style: dashed; }
.fx-history-node.fx-hstate-entry { border-color: rgba(245, 166, 35, 0.5); }
.fx-history-node.fx-hstate-completed { border-color: rgba(85, 201, 139, 0.3); }
.fx-history-node.fx-hstate-failed { border-color: rgba(242, 109, 109, 0.7); }
.fx-history-node.fx-hstate-waiting, .fx-history-node.fx-hstate-interrupted { border-color: rgba(245, 166, 35, 0.68); }
.fx-history-node.fx-hstate-running { border-color: rgba(76, 125, 255, 0.72); }
.fx-history-node.selected { border-color: rgba(245, 166, 35, 0.78); }
.fx-history-node.current {
  border-color: rgba(245, 166, 35, 0.95);
  box-shadow: 0 0 0 2px rgba(245, 166, 35, 0.2), 0 0 36px rgba(245, 166, 35, 0.16), 0 16px 40px rgba(0, 0, 0, 0.45);
}
.fx-history-node-foot { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-top: 10px; padding-top: 8px; border-top: 1px dashed #2b2e39; }
.fx-history-node-state { display: inline-flex; align-items: center; gap: 5px; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 10.5px; font-weight: 650; color: #aab0c0; }
.fx-history-node-state::before { content: ''; width: 6px; height: 6px; flex: 0 0 6px; border-radius: 50%; background: currentColor; box-shadow: 0 0 8px currentColor; }
.fx-history-node-meta { flex: 0 0 auto; color: #717787; font-family: var(--fx-mono); font-size: 9.5px; white-space: nowrap; }
.fx-history-node-io { display: flex; flex-direction: column; gap: 4px; margin-top: 8px; }
.fx-history-io-row { display: flex; align-items: baseline; gap: 6px; min-width: 0; font-family: var(--fx-mono); font-size: 9.5px; line-height: 1.45; }
.fx-history-io-key { flex: 0 0 auto; color: #5f6574; letter-spacing: .02em; }
.fx-history-io-val { min-width: 0; color: #a8afc0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.fx-hstate-completed { color: #7fdba6; }
.fx-hstate-failed { color: #ff9b9b; }
.fx-hstate-waiting, .fx-hstate-interrupted, .fx-hstate-entry { color: #f3bd61; }
.fx-hstate-running { color: #8eabff; }
.fx-hstate-cancelled, .fx-hstate-future, .fx-hstate-unexecuted { color: #8c909c; }
.fx-hstate-unmapped { color: #c9ad79; }
.fx-edge-history-active { stroke: #f5a623; stroke-width: 2.4; opacity: .95; }
.fx-edge-history-dim { opacity: .22; }
.fx-edge-line.fx-edge-flow-edge { stroke: #ffd27a; stroke-width: 2.8; opacity: 1; }
.fx-edge-flow {
  fill: none; stroke: #ffd27a; stroke-width: 2.6; stroke-linecap: round;
  stroke-dasharray: 8 10; opacity: .95; pointer-events: none;
  animation: fx-flow-dash .65s linear infinite;
  filter: drop-shadow(0 0 3px rgba(245, 166, 35, 0.55));
}
.fx-flow-dot { fill: #fff1c9; stroke: #f5a623; stroke-width: 1; pointer-events: none; filter: drop-shadow(0 0 6px rgba(245, 166, 35, 0.95)); }
@keyframes fx-flow-dash { to { stroke-dashoffset: -36; } }
@media (prefers-reduced-motion: reduce) {
  .fx-edge-flow { animation: none; }
}
.fx-history-pill { display: inline-flex; align-items: center; padding: 2px 7px; border-radius: 999px; font-size: 10px; font-weight: 650; line-height: 1.35; white-space: nowrap; background: rgba(140, 144, 156, 0.1); }
.fx-history-pill.fx-hstate-completed { background: rgba(85, 201, 139, 0.12); }
.fx-history-pill.fx-hstate-failed { background: rgba(242, 109, 109, 0.12); }
.fx-history-pill.fx-hstate-waiting, .fx-history-pill.fx-hstate-interrupted, .fx-history-pill.fx-hstate-entry { background: rgba(245, 166, 35, 0.12); }
.fx-history-pill.fx-hstate-running { background: rgba(76, 125, 255, 0.15); }

.fx-playbar {
  position: absolute; left: 50%; bottom: 20px; transform: translateX(-50%);
  width: min(760px, calc(100% - 40px)); display: flex; flex-direction: column; gap: 7px;
  padding: 9px 11px 10px; border-radius: 14px; background: rgba(19, 20, 25, 0.95);
  border: 1px solid #303440; box-shadow: 0 14px 38px rgba(0, 0, 0, 0.5);
  backdrop-filter: blur(12px); z-index: 24;
}
.fx-playbar-row { display: flex; align-items: center; gap: 6px; min-width: 0; }
.fx-playbar .fx-icon-btn { width: 27px; height: 27px; font-size: 14px; }
.fx-play-btn { padding: 5px 11px; }
.fx-playbar-count { flex: 0 0 auto; margin-left: 5px; font-family: var(--fx-mono); font-size: 10.5px; color: #b3b9c9; white-space: nowrap; }
.fx-playbar-info { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 11px; color: #9097a9; }
.fx-play-speed { flex: 0 0 auto; height: 24px; padding: 2px 8px; border: 1px solid #2c2f39; border-radius: 7px; background-color: #0e0f13; color: #b7bdcc; font-size: 10.5px; outline: none; }
.fx-playbar-progress { height: 3px; border-radius: 999px; background: #252832; overflow: hidden; }
.fx-playbar-progress > span { display: block; height: 100%; border-radius: inherit; background: linear-gradient(90deg, #e99a26, #f6b649); transition: width .2s linear; }

.fx-history-scroll { gap: 11px; }
.fx-history-kv { grid-template-columns: 58px minmax(0, 1fr); }
.fx-history-block { display: flex; flex-direction: column; gap: 5px; }
.fx-history-block-title { display: flex; align-items: center; gap: 6px; font-size: 11px; font-weight: 650; color: #c4c9d6; }
.fx-history-error-block .fx-history-block-title { color: #ffb0b0; }
.fx-history-error-code { font-family: var(--fx-mono); font-size: 10.5px; line-height: 1.5; color: #ffb0b0; word-break: break-word; }
.fx-history-note { font-size: 10.5px; line-height: 1.6; color: #858c9d; }
.fx-danger-text { color: #ff9b9b !important; }
.fx-history-snapshot-note { padding: 8px 10px; border: 1px solid #4a3f29; border-radius: 9px; background: #1b1812; color: #c7a76b; font-size: 10.5px; line-height: 1.55; }
.fx-history-section-title { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-top: 4px; padding-top: 4px; font-size: 11.5px; font-weight: 700; color: #d0d5e1; }
.fx-history-timeline { display: flex; flex-direction: column; gap: 5px; }
.fx-history-step {
  width: 100%; display: flex; align-items: flex-start; gap: 8px; padding: 8px 9px;
  text-align: left; color: inherit; background: #15161b; border: 1px solid #262934; border-radius: 10px;
  cursor: pointer; transition: border-color .15s, background .15s, opacity .15s;
}
.fx-history-step:hover:not(:disabled) { border-color: #3c4151; background: #1a1c24; }
.fx-history-step.selected { border-color: rgba(245, 166, 35, 0.62); background: #1d1a13; box-shadow: inset 0 0 0 1px rgba(245, 166, 35, 0.12); }
.fx-history-step.pending { opacity: .36; cursor: default; }
.fx-history-step-index { flex: 0 0 28px; padding-top: 1px; font-family: var(--fx-mono); font-size: 9.5px; color: #656b7a; }
.fx-history-step-dot { flex: 0 0 7px; width: 7px; height: 7px; margin-top: 5px; border-radius: 50%; background: #6a7182; }
.fx-history-step-dot.completed, .fx-history-attempt-dot.completed { background: #55c98b; }
.fx-history-step-dot.failed, .fx-history-attempt-dot.failed { background: #f26d6d; }
.fx-history-step-dot.waiting, .fx-history-step-dot.interrupted, .fx-history-attempt-dot.waiting, .fx-history-attempt-dot.interrupted { background: #f5a623; }
.fx-history-step-dot.running, .fx-history-attempt-dot.running { background: #4c7dff; }
.fx-history-step-main { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 3px; }
.fx-history-step-title { display: flex; align-items: center; flex-wrap: wrap; gap: 5px; font-size: 11.5px; font-weight: 650; color: #e4e7ef; }
.fx-history-step-type { font-family: var(--fx-mono); font-size: 9px; font-weight: 400; color: #666c7c; }
.fx-history-step-sub { font-size: 10px; line-height: 1.45; color: #838a9b; }
.fx-history-step-preview { font-family: var(--fx-mono); font-size: 9.5px; line-height: 1.45; color: #9aa1b2; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.fx-history-step .fx-badge { font-size: 9px; line-height: 16px; padding: 1px 6px; }
.fx-history-legend { padding-top: 4px; font-size: 10.5px; line-height: 1.6; color: #707687; }
.fx-history-step-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 7px; }
.fx-history-loop-context { display: flex; flex-wrap: wrap; align-items: baseline; gap: 6px; padding: 7px 9px; border: 1px solid #2a2d38; border-radius: 8px; background: #15161b; font-family: var(--fx-mono); font-size: 10px; color: #aeb5c6; }
.fx-history-prev { width: 100%; display: flex; align-items: center; gap: 8px; padding: 9px 10px; text-align: left; color: inherit; background: #14151a; border: 1px solid #2b2f3a; border-radius: 10px; cursor: pointer; }
.fx-history-prev:hover { border-color: #4a4f61; background: #1a1c24; }
.fx-history-prev-main { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 3px; }
.fx-history-prev-title { font-size: 11px; font-weight: 600; color: #dfe2eb; }
.fx-history-prev-preview { font-family: var(--fx-mono); font-size: 9.5px; color: #8f96a8; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.fx-history-prev-go { flex: 0 0 auto; font-size: 10px; color: #f1b85d; }
.fx-history-attempt { display: flex; align-items: center; gap: 6px; font-size: 10.5px; line-height: 1.6; color: #aab0c0; }
.fx-history-attempt-dot { width: 6px; height: 6px; flex: 0 0 6px; border-radius: 50%; background: #6a7182; }
.fx-history-config { overflow: hidden; border: 1px solid #252832; border-radius: 9px; background: #15161b; }
.fx-history-config summary { padding: 8px 10px; font-size: 10.5px; color: #9ca2b3; cursor: pointer; user-select: none; }
.fx-history-config pre { margin: 0; max-height: 180px; border: 0; border-top: 1px solid #252832; border-radius: 0; }
.fx-history-loop-iteration { display: flex; flex-direction: column; gap: 6px; padding: 8px 9px; border: 1px solid #262934; border-radius: 10px; background: #14151a; }
.fx-history-loop-iteration-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; font-size: 10.5px; font-weight: 650; color: #cbd0dc; }
.fx-history-loop-steps { display: flex; flex-direction: column; gap: 5px; }
.fx-history-loop-steps .fx-history-step { background: #181a20; }

.fx-node-run-context { display: flex; flex-direction: column; gap: 8px; padding: 10px 11px; border: 1px solid #2a2d38; border-radius: 11px; background: linear-gradient(180deg, #15161b, #121318); }
.fx-node-run-context-head { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; }
.fx-node-run-context-title { font-size: 11px; font-weight: 650; color: #cfd4e0; }
.fx-node-run-context-head .fx-btn { margin-left: auto; padding: 4px 6px; font-size: 10.5px; }
.fx-node-run-context-meta { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; }
.fx-node-run-context-block { display: flex; flex-direction: column; gap: 4px; }
.fx-node-run-context-label { font-size: 10px; font-weight: 650; letter-spacing: .02em; color: #9ea5b6; }
.fx-node-run-context-pre { max-height: 84px; padding: 6px 8px; font-size: 10px; }
.fx-node-run-context-empty { font-size: 10.5px; line-height: 1.55; color: #7b8191; }
.fx-node-run-context-prev { display: flex; flex-direction: column; gap: 2px; padding: 7px 8px; border: 1px solid #282b35; border-radius: 8px; background: #101115; }
.fx-node-run-context-prev-title { font-size: 10.5px; font-weight: 600; color: #d2d6e2; }
.fx-node-run-context-prev-text { font-family: var(--fx-mono); font-size: 9.5px; color: #8d94a6; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }

@media (max-width: 1100px) {
  .fx-sidebar { width: 360px; flex-basis: 360px; }
  .fx-wf-meta { display: none; }
}
@media (max-width: 820px) {
  .fx-topbar { gap: 8px; padding: 0 10px; }
  .fx-sidebar { width: 320px; flex-basis: 320px; }
  .fx-playbar { width: calc(100% - 24px); }
  .fx-playbar-info { display: none; }
}
@media (max-width: 1000px) {
  .fx-shell-nav { width: 236px; flex-basis: 236px; padding-inline: 6px; }
  .fx-workflow-tree { margin-left: 12px; padding-left: 4px; }
}
@media (max-width: 850px) {
  .fx-history-topbar { height: auto; flex-basis: auto; flex-wrap: wrap; padding-block: 8px; }
  .fx-history-title, .fx-history-topbar .fx-top-divider, .fx-history-topbar .fx-top-spacer { display: none; }
  .fx-editor-actions .fx-top-actions { flex-wrap: wrap; justify-content: flex-end; }
  .fx-editor-actions { height: auto; flex-basis: auto; flex-wrap: wrap; padding-block: 8px; gap: 4px; }
  .fx-editor-actions .fx-workflow-title { max-width: 100%; }
}
@media (max-width: 700px) {
  .fx-nav-children { position: absolute; left: 64px; top: 58px; width: min(268px, calc(100vw - 72px)); max-height: 70vh; background: #121317; z-index: 80; border: 1px solid var(--fx-border); border-radius: 10px; }
  .fx-nav-chevron { display: none; }
  .fx-editor-actions .fx-btn { padding: 8px; }
  .fx-editor-actions .fx-top-actions { gap: 2px; }
  .fx-editor-actions .fx-btn svg { display: none; }
  .fx-shell-nav { width: 64px; flex-basis: 64px; padding: 15px 8px 12px; }
  .fx-nav-brand { padding: 2px 0 13px; text-align: center; font-size: 13px; }
  .fx-nav-item-label { display: none; }
  .fx-nav-item { justify-content: center; padding: 9px 4px; }
}
`

function el(tag, className, text) {
  const element = document.createElement(tag)
  if (className) element.className = className
  if (text !== undefined) element.textContent = text
  return element
}

function navIcon(path) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  const line = document.createElementNS(svg.namespaceURI, 'path')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('width', '16')
  svg.setAttribute('height', '16')
  svg.setAttribute('aria-hidden', 'true')
  line.setAttribute('d', path)
  line.setAttribute('fill', 'none')
  line.setAttribute('stroke', 'currentColor')
  line.setAttribute('stroke-width', '1.8')
  line.setAttribute('stroke-linejoin', 'round')
  line.setAttribute('stroke-linecap', 'round')
  svg.append(line)
  return svg
}

let activeView = 'main'
const PAGE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/

export function apply(ctx) {
  const root = document.getElementById('flowx-root')
  if (!root) throw new Error('missing #flowx-root')
  const style = document.getElementById('flowx-shell-style') || document.createElement('style')
  style.id = 'flowx-shell-style'
  style.textContent = CSS
  if (!style.isConnected) document.head.appendChild(style)

  ctx.effect(() => {
    root.replaceChildren()
    const shell = el('div', 'fx-shell')
    const nav = el('nav', 'fx-shell-nav')
    nav.appendChild(el('div', 'fx-nav-brand', 'Flowx'))

    const navigation = el('div', 'fx-nav-children')
    const compact = window.matchMedia?.('(max-width: 700px)')
    navigation.hidden = !!compact?.matches
    const navList = el('div', 'fx-nav-list')
    nav.appendChild(navList)
    let sidebar

    const main = el('main', 'fx-shell-main')
    shell.appendChild(nav)
    shell.appendChild(main)
    root.appendChild(shell)

    ctx.slots.define('main')
    ctx.slots.define('plugins')

    const pages = new Map([
      ['main', { id: 'main', label: '工作流', icon: 'M3 3h7v6H3zM14 15h7v6h-7zM6.5 9v6a3 3 0 0 0 3 3H14', slot: 'main', order: 0 }],
      ['plugins', { id: 'plugins', label: '插件', icon: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 17h6m-3-3v6', slot: 'plugins', order: 10 }],
    ])
    let destroyed = false

    const expandTree = (expanded) => {
      navigation.hidden = !expanded
      navList.querySelector('[data-nav="main"]')?.setAttribute('aria-expanded', String(expanded))
    }
    const onResize = () => expandTree(!compact.matches)
    compact?.addEventListener('change', onResize)
    shell.addEventListener('click', (event) => {
      if (compact?.matches && !event.target.closest('[data-nav="main"]')) expandTree(false)
    })
    const renderNav = () => {
      if (destroyed) return
      if (!pages.has(activeView)) activeView = 'main'
      navList.replaceChildren()
      const items = [...pages.values()].sort(
        (left, right) => left.order - right.order || left.label.localeCompare(right.label),
      )
      for (const page of items) {
        const button = document.createElement('button')
        button.type = 'button'
        button.className = 'fx-nav-item'
        button.dataset.nav = page.id
        button.title = page.label
        const icon = el('span', 'fx-nav-item-icon')
        icon.append(page.iconPath ? navIcon(page.iconPath) :
          page.id === 'main' || page.id === 'plugins' ? navIcon(page.icon) : page.icon)
        button.appendChild(icon)
        button.appendChild(el('span', 'fx-nav-item-label', page.label))
        button.classList.toggle('active', page.id === activeView)
        navList.appendChild(button)
        if (page.id === 'main') {
          const arrow = el('span', 'fx-nav-chevron')
          arrow.append(navIcon('M9 6l6 6-6 6'))
          button.append(arrow)
          navList.append(navigation)
          button.setAttribute('aria-expanded', String(!navigation.hidden))
          button.addEventListener('click', (event) => {
            if (activeView === 'main' || arrow.contains(event.target)) expandTree(navigation.hidden)
            else navigate('main')
          })
        } else {
          button.addEventListener('click', () => navigate(page.id))
        }
      }
    }
    const renderMain = () => {
      if (destroyed) return
      if (!pages.has(activeView)) activeView = 'main'
      const page = pages.get(activeView)
      if (activeView === 'main') navigation.replaceChildren()
      sidebar?.remove()
      sidebar = undefined
      if (page?.sidebar) {
        sidebar = el('div', 'fx-page-sidebar')
        nav.appendChild(sidebar)
      }
      const props = activeView === 'main' ? { navigation } : page?.sidebar ? { sidebar } : undefined
      ctx.slots.renderInto(main, page ? page.slot : activeView, props)
      if (main.childNodes.length === 0) {
        main.appendChild(
          el(
            'div',
            'fx-empty',
            `还没有视图插件（view plugin）注册到 ${page ? page.slot : activeView} slot。`,
          ),
        )
      }
    }
    const navigate = (id) => {
      if (!pages.has(id)) throw new Error(`unknown shell page "${id}"`)
      if (activeView === id) return
      if (id === 'main') expandTree(true)
      activeView = id
      for (const button of navList.querySelectorAll('[data-nav]')) {
        button.classList.toggle('active', button.dataset.nav === id)
      }
      renderMain()
    }
    // Mount the editor before a tree action needs it for focus, dialogs or feedback.
    navigation.addEventListener('click', (event) => {
      if (event.target.closest('button')) navigate('main')
    }, { capture: true })
    const registerPage = (meta, view) => {
      if (!meta || typeof meta !== 'object') {
        throw new TypeError('shell.registerPage(meta, view) needs a page descriptor')
      }
      const id = meta.id
      if (typeof id !== 'string' || !PAGE_ID_PATTERN.test(id)) {
        throw new TypeError('shell page id must match /^[A-Za-z0-9][A-Za-z0-9._-]*$/')
      }
      if (pages.has(id)) throw new Error(`shell page "${id}" is already registered`)
      const slot = `page:${id}`
      if (ctx.slots.names().includes(slot)) throw new Error(`slot "${slot}" is already defined`)
      const label =
        typeof meta.label === 'string' && meta.label.length > 0 ? meta.label : id
      const icon = typeof meta.icon === 'string' ? meta.icon : '◆'
      const order =
        typeof meta.order === 'number' && Number.isFinite(meta.order) ? meta.order : 100
      const caller = ctx.slots.caller()
      ctx.slots.define(slot)
      ctx.slots.register(slot, view)
      const iconPath = typeof meta.iconPath === 'string' ? meta.iconPath : undefined
      pages.set(id, { id, label, icon, iconPath, slot, order, sidebar: meta.sidebar === true })
      caller.effect(() => () => {
        if (pages.get(id)?.slot === slot) pages.delete(id)
        if (activeView === id) activeView = 'main'
        renderNav()
        renderMain()
      })
      renderNav()
      if (activeView === id) renderMain()
      return { id, slot }
    }
    ctx.provide('shell', {
      activeView: () => activeView,
      navigate,
      registerPage,
      pages: () => [...pages.keys()],
    })

    renderNav()
    renderMain()
    const off = ctx.slots.onChange((name) => {
      const page = pages.get(activeView)
      if (page && name === page.slot) renderMain()
    })
    return () => {
      destroyed = true
      compact?.removeEventListener('change', onResize)
      off()
      root.replaceChildren()
    }
  })
}
