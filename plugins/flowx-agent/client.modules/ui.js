import { createElement as h, useEffect, useRef, useState } from 'react'

export async function api(path = '', data) {
  const response = await fetch('/api/agent' + path, data === undefined ? { cache: 'no-store' } : {
    method: 'POST', headers: { 'x-flowx-agent': '1', 'content-type': 'application/json' }, body: JSON.stringify(data),
  })
  const json = await response.json()
  if (!response.ok) throw new Error(json.error?.message || '操作失败，请重试')
  return json
}

const paths = {
  reset: 'M3 4v6h6M3.8 9A9 9 0 1 1 4 16',
  right: 'm9 5 7 7-7 7', left: 'm15 5-7 7 7 7',
  shield: 'M12 2c3 2 5 3 9 4v6c0 4-4 8-9 10-5-2-9-6-9-10V6c4-1 6-2 9-4Zm0 6v5m0 3v.1',
  agent: 'M6.7 6.3a5.2 5.2 0 0 1 8.6-3.1 5 5 0 0 1 6 5.8 5.4 5.4 0 0 1-1.9 9.3 5.2 5.2 0 0 1-8.6 2.8 5.2 5.2 0 0 1-6.6-5.9 5.4 5.4 0 0 1 2.5-8.9ZM7.7 9l1.7 3-1.7 3m5.6 0h4',
  folder: 'M3 18V5a2 2 0 0 1 2-2h4l3 3h7a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Zm0-8h18',
  open: 'M3 17V6a2 2 0 0 1 2-2h4l3 3h6a2 2 0 0 1 2 2v1M3 18l3-7h16l-3 7a3 3 0 0 1-3 2H5a2 2 0 0 1-2-2Z',
  laptop: 'M3 16V6a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v10M1 16h22v2a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2Z',
  new: 'M11 4H6a3 3 0 0 0-3 3v11a3 3 0 0 0 3 3h11a3 3 0 0 0 3-3v-5M9 15l1-4 8-8a2.1 2.1 0 0 1 3 3l-8 8-4 1Z',
  search: 'M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 0 1 15 0ZM16 16l5 5',
  plus: 'M12 4v16M4 12h16', close: 'M6 6l12 12M6 18 18 6',
  more: 'M5 11a1 1 0 1 0 0 2 1 1 0 0 0 0-2m7 0a1 1 0 1 0 0 2 1 1 0 0 0 0-2m7 0a1 1 0 1 0 0 2 1 1 0 0 0 0-2',
  mic: 'M8 6a4 4 0 1 1 8 0v5a4 4 0 1 1-8 0V6ZM4 11a8 8 0 0 0 16 0m-8 8v3',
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

export function Menu({ title, trigger, children, className = '', closeOnSelect = true }) {
  const [open, toggle] = useState(false)
  const ref = useRef(null)
  useEffect(() => {
    if (!open) return
    const close = e => {
      if (e.key === 'Escape' || (e.type === 'pointerdown' && !ref.current?.contains(e.target))) toggle(false)
    }
    document.addEventListener('pointerdown', close)
    document.addEventListener('keydown', close)
    return () => {
      document.removeEventListener('pointerdown', close)
      document.removeEventListener('keydown', close)
    }
  }, [open])
  return h('div', { className: 'ag-menu ' + className, ref },
    button(title, () => toggle(!open), trigger, { 'aria-expanded': open }),
    open && h('div', { className: 'ag-popup', onClick: e => { if (closeOnSelect && e.target.closest('button')) toggle(false) } }, children))
}

export function Copy({ text }) {
  const [ok, set] = useState(false)
  return button(ok ? '已复制' : '复制', async () => {
    try { await window.navigator.clipboard.writeText(text); set(true) }
    catch { window.prompt('复制内容', text) }
  }, icon(ok ? 'check' : 'copy', 15), { onBlur: () => set(false) })
}
