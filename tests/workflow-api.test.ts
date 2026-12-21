import test from 'node:test'
import assert from 'node:assert/strict'
import { cpSync, existsSync, readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { startExampleHost } from './host-helpers.ts'
import { makeTempDir } from './helpers.ts'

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
  assert.deepEqual(weatherTypes, weatherTypes.includes('delay')
    ? ['bash', 'delay', 'trigger.schedule']
    : ['bash', 'trigger.schedule'])
  assert.deepEqual(weather.triggers, [{ type: 'schedule', id: 'schedule', config: { cron: '* * * * *', timezone: 'Asia/Shanghai' } }])
  assert.deepEqual(workflowsBody.workflows.map((item) => item.id), ['chengdu-weather', 'official-demo'])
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
  const first = await startExampleHost({ workflowDir })
  const path = '/api/workflows/chengdu-weather/triggers'
  const revision = first.host.ctx.definitions.get('chengdu-weather')!.revision
  try {
    assert.equal((await first.url(path, { method: 'PUT', body: { enabled: 'false' } })).status, 400)
    assert.equal((await first.url('/api/workflows/unknown/triggers', { method: 'PUT', body: { enabled: false } })).status, 404)
    assert.equal((await first.url(path, { method: 'PUT', body: { enabled: false } })).status, 200)
    assert.equal(first.host.ctx.definitions.triggersEnabled('official-demo'), true)
    const source = readFileSync(join(workflowDir, 'official-demo.flowx.json'), 'utf8')
    const rename = (title: string) => first.url('/api/workflows/official-demo/title', { method: 'PUT', body: { title } })
    assert.equal((await rename('   ')).status, 400)
    assert.equal((await rename('新标题')).status, 200)
    assert.equal(readFileSync(join(workflowDir, 'official-demo.flowx.json'), 'utf8'), source)
  } finally {
    await first.host.stop()
  }
  const restarted = await startExampleHost({ workflowDir, dataDir: first.dataDir })
  t.after(() => restarted.host.stop())
  const { workflow } = await (await restarted.url('/api/workflows/chengdu-weather')).json() as {
    workflow: { triggersEnabled: boolean; revision: string }
  }
  assert.equal(restarted.host.ctx.definitions.get('official-demo')?.title, '新标题')
  assert.equal(workflow.triggersEnabled, false)
  assert.equal(workflow.revision, revision)
})
