import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { BASE_ENABLED, hostFor, startExampleHost } from './host-helpers.ts'
import { makeTempDir, writeConfirmation, writeLoopWorkflow } from './helpers.ts'

test('import checks this host without running steps, rewriting foreign references or rejecting templates', async t => {
  const h = await hostFor(t, { enabledPlugins: [...BASE_ENABLED, 'flowx-agent', 'flowx-agent-codex'] })
  const { projects } = await (await h.url('/api/agent')).json()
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
  const result = await h.url('/api/workflows/import', { method: 'POST', body: { id: 'shared', graph } })
  assert.equal(result.status, 200)
  const { workflow } = await result.json()
  assert.deepEqual(workflow.graph, graph)
  const path = '/api/workflows/' + workflow.id
  assert.deepEqual(workflow.check.issues.map((issue: any) => issue.nodeId),
    ['greet', 'lookup', 'resume', 'provider', 'repo', 'issue', 'child', 'unknown', 'bad'])
  assert.match(workflow.check.issues[0].message, /找不到项目/)
  assert.match(workflow.check.issues[2].message, /会话/)
  assert.match(workflow.check.issues[4].message, /worktree/)
  assert.match(workflow.check.issues[5].message, /事项与本地项目绑定不匹配/)
  assert.match(workflow.check.issues[6].message, /子工作流/)
  assert.deepEqual((await (await h.url(path)).json()).workflow.check, workflow.check)
  assert.deepEqual((await (await h.url('/api/workflows')).json()).workflows[0].check, workflow.check)
  assert.equal((await (await h.url(path + '/export')).json()).check, undefined)
  assert.deepEqual(await h.host.ctx.workflows.list(), [])
  assert.deepEqual((await (await h.url('/api/agent')).json()).chats, [])
  const saved = await h.url(path + '/graph', { method: 'PUT', body: { nodes: [nodes[3]], edges: [] } })
  assert.deepEqual((await saved.json()).workflow.check.issues, [])
})

test('workflow files round-trip the current title and graph without reusing identity or enabling timers', async (t) => {
  const workflowDir = makeTempDir('workflow-transfer-')
  writeLoopWorkflow(workflowDir)
  const first = await startExampleHost({ workflowDir })
  const { definitions } = first.host.ctx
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
    assert.equal((await first.url('/api/workflows/missing/export')).status, 404)
    const response = await first.url(path)
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('content-disposition'), 'attachment; filename="loop-test.flowx.json"')
    const expected = { id: source.id, title: '每日循环', description: source.description, graph }
    const spec = await response.json()
    assert.deepEqual(spec, expected)
    const transfer = async (title: string) => {
      const result = await first.url(upload, { method: 'POST', body: spec })
      assert.equal(result.status, 200, await result.clone().text())
      const { workflow } = await result.json() as { workflow: typeof expected & { triggersEnabled: boolean } }
      assert.match(workflow.id, /^workflow-/)
      assert.equal(workflow.title, title)
      assert.equal(workflow.triggersEnabled, false)
      assert.deepEqual(workflow.graph, graph)
      const file = join(workflowDir, workflow.id + '.flowx.json')
      assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { ...expected, id: workflow.id, title })
      return workflow.id
    }
    importedId = await transfer('每日循环（导入）')
    assert.notEqual(await transfer('每日循环（导入 2）'), importedId)
    assert.equal(definitions.get(source.id)!.revision, source.revision)
    assert.equal(definitions.triggersEnabled(source.id), true)
    assert.deepEqual(await first.host.ctx.workflows.list({ definitionId: importedId }), [])
    const files = readdirSync(workflowDir)
    for (const body of [null, {}, { ...expected, triggersEnabled: true },
      { ...expected, graph: { nodes, edges: [...edges, { id: 'extra', from: 'repeat', fromPort: 'body', to: 'check' }] } },
    ]) {
      const result = await first.url(upload, { method: 'POST', body })
      assert.equal(result.status, 400)
      assert.equal((await result.json() as { error: { code: string } }).error.code, 'INVALID_GRAPH')
    }
    assert.deepEqual(readdirSync(workflowDir), files)
    assert.equal(definitions.list().length, 3)
  } finally {
    await first.host.stop()
  }
  const restarted = await hostFor(t, { workflowDir, dataDir: first.dataDir })
  assert.equal(restarted.host.ctx.definitions.triggersEnabled(importedId), false)
  const draft = { id: 'draft', title: '未完成', graph: { nodes: [{ id: 'loop1', type: 'flow.loop' }], edges: [] } }
  const result = await restarted.url(upload, { method: 'POST', body: draft })
  const { workflow } = await result.json() as { workflow: typeof draft }
  assert.notEqual(workflow.id, draft.id)
  assert.deepEqual(await (await restarted.url(`/api/workflows/${workflow.id}/export`)).json(), { ...draft, id: workflow.id })
  await assert.rejects(restarted.host.ctx.workflows.start(workflow.id), { code: 'INVALID_GRAPH' })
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
  const { definitions, workflows } = first.host.ctx
  const revision = definitions.get('approval')!.revision
  const clone = async () => {
    const result = await first.url(`${path}/clone`, { method: 'POST' })
    assert.equal(result.status, 200, await result.clone().text())
    return ((await result.json()) as {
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
    assert.equal(copy.title, '采购（副本）')
    assert.equal(copy.description, original.description)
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
    const remove = await first.url(path, { method: 'DELETE' })
    assert.equal(remove.status, 200)
    assert.equal(existsSync(file), false)
    assert.equal(definitions.get('approval'), undefined)
    assert.equal(definitions.triggersEnabled('approval'), true)
    assert.equal((await first.url(path)).status, 404)
    assert.equal((await first.url(path, { method: 'DELETE' })).status, 404)
    assert.equal((await first.url(`${path}/clone`, { method: 'POST' })).status, 404)
    assert.equal((await first.url('/api/runs', { method: 'POST', body: { definitionId: 'approval' } })).status, 404)
    const lateSave = await first.url(`${path}/graph`, { method: 'PUT', headers: { 'If-Match': '*' }, body: graph })
    assert.equal(lateSave.status, 412)
  } finally {
    await first.host.stop()
  }
  const restarted = await hostFor(t, { workflowDir, dataDir: first.dataDir })
  const ctx = restarted.host.ctx
  assert.equal(ctx.definitions.list().length, 2)
  assert.equal(ctx.definitions.get('approval'), undefined)
  assert.equal(ctx.definitions.triggersEnabled(copyId), false)
  assert.deepEqual(ctx.definitions.load(ctx.definitions.get(copyId)!).graph, graph)
  await ctx.workflows.resume(waitId, true)
  await ctx.workflows.waitForIdle()
  const detail = await (await restarted.url(`/api/runs/${runId}`)).json() as {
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
      const { definitions, workflows } = first.host.ctx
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
      await first.host.stop()
    }

    const { host: { ctx } } = await hostFor(t, { dataDir: first.dataDir, enabledPlugins: [...BASE_ENABLED, 'flowx-schedule'] })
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
      const saved = await first.url(path + '/graph', { method: 'PUT', body: graph })
      assert.equal(saved.status, 200)
      assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')).graph, graph)
      const run = await first.url('/api/runs', { method: 'POST', body: { definitionId: 'edit' } })
      assert.equal(run.status, 400)
      assert.equal((await run.json() as { error: { code: string } }).error.code, 'INVALID_GRAPH')
    }
    assert.deepEqual(await first.host.ctx.workflows.list({ definitionId: 'edit' }), [])
  } finally {
    await first.host.stop()
  }
  // Rebuild from the workflow file alone, without browser storage or the old database.
  const next = await hostFor(t, { workflowDir })
  const { definitions, workflows } = next.host.ctx
  const view = await (await next.url(path)).json() as { workflow: { graph: unknown } }
  assert.deepEqual(view.workflow.graph, disconnected)
  const copy = definitions.cloneGraph('edit')
  assert.deepEqual(definitions.load(copy).graph, disconnected)
  await assert.rejects(workflows.start(copy.id), { code: 'INVALID_GRAPH' })
  const repaired = { nodes, edges: [{ id: 'ab', from: 'a', to: 'b' }] }
  assert.equal((await next.url(path + '/graph', { method: 'PUT', body: repaired })).status, 200)
  const { runId } = await workflows.start('edit')
  await workflows.waitForIdle()
  assert.equal((await workflows.get(runId))?.status, 'completed')
})

test('revision checks cover the gap between planning and committing a confirmed save', async t => {
  const workflowDir = makeTempDir('revision-guard-')
  writeConfirmation(workflowDir)
  const host = await hostFor(t, { workflowDir })
  const { definitions, workflows } = host.host.ctx
  const id = 'confirmation'
  const current = definitions.get(id)!
  const headers = { 'If-Match': `"${current.revision}"` }
  const path = '/api/workflows/' + id
  const { runId } = await workflows.start(id, { question: 'continue?' })
  await workflows.waitForIdle()
  const list = workflows.listSummaries.bind(workflows)
  const newer = { id, nodes: [{ id: 'other', type: 'delay', config: { durationMs: 1 } }], edges: [] }
  t.mock.method(workflows, 'listSummaries', async () => {
    definitions.saveGraph(newer)
    return list({ definitionId: id })
  }, { times: 1 })
  const result = await host.url(path + '/graph', {
    method: 'PUT', headers, body: { nodes: [{ id: 'changed', type: 'delay' }], edges: [], confirmStop: true },
  })
  assert.equal(result.status, 412)
  assert.equal((await result.json()).error.code, 'REVISION_CHANGED')
  assert.equal((await workflows.get(runId))!.status, 'waiting')
  assert.deepEqual(definitions.load(definitions.get(id)!).graph.nodes, newer.nodes)
  assert.equal((await host.url(path + '/triggers', { method: 'PUT', headers, body: { enabled: false } })).status, 412)
  assert.equal(definitions.triggersEnabled(id), true)
})

test('an identical replacement cannot adopt, reuse or cancel runs of the deleted workflow', async t => {
  const h = await hostFor(t)
  const { definitions, workflows } = h.host.ctx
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
  assert.equal((await (await h.url(path)).json()).runs.length, 2)
  const overview = await (await h.url(path + '&overview=1&page=1')).json()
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

test('editing nodes requires confirmation and stops only live runs of the edited workflow', async t => {
  const workflowDir = makeTempDir('edit-running-')
  writeConfirmation(workflowDir)
  const host = await hostFor(t, { workflowDir })
  const { definitions, workflows } = host.host.ctx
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
  assert.equal((await save({ ...graph, nodes: [reordered, moved], confirmStop: true })).status, 200)
  const revision = definitions.get('daily')!.revision
  assert.notEqual(revision, record.revision)
  const edit = { ...graph, nodes: [timer, { ...moved, config: { question: 'New?' } }] }
  assert.equal((await save(edit)).status, 409)
  assert.equal((await save({ ...edit, nodes: [...edit.nodes, ask], confirmStop: true })).status, 400)
  assert.equal(definitions.get('daily')!.revision, revision)
  assert.equal(definitions.triggersEnabled('daily'), true)
  assert.equal((await workflows.get(first.runId))?.status, 'waiting')
  assert.equal((await save({ ...edit, confirmStop: true })).status, 200)
  assert.equal(definitions.triggersEnabled('daily'), false)
  await assert.rejects(workflows.start('daily', {}, { trigger: { type: 'schedule' } }), { code: 'INVALID_STATE' })
  for (const run of [first, second]) assert.equal((await workflows.get(run.runId))?.status, 'cancelled')
  assert.equal((await workflows.get(other.runId))?.status, 'waiting')
  const manual = { nodes: [{ ...ask, id: 'step1' }], edges: [] }
  const path = '/api/workflows/confirmation/graph'
  const response = await host.url(path, { method: 'PUT', body: manual })
  assert.equal(response.status, 409)
  assert.equal((await response.json() as { error: { code: string } }).error.code, 'RUN_ACTIVE')
  assert.equal((await host.url(path, { method: 'PUT', body: { ...manual, confirmStop: true } })).status, 200)
  assert.equal((await workflows.get(other.runId))?.status, 'cancelled')
})

test('cloning and downloading a workflow reject a stale editor revision', async t => {
  const workflowDir = makeTempDir('workflow-stale-')
  writeLoopWorkflow(workflowDir)
  const h = await hostFor(t, { workflowDir })
  const headers = { 'If-Match': '"stale"' }
  for (const [method, action] of [['GET', 'export'], ['POST', 'clone']]) {
    const response = await h.url('/api/workflows/loop-test/' + action, { method, headers })
    assert.equal(response.status, 412)
    assert.equal((await response.json()).error.code, 'REVISION_CHANGED')
  }
  assert.equal(h.host.ctx.definitions.list().length, 1)
})
