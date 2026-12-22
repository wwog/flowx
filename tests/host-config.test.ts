import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { loadHostConfig, startHost } from '../packages/host/src/index.ts'
import { makeTempDir } from './helpers.ts'

test('the same config uses project data in development and app data in a distribution', () => {
  const dir = makeTempDir()
  const configPath = join(dir, 'flowx.config.json')
  mkdirSync(join(dir, 'workflows'))
  writeFileSync(configPath, '{}')
  const dev = loadHostConfig(configPath)
  assert.equal(dev.dataDir, join(dir, 'data'))
  const app = join(makeTempDir(), 'Library/Application Support/FLOWX')
  const packaged = loadHostConfig(configPath, app)
  assert.equal(packaged.dataDir, join(app, 'data'))
  assert.equal(packaged.workflowsDir, dev.workflowsDir)
  assert.deepEqual(packaged.pluginDirs, dev.pluginDirs)
})

test('CLI uses the application data directory supplied by its launcher', () => {
  const dir = makeTempDir()
  const app = join(dir, 'Application Support/FLOWX')
  mkdirSync(join(dir, 'workflows'))
  writeFileSync(join(dir, 'flowx.config.json'), JSON.stringify({ pluginDirs: [] }))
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
  mkdirSync(join(dir, 'workflows'))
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
  mkdirSync(join(dir, 'workflows'))
  writeFileSync(path, JSON.stringify({
    dataDir: 'custom/data',
    pluginDirs: [join(process.cwd(), 'plugins')],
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
