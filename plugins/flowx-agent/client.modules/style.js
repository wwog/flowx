import { scrollPane, themePalette } from '@flowx/client-modules/ui'
import { promptCss } from './prompts.js'

export const diffCss = `
${themePalette({
  'agent-added': ['#009538', 'var(--fx-green)'],
  'agent-removed': ['#cf2722', 'var(--fx-red)'],
  'agent-panel': ['#f4f4f5', 'var(--fx-panel-2)'],
})}
.ag-change-stats { display:flex; flex:none; gap:5px; font-weight:400; font-variant-numeric:tabular-nums }
.ag-changes-head .ag-change-stats { font-size:13px }
.ag-change-stats span:first-child,.ag-diff-line[data-sign="+"] { --change:var(--fx-agent-added) }
.ag-change-stats span:last-child,.ag-diff-line[data-sign="-"] { --change:var(--fx-agent-removed) }
.ag-change-stats span { color:var(--change) }
.ag-diff-body { ${scrollPane} overscroll-behavior:contain; tab-size:4; font:12px/22px var(--fx-mono); color:var(--ag-label) }
.ag-diff-gap,.ag-diff-note { position:sticky; left:8px; margin-inline:8px; padding:6px 8px; font:12px/20px var(--fx-sans); color:var(--ag-label) }
.ag-diff-gap { background:var(--fx-agent-panel); border-radius:6px }
.ag-diff-line { display:flex; min-width:100%; width:max-content; background:var(--line-bg); --line-bg:var(--fx-card) }
.ag-diff-line:not([data-sign=" "]) { --line-bg:color-mix(in srgb,var(--change) 10%,var(--fx-card)) }
.ag-diff-num {
  position:sticky; left:0; flex:none; min-width:52px; padding:0 8px; text-align:right; user-select:none;
  border-left:4px solid var(--change,transparent); border-right:2px solid var(--fx-card); background:var(--line-bg); color:var(--change,inherit);
}
.ag-diff-line code { font:inherit; white-space:pre; padding-inline:8px 14px }
.ag-diff-line mark { background:color-mix(in srgb,var(--change) 14%,transparent); color:inherit; border-radius:2px }
:is(.ag-md pre,.ag-diff-line) :is(.hljs-comment,.hljs-quote,.hljs-meta) { color:var(--fx-muted) }
:is(.ag-md pre,.ag-diff-line) :is(.hljs-keyword,.hljs-name,.hljs-selector-tag,.hljs-deletion) { color:var(--fx-red) }
:is(.ag-md pre,.ag-diff-line) :is(.hljs-title,.hljs-built_in,.hljs-type,.hljs-section,.hljs-selector-class) { color:var(--fx-purple) }
:is(.ag-md pre,.ag-diff-line) :is(.hljs-string,.hljs-regexp,.hljs-link,.hljs-addition,.hljs-bullet) { color:var(--fx-green) }
:is(.ag-md pre,.ag-diff-line) :is(.hljs-number,.hljs-literal,.hljs-symbol,.hljs-variable,.hljs-template-variable) { color:var(--fx-amber) }
:is(.ag-md pre,.ag-diff-line) :is(.hljs-attr,.hljs-attribute,.hljs-property,.hljs-selector-id,.hljs-doctag) { color:var(--fx-blue) }
.ag-review {
  --ag-label:var(--fx-label); display:flex; flex-direction:column; min-height:0; flex:1;
  font:13px/20px var(--fx-sans); background:var(--fx-card); user-select:text;
}
.ag-review header { display:flex; flex:none; align-items:center; gap:10px; padding:6px 10px 6px 14px;
  border-bottom:1px solid var(--fx-border); font-weight:500; white-space:nowrap }
.ag-review header button { margin-left:auto; padding:4px 9px; border-radius:8px; background:var(--fx-panel-2); color:var(--fx-ink) }
.ag-review header button:hover { background:var(--fx-hover) }
.ag-review .ag-diff-body { flex:1 }
.ag-review-list { ${scrollPane} flex:1; min-height:0; overscroll-behavior:contain }
.ag-review-file { border-bottom:1px solid var(--fx-border) }
.ag-review-file .ag-diff-body { overflow-x:auto; overflow-y:hidden; overscroll-behavior:auto }
.ag-review-bar { display:flex; align-items:center; gap:8px; padding:4px 10px; background:var(--fx-panel-2) }
.ag-review-bar button { display:flex; align-items:center; gap:6px; min-height:28px; padding:3px 5px; border-radius:6px; white-space:nowrap }
.ag-review-bar button:hover { background:var(--fx-hover) }
.ag-review-bar button:first-child { min-width:0; flex:1; justify-content:start; text-align:left }
.ag-review-bar button > span:first-of-type { flex:1; overflow-wrap:anywhere; white-space:normal }
.ag-review-bar button[aria-expanded=true] svg { transform:rotate(90deg) }
`

export const css = `
${diffCss}
${promptCss}
${themePalette({
  'agent-effort': ['#bdbec2', '#848795'],
  'agent-user': ['#f4f4f4', 'var(--fx-panel-2)'],
  'agent-response': ['#e7f3ff', '#1c334c'],
  'agent-answer': ['#102b50', '#e5f1ff'],
  'agent-progress': ['#0666d8', 'var(--fx-blue)'],
  'agent-tooltip': ['#1a1c1f', '#2b2d32'],
  'agent-step-hover': ['#000', 'var(--fx-ink)'],
  'agent-access': ['#f4f4f5', '#292b32'],
  'agent-access-icon': ['#2997e5', '#83bfff'],
  'agent-access-alert': ['#fce3e2', '#512c31'],
  'agent-drop': ['rgba(232,245,255,.69)', 'rgba(23,46,70,.78)'],
  'agent-drop-label': ['#e7f3ff', '#263f58'],
})}
.fx-agent, .ag-side {
  --ag-ink:var(--fx-ink); --ag-label:var(--fx-label); --ag-muted:var(--fx-faint);
  --ag-line:var(--fx-border); --ag-tint:var(--fx-tint); --ag-column:min(48rem,100%); --ag-width:calc(var(--ag-column) - 32px);
}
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
.ag-search {
  appearance:none; flex:none; min-width:0; height:31px; margin:4px 0 2px; padding:0 8px; border:0; border-radius:8px;
  outline:none; background:transparent; color:var(--ag-ink); font-size:13px;
}
.ag-search::placeholder { color:var(--ag-muted) }
.ag-search:focus { background:var(--fx-hover) }
.ag-side button.ag-new { justify-content:start; padding:0 8px; height:31px; font-weight:500; gap:7px }
.ag-section,.ag-row,.ag-head,.ag-line,.ag-context,.ag-bottom,.ag-working,.ag-images { display:flex; align-items:center }
.ag-section { padding:8px; height:37px; justify-content:space-between; color:var(--ag-muted) }
.ag-section button { margin-right:-7px }
.ag-recent h2 { margin:0; font:inherit }
.ag-section button.ag-recent-toggle { flex:1; justify-content:start; margin:0 -8px; padding:0 8px; height:31px; gap:4px }
.ag-tree { overflow-anchor:none; padding-bottom:18px; min-height:0; flex:1 }
.ag-group { margin-bottom:8px }
.ag-row { height:31px; border-radius:10px; gap:2px; padding:0 8px }
.ag-row:hover,.ag-row.selected,.ag-new[aria-current] { color:var(--ag-ink) }
.ag-row.selected,.ag-new[aria-current],.ag-chat:hover { background:var(--ag-tint) }
.ag-row button { padding:0; height:100% }
.ag-row .ag-label { flex:1; justify-content:start; gap:7px }
:is(.ag-label,.ag-model,.ag-context,.ag-head,.ag-line) span,.ag-title > button { white-space:nowrap; overflow:hidden; text-overflow:ellipsis }
.ag-row .ag-label:not(:disabled):hover { background:none }
.ag-row .ag-hover { display:none; padding:3px; height:auto }
.ag-row:is(:hover,:focus-within) .ag-hover { display:flex }
@media(hover:none){ .ag-row .ag-hover { display:flex } }
:is(.fx-agent,.ag-side) button.ag-workflow { flex:none; width:24px; height:24px; padding:0; color:var(--fx-muted) }
:is(.fx-agent,.ag-side) button.ag-workflow:is(:hover,:focus-visible) { color:var(--ag-ink) }
.ag-chat .ag-workflow { margin:0 2px 0 -4px }
.ag-chat-meta { flex:none; margin-left:auto; display:flex; align-items:center; gap:2px }
.ag-pa-side .ag-pa-root { flex:none; width:100%; justify-content:start; gap:7px; font-size:13px; font-weight:550; padding:7px 8px }
.ag-pa-root > span { white-space:nowrap; overflow:hidden; text-overflow:ellipsis }
.ag-pa-root .fx-side-count { margin-left:auto }
.ag-pa-side .ag-tree > p { margin:5px 12px 0 28px; font-size:12px; line-height:1.6; color:var(--fx-muted) }
.ag-children { margin:0; padding:0; list-style:none }
.ag-children li { position:relative; padding:1px 0 1px 27px }
.ag-children li::before,.ag-children li:not(:last-child)::after { content:''; position:absolute; left:14px; top:0; bottom:50%; width:10px; border-left:1px solid var(--fx-border) }
.ag-children li::before { border-bottom:1px solid var(--fx-border); border-bottom-left-radius:7px }
.ag-children li:not(:last-child)::after { top:calc(50% - 7px); bottom:0 }
.ag-children .ag-row { height:47px }
.ag-child-title { display:grid; flex:1; min-width:0; line-height:19px }
.ag-child-title small { overflow:hidden; text-overflow:ellipsis; color:var(--fx-muted); font-size:12px; line-height:16px }
.ag-children .selected .ag-child-title > span { font-weight:550 }
.fx-agent .ag-detail-head { height:39px; padding:4px 10px 4px 15px; color:var(--ag-label); font-size:13px; border-bottom:1px solid var(--fx-border) }
.ag-detail-head button { flex:none }
.ag-detail .ag-messages article { scroll-margin-top:44px }
.ag-chat-status { display:grid; place-items:center; width:21px; height:11px }
.ag-unread { width:8px; height:8px; border-radius:50%; background:var(--fx-agent-link) }
@media (forced-colors:active) { .ag-unread { background:CanvasText; forced-color-adjust:none } }
.ag-pinned { display:flex; align-items:center; margin:0 3px; color:var(--ag-muted) }
.ag-nested .ag-chat .ag-label:first-child { padding-left:24px }
.ag-nested .ag-more { color:var(--ag-muted); padding-left:32px }
.ag-origin { display:flex; flex-wrap:wrap; justify-content:flex-end; align-items:center; gap:4px; text-align:right; color:var(--ag-muted); overflow-wrap:anywhere; margin-bottom:5px }
.ag-origin button,.ag-origin small,.ag-origin span { font-size:12px; overflow-wrap:anywhere }
.ag-origin button { color:var(--fx-blue); padding:2px 5px }
.ag-spacer { flex:1 }
.ag-spin { flex:none; width:11px; height:11px; margin:0 5px }
.ag-head { padding:9px 16px; height:48px; flex:none; gap:9px; font-size:13px }
.ag-head > button,.ag-center input { -webkit-app-region:no-drag }
.ag-center { container:tasks / inline-size; --center-width:840px; padding-block:clamp(14px,4vh,40px) 0; box-sizing:border-box }
.ag-center > :is(header,nav),.ag-center-list > div { box-sizing:border-box; width:min(var(--center-width),100%); margin-inline:auto; padding-inline:18px }
.ag-center > header { display:flex; align-items:center; justify-content:space-between; gap:10px; flex-wrap:wrap }
.ag-center h1 { margin:0; font-size:23px; letter-spacing:-.4px; font-weight:600 }
.ag-center input { width:min(270px,100%); min-width:0; padding:8px 12px; border:0; border-radius:10px; font:inherit;
  color:inherit; background:var(--fx-panel-2); font-size:13px }
.ag-center > nav { display:flex; gap:5px; margin-block:18px 6px; flex:none; overflow-x:auto; overscroll-behavior-x:contain }
.ag-center > nav button { white-space:nowrap; flex:none; padding:6px 10px; color:var(--fx-muted); font-size:13px }
.ag-center > nav span { font-size:12px; font-variant-numeric:tabular-nums }
.ag-center > nav button[aria-pressed=true] { background:var(--fx-panel-2); color:var(--fx-ink); font-weight:550 }
.ag-center > nav.ag-center-pages { border-bottom:1px solid var(--fx-border); margin-block:14px 0; gap:16px }
.ag-center > .ag-center-pages button { padding:8px 2px; border-radius:0; border-bottom:2px solid transparent }
.ag-center > .ag-center-pages button[aria-pressed=true] { background:none; border-color:currentColor }
.ag-center > nav:not(.ag-center-pages) { margin-block:10px 6px; align-items:center }
.ag-center > nav.ag-workflow-filters { overflow:visible; color:var(--fx-muted) }
.ag-center-list { flex:1; min-height:0 }
.ag-center-list > div > small,.ag-center-list > div > p { display:block; margin:22px 0; text-align:center; color:var(--fx-muted) }
.ag-center-row { padding:14px 0; font-size:13px; border-bottom:1px solid var(--fx-border); overflow-wrap:anywhere }
.ag-center-row .ag-dispatch { background:none; padding:0; margin-top:0 }
.ag-center-row .ag-goal + .ag-dispatch { margin-top:12px }
.ag-center-row .ag-goal > button { max-width:100%; color:var(--fx-label) }
.ag-center-row .ag-goal > button span { overflow:hidden; white-space:nowrap; text-overflow:ellipsis }
.ag-center-row .ag-goal form,.ag-center-row .ag-goal form div { display:flex; flex-wrap:wrap; gap:6px; margin-top:6px }
.ag-center-row .ag-goal form input { flex:1 1 220px; min-width:0 }
.ag-center-row .ag-goal > div { display:flex; gap:6px; flex-wrap:wrap }
.ag-center-row .ag-goal > small,.ag-center-row summary { display:block; font-size:12px; color:var(--fx-muted); margin:4px 0 }
.ag-center-row summary { display:list-item }
.ag-center-row p { white-space:pre-wrap; margin:6px 0 }
.ag-center-row[data-group=pending] strong { color:var(--fx-blue) }
.ag-center-row[data-group=problem] strong { color:var(--fx-red) }
.ag-center-row[data-group=running] strong { color:var(--fx-purple) }
.ag-center-row .ag-dispatch > div button { flex:1; justify-content:flex-start }
@container tasks (max-width:480px) {
  .ag-center-row .ag-dispatch > div { flex-wrap:wrap; gap:4px }
  .ag-center-row .ag-dispatch > div strong { white-space:normal }
  .ag-center-row .ag-dispatch > div button { order:1; flex:1 0 100%; max-width:100% }
  .ag-center > header input { flex:1 1 185px }
}
.ag-head > span { max-width:min(28em,85%); font-weight:550 }
.ag-organizer .ag-popup { top:calc(100% + 6px); right:0; bottom:auto; left:auto; width:378px; max-width:min(378px,72vw); max-height:min(470px,62vh); overflow:hidden }
.ag-organizer-body { display:flex; flex-direction:column; max-height:min(448px,58vh); line-height:1.55; overflow-wrap:anywhere; color:var(--ag-ink); font-weight:400; text-align:left }
.ag-organizer-body nav,.ag-organizer-body :is(form,article) > div { display:flex; align-items:center; gap:4px; justify-content:flex-end; flex-wrap:wrap }
.ag-organizer-body nav button { flex:1; white-space:normal; min-height:32px }
.ag-organizer-body button[aria-pressed=true] { background:var(--fx-panel-2); color:var(--fx-blue) }
.ag-organizer-body section { min-height:0; ${scrollPane} overscroll-behavior:contain; padding:9px }
.ag-organizer-body p { white-space:pre-wrap; margin:6px 0 }
.ag-organizer-body form { display:grid; grid-template-columns:minmax(0,1fr); gap:6px }
.ag-organizer-body :is(input,textarea,select) { min-width:0; max-width:100%; padding:7px; border:0; border-radius:8px; color:inherit; background:var(--fx-panel-2); font:inherit }
.ag-organizer-body textarea { resize:vertical }
.ag-organizer-body form .ag-hours { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:6px }
.ag-hours label { display:grid; gap:3px; font-size:12px; color:var(--ag-muted) }
.ag-hours input { width:100%; box-sizing:border-box }
.ag-organizer-body form div input { flex:1 }
.ag-organizer-body article { margin-top:10px; padding-top:10px; border-top:1px solid var(--fx-border) }
.ag-organizer-body small,.ag-organizer-body summary { display:block; color:var(--ag-muted); font-size:12px }
.ag-organizer-body summary { display:list-item }
.ag-organizer-body small[role=alert] { color:var(--fx-red); padding:4px 9px }
.ag-head .ag-organizer,.ag-head .ag-sessions { flex:none; -webkit-app-region:no-drag }
.ag-sessions.attention > button::after { content:''; position:absolute; top:2px; right:2px; width:6px; height:6px; border-radius:50%; background:var(--fx-blue) }
.ag-sessions .ag-popup { top:calc(100% + 6px); bottom:auto; right:0; left:auto; width:340px; max-width:min(340px,72vw); overscroll-behavior:contain }
.ag-sessions > button > div { display:flex; align-items:center; gap:5px }
.ag-sessions > button span { color:var(--fx-blue); font-size:12px; font-weight:500 }
.ag-activity-menu > div { display:flex; align-items:center; flex-wrap:wrap; gap:2px }
.ag-activity-menu > div > span,.ag-activity-menu .ag-activity-open { min-width:0; flex:1; padding:6px 9px; gap:8px; justify-content:space-between }
.ag-activity-menu > small { display:block; padding:10px 9px 4px; font-size:12px }
.ag-activity-menu > div > button { padding:6px; color:var(--ag-muted) }
.ag-activity-menu > div .ag-activity-open { color:var(--ag-ink); text-align:left }
.ag-activity-menu .ag-follow[aria-pressed=true] svg { fill:var(--fx-blue); color:var(--fx-blue) }
.ag-activity-menu > input,.ag-controls input {
  min-width:0; padding:7px 9px; background:var(--fx-panel-2); color:var(--ag-ink); font:inherit; border:0; border-radius:9px
}
.ag-activity-menu > input { width:100% }
.ag-controls { display:flex; flex-wrap:wrap; flex:1 0 100%; justify-content:flex-end; align-items:center; gap:5px; padding:6px 4px 0 }
.ag-controls input,.ag-controls small { flex:1 1 120px }
.ag-controls small { font-size:12px; color:var(--ag-muted); white-space:normal }
.ag-controls button { padding:5px 9px; font-size:12px; color:var(--fx-label) }
.ag-activity-menu .ag-controls { padding:4px 6px 8px }
.ag-head small { color:var(--ag-muted); flex:none }
.ag-messages:has(> div > .ag-welcome) { display:block }
.ag-messages > div:has(> .ag-welcome) { min-height:100%; display:flex; box-sizing:border-box }
.ag-welcome {
  margin:auto; width:100%; min-width:0; display:grid; grid-template-columns:minmax(0,1fr);
  justify-items:center; gap:14px; text-align:center; container-type:inline-size; overflow-anchor:none;
}
.ag-welcome h1 {
  width:100%; min-width:0; font-size:clamp(20px,4.4cqw,26px); font-weight:500; line-height:1.36;
  margin:0; overflow:hidden; white-space:nowrap; text-overflow:ellipsis;
}
.ag-welcome .ag-avatar { margin:0 0 -7px; isolation:isolate }
.ag-welcome .ag-avatar::before {
  content:''; position:absolute; inset:-22% -45% -12%; z-index:-1; pointer-events:none;
  background:radial-gradient(ellipse,color-mix(in srgb,var(--fx-amber) 13%,transparent),transparent 68%);
}
.ag-welcome .ag-mascot { position:relative; transform-origin:center 72% }
.ag-welcome .ag-mascot::before,.ag-welcome .ag-mascot::after {
  content:''; position:absolute; width:14%; aspect-ratio:1; right:2%; top:18%;
  background:var(--fx-amber); opacity:.76; clip-path:polygon(50% 0,63% 37%,100% 50%,63% 63%,50% 100%,37% 63%,0 50%,37% 37%);
}
.ag-welcome .ag-mascot::after { width:9%; top:36%; right:-6%; opacity:.6 }
/* Stack examples in one grid cell so even a wrapped preview leaves every button in place. */
.ag-welcome-hint { display:grid; align-items:center; margin:-6px 0 3px; color:var(--fx-muted); font-weight:400 }
.ag-welcome-hint span { grid-area:1/1; text-wrap:balance; pointer-events:none }
.ag-welcome-hint button { display:inline; padding:0; font:inherit; pointer-events:auto; color:var(--fx-label); text-decoration:underline dotted var(--fx-faint); text-underline-offset:4px }
.ag-welcome-hint span[aria-hidden=true] button { visibility:hidden }
.ag-welcome-hint span[aria-hidden=true]:not(.visible) { opacity:0; user-select:none }
.ag-welcome-hint .visible { color:var(--fx-label) }
.ag-welcome-actions { display:flex; flex-wrap:wrap; justify-content:center; gap:8px }
.ag-welcome-actions button { padding:7px 13px; border-radius:18px; background:var(--fx-panel-2); font-size:13px; white-space:nowrap }
.ag-welcome-actions button[aria-pressed=true] { background:var(--ag-tint) }
.ag-welcome-actions svg { color:var(--fx-muted) }
.ag-welcome-actions [data-example=plugin] svg { color:var(--fx-amber) }
.ag-welcome-actions [data-example=extend] svg { color:var(--fx-purple) }
.ag-welcome-actions [data-example=app] svg { color:var(--fx-blue) }
@container (max-width:560px) {
  .ag-welcome-actions { gap:6px }
  .ag-welcome-actions:lang(zh) { max-width:320px }
  .ag-welcome-actions button { padding:7px 9px; gap:4px; font-size:12px }
  .ag-welcome-hint { font-size:13px }
}
@media (prefers-reduced-motion:no-preference) and (forced-colors:none) {
  .ag-welcome .ag-mascot { animation:ag-greet .74s cubic-bezier(.26,.74,.32,1) }
  .ag-welcome .ag-mascot::before,.ag-welcome .ag-mascot::after { animation:ag-glint .55s .08s ease-out backwards }
  .ag-welcome .ag-mascot::after { animation-delay:.17s }
  .ag-welcome-actions { animation:ag-options-in .42s .12s ease-out backwards }
  .ag-welcome-hint span { transition:opacity .13s ease }
  @keyframes ag-greet {
    from { transform:translateY(4px) rotate(-4deg); opacity:.5 }
    44% { transform:translateY(-5px) rotate(6deg); opacity:1 }
    78% { transform:translateY(1px) rotate(-2deg) }
  }
  @keyframes ag-glint {
    from { opacity:0; transform:rotate(-28deg) scale(.5) }
    55% { opacity:1; transform:rotate(9deg) scale(1.24) }
  }
  @keyframes ag-options-in { from { opacity:.28 } }
}
.ag-empty { flex:1; min-height:0; display:flex; align-items:center; justify-content:center; flex-direction:column; gap:26px; padding:0 18px 27px }
.ag-avatar { position:relative; flex:none; margin:-12px 0 }
.ag-mascot {
  display:block; width:clamp(72px,12vh,100px); aspect-ratio:1;
  background:var(--fest-mascot, url("/api/agent/mascot.webp") center / contain no-repeat);
  filter:drop-shadow(0 5px 5px #3b1b101a);
}
.fx-agent .ag-avatar button { position:absolute; inset:0; padding:0; border-radius:50% }
.fx-agent .ag-avatar button:enabled:hover { background:none }
@media (prefers-reduced-motion:reduce), (forced-colors:active) {
  .fx-agent .ag-avatar button { display:none }
}
@media (prefers-reduced-motion:no-preference) and (forced-colors:none) {
  .ag-avatar:has(button) .ag-mascot { transition:transform .18s ease-out }
  @media (hover:hover) {
    .ag-avatar:has(button:hover) .ag-mascot { transform:translateY(-3px) rotate(-3deg) }
  }
  .ag-avatar:has(button:active) .ag-mascot { transform:scale(.94); transition:none }
}
.ag-empty h1 { margin:0; font-size:28px; font-weight:400; line-height:1.36; text-align:center; text-wrap:balance }
.ag-empty p { margin:-12px 0 0; color:var(--fx-muted); text-align:center; text-wrap:balance; line-height:1.7 }
.ag-empty p button { padding:0 2px; color:var(--fx-blue); line-height:inherit; border-radius:4px }
.ag-title { display:inline-block; vertical-align:baseline }
.ag-title > button { display:inline-block; padding:0; line-height:1.1; max-width:35vw; border-radius:0; border-bottom:1px dotted var(--fx-faint); vertical-align:bottom }
.ag-compose { width:var(--ag-width); margin:0 auto 15px; flex:none; position:relative; filter:drop-shadow(0px 1px 20px #00000007) }
.ag-compose:has(.ag-popup) { z-index:3 }
.ag-context { background:var(--fx-panel-2); margin:0 14px -17px; border-radius:16px 16px 0 0; height:57px; padding:5px 8px 22px; gap:12px; font-size:13px }
.ag-context > button,.ag-bound { color:var(--ag-muted) }
.ag-bound { white-space:nowrap; overflow:hidden; text-overflow:ellipsis; font-size:12px }
.ag-context > .ag-menu { min-width:0 }
.ag-context > .ag-menu > button { max-width:100%; white-space:nowrap }
.ag-box { background:var(--fx-card); border-radius:23px; border:1px solid var(--fx-border); box-shadow:0 1px 4px #00000003,0 12px 38px #00000003; padding:13px 8px 8px }
.ag-occupied { display:flex; align-items:center; gap:12px; padding:16px 12px 16px 20px; font-size:13px; line-height:21px; color:var(--ag-ink) }
.ag-occupied > div:first-of-type { flex:1; min-width:0; color:var(--fx-muted) }
.ag-occupied strong { display:block; color:var(--ag-ink); font-weight:550; margin-bottom:2px }
.ag-occupied-actions { display:flex; align-items:center; position:relative; gap:4px; padding-left:12px }
.ag-occupied-actions::before { content:''; position:absolute; left:0; height:24px; border-left:1px solid var(--fx-border) }
.ag-occupied-actions button { padding:7px 10px; border-radius:10px; white-space:nowrap }
.ag-occupied-actions button:hover:not(:disabled) { background:var(--fx-hover) }
.ag-compose:has(.ag-occupied) { container-type:inline-size }
@container (max-width:500px) {
  .ag-occupied { flex-wrap:wrap; align-items:flex-start; gap:8px; padding:14px 16px 8px }
  .ag-occupied > svg { margin-top:2px }
  .ag-occupied-actions { width:100%; padding-left:16px }
  .ag-occupied-actions::before { display:none }
}
.ag-box textarea { display:block; width:100%; resize:none; border:0; outline:0; field-sizing:content; min-height:46px;
  max-height:28vh; background:none; padding:0 5px; font-size:14px; line-height:22px; color:var(--ag-ink) }
.ag-box textarea::placeholder { color:var(--fx-faint) }
.ag-box textarea.ag-personal-input:placeholder-shown { field-sizing:fixed }
.ag-box textarea.ag-prediction { field-sizing:fixed; overflow:hidden }
.ag-box textarea.ag-prediction::placeholder { color:color-mix(in srgb,var(--fx-faint) 72%,transparent) }
.ag-bottom button.ag-accept { color:var(--fx-muted); font-size:12px; max-width:100%; white-space:nowrap; overflow:hidden }
.ag-accept kbd { font:inherit; border:1px solid var(--fx-border-strong); padding:0 4px; border-radius:4px; line-height:16px }
@media (pointer:coarse), (max-width:540px) { .ag-accept kbd { display:none } }
.ag-bottom { height:30px; margin-top:2px; font-size:13px; gap:6px }
.ag-bottom .ag-spacer { min-width:0 }
.ag-upload { display:block; overflow:hidden; white-space:nowrap; text-overflow:ellipsis }
.ag-bottom small,.ag-mode > .ag-menu > button { color:var(--fx-faint); font-size:inherit }
.ag-mode { flex:none }
.ag-mode .ag-popup small { display:block; color:var(--fx-muted); font-size:12px; font-weight:400 }
.ag-mode .ag-menu .ag-popup button { justify-content:space-between; width:100%; gap:14px }
.ag-mode .ag-mode-info { display:block; padding:6px 9px; white-space:normal; max-width:240px }
.ag-unrestricted > .ag-menu > button { color:var(--fx-amber); background:var(--fx-amber-bg); border-radius:16px }
.ag-bottom .ag-send { background:var(--ag-ink); color:var(--fx-inverse); width:28px; height:28px; border-radius:50%; flex:none; padding:0; margin-left:2px }
.ag-bottom .ag-send:not(:disabled):hover { background:var(--fx-primary-hover) }
.ag-menu { position:relative }
.ag-model { min-width:0 }
.ag-model > button { gap:4px; max-width:100%; white-space:nowrap; border-radius:16px; padding:4px 9px; position:relative; isolation:isolate }
.ag-model > button::before { content:''; position:absolute; z-index:-1; inset:0; border-radius:inherit }
.ag-model > button[aria-expanded=true]::before { background:var(--fx-panel-2) }
.fx-agent .ag-model > button:not(:disabled):hover { background:transparent }
.ag-model > button:hover::before { background:var(--fx-hover) }
.ag-model > button:has(.ag-model-speed:empty)::before { left:18px }
.ag-model-speed { display:grid; place-items:center; flex:none; width:14px; height:14px }
.ag-model-speed svg { fill:currentColor }
.ag-popup {
  position:absolute; z-index:5; bottom:calc(100% + 6px); left:0; min-width:176px; width:max-content;
  max-width:min(280px,70vw); max-height:min(360px,52vh); ${scrollPane} background:var(--fx-card); border-radius:15px;
  padding:5px; font-size:13px; border:1px solid var(--fx-border); box-shadow:0 4px 20px var(--fx-shadow),0 2px 5px var(--fx-shadow);
}
.ag-box .ag-mentions { width:100%; max-width:100%; max-height:min(280px,34vh); overflow:auto; border-radius:16px;
  bottom:calc(100% + 4px); padding:6px; overscroll-behavior:contain }
.ag-box .ag-mentions button { display:flex; justify-content:start; width:100%; gap:7px; align-items:center; padding:6px 9px; border-radius:11px }
.ag-box .ag-mentions button[aria-selected=true] { background:var(--fx-panel-2) }
.ag-mentions :is(span,small) { text-align:left; white-space:nowrap; overflow:hidden; text-overflow:ellipsis }
.ag-mentions small { color:var(--fx-faint); font-size:inherit }
.ag-mentions button:first-child span { flex:none }
.ag-browser-icon { color:var(--fx-blue); flex:none }
.ag-browser-mention { display:inline-flex; max-width:100%; vertical-align:bottom; align-items:center; gap:3px;
  color:var(--fx-blue); font-weight:500 }
.ag-browser-mention span { white-space:nowrap; overflow:hidden; text-overflow:ellipsis }
.ag-entry { position:relative; min-width:0 }
.ag-compact .ag-entry { flex:1 }
.ag-entry:has(.ag-mention-mirror) textarea { color:transparent; caret-color:var(--ag-ink); -webkit-text-fill-color:transparent }
.ag-mention-mirror { position:absolute; inset:0; overflow:hidden; white-space:pre-wrap; overflow-wrap:break-word;
  font:inherit; font-size:14px; line-height:22px; padding:0 5px; pointer-events:none; color:var(--ag-ink) }
.ag-compact .ag-mention-mirror { padding:0 }
.ag-floating .ag-box:not(.ag-compact) .ag-mention-mirror { padding-inline:4px }
.ag-mention-width { position:relative; color:transparent }
.ag-mention-width .ag-browser-mention { position:absolute; text-indent:0; max-width:none; height:1.2em; font-size:14px; gap:2px }
.ag-mention-width .ag-browser-icon { width:15px }
.ag-mention-width .ag-browser-mention span { letter-spacing:-.15px }
.ag-model .ag-popup { left:auto; right:0; bottom:calc(100% + 8px); padding:0; border-radius:16px;
  width:255px; max-width:calc(100vw - 92px); border-color:var(--fx-border-strong); box-shadow:0 8px 18px var(--fx-shadow),0 1px 3px #00000004 }
.ag-tuning { padding:8px 11px 12px; text-align:center; color:var(--fx-muted) }
.ag-tuning-head { display:flex; align-items:center; justify-content:center; position:relative; margin:0 -6px; height:23px }
.ag-tuning-head strong { font-size:14px; font-weight:550; color:var(--fx-blue) }
.ag-tuning-head button { position:absolute; right:0; padding:4px; color:var(--fx-faint) }
.ag-tuning-head button.ag-speed { left:0; right:auto; width:26px; height:26px; border-radius:7px }
.ag-speed[data-active=true] svg { color:var(--fx-agent-link); fill:currentColor }
.ag-speed-tip > div { opacity:.65 }
.ag-tuning button.ag-model-name { gap:2px; padding:0 4px; height:18px; font-size:12px; max-width:100%; vertical-align:top }
.ag-model-name svg { color:var(--fx-faint) }
.ag-effort { --offset:calc((100% - 28px) * var(--level)); height:24px; background:var(--fx-border-strong); margin:10px 1px 0; position:relative; border-radius:20px }
.ag-effort-fill { position:absolute; inset:0; width:calc(14px + var(--offset)); border-radius:20px 0 0 20px;
  background:#0785ff; overflow:hidden; pointer-events:none }
.ag-effort-fill[data-speed] { background:linear-gradient(105deg,#176df5,#008efa 60%,#1972fa) }
.ag-effort::after { content:''; position:absolute; top:-2px; left:var(--offset); width:28px; height:28px; box-sizing:border-box; border-radius:50%;
  border:1px solid #00000016; background:white; box-shadow:0 1px 4px var(--fx-shadow); pointer-events:none }
@media(prefers-reduced-motion:no-preference){
  .ag-effort:not(.dragging) .ag-effort-fill { transition:width 150ms cubic-bezier(.2,.8,.2,1) }
  .ag-effort:not(.dragging)::after { transition:left 150ms cubic-bezier(.2,.8,.2,1) }
}
@media (prefers-reduced-motion:no-preference) and (forced-colors:none) {
  /* One extra repeat keeps the lights moving at the same speed while the thumb moves. */
  .ag-effort-fill[data-speed] { --tile:160px; --pace:1 }
  .ag-effort-fill[data-speed=ultrafast] { --pace:2 }
  .ag-effort-fill[data-speed]::before,.ag-effort-fill[data-speed]::after {
    content:''; position:absolute; inset:0 0 0 calc(-1 * var(--tile)); background-size:var(--tile) 100%;
    animation:ag-speed-drift calc(var(--duration) / var(--pace)) linear infinite;
  }
  .ag-effort-fill[data-speed]::before {
    --duration:2.8s; --dot:#d4feffb3 .6px,transparent 1.2px;
    background-image:
      radial-gradient(circle at 6% 68%,var(--dot)),radial-gradient(circle at 16% 25%,var(--dot)),
      radial-gradient(circle at 37% 54%,var(--dot)),radial-gradient(circle at 44% 82%,var(--dot)),
      radial-gradient(circle at 63% 40%,var(--dot)),radial-gradient(circle at 74% 76%,var(--dot)),
      radial-gradient(circle at 88% 30%,var(--dot)),radial-gradient(ellipse 49% 150% at 50% 85%,#20edff68,transparent);
  }
  .ag-effort-fill[data-speed]::after {
    --duration:1.55s; --dot:#fff 0.75px,#ffffff9c 1px,transparent 1.55px;
    background-image:
      radial-gradient(circle at 9% 31%,var(--dot)),radial-gradient(circle at 22% 76%,var(--dot)),
      radial-gradient(ellipse 5px 1px at 20% 76%,#b1f7ff96,transparent),radial-gradient(circle at 48% 24%,var(--dot)),
      radial-gradient(circle at 59% 62%,var(--dot)),radial-gradient(circle at 83% 47%,var(--dot)),
      radial-gradient(ellipse 6px 1px at 81% 47%,#c1faff9c,transparent),radial-gradient(circle at 96% 80%,var(--dot));
  }
  @keyframes ag-speed-drift { to { transform:translateX(var(--tile)) } }
}
:root[data-fx-keyboard] .ag-effort:has(input:focus-visible) { outline:2px solid var(--fx-blue); outline-offset:3px }
.ag-effort > div { display:flex; justify-content:space-between; align-items:center; position:absolute; inset:0 12px }
.ag-effort i { width:4px; height:4px; border-radius:100%; background:var(--fx-agent-effort) }
.ag-effort i.lit { background:#ffffff50 }
.ag-effort input[type=range] { position:absolute; inset:-2px 0; width:100%; height:28px; margin:0; padding:0; border:none;
  appearance:none; opacity:0; touch-action:none }
.ag-effort input::-webkit-slider-thumb { appearance:none; width:28px; height:28px }
.ag-effort input::-moz-range-thumb { border:none; width:28px; height:28px }
.ag-model-list { padding:5px }
.ag-model-list button { display:flex; width:100%; justify-content:space-between; padding:5px 9px }
.ag-model-list button:first-child { justify-content:start; color:var(--fx-muted) }
.ag-model-list small { display:block; padding:6px 9px 2px; border-top:1px solid var(--ag-line); font-size:12px }
.ag-speed-list small { color:var(--fx-muted); padding:0; border:0; font-size:12px; white-space:normal }
.ag-title .ag-popup { top:calc(100% + 6px); bottom:auto; left:50%; transform:translateX(-50%); max-height:35vh }
.ag-popup > button { display:flex; width:100%; justify-content:space-between; padding:6px 9px; overflow-wrap:anywhere }
.ag-popup.ag-chat-menu { position:fixed; bottom:auto; z-index:90; min-width:128px; border-radius:11px }
:is(.ag-side,.fx-agent) .ag-chat-menu > button { justify-content:flex-start; gap:9px; padding:7px 10px; color:var(--ag-ink) }
@media (prefers-reduced-motion:no-preference) {
  .ag-chat-menu { animation:ag-chat-menu-in 150ms cubic-bezier(.2,.8,.2,1) }
  @keyframes ag-chat-menu-in { from { opacity:0; transform:scale(.92) } }
}
.ag-popup > small { display:block; padding:5px 9px; font-size:12px; color:var(--ag-muted) }
.ag-hint { font-size:12px; color:var(--fx-muted) }
.ag-hint { display:flex; align-items:center; padding:0 5px 7px; gap:4px }
.ag-hint button { padding:1px }
.ag-channel { flex-wrap:wrap }
.ag-channel > span { flex:1 1 135px; min-width:0 }
.ag-channel button { color:var(--fx-blue); flex:none; padding:3px 6px }
.ag-disconnected { width:var(--ag-width); margin:0 auto 15px; padding:12px 0 0; border-top:1px solid var(--ag-line) }
.ag-drop {
  position:absolute; inset:0; display:grid; place-items:center; pointer-events:none;
  z-index:20; background:var(--fx-agent-drop)
}
.ag-main:has(> .ag-drop) .ag-empty p { visibility:hidden }
.ag-drop span {
  background:var(--fx-agent-drop-label); color:var(--ag-ink); font-size:13px;
  font-weight:500; border-radius:9px; padding:5px 13px; box-shadow:0 1px 4px #0002,inset 0 0 0 1px var(--fx-border)
}
/* Horizontal tracks need their own space before the next thumbnail loads. */
.ag-images,.ag-viewed-strip { overflow:scroll hidden; overscroll-behavior-x:contain }
.ag-images { --thumb:min(122px,20vh); gap:10px; padding:5px; margin-top:-5px }
.ag-images .fx-media-grid { display:flex; gap:inherit }
.ag-attachment { position:relative; width:var(--thumb); height:var(--thumb); flex:none }
.ag-file-card {
  display:flex; align-items:center; width:210px; max-width:100%; height:54px; border-radius:12px;
  background:var(--fx-panel-2); color:var(--ag-ink); box-shadow:inset 0 0 0 1px var(--ag-line)
}
.ag-file-label { display:flex; align-items:center; gap:9px; padding:7px 12px; min-width:0; white-space:nowrap; text-align:left }
.ag-file-label > span { min-width:0 }
.ag-file-label bdi { display:block; overflow:hidden; text-overflow:ellipsis; font-size:13px; font-weight:500; line-height:19px }
.ag-file-label small { display:block; font-size:11px; line-height:17px; color:var(--ag-muted) }
.ag-file-label svg { color:var(--ag-muted) }
.ag-images .ag-file-label { padding-right:32px }
.fx-agent .ag-file-card button.ag-play { width:100%; height:100%; padding:0; justify-content:start; border-radius:inherit }
.ag-user .ag-file-card { background:var(--fx-card); margin-block:3px }
.ag-images .ag-attachment button.fx-media-thumb {
  padding:0; width:100%; height:100%; border-radius:11px; background:var(--fx-panel-2)
}
.ag-images .ag-attachment .fx-media-thumb img { display:block; width:100%; height:100%; object-fit:cover; border-radius:inherit }
.ag-images .ag-attachment button.ag-remove,.ag-images .ag-attachment button.ag-remove:hover {
  position:absolute; top:4px; right:4px; min-width:24px; min-height:24px; padding:0; border-radius:50%;
  background:#191919cf; color:white; box-shadow:0 1px 3px #0002
}
.ag-remove svg { pointer-events:none; stroke-width:2 }
@media (hover:hover) and (pointer:fine) {
  .ag-attachment:not(:hover,:has(:focus-visible)) .ag-remove { opacity:0; pointer-events:none }
}
@media (pointer:coarse) {
  .ag-remove::after { content:""; position:absolute; inset:-4px -4px -16px -16px }
}
.ag-fallback-image { display:block; max-width:100%; max-height:60vh; margin:auto; object-fit:contain }
.ag-thread { min-height:0; flex:1; position:relative; --ag-subtle:color-mix(in srgb,var(--ag-ink) 44%,var(--fx-bg)) }
/* WebKit fills selection gaps across normal blocks. Keep the transcript and
   each positioned prompt's bubble in grid cells so only text is highlighted. */
.ag-messages,.ag-messages article > .ag-prompt { display:grid; grid-template-columns:minmax(0,1fr) }
.ag-messages { --ag-item-gap:1rem; --ag-activity-gap:.75rem; height:100%; align-content:start; overflow-anchor:none }
.fx-agent .ag-earlier { display:block; margin:0 auto 14px; color:var(--fx-muted); font-size:12px }
.ag-messages > div { width:var(--ag-column); margin:0 auto; padding:22px 16px 32px; line-height:1.65; overflow-wrap:anywhere; font-weight:450 }
.ag-messages article + article { margin-top:36px }
.ag-time-separator,.ag-scroll-date {
  display:flex; justify-content:center; font-size:13px; line-height:20px; white-space:nowrap;
  -webkit-user-select:none; user-select:none;
}
.ag-time-separator { padding:16px 0; color:var(--ag-subtle); font-weight:400 }
.ag-time-separator span,.ag-scroll-date span { font-weight:500 }
.ag-scroll-date {
  position:absolute; inset:0 0 auto; z-index:2; padding-top:8px; overflow:hidden; pointer-events:none;
  -webkit-mask-image:linear-gradient(transparent,black 10px); mask-image:linear-gradient(transparent,black 10px);
}
.ag-scroll-date span {
  padding:2px 10px; border-radius:20px; opacity:0; background:color-mix(in srgb,var(--fx-panel-2) 88%,transparent);
  -webkit-backdrop-filter:blur(12px); backdrop-filter:blur(12px);
}
.ag-scroll-date span[data-visible] { opacity:1 }
@media(prefers-reduced-motion:no-preference) {
  .ag-scroll-date span { transition:opacity 180ms ease-out }
  .ag-scroll-date span[data-visible] { transition-duration:90ms }
}
.ag-rail {
  position:absolute; inset:8px auto 8px 16px; z-index:3; display:flex; align-items:center; pointer-events:none;
  --ag-rail-secondary:color-mix(in srgb,var(--ag-ink) 44%,var(--fx-card)); -webkit-user-select:none; user-select:none;
}
.ag-rail-track {
  position:relative; width:36px; max-height:min(100%,70vh,40rem); overflow:auto; overscroll-behavior:contain; pointer-events:auto;
  scrollbar-width:none; touch-action:none; --fade-top:0px; --fade-bottom:0px;
  mask-image:linear-gradient(transparent,#000 var(--fade-top) calc(100% - var(--fade-bottom)),transparent);
}
.ag-rail-track[data-before] { --fade-top:min(25%,2.5rem) }
.ag-rail-track[data-after] { --fade-bottom:min(25%,2.5rem) }
.ag-rail-track::-webkit-scrollbar { display:none }
.ag-rail-track button,.ag-rail-track button:not(:disabled):hover {
  display:flex; width:36px; height:10px; padding:0; justify-content:flex-start; background:transparent; border-radius:0;
}
.ag-rail-track span {
  display:block; position:relative; width:26px; height:2px; color:var(--ag-rail-secondary); opacity:.38;
  --length:6;
}
.ag-rail-track span::before,.ag-rail-track [data-bookmarked]::after {
  content:""; display:block; background:currentColor; height:100%;
  transform:scaleX(calc(var(--length) / 26)); transform-origin:left;
}
.ag-rail-track [data-bookmarked]::after {
  width:2px; position:absolute; left:2px; top:0; border-radius:50%; transform:translateX(calc(var(--length) * 1px));
}
.ag-rail-track:where(:not(:has([data-distance]))) [aria-current] span { color:var(--ag-ink); opacity:.6 }
.ag-rail-track span[data-bookmarked] { opacity:1 }
.ag-rail-track [data-distance="0"] span { --length:26; opacity:1; color:var(--ag-ink) }
.ag-rail-track [data-distance="1"] span { --length:20 }
.ag-rail-track [data-distance="2"] span { --length:14 }
.ag-rail-track [data-distance="3"] span { --length:10 }
.ag-rail-card {
  position:absolute; left:100%; width:min(320px,100vw - 1rem); max-height:100%; overflow:auto; pointer-events:auto;
  padding:8px; background:var(--fx-card); color:var(--ag-ink); border-radius:12px;
  font-size:13px; line-height:20px; box-shadow:0 0 0 .5px color-mix(in srgb,var(--ag-ink) 16%,transparent),0 8px 16px -4px #0000001f;
}
.ag-rail-card > div > span { display:block; margin-right:22px; font-weight:500; overflow:hidden; white-space:nowrap; text-overflow:ellipsis }
.ag-rail-card > button { position:absolute; top:8px; right:6px; padding:0; width:20px; height:20px; border-radius:5px; color:var(--ag-rail-secondary) }
.ag-rail-card svg { stroke-width:1.5 }
.ag-rail-card > button:is([aria-pressed=true],:hover) { color:var(--ag-ink) }
.ag-rail-card [aria-pressed=true] svg { fill:currentColor }
.ag-rail-reply {
  margin-top:4px; color:var(--ag-rail-secondary); white-space:pre-line; overflow-wrap:anywhere;
  display:-webkit-box; -webkit-box-orient:vertical; -webkit-line-clamp:3; line-height:21px; overflow:hidden;
}
.ag-rail-image { display:flex; gap:4px; align-items:center; margin-top:8px; color:var(--ag-rail-secondary) }
.ag-rail-card small { color:var(--fx-red) }
@media (prefers-reduced-motion:no-preference) {
  .ag-rail { animation:ag-rail-in 150ms cubic-bezier(.19,1,.22,1) }
  .ag-rail-track span { transition:color 80ms ease-out, opacity 80ms ease-out }
  .ag-rail-track span::before,.ag-rail-track span::after { transition:transform 150ms cubic-bezier(.23,1,.32,1) }
  @keyframes ag-rail-in { from { opacity:0 } }
}
.ag-user { background:var(--fx-agent-user); padding:10px 16px; margin:0 0 0 auto; max-width:70%; width:fit-content; white-space:pre-wrap; border-radius:22px; color:var(--ag-ink) }
.ag-user:has(> .ag-responses) { background:var(--fx-agent-response); color:var(--fx-agent-answer); max-width:min(100%, max(70%, 26.5rem)) }
.ag-responses { margin:0 }
.ag-responses > div + div { margin-top:12px }
.ag-responses dt { color:color-mix(in srgb, currentColor 68%, var(--fx-agent-response)); font-weight:400 }
.ag-responses dd { margin:4px 0 0; font-weight:500 }
/* Start at the right edge on narrow screens without reversing the image order. */
.ag-sent-images {
  display:flex; flex-direction:row-reverse; justify-self:end; max-width:100%; min-width:0;
  overflow-x:auto; overscroll-behavior-x:contain; scrollbar-width:none
}
.ag-sent-images::-webkit-scrollbar { display:none }
.ag-sent-images .fx-media-grid { display:flex; min-width:max-content; gap:8px }
.ag-sent-images .fx-media-grid button.fx-media-thumb {
  flex:none; width:80px; height:80px; max-height:none; padding:0; overflow:hidden;
  border:1px solid var(--ag-line); border-radius:10px; background:var(--fx-card); outline-offset:-2px
}
.ag-sent-images .fx-media-grid .fx-media-thumb img { display:block; width:100%; height:100%; object-fit:cover; border-radius:9px }
.ag-sent-images + .ag-user { margin-top:8px }
.ag-prompt { position:relative; margin-bottom:46px }
.ag-prompt.ag-steer { margin-block:20px 36px }
.ag-user-actions {
  position:absolute; right:3px; top:100%; padding-top:3px; justify-content:flex-end;
}
.ag-user-actions,.ag-reply-actions,.ag-steps { -webkit-user-select:none; user-select:none }
.ag-user-actions,.ag-reply-actions {
  display:flex; align-items:center; color:var(--ag-subtle); font-size:12px; font-weight:400; white-space:nowrap;
}
.ag-user-actions time { margin-right:7px }
.ag-user-actions time,.ag-reply-actions time { font-variant-numeric:tabular-nums }
.ag-user-actions button { padding:0; width:28px; height:28px }
:is(.ag-user-actions,.ag-reply-actions) button:hover { color:var(--ag-ink) }
/* Keep the same height as the streaming status. Padding joins the reply and button hover areas. */
.ag-reply-actions { height:37px; padding-top:9px; margin-left:-4px; gap:2px }
.ag-reply-actions > button,.ag-reply-actions .ag-menu > button { padding:0; width:26px; height:26px }
.ag-reply-actions .ag-menu > button[aria-expanded=true] { background:var(--fx-panel-2); color:var(--ag-ink) }
.ag-reply-actions time { margin-left:4px }
.ag-speech-loading { width:13px; height:13px; border:1.5px solid currentColor; border-right-color:transparent; border-radius:50% }
@media (hover:hover) and (pointer:fine) {
  .ag-prompt:not(:hover,:has(:focus-visible)) .ag-user-actions,
  .ag-message:not(:hover,:focus-within) > .ag-reply-actions:not(.latest,:has([aria-pressed=true],[aria-expanded=true],[aria-busy=true])) button,
  .ag-message:not(:hover,:has(:focus-visible)) > .ag-reply-actions time { opacity:0 }
}
@media (prefers-reduced-motion:no-preference) {
  .ag-user-actions,.ag-reply-actions button,.ag-reply-actions time { transition:opacity 120ms ease }
  .ag-speech-loading { animation:ag-audio-load .8s linear infinite }
  @keyframes ag-audio-load { to { transform:rotate(1turn) } }
}
.ag-edit-message { margin-top:6px; padding:12px; border-radius:18px }
.ag-edit-message small { display:block; padding:4px 5px 0; line-height:1.5 }
.ag-edit-message footer { display:flex; justify-content:flex-end; gap:6px; margin-top:10px }
.fx-agent .ag-edit-message footer button { padding:5px 14px; border-radius:18px }
.ag-dispatch { padding:10px 13px; background:var(--fx-panel-2); border-radius:13px; margin-top:12px; font-size:13px; line-height:1.55 }
.ag-dispatch + article { margin-top:32px }
.ag-dispatch > div { display:flex; align-items:center; gap:7px; color:var(--ag-muted) }
.ag-dispatch > div strong { color:var(--ag-ink); font-weight:550; white-space:nowrap }
.ag-dispatch > div time,.ag-dispatch > small { color:var(--ag-muted); font-size:12px; white-space:nowrap }
.ag-dispatch > small { white-space:normal }
.ag-dispatch time { margin-left:auto }
.ag-dispatch > div button { min-width:0; padding:3px; color:var(--fx-label); gap:4px }
.ag-dispatch > div button span { white-space:nowrap; overflow:hidden; text-overflow:ellipsis }
.ag-dispatch p { margin:5px 0 0; white-space:pre-wrap; overflow-wrap:anywhere }
:is(.ag-dispatch[data-status=failed] strong,.ag-sessions small[data-status=failed]) { color:var(--fx-red) }
:is(.ag-dispatch[data-status=approval] > div strong,.ag-sessions small[data-status=approval]) { color:var(--fx-blue) }
.ag-messages .ag-workflow-message + .ag-workflow-message { margin-top:24px }
.ag-workflow-message .ag-origin { justify-content:flex-start; color:var(--fx-muted); font-size:12px; gap:2px 8px }
.ag-workflow-message.received .ag-origin { justify-content:flex-end }
.ag-workflow-message .ag-origin button { color:var(--fx-label); gap:4px; max-width:100%; min-height:24px; padding:2px 4px }
.ag-workflow-message .ag-origin button:hover { color:var(--fx-blue) }
.ag-workflow-message .ag-origin button span { overflow:hidden; text-overflow:ellipsis; white-space:nowrap }
.ag-workflow-message time { white-space:nowrap; font-variant-numeric:tabular-nums }
.ag-workflow-message small { display:block; color:var(--fx-muted); font-size:12px }
.ag-workflow-message .fx-media-grid { display:flex; flex-wrap:wrap; margin-block:4px; white-space:normal }
.ag-workflow-message .fx-media-grid button.fx-media-thumb { width:min(144px,100%); aspect-ratio:1; flex:none }
.ag-workflow-message .fx-media-thumb img { object-fit:cover }
.ag-workflow-file { display:flex; align-items:center; gap:5px }
.ag-changes {
  --change-border:color-mix(in srgb,var(--ag-ink) 8%,transparent);
  margin-top:14px; border:1px solid var(--change-border); border-radius:11px; background:var(--fx-card);
  font-size:14px; line-height:21px; font-weight:400; container-type:inline-size;
}
.ag-changes-head,.ag-diff-head { display:flex; align-items:center; gap:10px }
.ag-diff-head { border-bottom:1px solid var(--ag-line) }
.ag-changes-head { flex-wrap:wrap; gap:0; padding-right:12px }
.ag-changes-head:not(:has(.ag-single-change)) { border-bottom:1px solid var(--change-border) }
.ag-single-change,.ag-changes-head > button { min-width:0; flex:1 1 156px }
.fx-agent button.ag-change-summary { width:100%; justify-content:start; padding:12px; gap:10px; font-size:inherit; font-weight:500 }
.fx-agent button.ag-change-summary:not(:disabled):hover { background:transparent }
.ag-change-summary > svg { box-sizing:content-box; padding:9px; border-radius:10px; background:var(--fx-agent-panel); color:var(--fx-muted) }
.ag-change-label { display:grid; grid-template-columns:minmax(0,1fr); min-width:0; line-height:21px }
.ag-change-label > span:first-child { overflow:hidden; text-overflow:ellipsis; white-space:nowrap }
.ag-change-label > span:not(:first-child) { grid-area:2/1; font-size:13px; font-weight:400 }
.ag-change-hint { display:flex; align-items:center; gap:4px; visibility:hidden; white-space:nowrap; overflow:hidden; color:var(--ag-label) }
.ag-change-summary:is(:hover,:focus-visible) .ag-change-hint { visibility:visible }
.ag-change-summary:is(:hover,:focus-visible) .ag-change-stats { visibility:hidden }
.ag-change-actions { display:flex; gap:8px; margin-left:auto; padding-block:8px; flex-wrap:wrap; justify-content:end }
.fx-agent .ag-change-actions button { gap:5px; height:28px; padding:0 8px; font-size:13px; border-radius:10px; white-space:nowrap }
.fx-agent .ag-change-actions .ag-change-view { border:1px solid var(--change-border) }
@container (max-width:340px) {
  .ag-change-actions { padding-top:0 }
  .ag-single-change,.ag-changes-head > button { flex-basis:100% }
}
.fx-agent :is(.ag-change-row:not(.ag-change-summary),.ag-change-more) { display:flex; width:100%; gap:8px; height:36px; padding:0 12px; font-size:inherit; justify-content:start }
.fx-agent button.ag-change-row:not(.ag-change-summary) { justify-content:space-between; border-radius:6px }
.fx-agent button.ag-change-row:not(.ag-change-summary):hover { background:color-mix(in srgb,var(--fx-hover) 60%,transparent) }
.ag-change-path { min-width:0; display:flex }
.ag-change-path span { overflow:hidden; text-overflow:ellipsis; white-space:nowrap }
.ag-change-path span:first-child { color:var(--fx-muted) }
.ag-change-path span:last-child { flex:none; max-width:100% }
.ag-diff-head > span:first-child { overflow-wrap:anywhere; max-height:4.5em; ${scrollPane} }
.ag-change-more[aria-expanded=true] svg { transform:rotate(-90deg) }
.ag-diff {
  display:flex; flex-direction:column; position:fixed; inset:auto; margin:0; padding:0; overflow:hidden;
  border:1px solid var(--ag-line); border-radius:13px; background:var(--fx-card); color:var(--ag-ink);
  box-shadow:0 8px 18px var(--fx-shadow),0 2px 5px var(--fx-shadow); font-size:14px; user-select:text;
}
.ag-diff-head { justify-content:space-between; flex:none; padding:7px 16px }
.ag-inline-diff { position:static; margin-top:10px; max-height:320px; border-radius:9px; box-shadow:none }
.ag-inline-diff .ag-diff-head { padding-inline:12px; font-size:13px }
.ag-inline-diff .ag-diff-body { overscroll-behavior-y:auto }
.ag-messages article > :is(.ag-message,.ag-browser,.ag-card,.ag-working,.ag-stopped,.ag-changes) { margin-block-start:var(--ag-item-gap) }
.ag-card,.ag-stopped { display:block }
.ag-message section,.ag-plan { background:var(--fx-panel-2); border-radius:10px }
.ag-message section header { display:flex; align-items:center; gap:4px; padding:6px 10px; color:var(--fx-label); font-size:12px }
.ag-message section header > span:first-child { min-inline-size:0; margin-inline-end:auto; overflow-wrap:anywhere }
.ag-message section header > button,.ag-code-count { flex:none; white-space:nowrap }
.ag-code-count { color:var(--fx-muted); font-variant-numeric:tabular-nums }
.ag-message .ag-code-toggle { gap:3px; font-size:inherit }
.ag-code-toggle[aria-expanded=true] svg { transform:rotate(180deg) }
.ag-messages a { color:var(--fx-blue) }
.ag-literal { white-space:pre-wrap }
.ag-md :where(p,h1,h2,h3,h4,h5,h6,ul,ol,blockquote,hr) { margin:0 }
.ag-md > * + *, .ag-md blockquote > * + * { margin-block-start:.8em }
.ag-md :is(h1,h2,h3,h4,h5,h6) { line-height:1.4; font-weight:650; text-wrap:pretty }
.ag-md h1 { font-size:1.5em }
.ag-md h2 { font-size:1.3em }
.ag-md h3 { font-size:1.17em }
.ag-md h4 { font-size:1.08em }
.ag-md h5,.ag-md h6 { font-size:1em }
.ag-md h6 { color:var(--ag-label) }
.ag-md hr { border:0; border-top:1px solid var(--fx-border-strong) }
.ag-md blockquote { padding-inline-start:1em; border-inline-start:3px solid var(--fx-border-strong); color:var(--ag-label) }
.ag-md :is(ul,ol) { padding-inline-start:1.85em }
.ag-md li + li,.ag-md li > :is(ul,ol) { margin-block-start:.2em }
.ag-md li > p + p { margin-block-start:.5em }
.ag-md ul > .ag-md-task::marker { content:'' }
.ag-md input[type=checkbox] { width:1em; height:1em; margin:0 .45em 0 0; vertical-align:-.12em }
.ag-md ul > .ag-md-task > input,.ag-md ul > .ag-md-task > p > input { margin-inline-start:-1.45em }
.ag-md code { padding:1px 5px; border-radius:5px; font:13px var(--fx-mono); background:var(--fx-hover); white-space:pre-wrap }
.ag-md section pre { max-height:calc(20lh + 20px) }
.ag-md pre.ag-code-expanded { max-height:none }
.ag-md pre code {
  --ag-gutter:calc((var(--ag-digits) + 1.5) * 1ch);
  display:block; padding:0; padding-inline-start:var(--ag-gutter); background:none; font:inherit; color:var(--fx-ink);
}
.ag-md pre [data-line] {
  display:inline-block; box-sizing:border-box; inline-size:var(--ag-gutter); margin-inline-start:calc(-1 * var(--ag-gutter));
  padding-inline-end:1.5ch; text-align:end; color:var(--fx-muted); pointer-events:none;
}
.ag-md pre [data-line]::before { content:attr(data-line); user-select:none }
.ag-md a,.ag-md button.ag-md-file {
  color:var(--fx-agent-link); text-decoration:none; font:inherit; font-weight:500;
}
.ag-md button.ag-md-file {
  display:inline; padding:0; max-width:100%; border-radius:0; line-height:1.2; white-space:normal; overflow-wrap:anywhere;
}
.ag-md button.ag-md-file:not(:disabled):hover { background:transparent }
.ag-md-file > svg { vertical-align:-3px; margin-inline-end:4px }
.ag-md-file code { background:none; padding:0 }
@media (hover:hover) {
  .ag-md-file:hover > span,.ag-md a:hover {
    text-decoration:underline dashed currentColor .5px; text-underline-offset:2px;
  }
}
.ag-resource-tip {
  position:fixed; z-index:1000; pointer-events:none; width:max-content; max-width:min(320px,calc(100vw - 16px));
  max-height:calc(100vh - 16px); overflow:hidden; padding:5px 12px; border-radius:16px; border:1px solid #ffffff0d;
  font:430 13px/18px var(--fx-sans); letter-spacing:-.15px; text-align:center; overflow-wrap:anywhere;
  background:var(--fx-agent-tooltip); color:#fff; box-shadow:0 8px 18px #0f172a33;
}
.ag-md .ag-md-image button:not(.fx-media-thumb,.ag-md-file) {
  padding:1px 6px; color:var(--fx-blue); background:var(--fx-panel-2); white-space:normal; max-width:100%;
}
.ag-md-picture {
  display:inline-grid; vertical-align:middle; place-items:center; width:min(100%,360px); aspect-ratio:16/9;
  margin-block:4px; border-radius:8px; background:var(--fx-panel-2); color:var(--fx-muted); font-size:13px;
  grid-template: minmax(0,1fr) / minmax(0,1fr);
}
.ag-md-picture :is(img,a,.fx-media-grid),.ag-md-picture .fx-media-grid button.fx-media-thumb,.ag-md-picture button.ag-md-file {
  display:block; width:100%; height:100%; max-height:none; aspect-ratio:auto; object-fit:contain; border-radius:inherit; padding:0;
}
.ag-md-picture .ag-md-file > svg,.ag-md-file:has(.ag-md-picture) > svg { display:none }
.ag-table-block { position:relative; min-width:0; padding-top:38px }
.ag-table { overflow-x:auto; overscroll-behavior-x:contain; container-type:inline-size; font-size:13px; line-height:1.75 }
.ag-table table { width:100%; border-spacing:0; border-collapse:separate; font-variant-numeric:tabular-nums }
.ag-table :is(th,td) {
  min-width:clamp(8em,28cqi,13.5em); padding:10px 24px 10px 0; vertical-align:top;
  white-space:normal; overflow-wrap:anywhere;
}
.ag-table :is(th,td):last-child { padding-inline-end:0 }
.ag-table th { font-weight:600; padding-block:0 4px; border-bottom:1px solid var(--ag-line) }
.ag-table tr:not(:last-child) td { border-bottom:1px solid color-mix(in srgb,var(--ag-line) 55%,transparent) }
.ag-table-actions,.ag-table-bar { display:flex; justify-content:flex-end; color:var(--ag-muted); user-select:none }
.ag-table-actions {
  position:absolute; top:0; right:0; border:1px solid var(--ag-line); border-radius:20px;
  background:var(--fx-card); padding:2px; gap:2px;
}
.ag-table-block :is(.ag-table-actions,.ag-table-bar) button { width:28px; height:28px; padding:0; border-radius:50% }
.ag-table-block :is(.ag-table-actions,.ag-table-bar) button:hover { color:var(--ag-ink) }
/* Share the preceding heading's last line without overlapping its text. */
.ag-md :is(h1,h2,h3,h4,h5,h6):has(+ .ag-table-block) { padding-inline-end:76px; min-height:34px }
.ag-md :is(h1,h2,h3,h4,h5,h6) + .ag-table-block { margin-top:8px; padding-top:0 }
.ag-md :is(h1,h2,h3,h4,h5,h6) + .ag-table-block > .ag-table-actions { top:-42px }
.ag-table-actions::after { content:''; position:absolute; inset:100% 0 auto; height:10px }
@media (hover:hover) and (pointer:fine) {
  .ag-table-block:not(:hover,:focus-within) > .ag-table-actions { opacity:0; pointer-events:none }
  .ag-md :is(h1,h2,h3,h4,h5,h6):hover + .ag-table-block > .ag-table-actions { opacity:1; pointer-events:auto }
}
.ag-table-preview {
  margin:auto; padding:0; width:min(1120px,calc(100vw - 32px)); max-width:none; max-height:calc(100dvh - 40px);
  border:1px solid var(--ag-line); border-radius:18px; color:var(--ag-ink); background:var(--fx-card);
  box-shadow:0 16px 60px var(--fx-shadow); overflow:hidden;
}
.ag-table-preview[open] { display:flex; flex-direction:column }
.ag-review-dialog { width:min(920px,calc(100vw - 32px)); height:min(760px,calc(100dvh - 40px)) }
.ag-table-preview::backdrop { background:var(--fx-scrim) }
.ag-table-bar { padding:10px 12px 6px; gap:4px }
.ag-table-preview .ag-table { min-height:0; overscroll-behavior-y:contain; font-size:15px; margin:0 clamp(16px,3vw,32px) 24px }
.ag-table-preview th { position:sticky; top:0; z-index:1; background:var(--fx-card) }
.ag-plan { white-space:pre-wrap; padding:12px }
.ag-messages small { color:var(--fx-muted); font-size:13px }
.ag-browser { width:min(100%,360px); box-sizing:border-box; border:1px solid color-mix(in srgb,var(--ag-ink) 9%,transparent);
  border-radius:16px; overflow:hidden; background:var(--fx-card); --preview-inset:12px }
.ag-browser[data-mode=summary] { width:100%; background:color-mix(in srgb,var(--fx-panel-2) 50%,transparent); border-radius:8px }
.ag-browser-head { position:relative }
.fx-agent button.ag-browser-open { display:flex; width:100%; justify-content:start; text-align:start; min-width:0;
  padding:12px 40px 12px 12px; gap:12px; color:var(--ag-ink); border-radius:inherit }
.fx-agent .ag-browser[data-mode=summary] .ag-browser-open { gap:10px }
.fx-agent .ag-browser button:disabled { opacity:1 }
.fx-agent button.ag-browser-open:not(:disabled):hover { background:transparent }
.ag-browser-open > :is(svg,img) { flex:none; color:var(--ag-label) }
.ag-browser-open img { box-sizing:border-box; border:1px solid var(--ag-line); border-radius:8px; object-fit:cover; object-position:top }
.ag-browser-copy { min-width:0; flex:1; font-size:14px; font-weight:500; line-height:17px }
.ag-browser-copy > * { display:block; white-space:nowrap; overflow:hidden; text-overflow:ellipsis }
.ag-browser-copy small { color:var(--ag-label); font-size:13px; font-weight:400; line-height:20px }
.ag-browser-copy small svg { vertical-align:-2px; margin-inline-end:4px }
.fx-agent .ag-browser-steps { position:absolute; right:8px; top:50%; transform:translateY(-50%);
  width:26px; height:26px; padding:0; border-radius:50%; color:var(--ag-subtle) }
.ag-browser-steps[aria-expanded=true] svg { transform:rotate(180deg) }
.ag-browser-frame { position:relative; max-width:334px; margin:0 var(--preview-inset) var(--preview-inset); aspect-ratio:16/9;
  overflow:hidden; border-radius:16px; border:1px solid var(--ag-line); box-sizing:border-box; background:var(--fx-panel-2) }
.fx-agent button.ag-browser-viewport { position:absolute; inset:0; padding:0; font-size:13px; color:var(--ag-label); text-align:center }
.ag-browser-placeholder { display:flex; flex-direction:column; align-items:center; gap:8px; padding:16px }
.ag-browser-viewport img { display:block; width:100%; height:100%; object-fit:cover; object-position:top }
.ag-browser-overlay { position:absolute; inset:0; padding:12px; display:flex; align-items:end; pointer-events:none; background:#0003 }
.ag-browser-frame:has(.ag-browser-placeholder) .ag-browser-overlay { background:transparent }
.fx-agent button.ag-browser-control { width:100%; padding:6px 10px; pointer-events:auto; font-size:13px; font-weight:500;
  color:var(--ag-ink); border:1px solid var(--ag-line); border-radius:16px; background:var(--fx-card) }
.fx-agent button.ag-browser-control:not(:disabled):hover { background:var(--fx-panel-2) }
@media (hover:hover) {
  .ag-browser:not(:hover,:focus-within) .ag-browser-steps[aria-expanded=false],
  .ag-browser-frame[data-paused=false]:not(:hover,:focus-within) .ag-browser-overlay { opacity:0 }
}
@media (prefers-reduced-motion:no-preference) {
  .ag-browser { transition:width .15s ease-in,border-radius .15s ease }
  .ag-browser-steps,.ag-browser-overlay { transition:opacity .15s ease }
}
.ag-browser-preview { display:block; width:calc(100% - 24px); max-height:320px; object-fit:contain; margin:2px auto 10px; border-radius:8px }
.ag-browser .ag-activity-list { margin:var(--ag-activity-gap) 14px var(--ag-activity-gap) 22px; max-height:min(32vh,320px); overflow-y:auto; overscroll-behavior-x:contain }
.fx-agent .ag-browser .ag-activity-row { font-size:13px }
.ag-working,.ag-activity-group { color:var(--ag-subtle) }
.fx-agent pre { margin:0; max-height:280px; ${scrollPane} padding:10px; white-space:pre-wrap; font:12px/1.55 var(--fx-mono) }
.fx-agent .ag-latest {
  position:absolute; bottom:22px; left:50%; transform:translateX(-50%); z-index:1;
  width:40px; height:32px; padding:0; border-radius:20px;
  border:1px solid color-mix(in srgb,var(--ag-ink) 8%,var(--fx-card));
  background:var(--fx-card); color:color-mix(in srgb,var(--ag-ink) 65%,var(--fx-card));
  box-shadow:0 2px 4px -1px var(--fx-shadow)
}
.ag-thread:has(+ .ag-compose > .ag-box:first-child) .ag-latest { bottom:10px }
.ag-latest[inert] { opacity:0; visibility:hidden; pointer-events:none }
.fx-agent .ag-latest:not(:disabled):hover { background:var(--fx-panel-2) }
@media(prefers-reduced-motion:no-preference) {
  .ag-latest { transition:opacity var(--ag-fade), visibility var(--ag-fade) }
  .ag-latest circle { animation:ag-latest-bounce 1.2s ease-in-out infinite }
  .ag-latest[inert] circle { animation-play-state:paused }
  .ag-latest circle:nth-child(2) { animation-delay:150ms }
  .ag-latest circle:nth-child(3) { animation-delay:300ms }
  @keyframes ag-latest-bounce {
    0%,30%,100% { transform:translateY(0) }
    15% { transform:translateY(-2.5px) }
  }
}
.fx-agent .ag-steps {
  display:flex; width:fit-content; max-width:100%; height:23px; padding:0; gap:7px; color:var(--ag-subtle);
  font:inherit; font-weight:500; white-space:nowrap; transition:color 150ms ease
}
.fx-agent button.ag-steps:not(:disabled):hover { color:var(--fx-agent-step-hover); background:none }
.ag-live-work,.ag-process { display:flex; flex-direction:column; gap:var(--ag-item-gap) }
/* Keep the leading space inside the folding track so it shrinks with the rows. */
:is(.ag-browser,.ag-card,.ag-message) + .ag-reveal .ag-live-work:not(:empty),.ag-process:not(:empty) { padding-block-start:var(--ag-item-gap) }
.ag-reveal.expanded + .ag-reveal[inert] .ag-live-work { visibility:hidden }
.ag-activity-list {
  display:grid; grid-template-columns:minmax(0,1fr); gap:var(--ag-activity-gap);
  margin:var(--ag-activity-gap) 0 0 7px; padding-left:16px; border-left:1px solid var(--ag-line);
}
.ag-activity-list .ag-activity-list { margin-left:0; padding-left:0; border-left:0 }
.fx-agent .ag-group-toggle { display:flex; max-width:100%; gap:8px; padding:0; font:inherit; color:var(--ag-subtle) }
.ag-group-toggle > svg:first-child,.ag-activity-row > svg:first-child { stroke-width:1.5 }
.ag-motion > g { display:none }
@media(prefers-reduced-motion:no-preference) and (forced-colors:none) {
  .ag-motion > path { opacity:0; animation:ag-icon-out .15s ease-out }
  .ag-motion > g { display:inline; animation:ag-icon-in .15s ease-out }
  @keyframes ag-icon-out { from { opacity:1 } }
  @keyframes ag-icon-in { from { opacity:0 } }
  .ag-page { transform-origin:12px 12px; animation:ag-page .6s -.243s ease-in-out infinite }
  @keyframes ag-page {
    from { transform:scaleX(1); opacity:0 }
    15%,85% { opacity:1 }
    to { transform:scaleX(-1); opacity:0 }
  }
  .ag-lens { transform-origin:10.5px 10.5px; animation:ag-lens .4s steps(5) infinite }
  @keyframes ag-lens {
    0%,8%,92%,100% { transform:scaleY(1) }
    50% { transform:scaleY(.035) }
  }
  .ag-code-lines { animation:ag-code-lines 1.2s linear infinite }
  @keyframes ag-code-lines { to { transform:translateY(-16px) } }
  .ag-terminal-lines { animation:ag-terminal-lines 1.66667s ease-in-out infinite }
  @keyframes ag-terminal-lines {
    0%,28% { transform:translateY(0) }
    39%,43% { transform:translateY(-12px) }
    53%,58% { transform:translateY(-24px) }
    68%,100% { transform:translateY(-36px) }
  }
  .ag-terminal-caret { animation:ag-terminal-caret 1.66667s steps(1) infinite }
  @keyframes ag-terminal-caret { 12% { opacity:0 } 23% { opacity:1 } }
  .ag-meridian { transform-origin:12px 12px; animation:ag-meridian 1.66667s linear infinite }
  @keyframes ag-meridian { to { transform:rotateY(360deg) } }
  .ag-orbit { transform-origin:12px 12px; animation:ag-orbit 1.2s linear infinite }
  @keyframes ag-orbit { to { transform:rotate(360deg) } }
  .ag-pointer { transform-origin:8px 7px; animation:ag-pointer 3s ease-in-out infinite }
  @keyframes ag-pointer {
    0%,5%,84%,100% { transform:translate(3px,1px) }
    22% { transform:translate(-4px,-3px) }
    45%,57% { transform:translate(0,3px) }
    49% { transform:translate(0,3px) scale(.82) }
  }
  .ag-click { animation:ag-click 3s ease-out infinite }
  @keyframes ag-click { 0%,47%,56%,100% { opacity:0 } 50% { opacity:1 } }
}
.fx-agent button.ag-group-toggle:not(:disabled):hover { color:var(--ag-label); background:none }
.ag-steps > span,.ag-group-label,.ag-working > span { white-space:nowrap; overflow:hidden; text-overflow:ellipsis }
.ag-generation {
  position:relative; width:100%; border-radius:16px; background:var(--fx-agent-user);
  color:var(--ag-subtle); text-align:center;
}
.ag-image-turn .ag-message { font-weight:500 }
.ag-image-turn .ag-md strong { font-weight:600 }
.ag-image-turn .ag-md > * + * { margin-block-start:14px }
.ag-message > * + .ag-generation { margin-top:12px }
.ag-generation + .ag-reply-actions { padding-top:6px; height:32px }
.ag-generating {
  width:calc((100% - 24px) / 4); aspect-ratio:1; overflow:hidden; container:ag-loading / inline-size;
}
.ag-generating progress { position:absolute; width:1px; height:1px; clip-path:inset(50%) }
.ag-generation-dots {
  position:absolute; inset:0; width:100%; height:100%; opacity:.38;
  -webkit-mask:linear-gradient(to top left,transparent,#000 30% 70%,transparent);
  mask:linear-gradient(to top left,transparent,#000 30% 70%,transparent);
}
.ag-generation-percent {
  position:absolute; right:14px; bottom:14px; min-width:56px; line-height:28px; padding:0 8px; border-radius:20px;
  background:color-mix(in srgb,var(--fx-card) 80%,transparent); -webkit-backdrop-filter:blur(12px); backdrop-filter:blur(12px);
  color:var(--fx-agent-progress); font-weight:500; font-variant-numeric:tabular-nums;
  box-shadow:0 0 0 .5px var(--ag-line),0 4px 6px -4px var(--fx-shadow-deep),0 10px 15px -10px var(--fx-shadow-deep);
  -webkit-user-select:none; user-select:none;
}
@container ag-loading (width < 7rem) {
  .ag-generation-percent { inset:50% auto auto 50%; transform:translate(-50%,-50%); min-width:min(56px,90%); padding:0 }
}
.ag-generated:has(.ag-generation-strip) { width:calc(100% - 64px) }
.ag-generation-strip { position:absolute; left:calc(100% + 8px); top:0; max-height:100%; display:grid; gap:8px; overflow:auto }
.fx-agent .ag-generation-strip button { padding:0; width:56px; height:56px; overflow:hidden; background:var(--fx-agent-user) }
.ag-generation-strip button[aria-pressed=true] { box-shadow:inset 0 0 0 2px var(--fx-agent-progress) }
.ag-generation-strip button img { width:100%; height:100%; object-fit:cover }
.ag-generation-strip button[aria-pressed=true] img { width:50px; height:50px; border-radius:5px }
.ag-generated .fx-media-grid { position:absolute; inset:0; grid-template-columns:minmax(0,1fr); grid-template-rows:minmax(0,1fr); border-radius:inherit }
.ag-generated .fx-media-grid > div { border-radius:inherit; min-height:0 }
.ag-generated .fx-media-grid button.fx-media-thumb {
  height:100%; aspect-ratio:auto; max-height:none; padding:0; border-radius:inherit; background:transparent; color:var(--fx-muted);
}
.ag-generated .fx-media-grid .fx-media-thumb img { border-radius:inherit }
@media (prefers-reduced-motion:no-preference) and (forced-colors:none) {
  .ag-generation-dots { animation:ag-generation-pulse 1.75s ease-in-out infinite }
  @keyframes ag-generation-pulse { 50% { opacity:.56 } }
  .ag-generated img { animation:ag-image-in 320ms ease-out }
}
@media (forced-colors:active) {
  .ag-generation,.ag-generation-percent { outline:1px solid CanvasText }
}
.ag-viewed .ag-group-label { font-variant-numeric:tabular-nums }
.ag-viewed-strip {
  margin:8px 0 0 7px; border-left:1px solid var(--ag-line); padding-left:16px;
  display:grid; grid-template:80px / minmax(0,1fr);
}
.ag-viewed-strip .fx-media-grid { display:flex; align-items:flex-start; gap:4px }
.ag-viewed-strip .fx-media-grid button.fx-media-thumb {
  width:auto; max-width:min(20rem,100%); flex:none; border-radius:12px; aspect-ratio:auto; max-height:80px;
}
.ag-viewed-strip .fx-media-grid button:is(:disabled,.failed) { display:none }
.ag-viewed-strip .fx-media-thumb img { width:auto; max-width:100%; height:auto; max-height:80px }
@media(prefers-reduced-motion:no-preference) {
  .ag-live-work .ag-viewed-strip img { animation:ag-image-in 580ms cubic-bezier(.34,.06,.26,1) }
  @keyframes ag-image-in { from { opacity:0 } }
}
.fx-agent .ag-activity-row { display:flex; align-items:center; justify-content:start; width:100%; padding:0; gap:8px; font:inherit; line-height:23px; color:var(--ag-subtle); min-width:0 }
.fx-agent button.ag-activity-row:not(:disabled):hover { color:var(--ag-label); background:none }
.ag-summary { overflow:hidden; white-space:nowrap; text-overflow:ellipsis }
.ag-count { flex:none; white-space:nowrap; font-variant-numeric:tabular-nums }
.ag-file { text-decoration:underline dotted; text-decoration-thickness:1px; text-underline-offset:2px }
.ag-read { display:flex; gap:.28em }
.ag-read > :is(button,span) { display:block; overflow:hidden; white-space:nowrap; text-overflow:ellipsis }
.ag-read button.ag-file { padding:0; border-radius:0; font:inherit; text-decoration-thickness:.5px }
.ag-read button.ag-file:not(:disabled):is(:hover,:focus-visible) {
  color:var(--ag-ink); background:none; -webkit-text-fill-color:currentColor;
}
.ag-resource-tip.ag-read-tip { font-family:var(--fx-mono) }
.ag-activity-row .ag-change-stats { margin-left:-3px; font-size:13px; color:color-mix(in srgb,var(--ag-ink) 55%,var(--fx-bg)) }
.ag-activity-row .ag-change-stats span { color:inherit }
.ag-chevron { display:flex }
@media(hover:hover) and (forced-colors:none) {
  .ag-recent-toggle:not(:hover,:focus-visible) > svg,
  .ag-group-toggle[aria-expanded=false]:not(:hover,:focus-visible) > svg:last-child,
  .ag-viewed .ag-group-toggle:not(:hover,:focus-visible) > svg:last-child,
  .ag-activity-row:not(:hover,:focus-visible) .ag-chevron { opacity:0 }
}
:is(.ag-steps,.ag-group-toggle,.ag-recent-toggle)[aria-expanded=false] > svg:last-child,
.ag-activity-row[aria-expanded=false] .ag-chevron { transform:rotate(-90deg) }
.ag-reveal { display:grid; grid-template-rows:0fr; grid-template-columns:minmax(0,1fr); opacity:0 }
.ag-reveal.expanded { grid-template-rows:1fr; opacity:1 }
.ag-reveal > * { min-height:0; overflow:hidden }
/* Animate only the extra lines, keeping the preview outside the grid track. */
.ag-reveal.preview { opacity:1; grid-template-rows:1fr; overflow:clip; padding-top:var(--ag-preview,0px) }
.ag-reveal.preview:not(.expanded) { grid-template-rows:0fr }
.ag-reveal.preview > * { min-height:auto; overflow:clip }
.ag-reveal.preview.measured > * { min-height:0; overflow:visible; margin-top:calc(-1 * var(--ag-preview)) }
@media(prefers-reduced-motion:no-preference) {
  .ag-thread,.ag-tree { --ag-fold:180ms cubic-bezier(.36,0,.26,1); --ag-fade:150ms ease-in-out }
  .ag-reveal { transition:grid-template-rows var(--ag-fold), opacity var(--ag-fade) }
  /* The summary grows at the same rate as the live work recedes. */
  .ag-steps.ag-settle { animation:ag-settle var(--ag-fold) }
  @keyframes ag-settle {
    from { height:0; opacity:0 }
    to { height:23px; opacity:1 }
  }
  :is(.ag-steps,.ag-group-toggle,.ag-code-toggle,.ag-change-more,.ag-recent-toggle) > svg:last-child,.ag-chevron {
    transition:transform var(--ag-fold), opacity var(--ag-fade)
  }
}
.ag-result { color:var(--fx-muted); font-size:13px; flex:none }
@media(prefers-reduced-motion:no-preference) {
  .ag-shimmer {
    --ag-highlight:color-mix(in srgb, currentColor 28%, white);
    background-image:linear-gradient(90deg,currentColor 37.5%,var(--ag-highlight) 48% 52%,currentColor 62.5%);
    background-size:200% 100%; background-repeat:no-repeat; background-color:currentColor;
    background-clip:text; -webkit-background-clip:text; -webkit-text-fill-color:transparent;
    animation:ag-sweep 2s steps(64,end) infinite;
  }
  @keyframes ag-sweep {
    from { background-position:125% 0 }
    67%,to { background-position:-25% 0 }
  }
}
@media(forced-colors:active) {
  .ag-shimmer { animation:none; background:none; -webkit-text-fill-color:currentColor }
}
.ag-panel { border:1px solid var(--fx-border-strong); border-radius:10px; color:var(--fx-muted); margin:11px 0 0; background:var(--fx-agent-panel); overflow:hidden }
.ag-panel header { padding:4px 8px; font-size:13px }
.ag-tool-details { display:grid; grid-template-columns:auto minmax(0,1fr); gap:5px 14px; margin:0; padding:10px 12px; font-size:13px }
.ag-tool-details dd { margin:0; color:var(--ag-label); white-space:pre-wrap; user-select:text }
.ag-tool-details dd:first-of-type,.ag-tool-details dd:last-child { font:12px/1.75 var(--fx-mono) }
.ag-tool-payload { margin:0 10px 8px; font-size:13px }
.ag-tool-payload > [role] { padding:6px 2px }
.ag-tool-block { background:var(--fx-bg); border-radius:7px }
.ag-tool-block + .ag-tool-block { margin-top:8px }
.ag-tool-block header { display:flex; align-items:center; justify-content:space-between; padding:4px 6px 2px 10px; font-weight:500 }
.fx-agent .ag-tool-block header button { padding:4px }
.ag-tool-images { padding:6px 10px 10px }
.ag-tool-block pre { max-height:min(32vh,320px); padding:4px 10px 10px; color:var(--ag-ink); overflow-wrap:anywhere; user-select:text; overscroll-behavior-x:contain }
.ag-panel footer { display:flex; align-items:center; justify-content:flex-end; gap:4px; color:var(--ag-subtle); padding:2px 10px 4px }
.ag-command,.ag-output { position:relative; font:13px/1.5 var(--fx-mono) }
.ag-command { padding:8px 32px 0 8px }
.ag-command > button:first-child { display:block; padding:0; white-space:pre-wrap; overflow-wrap:anywhere; line-height:inherit; width:100% }
.ag-command > button:first-child:not(:disabled):hover { background:none }
.ag-command .ag-clamped { display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical; overflow:hidden }
.ag-command .ag-prompt { color:var(--ag-subtle) }
.ag-output pre { white-space:pre; padding:0 8px 8px; max-height:144px; font:inherit; overscroll-behavior-x:contain }
.ag-output:only-child pre,.ag-panel > .ag-output:first-child pre { padding-top:8px }
:is(.ag-output,.ag-command) > button:last-child { position:absolute; right:7px; top:2px; padding:2px; color:var(--fx-muted); opacity:0; background:var(--fx-panel-2) }
.ag-command > button:last-child { top:8px }
:is(.ag-output,.ag-command):hover > button:last-child,:is(.ag-output,.ag-command) > button:last-child:focus-visible { opacity:1 }
@media(hover:none){ :is(.ag-output,.ag-command) > button:last-child { opacity:1 } }
.ag-dialog,.ag-request { color:var(--ag-ink); border:1px solid var(--fx-border); border-radius:20px; background:var(--fx-card); padding:20px; box-shadow:0 12px 44px var(--fx-shadow); width:min(460px,95vw) }
.ag-dialog:not(.ag-access) { ${scrollPane} }
.ag-dialog::backdrop { background:var(--fx-scrim) }
.ag-dialog header,.ag-dialog footer,.ag-request footer { display:flex; justify-content:space-between; align-items:center; gap:8px }
.ag-dialog header { font-size:17px; font-weight:550 }
.ag-dialog p,.ag-dialog small { color:var(--fx-muted); overflow-wrap:anywhere }
.ag-dialog form { border-top:1px solid var(--ag-line); margin-top:14px; padding-top:14px }
.ag-line { gap:8px; font-size:13px }
.ag-line span,.ag-line input { flex:1; min-width:0 }
.ag-line button { flex:none }
.ag-dialog footer,.ag-request footer { margin-top:12px; justify-content:flex-end }
.ag-access[open] {
  display:flex; flex-direction:column; gap:16px; width:min(516px,calc(100vw - 24px)); max-width:none;
  max-height:calc(100vh - 24px); max-height:calc(100dvh - 24px); padding:22px; overflow:hidden;
  font-size:14px; line-height:1.55; overflow-wrap:anywhere; box-shadow:0 12px 46px var(--fx-shadow-deep);
}
.ag-access header { flex:none; justify-content:flex-start; gap:10px; font-size:19px; line-height:1.35; font-weight:600 }
.ag-access-body { min-height:0; ${scrollPane} overscroll-behavior:contain }
.ag-access-body p { margin:0 }
.ag-access-body p + p { margin-top:7px }
.ag-access-body .ag-access-next { color:var(--fx-amber) }
.ag-access-body ul { list-style:none; margin:15px 0; padding:3px 16px; background:var(--fx-agent-access); border-radius:15px }
.ag-access-body li { display:flex; align-items:center; gap:13px; padding:11px 0 }
.ag-access-body li + li { border-top:1px solid color-mix(in srgb,var(--ag-ink) 8%,transparent) }
.ag-access-body li svg { color:var(--fx-agent-access-icon) }
.ag-access-body li:nth-child(2) svg { color:var(--ag-label) }
.ag-access-body li strong { display:block; font-weight:600 }
.ag-access-body li span { display:block; color:var(--fx-muted); font-size:13px; margin-top:1px }
.ag-access-risk { font-size:13px }
.ag-access-body label { display:flex; align-items:center; width:fit-content; gap:9px; margin-top:13px; padding-block:2px }
.ag-access .ag-access-body input[type=checkbox] { flex:none; width:16px; height:16px; margin:0; padding:0; accent-color:var(--ag-ink) }
.ag-access footer { flex:none; gap:10px; margin:0 }
.ag-access footer button { border-radius:999px; padding:8px 18px; font-weight:500; background:var(--fx-agent-access) }
.ag-access footer button:last-child { color:var(--fx-red); background:var(--fx-agent-access-alert) }
.ag-access footer button:disabled { opacity:.55 }
.ag-access footer button:not(:disabled):hover { background:var(--fx-border-strong) }
.ag-access footer button:last-child:not(:disabled):hover { background:var(--fx-red-line) }
@media(max-width:480px),(max-height:520px) {
  .ag-access[open] { gap:12px; padding:16px }
  .ag-access header { font-size:17px }
  .ag-access-body ul { padding-inline:12px; margin-block:12px }
  .ag-access-body li { padding-block:9px; gap:10px }
}
.fx-agent .ag-danger { color:var(--fx-red); margin-right:auto }
.fx-agent .ag-primary { padding:7px 13px; color:var(--fx-inverse); background:var(--ag-ink); border-radius:10px }
.fx-agent .ag-primary:not(:disabled):hover { background:var(--fx-primary-hover) }
.ag-request { width:var(--ag-width); margin:0 auto 10px; padding:0; overflow:visible; container-type:inline-size; position:relative; z-index:2; flex:none }
.ag-request-body { display:flex; flex-direction:column; gap:8px; padding:16px 16px 12px; max-height:min(320px,36vh); ${scrollPane} overscroll-behavior:contain; overflow-wrap:anywhere }
.ag-request-body > * { flex:none }
.ag-dispatch .ag-request { width:100%; margin:8px 0 0; box-shadow:none }
.ag-request header { display:flex; align-items:center; gap:6px; color:var(--fx-muted); font-size:13px }
.ag-request strong { font-size:15px; font-weight:550 }
.ag-reason { white-space:pre-wrap; color:var(--ag-label) }
.ag-permissions { white-space:pre-wrap; color:var(--ag-label); font-size:13px }
.ag-permissions button { color:var(--fx-muted); padding:2px 0; gap:2px }
.ag-request pre { background:var(--fx-panel-2); border-radius:10px; font-size:13px; max-height:none; overflow-wrap:anywhere }
.ag-request footer { margin:0; padding:8px 16px 16px }
.ag-request footer > button,.ag-request .ag-primary { padding:6px 14px; border-radius:20px; font-weight:500 }
.ag-request footer .ag-deny { border:1px solid var(--fx-border-strong); padding-block:5px }
.ag-split { display:flex; align-items:stretch }
.ag-split .ag-primary { padding-right:11px; border-radius:20px 0 0 20px }
.ag-split .ag-menu > button { height:100%; border-radius:0 20px 20px 0; background:var(--ag-ink); color:var(--fx-inverse); border-left:1px solid color-mix(in srgb,var(--fx-inverse) 32%,var(--ag-ink)); padding:0 10px 0 8px }
.ag-split .ag-menu > button:not(:disabled):hover { background:var(--fx-primary-hover) }
.ag-split .ag-popup { left:auto; right:0; width:240px }
.ag-split .ag-popup small { display:block; color:var(--fx-muted); font-size:12px }
@container (max-width:448px) {
  .ag-request footer { flex-direction:column; align-items:stretch }
  .ag-request footer > div > .ag-primary { width:100%; justify-content:center }
  .ag-split .ag-primary { padding-left:42px }
}
/* Keep the reply and actions outside the scrolling question and options. */
.ag-questions { margin-bottom:8px; box-shadow:none; font-size:13px; line-height:20px }
.ag-questions:not([hidden]) { display:flex; flex-direction:column; max-height:50vh; flex:0 1 auto; min-height:0 }
.ag-questions header { flex:none; padding:14px 12px 10px 16px; gap:8px; white-space:nowrap }
.ag-questions header:has([aria-expanded=false]) { padding-block:7px }
.ag-question-nav { display:flex; gap:4px; align-items:center; font-size:12px; font-variant-numeric:tabular-nums }
.ag-questions header button { width:24px; height:28px; padding:0; color:var(--ag-muted) }
.ag-question-body { min-height:0; overscroll-behavior:contain; padding:0 8px; overflow-wrap:anywhere }
.ag-question-text { padding:0 8px; white-space:pre-wrap }
.ag-question-text b { padding-inline:10px 4px; font-weight:550 }
.ag-question-body .ag-choice {
  display:flex; width:100%; justify-content:start; align-items:flex-start; gap:8px; margin-top:4px;
  padding:6px 8px; min-height:32px; border-radius:10px; font-weight:500; font-size:13px;
}
.ag-question-text + .ag-choice { margin-top:12px }
.ag-choice > span:first-child {
  display:grid; place-items:center; flex:none; width:20px; height:20px; border-radius:4px; font-size:12px;
  color:var(--ag-muted); background:var(--fx-agent-user); border:1px solid var(--ag-line);
}
.ag-choice > span + span { min-width:0 }
.ag-choice small { display:block; font-size:13px; font-weight:400; color:var(--fx-muted) }
.ag-choice > svg { opacity:0; margin:3px 0 0 auto; color:var(--ag-muted) }
.ag-choice:is(:hover,:focus-visible,[aria-pressed=true]) > svg { opacity:1 }
.ag-question-body .ag-choice[aria-pressed=true] { background:var(--fx-hover) }
.ag-choice[aria-pressed=true] > span:first-child { color:var(--fx-inverse); background:var(--ag-ink) }
.ag-questions footer { flex:none; flex-direction:row; align-items:flex-end; padding:8px 16px 12px }
.ag-question-reply { display:flex; align-items:flex-start; min-width:0; flex:1; gap:8px; padding:6px 0 6px 2px }
.ag-question-reply > svg { margin-top:2px; color:var(--ag-muted) }
.ag-questions .ag-question-reply :is(input,textarea) {
  flex:1; min-width:0; width:100%; min-height:20px; max-height:min(100px,14vh); field-sizing:content;
  padding:0; margin:0; border:0; background:none; color:inherit; font:inherit; resize:none; overscroll-behavior:contain;
}
.ag-dispatch :is(.ag-request-body,.ag-question-body,.ag-question-reply textarea) { overscroll-behavior-y:auto }
.ag-question-reply ::placeholder { color:var(--ag-muted) }
.ag-questions footer > button,.ag-questions footer > .ag-primary { flex:none; padding:4px 9px; margin-block:2px; font-size:13px }
.ag-questions footer > .ag-skip { border:1px solid var(--ag-line); padding:3px 8px }
.ag-questions footer > .ag-question-mic { width:28px; padding:0; height:28px }
@container (max-width:360px) {
  .ag-questions header { gap:4px; padding-inline:12px 8px }
  .ag-questions footer { gap:4px; padding-inline:12px }
  .ag-question-reply { gap:4px }
}
@media (max-height:500px) {
  .ag-questions header { padding-block:5px }
  .ag-questions footer { padding-block:4px 6px }
}

/* In question mode keep the ordinary composer, its draft and controls on one line. */
.ag-model > button > svg { display:none }
.ag-box.ag-compact { display:flex; flex-wrap:wrap; align-items:center; gap:3px; padding:7px 8px }
.ag-compact .ag-images { order:-2; flex:0 0 100%; min-width:0; --thumb:min(72px,12vh) }
.ag-compact textarea { flex:1; min-width:0; min-height:22px; max-height:14vh; padding:0 }
.ag-compact .ag-bottom { display:contents }
.ag-compact .ag-bottom > .ag-menu:first-of-type { order:-1 }
.ag-compact .ag-spacer:empty,.ag-compact .ag-model > button > :is(span,small) { display:none }
.ag-compact .ag-model > button > svg { display:block }
.ag-compact .ag-model > button { padding-inline:6px }
.ag-compact .ag-mode .ag-popup { left:auto; right:-60px }
/* Float the same live conversation above the launcher. Keep the scroll viewport
   mounted when minimized, including its last measured reading position. */
.fx-panel-overlay .ag-floating {
  --ag-column:100%; --ag-width:100%; visibility:visible; pointer-events:auto;
  position:absolute; inset:auto 0 16px; margin:auto; width:min(562px,calc(100% - 32px)); height:auto;
  max-height:calc(100% - var(--fx-title-height) - 36px); border-radius:22px;
  background:var(--fx-card); border:1px solid var(--ag-line);
  box-shadow:0 2px 6px #0000000a, 0 10px 25px #00000014, 0 4px 12px #00000008;
}
.ag-floating.ag-show-history { height:min(522px,calc(100% - var(--fx-title-height) - 36px)) }
.ag-floating .ag-empty,.ag-floating:not(.ag-show-history) .ag-head { display:none }
.ag-floating:not(.ag-show-history) .ag-thread {
  position:absolute; bottom:100%; width:100%; height:min(340px,45vh); visibility:hidden; pointer-events:none;
}
.ag-floating .ag-head { height:42px; padding:6px 8px; color:var(--fx-muted); font-size:13px }
.ag-floating .ag-head > .ag-menu { min-width:0; max-width:80% }
.ag-floating .ag-head .ag-menu > button { max-width:100%; font-weight:500 }
.ag-floating .ag-head .ag-popup { bottom:auto; top:100%; max-height:min(40vh,280px) }
.ag-floating .ag-head .ag-popup button { justify-content:flex-start; white-space:nowrap; text-overflow:ellipsis; overflow:hidden }
.ag-floating .ag-live { width:11px; height:11px; border:1.5px solid var(--fx-border); border-right-color:currentColor; border-radius:50% }
@media (prefers-reduced-motion:no-preference) { .ag-floating .ag-live { animation:ag-busy 1s linear infinite } }
@keyframes ag-busy { to { transform:rotate(1turn) } }
.ag-floating .ag-compose { margin:0; filter:none }
.ag-floating.ag-show-history .ag-compose { border-top:1px solid var(--ag-line) }
.ag-floating .ag-box { background:none; box-shadow:none; border:0; padding:12px 8px 7px }
.ag-floating .ag-box.ag-compact { padding:7px 8px }
.ag-floating .ag-box textarea { max-height:17vh }
.ag-floating .ag-box:not(.ag-compact) textarea { min-height:48px; padding-inline:4px }
.ag-options > .ag-popup { left:auto; right:-65px; width:min(250px,70vw); max-width:calc(100vw - 64px); overflow:visible }
.ag-options .ag-context { height:auto; padding:0; margin:0; gap:4px; background:none }
.ag-options .ag-mode > .ag-menu > button,.ag-options .ag-model > button { width:100%; justify-content:flex-start }
.ag-options .ag-model > button > svg { margin-left:auto }
.ag-floating .ag-options .ag-menu .ag-popup { left:auto; right:0; bottom:calc(100% + 2px); max-height:min(300px,40vh) }
.ag-floating .ag-options .ag-menu { position:static }
.ag-floating .ag-options .ag-model > button > :is(span,small):not(:empty) { display:inline-block }
.ag-floating .ag-messages > div { padding-block:6px 18px }
.ag-floating .ag-error { max-height:12vh; overflow:auto }
@media (max-height:480px) {
  .ag-floating .ag-box .ag-images { --thumb:60px }
  .ag-floating .ag-box textarea { max-height:12vh }
}
.ag-compact .ag-mode > .ag-menu > button { white-space:nowrap; max-width:20vw; overflow:hidden }
@media (max-height:460px) {
  .ag-main:has(.ag-compact) .ag-latest { bottom:clamp(0px,100% - 32px,10px) }
  .ag-main:has(.ag-compact) .ag-head { height:32px }
  .ag-compact textarea,.ag-questions .ag-question-reply textarea { max-height:32px }
  .ag-compose:has(.ag-compact) { margin-bottom:6px }
}
.ag-error { width:var(--ag-width); color:var(--fx-red); margin:8px auto; font-size:13px; overflow-wrap:anywhere; max-height:20vh; ${scrollPane} }
.ag-dialog .ag-error { width:100% }
.ag-error button { color:var(--fx-blue) }
:is(.ag-dialog,.ag-request) :is(input,.fx-dropdown) { width:100%; border-radius:9px; padding:8px 10px; margin:7px 0; border:1px solid var(--fx-border-strong); background:var(--fx-input); color:var(--ag-ink); font-size:13px }
@media(max-width:850px){
  .ag-empty h1 { font-size:23px }
}
@media(max-width:540px){
  .ag-context,.ag-bottom { gap:0; font-size:12px }
  .ag-context { margin-inline:7px }
  .ag-context > .ag-project-picker { flex:1 }
  .ag-bound { display:none }
  .ag-bottom button { padding-inline:4px }
  .ag-mode { flex:none }
  .ag-model .ag-popup { right:-42px }
  .ag-context .ag-popup { left:-40px }
  .ag-context .ag-menu:first-child .ag-popup { left:-10px }
  .ag-mode .ag-popup { left:-20px }
  .ag-empty h1 { font-size:20px }
}
@media(max-height:600px){
  .ag-empty { padding-bottom:0 }
  .ag-avatar { margin-top:0 }
  .ag-mascot { width:64px }
}
@media(max-height:500px){
  .ag-empty { gap:6px; padding:0 }
  .ag-empty p { margin:0; font-size:12px }
  .ag-avatar { display:none }
  .ag-box textarea { max-height:14vh }
}
`
