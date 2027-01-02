import test from 'node:test'
import assert from 'node:assert/strict'
import { BASE_ENABLED, hostFor } from './host-helpers.ts'
import { openFlowxDatabase } from '../packages/sqlite/src/index.ts'
import { makeTempDir, writeSteps } from './helpers.ts'

const post = { method: 'POST', headers: { 'x-flowx-apps': '1' } }
const enabled = [...BASE_ENABLED, 'flowx-apps']
const names = ['syncProjects', 'syncIssues', 'projects', 'issues', 'list', 'get', 'comment', 'assign', 'transition']

test('the distribution has one plugin per product, including nodes hidden until binding', async t => {
  const h = await hostFor(t, { enabledPlugins: null })
  const { plugins } = await (await h.url('/api/plugins')).json()
  const products = {
    'flowx-app-jira': names.map(name => 'jira.' + name),
    'flowx-app-tapd': names.map(name => 'tapd.' + name),
    'flowx-app-weixin': ['weixin.send', 'weixin.receive'],
    'flowx-agent': ['agent.call', 'agent.queue', 'agent.sessions', 'agent.personal.briefing', 'agent.personal.delegate',
      'agent.personal.memory', 'agent.personal.goal'],
  }
  const ids = plugins.map((p: { name: string }) => p.name)
    .filter((name: string) => /^flowx-(?:app-|node-)?(?:jira|tapd|weixin|agent)$/.test(name))
  assert.deepEqual(ids.sort(), Object.keys(products).sort())
  for (const [id, types] of Object.entries(products)) {
    assert.deepEqual(h.host.ctx.nodes.pluginTypes(id), new Set(types), id)
  }
})

test('Apps alone owns no project endpoints, tables or workflow nodes', async t => {
  const h = await hostFor(t, { enabledPlugins: enabled })
  const { nodes } = await (await h.url('/api/nodes')).json()
  assert.equal(nodes.some((n: { name: string }) => /^(apps|jira|tapd)\./.test(n.name)), false)
  assert.equal((await h.url('/api/apps/jira/catalog', post)).status, 404)
  const db = openFlowxDatabase(h.dataDir)
  assert.equal(db.prepare("SELECT count(*) AS n FROM sqlite_master WHERE name LIKE 'app_catalog%'").get()?.n, 0)
  assert.equal('catalog' in h.host.ctx.apps, false)
})

for (const id of ['jira', 'tapd']) {
  test(id + ' has a standalone palette with provider-specific inputs and no app selector', async t => {
    const h = await hostFor(t, { enabledPlugins: [...enabled, 'flowx-app-' + id] })
    const { nodes } = await (await h.url('/api/nodes')).json()
    const owned = nodes.filter((n: { name: string }) => /^(apps|jira|tapd)\./.test(n.name))
    assert.deepEqual(owned.map((n: { name: string }) => n.name).sort(), names.map(name => id + '.' + name).sort())
    for (const node of owned) {
      assert.equal(node.plugin, 'flowx-app-' + id)
      assert.ok(node.builtin)
      assert.equal('app' in node.inputSchema.properties, false)
      assert.equal('site' in node.inputSchema.properties, id === 'jira')
      assert.equal(node.effect, /\.(assign|comment|transition)$/.test(node.name) ? 'external' : 'idempotent')
      for (const field of Object.values(node.inputSchema.properties) as { appOptions?: { app: string } }[]) {
        if (field.appOptions) assert.equal(field.appOptions.app, id)
      }
    }
  })
}

test('TAPD selects workflow targets and project members, validates live writes, and preserves issue kinds', async t => {
  const workflowDir = makeTempDir('tapd-nodes-')
  const target = { project: '42', kind: 'story', issue: '11' }
  writeSteps(workflowDir, 'edit', ['tapd.list', { project: '42', kind: 'story' }],
    ['tapd.get', { ...target, issue: '{{step1.items.0.id}}' }],
    ['tapd.transition', { ...target, transition: '{{step2.transitions.0.to}}' }],
    ['tapd.comment', { ...target, body: '{{step2.title}}' }],
    ['tapd.assign', { ...target, kind: 'bug', assignee: 'alex' }])
  const h = await hostFor(t, { workflowDir, enabledPlugins: [...enabled, 'flowx-app-tapd'] })
  const network = globalThis.fetch
  const writes: [string, Record<string, string>][] = []
  const ok = (data: unknown) => Response.json({ status: 1, data })
  const item = { id: '11', workspace_id: '42', status: 'new', name: 'Feature', workitem_type_id: '71' }
  let closed = false
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url.startsWith(h.base)) return network(url, init)
    const { pathname, searchParams } = new URL(url)
    assert.equal(init.redirect, 'error')
    if (init.method === 'POST') {
      writes.push([pathname, Object.fromEntries(init.body as URLSearchParams)])
      return ok({})
    }
    switch (pathname) {
      case '/users/info': return ok({ nick: 'sam' })
      case '/workspaces/get_workspace_info': return ok({ Workspace: { id: '42', name: 'Demo' } })
      case '/workspaces/users': return ok([{ UserWorkspace: { user: 'alex', name: 'Alex' } }])
      case '/stories': return ok([{ Story: item }])
      case '/bugs': return ok([{ Bug: item }])
      case '/workflows/status_map': return ok({ new: '新增', done: '完成' })
      case '/workflows/all_transitions':
        assert.equal(searchParams.get('workitem_type_id'), '71')
        return ok([{ StepPrevious: closed ? 'old' : 'new', StepNext: 'done' }])
      default: throw new Error('unexpected endpoint')
    }
  })
  assert.ok((await h.url('/api/apps/tapd/bind', { ...post, body: { token: 'synthetic-token' } })).ok)
  const options = async (field: string) => (await (await h.url('/api/apps/tapd/options',
    { ...post, body: { ...target, field } })).json()).items
  assert.deepEqual(await options('transition'), [{ value: 'done', label: '完成', description: 'done' }])
  assert.equal((await options('assignee'))[0].value, 'alex')
  const { workflows, tapd } = h.host.ctx
  const { runId } = await (await h.url('/api/runs', { method: 'POST', body: { definitionId: 'edit', input: {} } })).json()
  await workflows.waitForIdle()
  const run = await workflows.get(runId)
  assert.equal(run?.status, 'completed', run?.error?.message)
  assert.deepEqual(writes.map(([path]) => path), ['/stories', '/comments', '/bugs'])
  assert.equal(writes[0][1].status, 'done')
  assert.equal(writes[0][1].is_validate_workflow_access, '1')
  assert.deepEqual(writes[1][1], { workspace_id: '42', author: 'sam', entry_type: 'stories', entry_id: '11', description: 'Feature' })
  assert.equal(writes[2][1].current_owner, 'alex;')
  closed = true
  const signal = new AbortController().signal
  await assert.rejects(tapd.change(target, { action: 'transition', transition: 'done' }, signal), /目标状态/)
  await assert.rejects(tapd.change(target, { action: 'assign', assignee: 'other' }, signal), /项目/)
  assert.equal(writes.length, 3)
  assert.doesNotMatch(JSON.stringify(await workflows.getEvents(runId)), /synthetic-token/)
})
