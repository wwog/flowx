import test from 'node:test'
import assert from 'node:assert/strict'
import { connectionStore } from '../packages/apps/src/store.ts'
import { BASE_ENABLED, startExampleHost } from './host-helpers.ts'
import { makeTempDir, sleep, writeGraph, writeSteps } from './helpers.ts'

const enabledPlugins = [...BASE_ENABLED, 'flowx-apps', 'flowx-app-jira', 'flowx-node-jira', 'flowx-node-js']
const owner = 'flowx-app-jira:jira'
const grant = {
  method: 'oauth' as const, clientId: 'test', redirectUri: 'http://localhost/callback',
  label: 'Team', resourceIds: ['cloud-1'], resourceNames: { 'cloud-1': 'Team' },
  writableResourceIds: ['cloud-1'], accountName: 'Alex', accessToken: 'synthetic-jira-grant', expiresAt: Date.now() + 3600000,
}
const project = { key: 'APP', name: 'Application' }
const issue = { key: 'APP-1', fields: { project, summary: 'Task', description: 'Work',
  status: { name: 'Open' }, assignee: { displayName: 'Sam', accountId: 'abc' } } }
const post = { method: 'POST', headers: { 'x-flowx-apps': '1' } }
const api = 'https://api.atlassian.com/ex/jira/cloud-1/rest/api/2/'

test('Jira retries a rate-limited read but interrupts an unacknowledged comment', async t => {
  const workflowDir = makeTempDir('jira-retry-')
  writeGraph(workflowDir, { id: 'jira-retry', graph: {
    nodes: [
      { id: 'read', type: 'jira.get', config: { issue: 'APP-1' }, retry: { initialDelayMs: 5 } },
      { id: 'write', type: 'jira.comment', config: { issue: '{{read.id}}', body: 'review' } },
    ],
    edges: [{ id: 'next', from: 'read', to: 'write' }],
  } })
  const h = await startExampleHost({ enabledPlugins, workflowDir })
  t.after(() => h.host.stop())
  connectionStore(h.dataDir).save(owner, grant)
  let reads = 0
  let writes = 0
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.ok(url.startsWith(api))
    if (init.method === 'POST') {
      writes++
      throw new Error('connection closed before acknowledgement')
    }
    if (++reads === 1) return new Response(null, { status: 429, headers: { 'retry-after': '0' } })
    if (url.endsWith('/transitions')) return Response.json({ transitions: [] })
    return Response.json(issue)
  })
  const { workflows } = h.host.ctx
  const { runId } = await workflows.start('jira-retry')
  await workflows.waitForIdle()
  for (let i = 0; i < 100 && (await workflows.get(runId))?.status === 'retry_wait'; i++) {
    await sleep(10)
    await workflows.waitForIdle()
  }
  const run = (await workflows.get(runId))!
  assert.equal(run.status, 'interrupted', run.error?.message)
  assert.equal(run.error?.kind, 'uncertain')
  assert.equal(run.interruption?.canConfirm, true)
  assert.equal(writes, 1)
  const events = await workflows.getEvents(runId)
  assert.deepEqual(events.filter(e => e.type === 'run/retry-scheduled').map(e => e.data.node), ['jira.get'])
})

test('Apps restricts paginated Jira browsing to the bound site and selected project', async t => {
  const h = await startExampleHost({ enabledPlugins })
  t.after(() => h.host.stop())
  const call = (action: string, body: object) => h.url('/api/apps/jira/' + action, { ...post, body })
  const selected = { site: 'cloud-1', project: 'APP' }
  assert.equal((await call('projects', selected)).status, 409)
  connectionStore(h.dataDir).save(owner, grant)
  const network = globalThis.fetch
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url.startsWith(h.base)) return network(url, init)
    assert.ok(url.startsWith(api))
    assert.equal(new Headers(init.headers).get('authorization'), 'Bearer ' + grant.accessToken)
    if (url.startsWith(api + 'project/search?')) return Response.json({ values: [project], isLast: true })
    if (url === api + 'project/APP') return Response.json(project)
    if (url.endsWith('/transitions')) return Response.json({ transitions: [{ id: '21', name: 'Close', to: { name: 'Done' } }] })
    if (url.startsWith(api + 'user/assignable/search?')) {
      const params = new URL(url).searchParams
      assert.equal(params.get('issueKey'), 'APP-1')
      assert.equal(params.get('query'), 'Sam')
      return Response.json([{ accountId: 'abc', displayName: 'Sam' }, { accountId: 'old', active: false }])
    }
    if (url.startsWith(api + 'issue/APP-1?')) return Response.json(issue)
    assert.ok(url.startsWith(api + 'search/jql?'))
    const params = new URL(url).searchParams
    assert.match(params.get('jql')!, /^project = "APP" ORDER BY updated DESC/)
    if (params.has('nextPageToken')) {
      assert.equal(params.get('nextPageToken'), 'page+two')
      return Response.json({ issues: [], isLast: true })
    }
    return Response.json({ issues: [issue], nextPageToken: 'page+two' })
  })
  assert.equal((await h.url('/api/apps/jira/projects', { method: 'POST' })).status, 403)
  assert.equal((await call('projects', { site: 'https://other.example.org' })).status, 400)
  assert.equal((await call('issues', { ...selected, project: 'APP" OR 1=1' })).status, 400)
  assert.deepEqual(await (await call('projects', selected)).json(), [{ ...project, site: selected.site }])
  const options = async (field: string, args = {}) =>
    (await call('options', { ...selected, issue: 'APP-1', field, ...args })).json()
  assert.deepEqual((await options('site')).items, [{ value: 'cloud-1', label: 'Team', description: 'Alex' }])
  assert.equal((await options('project', { site: '' })).items[0].label, 'APP · Application')
  assert.equal((await options('issue')).items[0].label, 'APP-1 · Task')
  assert.equal((await options('issue', { cursor: 'page+two' })).items.length, 0)
  assert.equal((await options('transition')).items[0].label, 'Done · Close')
  assert.deepEqual((await options('assignee', { search: 'Sam' })).items, [{ value: 'abc', label: 'Sam', description: 'abc' }])
  assert.equal((await call('options', { field: 'project', site: 'other' })).status, 400)
  assert.equal((await call('options', { field: 'assignee', project: 'OTHER', issue: 'APP-1' })).status, 400)
  const page = await (await call('issues', selected)).json()
  assert.equal(page.items[0].assignee, 'Sam')
  assert.equal(page.items[0].status, 'Open')
  assert.equal(page.next, 'page+two')
  assert.deepEqual(await (await call('issues', { ...selected, cursor: page.next })).json(), { items: [] })
  assert.equal((await call('issue', { ...selected, id: 'OTHER-1' })).status, 400)
  assert.equal((await (await call('issue', { ...selected, id: 'APP-1' })).json()).description, 'Work')
})

test('Jira workflow reads, transitions, comments, assigns and blocks ambiguous or stale writes', async t => {
  const workflowDir = makeTempDir('jira-nodes-')
  writeSteps(workflowDir, 'jira-steps', ['jira.list', { site: 'Team', project: 'APP' }],
    ['jira.get', { project: '', issue: 'APP-1' }], ['jira.transition', { issue: '{{step2.id}}', transition: 'Done' }],
    ['js', { code: 'return { comment: ctx.step2.title + " · " + ctx.prev.action + " · " + ctx.input.note }' }],
    ['jira.comment', { site: '{{step2.site}}', project: '{{step1.project}}', issue: '{{step2.id}}', body: '{{step4.comment}}' }],
    ['jira.assign', { issue: '{{step2.id}}', assignee: '{{step2.assigneeId}}' }])
  const h = await startExampleHost({ enabledPlugins, workflowDir })
  t.after(() => h.host.stop())
  const ctx = h.host.ctx
  const store = connectionStore(h.dataDir)
  store.save(owner, grant)
  const writes: unknown[] = []
  const network = globalThis.fetch
  let stale = false
  const options = [{ id: '11', name: 'Close', to: { name: 'Done' } }]
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url.startsWith(h.base)) return network(url, init)
    assert.ok(url.startsWith(api))
    assert.equal(init.redirect, 'error')
    assert.equal(new Headers(init.headers).get('authorization'), 'Bearer ' + grant.accessToken)
    if (init.method === 'POST' || init.method === 'PUT') {
      writes.push([url.slice(api.length), init.method, JSON.parse(String(init.body))])
      return new Response(null, { status: url.endsWith('comment') ? 201 : 204 })
    }
    if (url.endsWith('/transitions')) return Response.json({ transitions: options })
    if (url.startsWith(api + 'project/')) return Response.json(project)
    if (url.startsWith(api + 'search/jql?')) return Response.json({ issues: [issue], isLast: true })
    if (stale) store.remove(owner)
    return Response.json(issue)
  })
  for (const name of ['list', 'get', 'transition', 'assign', 'comment']) {
    const node = ctx.nodes.get('jira.' + name)!
    assert.equal(node.effect, ['list', 'get'].includes(name) ? 'idempotent' : 'external')
    assert.equal(node.builtin, true)
  }
  const { runId } = await (await h.url('/api/runs', { method: 'POST', body: { definitionId: 'jira-steps', input: { note: 'Reviewed' } } })).json()
  await ctx.workflows.waitForIdle()
  const run = await ctx.workflows.get(runId)
  assert.equal(run?.status, 'completed', run?.error?.message)
  assert.deepEqual(writes, [
    ['issue/APP-1/transitions', 'POST', { transition: { id: '11' } }],
    ['issue/APP-1/comment', 'POST', { body: 'Task · transition · Reviewed' }],
    ['issue/APP-1/assignee', 'PUT', { accountId: 'abc' }],
  ])
  assert.doesNotMatch(JSON.stringify(await ctx.workflows.getEvents(runId)), /synthetic-jira-grant/)
  await assert.rejects(ctx.jira.change({ project: 'OTHER', issue: 'APP-1' },
    { action: 'comment', body: 'no' }, new AbortController().signal), /不匹配/)
  const change = () => ctx.jira.change({ issue: 'APP-1' }, { action: 'transition', transition: 'Done' }, new AbortController().signal)
  options.push({ id: '22', name: 'Resolve', to: { name: 'Done' } })
  await assert.rejects(change(), /唯一/)
  options.pop()
  store.save(owner, { ...grant, writableResourceIds: ['another-site'] })
  assert.match(await (await h.url('/api/apps')).text(), /"reauthorize":true/)
  await assert.rejects(change(), /重新授权/)
  store.save(owner, grant)
  stale = true
  await assert.rejects(change(), /连接 Jira/)
  assert.equal(writes.length, 3)
})
