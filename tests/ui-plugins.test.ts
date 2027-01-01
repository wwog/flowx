/// <reference lib="dom" />
import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { clientPlugin, mockEventSource, moduleUrl, setupClient } from './dom.ts'
import { sleep, waitFor } from './helpers.ts'

const marketPlugins = ['flowx-marketplace', 'flowx-plugins', 'ui-shell']
const find = (selector: string) => document.querySelector<HTMLElement>(selector)!
const button = (selector: string) => document.querySelector<HTMLButtonElement>(selector)!

test('shell tooltips follow the current control across dialogs, responsive labels and dynamic updates', async t => {
  const kernel = await setupClient(t, { visual: true })(['ui-shell'])
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const tip = () => find('.fx-tooltip[role=tooltip]')
  const hover = (node: Element, pointerType = 'mouse') => {
    node.dispatchEvent(new window.PointerEvent('pointerover', { bubbles: true, pointerType }))
    t.mock.timers.tick(240)
  }
  const settings = button('.fx-open-settings')
  const theme = button('.fx-theme-picker')
  assert.equal(find('.fx-shell [title]'), null)
  hover(theme, 'touch')
  assert.equal(tip(), null)
  document.documentElement.classList.add('fx-page-switch')
  theme.dispatchEvent(new window.PointerEvent('pointerover', {
    bubbles: true, pointerType: 'mouse', relatedTarget: document.documentElement,
  }))
  t.mock.timers.tick(240)
  assert.equal(tip(), null, 'a stationary pointer during a page transition should not reopen the tooltip')
  document.documentElement.classList.remove('fx-page-switch')
  hover(settings)
  assert.equal(tip(), null, 'the full settings label is visible')
  settings.querySelector('span')!.style.display = 'none'
  hover(settings.querySelector('svg')!)
  assert.equal(tip().textContent, '设置')
  hover(theme)
  assert.equal(document.querySelectorAll('[role=tooltip]').length, 1)
  assert.equal(tip().textContent, theme.getAttribute('aria-label'))
  window.dispatchEvent(new window.Event('scroll'))
  assert.equal(tip(), null)

  const dialog = document.createElement('dialog')
  dialog.open = true
  dialog.innerHTML = '<button data-tooltip="更多详情">切换</button><span aria-label="已完成">已完成</span>'
  document.body.append(dialog)
  const control = dialog.querySelector('button')!
  hover(dialog.querySelector('span')!)
  assert.equal(tip(), null)
  hover(control)
  assert.equal(tip().parentElement, dialog)
  assert.equal(control.getAttribute('aria-describedby'), tip().id)
  control.dataset.tooltip = '新的说明'
  await Promise.resolve()
  assert.equal(tip(), null)
  assert.equal(control.hasAttribute('aria-describedby'), false)
  control.setAttribute('aria-describedby', 'existing')
  hover(control)
  assert.equal(tip().textContent, '新的说明')
  control.click()
  assert.equal(tip(), null)
  assert.equal(control.getAttribute('aria-describedby'), 'existing')
  hover(control)
  kernel.disposePlugins()
  assert.equal(tip(), null)
})

test('only vertical scroll panes reserve space, including the fallback for older WebKit', async t => {
  await setupClient(t)(['ui-shell'])
  const dialog = document.createElement('dialog')
  dialog.className = 'fx-modal'
  dialog.open = true
  document.body.append(dialog)
  const style = (node: Element) => window.getComputedStyle(node)
  assert.equal(style(dialog).scrollbarGutter, 'stable')
  dialog.innerHTML = '<div class="fx-scroll"><textarea></textarea></div>'
  assert.notEqual(style(dialog).scrollbarGutter, 'stable')
  const panes = [find('.fx-scroll'), find('textarea')]
  for (const name of ['fx-settings', 'fx-workflow-tree', 'fx-side-scroll', 'fx-run-results', 'fx-run-output', 'fx-dropdown-list']) {
    const pane = document.createElement('div')
    pane.className = name
    document.body.append(pane)
    panes.push(pane)
  }
  for (const pane of panes) {
    assert.equal(style(pane).scrollbarGutter, 'stable', pane.className)
    assert.equal(style(pane).overflowY, 'auto', pane.className)
  }

  // jsdom parses feature queries but doesn't apply them. Exercise the fallback cascade.
  const fallback = [...document.styleSheets].flatMap(sheet => [...sheet.cssRules])
    .find((rule): rule is CSSSupportsRule => 'conditionText' in rule && rule.conditionText === 'not (scrollbar-gutter: stable)')
  assert.ok(fallback)
  const sheet = document.createElement('style')
  sheet.textContent = [...fallback.cssRules].map(rule => rule.cssText).join('\n')
  document.head.append(sheet)
  for (const pane of panes) {
    assert.equal(style(pane).overflowY, 'scroll', pane.className)
    assert.equal(style(pane).overflowX, 'auto', pane.className)
  }
  assert.equal(style(dialog).overflowY, 'auto')
})

test('editable fields use the text cursor while controls keep the arrow and the canvas keeps its cursors', async t => {
  await setupClient(t)(['ui-shell'])
  find('.fx-shell-main').innerHTML = `
    <section class="fx-canvas-wrap">
      <div class="fx-canvas"><div class="fx-node"><span class="fx-port"></span></div>
        <button class="fx-next-step"></button></div>
      <div class="fx-zoom-bar"><button></button></div>
    </section>
    <a href="#">链接</a><textarea></textarea><input><input type="password"><input type="number">
    <div contenteditable><span>项目</span></div><input type="range"><input type="checkbox"><select></select>
    <details><summary>设置</summary></details>`
  const dialog = document.createElement('dialog')
  dialog.innerHTML = '<button>确认</button><input type="search">'
  document.body.append(dialog)
  dialog.open = true
  const cursor = (selector: string) => window.getComputedStyle(find(selector)).cursor
  assert.equal(cursor('.fx-nav-resizer'), 'col-resize')
  for (const selector of ['.fx-theme-picker', '.fx-zoom-bar button', 'a[href="#"]',
    'input[type=range]', 'input[type=checkbox]', 'select', 'summary', 'dialog button']) {
    assert.equal(cursor(selector), 'default', selector)
  }
  for (const selector of ['textarea', 'input:not([type])', 'input[type=password]', 'input[type=number]',
    '[contenteditable] span', 'dialog input']) {
    assert.equal(cursor(selector), 'text', selector)
  }
  find('dialog input').setAttribute('disabled', '')
  assert.equal(cursor('dialog input'), 'default')
  assert.equal(cursor('.fx-canvas'), 'grab')
  assert.equal(cursor('.fx-port'), 'crosshair')
  assert.equal(cursor('.fx-next-step'), 'pointer')
  find('.fx-node').classList.add('dragging')
  assert.equal(cursor('.fx-node'), 'grabbing')
})

test('the shell shows focus indicators only for keyboard navigation, including top-level dialogs', async t => {
  const kernel = await setupClient(t)(['ui-shell'])
  const root = document.documentElement
  const keyboard = () => root.hasAttribute('data-fx-keyboard')
  const press = (target: Element, key: string) =>
    target.dispatchEvent(new window.KeyboardEvent('keydown', { key, bubbles: true }))
  const pointer = (target: Element, pointerType: string) =>
    target.dispatchEvent(new window.PointerEvent('pointerdown', { pointerType, bubbles: true }))
  const themePicker = button('.fx-theme-picker')
  themePicker.focus()
  assert.equal(window.getComputedStyle(themePicker).outlineStyle, 'none')
  press(themePicker, 'Tab')
  assert.ok(keyboard())
  pointer(themePicker, 'mouse')
  assert.ok(!keyboard())
  assert.equal(document.activeElement, themePicker)
  const dialog = document.createElement('dialog')
  dialog.className = 'fx-modal'
  const input = document.createElement('textarea')
  const close = document.createElement('button')
  dialog.append(input, close)
  document.body.append(dialog)
  dialog.open = true
  input.focus()
  assert.equal(document.activeElement, input)
  assert.equal(window.getComputedStyle(input).outlineStyle, 'none')
  for (const key of ['a', ' ', 'Enter', 'ArrowLeft']) press(input, key)
  assert.ok(!keyboard())
  press(input, 'Tab')
  close.focus()
  assert.ok(keyboard())
  pointer(close, 'touch')
  assert.equal(window.getComputedStyle(close).outlineStyle, 'none')
  dialog.remove()
  themePicker.focus({ preventScroll: true })
  assert.ok(!keyboard())
  press(themePicker, 'ArrowRight')
  assert.ok(keyboard())
  kernel.disposePlugins()
  assert.ok(!keyboard())
  press(root, 'Tab')
  assert.ok(!keyboard())
})

test('Tab leaves text fields unoutlined and keeps keyboard indicators on other controls', async t => {
  await setupClient(t)(['ui-shell'])
  const dialog = document.createElement('dialog')
  dialog.open = true
  dialog.innerHTML = `
    <section>
      <input><input type="search"><input type="password"><input type="number"><input readonly>
      <textarea></textarea><textarea readonly></textarea><div contenteditable></div>
    </section>
    <footer>
      <input type="checkbox"><input type="radio"><input type="range"><select></select>
      <button class="fx-input fx-dropdown"></button>
    </footer>`
  document.body.append(dialog)
  button('.fx-theme-picker').dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Tab', bubbles: true }))
  const outline = (field: HTMLElement) => {
    field.focus()
    assert.equal(document.activeElement, field)
    return window.getComputedStyle(field).outlineStyle
  }
  for (const field of dialog.querySelectorAll<HTMLElement>('section > *')) {
    assert.equal(outline(field), 'none', field.outerHTML)
  }
  for (const control of dialog.querySelectorAll<HTMLElement>('footer > *')) {
    assert.equal(outline(control), 'solid', control.outerHTML)
  }
})

test('running badges follow the shared stream without opening pages or moving the navigation', async t => {
  const start = setupClient(t)
  const sources = mockEventSource(t)
  const shell = clientPlugin('ui-shell'), agent = clientPlugin('flowx-agent')
  const kernel = await start([shell, agent], { lastPage: 'plugins' }, '/flowx/client-events')
  assert.deepEqual(sources.map(source => source.url), ['/flowx/client-events'])
  const update = (type: string, runningChats: number, runningWorkflows: number) =>
    sources[0].emit(type, { activity: { runningChats, runningWorkflows } })
  const badge = (id: string) => find(`[data-nav="${id}"] .fx-nav-running`)
  const tab = button('[data-nav="agent"]')
  const sidebar = find('.fx-page-sidebar')
  tab.focus()
  sidebar.scrollTop = 218
  assert.equal(badge('agent'), null)
  update('hello', 3, 1)
  assert.equal(badge('agent').textContent, '3')
  assert.equal(badge('agent').getAttribute('aria-label'), '3 个会话正在运行')
  assert.equal(badge('main').textContent, '1')
  assert.equal(window.getComputedStyle(badge('main')).position, 'absolute')
  const previous = badge('main'), chats = badge('agent')
  update('activity', 120, 1)
  assert.equal(badge('main'), previous)
  assert.equal(badge('agent'), chats)
  assert.equal(badge('agent').textContent, '99+')
  assert.equal(badge('agent').getAttribute('aria-label'), '120 个会话正在运行')
  assert.equal(document.activeElement, tab)
  assert.equal(find('.fx-page-sidebar'), sidebar)
  assert.equal(sidebar.scrollTop, 218)
  assert.equal(kernel.get('shell').activeView(), 'plugins')
  await kernel.updateModules([shell])
  update('activity', 1, 0)
  await kernel.updateModules([shell, agent])
  assert.equal(badge('agent').textContent, '1')
  assert.equal(badge('main'), null)
  update('hello', 0, 0)
  assert.equal(find('.fx-nav-running'), null)
})

test('running popups load on demand, preserve rows and navigate to the chosen channel or run', async t => {
  const start = setupClient(t)
  const sources = mockEventSource(t)
  const kernel = await start(['ui-shell', 'flowx-agent'], { lastPage: 'plugins' }, '/flowx/client-events')
  const visits: unknown[] = []
  t.mock.method(kernel.get('shell'), 'navigate', (...args: unknown[]) => visits.push(args))
  const chats = [
    { id: 'wx', title: '微信', project: 'p', projectName: 'flowx', channel: '微信' },
    { id: 'tg', title: 'Telegram', project: 'p', projectName: 'flowx', channel: 'Telegram' },
  ]
  const runs = ['first', 'second'].map(runId => ({ runId, definitionId: 'one', title: '早报' }))
  const urls: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    urls.push(url)
    return Response.json(url === '/api/agent/running' ? { chats } : { runs })
  })
  const update = () => sources[0].emit('activity', { activity: { runningChats: chats.length, runningPersonal: chats.length, runningWorkflows: runs.length } })
  update()
  assert.deepEqual(urls, [])
  assert.equal(find('[data-nav="agent"] .fx-nav-running'), null)
  const agent = button('[data-nav="personal"]'), main = button('[data-nav="main"]')
  const hover = (node: Element) => node.dispatchEvent(new window.PointerEvent('pointerenter', { pointerType: 'mouse' }))
  const key = (node: Element, key: string) => node.dispatchEvent(new window.KeyboardEvent('keydown', { key, bubbles: true }))
  hover(agent.querySelector('.fx-nav-running')!)
  const tg = await waitFor(() => button('[data-chat-id="tg"]'))
  assert.equal(agent.getAttribute('aria-expanded'), 'true')
  assert.match(tg.textContent, /Telegram.*私聊.*flowx/)
  const list = find('.fx-running-list')
  agent.dispatchEvent(new window.PointerEvent('pointerleave', { pointerType: 'mouse' }))
  hover(find('.fx-running-panel'))
  list.scrollTop = 70
  chats.shift()
  update()
  await waitFor(() => !find('[data-chat-id="wx"]'))
  assert.equal(button('[data-chat-id="tg"]'), tg)
  assert.equal(list.scrollTop, 70)
  chats[0].title = '手机'
  sources[0].emit('invalidate', { key: 'running-chats' })
  await waitFor(() => tg.textContent.includes('手机'))
  assert.deepEqual(visits, [])
  tg.click()
  assert.equal(find('.fx-running-panel'), null)
  assert.equal(agent.getAttribute('aria-expanded'), 'false')
  assert.deepEqual(visits, [['personal', { project: 'p', chat: 'tg' }]])

  main.focus()
  key(main, 'ArrowDown')
  const first = await waitFor(() => button('[data-run-id="first"]'))
  assert.equal(document.activeElement, first)
  key(first, 'ArrowDown')
  const second = button('[data-run-id="second"]')
  assert.equal(document.activeElement, second)
  assert.match(second.textContent, /早报.*second/)
  key(second, 'Escape')
  assert.equal(document.activeElement, main)
  assert.equal(find('.fx-running-panel'), null)
  button('[data-nav="main"] .fx-nav-running').click()
  const chosen = await waitFor(() => button('[data-run-id="second"]'))
  chosen.click()
  assert.deepEqual(visits[1], ['main', { definitionId: 'one', runId: 'second' }])
  assert.deepEqual(urls, ['/api/agent/running', '/api/agent/running', '/api/agent/running', '/api/status/runs', '/api/status/runs'])
  hover(main.querySelector('.fx-nav-running')!)
  runs.length = 0
  update()
  assert.equal(find('.fx-running-panel'), null)
  assert.equal(main.hasAttribute('aria-expanded'), false)
})

test('running list coalesces changes during a request and drops late results after switching tabs', async t => {
  const start = setupClient(t)
  const sources = mockEventSource(t)
  await start(['ui-shell', 'flowx-agent'], { lastPage: 'plugins' }, '/flowx/client-events')
  const requests: { signal: AbortSignal; reply: (res: Response) => void }[] = []
  t.mock.method(globalThis, 'fetch', (_: string, { signal }: RequestInit) =>
    new Promise<Response>(reply => requests.push({ signal: signal!, reply })))
  const update = (runningWorkflows: number) => sources[0].emit('activity', { activity: { runningChats: 1, runningWorkflows } })
  update(1)
  find('[data-nav="main"] .fx-nav-running').click()
  update(2)
  update(3)
  assert.equal(requests[0].signal.aborted, false)
  const run = { runId: 'older', definitionId: 'one', title: '早报' }
  requests[0].reply(Response.json({ runs: [run] }))
  await waitFor(() => requests.length === 2 && find('[data-run-id="older"]'))
  find('[data-nav="agent"] .fx-nav-running').click()
  assert.equal(requests[1].signal.aborted, true)
  requests[2].reply(Response.json({ chats: [{ id: 'wx', title: '普通项目会话' }] }))
  await waitFor(() => find('[data-chat-id="wx"]'))
  requests[1].reply(Response.json({ runs: [run] }))
  await sleep(0)
  assert.equal(find('.fx-running-panel [data-run-id]'), null)
  assert.ok(find('[data-chat-id="wx"]'))
  document.body.dispatchEvent(new window.PointerEvent('pointerdown', { bubbles: true }))
  assert.equal(find('.fx-running-panel'), null)
})

test('navigation moves one highlight, skips stale page updates and respects reduced motion', async t => {
  const start = setupClient(t)
  await start(['ui-shell'])
  const main = find('[data-nav="main"]')
  const plugins = find('[data-nav="plugins"]')
  main.click()
  const highlight = find('.fx-nav-highlight')
  let reduced = false
  let left = 8
  const slides: Keyframe[][] = []
  Object.assign(window, { matchMedia: () => ({ matches: reduced }) })
  Object.assign(highlight, {
    getBoundingClientRect: () => new window.DOMRect(left, 0, 56, 50),
    animate(frames: Keyframe[]) { slides.push(frames); return { cancel() {} } },
  })
  main.getBoundingClientRect = () => new window.DOMRect(8, 0, 56, 50)
  plugins.getBoundingClientRect = () => new window.DOMRect(182, 52, 56, 50)
  const updates: Array<() => void> = []
  const finishes: Array<() => void> = []
  Object.assign(document, {
    startViewTransition(update: () => void) {
      updates.push(update)
      const finished = new Promise<void>(resolve => finishes.push(resolve))
      return { ready: Promise.resolve(), finished, skipTransition: finishes.at(-1) }
    },
  })
  plugins.click()
  assert.equal(highlight.parentElement, plugins)
  assert.equal(slides[0][0].transform, 'translate(-174px, -52px) scaleX(1)')
  left = 80
  main.click()
  main.click()
  assert.equal(slides[1][0].transform, 'translate(72px, 0px) scaleX(1)')
  assert.equal(updates.length, 2)
  updates[1]()
  const sidebar = find('.fx-nav-children')
  assert.ok(sidebar)
  updates[0]()
  await Promise.resolve()
  assert.ok(sidebar.isConnected)
  assert.ok(document.documentElement.classList.contains('fx-page-switch'))
  finishes[1]()
  await Promise.resolve()
  assert.ok(!document.documentElement.classList.contains('fx-page-switch'))
  reduced = true
  plugins.click()
  assert.equal(highlight.parentElement, plugins)
  assert.equal(slides.length, 2)
  assert.equal(updates.length, 2)
  assert.ok(!sidebar.isConnected)
  main.click()
})

test('shell icon animations match registered owners, replay in place and respect reduced motion', async t => {
  const start = setupClient(t)
  const page = (name: string, id: string) => ({ name, url: moduleUrl(`
    export const inject = ['shell']
    export function apply(ctx) {
      ctx.shell.registerPage({ id: '${id}', sidebar: true, iconPath: 'M1 1h2' }, () => document.createElement('article'))
    }
  `) })
  const kernel = await start([
    'ui-shell', page('flowx-agent', 'agent'), page('flowx-apps', 'apps'),
    page('flowx-city-weather', 'city-weather'), page('flowx-rss', 'rss'),
    page('flowx-package-viewer', 'package-viewer'), page('other', 'weather'), page('flowx-device-link', 'device-link'),
  ])
  const plays: {
    part: SVGElement, frames: Keyframe[] | PropertyIndexedKeyframes,
    timing: KeyframeAnimationOptions | number, cancelled: boolean,
  }[] = []
  const morphs: SVGElement[] = []
  Object.assign(window.SVGElement.prototype, {
    beginElement(this: SVGElement) { morphs.push(this) },
    animate(this: SVGElement, frames: Keyframe[] | PropertyIndexedKeyframes, timing: KeyframeAnimationOptions | number) {
      const play = { part: this, frames, timing, cancelled: false }
      plays.push(play)
      return { cancel() { play.cancelled = true } }
    },
  })
  const tab = (id: string) => button(`[data-nav="${id}"]`)
  const activate = (id: string, action = () => tab(id).click()) => {
    const previous = plays.length
    action()
    assert.equal(tab(id).getAttribute('aria-current'), 'page')
    assert.ok(plays.slice(0, previous).every(play => play.cancelled))
    const current = plays.slice(previous)
    assert.ok(current.every(play => tab(id).contains(play.part) && !play.cancelled))
    return current.map(play => JSON.stringify(play.frames))
  }
  assert.match(activate('main')[0], /strokeDashoffset/)
  assert.match(activate('agent', () => kernel.get('shell').navigate('agent', { project: 'p' }))[0], /translateY/)
  const article = find('article')
  const sidebar = find('.fx-page-sidebar')
  sidebar.scrollTop = 120
  assert.equal(activate('agent').length, 2)
  assert.equal(find('article'), article)
  assert.equal(find('.fx-page-sidebar'), sidebar)
  assert.equal(sidebar.scrollTop, 120)
  const tiles = activate('apps')
  assert.equal(tiles.length, 4)
  assert.ok(tiles.every(frames => frames.includes('scale')))
  // The path itself springs back. Scaling the entire piece would move the corners.
  assert.deepEqual(activate('plugins'), [])
  const morph = morphs[0]
  assert.equal(morph, tab('plugins').querySelector('path > animate[attributeName="d"]'))
  const shapes = morph.getAttribute('values')!.split(';')
  const [square, bow, stretch] = shapes
  const offsets = morph.getAttribute('keyTimes')!.split(';').map(Number)
  assert.equal(morph.getAttribute('calcMode'), 'spline')
  assert.equal(morph.getAttribute('keySplines')!.split(';').length, shapes.length - 1)
  assert.doesNotMatch(square, /[aA]/)
  assert.match(square, /^M3 5.*H19.*V21.*H3.*V5.*Z$/)
  assert.ok(shapes.every(d => d.replace(/[^a-z]/gi, '') === square.replace(/[^a-z]/gi, '')))
  assert.equal(shapes.at(-1), morph.parentElement!.getAttribute('d'))
  assert.equal(offsets.length, shapes.length)
  assert.ok(offsets[2] * parseFloat(morph.getAttribute('dur')!) >= 450)
  const corners = (d: string) => d.match(/[HV][\d.]+Q[\d. ]+/g)
  assert.equal(corners(stretch)?.length, 4)
  for (const shape of shapes.slice(2)) assert.deepEqual(corners(shape), corners(stretch))
  // Signed distances from the centre, in top/right/bottom/left order.
  const tips = (d: string) => [...d.matchAll(/C([\d. ]+)S/g)].map((match, i) => {
    const point = match[1].split(' ').map(Number)
    return Math.abs(point[i % 2 ? 4 : 5] - 12)
  })
  assert.deepEqual(tips(bow), [9, 9, 10, 10])
  assert.deepEqual(tips(stretch), [11, 11, 11, 11])
  const rest = tips(shapes.at(-1)!)
  const rebounds = shapes.slice(shapes.lastIndexOf(stretch) + 1, -1).map(tips)
  assert.equal(rebounds.length, 6)
  for (const [i, sides] of rebounds.entries()) {
    for (const [side, centre] of rest.entries()) {
      const delta = sides[side] - centre
      assert.ok(i % 2 ? delta > 0 : delta < 0)
      if (i) assert.ok(Math.abs(delta) < Math.abs(rebounds[i - 1][side] - centre))
    }
  }
  assert.deepEqual(activate('plugins'), [])
  assert.equal(morphs.length, 2)
  assert.equal(tab('plugins').querySelectorAll('animate').length, 1)
  assert.match(activate('settings')[0], /360deg/)
  assert.ok(!morphs[1].isConnected)
  assert.match(activate('settings')[0], /360deg/)
  const weather = activate('city-weather')
  assert.match(weather[0], /rotate/)
  assert.match(weather[1], /translateX/)
  assert.equal(weather.length, 5)
  assert.ok(weather.slice(2).every(frames => frames.includes('translate(')))
  assert.deepEqual(activate('city-weather'), weather)
  assert.equal(activate('rss').length, 3)
  const link = activate('device-link')
  assert.equal(link.length, 4)
  assert.match(link[0], /scale/)
  assert.ok(link.slice(1, 3).every(frames => frames.includes('strokeDashoffset')))
  assert.match(link[3], /rotate/)
  assert.deepEqual(activate('device-link'), link)
  const unpack = activate('package-viewer')
  assert.ok(unpack.some(frames => frames.includes('scaleX')))
  assert.ok(unpack.some(frames => frames.includes('translateY')))
  for (const { timing } of plays.slice(-unpack.length)) {
    assert.ok(typeof timing === 'object')
    assert.equal(timing.direction, 'alternate')
    assert.equal(timing.iterations, 2)
  }
  const list = find('article')
  list.scrollTop = 90
  assert.deepEqual(activate('package-viewer'), unpack)
  assert.equal(find('article'), list)
  assert.equal(list.scrollTop, 90)
  assert.deepEqual(activate('weather'), [])
  assert.equal(tab('weather').querySelector('path')?.getAttribute('d'), 'M1 1h2')
  let reduced = true
  Object.assign(window, { matchMedia: () => ({ matches: reduced }) })
  for (const id of ['main', 'agent', 'apps', 'plugins', 'settings', 'settings', 'city-weather', 'rss', 'package-viewer', 'device-link']) {
    assert.deepEqual(activate(id), [])
  }
  assert.equal(morphs.length, 2)
  reduced = false
  await kernel.updateModules([
    kernel.plugins.get('ui-shell').entry, page('other', 'city-weather'), page('another', 'package-viewer'), page('different', 'device-link'),
  ])
  for (const id of ['city-weather', 'package-viewer', 'device-link']) {
    assert.deepEqual(activate(id), [])
    assert.equal(tab(id).querySelector('path')?.getAttribute('d'), 'M1 1h2')
  }
})

test('web navigation suppresses selection while editors and page content remain selectable', async t => {
  const start = setupClient(t)
  await start(['ui-shell'])
  find('.fx-page-sidebar').innerHTML = '<input type="search"><div contenteditable>项目</div>'
  find('.fx-shell-main').innerHTML = `
    <header class="fx-topbar"><input><div data-run-slot>日志</div></header>
    <header class="fx-titlebar"><textarea></textarea></header>
    <header><h1>页面</h1></header><div class="fx-settings-inner"><h1>设置</h1></div>
    <article><header>代码</header><p>正文</p></article>`
  const selection = (selector: string) => window.getComputedStyle(find(selector)).userSelect
  for (const selector of ['.fx-shell-nav', '.fx-brand-row', '.fx-nav-list', '.fx-topbar', '.fx-titlebar',
    'header:has(h1)', '.fx-settings-inner > h1']) {
    assert.equal(selection(selector), 'none', selector)
  }
  for (const selector of ['input[type=search]', '[contenteditable]', '.fx-topbar input', 'textarea', '[data-run-slot]']) {
    assert.equal(selection(selector), 'text', selector)
  }
  assert.notEqual(selection('article header'), 'none')
  assert.notEqual(selection('article p'), 'none')
  assert.equal(find('.fx-topbar').dispatchEvent(new window.MouseEvent('mousedown', {
    bubbles: true, cancelable: true, clientY: 22,
  })), true)
})

test('desktop drags on full title bars and unhandled presses in the first 50px', async t => {
  const start = setupClient(t)
  const calls: string[] = []
  Object.assign(window, { __FLOWX_DESKTOP__: {
    async startDragging() { calls.push('drag') },
    async toggleMaximize() { calls.push('maximize') },
  } })
  await start(['ui-shell'])
  const main = document.querySelector<HTMLElement>('.fx-shell-main')!
  const press = (node: Element, y: number, options: MouseEventInit = {}) =>
    node.dispatchEvent(new window.MouseEvent('mousedown', {
      bubbles: true, cancelable: true, composed: true, clientY: y, ...options,
    }))
  assert.equal(press(main, 49), false)
  assert.equal(press(document.querySelector('.fx-brand-row')!, 0, { detail: 2 }), false)
  assert.equal(press(main, 50), true)
  for (const init of [{ button: 2 }, { button: 1 }, { ctrlKey: true }, { shiftKey: true }]) {
    assert.equal(press(main, 10, init), true)
  }
  main.innerHTML = `<button><svg><path/></svg></button><a href="#"><b></b></a><input>
    <label><i></i></label><select></select><textarea></textarea>
    <div role="switch"><span></span></div><div contenteditable><i></i></div>
    <div tabindex="0"></div><div draggable="true"></div><div style="cursor:col-resize"></div>
    <div data-no-drag><small></small></div><div data-action="test"></div>`
  for (const node of document.querySelectorAll('.fx-shell-main *, .fx-theme-picker, .fx-nav-toggle, .fx-nav-resizer')) {
    assert.equal(press(node, 12), true, node.outerHTML)
  }
  main.addEventListener('mousedown', e => e.preventDefault(), { once: true })
  press(main, 20)
  assert.deepEqual(calls, ['drag', 'maximize'])
  main.innerHTML = `<header class="fx-topbar"><input><button><span></span></button>
    <div data-no-drag>日志</div><div contenteditable>名称</div></header>
    <section><header><div><h1>标题</h1></div></header></section>
    <div class="fx-settings-inner"><h1>设置</h1></div><article><header>正文</header></article>`
  const find = (selector: string) => main.querySelector<HTMLElement>(selector)!
  assert.equal(press(find('.fx-topbar'), 57), false)
  assert.equal(press(find('section h1'), 90, { detail: 2 }), false)
  assert.equal(press(find('.fx-settings-inner h1'), 82), false)
  assert.equal(press(find('article header'), 120), true)
  for (const node of main.querySelectorAll('.fx-topbar *')) assert.equal(press(node, 56), true)
  find('section').dataset.noDrag = ''
  assert.equal(press(find('section h1'), 30), true)
  assert.deepEqual(calls, ['drag', 'maximize', 'drag', 'maximize', 'drag'])
})

test('desktop navigation fits 5½ tabs by default and keeps at least five when resized', async t => {
  const start = setupClient(t)
  const compact = Object.assign(new window.EventTarget(), { matches: false })
  Object.assign(window, { matchMedia: () => compact, innerWidth: 1200 })
  const writes: Array<[string, number?]> = []
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(url, '/flowx/storage/ui-shell?key=navWidth')
    writes.push([init.method!, init.body ? JSON.parse(String(init.body)).value : undefined])
    return Response.json({ ok: true })
  })
  const kernel = await start(['ui-shell'])
  const nav = document.querySelector<HTMLElement>('.fx-shell-nav')!
  const handle = nav.querySelector<HTMLElement>('[role="separator"]')!
  const width = () => parseFloat(nav.style.getPropertyValue('--fx-nav-width'))
  const tab = window.getComputedStyle(nav.querySelector('.fx-nav-item')!)
  assert.equal(tab.width, '50px')
  assert.equal(tab.height, '50px')
  assert.equal(tab.flexGrow, '0')
  assert.equal(tab.flexShrink, '0')
  const listStyle = window.getComputedStyle(nav.querySelector('.fx-nav-list')!)
  assert.equal(listStyle.justifyContent, 'start')
  const gap = parseFloat(listStyle.gap)
  const navStyle = window.getComputedStyle(nav)
  const padding = parseFloat(navStyle.paddingLeft) + parseFloat(navStyle.paddingRight)
  const five = padding + 1 + 5 * parseFloat(tab.width) + 4 * gap
  const initial = five + gap + parseFloat(tab.width) / 2
  assert.equal(width(), initial)
  assert.equal(handle.getAttribute('aria-valuemin'), String(five))

  let captured: number | undefined
  handle.setPointerCapture = id => { captured = id }
  handle.hasPointerCapture = id => captured === id
  handle.releasePointerCapture = () => { captured = undefined }
  const pointer = (type: string, clientX: number, pointerId = 1) =>
    handle.dispatchEvent(new window.PointerEvent(type, { pointerId, clientX }))
  pointer('pointerdown', 295)
  pointer('pointermove', 345, 2)
  assert.equal(width(), initial)
  pointer('pointermove', 345)
  assert.equal(width(), initial + 50)
  assert.equal(writes.length, 0)
  pointer('pointermove', 10)
  assert.equal(width(), five)
  pointer('pointerup', 10)
  assert.equal(kernel.manifest.preferences.navWidth, five)
  pointer('pointermove', 500)
  assert.equal(width(), five)
  handle.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowRight' }))
  assert.equal(width(), five + 10)
  assert.equal(kernel.manifest.preferences.navWidth, five + 10)
  pointer('pointerdown', 280)
  pointer('pointermove', 1100)
  assert.equal(width(), 600)
  compact.matches = true
  compact.dispatchEvent(new window.Event('change'))
  assert.equal(captured, undefined)
  compact.matches = false
  compact.dispatchEvent(new window.Event('change'))
  pointer('pointermove', 300)
  assert.equal(width(), 600)
  handle.dispatchEvent(new window.MouseEvent('dblclick'))
  assert.equal(width(), initial)
  await waitFor(() => writes.length === 4, 'nav width persisted')
  assert.deepEqual(writes, [['PUT', five], ['PUT', five + 10], ['PUT', 600], ['DELETE', undefined]])
})

test('tab drags preview, cancel or save once without switching pages, and sync across windows', async t => {
  const start = setupClient(t)
  const compact = Object.assign(new window.EventTarget(), { matches: false })
  Object.assign(window, { matchMedia: () => compact })
  const writes: string[][] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(url, '/flowx/storage/ui-shell?key=navOrder')
    assert.equal(init.method, 'PUT')
    writes.push(JSON.parse(String(init.body)).value)
    return Response.json({ ok: true })
  })
  const kernel = await start(['ui-shell'])
  const list = document.querySelector<HTMLElement>('.fx-nav-list')!
  const order = () => Array.from(list.children, item => item.getAttribute('data-nav'))
  const plugins = list.querySelector<HTMLElement>('[data-nav="plugins"]')!
  const sidebar = document.querySelector('.fx-page-sidebar')!
  const pointer = (type: string, clientX: number, pointerId = 1, pointerType = 'mouse') =>
    plugins.firstElementChild!.dispatchEvent(new window.PointerEvent(type, {
      bubbles: true, pointerId, pointerType, clientX,
    }))
  const click = () => plugins.dispatchEvent(new window.MouseEvent('click', { bubbles: true, detail: 1 }))
  pointer('pointerdown', 80)
  pointer('pointermove', 20, 2)
  pointer('pointermove', 77)
  assert.equal(plugins.style.transform, '')
  pointer('pointermove', 25)
  assert.ok(plugins.classList.contains('dragging'))
  assert.equal(list.firstElementChild, plugins, 'the live grid previews the new slot')
  assert.equal(find('.fx-nav-ghost').style.transform, 'translate(-55px)')
  pointer('pointercancel', 25)
  assert.equal(find('.fx-nav-ghost'), null)
  assert.deepEqual(order(), ['main', 'plugins'])

  pointer('pointerdown', 80)
  pointer('pointermove', 25)
  window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape' }))
  pointer('pointerup', 25)
  assert.deepEqual(order(), ['main', 'plugins'])
  pointer('pointerdown', 80)
  pointer('pointermove', 25)
  assert.equal(writes.length, 0)
  pointer('pointerup', 25)
  click()
  assert.deepEqual(order(), ['plugins', 'main'])
  assert.deepEqual(writes, [['plugins', 'main']])
  assert.ok(sidebar.isConnected)
  assert.equal(list.querySelector('.fx-nav-highlight')?.parentElement?.dataset.nav, 'main')
  kernel.emit('storage', { plugin: 'ui-shell', key: 'navOrder' })
  assert.equal(list.firstElementChild, plugins, 'own write leaves the button in place')

  compact.matches = true
  compact.dispatchEvent(new window.Event('change'))
  assert.equal(list.previousElementSibling?.className, 'fx-shell-main')
  t.mock.timers.enable({ apis: ['setTimeout'] })
  pointer('pointerdown', 25, 1, 'touch')
  pointer('pointermove', 77, 1, 'touch')
  pointer('pointerup', 77, 1, 'touch')
  assert.deepEqual(order(), ['plugins', 'main'], 'a swipe does not reorder')
  pointer('pointerdown', 25, 1, 'touch')
  t.mock.timers.tick(310)
  pointer('pointermove', 77, 1, 'touch')
  pointer('pointerup', 77, 1, 'touch')
  assert.deepEqual(order(), ['main', 'plugins'])
  plugins.focus()
  plugins.dispatchEvent(new window.KeyboardEvent('keydown', { bubbles: true, altKey: true, key: 'ArrowLeft' }))
  assert.deepEqual(order(), ['plugins', 'main'])
  assert.equal(document.activeElement, plugins)
  t.mock.timers.reset()
  await waitFor(() => writes.length === 3, 'tab moves persisted')
  pointer('pointerdown', 25)
  pointer('pointermove', 77)
  kernel.manifest.preferences = { navOrder: null }
  kernel.emit('storage', { plugin: 'ui-shell' })
  window.dispatchEvent(new window.PointerEvent('pointerup', { pointerId: 1, clientX: 77 }))
  assert.deepEqual(order(), ['main', 'plugins'])
  assert.equal(writes.length, 3)
  assert.ok(sidebar.isConnected)
  list.querySelector<HTMLElement>('[data-nav="plugins"]')!.click()
  assert.equal(list.querySelector('.active')?.getAttribute('data-nav'), 'plugins')
  list.querySelector<HTMLElement>('[data-nav="main"]')!.click()
})

async function tabGrid(t: TestContext, count: number) {
  const start = setupClient(t)
  let resize!: (width: number) => void
  let disconnected = false
  Object.assign(window, { ResizeObserver: class {
    constructor(callback: (entries: unknown[]) => void) {
      resize = width => callback([{ contentRect: { width } }])
    }
    observe() {}
    disconnect() { disconnected = true }
  } })
  const writes: string[][] = []
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    writes.push(JSON.parse(String(init.body)).value)
    return Response.json({ ok: true })
  })
  const kernel = await start(['ui-shell', { name: 'more-pages', url: moduleUrl(`
    export const inject = ['shell']
    export function apply(ctx) {
      for (let i = 0; i < ${count}; i++) {
        ctx.shell.registerPage({ id: 'page' + i }, () => document.createElement('article'))
      }
    }
  `) }])
  return { kernel, resize, writes, disconnected: () => disconnected }
}

test('two rows use the measured width and reserve the last slot only on overflow', async t => {
  const { kernel, resize, writes, disconnected } = await tabGrid(t, 10)
  const list = find('.fx-nav-list')
  const tab = (id: string) => find(`[data-nav="${id}"]`)
  const ids = (parent: Element) => Array.from(parent.querySelectorAll<HTMLElement>('[data-nav]'), node => node.dataset.nav)
  const order = ids(list)
  const sidebar = find('.fx-page-sidebar')
  sidebar.scrollTop = 167
  const last = tab('page9')
  resize(310)
  assert.equal(list.children.length, 12)
  assert.equal(find('.fx-nav-more'), null)
  resize(309)
  const more = find('.fx-nav-more')
  const panel = find('.fx-nav-overflow')
  assert.equal(list.children[9], more)
  assert.deepEqual(ids(panel), order.slice(9))
  assert.equal(panel.style.getPropertyValue('--fx-overflow-columns'), '3')
  resize(120)
  assert.equal(panel.style.getPropertyValue('--fx-overflow-columns'), '2')
  resize(309)
  assert.ok(panel.hidden)
  const hover = () => more.dispatchEvent(new window.PointerEvent('pointerenter', { pointerType: 'mouse' }))
  hover()
  assert.ok(!panel.hidden)
  assert.equal(more.getAttribute('aria-expanded'), 'true')
  window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape' }))
  assert.ok(panel.hidden)
  more.click()
  assert.equal(document.activeElement, tab('page7'))
  const shift = (key: string) => document.activeElement!.dispatchEvent(new window.KeyboardEvent('keydown', {
    key, altKey: true, bubbles: true,
  }))
  shift('ArrowLeft')
  assert.equal(list.children[8], tab('page7'))
  assert.equal(document.activeElement, tab('page7'))
  shift('ArrowRight')
  assert.equal(document.activeElement, panel.firstElementChild)
  await waitFor(() => writes.length === 2, 'keyboard moves persisted')
  assert.deepEqual(writes[1], order)
  assert.ok(!panel.hidden)
  assert.equal(sidebar.scrollTop, 167)
  assert.equal(find('.fx-page-sidebar'), sidebar)
  last.click()
  assert.ok(panel.hidden)
  assert.equal(last.getAttribute('aria-current'), 'page')
  assert.equal(find('.fx-nav-highlight').parentElement, more)
  resize(310)
  assert.equal(find('.fx-nav-highlight').parentElement, last)
  assert.equal(tab('page9'), last)
  assert.deepEqual(ids(list), order)
  assert.equal(writes.length, 2)
  kernel.disposePlugins()
  assert.ok(disconnected())
})

test('the overflow tab menu closes independently and hiding frees the last grid cell', async t => {
  const { kernel, resize, writes } = await tabGrid(t, 9)
  resize(258)
  const more = button('.fx-nav-more')
  more.click()
  const panel = find('.fx-nav-overflow')
  const tab = button('[data-nav=page8]')
  tab.focus()
  const key = (key: string) => document.activeElement!.dispatchEvent(new window.KeyboardEvent('keydown', {
    bubbles: true, cancelable: true, key, shiftKey: key === 'F10',
  }))
  assert.equal(key('F10'), false)
  assert.equal(document.activeElement, button('.fx-nav-menu [role=menuitem]'))
  key('Escape')
  assert.equal(find('.fx-nav-menu'), null)
  assert.equal(document.activeElement, tab)
  assert.equal(panel.hidden, false)
  key('ContextMenu')
  document.body.dispatchEvent(new window.PointerEvent('pointerdown', { bubbles: true }))
  assert.equal(find('.fx-nav-menu'), null)
  assert.equal(panel.hidden, true)
  assert.deepEqual(writes, [])
  more.click()
  tab.dispatchEvent(new window.MouseEvent('contextmenu', { bubbles: true, button: 2 }))
  button('[data-action=hide-view]').click()
  assert.equal(more.isConnected, false)
  assert.equal(tab.isConnected, false)
  assert.equal(find('.fx-nav-list').childElementCount, 10)
  assert.equal(kernel.get('shell').activeView(), 'main')
  assert.deepEqual(writes, [['page8']])
})

test('dragging across rows and the overflow panel previews, cancels and saves one shared order', async t => {
  const { kernel, resize, writes } = await tabGrid(t, 9)
  resize(258)
  const list = find('.fx-nav-list')
  const more = find('.fx-nav-more')
  const panel = find('.fx-nav-overflow')
  const order = () => Array.from(list.querySelectorAll<HTMLElement>('[data-nav]'), item => item.dataset.nav)
  const original = order()
  const sidebar = find('.fx-page-sidebar')
  sidebar.scrollTop = 89
  const main = find('[data-nav="main"]')
  list.getBoundingClientRect = () => new window.DOMRect(0, 0, 258, 111)
  more.getBoundingClientRect = () => new window.DOMRect(208, 52, 50, 50)
  panel.getBoundingClientRect = () => new window.DOMRect(135, 111, 123, 68)
  for (const item of list.querySelectorAll<HTMLElement>('[data-nav]')) {
    item.getBoundingClientRect = () => {
      const index = Array.from(item.parentElement!.children).indexOf(item)
      return panel.contains(item) ? new window.DOMRect(145 + index * 52, 120, 50, 50)
        : new window.DOMRect(index % 5 * 52, Math.floor(index / 5) * 52, 50, 50)
    }
  }
  const pointer = (type: string, clientX: number, clientY: number) =>
    main.dispatchEvent(new window.PointerEvent(type, { bubbles: true, pointerId: 1, clientX, clientY }))
  pointer('pointerdown', 25, 25)
  pointer('pointermove', 25, 77)
  assert.equal(list.children[5], main, 'a vertical move changes rows')
  pointer('pointermove', 233, 77)
  assert.ok(!panel.hidden)
  assert.equal(panel.firstElementChild, main)
  window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape' }))
  assert.deepEqual(order(), original)
  assert.ok(panel.hidden)
  assert.equal(writes.length, 0)

  pointer('pointerdown', 25, 25)
  pointer('pointermove', 233, 77)
  pointer('pointerup', 222, 145)
  assert.deepEqual(writes, [[...original.slice(1), 'main']])
  assert.equal(panel.lastElementChild, main)
  assert.equal(find('.fx-nav-highlight').parentElement, more)
  more.dispatchEvent(new window.PointerEvent('pointerenter', { pointerType: 'mouse' }))
  pointer('pointerdown', 222, 145)
  pointer('pointermove', 25, 77)
  pointer('pointerup', 25, 25)
  await waitFor(() => writes.length === 2, 'cross-grid drops persisted')
  assert.deepEqual(writes[1], original)
  assert.equal(find('.fx-nav-highlight').parentElement, main)
  assert.ok(panel.hidden)
  assert.equal(find('.fx-page-sidebar'), sidebar)
  assert.equal(sidebar.scrollTop, 89)
  kernel.manifest.preferences = { navOrder: writes[0] }
  kernel.emit('storage', { plugin: 'ui-shell', key: 'navOrder' })
  assert.equal(panel.lastElementChild, main)
  assert.equal(sidebar.scrollTop, 89)
  assert.equal(writes.length, 2)
})

test('sidebar waits out breakpoint jitter and reverses without replacing the page or animating width', async t => {
  const start = setupClient(t)
  const media = Object.assign(new window.EventTarget(), { matches: false })
  const reduced = { matches: false }
  Object.assign(window, { matchMedia: (query: string) => query.includes('760px') ? media : reduced })
  const kernel = await start(['ui-shell'], { navWidth: 340 })
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const shell = find('.fx-shell')
  const main = find('.fx-shell-main')
  const nav = find('.fx-shell-nav')
  const list = find('.fx-nav-list')
  const sidebar = find('.fx-page-sidebar')
  sidebar.scrollTop = 128
  const animations: Array<{
    frames: PropertyIndexedKeyframes, reversed: boolean, cancelled: boolean, onfinish?: () => void
  }> = []
  function animate(frames: PropertyIndexedKeyframes) {
    const animation = {
      frames, reversed: false, cancelled: false,
      reverse() { this.reversed = !this.reversed },
      cancel() { this.cancelled = true },
    }
    animations.push(animation)
    return animation
  }
  Object.assign(main, { animate })
  Object.assign(nav, { animate })
  function cross(narrow: boolean, elapsed = 125) {
    media.matches = narrow
    media.dispatchEvent(new window.Event('change'))
    t.mock.timers.tick(elapsed)
  }

  cross(true, 70)
  cross(false)
  assert.equal(animations.length, 0)
  assert.equal(list.parentElement, nav)
  cross(true)
  assert.ok(shell.classList.contains('fx-nav-moving'))
  assert.equal(list.parentElement, nav)
  assert.deepEqual(Object.keys(animations[0].frames), ['transform'])
  assert.match(String(animations[0].frames.transform), /340px/)
  assert.deepEqual(animations[1].frames, { opacity: [1, 0] })
  cross(false)
  assert.equal(animations.length, 2)
  assert.ok(animations.every(a => a.reversed))
  animations[0].onfinish!()
  assert.ok(animations.every(a => a.cancelled))
  assert.equal(list.parentElement, nav)
  assert.ok(!shell.classList.contains('fx-nav-moving'))

  cross(true)
  animations[2].onfinish!()
  assert.equal(list.parentElement, shell)
  assert.ok(shell.classList.contains('fx-compact'))
  cross(false)
  assert.deepEqual(animations[5].frames, { opacity: [0, 1] })
  animations[4].onfinish!()
  assert.ok(!shell.classList.contains('fx-compact'))
  assert.equal(list.parentElement, nav)
  assert.equal(find('.fx-page-sidebar'), sidebar)
  assert.equal(sidebar.scrollTop, 128)
  assert.equal(find('.fx-shell-main'), main)

  reduced.matches = true
  cross(true, 0)
  assert.equal(list.parentElement, shell)
  assert.equal(animations.length, 6)
  reduced.matches = false
  cross(false, 50)
  kernel.disposePlugins()
  t.mock.timers.tick(300)
  assert.equal(animations.length, 6)
})

test('overflowing titles scroll once at a constant speed, reset on exit and stop for editing', async t => {
  const start = setupClient(t)
  const reduced = { matches: false }
  Object.assign(window, { matchMedia: (query: string) => query.includes('reduced-motion') ? reduced : null })
  await start(['ui-shell'])
  const area = document.createElement('label')
  const text = document.createElement('input')
  text.dataset.scrollTitle = ''
  let width = 100
  Object.defineProperties(text, { clientWidth: { value: 100 }, scrollWidth: { get: () => width } })
  area.append(text)
  find('.fx-shell-main').append(area)
  const motions: { frames: Keyframe[], timing: KeyframeAnimationOptions, cancelled: boolean }[] = []
  Object.assign(text, {
    animate(frames: Keyframe[], timing: KeyframeAnimationOptions) {
      const motion = { frames, timing, cancelled: false, cancel() { this.cancelled = true } }
      motions.push(motion)
      return motion
    },
  })
  const hover = () => text.dispatchEvent(new window.PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' }))
  hover()
  assert.equal(motions.length, 0)
  width = 150
  hover()
  assert.deepEqual(motions[0].timing, { duration: 1250, easing: 'linear', fill: 'forwards' })
  assert.equal(motions[0].frames.at(-1)?.transform, 'translate3d(-50px,0,0)')
  hover()
  assert.equal(motions.length, 1, 'holding the pointer over the same label must not replay')
  text.dispatchEvent(new window.PointerEvent('pointerout', { bubbles: true }))
  assert.ok(motions[0].cancelled)
  assert.equal(text.style.width, '')
  assert.ok(!text.classList.contains('fx-reading-title'))
  width = 200
  hover()
  assert.equal(motions[1].timing.duration, 2500)
  text.focus()
  assert.ok(motions[1].cancelled)
  hover()
  assert.equal(motions.length, 2)
  text.blur()
  reduced.matches = true
  hover()
  assert.equal(motions.length, 2)
})

test('compact pages keep theme and settings in the same header and tabs across the entire footer', async t => {
  const start = setupClient(t)
  const compact = Object.assign(new window.EventTarget(), { matches: true })
  Object.assign(window, { matchMedia: () => compact, innerWidth: 422, __FLOWX_DESKTOP__: {} })
  await start(['ui-shell', { name: 'test-header', url: moduleUrl(`
    export const inject = ['slots', 'shell']
    export function apply(ctx) {
      ctx.slots.register('main', ({ navigation }) => {
        navigation.append(document.createElement('button'))
        const editor = document.createElement('div')
        editor.className = 'fx-editor'
        editor.innerHTML = '<div class="fx-workflow-title"><bdi>早报</bdi></div><div class="fx-main"></div>'
        return editor
      })
      ctx.shell.registerPage({ id: 'other', sidebar: true }, ({ sidebar }) => {
        sidebar.append(document.createElement('button'))
        return document.createElement('article')
      })
    }
  `) }])
  const theme = find('.fx-theme-picker')
  const settings = find('.fx-open-settings')
  const header = find('.fx-brand-row')
  const toggle = find('.fx-nav-toggle')
  const mark = find('.fx-nav-brand')
  const tabs = find('.fx-nav-list')
  const title = find('.fx-workflow-title bdi')
  const style = (node: HTMLElement) => window.getComputedStyle(node)
  for (const id of ['main', 'other', 'settings', 'main']) {
    find(`[data-nav="${id}"]`).click()
    assert.equal(find('.fx-brand-row'), header)
    assert.equal(style(header).gridArea, '1 / 1 / 2 / -1')
    assert.equal(style(mark).display, 'none')
    assert.equal(theme.parentElement, header)
    assert.equal(settings.parentElement, header)
    assert.equal(style(find('.fx-nav-trigger')).gridArea, '1 / 1')
    assert.equal(style(toggle).display, 'grid')
    assert.equal(style(theme).gridArea, '1 / 3')
    assert.equal(style(settings).gridArea, '1 / 4')
    assert.equal(style(tabs).gridArea, '3 / 1 / 4 / -1')
    assert.equal(style(tabs).justifyContent, 'safe center')
    if (id === 'main') {
      assert.equal(find('.fx-workflow-title bdi'), title)
      assert.equal(style(find('.fx-workflow-title')).gridArea, '1 / 2')
    }
  }
  toggle.click()
  assert.equal(style(toggle).visibility, 'hidden')
  assert.equal(style(mark).display, 'flex')
  assert.equal(style(theme).gridArea, '1 / 3')
  find('.fx-nav-scrim').click()
  assert.equal(style(toggle).visibility, 'visible')
  assert.equal(style(mark).display, 'none')
  compact.matches = false
  compact.dispatchEvent(new window.Event('change'))
  assert.equal(style(toggle).display, 'none')
  assert.equal(style(theme).gridArea, '1 / 2')
  assert.equal(style(mark).gridRow, '2')
  assert.equal(style(find('.fx-shell')).getPropertyValue('--fx-title-height'), '44px')
})

test('compact sidebar previews on hover and stays open after a click', async t => {
  const start = setupClient(t)
  const compact = Object.assign(new window.EventTarget(), { matches: true })
  Object.assign(window, { matchMedia: () => compact })
  await start(['ui-shell'])
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const toggle = find('.fx-nav-toggle')
  const trigger = find('.fx-nav-trigger')
  const main = find('.fx-shell-main')
  const nav = find('.fx-nav-list')
  const sidebar = find('.fx-page-sidebar')
  assert.ok(sidebar.inert)
  assert.equal(window.getComputedStyle(nav).userSelect, 'none')
  const pointer = (node: HTMLElement, type: string, init: PointerEventInit = {}) =>
    node.dispatchEvent(new window.PointerEvent(type, { pointerType: 'mouse', ...init }))
  const expanded = () => toggle.getAttribute('aria-expanded') === 'true'
  pointer(main, 'pointermove', { clientX: 1 })
  assert.ok(!expanded(), 'empty pages have no preview')
  const item = document.createElement('button')
  sidebar.append(item)
  pointer(trigger, 'pointerenter', { pointerType: 'touch' })
  pointer(main, 'pointermove', { clientX: 1, buttons: 1 })
  assert.ok(!expanded(), 'touch and drag do not trigger hover')

  const active = find('[data-nav="main"]')
  active.focus()
  pointer(trigger, 'pointerenter')
  assert.ok(expanded())
  assert.equal(window.getComputedStyle(toggle).visibility, 'visible')
  assert.ok(!sidebar.inert)
  assert.equal(document.activeElement, active)
  assert.ok(!main.inert && !nav.inert)
  pointer(trigger, 'pointerleave')
  t.mock.timers.tick(50)
  pointer(sidebar, 'pointerenter')
  t.mock.timers.tick(300)
  assert.ok(expanded())
  item.classList.add('fx-dropdown')
  item.setAttribute('aria-expanded', 'true')
  pointer(sidebar, 'pointerleave')
  t.mock.timers.tick(300)
  assert.ok(expanded(), 'a menu extending outside the sidebar keeps the preview open')
  item.setAttribute('aria-expanded', 'false')
  pointer(sidebar, 'pointerleave')
  t.mock.timers.tick(300)
  assert.ok(!expanded())

  pointer(main, 'pointermove', { clientX: 1 })
  assert.ok(expanded())
  pointer(main, 'pointermove', { clientX: 450 })
  t.mock.timers.tick(300)
  assert.ok(!expanded())
  pointer(trigger, 'pointerenter')
  toggle.click()
  t.mock.timers.tick(300)
  assert.ok(expanded() && main.inert && nav.inert)
  assert.equal(document.activeElement, item)
  item.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  pointer(toggle, 'pointerenter')
  assert.ok(!expanded() && !main.inert && !nav.inert)
  assert.equal(document.activeElement, toggle)
  toggle.click()
  find('.fx-nav-scrim').click()
  assert.ok(!expanded())
  assert.ok(sidebar.inert)
})

test('navigation restores its saved width without overwriting it in a narrower window', async t => {
  const start = setupClient(t)
  Object.assign(window, { innerWidth: 900 })
  const kernel = await start(['ui-shell'], { navWidth: 520 })
  const nav = document.querySelector<HTMLElement>('.fx-shell-nav')!
  assert.equal(nav.style.getPropertyValue('--fx-nav-width'), '450px')
  assert.equal(kernel.manifest.preferences.navWidth, 520)
  Object.assign(window, { innerWidth: 1200 })
  window.dispatchEvent(new window.Event('resize'))
  assert.equal(nav.style.getPropertyValue('--fx-nav-width'), '520px')
})

test('theme waves originate at the icon, honor reduced motion, and cannot undo newer choices', async t => {
  const start = setupClient(t)
  const root = document.documentElement
  t.mock.method(globalThis, 'fetch', async () => Response.json({ ok: true }))
  const kernel = await start(['ui-shell'], { theme: 'dark' })
  const shell = kernel.plugins.get('ui-shell').context
  const button = document.querySelector<HTMLButtonElement>('button.fx-theme-picker')!
  assert.equal(button.value, 'dark')
  t.mock.method(button, 'getBoundingClientRect', () => new window.DOMRect(60, 10, 30, 30))
  const waves: Array<{ update(): void; end(): void; skipped: boolean }> = []
  let reduced = false
  const frames = new Map<number, () => void>()
  let id = 0
  function paint() {
    for (const start of frames.values()) start()
    frames.clear()
  }
  Object.defineProperty(window, 'CSS', { value: { registerProperty() {} }, configurable: true })
  Object.assign(window, {
    matchMedia: () => ({ matches: reduced }),
    requestAnimationFrame(start: () => void) { frames.set(++id, start); return id },
    cancelAnimationFrame(frame: number) { frames.delete(frame) },
  })
  Object.assign(document, {
    startViewTransition(update: () => void) {
      let end!: () => void
      const finished = new Promise<void>(resolve => { end = resolve })
      const wave = { update, end, skipped: false }
      waves.push(wave)
      return { ready: Promise.resolve(), finished, skipTransition() { wave.skipped = true; end() } }
    },
  })
  button.click()
  paint()
  button.click()
  paint()
  assert.equal(waves[0].skipped, true)
  waves[1].update()
  waves[0].update()
  await Promise.resolve()
  assert.equal(root.style.colorScheme, 'light')
  assert.equal(root.style.getPropertyValue('--fx-wave-origin'), '75px 25px')
  const reach = Math.ceil(Math.hypot(window.innerWidth - 75, window.innerHeight - 25))
  assert.equal(root.style.getPropertyValue('--fx-wave-reach'), reach + 'px')
  waves[1].end()
  await Promise.resolve()
  assert.ok(!root.classList.contains('fx-theme-wave'))
  assert.equal(root.style.getPropertyValue('--fx-wave-origin'), '')

  reduced = true
  button.click()
  assert.equal(waves.length, 2)
  assert.equal(root.style.colorScheme, 'dark')
  reduced = false
  button.click()
  paint()
  kernel.manifest.preferences = { theme: 'light' }
  kernel.emit('storage', { plugin: 'ui-shell', key: 'theme' })
  assert.equal(waves[2].skipped, true)
  waves[2].update()
  assert.equal(button.value, 'light')
  assert.equal(root.style.colorScheme, 'light')
  kernel.manifest.preferences = { theme: null }
  kernel.emit('storage', { plugin: 'ui-shell', key: 'theme' })
  assert.equal(button.value, 'system')
  assert.equal(root.style.colorScheme, 'light dark')
  button.click()
  button.click()
  paint()
  assert.equal(waves.length, 4)
  waves[3].update()
  assert.equal(root.style.colorScheme, 'dark')
  shell.dispose()
  assert.equal(waves[3].skipped, true)
  assert.ok(!root.classList.contains('fx-theme-wave'))
})

test('ui shell adds a left navigation bar and the plugins page lists and installs plugins', async (t) => {
  const start = setupClient(t)
  let installed = false
  let affected = [{ id: 'daily', title: '每日播报' }, { id: 'evening', title: '每日播报' }]
  let runCount = 2
  let removePlan = 'remove-plan'
  const systemPlugin = {
    name: 'flowx-api',
    version: '0.1.0',
    description: '工作流 HTTP JSON API',
    source: 'system',
    dir: '/repo/plugins/flowx-api',
    hostEntry: 'src/index.ts',
    host: { state: 'active', requires: ['server'], provides: ['exampleService'], dependents: ['test-consumer'] },
    active: true,
    enabled: true,
    hasHostEntry: true,
    hasClient: false,
    hotReloadable: false,
  }
  const installedPlugin = {
    name: 'demo-installed',
    version: '1.0.0',
    description: 'installed from a local folder',
    source: 'installed',
    dir: '/tmp/flowx-data/plugins/demo-installed',
    active: false,
    enabled: true,
    hasHostEntry: true,
    hasClient: false,
    hotReloadable: false,
  }
  const requests: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init?: any) => {
    requests.push(`${init?.method || 'GET'} ${url}`)
    if (url === '/flowx/storage/ui-shell?key=theme') return Response.json({ ok: true })
    if (url === '/api/nodes') return Response.json({
      nodes: [{ name: 'bash', plugin: 'flowx-node-bash' }],
      triggers: [{ type: 'trigger.manual', title: '手动触发', plugin: 'flowx-api' }],
    })
    if (url === '/api/workflows') return Response.json({ workflows: [
      { id: 'used', title: '每日播报', graph: { nodes: [{ type: 'trigger.manual' }, { type: 'bash' }] } },
      { id: 'unused', title: '延迟测试', graph: { nodes: [{ type: 'bash' }] } },
    ] })
    if (url === '/api/plugins' && (!init?.method || init.method === 'GET')) {
      return Response.json({
        plugins: installed ? [systemPlugin, installedPlugin] : [systemPlugin],
        installedDir: '/tmp/flowx-data/plugins',
      })
    }
    if (url === '/api/plugins/preview/local') return Response.json({
      plugin: installedPlugin, registrations: { services: ['demoService'] }, fingerprint: 'local-digest',
    })
    if (url === '/api/plugins/install/local' && init?.method === 'POST') {
      assert.equal(JSON.parse(init.body).fingerprint, 'local-digest')
      installed = true
      return Response.json({
        ok: true,
        plugin: installedPlugin,
        installedDir: '/tmp/flowx-data/plugins',
        restartRequired: true,
      })
    }
    if (url === '/api/plugins/reload' && init?.method === 'POST') {
      assert.deepEqual(JSON.parse(init.body), { name: installedPlugin.name })
      return Response.json({ ok: true, restartRequired: false })
    }
    if (url === '/api/plugins/preview/stop') return Response.json({
      nodes: ['demo.query'], workflows: affected, runCount,
      fingerprint: JSON.parse(init.body).remove ? removePlan : 'disable-plan',
    })
    if (url === '/api/plugins/enabled' && init?.method === 'POST') {
      if (installedPlugin.active && !JSON.parse(init.body).enabled) {
        assert.equal(JSON.parse(init.body).confirmation, 'disable-plan')
      }
      installedPlugin.enabled = JSON.parse(init.body).enabled
      return Response.json({ ok: true, restartRequired: installedPlugin.enabled && !installedPlugin.active,
        workflowsToEnable: installedPlugin.enabled && installedPlugin.active ? [{ id: 'daily', title: '每日播报' }] : undefined })
    }
    if (url === '/api/plugins/remove' && init?.method === 'POST') {
      if (JSON.parse(init.body).confirmation !== removePlan) {
        return Response.json({ error: { code: 'PLUGIN_STOP_REQUIRED' } }, { status: 409 })
      }
      installed = false
      return Response.json({ ok: true, restartRequired: false })
    }
    throw new Error(`unexpected request ${url}`)
  })

  const compact = Object.assign(new window.EventTarget(), { matches: false })
  Object.assign(window, { matchMedia: () => compact })
  const mainPlugin = { name: 'main-stub', url: moduleUrl(`
    export const inject = ['shell']
    export function apply(ctx) {
      const view = document.createElement('div')
      view.id = 'stub-main'
      ctx.slots.register('main', ({ navigation }) => {
        navigation.textContent = 'workflows'
        return view
      })
    }
  `) }
  const kernel = await start(['ui-shell', mainPlugin, 'flowx-plugins'])

  const brand = document.querySelector('.fx-nav-brand')!
  const wordmark = brand.querySelector('svg[role="img"]')!
  assert.equal(wordmark.getAttribute('aria-label'), 'Flowx')
  assert.equal(wordmark.getAttribute('stroke'), 'currentColor')
  assert.ok(wordmark.querySelector('path'))
  const nav = document.querySelector<HTMLElement>('.fx-nav-list')!
  assert.equal(brand.parentElement!.nextElementSibling, nav)
  assert.equal(nav.children.length, 2)
  assert.equal(nav.querySelector('[data-nav]:is([title], [data-tooltip])'), null)
  const theme = document.querySelector<HTMLButtonElement>('button.fx-theme-picker')!
  assert.equal(theme.value, 'system')
  assert.equal(theme.textContent, '')
  assert.equal(theme.children.length, 1)
  assert.match(theme.getAttribute('aria-label')!, /跟随系统.*浅色/)
  const icon = () => theme.querySelector('svg path')!.getAttribute('d')
  const icons = new Set([icon()])
  function cycleTheme(value: string) {
    theme.click()
    assert.equal(theme.value, value)
    icons.add(icon())
    assert.equal(kernel.manifest.preferences.theme, value)
    assert.equal(document.documentElement.style.colorScheme, value === 'system' ? 'light dark' : value)
  }
  cycleTheme('light')
  cycleTheme('dark')
  assert.equal(icons.size, 3)
  const mainNav = document.querySelector<HTMLButtonElement>('[data-nav="main"]')!
  const tree = document.querySelector<HTMLElement>('.fx-nav-children')!
  assert.equal(tree.textContent, 'workflows')
  assert.equal(nav.contains(tree), false)
  mainNav.click()
  assert.equal(tree.isConnected, true)
  assert.equal(mainNav.getAttribute('aria-current'), 'page')
  assert.ok(document.querySelector('[data-nav="plugins"]'))
  assert.ok(document.querySelector('#stub-main'))
  assert.equal(document.querySelector('.fx-plugins-page'), null)

  const main = document.querySelector<HTMLElement>('.fx-shell-main')!
  const toggle = document.querySelector<HTMLButtonElement>('.fx-nav-toggle')!
  compact.matches = true
  compact.dispatchEvent(new window.Event('change'))
  assert.equal(main.nextElementSibling, nav)
  assert.equal(toggle.closest('.fx-brand-row'), brand.parentElement)
  assert.equal(brand.nextElementSibling, theme)
  assert.equal(theme.nextElementSibling, document.querySelector('.fx-open-settings'))
  assert.equal(nav.querySelector('[aria-current="page"]'), mainNav)
  toggle.click()
  assert.equal(main.inert, true)
  assert.equal(nav.inert, true)
  compact.matches = false
  compact.dispatchEvent(new window.Event('change'))
  assert.equal(brand.parentElement!.nextElementSibling, nav)
  assert.equal(brand.nextElementSibling, theme)
  assert.equal(toggle.getAttribute('aria-expanded'), 'false')
  assert.equal(window.getComputedStyle(toggle).display, 'none')
  assert.equal(main.inert, false)
  assert.equal(nav.inert, false)
  assert.equal(tree.isConnected, true)

  ;(document.querySelector('[data-nav="plugins"]') as HTMLElement).click()
  await waitFor(() => find('.fx-plugin-row'), 'plugins sidebar')
  assert.equal(find('.fx-plugin-row:is([title], [data-tooltip])'), null)
  assert.equal(find('.fx-plugin-row .fx-plugin-dot').getAttribute('aria-label'), '运行中')
  const page = find('.fx-plugins-page')
  assert.ok(!tree.isConnected)
  assert.equal(brand.parentElement!.nextElementSibling, nav)
  assert.equal(find('[data-action="show-install"]').getAttribute('aria-current'), 'page')
  assert.equal(page.querySelector('h1')?.textContent, '安装插件')
  assert.match(find('.fx-page-sidebar').textContent!, /外部插件.*系统插件/)
  assert.ok(!page.querySelector('.fx-plugin-details'))
  assert.match(page.textContent!, /\/tmp\/flowx-data\/plugins/)
  assert.ok(page.querySelector('[data-plugin-folder]'))
  assert.ok(page.querySelector('[data-plugin-git-url]'))
  find('.fx-plugin-row[data-plugin-name="flowx-api"]').click()
  await waitFor(() => page.textContent?.includes('每日播报'), 'direct workflow reference')
  assert.equal(theme.value, 'dark')
  const detail = find('.fx-plugin-details')
  page.scrollTop = 148
  find('.fx-plugin-row[aria-current]').click()
  assert.equal(page.scrollTop, 148)
  assert.equal(find('.fx-plugin-details'), detail)
  cycleTheme('system')
  assert.equal(find('.fx-plugin-details'), detail)
  cycleTheme('light')
  assert.equal(find('.fx-plugin-details'), detail)
  assert.match(page.textContent!, /手动触发/)
  assert.match(page.textContent!, /引用工作流（1）.*每日播报 · 1 个节点/)
  assert.doesNotMatch(page.textContent!, /延迟测试/)
  assert.match(page.textContent!, /test-consumer/)
  assert.match(page.textContent!, /exampleService/)
  assert.match(page.textContent!, /src\/index.ts/)
  assert.equal(find('[data-plugin-hot]').textContent, '需重启')
  assert.equal(page.querySelector('[data-action="toggle-plugin"]'), null)
  assert.equal(page.querySelector('[data-plugin-folder]'), null)
  find('[data-action="show-install"]').click()
  assert.equal(page.scrollTop, 0)
  const pathInput = page.querySelector('[data-plugin-path]') as HTMLInputElement
  pathInput.value = '/tmp/demo-installed'
  pathInput.dispatchEvent(new (window as any).Event('input', { bubbles: true }))
  ;(page.querySelector('[data-action="install-local-path"]') as HTMLElement).click()
  await waitFor(() => find('dialog.fx-modal'), 'local install approval')
  assert.match(find('dialog.fx-modal').textContent, /demo-installed.*demoService/)
  find('dialog.fx-modal button').click()
  await waitFor(() => !find('[data-action="install-local-path"]').hasAttribute('disabled'), 'cancel local install')
  assert.ok(!requests.includes('POST /api/plugins/install/local'))
  assert.equal((find('[data-plugin-path]') as HTMLInputElement).value, '/tmp/demo-installed')
  find('[data-action="install-local-path"]').click()
  await waitFor(() => find('dialog.fx-modal .fx-btn-primary'), 'approve local install')
  find('dialog.fx-modal .fx-btn-primary').click()
  await waitFor(
    () => document.querySelectorAll('.fx-plugin-row').length === 2,
    'installed plugin row',
  )
  assert.match(document.querySelector('.fx-plugin-notice')?.textContent ?? '', /已安装 demo-installed/)
  assert.match(document.querySelector('.fx-plugin-notice')?.textContent ?? '', /重启 flowx/)
  assert.match(document.body.textContent ?? '', /待重启生效/)
  assert.ok(requests.includes('POST /api/plugins/install/local'))
  assert.equal(find('.fx-plugin-row').dataset.pluginName, 'demo-installed')
  assert.equal(find('.fx-plugin-row[aria-current]').dataset.pluginName, 'demo-installed')
  assert.match(page.textContent!, /永久清除安装副本/)

  const action = (id: string) => document.querySelector<HTMLButtonElement>(`[data-action="${id}"]`)!
  assert.equal(document.querySelectorAll('[data-action="toggle-plugin"]').length, 1)
  action('toggle-plugin').click()
  await waitFor(() => action('toggle-plugin').textContent === '启用', 'disabled plugin')
  action('toggle-plugin').click()
  await waitFor(() => action('toggle-plugin').textContent === '停用', 'enabled plugin')
  assert.equal(find('dialog.fx-modal'), null)
  assert.equal(action('reload-plugin'), null)
  installedPlugin.hotReloadable = installedPlugin.active = true
  action('reload-plugins').click()
  await waitFor(() => !!action('reload-plugin') && !action('reload-plugin').disabled, 'hot host plugin')
  action('reload-plugin').click()
  await waitFor(() => page.textContent?.includes('已重新加载 demo-installed'), 'host plugin reloaded')
  assert.ok(requests.includes('POST /api/plugins/reload'))
  const toggles = () => requests.filter(request => request === 'POST /api/plugins/enabled').length
  action('toggle-plugin').click()
  await waitFor(() => find('dialog.fx-modal'), 'disable confirmation')
  assert.match(find('dialog.fx-modal').textContent, /取消 2 个未结束的任务/)
  assert.match(find('dialog .fx-workflow-impact').textContent, /以下 2 个工作流将自动停用.*手动开启/)
  assert.deepEqual([...document.querySelectorAll('dialog li')].map(el => el.textContent),
    ['每日播报 · daily', '每日播报 · evening'])
  find('dialog.fx-modal button').click()
  await Promise.resolve()
  assert.equal(toggles(), 2, 'cancelled disable never reached the host')
  affected = []
  action('toggle-plugin').click()
  await waitFor(() => find('dialog.fx-modal'), 'recheck disable')
  assert.doesNotMatch(find('dialog.fx-modal').textContent, /工作流|自动触发|手动开启/)
  assert.match(find('dialog.fx-modal').textContent, /取消 2 个未结束的任务/)
  find('dialog.fx-modal .fx-btn-danger').click()
  await waitFor(() => action('toggle-plugin').textContent === '启用', 'disable confirmed')
  assert.equal(toggles(), 3)
  action('toggle-plugin').click()
  await waitFor(() => action('toggle-plugin').textContent === '停用', 'enabled again')
  const reminder = await waitFor(() => find('dialog .fx-workflow-recovery'), 'plugin recovery reminder')
  assert.match(find('dialog.fx-modal').textContent, /手动开启.*demo-installed.*已通过检查/)
  assert.equal(reminder.querySelector('[data-workflow-id=daily]')?.textContent, '每日播报')
  find('dialog.fx-modal footer button').click()
  affected = [{ id: 'daily', title: '每日播报' }]
  runCount = 0
  action('remove-plugin').click()
  await waitFor(() => find('dialog.fx-modal'), 'delete confirmation')
  assert.match(find('dialog.fx-modal').textContent, /demo-installed.*\n.*永久删除安装目录/)
  assert.equal(find('dialog .fx-workflow-impact li').textContent, '每日播报')
  assert.doesNotMatch(find('dialog.fx-modal').textContent, /未结束的任务/)
  find('dialog.fx-modal button').click()
  await Promise.resolve()
  assert.ok(!requests.includes('POST /api/plugins/remove'))
  affected = []
  action('remove-plugin').click()
  await waitFor(() => find('dialog.fx-modal'), 'recheck delete')
  assert.doesNotMatch(find('dialog.fx-modal').textContent, /工作流|自动触发|手动开启|未结束的任务/)
  affected = [{ id: 'new', title: '新开启的工作流' }]
  removePlan = 'new-plan'
  find('dialog.fx-modal .fx-btn-danger').click()
  await waitFor(() => find('dialog .fx-workflow-impact li')?.textContent === '新开启的工作流', 'updated impact')
  assert.match(find('dialog.fx-modal').textContent, /请重新确认/)
  assert.equal(installed, true)
  find('dialog.fx-modal .fx-btn-danger').click()
  await waitFor(() => !action('remove-plugin'), 'plugin deleted')
  assert.ok(page.querySelector('[data-plugin-folder]'))
  assert.equal(find('.fx-plugin-row').dataset.pluginName, 'flowx-api')

  ;(document.querySelector('[data-nav="main"]') as HTMLElement).click()
  await waitFor(() => document.querySelector('#stub-main'), 'main view restored')
  assert.equal(document.querySelector('.fx-plugins-page'), null)
})

test('plugin export uses a button and the shared host directory picker, with cancel and browser download', async t => {
  const start = setupClient(t)
  Object.assign(window.HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) { this.open = true },
    close(this: HTMLDialogElement) { this.open = false },
  })
  const plugin = { name: 'demo-export', version: '1', source: 'external', dir: '/plugins/demo-export', enabled: true }
  let saves = 0
  const downloads: string[] = []
  t.mock.method(window.HTMLAnchorElement.prototype, 'click', function(this: HTMLAnchorElement) {
    downloads.push(this.pathname)
  })
  t.mock.method(globalThis, 'fetch', async (url: string, init?: RequestInit) => {
    if (url === '/api/plugins') return Response.json({ plugins: [plugin] })
    if (url === '/api/file-picker/list') {
      const { mode, path } = JSON.parse(String(init?.body))
      assert.equal(mode, 'directory')
      return Response.json(path
        ? { cwd: path, parent: '/home', entries: [], total: 0 }
        : { cwd: '/home', entries: [{ directory: true, name: 'out', path: '/home/out' }], total: 1 })
    }
    if (url === '/api/plugins/demo-export/export') {
      saves++
      assert.equal(init?.method, 'POST')
      assert.equal(new Headers(init.headers).get('x-flowx-export'), '1')
      assert.deepEqual(JSON.parse(String(init.body)), { directory: '/home/out' })
      return Response.json({ path: '/home/out/demo-export.flowx-plugin.json' })
    }
    throw new Error('unexpected request ' + url)
  })
  await start(['ui-shell', 'flowx-plugins', 'flowx-file-picker'])
  find('[data-nav="plugins"]').click()
  const row = await waitFor(() => find('.fx-plugin-row[data-plugin-name="demo-export"]'), 'plugin row')
  row.click()
  const pick = async () => {
    button('button[data-action=export-plugin]').click()
    await waitFor(() => find('.fx-file-picker [data-tooltip="/home/out"]'), 'plugin export picker')
    assert.equal(find('.fx-file-picker').getAttribute('aria-label'), '导出插件')
    assert.match(find('.fx-file-picker').textContent, /demo-export\.flowx-plugin\.json/)
  }
  await pick()
  find('.fx-file-picker [aria-label=关闭选择器]').click()
  await waitFor(() => find('[data-action=export-plugin]:enabled'), 'export cancelled')
  assert.equal(saves, 0)
  assert.equal(downloads.length, 0)
  await pick()
  find('.fx-file-picker [data-tooltip="/home/out"]').click()
  await waitFor(() => find('.fx-file-picker input[value="/home/out"]'), 'destination folder')
  button('.fx-picker-confirm:enabled').click()
  await waitFor(() => find('.fx-plugin-notice')?.textContent.includes('/home/out/demo-export.flowx-plugin.json'), 'export saved')
  assert.equal(saves, 1)
  await pick()
  ;[...document.querySelectorAll('button')].find(item => item.textContent === '浏览器下载')!.click()
  await waitFor(() => downloads.length, 'browser download')
  assert.deepEqual(downloads, ['/api/plugins/demo-export/export'])
  assert.equal(saves, 1)
})

test('reloading the plugins module drops pending catalog reads from the disposed page', async t => {
  const start = setupClient(t)
  const old = Promise.withResolvers<Response>()
  const requests: RequestInit[] = []
  const catalog = (name: string) => Response.json({ plugins: [{ name, source: 'installed' }] })
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    requests.push(init)
    return requests.length === 1 ? old.promise : catalog('current')
  })
  const kernel = await start(['ui-shell', 'flowx-plugins'])
  find('[data-nav="plugins"]').click()
  await waitFor(() => requests.length === 1, 'first catalog request')
  find('[data-nav="main"]').click()
  await kernel.updateModules([clientPlugin('ui-shell')])
  await kernel.updateModules([clientPlugin('ui-shell'), clientPlugin('flowx-plugins')])
  find('[data-nav="plugins"]').click()
  old.resolve(catalog('disposed'))
  await waitFor(() => find('.fx-plugin-row'), 'fresh catalog')
  await sleep(0)
  assert.equal(requests[0].signal?.aborted, true)
  assert.equal(find('.fx-plugin-row').dataset.pluginName, 'current')
})

test('plugins page marks client-only plugins as hot reloadable and reports a hot install', async (t) => {
  const start = setupClient(t)
  const plugin = {
    name: 'demo-hot', version: '0.1.0', source: 'installed', dir: '/tmp/flowx-data/plugins/demo-hot',
    active: false, enabled: true, hasHostEntry: false, hasClient: true, hotReloadable: true,
  }
  const external = { ...plugin, name: 'external-demo', source: 'external', dir: '/external/demo', active: true }
  t.mock.method(globalThis, 'fetch', async (url: string, init?: RequestInit) => {
    if (url === '/api/plugins') return Response.json({ plugins: [external, plugin] })
    if (url === '/api/plugins/preview/local') return Response.json({
      plugin, currentVersion: plugin.version, registrations: {}, fingerprint: 'hot-digest',
    })
    if (url === '/api/plugins/install/local' && init?.method === 'POST') {
      plugin.active = true
      return Response.json({ ok: true, plugin, restartRequired: false, hotReloaded: true })
    }
    throw new Error(`unexpected request ${url}`)
  })
  await start(['ui-shell', 'flowx-plugins'])
  find('[data-nav="plugins"]').click()
  await waitFor(() => find('.fx-plugin-row[data-plugin-name="demo-hot"]'), 'plugins sidebar')
  assert.equal(document.querySelectorAll('[data-plugin-group="external"] .fx-plugin-row').length, 2)
  assert.equal(document.querySelectorAll('[data-plugin-group="system"] .fx-plugin-row').length, 0)
  find('.fx-plugin-row[data-plugin-name="demo-hot"]').click()
  assert.equal(find('[data-plugin-hot]').dataset.pluginHot, 'true')
  assert.equal(find('[data-plugin-hot]').textContent, '热重载')
  const search = find('.fx-plugin-search input') as HTMLInputElement
  search.value = 'EXTERNAL'
  search.dispatchEvent(new window.Event('input'))
  assert.equal(document.querySelectorAll('.fx-plugin-row').length, 1)
  find('.fx-plugin-row').click()
  assert.equal(find('[data-plugin-source]').textContent, '外部')
  assert.match(find('.fx-plugin-details').textContent!, /保留原目录/)
  assert.equal(find('[data-action="remove-plugin"]').textContent, '移除')
  find('[data-action="show-install"]').click()
  const page = document.querySelector('.fx-plugins-page')!
  const pathInput = page.querySelector('[data-plugin-path]') as HTMLInputElement
  pathInput.value = '/tmp/demo-hot'
  pathInput.dispatchEvent(new (window as any).Event('input', { bubbles: true }))
  ;(page.querySelector('[data-action="install-local-path"]') as HTMLElement).click()
  await waitFor(() => find('dialog.fx-modal'), 'approve replacement')
  assert.match(find('dialog.fx-modal').textContent, /替换同名安装副本/)
  find('dialog.fx-modal .fx-btn-primary').click()
  await waitFor(
    () => document.querySelector('.fx-plugin-notice')?.textContent?.includes('已热加载'),
    'hot install notice',
  )
  assert.match(document.querySelector('.fx-plugin-notice')?.textContent ?? '', /无需重启 flowx/)
  assert.match(
    document.querySelector('[data-plugin-name="demo-hot"] .fx-plugin-status')?.textContent ?? '',
    /运行中/,
  )
  find('[data-action="remove-plugin"]').click()
  assert.ok(find('dialog.fx-modal'))
  find('[data-nav="main"]').click()
  await waitFor(() => !find('dialog.fx-modal'), 'unmount cancels the plugin dialog')
})

test('installed rows and details keep the recorded owner and update matching attribution in place', async t => {
  const start = setupClient(t)
  const plugins = [
    { name: 'known', owner: 'installed-owner' }, { name: 'matched' }, { name: 'local', owner: null },
  ].map(item => ({ ...item, version: '1', source: 'installed', dir: '/plugins/' + item.name }))
  const summary = {
    count: 0, repositories: {}, catalogs: [], installed: { known: '1', matched: '2', local: '1' },
    owners: { known: 'wwog', matched: 'wwog', local: 'wwog' },
  }
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url === '/api/plugins') return Response.json({ plugins })
    if (url === '/api/marketplace/updates') return Response.json(summary)
    throw new Error(url)
  })
  const kernel = await start(marketPlugins)
  kernel.get('shell').navigate('plugins', { pluginDir: plugins[0].dir })
  const page = await waitFor(() => find('.fx-plugin-details'), 'installed detail')
  const owner = () => document.querySelector<HTMLAnchorElement>('.fx-plugin-owner a')
  const list = find('.fx-plugin-list')
  assert.equal(list.querySelector('.fx-plugin-official-icon'), null)
  assert.match(page.textContent, /所有者.*GitHub.*@installed-owner/)
  assert.equal(owner()?.href, 'https://github.com/installed-owner')
  assert.equal(owner()?.target, '_blank')
  assert.equal(owner()?.rel, 'noopener noreferrer')
  button('.fx-plugin-row[data-plugin-name=local]').click()
  assert.equal(owner(), null)
  button('.fx-plugin-row[data-plugin-name=matched]').click()
  const detail = find('.fx-plugin-details')
  const root = find('.fx-plugins-page')
  root.scrollTop = 156
  assert.equal(owner(), null)
  summary.owners.matched = 'matched-user'
  summary.installed.matched = '1'
  kernel.emit('marketplace/updates', summary)
  const link = owner()!
  assert.equal(link.href, 'https://github.com/matched-user')
  link.focus()
  kernel.emit('marketplace/updates', summary)
  assert.equal(document.activeElement, link)
  assert.equal(root.scrollTop, 156)
  assert.equal(find('.fx-plugin-details'), detail)
  const row = button('.fx-plugin-row[data-plugin-name=matched]')
  const dot = row.querySelector('.fx-plugin-dot')
  list.scrollTop = 84
  summary.owners.matched = 'WWOG'
  kernel.emit('marketplace/updates', summary)
  assert.equal(owner()?.href, 'https://github.com/wwog/flowx-marketplace/tree/main/matched')
  assert.equal(document.activeElement, owner())
  assert.equal(root.scrollTop, 156)
  assert.equal(list.querySelectorAll('.fx-plugin-official-icon').length, 1)
  const badge = row.querySelector('.fx-plugin-name + .fx-plugin-official-icon')!
  assert.equal(badge.nextElementSibling, dot)
  assert.equal(row.getAttribute('aria-label'), 'matched，官方插件，未启用')
  row.focus()
  kernel.emit('marketplace/updates', summary)
  assert.equal(row.querySelector('.fx-plugin-official-icon'), badge)
  kernel.emit('marketplace/updates', { ...summary, owners: {} })
  assert.equal(document.activeElement, row)
  assert.equal(list.scrollTop, 84)
  assert.equal(row.querySelector('.fx-plugin-dot'), dot)
  assert.equal(row.querySelector('.fx-plugin-official-icon'), null)
  assert.equal(row.hasAttribute('aria-label'), false)
  assert.equal(owner(), null)
  assert.doesNotMatch(detail.textContent, /matched-user|官方/)
})

test('unsupported market tiles explain the host restriction without starting a preview', async t => {
  const start = setupClient(t)
  const repository = { id: 'flowx', url: 'https://example.test/repo.git' }
  const catalog = { repository, revision: 'a', updateFrom: {} }
  const restricted = { name: 'native', version: '1', platforms: ['macos-arm64'], banner: 'Featured',
    platformError: '当前主机为 linux-x64，插件仅支持 macos-arm64' }
  const requests: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url === '/api/plugins') return Response.json({ plugins: [] })
    if (url === '/api/marketplace/updates') return Response.json({ count: 0, repositories: {}, catalogs: [catalog] })
    if (url.endsWith('/flowx/plugins')) return Response.json({ ...catalog, plugins: [restricted, { name: 'portable' }] })
    requests.push(url)
    throw new Error(url)
  })
  await start(marketPlugins)
  button('[data-nav=plugins]').click()
  const tile = await waitFor(() => button('.fx-market-tile'), 'platform-specific plugin')
  assert.equal(tile.getAttribute('aria-disabled'), 'true')
  assert.match(tile.textContent!, /不支持当前主机/)
  const panel = find('.fx-market-panel')
  const scroll = find('.fx-plugins-page')
  scroll.scrollTop = 80
  tile.focus()
  tile.click()
  assert.equal(document.activeElement, tile)
  assert.equal(scroll.scrollTop, 80)
  assert.equal(panel.hidden, false)
  assert.ok(panel.textContent!.includes(restricted.platformError))
  assert.equal(button('.fx-market-item:nth-child(2) .fx-market-tile').getAttribute('aria-disabled'), null)
  assert.deepEqual(requests, [])
})

test('official badges link directly to each plugin directory from market cards and installed details', async t => {
  const start = setupClient(t)
  const repository = { id: 'flowx', url: 'https://github.com/wwog/flowx-marketplace.git' }
  const catalog = { repository, revision: 'a', updateFrom: { 'flowx-rss': '1' } }
  const rss = { name: 'flowx-rss', title: 'RSS 订阅器', version: '2', owner: 'wwog', banner: '订阅文章' }
  const weather = { name: 'flowx-city-weather', version: '2', owner: 'wwog', source: 'installed', dir: '/plugins/weather' }
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url === '/api/plugins') return Response.json({ plugins: [weather] })
    if (url === '/api/marketplace/updates') return Response.json({ count: 0, repositories: {}, catalogs: [catalog] })
    if (url.endsWith('/flowx/plugins')) return Response.json({ ...catalog, plugins: [rss] })
    throw new Error(url)
  })
  await start(marketPlugins)
  button('[data-nav=plugins]').click()
  const tile = await waitFor(() => button('.fx-market-tile'), 'market tile')
  assert.equal(find('.fx-market-panel').hidden, true)
  assert.ok(tile.querySelector('.fx-market-dot + .fx-market-title + .fx-plugin-official-icon'))
  assert.ok(find('.fx-market-banner .fx-market-title + .fx-plugin-official-icon'))
  assert.match(tile.getAttribute('aria-label')!, /RSS 订阅器，官方插件，已安装，可更新/)
  assert.equal(tile.querySelector('a'), null)
  function checkBadge(row: HTMLElement, name: string) {
    const link = row.querySelector('a')!
    assert.match(row.textContent, /官方/)
    assert.doesNotMatch(row.textContent, /所有者|GitHub|wwog/)
    assert.ok(link.querySelector('svg'))
    assert.ok(link.getAttribute('aria-label')?.includes(name))
    assert.equal(link.href, 'https://github.com/wwog/flowx-marketplace/tree/main/' + name)
    assert.equal(link.target, '_blank')
    assert.equal(link.rel, 'noopener noreferrer')
    return link
  }
  tile.focus()
  const badge = checkBadge(find('.fx-market-owner'), rss.name)
  badge.focus()
  badge.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  assert.equal(document.activeElement, tile)
  assert.equal(find('.fx-market-panel').hidden, true)
  const weatherRow = button('.fx-plugin-row[data-plugin-name=flowx-city-weather]')
  assert.ok(weatherRow.querySelector('.fx-plugin-name + .fx-plugin-official-icon + .fx-plugin-dot'))
  weatherRow.click()
  assert.ok(find('.fx-plugin-row[aria-current] .fx-plugin-official-icon'))
  checkBadge(find('.fx-plugin-owner'), weather.name)
})

test('the marketplace switches Git sources, filters listings and opens installed plugin details', async t => {
  const start = setupClient(t)
  const base = '/api/marketplace/repositories'
  const builtin = { id: 'flowx', url: 'https://example.org/default.git' }
  const custom = { id: 'custom', url: 'https://example.org/market.git', ref: 'main', dir: 'extras' }
  const item = { name: 'demo-market', title: '测试页面', description: '查询内容', image: 'https://example.org/icon.png', version: '2' }
  const plugin = { ...item, dir: '/plugins/demo-market', source: 'installed', enabled: true, active: true, hasClient: true }
  const remote = { repository: custom, plugins: [item], revision: 'abcd1234', source: 'git' }
  let added = false
  let installed = false
  let calls = 0
  let updates = 0
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url === '/api/marketplace/updates') {
      const updateFrom = Object.fromEntries(remote.plugins
        .filter(p => p.version === '3' && (p.name !== item.name || !updates)).map(p => [p.name, '2']))
      return Response.json({
        count: Object.keys(updateFrom).length, repositories: {}, catalogs: [
          { repository: builtin, revision: 'acbd6789', updateFrom: {} },
          ...(added ? [{ repository: custom, revision: remote.revision, updateFrom }] : []),
        ],
      })
    }
    if (url === '/api/plugins') return Response.json({ plugins: installed ? [plugin] : [] })
    if (url === '/api/nodes') return Response.json({ nodes: [] })
    calls++
    if (url === base + '/flowx/plugins') return Response.json({
      repository: builtin, plugins: [{ name: 'builtin-example', title: '<b>默认插件</b>' }], revision: 'acbd6789', source: 'git',
    })
    if (url === base && init.method === 'POST') {
      const { id, ...fields } = custom
      assert.deepEqual(JSON.parse(String(init.body)), fields)
      added = true
      return Response.json(remote)
    }
    if (url === base + '/custom/plugins') return Response.json(remote)
    if (url === base + '/custom/refresh' && init.method === 'POST') {
      remote.revision = 'abcd5678'
      return Response.json({ ok: true })
    }
    if (url === base + '/custom/preview') {
      const data = JSON.parse(String(init.body))
      assert.equal(data.revision, remote.revision)
      return Response.json({ revision: remote.revision, source: remote.source, results: data.items.map(({ name, updateFrom }: any) => ({
        plugin: { ...plugin, name, version: updateFrom ? '3' : '2' }, currentVersion: updateFrom,
        registrations: { pages: ['demo-page'], nodes: ['demo.query'] }, fingerprint: 'digest-' + name,
      })) })
    }
    if (url === base + '/custom/update') {
      const data = JSON.parse(String(init.body))
      updates++
      plugin.version = '3'
      assert.deepEqual(data.items, [item.name, 'extra'].map(name => ({ name, updateFrom: '2', fingerprint: 'digest-' + name })))
      return Response.json({ results: [
        { ok: true, plugin: { ...plugin, version: '3' }, restartRequired: false },
        { name: 'extra', error: { message: '插件忙' } },
      ] })
    }
    if (url === base + '/custom/install') {
      assert.equal(init.method, 'POST')
      assert.deepEqual(JSON.parse(String(init.body)), { name: item.name, revision: remote.revision, fingerprint: 'digest-' + item.name })
      installed = true
      return Response.json({ plugin, hotReloaded: true, restartRequired: false })
    }
    if (url === base + '/custom' && init.method === 'DELETE') {
      added = false
      return Response.json({ ok: true })
    }
    throw new Error('Unexpected request ' + url)
  })
  const kernel = await start(marketPlugins)
  const market = () => button('[data-action="show-marketplace"]')
  const input = (label: string) => document.querySelector<HTMLInputElement>('[aria-label="' + label + '"]')!
  const result = () => button('.fx-market-tile')
  const action = () => result()?.getAttribute('aria-label')?.split('，').at(-1)
  assert.equal(calls, 0)
  button('[data-nav="plugins"]').click()
  await waitFor(() => !market().disabled, 'market button')
  assert.equal(market().getAttribute('aria-current'), 'page')
  await waitFor(() => result(), 'default repository')
  assert.equal(calls, 1)
  assert.equal(action(), '安装')
  assert.equal(document.querySelector('.fx-market-panel button'), null)
  assert.equal(document.querySelector('.fx-market-installed'), null)
  assert.equal(document.querySelector('.fx-market-item h2')?.textContent, '<b>默认插件</b>')
  assert.equal(document.querySelector('.fx-market-item b'), null)
  assert.ok(button('.fx-market .fx-btn-danger').hidden)
  button('.fx-market [aria-expanded]').click()
  input('市场 Git 仓库地址').value = custom.url
  input('市场分支或标签').value = custom.ref
  input('市场根目录').value = custom.dir
  button('.fx-market-form button').click()
  await waitFor(() => input('市场仓库').value === 'custom' && action() === '安装' &&
    document.querySelector('.fx-market-item h2')?.textContent === item.title, 'custom repository')
  assert.equal(input('市场仓库').value, 'custom')
  assert.equal(document.querySelector('.fx-market-item img')?.getAttribute('src'), item.image)
  const search = input('搜索市场插件')
  search.value = 'no match'
  search.dispatchEvent(new window.Event('input'))
  assert.ok(!result())
  search.value = '查询'
  search.dispatchEvent(new window.Event('input'))
  market().click()
  button('.fx-market-tabs button').click()
  assert.equal(input('搜索市场插件'), search)
  assert.equal(search.value, '查询')
  result().click()
  await waitFor(() => button('dialog.fx-modal'), 'market approval')
  assert.match(button('dialog.fx-modal').textContent, /market.git.*demo.query.*demo-page/)
  assert.equal(installed, false)
  button('dialog.fx-modal button').click()
  await waitFor(() => !result().disabled, 'cancel market install')
  assert.equal(installed, false)
  result().click()
  await waitFor(() => button('dialog.fx-modal'), 'confirm market approval')
  button('dialog.fx-modal .fx-btn-primary').click()
  await waitFor(() => action() === '查看详情', 'installed market plugin')
  assert.ok(installed)
  assert.equal(input('搜索市场插件').value, '查询')
  assert.equal(document.querySelector('.fx-plugin-notice:not([hidden])'), null)
  assert.ok(button('[data-action="update-all"]').hidden)
  const newer = { ...item, version: '3', updateFrom: '2' }
  remote.plugins = [newer, { ...newer, name: 'extra' }]
  const beforeSwitch = calls
  market().click()
  assert.equal(action(), '查看详情')
  assert.ok(result().querySelector('.fx-market-installed'))
  assert.match(result().getAttribute('aria-label')!, /已安装/)
  assert.equal(result().querySelector('.fx-market-dot'), null)
  assert.equal(calls, beforeSwitch)
  button('[data-action="refresh-market"]').click()
  await waitFor(() => action() === '更新', 'newer versions')
  assert.ok(result().querySelector('.fx-market-installed'))
  assert.ok(result().querySelector('.fx-market-dot'))
  assert.match(button('.fx-market-new').textContent, /可更新.*v2 → v3/)
  result().click()
  await waitFor(() => button('dialog.fx-modal'), 'single update preview')
  assert.equal(document.querySelectorAll('.fx-plugin-review article').length, 1)
  button('dialog.fx-modal button').click()
  await waitFor(() => !result().disabled, 'cancel update')
  assert.equal(updates, 0)
  button('[data-action="update-all"]').click()
  await waitFor(() => button('dialog.fx-modal'), 'batch approval')
  assert.equal(document.querySelectorAll('.fx-plugin-review article').length, 2)
  assert.equal(updates, 0)
  button('dialog.fx-modal .fx-btn-primary').click()
  await waitFor(() => action() === '查看详情', 'updated item')
  assert.equal(updates, 1)
  assert.match(button('.fx-market [role="status"]').textContent, /已更新 1 个插件.*extra：插件忙/)
  assert.match(button('[data-action="update-all"]').textContent, /（1）/)
  result().click()
  await waitFor(() => button('.fx-plugin-details'), 'updated plugin details')
  assert.match(button('.fx-plugin-meta').textContent, /v3/)
  market().click()
  await waitFor(() => result(), 'reopened market')
  button('.fx-market .fx-btn-danger').click()
  assert.ok(document.querySelector('dialog.fx-modal')!.textContent.includes(custom.url))
  button('dialog.fx-modal button').click()
  await Promise.resolve()
  assert.ok(added)
  button('.fx-market .fx-btn-danger').click()
  button('dialog.fx-modal .fx-btn-danger').click()
  await waitFor(() => input('市场仓库').value === 'flowx' && action() === '安装', 'market removed')
  assert.equal(added, false)
  assert.equal(input('市场仓库').value, 'flowx')
  assert.ok(document.querySelector('[data-plugin-name="demo-market"]'))
  button('[data-nav=main]').click()
  kernel.get('shell').navigate('plugins', { pluginDir: plugin.dir })
  await waitFor(() => find('.fx-plugin-details'), 'targeted navigation still opens the installed plugin')
  assert.equal(document.querySelector('.fx-market'), null)
  button('[data-nav=main]').click()
  button('[data-nav=plugins]').click()
  assert.ok(find('.fx-plugin-details'), 'ordinary navigation retains the selected plugin')
  market().click()
  await waitFor(() => action() === '安装', 'market is still available')
})

test('market owner links follow the listing revision and keep focus when plugin metadata updates', async t => {
  const start = setupClient(t)
  const repository = { id: 'flowx', url: 'file:///demo' }
  const catalog = { repository, revision: 'a', imageCount: 0, updateFrom: {} }
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url === '/api/plugins') return Response.json({ plugins: [] })
    if (url === '/api/marketplace/updates') return Response.json({ count: 0, repositories: {}, catalogs: [catalog] })
    if (url.endsWith('/flowx/plugins')) return Response.json({
      ...catalog, plugins: [{
        name: 'demo', image: catalog.imageCount ? 'https://example.org/demo.png' : undefined, description: catalog.revision, maintainers: [12345678],
        owner: ({ a: 'first-owner', b: 'demo-user', c: 'demo-user', official: 'WWOG' } as Record<string, string>)[catalog.revision],
      }],
    })
    throw new Error(url)
  })
  const kernel = await start(marketPlugins)
  button('[data-nav=plugins]').click()
  const tile = await waitFor(() => button('.fx-market-tile'), 'market tile')
  const panel = find('.fx-market-panel')
  const refresh = (revision: string) => {
    catalog.revision = revision
    kernel.emit('invalidate', 'marketplace')
  }
  tile.parentElement!.dispatchEvent(new window.MouseEvent('mouseenter'))
  assert.match(panel.textContent, /所有者.*GitHub.*@first-owner/)
  assert.doesNotMatch(panel.textContent, /12345678/)
  assert.equal(panel.querySelector('a')?.href, 'https://github.com/first-owner')
  catalog.imageCount = 1
  refresh('a')
  await waitFor(() => tile.querySelector('.fx-market-icon img'), 'repaired icon at same revision')
  assert.equal(panel.hidden, false)
  refresh('b')
  await waitFor(() => panel.querySelector('p')?.textContent === 'b', 'new owner')
  const link = panel.querySelector('a')!
  assert.equal(panel.getAttribute('role'), 'group')
  assert.equal(tile.querySelector('.fx-plugin-official-icon'), null)
  assert.equal(link.href, 'https://github.com/demo-user')
  assert.equal(link.target, '_blank')
  assert.equal(link.rel, 'noopener noreferrer')
  assert.match(panel.textContent, /@demo-user/)
  assert.equal(panel.querySelectorAll('a[href]').length, 1)
  tile.focus()
  link.focus()
  panel.scrollTop = 12
  refresh('c')
  await waitFor(() => panel.querySelector('p')?.textContent === 'c', 'changed description')
  assert.equal(document.activeElement, link)
  assert.equal(panel.scrollTop, 12)
  assert.equal(panel.hidden, false)
  link.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  assert.equal(document.activeElement, tile)
  assert.equal(panel.hidden, true)
  refresh('official')
  await waitFor(() => tile.querySelector('.fx-market-name .fx-plugin-official-icon'), 'official owner')
  assert.equal(document.activeElement, tile)
  assert.equal(panel.hidden, true)
  refresh('d')
  await waitFor(() => panel.querySelector('p')?.textContent === 'd', 'owner omitted')
  assert.equal(tile.querySelector('.fx-plugin-official-icon'), null)
  assert.doesNotMatch(tile.getAttribute('aria-label')!, /官方/)
  assert.equal(panel.querySelector('a'), null)
  assert.doesNotMatch(panel.textContent, /所有者|12345678|demo-user/)
})

test('market tiles show information on hover and focus, combine type and text filters and rotate at most three picks', async t => {
  const start = setupClient(t)
  const repository = { id: 'flowx', url: 'file:///demo' }
  const plugins = [
    { name: 'alpha', title: '天气', types: ['功能增强', '工作流节点'], description: '预报', version: '2' },
    { name: 'beta', title: '连接', types: ['工作流节点'] },
    { name: 'gamma', types: [] },
    { name: 'delta', title: '连接', description: '支持天气与 gamma' },
  ].map(item => ({ ...item, banner: '<b>' + item.name + '</b>' }))
  const catalog = { repository, revision: 'current', updateFrom: { alpha: '1' } }
  const countdown = () => document.querySelector('.fx-market-countdown')
  const finish = (selector: string) => find(selector).dispatchEvent(new window.Event('animationend', { bubbles: true }))
  Object.defineProperty(document, 'hidden', { value: false })
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url === '/api/plugins') return Response.json({ plugins: [] })
    if (url === '/api/marketplace/updates') return Response.json({ count: 1, repositories: {}, catalogs: [catalog] })
    if (url.endsWith('/flowx/plugins')) return Response.json({ ...catalog, plugins, source: 'git' })
    throw new Error(url)
  })
  await start(marketPlugins)
  button('[data-nav=plugins]').click()
  await waitFor(() => !button('[data-action=show-marketplace]').disabled, 'market ready')
  button('[data-action=show-marketplace]').click()
  await waitFor(() => find('.fx-market-tile'), 'market grid')
  const banner = find('.fx-market-banner')
  const slide = button('.fx-market-slide')
  const names = () => [...document.querySelectorAll('.fx-market-name')].map(node => node.textContent)
  const choose = (label: string) => button('.fx-market-types button[value="' + label + '"]').click()
  const search = document.querySelector<HTMLInputElement>('[aria-label="搜索市场插件"]')!
  const clear = button('.fx-market [aria-label="清空搜索"]')
  assert.ok(clear.hidden)
  assert.ok(find('.fx-market-repo [data-action=refresh-market] svg'))
  assert.equal(banner.querySelectorAll('.fx-market-dots button').length, 3)
  const rotation = button('.fx-market-rotation')
  assert.equal(rotation.getAttribute('aria-label'), '暂停自动轮播')
  banner.dispatchEvent(new window.PointerEvent('pointerenter', { pointerType: 'mouse' }))
  assert.equal(window.getComputedStyle(countdown()!).animationPlayState, 'paused')
  banner.dispatchEvent(new window.PointerEvent('pointerleave'))
  assert.ok(!banner.classList.contains('fx-market-hover'))
  const oldTimer = countdown()!
  slide.focus()
  assert.equal(countdown(), null)
  oldTimer.dispatchEvent(new window.Event('animationend'))
  assert.equal(banner.dataset.slide, '0')
  search.focus()
  assert.equal(countdown(), null)
  assert.equal(rotation.getAttribute('aria-label'), '继续自动轮播')
  rotation.click()
  assert.ok(countdown())
  rotation.click()
  assert.equal(countdown(), null)
  rotation.click()
  assert.equal(window.getComputedStyle(button('.fx-market-dots button:nth-child(2)')).minWidth, '28px')
  assert.equal(banner.querySelector('b'), null)
  assert.match(slide.textContent, /<b>alpha/)
  // The progress fill enters from the left, while the next page enters from the right.
  const rules = document.querySelector<HTMLStyleElement>('.fx-market style')!.sheet!.cssRules
  const offsets = (name: string) => {
    const animation = [...rules].find(rule => rule instanceof window.CSSKeyframesRule && rule.name === name) as CSSKeyframesRule
    return [...animation.cssRules].map(frame => (frame as CSSKeyframeRule).style.transform)
  }
  const fill = offsets('fx-market-countdown')
  const push = offsets('fx-market-push')
  assert.match(fill[0], /-100%/)
  assert.match(fill[1], /translateX\(0(px)?\)/)
  assert.match(push[0], /translateX\(0(px)?\)/)
  assert.match(push[1], /-100%/)
  assert.ok(countdown())
  finish('.fx-market-countdown')
  assert.equal(countdown(), null)
  const pages = [...slide.querySelectorAll('.fx-market-track .fx-market-page')]
  assert.deepEqual(pages.map(p => p.getAttribute('data-page')), ['0', '1'])
  assert.equal(pages[0].getAttribute('aria-hidden'), 'true')
  assert.equal(find('.fx-market-dots [aria-pressed=true]').getAttribute('aria-label'), '推荐 连接')
  finish('.fx-market-track')
  assert.equal(slide.querySelectorAll('.fx-market-page').length, 1)
  assert.equal(slide.firstElementChild, pages[1])
  assert.ok(countdown())
  assert.match(slide.textContent, /<b>beta/)
  assert.equal(banner.querySelectorAll('button').length, 5)
  slide.click()
  assert.equal(search.value, '连接')
  assert.equal(clear.hidden, false)
  assert.equal(document.activeElement, search)
  assert.deepEqual(names(), ['连接'])
  assert.match(find('.fx-market-panel').textContent, /beta/)
  assert.ok(banner.hidden)
  assert.equal(countdown(), null)
  assert.equal(document.querySelector('.fx-market-panel:not([hidden])'), null)
  assert.equal(document.querySelector('.fx-market-spinner'), null)
  search.value = '连'
  search.dispatchEvent(new window.Event('input'))
  assert.deepEqual(names(), ['连接', '连接'])
  search.value = ''
  search.dispatchEvent(new window.Event('input'))
  assert.ok(!banner.hidden)
  assert.ok(clear.hidden)
  button('.fx-market-dots button:nth-child(3)').click()
  assert.equal(search.value, '')
  assert.equal(countdown(), null)
  finish('.fx-market-track')
  assert.ok(countdown())
  slide.click()
  assert.equal(search.value, 'gamma')
  assert.deepEqual(names(), ['gamma'])
  assert.equal(clear.hidden, false)
  clear.focus()
  clear.click()
  assert.equal(document.activeElement, search)
  assert.equal(search.value, '')
  assert.ok(clear.hidden)
  assert.deepEqual(names(), ['天气', '连接', 'gamma', '连接'])
  assert.equal(banner.hidden, false)
  assert.ok(countdown())

  const first = find('.fx-market-item')
  const panel = find('.fx-market-panel')
  assert.equal(document.querySelectorAll('.fx-market-dot').length, 1)
  assert.match(button('.fx-market-tile').getAttribute('aria-label')!, /可更新.*v1 → v2/)
  first.dispatchEvent(new window.MouseEvent('mouseenter'))
  assert.equal(panel.hidden, false)
  assert.match(panel.textContent, /预报.*更新/)
  assert.doesNotMatch(panel.textContent, /undefined|false/)
  first.dispatchEvent(new window.MouseEvent('mouseleave'))
  assert.equal(panel.hidden, true)
  button('.fx-market-tile').focus()
  assert.equal(panel.hidden, false)
  assert.equal(panel.querySelector('button, a, input'), null)
  assert.equal(panel.getAttribute('role'), 'tooltip')
  document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape' }))
  assert.equal(panel.hidden, true)
  first.dispatchEvent(new window.MouseEvent('mouseenter'))
  document.body.dispatchEvent(new window.Event('pointerdown', { bubbles: true }))
  assert.equal(panel.hidden, true)

  choose('功能增强')
  assert.deepEqual(names(), ['天气'])
  assert.ok(banner.hidden)
  choose('工作流节点')
  assert.deepEqual(names(), ['天气', '连接'])
  search.value = '预报'
  search.dispatchEvent(new window.Event('input'))
  assert.deepEqual(names(), ['天气'])
  assert.equal(first, find('.fx-market-item'))
  choose('其他')
  assert.deepEqual(names(), [])
  search.value = ''
  search.dispatchEvent(new window.Event('input'))
  assert.deepEqual(names(), ['gamma', '连接'])
  search.value = '无匹配'
  search.dispatchEvent(new window.Event('input'))
  assert.deepEqual(names(), [])
  assert.equal(clear.hidden, false)
  clear.click()
  assert.equal(search.value, '')
  assert.ok(clear.hidden)
  assert.equal(find('.fx-market-types [aria-pressed=true]').textContent, '全部')
  assert.deepEqual(names(), ['天气', '连接', 'gamma', '连接'])
  assert.equal(banner.hidden, false)
  assert.ok(countdown())
  button('[data-action=show-updates]').click()
  assert.ok(banner.hidden)
  assert.equal(countdown(), null)
})

test('market downloads have independent spinners, stacked approvals and inline errors across live catalog changes', async t => {
  const start = setupClient(t)
  const repository = { id: 'flowx', url: 'https://example.org/market.git', ref: 'main' }
  const base = '/api/marketplace/repositories/flowx'
  const plugins = ['alpha', 'beta', 'broken'].map(name => ({
    name, version: '1', source: 'installed', enabled: true, dir: '/plugins/' + name,
  }))
  const previews: string[] = []
  const installed: string[] = []
  const download = Promise.withResolvers<void>()
  const firstList = Promise.withResolvers<void>()
  let revision = 'original'
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url === '/api/plugins') {
      const result = Response.json({ plugins: plugins.filter(item => installed.includes(item.name)) })
      if (installed.length === 1) await firstList.promise
      return result
    }
    if (url === '/api/marketplace/updates') return Response.json({
      count: 0, repositories: {}, catalogs: [{ repository, revision, updateFrom: {} }],
    })
    if (url === base + '/plugins') return Response.json({ repository, revision, source: 'git', plugins })
    const data = JSON.parse(String(init.body))
    if (url === base + '/preview') {
      const name = data.items[0].name
      previews.push(name)
      assert.equal(data.revision, 'original')
      if (name === 'broken') return Response.json({
        revision, source: 'git', results: [{ name, error: { message: '无法下载插件目录' } }],
      })
      await download.promise
      revision = 'reviewed'
      return Response.json({ revision, source: 'git', results: [{
        plugin: plugins.find(item => item.name === name), registrations: {}, fingerprint: 'digest-' + name,
      }] })
    }
    if (url === base + '/install') {
      assert.deepEqual(data, { name: data.name, revision: 'reviewed', fingerprint: 'digest-' + data.name })
      installed.push(data.name)
      return Response.json({ plugin: plugins.find(item => item.name === data.name), restartRequired: false })
    }
    throw new Error('Unexpected request ' + url)
  })
  const kernel = await start(marketPlugins)
  const action = (index: number) => button('.fx-market-item:nth-child(' + index + ') .fx-market-tile')
  const dialogs = () => [...document.querySelectorAll<HTMLDialogElement>('dialog.fx-modal[open]')]
  const approveTop = () => dialogs().at(-1)!.querySelector<HTMLButtonElement>('.fx-btn-primary')!.click()
  button('[data-nav="plugins"]').click()
  await waitFor(() => !button('[data-action="show-marketplace"]').disabled, 'plugin sidebar')
  button('[data-action="show-marketplace"]').click()
  await waitFor(() => action(1), 'catalog')
  const page = document.querySelector<HTMLElement>('[data-plugins-page]')!
  const list = document.querySelector<HTMLElement>('.fx-market-list')!
  const gutter = (element: Element) => window.getComputedStyle(element).getPropertyValue('scrollbar-gutter')
  assert.equal(gutter(page), 'stable')
  assert.equal(gutter(button('.fx-plugin-list')), 'stable')
  assert.notEqual(gutter(button('.fx-page-sidebar')), 'stable')
  button('[data-action="show-updates"]').click()
  assert.match(list.textContent, /暂无可更新/)
  assert.equal(gutter(page), 'stable')
  button('.fx-market-tabs button').click()
  page.scrollTop = 290
  const first = action(1)
  assert.match(first.getAttribute('aria-label')!, /安装$/)
  first.focus()
  first.click()
  assert.equal(action(1), first)
  assert.ok(first.querySelector('.fx-market-artwork .fx-market-spinner'))
  assert.equal(find('.fx-market-panel').hidden, true)
  assert.equal(page.scrollTop, 290)
  first.click()
  assert.equal(action(1).disabled, true)
  assert.equal(action(2).disabled, false)
  action(2).click()
  action(3).click()
  await waitFor(() => document.querySelector('.fx-market-item:nth-child(3) [role=alert]'), 'row error')
  assert.equal(action(3).disabled, false)
  assert.deepEqual(previews, ['alpha', 'beta', 'broken'])
  assert.equal(document.querySelectorAll('.fx-market-item button[aria-busy=true] .fx-market-spinner').length, 2)
  assert.equal(document.querySelector('.fx-plugin-notice:not([hidden])'), null)
  assert.equal(page.scrollTop, 290)
  page.scrollTop = 175
  download.resolve()
  await waitFor(() => dialogs().length === 2, 'stacked approvals')
  assert.equal(page.scrollTop, 175)
  assert.match(dialogs()[0].textContent, /reviewed.*alpha/)
  assert.match(dialogs()[1].textContent, /reviewed.*beta/)
  revision = 'new-head'
  kernel.emit('invalidate', 'marketplace')
  await waitFor(() => button('.fx-market-source').textContent.includes(revision), 'live catalog change')
  approveTop()
  await waitFor(() => installed.length === 1, 'top approval')
  assert.match(action(2).textContent, /安装中/)
  assert.equal(dialogs().length, 1)
  approveTop()
  await waitFor(() => action(1).querySelector('.fx-market-installed'), 'second install')
  firstList.resolve()
  await waitFor(() => action(2).querySelector('.fx-market-installed'), 'late sidebar response')
  assert.deepEqual(installed, ['beta', 'alpha'])
  assert.match(action(1).getAttribute('aria-label')!, /已安装.*查看详情/)
  assert.equal(dialogs().length, 0)
  assert.equal(document.querySelector('.fx-plugin-notice:not([hidden])'), null)
  assert.equal(document.querySelector('.fx-market-spinner'), null)
  assert.equal(page.scrollTop, 175)
})

test('market navigation reuses pending and rendered catalogs and only reads changed revisions', async t => {
  const start = setupClient(t)
  const base = '/api/marketplace/repositories'
  const active = { repository: { id: 'flowx', url: 'default' }, revision: 'a', checking: true, updateFrom: {} }
  const other = { repository: { id: 'custom', url: 'custom' }, revision: 'b', checking: false, updateFrom: {} }
  const calls: string[] = []
  const first = Promise.withResolvers<void>()
  const latest = Promise.withResolvers<void>()
  let failed: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url === '/api/plugins') return Response.json({ plugins: [] })
    calls.push(url)
    if (url === '/api/marketplace/updates') return Response.json({
      count: 0, repositories: {}, plugins: [], failed, catalogs: [active, other], checking: active.checking,
    })
    const { repository, revision } = url === base + '/flowx/plugins' ? active : other
    if (revision === 'a') await first.promise
    if (revision === 'c') await latest.promise
    init.signal?.throwIfAborted()
    return Response.json({ repository, revision, source: 'git', plugins: [{ name: 'demo-' + revision }] })
  })
  const kernel = await start(marketPlugins)
  const title = () => document.querySelector('.fx-market-item h2')?.textContent
  const market = () => button('[data-action="show-marketplace"]')
  const select = (id: string) => {
    const source = document.querySelector<HTMLSelectElement>('[aria-label="市场仓库"]')!
    source.value = id
    source.dispatchEvent(new window.Event('change'))
  }
  button('[data-nav="plugins"]').click()
  await waitFor(() => !market().disabled, 'plugins ready')
  market().click()
  await waitFor(() => calls.includes(base + '/flowx/plugins'), 'initial catalog read')
  button('[data-action="show-updates"]').click()
  button('.fx-market-tabs button').click()
  button('[data-action="show-install"]').click()
  market().click()
  select('custom')
  await waitFor(() => title() === 'demo-b', 'other catalog')
  first.resolve()
  await sleep(0)
  assert.equal(title(), 'demo-b')
  select('flowx')
  assert.equal(title(), 'demo-a')
  assert.doesNotMatch(button('.fx-market').textContent, /正在读取市场索引/)
  select('custom')
  assert.equal(title(), 'demo-b')
  select('flowx')
  assert.deepEqual(calls, ['/api/marketplace/updates', base + '/flowx/plugins', base + '/custom/plugins'])

  const search = document.querySelector<HTMLInputElement>('[aria-label="搜索市场插件"]')!
  search.value = 'demo'
  search.dispatchEvent(new window.Event('input'))
  active.checking = false
  active.revision = 'c'
  kernel.emit('invalidate', 'marketplace')
  await waitFor(() => calls.filter(url => url === base + '/flowx/plugins').length === 2, 'new revision')
  assert.equal(title(), 'demo-a')
  latest.resolve()
  await waitFor(() => title() === 'demo-c', 'background replacement')
  assert.equal(search.value, 'demo')
  failed = ['flowx']
  kernel.emit('invalidate', 'marketplace')
  await waitFor(() => button('.fx-market').textContent.includes('刷新失败'), 'stale result warning')
  assert.equal(title(), 'demo-c')
  assert.equal(calls.filter(url => url.endsWith('/plugins')).length, 3)
})

test('market update counts appear before visiting plugins, survive nav changes and clear across both entries', async t => {
  const start = setupClient(t)
  const calls: string[] = []
  let count = 2
  const sources = mockEventSource(t)
  const repo = { id: 'custom', url: 'file:///repo' }
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    calls.push((init.method || 'GET') + ' ' + url)
    if (url === '/api/marketplace/updates') return Response.json({
      count, repositories: count ? { custom: count } : {}, catalogs: [
        { repository: { id: 'flowx', url: 'default' }, revision: 'abc', updateFrom: {} },
        { repository: repo, revision: '123', updateFrom: {} },
      ],
    })
    if (url === '/api/plugins') return Response.json({ plugins: [] })
    if (url === '/api/marketplace/repositories/custom/plugins') return Response.json({
      repository: repo, revision: '123', plugins: [], source: 'git',
    })
    throw new Error(url)
  })
  const kernel = await start(marketPlugins, {}, '/flowx/client-events')
  const nav = () => document.querySelector<HTMLElement>('[data-nav="plugins"]')!
  const market = () => document.querySelector<HTMLElement>('[data-action="show-marketplace"]')!
  const badge = (node: HTMLElement) => node.querySelector('.fx-plugin-update-count')?.textContent
  await waitFor(() => badge(nav()) === '2', 'startup badge')
  assert.deepEqual(calls, ['GET /api/marketplace/updates'])
  kernel.manifest.preferences = { navOrder: ['plugins', 'main'] }
  kernel.emit('storage', { plugin: 'ui-shell', key: 'navOrder' })
  assert.equal(badge(nav()), '2')
  nav().click()
  await waitFor(() => !market().hasAttribute('disabled'), 'plugin view')
  assert.equal(badge(market()), '2')
  market().click()
  const source = () => document.querySelector<HTMLSelectElement>('[aria-label="市场仓库"]')!
  await waitFor(() => source().value === 'custom', 'select market containing updates')
  assert.match(source().selectedOptions[0].textContent, /2 个可更新/)
  count = 1
  sources[0].emit('invalidate', { key: 'marketplace' })
  await waitFor(() => badge(market()) === '1' && badge(nav()) === '1', 'partial update')
  assert.match(source().selectedOptions[0].textContent, /1 个可更新/)
  count = 0
  sources[0].emit('hello', {})
  await waitFor(() => !badge(nav()) && !badge(market()), 'reconnected after final update')
  assert.equal(source().selectedOptions[0].textContent, repo.url)
  assert.ok(calls.every(call => call.startsWith('GET ')))
})

test('combined updates group by pinned market, require one approval and keep failed items visible', async t => {
  const start = setupClient(t)
  const repos = ['one', 'two'].map(id => ({ id, url: 'https://example.org/' + id + '.git', ref: 'main' }))
  const local = ['alpha', 'beta', 'gamma'].map(name => ({
    name, version: '1', source: 'installed', allowed: true, enabled: true, dir: '/plugins/' + name,
  }))
  const candidates = local.map(({ name }, i) => ({
    name, version: '2', updateFrom: '1', source: 'git', revision: 'rev-' + repos[i % 2].id, repository: repos[i % 2],
  }))
  const calls: string[] = []
  const base = '/api/marketplace/repositories'
  let checking = true
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url === '/api/plugins') return Response.json({ plugins: local })
    if (url === base + '/one/plugins' || url === base + '/two/plugins') {
      const repository = repos.find(repo => url === base + '/' + repo.id + '/plugins')!
      return Response.json({
        repository, revision: 'rev-' + repository.id, source: 'git',
        plugins: candidates.filter(p => p.repository === repository).map(p => ({
          ...p, image: 'https://example.org/' + p.name, owner: repository.id + '-owner',
        })),
      })
    }
    if (url === '/api/marketplace/updates/refresh') {
      checking = false
      return Response.json({ ok: true })
    }
    if (url === '/api/marketplace/updates') {
      const plugins = candidates.filter((_, i) => local[i].version === '1')
      const catalogs = repos.map(repository => ({ repository, revision: 'rev-' + repository.id, updateFrom: {} }))
      return Response.json({ count: plugins.length, plugins, repositories: { one: 2, two: 1 }, checking, failed: [], catalogs })
    }
    const [, id, action] = url.match(/\/(one|two)\/(preview|update)$/)!
    calls.push(id + '/' + action)
    const { items, revision } = JSON.parse(String(init.body))
    assert.equal(revision, 'rev-' + id)
    const names = id === 'one' ? ['alpha', 'gamma'] : ['beta']
    assert.deepEqual(items, names.map(name => action === 'preview'
      ? { name, updateFrom: '1' } : { name, updateFrom: '1', fingerprint: name + '-digest' }))
    if (action === 'preview') return Response.json({ revision, source: 'git', results: names.map(name => ({
      plugin: { name, version: '2', dir: '/plugins/' + name, enabled: true }, currentVersion: '1',
      registrations: { nodes: [name + '.query'] }, fingerprint: name + '-digest',
    })) })
    if (id === 'one') return Response.json({ error: { message: '仓库已更新' } }, { status: 409 })
    local[1].version = '2'
    return Response.json({ results: [{ ok: true, plugin: local[1], restartRequired: true }] })
  })
  await start(marketPlugins)
  const all = () => button('[data-action="update-all"]')
  button('[data-nav="plugins"]').click()
  await waitFor(() => !button('[data-action="show-marketplace"]').disabled, 'market ready')
  button('[data-action="show-marketplace"]').click()
  button('[data-action="show-updates"]').click()
  await waitFor(() => document.querySelectorAll('.fx-market-item').length === 3, 'highest version per plugin')
  assert.equal(all().disabled, true)
  checking = false
  ;(window as any).__FLOWX_CLIENT__.emit('invalidate', 'marketplace')
  await waitFor(() => !all().disabled, 'all indexes available')
  assert.match(button('.fx-market-item').textContent, /v1 → v2.*one.git/)
  await waitFor(() => document.querySelectorAll('.fx-market-tile img').length === 3, 'cross-market thumbnails')
  assert.match(find('.fx-market-item:nth-child(2) .fx-market-owner').textContent, /@two-owner/)
  button('[data-action="check-updates"]').click()
  await waitFor(() => !all().disabled, 'rechecked all markets')
  all().click()
  await waitFor(() => button('dialog.fx-modal'), 'one approval for both repositories')
  assert.deepEqual(calls, ['one/preview', 'two/preview'])
  const cards = [...document.querySelectorAll('.fx-plugin-review article')].map(card => card.textContent)
  assert.equal(cards.length, 3)
  assert.match(cards[0], /alpha.*v1 → v2.*one.git.*alpha.query/)
  assert.match(cards[2], /beta.*two.git.*beta.query/)
  button('dialog.fx-modal button').click()
  await waitFor(() => !all().disabled, 'cancel combined update')
  assert.equal(calls.length, 2)
  all().click()
  await waitFor(() => button('dialog.fx-modal'), 'review combined update again')
  button('dialog.fx-modal .fx-btn-primary').click()
  await waitFor(() => !all().disabled && all().textContent.includes('（2）'), 'partial update')
  assert.deepEqual(calls.slice(2), ['one/preview', 'two/preview', 'one/update', 'two/update'])
  assert.match(button('.fx-market [role="status"]').textContent, /已更新 1.*重启.*beta.*alpha、gamma：仓库已更新/)
  assert.equal(document.querySelectorAll('.fx-market-item').length, 2)
  assert.equal(button('[data-nav="plugins"] .fx-plugin-update-count').textContent, '2')
})
