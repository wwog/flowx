import { h, apiRequest, sidebarIcon } from '@flowx/client-modules/ui'

export { h }
export function request(action, body, signal, keepalive = false) {
  return apiRequest('/resources/' + action, { method: 'POST', headers: { 'x-flowx-resource': '1' }, body, signal, keepalive })
}

const paths = {
  full: 'M13 7h4v4M11 17H7v-4', shrink: 'M19 10h-5V5M5 14h5v5',
  add: 'M4 12h16M12 4v16', close: 'M6 6l12 12M18 6 6 18',
  terminal: 'M6 4h12a3 3 0 0 1 3 3v10a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3V7a3 3 0 0 1 3-3Zm1 5 3 3-3 3m6 0h4',
  folder: 'M2.5 10a3 3 0 0 1 3-3H8c1.8 0 1.8 1.8 3.6 1.8h3.5a3 3 0 0 1 3 3v6.2a3 3 0 0 1-3 3H5.5a3 3 0 0 1-3-3Zm4-3V6a3 3 0 0 1 3-3h2.3c1.8 0 1.8 1.8 3.6 1.8h3.1a3 3 0 0 1 3 3V14a3 3 0 0 1-3 3h-.4',
  directory: 'M2.5 7a2 2 0 0 1 2-2H10l2 2.5h7.5a2 2 0 0 1 2 2V18a2 2 0 0 1-2 2h-15a2 2 0 0 1-2-2Z',
  file: 'M5 4a1 1 0 0 1 1-1h8l5 5v12a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1Zm8-1v6h6',
  code: 'm8 7-5 5 5 5m8-10 5 5-5 5M14 4l-4 16',
  search: 'M17 10.5a6.5 6.5 0 1 1-13 0 6.5 6.5 0 0 1 13 0ZM15.5 15.5 21 21',
  enter: 'M20 5v10H5m5-5-5 5 5 5', down: 'm6 9 6 6 6-6', right: 'm9 6 6 6-6 6', up: 'M6 15l6-6 6 6',
  back: 'M20 12H4m7-7-7 7 7 7', forward: 'M4 12h16m-7-7 7 7-7 7',
  reload: 'M20 10a8 8 0 1 0 0 5m0-11v6h-6', external: 'M14 4h6v6m0-6L10 14M10 5H5a1 1 0 0 0-1 1v13a1 1 0 0 0 1 1h13a1 1 0 0 0 1-1v-5',
  copy: 'M9 9h11v12H9zM5 16H4V4h11v1', check: 'm4 12 5 5L20 6',
  save: 'M4 4h13l3 3v13H4Zm4 0v6h8V4M8 20v-6h8v6',
  clear: 'M4 7h16M9 4h6M6 7l1 13h10l1-13m-8 4v5m4-5v5',
  searchFile: 'M10 20H7a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h7l5 5v2m-6-7v4a2 2 0 0 0 2 2h4M19 17a3 3 0 1 1-6 0 3 3 0 0 1 6 0Zm-1 2 3 3',
  more: 'M5 12h.1m6.9 0h.1m6.9 0h.1',
  split: 'M4 4h16v16H4zM12 4v16', minus: 'M4 12h16', wrap: 'M4 6h16M4 11h13a3 3 0 0 1 0 6h-4m2-2-2 2 2 2M4 17h4',
  diff: 'M4 4h16v16H4zM8 9h8M12 6v6M8 16h8',
  hidden: 'M2 12Q12 -3 22 12Q12 27 2 12ZM15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z',
  diagonal: 'M6 18 18 6M7 6h11v11',
  globe: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM3 12h18M12 3c-5 4-5 14 0 18 5-4 5-14 0-18Z',
  history: 'M3 11a9 9 0 1 1 2 7M3 5v6h6M12 7v5l3 2',
  device: 'M14 16H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v2M7 20h5m-2-4v4M16 9h4a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1h-4a1 1 0 0 1-1-1V10a1 1 0 0 1 1-1Z',
  rotate: 'm10 5 9 9-5 5-9-9ZM3 7a5 5 0 0 1 5-5M21 17a5 5 0 0 1-5 5',
  paste: 'M9 5H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-3M9 3h6v4H9z',
  site: 'M4 8h4m4 0h8M4 16h8m4 0h4M12 8a2 2 0 1 1-4 0 2 2 0 1 1 4 0ZM16 16a2 2 0 1 1-4 0 2 2 0 1 1 4 0Z',
  camera: 'M5 7h3l2-3h4l2 3h3a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2ZM16 13a4 4 0 1 1-8 0 4 4 0 1 1 8 0Z',
  print: 'M7 8V3h10v5M7 17H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-3m-10-4h10v8H7Zm11-2h.1',
  rename: 'm4 16 12-12a2 2 0 0 1 3 0l1 1a2 2 0 0 1 0 3L8 20l-5 1Zm10-10 4 4',
  proxy: 'M12 2 4 5v6q0 7 8 11 8-4 8-11V5ZM8 11l3 3 5-5',
}
export function icon(name, size = 16) {
  if (name === 'panel') return sidebarIcon('right')
  return h('svg', { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
    'stroke-width': name === 'more' ? 3.4 : 1.45, 'stroke-linejoin': 'round', 'stroke-linecap': 'round', 'aria-hidden': true },
    h('path', { d: paths[name] }))
}
export function label(button, name, title) {
  button.setAttribute('aria-label', title)
  button.replaceChildren(icon(name, 17))
  return button
}
export function tool(name, title, onClick) {
  return label(h('button', { type: 'button', class: 'rb-tool', onClick }), name, title)
}
export const focus = element => element?.focus({ preventScroll: true })
export const basename = path => path.split(/[\\/]/).pop() || path
export const fileIcon = name => /\.([cm]?[jt]sx?|rs|py|json[c5l]?|s?css|html?|go|sh|vue|java|c|cpp|hpp|swift|sql|ya?ml|toml|rb|kt|diff|patch)$/i.test(name) ? 'code' : 'file'

export function urlFor(value, page = false) {
  const raw = value.trim()
  if (!raw || /\s/.test(raw) && !/^https?:\/\//i.test(raw)) return
  if (/^[a-z][a-z0-9+.-]*:(?!\d)/i.test(raw) && !/^https?:\/\//i.test(raw)) return
  if (!page && !/^(https?:\/\/|localhost(?:[:/]|$)|\[::1\]|(?:[\w-]+\.)+[\w-]{2,}(?:[:/]|$)|\d+\.\d+\.\d+\.\d+)/i.test(raw)) return
  const local = /^(localhost|127\.\d+\.\d+\.\d+|\[::1\]|[^/:]+:\d+)(?:[:/]|$)/i.test(raw)
  try {
    const url = new URL(/^https?:\/\//i.test(raw) ? raw : (local ? 'http://' : 'https://') + raw)
    if (!url.username && !url.password && !raw.startsWith('/')) return url.href
  } catch {}
}

// One timer for the whole panel, including controls inserted after a tab opens.
// Keep the hint above the native page, which is a sibling of the workbench WebView.
export function tooltips(toggle, panel, signal) {
  const tip = h('div', { class: 'rb-tip', role: 'tooltip', popover: 'manual' })
  if (!tip.showPopover) tip.removeAttribute('popover')
  let owner, timer
  function hide() {
    clearTimeout(timer)
    tip.remove()
    owner = undefined
  }
  function enter(event) {
    if (event.pointerType === 'touch' || event.buttons ||
        event.type === 'focusin' && !document.documentElement.hasAttribute('data-fx-keyboard')) return
    const item = event.target.closest('.rb-tool, [data-hint]')
    if (!item || item === owner || item.closest('.xterm')) return
    hide()
    owner = item
    timer = setTimeout(() => {
      if (!item.isConnected || item.closest('[hidden]')) return hide()
      const text = item.dataset.hint || item.getAttribute('aria-label')
      if (!text) return hide()
      // A tab or result may finish resizing during the delay. Only repeat a clipped label.
      if (text === item.textContent.trim()) {
        const caption = item.querySelector(':scope > span') || item
        if (caption.scrollWidth <= caption.clientWidth) return hide()
      }
      tip.textContent = text
      document.body.append(tip)
      tip.showPopover?.()
      const anchor = item.getBoundingClientRect()
      const { width, height } = tip.getBoundingClientRect()
      const above = anchor.top >= height + 12 && (item.closest('.rb-tools') || anchor.bottom + height + 12 > window.innerHeight)
      tip.classList.toggle('rb-above', !!above)
      tip.style.top = (above ? anchor.top - height - 6 : anchor.bottom + 6) + 'px'
      tip.style.left = Math.max(6, Math.min(window.innerWidth - width - 6, anchor.left + (anchor.width - width) / 2)) + 'px'
    }, 240)
  }
  function leave({ relatedTarget }) {
    if (!owner?.contains(relatedTarget) && !tip.contains(relatedTarget)) hide()
  }
  for (const root of [toggle, panel]) {
    root.addEventListener('pointerover', enter, { signal })
    root.addEventListener('focusin', enter, { signal })
    root.addEventListener('pointerout', leave, { signal })
    root.addEventListener('focusout', hide, { signal })
    root.addEventListener('click', hide, { signal, capture: true })
  }
  tip.onpointerleave = leave
  window.addEventListener('keydown', e => {
    if (e.key === 'Escape' && tip.isConnected) { e.preventDefault(); e.stopPropagation(); hide() }
  }, { signal, capture: true })
  for (const event of ['scroll', 'resize', 'pointerdown']) window.addEventListener(event, hide, { signal, capture: true })
  window.addEventListener('blur', hide, { signal })
  signal.addEventListener('abort', hide)
}
