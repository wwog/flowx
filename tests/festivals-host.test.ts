import assert from 'node:assert/strict'
import { join } from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { festivalState } from '../packages/festivals/src/index.ts'
import { makeTempDir } from './helpers.ts'
import { hostFor } from './host-helpers.ts'

const active = (date: string) => festivalState(new Date(date + 'T00:00:00')).active

test('Festival windows include two local dates on either side, including across years', () => {
  assert.equal(active('2026-12-22'), null)
  for (let day = 23; day <= 27; day++) {
    assert.deepEqual(active('2026-12-' + day), { id: 'christmas', date: '2026-12-25' })
  }
  assert.equal(active('2026-12-28'), null)
  assert.equal(active('2026-12-29'), null)
  for (const date of ['2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03']) {
    assert.deepEqual(active(date), { id: 'new-year', date: '2027-01-01' })
  }
  assert.equal(active('2027-01-04'), null)
})

test('Lunar festivals skip leap months and overlapping windows select the later date', () => {
  assert.deepEqual(active('2026-02-15'), { id: 'spring', date: '2026-02-17' })
  assert.deepEqual(active('2027-02-04'), { id: 'spring', date: '2027-02-06' })
  assert.deepEqual(active('2027-02-08'), { id: 'spring', date: '2027-02-06' })
  assert.equal(active('2027-02-09'), null)
  assert.equal(active('2030-01-31'), null)
  assert.deepEqual(active('2030-02-05'), { id: 'spring', date: '2030-02-03' })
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

test('The festival plugin serves its local artwork as WebP', async t => {
  const host = await hostFor(t, options)
  for (const file of ['mascots.webp', 'winter.webp', 'landscapes.webp']) {
    const image = await host.url('/api/festivals/' + file)
    assert.equal(image.headers.get('content-type'), 'image/webp')
    assert.equal(Buffer.from(await image.arrayBuffer()).toString('ascii', 8, 12), 'WEBP')
  }
})

test('Only the first window can claim the current festival intro, even across restarts', async t => {
  const first = await hostFor(t, options)
  const now = new Date(2026, 11, 23, 23, 59, 59)
  t.mock.timers.enable({ apis: ['Date'], now: now.getTime() })
  const current = { id: 'christmas', date: '2026-12-25' }
  assert.deepEqual(await (await first.url('/api/festivals')).json(), {
    development: true, active: current, refreshAfterMs: 1000,
  })
  const claim = async (body: unknown, host = first) =>
    (await host.url('/api/festivals/intro', { method: 'POST', body })).json()
  for (const body of [null, {}, { ...current, id: 'spring' }, { ...current, date: '2025-12-25' }]) {
    assert.deepEqual(await claim(body), { play: false })
  }
  const results = await Promise.all([claim(current), claim(current)])
  assert.deepEqual(results.map(result => result.play).sort(), [false, true])
  await first.host.stop()
  const second = await hostFor(t, { ...options, dataDir: first.dataDir })
  assert.deepEqual(await claim(current, second), { play: false })
  t.mock.timers.setTime(new Date(2026, 11, 28).getTime())
  assert.deepEqual(await claim(current, second), { play: false })
  t.mock.timers.setTime(new Date(2027, 11, 25).getTime())
  assert.deepEqual(await claim({ ...current, date: '2027-12-25' }, second), { play: true })
})

test('Published JS makes the festival picker unavailable regardless of environment', async () => {
  const outfile = join(makeTempDir('festivals-build-'), 'index.js')
  await build({
    entryPoints: ['packages/festivals/src/index.ts'], outfile,
    bundle: true, format: 'esm', platform: 'node', target: 'node26',
  })
  const release = await import(pathToFileURL(outfile).href)
  assert.equal(release.festivalState(new Date()).development, false)
})
