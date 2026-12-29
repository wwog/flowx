/// <reference lib="dom" />
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test, { type TestContext } from 'node:test'
import { JSDOM } from 'jsdom'
import { sleep } from './helpers.ts'
import { boot } from './dom.ts'

const shell = { name: 'ui-shell', url: new URL('../plugins/ui-shell/client.js', import.meta.url).href }
const asset = (path: string) => readFileSync(new URL('../src-tauri/' + path, import.meta.url), 'utf8')
const manifest = JSON.parse(asset('plugins/ui-update/plugin.json'))
const plugin = { name: manifest.name, source: asset('plugins/ui-update/' + manifest.client) }
const find = (selector: string) => document.querySelector<HTMLButtonElement>(selector)!
const modal = () => find('dialog.fx-update[open]')
const button = () => find('.fx-update-button')
const tick = () => sleep(0)

async function desktop(t: TestContext, manual = false) {
  const { window } = new JSDOM('<!doctype html><div id="flowx-root"></div>', {
    url: 'http://localhost/', runScripts: 'outside-only', pretendToBeVisual: true,
  })
  const snapshot = { revision: 0, phase: 'idle', current: '0.1.0', manual, forced: false, checking: false, notes: '' }
  const actions: { action: string, version: string | null }[] = []
  const media = Object.assign(new window.EventTarget(), { matches: false })
  Object.assign(window, {
    matchMedia: (query: string) => query.includes('760px') ? media : { matches: true },
    __TAURI_INTERNALS__: {
      async invoke(name: string, payload: typeof actions[number]) {
        if (name === 'window_action') return
        assert.equal(name, 'update_action')
        actions.push(payload)
        return { ...snapshot }
      },
    },
  })
  const saved = new Map<string, PropertyDescriptor | undefined>()
  for (const name of ['window', 'document', 'Node', 'Element', 'HTMLElement'] as const) {
    saved.set(name, Object.getOwnPropertyDescriptor(globalThis, name))
    Object.defineProperty(globalThis, name, { value: window[name], configurable: true, writable: true })
  }
  let kernel: any
  t.after(() => {
    for (const item of [...kernel.plugins.values()].reverse()) item.context.dispose()
    window.close()
    for (const [key, desc] of saved) {
      if (desc) Object.defineProperty(globalThis, key, desc)
      else Reflect.deleteProperty(globalThis, key)
    }
  })
  window.eval(asset('src/desktop.js')
    .replace('__FLOWX_ORIGIN__', window.location.origin)
    .replace('__FLOWX_LABEL__', 'main')
    .replace('__FLOWX_PLUGINS__', () => JSON.stringify([plugin])))
  kernel = await boot({ plugins: [shell] })
  assert.equal(actions.length, 0, 'boot completes before the updater contacts the desktop')
  await kernel.reloadQueue
  await tick()
  return {
    kernel, actions,
    async change(fields: Record<string, unknown>) {
      Object.assign(snapshot, fields)
      snapshot.revision++
      window.dispatchEvent(new window.Event('flowx-update'))
      await tick()
    },
    resize(compact: boolean) {
      media.matches = compact
      media.dispatchEvent(new window.Event('change'))
    },
  }
}

for (const manual of [false, true]) {
  test('tray opens software updates and checks once, manual installation: ' + manual, async t => {
    const { actions } = await desktop(t, manual)
    window.dispatchEvent(new window.Event('flowx-check-update'))
    await tick()
    assert.equal(find('[data-section=updates]').getAttribute('aria-current'), 'page')
    assert.deepEqual(actions.map(a => a.action), ['start', 'check'])
  })
}

test('local desktop builds check on opening software updates and link to the official installer', async t => {
  const { actions, kernel, change } = await desktop(t, true)
  assert.deepEqual(actions.map(a => a.action), ['start'])
  kernel.get('shell').navigate('settings', { section: 'updates' })
  assert.equal(find('[data-section=updates]').textContent, '软件更新')
  assert.equal(actions.at(-1)?.action, 'check')
  await change({ phase: 'manual', latest: { version: '0.2.0', notes: '### 修复\n- **测试** <img src=x onerror=alert(1)>' } })
  const text = find('.fx-settings').textContent
  assert.match(text, /当前版本 0\.1\.0/)
  assert.match(text, /最新版本 0\.2\.0/)
  assert.match(text, /需手动安装/)
  assert.match(text, /更新日志/)
  assert.equal(find('.fx-update-log h3').textContent, '修复')
  assert.equal(find('.fx-update-log li strong').textContent, '测试')
  assert.equal(find('.fx-update-log img'), null)
  assert.deepEqual([...document.querySelectorAll<HTMLAnchorElement>('.fx-update a')].filter(a => !a.hidden).map(a => a.href),
    ['https://github.com/wwog/flowx/releases/latest', 'https://github.com/wwog/flowx/releases', 'https://github.com/wwog/flowx'])
  assert.equal(find('.fx-update .fx-btn-primary').hidden, true)
  assert.equal(button().hidden, true)
  assert.equal(modal(), null)
  await change({ phase: 'checkFailed', checkFailed: true })
  assert.match(find('.fx-settings').textContent, /上次检查结果/)
  assert.match(find('.fx-settings').textContent, /最新版本 0\.2\.0/)
  assert.ok(actions.every(a => ['start', 'status', 'check'].includes(a.action)))
})

test('software updates show the published notes even on the latest installed version', async t => {
  const { kernel, change } = await desktop(t)
  const notes = '## Flowx 0.1.0 RC\n\n### 改进\n- ' + '正文'.repeat(350) + '结尾'
  await change({ phase: 'current', latest: { version: '0.1.0', notes } })
  kernel.get('shell').navigate('settings', { section: 'updates' })
  assert.match(find('.fx-settings').textContent, /最新版本 0\.1\.0/)
  assert.match(find('.fx-settings').textContent, /已是最新版本/)
  assert.match(find('.fx-update-log').textContent, /结尾/)
  assert.equal(find('.fx-update .fx-btn-primary').hidden, true)
  assert.equal(button().hidden, true)
  assert.equal(modal(), null)
})

test('a newer release replaces a pending restart and only offers the newest download', async t => {
  const { kernel, change, actions } = await desktop(t)
  await change({ phase: 'ready', version: '0.1.5', notes: '旧版', latest: { version: '0.1.5', notes: '旧版' } })
  find('dialog footer .fx-btn').click()
  kernel.get('shell').navigate('settings', { section: 'updates' })
  await change({ phase: 'available', version: '0.1.7', notes: '新版', latest: { version: '0.1.7', notes: '新版' } })
  assert.match(find('.fx-settings').textContent, /最新版本 0\.1\.7/)
  assert.doesNotMatch(find('.fx-settings').textContent, /0\.1\.5/)
  assert.equal(find('.fx-update-log').textContent, '新版')
  find('.fx-settings .fx-btn-primary').click()
  assert.deepEqual(actions.at(-1), { action: 'download', version: '0.1.7' })
})

test('ignore is scoped to one optional version and never hides a requirement', async t => {
  const { kernel, change, actions } = await desktop(t)
  const notes = '### 更新\n- 改进'
  await change({ current: '0.1.4', phase: 'available', version: '0.1.7', latest: { version: '0.1.7', notes } })
  kernel.get('shell').navigate('settings', { section: 'updates' })
  const ignore = find('.fx-settings .fx-ignore')
  const settings = find('.fx-settings')
  const log = find('.fx-update-log li')
  settings.scrollTop = 120
  ignore.click()
  assert.deepEqual(actions.at(-1), { action: 'ignore', version: '0.1.7' })
  await change({ ignoredVersion: '0.1.7' })
  assert.equal(find('.fx-settings .fx-ignore'), ignore)
  assert.equal(settings.scrollTop, 120)
  assert.equal(find('.fx-update-log li'), log)
  assert.equal(ignore.disabled, true)
  assert.equal(button().hidden, true)
  assert.equal(modal(), null)
  await change({ checking: true })
  await change({ checking: false })
  assert.equal(button().hidden, true)
  find('.fx-settings .fx-btn-primary').click()
  assert.deepEqual(actions.at(-1), { action: 'download', version: '0.1.7' })
  await change({ version: '0.1.8', latest: { version: '0.1.8', notes } })
  assert.equal(ignore.disabled, false)
  assert.equal(button().hidden, false)
  await change({ ignoredVersion: '0.1.8', forced: true })
  assert.ok(modal())
  assert.equal(ignore.hidden, true)
  assert.equal(find('dialog .fx-ignore').hidden, true)
  assert.equal(button().hidden, false)
  find('dialog .fx-btn-primary').click()
  assert.deepEqual(actions.at(-1), { action: 'download', version: '0.1.8' })
})

test('ignoring a downloaded optional release closes the restart prompt in all windows', async t => {
  const { change, actions } = await desktop(t)
  await change({ phase: 'ready', version: '0.1.7' })
  find('dialog .fx-ignore').click()
  assert.deepEqual(actions.at(-1), { action: 'ignore', version: '0.1.7' })
  await change({ phase: 'available', ignoredVersion: '0.1.7' })
  assert.equal(button().hidden, true)
  assert.equal(modal(), null)
})

test('checks run after boot, fail silently, and can be retried from settings', async t => {
  const { actions, change, kernel } = await desktop(t)
  assert.equal(actions.filter(call => call.action === 'start').length, 1)
  await change({ phase: 'checkFailed', checkFailed: true })
  assert.equal(modal(), null)
  assert.equal(button().hidden, true)
  kernel.get('shell').navigate('settings', { section: 'updates' })
  const check = find('.fx-update .fx-pref-row button')
  assert.match(find('.fx-settings').textContent, /0\.1\.0/)
  assert.equal(check.textContent, '重试')
  check.click()
  check.click()
  assert.equal(actions.filter(call => call.action === 'check').length, 1)
  await change({ checking: true })
  assert.equal(check.disabled, true)
  await change({ phase: 'current', checking: false, checkFailed: false })
  assert.match(find('.fx-settings').textContent, /已是最新版本/)
  assert.equal(check.textContent, '检查更新')
  assert.equal(check.disabled, false)
  check.click()
  assert.equal(actions.at(-1)?.action, 'check')
  assert.equal(modal(), null)
})

test('an optional update stays in place across resizing, minimizes progress and offers a deferred restart', async t => {
  const { change, actions, resize, kernel } = await desktop(t)
  const entry = button()
  const settings = find('.fx-open-settings')
  await change({ phase: 'available', version: '0.2.0', notes: '<img src=x onerror=alert(1)>' })
  assert.equal(modal(), null)
  assert.equal(entry.hidden, false)
  assert.equal(entry.hasAttribute('title'), false)
  assert.ok(entry.hasAttribute('data-tooltip'))
  assert.match(entry.getAttribute('aria-label')!, /更新 Flowx/)
  assert.equal(entry.parentElement!.nextElementSibling, settings)
  entry.click()
  assert.deepEqual(actions.at(-1), { action: 'download', version: '0.2.0' })
  await change({ phase: 'downloading', downloaded: 1048576, total: null })
  assert.match(entry.textContent, /1\.0 MB/)
  entry.click()
  assert.ok(modal())
  assert.equal(modal().querySelector('img'), null)
  assert.equal(find('dialog progress').hasAttribute('value'), false)
  resize(true)
  assert.equal(settings.nextElementSibling, entry.parentElement)
  assert.equal(entry.closest('.fx-brand-row')?.className, 'fx-brand-row')
  await change({ downloaded: 10, total: 20 })
  assert.equal(button(), entry)
  assert.match(entry.textContent, /50%/)
  assert.equal(find('dialog progress').getAttribute('value'), '50')
  find('dialog footer .fx-btn').click()
  assert.equal(modal(), null)
  resize(false)
  assert.equal(entry.parentElement!.nextElementSibling, settings)
  await change({ phase: 'ready' })
  assert.match(modal().textContent, /重启后生效/)
  assert.ok(!actions.some(call => call.action === 'restart'))
  find('dialog footer .fx-btn').click()
  assert.equal(modal(), null)
  await change({})
  assert.equal(modal(), null, 'duplicate snapshots do not re-open a deferred prompt')
  entry.click()
  find('dialog .fx-btn-primary').click()
  assert.deepEqual(actions.at(-1), { action: 'restart', version: '0.2.0' })
  await change({ phase: 'installFailed' })
  assert.equal(find('dialog .fx-btn-primary').textContent, '重试')
  find('dialog .fx-btn-primary').click()
  assert.equal(actions.at(-1)?.action, 'restart')
  kernel.plugins.get('ui-update').context.dispose()
  assert.equal(modal(), null)
  assert.equal(button(), null)
  const count = actions.length
  await change({})
  assert.equal(actions.length, count)
})

test('a required release blocks dismissal, survives shell reload, and keeps retry available', async t => {
  const { actions, change, kernel } = await desktop(t)
  await change({ phase: 'checkFailed', forced: true, checkFailed: true })
  const dialog = modal()
  assert.equal(dialog.getAttribute('closedby'), 'none')
  assert.equal(find('dialog footer .fx-btn').hidden, true)
  assert.equal(dialog.dispatchEvent(new window.Event('cancel', { cancelable: true })), false)
  dialog.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  dialog.click()
  assert.equal(modal(), dialog)
  find('dialog .fx-btn-primary').click()
  assert.equal(actions.at(-1)?.action, 'check')
  await change({ phase: 'available', version: '1.0.0', checkFailed: false })
  assert.match(dialog.textContent, /自动重启/)
  find('dialog .fx-btn-primary').click()
  await change({ phase: 'downloading', downloaded: 15, total: 100 })
  assert.equal(modal(), dialog)
  assert.equal(find('dialog footer').hidden, true)
  await kernel.updateModules([{ ...shell, rev: 'new' }])
  await tick()
  assert.ok(modal())
  assert.equal(document.querySelectorAll('dialog.fx-update').length, 1)
  assert.equal(find('dialog progress').getAttribute('value'), '15')
  await change({ phase: 'downloadFailed' })
  assert.equal(find('dialog .fx-btn-primary').textContent, '重试')
  find('dialog .fx-btn-primary').click()
  assert.deepEqual(actions.at(-1), { action: 'download', version: '1.0.0' })
  await change({ phase: 'installing' })
  assert.equal(find('dialog footer').hidden, true)
  assert.ok(!actions.some(call => call.action === 'restart'), 'the native process owns automatic restart')
})
