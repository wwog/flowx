import { t } from './locale.js'
import { h, titleDetails } from '@flowx/client-modules/ui'

// Move the glyphs on a composited layer, never the row or its scroll container.
function animateTitle(text) {
  const input = text.matches('input')
  const strip = input ? text : text.firstElementChild
  const distance = text.scrollWidth - text.clientWidth
  if (!strip?.animate || distance <= 0) return
  if (input) strip.style.width = text.scrollWidth + 'px'
  text.classList.add('fx-reading-title')
  const motion = strip.animate([
    { transform: 'translate3d(0,0,0)' },
    { transform: `translate3d(${-distance}px,0,0)` },
  ], { duration: distance * 1000 / 40, easing: 'linear', fill: 'forwards' })
  return () => {
    motion.cancel()
    text.classList.remove('fx-reading-title')
    if (input) strip.style.removeProperty('width')
  }
}

// Keep the pointer on the visible part of the row, even near a scroll edge.
function detailsTop(shell, tip, bounds, anchor) {
  const height = tip.offsetHeight
  const start = Math.max(8, bounds.top)
  const end = Math.min(window.innerHeight - 8, bounds.bottom)
  if (!height || height > end - start) return
  const centered = Math.max(start, Math.min(end - height, anchor - height / 2))
  if (shell.classList.contains('fx-compact')) return centered

  // A nearby control may shift the card, but never detach its arrow from the row.
  const box = tip.getBoundingClientRect()
  let min = Math.min(centered, Math.max(start, anchor - height + 12))
  let max = Math.max(centered, Math.min(end - height, anchor - 12))
  const priority = '.ag-request, .ag-error, .ag-images, .ag-compose textarea:not(:placeholder-shown), .fx-zoom-bar'
  const controls = '.ag-head, .ag-empty > *, .ag-compose, .ag-latest, .fx-topbar, .fx-node, .fx-sidebar'
  for (const selector of [priority, controls]) {
    for (const node of shell.querySelectorAll(selector)) {
      const rect = node.getBoundingClientRect()
      if (!rect.height || rect.right <= box.left || rect.left >= box.right + 4) continue
      const above = rect.top - height - 4
      const below = rect.bottom + 4
      if (above >= min) max = Math.min(max, above)
      else if (below <= max) min = Math.max(min, below)
      else if (selector === priority) return
    }
  }
  return Math.max(min, Math.min(max, centered))
}

function showDetails(shell, area, entries) {
  const sidebar = area.closest('.fx-page-sidebar')
  if (!sidebar || !area.isConnected || !entries?.length) return
  const bounds = sidebar.getBoundingClientRect()
  const row = (area.closest('.ag-row') || area).getBoundingClientRect()
  const clip = area.closest('.fx-scroll, .fx-workflow-tree')?.getBoundingClientRect()
  const start = Math.max(row.top, clip?.height ? clip.top : bounds.top)
  const end = Math.min(row.bottom, clip?.height ? clip.bottom : bounds.bottom)
  const anchor = (start + end) / 2
  const left = row.right + 8
  const width = Math.min(242, window.innerWidth - left - 8)
  if (width < 94 || !row.width || start >= end) return
  const tip = h('dl', {
    id: 'fx-title-details', role: 'tooltip', class: 'fx-title-details' + (width < 214 ? ' slim' : ''),
    style: { left: left + 'px', maxWidth: width + 'px' },
  }, entries.map(([label, value]) => h('div', {}, h('dt', { text: label }), h('dd', { text: value }))))
  shell.append(tip)
  const top = detailsTop(shell, tip, bounds, anchor)
  if (top == null) return tip.remove()
  tip.style.top = top + 'px'
  tip.style.setProperty('--tip-anchor', anchor - top + 'px')
  area.setAttribute('aria-describedby', tip.id)
  return () => {
    area.removeAttribute('aria-describedby')
    tip.remove()
  }
}

export function installTitleScroll(shell) {
  const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)')
  const listeners = new window.AbortController()
  const options = { signal: listeners.signal }
  let active

  function stop() {
    active?.abort()
    active = null
  }

  function enter(area, text) {
    if (area === active?.area || text.matches('input:focus')) return
    stop()
    const cancel = reduced?.matches ? null : animateTitle(text)
    const details = titleDetails.get(area)
    if (!cancel && !details) return
    const controller = new window.AbortController()
    const { signal } = controller
    let hide, timer
    if (details) timer = window.setTimeout(async () => {
      try {
        const entries = await details(signal)
        if (!signal.aborted) hide = showDetails(shell, area, entries)
      } catch (error) {
        if (!signal.aborted) console.error(t('无法读取列表详情'), error)
      }
    }, 400)
    const observer = window.ResizeObserver && new window.ResizeObserver(() => {
      if (!area.isConnected || !area.getClientRects().length) stop()
    })
    observer?.observe(area)
    active = { area, abort() {
      observer?.disconnect()
      controller.abort()
      window.clearTimeout(timer)
      hide?.()
      cancel?.()
    } }
  }

  shell.addEventListener('pointerover', event => {
    if (event.pointerType === 'touch' || event.buttons) return
    const area = event.target.closest('button, label') || event.target.closest('[data-scroll-title]')
    if (!area || area === active?.area) return
    const text = area.matches('[data-scroll-title]') ? area : area.querySelector('[data-scroll-title]')
    if (text) enter(area, text)
  }, options)
  shell.addEventListener('pointerout', event => {
    if (active?.area.contains(event.target) && !active.area.contains(event.relatedTarget)) stop()
  }, options)
  shell.addEventListener('focusin', event => {
    if (event.target.matches('input')) return stop()
    const text = event.target.querySelector('[data-scroll-title]')
    if (text && event.target.matches('button:focus-visible')) enter(event.target, text)
  }, options)
  shell.addEventListener('focusout', stop, options)
  window.addEventListener('scroll', event => {
    if (active && event.target.contains?.(active.area)) stop()
  }, { ...options, capture: true })
  for (const name of ['blur', 'resize', 'pointerdown', 'keydown']) {
    window.addEventListener(name, stop, { ...options, capture: name === 'pointerdown' })
  }
  return () => {
    listeners.abort()
    stop()
  }
}
