import { readFileSync } from 'node:fs'
import type { Context } from '@flowx/kernel'
import { HttpResult } from '@flowx/server'

export const inject = ['server']

const solar = new Map([['01-01', 'new-year'], ['10-01', 'national'], ['12-25', 'christmas']])
const lunar = new Map([['1-1', 'spring'], ['5-5', 'dragon-boat'], ['8-15', 'mid-autumn']])
const chinese = new Intl.DateTimeFormat('en-US-u-ca-chinese', {
  timeZone: 'UTC', month: 'numeric', day: 'numeric',
})

// ICU 78 puts lunar New Year one day late in 2027 and one day early in 2030.
// https://www.hko.gov.hk/en/gts/time/calendar/pdf/files/2027e.pdf
// https://www.hko.gov.hk/en/gts/time/calendar/pdf/files/2030e.pdf
const springDates = new Map([[2027, '2027-02-06'], [2030, '2030-02-03']])

function lunarFestival(day: Date, date: string) {
  const spring = springDates.get(day.getUTCFullYear())
  if (spring && day.getUTCMonth() < 2) return date === spring ? 'spring' : undefined
  const parts = chinese.formatToParts(day)
  const month = parts.find(part => part.type === 'month')?.value
  const number = parts.find(part => part.type === 'day')?.value
  // Keep the complete month string. A leap month such as "5bis" must not match "5".
  return lunar.get(month + '-' + number)
}

export function festivalState(now: Date) {
  const year = now.getFullYear()
  const month = now.getMonth()
  const day = now.getDate()
  const refreshAfterMs = new Date(year, month, day + 1).getTime() - now.getTime()
  let active = null
  // Carry the host's local calendar date through both calendars in UTC. Search
  // latest first, giving the solar holiday precedence on an exact tie.
  for (let offset = 2; offset >= -2; offset--) {
    const candidate = new Date(Date.UTC(year, month, day + offset))
    const date = candidate.toISOString().slice(0, 10)
    const id = solar.get(date.slice(5)) ?? lunarFestival(candidate, date)
    if (id) {
      active = { id, date }
      break
    }
  }
  return { development: import.meta.filename.endsWith('.ts'), active, refreshAfterMs }
}

export function apply(ctx: Context) {
  for (const file of ['mascots.webp', 'winter.webp', 'landscapes.webp']) {
    ctx.server.route('GET', '/api/festivals/' + file, () =>
      new HttpResult(readFileSync(new URL(file, import.meta.url)), {
        headers: { 'content-type': 'image/webp', 'cache-control': 'no-cache' },
      }))
  }
  ctx.server.route('GET', '/api/festivals', () => festivalState(new Date()))
  ctx.server.route('POST', '/api/festivals/intro', ({ body }) => {
    const { active } = festivalState(new Date())
    if (!active || !body || typeof body !== 'object' ||
        !('id' in body) || body.id !== active.id || !('date' in body) || body.date !== active.date) {
      return { play: false }
    }
    // Keep the read and write synchronous so two windows cannot both claim the intro.
    const key = 'intro:' + active.date
    if (ctx.storage.get(key)) return { play: false }
    ctx.storage.set(key, true)
    return { play: true }
  })
}
