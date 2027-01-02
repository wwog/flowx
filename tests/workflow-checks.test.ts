import assert from 'node:assert/strict'
import test from 'node:test'
import type { WorkflowGraphNode } from '@flowx/sdk'
import { connectionStore } from '../packages/apps/src/store.ts'
import { BASE_ENABLED, expectJson, expectStatus, hostFor } from './host-helpers.ts'
import { makeTempDir, writeSteps } from './helpers.ts'

const timer = { id: 'timer', type: 'trigger.schedule', config: { cron: '0 8 * * *', timezone: 'Asia/Shanghai' } }
const delay = { id: 'wait', type: 'delay', config: { durationMs: 1 } }

function chain(nodes: WorkflowGraphNode[]) {
  return { nodes, edges: nodes.slice(1).map((node, i) => ({ id: 'e' + i, from: nodes[i].id, to: node.id })) }
}

test('node input validation cannot mutate flat or nested saved configs', async t => {
  const host = await hostFor(t)
  const { definitions, nodes } = host.ctx
  const { input } = nodes.entry('delay')!.definition
  const parse = t.mock.method(input, 'safeParse', (config: any) => {
    config.durationMs = 999
    if (config.extra) config.extra[0].nested = 'overwritten'
    return { success: true, data: config }
  })
  const spec = chain([delay, { ...delay, id: 'other', config: { durationMs: 2, extra: [{ nested: 'saved' }] } }])
  const saved = definitions.saveGraph({ id: 'isolation', ...spec })
  await host.json('/api/workflows?checks=1')
  assert.ok(parse.mock.callCount() >= 2)
  assert.deepEqual(definitions.load(saved).graph, spec)
})

test('only scheduled workflows require a clean check to enable, including new canvases and imports', async t => {
  const host = await hostFor(t, { enabledPlugins: [...BASE_ENABLED, 'flowx-schedule', 'flowx-node-js'] })
  const { definitions, workflows } = host.ctx
  const path = '/api/workflows/daily'
  const save = async (nodes: WorkflowGraphNode[]) => {
    const result = await expectStatus(host.url(path + '/graph', { method: 'PUT', body: chain(nodes) }), 200)
    return (await result.json()).workflow
  }
  const toggle = (enabled: boolean) => host.url(path + '/triggers', { method: 'PUT', body: { enabled } })
  const bad = { ...delay, config: { durationMs: -1 } }
  for (const [nodes, message] of [
    [[timer, bad], /durationMs/],
    [[timer], /添加执行步骤/],
    [[{ ...timer, config: { cron: 'not a cron' } }, delay], /cron/],
    [[{ ...timer, config: { ...timer.config, timezone: 'Not\/AZone' } }, delay], /时区/],
    [[timer, { id: 'script', type: 'js', config: { code: 'return )' } }], /语法错误/],
    [[timer, { id: 'repeat', type: 'flow.loop', config: { count: 'abc' } }], /非负整数/],
    [[timer, { id: 'each', type: 'flow.foreach', config: { items: [] } }], /循环体/],
    [[timer, { id: 'cmd', type: 'bash', config: { command: '   ' } }], /command/],
  ] as [WorkflowGraphNode[], RegExp][]) {
    const workflow = await save(nodes)
    assert.equal(workflow.triggersEnabled, false)
    assert.match(workflow.check.issues[0].message, message)
    assert.match((await expectJson(toggle(true), 400)).error.message, message)
    assert.equal(definitions.triggersEnabled('daily'), false)
    await expectStatus(toggle(false), 200)
  }
  assert.deepEqual(await workflows.list(), [])
  const imported = (await (await host.url('/api/workflows/import', { method: 'POST',
    body: { id: 'copy', graph: chain([timer, bad]) } })).json()).workflow
  assert.equal((await host.url('/api/workflows/' + imported.id + '/triggers', {
    method: 'PUT', body: { enabled: true },
  })).status, 400)
  await save([timer, bad])
  const { runId } = await workflows.start('daily')
  await workflows.waitForIdle()
  assert.equal((await workflows.get(runId))?.status, 'failed', 'manual execution still records the actual failure')
  const fixed = await save([timer, { ...delay, config: { durationMs: '{{input.ms}}' } }])
  assert.deepEqual(fixed.check.issues, [])
  await expectStatus(toggle(true), 200)
  await expectStatus(toggle(false), 200)
  await save([{ id: 'manual', type: 'trigger.manual' }, bad, { id: 'gone', type: 'unknown.example' }])
  assert.equal((await toggle(true)).status, 200, 'external-only trigger settings do not enforce the schedule gate')
})

test('all app nodes declare local binding checks, and dependent inputs follow the selected message type', async t => {
  const host = await hostFor(t, { enabledPlugins: [...BASE_ENABLED, 'flowx-apps', 'flowx-app-jira',
    'flowx-app-tapd', 'flowx-agent', 'flowx-app-weixin'] })
  const catalog = await host.json('/api/nodes')
  const types = [...catalog.nodes, ...catalog.unavailableNodes].map(n => n.name)
    .filter(name => /^(jira|tapd|weixin)\./.test(name))
  assert.ok(types.length >= 20)
  const specs = types.map((type, i) => ({ type, id: 'node' + i }))
  const preview = async (nodes: WorkflowGraphNode[]) => {
    return (await host.json('/api/workflows/preview', { method: 'POST', body: { id: 'apps', graph: chain(nodes) } })).check.issues as { kind: string; message: string; nodeId: string; field?: string }[]
  }
  const issues = await preview(specs)
  for (const node of specs) {
    assert.equal(host.ctx.nodes.entry(node.type)?.definition.requiresApp, node.type.split('.')[0], node.type)
    const binding = issues.find(i => i.nodeId === node.id && i.kind === 'local')
    assert.match(binding?.message ?? '', /未绑定/, node.type)
  }
  const conditions = await preview([
    { id: 'image', type: 'weixin.send', config: { messageType: 'image', text: 'invisible' } },
    { id: 'text', type: 'weixin.send', config: { text: ' ' } },
    { id: 'dynamic', type: 'weixin.send', config: { messageType: '{{input.type}}' } },
  ])
  assert.deepEqual(conditions.filter(i => i.kind === 'input').map(i => [i.nodeId, i.field]),
    [['image', 'path'], ['text', 'text']])
  connectionStore(host.dataDir).save('flowx-app-jira:jira', {
    method: 'oauth', clientId: 'test', redirectUri: 'http://localhost/callback', label: 'Team',
    resourceIds: ['cloud-1'], resourceNames: { 'cloud-1': 'Team' }, accessToken: 'private', expiresAt: Date.now() + 60000,
  })
  const jira = await preview([
    { id: 'ok', type: 'jira.get', config: { issue: 'AB-1' } },
    { id: 'foreign', type: 'jira.projects', config: { site: 'foreign' } },
    { id: 'dynamic', type: 'jira.projects', config: { site: '{{input.site}}' } },
  ])
  assert.deepEqual(jira.map(i => i.nodeId), ['foreign'])
  assert.match(jira[0].message, /站点/)
  assert.doesNotMatch(JSON.stringify(jira), /private/)
  assert.deepEqual(await host.ctx.workflows.list(), [])
})

test('unbinding a project app disables only its schedules, including shared catalogs and mixed workflows', async t => {
  const workflowDir = makeTempDir('project-bindings-')
  const schedule: [string, Record<string, string>] = ['trigger.schedule', { cron: '0 9 29 2 *' }]
  writeSteps(workflowDir, 'jira', schedule, ['jira.projects'], ['jira.get', { issue: 'APP-1' }])
  writeSteps(workflowDir, 'tapd', schedule, ['tapd.projects'])
  writeSteps(workflowDir, 'both', schedule, ['jira.syncProjects'], ['tapd.list', { project: '42', kind: 'bug' }])
  writeSteps(workflowDir, 'manual', ['tapd.projects'])
  const host = await hostFor(t, { workflowDir, enabledPlugins: [...BASE_ENABLED, 'flowx-schedule', 'flowx-apps',
    'flowx-app-jira', 'flowx-app-tapd'],
    plugins: { 'flowx-app-jira': { allowToken: true } } })
  const network = globalThis.fetch
  let offline = false
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url.startsWith(host.base)) return network(url, init)
    if (offline) throw new Error('offline')
    if (url === 'https://jira.example.org/rest/api/2/myself') return Response.json({ displayName: 'Test' })
    assert.equal(url, 'https://api.tapd.cn/users/info')
    return Response.json({ status: 1, data: { nick: 'Test' } })
  })
  const app = (id: string, action: string, confirmation?: string) => host.url('/api/apps/' + id + '/' + action, {
    method: 'POST', headers: { 'x-flowx-apps': '1' },
    body: action === 'bind' ? { token: 'test-token', ...(id === 'jira' && { url: 'https://jira.example.org' }) } : { confirmation },
  })
  const preview = async (id: string) => (await app(id, 'disconnect-preview')).json()
  const enable = (id: string) => host.url('/api/workflows/' + id + '/triggers', { method: 'PUT', body: { enabled: true } })
  const status = () => ['jira', 'tapd', 'both', 'manual'].map(id => host.ctx.definitions.triggersEnabled(id))
  assert.deepEqual(status(), [false, false, false, true])
  const bind = async (id: string) => (await (await app(id, 'bind')).json()).workflowsToEnable
  const pending = async () => {
    const { workflows } = await host.json('/api/workflows?checks=1')
    return workflows.flatMap((w: { id: string; needsManualEnable: boolean }) => w.needsManualEnable ? [w.id] : [])
  }
  assert.deepEqual(await bind('jira'), [{ id: 'jira', title: 'jira' }])
  assert.deepEqual(await pending(), ['jira'])
  assert.deepEqual(await bind('tapd'), [{ id: 'both', title: 'both' }, { id: 'tapd', title: 'tapd' }])
  assert.deepEqual(await pending(), ['both', 'jira', 'tapd'])
  const empty = await preview('jira')
  assert.deepEqual(empty.workflows, [])
  host.ctx.definitions.setDisplayTitle('jira', '事项日报')
  for (const id of ['jira', 'tapd', 'both']) assert.ok((await enable(id)).ok)
  assert.deepEqual(await pending(), [])
  for (const id of ['tapd', 'jira']) assert.ok((await app(id, 'disconnect')).ok)
  assert.deepEqual(await bind('tapd'), [{ id: 'tapd', title: 'tapd' }])
  assert.deepEqual(await bind('jira'), [{ id: 'both', title: 'both' }, { id: 'jira', title: '事项日报' }])
  assert.equal(await bind('tapd'), undefined, 'a second bind does not repeat the reminder')
  assert.deepEqual(status(), [false, false, false, true])
  for (const id of ['jira', 'tapd', 'both']) assert.ok((await enable(id)).ok)
  assert.equal((await expectJson(app('jira', 'disconnect', empty.fingerprint), 409)).error.code, 'APP_WORKFLOWS_CHANGED')
  assert.equal(host.ctx.apps.hasBinding('jira'), true)
  offline = true
  await expectStatus(app('jira', 'probe'), 502)
  const plan = await preview('jira')
  assert.deepEqual(plan.workflows, [{ id: 'both', title: 'both' }, { id: 'jira', title: '事项日报' }])
  assert.deepEqual(status(), [true, true, true, true])
  assert.ok((await app('jira', 'disconnect', plan.fingerprint)).ok)
  assert.deepEqual(status(), [false, true, false, true])
  assert.deepEqual((await preview('tapd')).workflows, [{ id: 'tapd', title: 'tapd' }])
  assert.match((await (await enable('both')).json()).error.message, /Jira 未绑定/)
  offline = false
  assert.deepEqual((await (await app('jira', 'bind')).json()).workflowsToEnable, plan.workflows)
  assert.equal((await (await app('jira', 'probe')).json()).workflowsToEnable, undefined)
  assert.deepEqual(status(), [false, true, false, true])
  assert.ok((await enable('both')).ok)
  assert.ok((await app('tapd', 'disconnect')).ok)
  assert.deepEqual(status(), [false, false, false, true])
  assert.match((await (await enable('both')).json()).error.message, /TAPD 未绑定/)
  assert.deepEqual((await (await app('tapd', 'bind')).json()).workflowsToEnable,
    [{ id: 'both', title: 'both' }, { id: 'tapd', title: 'tapd' }])
  assert.deepEqual(status(), [false, false, false, true])
  assert.ok((await enable('tapd')).ok)
  assert.deepEqual(status(), [false, true, false, true])
  const { definitions } = host.ctx
  definitions.setTriggersEnabled('tapd', false)
  definitions.saveGraph({ id: 'both', ...chain([timer, delay]) })
  assert.ok((await app('tapd', 'disconnect')).ok)
  assert.equal((await (await app('tapd', 'bind')).json()).workflowsToEnable, undefined,
    'manual off and workflows that no longer use the app do not appear')
  assert.deepEqual(await pending(), ['jira'])
  definitions.deleteGraph('jira')
  assert.equal(definitions.triggerPauses().has('jira'), false)
  assert.equal((await (await app('jira', 'bind')).json()).workflowsToEnable, undefined)
  assert.deepEqual(await host.ctx.workflows.list(), [])
})
