import { apiRequest } from '@flowx/client-modules/ui'
import { dropdown } from '@flowx/client-modules/dropdown'
import { copyModal } from '@flowx/client-modules/modal'
import { createElement as h, useEffect, useLayoutEffect, useRef, useState } from 'react'

export function Dropdown({ label, options, value, onChange }) {
  const host = useRef(null)
  useLayoutEffect(() => {
    const control = dropdown({ label, className: '' })
    host.current.append(control)
    return () => control.remove()
  }, [label])
  useLayoutEffect(() => {
    const control = host.current.firstChild
    control.setOptions(options, value)
    control.onchange = () => onChange(control.value)
  })
  return h('div', { ref: host })
}

export function api(path = '', data) {
  return apiRequest('/agent' + path, data === undefined ? { cache: 'no-store' } : {
    method: 'POST', headers: { 'x-flowx-agent': '1' }, body: data,
  })
}

const paths = {
  reset: 'M3 4v6h6M3.8 9A9 9 0 1 1 4 16',
  right: 'm9 5 7 7-7 7', left: 'm15 5-7 7 7 7',
  down: 'm5 9 7 7 7-7', bottom: 'M12 4v16m-7-7 7 7 7-7',
  terminal: 'M6 4h12a3 3 0 0 1 3 3v10a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3V7a3 3 0 0 1 3-3Zm1 5 3 3-3 3m6 0h4',
  book: 'M12 21c-3-2-6-2-9-2V5h3m6 16c3-2 6-2 9-2V5c-4 0-7 1-9 3v13Zm0-1c-1-2-3-4-6-4V2c3 1 5 3 6 6',
  web: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0Zm-18 0h18M12 3c-5 5-5 13 0 18 5-5 5-13 0-18Z',
  tool: 'm14 6 3 3 4-4a6 6 0 0 1-7 8l-7 7a2 2 0 0 1-3-3l7-7a6 6 0 0 1 8-7Z',
  shield: 'M12 2c3 2 5 3 9 4v6c0 4-4 8-9 10-5-2-9-6-9-10V6c4-1 6-2 9-4Zm0 6v5m0 3v.1',
  agent: 'M6.7 6.3a5.2 5.2 0 0 1 8.6-3.1 5 5 0 0 1 6 5.8 5.4 5.4 0 0 1-1.9 9.3 5.2 5.2 0 0 1-8.6 2.8 5.2 5.2 0 0 1-6.6-5.9 5.4 5.4 0 0 1 2.5-8.9ZM7.7 9l1.7 3-1.7 3m5.6 0h4',
  folder: 'M3 18V5a2 2 0 0 1 2-2h4l3 3h7a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Zm0-8h18',
  workflow: 'M3 3h7v6H3zM14 15h7v6h-7zM6.5 9v6a3 3 0 0 0 3 3H14',
  pin: 'M5 3h14M12 21V7m-6 6 6-6 6 6',
  unpin: 'M5 21h14M12 3v14m-6-6 6 6 6-6',
  rename: 'm15 5 4 4M4 20l4-1L21 6a2.8 2.8 0 0 0-4-4L4 15l-1 5Z',
  archive: 'M3 4h18v5H3zM5 9v11h14V9M10 13h4',
  open: 'M3 17V6a2 2 0 0 1 2-2h4l3 3h6a2 2 0 0 1 2 2v1M3 18l3-7h16l-3 7a3 3 0 0 1-3 2H5a2 2 0 0 1-2-2Z',
  laptop: 'M3 16V6a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v10M1 16h22v2a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2Z',
  new: 'M11 4H6a3 3 0 0 0-3 3v11a3 3 0 0 0 3 3h11a3 3 0 0 0 3-3v-5M9 15l1-4 8-8a2.1 2.1 0 0 1 3 3l-8 8-4 1Z',
  search: 'M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 0 1 15 0ZM16 16l5 5',
  plus: 'M12 4v16M4 12h16', close: 'M6 6l12 12M6 18 18 6',
  more: 'M5 11a1 1 0 1 0 0 2 1 1 0 0 0 0-2m7 0a1 1 0 1 0 0 2 1 1 0 0 0 0-2m7 0a1 1 0 1 0 0 2 1 1 0 0 0 0-2',
  mic: 'M8 6a4 4 0 1 1 8 0v5a4 4 0 1 1-8 0V6ZM4 11a8 8 0 0 0 16 0m-8 8v3',
  chat: 'M21 11a9 8 0 0 1-9 8c-1.2 0-2.4-.2-3.5-.6L3 21l1.7-5.2A8 8 0 0 1 3 11a9 8 0 0 1 18 0ZM8 11h.1m4 0h.1m4 0h.1',
  send: 'M12 20V4m-7 7 7-7 7 7', stop: 'M7 7h10v10H7z',
  menu: 'M4 6h16M4 12h16M4 18h16', check: 'M4 12l5 5L20 6',
  clip: 'M20 12 11 21A6 6 0 0 1 3 13L13 3a4 4 0 0 1 6 6L9 19a2 2 0 0 1-3-3l9-9',
  copy: 'M9 8h10a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2v-9a2 2 0 0 1 2-2ZM3 16V5a2 2 0 0 1 2-2h11',
}

export function icon(name, size = 17) {
  return h('svg', { width: size, height: size, viewBox: '0 0 24 24', fill: name === 'stop' ? 'currentColor' : 'none',
    stroke: 'currentColor', strokeWidth: name === 'agent' ? 1.35 : 1.7, strokeLinecap: 'round', strokeLinejoin: 'round',
    'aria-hidden': true }, h('path', { d: paths[name] }))
}

export function button(title, onClick, content, props = {}) {
  return h('button', { type: 'button', title, 'aria-label': title, onClick, ...props }, ...(Array.isArray(content) ? content : [content ?? title]))
}

export function Menu({ title, trigger, children, className = '', closeOnSelect = true, disabled }) {
  const [open, toggle] = useState(false)
  const ref = useRef(null)
  useEffect(() => {
    if (!open) return
    const close = e => {
      if (e.key === 'Escape' || (e.type === 'pointerdown' && !ref.current?.contains(e.target))) toggle(false)
      if (e.key === 'Escape' && ref.current?.contains(document.activeElement)) ref.current.firstChild.focus()
    }
    document.addEventListener('pointerdown', close)
    document.addEventListener('keydown', close)
    return () => {
      document.removeEventListener('pointerdown', close)
      document.removeEventListener('keydown', close)
    }
  }, [open])
  return h('div', { className: 'ag-menu ' + className, ref },
    button(title, () => toggle(!open), trigger, { 'aria-expanded': open, disabled }),
    open && h('div', { className: 'ag-popup', onClick: e => { if (closeOnSelect && e.target.closest('button')) toggle(false) } }, children))
}

export function Copy({ text, label = '复制' }) {
  const [ok, set] = useState(false)
  return button(ok ? '已复制' : label, async event => {
    const owner = event.currentTarget
    try { await window.navigator.clipboard.writeText(text); set(true) }
    catch { await copyModal(owner, text) }
  }, icon(ok ? 'check' : 'copy', 15), { onBlur: () => set(false) })
}
