import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { JSDOM } from 'jsdom'

test('weather page registers, searches, persists a city, retries and cancels on disposal', async t => {
  const base = new URL('../examples/external-plugins/flowx-city-weather/', import.meta.url)
  const manifest = JSON.parse(await readFile(new URL('plugin.json', base), 'utf8'))
  assert.deepEqual(manifest, { name: 'flowx-city-weather', version: '0.1.0', client: './client.js' })
  const plugin = await import(new URL(manifest.client, base).href)
  assert.deepEqual(plugin.inject, ['slots', 'shell'])
  const { window } = new JSDOM('<aside></aside>', { url: 'https://example.org' })
  const { document, localStorage } = window
  const sidebar = document.querySelector('aside')!
  Object.assign(globalThis, { document, localStorage })
  t.after(() => {
    Reflect.deleteProperty(globalThis, 'document')
    Reflect.deleteProperty(globalThis, 'localStorage')
    window.close()
  })
  let fail = false
  let signal: AbortSignal | undefined
  const requests: URL[] = []
  const days = Array.from({ length: 7 }, (_, i) => '2026-06-0' + (i + 1))
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    requests.push(new URL(url))
    signal = options.signal!
    if (fail) throw new Error('offline')
    if (url.includes('/search')) return Response.json({ results: [
      { name: '南京', country: '中国', latitude: 32, longitude: 118 },
    ] })
    return Response.json({
      current: { time: days[0] + 'T12:00', temperature_2m: 23, weather_code: 1 },
      daily: { time: days, temperature_2m_min: [12], temperature_2m_max: [25], weather_code: [1] },
    })
  })
  let mount!: () => { node: HTMLElement, dispose(): void }
  plugin.apply({ shell: { registerPage(meta: {label: string, sidebar: boolean}, view: Function) {
    assert.equal(meta.label, '天气')
    assert.equal(meta.sidebar, true)
    mount = () => view({ sidebar, closeSidebar() {} })
  } } })
  const tick = () => new Promise(resolve => setImmediate(resolve))
  let page = mount()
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
  page.dispose()
  assert.ok(signal?.aborted)
  assert.equal(sidebar.childElementCount, 0)
  fail = true
  page = mount()
  await tick()
  assert.equal(page.node.querySelector('h1')!.textContent, '南京')
  assert.match(page.node.textContent!, /获取失败/)
  fail = false
  page.node.querySelector('button')!.click()
  await tick()
  assert.match(page.node.textContent!, /23°C/)
  sidebar.querySelector<HTMLButtonElement>('.cw-choices button')!.click()
  assert.equal(page.node.querySelector('h1')!.textContent, '北京')
  page.dispose()
  assert.ok(signal?.aborted)
})
