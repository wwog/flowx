import { t } from './locale.js'
import { createElement as h, memo, useEffect, useState } from 'react'

const hour = 60 * 60 * 1000
const weekday = t.formatter(Intl.DateTimeFormat, { weekday: 'long' })
const monthDay = t.formatter(Intl.DateTimeFormat, { month: 'short', day: 'numeric', weekday: 'short' })
const full = t.formatter(Intl.DateTimeFormat, { year: 'numeric', month: 'short', day: 'numeric' })
const clock = t.formatter(Intl.DateTimeFormat, { hour: '2-digit', minute: '2-digit' })

// Compare local calendar days even when a daylight-saving transition changes their length.
function day(date) {
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate())
}

export function useGroupClock(first) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const midnight = new Date(now).setHours(24, 0, 0, 0)
    const opening = first + hour + 1
    const next = opening > now ? Math.min(midnight, opening) : midnight
    const timer = setTimeout(() => setNow(Date.now()), next - Date.now())
    return () => clearTimeout(timer)
  }, [now, first])
  return now
}

// Each row has at most one divider. A long-running answer belongs with its
// prompt; measure the next gap from the end of the exchange.
export function startsGroup(sentAt, previous, first, now, outgoing = false) {
  if (!Number.isFinite(sentAt)) return false
  if (first) return now - sentAt > hour
  return Number.isFinite(previous) && sentAt - previous > (outgoing ? 10 * 60000 : hour)
}

export const TimeSeparator = memo(function TimeSeparator({ sentAt, now }) {
  const sent = new Date(sentAt)
  const age = (day(new Date(now)) - day(sent)) / 86400000
  const date = age <= 0 ? t('今天') : age === 1 ? t('昨天') : (age < 7 ? weekday : age <= 365 ? monthDay : full).format(sent)
  const time = clock.format(sent)
  return h('div', { className: 'ag-time-separator', role: 'separator', 'aria-label': date + ' ' + time },
    h('time', { dateTime: sent.toISOString() }, h('span', null, date), ' ', time))
})
