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
  const originalLog = console.log
  console.log = () => undefined
  t.after(() => {
    console.log = originalLog
  })

  const workflowsResponse = await th.url('/api/workflows')
  assert.equal(workflowsResponse.status, 200)
  const workflowsBody = (await workflowsResponse.json()) as {
    workflows: Array<{
      id: string
      title: string
      graph: null | { nodes: Array<{ id: string; type: string; config?: Record<string, unknown> }>; edges: unknown[] }
      triggers: Array<{ type: string }>
    }>
  }
  const weather = workflowsBody.workflows.find((item) => item.id === 'chengdu-weather')!
  assert.ok(weather.graph)
  assert.equal(weather.graph.nodes.length, 3)
  assert.deepEqual(weather.triggers, [{ type: 'schedule', id: 'schedule', config: { cron: '* * * * *', timezone: 'Asia/Shanghai' } }])
  const hello = workflowsBody.workflows.find((item) => item.id === 'hello')!
  assert.equal(hello.graph, null)

  const nodesResponse = await th.url('/api/nodes')
  assert.equal(nodesResponse.status, 200)
  const nodesBody = (await nodesResponse.json()) as {
    nodes: Array<{
      name: string
      title: string
      builtin: boolean
      plugin: string
      inputSchema: Record<string, unknown> | null
    }>
    triggers: Array<{ type: string; builtin: boolean; plugin: string; configSchema: Record<string, unknown> | null }>
  }
  const fetchMeta = nodesBody.nodes.find((node) => node.name === 'http.fetch')!
  assert.ok(fetchMeta)
  assert.equal(fetchMeta.title, 'HTTP 请求')
  assert.equal(fetchMeta.builtin, true)
  assert.equal(fetchMeta.plugin, 'flowx-node-http-log')
  const fetchSchema = fetchMeta.inputSchema as { properties?: Record<string, { type?: string }> }
  assert.equal(fetchSchema.properties?.url?.type, 'string')
  const logMeta = nodesBody.nodes.find((node) => node.name === 'log.print')!
  assert.equal(logMeta.builtin, true)
  assert.equal(logMeta.plugin, 'flowx-node-http-log')
  for (const [name, plugin] of [
    ['bash', 'flowx-node-bash'],
    ['flow.if', 'flowx-node-flow'],
    ['flow.loop', 'flowx-node-flow'],
    ['human.confirm', 'flowx-node-human'],
    ['workflow.call', 'flowx-workflow-call'],
  ] as const) {
    const meta = nodesBody.nodes.find((node) => node.name === name)
    assert.ok(meta, `missing system node ${name}`)
    assert.equal(meta.builtin, true, `${name} must be built-in`)
    assert.equal(meta.plugin, plugin, `${name} plugin`)
  }
  assert.equal(nodesBody.nodes.some((node) => node.name.startsWith('demo.')), false)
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
      { id: 'fetch', type: 'http.fetch', title: '取文本', config: { url: weatherUrl }, position: { x: 260, y: 10 } },
      { id: 'log', type: 'log.print', title: '打印', config: { message: 'saved says {{fetch.text}}' }, position: { x: 500, y: 10 } },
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
  assert.equal(existsSync(join(workflowDir, 'saved-weather.ts')), true)

  const fetched = await th.url('/api/workflows/saved-weather')
  assert.equal(fetched.status, 200)
  const fetchedBody = (await fetched.json()) as { workflow: { id: string; revision: string } }
  assert.equal(fetchedBody.workflow.revision, saved.workflow.revision)
  assert.equal((await th.url('/api/workflows/no-such-workflow')).status, 404)

  // Manual run of the freshly saved graph goes through the normal API and
  // returns the log.print output; nothing invokes a trigger.
  const start = await th.url('/api/runs', {
    method: 'POST',
    body: { definitionId: 'saved-weather', input: {} },
  })
  assert.equal(start.status, 200, await start.clone().text())
  const runId = ((await start.json()) as { runId: string }).runId
  await th.host.ctx.workflows.waitForIdle()
  const run = await th.host.ctx.workflows.get(runId)
  assert.equal(run?.status, 'completed')
  assert.deepEqual(run?.output, { printed: true, message: 'saved says hello-weather' })
  assert.deepEqual(run?.trigger, { type: 'manual', source: 'http' })

  // Invalid graph -> 400 INVALID_GRAPH, previous source/revision untouched.
  const file = join(workflowDir, 'saved-weather.ts')
  const beforeInvalid = readFileSync(file, 'utf8')
  const branch = await th.url('/api/workflows/saved-weather/graph', {
    method: 'PUT',
    body: {
      title: 'Broken branch',
      nodes: [
        ...graph.nodes,
        { id: 'other', type: 'log.print', config: { message: 'other' } },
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
})
