/// <reference lib="dom" />
import assert from 'node:assert/strict'
import test from 'node:test'
import { setupClient } from './dom.ts'
import { waitFor } from './helpers.ts'

const plugins = ['ui-shell', 'flowx-resource-browser']
const find = (selector: string) => document.querySelector<HTMLElement>(selector)!
const button = (name: string) => find('button[aria-label="' + name + '"]')
const tile = (name: string) => [...document.querySelectorAll<HTMLButtonElement>('.rb-pane:not([hidden]) .rb-tiles button')]
  .find(b => b.textContent === name)!
function viewport(width: number) {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: width })
  window.dispatchEvent(new window.Event('resize'))
}

test('resource tabs preserve the main view, focus, independent inputs and scroll when switching or collapsing', async t => {
  const mount = setupClient(t, { visual: true })
  viewport(1400)
  const kernel = await mount(plugins)
  const main = find('main')
  const initial = main.firstChild
  button('打开资源浏览器').click()
  const panel = find('.rb-panel')
  assert.equal(panel.hidden, false)
  assert.equal(panel.style.width, '497px')
  assert.deepEqual([...panel.querySelectorAll('.rb-tiles button')].map(b => b.textContent), ['终端', '页面', '文件'])
  const input = find('.rb-field input') as HTMLInputElement
  assert.equal(document.activeElement, input)
  input.value = 'hello'
  const list = find('.rb-start')
  list.scrollTop = 120
  button('新建标签页').click()
  const tabs = panel.querySelectorAll<HTMLElement>('[role=tab]')
  assert.equal(tabs.length, 2)
  tabs[1].dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowLeft' }))
  assert.equal(document.activeElement, tabs[0])
  assert.equal(tabs[0].getAttribute('aria-selected'), 'true')
  button('展开到完整视图').click()
  assert.equal(main.inert, true)
  button('退出完整视图').click()
  assert.equal(main.inert, false)
  assert.equal(main.firstChild, initial)
  kernel.get('shell').navigate('settings')
  button('收起资源浏览器').click()
  assert.equal(panel.hidden, true)
  assert.equal(document.activeElement, button('打开资源浏览器'))
  button('打开资源浏览器').click()
  assert.equal(document.activeElement, input)
  assert.equal(input.value, 'hello')
  assert.equal(list.scrollTop, 120)
  viewport(410)
  assert.ok(panel.classList.contains('rb-full'))
  assert.ok(main.inert)
  viewport(1400)
  assert.ok(!panel.classList.contains('rb-full'))
  find('.rb-resize').dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowLeft' }))
  assert.equal(panel.style.width, '507px')
  assert.equal(find('.rb-start'), list)
  button('关闭 新标签页').click()
  button('关闭 新标签页').click()
  assert.ok(panel.hidden)
  assert.equal(kernel.get('shell').activeView(), 'settings')
})

test('desktop only asks for extra width when needed and shows a native page only for its active tab', async t => {
  const mount = setupClient(t, { visual: true })
  const widths: number[] = []
  const actions: string[] = []
  viewport(940)
  Object.assign(globalThis, { ResizeObserver: class { observe() {} disconnect() {} }, MutationObserver: window.MutationObserver })
  t.after(() => {
    Reflect.deleteProperty(globalThis, 'ResizeObserver')
    Reflect.deleteProperty(globalThis, 'MutationObserver')
  })
  Object.assign(window, { __FLOWX_DESKTOP__: {
    async ensureWidth(width: number) { widths.push(width); viewport(width) },
    async resourcePage(_id: string, action: { type: string; url?: string }) {
      actions.push(action.type)
      return { url: action.url, title: 'Native', loading: false }
    },
  } })
  await mount(plugins)
  button('打开资源浏览器').click()
  assert.deepEqual(widths, [1102])
  await waitFor(() => !find('.rb-panel').hidden)
  assert.equal(find('.rb-panel').style.width, '340px')
  tile('页面').click()
  const input = find('.rb-tools input') as HTMLInputElement
  input.value = 'localhost:3000'
  input.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter' }))
  await waitFor(() => find('.rb-tab').textContent === 'Native')
  assert.equal(input.value, 'http://localhost:3000/')
  button('收起资源浏览器').click()
  button('打开资源浏览器').click()
  assert.deepEqual(widths, [1102])
  assert.equal(actions.filter(a => a === 'navigate').length, 1)
  button('关闭 Native').click()
  assert.equal(actions.at(-1), 'close')
})

test('proxy navigation stores history in the tab and never grants the embedded document same-origin access', async t => {
  const mount = setupClient(t, { visual: true })
  const visits: string[] = []
  t.mock.method(globalThis, 'fetch', async (path: string, init: RequestInit) => {
    assert.equal(path, '/api/resources/page')
    assert.equal(new Headers(init.headers).get('x-flowx-resource'), '1')
    const { url } = JSON.parse(String(init.body))
    visits.push(url)
    return Response.json({ url, content: '<script>window.danger=1</script><p>Hello</p>' })
  })
  await mount(plugins)
  button('打开资源浏览器').click()
  tile('页面').click()
  const input = find('.rb-tools input') as HTMLInputElement
  async function enter(url: string) {
    input.value = url
    input.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter' }))
    return waitFor(() => find('iframe') as HTMLIFrameElement)
  }
  const frame = await enter('https://example.org/')
  assert.equal(frame.getAttribute('sandbox'), 'allow-scripts')
  assert.match(frame.srcdoc, /Content-Security-Policy.*script-src 'nonce-/)
  assert.equal(document.querySelector('.rb-web script'), null)
  await enter('https://example.org/next')
  button('后退').click()
  await waitFor(() => visits.length === 3)
  assert.deepEqual(visits, ['https://example.org/', 'https://example.org/next', 'https://example.org/'])
})

test('file tree keeps the latest scroll position when a refresh finishes and ignores a stale result', async t => {
  const mount = setupClient(t, { visual: true })
  const pending: ((response: Response) => void)[] = []
  t.mock.method(globalThis, 'fetch', async (path: string, init: RequestInit) => {
    assert.equal(path, '/api/file-picker/list')
    assert.equal(new Headers(init.headers).get('x-flowx-file-picker'), '1')
    return new Promise<Response>(resolve => pending.push(resolve))
  })
  const entries = (name: string) => Response.json({ cwd: '/tmp', total: 1, entries: [{ path: '/tmp/' + name, name }] })
  await mount(plugins)
  button('打开资源浏览器').click()
  tile('文件').click()
  pending.shift()!(entries('first'))
  await waitFor(() => find('.rb-leaf'))
  const tree = find('.rb-tree')
  button('刷新').click()
  button('刷新').click()
  tree.scrollTop = 330
  pending.pop()!(entries('latest'))
  await waitFor(() => tree.textContent === 'latest')
  pending.pop()!(entries('obsolete'))
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(tree.textContent, 'latest')
  assert.equal(tree.scrollTop, 330)
})
