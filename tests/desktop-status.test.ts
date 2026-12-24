import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { JSDOM } from 'jsdom'
import { makeTempDir, sleep, writeConfirmation } from './helpers.ts'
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

test('background panel updates the tray, only reads AI on focus and handles offline and restore', async t => {
  const h = await hostFor(t)
  const html = await (await h.url('/flowx/status')).text()
  const { window } = new JSDOM(html, { url: h.base + '/flowx/status', runScripts: 'outside-only' })
  t.after(() => window.close())
  const { document } = window
  const actions: any[] = []
  const events = new window.EventTarget()
  let reads = 0, animations = 0, reducedMotion = false
  const updated = Promise.withResolvers<Response>()
  let now = Date.now()
  t.mock.method(window.Date, 'now', () => now)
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
    async fetch(url: string, options: RequestInit) {
      reads++
      assert.equal(url, '/api/apps/quotas')
      assert.equal(options.method, 'POST')
      if (reads === 2) return Response.json([], { headers: { 'x-flowx-refreshing': '1' } })
      if (reads === 3) {
        assert.deepEqual(JSON.parse(String(options.body)), { wait: true })
        return updated.promise
      }
      return Response.json([
        { name: '<img src=x>', quota: { balance: '0', windows: [{ minutes: 300, used: 92.5 }, { minutes: 10080, used: 0 }] } },
        { name: 'Other', unavailable: true },
      ], { headers: { 'x-flowx-next-read': String(now + 30000) } })
    },
  })
  window.eval(readFileSync(new URL('../src-tauri/src/status.js', import.meta.url), 'utf8'))
  await sleep(0)
  const status = (name: string, running: number, interrupted = 0) => events.dispatchEvent(new window.MessageEvent(name, {
    data: JSON.stringify({ workflows: 4, running, waiting: 1, retry_wait: 2, interrupted }),
  }))
  status('hello', 0)
  status('status', 1)
  await sleep(0)
  assert.deepEqual(actions.at(-1), { type: 'status', workflows: 4, running: 1, waiting: 3, interrupted: 0 })
  const history = document.querySelector<HTMLButtonElement>('#history')!
  assert.ok(history.disabled)
  status('status', 1, 2)
  assert.equal(history.textContent, '2已中断')
  history.click()
  assert.deepEqual(actions.at(-1), { type: 'openInterrupted' })
  assert.equal(reads, 0)
  window.dispatchEvent(new window.Event('flowx-panel-open'))
  await sleep(0)
  assert.equal(reads, 1)
  assert.equal(animations, 1)
  assert.match(document.body.textContent!, /7\.5%/)
  assert.match(document.body.textContent!, /每周100%/)
  assert.match(document.body.textContent!, /积分 0/)
  assert.match(document.body.textContent!, /暂时无法读取/)
  assert.equal(document.querySelector('img'), null)
  window.dispatchEvent(new window.Event('flowx-panel-close'))
  assert.match(document.getElementById('providers')!.textContent!, /7\.5%/)
  reducedMotion = true
  window.dispatchEvent(new window.Event('flowx-panel-open'))
  await sleep(0)
  assert.equal(animations, 1)
  document.getElementById('refresh')!.click()
  await sleep(0)
  assert.equal(reads, 1)
  now += 30000
  const previous = document.querySelector('article')
  window.dispatchEvent(new window.Event('flowx-panel-open'))
  await sleep(180)
  assert.equal(document.querySelector('article'), previous)
  assert.equal(document.getElementById('refresh')!.getAttribute('aria-busy'), 'true')
  assert.doesNotMatch(document.body.textContent!, /正在读取|刷新中/)
  updated.resolve(Response.json([{ name: 'AI', quota: { windows: [{ minutes: 300, used: 28 }] } }]))
  await sleep(0)
  assert.match(document.body.textContent!, /72%/)
  assert.equal(document.getElementById('refresh')!.hasAttribute('aria-busy'), false)
  events.dispatchEvent(new window.Event('bindings-changed'))
  assert.equal(document.getElementById('providers')!.textContent, '')
  window.dispatchEvent(new window.Event('flowx-panel-open'))
  await sleep(0)
  assert.equal(reads, 4)
  events.dispatchEvent(new window.Event('error'))
  assert.ok(history.disabled)
  assert.equal(document.getElementById('running')!.textContent, '—')
  status('hello', 0)
  assert.equal(document.getElementById('health')!.textContent, '主机在线')
  window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape' }))
  document.getElementById('open')!.click()
  await sleep(0)
  assert.deepEqual(actions.slice(-4).map(a => a.type), ['offline', 'status', 'hide', 'open'])
})

test('tray refreshes at each subscription deadline only while expanded, including after a late response', async t => {
  const { window } = new JSDOM('', { url: 'http://localhost/flowx/status', runScripts: 'outside-only' })
  t.after(() => window.close())
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() })
  t.mock.method(window.Date, 'now', () => Date.now())
  const late = Promise.withResolvers<Response>()
  let reads = 0
  const result = () => Response.json([{ name: 'AI', quota: { windows: [{ used: reads }] } }],
    { headers: { 'x-flowx-next-read': String(Date.now() + 30_000) } })
  Object.assign(window, {
    EventSource: window.EventTarget,
    async fetch() { return ++reads === 3 ? late.promise : result() },
  })
  const flush = () => new Promise(resolve => setImmediate(resolve))
  const panel = (action: string) => window.dispatchEvent(new window.Event('flowx-panel-' + action))
  window.eval(readFileSync(new URL('../src-tauri/src/status.js', import.meta.url), 'utf8'))
  await flush()
  panel('open')
  await flush()
  panel('close')
  t.mock.timers.tick(25_000)
  panel('open')
  t.mock.timers.tick(4999)
  assert.equal(reads, 1)
  t.mock.timers.tick(1)
  await flush()
  assert.match(window.document.body.textContent!, /98%/)
  t.mock.timers.tick(30_000)
  assert.equal(reads, 3)
  assert.match(window.document.body.textContent!, /98%/)
  panel('close')
  late.resolve(result())
  await flush()
  t.mock.timers.tick(90_000)
  assert.equal(reads, 3)
  panel('open')
  await flush()
  assert.equal(reads, 4)
  panel('close')
  t.mock.timers.tick(60_000)
  assert.equal(reads, 4)
})

test('details and panel coalesce, throttle retries and show the previous snapshot while refreshing', async t => {
  const h = await hostFor(t, { enabledPlugins: ['flowx-server', 'flowx-apps'] })
  const post = { method: 'POST', headers: { 'x-flowx-apps': '1' } }
  const details = (wait = false) => h.url('/api/apps/test/details', { ...post, body: { wait } })
  const panel = (wait = false) => h.url('/api/apps/quotas', { ...post, body: { wait } })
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
  const [first, summary] = await Promise.all([details(), panel()])
  assert.deepEqual(await first.json(), { value: 1, private: true })
  assert.equal(first.headers.get('x-flowx-updated-at'), String(now))
  assert.deepEqual(await summary.json(), [{ id: 'test', name: 'Test', quota: { windows: [{ used: 1 }] } }])
  now += 29999
  await Promise.all([details(true), panel(true)])
  assert.equal(reads, 1)
  now++
  const cached = await panel()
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
  assert.equal((await (await panel()).json())[0].stale, true)
  assert.equal(reads, 3)
  now += 30000
  assert.equal((await (await panel(true)).json())[0].quota.windows[0].used, 4)
})
