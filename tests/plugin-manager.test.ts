import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { BASE_ENABLED, startExampleHost } from './host-helpers.ts'
import { makeTempDir } from './helpers.ts'

interface PluginInfo {
  name: string
  version: string
  description: string
  source: 'system' | 'external' | 'installed'
  dir: string
  active: boolean
  enabled: boolean
  hasHostEntry: boolean
  hasClient: boolean
  hotReloadable: boolean
  hostEntry?: string
  host?: { requires: string[], provides: string[], dependents: string[], state: string }
}

interface PluginList {
  plugins: PluginInfo[]
  installedDir: string
}

function writePlugin(dir: string, name: string): void {
  mkdirSync(dir, { recursive: true })
  writeFileSync(
    join(dir, 'plugin.json'),
    JSON.stringify({
      name,
      version: '1.2.3',
      description: `Test plugin ${name}`,
      entry: './index.ts',
    }),
  )
  writeFileSync(
    join(dir, 'index.ts'),
    `export function apply(ctx) { ctx.provide(${JSON.stringify(`${name.replaceAll('-', '_')}Service`)}, { ok: true }) }\n`,
  )
}

test('plugin catalog lists system plugins and installs local plugins into the data directory', async (t) => {
  const host = await startExampleHost()
  let restarted: Awaited<ReturnType<typeof startExampleHost>> | undefined
  t.after(async () => {
    await restarted?.host.stop()
    await host.host.stop()
  })

  const initialResponse = await host.url('/api/plugins')
  assert.equal(initialResponse.status, 200, await initialResponse.clone().text())
  const initial = (await initialResponse.json()) as PluginList
  assert.equal(initial.installedDir, join(host.dataDir, 'plugins'))
  assert.ok(existsSync(initial.installedDir))
  const systemApi = initial.plugins.find((plugin) => plugin.name === 'flowx-api')
  assert.ok(systemApi)
  assert.equal(systemApi.source, 'system')
  assert.equal(systemApi.active, true)
  assert.equal(systemApi.enabled, true)
  assert.equal(systemApi.hotReloadable, false)
  assert.equal(systemApi.hostEntry, join('src', 'index.ts'))
  assert.ok(systemApi.host?.requires.includes('server'))
  const server = initial.plugins.find(plugin => plugin.name === 'flowx-server')!
  assert.ok(server.host)
  assert.ok(server.host.provides.includes('server'))
  assert.ok(server.host.dependents.includes('flowx-api'))
  assert.deepEqual(Object.keys(server.host).sort(), ['dependents', 'name', 'provides', 'requires', 'state'])
  assert.equal(initial.plugins.find((plugin) => plugin.name === 'ui-plugins')?.hotReloadable, true)
  assert.ok(initial.plugins.some((plugin) => plugin.name === 'flowx-plugins' && plugin.active))
  assert.equal(initial.plugins.some((plugin) => plugin.source === 'installed'), false)

  const sourceDir = makeTempDir('plugin-source-')
  writePlugin(sourceDir, 'test-installed')
  const installResponse = await host.url('/api/plugins/install/local', {
    method: 'POST',
    body: { path: sourceDir },
  })
  assert.equal(installResponse.status, 200, await installResponse.clone().text())
  const installBody = (await installResponse.json()) as {
    ok: boolean
    plugin: PluginInfo
    restartRequired: boolean
    hotReloaded: boolean
  }
  assert.equal(installBody.ok, true)
  assert.equal(installBody.restartRequired, true)
  assert.equal(installBody.hotReloaded, false)
  assert.equal(installBody.plugin.name, 'test-installed')
  assert.equal(installBody.plugin.source, 'installed')
  assert.equal(installBody.plugin.active, false)
  assert.equal(installBody.plugin.enabled, false)
  assert.equal(installBody.plugin.dir, join(host.dataDir, 'plugins', 'test-installed'))
  assert.equal(
    readFileSync(join(host.dataDir, 'plugins', 'test-installed', 'plugin.json'), 'utf8'),
    readFileSync(join(sourceDir, 'plugin.json'), 'utf8'),
  )

  const afterInstall = (await (await host.url('/api/plugins')).json()) as PluginList
  const installed = afterInstall.plugins.find((plugin) => plugin.name === 'test-installed')
  assert.ok(installed)
  assert.equal(installed.source, 'installed')
  assert.equal(installed.active, false)
  assert.equal(installed.host, undefined)
  assert.equal(installed.hasHostEntry, true)

  // Installing over a system plugin name is rejected before touching dataDir.
  const conflict = await host.url('/api/plugins/install/local', {
    method: 'POST',
    body: { path: join(process.cwd(), 'plugins', 'ui-shell') },
  })
  assert.equal(conflict.status, 409)
  assert.equal(((await conflict.json()) as { error: { code: string } }).error.code, 'PLUGIN_CONFLICT')

  const invalidDir = makeTempDir('plugin-invalid-')
  writeFileSync(join(invalidDir, 'README.md'), 'not a plugin')
  const invalid = await host.url('/api/plugins/install/local', {
    method: 'POST',
    body: { path: invalidDir },
  })
  assert.equal(invalid.status, 400)
  assert.equal(((await invalid.json()) as { error: { code: string } }).error.code, 'INVALID_PLUGIN')

  // A restart discovers the installed copy and activates it when enabled.
  await host.host.stop()
  restarted = await startExampleHost({
    dataDir: host.dataDir,
    enabledPlugins: [...BASE_ENABLED, 'test-installed'],
  })
  assert.ok(restarted.host.manifests.some((manifest) => manifest.name === 'test-installed'))
  assert.deepEqual(restarted.host.ctx.get('test_installedService'), { ok: true })
  const afterRestart = (await (await restarted.url('/api/plugins')).json()) as PluginList
  const active = afterRestart.plugins.find((plugin) => plugin.name === 'test-installed')
  assert.ok(active)
  assert.equal(active.active, true)
  assert.equal(active.enabled, true)
  assert.equal(active.source, 'installed')
  assert.deepEqual(active.host?.provides, ['test_installedService'])
})

test('plugin manager accepts browser folder uploads and strips the selected folder name', async (t) => {
  const host = await startExampleHost()
  t.after(async () => {
    await host.host.stop()
  })
  const files = [
    {
      path: 'my-plugin/plugin.json',
      contentBase64: Buffer.from(
        JSON.stringify({ name: 'test-uploaded', version: '0.2.0', client: './client.js' }),
      ).toString('base64'),
    },
    {
      path: 'my-plugin/client.js',
      contentBase64: Buffer.from('export function apply() {}\n').toString('base64'),
    },
  ]
  const preview = await host.url('/api/plugins/preview/local', { method: 'POST', body: { files } })
  const { fingerprint, plugin } = await preview.json()
  assert.equal(plugin.name, 'test-uploaded')
  assert.equal(existsSync(plugin.dir), false)
  const response = await host.url('/api/plugins/install/local', {
    method: 'POST',
    body: { files, fingerprint },
  })
  assert.equal(response.status, 200, await response.clone().text())
  const body = (await response.json()) as { plugin: PluginInfo }
  assert.equal(body.plugin.name, 'test-uploaded')
  assert.equal(body.plugin.hasClient, true)
  assert.ok(existsSync(join(host.dataDir, 'plugins', 'test-uploaded', 'client.js')))
  assert.equal(
    existsSync(join(host.dataDir, 'plugins', 'test-uploaded', 'my-plugin')),
    false,
  )

  const traversal = await host.url('/api/plugins/install/local', {
    method: 'POST',
    body: {
      files: [
        { path: '../plugin.json', contentBase64: Buffer.from('{}').toString('base64') },
      ],
    },
  })
  assert.equal(traversal.status, 400)
})

test('plugin manager installs a plugin from a git repository', async (t) => {
  if (spawnSync('git', ['--version']).status !== 0) {
    t.skip('git is not installed')
    return
  }
  const host = await startExampleHost()
  t.after(async () => {
    await host.host.stop()
  })
  const repo = makeTempDir('plugin-git-')
  writePlugin(repo, 'test-git-installed')
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: repo })
  execFileSync('git', ['add', '.'], { cwd: repo })
  execFileSync(
    'git',
    [
      '-c',
      'user.name=flowx-test',
      '-c',
      'user.email=flowx-test@example.test',
      'commit',
      '-q',
      '-m',
      'initial plugin',
    ],
    { cwd: repo },
  )
  const source = { url: pathToFileURL(repo).href, ref: 'main' }
  const preview = await host.url('/api/plugins/preview/git', { method: 'POST', body: source })
  const { fingerprint, plugin, registrations } = await preview.json()
  assert.deepEqual(registrations.services, ['test_git_installedService'])
  assert.equal(existsSync(plugin.dir), false)
  const response = await host.url('/api/plugins/install/git', {
    method: 'POST',
    body: { ...source, fingerprint },
  })
  assert.equal(response.status, 200, await response.clone().text())
  const body = (await response.json()) as { plugin: PluginInfo }
  assert.equal(body.plugin.name, 'test-git-installed')
  assert.ok(existsSync(join(host.dataDir, 'plugins', 'test-git-installed', 'plugin.json')))
  assert.equal(existsSync(join(host.dataDir, 'plugins', 'test-git-installed', '.git')), false)

  const invalidUrl = await host.url('/api/plugins/install/git', {
    method: 'POST',
    body: { url: 'not-a-git-url' },
  })
  assert.equal(invalidUrl.status, 400)
  assert.equal(((await invalidUrl.json()) as { error: { code: string } }).error.code, 'BAD_GIT_URL')
})

test('plugins from externalPluginDirs are labeled external and are not copied into dataDir', async (t) => {
  const externalRoot = makeTempDir('external-plugin-root-')
  writePlugin(join(externalRoot, 'test-external'), 'test-external')
  const host = await startExampleHost({
    enabledPlugins: null,
    externalPluginDirs: [externalRoot],
  })
  t.after(async () => {
    await host.host.stop()
  })

  const list = (await (await host.url('/api/plugins')).json()) as PluginList
  const external = list.plugins.find((plugin) => plugin.name === 'test-external')
  assert.ok(external)
  assert.equal(external.source, 'external')
  assert.equal(external.active, true)
  assert.equal(external.enabled, true)
  assert.equal(existsSync(join(host.dataDir, 'plugins', 'test-external')), false)
  assert.equal(list.plugins.find((plugin) => plugin.name === 'ui-shell')?.source, 'system')

  // Installing the same plugin name would create a duplicate; reject it.
  const install = await host.url('/api/plugins/install/local', {
    method: 'POST',
    body: { path: join(externalRoot, 'test-external') },
  })
  assert.equal(install.status, 409)
  assert.equal(
    ((await install.json()) as { error: { code: string } }).error.code,
    'PLUGIN_CONFLICT',
  )
})

test('managed host plugins respect the allowlist, persist switches and keep external files', async (t) => {
  const dataDir = makeTempDir('managed-data-')
  const external = makeTempDir('managed-external-')
  const installed = join(dataDir, 'plugins', 'managed')
  writePlugin(installed, 'managed')
  writePlugin(external, 'in-place')
  writePlugin(join(dataDir, 'plugins', 'blocked'), 'blocked')
  const options = {
    dataDir, externalPluginDirs: [external], enabledPlugins: [...BASE_ENABLED, 'managed', 'in-place'],
  }
  let host = await startExampleHost(options)
  t.after(() => host.host.stop())
  const post = (action: string, body: object) =>
    host.url('/api/plugins/' + action, { method: 'POST', body })
  const restart = async () => {
    await host.host.stop()
    host = await startExampleHost(options)
  }
  assert.equal((await post('remove', { name: 'flowx-api' })).status, 403)
  assert.equal((await post('enabled', { name: 'flowx-api', enabled: false })).status, 403)
  assert.equal((await post('enabled', { name: 'blocked', enabled: true })).status, 409)
  assert.equal((await post('enabled', { name: 'managed', enabled: 'false' })).status, 400)
  assert.equal((await post('remove', { name: '../managed' })).status, 404)
  for (const name of ['managed', 'in-place']) {
    const result = await (await post('enabled', { name, enabled: false })).json() as {
      restartRequired: boolean; plugin: PluginInfo
    }
    assert.equal(result.restartRequired, true)
    assert.equal(result.plugin.active, true)
    assert.equal(result.plugin.enabled, false)
  }
  await restart()
  assert.equal(host.host.ctx.get('managedService'), undefined)
  assert.equal(host.host.ctx.get('in_placeService'), undefined)
  assert.equal((await post('enabled', { name: 'managed', enabled: true })).status, 200)
  await restart()
  assert.ok(host.host.ctx.get('managedService'))
  assert.deepEqual(await (await post('remove', { name: 'managed' })).json(), {
    ok: true, restartRequired: true,
  })
  assert.equal((await post('remove', { name: 'in-place' })).status, 200)
  assert.equal(existsSync(installed), false)
  assert.ok(existsSync(join(external, 'plugin.json')))
  await restart()
  const list = await (await host.url('/api/plugins')).json() as PluginList
  assert.ok(!list.plugins.some((p) => ['managed', 'in-place'].includes(p.name)))
  assert.equal(host.host.ctx.get('in_placeService'), undefined)

  const source = makeTempDir('managed-reinstall-')
  writePlugin(source, 'managed')
  assert.equal((await post('install/local', { path: source })).status, 200)
  await restart()
  assert.ok(host.host.ctx.get('managedService'))
})

test('client-only plugin switches and removal update the live client manifest', async (t) => {
  const host = await startExampleHost({ enabledPlugins: null })
  t.after(() => host.host.stop())
  const path = makeTempDir('managed-client-')
  const name = 'managed-client'
  writeFileSync(join(path, 'plugin.json'), JSON.stringify({ name, version: '1', client: './client.js' }))
  writeFileSync(join(path, 'client.js'), 'export function apply() {}')
  const post = async (action: string, body: object) => {
    const res = await host.url('/api/plugins/' + action, { method: 'POST', body })
    assert.equal(res.status, 200)
    assert.equal((await res.json() as { restartRequired: boolean }).restartRequired, false)
  }
  const bundle = async () => (await host.url('/flowx/client/managed-client.js')).status
  await post('install/local', { path })
  assert.equal(await bundle(), 200)
  await post('enabled', { name, enabled: false })
  assert.equal(await bundle(), 404)
  await post('enabled', { name, enabled: true })
  assert.equal(await bundle(), 200)
  await post('remove', { name })
  assert.equal(await bundle(), 404)
  assert.ok(existsSync(join(path, 'client.js')))
  await post('install/local', { path })
  assert.equal(await bundle(), 200)
})

test('preview reads registrations without running the plugin and binds approval to all files', async t => {
  const { host, url, dataDir } = await startExampleHost({ enabledPlugins: null })
  t.after(() => host.stop())
  const path = makeTempDir('review-')
  const marker = join(path, 'executed')
  writeFileSync(join(path, 'plugin.json'), JSON.stringify({
    name: 'review-test', version: '1', entry: 'index.mjs', client: 'client.js', hotReload: true,
    registrations: { nodes: ['demo.dynamic'] },
  }))
  writeFileSync(join(path, 'index.mjs'), `
    import { writeFileSync } from 'node:fs'
    writeFileSync(${JSON.stringify(marker)}, 'executed')
    export const inject = ['server', 'nodes']
    export function apply(ctx) {
      ctx.provide('demo-service', {})
      ctx.nodes.register({ name: 'demo.query', title: 'Demo' })
      ctx.server.route('GET', '/api/demo', () => ({}))
    }
  `)
  writeFileSync(join(path, 'client.js'), "export function apply(ctx) { ctx.shell.registerPage({ id: 'demo' }, () => {}) }")
  const response = await url('/api/plugins/preview/local', { method: 'POST', body: { path } })
  assert.equal(response.status, 200)
  const { plugin, registrations, fingerprint } = await response.json()
  assert.equal(plugin.dir, join(dataDir, 'plugins', 'review-test'))
  assert.equal(plugin.hotReloadable, true)
  assert.deepEqual(registrations.nodes, ['demo.dynamic', 'demo.query'])
  assert.deepEqual(registrations.routes, ['GET /api/demo'])
  assert.deepEqual(registrations.services, ['demo-service'])
  assert.deepEqual(registrations.requires, ['server', 'nodes'])
  assert.deepEqual(registrations.pages, ['demo'])
  writeFileSync(join(path, 'helper.js'), 'export const version = 2')
  const changed = await url('/api/plugins/install/local', { method: 'POST', body: { path, fingerprint } })
  assert.equal(changed.status, 409)
  assert.equal((await changed.json()).error.code, 'PLUGIN_CHANGED')
  assert.equal(existsSync(marker), false)
  assert.equal(existsSync(plugin.dir), false)
})
