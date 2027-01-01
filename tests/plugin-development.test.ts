import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { probePlugin } from '../packages/host/src/index.ts'
import { makeTempDir, sleep, writeGraph, writeSteps } from './helpers.ts'
import { BASE_ENABLED, hostFor, startExampleHost, type TestHost } from './host-helpers.ts'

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

test('ordinary tunnel plugins can register during preflight without opening a live pairing endpoint', async () => {
  const dir = makeTempDir()
  writeFileSync(join(dir, 'plugin.json'), JSON.stringify({ name: 'test-tunnel', entry: './entry.mjs', version: '1' }))
  const source = "export const inject = ['deviceLink']; export function apply(ctx) { ctx.deviceLink.status() }"
  writeFileSync(join(dir, 'entry.mjs'), source)
  assert.equal((await probePlugin(dir, 'test')).ok, true)
  writeFileSync(join(dir, 'entry.mjs'), source.replace('status()', "openTunnel(ctx, 'https://example.test')"))
  assert.equal((await probePlugin(dir, 'test')).ok, false)
})

const config = { enabledPlugins: null, plugins: { [name]: { option: 42 } } }

test('hot plugins share host schemas and HTTP errors but keep separate durable JSON storage', async t => {
  let h = await startExampleHost(config)
  t.after(() => h.host.stop())
  for (const id of ['alpha', 'beta']) {
    const dir = makeTempDir()
    writePlugin(dir, '1', `
      export const inject = ['nodes', 'server']
      export function apply({ nodes, storage, server }) {
        const schema = nodes.z.object({ value: nodes.z.number() })
        nodes.register({
          name: 'demo.${id}', input: schema, output: schema, effect: 'pure', execute: data => data,
        })
        server.route('POST', '/demo/${id}', ({ body }) => {
          if (!schema.safeParse(body).success) throw new server.HttpError(400, 'BAD_VALUE', 'invalid value')
          storage.set('data', body)
          return storage.get('data')
        })
        server.route('GET', '/demo/${id}', () => storage.get('data') ?? {})
        server.route('DELETE', '/demo/${id}', () => { storage.delete('data'); return {} })
      }
    `, 'demo-' + id)
    assert.equal((await post(h, 'install/local', { path: dir })).hotReloaded, true)
    const path = '/demo/' + id
    assert.deepEqual(await (await h.url(path)).json(), {})
    const invalid = await h.url(path, { method: 'POST', body: { value: 'bad' } })
    assert.equal(invalid.status, 400)
    assert.equal((await invalid.json()).error.code, 'BAD_VALUE')
    const body = { value: id === 'alpha' ? 1 : 2 }
    assert.deepEqual(await (await h.url(path, { method: 'POST', body })).json(), body)
  }
  await h.host.stop()
  h = await startExampleHost({ ...config, dataDir: h.dataDir })
  const { nodes } = await (await h.url('/api/nodes')).json()
  const registered = nodes.find((node: { name: string }) => node.name === 'demo.alpha')
  assert.equal(registered.plugin, 'demo-alpha')
  assert.equal(registered.builtin, false)
  assert.equal(registered.inputSchema.properties.value.type, 'number')
  assert.deepEqual(await (await h.url('/demo/alpha')).json(), { value: 1 })
  assert.equal((await h.url('/demo/alpha', { method: 'DELETE' })).status, 200)
  assert.deepEqual(await (await h.url('/demo/alpha')).json(), {})
  assert.deepEqual(await (await h.url('/demo/beta')).json(), { value: 2 })
})

test('hot Apps connectors only start after commit and recover their own registration after rollback', async t => {
  const h = await hostFor(t, config)
  const dir = makeTempDir()
  const source = `
    export const inject = ['apps', 'server', 'nodes', 'workflows']
    export function apply(ctx) {
      ctx.apps.register({ id: 'demo', name: 'Demo', category: 'Tools', view: 'demo',
        icon: new URL('./icon.svg', import.meta.url), local: async () => {} })
      ctx.on('flowx/host-ready', () => ctx.storage.set('starts', (ctx.storage.get('starts') ?? 0) + 1))
      ctx.server.route('GET', '/demo/ready', async () => {
        let foreign = false
        try { await ctx.apps.connection('jira'); foreign = true } catch {}
        return { starts: ctx.storage.get('starts'), foreign, builtin: !!ctx.nodes.entry('bash'),
          connected: !!await ctx.apps.connection('demo') }
      })
    }
  `
  writePlugin(dir, 'one', source)
  writeFileSync(join(dir, 'icon.svg'), '<svg/>')
  const install = (status = 200) => post(h, 'install/local', { path: dir }, status)
  const count = async () => (await (await h.url('/api/apps?local=1')).json()).filter((a: any) => a.id === 'demo').length
  assert.equal((await install()).hotReloaded, true)
  const ready = async () => (await h.url('/demo/ready')).json()
  assert.deepEqual(await ready(), { starts: 1, foreign: false, builtin: false, connected: false })
  writePlugin(dir, 'broken', source.replace('/demo/ready', '/api/plugins'))
  await install(500)
  assert.equal(await count(), 1)
  assert.equal((await ready()).starts, 2)
  await post(h, 'enabled', { name, enabled: false })
  assert.equal(await count(), 0)
  assert.equal((await h.url('/demo/ready')).status, 404)
})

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
  assert.equal(disabled.hotReloaded, true)
  assert.equal(h.host.ctx.get('demoValue'), undefined)
  assert.equal(h.host.ctx.nodes.get('demo.live'), undefined)
  assert.equal((await h.url('/demo/live')).status, 404)
  assert.equal((await h.url('/flowx/client/' + name + '.js')).status, 404)
  const enabled = await post(h, 'enabled', { name, enabled: true })
  assert.equal(enabled.hotReloaded, true)
  assert.equal(enabled.restartRequired, false)
  assert.equal((await post(h, 'enabled', { name, enabled: true })).hotReloaded, false)
  await verify(h, 'three')
  assert.equal((await post(h, 'remove', { name })).restartRequired, false)
  assert.equal(existsSync(installed), false)
  assert.equal(h.host.ctx.get('demoValue'), undefined)
})

test('confirmed plugin stops use current triggers and pinned runs, leaving unrelated drivers alone', async t => {
  const dir = makeTempDir()
  writePlugin(dir, '1', code.replace("'demo.live'", "['demo', 'live'].join('.')"))
  const workflowDir = makeTempDir()
  const timer = { id: 'timer', type: 'trigger.schedule', config: { cron: '0 9 * * *' } }
  const delay = { id: 'delay', type: 'delay', config: { durationMs: 60000 } }
  writeGraph(workflowDir, { id: 'daily', title: '每日播报', graph: {
    nodes: [timer, delay, { id: 'query', type: 'demo.live' }],
    edges: [{ id: 'a', from: 'timer', to: 'delay' }, { id: 'b', from: 'delay', to: 'query' }],
  } })
  writeSteps(workflowDir, 'old', ['human.confirm', { question: '继续？' }], ['demo.live'])
  writeSteps(workflowDir, 'manual', ['trigger.manual'], ['demo.live'])
  writeSteps(workflowDir, 'paused', ['trigger.schedule', timer.config], ['demo.live'])
  writeSteps(workflowDir, 'other', ['delay', delay.config])
  let h = await startExampleHost({ ...config, workflowDir })
  t.after(() => h.host.stop())
  await post(h, 'install/local', { path: dir })
  const { definitions, workflows } = h.host.ctx
  definitions.setTriggersEnabled('paused', false)
  const revision = definitions.get('daily')!.revision
  const old = await workflows.start('old')
  await workflows.waitForIdle()
  definitions.saveGraph({ id: 'old', nodes: [timer, delay], edges: [{ id: 'a', from: 'timer', to: 'delay' }] })
  const preview = (remove = false) => post(h, 'preview/stop', { name, remove })
  const disable = (confirmation?: string, status = 200) =>
    post(h, 'enabled', { name, enabled: false, confirmation }, status)
  const first = await preview()
  assert.equal(first.runCount, 1)
  assert.equal((await disable(undefined, 409)).error.code, 'PLUGIN_STOP_REQUIRED')
  const daily = await workflows.start('daily')
  const other = await workflows.start('other')
  assert.equal((await disable(first.fingerprint, 409)).error.code, 'PLUGIN_STOP_REQUIRED')
  assert.equal(definitions.triggersEnabled('daily'), true)
  assert.equal((await workflows.get(old.runId))?.status, 'waiting')
  const plan = await preview()
  assert.deepEqual(plan.nodes, ['demo.live'])
  assert.equal(plan.runCount, 2)
  const affected = [{ id: 'daily', title: '每日播报', revision }]
  assert.deepEqual(plan.workflows, affected)
  assert.deepEqual((await preview(true)).workflows, affected)
  const consumer = h.host.ctx.plugin({ name: 'consumer', inject: ['demoValue'], apply() {} })
  assert.equal((await disable(plan.fingerprint, 409)).error.code, 'PLUGIN_BUSY')
  assert.equal(definitions.triggersEnabled('daily'), true)
  assert.equal((await workflows.get(daily.runId))?.status, 'running')
  consumer.dispose()
  await disable(plan.fingerprint)
  assert.equal(definitions.triggersEnabled('daily'), false)
  assert.equal(definitions.get('daily')!.revision, revision)
  assert.equal(definitions.triggersEnabled('old'), true)
  assert.equal(definitions.triggersEnabled('manual'), true)
  assert.equal(definitions.triggersEnabled('paused'), false)
  assert.equal((await workflows.get(old.runId))?.status, 'cancelled')
  assert.equal((await workflows.get(daily.runId))?.status, 'cancelled')
  assert.equal((await workflows.get(other.runId))?.status, 'running')
  await workflows.cancel(other.runId)
  await workflows.waitForIdle()
  const catalog = async () => (await h.url('/api/nodes')).json()
  const disabled = [{ name: 'demo.live', plugin: name }]
  assert.deepEqual((await catalog()).disabledNodes, disabled)
  const triggers = () => h.url('/api/workflows/daily/triggers', { method: 'PUT', body: { enabled: true } })
  assert.equal((await (await triggers()).json()).error.code, 'NODE_NOT_FOUND')
  await h.host.stop()
  h = await startExampleHost({ ...config, dataDir: h.dataDir })
  assert.deepEqual((await catalog()).disabledNodes, disabled, 'dynamic node provider survives restart')
  assert.equal(h.host.ctx.definitions.triggersEnabled('daily'), false)
  h.host.ctx.definitions.setDisplayTitle('daily', '新版每日播报')
  const restored = await post(h, 'enabled', { name, enabled: true })
  assert.deepEqual(restored.workflowsToEnable, [{ id: 'daily', title: '新版每日播报' }])
  assert.equal((await post(h, 'enabled', { name, enabled: true })).workflowsToEnable, undefined)
  assert.equal(h.host.ctx.definitions.triggersEnabled('daily'), false)
  assert.deepEqual((await catalog()).disabledNodes, [])
  assert.ok(h.host.ctx.nodes.get('demo.live'))
  assert.deepEqual((await preview()).workflows, [])
  assert.deepEqual((await preview(true)).workflows, [])
  assert.equal((await triggers()).status, 200)
  assert.equal(h.host.ctx.definitions.triggerPauses().size, 0)
  await post(h, 'remove', { name, confirmation: (await preview()).fingerprint }, 409)
  await post(h, 'remove', { name, confirmation: (await preview(true)).fingerprint })
  assert.equal(h.host.ctx.definitions.triggersEnabled('daily'), false)
  assert.deepEqual((await catalog()).disabledNodes, [])
  assert.equal(h.host.ctx.nodes.get('demo.live'), undefined)
  await post(h, 'install/local', { path: dir })
  assert.ok(h.host.ctx.nodes.get('demo.live'))
})

test('two plugins and an App share a single reminder after the last dependency and compile error clear', async t => {
  const external = makeTempDir()
  for (const part of ['alpha', 'beta']) {
    writePlugin(join(external, part), '1', `
      export const inject = ['nodes']
      export function apply({ nodes }) {
        nodes.register({ name: 'demo.${part}', input: nodes.z.object({}), output: nodes.z.unknown(),
          effect: 'pure', execute: data => data })
      }
    `, 'demo-' + part)
  }
  const workflowDir = makeTempDir()
  writeSteps(workflowDir, 'mixed', ['trigger.schedule', { cron: '0 8 * * *' }],
    ['demo.alpha'], ['jira.projects'], ['demo.beta'], ['delay', { durationMs: 0 }])
  const h = await hostFor(t, { workflowDir, externalPluginDirs: [external],
    enabledPlugins: [...BASE_ENABLED, 'flowx-apps', 'flowx-app-jira', 'demo-alpha', 'demo-beta'],
    plugins: { 'flowx-app-jira': { allowToken: true } } })
  const network = globalThis.fetch
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url.startsWith(h.base)) return network(url, init)
    assert.equal(url, 'https://jira.example.org/rest/api/2/myself')
    return Response.json({ displayName: 'Example' })
  })
  const { definitions } = h.host.ctx
  const app = async (action: 'bind' | 'disconnect') => {
    const res = await h.url('/api/apps/jira/' + action, { method: 'POST', headers: { 'x-flowx-apps': '1' },
      body: action === 'bind' ? { token: 'test-token', url: 'https://jira.example.org' } : {} })
    assert.equal(res.status, 200)
    return (await res.json()).workflowsToEnable
  }
  const toggle = async (name: string, enabled: boolean) => {
    const confirmation = enabled ? undefined : (await post(h, 'preview/stop', { name })).fingerprint
    return (await post(h, 'enabled', { name, enabled, confirmation })).workflowsToEnable
  }
  const enable = async () => {
    assert.equal(definitions.triggersEnabled('mixed'), false)
    assert.ok((await h.url('/api/workflows/mixed/triggers', { method: 'PUT', body: { enabled: true } })).ok)
  }
  const claim = async () => (await (await h.url('/api/workflows/enable-reminders', {
    method: 'POST', body: { ids: ['mixed'] },
  })).json()).workflowsToEnable
  const expected = [{ id: 'mixed', title: 'mixed' }]
  await app('bind')
  await enable()
  await toggle('demo-alpha', false)
  await toggle('demo-beta', false)
  await app('disconnect')
  assert.equal(await toggle('demo-alpha', true), undefined)
  assert.equal(await toggle('demo-beta', true), undefined)
  assert.deepEqual(await claim(), [])
  assert.deepEqual(await app('bind'), expected)
  assert.equal(await app('bind'), undefined)

  await enable()
  await app('disconnect')
  await toggle('demo-beta', false)
  assert.equal(await app('bind'), undefined)
  assert.deepEqual(await toggle('demo-beta', true), expected)

  await enable()
  await toggle('demo-alpha', false)
  await toggle('demo-beta', false)
  const graph = definitions.load(definitions.get('mixed')!).graph
  const save = async (durationMs: number, connected = true) => {
    const nodes = graph.nodes.map(node => node.type === 'delay' ? { ...node, config: { durationMs } } : node)
    const res = await h.url('/api/workflows/mixed/graph', {
      method: 'PUT', body: { nodes, edges: connected ? graph.edges : graph.edges.slice(0, -1) },
    })
    assert.equal(res.status, 200)
    return res.json()
  }
  await save(-1)
  assert.equal(await toggle('demo-alpha', true), undefined)
  assert.equal(await toggle('demo-beta', true), undefined)
  assert.deepEqual(await claim(), [])
  assert.equal((await save(0, false)).pendingEnable, undefined)
  assert.deepEqual(await claim(), [])
  assert.deepEqual((await save(0)).pendingEnable, ['mixed'])
  assert.deepEqual(await claim(), expected)
  assert.deepEqual(await claim(), [])
  assert.equal(definitions.triggersEnabled('mixed'), false)
})

test('a restart-required plugin cannot yield an enable reminder until it actually loads', async t => {
  const external = makeTempDir()
  const dir = join(external, name)
  writePlugin(dir, '1')
  writeFileSync(join(dir, 'plugin.json'), JSON.stringify({ name, version: '1', entry: './entry.mjs' }))
  const workflowDir = makeTempDir()
  const timer: [string, Record<string, string>] = ['trigger.schedule', { cron: '0 9 * * *' }]
  for (const id of ['keep', 'edited', 'removed', 'manualOff']) writeSteps(workflowDir, id, timer, ['demo.live'])
  const options = { externalPluginDirs: [external], enabledPlugins: [...BASE_ENABLED, name] }
  let h = await startExampleHost({ ...options, workflowDir })
  t.after(() => h.host.stop())
  const { fingerprint } = await post(h, 'preview/stop', { name })
  assert.ok((await post(h, 'enabled', { name, enabled: false, confirmation: fingerprint })).restartRequired)
  const { definitions } = h.host.ctx
  definitions.deleteGraph('removed')
  definitions.setTriggersEnabled('manualOff', false)
  definitions.saveGraph({ id: 'edited', nodes: [{ id: 'step', type: 'demo.live' }], edges: [] })
  await h.host.stop()
  h = await startExampleHost({ ...options, dataDir: h.dataDir })
  const restored = await post(h, 'enabled', { name, enabled: true })
  assert.equal(restored.restartRequired, true)
  assert.equal(restored.workflowsToEnable, undefined)
  const claim = async () => (await (await h.url('/api/workflows/enable-reminders', {
    method: 'POST', body: { ids: ['keep', 'edited', 'removed', 'manualOff'] },
  })).json()).workflowsToEnable
  assert.deepEqual(await claim(), [])
  await h.host.stop()
  h = await startExampleHost({ ...options, dataDir: h.dataDir })
  const list = async () => (await h.url('/api/workflows')).json()
  assert.deepEqual((await list()).pendingEnable, ['keep'])
  assert.deepEqual(await claim(), [{ id: 'keep', title: 'keep' }])
  assert.deepEqual(await claim(), [])
  assert.equal(h.host.ctx.definitions.triggersEnabled('keep'), false)
  await h.host.stop()
  h = await startExampleHost({ ...options, dataDir: h.dataDir })
  const afterRestart = await list()
  assert.equal(afterRestart.pendingEnable, undefined)
  assert.deepEqual(afterRestart.workflows.filter((w: { needsManualEnable: boolean }) => w.needsManualEnable)
    .map((w: { id: string }) => w.id), ['keep'])
  assert.deepEqual(await claim(), [])
  h.host.ctx.definitions.setTriggersEnabled('keep', true)
  h.host.ctx.definitions.setTriggersEnabled('keep', false)
  assert.equal((await (await h.url('/api/workflows/keep')).json()).workflow.needsManualEnable, false)
})

test('plugin teardown waits for abort cleanup and never cancels work started after confirmation', async t => {
  const dir = makeTempDir()
  writePlugin(dir, '1', `
    export const inject = ['nodes']
    export function apply(ctx) {
      let active = 0
      ctx.effect(() => () => { if (active) throw Error('disposed while executing') })
      ctx.nodes.register({
        name: 'demo.live', input: ctx.nodes.z.unknown(), output: ctx.nodes.z.null(), effect: 'pure',
        execute(input, exec) {
          active++
          return new Promise(resolve => exec.signal.addEventListener('abort', () => {
            setTimeout(() => { active--; resolve(null) }, 20)
          }))
        },
      })
    }
  `)
  const workflowDir = makeTempDir()
  writeSteps(workflowDir, 'test', ['demo.live'])
  const h = await hostFor(t, { ...config, externalPluginDirs: [dir], workflowDir })
  const { ctx } = h.host
  const first = await ctx.workflows.start('test')
  const stop = async (status: number) => {
    const { fingerprint } = await post(h, 'preview/stop', { name })
    return post(h, 'enabled', { name, enabled: false, confirmation: fingerprint }, status)
  }
  const release = ctx.on('flowx/run-event', ({ event }) => {
    if (event.type === 'run/cancelled') void ctx.workflows.start('test', {}, { runId: 'later' })
  })
  assert.equal((await stop(409)).error.code, 'PLUGIN_STOP_REQUIRED')
  release()
  assert.equal((await ctx.workflows.get(first.runId))?.status, 'cancelled')
  assert.equal((await ctx.workflows.get('later'))?.status, 'running')
  assert.ok(ctx.nodes.get('demo.live'))
  await stop(200)
  assert.equal((await ctx.workflows.get('later'))?.status, 'cancelled')
  assert.equal(ctx.nodes.get('demo.live'), undefined)
})

test('live changes respect dependents, unfinished runs, in-flight HTTP handlers and concurrent changes', async t => {
  const dir = makeTempDir()
  writePlugin(dir, 'one')
  const h = await hostFor(t, { ...config, externalPluginDirs: [dir] })
  const dependent = h.host.ctx.plugin({ name: 'consumer', inject: ['demoValue'], apply() {} })
  await post(h, 'remove', { name }, 409)
  dependent.dispose()
  const waitingStep = { callIndex: 1, node: 'demo.live', attempt: 1, inputHash: 'test', graph: { nodeId: 'demo' } }
  h.host.ctx.runStore.append('waiting', [
    { type: 'run/created', data: { input: null, definitionId: 'wait', revision: 'test' } },
    { type: 'step/started', data: { ...waitingStep, effect: 'pure', input: {} } },
    { type: 'step/waiting', data: { ...waitingStep, waitId: 'wait-id', payload: null, responseSchema: {} } },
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

test('manual Agent turns check, test, install and reload external plugins with single-use approvals', async t => {
  const h = await hostFor(t, config)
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
        name: 'test', id: 'test', supportsMcp: true, modes: [{ id: 'ask', policy: 'ask', name: 'ask' }],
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
          const plugins = tools.find((tool: any) => tool.name === 'flowx_call')
          const invoke = (action: string, args: object = { name }) =>
            call('tools/call', { name: 'flowx_call', arguments: { id: 'action:plugin.' + action, args } })
          const read = async (id: string) => {
            const response = await call('tools/call', { name: 'flowx_read', arguments: { id } })
            return response.isError ? undefined : JSON.parse(response.content[0].text)
          }
          assert.equal(plugins.annotations.readOnlyHint, false)
          assert.equal((await read('plugin:flowx-agent')).source, 'system')
          assert.equal((await invoke('check', { name: 'flowx-agent' })).isError, true)
          if (turns === 1) {
            const guide = await read('skill:plugin-development')
            assert.equal(guide.navigationLabels.apps.zh, '应用')
            assert.equal(guide.navigationLabels.agent.zh, '智能体')
            assert.match((await read('reference:i18n')).content, /@flowx\/client-modules\/i18n/)
            assert.equal(await read('plugin:' + name), undefined)
            assert.equal((await invoke('check')).isError, false)
            return
          }
          if (turns === 3) {
            assert.equal((await read('plugin:' + name)).sourceDir, dir)
            writePlugin(dir, 'two')
            assert.equal((await invoke('reload')).isError, false)
            await verify(h, 'two')
            installed = true
            return
          }
          assert.ok((await invoke('test', { name: '../plugins' })).isError)
          assert.equal((await invoke('check')).isError, false)
          const test = await invoke('test', { name, node: 'demo.live', input: 7 })
          assert.deepEqual(JSON.parse(test.content[0].text).output, { value: 'one', input: 7 })
          assert.equal((await invoke('install')).isError, true)
          assert.equal(ctx.get('demoValue'), undefined)
          assert.equal((await invoke('install')).isError, false)
          await verify(h, 'one')
          assert.equal((await read('plugin:' + name)).source, 'installed')
          assert.equal((await read('node:demo.live')).plugin, name)
        },
      })
    },
  })
  let replies = 0
  for (const text of ['hello', '创建测试插件', '更新 demo-live']) {
    const { chat } = await send('/turns', { project, provider: 'test', text, mode: 'ask' })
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
  const h = await hostFor(t, { ...config, dataDir })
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
  const h = await hostFor(t, config)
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

test('startup waits for hot nodes before HTTP, direct starts and cron can create runs', async t => {
  const workflowDir = makeTempDir()
  writeSteps(workflowDir, 'startup', ['trigger.schedule', { cron: '* * * * * *' }], ['demo.live', {}])
  const observer = makeTempDir()
  const dir = makeTempDir()
  writeFileSync(join(observer, 'plugin.json'), JSON.stringify({
    name: 'startup-observer', version: '1', entry: './index.mjs',
  }))
  writeFileSync(join(observer, 'index.mjs'), `
    export const inject = ['server', 'workflows', 'schedule']
    export function apply(ctx) {
      const started = ctx.workflows.start('startup').then(() => 'started', err => err.code)
      const status = ctx.server.ready.then(({url}) => fetch(url + '/healthz')).then(res => res.status)
      ctx.provide('startupObserved', Promise.all([started, status, ctx.schedule.nextRuns().size]))
    }
  `)
  // Hold startup across at least one cron tick (preflight and live import).
  writePlugin(dir, '1', 'await new Promise(resolve => setTimeout(resolve, 560))\n' + code)
  const h = await hostFor(t, {
    workflowDir, externalPluginDirs: [observer, dir],
    enabledPlugins: [...BASE_ENABLED, 'flowx-schedule', 'startup-observer', name],
  })
  assert.deepEqual(await h.host.ctx.get('startupObserved'), ['INVALID_STATE', 503, 0])
  assert.equal((await h.url('/healthz')).status, 200)
  const workflows = h.host.ctx.workflows
  for (let i = 0; i < 200 && !(await workflows.list()).length; i++) await sleep(15)
  await workflows.waitForIdle()
  const runs = await workflows.list()
  assert.ok(runs.length)
  assert.ok(runs.every(run => run.status === 'completed' && run.output && (run.output as any).value === '1'))
})

test('a failed cleanup stops hot changes without applying the same effects twice', async t => {
  const dir = makeTempDir()
  const applied = join(dir, 'applied-twice')
  writePlugin(dir, '1', `
    import { writeFileSync } from 'node:fs'
    export const inject = ['server']
    let dirty = false
    export function apply(ctx) {
      if (dirty) writeFileSync(${JSON.stringify(applied)}, 'duplicate')
      ctx.provide('cleanupService', true)
      ctx.server.route('GET', '/dirty', () => { dirty = true; return {} })
      ctx.effect(() => () => { if (dirty) throw new Error('cleanup failed after use') })
    }
  `)
  const h = await hostFor(t, { ...config, externalPluginDirs: [dir] })
  assert.equal((await h.url('/dirty')).status, 200)
  const failure = await post(h, 'enabled', { name, enabled: false }, 500)
  assert.equal(failure.error.code, 'PLUGIN_CLEANUP_FAILED')
  assert.equal(existsSync(applied), false)
  assert.equal(h.host.ctx.get('cleanupService'), undefined)
  assert.equal((await h.url('/dirty')).status, 404)
  assert.equal((await h.url('/flowx/client/' + name + '.js')).status, 404)
  assert.equal(h.host.manifests.some(m => m.name === name), false)
  const catalog = await (await h.url('/api/plugins')).json()
  const failed = catalog.plugins.find((p: any) => p.name === name)
  assert.equal(failed.active, false)
  assert.match(failed.loadError, /清理失败/)
  assert.equal((await post(h, 'reload', { name }, 409)).error.code, 'PLUGIN_BUSY')
})

test('an apply failure with a failed candidate cleanup also blocks automatic rollback', async t => {
  const dir = makeTempDir()
  const h = await hostFor(t, config)
  writePlugin(dir, '1')
  await post(h, 'install/local', { path: dir })
  writePlugin(dir, '2', `
    export const inject = ['server']
    export function apply(ctx) {
      let ready = false
      ctx.effect(() => () => { if (!ready) throw new Error('partial cleanup') })
      ctx.server.route('GET', '/api/plugins', () => ({}))
      ready = true
    }
  `)
  const result = await post(h, 'install/local', { path: dir }, 500)
  assert.equal(result.error.code, 'PLUGIN_CLEANUP_FAILED')
  assert.equal(h.host.ctx.get('demoValue'), undefined)
  assert.equal(h.host.ctx.nodes.get('demo.live'), undefined)
  assert.equal((await post(h, 'reload', { name }, 409)).error.code, 'PLUGIN_BUSY')
  assert.equal(JSON.parse(readFileSync(join(h.dataDir, 'plugins', name, 'plugin.json'), 'utf8')).version, '1')
})

test('overlapping routes keep first-match precedence on both successful update and rollback', async t => {
  const h = await hostFor(t, config)
  const a = makeTempDir(), b = makeTempDir()
  const route = (path: string) => `
    import { value } from './helper.mjs'
    export const inject = ['server']
    export function apply(ctx) { ctx.server.route('GET', ${JSON.stringify(path)}, () => ({ value })) }
  `
  const response = async () => (await (await h.url('/match/exact')).json()).value
  writePlugin(a, 'first', route('/match/exact'))
  writePlugin(b, 'fallback', route('/match/:key'), 'second-plugin')
  await post(h, 'install/local', { path: a })
  await post(h, 'install/local', { path: b })
  assert.equal(await response(), 'first')
  writePlugin(a, 'updated', route('/match/exact'))
  await post(h, 'install/local', { path: a })
  assert.equal(await response(), 'updated')
  writePlugin(a, 'bad', route('/api/plugins'))
  await post(h, 'install/local', { path: a }, 500)
  assert.equal(await response(), 'updated')
  assert.deepEqual(await (await h.url('/match/other')).json(), { value: 'fallback' })
})

test('node probes reject the same non-JSON inputs and unsupported suspend schemas as the runtime', async t => {
  const dir = makeTempDir()
  const workflowDir = makeTempDir()
  cpSync(realpathSync('packages/sdk/node_modules/zod'), join(dir, 'node_modules/zod'), { recursive: true })
  writePlugin(dir, '1', `
    import { z } from 'zod'
    export const inject = ['nodes']
    export function apply(ctx) {
      ctx.nodes.register({name: 'bad.input', effect: 'pure', input: z.any().transform(() => new Date()),
        output: z.string(), execute() { return 'ok' }})
      ctx.nodes.register({name: 'bad.suspend', effect: 'pure', input: z.any(),
        output: z.string().transform(s => s.trim()), execute(_, exec) {exec.suspend('prompt')}})
      ctx.nodes.register({name: 'good.suspend', effect: 'pure', input: z.any(),
        output: z.string(), execute(_, exec) {exec.suspend('prompt')}})
    }
  `)
  writeSteps(workflowDir, 'bad-input', ['bad.input', {}])
  writeSteps(workflowDir, 'bad-suspend', ['bad.suspend', {}])
  const h = await hostFor(t, { ...config, workflowDir, externalPluginDirs: [dir] })
  for (const kind of ['input', 'suspend']) {
    const probe = await probePlugin(dir, 'test', { node: 'bad.' + kind, input: {} })
    assert.equal(probe.ok, false)
    assert.equal(probe.phase, 'execute')
    const { runId } = await h.host.ctx.workflows.start('bad-' + kind)
    await h.host.ctx.workflows.waitForIdle()
    const run = await h.host.ctx.workflows.get(runId)
    assert.equal(run?.status, 'failed')
    assert.equal(run?.error?.message, probe.error)
    assert.match(probe.error!, kind === 'input' ? /not JSON/ : /JSON Schema/)
  }
  const good = await probePlugin(dir, 'test', { node: 'good.suspend' })
  assert.equal(good.ok, true)
  assert.equal(good.suspended, 'prompt')
})

test('client-only Agent updates always recheck the approved snapshot before replacing files', async t => {
  const h = await hostFor(t, config)
  const dir = join(h.dataDir, 'plugin-dev', name)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'plugin.json'), JSON.stringify({ name, version: '1', client: 'client.js' }))
  const valid = 'export function apply() {}'
  writeFileSync(join(dir, 'client.js'), valid)
  const dev = h.host.ctx.get<{
    run(op: string, name: string, node: undefined, input: undefined, signal: AbortSignal,
      approve: () => Promise<boolean>): Promise<{ ok: boolean }>
  }>('pluginDev')!
  const run = (op: string) => dev.run(op, name, undefined, undefined, new AbortController().signal, async () => true)
  assert.equal((await run('install')).ok, true)
  const original = h.host.ctx.clientModules.list().find(m => m.name === name)
  writeFileSync(join(dir, 'client.js'), 'export function apply( {')
  assert.equal((await run('check')).ok, false)
  await assert.rejects(run('reload'), /client.js/)
  const rejected = await post(h, 'install/local', { path: dir }, 400)
  assert.equal(rejected.error.code, 'PLUGIN_CHECK_FAILED')
  assert.equal(readFileSync(join(h.dataDir, 'plugins', name, 'client.js'), 'utf8'), valid)
  assert.equal(await (await h.url('/flowx/client/' + name + '.js')).text(), valid)
  assert.deepEqual(h.host.ctx.clientModules.list().find(m => m.name === name), original)
})

test('mixed plugin validates the entire published client tree before touching the live host', async t => {
  const dir = makeTempDir()
  const h = await hostFor(t, config)
  writePlugin(dir, 'one')
  await post(h, 'install/local', { path: dir })
  writePlugin(dir, 'two')
  const tree = join(dir, 'client.modules', 'views')
  mkdirSync(tree, { recursive: true })
  const entry = join(dir, 'client.js')
  const child = join(tree, 'page.js')
  writeFileSync(entry, "export { apply } from './client.modules/views/page.js'")
  for (const source of ['export function apply( {', "export { apply } from './missing.js'", 'export const other = 1']) {
    writeFileSync(child, source)
    const rejected = await post(h, 'install/local', { path: dir }, 400)
    assert.equal(rejected.error.code, 'PLUGIN_TEST_FAILED')
    await verify(h, 'one')
  }
  writeFileSync(child, "import { createElement } from 'react'; export function apply() { return createElement('div') }")
  // Even a file not statically imported can be used later by a dynamic import.
  writeFileSync(join(tree, 'lazy.js'), 'export const x = ;')
  assert.equal((await probePlugin(dir, 'check')).ok, false)
  writeFileSync(join(tree, 'lazy.js'), "throw Error('check must not evaluate me')")
  assert.equal((await probePlugin(dir, 'check')).ok, true)
  assert.equal((await post(h, 'install/local', { path: dir })).hotReloaded, true)
  assert.deepEqual(await (await h.url('/demo/live')).json(), { value: 'two' })
})

test('Agent publishes the approved external directory snapshot and never probes a shadow system plugin', async t => {
  const dir = makeTempDir()
  const dataDir = makeTempDir()
  writePlugin(dir, 'one')
  writePlugin(join(dataDir, 'plugin-dev', 'flowx-agent'), 'shadow', code, 'flowx-agent')
  const h = await hostFor(t, { ...config, dataDir, externalPluginDirs: [dir], workflowDir: makeTempDir() })
  const dev = h.host.ctx.get<{
    list(): { name: string; source: string; sourceDir: string }[]
    run(action: string, plugin: string, node: undefined, input: undefined, signal: AbortSignal,
      approve: () => Promise<boolean>): Promise<{ ok: boolean }>
  }>('pluginDev')!
  const signal = new AbortController().signal
  assert.deepEqual(dev.list().map(p => [p.name, p.source, p.sourceDir]), [[name, 'external', dir]])
  for (const action of ['check', 'test', 'reload', 'install']) {
    await assert.rejects(dev.run(action, 'flowx-agent', undefined, undefined, signal,
      async () => assert.fail('system plugin must not reach approval')), /System plugins/)
  }
  writePlugin(dir, 'two')
  const result = await dev.run('reload', name, undefined, undefined, signal, async () => {
    writePlugin(dir, 'three')
    return true
  })
  assert.equal(result.ok, true)
  await verify(h, 'two')
  assert.equal(JSON.parse(readFileSync(join(dir, 'plugin.json'), 'utf8')).version, 'three')
})
