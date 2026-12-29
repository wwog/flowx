import { h, apiRequest } from '@flowx/client-modules/ui'

export { h }
export function request(action, body, signal, keepalive = false) {
  return apiRequest('/resources/' + action, { method: 'POST', headers: { 'x-flowx-resource': '1' }, body, signal, keepalive })
}

const paths = {
  panel: 'M6 4h12a3 3 0 0 1 3 3v10a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3V7a3 3 0 0 1 3-3Zm8 0v16',
  full: 'M14 5h5v5M10 19H5v-5', shrink: 'M19 10h-5V5M5 14h5v5',
  add: 'M4 12h16M12 4v16', close: 'M6 6l12 12M18 6 6 18',
  terminal: 'M6 4h12a3 3 0 0 1 3 3v10a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3V7a3 3 0 0 1 3-3Zm1 5 3 3-3 3m6 0h4',
  page: 'M7 3h10a3 3 0 0 1 3 3v12a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3V6a3 3 0 0 1 3-3Zm1 7h8m-8 4h5',
  folder: 'M3 8v11a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2V11a2 2 0 0 0-2-2h-5L9 6H5a2 2 0 0 0-2 2Zm4-2V5a2 2 0 0 1 2-2h4l2 2h4a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-1',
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
  tree: 'M3 4h18v16H3zM10 4v16', hidden: 'M2 12Q12 -3 22 12Q12 27 2 12ZM15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z',
  proxy: 'M12 2 4 5v6q0 7 8 11 8-4 8-11V5ZM8 11l3 3 5-5',
}
export function icon(name, size = 16) {
  return h('svg', { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
    'stroke-width': 1.65, 'stroke-linejoin': 'round', 'stroke-linecap': 'round', 'aria-hidden': true },
    h('path', { d: paths[name] }))
}
export function label(button, name, title) {
  button.setAttribute('aria-label', title)
  button.title = title
  button.replaceChildren(icon(name, 17))
  return button
}
export function tool(name, title, onClick) {
  return label(h('button', { type: 'button', class: 'rb-tool', onClick }), name, title)
}
export const focus = element => element?.focus({ preventScroll: true })
export const basename = path => path.split(/[\\/]/).pop() || path
export const fileIcon = name => /\.(js|jsx|ts|tsx|rs|py|json|css|html|go|sh|vue|java|c|cpp)$/i.test(name) ? 'code' : 'file'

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
