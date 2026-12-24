/// <reference lib="dom" />
import assert from 'node:assert/strict'
import { mkdirSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { moduleUrl, setupClient } from './dom.ts'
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
  const read = async () => (await url('/api/storage/usage?path=' + encodeURIComponent(outside))).json()
  const data = await read()
  assert.equal(data.partial, false)
  assert.equal(data.dataDir, dataDir)
  assert.deepEqual(data.workflows, [{ id: 'demo', name: '当前标题', bytes: statSync(sourcePath).size }])
  assert.deepEqual(data.plugins, [{ name: 'sample', dir: plugin, bytes: statSync(join(plugin, 'plugin.json')).size + 12 }])
  assert.equal(data.bytes.workflows, data.workflows[0].bytes)
  assert.equal(data.bytes.plugins, data.plugins[0].bytes)
  assert.equal(data.bytes.agent, 3)
  assert.ok(data.bytes.database >= statSync(join(dataDir, 'flowx.db')).size)
  assert.equal(data.total, Object.values<number>(data.bytes).reduce((sum, n) => sum + n))
  assert.doesNotMatch(JSON.stringify(data), /private|unrelated/)
  writeFileSync(join(dataDir, 'blobs', 'test'), 'abcdef')
  assert.equal((await read()).bytes.blobs, data.bytes.blobs + 6)
})

test('appearance applies fonts on boot, syncs other windows and resets each font independently', async t => {
  const start = setupClient(t)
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
  click('[data-section=appearance]')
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
  await waitFor(() => writes.length === 3)
  assert.match(font('sans'), /本地字体 2/)
  assert.deepEqual(writes, [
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
  assert.equal(writes.length, 3)
})

test('data management refreshes on demand and opens the selected workflow or plugin', async t => {
  const start = setupClient(t)
  Object.assign(window.HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) { this.open = true },
    close(this: HTMLDialogElement) { this.open = false },
  })
  Object.assign(window, { __FLOWX_DESKTOP__: { page: 'settings' } })
  let scans = 0
  const dir = '/sample/data/plugins/demo'
  t.mock.method(globalThis, 'fetch', async (path: string, init: RequestInit) => {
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
  await start(['ui-shell', 'ui-plugins', 'flowx-file-picker', { name: 'ui-workbench', url: moduleUrl(`
    export const inject = ['slots']
    export function apply(ctx) {
      ctx.slots.register('main', props => props.target?.definitionId || 'initial')
    }
  `) }])
  assert.equal(find('.fx-settings h1').textContent, '通用设置')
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
