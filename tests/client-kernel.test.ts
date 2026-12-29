/// <reference lib="dom" />
import test from 'node:test'
import assert from 'node:assert/strict'
import { boot, installDom, mockEventSource, moduleUrl } from './dom.ts'

test('client kernel: loads plugins in inject order, renders slots, and propagates effect cleanup', async (t) => {
  const a = moduleUrl(
    `export const inject = ['slots', 'demoService']
export function apply(ctx) {
  globalThis.__clientLog = (globalThis.__clientLog || [])
  globalThis.__clientLog.push('a')
  ctx.slots.define('main')
  ctx.slots.register('main', () => {
    const element = document.createElement('div')
    element.textContent = 'hello ' + ctx.demoService.label
    return element
  })
  ctx.effect(() => () => { globalThis.__clientLog.push('a-cleanup') })
}
`,
  )
  const b = moduleUrl(
    `export const inject = ['slots']
export function apply(ctx) {
  globalThis.__clientLog.push('b')
  ctx.on('client-ready', () => globalThis.__clientLog.push('ready'))
  ctx.provide('demoService', { label: 'world' })
  ctx.slots.define('side')
  ctx.slots.register('side', () => 'side text')
}
`,
  )
  const restore = installDom()
  t.after(restore)
  ;(globalThis as any).__clientLog = []

  const manifest = {
    title: 'client test',
    kernel: '/flowx/client-kernel.js',
    plugins: [
      // Listed before its provider on purpose: the kernel must wait for
      // demoService and then come back to this plugin.
      { name: 'a', url: a },
      { name: 'b', url: b },
    ],
  }
  await boot(manifest)
  assert.deepEqual((globalThis as any).__clientLog, ['b', 'a', 'ready'])
  const kernel = (globalThis as any).window.__FLOWX_CLIENT__
  assert.ok(kernel, 'boot exposes the client kernel on window')
  const slots = kernel.get('slots')
  assert.deepEqual([...slots.names()].sort(), ['main', 'side'])

  const main = document.createElement('div')
  slots.renderInto(main, 'main')
  assert.equal(main.textContent, 'hello world')
  const side = document.createElement('div')
  slots.renderInto(side, 'side')
  assert.equal(side.textContent, 'side text')

  // A context created directly exercises ctx.effect() and slot registration
  // ownership: disposing the context removes its slot view and runs cleanups.
  const ctx = kernel.createContext('manual')
  kernel.currentContext = ctx
  let disposed = false
  ctx.effect(() => () => {
    disposed = true
  })
  ctx.effect(() => {
    slots.register('main', () => 'extra')
  })
  kernel.currentContext = undefined
  const beforeDispose = document.createElement('div')
  slots.renderInto(beforeDispose, 'main')
  assert.match(beforeDispose.textContent ?? '', /extra/)
  ctx.dispose()
  assert.equal(disposed, true)
  const afterDispose = document.createElement('div')
  slots.renderInto(afterDispose, 'main')
  assert.equal(afterDispose.textContent, 'hello world')
})

test('client kernel: a plugin waiting for a missing service fails with a readable fatal message', async (t) => {
  t.after(installDom())
  const url = moduleUrl("export const inject = ['missing']; export function apply() {}")
  await assert.rejects(boot({ plugins: [{ name: 'needy', url }] }), /missing/)
  assert.match(document.getElementById('flowx-root')!.textContent, /缺少服务/)
})

test('client kernel: duplicate plugin names are rejected before any module loads', async t => {
  t.after(installDom())
  const plugin = { name: 'same', url: moduleUrl('throw new Error("should never load")') }
  await assert.rejects(boot({ plugins: [plugin, plugin] }), /duplicate client plugin "same"/)
})

test('window commands are optional in a browser and available before client plugins apply', async t => {
  t.after(installDom())
  assert.equal((await boot({ plugins: [] })).get('desktop'), undefined)
  const calls: unknown[] = []
  const desktop = { resize: (...args: unknown[]) => calls.push(args) }
  Object.defineProperty(window, '__FLOWX_DESKTOP__', { value: desktop })
  const url = moduleUrl(`
    export const inject = ['desktop']
    export function apply(ctx) { ctx.desktop.resize(900, 640, 'chat') }
  `)
  const kernel = await boot({ plugins: [{ name: 'desktop-test', url }] })
  assert.equal(kernel.get('desktop'), desktop)
  assert.deepEqual(calls, [[900, 640, 'chat']])
})

test('client storage orders JSON requests, scopes notifications and refreshes on reconnect', async t => {
  t.after(installDom())
  mockEventSource(t)
  const kernel = await boot({ plugins: [], events: '/flowx/client-events' })
  const context = kernel.createContext('demo')
  const { storage } = context
  let unblock!: () => void
  const blocked = new Promise<void>(resolve => { unblock = resolve })
  const requests: string[] = []
  const values = new Map()
  t.mock.method(globalThis, 'fetch', async (path: string, init: RequestInit) => {
    const url = new URL(path, 'http://localhost')
    assert.equal(url.pathname, '/flowx/storage/demo')
    requests.push(init.method!)
    const key = url.searchParams.get('key')
    if (requests.length === 1) await blocked
    if (key === 'fail') return Response.json({ error: { message: 'test error' } }, { status: 400 })
    if (init.method === 'PUT') values.set(key, JSON.parse(String(init.body)).value)
    if (init.method === 'DELETE') values.delete(key)
    return Response.json(key ? { value: values.get(key) } : { entries: [...values] })
  })
  const key = '偏好/?&'
  const first = storage.set(key, 1)
  const data = { value: 2 }
  const second = storage.set(key, data)
  data.value = 3
  assert.deepEqual(requests, ['PUT'])
  unblock()
  assert.deepEqual(await storage.get(key), { value: 2 })
  await Promise.all([first, second])
  await assert.rejects(storage.get('fail'), /test error/)
  assert.deepEqual(await storage.entries(), [[key, { value: 2 }]])
  await storage.delete(key)
  assert.equal(await storage.get(key), undefined)

  const changed: Array<string | undefined> = []
  const off = storage.onChange((key?: string) => changed.push(key))
  const emit = (type: string, data: unknown) =>
    kernel.eventSource.emit(type, data)
  emit('storage', { plugin: 'other', key })
  emit('storage', { plugin: 'demo', key })
  emit('hello', { plugins: [], preferences: { theme: 'dark' } })
  assert.equal(context.manifest.preferences.theme, 'dark')
  off()
  emit('storage', { plugin: 'demo', key })
  assert.deepEqual(changed, [key, undefined])
  context.dispose()
})

const covered = '<html data-flowx-opening><body><div id="flowx-splash"></div><div id="flowx-root" inert></div></body></html>'

test('the cover is independent of shell mounting, survives root replacement and only plays once', async t => {
  t.after(installDom(covered))
  const started = Promise.withResolvers<void>()
  const finished = Promise.withResolvers<void>()
  Object.assign(window, { started, finished })
  const splash = { value: 'night', url: moduleUrl(`
    export function play({ container, signal, value }) {
      container.textContent += value
      signal.onabort = () => container.textContent = 'disposed'
      window.started.resolve()
      return window.finished.promise
    }
  `) }
  const plugin = { name: 'view', url: moduleUrl('export function apply(ctx) { ctx.root.replaceChildren("ready") }') }
  const kernel = await boot({ splash, plugins: [plugin] })
  await started.promise
  const cover = document.getElementById('flowx-splash')!
  const root = document.getElementById('flowx-root')!
  assert.equal(cover.textContent, 'night')
  assert.equal(root.textContent, 'ready')
  assert.ok(root.hasAttribute('inert'))
  await kernel.updateModules([{ ...plugin, rev: '2' }])
  assert.equal(cover.textContent, 'night')
  finished.resolve()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(cover.textContent, 'disposed')
  assert.equal(cover.isConnected, false)
  assert.equal(root.hasAttribute('inert'), false)
  assert.equal(document.documentElement.hasAttribute('data-flowx-opening'), false)
})

test('skipping a splash waits for the rest of the page to mount', async t => {
  t.after(installDom(covered))
  const pending = Promise.withResolvers<void>()
  Object.assign(window, { pending })
  const kernel = boot({
    splash: { url: moduleUrl('export function play() { return new Promise(() => {}) }') },
    plugins: [{ name: 'slow', url: moduleUrl('export function apply() { return window.pending.promise }') }],
  })
  const event = new window.KeyboardEvent('keydown', { key: 'Escape', cancelable: true })
  window.dispatchEvent(event)
  assert.ok(event.defaultPrevented)
  assert.ok(document.getElementById('flowx-splash'))
  pending.resolve()
  await kernel
  assert.equal(document.getElementById('flowx-splash'), null)
})

test('a broken opening cannot block the shell or hide a fatal startup error', async t => {
  t.after(installDom(covered))
  const warned = Promise.withResolvers<void>()
  t.mock.method(console, 'warn', () => warned.resolve())
  const kernel = await boot({ splash: { url: moduleUrl('throw new Error("broken opening")') }, plugins: [] })
  await warned.promise
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(document.getElementById('flowx-splash'), null)
  assert.ok(!kernel.root.hasAttribute('inert'))
  document.body.innerHTML = covered
  await assert.rejects(boot({
    splash: { url: moduleUrl('export function play() { return new Promise(() => {}) }') },
    plugins: [{ name: 'invalid', url: moduleUrl('export const inject = []') }],
  }), /does not export apply/)
  assert.equal(document.getElementById('flowx-splash'), null)
  assert.ok(document.querySelector('#flowx-root:not([inert]) .flowx-error'))
})

test('startup failure disposes earlier plugins in reverse order and removes their services', async t => {
  t.after(installDom())
  const disposed: string[] = []
  Object.assign(window, { disposed })
  const plugin = (name: string) => ({ name, url: moduleUrl(`
    export function apply(ctx) {
      ctx.provide(ctx.pluginName, true)
      ctx.effect(() => () => window.disposed.push(ctx.pluginName))
      if (ctx.pluginName === 'bad') throw Error('failed startup')
    }
  `) })
  await assert.rejects(boot({ plugins: ['first', 'second', 'bad', 'last'].map(plugin) }), /failed startup/)
  assert.deepEqual(disposed, ['bad', 'second', 'first'])
  const kernel = (window as any).__FLOWX_CLIENT__
  assert.equal(kernel.plugins.size, 0)
  assert.equal(kernel.get('first'), undefined)
})

test('rendering one slot into two containers gives each mount its own cleanup', async t => {
  t.after(installDom())
  const disposed: string[] = []
  Object.assign(window, { disposed })
  const kernel = await boot({ plugins: [{ name: 'multi', url: moduleUrl(`
    export function apply(ctx) {
      ctx.slots.define('page')
      ctx.slots.register('page', label => ({ node: label, dispose: () => window.disposed.push(label) }))
    }
  `) }] })
  const left = document.createElement('div')
  const right = document.createElement('div')
  kernel.slots.renderInto(left, 'page', 'left')
  kernel.slots.renderInto(right, 'page', 'right')
  kernel.slots.renderInto(left, 'page', 'next')
  assert.deepEqual(disposed, ['left'])
  assert.equal(right.textContent, 'right')
  await kernel.updateModules([])
  assert.deepEqual(disposed, ['left', 'right', 'next'])
  kernel.slots.renderInto(right, 'page')
  assert.equal(disposed.length, 3)
})

test('an unloaded view cannot register new services, effects or event listeners', async t => {
  t.after(installDom())
  const kernel = await boot({ plugins: [{ name: 'old', url: moduleUrl('export function apply() {}') }] })
  const { context } = kernel.plugins.get('old')
  let calls = 0
  const tick = () => { calls++ }
  const off = context.on('tick', tick)
  off()
  const replacement = kernel.createContext('next')
  replacement.on('tick', tick)
  await kernel.updateModules([])
  kernel.emit('tick')
  assert.equal(calls, 1)
  assert.throws(() => context.provide('late', true), /inactive/)
  assert.throws(() => context.effect(tick), /inactive/)
  assert.throws(() => context.on('tick', tick), /inactive/)
  assert.throws(() => context.storage.onChange(tick), /inactive/)
  assert.equal(replacement.get('late'), undefined)
  replacement.dispose()
  kernel.emit('tick')
  assert.equal(calls, 1)
})

test('polling listeners receive named events and continue with the subscription id until closed', async t => {
  t.after(installDom())
  const calls: Array<string | null> = []
  const batch = Promise.withResolvers<Response>()
  const stop = Promise.withResolvers<void>()
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    calls.push(new Headers(init.headers).get('x-flowx-events'))
    if (calls.length === 1) return batch.promise
    init.signal!.addEventListener('abort', () => stop.resolve())
    return new Promise(() => {})
  })
  const kernel = await boot({ plugins: [], pollEvents: true, events: '/flowx/client-events' })
  const updated = Promise.withResolvers<string>()
  kernel.on('invalidate', updated.resolve)
  batch.resolve(Response.json({ id: 'subscription', events: [['invalidate', '{"key":"example"}']] }))
  assert.equal(await updated.promise, 'example')
  assert.deepEqual(calls, [null, 'subscription'])
  kernel.eventSource.close()
  await stop.promise
})

test('a stalled remote event poll times out and reconnects from a fresh snapshot', async t => {
  t.after(installDom())
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const calls: Array<string | null> = []
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    calls.push(new Headers(init.headers).get('x-flowx-events'))
    if (calls.length === 1) return Response.json({ id: 'old', events: [] })
    if (calls.length === 2) return new Promise<Response>((_, reject) => {
      init.signal!.addEventListener('abort', () => reject(init.signal!.reason))
    })
    return Response.json({ id: 'new', events: [['hello', '{"key":"fresh"}']] })
  })
  const kernel = await boot({ plugins: [], pollEvents: true, events: '/flowx/client-events' })
  t.after(() => kernel.eventSource.close())
  let refreshed
  kernel.on('invalidate', (key: string) => { refreshed = key; kernel.eventSource.close() })
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(calls, [null, 'old'])
  t.mock.timers.tick(30_000)
  await new Promise(resolve => setImmediate(resolve))
  t.mock.timers.tick(2_000)
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(calls, [null, 'old', null])
  assert.equal(refreshed, 'fresh')
})
