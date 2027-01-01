/// <reference lib="dom" />
import assert from 'node:assert/strict'
import { mkdirSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { boot, clientPlugin, installDom, moduleUrl, setupClient } from './dom.ts'
import { makeTempDir, waitFor } from './helpers.ts'
import { hostFor } from './host-helpers.ts'

const find = (selector: string) => document.querySelector<HTMLElement>(selector)!
const click = (selector: string) => find(selector).click()

test('storage usage counts host files once, ignores links and exposes only managed details', async t => {
  const outside = makeTempDir()
  writeFileSync(join(outside, 'unrelated'), 'outside')
  const { host, url, dataDir } = await hostFor(t, { plugins: { 'flowx-api': { dataDir: outside } } })
  const { sourcePath } = host.ctx.definitions.saveGraph({ id: 'demo', nodes: [], edges: [] })
  host.ctx.definitions.setDisplayTitle('demo', '当前标题')
  const plugin = join(dataDir, 'plugins', 'sample')
  mkdirSync(join(plugin, 'lib'), { recursive: true })
  writeFileSync(join(plugin, 'plugin.json'), '{"name":"sample","version":"1","client":"./lib/client.js"}')
  writeFileSync(join(plugin, 'lib', 'client.js'), 'private code')
  mkdirSync(join(dataDir, 'plugins', 'not-a-plugin'))
  symlinkSync(outside, join(plugin, 'external'), 'dir')
  symlinkSync(dataDir, join(dataDir, 'cycle'), 'dir')
  mkdirSync(join(dataDir, 'agent-workspaces'))
  writeFileSync(join(dataDir, 'agent-workspaces', 'private-project'), 'abc')
  mkdirSync(join(dataDir, 'agent-attachments'))
  writeFileSync(join(dataDir, 'agent-attachments', 'private-video.mp4'), '1234')
  const read = async () => (await url('/api/storage/usage?path=' + encodeURIComponent(outside))).json()
  const data = await read()
  assert.equal(data.partial, false)
  assert.equal(data.dataDir, dataDir)
  assert.deepEqual(data.workflows, [{ id: 'demo', name: '当前标题', bytes: statSync(sourcePath).size }])
  assert.deepEqual(data.plugins, [{ name: 'sample', dir: plugin, bytes: statSync(join(plugin, 'plugin.json')).size + 12 }])
  assert.equal(data.bytes.workflows, data.workflows[0].bytes)
  assert.equal(data.bytes.plugins, data.plugins[0].bytes)
  assert.equal(data.bytes.agent, 7)
  assert.ok(data.bytes.database >= statSync(join(dataDir, 'flowx.db')).size)
  assert.equal(data.total, Object.values<number>(data.bytes).reduce((sum, n) => sum + n))
  assert.doesNotMatch(JSON.stringify(data), /private|unrelated/)
  writeFileSync(join(dataDir, 'blobs', 'test'), 'abcdef')
  assert.equal((await read()).bytes.blobs, data.bytes.blobs + 6)
})

test('appearance applies fonts on boot, syncs other windows and resets each font independently', async t => {
  const start = setupClient(t, { persistTabs: true })
  const writes: unknown[] = []
  t.mock.method(globalThis, 'fetch', async (path: string, init: RequestInit) => {
    writes.push([path, init.method, init.body && JSON.parse(String(init.body)).value])
    return Response.json({ ok: true })
  })
  const kernel = await start(['ui-shell'], { uiFont: 'Inter', codeFont: 'var(--bad)' })
  const font = (token: string) => document.documentElement.style.getPropertyValue('--fx-' + token)
  assert.match(font('sans'), /"Inter"/)
  assert.equal(font('mono'), '')
  click('[data-nav=settings]')
  assert.equal(find('[data-section=general]'), null)
  assert.equal(find('[data-section=server]'), null)
  assert.equal(find('[aria-label=启动页面]'), null)
  function choose(label: string, name: string) {
    click('[role=combobox][aria-label="' + label + '"]')
    Array.from(document.querySelectorAll<HTMLElement>('[role=option]')).find(option => option.textContent === name)!.click()
  }
  choose('代码字体', 'Menlo')
  assert.match(font('mono'), /Menlo/)
  choose('界面字体', '系统默认')
  assert.equal(font('sans'), '')
  choose('界面字体', '自定义…')
  const input = document.querySelector<HTMLTextAreaElement>('dialog textarea')!
  input.value = 'bad", serif'
  click('dialog .fx-btn-primary')
  assert.equal(input.getAttribute('aria-invalid'), 'true')
  input.value = '本地字体 2'
  click('dialog .fx-btn-primary')
  await waitFor(() => writes.length === 4)
  assert.match(font('sans'), /本地字体 2/)
  assert.deepEqual(writes, [
    ['/flowx/storage/ui-shell?key=lastPage', 'PUT', 'settings'],
    ['/flowx/storage/ui-shell?key=codeFont', 'PUT', 'Menlo'],
    ['/flowx/storage/ui-shell?key=uiFont', 'DELETE', undefined],
    ['/flowx/storage/ui-shell?key=uiFont', 'PUT', '本地字体 2'],
  ])
  const selector = find('[aria-label="代码字体"]')
  kernel.manifest.preferences = { codeFont: 'Monaco' }
  kernel.emit('storage', { preferences: kernel.manifest.preferences })
  assert.equal(font('sans'), '')
  assert.match(font('mono'), /Monaco/)
  assert.equal(selector.textContent, 'Monaco')
  assert.equal(selector.isConnected, true)
  assert.equal(writes.length, 4)
})

test('tray navigation reveals the correct pairing on startup, repeated clicks and delayed reads', async t => {
  const start = setupClient(t)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const now = Date.now()
  const devices = ['one', 'two'].map(id => ({
    id, name: 'iPhone · Safari', mode: 'lan', pairedAt: now, lastSeenAt: now, online: true,
  }))
  const delayed = Promise.withResolvers<{ devices: typeof devices }>()
  let reads = 0
  const main = Object.assign(window, {
    __flowxOpenDeviceLink: 'two',
    __FLOWX_DESKTOP__: { page: 'settings',
      async deviceLink() { return ++reads === 2 ? delayed.promise : { devices } },
      async pairedDevices() { return [] },
    },
  })
  const kernel = await start(['ui-shell', 'flowx-device-link'])
  assert.equal(main.__flowxOpenDeviceLink, undefined)
  const highlighted = () => find('.fx-link-device[data-highlighted]')
  assert.equal(find('[aria-current=page][data-nav=device-link] .fx-nav-item-label').textContent, '互联协议')
  assert.equal(find('.fx-link h1').textContent, '互联协议')
  assert.equal(highlighted(), find('.fx-link-device:nth-child(2)'))
  click('[data-nav=settings]')
  const open = (id: string) => {
    main.__flowxOpenDeviceLink = id
    window.dispatchEvent(new window.Event('flowx-open-device-link'))
    assert.equal(main.__flowxOpenDeviceLink, undefined)
  }
  open('one')
  const page = find('.fx-link')
  const sidebar = find('.fx-page-sidebar')
  page.scrollTop = 82
  sidebar.scrollTop = 36
  assert.equal(highlighted(), null)
  delayed.resolve({ devices })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(highlighted(), find('.fx-link-device:first-child'))
  t.mock.timers.tick(900)
  open('two')
  await Promise.resolve()
  assert.equal(highlighted(), find('.fx-link-device:nth-child(2)'))
  assert.equal(document.querySelectorAll('.fx-link-device[data-highlighted]').length, 1)
  t.mock.timers.tick(900)
  open('two')
  await Promise.resolve()
  t.mock.timers.tick(900)
  assert.ok(highlighted())
  t.mock.timers.tick(600)
  assert.equal(highlighted(), null)
  assert.equal(find('.fx-link'), page)
  assert.equal(find('.fx-page-sidebar'), sidebar)
  assert.equal(page.scrollTop, 82)
  assert.equal(sidebar.scrollTop, 36)
  assert.equal(reads, 2)
  open('unpaired')
  await Promise.resolve()
  assert.equal(highlighted(), null)
  assert.equal(sidebar.scrollTop, 36)
  kernel.disposePlugins()
  main.__flowxOpenDeviceLink = 'one'
  window.dispatchEvent(new window.Event('flowx-open-device-link'))
  assert.ok(main.__flowxOpenDeviceLink, 'disposed plugins no longer handle tray requests')
})

test('tray navigation opens the compact sidebar and only scrolls when the target is outside the viewport', async t => {
  const start = setupClient(t)
  const compact = Object.assign(new window.EventTarget(), { matches: true })
  const now = Date.now()
  const devices = ['first', 'last'].map(id => ({
    id, name: 'Mac', mode: 'remote', pairedAt: now, lastSeenAt: now, online: true,
  }))
  Object.assign(window, { matchMedia: () => compact, __FLOWX_DESKTOP__: {
    page: 'device-link', async deviceLink() { return { devices } }, async pairedDevices() { return devices },
  } })
  await start(['ui-shell', 'flowx-device-link'])
  const sidebar = find('.fx-page-sidebar')
  const page = find('.fx-link')
  const row = find('.fx-link-device:last-child')
  const nav = find('.fx-shell-nav')
  assert.equal(nav.dataset.sidebar, 'closed')
  Object.defineProperties(sidebar, { clientHeight: { value: 200 }, clientTop: { value: 40 } })
  t.mock.method(sidebar, 'getBoundingClientRect', () => ({ top: 50 }))
  t.mock.method(row, 'getBoundingClientRect', () => ({ top: 490 - sidebar.scrollTop, height: 60 }))
  page.scrollTop = 85
  async function open() {
    Object.assign(window, { __flowxOpenDeviceLink: 'last' })
    window.dispatchEvent(new window.Event('flowx-open-device-link'))
    await Promise.resolve()
    assert.equal(nav.dataset.sidebar, 'open')
    assert.equal(sidebar.inert, false)
    assert.equal(page.scrollTop, 85)
    assert.ok(row.hasAttribute('data-highlighted'))
  }
  await open()
  assert.equal(sidebar.scrollTop, 330)
  click('.fx-nav-scrim')
  sidebar.scrollTop = 310
  await open()
  assert.equal(sidebar.scrollTop, 310)
})

test('desktop device links copy the live origin and only show LAN details after confirmation and a successful bind', async t => {
  const start = setupClient(t)
  const copies: string[] = []
  Object.defineProperty(window.navigator, 'clipboard', { value: { writeText: (value: string) => copies.push(value) } })
  let lan = { url: 'http://192.168.1.24:32172/pair#first', image: 'data:image/gif;base64,AAAA' }
  const opening = Promise.withResolvers<void>()
  const changes: boolean[] = []
  let enabled = false
  Object.assign(window, { __FLOWX_DESKTOP__: { page: 'settings', async deviceLink(change?: { mode: string; enabled: boolean }) {
    const value = change?.enabled
    if (change) assert.equal(change.mode, 'lan')
    if (value !== undefined) {
      changes.push(value)
      if (value) await opening.promise
      enabled = value
    }
    return { lan: enabled ? lan : null }
  } } })
  const kernel = await start(['ui-shell', 'flowx-device-link'])
  click('[data-section=debug]')
  const local = find('[aria-label="复制本机 URL"]')
  assert.equal(find('.fx-debug .fx-mono').textContent, window.location.origin)
  local.click()
  assert.deepEqual(copies, [window.location.origin])
  await waitFor(() => local.textContent === '已复制')
  click('[data-nav=device-link]')
  const page = find('.fx-link')
  const toggle = find('[role=switch][aria-label=局域网访问]')
  assert.equal(find('[aria-label="复制本机 URL"]'), null)
  const lanCopy = '.fx-link-pair:not([hidden]) [aria-label=复制局域网配对链接]'
  await waitFor(() => toggle.getAttribute('aria-disabled') === 'false')
  assert.equal(find('.fx-link h1').textContent, '互联协议')
  assert.equal(page.textContent!.includes(window.location.origin), false)
  assert.equal(find('dialog[open]'), null)
  assert.equal(find(lanCopy), null)
  toggle.focus()
  toggle.click()
  assert.match(find('dialog').textContent!, /未加密/)
  click('dialog footer button')
  assert.equal(document.activeElement, toggle)
  assert.deepEqual(changes, [])
  toggle.click()
  click('dialog .fx-btn-danger')
  await waitFor(() => changes.length === 1)
  toggle.click()
  page.scrollTop = 47
  assert.equal(find(lanCopy), null)
  opening.resolve()
  const copy = await waitFor(() => find(lanCopy))
  assert.equal(toggle.getAttribute('aria-checked'), 'true')
  assert.equal(page.scrollTop, 47)
  copy.click()
  assert.deepEqual(copies, [window.location.origin, lan.url])
  const qr = find('.fx-link-pair img')
  assert.equal(qr.getAttribute('src'), lan.image)
  lan = { url: 'http://192.168.1.24:32172/pair#second', image: 'data:image/gif;base64,BBBB' }
  kernel.emit('invalidate', 'device-link')
  await waitFor(() => qr.getAttribute('src') === lan.image)
  assert.equal(find(lanCopy), copy)
  assert.equal(page.scrollTop, 47)
  assert.equal(page.textContent!.includes('#first'), false)
  copy.click()
  assert.equal(copies.at(-1), lan.url)
  click('[data-nav=device-link]')
  window.dispatchEvent(new window.Event('focus'))
  await Promise.resolve()
  assert.equal(find(lanCopy), copy)
  toggle.click()
  await waitFor(() => !find(lanCopy))
  assert.deepEqual(changes, [true, false])
  assert.equal(page.textContent!.includes(lan.url), false)
  assert.equal(qr.hasAttribute('src'), false)
  assert.equal(toggle.getAttribute('aria-checked'), 'false')
  enabled = true
  window.dispatchEvent(new window.Event('focus'))
  await waitFor(() => find(lanCopy))
  assert.equal(page.scrollTop, 47)
  assert.ok(!local.isConnected && toggle.isConnected)
})

test('late device snapshots cannot restore a consumed QR or re-open a disabled card', async t => {
  const start = setupClient(t)
  const reads: Array<ReturnType<typeof Promise.withResolvers<unknown>>> = []
  Object.assign(window, { __FLOWX_DESKTOP__: { page: 'settings', deviceLink(change?: { enabled: boolean }) {
    const enabled = change?.enabled
    if (enabled === false) return Promise.resolve({ lan: null })
    const request = Promise.withResolvers<unknown>()
    reads.push(request)
    return request.promise
  } } })
  const kernel = await start(['ui-shell', 'flowx-device-link'])
  click('[data-nav=device-link]')
  const previous = { lan: { url: 'http://192.168.0.4:32172/pair#used', image: 'data:image/gif;base64,AAAA' } }
  const current = { lan: { url: 'http://192.168.0.4:32172/pair#next', image: 'data:image/gif;base64,BBBB' } }
  kernel.emit('invalidate', 'device-link')
  reads[1].resolve(current)
  const link = find('.fx-link-pair .fx-mono')
  await waitFor(() => link.textContent === current.lan.url)
  reads[0].resolve(previous)
  await Promise.resolve()
  assert.equal(link.textContent, current.lan.url)
  kernel.emit('invalidate', 'device-link')
  click('[aria-label=局域网访问]')
  await waitFor(() => link.textContent === '')
  reads[2].resolve(current)
  await Promise.resolve()
  assert.equal(find('.fx-link-pair').hidden, true)
  assert.equal(link.textContent, '')
  click('[data-nav=settings]')
  kernel.emit('invalidate', 'device-link')
  assert.equal(reads.length, 3)
})

test('device links keep the local URL usable on a reused CLI host or failed LAN bind', async t => {
  const start = setupClient(t)
  let cli = false
  Object.assign(window, { __FLOWX_DESKTOP__: { page: 'settings', async deviceLink(change?: { enabled: boolean }) {
    const enabled = change?.enabled
    if (enabled) throw new Error('未找到局域网地址')
    return cli ? null : { lan: null }
  } } })
  await start(['ui-shell', 'flowx-device-link'])
  click('[data-nav=device-link]')
  const toggle = find('[aria-label=局域网访问]')
  await waitFor(() => toggle.getAttribute('aria-disabled') === 'false')
  toggle.click()
  click('dialog .fx-btn-danger')
  await waitFor(() => find('.fx-link [role=alert]').textContent === '未找到局域网地址')
  assert.equal(toggle.getAttribute('aria-checked'), 'false')
  assert.equal(toggle.getAttribute('aria-disabled'), 'false')
  cli = true
  click('[data-nav=settings]')
  click('[data-nav=device-link]')
  await waitFor(() => find('.fx-link').textContent!.includes('CLI'))
  assert.equal(find('[aria-label=局域网访问]').getAttribute('aria-disabled'), 'true')
  click('[data-nav=settings]')
  click('[data-section=debug]')
  click('[aria-label="复制本机 URL"]')
  assert.equal((find('dialog textarea') as HTMLTextAreaElement).value, window.location.origin)
  click('dialog footer button')
})

test('data management refreshes on demand and opens the selected workflow or plugin', async t => {
  const start = setupClient(t, { persistTabs: true })
  Object.assign(window.HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) { this.open = true },
    close(this: HTMLDialogElement) { this.open = false },
  })
  Object.assign(window, { __FLOWX_DESKTOP__: { page: 'settings' } })
  let scans = 0
  const dir = '/sample/data/plugins/demo'
  t.mock.method(globalThis, 'fetch', async (path: string, init: RequestInit) => {
    if (path === '/flowx/storage/ui-shell?key=lastPage') return Response.json({ ok: true })
    if (path === '/api/plugins') return Response.json({ plugins: [{ name: 'demo', source: 'installed', dir }] })
    if (path === '/api/file-picker/list') {
      const body = JSON.parse(String(init.body))
      assert.equal(body.path, '/sample/data')
      assert.equal(body.mode, 'file')
      return Response.json({ cwd: body.path, entries: [{ name: 'flowx.db', path: '/sample/data/flowx.db' }], total: 1 })
    }
    assert.equal(path, '/api/storage/usage')
    if (++scans === 2) return Response.json({}, { status: 500 })
    return Response.json({
      dataDir: '/sample/data', total: 4096,
      bytes: { workflows: 1024, plugins: 2048, database: 1024, agent: 0, blobs: 0, other: 0 },
      workflows: [{ name: '工作流 A', id: 'wf', bytes: 1024 }], plugins: [{ name: 'demo', dir, bytes: 2048 }],
    })
  })
  await start(['ui-shell', 'flowx-plugins', 'flowx-file-picker', { name: 'ui-workbench', url: moduleUrl(`
    export const inject = ['slots']
    export function apply(ctx) {
      ctx.slots.register('main', props => props.target?.definitionId || 'initial')
    }
  `) }])
  assert.equal(find('.fx-settings h1').textContent, '外观设置')
  assert.equal(scans, 0)
  click('[data-section=storage]')
  await waitFor(() => find('.fx-storage-chart'))
  assert.equal(find('.fx-storage-head h2').textContent, 'Flowx 已使用 4 KB')
  assert.equal(find('.fx-storage-bar').children.length, 3)
  click('[aria-label=浏览数据目录]')
  await waitFor(() => find('.fx-picker-file'))
  assert.equal(find('.fx-picker-file').textContent, 'flowx.db')
  assert.equal(find('.fx-picker-confirm'), null)
  click('[aria-label=关闭选择器]')
  click('[data-breakdown=工作流] summary')
  await waitFor(() => find('[data-breakdown=工作流] button'))
  click('.fx-storage-head button')
  await waitFor(() => find('.fx-storage [role=alert]').textContent)
  const list = '[data-breakdown=工作流] .fx-scroll'
  const oldList = find(list)
  oldList.scrollTop = 65
  click('.fx-storage-head button')
  oldList.scrollTop = 92
  await waitFor(() => scans === 3 && find(list) !== oldList)
  assert.equal(find(list).scrollTop, 92)
  click('[data-breakdown=工作流] button')
  assert.equal(find('.fx-shell-main').textContent, 'wf')
  click('[data-nav=settings]')
  await waitFor(() => find('[data-breakdown=插件] summary'))
  click('[data-breakdown=插件] summary')
  await waitFor(() => find('[data-breakdown=插件] button'))
  click('[data-breakdown=插件] button')
  await waitFor(() => find('.fx-plugin-details[data-plugin-name=demo]'))
})

test('a fresh shell mounts only the first tab after all pages register, without saving a preference', async t => {
  const start = setupClient(t)
  const kernel = await start(['ui-shell', { name: 'pages', url: moduleUrl(`
    export const inject = ['shell', 'slots']
    export function apply(ctx) {
      const mounts = []
      ctx.provide('mounts', mounts)
      const view = id => () => { mounts.push(id); return id }
      ctx.slots.register('main', view('main'))
      ctx.shell.registerPage({ id: 'second', order: -1 }, view('second'))
      ctx.shell.registerPage({ id: 'first', order: -2 }, view('first'))
    }
  `) }])
  assert.deepEqual(kernel.get('mounts'), ['first'])
  assert.equal(find('[data-nav][aria-current=page]').dataset.nav, 'first')
  assert.equal(kernel.manifest.preferences.lastPage, undefined)
})

test('startup follows the saved tab order, skipping unavailable pages and settings', async t => {
  const start = setupClient(t)
  const kernel = await start(['ui-shell', 'flowx-agent'], { navOrder: ['missing', 'settings', 'plugins', 'agent'] })
  assert.equal(kernel.get('shell').activeView(), 'plugins')
  assert.equal(find('[data-nav][aria-current=page]').dataset.nav, 'plugins')
  kernel.manifest.preferences = { navOrder: ['agent', 'plugins'] }
  kernel.emit('storage', { plugin: 'ui-shell', key: 'navOrder' })
  assert.equal(kernel.get('shell').activeView(), 'plugins')
})

test('the shell restores a registered tab without writing it back or following other windows', async t => {
  const start = setupClient(t, { persistTabs: true })
  const writes: string[] = []
  t.mock.method(globalThis, 'fetch', async (path: string, init: RequestInit) => {
    assert.equal(path, '/flowx/storage/ui-shell?key=lastPage')
    writes.push(JSON.parse(String(init.body)).value)
    return Response.json({ ok: true })
  })
  const kernel = await start(['ui-shell', { name: 'sample', url: moduleUrl(`
    export const inject = ['shell']
    export function apply(ctx) {
      ctx.shell.registerPage({ id: 'sample' }, () => 'sample')
    }
  `) }], { lastPage: 'sample' })
  const active = () => kernel.get('shell').activeView()
  assert.equal(active(), 'sample')
  kernel.manifest.preferences = { lastPage: 'plugins' }
  kernel.emit('storage', { plugin: 'ui-shell', key: 'lastPage' })
  assert.equal(active(), 'sample')
  assert.deepEqual(writes, [])
  click('[data-nav=main]')
  click('[data-nav=plugins]')
  await waitFor(() => writes.length === 2)
  assert.deepEqual(writes, ['main', 'plugins'])
})

test('choosing the fallback tab cancels restoration of a missing page', async t => {
  const start = setupClient(t, { persistTabs: true })
  const writes: string[] = []
  t.mock.method(globalThis, 'fetch', async (_path: string, init: RequestInit) => {
    writes.push(JSON.parse(String(init.body)).value)
    return Response.json({ ok: true })
  })
  const kernel = await start(['ui-shell'], { lastPage: 'missing' })
  assert.equal(kernel.get('shell').activeView(), 'main')
  click('[data-nav=main]')
  assert.deepEqual(writes, ['main'])
})

test('ordinary browsers have no device link tab or service settings', async t => {
  const start = setupClient(t)
  await start(['ui-shell', 'flowx-device-link'])
  click('[data-nav=settings]')
  assert.equal(find('[data-section=server]'), null)
  assert.equal(find('[data-nav=device-link]'), null)
  assert.equal(find('[data-section=debug]'), null)
})

test('the desktop remote access tab detects cloudflared, confirms, cancels, retries and rotates in place', async t => {
  const start = setupClient(t)
  let remote: { state: string; link?: { url: string; image: string }; error?: string } = { state: 'missing' }
  const copies: string[] = []
  Object.defineProperty(window.navigator, 'clipboard', { value: { writeText: (value: string) => copies.push(value) } })
  Object.assign(window, { __FLOWX_DESKTOP__: { page: 'settings', async deviceLink(change?: { mode: string; enabled: boolean }) {
    if (change) {
      assert.equal(change.mode, 'remote')
      remote = { state: change.enabled ? 'starting' : 'stopped' }
    }
    return { lan: null, remote }
  } } })
  const kernel = await start(['ui-shell', 'flowx-device-link'])
  assert.equal(find('[data-section=server]'), null)
  click('[data-nav=device-link]')
  const toggle = find('[aria-label=远程访问]')
  const install = find('.fx-link-install')
  await waitFor(() => !install.hidden)
  assert.equal(toggle.getAttribute('aria-disabled'), 'true')
  click('[aria-label=复制安装命令]')
  assert.deepEqual(copies, ['brew install cloudflared'])
  remote = { state: 'stopped' }
  click('.fx-link-install button:last-child')
  await waitFor(() => install.hidden)
  toggle.click()
  assert.match(find('dialog').textContent!, /Cloudflare/)
  click('dialog .fx-btn-danger')
  await waitFor(() => find('[data-state=starting]'))
  assert.equal(toggle.getAttribute('aria-checked'), 'true')
  toggle.click()
  await waitFor(() => toggle.getAttribute('aria-checked') === 'false')
  remote = { state: 'failed', error: '隧道断开' }
  kernel.emit('invalidate', 'device-link')
  await waitFor(() => find('[data-state=failed]'))
  toggle.click()
  click('dialog .fx-btn-danger')
  await waitFor(() => find('[data-state=starting]'))
  const qr = find('[alt=远程配对二维码]')
  for (const code of ['first', 'next']) {
    const link = { url: 'https://mock.trycloudflare.com/pair#' + code, image: 'data:image/gif;base64,' + code }
    remote = { state: 'running', link }
    kernel.emit('invalidate', 'device-link')
    await waitFor(() => qr.getAttribute('src') === link.image)
    click('[aria-label=复制远程配对链接]')
    assert.equal(copies.at(-1), link.url)
    click('[aria-label=复制远程访问地址]')
    assert.equal(copies.at(-1), new URL(link.url).origin)
    assert.equal(find('[aria-label=局域网访问]').getAttribute('aria-checked'), 'false')
  }
  toggle.click()
  await waitFor(() => !qr.hasAttribute('src'))
  assert.equal(find('.fx-link').textContent!.includes('trycloudflare.com'), false)
})

test('device sidebar keeps rows in place, confirms the selected pairing and follows revocation in another window', async t => {
  const start = setupClient(t)
  const phone = { id: 'phone', mode: 'lan', name: 'iPhone · Safari', pairedAt: 1798570000000, online: true, lastSeenAt: Date.now() }
  const laptop = { id: 'laptop', mode: 'remote', name: 'Mac · Chrome', pairedAt: 1798570010000, online: false, lastSeenAt: Date.now() - 75_000 }
  let devices = [phone]
  const changes: string[] = []
  const deleted = Promise.withResolvers<void>()
  Object.assign(window, { __FLOWX_DESKTOP__: { page: 'device-link', async deviceLink(change?: { id: string }) {
    if (change) {
      changes.push(change.id)
      await deleted.promise
      devices = devices.filter(device => device.id !== change.id)
    }
    return { lan: null, remote: { state: 'stopped' }, devices }
  } } })
  const kernel = await start(['ui-shell', 'flowx-device-link'])
  const sidebar = find('.fx-page-sidebar')
  const count = () => find('.fx-page-sidebar .fx-side-count').textContent
  const first = await waitFor(() => find('.fx-link-device button'))
  assert.equal(count(), '1')
  assert.match(sidebar.textContent!, /iPhone · Safari局域网/)
  assert.ok(find('.fx-link-empty').hidden)
  sidebar.scrollTop = 32
  first.focus()
  first.click()
  assert.match(find('dialog').textContent!, /iPhone · Safari/)
  click('dialog footer button')
  assert.equal(document.activeElement, first)
  assert.deepEqual(changes, [])
  devices = [phone, laptop]
  kernel.emit('invalidate', 'device-link')
  await waitFor(() => count() === '2')
  assert.equal(find('.fx-link-device button'), first)
  assert.match(sidebar.textContent!, /Mac · Chrome远程/)
  const second = find('.fx-link-device:last-child button')
  first.click()
  click('dialog .fx-btn-danger')
  await waitFor(() => changes.length === 1)
  assert.equal(first.getAttribute('aria-disabled'), 'true')
  second.click()
  assert.equal(find('dialog'), null)
  sidebar.scrollTop = 45
  deleted.resolve()
  await waitFor(() => count() === '1')
  assert.deepEqual(changes, ['phone'])
  assert.equal(find('.fx-link-device button'), second)
  assert.equal(document.activeElement, second)
  assert.equal(sidebar.scrollTop, 45)
  second.click()
  assert.match(find('dialog').textContent!, /Mac · Chrome/)
  devices = []
  kernel.emit('invalidate', 'device-link')
  await waitFor(() => count() === '0' && !find('dialog'))
  assert.deepEqual(changes, ['phone'])
  assert.equal(find('.fx-link-empty').hidden, false)
  assert.equal(find('.fx-link-device'), null)
})

test('paired pages send one heartbeat every 20s, refresh on foreground and stop on disposal', async t => {
  t.after(installDom(undefined, true))
  t.mock.timers.enable({ apis: ['setInterval'] })
  const calls: string[] = []
  const modes: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    calls.push(init.method + ' ' + url)
    modes.push(init.mode ?? 'cors')
    return new Response(null, { status: 204 })
  })
  const kernel = await boot({ plugins: [clientPlugin('ui-shell'), clientPlugin('flowx-device-link')],
    heartbeat: '/api/device-link/heartbeat' })
  assert.deepEqual(calls, ['POST /api/device-link/heartbeat'])
  // WebKit sends a null Origin for same-origin mode with no-referrer.
  assert.deepEqual(modes, ['cors'])
  t.mock.timers.tick(19_999)
  assert.equal(calls.length, 1)
  t.mock.timers.tick(1)
  await Promise.resolve()
  assert.equal(calls.length, 2)
  document.dispatchEvent(new window.Event('visibilitychange'))
  await Promise.resolve()
  assert.equal(calls.length, 3)
  window.dispatchEvent(new window.Event('online'))
  await Promise.resolve()
  assert.equal(calls.length, 4)
  kernel.disposePlugins()
  t.mock.timers.tick(60_000)
  document.dispatchEvent(new window.Event('visibilitychange'))
  assert.equal(calls.length, 4)
})

test('device presence updates in place without refreshing the QR or reviving a removed pairing', async t => {
  const start = setupClient(t, { visual: true })
  const now = Date.now()
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now })
  const device = { id: 'phone', mode: 'lan', name: 'iPhone · Safari', pairedAt: now, online: true, lastSeenAt: now }
  const lan = { url: 'http://192.168.0.2:12345/pair#next', image: 'data:image/gif;base64,AAAA' }
  let reads = 0
  let devices = [device]
  const polls: Array<ReturnType<typeof Promise.withResolvers<unknown>>> = []
  Object.assign(window, { __FLOWX_DESKTOP__: { page: 'device-link',
    async deviceLink() {
      reads++
      return { devices, lan, remote: { state: 'stopped' } }
    },
    pairedDevices() {
      const request = Promise.withResolvers<unknown>()
      polls.push(request)
      return request.promise
    },
  } })
  const kernel = await start(['ui-shell', 'flowx-device-link'])
  const sidebar = find('.fx-page-sidebar')
  const row = find('.fx-link-device')
  const label = find('.fx-link-presence')
  const time = find('.fx-link-device time')
  const button = find('.fx-link-device button')
  const qr = find('.fx-link-pair img')
  assert.equal(label.textContent, '在线')
  assert.equal(time.textContent, '刚刚')
  button.focus()
  sidebar.scrollTop = 36
  t.mock.timers.tick(16_000)
  polls[0].resolve([device])
  await Promise.resolve()
  assert.equal(time.textContent, '16 秒前')
  t.mock.timers.tick(44_000)
  polls[1].resolve([{ ...device, online: false }])
  await Promise.resolve()
  assert.equal(label.textContent, '离线')
  assert.equal(time.textContent, '1 分钟前')
  t.mock.timers.tick(2000)
  polls[2].resolve([{ ...device, lastSeenAt: Date.now() }])
  await Promise.resolve()
  assert.equal(label.textContent, '在线')
  assert.equal(time.textContent, '刚刚')
  assert.equal(find('.fx-link-device'), row)
  assert.equal(sidebar.scrollTop, 36)
  assert.equal(document.activeElement, button)
  assert.equal(find('.fx-link-pair img'), qr)
  assert.equal(reads, 1)
  let hidden = true
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden })
  document.dispatchEvent(new window.Event('visibilitychange'))
  t.mock.timers.tick(10_000)
  assert.equal(polls.length, 3)
  hidden = false
  document.dispatchEvent(new window.Event('visibilitychange'))
  await Promise.resolve()
  assert.equal(reads, 2)
  t.mock.timers.tick(2000)
  devices = []
  kernel.emit('invalidate', 'device-link')
  await Promise.resolve()
  polls[3].resolve([device])
  await Promise.resolve()
  assert.equal(find('.fx-link-device'), null)
  t.mock.timers.tick(20_000)
  assert.equal(polls.length, 4)
})

test('the device link icon follows any online device on other tabs without reading pairing links', async t => {
  const start = setupClient(t, { visual: true })
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const phone = { id: 'phone', mode: 'lan', name: 'iPhone', pairedAt: Date.now(), online: true, lastSeenAt: Date.now() }
  const laptop = { ...phone, id: 'laptop', mode: 'remote', name: 'Mac' }
  let devices = [phone, { ...laptop, online: false }]
  let reads = 0, links = 0
  Object.assign(window, { __FLOWX_DESKTOP__: {
    async pairedDevices() { reads++; return devices },
    async deviceLink() { links++; return { devices, lan: null, remote: { state: 'stopped' } } },
  } })
  const kernel = await start(['ui-shell', 'flowx-device-link'])
  const icon = find('[data-nav=device-link] svg')
  const online = () => !!find('[data-nav=device-link] .fx-link-online')
  assert.ok(online())
  assert.equal(links, 0)
  devices = devices.map(device => ({ ...device, online: false }))
  t.mock.timers.tick(2000)
  await Promise.resolve()
  assert.ok(!online())
  devices = [laptop]
  kernel.emit('invalidate', 'device-link')
  await Promise.resolve()
  assert.ok(online())
  assert.equal(links, 0)
  click('[data-nav=device-link]')
  await Promise.resolve()
  assert.ok(online())
  assert.equal(links, 1)
  devices = [{ ...laptop, online: false }]
  t.mock.timers.tick(2000)
  await Promise.resolve()
  assert.ok(!online())
  assert.equal(find('.fx-link-presence').textContent, '离线')
  assert.equal(reads, 4)
  click('[data-nav=settings]')
  await Promise.resolve()
  devices = [laptop]
  t.mock.timers.tick(2000)
  await Promise.resolve()
  assert.ok(online())
  assert.equal(find('[data-nav=device-link] svg'), icon)
  devices = []
  kernel.emit('invalidate', 'device-link')
  await Promise.resolve()
  assert.ok(!online())
  const done = reads
  t.mock.timers.tick(15_000)
  assert.equal(reads, done)
  assert.equal(links, 1)
})

test('more connection methods explains plugins and goes to the marketplace even from a cached install view', async t => {
  const start = setupClient(t)
  const copies: string[] = []
  Object.defineProperty(window.navigator, 'clipboard', { value: { writeText: (text: string) => copies.push(text) } })
  Object.assign(window, { __FLOWX_DESKTOP__: { async deviceLink() { return { devices: [], lan: null } } } })
  t.mock.method(globalThis, 'fetch', async () => Response.json({ plugins: [] }))
  await start(['ui-shell', 'flowx-device-link', 'flowx-plugins', { name: 'test-marketplace', url: moduleUrl(`
    export function apply(ctx) {
      ctx.provide('pluginMarketplace', () => {
        const node = document.createElement('article')
        node.textContent = '插件市场'
        return { node, activate() {}, deactivate() {}, syncSummary() {} }
      })
    }
  `) }])
  click('[data-nav=plugins]')
  await waitFor(() => find('.fx-plugins-page article'))
  click('[data-action=show-install]')
  assert.equal(find('.fx-plugins-page article'), null)
  click('[data-nav=device-link]')
  const page = find('.fx-link')
  page.scrollTop = 84
  const more = find('.fx-link-more')
  assert.equal(more.textContent, '更多互联方式')
  more.focus()
  more.click()
  const dialog = find('dialog')
  for (const text of ['插件市场', 'Flowx 智能体', '花生壳', 'frps', 'frpc']) assert.ok(dialog.textContent!.includes(text))
  const rows = Array.from(dialog.querySelectorAll<HTMLElement>('.fx-link-prompt'))
  const prompts = rows.map(row => row.querySelector('p')!.textContent)
  assert.equal(rows.length, 3)
  assert.match(prompts[0], /互联插件.*花生壳.*扫码/)
  assert.match(prompts[1], /互联插件.*frpc.*frps/)
  assert.match(prompts[2], /云端部署 Flowx CLI.*认证.*HTTPS/)
  for (const row of rows) {
    assert.doesNotMatch(row.textContent, /用 Flowx 智能体构建/)
    row.querySelector<HTMLElement>('[aria-label=复制提示词]')!.click()
  }
  await Promise.resolve()
  assert.deepEqual(copies, prompts)
  assert.equal(find('dialog'), dialog)
  assert.equal(find('dialog [aria-label=复制提示词]').textContent, '已复制')
  click('dialog footer button')
  assert.equal(document.activeElement, more)
  assert.equal(page.scrollTop, 84)
  more.click()
  assert.equal(find('dialog .fx-btn-primary').textContent, '前往插件市场')
  click('dialog .fx-btn-primary')
  await waitFor(() => find('.fx-plugins-page article'))
  assert.equal(find('[data-action=show-marketplace]').getAttribute('aria-current'), 'page')
  assert.equal(find('dialog'), null)
})

test('pairing lifetime syncs in place, rolls back a failed save and bulk unpair uses the confirmed snapshot', async t => {
  const start = setupClient(t)
  const now = Date.now()
  const makeDevice = (id: string) => ({ id, mode: 'remote', name: 'iPhone · Safari', pairedAt: now,
    expiresAt: now + 3600_000, lastSeenAt: now, online: false })
  let devices = [makeDevice('a'), makeDevice('b')]
  let durationHours = 720
  const writes: object[] = []
  Object.assign(window, { __FLOWX_DESKTOP__: { page: 'device-link',
    async deviceLink(change?: { durationHours?: number; ids?: string[] }) {
      if (change) writes.push(change)
      if (change?.durationHours === 24) throw new Error('无法保存')
      if (change?.durationHours) durationHours = change.durationHours
      if (change?.ids) devices = devices.filter(d => !change.ids!.includes(d.id))
      return { durationHours, devices, lan: null, remote: { state: 'stopped' } }
    },
    async pairedDevices() { return devices },
  } })
  const kernel = await start(['ui-shell', 'flowx-device-link'])
  const control = await waitFor(() => find('.fx-link [role=combobox]:enabled'))
  const page = find('.fx-link')
  const row = find('.fx-link-device')
  assert.match(row.textContent!, /到期/)
  page.scrollTop = 48
  const choose = (value: string) => {
    control.click()
    Array.from(document.querySelectorAll<HTMLElement>('[role=option]')).find(item => item.textContent === value)!.click()
  }
  assert.equal(control.textContent, '30 天')
  choose('7 天')
  await waitFor(() => !control.hasAttribute('aria-disabled') && durationHours === 168)
  assert.equal(document.activeElement, control)
  assert.equal(control.textContent, '7 天')
  choose('1 天')
  await waitFor(() => find('.fx-link [role=alert]').textContent === '无法保存')
  assert.equal(control.textContent, '7 天')
  durationHours = 1
  kernel.emit('invalidate', 'device-link')
  await waitFor(() => control.textContent === '1 小时')
  assert.equal(find('.fx-link-device'), row)
  assert.equal(find('.fx-link [role=combobox]'), control)
  assert.equal(page.scrollTop, 48)
  click('.fx-link-revoke-all')
  devices.push(makeDevice('c'))
  kernel.emit('invalidate', 'device-link')
  await waitFor(() => document.querySelectorAll('.fx-link-device').length === 3)
  click('dialog .fx-btn-danger')
  await waitFor(() => document.querySelectorAll('.fx-link-device').length === 1)
  assert.deepEqual(writes, [{ durationHours: 168 }, { durationHours: 24 }, { ids: ['a', 'b'] }])
  assert.deepEqual(devices.map(d => d.id), ['c'])
  assert.equal(find('.fx-link-revoke-all').hidden, true)
})
