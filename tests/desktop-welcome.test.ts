/// <reference lib="dom" />
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test, { type TestContext } from 'node:test'
import { moduleUrl, setupClient } from './dom.ts'
import { sleep } from './helpers.ts'

const source = readFileSync(new URL('../src-tauri/plugins/ui-welcome/client.js', import.meta.url), 'utf8')
const plugin = { name: 'ui-welcome', url: moduleUrl(source) }
const modal = () => document.querySelector<HTMLDialogElement>('dialog.fx-welcome[open]')

async function desktop(t: TestContext, { label = 'main', seen = false, reduced = false, hidden = false } = {}) {
  const boot = setupClient(t, { visual: true })
  const actions: string[] = []
  const revoked: string[] = []
  let attempts = 0
  Object.assign(window.HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) { this.open = true },
    close(this: HTMLDialogElement) {
      this.open = false
      this.dispatchEvent(new window.Event('close'))
    },
  })
  Object.assign(window.HTMLMediaElement.prototype, {
    async play() { attempts++ }, pause() {}, load() {},
  })
  Object.assign(window.URL, {
    createObjectURL: (blob: Blob) => 'blob:' + blob.type,
    revokeObjectURL: (url: string) => revoked.push(url),
  })
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden })
  Object.assign(window, {
    matchMedia: (query: string) => Object.assign(new window.EventTarget(), { matches: reduced && query.includes('reduced-motion') }),
    __FLOWX_DESKTOP__: { label, plugins: [plugin] },
    __TAURI_INTERNALS__: {
      async invoke(command: string, { action }: { action: string }) {
        assert.equal(command, 'welcome_action')
        actions.push(action)
        if (action === 'seen') seen = true
        return new ArrayBuffer(seen ? 0 : 10)
      },
    },
  })
  const kernel = await boot(['ui-shell'])
  await kernel.reloadQueue
  await sleep(0)
  return {
    kernel, actions, revoked, attempts: () => attempts,
    async reveal() {
      hidden = false
      document.dispatchEvent(new window.Event('visibilitychange'))
      await sleep(0)
    },
  }
}

test('the desktop introduction plays the widescreen film with sound at 1.25× and closes on completion', async t => {
  const { actions, attempts, revoked } = await desktop(t)
  const dialog = modal()!
  const video = dialog.querySelector('video')!
  assert.equal(dialog.querySelector('header'), null)
  assert.equal(dialog.querySelector('form')?.method, 'dialog')
  assert.equal(dialog.querySelector('button')?.textContent.trim(), '跳过')
  assert.equal(video.src, 'blob:video/mp4')
  assert.equal(video.width / video.height, 16 / 9)
  assert.equal(video.muted, false)
  assert.equal(video.defaultMuted, false)
  assert.equal(video.controls, false, 'WebKit puts its volume slider behind Skip')
  const sound = dialog.querySelector<HTMLButtonElement>('button[aria-label="静音"]')!
  sound.click()
  assert.equal(video.muted, true)
  video.dispatchEvent(new window.Event('volumechange'))
  assert.equal(sound.getAttribute('aria-label'), '打开声音')
  sound.click()
  assert.equal(video.muted, false)
  assert.equal(video.defaultPlaybackRate, 1.25)
  assert.equal(video.playbackRate, 1.25)
  assert.equal(attempts(), 1)
  assert.deepEqual(actions, ['video'])
  video.dispatchEvent(new window.Event('playing'))
  video.dispatchEvent(new window.Event('playing'))
  assert.deepEqual(actions, ['video', 'seen'])
  video.dispatchEvent(new window.Event('ended'))
  assert.equal(modal(), null)
  assert.deepEqual(actions, ['video', 'seen'])
  await sleep(0)
  assert.deepEqual(revoked, ['blob:video/mp4'])
})

test('skipping before manual playback is remembered even when motion is reduced', async t => {
  const { actions, attempts, revoked, reveal } = await desktop(t, { reduced: true, hidden: true })
  assert.deepEqual(actions, [])
  assert.equal(modal(), null)
  await reveal()
  assert.equal(attempts(), 0)
  modal()!.close()
  assert.deepEqual(actions, ['video', 'seen'])
  await sleep(0)
  assert.deepEqual(revoked, ['blob:video/mp4'])
})

test('manual playback retains sound and speed when automatic motion is disabled', async t => {
  const { attempts } = await desktop(t, { reduced: true })
  const dialog = modal()!
  const video = dialog.querySelector('video')!
  dialog.querySelector<HTMLButtonElement>('button[aria-label="播放"]')!.click()
  assert.equal(attempts(), 1)
  assert.equal(video.muted, false)
  assert.equal(video.playbackRate, 1.25)
})

test('an already seen introduction and secondary windows cannot open the dialog', async t => {
  await t.test('reloaded main window', async t => {
    const { actions, attempts } = await desktop(t, { seen: true })
    assert.deepEqual(actions, ['video'])
    assert.equal(attempts(), 0)
    assert.equal(modal(), null)
  })
  await t.test('another workbench window', async t => {
    const { actions } = await desktop(t, { label: 'settings' })
    assert.deepEqual(actions, [])
    assert.equal(modal(), null)
  })
})

for (const reason of ['error', 'unload']) {
  test('desktop welcome releases the movie without recording an unseen clip on ' + reason, async t => {
    const { kernel, actions, revoked } = await desktop(t)
    if (reason === 'error') modal()!.querySelector('video')!.dispatchEvent(new window.Event('error'))
    else kernel.plugins.get(plugin.name).context.dispose()
    assert.equal(modal(), null)
    assert.deepEqual(actions, ['video'])
    await sleep(0)
    assert.deepEqual(revoked, ['blob:video/mp4'])
  })
}
