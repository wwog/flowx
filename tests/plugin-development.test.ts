import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { probePlugin } from '../packages/host/src/index.ts'
import { makeTempDir, sleep, writeSteps } from './helpers.ts'
import { startExampleHost, type TestHost } from './host-helpers.ts'

const name = 'demo-live'
const code = `
import { value } from './helper.mjs'
export const inject = ['nodes', 'server']
export function apply(ctx, config) {
  const schema = { safeParse(data) { return { success: true, data } } }
  ctx.nodes.register({
    name: 'demo.live', input: schema, output: schema, effect: 'pure',
    execute(input) { return { input, value } },
  })
  ctx.provide('demoValue', { value, option: config.option })
  ctx.server.route('GET', '/demo/live', () => ({value}))
}
`

function writePlugin(dir: string, value: string, source = code, plugin = name) {
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'plugin.json'), JSON.stringify({
    name: plugin, entry: './entry.mjs', client: './client.js', version: value, hotReload: true,
  }))
  writeFileSync(join(dir, 'client.js'), 'export function apply() {} // ' + value)
  writeFileSync(join(dir, 'helper.mjs'), 'export const value = ' + JSON.stringify(value))
  writeFileSync(join(dir, 'entry.mjs'), source)
}

async function post(h: TestHost, route: string, body: object, status = 200) {
  const response = await h.url('/api/plugins/' + route, { method: 'POST', body })
  const data = await response.json()
  assert.equal(response.status, status, JSON.stringify(data))
  return data
}

async function verify(h: TestHost, value: string) {
  assert.deepEqual(await (await h.url('/demo/live')).json(), { value })
  assert.deepEqual(h.host.ctx.get('demoValue'), { value, option: 42 })
  assert.equal(h.host.ctx.nodes.entries().filter(e => e.plugin === name).length, 1)
  const client = await h.url('/flowx/client/' + name + '.js')
  assert.ok((await client.text()).endsWith('// ' + value))
  assert.equal(h.host.manifests.find(m => m.name === name)?.version, value)
}

test('plugin CLI checks without executing, tests a node with real registration, and isolates failures', async () => {
  const dir = makeTempDir()
  writePlugin(dir, 'one')
  const cli = ['packages/host/src/cli.ts', 'plugin']
  const run = (...args: string[]) => JSON.parse(execFileSync(process.execPath, [...cli, ...args], { encoding: 'utf8' }))
  const report = run('test', dir, '--node', 'demo.live', '--input', '{"a":2}')
  assert.deepEqual(report.nodes, ['demo.live'])
  assert.deepEqual(report.services, ['demoValue'])
  assert.deepEqual(report.routes, ['GET /demo/live'])
  assert.deepEqual(report.output, { value: 'one', input: { a: 2 } })
  writePlugin(dir, 'broken', 'process.exit(0)')
  assert.equal(run('check', dir).ok, true)
  assert.equal((await probePlugin(dir, 'test')).ok, false)
  writePlugin(dir, 'broken', 'export function apply( {')
  assert.equal(spawnSync(process.execPath, [...cli, 'check', dir]).status, 1)
  writePlugin(dir, 'broken', 'export function apply() { while (true) {} }')
  const timeout = await probePlugin(dir, 'test', { timeoutMs: 800 })
  assert.equal(timeout.ok, false)
  assert.match(timeout.error!, /timeout/i)
  writePlugin(dir, 'broken', 'export function apply(ctx) { ctx.effect(() => () => { throw Error("bad cleanup") }) }')
  assert.equal((await probePlugin(dir, 'test')).phase, 'cleanup')
})

const config = { enabledPlugins: null, plugins: { [name]: { option: 42 } } }

test('mixed host updates keep one live fiber, preserve the old revision on failure and survive restart', async t => {
  const workflowDir = makeTempDir()
  writeSteps(workflowDir, 'demo', ['demo.live', { text: 'hello' }])
  let h = await startExampleHost({ ...config, workflowDir })
  t.after(() => h.host.stop())
  const execute = async (value: string) => {
    const { runId } = await h.host.ctx.workflows.start('demo')
    await h.host.ctx.workflows.waitForIdle()
    const run = await h.host.ctx.workflows.get(runId)
    assert.deepEqual(run?.output, { input: { text: 'hello' }, value })
  }
  const dir = makeTempDir()
  const installed = join(h.dataDir, 'plugins', name)
  const install = (status = 200) => post(h, 'install/local', { path: dir }, status)
  writePlugin(dir, 'one')
  const result = await install()
  assert.equal(result.hotReloaded, true)
  assert.equal(result.restartRequired, false)
  assert.equal(result.plugin.active, true)
  await verify(h, 'one')
  await execute('one')
  writePlugin(dir, 'two')
  await install()
  await verify(h, 'two')
  // Fails only against the real server, after registering a node and service.
  writePlugin(dir, 'broken', code.replace('/demo/live', '/api/plugins'))
  await install(500)
  await verify(h, 'two')
  await execute('two')
  writePlugin(dir, 'broken', 'export function apply(){throw Error("no")}')
  assert.equal((await install(400)).error.code, 'PLUGIN_TEST_FAILED')
  await verify(h, 'two')
  assert.equal(JSON.parse(readFileSync(join(installed, 'plugin.json'), 'utf8')).version, 'two')
  assert.equal(readdirSync(h.dataDir).filter(n => n.startsWith('.plugin-revision-')).length, 1)
  await h.host.stop()
  assert.equal(readdirSync(h.dataDir).filter(n => n.startsWith('.plugin-revision-')).length, 0)
  h = await startExampleHost({ ...config, workflowDir, dataDir: h.dataDir })
  await verify(h, 'two')
  writePlugin(installed, 'three')
  await verify(h, 'two')
  await post(h, 'reload', { name })
  await verify(h, 'three')
  await execute('three')
  const disabled = await post(h, 'enabled', { name, enabled: false })
  assert.equal(disabled.restartRequired, false)
  assert.equal(h.host.ctx.get('demoValue'), undefined)
  assert.equal(h.host.ctx.nodes.get('demo.live'), undefined)
  assert.equal((await h.url('/demo/live')).status, 404)
  assert.equal((await h.url('/flowx/client/' + name + '.js')).status, 404)
  await post(h, 'enabled', { name, enabled: true })
  await verify(h, 'three')
  assert.equal((await post(h, 'remove', { name })).restartRequired, false)
  assert.equal(existsSync(installed), false)
  assert.equal(h.host.ctx.get('demoValue'), undefined)
})

test('live changes respect dependents, unfinished runs, in-flight HTTP handlers and concurrent changes', async t => {
  const dir = makeTempDir()
  writePlugin(dir, 'one')
  const h = await startExampleHost({ ...config, externalPluginDirs: [dir] })
  t.after(() => h.host.stop())
  const dependent = h.host.ctx.plugin({ name: 'consumer', inject: ['demoValue'], apply() {} })
  await post(h, 'remove', { name }, 409)
  dependent.dispose()
  h.host.ctx.runStore.append('waiting', [
    { type: 'run/created', data: { input: null, definitionId: 'wait', revision: 'test' } },
    { type: 'step/started', data: { callIndex: 0, node: 'demo.live', attempt: 1, inputHash: 'test' } },
    { type: 'step/waiting', data: { callIndex: 0, attempt: 1, waitId: 'wait-id', payload: null } },
  ])
  assert.equal((await post(h, 'enabled', { name, enabled: false }, 409)).error.code, 'PLUGIN_BUSY')
  await verify(h, 'one')
  await h.host.ctx.workflows.cancel('waiting')
  const gate = join(dir, 'release')
  const entered = join(dir, 'entered')
  writePlugin(dir, 'two', "import {existsSync, writeFileSync} from 'node:fs'\n" + code.replace('() => ({value})',
    `async () => {writeFileSync(${JSON.stringify(entered)}, '1')
      while (!existsSync(${JSON.stringify(gate)})) await new Promise(r => setTimeout(r, 10))
      return {value}}`))
  const results = await Promise.all([1, 2].map(() => h.url('/api/plugins/reload', { method: 'POST', body: { name } })))
  assert.deepEqual(results.map(r => r.status).sort(), [200, 409])
  const pending = h.url('/demo/live')
  try {
    for (let i = 0; i < 100 && !existsSync(entered); i++) await sleep(10)
    assert.ok(existsSync(entered))
    await post(h, 'remove', { name }, 409)
  } finally {
    writeFileSync(gate, '')
    await pending
  }
  await verify(h, 'two')
  await post(h, 'remove', { name })
  assert.ok(existsSync(join(dir, 'plugin.json')))
})

test('one manual Agent turn checks, tests, installs and reloads with single-use approvals', async t => {
  const h = await startExampleHost(config)
  t.after(() => h.host.stop())
  const dir = join(h.dataDir, 'plugin-dev', name)
  writePlugin(dir, 'one')
  const ctx = h.host.ctx
  const project = (await (await h.url('/api/agent')).json()).projects[0].id
  const send = async (path: string, body: object) => {
    const res = await h.url('/api/agent' + path, { method: 'POST', body, headers: { 'x-flowx-agent': '1' } })
    assert.equal(res.status, 200, await res.clone().text())
    return res.json()
  }
  let turns = 0
  let installed = false
  ctx.plugin({
    name: 'test-developer', inject: ['agents'],
    apply(api) {
      api.agents.register({
        name: 'test', id: 'test', supportsMcp: true, modes: [{ id: 'ask', name: 'ask' }, { id: 'read-only', name: 'read' }],
        async models() { return [] },
        async run(prompt) {
          turns++
          const { url, headers } = prompt.mcp!
          const call = async (method: string, params = {}) => {
            const response = await fetch(url, {
              method: 'POST', headers: { ...headers, 'content-type': 'application/json' },
              body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
            })
            return (await response.json()).result
          }
          const { tools } = await call('tools/list')
          const plugins = tools.filter((tool: any) => tool.name.startsWith('flowx_plugin_'))
          if (turns < 3) {
            assert.equal(plugins.length, 0)
            return
          }
          assert.equal(plugins.length, 4)
          assert.equal(plugins.filter((tool: any) => tool.annotations.readOnlyHint).length, 1)
          const invoke = (action: string, args: object = { name }) =>
            call('tools/call', { name: 'flowx_plugin_' + action, arguments: args })
          assert.ok((await invoke('test', { name: '../plugins' })).isError)
          assert.equal((await invoke('check')).isError, false)
          const test = await invoke('test', { name, node: 'demo.live', input: 7 })
          assert.deepEqual(JSON.parse(test.content[0].text).output, { value: 'one', input: 7 })
          assert.equal((await invoke('install')).isError, true)
          assert.equal(ctx.get('demoValue'), undefined)
          assert.equal((await invoke('install')).isError, false)
          await verify(h, 'one')
          writePlugin(dir, 'two')
          assert.equal((await invoke('reload')).isError, false)
          await verify(h, 'two')
          installed = true
        },
      })
    },
  })
  let replies = 0
  for (const [text, mode] of [['hello', 'ask'], ['/创建插件 test', 'read-only'], ['/创建插件 test', 'ask']]) {
    const { chat } = await send('/turns', { project, provider: 'test', text, mode })
    const end = Date.now() + 8000
    while (true) {
      const path = '/chats/' + chat
      const state = await (await h.url('/api/agent' + path)).json()
      if (state.turns[0].status !== 'running') {
        assert.equal(state.turns[0].status, 'completed', state.turns[0].error)
        break
      }
      assert.ok(Date.now() < end, 'Agent turn timed out')
      if (state.requests.length) {
        const question = state.requests[0]
        assert.equal(question.sessionHint, undefined)
        assert.ok(question.detail.includes(dir))
        replies++
        if (replies === 3) writePlugin(dir, 'edited-after-approval-request')
        await send(path + '/reply', { request: question.id, accept: replies !== 2 })
      }
      await sleep(10)
    }
  }
  assert.equal(installed, true)
  assert.equal(replies, 4)
})

test('startup recovers an interrupted replacement and reports a faulty opt-in plugin without loading its client', async t => {
  const dataDir = makeTempDir()
  writePlugin(join(dataDir, '.plugin-replacing'), 'one')
  const bad = join(dataDir, 'plugins', 'bad-start')
  writePlugin(bad, 'broken', 'export function apply() { setInterval(() => {}, 5000) }', 'bad-start')
  const h = await startExampleHost({ ...config, dataDir })
  t.after(() => h.host.stop())
  await verify(h, 'one')
  assert.ok(!existsSync(join(dataDir, '.plugin-replacing')))
  const plugins = (await (await h.url('/api/plugins')).json()).plugins
  const failed = plugins.find((p: any) => p.name === 'bad-start')
  assert.equal(failed.active, false)
  assert.match(failed.loadError, /Timeout/)
  assert.equal((await h.url('/flowx/client/bad-start.js')).status, 404)
  writePlugin(bad, 'fixed', 'export function apply(ctx) {ctx.provide("fixed", true)}', 'bad-start')
  await post(h, 'reload', { name: 'bad-start' })
  assert.equal(h.host.ctx.get('fixed'), true)
})

test('cancelling a probe stops it and a rejected hot contract cannot overwrite a working plugin', async t => {
  const h = await startExampleHost(config)
  t.after(() => h.host.stop())
  const dir = makeTempDir()
  writePlugin(dir, 'one')
  await post(h, 'install/local', { path: dir })
  writePlugin(dir, 'faulty', 'export const inject = ["agents"]; export function apply() {}')
  await post(h, 'install/local', { path: dir }, 400)
  writePlugin(dir, 'faulty', 'export function apply() { while(true) {} }')
  const abort = new AbortController()
  const pending = probePlugin(dir, 'test', { signal: abort.signal })
  await sleep(250)
  abort.abort()
  assert.match((await pending).error!, /abort/i)
  await verify(h, 'one')
})
