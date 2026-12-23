/// <reference lib="dom" />
import test from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { JSDOM } from 'jsdom'
import { makeTempDir, sleep } from './helpers.ts'

// The browser kernel and client plugins are plain JS modules without d.ts.
// @ts-expect-error -- JS module without declarations
import { boot } from '../packages/client-kernel/src/kernel.js'

const DOM_GLOBALS = [
  'window',
  'document',
  'Node',
  'Element',
  'HTMLElement',
  'HTMLDetailsElement',
] as const

function installDom(html: string): () => void {
  const dom = new JSDOM(html, { url: 'http://localhost/' })
  const saved = new Map<string, PropertyDescriptor | undefined>()
  for (const name of DOM_GLOBALS) {
    saved.set(name, Object.getOwnPropertyDescriptor(globalThis, name))
    Object.defineProperty(globalThis, name, {
      value: name === 'window' ? dom.window : (dom.window as any)[name],
      configurable: true,
      writable: true,
    })
  }
  return () => {
    for (const name of DOM_GLOBALS) {
      const descriptor = saved.get(name)
      if (descriptor) Object.defineProperty(globalThis, name, descriptor)
      else delete (globalThis as any)[name]
    }
    dom.window.close()
  }
}

async function waitFor<T>(
  probe: () => T | undefined | false | null,
  label: string,
  timeoutMs = 4000,
): Promise<T> {
  const started = Date.now()
  for (;;) {
    const value = probe()
    if (value) return value
    if (Date.now() - started > timeoutMs) throw new Error(`timed out waiting for ${label}`)
    await sleep(10)
  }
}

function jsonResponse(body: unknown) {
  return { ok: true, status: 200, text: async () => JSON.stringify(body) }
}

test('navigation moves one highlight, skips stale page updates and respects reduced motion', async t => {
  const restoreDom = installDom('<!doctype html><div id="flowx-root"></div>')
  const kernel = await boot({
    plugins: [{ name: 'ui-shell', url: pathToFileURL(join(process.cwd(), 'plugins/ui-shell/client.js')).href }],
  })
  t.after(() => { kernel.plugins.get('ui-shell').context.dispose(); restoreDom() })
  const find = (selector: string) => document.querySelector<HTMLElement>(selector)!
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
  plugins.getBoundingClientRect = () => new window.DOMRect(182, 0, 56, 50)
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
  assert.equal(slides[0][0].transform, 'translateX(-174px) scaleX(1)')
  left = 80
  main.click()
  main.click()
  assert.equal(slides[1][0].transform, 'translateX(72px) scaleX(1)')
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

test('desktop drags only unhandled primary presses in the first 50px of the window', async t => {
  const restore = installDom('<!doctype html><div id="flowx-root"></div>')
  const calls: string[] = []
  Object.assign(window, { __FLOWX_DESKTOP__: {
    async startDragging() { calls.push('drag') },
    async toggleMaximize() { calls.push('maximize') },
  } })
  const kernel = await boot({
    plugins: [{ name: 'ui-shell', url: pathToFileURL(join(process.cwd(), 'plugins/ui-shell/client.js')).href }],
  })
  t.after(() => { kernel.plugins.get('ui-shell').context.dispose(); restore() })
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
  for (const node of document.querySelectorAll('.fx-shell-main *, .fx-theme-picker, .fx-nav-resizer')) {
    assert.equal(press(node, 12), true, node.outerHTML)
  }
  main.addEventListener('mousedown', e => e.preventDefault(), { once: true })
  press(main, 20)
  assert.deepEqual(calls, ['drag', 'maximize'])
})

test('desktop navigation fits 5½ tabs by default and keeps at least five when resized', async t => {
  const restoreDom = installDom('<!doctype html><div id="flowx-root"></div>')
  const compact = Object.assign(new window.EventTarget(), { matches: false })
  Object.assign(window, { matchMedia: () => compact, innerWidth: 1200 })
  const kernel = await boot({
    plugins: [{ name: 'ui-shell', url: pathToFileURL(join(process.cwd(), 'plugins/ui-shell/client.js')).href }],
  })
  t.after(() => { kernel.plugins.get('ui-shell').context.dispose(); restoreDom() })
  const nav = document.querySelector<HTMLElement>('.fx-shell-nav')!
  const handle = nav.querySelector<HTMLElement>('[role="separator"]')!
  const width = () => parseFloat(nav.style.getPropertyValue('--fx-nav-width'))
  const tab = window.getComputedStyle(nav.querySelector('.fx-nav-item')!)
  assert.equal(tab.width, '50px')
  assert.equal(tab.height, '50px')
  assert.equal(tab.flexGrow, '0')
  assert.equal(tab.flexShrink, '0')
  const gap = parseFloat(window.getComputedStyle(nav.querySelector('.fx-nav-list')!).gap)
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
  assert.equal(window.localStorage.getItem('flowx.navWidth'), null)
  pointer('pointermove', 10)
  assert.equal(width(), five)
  pointer('pointerup', 10)
  assert.equal(window.localStorage.getItem('flowx.navWidth'), String(five))
  pointer('pointermove', 500)
  assert.equal(width(), five)
  handle.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowRight' }))
  assert.equal(width(), five + 10)
  assert.equal(window.localStorage.getItem('flowx.navWidth'), String(five + 10))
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
  assert.equal(window.localStorage.getItem('flowx.navWidth'), null)
})

test('navigation restores its saved width without overwriting it in a narrower window', async t => {
  const restoreDom = installDom('<!doctype html><div id="flowx-root"></div>')
  Object.assign(window, { innerWidth: 900 })
  window.localStorage.setItem('flowx.navWidth', '520')
  const kernel = await boot({
    plugins: [{ name: 'ui-shell', url: pathToFileURL(join(process.cwd(), 'plugins/ui-shell/client.js')).href }],
  })
  t.after(() => { kernel.plugins.get('ui-shell').context.dispose(); restoreDom() })
  const nav = document.querySelector<HTMLElement>('.fx-shell-nav')!
  assert.equal(nav.style.getPropertyValue('--fx-nav-width'), '450px')
  assert.equal(window.localStorage.getItem('flowx.navWidth'), '520')
  Object.assign(window, { innerWidth: 1200 })
  window.dispatchEvent(new window.Event('resize'))
  assert.equal(nav.style.getPropertyValue('--fx-nav-width'), '520px')
})

test('theme waves originate at the icon, honor reduced motion, and cannot undo newer choices', async t => {
  const restoreDom = installDom('<!doctype html><div id="flowx-root"></div>')
  const root = document.documentElement
  window.localStorage.setItem('flowx.theme', 'dark')
  const kernel = await boot({
    plugins: [{ name: 'ui-shell', url: pathToFileURL(join(process.cwd(), 'plugins/ui-shell/client.js')).href }],
  })
  const shell = kernel.plugins.get('ui-shell').context
  t.after(() => { shell.dispose(); restoreDom() })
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
  window.dispatchEvent(new window.StorageEvent('storage', { key: 'flowx.theme', newValue: 'light' }))
  assert.equal(waves[2].skipped, true)
  waves[2].update()
  assert.equal(button.value, 'light')
  assert.equal(root.style.colorScheme, 'light')
  window.dispatchEvent(new window.StorageEvent('storage', { key: 'flowx.theme', newValue: null }))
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
  const restoreDom = installDom('<!doctype html><div id="flowx-root"></div>')
  const originalFetch = globalThis.fetch
  let installed = false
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
  globalThis.fetch = (async (input: any, init?: any) => {
    const url = String(input)
    requests.push(`${init?.method || 'GET'} ${url}`)
    if (url === '/api/nodes') return jsonResponse({
      nodes: [{ name: 'bash', plugin: 'flowx-node-bash' }],
      triggers: [{ type: 'trigger.manual', title: '手动触发', plugin: 'flowx-api' }],
    })
    if (url === '/api/workflows') return jsonResponse({ workflows: [
      { id: 'used', title: '每日播报', graph: { nodes: [{ type: 'trigger.manual' }, { type: 'bash' }] } },
      { id: 'unused', title: '延迟测试', graph: { nodes: [{ type: 'bash' }] } },
    ] })
    if (url === '/api/plugins' && (!init?.method || init.method === 'GET')) {
      return jsonResponse({
        plugins: installed ? [systemPlugin, installedPlugin] : [systemPlugin],
        installedDir: '/tmp/flowx-data/plugins',
      })
    }
    if (url === '/api/plugins/install/local' && init?.method === 'POST') {
      installed = true
      return jsonResponse({
        ok: true,
        plugin: installedPlugin,
        installedDir: '/tmp/flowx-data/plugins',
        restartRequired: true,
      })
    }
    if (url === '/api/plugins/reload' && init?.method === 'POST') {
      assert.deepEqual(JSON.parse(init.body), { name: installedPlugin.name })
      return jsonResponse({ ok: true, restartRequired: false })
    }
    if (url === '/api/plugins/enabled' && init?.method === 'POST') {
      installedPlugin.enabled = JSON.parse(init.body).enabled
      return jsonResponse({ ok: true, restartRequired: installedPlugin.enabled })
    }
    if (url === '/api/plugins/remove' && init?.method === 'POST') {
      installed = false
      return jsonResponse({ ok: true, restartRequired: false })
    }
    throw new Error(`unexpected request ${url}`)
  }) as typeof fetch
  ;(globalThis.window as any).fetch = globalThis.fetch
  t.after(() => {
    globalThis.fetch = originalFetch
    const kernel = (window as any).__FLOWX_CLIENT__
    for (const record of kernel?.plugins?.values?.() ?? []) record.context.dispose()
    restoreDom()
  })

  const dir = makeTempDir('ui-plugins-')
  const stubPath = join(dir, 'main-stub.mjs')
  writeFileSync(
    stubPath,
    `export const inject = ['slots']
let view
export function apply(ctx) {
  ctx.slots.register('main', ({ navigation }) => {
    navigation.textContent = 'workflows'
    view = view || document.createElement('div')
    view.id = 'stub-main'
    view.textContent = 'WORKBENCH'
    return view
  })
}
`,
  )

  const compact = Object.assign(new window.EventTarget(), { matches: false })
  Object.assign(window, { matchMedia: () => compact })
  await boot({
    title: 'plugins test',
    kernel: '/flowx/client-kernel.js',
    plugins: [
      { name: 'ui-shell', url: pathToFileURL(join(process.cwd(), 'plugins/ui-shell/client.js')).href },
      { name: 'main-stub', url: pathToFileURL(stubPath).href },
      { name: 'ui-plugins', url: pathToFileURL(join(process.cwd(), 'plugins/ui-plugins/client.js')).href },
    ],
  })

  const brand = document.querySelector('.fx-nav-brand')!
  assert.equal(brand.textContent, 'Flowx')
  const nav = document.querySelector<HTMLElement>('.fx-nav-list')!
  assert.equal(brand.parentElement!.nextElementSibling, nav)
  assert.equal(nav.children.length, 2)
  const theme = document.querySelector<HTMLButtonElement>('button.fx-theme-picker')!
  assert.equal(theme.value, 'system')
  assert.equal(theme.textContent, '')
  assert.equal(theme.children.length, 1)
  assert.match(theme.title, /跟随系统.*浅色/)
  const icon = () => theme.querySelector('svg path')!.getAttribute('d')
  const icons = new Set([icon()])
  function cycleTheme(value: string) {
    theme.click()
    assert.equal(theme.value, value)
    icons.add(icon())
    assert.equal(window.localStorage.getItem('flowx.theme'), value)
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
  assert.equal(brand.closest('.fx-shell-nav'), toggle.parentElement)
  assert.equal(nav.querySelector('[aria-current="page"]'), mainNav)
  toggle.click()
  assert.equal(main.inert, true)
  assert.equal(nav.inert, true)
  compact.matches = false
  compact.dispatchEvent(new window.Event('change'))
  assert.equal(brand.parentElement!.nextElementSibling, nav)
  assert.equal(toggle.getAttribute('aria-expanded'), 'false')
  assert.equal(main.inert, false)
  assert.equal(nav.inert, false)
  assert.equal(tree.isConnected, true)

  ;(document.querySelector('[data-nav="plugins"]') as HTMLElement).click()
  const find = (selector: string) => document.querySelector<HTMLElement>(selector)!
  await waitFor(() => find('.fx-plugin-row'), 'plugins sidebar')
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
  const pathInput = page.querySelector('[data-plugin-path]') as HTMLInputElement
  pathInput.value = '/tmp/demo-installed'
  pathInput.dispatchEvent(new (window as any).Event('input', { bubbles: true }))
  ;(page.querySelector('[data-action="install-local-path"]') as HTMLElement).click()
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
  assert.equal(action('reload-plugin'), null)
  installedPlugin.hotReloadable = installedPlugin.active = true
  action('reload-plugins').click()
  await waitFor(() => !!action('reload-plugin') && !action('reload-plugin').disabled, 'hot host plugin')
  action('reload-plugin').click()
  await waitFor(() => page.textContent?.includes('已重新加载 demo-installed'), 'host plugin reloaded')
  assert.ok(requests.includes('POST /api/plugins/reload'))
  window.confirm = () => false
  action('remove-plugin').click()
  assert.ok(!requests.includes('POST /api/plugins/remove'))
  window.confirm = () => true
  action('remove-plugin').click()
  await waitFor(() => !action('remove-plugin'), 'plugin deleted')
  assert.ok(page.querySelector('[data-plugin-folder]'))
  assert.equal(find('.fx-plugin-row').dataset.pluginName, 'flowx-api')

  ;(document.querySelector('[data-nav="main"]') as HTMLElement).click()
  await waitFor(() => document.querySelector('#stub-main'), 'main view restored')
  assert.equal(document.querySelector('.fx-plugins-page'), null)
})

test('plugins page marks client-only plugins as hot reloadable and reports a hot install', async (t) => {
  const restoreDom = installDom('<!doctype html><div id="flowx-root"></div>')
  const originalFetch = globalThis.fetch
  let active = false
  const externalPlugin = {
    name: 'external-demo',
    version: '0.1.0',
    description: 'configured external plugin',
    source: 'external',
    dir: '/external/external-demo',
    active: true,
    enabled: true,
    hasHostEntry: false,
    hasClient: true,
    hotReloadable: true,
  }
  const plugin = () => ({
    name: 'demo-hot',
    version: '0.1.0',
    description: 'client-only view plugin',
    source: 'installed',
    dir: '/tmp/flowx-data/plugins/demo-hot',
    active,
    enabled: true,
    hasHostEntry: false,
    hasClient: true,
    hotReloadable: true,
  })
  globalThis.fetch = (async (input: any, init?: any) => {
    const url = String(input)
    if (url === '/api/plugins' && (!init?.method || init.method === 'GET')) {
      return jsonResponse({
        plugins: [externalPlugin, plugin()],
        installedDir: '/tmp/flowx-data/plugins',
      })
    }
    if (url === '/api/plugins/install/local' && init?.method === 'POST') {
      active = true
      return jsonResponse({
        ok: true,
        plugin: plugin(),
        installedDir: '/tmp/flowx-data/plugins',
        restartRequired: false,
        hotReloaded: true,
      })
    }
    throw new Error(`unexpected request ${url}`)
  }) as typeof fetch
  ;(globalThis.window as any).fetch = globalThis.fetch
  t.after(() => {
    globalThis.fetch = originalFetch
    const kernel = (window as any).__FLOWX_CLIENT__
    for (const record of kernel?.plugins?.values?.() ?? []) record.context.dispose()
    restoreDom()
  })

  await boot({
    title: 'hot plugin ui test',
    kernel: '/flowx/client-kernel.js',
    plugins: [
      { name: 'ui-shell', url: pathToFileURL(join(process.cwd(), 'plugins/ui-shell/client.js')).href },
      { name: 'ui-plugins', url: pathToFileURL(join(process.cwd(), 'plugins/ui-plugins/client.js')).href },
    ],
  })
  ;(document.querySelector('[data-nav="plugins"]') as HTMLElement).click()
  const find = (selector: string) => document.querySelector<HTMLElement>(selector)!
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
  await waitFor(
    () => document.querySelector('.fx-plugin-notice')?.textContent?.includes('已热加载'),
    'hot install notice',
  )
  assert.match(document.querySelector('.fx-plugin-notice')?.textContent ?? '', /无需重启 flowx/)
  assert.match(
    document.querySelector('[data-plugin-name="demo-hot"] .fx-plugin-status')?.textContent ?? '',
    /运行中/,
  )
})

test('the marketplace switches Git sources, filters listings and opens installed plugin details', async t => {
  const restoreDom = installDom('<!doctype html><div id="flowx-root"></div>')
  t.after(() => {
    for (const record of (window as any).__FLOWX_CLIENT__?.plugins.values() ?? []) record.context.dispose()
    restoreDom()
  })
  const base = '/api/marketplace/repositories'
  const builtin = { id: 'flowx', url: 'https://example.org/default.git' }
  const custom = { id: 'custom', url: 'https://example.org/market.git', ref: 'main', dir: 'extras' }
  const item = { name: 'demo-market', title: '测试页面', description: '查询内容', image: 'https://example.org/icon.png', version: '2' }
  const plugin = { ...item, dir: '/plugins/demo-market', source: 'installed', enabled: true, active: true, hasClient: true }
  const remote = { repository: custom, plugins: [item], revision: 'abcd1234', source: 'git' }
  let added = false
  let installed = false
  let calls = 0
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url === '/api/plugins') return jsonResponse({ plugins: installed ? [plugin] : [] })
    if (url === '/api/nodes') return jsonResponse({ nodes: [] })
    calls++
    if (url === base && init.method === 'GET') return jsonResponse({ repositories: added ? [builtin, custom] : [builtin] })
    if (url === base + '/flowx/plugins') return jsonResponse({
      repository: builtin, plugins: [{ name: 'builtin-example', title: '<b>本地示例</b>' }], revision: 'local-123', source: 'local',
    })
    if (url === base && init.method === 'POST') {
      const { id, ...fields } = custom
      assert.deepEqual(JSON.parse(String(init.body)), fields)
      added = true
      return jsonResponse(remote)
    }
    if (url === base + '/custom/plugins') return jsonResponse(remote)
    if (url === base + '/custom/install') {
      assert.equal(init.method, 'POST')
      assert.deepEqual(JSON.parse(String(init.body)), { name: item.name, revision: remote.revision })
      installed = true
      return jsonResponse({ plugin, hotReloaded: true, restartRequired: false })
    }
    if (url === base + '/custom' && init.method === 'DELETE') {
      added = false
      return jsonResponse({ ok: true })
    }
    throw new Error('Unexpected request ' + url)
  })
  await boot({
    title: 'market test', kernel: '', events: '',
    plugins: ['flowx-marketplace', 'ui-plugins', 'ui-shell'].map(name => ({
      name, url: pathToFileURL(join(process.cwd(), 'plugins', name, 'client.js')).href,
    })),
  })
  const button = (selector: string) => document.querySelector<HTMLButtonElement>(selector)!
  const market = () => button('[data-action="show-marketplace"]')
  const input = (label: string) => document.querySelector<HTMLInputElement>('[aria-label="' + label + '"]')!
  const result = () => button('.fx-market-item button')
  button('[data-nav="plugins"]').click()
  await waitFor(() => !market().disabled, 'market button')
  assert.equal(calls, 0)
  market().click()
  await waitFor(() => result(), 'default repository')
  assert.equal(result().textContent, '安装本地示例')
  assert.equal(document.querySelector('.fx-market-item h2')?.textContent, '<b>本地示例</b>')
  assert.equal(document.querySelector('.fx-market-item b'), null)
  assert.ok(button('.fx-market .fx-btn-danger').hidden)
  button('.fx-market [aria-expanded]').click()
  input('市场 Git 仓库地址').value = custom.url
  input('市场分支或标签').value = custom.ref
  input('市场根目录').value = custom.dir
  button('.fx-market-form button').click()
  await waitFor(() => result()?.textContent === '下载并安装', 'custom repository')
  assert.equal(input('市场仓库').value, 'custom')
  assert.equal(document.querySelector('.fx-market-item img')?.getAttribute('src'), item.image)
  const search = input('搜索市场插件')
  search.value = 'no match'
  search.dispatchEvent(new window.Event('input'))
  assert.ok(!result())
  search.value = '查询'
  search.dispatchEvent(new window.Event('input'))
  result().click()
  await waitFor(() => document.querySelector('.fx-plugin-details'), 'installed market plugin')
  assert.ok(installed)
  assert.match(document.querySelector('.fx-plugin-notice')!.textContent!, /已热加载/)
  market().click()
  await waitFor(() => result()?.textContent === '已安装 · 查看', 'remembered market')
  window.confirm = () => true
  button('.fx-market .fx-btn-danger').click()
  await waitFor(() => result()?.textContent === '安装本地示例', 'market removed')
  assert.equal(added, false)
  assert.equal(input('市场仓库').value, 'flowx')
  assert.ok(document.querySelector('[data-plugin-name="demo-market"]'))
})
