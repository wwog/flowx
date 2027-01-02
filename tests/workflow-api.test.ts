import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expectFields, expectLength } from './assertions.ts'
import { BASE_ENABLED, expectJson, expectStatus, hostFor, startExampleHost } from './host-helpers.ts'
import { makeTempDir, writeConfirmation, writeLoopWorkflow } from './helpers.ts'

test('import checks this host without running steps, rewriting foreign references or rejecting templates', async t => {
  const h = await hostFor(t, { enabledPlugins: [...BASE_ENABLED, 'flowx-agent', 'flowx-agent-codex'] })
  const { projects } = await h.json('/api/agent')
  const nodes = [
    { id: 'greet', type: 'agent.call', config: { project: 'other-machine', text: '{{input.weather}}' } },
    { id: 'lookup', type: 'agent.sessions', config: { project: 'other-machine', taskKey: 'morning' } },
    { id: 'valid', type: 'agent.call', config: { project: projects[0].id, text: 'hello' } },
    { id: 'free', type: 'agent.call', config: { text: 'hello' } },
    { id: 'dynamic', type: 'agent.call', config: { project: '{{input.project}}', provider: '{{input.provider}}',
      text: 'hello', issue: '{{input.issue}}' } },
    { id: 'resume', type: 'agent.call', config: { strategy: 'resume', chat: 'remote-chat', text: 'hello' } },
    { id: 'provider', type: 'agent.call', config: { provider: 'absent', text: 'hello' } },
    { id: 'repo', type: 'agent.queue', config: { worktree: true } },
    { id: 'noProject', type: 'agent.call', config: { text: 'hello' } },
    { id: 'issue', type: 'agent.call', config: { text: 'hello', project: projects[0].id,
      issue: { app: 'jira', project: 'APP', id: 'APP-1' } } },
    { id: 'child', type: 'workflow.call', config: { definitionId: 'foreign-workflow' } },
    { id: 'unknown', type: 'missing.plugin' },
    { id: 'bad', type: 'delay', config: { durationMs: -1 } },
    { id: 'wait', type: 'delay', config: { durationMs: '{{input.delay}}' } },
  ]
  const edges = nodes.slice(1).map((node, i) => ({ id: 'e' + i, from: nodes[i].id, to: node.id }))
  const graph = { nodes, edges }
  const { workflow } = await h.json('/api/workflows/import', { method: 'POST', body: { id: 'shared', graph } })
  assert.deepEqual(workflow.graph, graph)
  const path = '/api/workflows/' + workflow.id
  assert.deepEqual(workflow.check.issues.map((issue: any) => issue.nodeId),
    ['greet', 'lookup', 'resume', 'provider', 'repo', 'issue', 'child', 'unknown', 'bad'])
  assert.match(workflow.check.issues[0].message, /找不到项目/)
  assert.match(workflow.check.issues[2].message, /会话/)
  assert.match(workflow.check.issues[4].message, /worktree/)
  assert.match(workflow.check.issues[5].message, /事项与本地项目绑定不匹配/)
  assert.match(workflow.check.issues[6].message, /子工作流/)
  assert.deepEqual((await h.json(path)).workflow.check, workflow.check)
  assert.deepEqual((await h.json('/api/workflows')).workflows[0].check, workflow.check)
  assert.equal((await h.json(path + '/export')).check, undefined)
  assert.deepEqual(await h.ctx.workflows.list(), [])
  assert.deepEqual((await h.json('/api/agent')).chats, [])
  const saved = await h.url(path + '/graph', { method: 'PUT', body: { nodes: [nodes[3]], edges: [] } })
  assert.deepEqual((await saved.json()).workflow.check.issues, [])
})

test('workflow files round-trip the current title and graph without reusing identity or enabling timers', async (t) => {
  const workflowDir = makeTempDir('workflow-transfer-')
  writeLoopWorkflow(workflowDir)
  const first = await startExampleHost({ workflowDir })
  const { definitions } = first.ctx
  const path = '/api/workflows/loop-test/export'
  const upload = '/api/workflows/import'
  let importedId: string
  try {
    const { nodes, edges } = definitions.load(definitions.get('loop-test')!).graph
    const graph = {
      nodes: [{ id: 'manual', type: 'trigger.schedule', config: { cron: '0 8 * * *' } }, ...nodes.slice(1)],
      edges,
    }
    const source = definitions.saveGraph({ id: 'loop-test', description: '循环与分支', ...graph })
    definitions.setDisplayTitle(source.id, '每日循环')
    await expectStatus(first.url('/api/workflows/missing/export'), 404)
    const response = await expectStatus(first.url(path), 200)
    assert.equal(response.headers.get('content-disposition'), 'attachment; filename="loop-test.flowx.json"')
    const expected = { id: source.id, title: '每日循环', description: source.description, graph }
    const spec = await response.json()
    assert.deepEqual(spec, expected)
    const transfer = async (title: string) => {
      const result = await expectStatus(first.url(upload, { method: 'POST', body: spec }), 200)
      const { workflow } = await result.json() as { workflow: typeof expected & { triggersEnabled: boolean } }
      assert.match(workflow.id, /^workflow-/)
      expectFields(workflow, { title, triggersEnabled: false })
      assert.deepEqual(workflow.graph, graph)
      const file = join(workflowDir, workflow.id + '.flowx.json')
      assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { ...expected, id: workflow.id, title })
      return workflow.id
    }
    importedId = await transfer('每日循环（导入）')
    assert.notEqual(await transfer('每日循环（导入 2）'), importedId)
    assert.equal(definitions.get(source.id)!.revision, source.revision)
    assert.equal(definitions.triggersEnabled(source.id), true)
    assert.deepEqual(await first.ctx.workflows.list({ definitionId: importedId }), [])
    const files = readdirSync(workflowDir)
    for (const body of [null, {}, { ...expected, triggersEnabled: true },
      { ...expected, graph: { nodes, edges: [...edges, { id: 'extra', from: 'repeat', fromPort: 'body', to: 'check' }] } },
    ]) {
      const result = await expectStatus(first.url(upload, { method: 'POST', body }), 400)
      assert.equal((await result.json() as { error: { code: string } }).error.code, 'INVALID_GRAPH')
    }
    assert.deepEqual(readdirSync(workflowDir), files)
    expectLength(definitions.list(), 3)
  } finally {
    await first.stop()
  }
  const restarted = await hostFor(t, { workflowDir, dataDir: first.dataDir })
  assert.equal(restarted.ctx.definitions.triggersEnabled(importedId), false)
  const draft = { id: 'draft', title: '未完成', graph: { nodes: [{ id: 'loop1', type: 'flow.loop' }], edges: [] } }
  const result = await restarted.url(upload, { method: 'POST', body: draft })
  const { workflow } = await result.json() as { workflow: typeof draft }
  assert.notEqual(workflow.id, draft.id)
  assert.deepEqual(await restarted.json(`/api/workflows/${workflow.id}/export`), { ...draft, id: workflow.id })
  await assert.rejects(restarted.ctx.workflows.start(workflow.id), { code: 'INVALID_GRAPH' })
})

test('cloning uses the current title and a new ID, deleting preserves the revision of a waiting run', async (t) => {
  const workflowDir = makeTempDir('workflow-management-')
  const file = join(workflowDir, 'custom-name.flowx.json')
  const graph = {
    nodes: [
      { id: 'cron', type: 'trigger.schedule', config: { cron: '0 8 * * *' }, position: { x: 20, y: 20 } },
      { id: 'ask', type: 'human.confirm', config: { question: 'ok?' }, position: { x: 300, y: 20 } },
    ],
    edges: [{ id: 'start', from: 'cron', to: 'ask' }],
  }
  const original = { id: 'approval', title: '审批', description: '每日审批', graph }
  writeFileSync(file, JSON.stringify(original))
  const first = await startExampleHost({ workflowDir })
  const path = '/api/workflows/approval'
  const { definitions, workflows } = first.ctx
  const revision = definitions.get('approval')!.revision
  const clone = async () => {
    return ((await first.json(`${path}/clone`, { method: 'POST' })) as {
      workflow: typeof original & { revision: string; triggersEnabled: boolean }
    }).workflow
  }
  let copyId: string, runId: string, waitId: string
  try {
    const started = await workflows.start('approval')
    runId = started.runId
    await workflows.waitForIdle()
    waitId = (await workflows.get(runId))!.wait!.waitId
    definitions.setDisplayTitle('approval', '采购')
    const copy = await clone()
    copyId = copy.id
    assert.notEqual(copyId, original.id)
    assert.notEqual(copy.revision, revision)
    expectFields(copy, { title: '采购（副本）', description: original.description })
    assert.deepEqual(copy.graph, original.graph)
    assert.equal(copy.triggersEnabled, false)
    assert.equal(definitions.triggersEnabled('approval'), true)
    assert.deepEqual(await workflows.list({ definitionId: copyId }), [])
    const another = await clone()
    assert.notEqual(another.id, copyId)
    assert.equal(another.title, '采购（副本 2）')
    assert.equal(readFileSync(file, 'utf8'), JSON.stringify(original))
    assert.equal(definitions.get('approval')!.revision, revision)

    definitions.setTriggersEnabled('approval', false)
    await expectStatus(first.url(path, { method: 'DELETE' }), 200)
    assert.equal(existsSync(file), false)
    assert.equal(definitions.get('approval'), undefined)
    assert.equal(definitions.triggersEnabled('approval'), true)
    await expectStatus(first.url(path), 404)
    await expectStatus(first.url(path, { method: 'DELETE' }), 404)
    await expectStatus(first.url(`${path}/clone`, { method: 'POST' }), 404)
    await expectStatus(first.url('/api/runs', { method: 'POST', body: { definitionId: 'approval' } }), 404)
    await expectStatus(first.url(`${path}/graph`, { method: 'PUT', headers: { 'If-Match': '*' }, body: graph }), 412)
  } finally {
    await first.stop()
  }
  const restarted = await hostFor(t, { workflowDir, dataDir: first.dataDir })
  const ctx = restarted.ctx
  expectLength(ctx.definitions.list(), 2)
  assert.equal(ctx.definitions.get('approval'), undefined)
  assert.equal(ctx.definitions.triggersEnabled(copyId), false)
  assert.deepEqual(ctx.definitions.load(ctx.definitions.get(copyId)!).graph, graph)
  await ctx.workflows.resume(waitId, true)
  await ctx.workflows.waitForIdle()
  const detail = await restarted.json(`/api/runs/${runId}`) as {
    run: { status: string }; workflow: typeof original & { revision: string }
  }
  assert.equal(detail.run.status, 'completed')
  assert.equal(detail.workflow.revision, revision)
  assert.deepEqual(detail.workflow.graph, graph)
  assert.equal(detail.workflow.title, '审批')
})

for (const change of ['delete', 'recreate', 'edit'] as const) {
  test(`workflow.disableTriggers respects workflow identity after ${change} and restart`, async t => {
    const first = await startExampleHost()
    const id = 'daily'
    const graph = {
      id,
      nodes: [
        { id: 'timer', type: 'trigger.schedule', config: { cron: '0 9 29 2 *' } },
        { id: 'ask', type: 'human.confirm', config: { question: 'Continue?' } },
        { id: 'off', type: 'workflow.disableTriggers' },
        { id: 'after', type: 'delay', config: { durationMs: 0 } },
      ],
      edges: [{ id: 'a', from: 'timer', to: 'ask' }, { id: 'b', from: 'ask', to: 'off' }, { id: 'c', from: 'off', to: 'after' }],
    }
    let runId: string, waitId: string
    try {
      const { definitions, workflows } = first.ctx
      const original = definitions.saveGraph(graph)
      const trigger = { type: 'schedule', definitionId: id, triggerId: 'timer' }
      runId = (await workflows.start(id, null, { trigger })).runId
      await workflows.waitForIdle()
      waitId = (await workflows.get(runId))!.wait!.waitId
      if (change === 'edit') {
        assert.notEqual(definitions.saveGraph({ ...graph, title: 'Renamed' }).revision, original.revision)
      } else {
        definitions.deleteGraph(id)
        if (change === 'recreate') assert.equal(definitions.saveGraph(graph).revision, original.revision)
      }
    } finally {
      await first.stop()
    }

    const { ctx } = await hostFor(t, { dataDir: first.dataDir, enabledPlugins: [...BASE_ENABLED, 'flowx-schedule'] })
    const schedule = ctx.get<{ nextRuns(): Map<string, string> }>('schedule')!
    assert.equal(schedule.nextRuns().has(id), change === 'recreate', 'only the original workflow owns the waiting run')
    const disabled: string[] = []
    ctx.on('flowx/triggers-disabled', id => disabled.push(id))
    await ctx.workflows.resume(waitId, true)
    await ctx.workflows.waitForIdle()
    const result = await ctx.workflows.get(runId)
    assert.equal(result?.status, 'completed', result?.error?.message)
    assert.deepEqual(result.output, { durationMs: 0 })
    const events = await ctx.workflows.getEvents(runId)
    const step = events.find(e => e.type === 'step/completed' && e.data.node === 'workflow.disableTriggers')
    const same = change === 'edit'
    assert.deepEqual(step?.data.output, same ? { definitionId: id, triggersEnabled: false }
      : { definitionId: id, triggersEnabled: null, skipped: true })
    assert.deepEqual(disabled, same ? [id] : [])
    assert.equal(ctx.definitions.triggersEnabled(id), !same)
    assert.equal(!!ctx.definitions.get(id), change !== 'delete')
  })
}

test('unfinished canvases persist across restarts and cannot start runs until reconnected', async (t) => {
  const workflowDir = makeTempDir('workflow-incomplete-')
  const first = await startExampleHost({ workflowDir })
  const path = '/api/workflows/edit'
  const file = join(workflowDir, 'edit.flowx.json')
  const nodes = ['a', 'b'].map((id) => ({ id, type: 'delay', config: { durationMs: 0 } }))
  const disconnected = { nodes, edges: [] }
  try {
    for (const graph of [
      { nodes: [], edges: [] },
      { nodes: [{ id: 'manual', type: 'trigger.manual' }], edges: [] },
      { nodes: [{ id: 'each', type: 'flow.foreach' }], edges: [] },
      { nodes, edges: [{ id: 'ab', from: 'a', to: 'b' }, { id: 'ba', from: 'b', to: 'a' }] },
      disconnected,
    ]) {
      await expectStatus(first.url(path + '/graph', { method: 'PUT', body: graph }), 200)
      assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')).graph, graph)
      assert.equal((await expectJson(first.url('/api/runs', { method: 'POST', body: { definitionId: 'edit' } }), 400) as { error: { code: string } }).error.code, 'INVALID_GRAPH')
    }
    assert.deepEqual(await first.ctx.workflows.list({ definitionId: 'edit' }), [])
  } finally {
    await first.stop()
  }
  // Rebuild from the workflow file alone, without browser storage or the old database.
  const next = await hostFor(t, { workflowDir })
  const { definitions, workflows } = next.ctx
  const view = await next.json(path) as { workflow: { graph: unknown } }
  assert.deepEqual(view.workflow.graph, disconnected)
  const copy = definitions.cloneGraph('edit')
  assert.deepEqual(definitions.load(copy).graph, disconnected)
  await assert.rejects(workflows.start(copy.id), { code: 'INVALID_GRAPH' })
  const repaired = { nodes, edges: [{ id: 'ab', from: 'a', to: 'b' }] }
  await expectStatus(next.url(path + '/graph', { method: 'PUT', body: repaired }), 200)
  const { runId } = await workflows.start('edit')
  await workflows.waitForIdle()
  assert.equal((await workflows.get(runId))?.status, 'completed')
})

test('revision checks cover the gap between planning and committing a confirmed save', async t => {
  const host = await hostFor(t, { seed: writeConfirmation })
  const { definitions, workflows } = host.ctx
  const id = 'confirmation'
  const current = definitions.get(id)!
  const headers = { 'If-Match': `"${current.revision}"` }
  const path = '/api/workflows/' + id
  const { runId } = await workflows.start(id, { question: 'continue?' })
  await workflows.waitForIdle()
  const list = workflows.activeRuns.bind(workflows)
  const scans = t.mock.method(workflows, 'listSummaries')
  const newer = { id, nodes: [{ id: 'other', type: 'delay', config: { durationMs: 1 } }], edges: [] }
  t.mock.method(workflows, 'activeRuns', (...args: Parameters<typeof list>) => {
    definitions.saveGraph(newer)
    return list(...args)
  }, { times: 1 })
  const result = await host.url(path + '/graph', {
    method: 'PUT', headers, body: { nodes: [{ id: 'changed', type: 'delay' }], edges: [], confirmStop: true },
  })
  assert.equal(scans.mock.callCount(), 0)
  assert.equal(result.status, 412)
  assert.equal((await result.json()).error.code, 'REVISION_CHANGED')
  assert.equal((await workflows.get(runId))!.status, 'waiting')
  assert.deepEqual(definitions.load(definitions.get(id)!).graph.nodes, newer.nodes)
  await expectStatus(host.url(path + '/triggers', { method: 'PUT', headers, body: { enabled: false } }), 412)
  assert.equal(definitions.triggersEnabled(id), true)
})

test('an identical replacement cannot adopt, reuse or cancel runs of the deleted workflow', async t => {
  const h = await hostFor(t)
  const { definitions, workflows } = h.ctx
  const id = 'replacement'
  const graph = { id, nodes: [{ id: 'ask', type: 'human.confirm', config: { question: 'OK?' } }], edges: [] }
  const { revision } = definitions.saveGraph(graph)
  const first = await workflows.start(id)
  const second = await workflows.start(id)
  await workflows.waitForIdle()
  await workflows.resume((await workflows.get(first.runId))!.wait!.waitId, true)
  await workflows.waitForIdle()
  definitions.deleteGraph(id)
  assert.equal(definitions.saveGraph(graph).revision, revision)
  const path = '/api/runs?definitionId=' + id
  expectLength((await h.json(path)).runs, 2)
  const overview = await h.json(path + '&overview=1&page=1')
  assert.deepEqual(overview.activeRuns, [])
  assert.equal(overview.overview.find((item: { id: string }) => item.id === id).status, null)
  assert.equal(overview.total, 0)
  await assert.rejects(workflows.start(id, undefined, {
    target: { nodeId: 'ask', mode: 'only', reuseRunId: first.runId },
  }), { code: 'UPSTREAM_UNAVAILABLE' })
  const save = await h.url('/api/workflows/' + id + '/graph', { method: 'PUT',
    body: { nodes: [{ id: 'ask', type: 'human.confirm', config: { question: 'New?' } }], edges: [], confirmStop: true } })
  assert.equal(save.status, 200)
  assert.equal((await workflows.get(second.runId))?.status, 'waiting')
})

test('saving node edits must confirm live runs recorded outside the in-memory index', async t => {
  const host = await hostFor(t, { seed: writeConfirmation })
  const { definitions, runStore, workflows } = host.ctx
  const id = 'confirmation'
  const { revision } = definitions.get(id)!
  for (const runId of ['current', 'retired']) {
    const workflowInstanceId = runId === 'current' ? definitions.instanceId(id) : 'old'
    runStore.append(runId, [{ type: 'run/created', data: { definitionId: id, workflowInstanceId, revision, input: {} } }])
  }
  const overview = await host.json('/api/runs?definitionId=confirmation&overview=1&page=1')
  assert.deepEqual(overview.activeRuns.map((run: { runId: string }) => run.runId), ['current'])
  const save = (confirmStop: boolean) => host.url('/api/workflows/confirmation/graph', {
    method: 'PUT', body: { nodes: [{ id: 'step1', type: 'delay', config: { durationMs: 1 } }], edges: [], confirmStop },
  })
  assert.equal((await expectJson(save(false), 409) as { error: { code: string } }).error.code, 'RUN_ACTIVE')
  assert.equal(definitions.get(id)!.revision, revision)
  await expectStatus(save(true), 200)
  assert.equal((await workflows.get('current'))!.status, 'cancelled')
  assert.equal((await workflows.get('retired'))!.status, 'running')
})

test('editing nodes requires confirmation and stops only live runs of the edited workflow', async t => {
  const host = await hostFor(t, { seed: writeConfirmation })
  const { definitions, workflows } = host.ctx
  const other = await workflows.start('confirmation', { question: 'continue?' })
  const timer = { id: 'timer', type: 'trigger.schedule', config: { timezone: 'UTC', cron: '0 9 * * *' } }
  const ask = { id: 'ask', type: 'human.confirm', config: { question: 'OK?' } }
  const graph = { nodes: [timer, ask], edges: [{ id: 'e', from: 'timer', to: 'ask' }] }
  const record = definitions.saveGraph({ id: 'daily', ...graph })
  const first = await workflows.start('daily')
  const second = await workflows.start('daily')
  await workflows.waitForIdle()
  const save = (body: unknown) => host.url('/api/workflows/daily/graph', { method: 'PUT', body })
  const moved = { ...ask, position: { x: 120, y: 23 }, title: 'New title' }
  const reordered = { ...timer, config: { cron: '0 9 * * *', timezone: 'UTC' } }
  await expectStatus(save({ ...graph, nodes: [reordered, moved], confirmStop: true }), 200)
  const revision = definitions.get('daily')!.revision
  assert.notEqual(revision, record.revision)
  const edit = { ...graph, nodes: [timer, { ...moved, config: { question: 'New?' } }] }
  await expectStatus(save(edit), 409)
  await expectStatus(save({ ...edit, nodes: [...edit.nodes, ask], confirmStop: true }), 400)
  assert.equal(definitions.get('daily')!.revision, revision)
  assert.equal(definitions.triggersEnabled('daily'), true)
  assert.equal((await workflows.get(first.runId))?.status, 'waiting')
  await expectStatus(save({ ...edit, confirmStop: true }), 200)
  assert.equal(definitions.triggersEnabled('daily'), false)
  await assert.rejects(workflows.start('daily', {}, { trigger: { type: 'schedule' } }), { code: 'INVALID_STATE' })
  for (const run of [first, second]) assert.equal((await workflows.get(run.runId))?.status, 'cancelled')
  assert.equal((await workflows.get(other.runId))?.status, 'waiting')
  const manual = { nodes: [{ ...ask, id: 'step1' }], edges: [] }
  const path = '/api/workflows/confirmation/graph'
  assert.equal((await expectJson(host.url(path, { method: 'PUT', body: manual }), 409) as { error: { code: string } }).error.code, 'RUN_ACTIVE')
  await expectStatus(host.url(path, { method: 'PUT', body: { ...manual, confirmStop: true } }), 200)
  assert.equal((await workflows.get(other.runId))?.status, 'cancelled')
})

test('cloning and downloading a workflow reject a stale editor revision', async t => {
  const h = await hostFor(t, { seed: writeLoopWorkflow })
  const headers = { 'If-Match': '"stale"' }
  for (const [method, action] of [['GET', 'export'], ['POST', 'clone']]) {
    assert.equal((await expectJson(h.url('/api/workflows/loop-test/' + action, { method, headers }), 412)).error.code, 'REVISION_CHANGED')
  }
  expectLength(h.ctx.definitions.list(), 1)
})
