import { copyModal } from '@flowx/client-modules/modal'
import { dropdown } from '@flowx/client-modules/dropdown'
import { t } from './client.modules/locale.js'
import { el, h, scrollPane, sidebarIcon, themePalette } from '@flowx/client-modules/ui'
import { navIcon, pageIcon, pluginsIcon, settingsIcon, workflowIcon } from './client.modules/icons.js'
import { hiddenIcon, installNavTabs, installNavLayout } from './client.modules/nav.js'
import { hiddenViewSettings } from './client.modules/hidden-views.js'
import { runningStyles } from './client.modules/running.js'
import { installTooltips } from './client.modules/tooltip.js'
import { installTitleScroll } from './client.modules/title-scroll.js'
import { installFonts } from './client.modules/fonts.js'
import { storageSettings, storageStyles } from './client.modules/storage.js'

export const inject = ['slots']

const TAB_SIZE = 50
const TAB_GAP = 2
const NAV_PADDING = 8
const MIN_NAV_WIDTH = 2 * NAV_PADDING + 1 + 5 * TAB_SIZE + 4 * TAB_GAP
const DEFAULT_NAV_WIDTH = MIN_NAV_WIDTH + TAB_GAP + TAB_SIZE / 2
const WINDOW_DRAG_HEIGHT = 50
const TITLE_BAR = '.fx-brand-row, .fx-topbar, .fx-titlebar, .fx-settings-inner > h1, .fx-shell-main header:has(h1)'
const NAVIGATION = `:is(.fx-shell-nav, .fx-nav-list, ${TITLE_BAR})`
const scrim = ['#24272b36', '#020307a6']

const CSS = `
${themePalette({
  bg: ['#fff', '#0e0f12'],
  paper: ['#fdfcfb', '#141519'],
  grid: ['#dcdde1', '#323237'],
  panel: ['#fff', '#15161b'],
  'panel-2': ['#f6f6f7', '#1d1f26'],
  card: ['#fff', '#1c1d23'],
  'card-2': ['#fafafa', '#181a20'],
  input: ['#fafafa', '#101116'],
  hover: ['#17181b0b', '#ffffff0e'],
  tint: ['#efece9', '#292b32'],
  border: ['#e9e8e7', '#2b2e37'],
  'border-strong': ['#dcdde0', '#3a3d49'],
  focus: ['#999ca4', '#656b7c'],
  ink: ['#191a1d', '#edeff3'],
  label: ['#525255', '#c2c6d1'],
  muted: ['#696b72', '#a2a7b5'],
  faint: ['#707179', '#969baa'],
  inverse: ['#fff', '#17181d'],
  'primary-hover': ['#353639', '#d2d5dd'],
  accent: ['#cb7806', '#f5a623'],
  amber: ['#90550a', '#f6b951'],
  'amber-bg': ['#fff5e5', '#302619'],
  'amber-line': ['#ecd2aa', '#624824'],
  blue: ['#245da9', '#92b9ff'],
  purple: ['#6640ae', '#c4a5ff'],
  'purple-bg': ['#f2edff', '#302a42'],
  green: ['#16734c', '#75dba2'],
  lime: ['#41751f', '#a9dc84'],
  'green-bg': ['#edf8f2', '#14271e'],
  red: ['#b33434', '#ff9b9b'],
  'red-bg': ['#fff2f1', '#311e22'],
  'red-line': ['#efbebe', '#784043'],
  edge: ['#8667da', '#aa97ff'],
  'edge-positive': ['#14816c', '#65dfbb'],
  'edge-alternate': ['#737685', '#9999a5'],
  shadow: ['#17191c12', '#0004'],
  'shadow-deep': ['#17191c22', '#0009'],
  scrim,
  'wave-outer': ['#9181e51a', '#a59aff17'],
  'wave-rim': ['#ffffff9e', '#cce5ff24'],
  'wave-inner': ['#77b1e91f', '#7ca1ef20'],
  'wave-glow': ['#ffffffb3', '#ddf3ff4d'],
  'wave-core': ['#91cff442', '#86dfff30'],
  'switch-track': ['#b2b3ba', '#535764'],
  'port-open': ['#d78409', '#ffc451'],
  'green-line': ['#acd8bf', '#2f5e47'],
  'edge-active': ['#b76400', '#ffd27a'],
})}
${themePalette({
  'preview-bg': ['#fff', '#18191e'],
  'preview-border': ['#dddde3', '#42444e'],
  'preview-panel': ['#f3f3f5', '#272931'],
}, '.fx-theme-preview')}
:root {
  color-scheme: light dark;
  --fx-mono: var(--fx-default-mono);
  --fx-sans: var(--fx-default-sans);
  --fx-nav-label-size: 11px;
  --fx-default-mono: ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace;
  --fx-default-sans: "SF Pro Display", -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC",
    "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
}
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; height: 100%; background: var(--fx-bg); color: var(--fx-ink); }
body {
  font: 13px/1.5 var(--fx-sans);
  overflow: hidden;
  -webkit-font-smoothing: antialiased;
  font-synthesis-weight: none;
}
#flowx-root { height: 100vh; width: 100vw; }
button, input, textarea, select { font: inherit; color: inherit; }
/* Dialog autofocus and restored focus can match :focus-visible even on click.
   Keep focus in place, including for dialogs mounted directly under body. */
:root:not([data-fx-keyboard]) :focus,
:root :is(:read-write, [readonly]):focus { outline: none; }
:root[data-fx-keyboard] :is(input:not(:read-write, [readonly]), select, .fx-dropdown):focus-visible {
  outline: 2px solid var(--fx-blue); outline-offset: -2px;
}
@media (forced-colors: active) {
  :root:not([data-fx-keyboard]) :focus-visible,
  :root :is(:read-write, [readonly]):focus-visible { outline: 2px solid Highlight; }
}
:where(pre, code, kbd, samp) { font-family: var(--fx-mono); }
/* Include plugin controls and dialogs mounted under body. The graph owns its cursors. */
:not(.fx-canvas, .fx-canvas *, .fx-nav-resizer) { cursor: default !important; }
:not(.fx-canvas, .fx-canvas *):read-write { cursor: text !important; }
:where(.fx-canvas) button { cursor: pointer; }
/* Sizing ::-webkit-scrollbar turns overlays into layout-consuming bars in
   WebKit, even with a stable gutter. Keep native scrolling and contrast. */
@media (prefers-contrast: no-preference) {
  * { scrollbar-width: thin; }
}
@supports not (scrollbar-gutter: stable) {
  :root { --fx-overflow-y: scroll; }
}
.fx-scroll, textarea,
.fx-page-sidebar:not(:has(.fx-workflow-tree, .fx-scroll)), .fx-modal:not(:has(.fx-scroll)) {
  ${scrollPane}
}
.fx-shell {
  --fx-title-height: 44px;
  --fx-title-start: 10px;
  --fx-title-end: 10px;
  --fx-compact-header: calc(var(--fx-title-height) + 1px);
  --fx-compact-footer: calc(${TAB_SIZE}px + 13px + env(safe-area-inset-bottom, 0px));
  height: 100%; width: 100%; display: flex; min-height: 0;
}
.fx-shell.fx-desktop { --fx-title-start: 87px; }
/* Let the full-width page slide over the stationary navigation without resizing either pane per frame. */
.fx-shell.fx-nav-moving { position: relative; overflow: clip; }
.fx-nav-moving .fx-shell-nav { position: absolute; inset: 0 auto 0 0; pointer-events: none; }
.fx-nav-moving .fx-shell-main {
  position: relative; isolation: isolate;
  margin-bottom: calc(var(--fx-compact-header) + var(--fx-compact-footer));
}
.fx-nav-moving .fx-shell-main::before {
  content: ''; position: absolute; z-index: -1; pointer-events: none;
  inset: calc(-1 * var(--fx-compact-header)) 0 calc(-1 * (var(--fx-compact-header) + var(--fx-compact-footer)));
  background: var(--fx-bg); box-shadow: -1px 0 var(--fx-border);
}
.fx-shell-main { flex: 1; min-height: 0; display: flex; min-width: 0; }
.fx-shell > [data-panel-cover] { position: fixed; inset: 0; z-index: 85; }
/* Stack the panel over the existing main view without taking the sidebar out of layout. */
.fx-shell:not(.fx-compact):has(> [data-panel-cover="main"]) {
  display: grid; grid-template: minmax(0, 1fr) / auto minmax(0, 1fr);
  .fx-shell-main, > [data-panel-cover] { grid-area: 1 / 2; }
  .fx-shell-main { visibility: hidden; }
  > [data-panel-cover] { position: relative; inset: auto; z-index: auto; }
}
/* An active page may keep a single interactive surface above the covered area. */
.fx-shell .fx-shell-main.fx-panel-overlay { visibility: hidden; pointer-events: none; position: relative; z-index: 86; }
.fx-compact .fx-shell-main.fx-panel-overlay { position: fixed; inset: 0; }
.fx-skip-main {
  position: fixed; z-index: 100; inset: 8px auto auto 8px; padding: 10px 16px; border-radius: 8px;
  text-decoration: none;
  background: var(--fx-ink); color: var(--fx-inverse); transform: translateY(calc(-100% - 16px));
}
.fx-skip-main:focus { transform: none; }
${NAVIGATION} { -webkit-user-select: none; user-select: none; }
${NAVIGATION} :is(input, textarea, [contenteditable]:not([contenteditable="false"]), dialog, [popover], [data-run-slot]) {
  -webkit-user-select: text; user-select: text;
}
.fx-shell-nav, .fx-settings { color: var(--fx-label); }
.fx-shell-nav {
  position: relative; width: var(--fx-nav-width); flex: none; min-height: 0; display: flex; flex-direction: column;
  gap: 8px; padding: 0 ${NAV_PADDING}px; background: var(--fx-paper); border-right: 1px solid var(--fx-border);
}
.fx-nav-resizer {
  position: absolute; inset: 0 -5px 0 auto; width: 9px; z-index: 40;
  cursor: col-resize; touch-action: none; user-select: none;
}
.fx-nav-resizer:is(:hover, :focus-visible, .dragging)::after {
  content: ''; position: absolute; inset: 0 4px;
  background: linear-gradient(var(--fx-border), var(--fx-focus) 28% 72%, var(--fx-border));
}
.fx-brand-row {
  display: grid; align-items: center; flex: none;
  grid-template: var(--fx-title-height) 42px / minmax(0, 1fr) auto;
}
.fx-nav-toggle {
  display: none; place-items: center; width: 28px; height: 28px; padding: 0; border: 0; border-radius: 50%;
  background: transparent; color: var(--fx-muted);
}
.fx-nav-toggle svg { pointer-events: none; }
.fx-nav-toggle:hover { color: var(--fx-ink); background: var(--fx-hover); }
.fx-panel-toggle {
  position: fixed; z-index: 35; top: calc(var(--fx-title-height) / 2 - 14px); right: var(--fx-title-end);
}
/* Scroll page content below the window controls. The graph extends to the top. */
.fx-shell:not(.fx-compact):has(> .fx-panel-toggle) {
  .ag-head, .fx-topbar { padding-inline-end: 52px; }
  .fx-shell-main:has(> .fx-settings) { padding-block-start: var(--fx-title-height); }
  .fx-shell-main > .fx-settings { padding-block-start: clamp(4px, 5vw - var(--fx-title-height), 16px); }
}
@container workbench (width >= 560px) {
  .fx-shell:not(.fx-compact):has(> .fx-panel-toggle) .fx-editor-panel:not(.fx-edge-panel-left) {
    padding-top: var(--fx-title-height);
  }
}
.fx-theme-picker {
  grid-area: 1 / 2; display: grid; place-items: center; width: 30px; height: 30px; padding: 0; margin-inline-end: 2px;
  background: transparent; color: var(--fx-muted); border: 0; border-radius: 50%;
}
.fx-theme-picker:hover { background: var(--fx-hover); color: var(--fx-ink); }
.fx-theme-picker:focus-visible { outline: 2px solid var(--fx-blue); outline-offset: 1px; }
.fx-theme-picker svg { width: 17px; height: 17px; pointer-events: none; }
@property --fx-wave-radius { syntax: '<length>'; inherits: false; initial-value: 0px; }
@keyframes fx-wave {
  from { --fx-wave-radius: -90px; }
  to { --fx-wave-radius: calc(var(--fx-wave-reach) + 185px); }
}
@keyframes fx-theme-turn {
  from { transform: scale(.58) rotate(-38deg); opacity: .35; }
  65% { transform: scale(1.12) rotate(5deg); }
  to { transform: scale(1) rotate(0); opacity: 1; }
}
@media (prefers-reduced-motion: no-preference) {
  .fx-theme-picker:active { transform: scale(.9); }
  .fx-theme-wave .fx-theme-picker svg { animation: fx-theme-turn .36s ease-out; }
  /* Only the outgoing snapshot is animated. Keep the live page interactive underneath. */
  :root.fx-theme-wave { view-transition-name: none; }
  .fx-theme-wave::view-transition,
  .fx-theme-wave::view-transition-group(root),
  .fx-theme-wave::view-transition-image-pair(root) { pointer-events: none; animation: none; }
  .fx-theme-wave::view-transition-old(root) {
    pointer-events: none;
    mix-blend-mode: normal;
    animation: fx-wave var(--fx-wave-timing) both;
    mask-image: radial-gradient(circle at var(--fx-wave-origin),
      transparent calc(var(--fx-wave-radius) - 112px),
      #0001 calc(var(--fx-wave-radius) - 68px),
      transparent calc(var(--fx-wave-radius) - 52px),
      #0005 calc(var(--fx-wave-radius) - 14px),
      #000c calc(var(--fx-wave-radius) + 22px),
      #000e calc(var(--fx-wave-radius) + 48px),
      #000 calc(var(--fx-wave-radius) + 90px));
  }
  /* A translucent crest and a softer trailing ring move across the live view. */
  .fx-theme-wave .fx-shell::after {
    content: ''; position: fixed; inset: 0; pointer-events: none; z-index: 1000;
    animation: fx-wave var(--fx-wave-timing) both;
    background: radial-gradient(circle at var(--fx-wave-origin),
      transparent calc(var(--fx-wave-radius) - 174px),
      var(--fx-wave-outer) calc(var(--fx-wave-radius) - 127px),
      var(--fx-wave-rim) calc(var(--fx-wave-radius) - 117px),
      transparent calc(var(--fx-wave-radius) - 102px),
      var(--fx-wave-inner) calc(var(--fx-wave-radius) - 62px),
      var(--fx-wave-glow) calc(var(--fx-wave-radius) - 46px),
      var(--fx-wave-core) calc(var(--fx-wave-radius) - 37px),
      transparent calc(var(--fx-wave-radius) + 14px));
  }
}
.fx-nav-brand {
  grid-row: 2; display: flex; align-items: center; width: max-content; height: 24px;
  font-size: 18px; margin-inline-start: 5px;
}
.fx-nav-brand > svg { height: .9em; width: auto; pointer-events: none; }
.fx-nav-list {
  position: relative; display: grid; grid-template-columns: repeat(auto-fit, ${TAB_SIZE}px);
  max-height: ${2 * TAB_SIZE + TAB_GAP + 9}px;
  justify-content: start; flex: none; min-width: 0; gap: ${TAB_GAP}px; padding-bottom: 8px; isolation: isolate;
  border-bottom: 1px solid var(--fx-border);
}
.fx-nav-item {
  display: flex; align-items: center; justify-content: center;
  flex-direction: column; gap: 2px; padding: 6px 2px; border: 0; border-radius: 9px;
  font-size: var(--fx-nav-label-size); font-weight: 500; background: transparent;
  position: relative; flex: none; width: ${TAB_SIZE}px; height: ${TAB_SIZE}px;
  touch-action: none; -webkit-touch-callout: none;
}
.fx-nav-highlight {
  position: absolute; inset: 0; z-index: -1; pointer-events: none;
  border-radius: inherit; background: var(--fx-tint); transform-origin: left center;
}
.fx-nav-item-icon { display: grid; place-items: center; height: 19px; font-size: 15px; }
.fx-nav-item > .fx-link-online { position:absolute }
.fx-nav-item:has(> .fx-link-online) .fx-nav-item-icon { color:var(--fx-green) }
.fx-nav-item-label { max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.fx-nav-item-label:lang(en) { font-size: 9px; letter-spacing: -.02em; }
.fx-nav-running {
  position: absolute; top: 1px; right: 0; min-width: 15px; padding: 0 2px; border-radius: 99px;
  background: var(--fx-blue); color: var(--fx-inverse); font-size: 10px; font-weight: 600;
  line-height: 15px; text-align: center; font-variant-numeric: tabular-nums;
}
.fx-nav-running.capped { top: 0; line-height: 13px; font-size: 9px; letter-spacing: -.4px; }
${runningStyles}
.fx-nav-item:is(.active, :hover) { color: var(--fx-ink); }
.fx-nav-item:not(.active):hover { background: var(--fx-hover); }
.fx-nav-list:empty { display: none; }
.fx-nav-list:has(.fx-nav-overflow:not([hidden]), .fx-nav-menu), .fx-nav-list.reordering { z-index: 39; }
.fx-nav-more svg { stroke-width: 4; }
.fx-nav-more[aria-expanded="true"]:not(.active) { background: var(--fx-hover); }
.fx-nav-overflow:not([hidden]) {
  position: absolute; top: 100%; right: 0; z-index: 1; display: grid;
  grid-template-columns: repeat(var(--fx-overflow-columns), minmax(0, ${TAB_SIZE}px)); gap: ${TAB_GAP}px;
  width: max-content; max-width: 100%;
  max-height: min(50dvh, calc(100dvh - 182px));
  ${scrollPane} overscroll-behavior: contain; padding: 8px;
  background: var(--fx-panel); border: 1px solid var(--fx-border); border-radius: 14px;
  box-shadow: 0 4px 18px var(--fx-shadow-deep);
}
.fx-nav-overflow .fx-nav-item { max-width: 100%; }
.fx-nav-overflow .fx-nav-item.active { background: var(--fx-tint); }
.fx-nav-item.dragging { opacity: 0; }
.fx-nav-ghost {
  position: fixed; z-index: 100; pointer-events: none; color: var(--fx-ink); background: var(--fx-panel);
  box-shadow: inset 0 0 0 1px var(--fx-border-strong), 0 2px 6px var(--fx-shadow-deep);
}
/* Snapshot just the two content areas so the navigation stays live. */
:root.fx-page-switch { view-transition-name: none; }
.fx-page-switch .fx-shell-main { view-transition-name: fx-main; }
.fx-page-switch .fx-page-sidebar { view-transition-name: fx-sidebar; }
.fx-page-switch::view-transition { pointer-events: none; }
.fx-page-switch::view-transition-group(fx-main),
.fx-page-switch::view-transition-group(fx-sidebar) { animation-duration: 180ms; }
.fx-page-sidebar { flex: 1; min-height: 0; min-width: 0; overflow: auto; }
.fx-nav-scrim, .fx-page-sidebar:empty { display: none; }
.fx-side-row, .fx-side-heading {
  display: flex; align-items: center; gap: 8px; width: 100%; padding: 7px 9px;
  font-size: 13.5px; background: transparent; text-align: left; border: none; border-radius: 9px;
}
.fx-side-row svg { flex: none; }
.fx-side-row:hover { background: var(--fx-hover); }
.fx-side-row[aria-current] { color: var(--fx-ink); background: var(--fx-tint); font-weight: 500; }
.fx-side-heading { font-size: 12px; color: var(--fx-muted); margin: 14px 0 2px; }
.fx-side-count { margin-left: auto; font-size: 12px; color: var(--fx-muted); font-variant-numeric: tabular-nums; }
.fx-workflow-tree { height: 100%; ${scrollPane} padding-bottom: 12px; }
.fx-workflow-row, .fx-workflow-new, :is(.fx-workflow-menu, .fx-node-menu, .fx-nav-menu) button {
  border: 0; background: transparent; width: 100%; align-items: center;
  border-radius: 9px; text-align: left;
}
.fx-workflow-row {
  display: grid; grid-template-columns: 16px minmax(0, 1fr);
  gap: 4px 8px; padding: 9px 8px; margin-bottom: 3px;
}
[data-scroll-title].fx-reading-title { text-overflow: clip; }
.fx-reading-title > bdi { display: block; width: max-content; }
/* Keep the gap hoverable without moving the surrounding controls. */
.fx-tooltip {
  position: fixed; inset: auto; z-index: 1000; margin: 0; border: none; padding: 5px 9px;
  width: max-content; max-width: min(360px, 100vw - 12px); box-sizing: border-box;
  font: 12px/1.45 var(--fx-sans); white-space: pre-line; overflow-wrap: anywhere; overflow: visible;
  background: var(--fx-ink); color: var(--fx-inverse); border-radius: 7px; box-shadow: 0 3px 12px var(--fx-shadow);
}
.fx-tooltip > div { max-height: min(40vh, 280px); overflow: auto; overscroll-behavior: contain; }
.fx-tooltip::before { content: ''; position: absolute; inset: -6px 0 auto; height: 6px; }
.fx-tooltip.above::before { inset: auto 0 -6px; }
/* The arrow sits in the gap between the hovered row and the passive tooltip. */
.fx-title-details {
  position: fixed; top: 0; width: max-content; z-index: 29; pointer-events: none; margin: 0; padding: 9px 10px;
  border: 1px solid var(--fx-border); border-radius: 12px; background: var(--fx-card);
  box-shadow: 0 4px 18px var(--fx-shadow); font-size: 12px; line-height: 18px; color: var(--fx-ink);
}
.fx-title-details::before {
  content: ''; position: absolute; left: -1px; top: clamp(10px, calc(var(--tip-anchor) - 1px), 100% - 10px);
  width: 8px; height: 8px; transform: translate(-50%, -50%) rotate(45deg);
  border: solid var(--fx-border); border-width: 0 0 1px 1px; background: var(--fx-card);
}
.fx-title-details div { display: flex; justify-content: space-between; gap: 10px; }
.fx-title-details div + div { margin-top: 6px; }
.fx-title-details dt { color: var(--fx-muted); flex: none; }
.fx-title-details dd { margin: 0; text-align: right; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
.fx-title-details.slim { padding: 9px; }
.fx-title-details.slim div { display: block; }
.fx-title-details.slim dd { text-align: left; }
.fx-compact .fx-title-details { z-index: 82; }
body:has(dialog[open], [popover]:popover-open, [role="menu"], [role="listbox"], .ag-popup,
  .fx-runpanel, .fx-help-popover, .fx-nav-moving, .fx-toast) .fx-title-details { display: none; }
.fx-workflow-name { margin-right: var(--switch-space); white-space: nowrap; text-overflow: ellipsis; overflow: hidden; font-size: 14px; font-weight: 500; }
.fx-workflow-item { position: relative; --switch-space: 0px; }
.fx-workflow-item:has(.fx-trigger-switch) { --switch-space: 42px; }
.fx-interrupted {
  display: inline-flex; align-items: center; justify-content: center; gap: 4px;
  color: var(--fx-amber); background: var(--fx-amber-bg); border: 1px solid transparent;
  border-radius: 7px; white-space: nowrap; font-size: 11px; font-weight: 550;
  font-variant-numeric: tabular-nums; padding: 3px 6px;
}
.fx-interrupted:hover { border-color: var(--fx-amber-line); }
.fx-workflow-item .fx-interrupted { position: absolute; right: calc(8px + var(--switch-space)); top: 6px; }
.fx-workflow-item .fx-interrupted[hidden] { display: none; }
.fx-workflow-item:has(.fx-interrupted:not([hidden])) .fx-workflow-name { margin-right: calc(96px + var(--switch-space)); }
.fx-workflow-item [data-workflow-title] {
  position: absolute; inset: 6px 6px auto 28px; width: calc(100% - 34px); min-width: 0;
  border: 0; border-radius: 5px; padding: 3px 4px; font-size: 14px; font-weight: 500;
  color: var(--fx-ink); background: var(--fx-card);
}
.fx-workflow-item:has([data-workflow-title]) :is(.fx-workflow-name, .fx-trigger-switch, .fx-interrupted) { visibility: hidden; }
.fx-workflow-row:is(:hover, [aria-expanded="true"]),
:is(.fx-workflow-menu, .fx-node-menu, .fx-nav-menu) button:is(:hover, :focus-visible) { background: var(--fx-hover); }
.fx-workflow-row[aria-current], .fx-workflow-new:hover { background: var(--fx-tint); color: var(--fx-ink); }
@media (prefers-reduced-motion: no-preference) {
  .fx-workflow-menu, .fx-nav-menu { animation: fx-workflow-menu-in 140ms cubic-bezier(.2,.8,.2,1); }
  @keyframes fx-workflow-menu-in {
    from { opacity: 0; transform: scale(.95); }
  }
}
.fx-workflow-menu, .fx-node-menu, .fx-nav-menu {
  position: fixed; z-index: 90; width: 168px; max-height: calc(100vh - 16px); ${scrollPane}
  padding: 5px; border: 1px solid var(--fx-border); border-radius: 11px;
  background: var(--fx-card); box-shadow: 0 10px 30px var(--fx-shadow-deep);
}
.fx-nav-menu { inset: auto; margin: 0; width: min(144px, 100vw - 16px); font-size: 14px; }
:is(.fx-workflow-menu, .fx-node-menu, .fx-nav-menu) button { display: flex; gap: 10px; padding: 9px 11px; color: var(--fx-ink); }
.fx-workflow-menu [data-action="delete-workflow"], .fx-node-menu [data-action="delete-node"] { color: var(--fx-red); }
.fx-workflow-actions {
  display: grid; grid-template-columns: 1fr auto; gap: 4px;
  background: var(--fx-paper); margin-bottom: 9px; position: sticky; top: 0; z-index: 1;
}
.fx-workflow-new {
  display: flex; gap: 8px; padding: 9px 8px; font-size: 14px; font-weight: 500;
}
.fx-workflow-status {
  grid-column: 2 / -1; display: flex; align-items: center; gap: 9px; min-height: 16px; white-space: nowrap;
  font-size: 11px; font-variant-numeric: tabular-nums; color: var(--fx-muted);
}
.fx-workflow-status span { display: inline-flex; align-items: center; gap: 5px; }
.fx-workflow-status span::before { content: ''; width: 5px; height: 5px; border-radius: 50%; background: currentColor; }
.fx-workflow-status .is-enabled { color: var(--fx-green); }
.fx-workflow-status :is(.fx-workflow-warning, .is-pending-enable) { gap: 3px; color: var(--fx-amber); font-weight: 550; }
.fx-workflow-status :is(.fx-workflow-warning, .is-pending-enable)::before { content: none; }
.fx-workflow-status .is-running { color: var(--fx-blue); }
.fx-workflow-status .is-waiting { color: var(--fx-amber); }
.fx-workflow-status time { overflow: hidden; text-overflow: ellipsis; }
.fx-empty { color: var(--fx-muted); padding: 40px 0; text-align: center; }
.fx-error {
  margin: 12px 0; padding: 12px 14px; border: 1px solid var(--fx-red-line);
  background: var(--fx-red-bg); color: var(--fx-red); border-radius: 10px;
  font-family: var(--fx-mono); font-size: 12px; white-space: pre-wrap; overflow: auto;
}
.fx-muted { color: var(--fx-muted); }
.fx-small { font-size: 11.5px; }
.fx-mono { font-family: var(--fx-mono); }

.fx-nav-footer {
  flex: none; order: 1; display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center;
  row-gap: 8px; margin: auto 0 10px;
}
.fx-open-settings { color:var(--fx-label); padding:10px; font-weight:500 }
.fx-settings-actions { display: flex; align-items: center; }
.fx-desktop-actions { grid-column: 1 / -1; }
.fx-desktop-actions:not(:has(> :not([hidden]))) { display:none }
.fx-pref-group { border:1px solid var(--fx-border); border-radius:14px; background:var(--fx-card); padding:0 20px; margin-top:22px }
.fx-pref-row { display:flex; align-items:center; justify-content:space-between; gap:22px; padding:20px 0 }
.fx-pref-row + .fx-pref-row { border-top:1px solid var(--fx-border) }
.fx-pref-row strong { font-size:14px; font-weight:500 }
.fx-pref-row p { margin-top:3px; font-size:13px }
.fx-pref-row input,.fx-pref-row .fx-dropdown {
  width:96px; flex:none; background:var(--fx-input); border:1px solid var(--fx-border-strong);
  border-radius:9px; padding:8px 10px; font-size:14px;
}
.fx-pref-row .fx-dropdown { width:150px }
.fx-debug .fx-mono { user-select:text; -webkit-user-select:text; overflow-wrap:anywhere }
.fx-debug .fx-btn { min-width:76px; justify-content:center }
.fx-fonts { margin-top:10px }
.fx-fonts .fx-dropdown { width:min(190px,100%) }
.fx-settings .fx-fonts p { font-size:15px; color:var(--fx-label); overflow-wrap:anywhere }
.fx-settings .fx-font-note { font-size:13px; margin-top:12px }
${storageStyles}
.fx-pref-actions { display:flex; gap:16px; align-items:center; justify-content:end; margin-top:20px; color:var(--fx-muted) }
.fx-theme-options { display:grid; grid-template-columns:repeat(3,1fr); gap:12px; margin:16px 0 }
.fx-theme-options button { background:transparent; border:1px solid var(--fx-border); border-radius:14px; padding:10px; font-size:13px }
.fx-theme-options button:hover { background:var(--fx-hover) }
.fx-theme-options button[aria-pressed=true] { border-color:var(--fx-ink); box-shadow:0 0 0 1px var(--fx-ink) }
.fx-theme-options span { display:flex; align-items:center; justify-content:center; gap:6px; margin:8px auto 0 }
.fx-theme-preview { border-radius:7px; height:90px; border:1px solid #84848c40; display:flex; align-items:center; justify-content:center; background:var(--fx-preview-bg) }
.fx-theme-preview::before { content:''; width:62%; height:52%; border-radius:6px; border-left:18px solid var(--fx-preview-border); background:var(--fx-preview-panel) }
@container (max-width:460px) {
  .fx-pref-row { flex-wrap:wrap; gap:12px }
  .fx-theme-options { gap:6px }
  .fx-theme-options button { padding:6px 2px }
  .fx-theme-options svg { display:none }
}
/* ---------- editor layout ---------- */
.fx-editor { container: editor / inline-size; height: 100%; width: 100%; display: flex; flex-direction: column; min-height: 0; background: var(--fx-bg); }
.fx-topbar {
  height: 58px; flex: 0 0 58px; display: flex; align-items: center; gap: 16px;
  padding: 0 18px; background: var(--fx-panel); border-bottom: 1px solid var(--fx-border);
}
.fx-top-divider { width: 1px; height: 22px; background: var(--fx-border); }
.fx-workflow-title { display: none; }
.fx-save-status { flex: 0 0 auto; font-size: 12px; color: var(--fx-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.fx-save-status:empty { display: none; }
.fx-save-status.error { color: var(--fx-amber); }
.fx-trigger-switch {
  position: absolute; right: 0; top: 2px; display: flex; padding: 8px; border-radius: 8px;
  background: transparent; border: none;
}
.fx-trigger-switch[aria-disabled="true"] { cursor: default; opacity: .55; }
.fx-trigger-switch[aria-disabled="false"]:hover { background: var(--fx-hover); }
.fx-switch-track { width: 30px; height: 17px; padding: 3px; border-radius: 10px; background: var(--fx-switch-track); }
.fx-switch-track::before {
  content: ''; display: block; width: 11px; height: 11px; background: white; border-radius: 50%;
  transition: transform .15s;
}
.fx-trigger-switch[aria-checked="true"] .fx-switch-track { background: #3cb87d; }
.fx-trigger-switch.has-errors[aria-checked="true"] .fx-switch-track { background: var(--fx-amber); }
.fx-trigger-switch[aria-checked="true"] .fx-switch-track::before { transform: translateX(13px); }
.fx-wf-meta { color: var(--fx-faint); font-size: 11px; font-family: var(--fx-mono); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.fx-top-spacer { flex: 1; }
.fx-top-actions { display: flex; align-items: center; gap: 9px; }
.fx-btn {
  border: 1px solid var(--fx-border-strong); background: var(--fx-card); color: var(--fx-ink);
  border-radius: 9px; padding: 8px 13px; font-size: 12.5px; font-weight: 550;
  display: inline-flex; align-items: center; gap: 6px; transition: opacity .15s;
  white-space: nowrap; text-decoration: none;
}
.fx-btn:hover { background: var(--fx-tint); border-color: var(--fx-focus); }
.fx-btn:disabled { opacity: .45; cursor: default; }
.fx-btn-primary { background: linear-gradient(180deg, #f7b545, #eb9b25); border-color: #e9a02e; color: #221601; font-weight: 700; }
.fx-btn-primary:hover { background: linear-gradient(180deg, #ffc35a, #f4a632); border-color: #f4ad3b; }
.fx-zoom-bar > .fx-btn-primary { font-weight: 550; transition: background-color .15s, opacity .15s; }
.fx-btn-ghost { background: transparent; border-color: transparent; color: var(--fx-muted); padding: 7px 8px; }
.fx-btn-ghost:hover { background: var(--fx-tint); border-color: transparent; color: var(--fx-ink); }
.fx-btn-danger { color: var(--fx-red); border-color: var(--fx-red-line); background: var(--fx-red-bg); }
.fx-btn-danger:hover { background: var(--fx-red-bg); border-color: var(--fx-red-line); }
.fx-btn-sm { padding: 6px 10px; font-size: 11.5px; border-radius: 8px; }

.fx-modal {
  width: min(440px, 92vw); max-height: 90vh; padding: 22px 24px; overflow: auto;
  color: var(--fx-ink); background: var(--fx-card); border: 1px solid var(--fx-border);
  border-radius: 16px; box-shadow: 0 12px 44px var(--fx-shadow-deep); overflow-wrap: anywhere;
}
/* WebKit 17.0 doesn't inherit custom properties on dialog backdrops. */
@supports not (color: light-dark(black, white)) {
  dialog::backdrop { --fx-scrim: ${scrim[0]}; }
  :root[data-fx-theme="dark"] dialog::backdrop { --fx-scrim: ${scrim[1]}; }
  @media (prefers-color-scheme: dark) {
    :root:not([data-fx-theme="light"]) dialog::backdrop { --fx-scrim: ${scrim[1]}; }
  }
}
.fx-modal::backdrop { background: var(--fx-scrim); }
.fx-modal h2 { margin: 0; font-size: 16px; font-weight: 600; }
.fx-modal p { margin: 10px 0 0; color: var(--fx-label); white-space: pre-wrap; line-height: 1.65; }
.fx-modal footer { display: flex; justify-content: end; gap: 8px; margin-top: 20px; }
.fx-device { container-type: inline-size; }
.fx-device p { color: var(--fx-muted); font-size: 14px; }
.fx-device a { color: var(--fx-blue); }
.fx-device code {
  display: block; margin-top: 16px; padding: 24px 0; text-align: center; white-space: nowrap;
  background: var(--fx-panel-2); border-radius: 12px; font-size: 15cqi; font-weight: 650;
  line-height: 1.2; letter-spacing: .055em; text-indent: .055em; user-select: all; -webkit-user-select: all;
}
.fx-device footer button:last-child {
  min-width: 7.5em; justify-content: center; background: var(--fx-ink); border-color: transparent; color: var(--fx-inverse);
}
.fx-device footer button:last-child:hover { background: var(--fx-primary-hover); }
.fx-workflow-impact { margin: 16px 0; font-size: 14px; }
.fx-workflow-impact strong { color: var(--fx-amber); }
.fx-workflow-impact ul { margin: 8px 0; padding-left: 22px; max-height: min(28vh, 220px); ${scrollPane} }
.fx-workflow-impact li { padding: 3px 0; overflow-wrap: anywhere; }
.fx-workflow-impact li::marker { color: var(--fx-amber); }
.fx-workflow-impact small { color: var(--fx-muted); }
.fx-workflow-recovery ul { padding: 0; list-style: none; }
.fx-workflow-recovery button {
  display: flex; align-items: center; width: 100%; gap: 6px; padding: 10px 12px; text-align: left;
  border: 1px solid var(--fx-border); border-radius: 10px; background: var(--fx-input); color: var(--fx-blue);
  overflow-wrap: anywhere;
}
.fx-workflow-recovery button::after { content: '›'; margin-left: auto; font-size: 18px; }
.fx-workflow-recovery button:hover { background: var(--fx-hover); }
.fx-modal textarea {
  display: block; width: 100%; margin-top: 14px; padding: 10px; resize: vertical;
  font: 13px/1.55 var(--fx-mono); background: var(--fx-input); border-radius: 9px;
  border: 1px solid var(--fx-border-strong); outline-color: var(--fx-focus);
}
.fx-modal textarea[aria-invalid] { border-color: var(--fx-red); outline-color: var(--fx-red); }
.fx-modal [role=alert]:not(:empty) { margin-top: 6px; color: var(--fx-red); }

/* Apps and plugin management */
.fx-settings {
  width: 100%; height: 100%; ${scrollPane} background: var(--fx-bg); color: var(--fx-ink);
  padding: clamp(24px, 5vw, 60px) clamp(16px, 4.5vw, 56px) 42px; font-size: 14px;
}
.fx-settings-inner { max-width: 740px; margin: 0 auto; container-type: inline-size; }
.fx-settings h1 { font-size: 26px; font-weight: 500; letter-spacing: -.025em; line-height: 1.3; margin: 0; }
.fx-settings h2 { font-size: 15px; font-weight: 500; margin: 26px 0 10px; }
.fx-settings p { margin: 6px 0 0; color: var(--fx-muted); line-height: 1.65; }
.fx-settings .fx-btn { color: var(--fx-ink); border: 1px solid var(--fx-border-strong); background: var(--fx-card); font-size: 13px; font-weight: 500; padding: 7px 13px; }
.fx-settings .fx-btn:hover { background: var(--fx-panel-2); border-color: var(--fx-border-strong); }
.fx-zoom-bar > .fx-btn-primary, .fx-settings .fx-btn-primary { background: var(--fx-ink); color: var(--fx-inverse); border-color: transparent; }
.fx-zoom-bar > .fx-btn-primary:enabled:hover, .fx-settings .fx-btn-primary:hover { background: var(--fx-primary-hover); border-color: transparent; }
.fx-settings .fx-btn-danger { color: var(--fx-red); }
.fx-settings .fx-btn-danger:hover { background: var(--fx-red-bg); border-color: var(--fx-red-line); }
.fx-settings .fx-empty { color: var(--fx-muted); }
.fx-hide-view { float: right; margin-left: 12px; max-width: 100%; }
.fx-hide-view ~ p { clear: right; }
.fx-hidden-views { list-style: none; }
.fx-hidden-views .fx-pref-row { gap: 10px; padding-block: 16px; }
.fx-hidden-views strong { display: flex; align-items: center; gap: 10px; flex: 1; min-width: 90px; overflow-wrap: anywhere; }
.fx-hidden-views .fx-nav-item-icon { flex: none; width: 20px; overflow: hidden; color: var(--fx-label); }
.fx-hidden-views .fx-btn { flex: none; }
@container (max-width: 300px) {
  .fx-hide-view { float: none; margin: 0 0 12px; }
  .fx-hidden-views strong { min-width: 100%; }
}

.fx-main { position: relative; flex: 1; min-height: 0; display: flex; min-width: 0; }
.fx-main:has(> .fx-editor-panel) { container: workbench / size; }
.fx-canvas-wrap { position: relative; flex: 1; min-width: 0; min-height: 0; overflow: hidden; }
.fx-canvas {
  position: absolute; inset: 0; overflow: clip; cursor: grab; touch-action: pinch-zoom;
}
/* Keep the cursor zones in screen coordinates underneath the transformed graph. */
.fx-desktop:not(.fx-compact) .fx-canvas-wrap:not(.fx-history-canvas-wrap) .fx-canvas:not(.panning) {
  cursor: default;
  &::before { content: ''; position: absolute; inset: ${WINDOW_DRAG_HEIGHT}px 0 0; cursor: grab; }
  .fx-world { pointer-events: none; }
  .fx-node { pointer-events: auto; }
}
.fx-canvas.panning { cursor: grabbing; }
.fx-grid {
  position: absolute; inset: 0; pointer-events: none;
  background-image: radial-gradient(circle, var(--fx-grid) 1.1px, transparent 1.2px);
  background-size: 22px 22px;
}
.fx-world { position: absolute; left: 0; top: 0; width: 4000px; height: 2400px; transform-origin: 0 0; }
.fx-edges { position: absolute; left: 0; top: 0; width: 4000px; height: 2400px; overflow: visible; pointer-events: none; }
.fx-edge-line, .fx-edge-temp { fill: none; stroke-width: 4.2; stroke-linecap: round; vector-effect: non-scaling-stroke; pointer-events: none; }
.fx-edge-hit { fill: none; stroke: transparent; stroke-width: 16; vector-effect: non-scaling-stroke; pointer-events: stroke; cursor: pointer; }
.fx-preview-layer { z-index: 12; }


.fx-node {
  position: absolute; min-height: 86px; padding: 14px 16px 13px;
  background: var(--fx-card); border: 1px solid var(--fx-border-strong); border-radius: 15px;
  box-shadow: 0 8px 24px var(--fx-shadow); cursor: grab; -webkit-user-select: none; user-select: none;
  z-index: 2;
}
:where(.fx-editor:not(.is-connecting)) .fx-node:hover { border-color: var(--fx-focus); }
.fx-node.selected { border-color: var(--fx-edge); box-shadow: 0 0 0 3px #9876ff42; }
.fx-node.dragging { cursor: grabbing; z-index: 10; box-shadow: 0 22px 50px var(--fx-shadow-deep); }
.fx-node.trigger-node { min-height: 72px; padding: 13px 15px; }
.fx-node.bash-node { display: flex; flex-direction: column; }
.fx-node.bash-node:not(.fx-history-node) { min-height: 228px; }
.fx-node.bash-node:has(.fx-terminal) { min-height: 315px; }
.fx-node.invalid { border-color: var(--fx-red); box-shadow: 0 0 0 1px #ff626d55, 0 8px 24px var(--fx-shadow); }
.fx-node.invalid.selected { box-shadow: 0 0 0 4px #ff626d36; }
.fx-node-errors { margin-top: 12px; padding: 6px 10px; background: var(--fx-amber-bg); color: var(--fx-amber); font-weight: 550; border-radius: 9px; }
.fx-node-errors > div { display: flex; gap: 6px; align-items: center; padding: 4px 0; font-size: 13px; overflow-wrap: anywhere; }
.fx-node-errors svg { flex: none; }
[data-node-warnings]:empty { display: none; }
.fx-node.control-node { padding-right: 50px; }
.fx-port-label {
  position: absolute; right: 14px; transform: translateY(-50%); font-size: 9.5px; color: var(--fx-muted);
  pointer-events: none; white-space: nowrap; letter-spacing: .02em; z-index: 3;
}
.fx-node-head { display: flex; align-items: center; gap: 10px; min-width: 0; }
.fx-node-icon {
  width: 34px; height: 34px; flex: 0 0 34px; border-radius: 10px; display: flex; align-items: center; justify-content: center;
  font-size: 16px; font-weight: 700;
}
.fx-node-heading { min-width: 0; flex: 1; }
button.fx-node-title { display: block; width: 100%; padding: 0; border: 0; background: none; text-align: left; cursor: inherit; }
:root[data-fx-keyboard] .fx-node:has(.fx-node-title:focus-visible) { outline: 3px solid var(--fx-purple); outline-offset: 3px; }
.fx-node-title:focus { outline: none; }
.fx-move-status, .fx-sr-only { position: absolute; margin: 0; width: 1px; height: 1px; clip-path: inset(50%); overflow: hidden; white-space: nowrap; }
.fx-node-controls { border-block: 1px solid var(--fx-border); }
.fx-node-controls summary { padding-block: 9px; font-weight: 550; }
.fx-node-controls > div { margin-bottom: 10px; }
.fx-node-controls .fx-field-row .fx-dropdown { flex: 1; min-width: 0; }
.fx-node-controls .fx-mini { min-height: 24px; }
.fx-node-controls .fx-icon-btn { background: var(--fx-panel-2); font-size: 16px; }
.fx-node-controls .fx-icon-btn:hover { background: var(--fx-tint); }
.fx-node-title { font-size: 15px; font-weight: 650; color: var(--fx-ink); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; letter-spacing: .005em; }
.fx-node-type { margin-top: 2px; font-size: 11px; color: var(--fx-muted); font-family: var(--fx-mono); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.fx-node-origin { margin-top: 6px; }
.fx-terminal {
  display: flex; flex-direction: column; flex: 1 0 155px; min-height: 0;
  margin-top: 10px; padding: 12px 10px; border-radius: 9px; background: #2e323e; color: #ebedf2;
  font: 10px/1.5 var(--fx-mono); overflow: hidden; white-space: pre-wrap; overflow-wrap: anywhere;
  cursor: default; caret-color: transparent; user-select: text;
}
.fx-history-node .fx-terminal { padding-block: 8px; }
.fx-terminal-line {
  flex: none; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 5; overflow: hidden;
}
.fx-terminal-prompt { font-weight: 600; }
.fx-terminal-log {
  flex: 1 1 0px; min-height: 0; padding: 0; margin: 0; font: inherit; ${scrollPane} overscroll-behavior: contain;
  color-scheme: dark; white-space: pre-wrap; overflow-wrap: anywhere;
}
.fx-terminal .stderr { color: #ff9d99; }
[data-live-output] .stderr { color: var(--fx-red); }
[data-live-output]:empty::before { content: '等待输出…'; color: var(--fx-muted); }
:lang(en) [data-live-output]:empty::before { content: 'Waiting for output…'; }
.fx-origin { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; font-family: var(--fx-mono); font-size: 9.5px; line-height: 1.35; min-width: 0; }
.fx-origin-kind { white-space: nowrap; letter-spacing: .01em; }
.fx-origin-kind.builtin { color: var(--fx-green); }
.fx-origin-kind.plugin { color: var(--fx-purple); }
.fx-origin-plugin { color: var(--fx-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 100%; }
.fx-node-tag {
  font-size: 9.5px; padding: 1px 6px; border-radius: 999px; border: 1px solid var(--fx-border-strong); color: var(--fx-label);
  white-space: nowrap; flex: 0 0 auto;
}
.fx-node-tag.trigger { border-color: var(--fx-amber-line); color: var(--fx-amber); background: rgba(245, 166, 35, 0.08); }
.fx-node-desc { margin-top: 9px; font-size: 12px; line-height: 1.5; color: var(--fx-label); display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.fx-node-config {
  margin-top: 10px; padding: 7px 9px; background: var(--fx-panel-2); border: 1px solid var(--fx-border);
  border-radius: 8px; font-family: var(--fx-mono); font-size: 10px; color: var(--fx-muted);
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.bash-node .fx-node-config:not([hidden]) {
  flex: 1 0 100px; min-height: 0; font-size: 9.5px; line-height: 14px; white-space: pre-wrap; overflow-wrap: anywhere;
  display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 6;
}
.fx-node:has(.fx-terminal) .fx-node-config { display: none; }
.fx-port {
  position: absolute; top: 50%; width: 15px; height: 15px; margin-top: -7.5px;
  z-index: 4; cursor: crosshair; touch-action: none; transform: scale(var(--port-scale, 1));
  display: grid; place-items: center;
}
.fx-port.in { left: -8px; }
.fx-port.out { right: -8px; }
.fx-port::before {
  content: ''; width: 11px; height: 11px; box-sizing: border-box;
  border-radius: 50%; border: 2px solid currentColor; background: var(--fx-card);
  transition: width .12s, height .12s, box-shadow .12s;
}
.fx-port:not(.connected)::before { border-color: var(--fx-port-open); }
.fx-port.connected::before { width: 9px; height: 9px; }
.fx-port.highlight::before { box-shadow: 0 0 0 4px #b9abff55; }
.fx-port.in.available::before { border-color: var(--fx-edge-positive); box-shadow: 0 0 0 3px #65dfbb30; }
:where(.fx-editor:not(.is-connecting)) .fx-port:hover::before,
.fx-port.connecting::before, .fx-port.in.snap-target::before {
  width: 15px; height: 15px; box-shadow: 0 0 0 4px #b9abff55;
}
.fx-port.in.snap-target::before { border-color: var(--fx-edge-positive); box-shadow: 0 0 0 6px #65dfbb59, 0 0 16px #65dfbb99; }
.fx-editor.is-connecting .fx-node:has(.snap-target) { z-index: 11; }
.fx-next-step {
  position: absolute; z-index: 5; left: 100%; margin: -11px 0 0 -11px;
  width: 22px; height: 22px; padding: 0; border-radius: 50%; display: grid; place-items: center;
  background: var(--fx-purple-bg); border: 1px solid var(--fx-edge); color: var(--fx-purple); font-size: 16px; line-height: 1;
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
  background: var(--fx-card); color: var(--fx-ink); border: 1px solid var(--fx-border-strong); border-radius: 18px;
  box-shadow: 0 24px 80px var(--fx-shadow-deep);
}
.fx-step-picker[open] { display: flex; flex-direction: column; gap: 12px; }
.fx-step-picker::backdrop { background: var(--fx-scrim); }
.fx-step-picker .fx-side-title-row { justify-content: space-between; }
.fx-step-source { color: var(--fx-purple); font-size: 13px; overflow-wrap: anywhere; }
.fx-step-notice { padding: 9px 12px; background: var(--fx-purple-bg); color: var(--fx-purple); border-radius: 8px; font-size: 12px; }
.fx-step-options { ${scrollPane} min-height: 0; }
.fx-step-option {
  display: flex; width: 100%; align-items: center; gap: 12px; text-align: left;
  padding: 10px; background: transparent; border: 0; border-radius: 10px;
}
.fx-step-option:hover, .fx-step-option:focus-visible { background: var(--fx-purple-bg); }
.fx-step-type { font: 11px var(--fx-mono); color: var(--fx-muted); overflow-wrap: anywhere; max-width: 40%; }

/* ---------- canvas overlays ---------- */
.fx-zoom-bar {
  position: absolute; left: 20px; bottom: 20px; display: flex; align-items: center; gap: 3px;
  padding: 5px; border-radius: 12px; background: var(--fx-card); border: 1px solid var(--fx-border);
  box-shadow: 0 8px 24px var(--fx-shadow-deep); backdrop-filter: blur(10px); z-index: 20;
}
.fx-icon-btn {
  width: 31px; height: 31px; border-radius: 8px; border: 1px solid transparent; background: transparent;
  color: var(--fx-label); display: inline-flex; align-items: center; justify-content: center; font-size: 15px;
}
.fx-icon-btn:hover { background: var(--fx-tint); color: var(--fx-ink); }
.fx-zoom-sep { width: 1px; height: 18px; background: var(--fx-border); margin: 0 3px; }

.fx-node-tools, .fx-zoom-bar [data-run-slot] { display: contents; }
.fx-zoom-bar > .fx-btn-primary { min-width: 78px; padding-inline: 5px; justify-content: center; }
.fx-canvas-wrap:not(.fx-history-canvas-wrap) { container-type: size; }
.fx-zoom-bar .fx-btn-ghost[aria-expanded="true"] { background: var(--fx-tint); color: var(--fx-ink); }
.fx-workflow-feedback {
  position: absolute; bottom: calc(100% + 8px); left: 50%; transform: translateX(-50%);
  display: flex; align-items: center; justify-content: center; gap: 5px; flex-wrap: wrap;
  padding: 5px 8px; width: max-content; max-width: calc(100cqi - 24px); background: var(--fx-card);
  border: 1px solid var(--fx-border); border-radius: 12px; box-shadow: 0 4px 14px var(--fx-shadow);
}
.fx-workflow-feedback .fx-interrupted[hidden],
.fx-workflow-feedback:not(:has(.fx-save-status:not(:empty), .fx-interrupted:not([hidden]), .fx-active-run button)),
.fx-zoom-bar:has([aria-expanded="true"]) .fx-workflow-feedback { display: none; }
.fx-active-run svg, .fx-save-status > svg, .fx-btn[data-action="cancel-run"] svg { display: none; }
@container (max-width: 400px) {
  .fx-zoom-bar .fx-active-run .fx-btn { width: 34px; height: 34px; justify-content: center; padding: 0; }
  .fx-zoom-bar .fx-active-run .fx-btn svg { display: block; }
  .fx-active-run .fx-btn span, .fx-conflict-label { display: none; }
}
.fx-toolbar-group [role="menu"] {
  position: absolute; bottom: calc(100% + 8px);
  max-height: calc(100cqh - 86px); ${scrollPane} overscroll-behavior: contain;
  padding: 5px; background: var(--fx-card); border: 1px solid var(--fx-border);
  border-radius: 13px; box-shadow: 0 12px 32px var(--fx-shadow-deep);
}
.fx-run-menu { width: min(234px, 100cqi - 12px); left: 50%; transform: translateX(-50%); }
.fx-more-menu { width: 136px; left: 5px; }
.fx-toolbar-group [role="menu"] button {
  display: flex; align-items: center; width: 100%; gap: 10px; border: 0; background: transparent;
  color: var(--fx-ink); border-radius: 8px; text-align: left; padding: 9px 10px; font-size: 13px; font-weight: 550;
}
.fx-toolbar-group [role="menu"] button:enabled:is(:hover, :focus-visible) { background: var(--fx-hover); }
.fx-toolbar-group .fx-more-menu [data-action="delete-node"] { color: var(--fx-red); }
.fx-run-menu button:disabled { opacity: .55; cursor: default; }
.fx-run-menu button svg { color: var(--fx-purple); }
.fx-run-menu small { display: block; color: var(--fx-muted); margin-top: 3px; font-size: 11px; font-weight: 400; }
.fx-run-menu .fx-reuse-upstream { font-size: 12px; font-weight: 450; padding-top: 6px; }
.fx-reuse-upstream svg { border-radius: 4px; border: 1px solid var(--fx-border-strong); stroke: transparent; }
.fx-reuse-upstream[aria-checked="true"] svg { background: var(--fx-purple); border-color: transparent; stroke: var(--fx-inverse); stroke-width: 3; }
.fx-zoom-bar { max-width: calc(100% - 24px); flex-wrap: wrap; }
.fx-canvas-wrap:not(.fx-history-canvas-wrap) .fx-zoom-bar { left: 50%; transform: translateX(-50%); width: max-content; }
.fx-history-canvas-wrap:has(.fx-playbar) .fx-zoom-bar { bottom: 94px; }
@container (max-width: 450px) {
  .fx-zoom-bar .fx-node-tools .fx-btn { width: 34px; height: 31px; padding: 0; justify-content: center; }
  .fx-node-tools .fx-btn > span, .fx-node-tools .fx-btn > svg:last-child { display: none; }
}
@container (max-width: 360px) {
  /* Five 44px touch targets fit beside the inspector even at the 560px breakpoint. */
  .fx-zoom-bar { max-width: calc(100% - 12px); }
  .fx-zoom-bar > .fx-btn { min-width: 34px; padding: 0; height: 31px; justify-content: center; }
  .fx-zoom-bar > .fx-btn span, .fx-zoom-sep { display: none; }
  .fx-more-menu { left: 50%; transform: translateX(-50%); }
}

.fx-runpanel {
  position: absolute; bottom: calc(100% + 8px); left: 50%; transform: translateX(-50%);
  width: min(430px, 100cqi - 24px); max-height: min(68cqh, 560px); overflow: auto; overscroll-behavior: contain;
  display: flex; flex-direction: column; background: var(--fx-card); border: 1px solid var(--fx-border);
  border-radius: 14px; box-shadow: 0 18px 48px var(--fx-shadow-deep); backdrop-filter: blur(12px); z-index: 22;
}
.fx-run-list { flex: none; max-height: min(22cqh, 180px); padding: 5px; ${scrollPane} border-bottom: 1px solid var(--fx-border); }
.fx-run-row {
  width: 100%; display: flex; align-items: center; gap: 9px; background: transparent; border: none;
  text-align: left; font-size: 12px; padding: 8px; border-radius: 7px; color: var(--fx-label);
}
.fx-run-row:hover { background: var(--fx-tint); }
.fx-run-source { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.fx-run-row time { margin-left: auto; white-space: nowrap; color: var(--fx-muted); font: 11px var(--fx-mono); }
.fx-run-head { display: flex; align-items: center; gap: 8px; padding: 9px 12px; border-bottom: 1px solid var(--fx-border); background: var(--fx-panel-2); }
.fx-run-head-title { font-size: 11.5px; font-weight: 650; color: var(--fx-ink); display: flex; align-items: center; gap: 7px; min-width: 0; }
.fx-run-head-spacer { flex: 1; }
.fx-run-body { ${scrollPane} padding: 11px 13px 13px; display: flex; flex-direction: column; gap: 9px; }
.fx-run-body > * { flex: 0 0 auto; }
.fx-run-output { margin: 0; padding: 8px 10px; border-radius: 8px; background: var(--fx-input); border: 1px solid var(--fx-border); font-family: var(--fx-mono); font-size: 11px; color: var(--fx-label); white-space: pre-wrap; word-break: break-word; max-height: 150px; ${scrollPane} }
.fx-run-events { display: flex; flex-direction: column; gap: 4px; max-height: 170px; ${scrollPane} }
.fx-run-event { display: flex; align-items: baseline; gap: 7px; font-size: 11px; color: var(--fx-muted); min-width: 0; }
.fx-run-event .fx-run-event-type { font-family: var(--fx-mono); font-size: 10px; color: var(--fx-faint); flex: 0 0 auto; }
.fx-run-event .fx-run-event-text { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.fx-run-event.err .fx-run-event-text { color: var(--fx-red); }
.fx-run-empty { color: var(--fx-faint); font-size: 11.5px; padding: 5px 1px; }
.fx-run-meta { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; font-size: 11px; color: var(--fx-faint); }
.fx-run-meta code { font-family: var(--fx-mono); font-size: 10.5px; color: var(--fx-muted); }
.fx-run-actions { display: flex; gap: 7px; flex-wrap: wrap; align-items: center; }
.fx-run-wait { padding: 9px 10px; border: 1px solid var(--fx-amber-line); border-radius: 9px; background: var(--fx-amber-bg); display: flex; flex-direction: column; gap: 7px; }
.fx-run-wait pre { margin: 0; max-height: 100px; ${scrollPane} font-size: 10.5px; white-space: pre-wrap; }
.fx-run-input { width: 100%; min-height: 54px; resize: vertical; background: var(--fx-input); border: 1px solid var(--fx-border); border-radius: 8px; padding: 7px 9px; font-family: var(--fx-mono); font-size: 11px; color: var(--fx-label); outline: none; }

.fx-badge { display: inline-flex; align-items: center; gap: 4px; padding: 1px 7px; border-radius: 999px; font-size: 10px; font-weight: 600; line-height: 18px; background: var(--fx-tint); color: var(--fx-label); white-space: nowrap; }
.fx-badge.completed { background: rgba(85, 201, 139, .13); color: var(--fx-green); }
.fx-badge.failed, .fx-badge.cancelled { background: rgba(242, 109, 109, .13); color: var(--fx-red); }
.fx-badge.waiting, .fx-badge.interrupted { background: rgba(245, 166, 35, .14); color: var(--fx-amber); }
.fx-badge.running { background: rgba(76, 125, 255, .16); color: var(--fx-blue); }

.fx-toast {
  position: absolute; left: 50%; top: 16px; transform: translateX(-50%); z-index: 60;
  padding: 9px 15px; border-radius: 10px; background: var(--fx-card); border: 1px solid var(--fx-border-strong); color: var(--fx-ink);
  font-size: 12px; box-shadow: 0 12px 34px var(--fx-shadow-deep); max-width: min(600px, 80%); text-align: center;
  animation: fx-toast-in .18s ease-out;
}
.fx-toast.error {
  border-color: var(--fx-red-line); background: var(--fx-red-bg); color: var(--fx-red);
  width: max-content; overflow-wrap: anywhere; text-wrap: balance;
}
.fx-toast.success { border-color: var(--fx-green-line); background: var(--fx-green-bg); color: var(--fx-green); }
@keyframes fx-toast-in { from { opacity: 0; transform: translate(-50%, -6px); } to { opacity: 1; transform: translate(-50%, 0); } }

.fx-empty-canvas {
  position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center;
  gap: 10px; text-align: center; padding: 30px; z-index: 5; pointer-events: none;
}
.fx-empty-canvas > * { pointer-events: auto; }
.fx-empty-icon { font-size: 28px; opacity: .8; }
.fx-empty-title { font-size: 15px; font-weight: 650; color: var(--fx-ink); }
.fx-empty-text { color: var(--fx-muted); font-size: 12px; max-width: 420px; line-height: 1.7; }

.fx-error-banner {
  position: absolute; left: 50%; top: 14px; transform: translateX(-50%); z-index: 50;
  max-width: min(680px, 84%); padding: 10px 14px; border-radius: 10px;
  border: 1px solid var(--fx-red-line); background: var(--fx-red-bg); color: var(--fx-red); font-size: 12px;
  white-space: pre-wrap; line-height: 1.5;
}

/* ---------- sidebar ---------- */
.fx-sidebar {
  width: ${DEFAULT_NAV_WIDTH}px; flex: none; min-height: 0; background: var(--fx-panel); border-left: 1px solid var(--fx-border);
  display: flex; flex-direction: column; min-width: 0;
}
.fx-edge-panel-left {
  position: absolute; inset: 0 auto 0 0; z-index: 25; max-width: 48%;
  border-left: none; border-right: 1px solid var(--fx-border);
}
.fx-editor-panel .fx-sidebar-inner { display: flex; flex-direction: column; min-height: 0; height: 100%; }
/* Anchor the toolbar to the entire editor. Its menus can extend over the sheet. */
@container workbench (width < 560px) {
  .fx-canvas-wrap:has(+ .fx-editor-panel) { container-type: normal; overflow: visible; }
  .fx-canvas-wrap:has(+ .fx-editor-panel:not(.fx-edge-panel)) .fx-canvas { bottom: 60%; }
  .fx-editor-panel {
    position: absolute; inset: 40% 0 72px; width: auto; max-width: none; z-index: 16;
    border: 0; border-block: 1px solid var(--fx-border);
  }
  .fx-editor-panel.fx-edge-panel { top: 52%; }
  .fx-editor-panel.fx-edge-panel-top { top: 0; bottom: 52%; }
  .fx-canvas-wrap .fx-zoom-bar { bottom: 8px; z-index: 28; }
  .fx-editor-panel .fx-side-head { padding: 8px 16px; }
}
@container workbench (width < 560px) and (height < 420px) {
  .fx-canvas-wrap:has(+ .fx-editor-panel:not(.fx-edge-panel)) .fx-canvas { bottom: 76%; }
  .fx-editor-panel:not(.fx-edge-panel) { top: 24%; }
  .fx-editor-panel .fx-sidebar-inner:has(.fx-side-head) { ${scrollPane} display: block; }
  .fx-editor-panel .fx-sidebar-inner:has(.fx-side-head) > .fx-side-scroll { overflow: visible; scrollbar-gutter: auto; }
  .fx-toolbar-group .fx-run-menu button { padding-block: 4px; }
}
@media (pointer: coarse) {
  .fx-zoom-bar > :is(.fx-btn, .fx-icon-btn), .fx-zoom-bar .fx-node-tools .fx-btn, .fx-toolbar-group [role="menu"] button,
  .fx-node-controls :is(button, summary) {
    min-width: 44px; min-height: 44px;
  }
  .fx-node-controls .fx-field-row { flex-wrap: wrap; }
  .fx-node-controls .fx-field-row .fx-dropdown { min-width: 100px; }
}
.fx-panel-close { margin-left: auto; }
.fx-side-head { padding: 22px 22px 14px; flex: 0 0 auto; }
.fx-side-title-row { display: flex; align-items: baseline; gap: 8px; }
.fx-side-title { font-size: 15px; font-weight: 700; color: var(--fx-ink); margin: 0; letter-spacing: .01em; }
.fx-side-count { color: var(--fx-faint); font-size: 11.5px; font-family: var(--fx-mono); }
.fx-side-hint { margin: 8px 0 14px; color: var(--fx-faint); font-size: 11.5px; line-height: 1.65; }
.fx-search {
  width: 100%; height: 42px; background: var(--fx-panel-2); border: 1px solid var(--fx-border); border-radius: 11px;
  padding: 0 13px; color: var(--fx-ink); font-size: 12.5px; outline: none;
}
.fx-search::placeholder { color: var(--fx-faint); }
.fx-search:focus { background: var(--fx-card); }
.fx-side-scroll { ${scrollPane} padding: 4px 16px 26px; display: flex; flex-direction: column; gap: 9px; min-height: 0; flex: 1; }
.fx-group-label { margin: 13px 6px 3px; font-size: 10px; font-weight: 700; letter-spacing: .12em; text-transform: uppercase; color: var(--fx-faint); }
.fx-group-label:first-child { margin-top: 4px; }
.fx-palette-card {
  display: flex; align-items: flex-start; gap: 12px; padding: 13px 13px 13px 14px;
  border: 1px solid var(--fx-border); border-radius: 14px; background: var(--fx-card-2);
  transition: transform .15s; cursor: default;
}
.fx-palette-card:hover { border-color: var(--fx-focus); background: var(--fx-panel-2); }
.fx-palette-icon { width: 38px; height: 38px; flex: 0 0 38px; border-radius: 11px; display: flex; align-items: center; justify-content: center; font-size: 18px; }
.fx-palette-body { flex: 1; min-width: 0; }
.fx-palette-head { display: flex; align-items: center; gap: 7px; flex-wrap: wrap; }
.fx-palette-title { font-size: 13px; font-weight: 650; color: var(--fx-ink); }
.fx-palette-kind { font-size: 9.5px; padding: 1px 6px; border-radius: 999px; color: var(--fx-muted); border: 1px solid var(--fx-border-strong); white-space: nowrap; }
.fx-palette-kind.trigger { color: var(--fx-amber); border-color: var(--fx-amber-line); background: rgba(245, 166, 35, .07); }
.fx-palette-origin { margin-top: 4px; }
.fx-palette-origin .fx-origin-plugin { color: var(--fx-muted); }
.fx-palette-desc { margin-top: 5px; font-size: 11px; line-height: 1.55; color: var(--fx-muted); display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.fx-palette-add {
  width: 29px; height: 29px; flex: 0 0 29px; border-radius: 9px; border: 1px solid var(--fx-border-strong); background: var(--fx-panel-2);
  color: var(--fx-ink); font-size: 18px; line-height: 1; display: inline-flex; align-items: center; justify-content: center; margin-top: 4px;
}
.fx-palette-add:hover { background: var(--fx-tint); border-color: var(--fx-focus); color: var(--fx-ink); }
.fx-palette-empty { color: var(--fx-faint); text-align: center; padding: 34px 10px; font-size: 12px; }

.fx-inspector { display: flex; flex-direction: column; gap: 13px; padding-top: 8px; }
.fx-back-btn { align-self: flex-start; margin: 2px 0 2px; }
.fx-inspector-head { display: flex; align-items: center; gap: 11px; padding: 2px 4px 2px 2px; }
.fx-inspector-icon { width: 38px; height: 38px; flex: 0 0 38px; border-radius: 11px; display: flex; align-items: center; justify-content: center; font-size: 18px; }
.fx-inspector-title-row { display: flex; align-items: center; gap: 7px; min-width: 0; }
.fx-inspector-title { font-size: 14px; font-weight: 650; color: var(--fx-ink); word-break: break-word; }
.fx-inspector-title-row .fx-inspector-title { min-width: 0; }
.fx-help-btn {
  width: 18px; height: 18px; flex: 0 0 18px; padding: 0; border-radius: 50%; border: 1px solid var(--fx-border-strong);
  background: var(--fx-panel-2); color: var(--fx-muted); font-family: var(--fx-mono); font-size: 11px; line-height: 1;
  display: inline-flex; align-items: center; justify-content: center;
}
.fx-help-btn:hover, .fx-help-btn.active { border-color: var(--fx-amber-line); color: var(--fx-amber); background: var(--fx-amber-bg); }
.fx-help-popover {
  padding: 10px 11px; border-radius: 9px; background: var(--fx-panel-2); border: 1px solid var(--fx-border);
  color: var(--fx-muted); font-size: 11px; line-height: 1.65; display: flex; flex-direction: column; gap: 6px;
}
.fx-help-desc { color: var(--fx-label); }
.fx-help-text { color: var(--fx-muted); }
.fx-inspector-type { overflow-wrap: anywhere; font-family: var(--fx-mono); font-size: 10.5px; color: var(--fx-faint); margin-top: 2px; }
.fx-inspector-origin { margin-top: 5px; }
.fx-inspector-origin .fx-origin-plugin { color: var(--fx-muted); }
.fx-inspector-note { padding: 9px 11px; border-radius: 9px; background: var(--fx-panel-2); border: 1px solid var(--fx-border); color: var(--fx-muted); font-size: 11px; line-height: 1.6; }
.fx-fields { display: flex; flex-direction: column; gap: 12px; }
.fx-field { display: flex; flex-direction: column; gap: 5px; }
.fx-field-label { display: flex; align-items: baseline; gap: 6px; font-size: 11.5px; color: var(--fx-label); font-weight: 550; }
.fx-field-row { display: flex; align-items: center; gap: 6px; min-width: 0; }
.fx-field-row > .fx-input { flex: 1; min-width: 0; }
.fx-field-row > .fx-choice { text-align: left; text-overflow: ellipsis; white-space: nowrap; overflow: hidden; }
.fx-choice[aria-expanded]::after { content: '⌄'; float: right; color: var(--fx-muted); }
.fx-output-rows, .fx-picker { display: grid; gap: 6px; min-width: 0; }
.fx-mini { border: 0; background: transparent; color: var(--fx-label); font-size: 11px; padding: 3px; white-space: nowrap; }
.fx-add-variable { margin-left: auto; color: var(--fx-blue); }
.fx-mini:hover, .fx-mini[aria-expanded=true] { background: var(--fx-hover); }
.fx-picker { background: var(--fx-card); border: 1px solid var(--fx-border); border-radius: 10px; padding: 8px; }
.fx-options { max-height: 210px; ${scrollPane} overscroll-behavior: contain; }
.fx-option { width: 100%; display: grid; gap: 3px; text-align: left; border: 0; background: transparent; padding: 7px; color: var(--fx-ink); font-size: 12px; border-radius: 6px; overflow-wrap: anywhere; }
.fx-option:hover, .fx-option:focus-visible { background: var(--fx-panel-2); }
.fx-option small, .fx-picker-note { font-size: 11px; color: var(--fx-muted); line-height: 1.5; }
.fx-picker-note { padding: 6px; }
.fx-field-req { color: var(--fx-amber); }
.fx-field-desc { font-size: 10.5px; line-height: 1.5; color: var(--fx-faint); }
.fx-input, .fx-textarea {
  width: 100%; background: var(--fx-input); border: 1px solid var(--fx-border); border-radius: 9px; color: var(--fx-ink);
  padding: 8px 10px; font-size: 12px; outline: none;
}
button.fx-dropdown:not([hidden]) {
  display: flex; align-items: center; gap: 12px; min-width: 0; text-align: left; padding-inline-end: 14px;
}
.fx-dropdown > span { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.fx-dropdown::after {
  content: ""; flex: none; width: 7px; height: 7px; margin-block-start: -3px;
  border: solid currentColor; border-width: 0 1.5px 1.5px 0; transform: rotate(45deg); color: var(--fx-muted);
}
.fx-dropdown[aria-expanded=true]::after { transform: rotate(225deg); margin-block-start: 3px; }
.fx-dropdown-list {
  position: fixed; z-index: 1000; padding: 4px; ${scrollPane} overscroll-behavior: contain;
  border: 1px solid var(--fx-border-strong); border-radius: 11px; background: var(--fx-card);
  color: var(--fx-ink); box-shadow: 0 6px 24px var(--fx-shadow-deep); font: 13px/1.45 var(--fx-sans);
}
.fx-dropdown-list [role=option] {
  display: flex; align-items: center; justify-content: space-between; gap: 10px;
  padding: 7px 10px; border-radius: 7px; overflow-wrap: anywhere;
}
.fx-dropdown-list [aria-selected=true]::after { content: "✓"; flex: none; }
.fx-dropdown-list [aria-disabled=true] { cursor: default; color: var(--fx-faint); }
.fx-dropdown-list .active { background: var(--fx-tint); }
@media (forced-colors: active) {
  .fx-dropdown-list .active { outline: 1px solid Highlight; }
}
.fx-textarea { min-height: 74px; resize: vertical; font-family: var(--fx-mono); font-size: 11px; line-height: 1.55; }
.fx-textarea.invalid { border-color: var(--fx-red-line); }
.fx-field-error { color: var(--fx-red); font-size: 10.5px; }
.fx-schedule-tabs, .fx-schedule-days, .fx-schedule-row {
  display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px;
}
.fx-schedule-tabs { padding: 3px; gap: 3px; background: var(--fx-input); border: 1px solid var(--fx-border); border-radius: 10px; }
.fx-schedule-days { grid-template-columns: repeat(7, minmax(0, 1fr)); gap: 5px; }
.fx-schedule-tabs button, .fx-schedule-days button {
  padding: 6px 0; color: var(--fx-muted); background: transparent; border: 1px solid transparent;
  border-radius: 7px; font-size: 12px; font-weight: 550;
}
.fx-schedule-days button { background: var(--fx-input); border-color: var(--fx-border); }
.fx-schedule-tabs button:hover, .fx-schedule-days button:hover { color: var(--fx-ink); background: var(--fx-tint); }
.fx-schedule-tabs button[aria-selected="true"], .fx-schedule-days button[aria-pressed="true"] {
  color: var(--fx-amber); border-color: var(--fx-amber-line); background: var(--fx-amber-bg);
}
.fx-schedule-days [aria-disabled="true"] { cursor: default; }
.fx-schedule-panel:not([hidden]), .fx-schedule-details { display: grid; gap: 10px; min-width: 0; }
.fx-schedule-panel { padding-top: 5px; overflow-wrap: anywhere; }
.fx-schedule-panel .fx-input { min-width: 0; min-height: 36px; }
.fx-check { display: inline-flex; align-items: center; gap: 7px; font-size: 12px; color: var(--fx-label); }
.fx-check input { accent-color: var(--fx-amber); }
.fx-inspector-actions { display: flex; gap: 8px; margin-top: 8px; flex-wrap: wrap; }
.fx-kv { display: grid; grid-template-columns: 72px minmax(0, 1fr); gap: 6px 9px; font-size: 11.5px; }
.fx-kv dt { color: var(--fx-faint); }
.fx-kv dd { margin: 0; color: var(--fx-label); word-break: break-all; font-family: var(--fx-mono); font-size: 11px; }

/* ---------- run history on the workflow canvas ---------- */
.fx-active-run { display: contents; }
.fx-history-topbar .fx-top-actions { flex: none; margin-left: auto; }
.fx-history-title { margin: 0; min-width: 0; display: flex; align-items: center; gap: 8px; white-space: nowrap; font-weight: 700; font-size: 13px; color: var(--fx-ink); }
.fx-history-title .fx-wf-meta { color: var(--fx-faint); font-weight: 400; }
.fx-history-browse { min-width: max-content; }
.fx-history-browse span { padding-left: 8px; margin-left: 3px; border-left: 1px solid var(--fx-border-strong); color: var(--fx-label); font: 11px var(--fx-mono); }

/* ---------- execution history query ---------- */
.fx-run-picker {
  width: min(720px, 95vw); height: min(688px, 91vh); max-height: 95vh;
  padding: 0; background: var(--fx-panel); color: var(--fx-ink); border: 1px solid var(--fx-border-strong);
  border-radius: 16px; box-shadow: 0 24px 80px var(--fx-shadow-deep);
}
.fx-run-picker[open] { display: flex; flex-direction: column; }
.fx-run-picker::backdrop { background: var(--fx-scrim); }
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
.fx-run-filter > span { width: 64px; color: var(--fx-muted); }
.fx-run-filter button { border: 0; background: transparent; color: var(--fx-label); padding: 4px 10px; border-radius: 6px; }
.fx-run-filter button:hover, .fx-run-result:hover { color: var(--fx-ink); background: var(--fx-tint); }
.fx-run-filter [aria-pressed="true"], .fx-run-result[aria-current] { background: var(--fx-amber-bg); color: var(--fx-amber); }
.fx-run-columns, .fx-run-result {
  display: grid; grid-template-columns: 164px 78px minmax(0, 1fr) 100px 32px; align-items: center;
  gap: 8px; padding: 0 20px; font-size: 12px; text-align: left;
}
.fx-run-columns {
  margin-top: 14px; height: 34px; flex: none; color: var(--fx-muted); background: var(--fx-panel-2);
  border-block: 1px solid var(--fx-border);
}
.fx-run-results { flex: 1; min-height: 84px; ${scrollPane} overscroll-behavior: contain; }
.fx-run-columns { overflow: hidden; scrollbar-gutter: stable; }
.fx-run-result {
  width: 100%; min-height: clamp(36px, calc(9.1vh - 28px), 41px); border: 0; border-bottom: 1px solid var(--fx-border);
  color: var(--fx-ink); background: transparent; font-variant-numeric: tabular-nums;
}
.fx-run-result .fx-badge { justify-self: start; font-size: 11px; }
.fx-run-result code { font: 12px var(--fx-mono); color: var(--fx-label); }
.fx-run-result > :last-child { justify-self: end; }
.fx-run-result svg { color: var(--fx-muted); }
.fx-run-result:focus-visible { outline-offset: -2px; }
.fx-run-message { height: 100%; display: flex; align-items: center; justify-content: center; gap: 12px; color: var(--fx-muted); }
.fx-run-pages { border-top: 1px solid var(--fx-border); padding-block: 12px; color: var(--fx-label); font-size: 12px; }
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
  .fx-run-result .fx-run-source { color: var(--fx-muted); }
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
  box-shadow: 0 0 0 2px rgba(245, 166, 35, 0.2), 0 0 36px rgba(245, 166, 35, 0.16), 0 16px 40px var(--fx-shadow-deep);
}
.fx-history-node-foot { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-top: 10px; padding-top: 8px; border-top: 1px dashed var(--fx-border); }
.fx-history-node-state { display: inline-flex; align-items: center; gap: 5px; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 10.5px; font-weight: 650; color: var(--fx-label); }
.fx-history-node-state::before { content: ''; width: 6px; height: 6px; flex: 0 0 6px; border-radius: 50%; background: currentColor; box-shadow: 0 0 8px currentColor; }
.fx-history-node-meta { flex: 0 0 auto; color: var(--fx-faint); font-family: var(--fx-mono); font-size: 9.5px; white-space: nowrap; }
.fx-history-node-io { display: flex; flex-direction: column; gap: 4px; margin-top: 8px; }
.fx-history-io-row { display: flex; align-items: baseline; gap: 6px; min-width: 0; font-family: var(--fx-mono); font-size: 9.5px; line-height: 1.45; }
.fx-history-io-key { flex: 0 0 auto; color: var(--fx-faint); letter-spacing: .02em; }
.fx-history-io-val { min-width: 0; color: var(--fx-label); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.fx-hstate-completed { color: var(--fx-green); }
.fx-hstate-failed { color: var(--fx-red); }
.fx-hstate-waiting, .fx-hstate-interrupted, .fx-hstate-entry { color: var(--fx-amber); }
.fx-hstate-running { color: var(--fx-blue); }
.fx-hstate-cancelled, .fx-hstate-future, .fx-hstate-unexecuted { color: var(--fx-muted); }
.fx-hstate-unmapped { color: var(--fx-amber); }
.fx-edge-history-active { stroke: var(--fx-accent); stroke-width: 2.4; opacity: .95; }
.fx-edge-history-dim { opacity: .22; }
.fx-edge-line.fx-edge-flow-edge { stroke: var(--fx-edge-active); stroke-width: 2.8; opacity: 1; }
.fx-edge-flow {
  fill: none; stroke: var(--fx-edge-active); stroke-width: 2.6; stroke-linecap: round;
  stroke-dasharray: 8 10; opacity: .95; pointer-events: none;
  animation: fx-flow-dash .65s linear infinite;
  filter: drop-shadow(0 0 3px rgba(245, 166, 35, 0.55));
}
.fx-flow-dot { fill: #fff1c9; stroke: var(--fx-accent); stroke-width: 1; pointer-events: none; filter: drop-shadow(0 0 6px rgba(245, 166, 35, 0.95)); }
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
  padding: 9px 11px 10px; border-radius: 14px; background: var(--fx-card);
  border: 1px solid var(--fx-border-strong); box-shadow: 0 14px 38px var(--fx-shadow-deep);
  backdrop-filter: blur(12px); z-index: 24;
}
.fx-playbar-row { display: flex; align-items: center; gap: 6px; min-width: 0; }
.fx-playbar .fx-icon-btn { width: 27px; height: 27px; font-size: 14px; }
.fx-play-btn { padding: 5px 11px; }
.fx-playbar-count { flex: 0 0 auto; margin-left: 5px; font-family: var(--fx-mono); font-size: 10.5px; color: var(--fx-label); white-space: nowrap; }
.fx-playbar-info { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 11px; color: var(--fx-muted); }
.fx-play-speed { flex: 0 0 auto; height: 24px; padding: 2px 8px; border: 1px solid var(--fx-border); border-radius: 7px; background-color: var(--fx-input); color: var(--fx-label); font-size: 10.5px; outline: none; }
.fx-playbar-progress { height: 3px; border-radius: 999px; background: var(--fx-tint); overflow: hidden; }
.fx-playbar-progress > span { display: block; height: 100%; border-radius: inherit; background: linear-gradient(90deg, #e99a26, #f6b649); transition: width .2s linear; }

.fx-history-scroll { gap: 11px; }
.fx-history-kv { grid-template-columns: 58px minmax(0, 1fr); }
.fx-history-block { display: flex; flex-direction: column; gap: 5px; }
.fx-history-block-title { display: flex; align-items: center; gap: 6px; font-size: 11px; font-weight: 650; color: var(--fx-label); }
.fx-history-error-block .fx-history-block-title { color: var(--fx-red); }
.fx-history-error-code { font-family: var(--fx-mono); font-size: 10.5px; line-height: 1.5; color: var(--fx-red); word-break: break-word; }
.fx-history-note { font-size: 10.5px; line-height: 1.6; color: var(--fx-muted); }
.fx-danger-text { color: var(--fx-red) !important; }
.fx-history-snapshot-note { padding: 8px 10px; border: 1px solid var(--fx-amber-line); border-radius: 9px; background: var(--fx-amber-bg); color: var(--fx-amber); font-size: 10.5px; line-height: 1.55; }
.fx-history-section-title { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-top: 4px; padding-top: 4px; font-size: 11.5px; font-weight: 700; color: var(--fx-ink); }
.fx-history-timeline { display: flex; flex-direction: column; gap: 5px; }
.fx-history-step {
  width: 100%; display: flex; align-items: flex-start; gap: 8px; padding: 8px 9px;
  text-align: left; color: inherit; background: var(--fx-card-2); border: 1px solid var(--fx-border); border-radius: 10px;
  transition: opacity .15s;
}
.fx-history-step:hover:not(:disabled) { border-color: var(--fx-focus); background: var(--fx-tint); }
.fx-history-step.selected { border-color: rgba(245, 166, 35, 0.62); background: var(--fx-amber-bg); box-shadow: inset 0 0 0 1px rgba(245, 166, 35, 0.12); }
.fx-history-step.pending { opacity: .36; cursor: default; }
.fx-history-step-index { flex: 0 0 28px; padding-top: 1px; font-family: var(--fx-mono); font-size: 9.5px; color: var(--fx-faint); }
.fx-history-step-dot { flex: 0 0 7px; width: 7px; height: 7px; margin-top: 5px; border-radius: 50%; background: var(--fx-faint); }
.fx-history-step-dot.completed, .fx-history-attempt-dot.completed { background: #55c98b; }
.fx-history-step-dot.failed, .fx-history-attempt-dot.failed { background: #f26d6d; }
.fx-history-step-dot.waiting, .fx-history-step-dot.interrupted, .fx-history-attempt-dot.waiting, .fx-history-attempt-dot.interrupted { background: #f5a623; }
.fx-history-step-dot.running, .fx-history-attempt-dot.running { background: #4c7dff; }
.fx-history-step-main { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 3px; }
.fx-history-step-title { display: flex; align-items: center; flex-wrap: wrap; gap: 5px; font-size: 11.5px; font-weight: 650; color: var(--fx-ink); }
.fx-history-step-type { font-family: var(--fx-mono); font-size: 9px; font-weight: 400; color: var(--fx-faint); }
.fx-history-step-sub { font-size: 10px; line-height: 1.45; color: var(--fx-muted); }
.fx-history-step-preview { font-family: var(--fx-mono); font-size: 9.5px; line-height: 1.45; color: var(--fx-muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.fx-history-step .fx-badge { font-size: 9px; line-height: 16px; padding: 1px 6px; }
.fx-history-legend { padding-top: 4px; font-size: 10.5px; line-height: 1.6; color: var(--fx-faint); }
.fx-history-step-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 7px; }
.fx-history-loop-context { display: flex; flex-wrap: wrap; align-items: baseline; gap: 6px; padding: 7px 9px; border: 1px solid var(--fx-border); border-radius: 8px; background: var(--fx-card-2); font-family: var(--fx-mono); font-size: 10px; color: var(--fx-label); }
.fx-history-prev { width: 100%; display: flex; align-items: center; gap: 8px; padding: 9px 10px; text-align: left; color: inherit; background: var(--fx-card-2); border: 1px solid var(--fx-border); border-radius: 10px; }
.fx-history-prev:hover { border-color: var(--fx-focus); background: var(--fx-tint); }
.fx-history-prev-main { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 3px; }
.fx-history-prev-title { font-size: 11px; font-weight: 600; color: var(--fx-ink); }
.fx-history-prev-preview { font-family: var(--fx-mono); font-size: 9.5px; color: var(--fx-muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.fx-history-prev-go { flex: 0 0 auto; font-size: 10px; color: var(--fx-amber); }
.fx-history-attempt { display: flex; align-items: center; gap: 6px; font-size: 10.5px; line-height: 1.6; color: var(--fx-label); }
.fx-history-attempt-dot { width: 6px; height: 6px; flex: 0 0 6px; border-radius: 50%; background: var(--fx-faint); }
.fx-history-config { overflow: hidden; border: 1px solid var(--fx-border); border-radius: 9px; background: var(--fx-card-2); }
.fx-history-config summary { padding: 8px 10px; font-size: 10.5px; color: var(--fx-muted); user-select: none; }
.fx-history-config pre { margin: 0; max-height: 180px; border: 0; border-top: 1px solid var(--fx-border); border-radius: 0; }
.fx-history-loop-iteration { display: flex; flex-direction: column; gap: 6px; padding: 8px 9px; border: 1px solid var(--fx-border); border-radius: 10px; background: var(--fx-card-2); }
.fx-history-loop-iteration-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; font-size: 10.5px; font-weight: 650; color: var(--fx-label); }
.fx-history-loop-steps { display: flex; flex-direction: column; gap: 5px; }
.fx-history-loop-steps .fx-history-step { background: var(--fx-card-2); }

.fx-node-run-context { display: flex; flex-direction: column; gap: 8px; padding: 10px 11px; border: 1px solid var(--fx-border); border-radius: 11px; background: var(--fx-card-2); }
.fx-inspector .fx-fields:has(+ [data-node-run-context-slot] [data-targeted]) { order: 1; }
.fx-node-run-context[data-targeted] .fx-node-run-context-pre { max-height: 175px; font-size: 11px; }
.fx-node-run-context[data-targeted] { overflow-wrap: anywhere; }
.fx-node-run-context-head { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; }
.fx-node-run-context-title { font-size: 11px; font-weight: 650; color: var(--fx-label); }
.fx-node-run-context-head .fx-btn { margin-left: auto; padding: 4px 6px; font-size: 10.5px; }
.fx-node-run-context-meta { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; }
.fx-node-run-context-block { display: flex; flex-direction: column; gap: 4px; }
.fx-node-run-context-label { font-size: 10px; font-weight: 650; letter-spacing: .02em; color: var(--fx-muted); }
.fx-node-run-context-pre { max-height: 84px; padding: 6px 8px; font-size: 10px; }
.fx-node-run-context-empty { font-size: 10.5px; line-height: 1.55; color: var(--fx-faint); }
.fx-node-run-context-prev { display: flex; flex-direction: column; gap: 2px; padding: 7px 8px; border: 1px solid var(--fx-border); border-radius: 8px; background: var(--fx-input); }
.fx-node-run-context-prev-title { font-size: 10.5px; font-weight: 600; color: var(--fx-ink); }
.fx-node-run-context-prev-text { font-family: var(--fx-mono); font-size: 9.5px; color: var(--fx-muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }

@media (max-width: 1100px) {
  .fx-wf-meta { display: none; }
}
@media (max-width: 820px) {
  .fx-topbar { gap: 8px; padding: 0 10px; }
  .fx-playbar { width: calc(100% - 24px); }
  .fx-playbar-info { display: none; }
}
@media (max-width: 760px) {
  #flowx-root { height: 100dvh; }
}
/* Keep the same header and full-width footer tracks on every compact page. */
.fx-shell.fx-compact {
  display: grid;
  grid-template: var(--fx-compact-header) minmax(0, 1fr) auto / auto minmax(0, 1fr) auto auto auto auto;
  .fx-shell-nav { display: contents; }
  .fx-shell-main, .fx-page-sidebar { grid-area: 2 / 1 / 3 / -1; }
  .fx-nav-resizer { display: none; }
  .fx-brand-row {
    grid-area: 1 / 1 / 2 / -1; grid-template: var(--fx-title-height) / subgrid;
    padding-inline: var(--fx-title-start) var(--fx-title-end); background: var(--fx-paper); border-bottom: 1px solid var(--fx-border);
  }
  &:has(> .fx-panel-toggle) .fx-brand-row { padding-inline-end: calc(var(--fx-title-end) + 32px); }
  .fx-brand-row > * { grid-row: 1; z-index: 31; }
  .fx-nav-trigger { grid-column: 1; }
  .fx-theme-picker { grid-column: 3; width: 34px; height: 34px; margin: 0 3px 0 0; }
  .fx-open-settings { grid-column: 4; width: 34px; height: 34px; margin: 0; padding: 8px; justify-content: center; }
  .fx-open-settings span { display: none; }
  .fx-settings-actions { grid-column: 5; }
  .fx-desktop-actions { grid-column: 6; margin: 0 0 0 3px; }
  .fx-nav-brand {
    position: absolute; top: calc(var(--fx-compact-header) + 10px); left: 8px; z-index: 82; pointer-events: none;
  }
  .fx-shell-nav[data-sidebar="closed"] .fx-nav-brand { display: none; }
  .fx-nav-list {
    grid-area: 3 / 1 / 4 / -1; justify-content: center; justify-content: safe center;
    min-height: var(--fx-compact-footer);
    max-height: calc(var(--fx-compact-footer) + ${TAB_SIZE + TAB_GAP}px);
    padding: 6px 8px calc(6px + env(safe-area-inset-bottom, 0px));
    border: 0; border-top: 1px solid var(--fx-border);
    background: var(--fx-paper); color: var(--fx-label);
  }
  .fx-nav-overflow:not([hidden]) { top: auto; bottom: 100%; }
  .fx-shell-nav:has(.fx-page-sidebar:not(:empty)) .fx-nav-toggle { display: grid; }
  .fx-shell-nav[data-sidebar="open"] .fx-nav-toggle { visibility: hidden; }
  /* Keep the overlay laid out so the cache can read and restore nested scroll offsets. */
  .fx-shell-nav[data-sidebar="closed"] .fx-page-sidebar { visibility: hidden; }
  .fx-shell-nav[data-sidebar="open"] .fx-nav-scrim {
    display: block; grid-area: 2 / 1 / -1 / -1; background: var(--fx-scrim); z-index: 80;
  }
  .fx-page-sidebar:has(.fx-workflow-tree, .ag-side) { width: min(265px, 100vw - 112px); }
  .fx-page-sidebar {
    z-index: 81; width: min(265px, 84vw);
    /* Reserve the wordmark above the scrollport even when the sidebar itself scrolls. */
    border-block-start: var(--fx-title-height) solid transparent;
    background: var(--fx-paper); padding: 0 8px; box-shadow: 4px 0 18px var(--fx-shadow);
  }
}
/* Only the compact shell needs a title while the workflow list is hidden. */
.fx-shell.fx-nav-moving:has(.fx-workflow-title) { --fx-compact-header: 0px; }
.fx-shell.fx-compact:has(.fx-workflow-title) {
  .fx-shell-main, .fx-editor {
    display: grid; grid-area: 1 / 1 / 3 / -1; grid-template: subgrid / subgrid;
  }
  .fx-editor { container: normal; position: relative; background: transparent; }
  .fx-workflow-title {
    display: block; grid-area: 1 / 2; align-self: center; min-width: 0; margin: 0 10px;
    font-size: 15px; font-weight: 600; overflow: hidden; white-space: nowrap; text-overflow: ellipsis;
  }
  .fx-main { grid-area: 2 / 1 / 3 / -1; }
}
@media (max-width: 850px) {
  .fx-history-topbar { height: auto; flex-basis: auto; flex-wrap: wrap; padding-block: 8px; }
  .fx-history-title { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
  .fx-history-topbar .fx-top-divider, .fx-history-topbar .fx-top-spacer { display: none; }
}
`

function wordmark() {
  const mark = h('svg', {
    viewBox: '0 0 114 32', role: 'img', 'aria-label': 'Flowx',
    fill: 'none', stroke: 'currentColor', 'stroke-width': 5.4,
    'stroke-linecap': 'round', 'stroke-linejoin': 'round',
  },
    h('path', { d: 'M3 28L6 10Q7 4.5 13 4.5H21M5 16H17' }),
    h('path', { d: 'M30 3.5L27 22Q26.2 27 29 28' }),
    h('path', { d: 'M47 10.5C35.5 10.5 33 28.5 44.5 28.5S58.5 10.5 47 10.5Z' }),
    h('path', { d: 'M63 11V23C63 31 69 30 71 23L75 11.5L76.5 23C77.5 32 83.5 29 86.5 20Q88 15 88 11' }),
    h('path', { d: 'M97 11C102 12.5 101 26.5 107.5 28M111 11C106 13 99 26 93 28' }))
  return h('div', { class: 'fx-nav-brand' }, mark)
}

const themes = {
  system: ['跟随系统', 'M5 3h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Zm7 14v4m-4 0h8'],
  light: ['浅色', 'M17 12a5 5 0 1 1-10 0 5 5 0 0 1 10 0M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19m0-14-1.5 1.5m-11 11L5 19'],
  dark: ['深色', 'M21 14a9 9 0 1 1-11-11 9 9 0 0 0 11 11Z'],
}

const themeOrder = Object.keys(themes)
const nextTheme = value => themeOrder[(themeOrder.indexOf(value) + 1) % themeOrder.length]

function applyTheme(element, theme) {
  element.dataset.fxTheme = theme
  element.style.colorScheme = theme === 'system' ? 'light dark' : theme
}

function themePicker(ctx, save) {
  const button = el('button', 'fx-theme-picker')
  button.type = 'button'
  button.dataset.tooltip = ''
  const root = document.documentElement
  let wave

  function render() {
    const [name, path] = themes[button.value]
    button.setAttribute('aria-label', t('外观主题 · ') + t(name) + t('，点击切换到') + t(themes[nextTheme(button.value)][0]))
    button.replaceChildren(navIcon(path))
    // Native color-scheme also follows live OS changes in system mode.
    applyTheme(root, button.value)
    button.dispatchEvent(new document.defaultView.Event('themechange'))
  }

  function clearWave(cancel = true) {
    if (!wave) return
    if (wave.frame !== undefined) window.cancelAnimationFrame(wave.frame)
    if (cancel) wave.transition?.skipTransition()
    clearTimeout(wave.timer)
    wave = undefined
    root.classList.remove('fx-theme-wave')
    root.style.removeProperty('--fx-wave-origin')
    root.style.removeProperty('--fx-wave-reach')
    root.style.removeProperty('--fx-wave-timing')
  }

  function cycle() {
    clearWave()
    button.value = nextTheme(button.value)
    save('theme', button.value)
    if (!window.requestAnimationFrame || !window.CSS?.registerProperty ||
        window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      return render()
    }

    const rect = button.getBoundingClientRect()
    const x = rect.left + rect.width / 2
    const y = rect.top + rect.height / 2
    const reach = Math.hypot(Math.max(x, window.innerWidth - x), Math.max(y, window.innerHeight - y))
    const duration = Math.round(Math.min(980, 590 + reach * .2))
    const current = {}
    wave = current
    function update() {
      if (wave !== current) return
      root.style.setProperty('--fx-wave-origin', x + 'px ' + y + 'px')
      root.style.setProperty('--fx-wave-reach', Math.ceil(reach) + 'px')
      root.style.setProperty('--fx-wave-timing', duration + 'ms cubic-bezier(.3,.37,.38,.98)')
      root.classList.add('fx-theme-wave')
      render()
    }
    function start() {
      const finish = () => { if (wave === current) clearWave(false) }
      if (document.startViewTransition) {
        try {
          current.transition = document.startViewTransition(update)
          current.transition.ready.catch(() => {}) // A rapid second click may skip the snapshot.
          current.transition.finished.then(finish, finish)
          return
        } catch { /* Fall back to the live ripple when a snapshot cannot start. */ }
      }
      update()
      current.timer = setTimeout(finish, duration)
    }
    // Count every click, but only snapshot the final choice within one frame.
    current.frame = window.requestAnimationFrame(start)
  }

  function apply(value) {
    clearWave()
    button.value = Object.hasOwn(themes, value) ? value : 'system'
    render()
  }
  apply(ctx.manifest.preferences?.theme)
  ctx.on('locale/change', render)
  button.onclick = cycle
  ctx.storage.onChange(key => {
    if (key && key !== 'theme') return
    const theme = ctx.manifest.preferences?.theme ?? 'system'
    if (theme !== button.value) apply(theme)
  })
  return {
    button,
    choose(value) {
      apply(value)
      save('theme', button.value)
    },
    dispose() {
      clearWave()
      button.onclick = null
    },
  }
}

function installNavResizer(nav, compact, ctx, save) {
  const handle = el('div', 'fx-nav-resizer')
  handle.tabIndex = 0
  handle.dataset.tooltip = t('拖动调整左栏宽度，双击恢复默认宽度')
  handle.setAttribute('role', 'separator')
  handle.setAttribute('aria-label', t('左栏宽度'))
  handle.setAttribute('aria-orientation', 'vertical')
  handle.setAttribute('aria-valuemin', MIN_NAV_WIDTH)
  nav.append(handle)

  function savedWidth() {
    const value = ctx.manifest.preferences?.navWidth
    return Number.isFinite(value) && value >= MIN_NAV_WIDTH ? value : DEFAULT_NAV_WIDTH
  }
  let preferredWidth = savedWidth()
  function saveWidth() {
    save('navWidth', preferredWidth === DEFAULT_NAV_WIDTH ? undefined : preferredWidth)
  }
  ctx.storage.onChange(key => {
    if (drag || (key && key !== 'navWidth')) return
    preferredWidth = savedWidth()
    render()
  })
  let drag
  const maxWidth = () => Math.max(MIN_NAV_WIDTH, Math.floor(window.innerWidth / 2))
  const width = () => Math.min(preferredWidth, maxWidth())
  let renderedWidth, renderedMax
  function render() {
    const limit = maxWidth()
    const current = Math.min(preferredWidth, limit)
    if (renderedMax !== limit) {
      renderedMax = limit
      handle.setAttribute('aria-valuemax', limit)
    }
    if (renderedWidth === current) return
    renderedWidth = current
    nav.style.setProperty('--fx-nav-width', current + 'px')
    handle.setAttribute('aria-valuenow', current)
  }
  function resize(value) {
    preferredWidth = Math.max(MIN_NAV_WIDTH, Math.min(value, maxWidth()))
    render()
    if (!drag) saveWidth()
  }
  function stopDrag() {
    if (!drag) return
    if (handle.hasPointerCapture(drag.id)) handle.releasePointerCapture(drag.id)
    drag = undefined
    handle.classList.remove('dragging')
    saveWidth()
  }
  handle.onpointerdown = event => {
    if (compact?.matches || event.button !== 0 || drag) return
    event.preventDefault()
    handle.setPointerCapture(event.pointerId)
    drag = { id: event.pointerId, x: event.clientX, width: width() }
    handle.classList.add('dragging')
  }
  handle.onpointermove = event => {
    if (drag?.id === event.pointerId) resize(drag.width + event.clientX - drag.x)
  }
  handle.onpointerup = handle.onpointercancel = handle.onlostpointercapture = event => {
    if (drag?.id === event.pointerId) stopDrag()
  }
  handle.ondblclick = () => resize(DEFAULT_NAV_WIDTH)
  handle.onkeydown = event => {
    if (event.key === 'ArrowLeft') resize(width() - 10)
    else if (event.key === 'ArrowRight') resize(width() + 10)
    else if (event.key === 'Home') resize(MIN_NAV_WIDTH)
    else if (event.key === 'End') resize(maxWidth())
    else return
    event.preventDefault()
  }
  render()
  function onResize() {
    if (!compact?.matches) render()
  }
  function onBreakpoint() {
    stopDrag()
    onResize()
  }
  window.addEventListener('resize', onResize)
  compact?.addEventListener('change', onBreakpoint)
  return () => {
    stopDrag()
    window.removeEventListener('resize', onResize)
    compact?.removeEventListener('change', onBreakpoint)
  }
}

const PAGE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/

const NO_WINDOW_DRAG = [
  'button', 'a', 'input', 'textarea', 'select', 'option', 'label', 'summary', 'iframe',
  'video', 'audio', 'canvas', 'dialog', '[popover]', '[contenteditable]', '[draggable=true]',
  '[tabindex]:not(.fx-shell-main[tabindex="-1"])', '[data-action]', '[data-no-drag]', '[aria-haspopup]', '[aria-expanded]',
  ...'button link tab switch checkbox radio menuitem menuitemcheckbox menuitemradio option combobox listbox slider textbox searchbox spinbutton scrollbar separator treeitem gridcell'.split(' ').map(role => `[role="${role}"]`),
].join(',')

function canDragWindow(shell, event) {
  if (event.defaultPrevented || event.button !== 0 || event.clientY < 0 ||
      event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return false
  const bar = event.target.closest(TITLE_BAR)
  if (!bar && event.clientY >= WINDOW_DRAG_HEIGHT) return false
  let aboveRegion = false
  for (const node of event.composedPath()) {
    if (node === shell) break
    if (!(node instanceof Element)) continue
    if (node.matches(NO_WINDOW_DRAG) || node.isContentEditable) return false
    // React adds an onclick to the mount above the title bar or settings pane.
    if (aboveRegion) continue
    if (node.onclick || node.onmousedown || node.onpointerdown || node.ondblclick) return false
    // An inline drag handle can still signal interactivity under the shell cursor rule.
    const cursor = node.style?.cursor || window.getComputedStyle(node).cursor
    if (cursor && cursor !== 'auto' && cursor !== 'default') return false
    if (node === bar || node.classList.contains('fx-settings')) aboveRegion = true
  }
  return true
}

function windowDrag(desktop, event) {
  if (!canDragWindow(event.currentTarget, event)) return
  event.preventDefault()
  const action = event.detail === 2 ? desktop.toggleMaximize() : desktop.startDragging()
  action.catch(error => console.error(t('窗口操作失败'), error))
}

function installFocusIndicators() {
  const root = document.documentElement
  const pointer = () => root.removeAttribute('data-fx-keyboard')
  function keyboard(event) {
    if (event.isComposing || event.metaKey || event.ctrlKey) return
    if (event.key !== 'Tab') {
      // Typing or moving the caret after a click is still text editing.
      if (event.target.isContentEditable || event.target.matches?.('textarea, input:not([type=range])')) return
      if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'Enter', ' ', 'F10', 'ContextMenu'].includes(event.key)) return
    }
    root.toggleAttribute('data-fx-keyboard', true)
  }
  document.addEventListener('pointerdown', pointer, true)
  document.addEventListener('keydown', keyboard, true)
  return () => {
    document.removeEventListener('pointerdown', pointer, true)
    document.removeEventListener('keydown', keyboard, true)
    pointer()
  }
}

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
    const disposeFocus = installFocusIndicators()
    const disposeTooltips = installTooltips()
    const disposeTitleScroll = installTitleScroll(shell)
    const originalTitle = document.title
    const nav = el('aside', 'fx-shell-nav')
    nav.setAttribute('aria-label', t('工作台侧栏'))
    const skip = el('a', 'fx-skip-main', t('跳到主要内容'))
    skip.href = '#fx-main-content'
    nav.append(skip)
    const brand = el('div', 'fx-brand-row')
    function save(key, value) {
      const prefs = ctx.manifest.preferences ??= {}
      prefs[key] = value
      const write = value === undefined ? ctx.storage.delete(key) : ctx.storage.set(key, value)
      write.catch(error => console.error(t('偏好保存失败'), error))
    }
    const theme = themePicker(ctx, save)
    const fontSettings = installFonts(ctx, save)
    brand.append(wordmark(), theme.button)
    const desktop = ctx.get('desktop')
    if (desktop) {
      shell.classList.add('fx-desktop')
      shell.addEventListener('mousedown', event => windowDrag(desktop, event))
    }
    nav.append(brand)

    const settings = el('button', 'fx-side-row fx-open-settings')
    settings.dataset.nav = 'settings'
    settings.dataset.tooltip = ''
    settings.setAttribute('aria-label', t('设置'))
    const gear = settingsIcon()
    settings.append(gear.node, el('span', '', t('设置')))
    settings.onclick = () => navigate('settings')
    const navList = el('nav', 'fx-nav-list')
    navList.setAttribute('aria-label', t('页面导航'))
    const tabs = installNavTabs(navList, TAB_SIZE, TAB_GAP, {
      select: selectNav,
      onMenuOpen: () => pageTransition?.skipTransition(),
      onHide: id => setHidden(id, true),
      onReorder(ids) {
        // Hidden and temporarily absent pages both keep their slots.
        const visible = new Set(ids)
        let index = 0
        save('navOrder', navOrder().map(id => visible.has(id) ? ids[index++] : id))
      },
    })
    const highlight = el('span', 'fx-nav-highlight')
    highlight.setAttribute('aria-hidden', 'true')
    let slide
    function selectNav(button, animate) {
      if (!button) return highlight.remove()
      if (highlight.parentElement === button) return
      // Read the in-flight position before reparenting so rapid clicks retarget smoothly.
      const from = animate && highlight.getBoundingClientRect()
      slide?.cancel()
      button.append(highlight)
      if (!from?.width || !highlight.animate) return
      const to = button.getBoundingClientRect()
      if (!to.width) return
      slide = highlight.animate([
        { transform: `translate(${from.left - to.left}px, ${from.top - to.top}px) scaleX(${from.width / to.width})` },
        { transform: 'none' },
      ], { duration: 230, easing: 'cubic-bezier(.22, 1, .36, 1)' })
    }
    const toggle = h('button', { type: 'button', class: 'fx-nav-toggle' }, sidebarIcon('left'))
    // Keep the hover target under the pointer while the button is hidden. Restoring
    // it on Escape must not start a second preview until the pointer re-enters.
    const trigger = h('div', { class: 'fx-nav-trigger' }, toggle)
    brand.prepend(trigger)
    const scrim = el('div', 'fx-nav-scrim')
    nav.append(scrim)
    const main = el('main', 'fx-shell-main')
    main.id = 'fx-main-content'
    main.tabIndex = -1
    skip.onclick = event => {
      event.preventDefault()
      closeSidebar()
      main.focus({ preventScroll: true })
    }
    shell.append(nav, main)
    root.appendChild(shell)
    const compact = window.matchMedia?.('(max-width: 760px)')
    const isCompact = () => shell.classList.contains('fx-compact')
    let sidebar, hidePreview, panelCover
    function syncAccess() {
      const open = nav.dataset.sidebar === 'open'
      nav.inert = !!panelCover && isCompact()
      navList.inert = nav.inert || open
      skip.inert = !!panelCover
      main.inert = (!!panelCover && !main.classList.contains('fx-panel-overlay')) || open
    }
    function keepPreview() {
      clearTimeout(hidePreview)
      hidePreview = undefined
    }
    function setSidebar(state) {
      keepPreview()
      nav.dataset.sidebar = state
      if (sidebar) sidebar.inert = isCompact() && state === 'closed'
      toggle.setAttribute('aria-expanded', String(state !== 'closed'))
      syncAccess()
    }
    const closeSidebar = () => setSidebar('closed')
    function previewSidebar(event) {
      if (!isCompact() || event.pointerType !== 'mouse' || event.buttons ||
          nav.dataset.sidebar === 'open' || !sidebar?.hasChildNodes()) return
      setSidebar('preview')
    }
    function leavePreview() {
      if (nav.dataset.sidebar !== 'preview' || hidePreview) return
      // Dropdown menus are attached to the document and can extend past the sidebar.
      if (sidebar?.querySelector('.fx-dropdown[aria-expanded="true"]')) return
      // Allow the pointer to cross the gap between the button and the list.
      hidePreview = setTimeout(closeSidebar, 160)
    }
    trigger.onpointerenter = previewSidebar
    trigger.onpointerleave = leavePreview
    main.addEventListener('pointermove', event => {
      if (event.clientX <= 6) previewSidebar(event)
      else leavePreview()
    })
    shell.onpointerleave = leavePreview
    toggle.onclick = () => {
      if (!isCompact() || !sidebar?.hasChildNodes()) return
      if (nav.dataset.sidebar === 'open') return closeSidebar()
      setSidebar('open')
      sidebar.querySelector('button:not(:disabled),input')?.focus({ preventScroll: true })
    }
    scrim.onclick = closeSidebar
    function dismissSidebar(event) {
      if (event.key !== 'Escape' || nav.dataset.sidebar === 'closed' ||
          shell.querySelector('dialog[open], .fx-workflow-menu')) return
      event.stopPropagation()
      const restoreFocus = nav.dataset.sidebar === 'open' || sidebar?.contains(document.activeElement)
      closeSidebar()
      if (restoreFocus) toggle.focus({ preventScroll: true })
    }
    document.addEventListener('keydown', dismissSidebar)
    const disposeResizer = installNavResizer(nav, compact, ctx, save)
    const footer = el('div', 'fx-nav-footer')
    const settingsActions = el('div', 'fx-settings-actions')
    ctx.slots.define('settings-actions')
    const desktopActions = desktop ? el('div', 'fx-desktop-actions') : null
    if (desktopActions) ctx.slots.define('desktop-actions')
    const disposeLayout = installNavLayout(shell, nav, main, compact, narrow => {
      tabs.reset()
      closeSidebar()
      if (narrow) {
        footer.remove()
        brand.append(settings)
        if (desktopActions) brand.append(desktopActions)
        brand.append(settingsActions)
        shell.append(navList)
      } else {
        if (desktopActions) footer.append(desktopActions)
        footer.append(settings, settingsActions)
        scrim.before(navList, footer)
      }
    })

    ctx.slots.define('main')
    ctx.slots.define('plugins')

    const { resolveText } = ctx.locale
    const pages = new Map([
      ['main', { id: 'main', get label() { return t('工作流') }, icon: workflowIcon(), cache: 'pinned', slot: 'main', order: 0 }],
      ['plugins', { id: 'plugins', get label() { return t('插件') }, icon: pluginsIcon(), cache: 'pinned', slot: 'plugins', sidebar: true, order: 10 }],
    ])
    pages.set('settings', { id: 'settings', get label() { return t('设置') }, icon: gear, sidebar: true, cache: 'disposable' })
    const views = ctx.slots.createViewCache(main, 8, [
      ['main', 'ui-shell'], ['plugins', 'ui-shell'],
      ['page:apps', 'flowx-apps'], ['page:agent', 'flowx-agent'],
    ])
    for (const page of pages.values()) if (page.slot) views.declare(page.slot, page.cache)
    const sections = new Map()
    let section = 'appearance'
    let destination
    let destroyed = false
    let hiddenViews = savedTabs('hiddenViews')
    let updateHiddenViews
    const lastPage = ctx.manifest.preferences?.lastPage
    const hasPersonal = !hiddenViews.has('personal') && ['flowx-agent', 'flowx-agent-codex'].every(
      name => ctx.manifest.plugins.some(plugin => plugin.name === name))
    const initialPage = desktop?.page || (hasPersonal ? 'personal' : hiddenViews.has(lastPage) ? undefined : lastPage)
    // A replacement shell inherits this window's selection, even if another
    // window changed lastPage or the desktop specified a different launch page.
    let activeView = root.dataset.reloadPage || (pages.has(initialPage) ? initialPage : undefined)
    let pendingStartup = root.dataset.pendingPage || (activeView ? undefined : initialPage)
    function registerSettings(id, label, iconPath, view) {
      if (!PAGE_ID_PATTERN.test(id) || sections.has(id)) throw new Error('Invalid settings section ' + id)
      const slot = 'settings:' + id
      const owner = ctx.slots.caller()
      ctx.slots.define(slot)
      ctx.slots.register(slot, view)
      const unregister = views.declare(slot, pages.get('settings').cache)
      sections.set(id, { id, label, iconPath, slot })
      owner.effect(() => () => {
        unregister()
        sections.delete(id)
        if (section === id) section = 'appearance'
        if (!destroyed && activeView === 'settings' && sections.size) renderMain()
      })
      if (activeView === 'settings' && owner !== ctx) renderMain()
    }
    function preferences(title, hint) {
      const node = el('div', 'fx-settings')
      const inner = el('div', 'fx-settings-inner')
      node.append(inner)
      inner.append(el('h1', '', title), el('p', '', hint))
      return { node, inner }
    }
    function appearance() {
      const { node, inner } = preferences(t('外观设置'), t('选择工作台的主题、语言、界面字体和代码字体。'))
      const choices = el('div', 'fx-theme-options')
      for (const [key, [name, path]] of Object.entries(themes)) {
        const button = el('button')
        const preview = el('div', 'fx-theme-preview')
        applyTheme(preview, key)
        const label = el('span')
        label.append(navIcon(path), t(name))
        button.append(preview, label)
        button.value = key
        button.onclick = () => theme.choose(key)
        choices.append(button)
      }
      const update = () => {
        for (const item of choices.children) item.setAttribute('aria-pressed', item.value === theme.button.value)
      }
      update()
      theme.button.addEventListener('themechange', update)
      inner.append(el('h2', '', t('主题')), choices)
      const language = el('strong')
      const error = h('p', { role: 'alert', hidden: true })
      const selector = dropdown({
        label: t('语言'),
        onChange: async value => {
          error.hidden = true
          try { await ctx.locale.set(value) }
          catch {
            sync()
            error.textContent = t('无法保存语言设置，请重试。')
            error.hidden = false
          }
        },
      })
      selector.dataset.preference = 'locale'
      inner.append(h('div', { class: 'fx-pref-group' }, h('div', { class: 'fx-pref-row' }, language, selector)), error)
      const disposeFonts = fontSettings(inner)
      function sync() {
        const top = node.scrollTop
        language.textContent = t('语言')
        selector.setAttribute('aria-label', language.textContent)
        selector.setOptions([['system', t('跟随系统')], ['zh', '简体中文'], ['en', 'English']], ctx.locale.preference)
        inner.querySelector('h1').textContent = t('外观设置')
        inner.querySelector('p').textContent = t('选择工作台的主题、语言、界面字体和代码字体。')
        choices.previousElementSibling.textContent = t('主题')
        for (const item of choices.children) item.querySelector('span').lastChild.data = t(themes[item.value][0])
        node.scrollTop = top
      }
      sync()
      const off = ctx.on('locale/change', sync)
      return { node, dispose() {
        theme.button.removeEventListener('themechange', update)
        off()
        disposeFonts()
      } }
    }
    registerSettings('appearance', t.label('外观设置'), themes.light[1], appearance)
    registerSettings('hidden-views', t.label('隐藏视图'), hiddenIcon, () => {
      const pane = preferences(t('隐藏视图'), t('隐藏不影响插件和工作流节点。点击「访问」可临时打开视图，点击「恢复」可将它放回导航栏。'))
      updateHiddenViews = hiddenViewSettings(pane, navigate, setHidden)
      updateHiddenViews(orderedPages(), hiddenViews)
      return { node: pane.node, dispose() { updateHiddenViews = undefined } }
    })
    registerSettings('storage', t.label('数据管理'), 'M3 6a9 3 0 1 0 18 0 9 3 0 1 0-18 0v12c0 4 18 4 18 0V6M3 12c0 4 18 4 18 0',
      () => storageSettings(preferences(t('数据管理'), t('查看 Flowx 在这台主机上的存储用量，管理工作流和插件。')), ctx, navigate, sections.has('agent')))
    if (desktop) registerSettings('debug', t.label('调试信息'), 'M4 5h16v14H4zM7 9l3 3-3 3m6 0h4', () => {
      const { node, inner } = preferences(t('调试信息'), t('仅在这台 Mac 上使用此地址打开工作台。'))
      const url = window.location.origin
      const copy = h('button', { class: 'fx-btn', 'aria-label': t('复制本机 URL') }, t('复制'))
      let timer
      copy.onclick = async () => {
        try {
          await window.navigator.clipboard.writeText(url)
          if (!copy.isConnected) return
          clearTimeout(timer)
          copy.textContent = t('已复制')
          timer = setTimeout(() => { copy.textContent = t('复制') }, 1800)
        } catch { if (copy.isConnected) await copyModal(node, url, t('复制本机 URL')) }
      }
      inner.append(h('div', { class: 'fx-pref-group fx-debug' }, h('div', { class: 'fx-pref-row' },
        h('div', {}, h('strong', {}, t('本机 URL')), h('p', { class: 'fx-mono' }, url)), copy)))
      return { node, dispose() { clearTimeout(timer) } }
    })
    function settingsMenu() {
      sidebar.replaceChildren()
      sidebar.append(el('div', 'fx-side-heading', t('设置')))
      for (const item of sections.values()) {
        const button = el('button', 'fx-side-row')
        button.dataset.section = item.id
        button.append(navIcon(item.iconPath), resolveText(item.label))
        if (section === item.id) button.setAttribute('aria-current', 'page')
        button.onclick = () => {
          if (section === item.id) return closeSidebar()
          section = item.id
          renderMain()
        }
        sidebar.append(button)
      }
    }

    function savedTabs(key) {
      const saved = ctx.manifest.preferences?.[key]
      return new Set(Array.isArray(saved) ? saved.filter(id =>
        typeof id === 'string' && id !== 'settings' && PAGE_ID_PATTERN.test(id)) : [])
    }
    function navOrder() {
      const order = savedTabs('navOrder')
      const defaults = [...pages.values()].filter(page => page.id !== 'settings').sort(
        (left, right) => left.order - right.order || left.label.localeCompare(right.label),
      )
      for (const page of defaults) order.add(page.id)
      return [...order]
    }
    function orderedPages() {
      return navOrder().map(id => pages.get(id)).filter(Boolean)
    }
    function firstVisible() {
      return orderedPages().find(page => !hiddenViews.has(page.id))?.id ?? 'settings'
    }
    function setHidden(id, hidden) {
      if (destroyed || !pages.has(id) || id === 'settings' || hiddenViews.has(id) === hidden) return
      if (hidden) hiddenViews.add(id)
      else hiddenViews.delete(id)
      save('hiddenViews', [...hiddenViews])
      renderNav()
      if (hidden && id === activeView) {
        const next = firstVisible()
        navigate(next, next === 'settings' ? { section: 'hidden-views' } : undefined)
        const selected = next === 'settings' ? settings : pages.get(next).button
        selected.focus({ preventScroll: true })
      }
    }
    const renderNav = () => {
      if (destroyed) return
      const buttons = []
      if (activeView === 'settings') settings.setAttribute('aria-current', 'page')
      else settings.removeAttribute('aria-current')
      const ordered = orderedPages()
      for (const page of ordered) {
        const { id } = page
        if (!page.button) {
          const button = h('button', {
            type: 'button', class: 'fx-nav-item', 'data-nav': id,
            'aria-keyshortcuts': 'Alt+ArrowLeft Alt+ArrowRight Shift+F10',
            onClick: () => { if (pages.get(id) === page) navigate(id) },
          }, h('span', { class: 'fx-nav-item-icon' }, page.icon.node), el('span', 'fx-nav-item-label', page.label), page.badge)
          page.button = button
        }
        // Keep the detached button available to plugins that update its badge.
        if (!hiddenViews.has(id)) buttons.push(page.button)
      }
      tabs.setItems(buttons)
      updateSelection(false)
      updateHiddenViews?.(ordered, hiddenViews)
    }
    function updateSelection(animate) {
      for (const button of navList.querySelectorAll('[data-nav]')) {
        const active = button.dataset.nav === activeView
        button.classList.toggle('active', active)
        if (active) button.setAttribute('aria-current', 'page')
        else button.removeAttribute('aria-current')
      }
      tabs.highlight(animate)
    }
    ctx.storage.onChange(key => {
      if (!key || key === 'hiddenViews') {
        hiddenViews = savedTabs('hiddenViews')
        if (hiddenViews.has(pendingStartup) && pendingStartup !== desktop?.page) pendingStartup = undefined
      }
      if (!key || key === 'navOrder' || key === 'hiddenViews') renderNav()
    })
    let rendering, pendingNavigation
    function renderMain() {
      rendering = true
      try { showPage() }
      finally { rendering = false }
      if (pendingNavigation) {
        const { id, target } = pendingNavigation
        pendingNavigation = undefined
        if (pages.has(id)) navigate(id, target)
      }
    }
    function updateTitle(page) {
      document.title = page.label + ' · ' + (ctx.manifest.title || originalTitle || 'Flowx')
      main.setAttribute('aria-label', page.label)
      if (page.sidebar || page.id === 'main') toggle.setAttribute('aria-label', page.label + t('侧栏'))
    }
    function showPage() {
      const page = pages.get(activeView)
      if (destroyed || !page) return
      updateTitle(page)
      closeSidebar()
      const target = destination
      destination = undefined
      const settingsPage = activeView === 'settings'
      if (settingsPage && sections.has(target?.section)) section = target.section
      const slot = settingsPage ? sections.get(section).slot : page.slot
      const props = views.show(slot, {
        target,
        setup(attach) {
          if (activeView !== 'main' && !page.sidebar) return
          const panel = el('div', 'fx-page-sidebar')
          panel.onpointerenter = keepPreview
          panel.onpointerleave = leavePreview
          attach(nav, panel)
          function openSidebar() {
            if (isCompact() && panel === sidebar) setSidebar('open')
          }
          if (activeView !== 'main') return { sidebar: panel, openSidebar, closeSidebar }
          panel.classList.add('fx-nav-children')
          panel.addEventListener('click', event => {
            if (event.target.closest('[data-action="select-workflow"], [data-action="import-workflow"]')) closeSidebar()
          })
          return { navigation: panel, openSidebar }
        },
      })
      sidebar = props.navigation || props.sidebar
      if (sidebar) sidebar.inert = isCompact()
      if (settingsPage) settingsMenu()
      if (main.childNodes.length === 0) {
        main.appendChild(
          el(
            'div',
            'fx-empty',
            t('还没有视图插件（view plugin）注册到 {slot} slot。', { slot: page ? page.slot : activeView }),
          ),
        )
      }
    }
    let pageTransition
    const stopPageTransition = () => {
      if (!pageTransition) return
      pageTransition.skipTransition()
      pageTransition = undefined
      document.documentElement.classList.remove('fx-page-switch')
    }
    let iconAnimations = []
    const navigate = (id, target) => {
      if (!pages.has(id)) throw new Error(`unknown shell page "${id}"`)
      if (destroyed) return
      // Finish moving both roots before processing navigation from a view hook.
      if (rendering) {
        pendingNavigation = { id, target }
        return
      }
      tabs.close()
      const animate = !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
      if (activeView !== id || !target) {
        for (const animation of iconAnimations) animation.cancel()
        const icon = pages.get(id).icon
        iconAnimations = animate && icon.node.isConnected && icon.node.animate && icon.play ? icon.play() : []
      }
      if (!hiddenViews.has(id) && (pendingStartup || activeView !== id)) save('lastPage', id)
      pendingStartup = undefined
      if (activeView === id && !target) return
      if (activeView === 'settings' && id === activeView && target?.section === section &&
          Object.keys(target).length === 1 && !destination) return closeSidebar()
      destination = target
      if (id === 'settings') settings.setAttribute('aria-current', 'page')
      else settings.removeAttribute('aria-current')
      stopPageTransition()
      if (activeView !== id) ctx.emit('shell/view-change', id)
      activeView = id
      updateSelection(animate)
      const rootClasses = document.documentElement.classList
      if (!animate || rootClasses.contains('fx-theme-wave')) return renderMain()
      if (!document.startViewTransition) {
        renderMain()
        main.animate?.([{ opacity: 0 }, { opacity: 1 }], { duration: 160, easing: 'ease-out' })
        return
      }
      rootClasses.add('fx-page-switch')
      let transition
      try {
        transition = document.startViewTransition(() => {
          // Skipped transitions still invoke their update callback.
          if (pageTransition === transition) renderMain()
        })
      } catch {
        rootClasses.remove('fx-page-switch')
        return renderMain()
      }
      pageTransition = transition
      const finish = () => {
        if (pageTransition !== transition) return
        pageTransition = undefined
        rootClasses.remove('fx-page-switch')
      }
      transition.ready.catch(() => {})
      transition.finished.then(finish, finish)
    }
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
      let label = meta.label
      const textIcon = typeof meta.icon === 'string' ? meta.icon : '◆'
      const order =
        typeof meta.order === 'number' && Number.isFinite(meta.order) ? meta.order : 100
      const caller = ctx.slots.caller()
      ctx.slots.define(slot)
      ctx.slots.register(slot, view)
      const iconPath = typeof meta.iconPath === 'string' ? meta.iconPath : undefined
      const icon = pageIcon(caller.pluginName, id, iconPath, textIcon)
      const unregister = views.declare(slot, meta.cache)
      const page = { id, get label() { return resolveText(label) || id }, icon, slot, order, sidebar: meta.sidebar === true }
      pages.set(id, page)
      caller.effect(() => () => {
        unregister()
        if (pages.get(id)?.slot === slot) pages.delete(id)
        // Keep the selection until the replacement or rollback has registered.
        renderNav()
      })
      if (pendingStartup === id) {
        pendingStartup = undefined
        activeView = id
      }
      renderNav()
      if (caller.pluginName === 'flowx-agent' && (id === 'agent' || id === 'personal')) {
        tabs.watchRunning(caller, id, id === 'personal' ? 'runningPersonal' : 'runningChats', t(' 个会话'))
      }
      if (activeView === id) renderMain()
      return { id, slot, setLabel(value) {
        if (destroyed || pages.get(id) !== page) return
        label = value
        page.button.querySelector('.fx-nav-item-label').textContent = page.label
        if (activeView === id) updateTitle(page)
        updateHiddenViews?.(orderedPages(), hiddenViews)
      } }
    }
    ctx.provide('shell', {
      activeView: () => activeView,
      mountPanel(button, panel) {
        const owner = ctx.slots.caller()
        button.classList.add('fx-panel-toggle')
        shell.append(button, panel)
        function cover(area, overlay = false) {
          if (area === panelCover && main.classList.contains('fx-panel-overlay') === overlay) return
          main.classList.toggle('fx-panel-overlay', overlay)
          panelCover = area
          if (area) panel.dataset.panelCover = area
          else delete panel.dataset.panelCover
          syncAccess()
        }
        owner.effect(() => () => {
          cover()
          button.remove()
          panel.remove()
        })
        return { cover, sidebarWidth: () => Number.parseFloat(nav.style.getPropertyValue('--fx-nav-width')) || DEFAULT_NAV_WIDTH }
      },
      canDragWindow: event => !!desktop && canDragWindow(shell, event),
      navigate,
      closeSidebar,
      registerPage, registerSettings,
      viewPolicies: () => views.describeViews(),
      setPageBadge(id, badge) {
        const page = pages.get(id)
        if (!page || destroyed) return
        page.badge?.remove()
        page.badge = badge
        if (badge) page.button?.append(badge)
      },
      pages: () => [...pages.keys()],
    })

    renderNav()
    tabs.watchRunning(ctx, 'main', 'runningWorkflows', t(' 个工作流实例'))
    if (pages.has(activeView)) renderMain()
    function finishRegistration() {
      if (pages.has(activeView)) return
      // On removal prefer workflows if visible. Settings is always reachable.
      activeView = activeView && !hiddenViews.has('main') ? 'main' : firstVisible()
      if (activeView === 'settings') section = 'hidden-views'
      destination = undefined
      renderNav()
      renderMain()
    }
    ctx.on('locale/change', () => {
      const page = pages.get(activeView)
      nav.setAttribute('aria-label', t('工作台侧栏'))
      skip.textContent = t('跳到主要内容')
      navList.setAttribute('aria-label', t('页面导航'))
      settings.setAttribute('aria-label', t('设置'))
      settings.querySelector('span').textContent = t('设置')
      tabs.translate()
      updateHiddenViews?.(orderedPages(), hiddenViews)
      for (const item of pages.values()) {
        if (!item.button) continue
        item.button.querySelector('.fx-nav-item-label').textContent = item.label
      }
      if (!page) return
      updateTitle(page)
      if (activeView === 'settings') {
        sidebar.querySelector('.fx-side-heading').textContent = t('设置')
        for (const button of sidebar.querySelectorAll('[data-section]')) {
          button.lastChild.data = resolveText(sections.get(button.dataset.section)?.label)
        }
      }
    })
    ctx.on('client-ready', finishRegistration)
    ctx.on('modules-changed', finishRegistration)
    const off = ctx.slots.onChange((name) => {
      if (name === 'settings-actions') ctx.slots.renderInto(settingsActions, name)
      if (desktopActions && name === 'desktop-actions') ctx.slots.renderInto(desktopActions, name)
      const page = pages.get(activeView)
      if (page && name === page.slot) renderMain()
    })
    delete root.dataset.reloadPage
    delete root.dataset.pendingPage
    return () => {
      destroyed = true
      if (activeView) root.dataset.reloadPage = activeView
      if (pendingStartup) root.dataset.pendingPage = pendingStartup
      document.title = originalTitle
      stopPageTransition()
      slide?.cancel()
      for (const animation of iconAnimations) animation.cancel()
      theme.dispose()
      tabs.dispose()
      disposeResizer()
      clearTimeout(hidePreview)
      document.removeEventListener('keydown', dismissSidebar)
      disposeFocus()
      disposeTooltips()
      disposeTitleScroll()
      disposeLayout()
      off()
      views.dispose()
      root.replaceChildren()
    }
  })
}
