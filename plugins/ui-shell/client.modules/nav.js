import { t } from './locale.js'
import { h } from '@flowx/client-modules/ui'
import { navIcon } from './icons.js'
import { installRunning } from './running.js'

export const hiddenIcon = 'M3 3l18 18M10.5 5.2 12 5c5 0 8.5 4 10 7a15 15 0 0 1-3 4M6.5 6.5A16 16 0 0 0 2 12c1.5 3 5 7 10 7a10 10 0 0 0 5.5-1.5M10 10a3 3 0 0 0 4 4'

export function installNavTabs(list, size, gap, { select, onReorder, onMenuOpen, onHide }) {
  const pitch = size + gap
  const more = h('button', {
    type: 'button', class: 'fx-nav-item fx-nav-more', 'aria-expanded': 'false', 'aria-controls': 'fx-nav-overflow',
  },
    h('span', { class: 'fx-nav-item-icon' }, navIcon('M5 12h.5m6.25 0h.5m6.25 0h.5')),
    h('span', { class: 'fx-nav-item-label' }, t('更多')),
  )
  const panel = h('div', { id: 'fx-nav-overflow', class: 'fx-nav-overflow', role: 'group', 'aria-label': t('更多页面'), hidden: true })
  let items = [], columns = Infinity, visibleCount = 0
  let cancel, suppressClick, hideTimer, menu

  function closeMenu(restore = false) {
    if (!menu) return
    const { popup, button } = menu
    menu = undefined
    popup.remove()
    if (restore) button.focus({ preventScroll: true })
  }
  function openMenu(event) {
    const button = event.target.closest('[data-nav]')
    if (!items.includes(button) || list.inert) return
    event.preventDefault()
    if (list.classList.contains('reordering')) return
    cancel?.()
    closeMenu()
    running.close()
    onMenuOpen()
    const hide = h('button', {
      type: 'button', role: 'menuitem', tabindex: -1, 'data-action': 'hide-view',
      onClick() {
        if (menu?.popup !== popup) return
        close()
        onHide(button.dataset.nav)
      },
    }, navIcon(hiddenIcon), t('隐藏视图'))
    const popup = h('div', {
      class: 'fx-nav-menu', role: 'menu',
      'aria-label': button.querySelector('.fx-nav-item-label').textContent + t('视图操作'),
    }, hide)
    menu = { popup, button }
    popup.onkeydown = e => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        return closeMenu(true)
      }
      if (e.key === 'Tab') return closeMenu(true)
      if (['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) e.preventDefault()
    }
    // Stay inside the overflow panel's focus boundary. WebKit 17 needs
    // viewport coordinates for pointer and keyboard context menus.
    button.after(popup)
    if (popup.showPopover) {
      // On macOS contextmenu precedes pointerup, which would immediately
      // dismiss an auto popover. The tab list already handles outside clicks.
      popup.setAttribute('popover', 'manual')
      popup.showPopover({ source: button })
    }
    const rect = button.getBoundingClientRect()
    const x = event.clientX ?? rect.left
    const y = event.clientY ?? rect.bottom
    const left = x + popup.offsetWidth + 8 > window.innerWidth
    const above = y + popup.offsetHeight + 8 > window.innerHeight
    popup.style.left = Math.max(8, left ? x - popup.offsetWidth : x) + 'px'
    popup.style.top = Math.max(8, above ? (event.clientY ?? rect.top) - popup.offsetHeight : y) + 'px'
    popup.style.transformOrigin = (left ? 'right' : 'left') + (above ? ' bottom' : ' top')
    hide.focus({ preventScroll: true })
  }
  list.oncontextmenu = openMenu

  function open() {
    clearTimeout(hideTimer)
    if (!panel.isConnected || list.inert) return
    panel.hidden = false
    more.setAttribute('aria-expanded', 'true')
  }
  function close() {
    clearTimeout(hideTimer)
    closeMenu(true)
    if (panel.hidden) return
    if (panel.querySelector('.fx-running-panel')) running.close()
    if (panel.contains(document.activeElement)) more.focus({ preventScroll: true })
    panel.hidden = true
    more.setAttribute('aria-expanded', 'false')
  }
  function leave(event) {
    if (event.pointerType === 'touch') return
    clearTimeout(hideTimer)
    hideTimer = setTimeout(() => {
      if (!cancel && !menu && !panel.contains(document.activeElement)) close()
    }, 150)
  }
  more.onpointerenter = e => { if (e.pointerType !== 'touch') open() }
  panel.onpointerenter = () => clearTimeout(hideTimer)
  more.onpointerleave = panel.onpointerleave = leave
  function focusFirst() {
    open()
    panel.firstElementChild?.focus({ preventScroll: true })
    panel.scrollTop = 0
  }
  more.onclick = e => {
    if (!e.detail) focusFirst()
    else if (e.pointerType === 'touch' && !panel.hidden) close()
    else open()
  }
  function outside(e) {
    if (menu?.popup.contains(e.target)) return
    closeMenu()
    if (!cancel && !more.contains(e.target) && !panel.contains(e.target)) close()
  }
  function escape(e) {
    if (e.key !== 'Escape') return
    cancel?.()
    close()
  }
  const lifetime = new window.AbortController()
  const running = installRunning(list, lifetime.signal, onMenuOpen)
  const options = { signal: lifetime.signal }
  document.addEventListener('pointerdown', outside, { ...options, capture: true })
  document.addEventListener('focusin', outside, options)
  window.addEventListener('keydown', escape, options)
  window.addEventListener('resize', () => closeMenu(true), options)
  panel.onscroll = () => closeMenu(true)
  window.addEventListener('blur', close, options)

  function highlight(animate = false) {
    const active = items.find(item => item.classList.contains('active'))
    const overflow = !!active && panel.contains(active)
    more.classList.toggle('active', overflow)
    select(overflow ? more : active, animate)
  }

  // Keep one order for both grids. Only move buttons that changed slots, so
  // resizing, opening the panel and syncing preferences preserve the live nodes.
  function place(order) {
    running.close()
    const limit = columns * 2
    visibleCount = order.length > limit ? limit - 1 : order.length
    if (visibleCount === order.length) {
      close()
      more.remove()
      panel.remove()
    } else {
      if (!panel.isConnected) list.append(more, panel)
      panel.style.setProperty('--fx-overflow-columns', Math.min(order.length - visibleCount, columns, 4))
    }
    for (let i = 0; i < order.length; i++) {
      const parent = i < visibleCount ? list : panel
      const current = parent.children[i < visibleCount ? i : i - visibleCount]
      if (current !== order[i]) parent.insertBefore(order[i], current ?? null)
    }
    highlight()
  }

  function setItems(next, nextColumns = columns) {
    if (nextColumns === columns && next.length === items.length && next.every((item, i) => item === items[i])) return
    cancel?.()
    closeMenu(true)
    columns = nextColumns
    const focused = document.activeElement
    const index = items.indexOf(focused)
    for (const item of items) if (!next.includes(item)) item.remove()
    items = next
    place(items)
    if (items.includes(focused)) {
      if (panel.hidden && panel.contains(focused)) more.focus({ preventScroll: true })
      else if (focused !== document.activeElement) focused.focus({ preventScroll: true })
    } else if (focused === more && !more.isConnected) items.at(-1)?.focus({ preventScroll: true })
    else if (index >= 0) (items[index] ?? items.at(-1))?.focus({ preventScroll: true })
  }

  const observer = window.ResizeObserver && new window.ResizeObserver(([entry]) => {
    const next = Math.max(1, Math.floor((entry.contentRect.width + gap) / pitch))
    if (next !== columns) setItems(items, next)
  })
  observer?.observe(list)

  function moved(from, to) {
    const order = items.slice()
    order.splice(from, 1)
    order.splice(to, 0, items[from])
    return order
  }
  function commit(order) {
    items = order
    onReorder(items.map(item => item.dataset.nav))
  }
  list.onkeydown = event => {
    if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) return openMenu(event)
    if (event.target === more && ['ArrowDown', 'ArrowUp'].includes(event.key)) {
      event.preventDefault()
      return focusFirst()
    }
    if (cancel || !event.altKey || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return
    const from = items.indexOf(event.target)
    if (from < 0) return
    event.preventDefault()
    const to = from + (event.key === 'ArrowLeft' ? -1 : 1)
    if (!items[to]) return
    const order = moved(from, to)
    place(order)
    if (panel.contains(event.target)) open()
    event.target.focus({ preventScroll: true })
    event.target.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
    commit(order)
  }
  list.addEventListener('click', event => {
    if (!suppressClick || !event.detail) return
    event.preventDefault()
    event.stopPropagation()
  }, true)

  list.onpointerdown = event => {
    if (cancel || event.button !== 0 || list.inert) return
    suppressClick = false
    if (event.target.closest('.fx-nav-running')) return
    const button = event.target.closest('[data-nav]')
    const from = items.indexOf(button)
    if (from < 0) return
    const { pointerId, clientX: startX, clientY: startY } = event
    const start = button.getBoundingClientRect()
    const startScroll = panel.scrollTop
    const listeners = new window.AbortController()
    const options = { signal: listeners.signal }
    let to = from, x = startX, y = startY, ghost, scrolling, frame, hold

    function inside(rect) {
      return x >= rect.left && x < rect.right && y >= rect.top && y < rect.bottom
    }
    function target() {
      if (more.isConnected && inside(more.getBoundingClientRect())) {
        open()
        return visibleCount
      }
      if (!panel.hidden && inside(panel.getBoundingClientRect())) {
        const index = Array.from(panel.children).findIndex(item => inside(item.getBoundingClientRect()))
        return index < 0 ? to : visibleCount + index
      }
      const rect = list.getBoundingClientRect()
      if (rect.width && !inside(rect)) return from
      const first = list.firstElementChild.getBoundingClientRect()
      const row = y >= first.top + pitch ? 1 : 0
      const col = Math.max(0, Math.floor((x - first.left) / pitch))
      const width = Math.min(columns, items.length)
      const slot = row * width + Math.min(col, width - 1)
      return Math.min(items.length - 1, slot)
    }
    function preview() {
      ghost.style.transform = `translate(${x - startX}px, ${y - startY}px)`
      const next = target()
      if (next === to) return
      to = next
      place(moved(from, to))
    }
    function autoScroll() {
      frame = undefined
      if (panel.hidden || panel.scrollHeight <= panel.clientHeight) return
      const rect = panel.getBoundingClientRect()
      if (!inside(rect)) return
      const before = panel.scrollTop
      panel.scrollTop += y < rect.top + 20 ? -6 : y > rect.bottom - 20 ? 6 : 0
      if (panel.scrollTop === before) return
      preview()
      frame = window.requestAnimationFrame(autoScroll)
    }

    function startDrag() {
      running.close()
      suppressClick = true
      // Capture on the stationary list. The real button can change parents
      // while its floating copy follows the pointer outside the scroll area.
      list.setPointerCapture?.(pointerId)
      ghost = button.cloneNode(true)
      ghost.removeAttribute('data-nav')
      ghost.querySelector('.fx-nav-highlight')?.remove()
      ghost.setAttribute('aria-hidden', 'true')
      ghost.inert = true
      ghost.classList.add('fx-nav-ghost')
      ghost.style.left = start.left + 'px'
      ghost.style.top = start.top + 'px'
      document.body.append(ghost)
      list.classList.add('reordering')
      button.classList.add('dragging')
    }
    if (event.pointerType === 'touch') hold = setTimeout(startDrag, 300)
    window.addEventListener('pointermove', e => {
      if (e.pointerId !== pointerId) return
      x = e.clientX
      y = e.clientY
      if (!ghost && !scrolling) {
        if (Math.hypot(x - startX, y - startY) < 5) return
        if (hold) {
          clearTimeout(hold)
          scrolling = suppressClick = true
        } else startDrag()
      }
      if (scrolling) {
        if (panel.contains(button)) panel.scrollTop = startScroll + startY - y
        return
      }
      preview()
      if (frame === undefined) autoScroll()
    }, options)

    function finish(e) {
      if (e && e.pointerId !== pointerId) return
      const drop = ghost && e?.type === 'pointerup'
      if (drop) {
        x = e.clientX
        y = e.clientY
        preview()
      }
      listeners.abort()
      cancel = undefined
      clearTimeout(hold)
      if (frame !== undefined) window.cancelAnimationFrame(frame)
      if (list.hasPointerCapture?.(pointerId)) list.releasePointerCapture(pointerId)
      if (!ghost) return
      ghost.remove()
      list.classList.remove('reordering')
      button.classList.remove('dragging')
      if (drop && from !== to) commit(moved(from, to))
      else place(items)
      // Pointer capture can swallow pointerleave when the drag crosses grids.
      if (from < visibleCount || !panel.contains(button)) close()
    }
    cancel = () => finish()
    window.addEventListener('pointerup', finish, options)
    window.addEventListener('pointercancel', finish, options)
    list.addEventListener('lostpointercapture', e => { if (e.target === list) finish(e) }, options)
    window.addEventListener('blur', cancel, options)
  }
  return {
    setItems, highlight, watchRunning: running.watch,
    translate() {
      more.querySelector('.fx-nav-item-label').textContent = t('更多')
      panel.setAttribute('aria-label', t('更多页面'))
    },
    close() { running.close(); close() },
    reset() { cancel?.(); running.close(); close() },
    dispose() {
      cancel?.()
      running.close()
      close()
      lifetime.abort()
      observer?.disconnect()
    },
  }
}

// Wait out brief breakpoint crossings. While moving, keep the wide navigation
// mounted behind the page so reversing the drag can reuse the same animations.
export function installNavLayout(shell, nav, main, media, arrange) {
  const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)')
  // The slide moves only the main view. An open panel must switch tracks with the sidebar.
  const canSlide = () => main.animate && !reduced?.matches && !shell.querySelector(':scope > .fx-panel-toggle[hidden]')
  let narrow = !!media?.matches
  let timer, motion

  function layout(compact) {
    shell.classList.toggle('fx-compact', compact)
    arrange(compact)
  }

  function clearMotion() {
    if (!motion) return
    motion.page.onfinish = null
    motion.page.cancel()
    motion.fade.cancel()
    motion = undefined
    shell.classList.remove('fx-nav-moving')
  }

  function commit() {
    if (narrow === media.matches) return
    narrow = media.matches
    if (!canSlide()) {
      clearMotion()
      return layout(narrow)
    }
    if (motion) {
      motion.page.reverse()
      motion.fade.reverse()
      return
    }
    if (!narrow) layout(false)
    shell.classList.add('fx-nav-moving')
    const timing = { duration: 280, easing: 'cubic-bezier(.28,.1,.2,1)', fill: 'both' }
    const width = nav.style.getPropertyValue('--fx-nav-width')
    const wide = 'translate(' + width + ', 0)'
    const compact = 'translate(0, var(--fx-compact-header))'
    const page = main.animate({ transform: narrow ? [wide, compact] : [compact, wide] }, timing)
    const fade = nav.animate({ opacity: narrow ? [1, 0] : [0, 1] }, timing)
    motion = { page, fade }
    page.onfinish = () => {
      clearMotion()
      if (narrow) layout(true)
    }
  }

  function change() {
    clearTimeout(timer)
    if (!canSlide()) commit()
    else if (narrow !== media.matches) timer = setTimeout(commit, 120)
  }

  layout(narrow)
  media?.addEventListener('change', change)
  return () => {
    clearTimeout(timer)
    clearMotion()
    media?.removeEventListener('change', change)
  }
}
