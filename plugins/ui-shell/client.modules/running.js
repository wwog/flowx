import { t } from './locale.js'
import { apiRequest, h } from '@flowx/client-modules/ui'
import { navIcon } from './icons.js'

export const runningStyles = `
.fx-nav-list:has(.fx-running-panel) { z-index: 40; }
.fx-running-panel {
  position: fixed; z-index: 2; width: min(278px, 100vw - 16px); display: flex; flex-direction: column;
  padding: 5px; border: 1px solid var(--fx-border); border-radius: 14px;
  background: var(--fx-panel); color: var(--fx-ink); box-shadow: 0 6px 24px var(--fx-shadow-deep);
}
.fx-running-heading {
  display: flex; align-items: center; justify-content: space-between; padding: 7px 9px 9px;
  font-size: 12px; font-weight: 600; color: var(--fx-label);
}
.fx-running-heading span { color: var(--fx-blue); font-variant-numeric: tabular-nums; }
.fx-running-list { min-height: 0; overscroll-behavior: contain; }
.fx-running-list button {
  display: flex; align-items: center; gap: 10px; width: 100%; text-align: left;
  padding: 7px 9px; border: 0; border-radius: 8px; background: transparent; outline-offset: -2px;
}
.fx-running-list button:hover { background: var(--fx-hover); }
.fx-running-list button::before {
  content: ''; flex: none; width: 6px; height: 6px; border-radius: 50%; background: var(--fx-blue);
}
.fx-running-list button span { min-width: 0; flex: 1; }
.fx-running-list bdi, .fx-running-list small {
  display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.fx-running-list bdi { font-size: 13px; font-weight: 500; }
.fx-running-list small { font-size: 11px; color: var(--fx-muted); font-variant-numeric: tabular-nums; }
.fx-running-list svg { width: 13px; color: var(--fx-faint); }
.fx-running-note { padding: 12px 9px; text-align: center; color: var(--fx-muted); font-size: 12px; }
.fx-running-note button { border: 0; border-radius: 5px; color: var(--fx-blue); background: transparent; }
.fx-running-note button:hover { background: var(--fx-hover); }
`

async function entries({ agent, id: page }, signal) {
  if (agent) {
    const { chats } = await apiRequest('/agent/running', { signal })
    return chats.filter(chat => !!chat.channel === (page === 'personal')).map(({ id, title, project, projectName, channel, workflow }) => ({
      key: id, title, detail: [channel && !title.includes(channel) && channel,
        channel ? t('私聊') : workflow ? t('工作流') : t('项目'), projectName].filter(Boolean).join(' · '),
      target: { project, chat: id },
    }))
  }
  const { runs } = await apiRequest('/status/runs', { signal })
  return runs.map(({ runId, definitionId, title, createdAt }) => {
    const time = createdAt && new Date(createdAt).toLocaleTimeString(t.tag, { hour12: false })
    return { key: runId, title, detail: [time, runId.slice(0, 8)].filter(Boolean).join(' · '),
      target: { definitionId, runId } }
  })
}

// Keep one popup for all tabs. Mount beside the tab, including in the overflow
// grid, so entering a row doesn't dismiss its parent or trigger a tab click.
export function installRunning(list, signal, onOpen) {
  const items = new Map()
  let current, hideTimer

  function close() {
    clearTimeout(hideTimer)
    if (!current) return
    const { panel, button, request, refreshTimer } = current
    current = undefined
    clearTimeout(refreshTimer)
    request?.abort()
    button.setAttribute('aria-expanded', 'false')
    button.removeAttribute('aria-controls')
    button.onpointerleave = null
    if (panel.contains(document.activeElement)) button.focus({ preventScroll: true })
    panel.remove()
  }
  function leave(event) {
    if (event.pointerType === 'touch') return
    clearTimeout(hideTimer)
    hideTimer = setTimeout(() => {
      if (!current?.panel.contains(document.activeElement)) close()
    }, 220)
  }
  function focusRow(menu, last) {
    const row = last ? menu.rows.lastElementChild : menu.rows.firstElementChild
    if (!row) return
    row.focus({ preventScroll: true })
    row.scrollIntoView?.({ block: 'nearest' })
    menu.focus = undefined
  }

  function render(menu, entries) {
    const { rows, item, note } = menu
    const scroll = rows.scrollTop
    const keep = new Set()
    for (const entry of entries) {
      let row = menu.buttons.get(entry.key)
      if (!row) {
        row = h('button', {
          type: 'button', role: 'menuitem', tabindex: -1,
          dataset: item.agent ? { chatId: entry.key } : { runId: entry.key },
          onClick() {
            if (current !== menu) return
            close()
            item.ctx.shell.navigate(item.id, entry.target)
          },
        }, h('span', {}, h('bdi'), h('small')), navIcon('M9 5l7 7-7 7'))
        rows.append(row)
        menu.buttons.set(entry.key, row)
      }
      const [name, detail] = row.firstChild.children
      if (name.textContent !== entry.title) name.textContent = entry.title
      if (detail.textContent !== entry.detail) detail.textContent = entry.detail
      keep.add(entry.key)
    }
    for (const [key, row] of menu.buttons) {
      if (keep.has(key)) continue
      if (row === document.activeElement) {
        const next = row.nextElementSibling || row.previousElementSibling || menu.button
        next.focus({ preventScroll: true })
      }
      row.remove()
      menu.buttons.delete(key)
    }
    note.hidden = !!entries.length
    note.textContent = t('暂无正在运行的') + (item.agent ? t('会话') : t('工作流'))
    rows.scrollTop = scroll
    if (menu.focus !== undefined) focusRow(menu, menu.focus)
  }

  async function load(menu) {
    menu.refreshTimer = undefined
    const request = menu.request = new AbortController()
    try {
      const result = await entries(menu.item, request.signal)
      if (!request.signal.aborted) render(menu, result)
    } catch {
      if (request.signal.aborted) return
      menu.note.hidden = false
      const retry = h('button', { type: 'button', text: t('重试'), onClick: () => refresh(menu.item) })
      menu.note.replaceChildren(t('读取失败'), retry)
      if (menu.focus !== undefined) retry.focus({ preventScroll: true })
    } finally {
      menu.request = undefined
      if (menu.dirty && current === menu) refresh(menu.item)
    }
  }
  function refresh(item) {
    const menu = current
    if (menu?.item !== item || menu.refreshTimer) return
    // A burst of starts and finishes shouldn't keep cancelling the first response.
    menu.dirty = !!menu.request
    if (!menu.dirty) menu.refreshTimer = setTimeout(() => load(menu), 60)
  }
  function open(item, focus) {
    clearTimeout(hideTimer)
    const button = item.badge.parentElement
    if (!button || list.inert || list.classList.contains('reordering')) return
    if (current?.item === item) {
      if (focus !== undefined) {
        current.focus = focus
        focusRow(current, focus)
      }
      return
    }
    close()
    // Transition snapshots of the page and sidebar would cover this list.
    onOpen()
    const label = item.agent ? t('正在运行的会话') : t('正在运行的工作流')
    const total = h('span', { text: item.count })
    const rows = h('div', { class: 'fx-running-list fx-scroll', role: 'menu', 'aria-label': label })
    const note = h('div', { class: 'fx-running-note', role: 'status', text: t('加载中…') })
    const panel = h('div', { class: 'fx-running-panel', id: 'fx-running-panel' },
      h('div', { class: 'fx-running-heading' }, label, total), rows, note)
    const menu = current = { item, panel, button, rows, note, total, buttons: new Map(), focus }
    panel.onpointerenter = () => clearTimeout(hideTimer)
    panel.onpointerleave = leave
    button.onpointerleave = leave
    button.setAttribute('aria-expanded', 'true')
    button.setAttribute('aria-controls', panel.id)
    button.parentElement.append(panel)
    const anchor = button.getBoundingClientRect()
    const above = anchor.top > window.innerHeight - anchor.bottom
    const space = above ? anchor.top : window.innerHeight - anchor.bottom
    panel.style.maxHeight = Math.min(358, space - 14) + 'px'
    panel.style[above ? 'bottom' : 'top'] = (above ? window.innerHeight - anchor.top : anchor.bottom) + 6 + 'px'
    panel.style.left = Math.max(8, Math.min(anchor.left, window.innerWidth - panel.offsetWidth - 8)) + 'px'
    void load(menu)
  }

  function watch(ctx, id, field, unit) {
    const badge = h('span', { class: 'fx-nav-running', role: 'status' })
    const item = { id, ctx, agent: id === 'agent' || id === 'personal', badge, count: 0 }
    items.set(id, item)
    badge.onpointerenter = event => { if (!event.buttons && event.pointerType !== 'touch') open(item) }
    badge.onclick = event => {
      event.stopPropagation()
      if (current?.item === item && event.pointerType === 'touch') close()
      else open(item)
    }
    function update(activity) {
      const count = activity?.[field] ?? 0
      const next = id === 'agent' ? count - (activity?.runningPersonal ?? 0) : count
      if (item.count === next) return
      const visible = item.count > 0
      item.count = next
      if (!next) {
        if (current?.item === item) close()
        badge.parentElement.removeAttribute('aria-expanded')
        badge.parentElement.removeAttribute('aria-haspopup')
        return ctx.shell.setPageBadge(id, null)
      }
      badge.setAttribute('aria-label', next + unit + t('正在运行'))
      badge.classList.toggle('capped', next > 99)
      badge.textContent = next > 99 ? '99+' : String(next)
      if (!visible) {
        ctx.shell.setPageBadge(id, badge)
        badge.parentElement.setAttribute('aria-haspopup', 'menu')
        badge.parentElement.setAttribute('aria-expanded', 'false')
      }
      if (current?.item === item) {
        current.total.textContent = String(next)
        refresh(item)
      }
    }
    update(ctx.manifest.activity)
    ctx.on('activity', update)
    ctx.on('invalidate', key => {
      if (!key || key === (item.agent ? 'running-chats' : 'running-workflows')) refresh(item)
    })
    ctx.effect(() => () => {
      if (current?.item === item) close()
      items.delete(id)
    })
  }

  function outside(event) {
    if (current && !current.panel.contains(event.target) && !current.button.contains(event.target)) close()
  }
  const options = { signal, capture: true }
  document.addEventListener('pointerdown', outside, options)
  document.addEventListener('focusin', outside, options)
  window.addEventListener('resize', close, options)
  window.addEventListener('blur', close, { signal })
  list.addEventListener('keydown', event => {
    const item = items.get(event.target.dataset.nav)
    const up = event.key === 'ArrowUp'
    if (item?.count && (up || event.key === 'ArrowDown')) {
      event.preventDefault()
      return open(item, up)
    }
    if (!current?.rows.contains(event.target)) return
    const next = { ArrowDown: event.target.nextElementSibling || current.rows.firstElementChild,
      ArrowUp: event.target.previousElementSibling || current.rows.lastElementChild,
      Home: current.rows.firstElementChild, End: current.rows.lastElementChild }[event.key]
    if (next) {
      event.preventDefault()
      next.focus({ preventScroll: true })
      next.scrollIntoView?.({ block: 'nearest' })
    }
  }, options)
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && current) {
      event.stopPropagation()
      close()
    }
  }, options)
  return { watch, close }
}
