import { useLayoutEffect, useRef, useState } from 'react'

const characters = new Intl.Segmenter(undefined, { granularity: 'grapheme' })

// Animate only the visible reply. The conversation, copy actions and next
// request always have the full text, even while the last frame is pending.
export function useReveal(text, onFrame) {
  const [shown, show] = useState(onFrame ? '' : text)
  const previous = useRef({ text: '' })
  const live = !!onFrame
  useLayoutEffect(() => {
    if (!live) {
      previous.current = { text }
      if (shown !== text) show(text)
      return
    }
    const last = previous.current
    const now = window.performance.now()
    previous.current = { text, time: now }
    if (shown === text) return
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)')
    if (!window.requestAnimationFrame || reduced?.matches || document.hidden ||
        !text.startsWith(last.text) || !text.startsWith(shown) || text.length - shown.length > 2048) {
      show(text)
      return
    }

    // Spread a burst over roughly one delivery interval. If another burst
    // arrives early, rebase on the visible prefix instead of queuing timers.
    const ends = []
    for (const { index, segment } of characters.segment(text.slice(shown.length))) {
      ends.push(shown.length + index + segment.length)
    }
    const interval = last.time == null ? 90 : now - last.time
    const duration = Math.min(160, Math.max(80, interval), ends.length * 44)
    let frame
    function advance(time) {
      const index = Math.floor(Math.max(0, time - now) * ends.length / duration)
      if (index >= ends.length - 1 || document.hidden || reduced?.matches) return show(text)
      show(text.slice(0, ends[index]))
      frame = window.requestAnimationFrame(advance)
    }
    advance(now)
    return () => { if (frame != null) window.cancelAnimationFrame(frame) }
  }, [text, live])
  useLayoutEffect(() => { onFrame?.() }, [shown, onFrame])
  return live && text.startsWith(shown) ? shown.length : text.length
}
