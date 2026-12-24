import { readFileSync } from 'node:fs'
import type { Context } from '@flowx/kernel'
import { HttpResult } from '@flowx/server'
import { Solar, type Lunar } from 'lunar-typescript'
import { decoration, festivalArtwork } from './artwork.ts'

export const inject = ['server']

const fixedDates = new Map([
  ['1-1', 'new-year'], ['5-1', 'labour'], ['10-1', 'national'], ['12-25', 'christmas'],
])
const lunarDates = new Map([
  ['1-1', 'spring'], ['1-15', 'lantern'], ['5-5', 'dragon-boat'],
  ['7-7', 'qixi'], ['8-15', 'mid-autumn'], ['9-9', 'chongyang'],
])

function monthDay(day: Solar | Lunar) {
  // Leap lunar months are negative and deliberately have no entry.
  return day.getMonth() + '-' + day.getDay()
}

function lunarFestival(day: Lunar) {
  if (day.getJieQi() === '清明') return 'qingming'
  // The final month can have 29 or 30 days.
  if (day.getMonth() === 12 && day.getDay() >= 29 && monthDay(day.next(1)) === '1-1') return 'eve'
  return lunarDates.get(monthDay(day))
}

function activeFestival(today: Solar) {
  // Search latest first, with fixed Gregorian dates taking precedence on ties.
  for (let offset = 2; offset >= -2; offset--) {
    const solar = today.next(offset)
    const id = fixedDates.get(monthDay(solar)) ?? lunarFestival(solar.getLunar())
    if (id) return { id, date: solar.toYmd() }
  }
  return null
}

export function festivalState(now: Date) {
  const year = now.getFullYear()
  const month = now.getMonth()
  const day = now.getDate()
  const refreshAfterMs = new Date(year, month, day + 1).getTime() - now.getTime()
  const active = activeFestival(Solar.fromYmd(year, month + 1, day))
  return { development: import.meta.filename.endsWith('.ts'), active, refreshAfterMs }
}

export function apply(ctx: Context) {
  for (const file of festivalArtwork) {
    ctx.server.route('GET', '/api/festivals/' + file, () =>
      new HttpResult(readFileSync(new URL(file, import.meta.url)), {
        headers: { 'content-type': 'image/webp', 'cache-control': 'no-cache' },
      }))
  }
  ctx.server.route('GET', '/api/festivals/decoration/:view', ({ params }) => {
    const html = decoration(params.view!)
    return html ? HttpResult.html(html, {
      headers: {
        'content-security-policy': "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; connect-src ipc: http://ipc.localhost; frame-ancestors 'none'",
      },
    }) : HttpResult.text('Unknown decoration', { status: 404 })
  })
  ctx.server.route('GET', '/api/festivals', () => festivalState(new Date()))
  // Share playback across windows, but only for the lifetime of this host.
  const played = new Set<string>()
  ctx.server.route('POST', '/api/festivals/intro', ({ body }) => {
    if (!body || typeof body !== 'object') return { play: false }
    const { development, active } = festivalState(new Date())
    if (development && 'preview' in body && body.preview === true) {
      if (played.size) return { play: false }
      played.add('preview')
      return { play: true }
    }
    if (!active || !('id' in body) || body.id !== active.id ||
        !('date' in body) || body.date !== active.date || played.has(active.date)) {
      return { play: false }
    }
    played.add(active.date)
    return { play: true }
  })
}
