import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { JSDOM } from 'jsdom'
import { z } from '@flowx/sdk'
import { apply } from '../index.mjs'

const tick = () => new Promise(resolve => setImmediate(resolve))
const place = { name: '南京', country: '中国', latitude: 32, longitude: 118 }
const days = Array.from({ length: 7 }, (_, i) => '2026-06-0' + (i + 1))
const forecast = {
  current: { time: days[0] + 'T12:00', temperature_2m: 23, weather_code: 1 },
  daily: { time: days, temperature_2m_min: [12], temperature_2m_max: [25], weather_code: [1] },
}

function weather(storage = new Map()) {
  const routes = new Map()
  let node: any
  let dispose: any
  apply({
    storage, nodes: { z, register(def: any) { node = def } },
    effect(fn: Function) { dispose = fn() },
    server: { HttpError: Error, route(_: string, path: string, handle: Function) { routes.set(path, handle) } },
  })
  const signal = new AbortController().signal
  const query = async (args: unknown) => node.output.parse(await node.execute(node.input.parse(args), { signal }))
  return { node, dispose, query, api(url: URL, signal: AbortSignal) { return routes.get(url.pathname)({ query: url.searchParams, signal }) } }
}

test('a city shares one forecast across callers for 60 minutes, including restarts, and failures can retry', async t => {
  const storage = new Map()
  const host = weather(storage)
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  let calls = 0, searches = 0, fail = false
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    await tick()
    if (url.includes('/search')) {
      searches++
      return Response.json({ results: [place] })
    }
    calls++
    return Response.json(fail ? {} : forecast)
  })
  assert.equal(host.node.name, 'weather.query')
  assert.equal(host.node.effect, 'idempotent')
  assert.throws(() => host.node.input.parse({ city: '南京', latitude: 91 }))
  const url = new URL('http://localhost/api/city-weather/forecast?city=南京&latitude=32&longitude=118')
  const [a,b] = await Promise.all([host.query({ city: '南京' }), host.api(url, new AbortController().signal)])
  assert.deepEqual(a,b)
  assert.equal(a.current.temperature, 23)
  assert.equal(a.daily.length, 7)
  assert.equal(calls, 1)
  host.dispose()
  const next = weather(storage)
  now += 3599999
  await next.query({ city: '南京' })
  assert.equal(calls, 1)
  assert.equal(searches, 1)
  await next.query({ city: '北京' })
  await next.query({ city: '北京', latitude: 39.9, longitude: 116.41 })
  assert.equal(calls, 2)
  now++
  fail = true
  await assert.rejects(next.query({ city: '南京' }), /不完整/)
  fail = false
  await next.query({ city: '南京' })
  assert.equal(calls, 4)
  next.dispose()
})

test('search and preset share a city center but explicit coordinates and distant namesakes remain distinct', async t => {
  const host = weather()
  t.after(host.dispose)
  let forecasts = 0
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url.includes('/search')) return Response.json({ results: [
      { name: '北京市', latitude: 39.91, longitude: 116.4 },
      { name: '北京', latitude: 12, longitude: 105 },
    ] })
    forecasts++
    return Response.json(forecast)
  })
  const first = await host.query({ city: '北京' })
  const { results } = await host.api(new URL('http://localhost/api/city-weather/search?name=Beijing'), new AbortController().signal)
  const [near, far] = results
  assert.equal(near.latitude, first.latitude)
  await host.query({ city: near.name, latitude: near.latitude, longitude: near.longitude })
  await host.query({ city: '北京市' })
  assert.equal(forecasts, 1)
  await host.query({ city: far.name, latitude: far.latitude, longitude: far.longitude })
  await host.query({ city: '北京', latitude: 39.91, longitude: 116.4 })
  assert.equal(forecasts, 3)
})

test('weather tab reuses data on refresh, city switching and remount, and retries once expired', async t => {
  const base = new URL('../', import.meta.url)
  const manifest = JSON.parse(await readFile(new URL('plugin.json', base), 'utf8'))
  assert.equal(manifest.hotReload, true)
  const plugin = await import(new URL(manifest.client, base).href)
  const { window } = new JSDOM('<aside></aside>', { url: 'https://example.org' })
  const { document } = window
  const sidebar = document.querySelector('aside')!
  Object.assign(globalThis, { document })
  const host = weather()
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  let fail = false
  let signal: AbortSignal | undefined
  const requests: URL[] = []
  let forecasts = 0
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    if (url.startsWith('https:')) {
      if (!url.includes('/search')) forecasts++
      return Response.json(url.includes('/search') ? { results: [place] } : forecast)
    }
    const endpoint = new URL(url, window.location.href)
    requests.push(endpoint)
    signal = options.signal!
    if (fail) throw new Error('offline')
    return Response.json(await host.api(endpoint, signal))
  })
  let mount!: () => { node: HTMLElement, dispose(): void }
  const saved = new Map()
  const storage = {
    async get(key: string) { return saved.get(key) },
    async set(key: string, value: unknown) { saved.set(key, value) },
    onChange() { return () => {} },
  }
  plugin.apply({ storage, shell: { registerPage(meta: {label: string, sidebar: boolean}, view: Function) {
    assert.equal(meta.label, '天气')
    assert.ok(meta.sidebar)
    mount = () => view({ sidebar, closeSidebar() {} })
  } } })
  let page = mount()
  t.after(() => {
    page.dispose()
    host.dispose()
    Reflect.deleteProperty(globalThis, 'document')
    window.close()
  })
  assert.equal(requests.length, 0)
  sidebar.querySelector('input')!.value = '南京'
  sidebar.querySelector('form')!.requestSubmit()
  await tick()
  assert.equal(requests[0]!.searchParams.get('name'), '南京')
  sidebar.querySelector<HTMLButtonElement>('.cw-results button')!.click()
  await tick()
  assert.equal(requests[1]!.searchParams.get('latitude'), '32')
  assert.match(page.node.textContent!, /23°C/)
  assert.equal(page.node.querySelectorAll('.cw-day').length, 7)
  page.node.querySelector('button')!.click()
  await tick()
  assert.equal(forecasts, 1)
  assert.equal(saved.get('city').name, '南京')
  page.dispose()
  assert.ok(signal?.aborted)
  assert.equal(sidebar.childElementCount, 0)
  page = mount()
  await tick()
  assert.equal(page.node.querySelector('h1')!.textContent, '南京')
  assert.equal(forecasts, 1)
  for (const index of [0,1,0]) {
    sidebar.querySelectorAll<HTMLButtonElement>('.cw-choices button')[index]!.click()
    await tick()
  }
  assert.equal(forecasts, 3)
  now += 3600000
  fail = true
  page.node.querySelector('button')!.click()
  await tick()
  assert.match(page.node.textContent!, /获取失败/)
  fail = false
  page.node.querySelector('button')!.click()
  await tick()
  assert.match(page.node.textContent!, /23°C/)
  assert.equal(forecasts, 4)
})
