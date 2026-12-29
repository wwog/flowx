/// <reference lib="dom" />
import assert from 'node:assert/strict'
import test from 'node:test'
import { zipSync } from 'fflate'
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

test('desktop stays within the current window and shows a native page only for its active tab', async t => {
  const mount = setupClient(t, { visual: true })
  const actions: string[] = []
  viewport(940)
  Object.assign(globalThis, { ResizeObserver: class { observe() {} disconnect() {} }, MutationObserver: window.MutationObserver })
  t.after(() => {
    Reflect.deleteProperty(globalThis, 'ResizeObserver')
    Reflect.deleteProperty(globalThis, 'MutationObserver')
  })
  Object.assign(window, { __FLOWX_DESKTOP__: {
    async resourcePage(_id: string, action: { type: string; url?: string }) {
      actions.push(action.type)
      return { url: action.url, title: 'Native', loading: false }
    },
  } })
  await mount(plugins)
  button('打开资源浏览器').click()
  assert.equal(window.innerWidth, 940)
  await waitFor(() => !find('.rb-panel').hidden)
  assert.equal(find('.rb-panel').style.width, '318px')
  tile('页面').click()
  const input = find('.rb-tools input') as HTMLInputElement
  input.value = 'localhost:3000'
  input.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter' }))
  await waitFor(() => find('.rb-tab').textContent === 'Native')
  assert.equal(input.value, 'http://localhost:3000/')
  button('收起资源浏览器').click()
  button('打开资源浏览器').click()
  assert.equal(window.innerWidth, 940)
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
  assert.equal(find('.rb-tab').textContent, '打开文件')
  assert.equal(find('.rb-crumb').textContent, '/')
  assert.equal(document.activeElement, find('.rb-browser input'))
  assert.equal(find('.rb-split').firstElementChild, find('.rb-view'))
  assert.equal(button('隐藏文件树').getAttribute('aria-pressed'), 'true')
  assert.deepEqual([...tree.querySelectorAll('[aria-expanded]')].map(b => b.getAttribute('aria-expanded')), ['false', 'true'])
  button('刷新').click()
  button('刷新').click()
  tree.scrollTop = 330
  pending.pop()!(entries('latest'))
  await waitFor(() => tree.querySelector('.rb-leaf')?.textContent === 'latest')
  pending.pop()!(entries('obsolete'))
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(tree.querySelector('.rb-leaf')?.textContent, 'latest')
  assert.equal(tree.scrollTop, 330)
})

test('resource controls have a 240ms tooltip with Escape dismissal, keyboard access and no native duplicate', async t => {
  const mount = setupClient(t, { visual: true })
  await mount(plugins)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const open = button('打开资源浏览器')
  const hover = (el: HTMLElement) => el.dispatchEvent(new window.MouseEvent('pointerover', { bubbles: true }))
  assert.equal(open.hasAttribute('title'), false)
  hover(open)
  t.mock.timers.tick(239)
  assert.equal(find('.rb-tip'), null)
  t.mock.timers.tick(1)
  assert.equal(find('.rb-tip').textContent, '打开资源浏览器')
  open.click()
  assert.equal(find('.rb-tip'), null)
  const expand = button('展开到完整视图')
  hover(expand)
  expand.dispatchEvent(new window.MouseEvent('pointerout', { bubbles: true }))
  t.mock.timers.tick(300)
  assert.equal(find('.rb-tip'), null)
  document.documentElement.setAttribute('data-fx-keyboard', '')
  expand.focus()
  t.mock.timers.tick(240)
  assert.equal(find('.rb-tip').textContent, '展开到完整视图')
  window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape' }))
  assert.equal(find('.rb-tip'), null)
  assert.equal(document.activeElement, expand)
})

test('filter, content search and changed files keep independent tree state across mode switches', async t => {
  const mount = setupClient(t, { visual: true })
  const path = '/project/.file'
  const entry = { name: '.file', path }
  const calls: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body))
    calls.push(url)
    if (url === '/api/file-picker/list') {
      assert.equal(body.hidden, true)
      return Response.json({ cwd: '/project', total: 1, entries: [entry] })
    }
    if (url === '/api/resources/changes') return Response.json({ entries: [{ ...entry, status: 'M' }] })
    assert.equal(url, '/api/resources/search')
    return Response.json({ entries: body.contents ? [{ ...entry, line: 12, excerpt: 'search match' }] : [entry] })
  })
  await mount(plugins)
  button('打开资源浏览器').click()
  tile('文件').click()
  await waitFor(() => find('.rb-leaf'))
  const tree = find('.rb-tree')
  const filter = find('.rb-browser input') as HTMLInputElement
  tree.scrollTop = 88
  const enter = (value: string) => { filter.value = value; filter.dispatchEvent(new window.Event('input')) }
  enter('.file')
  await waitFor(() => find('.rb-results-list [data-path]'))
  button('在文件中搜索').click()
  assert.equal(filter.value, '')
  enter('match')
  await waitFor(() => find('.rb-match'))
  assert.match(find('.rb-match').textContent!, /12.*search match/)
  button('显示文件树').click()
  assert.equal(filter.value, '.file')
  button('清除筛选').click()
  assert.equal(tree.scrollTop, 88)
  tree.querySelector('button')!.click()
  await waitFor(() => find('[data-status=M]'))
  assert.equal(calls.filter(url => url.endsWith('/changes')).length, 1)
  button('隐藏文件树').click()
  assert.ok(find('.rb-browser').hidden)
  button('显示文件树').click()
  assert.equal(tree.scrollTop, 88)
})

test('binary viewers switch between pictures, archive metadata and Office content without injecting markup', async t => {
  const mount = setupClient(t, { visual: true })
  const files = [
    ['image.png', 'image/png', {}],
    ['archive.zip', 'application/zip', { 'hello.txt': Buffer.from('ignored') }],
    ['sheet.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', {
      'xl/workbook.xml': Buffer.from('<workbook><sheet name="价格"/></workbook>'),
      'xl/sharedStrings.xml': Buffer.from('<sst><si><t>标价</t></si></sst>'),
      'xl/worksheets/sheet1.xml': Buffer.from('<sheet><row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1"><v>42</v></c></row></sheet>'),
    }],
    ['text.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', {
      'word/document.xml': Buffer.from('<doc><p><t>&lt;script&gt;test&lt;/script&gt;</t></p></doc>'),
    }],
  ] as const
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    const { path } = JSON.parse(String(init.body))
    if (url.endsWith('/list')) return Response.json({ cwd: '/dir', total: files.length,
      entries: files.map(([name]) => ({ path: '/dir/' + name, name })) })
    const [, mime, archive] = files.find(([name]) => path === '/dir/' + name)!
    return Response.json(mime === 'image/png' ? { image: 'data:image/png;base64,AA==' } :
      { mime, base64: Buffer.from(zipSync(archive)).toString('base64') })
  })
  await mount(plugins)
  button('打开资源浏览器').click()
  tile('文件').click()
  await waitFor(() => find('.rb-leaf'))
  const open = (name: string) => {
    if (find('.rb-browser').hidden) button('显示文件树').click()
    find('[data-path="/dir/' + name + '"]').click()
  }
  open('image.png')
  await waitFor(() => find('.rb-picture img'))
  open('archive.zip')
  await waitFor(() => find('.rb-archive'))
  assert.match(find('.rb-archive').textContent!, /hello.txt/)
  open('sheet.xlsx')
  await waitFor(() => find('.rb-office table'))
  assert.deepEqual([...document.querySelectorAll('.rb-office td')].map(td => td.textContent), ['标价', '', '42'])
  open('text.docx')
  await waitFor(() => find('.rb-office p'))
  assert.equal(find('.rb-office p').textContent, '<script>test</script>')
  assert.equal(find('.rb-office script'), null)
})

test('choosing a file tree root only offers selection, with no export or download actions', async t => {
  const mount = setupClient(t, { visual: true, unmountMs: 20 })
  t.mock.method(globalThis, 'fetch', async () => Response.json({ cwd: '/project', entries: [], total: 0 }))
  Object.assign(window.HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) { this.open = true },
    close(this: HTMLDialogElement) { this.open = false },
  })
  await mount([...plugins, 'flowx-file-picker'])
  button('打开资源浏览器').click()
  tile('文件').click()
  button('选择文件树根目录').click()
  const picker = await waitFor(() => find('.fx-file-picker'))
  assert.equal(picker.getAttribute('aria-label'), '选择文件树根目录')
  assert.deepEqual([...picker.querySelectorAll('footer button')].map(b => b.textContent), ['取消', '选择当前文件夹'])
  const choose = await waitFor(() => find('.fx-picker-confirm:enabled'))
  choose.click()
  await waitFor(() => !find('.fx-file-picker'))
  assert.equal(find('.rb-crumb').dataset.hint, '/project')
})
