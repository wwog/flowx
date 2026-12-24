import { h } from '@flowx/client-modules/ui'
import { festivals } from './themes.js'

const css = `
.fx-fest-heading, .fx-fest-toolbar { display:flex; align-items:center; justify-content:space-between; gap:12px }
.fx-fest-heading button, .fx-fest-preview button, .fx-fest-banner button {
  border:0; padding:0; background:none; border-radius:8px;
}
.fx-fest-heading .fx-fest-switch {
  display:flex; align-items:center; padding:3px; flex:none; width:42px; height:24px; border-radius:20px;
  background:var(--fx-faint);
}
.fx-fest-switch::after { content:''; width:18px; height:18px; background:white; border-radius:50%; box-shadow:0 1px 3px #0003 }
.fx-fest-switch[aria-checked=true] { background:light-dark(#207d5d, #218963) }
.fx-fest-switch[aria-checked=true]::after { transform:translateX(18px) }
.fx-fest-heading button:disabled, .fx-fest-preview button:disabled, .fx-fest-banner button:disabled { opacity:.55; cursor:default }
.fx-fest-banner {
  /* The browser must not anchor the pane to a changing, vertically centered child. */
  overflow-anchor:none;
  position:relative; overflow:hidden; border-radius:18px; margin:23px 0 0; isolation:isolate;
  background:linear-gradient(164deg, var(--fest-sky, var(--fx-panel-2)), var(--fx-card));
  display:grid; place-items:center; gap:5px; padding:16px;
  --fest-size:clamp(68px,12cqw,98px);
  grid-template-rows:minmax(var(--fest-size),auto) minmax(27px,auto) minmax(18px,auto);
  box-shadow:inset 0 0 0 1px var(--fx-border);
}
.fx-fest-banner [hidden] { display:none }
.fx-fest-banner .fx-fest-placeholder { grid-area:1 / 1 / -1 / -1 }
.fx-fest-visual { display:flex; align-items:center; gap:12px; text-align:center }
.fx-fest-banner strong { font-size:18px; font-weight:600 }
.fx-fest-banner small, .fx-fest-choice small { color:var(--fx-muted); font-size:12px }
.fx-fest-banner .fx-fest-mascot { width:var(--fest-size) }
.fx-fest-banner button {
  flex:none; font-size:13px; color:var(--fx-blue); padding:6px 12px; background:var(--fx-tint);
}
.fx-fest-banner button:enabled:hover { background:var(--fx-hover) }
.fx-fest-toolbar { margin:26px 0 12px; flex-wrap:wrap }
.fx-fest-toolbar h2 { margin:0 auto 0 0 }
.fx-fest-toolbar button { color:var(--fx-festival, var(--fx-blue)); font-size:13px; font-weight:500; padding:5px 8px }
.fx-fest-toolbar button[aria-pressed=true] { background:var(--fx-tint) }
.fx-fest-toolbar button:hover:enabled { background:var(--fx-hover) }
.fx-fest-grid { display:grid; grid-template-columns:repeat(4, minmax(0, 1fr)); gap:12px }
.fx-fest-grid .fx-fest-choice {
  position:relative; display:flex; flex-direction:column; align-items:center; gap:3px;
  background:linear-gradient(160deg, color-mix(in srgb,var(--fest-sky) 56%,var(--fx-card)), var(--fx-card));
  border-radius:14px; padding:6px 4px 10px; border:1px solid var(--fx-border);
}
.fx-fest-choice strong { font-weight:550; font-size:14px }
.fx-fest-choice .fx-fest-mascot { width:clamp(52px,10cqw,68px); margin-bottom:2px }
.fx-fest-choice:hover:enabled, .fx-fest-choice[aria-pressed=true] { border-color:var(--fx-festival) }
.fx-fest-choice[aria-pressed=true] { box-shadow:0 0 0 1px var(--fx-festival) }
.fx-fest-choice[aria-pressed=true]::after {
  content:''; position:absolute; top:10px; right:10px; width:13px; height:8px;
  border:solid var(--fx-festival); border-width:0 0 2px 2px; transform:rotate(-45deg);
}
.fx-settings .fx-fest-preview p { font-size:13px; margin-top:14px }
.fx-settings .fx-fest-error { color:var(--fx-red) }
@media (prefers-reduced-motion:no-preference) {
  .fx-fest-switch::after { transition:transform .18s }
}
@media (prefers-reduced-motion:reduce), (forced-colors:active) { .fx-fest-replay { display:none } }
@container (max-width:480px) {
  .fx-fest-grid { grid-template-columns:repeat(2,1fr); gap:9px }
  .fx-fest-toolbar { gap:3px }
  .fx-fest-toolbar button { padding:5px }
}
`

export function settings({ subscribe, save, replay, restore, canDecorate, restoreDecoration }) {
  const toggle = h('button', { class: 'fx-fest-switch', role: 'switch', 'aria-label': '开启节日氛围',
    onclick: () => save('enabled', toggle.getAttribute('aria-checked') !== 'true') })
  const mascot = () => h('span', { class: 'fx-fest-mascot', 'aria-hidden': 'true' })
  const art = mascot()
  const name = h('strong')
  const date = h('small')
  const placeholder = h('div', { class: 'fx-fest-placeholder' })
  const error = h('div', { class: 'fx-fest-error', role: 'alert' })
  const visual = h('div', { class: 'fx-fest-visual' }, art, error)
  const banner = h('div', { class: 'fx-fest-banner', role: 'status' }, visual, name, date, placeholder)
  const inner = h('div', { class: 'fx-settings-inner' },
    h('header', { class: 'fx-fest-heading' }, h('h1', {}, '节日氛围'), toggle),
    h('p', {}, '节日前后各两天自动显示，重叠时优先显示较晚的节日。将鼠标移到 Flowx 角标上可关闭本次氛围。',
      canDecorate && '单独关闭窗饰会保留主题和动效。'),
    banner)
  const node = h('div', { class: 'fx-settings' }, h('style', {}, css), inner)
  // A transient native disabled state would blur the focused control and flash every card.
  inner.addEventListener('click', event => {
    if (event.target.closest('[aria-disabled=true]')) event.stopPropagation()
  }, true)
  let preview
  const reopen = h('button', { class: 'fx-fest-restore', onclick: restore }, '恢复本次氛围')
  const showDecoration = h('button', { class: 'fx-fest-restore-decoration', onclick: restoreDecoration }, '恢复本次窗饰')
  function picker() {
    const grid = h('div', { class: 'fx-fest-grid' }, Object.entries(festivals).map(([id, item]) =>
      h('button', { class: 'fx-fest-choice', value: id, onclick: () => save('preview', id) },
        mascot(), h('strong', {}, item.name), h('small', {}, item.date))))
    return h('div', { class: 'fx-fest-preview' },
      h('div', { class: 'fx-fest-toolbar' }, h('h2', {}, '开发预览'),
        h('button', { value: 'auto', onclick: () => save('preview', 'auto') }, '跟随日期'),
        h('button', { class: 'fx-fest-replay', onclick: replay }, '重播动画')),
      grid,
      h('p', {}, '预览会同步到其他开发窗口。选择「跟随日期」恢复自动切换。'))
  }
  function updateText(element, text) {
    if (element.textContent !== text) element.textContent = text
  }
  const dispose = subscribe(({ calendar, enabled, selected, current, dismissed, hiddenDecoration, busy, message }) => {
    toggle.disabled = !calendar
    toggle.setAttribute('aria-disabled', String(busy || toggle.disabled))
    toggle.setAttribute('aria-checked', String(enabled))
    updateText(error, message)
    error.hidden = !message
    // Keep the same three tracks through saves, storage echoes and changes of date.
    const action = dismissed ? reopen : current && hiddenDecoration ? showDecoration : null
    for (const button of [reopen, showDecoration]) {
      if (button !== action) button.remove()
      else if (!button.parentNode) visual.append(button)
      button.setAttribute('aria-disabled', String(busy))
    }
    art.hidden = !current || !!message
    name.hidden = date.hidden = !current && !dismissed
    updateText(name, dismissed ? '已关闭本次' + festivals[dismissed].name + '氛围' : current?.name ?? '')
    updateText(date, dismissed ? '其他节日仍会自动显示' : current
      ? current.date + (selected === 'auto' ? ' · 自动显示' : ' · 预览中') : '')
    placeholder.hidden = !!(current || dismissed || message)
    visual.hidden = !placeholder.hidden
    updateText(placeholder, placeholder.hidden ? '' : !calendar ? '正在读取节日日历…'
      : enabled ? '已开启，等待下一个节日' : '节日氛围已关闭')
    if (!calendar?.development) {
      preview?.remove()
      preview = undefined
      return
    }
    if (!preview) {
      preview = picker()
      inner.append(preview)
    }
    for (const button of preview.querySelectorAll('.fx-fest-toolbar button, .fx-fest-choice')) {
      if (button.value) button.setAttribute('aria-pressed', String(button.value === selected))
      button.disabled = !enabled || (!button.value && !current)
      button.setAttribute('aria-disabled', String(busy || button.disabled))
    }
  })
  return { node, dispose }
}
