import { readFileSync } from 'node:fs'
import type { Context } from '@flowx/kernel'
import { HttpError, HttpResult } from '@flowx/server'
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
const festivalIds = new Set([...fixedDates.values(), ...lunarDates.values(), 'qingming', 'eve'])
const previewDurationMs = 24 * 60 * 60 * 1000

function isFestival(id: unknown): id is string {
  return typeof id === 'string' && festivalIds.has(id)
}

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
  for (let offset = 2; offset >= 0; offset--) {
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
  return { active, refreshAfterMs }
}

export function apply(ctx: Context) {
  // Check once for the whole host, never on midnight refreshes or new windows.
  ctx.on('flowx/host-ready', () => {
    const preview = ctx.storage.get('preview')
    if (preview === undefined) return
    const now = Date.now()
    if (!preview || typeof preview !== 'object' ||
        !('id' in preview) || !isFestival(preview.id) ||
        !('selectedAt' in preview) || typeof preview.selectedAt !== 'number' ||
        preview.selectedAt > now || now - preview.selectedAt >= previewDurationMs) {
      ctx.storage.delete('preview')
    }
  })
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
        'content-security-policy': "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'none'",
      },
    }) : HttpResult.text('Unknown decoration', { status: 404 })
  })
  ctx.server.route('GET', '/api/festivals', () => ({
    ...festivalState(new Date()), preview: ctx.storage.get('preview') ?? null,
  }))
  ctx.server.route('POST', '/api/festivals/preview', ({ body }) => {
    const id = body && typeof body === 'object' && 'id' in body ? body.id : undefined
    if (id === null) ctx.storage.delete('preview')
    else if (isFestival(id)) ctx.storage.set('preview', { id, selectedAt: Date.now() })
    else throw new HttpError(400, 'INVALID_FESTIVAL', '请选择有效的节日或跟随日期')
    ctx.emit('flowx/client-invalidate', 'festivals')
    return { ok: true }
  })
  // Share playback across windows, but only for the lifetime of this host.
  const played = new Set<string>()
  ctx.server.route('POST', '/api/festivals/intro', ({ body }) => {
    if (!body || typeof body !== 'object') return { play: false }
    if ('preview' in body && body.preview === true) {
      if (played.size || !ctx.storage.get('preview')) return { play: false }
      played.add('preview')
      return { play: true }
    }
    const { active } = festivalState(new Date())
    if (!active || !('id' in body) || body.id !== active.id ||
        !('date' in body) || body.date !== active.date || played.has(active.date)) {
      return { play: false }
    }
    played.add(active.date)
    return { play: true }
  })
}
