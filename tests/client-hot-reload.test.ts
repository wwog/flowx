/// <reference lib="dom" />
import test from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { JSDOM } from 'jsdom'
import { makeTempDir, sleep } from './helpers.ts'

// The browser kernel is a plain JS module and intentionally has no d.ts.
// @ts-expect-error -- JS module without declarations
import { boot } from '../packages/client-kernel/src/kernel.js'

const DOM_GLOBALS = [
  'window',
  'document',
  'Node',
  'Element',
  'HTMLElement',
  'HTMLDetailsElement',
] as const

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

function fileUrl(path: string): string {
  return pathToFileURL(path).href
}

async function waitFor<T>(
  probe: () => T | undefined | false | null,
  label: string,
  timeoutMs = 4000,
): Promise<T> {
  const started = Date.now()
  for (;;) {
    const value = probe()
    if (value) return value
    if (Date.now() - started > timeoutMs) throw new Error(`timed out waiting for ${label}`)
    await sleep(10)
  }
}

test('client kernel: hot reload cascades to service consumers and keeps unrelated plugins', async (t) => {
  const dir = makeTempDir('client-hot-service-')
  const shellPath = join(dir, 'shell.mjs')
  const providerPath = join(dir, 'provider.mjs')
  const consumerPath = join(dir, 'consumer.mjs')
  const otherPath = join(dir, 'other.mjs')
  writeFileSync(
    shellPath,
    `export const inject = ['slots']
export function apply(ctx) {
  ctx.slots.define('main')
  ctx.slots.define('side')
}
`,
  )
  writeFileSync(
    providerPath,
    `export function apply(ctx) {
  globalThis.__hotLog.push('provider-v1')
  ctx.provide('demoService', { label: 'v1' })
}
`,
  )
  writeFileSync(
    consumerPath,
    `export const inject = ['slots', 'demoService']
export function apply(ctx) {
  globalThis.__hotLog.push('consumer')
  ctx.slots.register('main', () => 'consumer:' + ctx.demoService.label)
}
`,
  )
  writeFileSync(
    otherPath,
    `export const inject = ['slots']
export function apply(ctx) {
  globalThis.__hotLog.push('other')
  ctx.slots.register('side', () => 'other')
}
`,
  )
  const restore = installDom('<!doctype html><div id="flowx-root"></div>')
  ;(globalThis as any).__hotLog = []
  t.after(restore)

  const entries = [
    { name: 'shell', url: fileUrl(shellPath) },
    { name: 'provider', url: fileUrl(providerPath), rev: '1' },
    { name: 'consumer', url: fileUrl(consumerPath), rev: '1' },
    { name: 'other', url: fileUrl(otherPath), rev: '1' },
  ]
  const kernel = await boot({ title: 'hot service', kernel: '', events: '', plugins: entries })
  const slots = kernel.get('slots')
  const main = document.createElement('div')
  slots.renderInto(main, 'main')
  assert.equal(main.textContent, 'consumer:v1')
  assert.deepEqual((globalThis as any).__hotLog, ['provider-v1', 'consumer', 'other'])

  writeFileSync(
    providerPath,
    `export function apply(ctx) {
  globalThis.__hotLog.push('provider-v2')
  ctx.provide('demoService', { label: 'v2' })
}
`,
  )
  await kernel.updateModules([
    entries[0],
    { ...entries[1], rev: '2' },
    entries[2],
    entries[3],
  ])

  assert.equal(kernel.get('demoService').label, 'v2')
  slots.renderInto(main, 'main')
  assert.equal(main.textContent, 'consumer:v2')
  const log = (globalThis as any).__hotLog as string[]
  assert.equal(log.filter((item) => item === 'other').length, 1)
  assert.equal(log.filter((item) => item === 'consumer').length, 2)
  assert.equal(log.filter((item) => item === 'provider-v1').length, 1)
  assert.equal(log.filter((item) => item === 'provider-v2').length, 1)
  const side = document.createElement('div')
  slots.renderInto(side, 'side')
  assert.equal(side.textContent, 'other')
})

test('client kernel: hot reload cascades when a slot owner is replaced', async (t) => {
  const dir = makeTempDir('client-hot-slot-')
  const ownerPath = join(dir, 'owner.mjs')
  const viewerPath = join(dir, 'viewer.mjs')
  const otherPath = join(dir, 'other.mjs')
  writeFileSync(
    ownerPath,
    `export const inject = ['slots']
export function apply(ctx) {
  globalThis.__hotLog.push('owner-v1')
  ctx.slots.define('main')
}
`,
  )
  writeFileSync(
    viewerPath,
    `export const inject = ['slots']
export function apply(ctx) {
  globalThis.__hotLog.push('viewer')
  ctx.slots.register('main', () => 'viewer')
}
`,
  )
  writeFileSync(
    otherPath,
    `export const inject = ['slots']
export function apply(ctx) {
  globalThis.__hotLog.push('other')
  ctx.slots.define('side')
  ctx.slots.register('side', () => 'other')
}
`,
  )
  const restore = installDom('<!doctype html><div id="flowx-root"></div>')
  ;(globalThis as any).__hotLog = []
  t.after(restore)

  const entries = [
    { name: 'owner', url: fileUrl(ownerPath), rev: '1' },
    { name: 'viewer', url: fileUrl(viewerPath), rev: '1' },
    { name: 'other', url: fileUrl(otherPath), rev: '1' },
  ]
  const kernel = await boot({ title: 'hot slot', kernel: '', events: '', plugins: entries })
  const slots = kernel.get('slots')
  const main = document.createElement('div')
  slots.renderInto(main, 'main')
  assert.equal(main.textContent, 'viewer')

  writeFileSync(
    ownerPath,
    `export const inject = ['slots']
export function apply(ctx) {
  globalThis.__hotLog.push('owner-v2')
  ctx.slots.define('main')
}
`,
  )
  await kernel.updateModules([{ ...entries[0], rev: '2' }, entries[1], entries[2]])
  slots.renderInto(main, 'main')
  assert.equal(main.textContent, 'viewer')
  const log = (globalThis as any).__hotLog as string[]
  assert.equal(log.filter((item) => item === 'viewer').length, 2)
  assert.equal(log.filter((item) => item === 'other').length, 1)
  assert.equal(log.filter((item) => item === 'owner-v2').length, 1)
})

test('client kernel: added client plugins load, removed plugins are disposed, and view disposers run', async (t) => {
  const dir = makeTempDir('client-hot-add-')
  const basePath = join(dir, 'base.mjs')
  const extraPath = join(dir, 'extra.mjs')
  writeFileSync(
    basePath,
    `export const inject = ['slots']
export function apply(ctx) {
  ctx.slots.define('main')
  ctx.slots.register('main', () => 'base')
}
`,
  )
  writeFileSync(
    extraPath,
    `export const inject = ['slots']
export function apply(ctx) {
  globalThis.__extraApplies = (globalThis.__extraApplies || 0) + 1
  ctx.slots.register('main', () => {
    const node = document.createElement('span')
    node.textContent = 'extra'
    return { node, dispose: () => { globalThis.__extraDisposed = true } }
  })
}
`,
  )
  const restore = installDom('<!doctype html><div id="flowx-root"></div>')
  ;(globalThis as any).__extraApplies = 0
  ;(globalThis as any).__extraDisposed = false
  t.after(restore)

  const base = { name: 'base', url: fileUrl(basePath), rev: '1' }
  const kernel = await boot({ title: 'hot add', kernel: '', events: '', plugins: [base] })
  const slots = kernel.get('slots')
  const main = document.createElement('div')
  slots.renderInto(main, 'main')
  assert.equal(main.textContent, 'base')

  const extra = { name: 'extra', url: fileUrl(extraPath), rev: '1' }
  await kernel.updateModules([base, extra])
  slots.renderInto(main, 'main')
  assert.equal(main.textContent, 'baseextra')
  assert.equal((globalThis as any).__extraApplies, 1)

  await kernel.updateModules([base])
  slots.renderInto(main, 'main')
  assert.equal(main.textContent, 'base')
  assert.equal((globalThis as any).__extraDisposed, true)
  assert.equal(slots.names().includes('page:missing'), false)
})

test('client kernel: watches the client-modules stream and applies module snapshots', async (t) => {
  const dir = makeTempDir('client-hot-watch-')
  const shellPath = join(dir, 'shell.mjs')
  const pagePath = join(dir, 'page.mjs')
  writeFileSync(
    shellPath,
    `export const inject = ['slots']
export function apply(ctx) { ctx.slots.define('main') }
`,
  )
  writeFileSync(
    pagePath,
    `export const inject = ['slots']
export function apply(ctx) { ctx.slots.register('main', () => 'v1') }
`,
  )
  class FakeEventSource {
    url: string
    listeners = new Map<string, Array<(event: { data: string }) => void>>()
    constructor(url: string) {
      this.url = url
      sources.push(this)
    }
    addEventListener(type: string, listener: (event: { data: string }) => void) {
      const list = this.listeners.get(type) ?? []
      list.push(listener)
      this.listeners.set(type, list)
    }
    emit(type: string, data: unknown) {
      for (const listener of this.listeners.get(type) ?? []) {
        listener({ data: JSON.stringify(data) })
      }
    }
  }
  const sources: FakeEventSource[] = []
  const previousEventSource = (globalThis as any).EventSource
  ;(globalThis as any).EventSource = FakeEventSource
  const restore = installDom('<!doctype html><div id="flowx-root"></div>')
  t.after(() => {
    if (previousEventSource === undefined) delete (globalThis as any).EventSource
    else (globalThis as any).EventSource = previousEventSource
    restore()
  })

  const shell = { name: 'shell', url: fileUrl(shellPath), rev: '1' }
  const page = { name: 'page', url: fileUrl(pagePath), rev: '1' }
  const kernel = await boot({
    title: 'watch',
    kernel: '',
    events: '/flowx/client-events',
    plugins: [shell, page],
  })
  assert.equal(sources.length, 1)
  assert.equal(sources[0]!.url, '/flowx/client-events')

  writeFileSync(
    pagePath,
    `export const inject = ['slots']
export function apply(ctx) { ctx.slots.register('main', () => 'v2') }
`,
  )
  sources[0]!.emit('modules', { plugins: [shell, { ...page, rev: '2' }] })
  await waitFor(() => kernel.plugins.get('page')?.entry.rev === '2', 'watched module update')
  const main = document.createElement('div')
  kernel.get('slots').renderInto(main, 'main')
  assert.equal(main.textContent, 'v2')
})

test('a broken client import keeps the live view and a failed apply restores its service consumers', async t => {
  const dir = makeTempDir('client-hot-rollback-')
  const provider = join(dir, 'provider.mjs')
  const consumer = join(dir, 'consumer.mjs')
  writeFileSync(provider, `export function apply(ctx) { ctx.provide('label', 'old') }`)
  writeFileSync(consumer, `
    export const inject = ['slots', 'label']
    export function apply(ctx) {
      ctx.slots.define('main')
      ctx.slots.register('main', () => ctx.label)
    }
  `)
  t.after(installDom('<!doctype html><div id="flowx-root"></div>'))
  const entries = (rev: string) => [
    { name: 'provider', url: fileUrl(provider), rev },
    { name: 'consumer', url: fileUrl(consumer), rev: '1' },
  ]
  const kernel = await boot({ title: 'rollback', kernel: '', plugins: entries('1') })
  const view = () => {
    const el = document.createElement('div')
    kernel.get('slots').renderInto(el, 'main')
    return el.textContent
  }
  const first = kernel.plugins.get('consumer')
  writeFileSync(provider, "throw Error('import failed'); export function apply() {}")
  await kernel.updateModules(entries('2'))
  assert.equal(kernel.plugins.get('consumer'), first)
  assert.equal(view(), 'old')
  assert.match(document.getElementById('flowx-reload-error')!.textContent!, /import failed/)
  writeFileSync(provider, `
    export function apply(ctx) { ctx.provide('label', 'broken'); throw Error('apply failed') }
  `)
  await kernel.updateModules(entries('3'))
  assert.equal(kernel.plugins.get('provider').entry.rev, '1')
  assert.equal(kernel.get('label'), 'old')
  assert.equal(view(), 'old')
  assert.match(document.getElementById('flowx-reload-error')!.textContent!, /apply failed/)
  writeFileSync(provider, "export function apply(ctx) { ctx.provide('label', 'fixed') }")
  await kernel.updateModules(entries('4'))
  assert.equal(view(), 'fixed')
  assert.equal(document.getElementById('flowx-reload-error'), null)
})
