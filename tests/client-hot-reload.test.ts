/// <reference lib="dom" />
import test from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { boot, installDom, mockEventSource, moduleUrl } from './dom.ts'
import { makeTempDir, waitFor } from './helpers.ts'

function plugin(name: string, source: string) {
  return { name, url: moduleUrl(source) }
}

test('service and slot changes reach indirect dependents, preserving unrelated views', async t => {
  t.after(installDom())
  const path = join(makeTempDir(), 'provider.mjs')
  function provider(rev: string) {
    writeFileSync(path, `export function apply(ctx) { ctx.provide('label', '${rev}') }`)
    return { name: 'provider', url: pathToFileURL(path).href, rev }
  }
  const owner = plugin('owner', `
    export const inject = ['label']
    export function apply(ctx) { ctx.slots.define('main') }
  `)
  const viewer = plugin('viewer', `
    export const inject = ['slots']
    export function apply(ctx) {
      const label = ctx.label
      ctx.slots.register('main', () => 'consumer:' + label)
    }
  `)
  const other = plugin('other', `
    export function apply(ctx) {
      ctx.slots.define('side')
      ctx.slots.register('side', () => 'other')
    }
  `)
  const kernel = await boot({ plugins: [provider('v1'), owner, viewer, other] })
  const slots = kernel.get('slots')
  const side = kernel.plugins.get('other')
  const view = (slot: string) => {
    const root = document.createElement('div')
    slots.renderInto(root, slot)
    return root.textContent
  }
  assert.equal(view('main'), 'consumer:v1')
  assert.deepEqual(slots.describePlugin('provider').dependents, ['owner'])
  assert.deepEqual(slots.describePlugin('owner').dependents, ['viewer'])
  const v2 = provider('v2')
  await kernel.updateModules([v2, owner, viewer, other])
  assert.equal(view('main'), 'consumer:v2')
  const old = kernel.plugins.get('viewer')
  const nextOwner = { ...owner, rev: '2' }
  await kernel.updateModules([v2, nextOwner, viewer, other])
  assert.notEqual(kernel.plugins.get('viewer'), old)
  assert.equal(view('main'), 'consumer:v2')
  // The indirectly updated slot must exist before the explicitly changed viewer applies.
  await kernel.updateModules([provider('v3'), nextOwner, { ...viewer, rev: '3' }, other])
  assert.equal(view('main'), 'consumer:v3')
  assert.equal(kernel.plugins.get('other'), side)
  assert.equal(view('side'), 'other')
})

test('module snapshots add and remove views and dispose each mount once', async t => {
  t.after(installDom())
  const sources = mockEventSource(t)
  const base = plugin('base', `
    export function apply(ctx) {
      ctx.slots.define('main')
      ctx.slots.register('main', () => 'base')
    }
  `)
  const extra = plugin('extra', `
    export function apply(ctx) {
      ctx.slots.register('main', () => ({
        node: 'extra', dispose: () => window.disposed++,
      }))
    }
  `)
  const state = Object.assign(window, { disposed: 0 })
  const kernel = await boot({ events: '/flowx/client-events', plugins: [base] })
  assert.deepEqual(sources.map(source => source.url), ['/flowx/client-events'])
  const root = document.createElement('div')
  const render = () => {
    kernel.get('slots').renderInto(root, 'main')
    return root.textContent
  }
  assert.equal(render(), 'base')
  sources[0].emit('modules', { plugins: [base, extra] })
  await waitFor(() => kernel.plugins.has('extra'), 'module added')
  assert.equal(render(), 'baseextra')
  const mounted = kernel.plugins.get('extra')
  await kernel.updateModules([base, extra])
  assert.equal(kernel.plugins.get('extra'), mounted)
  assert.equal(state.disposed, 0)
  sources[0].emit('modules', { plugins: [base] })
  await waitFor(() => !kernel.plugins.has('extra'), 'module removed')
  assert.equal(render(), 'base')
  assert.equal(state.disposed, 1)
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
  t.after(installDom())
  const entries = (rev: string) => [
    { name: 'provider', url: pathToFileURL(provider).href, rev },
    { name: 'consumer', url: pathToFileURL(consumer).href, rev: '1' },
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

test('the hot reload alert restarts the desktop once and permits retry after rejection', async t => {
  t.after(installDom())
  const first = Promise.withResolvers<void>()
  let requests = 0
  Object.assign(window, { __FLOWX_DESKTOP__: {
    restart() { return ++requests === 1 ? first.promise : Promise.resolve() },
  } })
  const kernel = await boot({ plugins: [] })
  const broken = plugin('broken', 'throw Error("import failed")')
  await kernel.updateModules([broken])
  const alert = document.querySelector<HTMLElement>('#flowx-reload-error[role="alert"]')!
  const restart = alert.querySelector('button')!
  assert.equal(restart.textContent, '重启')
  restart.click()
  assert.ok(restart.disabled)
  await kernel.updateModules([broken])
  assert.equal(document.querySelectorAll('#flowx-reload-error button').length, 1)
  assert.equal(alert.querySelector('button'), restart)
  restart.click()
  assert.equal(requests, 1)
  first.reject('无法重启')
  await waitFor(() => !restart.disabled, 'retry enabled')
  assert.match(alert.textContent, /import failed/)
  assert.match(alert.textContent, /重启失败：无法重启/)
  restart.click()
  assert.equal(requests, 2)
  assert.doesNotMatch(alert.textContent, /重启失败/)
  await kernel.updateModules([])
  assert.ok(!alert.isConnected)
})

test('browser hot reload failures offer to reload the current workbench on click', async t => {
  t.after(installDom())
  const sources = mockEventSource(t)
  const kernel = await boot({ events: '/flowx/client-events', plugins: [] })
  const reload = t.mock.fn()
  // jsdom's Location.reload is non-configurable. installDom restores the global.
  Object.assign(globalThis, { window: { location: { reload } } })
  sources[0].emit('modules', { plugins: [plugin('broken', 'throw Error("invalid module")')] })
  await kernel.reloadQueue
  const restart = document.querySelector<HTMLButtonElement>('#flowx-reload-error button')!
  assert.equal(reload.mock.callCount(), 0)
  restart.click()
  assert.equal(reload.mock.callCount(), 1)
})
