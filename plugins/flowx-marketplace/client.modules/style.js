import { scrollPane } from '@flowx/client-modules/ui'

export const styles = `
.fx-market:has(.fx-post:not([hidden])) > :not(style,header,.fx-market-tabs,.fx-post),
.fx-market:has(.fx-post:not([hidden])) [data-action=update-all] { display: none; }
.fx-post { overflow-wrap: anywhere; font-size: 14px; }
.fx-post-message { position: sticky; top: 0; z-index: 1; background: var(--fx-bg); height: 2.7em; ${scrollPane} color: var(--fx-green); overflow-anchor: none; font-size: 13px; }
.fx-post-message:empty { position: static; }
.fx-post-message.error { color: var(--fx-red); }
.fx-post .fx-plugin-actions { flex-wrap: wrap; }
.fx-post article {
  display: flex; align-items: center; flex-wrap: wrap; gap: 16px; padding: 16px 0;
  border-bottom: 1px solid var(--fx-border);
}
.fx-post article > div:first-child { flex: 1 1 170px; min-width: 0; }
.fx-post p, .fx-post small { margin: 4px 0; color: var(--fx-muted); line-height: 1.55; }
.fx-post-list small { display: block; height: 2.9em; ${scrollPane} overflow-anchor: none; }
.fx-post-list [data-status=published] p { color: var(--fx-green); }
.fx-post-list :is([data-status=failed],[data-status=changes],[data-status=conflict]) p { color: var(--fx-red); }
.fx-post-form { display: grid; grid-template-columns: minmax(0, 1fr); gap: 14px; }
.fx-settings .fx-post h2 { margin: 0 0 12px; font-size: 18px; }
.fx-post label { display: grid; gap: 6px; }
.fx-post label.fx-post-consent { display: flex; align-items: center; }
.fx-post-platforms > div { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 112px), 1fr)); gap: 10px; margin-top: 8px; }
.fx-post-platforms fieldset { min-width: 0; margin: 0; padding: 6px 12px 10px; border: 1px solid var(--fx-border); border-radius: 10px; }
.fx-post-platforms legend { padding: 0 4px; font-weight: 600; }
.fx-post-platforms label { display: flex; align-items: center; min-height: 28px; font-size: 13px; }
.fx-post-platforms input { margin: 0; }
.fx-post .fx-plugin-input { display: block; width: 100%; box-sizing: border-box; min-height: 38px; }
.fx-post textarea.fx-plugin-input { height: auto; resize: vertical; }
.fx-post input[type=file] { display: block; max-width: 100%; margin: 16px 0; }
.fx-post pre { white-space: pre-wrap; max-height: 240px; ${scrollPane} background: var(--fx-panel-2); padding: 12px; border-radius: 10px; }
.fx-review-files { max-height: 38vh; ${scrollPane} overflow-anchor: none; padding-inline-start: 12px; }
.fx-review-files summary { padding-block: 5px; font-size: 13px; }
.fx-market [hidden], .fx-post input[hidden] { display: none !important; }
.fx-market .fx-market-source { font-size: 12px; color: var(--fx-muted); }
.fx-market-source { display: block; margin-bottom: 12px; }
.fx-market-tabs, .fx-market-controls, .fx-market-repo, .fx-market-filters, .fx-market-types {
  display: flex; align-items: center; gap: 8px; min-width: 0;
}
.fx-market-tabs, .fx-market-filters { justify-content: space-between; flex-wrap: wrap; margin: 18px 0 12px; }
.fx-market-tabs [role=group] { display: flex; max-width: 100%; overflow-x: auto; white-space: nowrap; gap: 2px; padding: 3px; border-radius: 10px; background: var(--fx-panel-2); }
.fx-market-tabs [aria-pressed], .fx-market-types button {
  padding: 6px 12px; border: 0; border-radius: 8px; font-size: 13px; color: var(--fx-muted); background: transparent;
}
.fx-market-tabs [aria-pressed=true] { color: var(--fx-ink); background: var(--fx-card); box-shadow: 0 1px 4px var(--fx-shadow); font-weight: 550; }
.fx-market-controls { flex: 1 1 210px; justify-content: end; }
.fx-market-controls .fx-btn { flex: none; }
.fx-market-repo { gap: 0; background: var(--fx-input); border-radius: 10px; border: 1px solid var(--fx-border); }
.fx-market .fx-market-repo select {
  max-width: 260px; height: 33px; flex: auto; text-overflow: ellipsis; padding: 0 7px; background: transparent; border: 0;
}
.fx-market-refresh { flex: none; display: grid; place-items: center; width: 32px; height: 27px; padding: 0; margin: 0 3px; border: 0; border-radius: 7px; background: transparent; color: var(--fx-label); }
.fx-market-refresh:hover, .fx-market-types button:hover { background: var(--fx-hover); color: var(--fx-ink); }
.fx-market-refresh[aria-busy=true] svg { animation: fx-market-spin 1s linear infinite; }
.fx-market-form { margin-top: 18px; padding: 16px; border: 1px solid var(--fx-border); border-radius: 14px; }
.fx-market .fx-plugin-input { color: var(--fx-ink); }
.fx-market-filters { margin: 14px 0; gap: 12px; }
.fx-market-filters .fx-plugin-search { position: relative; min-width: 0; flex: 1 1 144px; max-width: 200px; margin: 0; font-size: 13px; }
.fx-market-filters input { padding-right: 22px; }
.fx-market-filters input::-webkit-search-cancel-button { display: none; }
.fx-market-clear {
  position: absolute; right: 2px; display: grid; place-items: center; width: 28px; height: 28px;
  padding: 0; border: 0; border-radius: 50%; background: transparent;
}
.fx-market-clear svg { transform: rotate(45deg); border-radius: 50%; color: var(--fx-bg); background: var(--fx-muted); }
.fx-market-clear:hover svg { background: var(--fx-ink); }
.fx-market-types { flex: 1 1 auto; gap: 4px; max-width: 100%; overflow-x: auto; }
.fx-market-types button { flex: none; padding: 5px 10px; border-radius: 20px; max-width: 100%; white-space: nowrap; text-overflow: ellipsis; overflow: hidden; }
.fx-market-types button[aria-pressed=true] { background: var(--fx-ink); color: var(--fx-inverse); }
.fx-market-types button:focus-visible { outline-offset: -2px; }
.fx-market-banner {
  position: relative; isolation: isolate; overflow: hidden; border-radius: 18px; margin: 18px 0;
  color: white; overflow-anchor: none;
}
.fx-market-track { display: flex; width: 100%; height: 100%; animation: fx-market-push .44s cubic-bezier(.32,0,.18,1) both; }
@keyframes fx-market-push { from { transform: translateX(0); } to { transform: translateX(-100%); } }
.fx-market-page {
  --start: #123a71; --mid: #247aba; --end: #8bdef1;
  display: flex; position: relative; isolation: isolate; overflow: hidden; flex: 0 0 100%; min-width: 0;
  height: 100%; padding: 20px 26px; background: linear-gradient(112deg, var(--start), var(--mid) 65%, var(--end));
}
.fx-market-page[data-page="1"] { --start: #114461; --mid: #087baa; --end: #73e5df; }
.fx-market-page[data-page="2"] { --start: #1a143d; --mid: #56369c; --end: #dc94ce; }
.fx-market-banner button { border: 0; padding: 0; background: none; color: inherit; }
.fx-market-banner button:focus-visible { outline: 2px solid white; outline-offset: -3px; border-radius: inherit; }
.fx-market-banner .fx-market-slide { width: 100%; height: 166px; display: block; text-align: left; }
.fx-market-copy { display: grid; width: 67%; gap: 4px; align-content: start; }
.fx-market-kicker { font-size: 11px; letter-spacing: .13em; font-weight: 550; }
.fx-market-copy strong { display: flex; align-items: center; min-width: 0; gap: 6px; font-size: 25px; line-height: 1.4; }
.fx-market-copy strong span:last-child { opacity: .75; font-weight: 400; }
.fx-market-copy .fx-plugin-official-icon { flex: none; width: 18px; height: 18px; color: #245da9; background: white; border-radius: 50%; }
.fx-market-blurb { font-size: 13px; line-height: 1.6; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.fx-market-art {
  position: absolute; z-index: -1; top: 50%; left: 81%; transform: translate(-50%, -50%);
  border-radius: 50%; width: 140px; aspect-ratio: 1; display: grid; place-items: center;
  background: #ffffff21; border: 1px solid #ffffff45;
  box-shadow: 0 0 0 30px #ffffff14, 0 0 0 31px #ffffff38, 0 0 0 65px #ffffff12, 0 0 0 66px #ffffff30;
}
.fx-market-art:before, .fx-market-art:after { content: '✦'; position: absolute; font-size: 25px; left: 0; top: 2%; }
.fx-market-art:after { top: 72%; left: 98%; font-size: 17px; }
.fx-market-art .fx-market-icon { width: 90px; transform: rotate(10deg); box-shadow: 0 12px 24px #0225544d, 0 0 0 1px #ffffff42; }
.fx-market-dots { position: absolute; bottom: 9px; left: 23px; display: flex; align-items: center; }
.fx-market-dots button { display: grid; place-items: center; min-width: 28px; height: 28px; padding: 0 4px; }
.fx-market-bar { width: 6px; height: 6px; border-radius: 6px; background: #ffffffb8; overflow: hidden; }
.fx-market-banner .fx-market-rotation {
  position: absolute; z-index: 1; bottom: 9px; right: 12px; width: 32px; height: 32px; border-radius: 50%;
  display: grid; place-items: center; background: #0a173a99;
}
.fx-market-rotation::before { content: ''; width: 9px; height: 12px; border-inline: 3px solid; box-sizing: border-box; }
.fx-market-rotation.paused::before { width: 0; height: 0; margin-left: 3px; border: 7px solid transparent; border-right: 0; border-left: 10px solid; }
.fx-market-hover .fx-market-countdown { animation-play-state: paused; }
@media (pointer: coarse) {
  .fx-market-dots button, .fx-market-banner .fx-market-rotation { min-width: 44px; height: 44px; }
  .fx-market-dots, .fx-market-banner .fx-market-rotation { bottom: 1px; }
}
.fx-market-dots [aria-pressed=true] .fx-market-bar { width: 46px; }
.fx-market-dots [aria-pressed=true] .fx-market-bar:empty::before, .fx-market-countdown {
  content: ''; display: block; height: 100%; background: white; border-radius: inherit;
}
.fx-market-countdown { animation: fx-market-countdown 3s linear both; }
/* Slide the full pill through its clipped track to keep the leading edge round. */
@keyframes fx-market-countdown { from { transform: translateX(calc(6px - 100%)); } to { transform: translateX(0); } }
.fx-market-hidden :is(.fx-market-countdown, .fx-market-track) { animation-play-state: paused; }
@media (prefers-reduced-motion: no-preference) {
  .fx-market-bar { transition: width .32s ease; }
  .fx-market-dots [aria-pressed=true] .fx-market-bar:empty::before { width: 6px; }
}
.fx-market-list { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100px, 100%), 1fr)); gap: 12px 6px; margin-top: 16px; }
.fx-market-list > p { grid-column: 1 / -1; }
.fx-market-item { position: relative; min-width: 0; }
.fx-market-tile {
  border: 0; background: transparent; display: flex; flex-direction: column; align-items: center;
  padding: 10px 3px 7px; width: 100%; border-radius: 14px;
}
/* Reserve the artwork, margins, one title line and the version off screen.
   Only the button is contained so the details panel can extend beyond it. */
@supports (contain-intrinsic-block-size: auto 1lh) and (content-visibility: auto) {
  .fx-market-tile {
    font-size: 13px; content-visibility: auto; contain-intrinsic-block-size: auto calc(87px + 1lh);
  }
}
.fx-market-tile:has(+ .fx-market-panel:not([hidden])) { background: var(--fx-hover); }
.fx-market-tile:disabled, .fx-market-tile[aria-disabled=true] { cursor: default; }
.fx-market-artwork { position: relative; display: grid; }
.fx-market-installed {
  position: absolute; right: -5px; bottom: -4px; width: 21px; height: 21px; border-radius: 50%;
  display: grid; place-items: center; color: white; background: #21af61; border: 2px solid var(--fx-bg);
  box-shadow: 0 1px 3px var(--fx-shadow);
}
.fx-market-progress {
  position: absolute; inset: 0; display: grid; place-items: center; border-radius: 23%; background: #06112675;
  -webkit-backdrop-filter: blur(2px); backdrop-filter: blur(2px);
}
.fx-market-spinner {
  width: 32px; height: 32px; border-radius: 50%; border: 3px solid #ffffff55; border-top-color: white; background: #06112655;
  border-right-color: white; animation: fx-market-spin .85s linear infinite;
}
.fx-market-icon {
  width: 60px; aspect-ratio: 1; display: grid; place-items: center; border-radius: 23%; background: var(--fx-panel-2);
  color: var(--fx-muted); box-shadow: 0 3px 9px var(--fx-shadow-deep), 0 0 0 1px var(--fx-border);
}
.fx-market-icon img { width: 100%; height: 100%; border-radius: inherit; object-fit: cover; }
.fx-market-name, .fx-market-version { display: flex; align-items: center; gap: 5px; max-width: 100%; font-size: 13px; font-weight: 500; margin-top: 9px; }
.fx-market-title, .fx-market-version { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.fx-market-name .fx-plugin-official-icon { flex: none; color: var(--fx-blue); }
.fx-market-dot { width: 7px; height: 7px; flex: none; background: #0a84ff; border-radius: 50%; }
.fx-market-version { color: var(--fx-muted); font-size: 11px; font-weight: 400; height: 17px; margin-top: 1px; }
.fx-market-panel {
  position: absolute; z-index: 2; top: 100%; ${scrollPane} overscroll-behavior: contain; overflow-anchor: none;
  padding: 15px; background: var(--fx-card); border: 1px solid var(--fx-border); border-radius: 16px;
  box-shadow: 0 8px 32px var(--fx-shadow-deep);
}
.fx-market-panel.above { top: auto; bottom: 100%; }
.fx-market-panel h2 { display: inline; margin: 0; font-size: 15px; }
.fx-market-installed-label { font-size: 12px; margin-left: 8px; color: var(--fx-green); font-weight: 550; }
.fx-market-panel .fx-plugin-hint { margin-top: 4px; }
.fx-market-owner { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 6px; line-height: 20px; }
.fx-market-owner a { justify-self: start; overflow-wrap: anywhere; color: var(--fx-blue); text-decoration: none; }
.fx-market-owner a:hover { text-decoration: underline; }
.fx-market-panel p, .fx-market-form p { font-size: 13px; color: var(--fx-label); }
.fx-market-message, .fx-market-new { margin: 6px 0; font-size: 12px; color: var(--fx-muted); }
.fx-market-message[role=alert], .fx-market-version.error { color: var(--fx-red); }
.fx-market-new { font-weight: 600; color: var(--fx-blue); }
@keyframes fx-market-spin { to { transform: rotate(1turn); } }
@media (prefers-reduced-motion: reduce) {
  .fx-market-spinner, .fx-market-refresh[aria-busy=true] svg { animation: none; }
}
@container (max-width: 560px) {
  .fx-market-filters .fx-plugin-search { max-width: none; flex-basis: 100%; order: -1; }
  .fx-market-types { gap: 1px; }
  .fx-market-types button { padding: 5px 8px; font-size: 12px; }
  .fx-market-list { grid-template-columns: repeat(auto-fill, minmax(min(96px, 100%), 1fr)); }
  .fx-market-art { width: 100px; left: 82%; }
  .fx-market-art .fx-market-icon { width: 65px; }
  .fx-market-page { padding: 16px; }
  .fx-market-dots { left: 13px; }
  .fx-market-copy strong { font-size: 21px; }
  .fx-market-blurb { font-size: 12px; -webkit-line-clamp: 3; }
}
@container (max-width: 436px) {
  .fx-market-tabs [aria-pressed] { padding-inline: 7px; font-size: 12px; }
  .fx-market-controls { flex-basis: 152px; }
  .fx-market-controls:has(.fx-btn-danger:not([hidden])) { flex-basis: 100%; }
  .fx-market-repo { flex: 1 1 auto; }
  .fx-market .fx-market-add span { display: none; }
  .fx-market .fx-btn { padding-inline: 9px; font-size: 12px; }
  .fx-market .fx-plugin-heading h1 { font-size: 22px; }
  .fx-market-banner .fx-market-slide { height: 148px; }
  .fx-market-dots { bottom: 4px; }
  .fx-market-copy { gap: 2px; }
  .fx-market-tabs, .fx-market-filters { margin: 12px 0; }
  .fx-market-banner { margin: 12px 0; }
  .fx-market .fx-market-repo select { max-width: none; }
}
`
