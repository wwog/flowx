import test from 'node:test'
import assert from 'node:assert/strict'
import { cpSync, existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { startExampleHost } from './host-helpers.ts'
import { makeTempDir, writeConfirmation, writeLoopWorkflow } from './helpers.ts'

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
  const restarted = await startExampleHost({ workflowDir, dataDir: first.dataDir })
  t.after(() => restarted.host.stop())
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
  const restarted = await startExampleHost({ workflowDir, dataDir: first.dataDir })
  t.after(() => restarted.host.stop())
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
  const next = await startExampleHost({ workflowDir })
  t.after(() => next.host.stop())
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

test('workflow API: graph list/create/save, node palette metadata, manual run and validation', async (t) => {
  const workflowDir = join(makeTempDir('workflow-api-'), 'workflows')
  cpSync(join(process.cwd(), 'examples/basic/workflows'), workflowDir, { recursive: true })

  const server = createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' })
    response.end('hello-weather')
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  t.after(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()))
    })
  })
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  const weatherUrl = `http://127.0.0.1:${address.port}/weather`

  const th = await startExampleHost({ workflowDir })
  t.after(async () => {
    await th.host.stop()
  })

  const workflowsResponse = await th.url('/api/workflows')
  assert.equal(workflowsResponse.status, 200)
  const workflowsBody = (await workflowsResponse.json()) as {
    workflows: Array<{
      id: string
      title: string
      graph: { nodes: Array<{ id: string; type: string; config?: Record<string, unknown> }>; edges: unknown[] }
      triggers: Array<{ type: string }>
    }>
  }
  const weather = workflowsBody.workflows.find((item) => item.id === 'chengdu-weather')!
  assert.ok(weather.graph)
  const weatherTypes = weather.graph.nodes.map((node) => node.type).sort()
  assert.deepEqual(weatherTypes, ['bash', 'delay', 'trigger.schedule'])
  assert.deepEqual(weather.triggers, [{ type: 'schedule', id: 'schedule', config: { cron: '*/30 * * * *', timezone: 'Asia/Shanghai' } }])
  assert.deepEqual(workflowsBody.workflows.map((item) => item.id), ['chengdu-weather'])
  assert.ok(workflowsBody.workflows.every((item) => item.graph.nodes.length > 0))

  const nodesResponse = await th.url('/api/nodes')
  assert.equal(nodesResponse.status, 200)
  const nodesBody = (await nodesResponse.json()) as {
    nodes: Array<{
      name: string
      title: string
      description: string
      help: string
      builtin: boolean
      plugin: string
      inputSchema: Record<string, unknown> | null
    }>
    triggers: Array<{ type: string; builtin: boolean; plugin: string; configSchema: Record<string, unknown> | null }>
  }
  for (const [name, plugin] of [
    ['bash', 'flowx-node-bash'],
    ['flow.if', 'flowx-node-flow'],
    ['flow.loop', 'flowx-node-flow'],
    ['flow.foreach', 'flowx-node-flow'],
    ['delay', 'flowx-node-delay'],
    ['human.confirm', 'flowx-node-human'],
    ['workflow.call', 'flowx-workflow-call'],
  ] as const) {
    const meta = nodesBody.nodes.find((node) => node.name === name)
    assert.ok(meta, `missing system node ${name}`)
    assert.equal(meta.builtin, true, `${name} must be built-in`)
    assert.equal(meta.plugin, plugin, `${name} plugin`)
  }
  assert.equal(nodesBody.nodes.some((node) => node.name.startsWith('demo.')), false)
  assert.equal(nodesBody.nodes.some((node) => node.name === 'http.fetch'), false)
  assert.equal(nodesBody.nodes.some((node) => node.name === 'log.print'), false)
  const loopMeta = nodesBody.nodes.find((node) => node.name === 'flow.loop')!
  const foreachMeta = nodesBody.nodes.find((node) => node.name === 'flow.foreach')!
  assert.match(loopMeta.description, /count/)
  assert.doesNotMatch(loopMeta.description, /items/)
  assert.match(foreachMeta.description, /items/)
  assert.match(foreachMeta.help, /loop\.item/)
  assert.ok(loopMeta.help.length > 20)
  const loopSchema = loopMeta.inputSchema as {
    properties?: Record<string, { anyOf?: unknown[] }>
  }
  assert.ok(Array.isArray(loopSchema.properties?.count?.anyOf), 'count schema should accept number or template string')
  assert.equal(loopSchema.properties?.items, undefined)
  assert.equal(
    (foreachMeta.inputSchema as { properties?: Record<string, unknown> } | null)?.properties?.count,
    undefined,
  )
  assert.deepEqual(
    nodesBody.triggers.map((trigger) => [trigger.type, trigger.builtin, trigger.plugin]),
    [
      ['trigger.schedule', true, 'flowx-schedule'],
      ['trigger.manual', true, 'flowx-api'],
    ],
  )

  const graph = {
    nodes: [
      { id: 'manual', type: 'trigger.manual', title: '手动触发', config: {}, position: { x: 20, y: 10 } },
      { id: 'fetch', type: 'bash', title: '取文本', config: { command: `curl -fsS ${weatherUrl}` }, position: { x: 260, y: 10 } },
      { id: 'log', type: 'bash', title: '打印', config: { command: 'echo "saved says {{fetch.stdout}}"' }, position: { x: 500, y: 10 } },
    ],
    edges: [
      { id: 'e1', from: 'manual', to: 'fetch' },
      { id: 'e2', from: 'fetch', to: 'log' },
    ],
  }
  const save = await th.url('/api/workflows/saved-weather/graph', {
    method: 'PUT',
    body: { title: 'Saved weather', description: 'created through API', ...graph },
  })
  assert.equal(save.status, 200, await save.clone().text())
  const saved = (await save.json()) as {
    ok: boolean
    workflow: { id: string; title: string; revision: string; triggers: unknown[]; graph: typeof graph }
  }
  assert.equal(saved.ok, true)
  assert.equal(saved.workflow.title, 'Saved weather')
  assert.deepEqual(saved.workflow.triggers, [{ id: 'manual', type: 'manual', config: {} }])
  assert.deepEqual(saved.workflow.graph, graph)
  assert.equal(existsSync(join(workflowDir, 'saved-weather.flowx.json')), true)

  const fetched = await th.url('/api/workflows/saved-weather')
  assert.equal(fetched.status, 200)
  const fetchedBody = (await fetched.json()) as { workflow: { id: string; revision: string } }
  assert.equal(fetchedBody.workflow.revision, saved.workflow.revision)
  assert.equal((await th.url('/api/workflows/no-such-workflow')).status, 404)

  // Manual run of the freshly saved graph goes through the normal API and
  // returns the bash output; nothing invokes a trigger.
  const start = await th.url('/api/runs', {
    method: 'POST',
    body: { definitionId: 'saved-weather', input: {} },
  })
  assert.equal(start.status, 200, await start.clone().text())
  const runId = ((await start.json()) as { runId: string }).runId
  await th.host.ctx.workflows.waitForIdle()
  const run = await th.host.ctx.workflows.get(runId)
  assert.equal(run?.status, 'completed')
  const output = run?.output as { exitCode?: number; stdout?: string; ok?: boolean }
  assert.equal(output.exitCode, 0)
  assert.equal(output.ok, true)
  assert.equal(output.stdout, 'saved says hello-weather\n')
  assert.deepEqual(run?.trigger, { type: 'manual', source: 'http' })

  // Run history uses the exact graph revision that executed: step events carry
  // graph node ids, and the detail response includes that revision's snapshot.
  const detailResponse = await th.url(`/api/runs/${runId}`)
  assert.equal(detailResponse.status, 200)
  const detail = (await detailResponse.json()) as {
    run: { revision: string }
    events: Array<{ type: string; data: { graph?: { nodeId?: string } } }>
    workflow: { id: string; revision: string; title: string; graph: typeof graph }
  }
  assert.equal(detail.run.revision, saved.workflow.revision)
  assert.equal(detail.workflow.revision, saved.workflow.revision)
  assert.equal(detail.workflow.title, 'Saved weather')
  assert.deepEqual(detail.workflow.graph, graph)
  assert.deepEqual(
    detail.events
      .filter((event) => event.type === 'step/started')
      .map((event) => event.data.graph?.nodeId),
    ['fetch', 'log'],
  )

  // Invalid graph -> 400 INVALID_GRAPH, previous source/revision untouched.
  const file = join(workflowDir, 'saved-weather.flowx.json')
  const beforeInvalid = readFileSync(file, 'utf8')
  const branch = await th.url('/api/workflows/saved-weather/graph', {
    method: 'PUT',
    body: {
      title: 'Broken branch',
      nodes: [
        ...graph.nodes,
        { id: 'other', type: 'bash', config: { command: 'echo other' } },
      ],
      edges: [
        ...graph.edges,
        { id: 'e3', from: 'fetch', to: 'other' },
      ],
    },
  })
  assert.equal(branch.status, 400)
  const branchBody = (await branch.json()) as { error: { code: string; message: string } }
  assert.equal(branchBody.error.code, 'INVALID_GRAPH')
  assert.match(branchBody.error.message, /branching|more than one outgoing/)
  assert.equal(readFileSync(file, 'utf8'), beforeInvalid)
  const unchanged = await th.url('/api/workflows/saved-weather')
  assert.equal(((await unchanged.json()) as { workflow: { revision: string } }).workflow.revision, saved.workflow.revision)

  // A later save changes the current definition, but an old run's history
  // keeps referring to (and rendering) the snapshot it actually executed.
  const updated = await th.url('/api/workflows/saved-weather/graph', {
    method: 'PUT',
    body: {
      title: 'Saved weather v2',
      description: 'after the run',
      nodes: [
        graph.nodes[0]!,
        { ...graph.nodes[1]!, title: '取文本（改名）' },
        graph.nodes[2]!,
      ],
      edges: graph.edges,
    },
  })
  assert.equal(updated.status, 200, await updated.clone().text())
  const updatedBody = (await updated.json()) as { workflow: { revision: string } }
  assert.notEqual(updatedBody.workflow.revision, saved.workflow.revision)
  const historical = (await (await th.url(`/api/runs/${runId}`)).json()) as {
    run: { revision: string }
    workflow: { revision: string; title: string; graph: typeof graph }
  }
  assert.equal(historical.run.revision, saved.workflow.revision)
  assert.equal(historical.workflow.revision, saved.workflow.revision)
  assert.equal(historical.workflow.title, 'Saved weather')
  assert.equal(historical.workflow.graph.nodes.find((node) => node.id === 'fetch')?.title, '取文本')
})

test('automatic trigger switches survive host restarts without changing the workflow revision', async (t) => {
  const workflowDir = join(makeTempDir('workflow-switch-'), 'workflows')
  cpSync(join(process.cwd(), 'examples/basic/workflows'), workflowDir, { recursive: true })
  writeConfirmation(workflowDir)
  const first = await startExampleHost({ workflowDir })
  const path = '/api/workflows/chengdu-weather/triggers'
  const revision = first.host.ctx.definitions.get('chengdu-weather')!.revision
  try {
    assert.equal((await first.url(path, { method: 'PUT', body: { enabled: 'false' } })).status, 400)
    assert.equal((await first.url('/api/workflows/unknown/triggers', { method: 'PUT', body: { enabled: false } })).status, 404)
    assert.equal((await first.url(path, { method: 'PUT', body: { enabled: false } })).status, 200)
    assert.equal(first.host.ctx.definitions.triggersEnabled('confirmation'), true)
    const source = readFileSync(join(workflowDir, 'confirmation.flowx.json'), 'utf8')
    const rename = (title: string) => first.url('/api/workflows/confirmation/title', { method: 'PUT', body: { title } })
    assert.equal((await rename('   ')).status, 400)
    assert.equal((await rename('新标题')).status, 200)
    assert.equal(readFileSync(join(workflowDir, 'confirmation.flowx.json'), 'utf8'), source)
  } finally {
    await first.host.stop()
  }
  const restarted = await startExampleHost({ workflowDir, dataDir: first.dataDir })
  t.after(() => restarted.host.stop())
  const { workflow } = await (await restarted.url('/api/workflows/chengdu-weather')).json() as {
    workflow: { triggersEnabled: boolean; revision: string }
  }
  assert.equal(restarted.host.ctx.definitions.get('confirmation')?.title, '新标题')
  assert.equal(workflow.triggersEnabled, false)
  assert.equal(workflow.revision, revision)
})

test('editing nodes requires confirmation and stops only live runs of the edited workflow', async t => {
  const workflowDir = makeTempDir('edit-running-')
  writeConfirmation(workflowDir)
  const host = await startExampleHost({ workflowDir })
  t.after(() => host.host.stop())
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
