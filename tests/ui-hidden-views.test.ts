import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import {
  absent, clientPlugin, clientTest, expectAttribute, expectText, find, mockApi, moduleUrl, present, setupClient,
} from './dom.ts'
import { waitFor } from './helpers.ts'

const weather = { name: 'sample-view', url: moduleUrl(`
  export const inject = ['shell']
  export function apply(ctx) {
    const page = ctx.shell.registerPage({ id: 'weather', label: '天气', icon: '☀' }, () => '天气详情')
    ctx.provide('weatherPage', page)
  }
`) }
const order = () => Array.from(document.querySelectorAll<HTMLElement>('nav [data-nav]'), tab => tab.dataset.nav)
function hide(tab: string) {
  const target = find('[data-nav=' + tab + '] .fx-nav-item-label')
  assert.equal(target.dispatchEvent(new window.MouseEvent('contextmenu', {
    bubbles: true, cancelable: true, button: 2, clientX: 140, clientY: 50,
  })), false)
  assert.equal(find('.fx-nav-menu').style.left, '140px')
  find('[data-action=hide-view]').click()
}

function recordPreferences(t: TestContext) {
  const writes: unknown[][] = []
  mockApi(t, (url, init) => {
    writes.push([url.split('?key=')[1], JSON.parse(String(init.body)).value])
    return { ok: true }
  })
  return writes
}

test('hiding the active tab leaves its page available for temporary visits and restores its slot', async t => {
  const writes = recordPreferences(t)
  const start = setupClient(t, { persistTabs: true })
  const kernel = await start(['ui-shell', weather], {
    navOrder: ['main', 'weather', 'absent', 'plugins'], lastPage: 'weather',
  })
  const shell = kernel.get('shell')
  const tab = find('[data-nav=weather]')
  assert.equal(shell.activeView(), 'weather')
  hide('weather')
  assert.equal(shell.activeView(), 'main')
  assert.deepEqual(order(), ['main', 'plugins'])
  assert.ok(shell.pages().includes('weather'))
  find('[data-nav=plugins]').dispatchEvent(new window.KeyboardEvent('keydown', {
    key: 'ArrowLeft', altKey: true, bubbles: true,
  }))
  assert.deepEqual(order(), ['plugins', 'main'])
  find('[data-nav=settings]').click()
  find('[data-section=hidden-views]').click()
  expectText('.fx-settings h1', '隐藏视图')
  find('[aria-label=访问天气]').click()
  expectText('main', '天气详情')
  absent('.fx-nav-highlight')
  assert.equal(tab.isConnected, false)
  assert.equal(kernel.manifest.preferences.lastPage, 'settings')
  find('[data-nav=settings]').click()
  const restore = find('[aria-label=恢复天气]')
  restore.focus()
  restore.click()
  assert.equal(shell.activeView(), 'settings')
  assert.equal(find('[data-nav=weather]'), tab)
  assert.deepEqual(order(), ['plugins', 'weather', 'main'])
  assert.equal(find('.fx-empty').hidden, false)
  assert.equal(document.activeElement, find('.fx-hide-view'))
  await waitFor(() => writes.length === 6)
  assert.deepEqual(writes, [
    ['hiddenViews', ['weather']], ['lastPage', 'main'],
    ['navOrder', ['plugins', 'weather', 'absent', 'main']],
    ['lastPage', 'settings'], ['lastPage', 'settings'], ['hiddenViews', []],
  ])
})

test('hidden views sync in place, retain badges and remain hidden across plugin replacement', async t => {
  const writes = recordPreferences(t)
  const start = setupClient(t)
  const shell = clientPlugin('ui-shell')
  const kernel = await start([shell, weather], {
    lastPage: 'weather', navOrder: ['weather', 'main'], hiddenViews: ['weather', 'settings', 'weather', null, 'bad id'],
  })
  assert.deepEqual(order(), ['main', 'plugins'])
  assert.equal(kernel.get('shell').activeView(), 'main')
  const sidebar = find('.fx-page-sidebar')
  sidebar.scrollTop = 80
  const sync = (...hiddenViews: string[]) => {
    kernel.manifest.preferences = { ...kernel.manifest.preferences, hiddenViews }
    kernel.emit('storage', { plugin: 'ui-shell', key: 'hiddenViews' })
  }
  sync('main', 'weather')
  absent('.fx-nav-highlight')
  assert.equal(find('.fx-page-sidebar'), sidebar)
  assert.equal(sidebar.scrollTop, 80)
  assert.equal(kernel.get('shell').activeView(), 'main')
  kernel.emit('activity', { runningWorkflows: 3 })
  sync('weather')
  expectText('[aria-current=page] .fx-nav-running', '3')
  find('[data-nav=settings]').click()
  find('[data-section=hidden-views]').click()
  const pane = find('.fx-settings')
  const visit = find('[aria-label=访问天气]')
  pane.scrollTop = 120
  visit.focus()
  sync('main', 'weather')
  sync('main', 'weather', 'plugins')
  assert.equal(find('[aria-label=访问天气]'), visit)
  assert.equal(document.activeElement, visit)
  assert.equal(pane.scrollTop, 120)
  assert.equal(find('.fx-settings'), pane)
  assert.equal(find('.fx-hide-view').hasAttribute('disabled'), true)
  const weatherPage = kernel.get('weatherPage')
  weatherPage.setLabel('本地天气')
  assert.equal(find('[aria-label=访问本地天气]'), visit)
  present('[aria-label=恢复本地天气]')
  assert.equal(document.activeElement, visit)
  assert.equal(pane.scrollTop, 120)
  await kernel.updateModules([shell])
  assert.equal(visit.isConnected, false)
  await kernel.updateModules([shell, weather])
  weatherPage.setLabel('过期名称')
  assert.deepEqual(order(), [])
  present('[aria-label=访问天气]')
  assert.equal(find('.fx-settings'), pane)
  assert.deepEqual(writes, [])
})

test('settings stays reachable when every tab is hidden and offers a touch-friendly way to hide', async t => {
  const writes = recordPreferences(t)
  const kernel = await setupClient(t)(['ui-shell'], { hiddenViews: ['plugins'] })
  hide('main')
  assert.deepEqual(order(), [])
  expectAttribute(find('[data-nav=settings]'), 'aria-current', 'page')
  expectText('.fx-settings h1', '隐藏视图')
  find('[aria-label=恢复工作流]').click()
  assert.deepEqual(order(), ['main'])
  find('.fx-hide-view').click()
  find('[role=option]:not([aria-disabled])').click()
  assert.equal(kernel.get('shell').activeView(), 'settings')
  assert.deepEqual(order(), [])
  assert.equal(document.activeElement, find('[aria-label=访问工作流]'))
  await waitFor(() => writes.length === 3)
  assert.deepEqual(writes.at(-1), ['hiddenViews', ['plugins', 'main']])
})

clientTest('a late registration cannot reopen a tab hidden while startup was pending', async start => {
  const shell = clientPlugin('ui-shell')
  const kernel = await start([shell], { lastPage: 'weather' })
  kernel.manifest.preferences = { hiddenViews: ['weather'] }
  kernel.emit('storage', { plugin: 'ui-shell', key: 'hiddenViews' })
  await kernel.updateModules([shell, weather])
  assert.equal(kernel.get('shell').activeView(), 'main')
  assert.deepEqual(order(), ['main', 'plugins'])
})

clientTest('desktop targets can open a hidden page even when there are no visible tabs', async start => {
  Object.assign(window, { __FLOWX_DESKTOP__: { page: 'weather' } })
  const shell = clientPlugin('ui-shell')
  const kernel = await start([shell, weather], { hiddenViews: ['main', 'plugins', 'weather'] })
  assert.equal(kernel.get('shell').activeView(), 'weather')
  assert.deepEqual(order(), [])
  await kernel.updateModules([shell])
  expectText('.fx-settings h1', '隐藏视图')
  expectAttribute(find('[data-nav=settings]'), 'aria-current', 'page')
})
