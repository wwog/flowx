import test from 'node:test'
import assert from 'node:assert/strict'
import { openFlowxDatabase } from '../packages/sqlite/src/index.ts'
import { BASE_ENABLED, startExampleHost, type TestHost } from './host-helpers.ts'
import { makeTempDir, sleep, writeSteps } from './helpers.ts'

const post = { method: 'POST', headers: { 'x-flowx-apps': '1' } }
const enabledPlugins = ['flowx-server', 'flowx-apps', 'flowx-app-tapd', 'flowx-app-jira']

async function catalog(h: TestHost, app: string, body: object, mode = 'sync') {
  const get = async (mode: string) => {
    const response = await h.url('/api/apps/' + app + '/catalog', { ...post, body: { ...body, mode } })
    assert.ok(response.ok, await response.clone().text())
    return response.json()
  }
  let page = await get(mode)
  for (let n = 0; page.syncing && n < 100; n++) {
    await sleep(5)
    page = await get('local')
  }
  assert.equal(page.syncing, false)
  return page
}

test('TAPD discovers projects without a project ID and syncs independently scoped issue types and details', async t => {
  let h = await startExampleHost({ enabledPlugins })
  t.after(() => h.host.stop())
  const network = globalThis.fetch
  let denied = false
  let offline = false
  let removed = false
  let state = 'planning'
  let calls = 0
  const work = { id: '42', name: 'Mobile' }
  const project = { project: '42', site: '' }
  const upstream = (data: unknown) => Response.json({ status: 1, data })
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url.startsWith(h.base)) return network(url, init)
    calls++
    if (offline) throw new Error('no network')
    const { pathname, searchParams: q } = new URL(url)
    if (pathname === '/users/info') return upstream({ nick: 'Alex', company_id: '123' })
    if (pathname === '/workspaces/user_participant_projects') {
      assert.equal(q.get('nick'), 'Alex')
      assert.equal(q.get('company_id'), '123')
      return upstream(removed ? [] : [{ Workspace: work }])
    }
    assert.equal(q.get('workspace_id'), '42')
    if (pathname === '/workspaces/get_workspace_info') return upstream({ Workspace: work })
    if (pathname === '/workflows/status_map') return upstream({ planning: '规划中', closed: '已关闭' })
    if (!q.has('id')) assert.equal(q.get('order'), 'modified desc')
    const common = { id: '22', workspace_id: '42', modified: '2026-12-01 10:25:15', description: 'only in detail' }
    if (pathname === '/stories') return upstream([{ Story: { ...common, name: 'Story', owner: 'A;B;', status: state } }])
    if (pathname === '/tasks') return denied ? Response.json({ info: 'no permission' }, { status: 422 }) :
      upstream([{ Task: { ...common, name: 'Task', status: 'done' } }])
    assert.equal(pathname, '/bugs')
    return upstream([{ Bug: { ...common, title: 'Bug', current_owner: 'Sam', status: 'closed' } }])
  })
  const bind = () => h.url('/api/apps/tapd/bind', { ...post, body: { token: 'private-test' } })
  assert.ok((await bind()).ok)
  assert.deepEqual((await catalog(h, 'tapd', {})).items, [{ site: '', key: '42', name: 'Mobile' }])
  const result = await catalog(h, 'tapd', project)
  assert.equal(result.total, 3)
  assert.deepEqual(result.items.map((x: any) => [x.kind, x.title, x.status, x.assignee]), [
    ['bug', 'Bug', '已关闭', 'Sam'], ['story', 'Story', '规划中', 'A、B'], ['task', 'Task', '已完成', ''],
  ])
  assert.doesNotMatch(JSON.stringify(result), /only in detail|private-test/)
  const previous = calls
  const page = await catalog(h, 'tapd', { ...project, limit: 1, offset: 1 }, 'local')
  assert.equal(page.total, 3)
  assert.deepEqual(page.items.map((row: { kind: string }) => row.kind), ['story'])
  await h.host.stop()
  h = await startExampleHost({ dataDir: h.dataDir, enabledPlugins })
  assert.equal((await catalog(h, 'tapd', { ...project, type: '需求', search: 'story' }, 'local')).items.length, 1)
  assert.equal(calls, previous)
  state = 'closed'
  const detail = await h.url('/api/apps/tapd/issue', { ...post, body: { ...project, id: '22', kind: 'story' } })
  assert.equal((await detail.json()).description, 'only in detail')
  assert.equal((await catalog(h, 'tapd', { ...project, type: '需求' }, 'local')).items[0].status, '已关闭')
  denied = true
  const partial = await catalog(h, 'tapd', project, 'full')
  assert.deepEqual(partial.warnings, ['任务无读取权限'])
  assert.equal(partial.total, 2)
  offline = true
  const cached = await catalog(h, 'tapd', project, 'full')
  assert.equal(cached.total, 2)
  assert.match(cached.warnings.join(''), /无法核实/)
  offline = false
  removed = true
  assert.equal((await catalog(h, 'tapd', {}, 'full')).total, 0)
  assert.equal((await catalog(h, 'tapd', project, 'local')).total, 0)
  await catalog(h, 'tapd', project, 'full')
  assert.ok((await bind()).ok)
  assert.equal((await catalog(h, 'tapd', project, 'local')).total, 0)
})

test('Jira incremental refresh stops after crossing the watermark and full sync reconciles deletions', async t => {
  const h = await startExampleHost({ enabledPlugins, plugins: { 'flowx-app-jira': { allowToken: true } } })
  t.after(() => h.host.stop())
  const site = 'https://team.atlassian.net'
  const selection = { site, project: 'APP' }
  const network = globalThis.fetch
  let calls = 0
  let changed = false
  let removed = false
  const project = { key: 'APP', name: 'App' }
  const started = Promise.withResolvers<void>()
  const finish = Promise.withResolvers<void>()
  let delayed = false
  const issue = (id: number, updated: string) => ({ key: 'APP-' + id, fields: {
    project, summary: 'Task ' + id, status: { name: changed ? 'Done' : 'Open' }, updated,
  } })
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url.startsWith(h.base)) return network(url, init)
    if (url.endsWith('/myself')) return Response.json({ displayName: 'Sam' })
    if (url.endsWith('/project/APP')) return Response.json(project)
    if (url.includes('/issue/APP-1?')) return Response.json(issue(1, '2026-01-01T00:00:00Z'))
    if (url.endsWith('/issue/APP-1/transitions')) {
      if (init.method !== 'POST') return Response.json({ transitions: [{ id: '3', name: 'Close', to: { name: 'Done' } }] })
      changed = true
      return new Response(null, { status: 204 })
    }
    calls++
    if (delayed) {
      started.resolve()
      await finish.promise
    }
    const params = new URL(url).searchParams
    assert.match(params.get('jql')!, /ORDER BY updated DESC/)
    if (params.has('nextPageToken')) return Response.json({ issues: [issue(3, '2025-01-01T01:00:00Z')], isLast: true })
    return Response.json({ issues: [issue(1, changed ? '2026-02-02T00:00:00Z' : '2026-01-01T00:00:00Z'),
      issue(2, '2025-12-01T00:00:00Z')], nextPageToken: removed ? undefined : 'next' })
  })
  assert.ok((await h.url('/api/apps/jira/bind', { ...post, body: { url: site, token: 'local-test' } })).ok)
  const first = await catalog(h, 'jira', selection)
  assert.equal(first.total, 3)
  assert.equal(calls, 2)
  await h.host.ctx.jira.change({ site, issue: 'APP-1' }, { action: 'transition', transition: 'Done' },
    new AbortController().signal)
  const db = openFlowxDatabase(h.dataDir)
  db.exec('UPDATE app_catalog_sync SET checked=1, reconciled=1')
  const local = await (await h.url('/api/apps/jira/catalog', { ...post, body: selection })).json()
  assert.equal(local.syncing, false)
  assert.equal(local.items[0].status, 'Open')
  assert.equal(calls, 2)
  const delta = await catalog(h, 'jira', selection)
  assert.equal(delta.items[0].status, 'Done')
  assert.equal(delta.items[2].status, 'Open')
  assert.equal(calls, 3)
  removed = true
  assert.equal((await catalog(h, 'jira', selection, 'full')).total, 2)
  delayed = true
  const pending = await h.url('/api/apps/jira/catalog', { ...post, body: { ...selection, mode: 'full' } })
  assert.ok((await pending.json()).syncing)
  await started.promise
  assert.ok((await h.url('/api/apps/jira/disconnect', post)).ok)
  finish.resolve()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(db.prepare('SELECT count(*) AS n FROM app_catalog').get()?.n, 0)
  assert.equal(db.prepare('SELECT count(*) AS n FROM app_catalog_sync').get()?.n, 0)
})

test('Apps workflow nodes wait for sync, query locally, keep kind identity and surface partial and total failures', async t => {
  const workflowDir = makeTempDir('apps-sync-')
  const app = 'tapd'
  writeSteps(workflowDir, 'sync',
    ['apps.syncProjects', { app }], ['apps.projects', { app: '{{step1.app}}' }],
    ['apps.syncIssues', { app, project: '{{step2.items.0.key}}', full: '{{input.full}}' }],
    ['apps.issues', { app, project: '{{step3.project}}', type: '需求' }],
    ['apps.get', { app, project: '{{step4.project}}', kind: '{{step4.items.0.kind}}', issue: '{{step4.items.0.id}}' }])
  writeSteps(workflowDir, 'local', ['apps.issues', { app, project: '42', limit: 1 }])
  const h = await startExampleHost({ workflowDir, enabledPlugins: [...BASE_ENABLED, 'flowx-apps', 'flowx-node-apps', 'flowx-app-tapd'] })
  t.after(() => h.host.stop())
  const network = globalThis.fetch
  let calls = 0
  let offline = false
  const ok = (data: unknown) => Response.json({ status: 1, data })
  const row = { id: '11', workspace_id: '42', modified: '2026-01-01 10:00:00' }
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url.startsWith(h.base)) return network(url, init)
    calls++
    if (offline) throw new Error('offline')
    const workspace = { Workspace: { id: '42', name: 'Demo' } }
    const { pathname, searchParams } = new URL(url)
    switch (pathname) {
      case '/users/info': return ok({ nick: 'Alex' })
      case '/workspaces/user_participant_projects': return ok([workspace])
      case '/workspaces/get_workspace_info': return ok(workspace)
      case '/stories': return ok([{ Story: { ...row, name: 'Feature', description: searchParams.has('id') ? 'Live' : '' } }])
      case '/bugs': return ok([{ Bug: { ...row, title: 'Bug' } }])
      case '/tasks': return new Response(null, { status: 403 })
      default: throw new Error('unexpected upstream call')
    }
  })
  assert.ok((await h.url('/api/apps/tapd/bind', { ...post, body: { token: 'test-grant' } })).ok)
  const { workflows } = h.host.ctx
  const run = async (definitionId: string) => {
    const { runId } = await (await h.url('/api/runs', { method: 'POST', body: { definitionId, input: { full: true } } })).json()
    await workflows.waitForIdle()
    return (await workflows.get(runId))!
  }
  const result = await run('sync')
  assert.equal(result.status, 'completed', result.error?.message)
  assert.deepEqual(result.output, { app, project: '42', site: '', id: '11', title: 'Feature', kind: 'story',
    type: '需求', status: '', statusKey: '', assignee: '', updated: row.modified, description: 'Live' })
  const events = await workflows.getEvents(result.runId)
  assert.match(JSON.stringify(events), /任务无读取权限/)
  assert.doesNotMatch(JSON.stringify(events), /test-grant/)
  const before = calls
  offline = true
  const options = async (field: string, args = {}) => (await h.url('/api/apps/tapd/options', {
    ...post, body: { catalog: true, field, ...args },
  })).json()
  assert.equal((await options('project')).items[0].value, '42')
  assert.equal((await options('kind', { project: '42' })).items[0].value, 'story')
  const issue = await options('issue', { project: '42', kind: 'story' })
  assert.equal(issue.items.length, 1)
  assert.match(issue.items[0].label, /Feature/)
  const local = await run('local')
  assert.equal(local.status, 'completed')
  assert.equal((local.output as { next: number }).next, 1)
  assert.equal(calls, before)
  const failed = await run('sync')
  assert.equal(failed.status, 'failed')
  assert.match(failed.error!.message, /同步失败/)
})
