import { t } from './locale.js'
import { h, themePalette } from '@flowx/client-modules/ui'

const styles = `
${themePalette({
  'usage-track': ['#dfdfdf', '#ffffff32'],
  'usage-fill': ['#686868', '#cdcdcd'],
  'usage-symbol': ['#cdcdcd', '#ffffff48'],
  'usage-low': ['#c44f4d', '#ff6764'],
})}
.fx-usage { position: relative; }
.fx-usage-button {
  display: grid; place-items: center; width: 36px; height: 36px; border: 0; padding: 0;
  border-radius: 50%; background: transparent; color: var(--fx-usage-fill);
}
.fx-compact .fx-usage-button { width: 34px; height: 34px; }
.fx-usage-button:is(:hover,[aria-expanded=true]) { background: var(--fx-hover); }
.fx-usage-button svg { grid-area: 1 / 1; overflow: visible; }
.fx-usage-button:is([data-source=included],[data-source=reserve])::after {
  content: ''; grid-area: 1 / 1; width: 7.5px; height: 7.5px; transform: rotate(45deg);
  border-radius: 2px; background: var(--fx-usage-symbol);
}
.fx-usage-button .low { color: var(--fx-usage-low); }
.fx-usage-credit {
  display: grid; place-items: center; width: 24px; height: 24px; border-radius: 50%;
  background: var(--fx-card); border: 1.75px solid var(--fx-usage-track);
  font-size: 11px; font-weight: 600; font-variant-numeric: tabular-nums;
}
.fx-usage-panel {
  position: fixed; z-index: 90; inset: auto; margin: 0; width: min(260px, 100vw - 16px);
  padding: 4px; border: 0; border-radius: 16px; font-size: 13px; line-height: 20px; color: var(--fx-ink);
  background: color-mix(in srgb, var(--fx-card) 96%, transparent);
  -webkit-backdrop-filter: blur(20px); backdrop-filter: blur(20px);
  box-shadow: 0 0 0 .5px color-mix(in srgb, var(--fx-ink) 12%, transparent), 0 8px 16px -4px var(--fx-shadow-deep);
  overflow: auto; overscroll-behavior: contain; overflow-wrap: anywhere; -webkit-user-select: none; user-select: none;
}
.fx-usage-heading { padding: 4px 8px; color: color-mix(in srgb, var(--fx-ink) 50%, transparent); }
.fx-usage-rows { margin: 6px 8px; padding: 6px 0; border-block: 1px solid color-mix(in srgb, var(--fx-ink) 8%, transparent); }
.fx-usage-row, .fx-usage-manage {
  display: flex; align-items: center; min-height: 31px; padding: 5px 0; gap: 8px;
}
.fx-usage-row { justify-content: space-between; position: relative; }
.fx-usage-row dd { margin: 0; text-align: end; font-variant-numeric: tabular-nums; }
.fx-usage-manage {
  border: 0; background: transparent; border-radius: 10px; width: 100%; padding-inline: 8px; outline-offset: -2px;
}
.fx-usage-manage:hover { background: var(--fx-hover); }
.fx-usage-tip, .fx-usage-row[data-reset]:hover::after {
  z-index: 91; padding: 6px 10px; color: var(--fx-inverse); background: var(--fx-ink);
  font-size: 12px; line-height: 18px; border-radius: 9px; white-space: pre-line; pointer-events: none;
  text-align: center; font-variant-numeric: tabular-nums;
}
.fx-usage-tip { position: fixed; width: max-content; max-width: calc(100vw - 16px); }
.fx-usage-row[data-reset]:hover::after {
  content: attr(data-reset); position: absolute; bottom: 100%; right: 0; text-align: start; animation: fx-usage-tip .35s step-end;
}
@keyframes fx-usage-tip { from { opacity: 0 } to { opacity: 1 } }
@media (prefers-reduced-motion: no-preference) {
  .fx-usage-fill { transition: stroke-dashoffset .4s cubic-bezier(.2,0,.2,1), opacity .4s; }
  .fx-usage-panel { animation: fx-usage-open .14s cubic-bezier(.2,.8,.25,1); }
  @keyframes fx-usage-open { from { opacity: 0; transform: scale(.96); } }
}
`

// Both arcs start on the left. The short arc spans 100° above, the long one 200° below.
function arc(halfAngle, upper) {
  const angle = halfAngle * Math.PI / 180
  const x = 12.5 * Math.sin(angle)
  const y = 16 + (upper ? -1 : 1) * 12.5 * Math.cos(angle)
  return `M${16 - x} ${y} A12.5 12.5 0 ${upper ? '0 1' : '1 0'} ${16 + x} ${y}`
}

const full = 'M16 3.5a12.5 12.5 0 1 1 0 25a12.5 12.5 0 1 1 0 -25'
const split = [arc(50, true), arc(100, false)]

function meter(button, values) {
  const paths = values.length === 2 ? split : [full]
  let fills = button.querySelectorAll('.fx-usage-fill')
  if (fills.length !== paths.length) {
    button.replaceChildren(h('svg', {
      width: 24, height: 24, viewBox: '2.5 2.5 27 27', fill: 'none', 'stroke-width': 2,
      'stroke-linecap': 'round', 'aria-hidden': 'true',
    }, paths.map(d => [
      h('path', { d, stroke: 'var(--fx-usage-track)' }),
      h('path', { d, class: 'fx-usage-fill', stroke: 'currentColor', pathLength: 100, 'stroke-dasharray': 100 }),
    ])))
    fills = button.querySelectorAll('.fx-usage-fill')
  }
  fills.forEach((path, i) => {
    const left = values[i]
    path.classList.toggle('low', left < 15)
    path.setAttribute('stroke-dashoffset', 100 - left)
    path.setAttribute('opacity', left > 0 ? '1' : '0')
  })
}

function resetHint(resetAt) {
  const reset = resetAt && new Date(resetAt)
  return reset ? reset.toLocaleString(t.tag, {
    month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false,
  }) + t(' 重置') : undefined
}

function row(label, value, hint) {
  return h('div', { class: 'fx-usage-row', 'data-reset': hint, 'aria-description': hint },
    h('dt', {}, label), h('dd', {}, value))
}

function planName(plan) {
  if (['pro', 'prolite', 'promax'].includes(plan)) return 'Pro'
  return plan?.replaceAll('_', ' ').replace(/\b\w/g, letter => letter.toUpperCase()) || 'ChatGPT'
}

export function usageButton(ctx) {
  const panelId = 'fx-codex-usage'
  const button = h('button', {
    type: 'button', class: 'fx-usage-button', 'aria-label': t('用量'), 'aria-expanded': 'false',
    popovertarget: panelId, 'aria-controls': panelId,
  })
  const tip = h('div', { class: 'fx-usage-tip', role: 'tooltip', hidden: true })
  const heading = h('div', { class: 'fx-usage-heading' })
  const rows = h('dl', { class: 'fx-usage-rows' })
  const manage = h('button', { type: 'button', class: 'fx-usage-manage', autofocus: true, onClick() {
    close()
    button.focus({ preventScroll: true })
    ctx.shell.navigate('apps', { localApp: 'codex' })
  } }, t('管理用量'))
  const panel = h('div', { class: 'fx-usage-panel', id: panelId, popover: 'auto', role: 'group',
    'aria-label': t('Codex 用量') }, heading, rows, manage)
  const node = h('div', { class: 'fx-usage', hidden: true }, h('style', {}, styles), button, panel, tip)
  let tipTimer, timer, request, nextRead = 0, open = false, displayed
  const lifetime = new window.AbortController()
  const { signal } = lifetime

  let current
  function render(quota, stale) {
    current = { quota, stale }
    if (!quota) {
      close()
      node.hidden = true
      displayed = undefined
      return
    }
    const key = JSON.stringify([t.language, quota, !!stale])
    if (key === displayed) return
    const { windows, balance, plan, allowed, menu } = quota
    const periods = [[300, t('5 小时限额')], [10080, t('每周限额')]].flatMap(([minutes, label]) => {
      const period = windows.find(w => Math.abs(w.minutes - minutes) <= 1)
      if (!period) return []
      const left = Math.min(100, Math.max(allowed ? 1 : 0, 100 - period.used))
      return [{ minutes, label, left, resetAt: period.resetAt }]
    })
    const credits = Number(balance)
    const source = menu?.source ?? (allowed !== false ? 'included' : credits > 0 || balance === '不限量' ? 'credits' : 'unavailable')
    const funded = source === 'credits'
    const hasRing = source === 'included' && periods.length === windows.length && periods.at(-1)?.minutes === 10080
    button.dataset.source = source
    if (hasRing) meter(button, periods.map(p => p.left))
    else if (funded || source === 'unavailable') {
      button.replaceChildren(h('span', { 'aria-hidden': 'true', class: 'fx-usage-credit' + (funded ? '' : ' low') },
        !funded ? '!' : credits >= 0 && credits < 20 ? Math.ceil(credits) : '◆'))
    } else button.replaceChildren()
    const title = menu?.heading ?? (funded ? t('额度来源：积分余额') : source === 'unavailable' ? t('用量已耗尽')
      : t('额度来源：你的 ') + planName(plan) + t(' 套餐'))
    heading.textContent = stale ? t('刷新失败，显示上次用量') : title
    const items = menu ? menu.rows.map(item => row(item.label, item.value, item.hover))
      : periods.map(({ label, left, resetAt }) => row(label, t('剩余 ') + Math.round(left) + '%', resetHint(resetAt)))
    if (!menu && balance != null) items.push(row(t('额度'), t('额度：') + balance))
    if (!items.length) items.push(row(t('限额'), t('暂时无法读取')))
    rows.replaceChildren(...items)
    tip.textContent = !hasRing ? title
      : periods.map(p => p.label + t(' · 剩余 ') + Math.round(p.left) + '%').join('\n')
    button.setAttribute('aria-description', tip.textContent)
    node.hidden = false
    displayed = key
  }

  // Use the same measured anchor in WebKit 17 and Chromium, including narrow headers.
  function place(element, width) {
    const box = button.getBoundingClientRect()
    const above = box.top > window.innerHeight - box.bottom
    const space = above ? box.top : window.innerHeight - box.bottom
    const center = box.left + box.width / 2
    const left = Math.max(8, Math.min(center - width / 2, window.innerWidth - width - 8))
    Object.assign(element.style, {
      left: left + 'px', maxHeight: Math.max(0, space - 13) + 'px',
      bottom: above ? window.innerHeight - box.top + 5 + 'px' : 'auto',
      top: above ? 'auto' : box.bottom + 5 + 'px',
      transformOrigin: (center - left) + 'px ' + (above ? 'bottom' : 'top'),
    })
  }
  function hideTip() {
    clearTimeout(tipTimer)
    tip.hidden = true
  }
  function showTip(event) {
    if (event.pointerType === 'touch' || open) return
    hideTip()
    tipTimer = setTimeout(() => {
      tip.hidden = false
      place(tip, tip.offsetWidth)
    }, 400)
  }
  button.onpointerenter = showTip
  button.onpointerleave = button.onblur = hideTip
  button.onfocus = event => {
    if (document.documentElement.hasAttribute('data-fx-keyboard')) showTip(event)
  }
  function toggle(visible) {
    hideTip()
    open = visible
    button.setAttribute('aria-expanded', String(open))
    if (open) {
      place(panel, 260)
      load()
    }
  }
  function close() {
    hideTip()
    if (!open) return
    if (panel.hidePopover) panel.hidePopover()
    else {
      panel.hidden = true
      toggle(false)
    }
  }
  if (panel.showPopover) {
    panel.addEventListener('beforetoggle', event => toggle(event.newState === 'open'))
  } else {
    panel.removeAttribute('popover')
    button.removeAttribute('popovertarget')
    panel.hidden = true
    button.onclick = () => {
      panel.hidden = open
      toggle(!open)
      if (open) manage.focus({ preventScroll: true })
    }
    document.addEventListener('pointerdown', e => { if (!node.contains(e.target)) close() }, { signal, capture: true })
  }
  document.addEventListener('focusin', e => { if (open && !node.contains(e.target)) close() }, { signal })
  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape') return
    hideTip()
    if (!open) return
    e.preventDefault()
    e.stopPropagation()
    close()
    button.focus({ preventScroll: true })
    hideTip()
  }, { signal, capture: true })
  window.addEventListener('resize', close, { signal })
  window.addEventListener('blur', close, { signal })

  function schedule() {
    clearTimeout(timer)
    if (nextRead) timer = setTimeout(load, Math.max(1000, nextRead - Date.now()))
  }
  async function load() {
    if (signal.aborted || request || document.visibilityState === 'hidden') return
    if (Date.now() < nextRead) return schedule()
    if (!ctx.shell.pages().includes('apps')) return
    clearTimeout(timer)
    nextRead = 0
    const current = request = new AbortController()
    try {
      for (const wait of [false, true]) {
        const response = await fetch('/api/apps/quotas', {
          method: 'POST', headers: { 'x-flowx-apps': '1', 'content-type': 'application/json' },
          body: JSON.stringify({ id: 'codex', wait }), signal: current.signal,
        })
        if (!response.ok) throw new Error()
        const list = await response.json()
        if (request !== current) return
        const item = list.find(entry => entry.id === 'codex')
        if (item?.unavailable) throw new Error()
        render(item?.quota, item?.stale)
        if (response.headers.get('x-flowx-refreshing') !== '1') {
          if (item?.quota) nextRead = Number(response.headers.get('x-flowx-next-read')) || Date.now() + 30_000
          break
        }
      }
    } catch {
      if (request !== current) return
      displayed = undefined
      heading.textContent = t('刷新失败，显示上次用量')
      nextRead = Date.now() + 30_000
    } finally {
      if (request === current) {
        request = undefined
        schedule()
      }
    }
  }
  function reset() {
    clearTimeout(timer)
    request?.abort()
    request = undefined
    nextRead = 0
  }
  function reload() {
    reset()
    if (!ctx.shell.pages().includes('apps')) render(null)
    else load()
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') { close(); reset() }
    else load()
  }, { signal })
  window.addEventListener('focus', load, { signal })
  window.addEventListener('online', reload, { signal })
  const off = [
    ctx.on('locale/change', () => {
      manage.textContent = t('管理用量')
      panel.setAttribute('aria-label', t('Codex 用量'))
      button.setAttribute('aria-label', t('用量'))
      if (current?.quota) render(current.quota, current.stale)
    }),
    ctx.on('client-ready', load), ctx.on('modules-changed', reload),
    ctx.on('invalidate', key => {
      if (key === 'app-bindings') render(null)
      if (key === 'app-bindings' || key === 'app-quota:codex') reload()
      else if (!key) load()
    }),
  ]
  load()
  return { node, dispose() {
    lifetime.abort()
    off.forEach(remove => remove())
    reset()
    close()
  } }
}
