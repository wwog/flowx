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
  hasTypes: boolean
  hotReloadable: boolean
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
  const response = await host.url('/api/plugins/install/local', {
    method: 'POST',
    body: { files },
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
  const response = await host.url('/api/plugins/install/git', {
    method: 'POST',
    body: { url: pathToFileURL(repo).href, ref: 'main' },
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
