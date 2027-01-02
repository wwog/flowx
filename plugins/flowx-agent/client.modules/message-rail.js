import { t } from './locale.js'
import { createElement as h, memo, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { icon } from './ui.js'
import { displayMessage } from './browser-mention.js'
import { ReplyPreview } from './markdown.js'

// Stream updates replace only the live turn. Avoid walking all earlier tools
// each time a token arrives. A steering message starts its own preview.
const previews = new WeakMap()
function promptsFor(turn) {
  if (previews.has(turn)) return previews.get(turn)
  let prompt = { id: turn.id, text: displayMessage(turn.input.text, turn.input.browserTitles) }
  const prompts = [prompt]
  for (const item of turn.items) {
    if (item.type === 'user') {
      prompt = { id: turn.id + '/' + item.id, text: item.text }
      prompts.push(prompt)
    } else if (item.type === 'message') prompt.reply = item.text
    else if (item.action?.type === 'generate' && item.status === 'completed') prompt.image = true
  }
  previews.set(turn, prompts)
  return prompts
}

export const MessageRail = memo(function MessageRail({ list, turns, follow, storage, visit }) {
  const prompts = useMemo(() => turns.flatMap(promptsFor), [turns])
  const [room, setRoom] = useState(false)
  const eligible = prompts.length >= 4
  useLayoutEffect(() => {
    if (!eligible) return
    const feed = list.current
    const column = feed.firstElementChild
    function measure() {
      const rect = feed.getBoundingClientRect()
      const scale = feed.offsetWidth ? rect.width / feed.offsetWidth : 1
      setRoom(column.getBoundingClientRect().left - rect.left >= 48 * scale && rect.width > 0)
    }
    measure()
    if (!window.ResizeObserver) return
    const observer = new window.ResizeObserver(measure)
    observer.observe(feed)
    observer.observe(column)
    return () => observer.disconnect()
  }, [list, eligible])
  return eligible && room && h(Rail, { prompts, list, follow, storage, chat: turns[0].chat, visit })
})

function withBookmark(saved, id, marked) {
  if (!saved || saved.has(id) === marked) return saved
  const next = new Set(saved)
  if (marked) next.add(id)
  else next.delete(id)
  return next
}

function useBookmarks(storage, chat, visit) {
  // Independent keys let windows edit different prompts without replacing a shared snapshot.
  const prefix = 'bookmark:' + chat + ':'
  const [saved, setSaved] = useState(null)
  const [error, fail] = useState('')
  const [saving, wait] = useState(false)
  useEffect(() => {
    let active = true
    async function read(changed) {
      if ((changed && !changed.startsWith(prefix)) || visit?.aborted) return
      try {
        if (changed) {
          const marked = await storage.get(changed) === true
          if (active) setSaved(current => withBookmark(current, changed.slice(prefix.length), marked))
        } else {
          const entries = await storage.entries()
          const ids = new Set()
          for (const [key, value] of entries) {
            if (key.startsWith(prefix) && value === true) ids.add(key.slice(prefix.length))
          }
          if (active) setSaved(ids)
        }
        if (active) fail('')
      } catch { if (active) fail(t('读取书签失败')) }
    }
    const off = storage.onChange(read)
    read()
    return () => { active = false; off() }
  }, [prefix, storage, visit])
  async function toggle(id) {
    if (!saved || saving || visit?.aborted) return
    const marked = !saved.has(id)
    wait(true)
    try {
      if (marked) await storage.set(prefix + id, true)
      else await storage.delete(prefix + id)
      setSaved(current => withBookmark(current, id, marked))
      fail('')
    } catch { fail(t('保存书签失败')) }
    finally { wait(false) }
  }
  return { saved, toggle, saving, error }
}

function useVisiblePrompts(list, targets, signature, count) {
  const [range, setRange] = useState([count - 1, count - 1])
  useLayoutEffect(() => {
    const feed = list.current
    targets.current = feed.querySelectorAll(':scope > div > article > .ag-prompt')
    if (!window.IntersectionObserver) return
    const visible = new Set()
    const indices = new Map()
    const observer = new window.IntersectionObserver(entries => {
      for (const entry of entries) {
        const index = indices.get(entry.target)
        if (entry.isIntersecting) visible.add(index)
        else visible.delete(index)
      }
      if (visible.size) setRange([Math.min(...visible), Math.max(...visible)])
    }, { root: feed, rootMargin: '-16px 0px 0px' })
    targets.current.forEach((prompt, index) => {
      const node = prompt.matches('.ag-steer') ? prompt : prompt.parentElement
      indices.set(node, index)
      observer.observe(node)
    })
    return () => observer.disconnect()
  }, [list, targets, signature])
  return range
}

function positionTrack(track) {
  track.toggleAttribute('data-before', track.scrollTop > 0)
  track.toggleAttribute('data-after', track.scrollHeight - track.clientHeight - track.scrollTop > 1)
  const panel = track.nextElementSibling
  if (!panel) return
  const marker = track.querySelector('[aria-describedby]')
  const center = marker.offsetTop + marker.offsetHeight / 2 - track.scrollTop
  panel.style.visibility = center < 0 || center > track.clientHeight ? 'hidden' : ''
  const space = track.parentElement.clientHeight - panel.offsetHeight
  const top = space / 2 + center - track.clientHeight / 2
  panel.style.top = Math.max(0, Math.min(space, top)) + 'px'
}

function revealMarker(track, marker) {
  if (!marker) return
  const top = marker.offsetTop
  const bottom = top + marker.offsetHeight
  if (top < track.scrollTop) track.scrollTop = top
  else if (bottom > track.scrollTop + track.clientHeight) track.scrollTop = bottom - track.clientHeight
  positionTrack(track)
}

function Rail({ prompts, list, follow, storage, chat, visit }) {
  const track = useRef(null)
  const targets = useRef(null)
  const drag = useRef(null)
  const dragged = useRef(false)
  const id = useId()
  const [preview, show] = useState(null)
  const [focused, setFocused] = useState(null)
  const index = preview === null ? -1 : prompts.findIndex(p => p.id === preview)
  const focusIndex = focused === null ? -1 : prompts.findIndex(p => p.id === focused)
  const selected = prompts[index]
  const { saved, toggle, saving, error } = useBookmarks(storage, chat, visit)
  const signature = useMemo(() => prompts.map(p => p.id).join('\0'), [prompts])
  const [first, last] = useVisiblePrompts(list, targets, signature, prompts.length)

  useLayoutEffect(() => {
    const rail = track.current
    function reveal() {
      if (drag.current) return
      // A pointer click can leave focus behind while the transcript keeps scrolling.
      const focus = document.activeElement
      let marker = rail.children[first]
      if (rail.parentElement.contains(focus) && focus.matches(':focus-visible')) {
        marker = rail.contains(focus) ? focus : rail.querySelector('[aria-describedby]')
      }
      revealMarker(rail, marker)
    }
    reveal()
    if (!window.ResizeObserver) return
    const observer = new window.ResizeObserver(reveal)
    observer.observe(rail)
    return () => observer.disconnect()
  }, [first, prompts.length])

  useLayoutEffect(() => {
    if (!selected) return
    const rail = track.current
    const panel = rail.nextElementSibling
    const position = () => positionTrack(rail)
    position()
    const observer = window.ResizeObserver && new window.ResizeObserver(position)
    observer?.observe(panel)
    observer?.observe(rail.parentElement)
    window.addEventListener('resize', position)
    function dismiss(event) {
      if (event.key !== 'Escape') return
      if (panel.contains(document.activeElement)) rail.children[index].focus({ preventScroll: true })
      show(null)
    }
    document.addEventListener('keydown', dismiss)
    return () => {
      observer?.disconnect()
      window.removeEventListener('resize', position)
      document.removeEventListener('keydown', dismiss)
    }
  }, [index])

  function jump(i, instant) {
    const prompt = targets.current[i]
    const feed = list.current
    const distance = prompt.getBoundingClientRect().top - feed.getBoundingClientRect().top
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    const smooth = !instant && !reduced && Math.abs(distance) <= feed.clientHeight
    const top = feed.scrollTop + distance - 16
    follow(top >= feed.scrollHeight - feed.clientHeight)
    feed.scrollTo({ top, behavior: smooth ? 'smooth' : 'instant' })
    if (reduced) return
    const highlight = 'color-mix(in srgb, var(--ag-ink) 14%, transparent)'
    prompt.querySelector('.ag-user')?.animate?.([
      { backgroundColor: highlight }, { backgroundColor: highlight, offset: .35 }, { backgroundColor: 'var(--fx-agent-user)' },
    ], { duration: 1400, easing: 'cubic-bezier(.19,1,.22,1)' })
  }

  function move(event) {
    const rail = track.current
    if (!drag.current) {
      const marker = event.target.closest('button')
      if (marker && !rail.nextElementSibling?.querySelector(':focus-visible')) show(marker.dataset.prompt)
      return
    }
    if (event.pointerId !== drag.current.pointerId || event.type !== 'pointermove') return
    const bounds = rail.getBoundingClientRect()
    const y = Math.max(0, Math.min(bounds.height - 1, event.clientY - bounds.top))
    const i = Math.floor((y + rail.scrollTop) / rail.firstElementChild.offsetHeight)
    if (!prompts[i] || i === drag.current.index) return
    drag.current.index = i
    dragged.current = true
    show(prompts[i].id)
    jump(i, true)
  }
  function release(event) {
    if (event.pointerId !== drag.current?.pointerId) return
    drag.current = null
    if (event.type === 'pointercancel') show(null)
  }
  function keyDown(event) {
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
    const rail = track.current
    const marker = event.target.dataset.prompt
    if (event.key === 'ArrowRight' && marker) {
      // Escape can close the preview and a pointer can preview another prompt.
      flushSync(() => show(marker))
      revealMarker(rail, event.target)
      rail.nextElementSibling?.querySelector('button:enabled')?.focus({ preventScroll: true })
    } else if (event.key === 'ArrowLeft' && !marker && selected) {
      rail.children[index].focus({ preventScroll: true })
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      const i = Number(event.target.dataset.index ?? index)
      const next = rail.children[i + (event.key === 'ArrowDown' ? 1 : -1)]
      if (!next) return
      next.focus()
    } else return
    event.preventDefault()
  }

  // Reply deltas may change the open preview, but not its navigation targets.
  const markers = useMemo(() => prompts.map(({ id: promptId }, i) => {
    const bookmarked = saved?.has(promptId)
    return h('button', { key: promptId, type: 'button', 'data-prompt': promptId, 'data-index': i,
      'aria-label': t('跳到第 ') + (i + 1) + t(' 条用户消息') + (bookmarked ? t('，已添加书签') : ''),
      'aria-current': i >= first && i <= last || undefined, 'aria-keyshortcuts': 'ArrowRight',
      'aria-describedby': i === index ? id : undefined, tabIndex: i === (focusIndex < 0 ? first : focusIndex) ? 0 : -1,
      'data-distance': index >= 0 && Math.abs(index - i) <= 3 ? Math.abs(index - i) : undefined,
      onFocus: () => { setFocused(promptId); show(promptId) },
      onPointerDown: e => {
        if (e.button !== 0) return
        dragged.current = false
        drag.current = { pointerId: e.pointerId, index: i }
        show(promptId)
        e.currentTarget.setPointerCapture?.(e.pointerId)
      },
      onClick: e => {
        if (e.detail && dragged.current) return
        show(promptId)
        jump(i, false)
      },
    }, h('span', { 'data-bookmarked': bookmarked || undefined }))
  }), [signature, t.language, first, last, index, focusIndex, id, saved, list, follow])
  const marked = saved?.has(preview) ?? false
  return h('nav', { className: 'ag-rail', 'aria-label': t('用户消息'), onKeyDown: keyDown,
    onPointerLeave: () => {
      if (!drag.current && !track.current.nextElementSibling?.querySelector(':focus-visible')) show(null)
    },
    onBlur: event => {
      if (event.currentTarget.contains(event.relatedTarget)) return
      setFocused(null)
      show(null)
    },
  }, h('div', { className: 'ag-rail-track', ref: track, onScroll: e => positionTrack(e.currentTarget),
    onPointerOver: move, onPointerMove: move, onPointerUp: release, onPointerCancel: release, onLostPointerCapture: release,
  }, markers), selected && h('div', { className: 'ag-rail-card', role: 'dialog', 'aria-label': t('消息预览') },
    h('div', { id },
      h('span', null, selected.text?.trim() || t('（无内容）')),
      selected.reply && h(ReplyPreview, { text: selected.reply }),
      selected.image && h('div', { className: 'ag-rail-image' }, icon('image', 14), t('图片'))),
    h('button', { type: 'button', 'aria-label': marked ? t('移除书签') : t('添加书签'), 'aria-pressed': marked,
      tabIndex: focusIndex === index ? 0 : -1,
      disabled: !saved, 'aria-disabled': saving, onClick: () => toggle(preview) }, icon('bookmark', 16)),
    error && h('small', { role: 'alert' }, error)))
}
