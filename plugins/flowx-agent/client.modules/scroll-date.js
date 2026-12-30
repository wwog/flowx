import { t } from './locale.js'
import { createElement as h, memo, useLayoutEffect, useRef } from 'react'

const monthDay = t.formatter(Intl.DateTimeFormat, { month: 'short', day: 'numeric' })
const full = t.formatter(Intl.DateTimeFormat, { year: 'numeric', month: 'short', day: 'numeric' })

// Search live row bounds. Images, disclosures and streaming can all change
// heights without changing the list of turns.
export function firstVisibleRow(feed, top = feed.getBoundingClientRect().top) {
  const rows = feed.firstElementChild.children
  let lo = 0, hi = rows.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (rows[mid].getBoundingClientRect().bottom <= top) lo = mid + 1
    else hi = mid
  }
  return rows[lo]
}

function dateAt(row, top) {
  // A steering message or a long-running reply may cross midnight.
  let stamp = row.dataset.sentAt
  for (const child of row.children) {
    if (child.dataset.sentAt === undefined) continue
    if (child.getBoundingClientRect().top > top) break
    stamp = child.dataset.sentAt
  }
  const date = new Date(Number(stamp))
  if (!Number.isFinite(date.getTime())) return ''
  const today = new Date()
  if (today.toDateString() === date.toDateString()) return t('今天')
  return (today.getFullYear() === date.getFullYear() ? monthDay : full).format(date)
}

export const ScrollDate = memo(function ScrollDate({ list, visit, groups }) {
  const ref = useRef(null)
  useLayoutEffect(() => {
    if (visit?.aborted) return
    const feed = list.current
    const badge = ref.current
    // The viewport restores the reading position before this layout effect.
    // Its queued scroll event must not look like a new gesture.
    let lastTop = feed.scrollTop
    let timer
    function hide() {
      badge.removeAttribute('data-visible')
    }
    function scroll() {
      if (lastTop === feed.scrollTop) return
      lastTop = feed.scrollTop
      clearTimeout(timer)
      // Opening a chat and following streaming replies also fire scroll events.
      if (feed.scrollHeight - feed.clientHeight - feed.scrollTop <= 1) return hide()
      const top = feed.getBoundingClientRect().top
      const row = firstVisibleRow(feed, top)
      if (!row || row.classList.contains('ag-time-separator')) {
        // A fast scroll can skip the entire push-off. Clear the badge before
        // the inline label crosses its position, even during a fade.
        badge.style.transform = 'translateY(-150%)'
        return hide()
      }
      const label = dateAt(row, top)
      if (!label) return hide()
      const next = row.nextElementSibling
      const shift = next?.classList.contains('ag-time-separator')
        ? Math.min(0, next.getBoundingClientRect().top - top - badge.parentElement.offsetHeight) : 0
      if (badge.textContent !== label) badge.textContent = label
      badge.style.visibility = ''
      badge.style.transform = 'translateY(' + shift + 'px)'
      badge.toggleAttribute('data-visible', true)
      timer = setTimeout(hide, 1500)
    }
    function stop() {
      clearTimeout(timer)
      badge.style.visibility = 'hidden'
      hide()
      feed.removeEventListener('scroll', scroll)
      visit?.removeEventListener('abort', stop)
    }
    feed.addEventListener('scroll', scroll, { passive: true })
    visit?.addEventListener('abort', stop)
    return stop
  }, [list, visit, groups])
  return h('div', { className: 'ag-scroll-date', 'aria-hidden': true }, h('span', { ref }))
})
