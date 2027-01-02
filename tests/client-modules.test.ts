import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, renameSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { ClientModules } from '../packages/client-modules/src/index.ts'
import { expectFields, expectLength } from './assertions.ts'
import { expectStatus, hostFor, openSse, startExampleHost } from './host-helpers.ts'
import { makeTempDir } from './helpers.ts'

test('ClientModules tracks content revisions, notifies subscribers, and accepts dynamic entries', () => {
  const dir = makeTempDir('client-modules-unit-')
  const file = join(dir, 'client.js')
  writeFileSync(file, "export function apply() { return 1 }\n")
  const modules = new ClientModules({
    title: 'revision test',
    pollIntervalMs: 1000,
    plugins: [{ name: 'demo', clientPath: file }],
  })
  const initial = modules.list()
  expectLength(initial, 1)
  assert.match(initial[0]!.url, /^\/flowx\/client\/demo\.js\?rev=/)
  assert.ok(initial[0]!.rev.length > 0)
  assert.equal(modules.bootManifest().events, '/flowx/client-events')
  assert.equal(modules.bootManifest().plugins[0]!.rev, initial[0]!.rev)

  let notifications = 0
  const unsubscribe = modules.subscribe(() => {
    notifications += 1
  })
  writeFileSync(file, "export function apply() { return 2 }\n")
  assert.match(modules.source('demo')!.files.get('client.js')!, /return 1/)
  assert.equal(modules.refresh(), true)
  assert.match(modules.source('demo')!.files.get('client.js')!, /return 2/)
  assert.equal(notifications, 1)
  const changed = modules.list()[0]!
  assert.notEqual(changed.rev, initial[0]!.rev)
  assert.equal(modules.refresh(), false)
  assert.equal(notifications, 1)

  const second = join(dir, 'second.js')
  writeFileSync(second, 'export function apply() {}\n')
  const record = modules.upsert({ name: 'second', clientPath: second })
  assert.match(record.url, /^\/flowx\/client\/second\.js\?rev=/)
  expectLength(modules.list(), 2)
  assert.equal(notifications, 2)
  assert.equal(modules.remove('second'), true)
  expectLength(modules.list(), 1)
  assert.equal(notifications, 3)
  unsubscribe()
})

test('client polling catches equal-size edits with restored mtime and renamed or removed chunks', () => {
  const dir = makeTempDir()
  const entry = join(dir, 'client.js')
  const folder = join(dir, 'client.modules')
  mkdirSync(folder)
  const file = join(folder, 'card.js')
  writeFileSync(entry, 'export function apply() {}')
  writeFileSync(file, 'export const title = "甲"')
  const original = new Date(1700000000000)
  utimesSync(file, original, original)
  const times = statSync(file)
  const config = { plugins: [{ name: 'demo', clientPath: entry }] }
  const modules = new ClientModules(config)
  assert.equal(modules.refresh(), false)
  const before = modules.source('demo')!
  writeFileSync(file, 'export const title = "乙"')
  utimesSync(file, times.atime, times.mtime)
  assert.equal(modules.refresh(), true)
  assert.notEqual(modules.source('demo')!.rev, before.rev)
  assert.deepEqual(modules.list(), new ClientModules(config).list())
  renameSync(file, join(folder, 'next.js'))
  assert.equal(modules.refresh(), true)
  assert.equal(modules.source('demo')!.files.has('client.modules/card.js'), false)
  renameSync(folder, join(dir, 'removed'))
  assert.equal(modules.refresh(), true)
  assert.deepEqual(modules.list(), new ClientModules(config).list())
})

test('the shared React vendor exports React, React DOM, and JSX runtime from one ESM', async () => {
  // @ts-expect-error -- generated browser bundle without declarations
  const react = await import('../packages/client-modules/vendor/react.js')
  assert.equal(typeof react.createElement, 'function')
  assert.equal(typeof react.useState, 'function')
  assert.equal(typeof react.createRoot, 'function')
  assert.equal(typeof react.jsx, 'function')
  assert.equal(typeof react.default?.createElement, 'function')
})

test('a client-only plugin installs hot, appears in the boot manifest, and edits push revisions over SSE', async (t) => {
  const host = await hostFor(t, { enabledPlugins: null })

  const initial = (await host.json('/api/plugins')) as {
    plugins: Array<{ name: string; source: string; hotReloadable: boolean }>
  }
  assert.equal(initial.plugins.find((plugin) => plugin.name === 'ui-shell')?.hotReloadable, true)
  assert.equal(initial.plugins.find((plugin) => plugin.name === 'ui-shell')?.source, 'system')
  assert.equal(initial.plugins.find((plugin) => plugin.name === 'flowx-api')?.hotReloadable, false)
  assert.equal(initial.plugins.some((plugin) => plugin.name === 'flowx-nav-test'), false)

  const html = await (await host.url('/')).text()
  assert.match(html, /<link rel="icon" href="data:image\/png;base64,iVBORw0KGgo/)
  assert.match(html, /<script type="importmap">/)
  const boot = host.ctx.clientModules.bootManifest()
  const preloads = [...html.matchAll(/<link rel="modulepreload" href="([^"]+)"/g)]
  assert.ok(preloads[0].index! > html.indexOf('</script>'))
  assert.deepEqual(preloads.map(m => m[1]), [boot.kernel, ...boot.plugins.map(plugin => plugin.url)])
  assert.match(html, /"events":"\/flowx\/client-events"/)
  assert.match(html, /\/flowx\/client\/ui-shell\/[a-f0-9]+\/client\.js/)
  for (const [module, fn] of [['dropdown', 'dropdown'], ['modal', 'confirmModal'], ['ui', 'apiRequest']]) {
    const path = `/flowx/vendor/${module}.js`
    assert.ok(html.includes(`"@flowx/client-modules/${module}":"${path}"`))
    const response = await expectStatus(host.url(path), 200)
    assert.match(await response.text(), new RegExp('export (async )?function ' + fn))
  }
  const vendor = await expectStatus(host.url('/flowx/vendor/react.js'), 200)
  assert.match(vendor.headers.get('content-type') ?? '', /javascript/)
  assert.match(await vendor.text(), /createRoot/)
  await expectStatus(host.url('/flowx/vendor/missing.js'), 404)

  const sse = await openSse(`${host.base}/flowx/client-events`)
  t.after(() => sse.close())
  const hello = await sse.waitForEvent((event) => event.event === 'hello', 'client-modules hello')
  assert.ok(Array.isArray(hello.data.plugins))

  const sourceDir = makeTempDir('client-hot-install-')
  writeFileSync(
    join(sourceDir, 'plugin.json'),
    JSON.stringify({
      name: 'test-client-hot',
      version: '1.0.0',
      description: 'client-only hot reload test',
      client: './client.js',
    }),
  )
  writeFileSync(
    join(sourceDir, 'client.js'),
    "export const inject = ['slots']\nexport function apply(ctx) {}\n",
  )
  const installResponse = await host.url('/api/plugins/install/local', {
    method: 'POST',
    body: { path: sourceDir },
  })
  assert.equal(installResponse.status, 200, await installResponse.clone().text())
  const installed = (await installResponse.json()) as {
    restartRequired: boolean
    hotReloaded: boolean
    plugin: { name: string; source: string; active: boolean; hotReloadable: boolean }
  }
  expectFields(installed, { restartRequired: false, hotReloaded: true })
  expectFields(installed.plugin, { source: 'installed', active: true, hotReloadable: true })

  const listed = (await host.json('/api/plugins')) as {
    plugins: Array<{ name: string; active: boolean }>
  }
  assert.equal(listed.plugins.find((plugin) => plugin.name === 'test-client-hot')?.active, true)

  const afterInstall = await sse.waitForEvent(
    (event) =>
      event.event === 'modules' &&
      event.data.plugins.some((plugin: { name: string }) => plugin.name === 'test-client-hot'),
    'modules event after hot install',
  )
  const first = afterInstall.data.plugins.find(
    (plugin: { name: string }) => plugin.name === 'test-client-hot',
  ) as { name: string; url: string; rev: string }
  assert.match(first.url, /^\/flowx\/client\/test-client-hot\.js\?rev=/)
  assert.ok(first.rev.length > 0)

  const htmlAfter = await (await host.url('/')).text()
  assert.match(htmlAfter, /\/flowx\/client\/test-client-hot\.js\?rev=/)
  const bundle = await expectStatus(host.url('/flowx/client/test-client-hot.js'), 200)
  assert.match(await bundle.text(), /inject/)

  const installedClient = join(host.dataDir, 'plugins', 'test-client-hot', 'client.js')
  writeFileSync(
    installedClient,
    "export const inject = ['slots']\nexport function apply(ctx) { /* v2 */ }\n",
  )
  const afterEdit = await sse.waitForEvent(
    (event) =>
      event.event === 'modules' &&
      event.data.plugins.find(
        (plugin: { name: string; rev: string }) => plugin.name === 'test-client-hot',
      )?.rev !== first.rev,
    'modules event after editing the installed client bundle',
  )
  const second = afterEdit.data.plugins.find(
    (plugin: { name: string }) => plugin.name === 'test-client-hot',
  ) as { url: string; rev: string }
  assert.notEqual(second.rev, first.rev)
  assert.match(second.url, new RegExp(`\\?rev=${second.rev}$`))

  // The external fixture is not auto-loaded; installing its folder is what
  // makes it appear (and, being client-only, it is hot-loaded immediately).
  const exampleInstall = await host.url('/api/plugins/install/local', {
    method: 'POST',
    body: { path: join(import.meta.dirname, 'fixtures/flowx-nav-test') },
  })
  assert.equal(exampleInstall.status, 200, await exampleInstall.clone().text())
  const example = (await exampleInstall.json()) as {
    restartRequired: boolean
    hotReloaded: boolean
    plugin: { name: string; source: string; active: boolean; hotReloadable: boolean }
  }
  expectFields(example, { restartRequired: false, hotReloaded: true })
  expectFields(example.plugin, { name: 'flowx-nav-test', source: 'installed', active: true, hotReloadable: true })
  const afterExample = await (await host.url('/')).text()
  assert.match(afterExample, /\/flowx\/client\/flowx-nav-test\.js\?rev=/)
})

test('static scripts revalidate privately, including after replacement, rollback and removal', async t => {
  const host = await hostFor(t, { plugins: { 'flowx-client-modules': { pollIntervalMs: 60_000 } } })
  const modules = host.ctx.clientModules
  const clientPath = join(makeTempDir('client-validators-'), 'demo.js')
  const original = 'export const version = 1'
  writeFileSync(clientPath, original)
  const first = modules.upsert({ name: 'etag-test', clientPath })
  const revalidate = (url: string, etag: string) => host.url(url, { headers: { 'If-None-Match': etag } })
  for (const url of ['/flowx/client-kernel.js', '/flowx/vendor/ui.js', first.url]) {
    const response = await host.url(url)
    const tag = response.headers.get('etag')!
    assert.match(tag, /^"[^"]+"$/)
    assert.equal(response.headers.get('cache-control'), 'private, no-cache')
    assert.ok((await response.text()).length)
    const cached = await expectStatus(revalidate(url, '"old", W/' + tag), 304)
    assert.equal(cached.headers.get('etag'), tag)
    assert.equal(cached.headers.get('cache-control'), 'private, no-cache')
    assert.equal(await cached.text(), '')
  }
  for (const url of ['/', '/flowx/status', '/api/workflows', '/flowx/storage/etag-test']) {
    const response = await host.url(url)
    assert.equal(response.status, 200, url)
    assert.equal(response.headers.get('cache-control'), 'no-store')
    assert.equal(response.headers.has('etag'), false)
  }
  const tag = (await host.url(first.url)).headers.get('etag')!
  writeFileSync(clientPath, 'export const version = 2')
  modules.refresh()
  await expectStatus(revalidate(first.url, tag), 404)
  const changed = await expectStatus(revalidate('/flowx/client/etag-test.js', tag), 200)
  assert.notEqual(changed.headers.get('etag'), tag)
  assert.match(await changed.text(), /version = 2/)
  writeFileSync(clientPath, original)
  modules.refresh()
  await expectStatus(revalidate(first.url, tag), 304)
  modules.remove('etag-test')
  await expectStatus(revalidate(first.url, tag), 404)
})

test('browser imports share a revision and only resolve published plugin sources', async (t) => {
  const host = await hostFor(t, {
    plugins: { 'flowx-client-modules': { pollIntervalMs: 60_000 } },
  })
  const dir = makeTempDir('client-tree-')
  const views = join(dir, 'entry.modules', 'views')
  mkdirSync(views, { recursive: true })
  const entry = join(dir, 'entry.js')
  const child = join(views, 'card.js')
  writeFileSync(entry, "export { card } from './entry.modules/views/card.js'")
  writeFileSync(child, 'export const card = 1')
  writeFileSync(join(dir, 'server.js'), 'private')
  writeFileSync(join(views, 'config.json'), '{}')
  writeFileSync(join(views, '.hidden.js'), 'hidden')
  symlinkSync(join(dir, 'server.js'), join(views, 'link.js'))

  const modules = host.ctx.clientModules
  const first = modules.upsert({ name: 'demo', clientPath: entry })
  const response = await host.url(first.url)
  const prefix = `/flowx/client/demo/${first.rev}/`
  assert.equal(new URL(response.url).pathname, prefix + 'entry.js')
  assert.equal(response.redirected, false)
  const packed = await response.text()
  assert.doesNotMatch(packed, /entry.modules|private|hidden/)
  const load = (code: string) => import('data:text/javascript,' + encodeURIComponent(code))
  assert.equal((await load(packed)).card, 1)
  const relative = 'entry.modules/views/card.js'
  const original = prefix + relative
  const card = await host.url(original)
  const headers = { 'If-None-Match': card.headers.get('etag')! }
  await expectStatus(host.url(original, { headers }), 304)
  assert.match(card.headers.get('content-type') ?? '', /javascript/)
  assert.equal(await card.text(), 'export const card = 1')
  for (const file of [
    'server.js',
    'entry.modules/views/config.json',
    'entry.modules/views/.hidden.js',
    'entry.modules/views/link.js',
  ]) {
    await expectStatus(host.url(prefix + file), 404)
  }

  writeFileSync(child, 'export const card = 2')
  assert.equal(await (await host.url(original)).text(), 'export const card = 1')
  assert.equal(modules.refresh(), true)
  const second = modules.list().find((item) => item.name === 'demo')!
  assert.notEqual(first.rev, second.rev)
  await expectStatus(host.url(original, { headers }), 404)
  await expectStatus(host.url(first.url), 404)
  assert.equal((await load(await (await host.url(second.url)).text())).card, 2)
  const updated = original.replace(first.rev, second.rev)
  assert.equal(await (await host.url(updated, { headers })).text(), 'export const card = 2')
  assert.equal(modules.refresh(), false)
  modules.remove('demo')
  await expectStatus(host.url(updated), 404)
})

test('client KV persists JSON by plugin, streams invalidations and keeps host keys private', async t => {
  const options = { enabledPlugins: ['flowx-server', 'flowx-client-modules', 'ui-shell', 'ui-projects'] }
  let h = await startExampleHost(options)
  const sse = await openSse(h.base + '/flowx/client-events')
  t.after(async () => { await sse.close(); await h.stop() })
  const fiber = h.ctx.plugin({
    name: 'ui-projects',
    apply(ctx) {
      assert.throws(() => ctx.storage.set('secret', 'bad'), /during registration/)
    },
  })
  const storage = fiber.ctx.storage
  storage.set('secret', 'private')
  const path = '/flowx/storage/ui-projects'
  const key = '?key=' + encodeURIComponent('a:&/城市')
  const value = { nested: [1, false, null, '</script>'] }
  assert.deepEqual(await h.json(path + '?key=secret'), {})
  await expectStatus(h.url(path + key, { method: 'PUT', body: { value } }), 200)
  assert.deepEqual(await h.json(path), { entries: [['a:&/城市', value]] })
  const { readPreference } = h.ctx.clientModules
  assert.ok(readPreference)
  assert.deepEqual(readPreference(fiber.ctx, 'a:&/城市'), value)
  assert.equal(readPreference(fiber.ctx, 'secret'), undefined)
  const shell = h.ctx.plugin({ name: 'ui-shell', apply() {} }).ctx
  assert.equal(readPreference(shell, 'a:&/城市'), undefined)
  shell.dispose()
  assert.throws(() => readPreference(shell, 'a:&/城市'), /inactive/)
  assert.deepEqual(await h.json('/flowx/storage/ui-shell' + key), {})
  await expectStatus(h.url('/flowx/storage/unknown'), 404)
  await expectStatus(h.url(path + '?key=', { method: 'DELETE' }), 400)
  await expectStatus(h.url(path + key, { method: 'PUT', body: {} }), 400)
  const event = await sse.waitForEvent(e => e.event === 'storage', 'storage invalidation')
  assert.deepEqual(event.data, { plugin: 'ui-projects', key: 'a:&/城市' })
  const theme = '/flowx/storage/ui-shell?key=theme'
  await h.url(theme, { method: 'PUT', body: { value: 'dark' } })
  const change = await sse.waitForEvent(e => e.data.preferences?.theme === 'dark', 'theme change')
  assert.equal(change.data.plugin, 'ui-shell')
  await h.url('/flowx/storage/ui-shell?key=uiFont', { method: 'PUT', body: { value: 'Inter' } })
  await h.url('/flowx/storage/ui-shell?key=codeFont', { method: 'PUT', body: { value: 'Menlo' } })
  const fonts = await sse.waitForEvent(e => e.data.preferences?.codeFont === 'Menlo', 'font change')
  assert.equal(fonts.data.preferences.uiFont, 'Inter')
  await h.url('/flowx/storage/ui-shell?key=lastPage', { method: 'PUT', body: { value: 'plugins' } })
  const navOrder = ['plugins', 'unloaded-page', 'main']
  await h.url('/flowx/storage/ui-shell?key=navOrder', { method: 'PUT', body: { value: navOrder } })
  const reordered = await sse.waitForEvent(e => e.data.key === 'navOrder', 'navigation order')
  assert.deepEqual(reordered.data.preferences.navOrder, navOrder)
  const hiddenViews = ['plugins', 'unloaded-page']
  await h.url('/flowx/storage/ui-shell?key=hiddenViews', { method: 'PUT', body: { value: [...hiddenViews, null] } })
  const hidden = await sse.waitForEvent(e => e.data.key === 'hiddenViews', 'hidden navigation views')
  assert.deepEqual(hidden.data.preferences.hiddenViews, hiddenViews)
  assert.doesNotMatch(await (await h.url('/')).text(), /private|nested|localStorage/)
  await sse.close()
  await h.stop()
  assert.throws(() => storage.get('secret'), /inactive/)
  h = await startExampleHost({ ...options, dataDir: h.dataDir })
  const html = await (await h.url('/')).text()
  assert.ok(html.includes('"lastPage":"plugins"'))
  assert.ok(html.includes('"navOrder":' + JSON.stringify(navOrder)))
  assert.ok(html.includes('"hiddenViews":' + JSON.stringify(hiddenViews)))
  assert.match(html, /"uiFont":"Inter"/)
  assert.match(html, /"codeFont":"Menlo"/)
  assert.deepEqual(await h.json(path + key), { value })
  assert.equal(h.ctx.plugin({ name: 'ui-projects', apply() {} }).ctx.storage.get('secret'), 'private')
  await h.url(path + key, { method: 'PUT', body: { value: null } })
  assert.deepEqual(await h.json(path + key), { value: null })
  await h.url(path + key, { method: 'DELETE' })
  assert.deepEqual(await h.json(path + key), {})
})

test('only enabled splash modules get a preloaded cover and their own opening preference', async t => {
  const h = await hostFor(t, { enabledPlugins: null })
  const html = async () => (await h.url('/')).text()
  const dir = makeTempDir('splash-client-')
  const name = 'test-opening'
  mkdirSync(join(dir, 'client.modules'))
  writeFileSync(join(dir, 'plugin.json'), JSON.stringify({ name, version: '1.0.0', client: './client.js' }))
  writeFileSync(join(dir, 'client.js'), 'export function apply() {}')
  writeFileSync(join(dir, 'client.modules', 'splash.js'), 'export function play() {}')
  assert.doesNotMatch(await html(), /id="flowx-splash"|<div id="flowx-root" inert/)
  await expectStatus(h.url('/api/plugins/install/local', { method: 'POST', body: { path: dir } }), 200)
  const { splash } = h.ctx.clientModules.bootManifest()
  assert.equal(splash?.name, name)
  assert.match(splash!.url, /^\/flowx\/client\/test-opening\/[a-f0-9]+\/client.modules\/splash\.js$/)
  assert.equal(await (await h.url(splash!.url)).text(), 'export function play() {}')
  const value = '</script><script>injected()</script>'
  const store = '/flowx/storage/' + name + '?key='
  await h.url(store + 'splash', { method: 'PUT', body: { value } })
  await h.url(store + 'other', { method: 'PUT', body: { value: 'unrelated' } })
  const page = await html()
  assert.match(page, /<html[^>]*data-flowx-opening/)
  assert.ok(page.includes('<link rel="modulepreload" href="' + splash!.url + '"'))
  assert.match(page, /id="flowx-splash".*\s*<div id="flowx-root" inert>/)
  assert.doesNotMatch(page, /<script>injected|unrelated/)
  assert.equal(JSON.parse(page.match(/window\.__FLOWX_BOOT__ = (.*);/)![1]!).splash.value, value)
  for (const enabled of [false, true]) {
    await expectStatus(h.url('/api/plugins/enabled', { method: 'POST', body: { name, enabled } }), 200)
    assert.equal((await html()).includes('id="flowx-splash"'), enabled)
  }
})

test('only the published graph is bundled and lazy imports retain the revision of their caller', async t => {
  const host = await hostFor(t, { plugins: { 'flowx-client-modules': { pollIntervalMs: 60_000 } } })
  const modules = host.ctx.clientModules
  const dir = makeTempDir('client-split-')
  const folder = join(dir, 'client.modules')
  mkdirSync(folder)
  const clientPath = join(dir, 'client.js')
  const lazy = join(folder, 'details.js')
  const version = "import 'react'; export function apply() { return import('./client.modules/details.js') }"
  writeFileSync(clientPath, version)
  writeFileSync(lazy, "export const detail = 'only-on-demand'")
  const entry = modules.upsert({ name: 'split', clientPath })
  const preload = '<link rel="modulepreload" href="/flowx/vendor/react.js"'
  const shell = async () => (await host.url('/')).text()
  assert.ok(!(await shell()).includes(preload))
  // The lazy decoder must still see the original bytes, even on its first access.
  writeFileSync(lazy, "export const detail = 'edited'")
  const response = await host.url(entry.url)
  assert.ok((await shell()).includes(preload))
  assert.equal(response.redirected, false)
  const body = await response.text()
  assert.doesNotMatch(body, /only-on-demand/)
  const chunk = /import\("([^"]+)"\)/.exec(body)![1]
  const path = new URL(chunk, response.url).pathname
  assert.ok(path.startsWith('/flowx/client/split/' + entry.rev + '/_chunks/'))
  const asset = await host.url(path)
  assert.match(await asset.text(), /only-on-demand/)
  const headers = { 'If-None-Match': asset.headers.get('etag')! }
  await expectStatus(host.url(path, { headers }), 304)
  assert.ok(modules.refresh())
  assert.ok(!(await shell()).includes(preload))
  await expectStatus(host.url(path, { headers }), 404)
  writeFileSync(lazy, "export const detail = 'only-on-demand'")
  assert.ok(modules.refresh())
  await expectStatus(host.url(path, { headers }), 304)
  for (const source of [
    "export { secret } from './server.js'",
    "export const url = import.meta.url",
    "export const load = key => import(key)",
  ]) {
    writeFileSync(join(dir, 'server.js'), "export const secret = 'private-host-code'")
    writeFileSync(clientPath, source)
    const next = modules.upsert({ name: 'split', clientPath })
    assert.equal(await (await host.url(next.url)).text(), source)
    await expectStatus(host.url(path), 404)
  }
})

test('paired scripts negotiate encoding with distinct private validators and prefer identity locally', async () => {
  const { asset } = await import('../packages/client-modules/src/assets.ts')
  const { brotliDecompressSync, gunzipSync } = await import('node:zlib')
  const source = 'export const greeting = "你好"'.repeat(300)
  const request = (accept: string, tag?: string, paired = true) => asset(source, {
    listener: paired ? {} : undefined,
    headers: { 'accept-encoding': accept, 'if-none-match': tag },
  } as Parameters<typeof asset>[1])
  const br = await request('br, gzip')
  assert.equal(br.headers['content-encoding'], 'br')
  assert.equal(br.headers.vary, 'Accept-Encoding')
  assert.equal(br.headers['cache-control'], 'private, no-cache')
  assert.equal(brotliDecompressSync(br.body as Buffer).toString(), source)
  await expectStatus(request('br', br.headers.etag), 304)
  const gzip = await expectStatus(request('br;q=0, gzip, *;q=0.5', br.headers.etag), 200)
  assert.equal(gzip.headers['content-encoding'], 'gzip')
  assert.equal(gunzipSync(gzip.body as Buffer).toString(), source)
  assert.equal((await request('br, gzip', gzip.headers.etag, false)).body, source)
  assert.equal((await request('identity, gzip;q=0.2')).body, source)
  await expectStatus(request('*;q=0'), 406)
})

test('lazy modules retry a transient transfer once without replaying consumer or evaluation errors', async () => {
  // @ts-expect-error -- browser ES module
  const { importChunk } = await import('../packages/client-modules/src/ui.js')
  let attempts = 0
  let mounts = 0
  const module = await importChunk(async () => {
    if (++attempts === 1) throw new TypeError('Importing a module script failed.')
    return { mount() { mounts++ } }
  })
  module.mount()
  assert.equal(attempts, 2)
  assert.equal(mounts, 1)
  for (const [failure, expected] of [
    [new TypeError('Failed to fetch dynamically imported module: /editor.js'), 2],
    [new TypeError('missing renderer'), 1],
    [new SyntaxError('unexpected token'), 1],
  ] as const) {
    attempts = 0
    await assert.rejects(importChunk(async () => { attempts++; throw failure }), failure)
    assert.equal(attempts, expected)
  }
})
