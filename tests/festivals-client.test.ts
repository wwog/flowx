/// <reference lib="dom" />
import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { pathToFileURL } from 'node:url'
import { JSDOM } from 'jsdom'
import { sleep } from './helpers.ts'
import { boot } from './dom.ts'
// @ts-expect-error browser catalog is a JS module
import { festivals } from '../plugins/flowx-festivals/client.modules/themes.js'

const christmas = { id: 'christmas', date: '2026-12-25' }
const plugin = 'flowx-festivals'
const entries = ['flowx-agent', plugin, 'ui-shell'].map(name => ({
  name, url: pathToFileURL('plugins/' + name + '/client.js').href,
}))
const closeDecoration = (id: string) =>
  window.dispatchEvent(new window.CustomEvent('flowx-decoration-close', { detail: id }))

async function until(check: () => unknown) {
  for (let i = 0; i < 100; i++) {
    if (check()) return
    await sleep(10)
  }
  assert.fail('Timed out waiting for ' + check)
}

async function workbench(t: TestContext, {
  desktop = false, reduced = false, preview = '',
} = {}) {
  const { window } = new JSDOM('<div id="flowx-root" inert></div>', { url: 'http://localhost', pretendToBeVisual: true })
  const { document, Node, Element } = window
  Object.assign(globalThis, { window, document, Node, Element })
  const decorations: (string | null)[] = []
  if (desktop) Object.assign(window, { __FLOWX_DESKTOP__: {
    label: 'main', async setDecoration(id: string | null) { decorations.push(id) },
  } })
  if (reduced) Object.assign(window, {
    matchMedia: (query: string) => Object.assign(new window.EventTarget(), { matches: query.includes('prefers-reduced-motion') }),
  })
  const calendar = {
    active: christmas as typeof christmas | null, refreshAfterMs: 86400000,
    preview: preview ? { id: preview, selectedAt: Date.now() } : null,
  }
  const prefs = new Map<string, unknown>()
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
      // Simulate a cross-window event overtaking the read made immediately after a save.
      if (invalidate) {
        queueMicrotask(invalidate)
        invalidate = undefined
      }
      return Response.json(calendar)
    }
    if (path === '/api/festivals/preview') {
      assert.equal(init.method, 'POST')
      const { id } = JSON.parse(String(init.body))
      calendar.preview = id === null ? null : { id, selectedAt: Date.now() }
      invalidate = () => sync()
      return Response.json({ ok: true })
    }
    if (path === '/api/festivals/intro') {
      intros.push(JSON.parse(String(init.body)))
      return Response.json({ play: intros.length === 1 })
    }
    if (path === '/flowx/storage/' + plugin) return Response.json({ entries: [...prefs] })
    if (path.startsWith('/flowx/storage/' + plugin + '?key=')) {
      const key = path.split('=')[1]!
      if (init.method === 'DELETE') prefs.delete(key)
      else {
        assert.equal(init.method, 'PUT')
        prefs.set(key, JSON.parse(String(init.body)).value)
      }
      invalidate = () => sync(key)
      return Response.json({ ok: true })
    }
    if (path === '/api/agent') return Response.json({
      providers: [], channels: [], chats: [],
      projects: [{ name: 'flowx', id: 'p', cwd: '/work/flowx', self: true, bindings: {} }],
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
  const sync = (key?: string) => key ? kernel.emit('storage', { plugin, key }) : kernel.emit('invalidate', 'festivals')
  await until(() => root.dataset.festival)
  assert.equal(intros.length, 0)
  find('#flowx-root')!.removeAttribute('inert')
  if (!reduced) {
    await until(() => intros.length)
    assert.deepEqual(intros, [preview ? { preview: true } : christmas])
  }
  kernel.get('shell').navigate('settings', { section: 'festivals' })
  return { root, find, click, kernel, prefs, intros, calendar, sync, decorations, bursts: () => bursts }
}

test('a saved preview plays after the splash and stays quiet on subsequent refreshes', async t => {
  const { root, intros, bursts, sync, click, find, calendar } = await workbench(t, { preview: 'spring' })
  assert.equal(root.dataset.festival, 'spring')
  const selection = calendar.preview
  const opening = bursts()
  assert.ok(opening > 0)
  sync()
  document.dispatchEvent(new window.Event('visibilitychange'))
  await sleep(20)
  assert.deepEqual(intros, [{ preview: true }])
  assert.equal(bursts(), opening)
  click('.fx-fest-replay')
  assert.ok(bursts() > opening)
  assert.equal(calendar.preview, selection)
  assert.equal(find('.fx-fest-notice')?.textContent, '')
})

test('manual preview switches artwork, preserves the Agent draft and cleans up on hot removal', async t => {
  const { root, find, click, kernel, prefs, intros, sync, bursts, calendar } = await workbench(t)
  assert.equal(root.dataset.festival, 'christmas')
  assert.equal(find('.fx-fest-lights'), null)
  assert.ok(find('.fx-fest-overlay[aria-hidden=true]'))
  assert.equal(find('.fx-fest-scene'), null)
  const opening = bursts()
  assert.ok(opening > 0)
  click('.fx-fest-choice[value="spring"]')
  await until(() => find('[value="spring"][aria-pressed=true][aria-disabled=false]'))
  assert.equal(root.dataset.festival, 'spring')
  assert.equal(calendar.preview?.id, 'spring')
  assert.equal(intros.length, 1)
  assert.ok(bursts() > opening)
  click('[data-nav=agent]')
  await until(() => find('textarea[placeholder*="新春"]'))
  const mascot = find('.ag-empty .ag-mascot[role="img"]')!
  assert.equal(mascot.getAttribute('aria-label'), '春节智能体')
  const selection = calendar.preview
  const beforeReplay = bursts()
  click('.ag-avatar button[aria-label="重播春节动画"]')
  assert.ok(bursts() > beforeReplay)
  assert.equal(calendar.preview, selection)
  assert.deepEqual(intros, [christmas])
  click('.ag-empty button[aria-label="创建插件"]')
  const input = find('textarea') as HTMLTextAreaElement
  await until(() => input.value === '帮我创建一个插件，')
  calendar.preview = { id: 'mid-autumn', selectedAt: Date.now() }
  sync()
  await until(() => find('textarea[placeholder*="中秋"]'))
  assert.equal(find('.ag-mascot'), mascot)
  assert.equal(mascot.getAttribute('aria-label'), '中秋节智能体')
  assert.ok(find('.ag-avatar button[aria-label="重播中秋节动画"]'))
  assert.equal(input, find('textarea'))
  assert.equal(input.value, '帮我创建一个插件，')
  prefs.set('enabled', false)
  sync('enabled')
  await until(() => mascot.getAttribute('aria-label') === 'Flowx 智能体')
  assert.equal(find('.ag-mascot'), mascot)
  assert.equal(find('.ag-avatar button'), null)
  assert.equal(document.activeElement, input)
  assert.equal(input.placeholder, '向智能体提问')
  prefs.set('enabled', true)
  sync('enabled')
  await until(() => mascot.getAttribute('aria-label') === '中秋节智能体')
  await kernel.updateModules(entries.filter(entry => entry.name !== plugin))
  await until(() => find('.ag-mascot[aria-label="Flowx 智能体"]'))
  assert.equal(find('.ag-mascot'), mascot)
  assert.equal(find('.ag-avatar button'), null)
  assert.equal(find('.fx-fest-overlay, .fx-fest-pin, .fx-fest-scene'), null)
  assert.equal(root.dataset.festival, undefined)
  assert.equal(root.style.colorScheme, 'dark')
  assert.equal(input.placeholder, '向智能体提问')
  assert.equal(input.value, '帮我创建一个插件，')
})

test('only a visible holiday makes the Agent mascot replayable and replay stays in this window', async t => {
  const { click, find, calendar, bursts, intros, sync } = await workbench(t)
  click('[data-nav=agent]')
  await until(() => find('.ag-avatar button[aria-label="重播圣诞节动画"]'))
  const avatar = find('.ag-avatar')!
  const overlay = find('.fx-fest-overlay')
  const initial = bursts()
  click('.ag-avatar button')
  const replayed = bursts()
  assert.ok(replayed > initial)
  click('.ag-avatar button')
  assert.ok(bursts() > replayed)
  assert.equal(find('.fx-fest-overlay'), overlay)
  assert.equal(calendar.preview, null)
  assert.deepEqual(intros, [christmas])
  calendar.active = null
  sync()
  await until(() => find('.ag-mascot[aria-label="Flowx 智能体"]'))
  assert.equal(find('.ag-avatar'), avatar)
  assert.equal(find('.ag-avatar button'), null)
  const stopped = bursts()
  click('.ag-mascot')
  assert.equal(bursts(), stopped)
})

test('festival settings keep the same banner, focused choice and latest scroll through saves and sync', async t => {
  const { find, click, calendar, kernel, prefs, sync } = await workbench(t, { desktop: true })
  const pane = find('.fx-settings')!
  const banner = find('.fx-fest-banner')!
  const art = find('.fx-fest-banner .fx-fest-mascot')!
  const choice = find('[value=national]') as HTMLButtonElement
  // jsdom has no layout. Check the reserved grid tracks as well as node identity.
  const tracks = () => window.getComputedStyle(banner).gridTemplateRows
  const reserved = tracks()
  assert.match(reserved, /minmax/)
  assert.equal(window.getComputedStyle(banner).getPropertyValue('overflow-anchor'), 'none')
  calendar.active = null
  pane.scrollTop = 138
  sync()
  await until(() => art.hidden && banner.textContent?.includes('等待'))
  assert.equal(tracks(), reserved)
  choice.focus({ preventScroll: true })
  choice.click()
  assert.equal(choice.disabled, false)
  assert.equal(choice.getAttribute('aria-disabled'), 'true')
  click('[value=spring]')
  click('[role=switch]')
  pane.scrollTop = 97
  await until(() => choice.getAttribute('aria-disabled') === 'false' && !art.hidden)
  assert.equal(calendar.preview?.id, 'national')
  const toast = find('.fx-fest-notice[role=status] .fx-toast')!
  assert.match(toast.textContent!, /国庆节.*满 1 天后.*下次启动时恢复跟随日期/)
  toast.dispatchEvent(new window.Event('animationend'))
  sync()
  await sleep(20)
  assert.equal(find('.fx-fest-notice')?.textContent, '')
  assert.equal(prefs.has('enabled'), false)
  assert.equal(document.activeElement, choice)
  assert.equal(pane.scrollTop, 97)
  closeDecoration('national')
  await until(() => find('.fx-fest-restore-decoration[aria-disabled=false]'))
  assert.equal(tracks(), reserved)
  click('.fx-fest-restore-decoration')
  await until(() => !find('.fx-fest-restore-decoration'))
  click('[data-section=festivals]')
  kernel.get('shell').navigate('settings', { section: 'festivals' })
  assert.equal(find('.fx-settings'), pane)
  assert.equal(find('[value=national]'), choice)
  assert.equal(find('.fx-fest-banner .fx-fest-mascot'), art)
  assert.equal(pane.scrollTop, 97)
})

test('only the five major holidays mount window decorations and every preview has a distinct mascot', async t => {
  const { root, find, click, intros, decorations } = await workbench(t, { desktop: true })
  const major = new Set(['new-year', 'labour', 'national', 'christmas', 'spring'])
  const art = new Set<string>()
  const choices = root.querySelectorAll<HTMLButtonElement>('.fx-fest-choice')
  assert.deepEqual([...choices].map(c => c.value), Object.keys(festivals))
  for (const choice of choices) {
    const id = choice.value
    art.add(festivals[id].art.join('/'))
    choice.click()
    await until(() => choice.matches('[aria-pressed=true][aria-disabled=false]'))
    assert.equal(root.dataset.festival, id)
    assert.equal(find('.fx-fest-banner strong')?.textContent, festivals[id].name)
    assert.equal(decorations.at(-1), major.has(id) ? id : null)
    assert.equal(find('.fx-fest-lights, .fx-fest-scene'), null)
    assert.equal(root.querySelectorAll('.fx-fest-overlay').length, 1)
  }
  assert.equal(art.size, 12)
  assert.equal(intros.length, 1)
  click('.fx-fest-toolbar [value=auto]')
  await until(() => root.dataset.festival === 'christmas')
})

test('closing a desktop decoration preserves the mounted scene and restoring it does not replay the intro', async t => {
  const { root, click, sync, prefs, kernel, find, decorations, intros, bursts } = await workbench(t, { desktop: true })
  const key = 'hiddenDecoration.christmas'
  const overlay = find('.fx-fest-overlay')
  const pin = find('.fx-fest-dismiss')
  const current = kernel.get('festivals').current()
  const opening = bursts()
  assert.equal(pin?.getAttribute('aria-label'), '关闭本次圣诞节氛围')
  assert.equal(pin?.hasAttribute('title'), false)
  closeDecoration('spring')
  closeDecoration('christmas')
  closeDecoration('christmas')
  await until(() => find('.fx-fest-restore-decoration[aria-disabled=false]'))
  assert.equal(prefs.get(key), christmas.date)
  assert.equal(prefs.has('dismissed.christmas'), false)
  assert.equal(prefs.has('hiddenDecoration.spring'), false)
  assert.equal(root.dataset.festival, 'christmas')
  assert.equal(find('.fx-fest-restore'), null)
  assert.equal(find('.fx-fest-dismiss'), pin)
  assert.equal(find('.fx-fest-overlay'), overlay)
  assert.deepEqual(decorations, ['christmas', null])
  click('.fx-fest-restore-decoration')
  await until(() => !find('.fx-fest-restore-decoration'))
  assert.equal(prefs.has(key), false)
  assert.deepEqual(decorations, ['christmas', null, 'christmas'])
  // Another desktop window changes the same preference.
  prefs.set(key, christmas.date)
  sync(key)
  await until(() => find('.fx-fest-restore-decoration[aria-disabled=false]'))
  prefs.delete(key)
  sync(key)
  await until(() => decorations.at(-1) === 'christmas')
  assert.equal(find('.fx-fest-overlay'), overlay)
  assert.equal(kernel.get('festivals').current(), current)
  assert.equal(bursts(), opening)
  assert.deepEqual(intros, [christmas])
  await kernel.updateModules(entries.filter(entry => entry.name !== plugin))
  assert.equal(decorations.at(-1), null)
  closeDecoration('christmas')
  await sleep(20)
  assert.equal(prefs.has(key), false)
  assert.equal(find('.fx-fest-pin, .fx-fest-overlay'), null)
})

test('pin and window dismissals are independent even when triggered together and expire by occasion', async t => {
  const { root, calendar, click, sync, prefs, find, decorations } = await workbench(t, { desktop: true })
  closeDecoration('christmas')
  click('.fx-fest-dismiss')
  await until(() => find('.fx-fest-restore[aria-disabled=false]'))
  assert.equal(prefs.get('dismissed.christmas'), christmas.date)
  assert.equal(prefs.get('hiddenDecoration.christmas'), christmas.date)
  assert.equal(find('.fx-fest-overlay, .fx-fest-pin'), null)
  assert.equal(decorations.at(-1), null)
  assert.equal(find('[role=switch]')?.getAttribute('aria-checked'), 'true')
  sync()
  await sleep(20)
  assert.equal(root.dataset.festival, undefined)
  click('.fx-fest-restore')
  await until(() => find('.fx-fest-dismiss') && find('.fx-fest-restore-decoration[aria-disabled=false]'))
  assert.equal(prefs.has('dismissed.christmas'), false)
  assert.equal(decorations.at(-1), null)
  click('.fx-fest-dismiss')
  await until(() => find('.fx-fest-restore[aria-disabled=false]'))
  calendar.active = { id: 'new-year', date: '2027-01-01' }
  sync()
  await until(() => root.dataset.festival === 'new-year')
  assert.equal(decorations.at(-1), 'new-year')
  calendar.active = { ...christmas, date: '2027-12-25' }
  sync()
  await until(() => root.dataset.festival === 'christmas')
  assert.equal(decorations.at(-1), 'christmas')
  assert.equal(find('.fx-fest-restore-decoration'), null)
})

test('a hidden preview window stays hidden for that preview only and ignores stale and minor holiday events', async t => {
  const { root, calendar, click, prefs, find, decorations } = await workbench(t, { desktop: true })
  click('[value=spring]')
  await until(() => find('[value=spring][aria-pressed=true][aria-disabled=false]'))
  closeDecoration('spring')
  await until(() => find('.fx-fest-restore-decoration[aria-disabled=false]'))
  assert.equal(prefs.get('hiddenDecoration.spring'), 'preview')
  assert.equal(decorations.at(-1), null)
  click('[value=qixi]')
  await until(() => find('[value=qixi][aria-pressed=true][aria-disabled=false]'))
  closeDecoration('spring')
  closeDecoration('qixi')
  assert.equal(find('.fx-fest-restore-decoration'), null)
  click('[value=spring]')
  await until(() => find('.fx-fest-restore-decoration[aria-disabled=false]'))
  assert.equal(root.dataset.festival, 'spring')
  assert.equal(prefs.has('hiddenDecoration.qixi'), false)
  assert.equal(decorations.at(-1), null)
  calendar.active = { id: 'spring', date: '2027-02-06' }
  click('[value=auto]')
  await until(() => find('[value=auto][aria-pressed=true][aria-disabled=false]'))
  assert.equal(decorations.at(-1), 'spring')
  assert.equal(find('.fx-fest-restore-decoration'), null)
})

test('web previews ignore desktop preferences and dismiss independently of the automatic date', async t => {
  const { root, find, click, prefs, decorations } = await workbench(t)
  closeDecoration('christmas')
  prefs.set('hiddenDecoration.spring', 'preview')
  click('[value=spring]')
  await until(() => find('[value=spring][aria-pressed=true][aria-disabled=false]'))
  assert.equal(find('.fx-fest-restore-decoration'), null)
  assert.equal(prefs.has('hiddenDecoration.christmas'), false)
  click('.fx-fest-dismiss')
  await until(() => find('.fx-fest-restore[aria-disabled=false]'))
  assert.equal(prefs.get('dismissed.spring'), 'preview')
  click('[value=qixi]')
  await until(() => find('[value=qixi][aria-pressed=true][aria-disabled=false]'))
  assert.equal(root.dataset.festival, 'qixi')
  click('[value=spring]')
  await until(() => find('.fx-fest-restore[aria-disabled=false]'))
  assert.equal(root.dataset.festival, undefined)
  click('[value=auto]')
  await until(() => root.dataset.festival === 'christmas')
  assert.deepEqual(decorations, [])
})

test('the picker follows host dates by default and restores them immediately on request', async t => {
  const { root, find, click, calendar, prefs, kernel, intros, sync } = await workbench(t, { desktop: true })
  assert.equal(root.dataset.festival, 'christmas')
  assert.ok(find('.fx-fest-pin'))
  assert.equal(find('.fx-fest-preview h2')?.textContent, '节日预览')
  assert.ok(find('[value=auto][aria-pressed=true]'))
  click('[value=spring]')
  await until(() => find('[value=spring][aria-pressed=true][aria-disabled=false]'))
  assert.equal(root.dataset.festival, 'spring')
  assert.ok(find('.fx-fest-notice .fx-toast'))
  calendar.preview = { id: 'qixi', selectedAt: Date.now() }
  sync()
  await until(() => root.dataset.festival === 'qixi')
  assert.equal(find('.fx-fest-notice')?.textContent, '')
  click('[value=auto]')
  await until(() => find('[value=auto][aria-pressed=true][aria-disabled=false]'))
  assert.equal(calendar.preview, null)
  assert.equal(root.dataset.festival, 'christmas')
  assert.equal(find('.fx-fest-notice')?.textContent, '')
  click('[role=switch]')
  await until(() => find('[role=switch][aria-checked=false][aria-disabled=false]'))
  assert.equal(prefs.get('enabled'), false)
  assert.ok(find('.fx-fest-choice:disabled'))
  assert.equal(find('.fx-fest-overlay, .fx-fest-lights, .fx-fest-pin'), null)
  assert.equal(root.style.colorScheme, 'dark')
  calendar.active = null
  click('[role=switch]')
  await until(() => find('[role=switch][aria-checked=true][aria-disabled=false]'))
  assert.equal(root.dataset.festival, undefined)
  calendar.active = { id: 'new-year', date: '2027-01-01' }
  kernel.emit('storage', { preferences: {} })
  await until(() => root.dataset.festival === 'new-year')
  assert.deepEqual(intros, [christmas, christmas, calendar.active])
  assert.ok(find('.fx-fest-pin'))
  assert.ok(find('[value=auto][aria-pressed=true]'))
})

test('reduced motion keeps artwork without claiming the intro, and midnight removes an expired scene', async t => {
  const { calendar, root, sync, find, intros } = await workbench(t, { reduced: true })
  calendar.active = { id: 'new-year', date: '2027-01-01' }
  calendar.refreshAfterMs = 25
  sync()
  await until(() => root.dataset.festival === 'new-year')
  assert.ok(find('.fx-fest-pin'))
  assert.equal(find('.fx-fest-overlay > span'), null)
  calendar.active = null
  calendar.refreshAfterMs = 86400000
  await until(() => !root.dataset.festival)
  assert.equal(find('.fx-fest-overlay, .fx-fest-pin, .fx-fest-scene'), null)
  assert.deepEqual(intros, [])
})
