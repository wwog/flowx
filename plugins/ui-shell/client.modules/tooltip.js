import { h } from '@flowx/client-modules/ui'

// Opt in at the control. An empty data-tooltip uses its current accessible label.
function hintFor(item) {
  if (item.matches('[aria-haspopup][aria-expanded="true"]')) return
  const text = item.dataset.tooltip || item.getAttribute('aria-label')
  if (!text) return
  // Check after the delay, once tab sizes and responsive toolbar labels have settled.
  if (text === item.textContent.trim()) {
    const caption = item.querySelector(':scope > span') || item
    if (caption.scrollWidth <= caption.clientWidth && window.getComputedStyle(caption).display !== 'none') return
  }
  return text
}

function position(tip, item, pointerY) {
  const anchor = item.getBoundingClientRect()
  const { width, height } = tip.getBoundingClientRect()
  const above = anchor.top >= height + 12
  let top = above ? anchor.top - height - 6 : anchor.bottom + 6
  let left = anchor.left + (anchor.width - width) / 2
  // Full-height splitters have no space at either end.
  if (!above && top + height > window.innerHeight - 6) {
    top = (pointerY ?? (anchor.top + anchor.bottom) / 2) - height / 2
    left = anchor.right + width + 12 <= window.innerWidth ? anchor.right + 6 : anchor.left - width - 6
  }
  tip.classList.toggle('above', above)
  tip.style.top = Math.max(6, Math.min(window.innerHeight - height - 6, top)) + 'px'
  tip.style.left = Math.max(6, Math.min(window.innerWidth - width - 6, left)) + 'px'
}

// One timer and one floating layer, including controls in portals and modal dialogs.
export function installTooltips() {
  const lifetime = new window.AbortController()
  const options = { signal: lifetime.signal, capture: true }
  const content = h('div')
  const tip = h('div', { id: 'fx-tooltip', class: 'fx-tooltip', role: 'tooltip', popover: 'hint' }, content)
  if (!tip.showPopover) tip.removeAttribute('popover')
  else if (tip.popover !== 'hint') tip.popover = 'manual'
  let owner, timer
  const resize = window.ResizeObserver && new window.ResizeObserver(() => {
    if (!owner?.isConnected || !owner.getClientRects().length) hide()
  })
  const updates = new window.MutationObserver(() => {
    if (!owner?.hasAttribute('data-tooltip') || hintFor(owner) !== content.textContent) hide()
  })
  function hide() {
    if (!owner) return
    clearTimeout(timer)
    resize?.disconnect()
    updates.disconnect()
    if (owner.getAttribute('aria-describedby') === tip.id) owner.removeAttribute('aria-describedby')
    tip.remove()
    owner = undefined
  }
  function enter(event) {
    if (event.pointerType === 'touch' || event.buttons ||
        event.type === 'focusin' && !document.documentElement.hasAttribute('data-fx-keyboard')) return
    // A view transition briefly retargets the stationary pointer to the root.
    // Do not reopen a just-dismissed hint over the destination page.
    if (event.type === 'pointerover' && event.relatedTarget === document.documentElement &&
        document.documentElement.matches('.fx-page-switch, .fx-theme-wave')) return
    const item = event.target.closest?.('[data-tooltip]')
    if (!item || item === owner || item.contains(event.relatedTarget)) return
    hide()
    owner = item
    timer = setTimeout(() => {
      if (!item.isConnected || item.closest('[hidden], [inert], dialog:not([open])') || !item.hasAttribute('data-tooltip')) return hide()
      const text = hintFor(item)
      if (!text) return hide()
      content.textContent = text
      const root = item.closest('dialog') || document.body
      root.append(tip)
      tip.showPopover?.()
      position(tip, item, event.clientY)
      if (text !== (item.getAttribute('aria-label') || item.textContent.trim()) && !item.hasAttribute('aria-describedby')) {
        item.setAttribute('aria-describedby', tip.id)
      }
      resize?.observe(item)
      updates.observe(item, { attributeFilter: ['aria-label', 'aria-expanded', 'data-tooltip'] })
    }, 240)
  }
  function leave({ relatedTarget }) {
    if (owner && !owner.contains(relatedTarget) && !tip.contains(relatedTarget)) hide()
  }
  document.addEventListener('pointerover', enter, options)
  document.addEventListener('focusin', enter, options)
  document.addEventListener('pointerout', leave, options)
  document.addEventListener('focusout', hide, options)
  window.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || !owner) return
    if (tip.isConnected) {
      event.preventDefault()
      event.stopPropagation()
    }
    hide()
  }, options)
  window.addEventListener('scroll', event => { if (event.target !== content) hide() }, options)
  for (const type of ['resize', 'pointerdown', 'click', 'close']) window.addEventListener(type, hide, options)
  window.addEventListener('blur', hide, { signal: lifetime.signal })
  return () => { lifetime.abort(); hide() }
}
