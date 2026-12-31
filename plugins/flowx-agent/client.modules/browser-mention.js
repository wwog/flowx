import { createElement as h, useLayoutEffect, useRef } from 'react'
import { t } from './locale.js'

export function browserIcon() {
  return h('svg', { className: 'ag-browser-icon', viewBox: '0 0 20 20', width: 17, height: 17, 'aria-hidden': true },
    h('rect', { x: 1, y: 2, width: 16, height: 14, rx: 3, fill: 'currentColor', opacity: .16 }),
    h('path', { d: 'M1 5a3 3 0 0 1 3-3h10a3 3 0 0 1 3 3v1H1zM9 10q-.3-1.1.9-.8l8.1 3.2q1.3.5 0 1.1l-3.1 1.2-1.2 3.1q-.6 1.4-1.2 0z', fill: 'currentColor' }),
    h('path', { d: 'M4 4h.2M7 4h.2', stroke: 'white', strokeLinecap: 'round' }))
}

const pattern = /(?<![\w@])@Browser(?:\[([a-f0-9]{12})\])?(?![a-z0-9_])/gi
const label = (id, titles) => id ? titles?.[id] || t('浏览器标签页') : 'Browser'

export function displayMessage(text, titles) {
  return text?.replace(pattern, (_, id) => '@' + label(id, titles))
}

export function browserText(text, titles, draft = false) {
  if (!text) return text
  const parts = []
  let offset = 0
  for (const match of text.matchAll(pattern)) {
    const [token, id] = match
    const name = label(id, titles)
    const chip = h('span', { className: 'ag-browser-mention', key: match.index, 'data-tooltip': name },
      browserIcon(), h('span', null, name))
    parts.push(text.slice(offset, match.index), draft
      ? h('span', { className: 'ag-mention-width', key: match.index }, token, chip) : chip)
    offset = match.index + token.length
  }
  return offset ? [...parts, text.slice(offset)] : text
}

// Keep the textarea, its native selection and composition intact. The mirror
// uses identical line metrics and its labels occupy the existing token ranges.
export function MentionInput({ input, titles, ...props }) {
  const mirror = useRef(null)
  const content = browserText(props.value, titles, true)
  const rich = Array.isArray(content)
  function align() {
    if (!mirror.current) return
    mirror.current.scrollTop = input.current.scrollTop
    mirror.current.scrollLeft = input.current.scrollLeft
  }
  useLayoutEffect(() => {
    if (!rich) return
    const node = input.current
    function layout() {
      if (!mirror.current) return
      const layer = mirror.current
      layer.style.width = node.clientWidth + 'px'
      // Match the leading reference to its display width. The caret after
      // it then sits next to the title even when the opaque id is long.
      const first = layer.firstChild
      let indent = 0
      layer.style.textIndent = '0px'
      if (first?.classList?.contains('ag-mention-width') && first.getClientRects().length === 1) {
        const chip = first.firstElementChild
        chip.style.width = 'max-content'
        const width = Math.min(node.clientWidth * .72, chip.getBoundingClientRect().width)
        indent = width - first.getBoundingClientRect().width
      }
      node.style.textIndent = layer.style.textIndent = indent + 'px'
      for (const mark of mirror.current.querySelectorAll('.ag-mention-width')) {
        const rects = Array.from(mark.getClientRects())
        const widest = rects.reduce((a, b) => a.width >= b.width ? a : b, rects[0])
        if (!widest) continue
        const style = mark.firstElementChild.style
        const shift = first === mark ? indent : 0
        style.left = widest.x - rects[0].x - shift + 'px'
        style.top = widest.y - rects[0].y + 'px'
        style.width = widest.width + shift + 'px'
      }
      align()
    }
    layout()
    const observer = window.ResizeObserver && new ResizeObserver(layout)
    observer?.observe(node)
    return () => { node.style.textIndent = ''; observer?.disconnect() }
  }, [props.value, rich])
  function keydown(event) {
    if (rich && !event.nativeEvent.isComposing && !event.shiftKey) {
      const node = event.currentTarget
      const start = node.selectionStart
      const back = event.key === 'Backspace' || event.key === 'ArrowLeft'
      if (start === node.selectionEnd && (back || event.key === 'Delete' || event.key === 'ArrowRight')) {
        for (const match of node.value.matchAll(pattern)) {
          const end = match.index + match[0].length
          if (back ? start <= match.index || start > end : start < match.index || start >= end) continue
          if (event.key.startsWith('Arrow')) {
            event.preventDefault()
            const pos = back ? match.index : end
            node.setSelectionRange(pos, pos)
          } else node.setSelectionRange(match.index, end)
          break
        }
      }
    }
    props.onKeyDown(event)
  }
  return h('div', { className: 'ag-entry' },
    h('textarea', { ...props, ref: input, onScroll: align, onKeyDown: keydown }),
    rich && h('div', { className: 'ag-mention-mirror', ref: mirror, 'aria-hidden': true }, content, '\u200b'))
}
