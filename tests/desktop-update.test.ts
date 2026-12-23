/// <reference lib="dom" />
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test, { type TestContext } from 'node:test'
import { JSDOM } from 'jsdom'
import { sleep } from './helpers.ts'
// @ts-expect-error -- browser module without declarations
import { boot } from '../packages/client-kernel/src/kernel.js'

const shell = { name: 'ui-shell', url: new URL('../plugins/ui-shell/client.js', import.meta.url).href }
const asset = (path: string) => readFileSync(new URL('../src-tauri/' + path, import.meta.url), 'utf8')
const manifest = JSON.parse(asset('plugins/ui-update/plugin.json'))
const plugin = { name: manifest.name, source: asset('plugins/ui-update/' + manifest.client) }
const find = (selector: string) => document.querySelector<HTMLButtonElement>(selector)!
const modal = () => find('dialog.fx-update[open]')
const button = () => find('.fx-update-button')
const tick = () => sleep(0)

async function desktop(t: TestContext, enabled = true) {
  const { window } = new JSDOM('<!doctype html><div id="flowx-root"></div>', {
    url: 'http://localhost/', runScripts: 'outside-only', pretendToBeVisual: true,
  })
  const snapshot = { revision: 0, phase: 'idle', current: '0.1.0', forced: false, checking: false, notes: '' }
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
    .replace('__FLOWX_PLUGINS__', () => JSON.stringify(enabled ? [plugin] : [])))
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

test('a desktop without an update feed registers neither the plugin nor its settings', async t => {
  const { actions, kernel } = await desktop(t, false)
  kernel.get('shell').navigate('settings')
  assert.equal(kernel.plugins.has('ui-update'), false)
  assert.equal(button(), null)
  assert.equal(find('[data-section=updates]'), null)
  assert.deepEqual(actions, [])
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
