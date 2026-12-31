import assert from 'node:assert/strict'
import test from 'node:test'
import { festivalArtwork } from '../packages/festivals/src/artwork.ts'
import { festivalState } from '../packages/festivals/src/index.ts'
// @ts-expect-error browser catalog is a JS module
import { festivals, themeStyles } from '../plugins/flowx-festivals/client.modules/themes.js'
import { hostFor, type TestHost } from './host-helpers.ts'

const active = (date: string) => festivalState(new Date(date + 'T00:00:00')).active

test('The twelve festival windows open two local dates before the 2026 observance', () => {
  // Gregorian-lunar conversion and solar terms from the Hong Kong Observatory.
  // https://www.hko.gov.hk/en/gts/time/calendar/pdf/files/2026e.pdf
  const dates = {
    '01-01': 'new-year', '02-16': 'eve', '02-17': 'spring', '03-03': 'lantern',
    '04-05': 'qingming', '05-01': 'labour', '06-19': 'dragon-boat', '08-19': 'qixi',
    '09-25': 'mid-autumn', '10-01': 'national', '10-18': 'chongyang', '12-25': 'christmas',
  }
  assert.deepEqual(Object.keys(festivals).sort(), Object.values(dates).sort())
  for (const [monthDay, id] of Object.entries(dates)) {
    const date = '2026-' + monthDay
    const start = new Date(date + 'T00:00:00')
    start.setDate(start.getDate() - 2)
    assert.deepEqual(festivalState(start).active, { id, date }, id)
  }
})

test('Labour Day starts on April 29 and ends at local midnight after May 1', () => {
  assert.equal(active('2026-04-28'), null)
  const labour = { id: 'labour', date: '2026-05-01' }
  for (const date of ['2026-04-29', '2026-04-30', '2026-05-01']) {
    assert.deepEqual(active(date), labour)
  }
  const lastMoment = festivalState(new Date('2026-05-01T23:59:59.999'))
  assert.deepEqual(lastMoment.active, labour)
  assert.equal(lastMoment.refreshAfterMs, 1)
  assert.equal(active('2026-05-02'), null)
  assert.equal(active('2026-05-03'), null)
})

test('Other observances do not extend festival windows', () => {
  for (const date of [
    '01-26', '02-03', '02-10', '02-11', '02-21', '02-23', '03-13', '03-20', '03-30',
    '04-13', '04-19', '05-24', '07-19', '08-06', '08-27', '11-09', '11-23', '12-22',
  ]) {
    assert.equal(active('2026-' + date), null, date)
  }
  assert.equal(active('2026-04-02'), null)
  assert.deepEqual(active('2026-04-04'), { id: 'qingming', date: '2026-04-05' })
  assert.deepEqual(active('2026-06-19'), { id: 'dragon-boat', date: '2026-06-19' })
  assert.equal(active('2026-06-20'), null)
  assert.equal(active('2026-06-21'), null)
  assert.equal(active('2026-06-22'), null)
})

test('Christmas and New Year each end on the festival date, including across years', () => {
  for (let day = 23; day <= 25; day++) {
    assert.deepEqual(active('2026-12-' + day), { id: 'christmas', date: '2026-12-25' })
  }
  for (let day = 26; day <= 29; day++) {
    assert.equal(active('2026-12-' + day), null)
  }
  for (const date of ['2026-12-30', '2026-12-31', '2027-01-01']) {
    assert.deepEqual(active(date), { id: 'new-year', date: '2027-01-01' })
  }
  assert.equal(active('2027-01-02'), null)
  assert.equal(active('2027-01-03'), null)
})

test('Lunar festivals skip leap months and overlapping windows select the later date', () => {
  assert.deepEqual(active('2027-02-03'), { id: 'eve', date: '2027-02-05' })
  assert.deepEqual(active('2027-02-04'), { id: 'spring', date: '2027-02-06' })
  assert.deepEqual(active('2027-02-05'), { id: 'spring', date: '2027-02-06' })
  assert.deepEqual(active('2027-02-06'), { id: 'spring', date: '2027-02-06' })
  assert.equal(active('2027-02-07'), null)
  assert.equal(active('2027-02-08'), null)
  assert.deepEqual(active('2030-01-31'), { id: 'eve', date: '2030-02-02' })
  assert.deepEqual(active('2030-02-01'), { id: 'spring', date: '2030-02-03' })
  assert.equal(active('2028-04-01'), null)
  assert.deepEqual(active('2028-04-02'), { id: 'qingming', date: '2028-04-04' })
  assert.deepEqual(active('2009-05-28'), { id: 'dragon-boat', date: '2009-05-28' })
  assert.equal(active('2009-06-27'), null) // Leap fifth month
  assert.deepEqual(active('2023-09-28'), { id: 'mid-autumn', date: '2023-09-29' })
  assert.deepEqual(active('2023-09-29'), { id: 'national', date: '2023-10-01' })
  assert.deepEqual(active('2028-10-01'), { id: 'mid-autumn', date: '2028-10-03' })
  assert.deepEqual(active('2020-10-01'), { id: 'national', date: '2020-10-01' })
})

test('Refresh delay follows local midnight on both daylight saving transitions', t => {
  const previous = process.env.TZ
  t.after(() => {
    if (previous === undefined) delete process.env.TZ
    else process.env.TZ = previous
  })
  process.env.TZ = 'America/New_York'
  assert.equal(festivalState(new Date(2026, 2, 8)).refreshAfterMs, 23 * 3600_000)
  assert.equal(festivalState(new Date(2026, 10, 1)).refreshAfterMs, 25 * 3600_000)
  assert.equal(festivalState(new Date(2026, 11, 22, 23, 59, 59, 999)).active, null)
  process.env.TZ = 'Asia/Shanghai'
  assert.equal(active('2026-12-23')?.id, 'christmas')
})

const options = { enabledPlugins: ['flowx-server', 'flowx-festivals'] }
const calendar = async (host: TestHost) => (await host.url('/api/festivals')).json()
const select = (host: TestHost, id: string | null) =>
  host.url('/api/festivals/preview', { method: 'POST', body: { id } })

test('The festival plugin serves its local artwork as WebP', async t => {
  const host = await hostFor(t, options)
  const styles: string = themeStyles
  const references = Array.from(styles.matchAll(/\/api\/festivals\/([\w-]+\.webp)/g), match => match[1])
  const views = {
    'spring-left': '福满人间万象新', 'spring-right': '春回大地千山秀', 'spring-top': '迎春纳福',
    national: '国庆节', labour: '劳动节', 'new-year': '元旦', christmas: '圣诞节',
  }
  for (const [view, detail] of Object.entries(views)) {
    const response = await host.url('/api/festivals/decoration/' + view)
    assert.equal(response.status, 200)
    const html = await response.text()
    assert.ok(html.includes(detail))
    assert.match(html, /aria-label="仅收起本次[^"]+窗饰"/)
    assert.doesNotMatch(html, /<button[^>]*\stitle=|关闭本次.*氛围/)
    assert.equal(response.headers.get('content-security-policy'), "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'none'")
    assert.match(html, /html\[data-hover=true\] button/)
    assert.match(html, /button::after/)
    for (const match of html.matchAll(/\/api\/festivals\/([\w-]+\.webp)/g)) references.push(match[1])
  }
  assert.equal((await host.url('/api/festivals/decoration/qixi')).status, 404)
  assert.deepEqual(new Set(references), new Set(festivalArtwork))
  for (const file of festivalArtwork) {
    const image = await host.url('/api/festivals/' + file)
    assert.equal(image.headers.get('content-type'), 'image/webp')
    assert.equal(Buffer.from(await image.arrayBuffer()).toString('ascii', 8, 12), 'WEBP')
  }
})

test('Each host start grants one intro per festival across concurrent windows', async t => {
  const first = await hostFor(t, options)
  const now = new Date(2026, 11, 23, 23, 59, 59)
  t.mock.timers.enable({ apis: ['Date'], now: now.getTime() })
  const current = { id: 'christmas', date: '2026-12-25' }
  assert.deepEqual(await calendar(first), {
    preview: null, active: current, refreshAfterMs: 1000,
  })
  const claim = async (body: unknown, host = first) =>
    (await host.url('/api/festivals/intro', { method: 'POST', body })).json()
  for (const body of [null, {}, { ...current, id: 'spring' }, { ...current, date: '2025-12-25' }]) {
    assert.deepEqual(await claim(body), { play: false })
  }
  const claimOnce = async (host: typeof first) => {
    const results = await Promise.all([claim(current, host), claim(current, host)])
    assert.deepEqual(results.map(result => result.play).sort(), [false, true])
    assert.deepEqual(await claim(current, host), { play: false })
  }
  await claimOnce(first)
  t.mock.timers.tick(1000)
  assert.deepEqual(await claim(current), { play: false })
  await first.host.stop()
  const second = await hostFor(t, { ...options, dataDir: first.dataDir })
  await claimOnce(second)
  assert.deepEqual(await claim({ preview: true }, second), { play: false })
  t.mock.timers.setTime(new Date(2026, 11, 28).getTime())
  assert.deepEqual(await claim(current, second), { play: false })
  t.mock.timers.setTime(new Date(2026, 11, 30).getTime())
  assert.deepEqual(await claim({ id: 'new-year', date: '2027-01-01' }, second), { play: true })
  t.mock.timers.setTime(new Date(2027, 11, 25).getTime())
  assert.deepEqual(await claim({ ...current, date: '2027-12-25' }, second), { play: true })
})

test('Restored previews play once on startup without claiming the automatic festival', async t => {
  const now = new Date(2026, 11, 25)
  t.mock.timers.enable({ apis: ['Date'], now: now.getTime() })
  const first = await hostFor(t, options)
  const preview = async (host: typeof first) =>
    (await host.url('/api/festivals/intro', { method: 'POST', body: { preview: true } })).json()
  assert.deepEqual(await preview(first), { play: false })
  await select(first, 'spring')
  assert.deepEqual(await preview(first), { play: true })
  assert.deepEqual(await preview(first), { play: false })
  assert.deepEqual(await (await first.url('/api/festivals/intro', {
    method: 'POST', body: { id: 'christmas', date: '2026-12-25' },
  })).json(), { play: true })
  await first.host.stop()
  assert.deepEqual(await preview(await hostFor(t, { ...options, dataDir: first.dataDir })), { play: true })
})

test('A preview lasts across midnight and expires only at the first host start at least 24 hours later', async t => {
  const selectedAt = new Date(2026, 11, 22, 23, 59, 59).getTime()
  t.mock.timers.enable({ apis: ['Date'], now: selectedAt })
  const first = await hostFor(t, options)
  const restart = () => hostFor(t, { ...options, dataDir: first.dataDir })
  const preview = { id: 'spring', selectedAt }
  assert.equal((await calendar(first)).active, null)
  assert.equal((await select(first, preview.id)).status, 200)
  assert.deepEqual((await calendar(first)).preview, preview)
  t.mock.timers.tick(86_400_000 - 1)
  await first.host.stop()
  const second = await restart()
  assert.deepEqual((await calendar(second)).preview, preview)
  t.mock.timers.tick(1)
  assert.deepEqual((await calendar(second)).preview, preview)
  await second.host.stop()
  const third = await restart()
  const state = await calendar(third)
  assert.equal(state.preview, null)
  assert.deepEqual(state.active, { id: 'christmas', date: '2026-12-25' })
  assert.deepEqual(await (await third.url('/api/festivals/intro', {
    method: 'POST', body: state.active,
  })).json(), { play: true })
})

test('Only explicit choices renew the host timestamp and following the date clears it immediately', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 5, 1).getTime() })
  const host = await hostFor(t, options)
  const changes: string[] = []
  host.host.ctx.on('flowx/client-invalidate', key => changes.push(key))
  for (const id of Object.keys(festivals)) {
    assert.equal((await select(host, id)).status, 200)
    assert.deepEqual((await calendar(host)).preview, { id, selectedAt: Date.now() })
  }
  t.mock.timers.tick(86_400_000)
  const body = { id: 'christmas', selectedAt: 1 }
  await host.url('/api/festivals/preview', { method: 'POST', body })
  const latest = { id: body.id, selectedAt: Date.now() }
  t.mock.timers.tick(1000)
  assert.equal((await select(host, 'unknown')).status, 400)
  assert.deepEqual((await calendar(host)).preview, latest)
  assert.equal((await select(host, null)).status, 200)
  assert.equal((await calendar(host)).preview, null)
  assert.deepEqual(changes, Array(Object.keys(festivals).length + 2).fill('festivals'))
  await host.host.stop()
  const restarted = await hostFor(t, { ...options, dataDir: host.dataDir })
  assert.equal((await calendar(restarted)).preview, null)
})
