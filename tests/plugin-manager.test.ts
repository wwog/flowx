import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { Kernel } from '../packages/kernel/src/index.ts'
import { platformError, readPluginManifest } from '../packages/host/src/index.ts'
import type { InstallResult, PluginInfo as ManifestInfo } from '../packages/plugin-manager/src/index.ts'
import { expectFields } from './assertions.ts'
import { BASE_ENABLED, expectJson, expectStatus, hostFor, startExampleHost } from './host-helpers.ts'
import { makeTempDir } from './helpers.ts'

type PluginInfo = ManifestInfo & { host?: ReturnType<Kernel['pluginServices']>[number] }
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

test('platforms pair an OS with its architecture, or allow every build of that OS', () => {
  const dir = makeTempDir()
  const read = (platforms?: unknown) => {
    writeFileSync(join(dir, 'plugin.json'), JSON.stringify({ name: 'portable', version: '1', entry: 'index.js', platforms }))
    return readPluginManifest(dir).platforms
  }
  assert.equal(platformError(read(), 'freebsd', 'x64'), undefined)
  const targets = read(['macos-arm64', 'windows-x64', 'linux'])
  for (const [os, arch] of [['darwin', 'arm64'], ['win32', 'x64'], ['linux', 'arm64'], ['linux', 'x64']]) {
    assert.equal(platformError(targets, os, arch), undefined)
  }
  assert.match(platformError(targets, 'darwin', 'x64')!, /macos-x64.*macos-arm64/)
  assert.match(platformError(targets, 'win32', 'arm64')!, /windows-arm64/)
  for (const invalid of [null, [], {}, 'linux', ['macos', 'macos'], ['win32'], ['linux-xx'], [1]]) {
    assert.throws(() => read(invalid), /platforms/)
  }
})

test('unsupported plugins stay inactive on startup and cannot be previewed, installed, enabled or reloaded', async t => {
  const name = 'foreign-plugin'
  const platforms = [process.platform === 'darwin' ? 'windows' : 'macos']
  const dir = makeTempDir()
  writePlugin(dir, name)
  writeFileSync(join(dir, 'plugin.json'), JSON.stringify({ name, version: '1', entry: 'index.ts', client: 'client.js', platforms }))
  writeFileSync(join(dir, 'index.ts'), 'throw new Error("unsupported host executed")')
  writeFileSync(join(dir, 'client.js'), 'export function apply() {}')
  const host = await hostFor(t, { enabledPlugins: [...BASE_ENABLED, name], externalPluginDirs: [dir] })
  const plugin = (await host.json('/api/plugins') as PluginList).plugins.find(p => p.name === name)!
  assert.deepEqual(plugin.platforms, platforms)
  expectFields(plugin, { enabled: false, active: false })
  assert.match(plugin.platformError!, /当前主机/)
  await expectStatus(host.url('/flowx/client/' + name + '.js'), 404)
  for (const action of ['enabled', 'reload', 'preview/local', 'install/local']) {
    const response = await host.url('/api/plugins/' + action, { method: 'POST', body: { name, enabled: true, path: dir } })
    assert.equal(response.status, 409, action)
    assert.equal((await response.json()).error.code, 'UNSUPPORTED_PLATFORM')
  }
  assert.equal(existsSync(join(host.dataDir, 'plugins', name)), false)
})

test('plugin catalog lists system plugins and installs local plugins into the data directory', async (t) => {
  const host = await hostFor(t)
  const initial = (await host.json('/api/plugins')) as PluginList
  assert.equal(initial.installedDir, join(host.dataDir, 'plugins'))
  assert.ok(existsSync(initial.installedDir))
  const systemApi = initial.plugins.find((plugin) => plugin.name === 'flowx-api')
  assert.ok(systemApi)
  expectFields(systemApi, { source: 'system', active: true, enabled: true, hotReloadable: false })
  assert.equal(systemApi.hostEntry, join('src', 'index.ts'))
  assert.ok(systemApi.host?.requires.includes('server'))
  const server = initial.plugins.find(plugin => plugin.name === 'flowx-server')!
  assert.ok(server.host)
  assert.ok(server.host.provides.includes('server'))
  assert.ok(server.host.dependents.includes('flowx-api'))
  assert.deepEqual(Object.keys(server.host).sort(), ['dependents', 'name', 'provides', 'requires', 'state'])
  assert.equal(initial.plugins.find((plugin) => plugin.name === 'ui-shell')?.hotReloadable, true)
  const manager = initial.plugins.find(plugin => plugin.name === 'flowx-plugins')
  assert.ok(manager?.active)
  assert.equal(manager.hostEntry, join('src', 'index.ts'))
  expectFields(manager, { clientEntry: 'client.js', hotReloadable: false })
  assert.equal(initial.plugins.some((plugin) => plugin.source === 'installed'), false)

  const sourceDir = makeTempDir('plugin-source-')
  writePlugin(sourceDir, 'test-installed')
  const installResponse = await host.url('/api/plugins/install/local', {
    method: 'POST',
    body: { path: sourceDir },
  })
  assert.equal(installResponse.status, 200, await installResponse.clone().text())
  const installBody = await installResponse.json() as InstallResult
  expectFields(installBody, { ok: true, restartRequired: true, hotReloaded: false })
  expectFields(installBody.plugin, { name: 'test-installed', source: 'installed', active: false, enabled: false })
  assert.equal(installBody.plugin.dir, join(host.dataDir, 'plugins', 'test-installed'))
  assert.equal(
    readFileSync(join(host.dataDir, 'plugins', 'test-installed', 'plugin.json'), 'utf8'),
    readFileSync(join(sourceDir, 'plugin.json'), 'utf8'),
  )

  const afterInstall = (await host.json('/api/plugins')) as PluginList
  const installed = afterInstall.plugins.find((plugin) => plugin.name === 'test-installed')
  assert.ok(installed)
  expectFields(installed, { source: 'installed', active: false, host: undefined, hasHostEntry: true })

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
  await host.stop()
  const restarted = await hostFor(t, {
    dataDir: host.dataDir,
    enabledPlugins: [...BASE_ENABLED, 'test-installed'],
  })
  assert.ok(restarted.manifests.some((manifest) => manifest.name === 'test-installed'))
  assert.deepEqual(restarted.ctx.get('test_installedService'), { ok: true })
  const afterRestart = (await restarted.json('/api/plugins')) as PluginList
  const active = afterRestart.plugins.find((plugin) => plugin.name === 'test-installed')
  assert.ok(active)
  expectFields(active, { active: true, enabled: true, source: 'installed' })
  assert.deepEqual(active.host?.provides, ['test_installedService'])
})

test('plugin manager accepts browser folder uploads and strips the selected folder name', async (t) => {
  const host = await hostFor(t)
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
  expectFields(body.plugin, { name: 'test-uploaded', hasClient: true })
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

test('browser plugin preview accepts 32 MiB of decoded files and rejects one extra byte', async t => {
  const host = await hostFor(t)
  const manifest = Buffer.from(JSON.stringify({ name: 'large-plugin', version: '1.0.0', client: './client.js' }))
  const script = Buffer.from('export function apply() {}')
  const files = [
    { path: 'plugin.json', contentBase64: manifest.toString('base64') },
    { path: 'client.js', contentBase64: script.toString('base64') },
    { path: 'asset.bin', contentBase64: Buffer.alloc(32 * 1024 * 1024 - manifest.length - script.length).toString('base64') },
  ]
  const preview = () => host.url('/api/plugins/preview/local', { method: 'POST', body: { files } })
  const accepted = await preview()
  assert.equal(accepted.status, 200, await accepted.text())
  files.push({ path: 'extra', contentBase64: 'AA==' })
  assert.equal((await expectJson(preview(), 413)).error.message, 'plugin upload is too large')
})

test('plugin manager installs a plugin from a git repository', async (t) => {
  if (spawnSync('git', ['--version']).status !== 0) {
    t.skip('git is not installed')
    return
  }
  const host = await hostFor(t)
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
  const host = await hostFor(t, {
    enabledPlugins: null,
    externalPluginDirs: [externalRoot],
  })

  const list = (await host.json('/api/plugins')) as PluginList
  const external = list.plugins.find((plugin) => plugin.name === 'test-external')
  assert.ok(external)
  expectFields(external, { source: 'external', active: true, enabled: true })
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
  t.after(() => host.stop())
  const post = (action: string, body: object) =>
    host.url('/api/plugins/' + action, { method: 'POST', body })
  const restart = async () => {
    await host.stop()
    host = await startExampleHost(options)
  }
  await expectStatus(post('remove', { name: 'flowx-api' }), 403)
  await expectStatus(post('enabled', { name: 'flowx-api', enabled: false }), 403)
  await expectStatus(post('enabled', { name: 'blocked', enabled: true }), 409)
  await expectStatus(post('enabled', { name: 'managed', enabled: 'false' }), 400)
  await expectStatus(post('remove', { name: '../managed' }), 404)
  for (const name of ['managed', 'in-place']) {
    const result = await (await post('enabled', { name, enabled: false })).json() as {
      restartRequired: boolean; plugin: PluginInfo
    }
    assert.equal(result.restartRequired, true)
    expectFields(result.plugin, { active: true, enabled: false })
  }
  await restart()
  assert.equal(host.ctx.get('managedService'), undefined)
  assert.equal(host.ctx.get('in_placeService'), undefined)
  await expectStatus(post('enabled', { name: 'managed', enabled: true }), 200)
  await restart()
  assert.ok(host.ctx.get('managedService'))
  assert.deepEqual(await (await post('remove', { name: 'managed' })).json(), {
    ok: true, restartRequired: true,
  })
  await expectStatus(post('remove', { name: 'in-place' }), 200)
  assert.equal(existsSync(installed), false)
  assert.ok(existsSync(join(external, 'plugin.json')))
  await restart()
  const list = await host.json('/api/plugins') as PluginList
  assert.ok(!list.plugins.some((p) => ['managed', 'in-place'].includes(p.name)))
  assert.equal(host.ctx.get('in_placeService'), undefined)

  const source = makeTempDir('managed-reinstall-')
  writePlugin(source, 'managed')
  await expectStatus(post('install/local', { path: source }), 200)
  await restart()
  assert.ok(host.ctx.get('managedService'))
})

test('client-only plugin switches and removal update the live client manifest', async (t) => {
  const host = await hostFor(t, { enabledPlugins: null })
  let changes = 0
  host.ctx.on('flowx/plugins-changed', () => changes++)
  const path = makeTempDir('managed-client-')
  const name = 'managed-client'
  writeFileSync(join(path, 'plugin.json'), JSON.stringify({ name, version: '1', client: './client.js' }))
  writeFileSync(join(path, 'client.js'), 'export function apply() {}')
  const post = async (action: string, body: object) => {
    assert.equal((await host.json('/api/plugins/' + action, { method: 'POST', body }) as { restartRequired: boolean }).restartRequired, false)
  }
  const bundle = async () => {
    const { status } = await host.url('/flowx/client/managed-client.js')
    assert.equal(host.manifests.some(plugin => plugin.name === name), status === 200)
    return status
  }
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
  assert.equal(changes, 5)
})

test('preview reads registrations without running the plugin and binds approval to all files', async t => {
  const { url, dataDir } = await hostFor(t, { enabledPlugins: null })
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
  const { plugin, registrations, fingerprint } = await expectJson(url('/api/plugins/preview/local', { method: 'POST', body: { path } }))
  assert.equal(plugin.dir, join(dataDir, 'plugins', 'review-test'))
  assert.equal(plugin.hotReloadable, true)
  assert.deepEqual(registrations.nodes, ['demo.dynamic', 'demo.query'])
  assert.deepEqual(registrations.routes, ['GET /api/demo'])
  assert.deepEqual(registrations.services, ['demo-service'])
  assert.deepEqual(registrations.requires, ['server', 'nodes'])
  assert.deepEqual(registrations.pages, ['demo'])
  writeFileSync(join(path, 'helper.js'), 'export const version = 2')
  assert.equal((await expectJson(url('/api/plugins/install/local', { method: 'POST', body: { path, fingerprint } }), 409)).error.code, 'PLUGIN_CHANGED')
  assert.equal(existsSync(marker), false)
  assert.equal(existsSync(plugin.dir), false)
})
