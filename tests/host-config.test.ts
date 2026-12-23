import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { loadHostConfig, startHost } from '../packages/host/src/index.ts'
import { makeTempDir } from './helpers.ts'

test('the same config uses project data in development and app data in a distribution', () => {
  const dir = makeTempDir()
  const configPath = join(dir, 'flowx.config.json')
  writeFileSync(configPath, '{}')
  const dev = loadHostConfig(configPath)
  assert.equal(dev.dataDir, join(dir, 'data'))
  const app = join(makeTempDir(), 'Library/Application Support/FLOWX')
  const packaged = loadHostConfig(configPath, app)
  assert.equal(packaged.dataDir, join(app, 'data'))
  assert.equal(dev.workflowsDir, join(dev.dataDir, 'workflows'))
  assert.equal(packaged.workflowsDir, join(app, 'data/workflows'))
  assert.equal(packaged.systemPluginDir, join(dir, 'plugins'))
})

test('CLI uses the application data directory supplied by its launcher', () => {
  const dir = makeTempDir()
  const app = join(dir, 'Application Support/FLOWX')
  mkdirSync(join(dir, 'plugins'))
  writeFileSync(join(dir, 'flowx.config.json'), '{}')
  const output = execFileSync(process.execPath, [join(process.cwd(), 'packages/host/src/cli.ts')], {
    cwd: dir, encoding: 'utf8', timeout: 5000, env: { ...process.env, FLOWX_APP_DATA_DIR: app },
  })
  assert.ok(output.includes(join(app, 'data')))
  assert.ok(existsSync(join(app, 'data/plugins')))
  assert.equal(existsSync(join(dir, 'data')), false)
})

test('app data uses a relative dataDir and keeps absolute development paths working', () => {
  const dir = makeTempDir()
  const path = join(dir, 'flowx.config.json')
  const app = join(dir, 'app')
  writeFileSync(path, '{}')
  assert.equal(loadHostConfig(path).dataDir, join(dir, 'data'))
  assert.equal(loadHostConfig(path, app).dataDir, join(app, 'data'))
  assert.throws(() => loadHostConfig(path, 'relative'), /appDataDir/)
  for (const dataDir of ['../outside', '~/other', join(dir, 'absolute')]) {
    writeFileSync(path, JSON.stringify({ dataDir }))
    assert.throws(() => loadHostConfig(path, app), /dataDir/)
  }
  assert.equal(loadHostConfig(path).dataDir, join(dir, 'absolute'))
})

test('distributed host keeps installed plugins and the initial Agent project separate', async t => {
  const dir = makeTempDir()
  const path = join(dir, 'flowx.config.json')
  const app = join(dir, 'Application Support/FLOWX')
  symlinkSync(join(process.cwd(), 'plugins'), join(dir, 'plugins'), 'dir')
  writeFileSync(path, JSON.stringify({
    dataDir: 'custom/data',
    enabledPlugins: ['flowx-server', 'flowx-agent'],
    listen: { port: 0 },
  }))
  const host = await startHost(loadHostConfig(path, app))
  t.after(() => host.stop())
  const data = join(app, 'custom/data')
  const { projects } = await (await fetch(host.url + '/api/agent')).json()
  assert.equal(projects[0].cwd, realpathSync(join(data, 'plugin-dev')))
  assert.ok(existsSync(join(data, 'plugins')))
  assert.ok(existsSync(join(data, 'flowx.db')))
  assert.equal(existsSync(join(dir, 'custom')), false)
})

test('only the data directory owns workflow files, including after restart', async t => {
  const dir = makeTempDir()
  const config = join(dir, 'flowx.config.json')
  const elsewhere = join(dir, 'elsewhere')
  symlinkSync(join(process.cwd(), 'plugins'), join(dir, 'plugins'), 'dir')
  writeFileSync(config, JSON.stringify({
    dataDir: 'state', workflowsDir: elsewhere, pluginDirs: [elsewhere],
    plugins: { 'flowx-definitions': { workflowDir: elsewhere } },
    enabledPlugins: ['flowx-definitions'],
  }))
  const host = await startHost(config)
  const record = host.ctx.definitions.saveGraph({ id: 'saved', nodes: [], edges: [] })
  const file = join(dir, 'state/workflows/saved.flowx.json')
  assert.equal(record.sourcePath, file)
  assert.ok(existsSync(file))
  assert.equal(existsSync(elsewhere), false)
  await host.stop()
  const restarted = await startHost(config)
  t.after(() => restarted.stop())
  assert.equal(restarted.ctx.definitions.get('saved')?.revision, record.revision)
})

test('desktop development runs the source CLI on loopback and reports its isolated data directory', () => {
  const dir = makeTempDir('desktop-dev-')
  const app = join(dir, 'Application Support', 'dev')
  symlinkSync(join(process.cwd(), 'plugins'), join(dir, 'plugins'), 'dir')
  writeFileSync(join(dir, 'flowx.config.json'), JSON.stringify({
    enabledPlugins: ['flowx-server'],
  }))
  const cli = join(process.cwd(), 'packages/host/src/cli.ts')
  const output = execFileSync(process.execPath, [cli, 'start', '--managed', 'flowx.config.json'], {
    cwd: dir, encoding: 'utf8', input: '', timeout: 10000,
    env: { ...process.env, FLOWX_APP_DATA_DIR: app, FLOWX_DESKTOP_DEV: '1' },
  })
  const ready = output.match(/^FLOWX_READY (http:\/\/127\.0\.0\.1:\d+)$/m)
  assert.ok(ready, output)
  assert.ok(output.includes(`flowx dev: ${ready[1]}`))
  assert.ok(output.includes(join(app, 'data')))
  assert.ok(existsSync(join(app, 'data/managed-port')))
  assert.equal(existsSync(join(dir, 'data')), false)
})
