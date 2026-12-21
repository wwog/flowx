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
  assert.ok(brand.nextElementSibling?.matches('.fx-nav-list:last-child'))
  assert.equal(document.querySelectorAll('.fx-nav-item').length, 2)
  const mainNav = document.querySelector<HTMLButtonElement>('[data-nav="main"]')!
  const tree = document.querySelector<HTMLElement>('.fx-nav-children')!
  assert.equal(tree.textContent, 'workflows')
  mainNav.click()
  assert.equal(tree.hidden, true)
  assert.equal(mainNav.getAttribute('aria-expanded'), 'false')
  mainNav.click()
  assert.equal(tree.hidden, false)
  assert.ok(document.querySelector('[data-nav="plugins"]'))
  assert.ok(document.querySelector('#stub-main'))
  assert.equal(document.querySelector('.fx-plugins-page'), null)

  ;(document.querySelector('[data-nav="plugins"]') as HTMLElement).click()
  await waitFor(
    () => document.querySelector('.fx-plugins-page') && document.querySelectorAll('.fx-plugin-card').length === 1,
    'plugins page',
  )
  const page = document.querySelector('.fx-plugins-page')!
  assert.match(page.textContent ?? '', /系统插件/)
  assert.match(page.textContent ?? '', /flowx-api/)
  assert.equal(
    page.querySelector('[data-plugin-name="flowx-api"] [data-plugin-hot]')?.textContent,
    '需重启',
  )
  assert.match(page.textContent ?? '', /数据目录插件/)
  assert.match(page.textContent ?? '', /\/tmp\/flowx-data\/plugins/)
  assert.ok(page.querySelector('[data-plugin-folder]'))
  assert.ok(page.querySelector('[data-plugin-git-url]'))

  const pathInput = page.querySelector('[data-plugin-path]') as HTMLInputElement
  pathInput.value = '/tmp/demo-installed'
  pathInput.dispatchEvent(new (window as any).Event('input', { bubbles: true }))
  ;(page.querySelector('[data-action="install-local-path"]') as HTMLElement).click()
  await waitFor(
    () => document.querySelectorAll('.fx-plugin-card').length === 2,
    'installed plugin card',
  )
  assert.match(document.querySelector('.fx-plugin-notice')?.textContent ?? '', /已安装 demo-installed/)
  assert.match(document.querySelector('.fx-plugin-notice')?.textContent ?? '', /重启 flowx/)
  assert.match(document.body.textContent ?? '', /待重启生效/)
  assert.ok(requests.includes('POST /api/plugins/install/local'))

  const action = (id: string) => document.querySelector<HTMLButtonElement>(`[data-action="${id}"]`)!
  assert.equal(document.querySelectorAll('[data-action="toggle-plugin"]').length, 1)
  action('toggle-plugin').click()
  await waitFor(() => action('toggle-plugin').textContent === '启用', 'disabled plugin')
  action('toggle-plugin').click()
  await waitFor(() => action('toggle-plugin').textContent === '停用', 'enabled plugin')
  window.confirm = () => false
  action('remove-plugin').click()
  assert.ok(!requests.includes('POST /api/plugins/remove'))
  window.confirm = () => true
  action('remove-plugin').click()
  await waitFor(() => !action('remove-plugin'), 'plugin deleted')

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
  await waitFor(
    () => document.querySelector('[data-plugin-name="demo-hot"] [data-plugin-hot]'),
    'plugins page card',
  )
  assert.equal(
    document.querySelector('[data-plugin-name="demo-hot"] [data-plugin-hot]')?.textContent,
    '热重载',
  )
  assert.equal(
    document
      .querySelector('[data-plugin-name="demo-hot"] [data-plugin-hot]')
      ?.getAttribute('data-plugin-hot'),
    'true',
  )
  assert.equal(
    document.querySelector('[data-plugin-name="external-demo"] [data-plugin-source]')?.textContent,
    '外部',
  )
  assert.ok(document.querySelector('[data-plugin-name="external-demo"] .fx-plugin-source.external'))
  assert.match(document.querySelector('.fx-plugin-count')?.textContent ?? '', /外部 1/)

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
