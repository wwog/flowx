import { setImmediate } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { zipSync } from 'fflate'
import { expectFields, expectLength } from './assertions.ts'
import {
  absent, all, expectAttribute, expectStyle, expectText, find, fire, keyDown, mockApi, mockDialogs, mouse,
  visualTest, wait,
} from './dom.ts'
import { waitFor } from './helpers.ts'

const plugins = ['ui-shell', 'flowx-resource-browser']
const button = (name: string) => find('button[aria-label="' + name + '"]')
const tile = (name: string) => [...document.querySelectorAll<HTMLButtonElement>('.rb-pane:not([hidden]) .rb-tiles button')]
  .find(b => b.textContent === name)!
function launchUrl(url: string) {
  const input = find('.rb-pane:not([hidden]) .rb-launch input') as HTMLInputElement
  input.value = url
  fire(input, 'input')
  keyDown(input, 'Enter', { bubbles: false })
}
function viewport(width: number) {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: width })
  fire(window, 'resize')
}

visualTest('the resource toggle stays in the top right across pages and mirrors the left sidebar icon', async mount => {
  const compact = Object.assign(new window.EventTarget(), { matches: false })
  Object.assign(window, { matchMedia: () => compact, __FLOWX_DESKTOP__: {} })
  viewport(1200)
  const kernel = await mount(plugins)
  const left = find('.fx-nav-toggle')
  const right = button('打开资源浏览器')
  const close = button('收起资源浏览器')
  const svg = (control: HTMLElement) => control.querySelector('svg')!
  const path = (control: HTMLElement) => svg(control).querySelector('path')!
  expectAttribute(path(left), 'transform', 'translate(24 0) scale(-1 1)')
  for (const control of [right, close]) {
    assert.equal(path(control).getAttribute('d'), path(left).getAttribute('d'))
    assert.ok(!path(control).hasAttribute('transform'))
    for (const key of ['width', 'height', 'stroke-width', 'stroke', 'aria-hidden']) {
      assert.equal(svg(control).getAttribute(key), svg(left).getAttribute(key))
    }
  }
  for (const narrow of [false, true]) {
    compact.matches = narrow
    fire(compact, 'change')
    for (const page of ['settings', 'main']) {
      kernel.get('shell').navigate(page)
      assert.equal(button('打开资源浏览器'), right)
      assert.equal(right.parentElement, find('.fx-shell'))
      expectStyle(right, { position: 'fixed', right: '10px' })
      right.click()
      assert.ok(right.hidden)
      close.click()
      assert.equal(document.activeElement, right)
    }
  }
})

visualTest('resource tabs preserve the main view, focus, independent inputs and scroll when switching or collapsing', async mount => {
  viewport(1400)
  const kernel = await mount(plugins)
  const main = find('main')
  const initial = main.firstChild
  button('打开资源浏览器').click()
  const panel = find('.rb-panel')
  assert.equal(panel.hidden, false)
  assert.equal(panel.style.width, '497px')
  const tiles = [...panel.querySelectorAll('.rb-tiles button')]
  assert.deepEqual(tiles.map(b => b.textContent), ['终端', '文件'])
  const navSize = window.getComputedStyle(find('.fx-nav-item-label')).fontSize
  for (const item of tiles) assert.equal(window.getComputedStyle(item).fontSize, navSize)
  const input = find<HTMLInputElement>('.rb-field input')
  assert.equal(document.activeElement, input)
  input.value = 'hello'
  const list = find('.rb-start')
  list.scrollTop = 120
  button('新建标签页').click()
  const tabs = panel.querySelectorAll<HTMLElement>('[role=tab]')
  expectLength(tabs, 2)
  tabs[1].dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowLeft' }))
  assert.equal(document.activeElement, tabs[0])
  expectAttribute(tabs[0], 'aria-selected', 'true')
  button('展开到完整视图').click()
  for (const size of [1400, 880, 1160, 904, 1400]) {
    viewport(size)
    assert.equal(panel.dataset.panelCover, 'main')
    assert.equal(find('.fx-shell-nav').inert, false)
    assert.equal(main.inert, true)
    assert.equal(button('退出完整视图').hidden, false)
  }
  button('退出完整视图').click()
  assert.equal(panel.style.width, '497px')
  assert.equal(find('.fx-shell-nav').inert, false)
  expectFields(main, { inert: false, firstChild: initial })
  kernel.get('shell').navigate('settings')
  button('收起资源浏览器').click()
  assert.equal(panel.hidden, true)
  assert.equal(document.activeElement, button('打开资源浏览器'))
  button('打开资源浏览器').click()
  assert.equal(document.activeElement, input)
  assert.equal(input.value, 'hello')
  assert.equal(list.scrollTop, 120)
  viewport(904)
  assert.equal(panel.dataset.panelCover, 'main')
  assert.ok(main.inert)
  assert.equal(find('.fx-shell-nav').inert, false)
  assert.equal(find('.fx-nav-list').inert, false)
  assert.ok(panel.classList.contains('rb-full'))
  assert.equal(button('退出完整视图').hidden, false)
  assert.equal(button('收起资源浏览器').hidden, true)
  assert.equal(panel.style.width, '')
  viewport(925)
  assert.ok(panel.classList.contains('rb-full'))
  viewport(926)
  assert.ok(!panel.classList.contains('rb-full'))
  assert.equal(button('展开到完整视图').hidden, false)
  assert.equal(button('收起资源浏览器').hidden, false)
  assert.equal(panel.dataset.panelCover, undefined)
  assert.equal(panel.style.width, '304px')
  assert.equal(main.inert, false)
  assert.equal(list.scrollTop, 120)
  assert.equal(document.activeElement, input)
  viewport(1400)
  keyDown(find('.rb-resize'), 'ArrowLeft', { bubbles: false })
  assert.equal(panel.style.width, '507px')
  assert.equal(find('.rb-start'), list)
  button('关闭 新标签页').click()
  button('关闭 新标签页').click()
  assert.ok(panel.hidden)
  assert.equal(kernel.get('shell').activeView(), 'settings')
})

visualTest('the resource panel follows the sidebar between docked and compact layouts', async mount => {
  const compact = Object.assign(new window.EventTarget(), { matches: false })
  Object.assign(window, { matchMedia: (query: string) => query.includes('760px') ? compact : { matches: false } })
  viewport(904)
  await mount(plugins)
  const nav = find('.fx-shell-nav')
  const list = find('.fx-nav-list')
  const panel = find('.rb-panel')
  Object.assign(find('main'), { animate() { assert.fail('the covered view must not slide across the sidebar') } })
  button('打开资源浏览器').click()
  for (const narrow of [false, true, false]) {
    compact.matches = narrow
    viewport(narrow ? 410 : 904)
    fire(compact, 'change')
    assert.equal(find('.fx-shell').classList.contains('fx-compact'), narrow)
    assert.equal(panel.dataset.panelCover, 'main')
    assert.equal(nav.inert, narrow)
    assert.equal(list.inert, narrow)
    assert.equal(find('main').inert, true)
    assert.equal(find('.fx-skip-main').inert, true)
  }
  button('退出完整视图').click()
  assert.ok(panel.hidden)
  assert.equal(document.activeElement, button('打开资源浏览器'))
  button('打开资源浏览器').click()
  assert.ok(panel.classList.contains('rb-full'))
  keyDown(panel, 'Escape', { bubbles: false })
  assert.ok(panel.hidden)
  assert.equal(panel.dataset.panelCover, undefined)
  assert.equal(find('main').inert, false)
  assert.equal(find('.fx-skip-main').inert, false)
})

visualTest('new tabs follow the growing edge, fade only clipped content and never replay on reopen', async (mount, t) => {
  type ResizeCallback = (entries: { target: Element }[]) => void
  const callbacks = new Map<Element, ResizeCallback>()
  class Sizes {
    callback: ResizeCallback
    constructor(callback: ResizeCallback) { this.callback = callback }
    observe(element: Element) { callbacks.set(element, this.callback) }
    unobserve(element: Element) { callbacks.delete(element) }
    disconnect() {
      // The shell and the resource tabs use independent observers.
      for (const [element, callback] of callbacks) if (callback === this.callback) callbacks.delete(element)
    }
  }
  Object.assign(globalThis, { ResizeObserver: Sizes })
  Object.assign(window, { ResizeObserver: Sizes })
  t.after(() => { Reflect.deleteProperty(globalThis, 'ResizeObserver') })
  function resize(target: HTMLElement) {
    callbacks.get(target)!([{ target }])
  }
  const animation = Promise.withResolvers<void>()
  Object.assign(window.HTMLElement.prototype, { getAnimations: () => [{ finished: animation.promise }] })
  await mount(plugins)
  button('打开资源浏览器').click()
  const strip = find('.rb-tabs')
  const first = find('.rb-tab')
  assert.equal(first.className, 'rb-tab')
  const add = button('新建标签页')
  add.click()
  add.click()
  const last = strip.lastElementChild as HTMLElement
  assert.match(last.className, /rb-enter/)
  let width = 52
  Object.defineProperties(strip, {
    clientWidth: { value: 180 }, scrollWidth: { get: () => 180 + width },
  })
  Object.defineProperties(last, { offsetLeft: { value: 180 }, offsetWidth: { get: () => width } })
  const fades = () => ['left', 'right'].map(side => strip.style.getPropertyValue('--rb-' + side))
  resize(last)
  assert.equal(strip.scrollLeft, 52)
  assert.deepEqual(fades(), ['40px', '0px'])
  width = 90
  resize(last)
  assert.equal(strip.scrollLeft, 90)
  const caption = last.querySelector('span')!
  Object.defineProperties(caption, { clientWidth: { value: 42 }, scrollWidth: { value: 60 } })
  resize(caption)
  assert.ok(caption.classList.contains('rb-truncated'))
  animation.resolve()
  await waitFor(() => last.className === 'rb-tab')
  strip.scrollLeft = 24
  fire(strip, 'scroll')
  assert.deepEqual(fades(), ['24px', '40px'])
  first.querySelector('button')!.click()
  assert.equal(strip.scrollLeft, 0)
  assert.deepEqual(fades(), ['0px', '40px'])
  last.querySelector<HTMLButtonElement>('.rb-tool')!.click()
  assert.equal(callbacks.has(last), false)
  width = 0
  resize(strip)
  assert.deepEqual(fades(), ['0px', '0px'])
  button('收起资源浏览器').click()
  button('打开资源浏览器').click()
  assert.ok([...strip.children].every(item => item.className === 'rb-tab'))
})

visualTest('closing a resource tab switches immediately and shrinks only its inert header from its current width', async mount => {
  await mount(plugins)
  button('打开资源浏览器').click()
  const add = button('新建标签页')
  add.click()
  add.click()
  const strip = find('.rb-tabs')
  const [first, middle, last] = [...strip.children] as HTMLElement[]
  const closing = Promise.withResolvers<void>()
  Object.defineProperties(strip, {
    clientWidth: { value: 220 }, scrollWidth: { get: () => middle.isConnected ? 264 : 220 },
  })
  Object.defineProperty(last, 'offsetLeft', { get: () => middle.isConnected ? 174 : 100 })
  Object.defineProperty(last, 'offsetWidth', { value: 90 })
  Object.assign(middle, {
    getBoundingClientRect: () => ({ width: 73.5 }),
    getAnimations: () => [{ finished: closing.promise }],
  })
  middle.classList.add('rb-enter')
  const select = middle.querySelector('button')!
  select.click()
  const pane = find('.rb-content > .rb-pane:not([hidden])')
  keyDown(select, 'Delete')
  await Promise.resolve()
  assert.equal(pane.isConnected, false)
  expectFields(middle, { inert: true, className: 'rb-tab rb-exit' })
  assert.equal(middle.style.getPropertyValue('--rb-exit-width'), '73.5px')
  expectLength(strip.querySelectorAll('[aria-selected=true]'), 1)
  assert.equal(document.activeElement, last.firstElementChild)
  assert.equal(strip.scrollLeft, 0, 'the next tab moves into view without a scroll jump')
  closing.resolve()
  await waitFor(() => !middle.isConnected)
  assert.deepEqual([...strip.children], [first, last])
  assert.equal(strip.scrollLeft, 0)

  // With reduced motion there is no CSS animation to await.
  Object.assign(first, { getBoundingClientRect: () => ({ width: 120 }), getAnimations: () => [] })
  first.dispatchEvent(new window.MouseEvent('auxclick', { button: 1 }))
  assert.equal(first.isConnected, false)
  assert.equal(document.activeElement, last.firstElementChild)
  last.querySelector<HTMLButtonElement>('.rb-tool')!.click()
  expectLength(strip.children, 0)
  assert.ok(find('.rb-panel').hidden)
})

visualTest('pointer closes hold the next target until the pointer leaves and reopening interrupts an exit', async (mount, t) => {
  await mount(plugins)
  button('打开资源浏览器').click()
  const add = button('新建标签页')
  add.click()
  const bar = find('.rb-bar')
  const strip = find('.rb-tabs')
  const first = find('.rb-tab')
  const closing = Promise.withResolvers<void>()
  Object.assign(first, {
    getBoundingClientRect: () => ({ width: 116 }),
    getAnimations: () => [{ finished: closing.promise }],
  })
  t.mock.method(bar, 'matches', (selector: string) => selector === ':hover')
  t.mock.timers.enable({ apis: ['setTimeout'] })
  first.querySelector('.rb-tool')!.dispatchEvent(new window.MouseEvent('click', { detail: 1 }))
  assert.equal(strip.style.getPropertyValue('--rb-held-width'), '116px')
  fire(bar, 'pointerleave')
  t.mock.timers.tick(299)
  assert.ok(strip.classList.contains('rb-hold'))
  t.mock.timers.tick(1)
  assert.equal(strip.style.getPropertyValue('--rb-held-width'), '')
  add.click()
  assert.equal(first.isConnected, false)
  closing.reject(new Error('animation cancelled'))
  await Promise.resolve()
  expectLength(strip.children, 2)
  assert.equal(strip.querySelector('.rb-exit'), null)
})

visualTest('terminal context menu opens an adjacent shell, keeps custom names and times its tooltip', async (mount, t) => {
  Object.assign(globalThis, { ResizeObserver: class { observe() {} disconnect() {} }, MutationObserver: window.MutationObserver })
  t.mock.method(window.HTMLCanvasElement.prototype, 'getContext', () => null)
  Object.assign(window, { matchMedia: () => new window.EventTarget() })
  t.after(() => {
    Reflect.deleteProperty(globalThis, 'ResizeObserver')
    Reflect.deleteProperty(globalThis, 'MutationObserver')
  })
  await mount(plugins)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  button('打开资源浏览器').click()
  tile('终端').click()
  const options = button('终端选项')
  mouse(options, 'pointerover')
  t.mock.timers.tick(239)
  absent('.fx-tooltip')
  t.mock.timers.tick(1)
  expectText('.fx-tooltip', '终端选项')
  options.click()
  button('查找终端输出').click()
  assert.equal(document.activeElement, find('.rb-find input'))
  button('关闭查找').click()
  const tab = find('[role=tab]')
  mouse(tab, 'contextmenu')
  button('打开新终端').click()
  assert.deepEqual([...document.querySelectorAll('[role=tab]')].map(el => el.textContent), ['终端 1', '终端 2'])
  mouse(tab, 'dblclick')
  const rename = find<HTMLInputElement>('.rb-tab input')
  rename.value = 'Build'
  keyDown(rename, 'Enter', { bubbles: false })
  button('关闭 终端 2').click()
  assert.equal(tab.textContent, 'Build')
  button('关闭 Build').click()
  assert.ok(find('.rb-panel').hidden)
})

visualTest('desktop keeps a live webview through popovers, zoom, collapse and restore', async mount => {
  const actions: string[] = []
  const zoom: number[] = []
  const queries: string[] = []
  let pageId = ''
  viewport(940)
  Object.assign(window, { __FLOWX_DESKTOP__: {
    async resourcePage(_id: string, action: { type: string; url?: string; zoom: number; query: string }) {
      pageId = _id
      actions.push(action.type)
      if (action.type === 'zoom') zoom.push(action.zoom)
      if (action.type === 'prepare') return { partition: 'flowx-page-test' }
      if (action.type === 'find') {
        queries.push(action.query)
        return { found: false }
      }
      return { url: action.url, title: 'Native', loading: false }
    },
  } })
  await mount(plugins)
  button('打开资源浏览器').click()
  assert.equal(window.innerWidth, 940)
  await waitFor(() => !find('.rb-panel').hidden)
  assert.equal(find('.rb-panel').style.width, '318px')
  launchUrl('localhost:3000')
  const surface = find('.rb-web')
  await waitFor(() => !!surface.querySelector('webview'))
  const guest = find('.rb-web > webview')
  expectAttribute(guest, 'partition', 'flowx-page-test')
  expectAttribute(guest, 'src', 'about:blank')
  assert.deepEqual(actions, ['prepare'])
  fire(guest, 'dom-ready')
  const input = find<HTMLInputElement>('.rb-tools input')
  await waitFor(() => find('.rb-tab').textContent === 'Native')
  assert.equal(input.value, 'localhost:3000')
  input.focus()
  assert.equal(input.value, 'http://localhost:3000/')
  assert.equal(zoom.at(-1), 1)
  button('浏览器选项').click()
  assert.equal(surface.firstElementChild, guest)
  assert.equal(surface.querySelector('img'), null)
  button('放大').click()
  assert.equal(button('重置缩放比例').textContent, '110%')
  button('在页面中查找').click()
  await waitFor(() => zoom.at(-1) === 1.1 && surface.firstElementChild === guest)
  const field = find<HTMLInputElement>('.rb-find input')
  field.value = 'missing'
  fire(field, 'input')
  await waitFor(() => find('.rb-find span').textContent === '0 个结果')
  assert.equal(queries.at(-1), 'missing')
  button('关闭查找').click()
  assert.equal(queries.at(-1), '')
  const nativeFind = (id: string) => window.dispatchEvent(new window.CustomEvent('flowx-page-shortcut', { detail: { id, key: 'f' } }))
  nativeFind('another-tab')
  assert.equal(find('.rb-find').hidden, true)
  nativeFind(pageId)
  assert.equal(find('.rb-find').hidden, false)
  button('关闭查找').click()
  button('浏览器选项').click()
  button('截取屏幕截图').click()
  button('浏览器选项').click()
  button('打印').click()
  assert.ok(actions.includes('screenshot') && actions.includes('print'))
  button('浏览器选项').click()
  button('浏览器选项').click()
  assert.ok(!actions.some(action => ['preview', 'layout', 'hide'].includes(action)))
  assert.equal(actions.filter(action => action === 'screenshot').length, 1)
  assert.equal(surface.firstElementChild, guest)
  button('收起资源浏览器').click()
  button('打开资源浏览器').click()
  assert.equal(window.innerWidth, 940)
  assert.equal(surface.firstElementChild, guest)
  assert.ok(guest.isConnected)
  assert.equal(actions.filter(a => a === 'navigate').length, 1)
  button('关闭 Native').click()
  assert.equal(actions.at(-1), 'close')
})

visualTest('background webviews ignore the blank document and keep updating after a redirect and a title change', async (mount, t) => {
  const image = 'data:image/png;base64,AQID'
  const url = 'https://destination.example/page'
  let status = { url: 'about:blank', title: 'about:blank', loading: true }
  let visits: { url: string; title: string; image: string }[] = []
  mockApi(t, (_path, init) => {
    if (init.method === 'PUT') visits = JSON.parse(String(init.body)).value
    return { value: visits }
  })
  Object.assign(window, { __FLOWX_DESKTOP__: {
    async resourcePage(_id: string, action: { type: string }) {
      if (action.type === 'prepare') return { partition: 'flowx-page-background' }
      if (action.type === 'favicon') return { url, image }
      return status
    },
  } })
  const kernel = await mount(plugins)
  button('打开资源浏览器').click()
  const active = find('.rb-tab [aria-selected=true]')
  const page = kernel.get('resourceBrowser').createPage('https://start.example/')
  const tab = find('.rb-tab [aria-selected=false]')
  await waitFor(() => !!find('.rb-web > webview'))
  const guest = find('.rb-web > webview')
  fire(guest, 'dom-ready')
  await page.view.ready
  assert.equal(tab.textContent, 'start.example')
  assert.deepEqual(visits, [])
  status = { url, title: '结果', loading: false }
  fire(guest, 'did-stop-loading')
  await waitFor(() => tab.querySelector('img')?.src === image)
  assert.equal(tab.textContent, '结果')
  assert.equal(tab.dataset.tooltip, url)
  expectAttribute(active, 'aria-selected', 'true')
  button('收起资源浏览器').click()
  status = { ...status, title: '新结果' }
  fire(guest, 'page-title-updated')
  await waitFor(() => visits[0]?.title === status.title)
  assert.equal(find('.rb-panel').hidden, true)
  assert.equal(tab.textContent, status.title)
  assert.deepEqual(visits, [{ url, title: status.title, image }])
})

visualTest('proxy navigation stores history in the tab and never grants the embedded document same-origin access', async (mount, t) => {
  const visits: string[] = []
  mockApi(t, (path, init) => {
    if (path === '/flowx/storage/flowx-resource-browser?key=history' || path === '/api/resources/favicon') return {}
    assert.equal(path, '/api/resources/page')
    assert.equal(new Headers(init.headers).get('x-flowx-resource'), '1')
    const { url } = JSON.parse(String(init.body))
    visits.push(url)
    return { url, content: '<script>window.danger=1</script><p>Hello</p>' }
  })
  await mount(plugins)
  button('打开资源浏览器').click()
  launchUrl('https://example.org/')
  const input = find<HTMLInputElement>('.rb-tools input')
  const frame = await wait<HTMLIFrameElement>('iframe')
  expectAttribute(frame, 'sandbox', 'allow-scripts')
  assert.match(frame.srcdoc, /Content-Security-Policy.*script-src 'nonce-/)
  absent('.rb-web script')
  input.focus()
  input.value = 'https://example.org/next'
  keyDown(input, 'Enter', { bubbles: false })
  await waitFor(() => find('iframe') !== frame && find('iframe'))
  button('后退').click()
  await waitFor(() => visits.length === 3)
  assert.deepEqual(visits, ['https://example.org/', 'https://example.org/next', 'https://example.org/'])
})

visualTest('the launcher opens a URL directly and page menus preserve the document through device changes', async (mount, t) => {
  let stored: { url: string }[] = []
  const visits: string[] = []
  mockApi(t, (path, init) => {
    if (path === '/api/resources/favicon') return { icon: null }
    if (path === '/flowx/storage/flowx-resource-browser?key=history') {
      if (init.method === 'PUT') stored = JSON.parse(String(init.body)).value
      return { value: stored }
    }
    assert.equal(path, '/api/resources/page')
    const { url } = JSON.parse(String(init.body))
    visits.push(url)
    return { url, content: '<title>Test page</title>' }
  })
  const kernel = await mount(plugins)
  button('打开资源浏览器').click()
  launchUrl('example.org')
  const key = (target: HTMLElement, key: string) =>
    target.dispatchEvent(new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
  const address = find<HTMLInputElement>('.rb-address input')
  function type(value: string) {
    address.focus()
    address.value = value
    fire(address, 'input')
  }
  type('javascript:alert(1)')
  key(address, 'Enter')
  expectLength(visits, 1)
  type('example.org')
  key(address, 'ArrowDown')
  assert.equal(address.getAttribute('aria-activedescendant'), find('[role=option]').id)
  key(address, 'Escape')
  const frame = await wait('.rb-web iframe')
  fire(frame, 'load')
  await waitFor(() => stored[0]?.url === 'https://example.org/')
  assert.equal(button('为此页面添加书签'), null)
  const options = button('浏览器选项')
  const site = button('查看网站信息')
  const external = find('.rb-address a')
  address.focus()
  const draft = address.value
  kernel.emit('storage', { plugin: 'ui-shell', key: 'locale', preferences: { locale: 'en' } })
  assert.equal(button('Browser options'), options)
  expectAttribute(address, 'aria-label', 'Address bar')
  expectText('.rb-devices option', 'Responsive')
  assert.equal(address.value, draft)
  assert.equal(document.activeElement, address)
  kernel.emit('storage', { plugin: 'ui-shell', key: 'locale', preferences: { locale: 'zh' } })
  assert.equal(button('浏览器选项'), options)
  assert.equal(find('.rb-web iframe'), frame)
  expectLength(visits, 1)
  options.focus()
  assert.equal(address.value, 'example.org')
  site.focus()
  site.click()
  expectAttribute(site, 'aria-expanded', 'true')
  key(find('.rb-popup'), 'Escape')
  expectAttribute(site, 'aria-expanded', 'false')
  assert.equal(document.activeElement, site)
  address.focus()
  assert.equal(address.value, 'https://example.org/')
  external.focus()
  assert.equal(document.activeElement, external)
  assert.equal(address.value, 'example.org')
  t.mock.timers.enable({ apis: ['setTimeout'] })
  mouse(options, 'pointerover')
  t.mock.timers.tick(239)
  absent('.fx-tooltip')
  t.mock.timers.tick(1)
  expectText('.fx-tooltip', '浏览器选项')
  t.mock.timers.reset()
  options.click()
  const menu = find('.rb-popup')
  assert.ok(!menu.textContent.includes('书签'))
  assert.equal(document.activeElement, button('在页面中查找'))
  t.mock.timers.enable({ apis: ['setTimeout'] })
  mouse(button('在页面中查找'), 'pointerover')
  t.mock.timers.tick(300)
  absent('.fx-tooltip')
  t.mock.timers.reset()
  key(menu, 'End')
  assert.equal(document.activeElement, button('使用服务代理'))
  key(menu, 'Escape')
  assert.equal(document.activeElement, options)
  options.click()
  button('显示设备工具栏').click()
  const width = find<HTMLInputElement>('[aria-label=视口宽度]')
  const height = find<HTMLInputElement>('[aria-label=视口高度]')
  assert.deepEqual([width.value, height.value], ['390', '844'])
  button('旋转视口').click()
  assert.deepEqual([width.value, height.value], ['844', '390'])
  button('退出设备工具栏模式').click()
  type('Flowx test')
  assert.equal(find('[role=option]').dataset.url, 'https://www.google.com/search?q=Flowx%20test')
  key(address, 'Escape')
  assert.equal(address.value, stored[0]!.url)
  assert.equal(find('.rb-web iframe'), frame)
  assert.deepEqual(visits, ['https://example.org/'])
  const tab = find('[role=tab]')
  mouse(tab, 'contextmenu')
  button('重命名标签页').click()
  const rename = find<HTMLInputElement>('.rb-tab input')
  rename.value = 'Example'
  key(rename, 'Enter')
  assert.equal(tab.textContent, 'Example')
  assert.equal(find('.rb-web iframe'), frame)
  options.click()
  button('使用服务代理').click()
  expectAttribute(find('.rb-web iframe'), 'sandbox', 'allow-scripts allow-forms')
  expectLength(visits, 1)
})

visualTest('a late native site icon updates the tab, open history menu and same-site visits without moving focus', async (mount, t) => {
  const url = 'https://example.org/'
  const image = 'data:image/png;base64,AQID'
  const icon = Promise.withResolvers<{ url: string; image: string }>()
  const calls: string[] = []
  let entries = [{ url: url + 'old', title: '旧页面', image: '' }, { url: 'https://other.org/', title: '其他', image: '' }]
  mockApi(t, (path, init) => {
    calls.push(path)
    if (init.method === 'PUT') entries = JSON.parse(String(init.body)).value
    return { value: entries }
  })
  Object.assign(window, { __FLOWX_DESKTOP__: {
    async resourcePage(_id: string, action: { type: string }) {
      if (action.type === 'prepare') return { partition: 'flowx-page-icon' }
      if (action.type === 'favicon') return icon.promise
      return { url, title: '网站', loading: false }
    },
  } })
  await mount(plugins)
  button('打开资源浏览器').click()
  launchUrl(url)
  await waitFor(() => !!find('.rb-web > webview'))
  fire(find('.rb-web > webview'), 'dom-ready')
  await waitFor(() => entries.length === 3)
  button('浏览器选项').click()
  button('历史记录').click()
  const row = button('网站')
  row.focus()
  icon.resolve({ url, image })
  await waitFor(() => entries.at(-1)?.image === image)
  assert.equal(document.activeElement, row)
  assert.equal(row.querySelector('img')?.src, image)
  assert.equal(button('旧页面').querySelector('img')?.src, image)
  assert.equal(button('其他').querySelector('img'), null)
  expectAttribute(find('[role=tab] img'), 'src', image)
  button('返回浏览器选项').click()
  button('清除历史记录').click()
  await waitFor(() => entries.length === 0)
  expectAttribute(find('[role=tab] img'), 'src', image)
  assert.ok(calls.every(path => path === '/flowx/storage/flowx-resource-browser?key=history'))
})

visualTest('new tab recalls six recent sites, filters titles and URLs and removes a visit without navigating', async (mount, t) => {
  const history = '/flowx/storage/flowx-resource-browser?key=history'
  const requests: string[] = []
  let entries = Array.from({ length: 7 }, (_, i) => ({
    title: '网站 ' + i, url: 'https://example.org/path/' + i, image: 'data:image/png;base64,AQID',
  }))
  mockApi(t, (path, init) => {
    if (path === history) {
      if (init.method === 'PUT') entries = JSON.parse(String(init.body)).value
      return { value: entries }
    }
    if (path === '/api/resources/search') return { entries: [] }
    assert.equal(path, '/api/resources/page')
    const { url } = JSON.parse(String(init.body))
    requests.push(url)
    return { url, content: '<title>Visited</title>' }
  })
  await mount(plugins)
  button('打开资源浏览器').click()
  const field = find<HTMLInputElement>('.rb-launch input')
  const list = find('.rb-results')
  const rows = () => list.querySelectorAll<HTMLElement>('.rb-visit')
  const key = (key: string, shiftKey = false) =>
    field.dispatchEvent(new window.KeyboardEvent('keydown', { key, shiftKey, bubbles: true, cancelable: true }))
  assert.equal(tile('页面'), undefined)
  assert.ok(list.hidden)
  field.click()
  await waitFor(() => rows().length === 6)
  assert.equal(rows()[0].dataset.url, entries[6].url)
  assert.equal(rows()[0].querySelector('img')?.src, entries[6].image)
  assert.equal(rows()[0].querySelector('small')?.textContent, '— example.org/path/6')
  rows()[0].querySelector('button')!.click()
  await waitFor(() => entries.length === 6)
  assert.equal(rows()[0].dataset.url, entries[5].url)
  key('ArrowDown')
  key('Delete', true)
  await waitFor(() => entries.length === 5)
  assert.ok(!entries.some(item => item.title === '网站 4'))
  key('Escape')
  assert.ok(list.hidden)
  assert.ok(!find('.rb-tiles').parentElement!.hidden)
  for (const query of ['网站 3', 'path/3']) {
    field.value = query
    fire(field, 'input')
    expectLength(rows(), 1)
    assert.equal(field.getAttribute('aria-activedescendant'), rows()[0].id)
  }
  assert.deepEqual(requests, [])
  key('Enter')
  const frame = await wait('.rb-web iframe')
  fire(frame, 'load')
  await waitFor(() => entries.at(-1)?.url === 'https://example.org/path/3')
  expectLength(entries, 5)
  assert.deepEqual(requests, ['https://example.org/path/3'])
  button('浏览器选项').click()
  button('清除历史记录').click()
  await waitFor(() => entries.length === 0)
  button('新建标签页').click()
  find('.rb-launch input').click()
  assert.ok(find('.rb-results').hidden)
})

visualTest('file tree keeps the latest scroll position when a refresh finishes and ignores a stale result', async (mount, t) => {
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
  await wait('.rb-leaf')
  const tree = find('.rb-tree')
  expectText('.rb-tab', '打开文件')
  expectText('.rb-crumb', '/')
  assert.equal(document.activeElement, find('.rb-browser input'))
  assert.equal(find('.rb-split').firstElementChild, find('.rb-view'))
  expectAttribute(button('隐藏文件树'), 'aria-pressed', 'true')
  assert.deepEqual([...tree.querySelectorAll('[aria-expanded]')].map(b => b.getAttribute('aria-expanded')), ['false', 'true'])
  button('刷新').click()
  button('刷新').click()
  tree.scrollTop = 330
  pending.pop()!(entries('latest'))
  await waitFor(() => tree.querySelector('.rb-leaf')?.textContent === 'latest')
  pending.pop()!(entries('obsolete'))
  await setImmediate()
  assert.equal(tree.querySelector('.rb-leaf')?.textContent, 'latest')
  assert.equal(tree.scrollTop, 330)
})

visualTest('resource tooltips skip visible labels and keep clipped captions and icon actions', async (mount, t) => {
  await mount(plugins)
  button('打开资源浏览器').click()
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const hover = (el: HTMLElement) => {
    mouse(el, 'pointerover')
    t.mock.timers.tick(240)
  }
  const caption = find('[role=tab] span')
  for (const el of [tile('终端'), tile('文件'), caption]) {
    hover(el)
    absent('.fx-tooltip')
  }
  Object.defineProperties(caption, { scrollWidth: { value: 60 }, clientWidth: { value: 42 } })
  hover(caption)
  expectText('.fx-tooltip', '新标签页')
  hover(button('关闭 新标签页'))
  expectText('.fx-tooltip', '关闭 新标签页')
  hover(find('.rb-resize'))
  expectText('.fx-tooltip', '拖动调整宽度，双击恢复默认宽度')
})

visualTest('resource controls have a 240ms tooltip with Escape dismissal, keyboard access and no native duplicate', async (mount, t) => {
  await mount(plugins)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const open = button('打开资源浏览器')
  const hover = (el: HTMLElement) => mouse(el, 'pointerover')
  assert.equal(open.hasAttribute('title'), false)
  hover(open)
  t.mock.timers.tick(239)
  absent('.fx-tooltip')
  t.mock.timers.tick(1)
  expectText('.fx-tooltip', '打开资源浏览器')
  open.click()
  absent('.fx-tooltip')
  const expand = button('展开到完整视图')
  hover(expand)
  mouse(expand, 'pointerout')
  t.mock.timers.tick(300)
  absent('.fx-tooltip')
  document.documentElement.setAttribute('data-fx-keyboard', '')
  expand.focus()
  t.mock.timers.tick(240)
  expectText('.fx-tooltip', '展开到完整视图')
  keyDown(window, 'Escape', { bubbles: false })
  absent('.fx-tooltip')
  assert.equal(document.activeElement, expand)
})

visualTest('filter, content search and changed files keep independent tree state across mode switches', async (mount, t) => {
  const path = '/project/.file'
  const entry = { name: '.file', path }
  const calls: string[] = []
  mockApi(t, (url, init) => {
    const body = JSON.parse(String(init.body))
    calls.push(url)
    if (url === '/api/file-picker/list') {
      assert.equal(body.hidden, true)
      return { cwd: '/project', total: 1, entries: [entry] }
    }
    if (url === '/api/resources/changes') return { entries: [{ ...entry, status: 'M' }] }
    assert.equal(url, '/api/resources/search')
    return { entries: body.contents ? [{ ...entry, line: 12, excerpt: 'search match' }] : [entry] }
  })
  await mount(plugins)
  button('打开资源浏览器').click()
  tile('文件').click()
  await wait('.rb-leaf')
  const tree = find('.rb-tree')
  const filter = find<HTMLInputElement>('.rb-browser input')
  tree.scrollTop = 88
  const enter = (value: string) => { filter.value = value; fire(filter, 'input') }
  enter('.file')
  await wait('.rb-results-list [data-path]')
  button('在文件中搜索').click()
  assert.equal(filter.value, '')
  enter('match')
  await wait('.rb-match')
  assert.match(find('.rb-match').textContent!, /12.*search match/)
  button('显示文件树').click()
  assert.equal(filter.value, '.file')
  button('清除筛选').click()
  assert.equal(tree.scrollTop, 88)
  tree.querySelector('button')!.click()
  await wait('[data-status=M]')
  expectLength(calls.filter(url => url.endsWith('/changes')), 1)
  button('隐藏文件树').click()
  assert.ok(find('.rb-browser').hidden)
  button('显示文件树').click()
  assert.equal(tree.scrollTop, 88)
})

visualTest('opening source files from the tree mounts the editor and localizes find and read-only Git views', async (mount, t) => {
  // CodeMirror measures the caret using Range, which jsdom does not lay out.
  Object.assign(window.Range.prototype, { getClientRects: () => [], getBoundingClientRect: () => new window.DOMRect() })
  Object.assign(globalThis, { MutationObserver: window.MutationObserver, Window: window.Window })
  t.after(() => {
    Reflect.deleteProperty(globalThis, 'MutationObserver')
    Reflect.deleteProperty(globalThis, 'Window')
  })
  const path = '/project/locale.js'
  const calls: string[] = []
  mockApi(t, url => {
    calls.push(url)
    if (url.endsWith('/list')) return { cwd: '/project', total: 1, entries: [{ name: 'locale.js', path }] }
    if (url.endsWith('/patch')) return { content: '@@ -1 +1 @@\n-old\n+new' }
    if (url.endsWith('/blame')) return { content: 'abc123 example' }
    assert.equal(url, '/api/resources/file')
    return { content: 'const greeting = "你好"', version: 'v1' }
  })
  const kernel = await mount(plugins)
  const language = (locale: string) => kernel.emit('storage', { plugin: 'ui-shell', key: 'locale', preferences: { locale } })
  button('打开资源浏览器').click()
  tile('文件').click()
  const entry = await wait('[data-path="/project/locale.js"]')
  entry.click()
  const editor = await waitFor(() => {
    expectText('.rb-error', '')
    return find('.cm-content')
  })
  expectAttribute(editor, 'aria-label', '编辑 locale.js')
  assert.equal(editor.textContent, 'const greeting = "你好"')
  button('在文件中查找').click()
  const search = () => find<HTMLInputElement>('.cm-search input[name=search]')
  assert.equal(search().placeholder, '查找')
  search().value = 'greeting'
  fire(search(), 'change')
  search().focus()
  language('en')
  assert.equal(find('.cm-content'), editor)
  expectAttribute(editor, 'aria-label', 'Edit locale.js')
  assert.equal(search().value, 'greeting')
  assert.equal(search().placeholder, 'Find')
  assert.equal(document.activeElement, search())
  expectAttribute(find('.cm-search input[name=replace]'), 'aria-label', 'Replace')
  expectAttribute(find('.rb-browser input'), 'aria-label', 'Filter files')
  expectAttribute(entry, 'aria-current', 'true')
  assert.deepEqual(calls, ['/api/file-picker/list', '/api/resources/file'])
  button('Close find').click()
  function choose(label: string) {
    button('File preview options').click()
    const items = all<HTMLButtonElement>('.rb-menu button')
    Array.from(items).find(item => item.textContent === label)!.click()
  }
  choose('Show changes')
  await wait('.rb-history')
  expectAttribute(find('.cm-content'), 'contenteditable', 'false')
  assert.match(find('.cm-content').textContent, /-old/)
  button('Back to file').click()
  await waitFor(() => !find('.rb-history'))
  choose('Git blame')
  await wait('.rb-history')
  language('zh')
  expectText('.rb-history span', 'Git 逐行追溯')
  assert.match(find('.cm-content').textContent, /abc123/)
  button('在文件中查找').click()
  assert.equal(search().placeholder, '查找')
  absent('.cm-search input[name=replace]')
})

visualTest('binary viewers switch between pictures, archive metadata and Office content without injecting markup', async (mount, t) => {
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
  const kernel = await mount(plugins)
  const language = (locale: string) => kernel.emit('storage', { plugin: 'ui-shell', key: 'locale', preferences: { locale } })
  button('打开资源浏览器').click()
  tile('文件').click()
  await wait('.rb-leaf')
  const open = (name: string) => {
    if (find('.rb-browser').hidden) button('显示文件树').click()
    find('[data-path="/dir/' + name + '"]').click()
  }
  open('image.png')
  const image = await wait('.rb-picture img')
  button('放大').click()
  const scale = find('.rb-scale').textContent
  language('en')
  assert.equal(find('.rb-picture img'), image)
  assert.equal(button('Fit window').textContent, scale)
  language('zh')
  open('archive.zip')
  await wait('.rb-archive')
  assert.match(find('.rb-archive').textContent!, /hello.txt/)
  open('sheet.xlsx')
  const table = await wait('.rb-office table')
  language('en')
  expectAttribute(find('.rb-office select'), 'aria-label', 'Sheet')
  expectText('.rb-office option', '价格')
  assert.equal(find('.rb-office table'), table)
  language('zh')
  assert.deepEqual([...document.querySelectorAll('.rb-office td')].map(td => td.textContent), ['标价', '', '42'])
  open('text.docx')
  await wait('.rb-office p')
  expectText('.rb-office p', '<script>test</script>')
  absent('.rb-office script')
})

visualTest('choosing a file tree root only offers selection, with no export or download actions', async (mount, t) => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({ cwd: '/project', entries: [], total: 0 }))
  mockDialogs()
  const kernel = await mount([...plugins, 'flowx-file-picker'])
  button('打开资源浏览器').click()
  tile('文件').click()
  button('选择文件树根目录').click()
  const picker = await wait('.fx-file-picker')
  expectAttribute(picker, 'aria-label', '选择文件树根目录')
  assert.deepEqual([...picker.querySelectorAll('footer button')].map(b => b.textContent), ['取消', '选择当前文件夹'])
  const choose = await wait('.fx-picker-confirm:enabled')
  const path = picker.querySelector<HTMLInputElement>('input[type=text]')!
  path.focus()
  kernel.emit('storage', { plugin: 'ui-shell', key: 'locale', preferences: { locale: 'en' } })
  await waitFor(() => picker.getAttribute('aria-label') === 'Choose root folder')
  assert.equal(document.activeElement, path)
  assert.equal(path.value, '/project')
  assert.equal(choose.textContent, 'Choose this folder')
  expectText('.rb-empty strong', 'Open file')
  choose.click()
  await waitFor(() => !find('.fx-file-picker'))
  assert.equal(find('.rb-crumb').dataset.tooltip, '/project')
})
