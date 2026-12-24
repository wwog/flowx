/// <reference lib="dom" />
import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { pathToFileURL } from 'node:url'
import { JSDOM } from 'jsdom'
import { sleep } from './helpers.ts'
// @ts-expect-error browser kernel is a JS module
import { boot } from '../packages/client-kernel/src/kernel.js'

const christmas = { id: 'christmas', date: '2026-12-25' }
const plugin = 'flowx-festivals'
const entries = ['flowx-agent', plugin, 'ui-shell'].map(name => ({
  name, url: pathToFileURL('plugins/' + name + '/client.js').href,
}))

async function until(check: () => unknown) {
  for (let i = 0; i < 100; i++) {
    if (check()) return
    await sleep(10)
  }
  assert.fail('Timed out waiting for ' + check)
}

async function workbench(t: TestContext, { development = false, desktop = false, reduced = false } = {}) {
  const { window } = new JSDOM('<div id="flowx-root" inert></div>', { url: 'http://localhost', pretendToBeVisual: true })
  const { document, Node, Element } = window
  Object.assign(globalThis, { window, document, Node, Element })
  if (desktop) Object.assign(window, { __FLOWX_DESKTOP__: { label: 'main' } })
  if (reduced) Object.assign(window, {
    matchMedia: (query: string) => Object.assign(new window.EventTarget(), { matches: query.includes('prefers-reduced-motion') }),
  })
  const calendar = { development, active: christmas as typeof christmas | null, refreshAfterMs: 86400000 }
  const prefs = new Map<string, unknown>([['preview', development ? 'auto' : 'spring']])
  const intros: unknown[] = []
  let bursts = 0
  Object.assign(Element.prototype, {
    animate(this: HTMLElement, _: Keyframe[], options: KeyframeAnimationOptions) {
      if (this.parentElement?.classList.contains('fx-fest-overlay') && options.iterations !== Infinity) bursts++
      return { cancel() {}, pause() {}, play() {} }
    },
  })
  let invalidate: (() => void) | undefined
  const find = (selector: string) => document.querySelector<HTMLElement>(selector)
  const click = (selector: string) => find(selector)!.click()
  const root = document.documentElement
  t.mock.method(globalThis, 'fetch', async (path: string, init: RequestInit) => {
    if (path === '/api/festivals') {
      // Simulate a storage event overtaking the read made immediately after PUT.
      if (invalidate) {
        queueMicrotask(invalidate)
        invalidate = undefined
      }
      return Response.json(calendar)
    }
    if (path === '/api/festivals/intro') {
      intros.push(JSON.parse(String(init.body)))
      return Response.json({ play: intros.length === 1 })
    }
    if (path === '/flowx/storage/' + plugin) return Response.json({ entries: [...prefs] })
    if (path.startsWith('/flowx/storage/' + plugin + '?key=')) {
      assert.equal(init.method, 'PUT')
      prefs.set(path.split('=')[1]!, JSON.parse(String(init.body)).value)
      invalidate = sync
      return Response.json({ ok: true })
    }
    if (path === '/api/agent') return Response.json({
      providers: [], channels: [], chats: [], commands: [{ name: '/创建插件', hint: '创建插件' }],
      projects: [{ name: 'flowx', id: 'p', self: true, bindings: {} }],
    })
    throw Error(path)
  })
  const kernel = await boot({ plugins: entries, preferences: { theme: 'dark' } })
  t.after(async () => {
    kernel.disposePlugins()
    await sleep(15)
    window.close()
    for (const key of ['window', 'document', 'Node', 'Element']) Reflect.deleteProperty(globalThis, key)
  })
  const sync = () => kernel.emit('storage', { plugin, key: 'preview' })
  await until(() => root.dataset.festival)
  assert.equal(intros.length, 0)
  find('#flowx-root')!.removeAttribute('inert')
  if (!reduced) {
    await until(() => intros.length)
    assert.deepEqual(intros, [christmas])
  }
  kernel.get('shell').navigate('settings', { section: 'festivals' })
  return { root, find, click, kernel, prefs, intros, calendar, sync, bursts: () => bursts }
}

test('development preview switches artwork, preserves the Agent draft and cleans up on hot removal', async t => {
  const { root, find, click, kernel, prefs, intros, sync, bursts } = await workbench(t, { development: true })
  assert.equal(root.dataset.festival, 'christmas')
  assert.equal(find('.fx-fest-lights'), null)
  assert.ok(find('.fx-fest-overlay[aria-hidden=true]'))
  assert.equal(find('.fx-fest-grid')!.childElementCount, 6)
  const opening = bursts()
  assert.ok(opening > 0)
  click('.fx-fest-choice[value="spring"]')
  await until(() => find('[value="spring"][aria-pressed=true]:enabled'))
  assert.equal(root.dataset.festival, 'spring')
  assert.equal(prefs.get('preview'), 'spring')
  assert.equal(intros.length, 1)
  assert.ok(bursts() > opening)
  click('[data-nav=agent]')
  await until(() => find('textarea[placeholder*="新春"][placeholder*="指令"]'))
  assert.ok(find('.ag-empty .fx-fest-mascot[aria-label="春节 Agent"]'))
  click('.ag-empty button[aria-label="创建插件"]')
  const input = find('textarea') as HTMLTextAreaElement
  await until(() => input.value === '/创建插件 ')
  prefs.set('preview', 'mid-autumn')
  sync()
  await until(() => find('textarea[placeholder*="中秋"]'))
  assert.equal(input, find('textarea'))
  assert.equal(input.value, '/创建插件 ')
  await kernel.updateModules(entries.filter(entry => entry.name !== plugin))
  await until(() => find('.ag-empty > svg'))
  assert.equal(find('.fx-fest-overlay, .fx-fest-pin, .fx-fest-scene'), null)
  assert.equal(root.dataset.festival, undefined)
  assert.equal(root.style.colorScheme, 'dark')
  assert.equal(input.placeholder, '向 Agent 提问，输入 / 使用指令')
  assert.equal(input.value, '/创建插件 ')
})

test('release ignores stored previews, supports only the switch and follows host dates after reconnection', async t => {
  const { root, find, click, calendar, prefs, kernel, intros } = await workbench(t, { desktop: true })
  assert.equal(root.dataset.festival, 'christmas')
  assert.ok(find('.fx-fest-lights'))
  assert.equal(find('.fx-fest-preview'), null)
  click('[role=switch]')
  await until(() => find('[role=switch][aria-checked=false]:enabled'))
  assert.equal(prefs.get('enabled'), false)
  assert.equal(prefs.get('preview'), 'spring')
  assert.equal(find('.fx-fest-overlay, .fx-fest-lights, .fx-fest-pin'), null)
  assert.equal(root.style.colorScheme, 'dark')
  calendar.active = null
  click('[role=switch]')
  await until(() => find('[role=switch][aria-checked=true]:enabled'))
  assert.equal(root.dataset.festival, undefined)
  calendar.active = { id: 'new-year', date: '2027-01-01' }
  kernel.emit('storage', { preferences: {} })
  await until(() => root.dataset.festival === 'new-year')
  assert.deepEqual(intros, [christmas, calendar.active])
  assert.ok(find('.fx-fest-lights'))
  assert.equal(find('.fx-fest-preview'), null)
})

test('reduced motion keeps artwork without claiming the intro, and midnight removes an expired scene', async t => {
  const { calendar, root, sync, find, intros } = await workbench(t, { reduced: true })
  calendar.active = { id: 'new-year', date: '2027-01-01' }
  calendar.refreshAfterMs = 25
  sync()
  await until(() => root.dataset.festival === 'new-year')
  assert.ok(find('.fx-fest-scene'))
  assert.equal(find('.fx-fest-overlay > span'), null)
  calendar.active = null
  calendar.refreshAfterMs = 86400000
  await until(() => !root.dataset.festival)
  assert.equal(find('.fx-fest-overlay, .fx-fest-pin, .fx-fest-scene'), null)
  assert.deepEqual(intros, [])
})
