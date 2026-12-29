import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { JSDOM } from 'jsdom'
import { makeTempDir, writeConfirmation } from './helpers.ts'
import { hostFor, openSse } from './host-helpers.ts'

const testIcon = new URL('../packages/client-modules/src/favicon.png', import.meta.url)

test('status SSE snapshots count live runs, waits and definition changes without exposing run data', async t => {
  const workflowDir = makeTempDir('status-')
  writeConfirmation(workflowDir)
  const h = await hostFor(t, { workflowDir })
  const { workflows, definitions } = h.host.ctx
  const stream = await openSse(h.base + '/api/status/events')
  try {
    const next = async (name = 'status') => (await stream.waitForEvent(e => e.event === name, name)).data
    const idle = { workflows: 1, running: 0, waiting: 0, interrupted: 0, retry_wait: 0 }
    assert.deepEqual(await next('hello'), idle)
    h.host.ctx.emit('flowx/client-invalidate', 'device-link')
    assert.deepEqual(await next('device-link'), {}, 'the status stream never contains pairing information')
    const { runId } = await workflows.start('confirmation', { question: 'private' })
    assert.deepEqual(await next(), { ...idle, running: 1 })
    assert.deepEqual(await next(), { ...idle, waiting: 1 })
    const clone = definitions.cloneGraph('confirmation')
    assert.deepEqual(await next(), { ...idle, waiting: 1, workflows: 2 })
    definitions.deleteGraph(clone.id)
    assert.deepEqual(await next(), { ...idle, waiting: 1 })
    await workflows.cancel(runId)
    assert.deepEqual(await next(), idle)
  } finally { await stream.close() }
})

test('quota providers are isolated and a replaced binding cannot publish stale data', async t => {
  const h = await hostFor(t, { enabledPlugins: ['flowx-server', 'flowx-apps'] })
  const post = { method: 'POST', headers: { 'x-flowx-apps': '1' } }
  const started = Promise.withResolvers<void>()
  const finish = Promise.withResolvers<void>()
  h.host.ctx.plugin({ name: 'test-ai', inject: ['apps'], apply(ctx) {
    const base = { category: 'AI', description: '', view: 'ai', icon: testIcon, async local() {} }
    ctx.apps.register({ ...base, id: 'slow', name: 'Slow', async aiSubscription() {
      started.resolve()
      await finish.promise
      return { quota: { plan: 'old', windows: [] } }
    } })
    ctx.apps.register({ ...base, id: 'down', name: 'Down', async aiSubscription() { throw new Error('private') } })
    ctx.apps.register({ ...base, id: 'other', name: 'Other', async aiSubscription() {
      return { quota: { email: 'private', balance: '10', windows: [{ used: 101, account: 'private' }] } }
    } })
  } })
  for (const id of ['slow', 'down', 'other']) assert.ok((await h.url('/api/apps/' + id + '/connect', post)).ok)
  assert.equal((await h.url('/api/apps/quotas', { method: 'POST' })).status, 403)
  const request = h.url('/api/apps/quotas', post)
  await started.promise
  for (const action of ['disconnect', 'connect']) assert.ok((await h.url('/api/apps/slow/' + action, post)).ok)
  finish.resolve()
  assert.deepEqual(await (await request).json(), [
    { id: 'down', name: 'Down', unavailable: true },
    { id: 'other', name: 'Other', quota: { balance: '10', windows: [{ used: 100 }] } },
  ])
})

const statusScript = readFileSync(new URL('../src-tauri/src/status.js', import.meta.url), 'utf8')
  .replace('__FLOWX_SERVER_KEY__', 'fixture')
const flush = () => new Promise(resolve => setImmediate(resolve))

test('the tray keeps workflow status and history while the online section collapses without devices', async t => {
  const h = await hostFor(t)
  const html = await (await h.url('/flowx/status')).text()
  const { window } = new JSDOM(html, { url: h.base + '/flowx/status', runScripts: 'outside-only' })
  t.after(() => window.close())
  const { document } = window
  const actions: any[] = []
  const events = new window.EventTarget()
  const paths: string[] = []
  let animations = 0, reducedMotion = false
  Object.assign(window.HTMLElement.prototype, { animate() { animations++ } })
  Object.assign(window, {
    matchMedia: () => ({ matches: reducedMotion }),
    EventSource: class {
      constructor(url: string) {
        assert.equal(url, '/api/status/events')
        return events
      }
    },
    __TAURI_INTERNALS__: { async invoke(command: string, { action }: any) {
      assert.equal(command, 'status_action')
      actions.push(JSON.parse(JSON.stringify(action)))
    } },
    async fetch(url: string) {
      paths.push(url)
      return new Response(null, { status: 404 })
    },
  })
  window.eval(statusScript.replace('__FLOWX_ORIGIN__', h.base))
  await flush()
  const status = (name: string, running: number, interrupted = 0) => events.dispatchEvent(new window.MessageEvent(name, {
    data: JSON.stringify({ workflows: 4, running, waiting: 1, retry_wait: 2, interrupted }),
  }))
  status('hello', 0)
  status('status', 1)
  assert.deepEqual(actions.at(-1), { type: 'status', workflows: 4, running: 1, waiting: 3, interrupted: 0 })
  const history = document.querySelector<HTMLButtonElement>('#history')!
  const hint = document.querySelector<HTMLElement>('[role=tooltip]')!
  assert.equal(document.querySelector('[title]'), null)
  assert.equal(history.getAttribute('aria-describedby'), hint.id)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const hover = () => history.dispatchEvent(new window.PointerEvent('pointerenter', { pointerType: 'mouse' }))
  assert.ok(history.disabled)
  hover()
  t.mock.timers.tick(240)
  assert.equal(hint.hidden, true)
  status('status', 1, 2)
  hover()
  t.mock.timers.tick(240)
  assert.equal(hint.hidden, false)
  assert.equal(hint.textContent, '查看所有工作流的中断记录')
  window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape' }))
  assert.equal(hint.hidden, true)
  assert.equal(actions.at(-1).type, 'status')
  assert.equal(history.textContent, '2已中断')
  assert.equal(window.getComputedStyle(history).cursor, 'default')
  assert.doesNotMatch(window.getComputedStyle(history.querySelector('span')!).textDecoration, /underline/)
  history.click()
  assert.deepEqual(actions.at(-1), { type: 'openInterrupted' })
  assert.deepEqual(paths, [])
  window.dispatchEvent(new window.Event('flowx-panel-open'))
  await flush()
  assert.deepEqual(paths, ['/api/device-link/devices'])
  assert.equal(animations, 1)
  assert.doesNotMatch(document.body.textContent!, /订阅|刷新|打开 Flowx/)
  assert.equal(document.querySelector('#providers, #open, #refresh'), null)
  assert.ok(document.getElementById('members')!.hidden)
  window.dispatchEvent(new window.Event('flowx-panel-close'))
  reducedMotion = true
  window.dispatchEvent(new window.Event('flowx-panel-open'))
  await flush()
  assert.equal(animations, 1)
  events.dispatchEvent(new window.Event('error'))
  assert.ok(history.disabled)
  assert.equal(document.getElementById('running')!.textContent, '—')
  status('hello', 0)
  assert.equal(document.getElementById('health')!.textContent, '主机在线')
  window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape' }))
  assert.deepEqual(actions.slice(-3).map(a => a.type), ['offline', 'status', 'hide'])
})

test('tray shows only online peers, follows pairing and heartbeat changes and ignores late replies after closing', async t => {
  const { window } = new JSDOM('', { url: 'http://localhost/flowx/status', runScripts: 'outside-only' })
  t.after(() => window.close())
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const events = new window.EventTarget()
  const heights: number[] = []
  const navigation: unknown[] = []
  const requests: { path: string; options: RequestInit }[] = []
  const late = Promise.withResolvers<Response>()
  const phone = { id: 'a', name: 'iPhone · Safari', mode: 'lan', online: true }
  const mac = { id: 'b', name: '<img src=x>', mode: 'remote', online: false }
  let devices: typeof phone[] = []
  const { document } = window
  Object.assign(window, {
    innerHeight: 128,
    EventSource: class { constructor() { return events } },
    __TAURI_INTERNALS__: { async invoke(_: string, { action }: any) {
      if (action.type === 'resize') heights.push(action.height)
      else navigation.push(JSON.parse(JSON.stringify(action)))
    } },
    async fetch(path: string, options: RequestInit) {
      requests.push({ path, options })
      return requests.length === 6 ? late.promise : Response.json(devices)
    },
  })
  Object.defineProperty(window.HTMLElement.prototype, 'offsetHeight', { get() {
    const count = document.querySelectorAll('li').length
    return count ? 164 + 30 * Math.min(count, 5) : 128
  } })
  const panel = (action: string) => window.dispatchEvent(new window.Event('flowx-panel-' + action))
  const changed = () => events.dispatchEvent(new window.Event('device-link'))
  window.eval(statusScript.replace('__FLOWX_ORIGIN__', 'http://localhost'))
  await flush()
  const section = document.getElementById('members')!
  const list = section.querySelector('ul')!
  changed()
  assert.equal(requests.length, 0)
  panel('open')
  await flush()
  t.mock.timers.tick(10_000)
  assert.equal(requests.length, 1, 'no periodic reads before a pairing exists')
  assert.ok(section.hidden)
  devices = [phone, mac]
  changed()
  await flush()
  assert.equal(section.hidden, false)
  assert.equal(list.textContent, 'iPhone · Safari局域网')
  assert.equal(document.getElementById('count')!.textContent, '1 台在线')
  const first = list.firstChild
  const button = list.querySelector('button')!
  assert.match(button.getAttribute('aria-label')!, /iPhone.*局域网.*打开互联/)
  button.focus()
  list.scrollTop = 20
  devices = [phone, { ...mac, online: true }]
  t.mock.timers.tick(1999)
  assert.equal(requests.length, 2)
  t.mock.timers.tick(1)
  await flush()
  assert.equal(list.firstChild, first)
  assert.equal(document.activeElement, button)
  assert.equal(list.scrollTop, 20)
  assert.equal(list.lastChild!.textContent, '<img src=x>远程')
  assert.equal(document.querySelector('img'), null)
  assert.equal(document.getElementById('count')!.textContent, '2 台在线')
  list.querySelector('b')!.click()
  list.querySelector<HTMLElement>('li:last-child small')!.click()
  assert.deepEqual(navigation, [{ type: 'openDeviceLink', id: phone.id }, { type: 'openDeviceLink', id: mac.id }])
  devices = [mac]
  t.mock.timers.tick(2000)
  await flush()
  assert.ok(section.hidden)
  assert.equal(list.childElementCount, 0)
  assert.equal(list.querySelector('button'), null)
  devices = [phone]
  t.mock.timers.tick(2000)
  await flush()
  assert.equal(section.hidden, false, 'an offline peer can reconnect without re-pairing')
  assert.deepEqual(heights, [194, 224, 128, 194])
  changed()
  panel('close')
  assert.ok(requests[5].options.signal?.aborted)
  devices = []
  panel('open')
  await flush()
  late.resolve(Response.json([phone]))
  await flush()
  assert.ok(section.hidden)
  t.mock.timers.tick(20_000)
  assert.equal(requests.length, 7)
  devices = [phone]
  changed()
  await flush()
  events.dispatchEvent(new window.Event('error'))
  assert.ok(section.hidden)
  t.mock.timers.tick(4000)
  assert.equal(requests.length, 8)
  for (const { path, options } of requests) {
    assert.equal(path, '/api/device-link/devices')
    assert.equal(options.redirect, 'error')
    assert.equal(new Headers(options.headers).get('x-flowx-desktop'), 'fixture')
  }
})

test('details and quota summaries coalesce, throttle retries and show the previous snapshot while refreshing', async t => {
  const h = await hostFor(t, { enabledPlugins: ['flowx-server', 'flowx-apps'] })
  const post = { method: 'POST', headers: { 'x-flowx-apps': '1' } }
  const details = (wait = false) => h.url('/api/apps/test/details', { ...post, body: { wait } })
  const quotas = (wait = false) => h.url('/api/apps/quotas', { ...post, body: { wait } })
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  let reads = 0
  const second = Promise.withResolvers<void>()
  h.host.ctx.plugin({ name: 'quota-test', inject: ['apps'], apply(ctx) {
    ctx.apps.register({ id: 'test', name: 'Test', category: 'AI', description: '', view: 'test',
      icon: testIcon, async local() {},
      async aiSubscription() {
        const value = ++reads
        if (value === 2) await second.promise
        if (value === 3) throw new Error('offline')
        return { quota: { windows: [{ used: value }] }, details: { value, private: true } }
      },
    })
  } })
  await h.url('/api/apps/test/connect', post)
  const [first, summary] = await Promise.all([details(), quotas()])
  assert.deepEqual(await first.json(), { value: 1, private: true })
  assert.equal(first.headers.get('x-flowx-updated-at'), String(now))
  assert.deepEqual(await summary.json(), [{ id: 'test', name: 'Test', quota: { windows: [{ used: 1 }] } }])
  now += 29999
  await Promise.all([details(true), quotas(true)])
  assert.equal(reads, 1)
  now++
  const cached = await quotas()
  assert.equal(cached.headers.get('x-flowx-refreshing'), '1')
  assert.equal((await cached.json())[0].quota.windows[0].used, 1)
  assert.equal((await (await details()).json()).value, 1)
  assert.equal(reads, 2)
  second.resolve()
  assert.equal((await (await details(true)).json()).value, 2)
  assert.equal(reads, 2)
  now += 30000
  const failed = await details(true)
  assert.equal(failed.headers.get('x-flowx-stale'), '1')
  assert.equal((await failed.json()).value, 2)
  assert.equal((await (await quotas()).json())[0].stale, true)
  assert.equal(reads, 3)
  now += 30000
  assert.equal((await (await quotas(true)).json())[0].quota.windows[0].used, 4)
})
