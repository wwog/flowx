/// <reference lib="dom" />
import test from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { JSDOM } from 'jsdom'
import { makeTempDir } from './helpers.ts'

// The browser kernel is a plain JS module and intentionally has no d.ts.
// @ts-expect-error -- JS module without declarations
import { boot } from '../packages/client-kernel/src/kernel.js'

const DOM_GLOBALS = ['window', 'document', 'Node', 'Element', 'HTMLElement', 'HTMLDetailsElement'] as const

function installDom(html: string): () => void {
  const dom = new JSDOM(html, { url: 'http://localhost/' })
  const saved = new Map<string, PropertyDescriptor | undefined>()
  for (const name of DOM_GLOBALS) {
    saved.set(name, Object.getOwnPropertyDescriptor(globalThis, name))
    Object.defineProperty(globalThis, name, {
      value: name === 'window' ? dom.window : (dom.window as any)[name],
      configurable: true,
      writable: true,
    })
  }
  return () => {
    for (const name of DOM_GLOBALS) {
      const descriptor = saved.get(name)
      if (descriptor) Object.defineProperty(globalThis, name, descriptor)
      else delete (globalThis as any)[name]
    }
    dom.window.close()
  }
}

test('client kernel: loads plugins in inject order, renders slots, and propagates effect cleanup', async (t) => {
  const dir = makeTempDir('client-kernel-')
  const aPath = join(dir, 'a.mjs')
  const bPath = join(dir, 'b.mjs')
  writeFileSync(
    aPath,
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
  writeFileSync(
    bPath,
    `export const inject = ['slots']
export function apply(ctx) {
  globalThis.__clientLog.push('b')
  ctx.provide('demoService', { label: 'world' })
  ctx.slots.define('side')
  ctx.slots.register('side', () => 'side text')
}
`,
  )
  const restore = installDom('<!doctype html><div id="flowx-root"></div>')
  t.after(restore)
  ;(globalThis as any).__clientLog = []

  const manifest = {
    title: 'client test',
    kernel: '/flowx/client-kernel.js',
    plugins: [
      // Listed before its provider on purpose: the kernel must wait for
      // demoService and then come back to this plugin.
      { name: 'a', url: pathToFileURL(aPath).href },
      { name: 'b', url: pathToFileURL(bPath).href },
    ],
  }
  await boot(manifest)
  assert.deepEqual((globalThis as any).__clientLog, ['b', 'a'])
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
  const dir = makeTempDir('client-missing-')
  const missingPath = join(dir, 'missing.mjs')
  writeFileSync(
    missingPath,
    `export const inject = ['servie-does-not-exist']
export function apply() {}
`,
  )
  const restore = installDom('<!doctype html><div id="flowx-root"></div>')
  t.after(restore)
  const originalError = console.error
  console.error = () => undefined
  t.after(() => {
    console.error = originalError
  })
  await assert.rejects(
    boot({
      title: 'missing service',
      kernel: '/flowx/client-kernel.js',
      plugins: [{ name: 'needy', url: pathToFileURL(missingPath).href }],
    }),
    /servie-does-not-exist|缺少服务/,
  )
  const root = document.getElementById('flowx-root')
  assert.match(root?.textContent ?? '', /flowx 启动失败|缺少服务/)
})

test('client kernel: duplicate plugin names are rejected before any module loads', async (t) => {
  const restore = installDom('<!doctype html><div id="flowx-root"></div>')
  t.after(restore)
  await assert.rejects(
    boot({
      title: 'dupes',
      kernel: '/flowx/client-kernel.js',
      plugins: [
        { name: 'same', url: 'data:text/javascript,export function apply(){}' },
        { name: 'same', url: 'data:text/javascript,export function apply(){}' },
      ],
    }),
    /duplicate client plugin "same"/,
  )
})

test('window commands are optional in a browser and available before client plugins apply', async t => {
  t.after(installDom('<div id="flowx-root"></div>'))
  assert.equal((await boot({ plugins: [] })).get('desktop'), undefined)
  const calls: unknown[] = []
  const desktop = { resize: (...args: unknown[]) => calls.push(args) }
  Object.defineProperty(window, '__FLOWX_DESKTOP__', { value: desktop })
  const file = join(makeTempDir(), 'desktop.mjs')
  writeFileSync(file, `
    export const inject = ['desktop']
    export function apply(ctx) { ctx.desktop.resize(900, 640, 'chat') }
  `)
  const kernel = await boot({ plugins: [{ name: 'desktop-test', url: pathToFileURL(file).href }] })
  assert.equal(kernel.get('desktop'), desktop)
  assert.deepEqual(calls, [[900, 640, 'chat']])
})

test('client storage orders JSON requests, scopes notifications and refreshes on reconnect', async t => {
  t.after(installDom('<div id="flowx-root"></div>'))
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'EventSource')
  Object.defineProperty(globalThis, 'EventSource', { configurable: true, value: class extends EventTarget {} })
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'EventSource', previous)
    else Reflect.deleteProperty(globalThis, 'EventSource')
  })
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
    kernel.eventSource.dispatchEvent(new MessageEvent(type, { data: JSON.stringify(data) }))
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
const moduleUrl = (source: string) => 'data:text/javascript,' + encodeURIComponent(source)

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
