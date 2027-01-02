import assert from 'node:assert/strict'
import test from 'node:test'
import { JSDOM } from 'jsdom'
import { clientTest, find, installDom } from './dom.ts'
import { hostFor } from './host-helpers.ts'
// @ts-expect-error Browser styles are a plain JS module.
import { themeStyles } from '../plugins/flowx-festivals/client.modules/themes.js'

// jsdom understands light-dark(). Give it an unknown function instead, so
// @supports and any unguarded declarations fail as they do in WebKit 17.0.
function fallback(css: string, dark: boolean) {
  return css.replaceAll('light-dark(', 'unsupported-color(')
    .replaceAll('(prefers-color-scheme: dark)', dark ? 'all' : 'print')
}

const light = ['rgb(255, 255, 255)', 'rgb(25, 26, 29)']
const dark = ['rgb(14, 15, 18)', 'rgb(237, 239, 243)']

test('the initial HTML paints the saved or system theme before client modules run', async t => {
  const { url } = await hostFor(t, { enabledPlugins: ['flowx-server', 'flowx-client-modules', 'ui-shell'] })
  for (const theme of ['system', 'dark', 'light', 'invalid']) {
    await url('/flowx/storage/ui-shell?key=theme', { method: 'PUT', body: { value: theme } })
    const { window } = new JSDOM(await (await url('/')).text())
    const root = window.document.documentElement
    const style = root.querySelector('style')!
    const css = style.textContent
    for (const prefersDark of [true, false]) {
      style.textContent = fallback(css, prefersDark)
      const colors = window.getComputedStyle(root)
      const expected = theme === 'dark' ? dark : theme === 'light' ? light : prefersDark ? dark : light
      assert.deepEqual([colors.backgroundColor, colors.color], expected)
    }
    window.close()
  }
})

clientTest('the shell, dialogs, edges and previews keep their colors without light-dark()', async (start, t) => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({ ok: true }))
  const kernel = await start(['ui-shell'])
  const style = find<HTMLStyleElement>('#flowx-shell-style')!
  const css = style.textContent
  const root = document.documentElement
  const modal = document.createElement('dialog')
  modal.className = 'fx-modal'
  document.body.append(modal)
  // jsdom has no pseudo-element styles. Model a non-inheriting ::backdrop.
  const backdrop = document.createElement('div')
  backdrop.className = 'backdrop'
  modal.style.setProperty('--fx-scrim', 'initial')
  modal.append(backdrop)
  function systemTheme(dark: boolean) {
    style.textContent = fallback(css, dark).replaceAll('::backdrop', ' > .backdrop')
  }
  const click = (selector: string) => find<HTMLElement>(selector)!.click()
  function check(isDark: boolean) {
    const body = window.getComputedStyle(document.body)
    const card = window.getComputedStyle(modal)
    const palette = window.getComputedStyle(root)
    assert.deepEqual([body.backgroundColor, body.color], isDark ? dark : light)
    assert.equal(card.backgroundColor, isDark ? 'rgb(28, 29, 35)' : 'rgb(255, 255, 255)')
    assert.equal(card.borderTopColor, isDark ? 'rgb(43, 46, 55)' : 'rgb(233, 232, 231)')
    assert.equal(window.getComputedStyle(backdrop).getPropertyValue('--fx-scrim'), isDark ? '#020307a6' : '#24272b36')
    assert.deepEqual(['edge', 'edge-positive', 'edge-alternate', 'edge-active'].map(name =>
      palette.getPropertyValue('--fx-' + name)), isDark
      ? ['#aa97ff', '#65dfbb', '#9999a5', '#ffd27a']
      : ['#8667da', '#14816c', '#737685', '#b76400'])
  }
  systemTheme(false)
  check(false)
  systemTheme(true)
  check(true)
  click('.fx-theme-picker')
  check(false)
  click('[data-nav=settings]')
  click('[data-section=appearance]')
  const previews = () => [...document.querySelectorAll('.fx-theme-preview')].map(el =>
    window.getComputedStyle(el).backgroundColor)
  const previewDark = 'rgb(24, 25, 30)'
  assert.deepEqual(previews(), [previewDark, light[0], previewDark])
  click('.fx-theme-options [value=dark]')
  systemTheme(false)
  check(true)
  assert.deepEqual(previews(), [light[0], light[0], previewDark])
  kernel.manifest.preferences = { theme: 'system' }
  kernel.emit('storage', { plugin: 'ui-shell', key: 'theme' })
  check(false)
  style.textContent = css
  assert.match(window.getComputedStyle(root).getPropertyValue('--fx-edge'), /^light-dark\(/)
})

test('festival overrides use the selected palette on older WebKit', t => {
  t.after(installDom())
  const style = document.createElement('style')
  const root = document.documentElement
  document.head.append(style)
  root.dataset.festival = 'spring'
  for (const prefersDark of [true, false]) {
    style.textContent = fallback(themeStyles, prefersDark)
    root.dataset.fxTheme = prefersDark ? 'light' : 'dark'
    const palette = window.getComputedStyle(root)
    assert.equal(palette.getPropertyValue('--fx-festival'), prefersDark ? '#ae311e' : '#ffad86')
    assert.ok(palette.getPropertyValue('--fx-bg').includes(prefersDark ? '#ffe5c6' : '#52221b'))
    assert.doesNotMatch(palette.getPropertyValue('--fx-bg'), /unsupported-color/)
  }
})
