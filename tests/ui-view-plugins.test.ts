/// <reference lib="dom" />
import test from 'node:test'
import assert from 'node:assert/strict'
import { cpSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { boot, clientPlugin, installDom, moduleUrl, setupClient } from './dom.ts'
import { makeTempDir, sleep, waitFor } from './helpers.ts'

test('a missing plugin keeps its tab position even across a cancelled drag and subsequent moves', async t => {
  const restoreDom = installDom()
  const writes: string[][] = []
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    writes.push(JSON.parse(String(init.body)).value)
    return Response.json({ ok: true })
  })
  const shell = { name: 'ui-shell', url: new URL('../plugins/ui-shell/client.js', import.meta.url).href }
  const plugin = { name: 'flowx-nav-test', url: new URL('./fixtures/flowx-nav-test/client.js', import.meta.url).href }
  const kernel = await boot({
    preferences: { navOrder: ['plugins', 'nav-test', null, 'settings', 'plugins', 'bad id', 'main'] },
    plugins: [shell],
  })
  t.after(() => {
    for (const record of [...kernel.plugins.values()].reverse()) record.context.dispose()
    restoreDom()
  })
  const list = document.querySelector<HTMLElement>('.fx-nav-list')!
  const order = () => Array.from(list.children, item => item.getAttribute('data-nav'))
  const pointer = (target: EventTarget, type: string, clientX: number) =>
    target.dispatchEvent(new window.PointerEvent(type, { bubbles: true, pointerId: 1, clientX }))
  assert.deepEqual(order(), ['plugins', 'main'])
  await kernel.updateModules([shell, plugin])
  assert.deepEqual(order(), ['plugins', 'nav-test', 'main'])
  const tab = list.querySelector<HTMLElement>('[data-nav="nav-test"]')!
  tab.click()
  assert.equal(tab.getAttribute('aria-current'), 'page')
  pointer(tab, 'pointerdown', 80)
  pointer(window, 'pointermove', 25)
  assert.ok(tab.classList.contains('dragging'))
  await kernel.updateModules([shell])
  pointer(window, 'pointerup', 25)
  tab.click()
  assert.deepEqual(order(), ['plugins', 'main'])
  assert.equal(list.querySelector('.active')?.getAttribute('data-nav'), 'main')
  assert.equal(list.classList.contains('reordering'), false)
  assert.equal(writes.length, 0)

  pointer(list.lastElementChild!, 'pointerdown', 80)
  pointer(window, 'pointermove', 25)
  pointer(window, 'pointerup', 25)
  assert.deepEqual(order(), ['main', 'plugins'])
  assert.deepEqual(writes, [['main', 'nav-test', 'plugins']])
  await kernel.updateModules([shell, plugin])
  assert.deepEqual(order(), ['main', 'nav-test', 'plugins'])
  assert.equal(list.querySelectorAll('.fx-nav-highlight').length, 1)

  kernel.manifest.preferences = { navOrder: ['plugins', 'main'] }
  kernel.emit('storage', { plugin: 'ui-shell', key: 'navOrder' })
  assert.deepEqual(order(), ['plugins', 'main', 'nav-test'], 'new tabs follow the saved tabs')
  assert.equal(writes.length, 1)
})

test('shell reload preserves pending startup and a later navigation wins during page replacement', async t => {
  const start = setupClient(t)
  const kernel = await start(['ui-shell'], { lastPage: 'late' })
  const shell = { ...clientPlugin('ui-shell'), rev: 'new' }
  const page = { name: 'late', url: moduleUrl(`
    export const inject = ['shell']
    export function apply(ctx) {
      ctx.shell.registerPage({ id: 'late' }, () => 'ready')
    }
  `) }
  kernel.manifest.preferences = { lastPage: 'settings' }
  await kernel.updateModules([shell])
  assert.equal(kernel.get('shell').activeView(), 'main')
  await kernel.updateModules([shell, page])
  assert.equal(kernel.get('shell').activeView(), 'late')

  t.mock.method(globalThis, 'fetch', async () => Response.json({ ok: true }))
  let duringReload
  kernel.on('before-register', () => {
    duringReload = kernel.get('shell').activeView()
    kernel.get('shell').navigate('plugins')
  })
  await kernel.updateModules([shell, { ...page, url: moduleUrl(`
    export const inject = ['shell']
    export function apply(ctx) {
      ctx.emit('before-register')
      ctx.shell.registerPage({ id: 'late' }, () => 'updated')
    }
  `) }])
  assert.equal(duringReload, 'late')
  assert.equal(kernel.get('shell').activeView(), 'plugins')
})

test('a reload keeps the current tab through shell replacement and rollback, falling back only on removal', async t => {
  const start = setupClient(t, { persistTabs: true })
  const writes: string[] = []
  t.mock.method(globalThis, 'fetch', async (_path: string, init: RequestInit) => {
    writes.push(JSON.parse(String(init.body)).value)
    return Response.json({ ok: true })
  })
  Object.assign(window, { __FLOWX_DESKTOP__: { page: 'main' } })
  const shell = clientPlugin('ui-shell')
  const pages = { name: 'pages', url: moduleUrl(`
    export const inject = ['shell']
    export function apply(ctx) {
      ctx.slots.register('main', () => { ctx.emit('visited-main'); return 'workflow' })
      ctx.shell.registerPage({ id: 'sample' }, () => 'sample')
    }
  `) }
  const kernel = await start([shell, pages])
  const active = () => document.querySelector('[data-nav][aria-current=page]')?.getAttribute('data-nav')
  assert.equal(active(), 'main')
  kernel.get('shell').navigate('sample')
  kernel.manifest.preferences = { lastPage: 'plugins' }
  kernel.emit('storage', { plugin: 'ui-shell', key: 'lastPage' })
  let mainVisits = 0
  kernel.on('visited-main', () => mainVisits++)
  const replacement = { ...shell, rev: 'new' }
  await kernel.updateModules([replacement, pages])
  assert.equal(active(), 'sample')
  assert.equal(document.querySelector('main')!.textContent, 'sample')
  await kernel.updateModules([replacement, { ...pages, url: moduleUrl(`
    export const inject = ['shell']
    export function apply(ctx) {
      ctx.shell.registerPage({ id: 'sample' }, () => 'broken')
      throw Error('broken')
    }
  `) }])
  assert.ok(document.getElementById('flowx-reload-error'))
  assert.equal(active(), 'sample')
  assert.equal(document.querySelector('main')!.textContent, 'sample')
  assert.equal(mainVisits, 0)
  await kernel.updateModules([replacement])
  assert.equal(active(), 'main')
  await kernel.updateModules([replacement, pages])
  assert.equal(active(), 'main')
  assert.deepEqual(writes, ['sample'])
})

test('an external React view plugin adds a nav page and hot reloads without a restart', async (t) => {
  const restoreDom = installDom()
  const dir = makeTempDir('ui-view-plugin-')
  const pluginDir = join(dir, 'flowx-nav-test')
  cpSync(join(import.meta.dirname, 'fixtures/flowx-nav-test'), pluginDir, {
    recursive: true,
  })
  const pluginClient = join(pluginDir, 'client.js')
  const stubPath = join(dir, 'main-stub.mjs')
  writeFileSync(
    stubPath,
    `export const inject = ['slots']
export function apply(ctx) {
  ctx.slots.register('main', () => {
    const element = document.createElement('div')
    element.id = 'stub-main'
    element.textContent = 'WORKBENCH'
    return element
  })
}
`,
  )

  const entries = [
    {
      name: 'ui-shell',
      url: pathToFileURL(join(process.cwd(), 'plugins/ui-shell/client.js')).href,
      rev: '1',
    },
    { name: 'main-stub', url: pathToFileURL(stubPath).href, rev: '1' },
    { name: 'flowx-nav-test', url: pathToFileURL(pluginClient).href, rev: '1' },
  ]
  const kernel = await boot({ title: 'view plugin test', kernel: '', events: '', plugins: entries })
  t.after(async () => {
    for (const record of [...kernel.plugins.values()]) record.context.dispose()
    kernel.eventSource?.close?.()
    await sleep(40)
    restoreDom()
  })

  await waitFor(() => document.querySelector('[data-nav="nav-test"]'), 'react nav item to render')
  assert.equal(document.querySelectorAll('.fx-nav-item').length, 3)
  const info = kernel.slots.describePlugin('flowx-nav-test')
  assert.ok(info.views.includes('page:nav-test'))
  assert.ok(info.requires.includes('shell'))
  assert.ok(kernel.slots.describePlugin('ui-shell').dependents.includes('flowx-nav-test'))
  const nav = document.querySelector('[data-nav="nav-test"]') as HTMLElement
  assert.match(nav.textContent ?? '', /导航测试/)
  assert.ok(document.querySelector('#stub-main'))

  nav.click()
  await waitFor(
    () => document.querySelector('[data-nav-test-page]')?.textContent?.includes('导航测试页'),
    'nav page content',
  )
  const page = document.querySelector('[data-nav-test-page]') as HTMLElement
  assert.match(page.textContent ?? '', /flowx-nav-test/)
  const button = page.querySelector('button') as HTMLButtonElement
  assert.match(button.textContent ?? '', /点击次数：0/)
  button.click()
  await waitFor(
    () => button.textContent?.includes('点击次数：1'),
    'React state update inside the nav page',
  )

  kernel.get('shell').navigate('main')
  assert.equal(page.isConnected, false)
  nav.click()
  assert.equal(document.querySelector('[data-nav-test-page]'), page)
  assert.match(button.textContent!, /点击次数：1/, 'a React view without cache metadata is reused')

  const source = readFileSync(pluginClient, 'utf8')
  writeFileSync(
    pluginClient,
    source.replaceAll('导航测试页', '导航测试页 v2').replaceAll("'导航测试'", "'导航测试 v2'"),
  )
  await kernel.updateModules([entries[0], entries[1], { ...entries[2], rev: '2' }])

  await waitFor(
    () => document.querySelector('[data-nav="nav-test"]')?.textContent?.includes('导航测试 v2'),
    'hot reloaded nav label',
  )
  assert.equal(document.querySelectorAll('.fx-nav-item').length, 3)
  assert.equal(document.querySelector('#stub-main'), null)
  assert.equal(document.querySelector('[data-nav="nav-test"]')!.getAttribute('aria-current'), 'page')
  await waitFor(
    () => document.querySelector('[data-nav-test-page]')?.textContent?.includes('导航测试页 v2'),
    'hot reloaded page content',
  )
  assert.match(
    (document.querySelector('[data-nav-test-page]') as HTMLElement).textContent ?? '',
    /点击次数：0/,
    'a reloaded plugin gets a fresh React tree',
  )
})
