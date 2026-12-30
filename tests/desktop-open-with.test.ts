/// <reference lib="dom" />
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test, { type TestContext } from 'node:test'
import { moduleUrl, setupClient } from './dom.ts'
import { sleep, waitFor } from './helpers.ts'

const plugin = { name: 'ui-open-with', url: moduleUrl(readFileSync(
  new URL('../src-tauri/plugins/ui-open-with/client.js', import.meta.url), 'utf8')) }
const get = (selector: string) => document.querySelector<HTMLElement>(selector)!
const button = (label: string) => get('button[aria-label="' + label + '"]')
const primary = () => get('.rb-open button')
const options = () => button('打开选项')
const menu = () => get('[role=menu][aria-label="使用应用打开"]')
const editors = [
  { id: 'vscode', label: 'VS Code', editor: true, icon: 'data:image/png;base64,AA==' },
  { id: 'zed', label: 'Zed', editor: true },
  { id: 'systemDefault', label: 'Default app' },
  { id: 'terminal', label: 'Terminal' },
]
const viewers = [{ id: 'preview', label: '预览' }]
type Call = { path: string, action: { type: string, target?: string, content?: string } }

async function workbench(t: TestContext, desktop = true) {
  const mount = setupClient(t, { visual: true, unmountMs: 20 })
  const calls: Call[] = []
  const preferences = new Map<string, string>()
  let finish!: (result: typeof editors) => void
  if (desktop) Object.assign(window, {
    __FLOWX_DESKTOP__: { label: 'main', plugins: [plugin] },
    __TAURI_INTERNALS__: {
      async invoke(command: string, call: Call) {
        assert.equal(command, 'file_action')
        calls.push(call)
        if (call.action.type === 'targets') {
          if (call.path.endsWith('slow.ts')) return new Promise<typeof editors>(resolve => { finish = resolve })
          if (call.path.endsWith('.png')) return viewers
          if (call.path.endsWith('deleted.ts')) throw '找不到文件'
          return editors
        }
        if (call.action.target === 'zed' && call.path.endsWith('error.ts')) throw '该应用已不可用'
      },
    },
  })
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url.startsWith('/flowx/storage/flowx-resource-browser?')) {
      const key = new URL(url, 'http://localhost').searchParams.get('key')!
      if (init.method === 'PUT') preferences.set(key, JSON.parse(String(init.body)).value)
      return Response.json({ value: preferences.get(key) })
    }
    const { path } = JSON.parse(String(init.body))
    if (url.endsWith('/list')) {
      const entries = ['start.ts', 'slow.ts', 'photo.png', 'error.ts', 'deleted.ts'].map(name => ({ name, path: path + '/' + name }))
      return Response.json({ cwd: path, entries, total: entries.length })
    }
    assert.equal(url, '/api/resources/file')
    if (path.endsWith('.png')) return Response.json({ image: 'data:image/png;base64,AA==' })
    return Response.json({ error: { message: '无法预览' } }, { status: path.endsWith('deleted.ts') ? 404 : 415 })
  })
  const kernel = await mount(['ui-shell', 'flowx-resource-browser'])
  await kernel.reloadQueue
  kernel.get('resourceBrowser').open({ path: '/project/start.ts' }, '/project')
  await waitFor(() => get('.rb-crumb')?.textContent === '/start.ts')
  const choose = (name: string) => get('[data-path="/project/' + name + '"]').click()
  return { kernel, calls, preferences, choose, resolve: () => finish(editors) }
}

test('browser file views have no native control or application discovery', async t => {
  const { kernel } = await workbench(t, false)
  assert.equal(kernel.get('fileOpener'), undefined)
  assert.equal(primary(), null)
  assert.equal(options(), null)
})

test('desktop split button opens the primary target, handles the keyboard and keeps the view in place', async t => {
  const { calls, preferences, kernel } = await workbench(t)
  await waitFor(() => button('使用 VS Code 打开'))
  assert.equal(primary().textContent, '打开')
  assert.equal(primary().querySelector('img')!.alt, '')
  const file = get('.rb-view').firstChild
  const tree = get('.rb-tree')
  tree.scrollTop = 42
  const before = calls.length
  kernel.emit('storage', { plugin: 'ui-shell', key: 'locale', preferences: { locale: 'en' } })
  assert.equal(button('Open with VS Code'), primary())
  assert.equal(button('Open options').dataset.hint, 'Open options')
  kernel.emit('storage', { plugin: 'ui-shell', key: 'locale', preferences: { locale: 'zh' } })
  assert.equal(calls.length, before)
  assert.equal(tree.scrollTop, 42)
  primary().click()
  assert.deepEqual(calls.at(-1), { path: '/project/start.ts', action: { type: 'open', target: 'vscode' } })
  const key = (target: HTMLElement, key: string) =>
    target.dispatchEvent(new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
  key(options(), 'ArrowDown')
  assert.equal(options().getAttribute('aria-expanded'), 'true')
  assert.deepEqual([...menu().querySelectorAll('[role=menuitem]')].map(b => b.textContent),
    ['VS Code', 'Zed', 'Default app', 'Terminal', '打开所在文件夹', '另存为…'])
  assert.equal(document.activeElement, button('VS Code'))
  key(menu(), 'End')
  assert.equal(document.activeElement, button('另存为…'))
  kernel.emit('storage', { plugin: 'ui-shell', key: 'locale', preferences: { locale: 'en' } })
  assert.equal(document.activeElement, button('Save as…'))
  assert.equal(button('Show in Finder').textContent, 'Show in Finder')
  kernel.emit('storage', { plugin: 'ui-shell', key: 'locale', preferences: { locale: 'zh' } })
  key(menu(), 'Escape')
  assert.equal(menu(), null)
  assert.equal(document.activeElement, options())
  for (const [label, action] of [['Terminal', 'open'], ['Default app', 'open'], ['打开所在文件夹', 'reveal'], ['另存为…', 'saveAs']]) {
    options().click()
    button(label).click()
    assert.equal(menu(), null)
    assert.equal(calls.at(-1)?.action.type, action)
    assert.equal(calls.at(-1)?.path, '/project/start.ts')
    assert.equal(calls.at(-1)?.action.content, undefined)
  }
  assert.equal(preferences.size, 0)
  options().click()
  button('Zed').click()
  await waitFor(() => preferences.get('preferredEditor') === 'zed')
  assert.equal(preferences.get('preferredEditor:/project'), 'zed')
  assert.equal(primary(), button('使用 Zed 打开'))
  preferences.set('preferredEditor:/project', 'vscode')
  kernel.emit('storage', { plugin: 'flowx-resource-browser', key: 'preferredEditor:/project' })
  await waitFor(() => button('使用 VS Code 打开'))
  assert.equal(get('.rb-view').firstChild, file)
  assert.equal(tree.scrollTop, 42)
  options().click()
  button('收起资源浏览器').click()
  assert.equal(menu(), null)
})

test('a stale target list cannot replace the next file, and failed launches do not become preferences', async t => {
  const { calls, preferences, choose, resolve } = await workbench(t)
  await waitFor(() => button('使用 VS Code 打开'))
  choose('slow.ts')
  await waitFor(() => calls.at(-1)?.path.endsWith('/slow.ts'))
  assert.ok(primary().hasAttribute('disabled'))
  choose('photo.png')
  await waitFor(() => button('使用 预览 打开'))
  resolve()
  await sleep(0)
  options().click()
  assert.equal(button('VS Code'), null)
  button('预览').click()
  assert.deepEqual(calls.at(-1), { path: '/project/photo.png', action: { type: 'open', target: 'preview' } })
  preferences.set('preferredEditor', 'vscode')
  preferences.set('preferredEditor:/project', 'uninstalled')
  choose('error.ts')
  await waitFor(() => button('使用 VS Code 打开'))
  options().click()
  button('Zed').click()
  await waitFor(() => get('.rb-error').textContent === '该应用已不可用')
  assert.equal(preferences.get('preferredEditor'), 'vscode')
  choose('deleted.ts')
  await waitFor(() => get('.rb-open').hidden)
  assert.equal(menu(), null)
})
