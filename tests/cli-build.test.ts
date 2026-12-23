import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdirSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import test from 'node:test'
import manifest from '../package.json' with { type: 'json' }
import { assembleCli } from '../scripts/build-cli.ts'
import { nativeDir, nativeFile } from '../scripts/build-tmm.ts'
import { makeTempDir, sleep, writeSteps } from './helpers.ts'

const archive = process.env.FLOWX_CLI_ARCHIVE

test('macOS CLI runs the workbench, probes and JS workers with the bundled runtime', {
  skip: !archive && (process.platform !== 'darwin' || !existsSync(join(nativeDir, nativeFile))),
  timeout: 30000,
}, async t => {
  const dir = makeTempDir('cli-build-')
  const bundle = join(dir, 'Flowx CLI')
  if (archive) {
    execFileSync('tar', ['-xzf', archive, '-C', dir])
    renameSync(join(dir, 'cli'), bundle)
  } else {
    await assembleCli(bundle)
  }
  const cli = join(bundle, 'flowx')
  const options = { cwd: dir, env: { PATH: '/usr/bin:/bin', FLOWX_APP_DATA_DIR: join(dir, 'User Data') } }
  assert.equal(execFileSync(cli, ['--version'], { ...options, encoding: 'utf8' }).trim(), 'flowx ' + manifest.version)
  assert.ok(existsSync(join(bundle, nativeDir, nativeFile)))
  assert.ok(!existsSync(join(bundle, 'plugins/flowx-apps/oauth-clients.json')))
  assert.ok(!existsSync(join(bundle, 'data')))
  const plugin = join(dir, 'probe')
  mkdirSync(plugin)
  writeFileSync(join(plugin, 'plugin.json'), JSON.stringify({
    name: 'probe', version: '1', entry: './index.mjs', client: './client.js',
  }))
  writeFileSync(join(plugin, 'index.mjs'), 'export function apply() {}')
  writeFileSync(join(plugin, 'client.js'), 'export function apply() {}')
  const probe = execFileSync(cli, ['plugin', 'test', plugin], { ...options, encoding: 'utf8' })
  assert.equal(JSON.parse(probe).phase, 'tested')

  const home = join(dir, 'home')
  execFileSync(cli, ['start', '--managed'], {
    cwd: dir, env: { PATH: options.env.PATH, HOME: home }, input: '', timeout: 10000,
  })
  assert.ok(existsSync(join(home, 'Library/Application Support/Flowx-App/data/flowx.db')))
  const data = join(options.env.FLOWX_APP_DATA_DIR, 'data')
  mkdirSync(join(data, 'workflows'), { recursive: true })
  writeSteps(join(data, 'workflows'), 'run', ['js', { code: 'return { value: 42 }' }])
  async function start() {
    const child = spawn(cli, ['start', '--managed'], options)
    const done = once(child, 'exit')
    t.after(() => { if (child.exitCode === null) child.kill() })
    let log = ''
    child.stderr.on('data', chunk => { log += chunk })
    const lines = createInterface({ input: child.stdout })
    for await (const line of lines) {
      if (!line.startsWith('FLOWX_READY ')) continue
      const url = line.slice('FLOWX_READY '.length)
      assert.match(url, /^http:\/\/127\.0\.0\.1:\d+$/)
      return { url, async stop() {
        child.stdin.end()
        assert.deepEqual(await done, [0, null], log)
      } }
    }
    throw new Error('Missing readiness message: ' + log)
  }
  const first = await start()
  for (const path of ['/', '/flowx/client-kernel.js', '/flowx/vendor/react.js', '/flowx/client/ui-shell.js']) {
    const response = await fetch(first.url + path)
    assert.equal(response.status, 200, path)
    assert.ok((await response.text()).length)
  }
  const { runId } = await (await fetch(first.url + '/api/runs', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ definitionId: 'run' }),
  })).json()
  const get = async (url: string) => (await (await fetch(url + '/api/runs/' + runId)).json()).run
  for (let i = 0; i < 100 && (await get(first.url)).status === 'running'; i++) await sleep(20)
  assert.deepEqual((await get(first.url)).output, { value: 42 })
  await first.stop()
  const second = await start()
  assert.equal(second.url, first.url)
  assert.equal((await get(second.url)).status, 'completed')
  await second.stop()
  assert.equal(existsSync(join(bundle, 'data')), false)
})
