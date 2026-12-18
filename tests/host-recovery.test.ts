import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { BASE_ENABLED, startExampleHost } from './host-helpers.ts'
import { canonicalJson, sha256 } from '../packages/runtime/src/index.ts'
import { makeTempDir } from './helpers.ts'

test('host recovery runs after late-ordered node plugins are registered: idempotent fixture node auto-retries and workflow.call re-attaches', async (t) => {
  let requests = 0
  const server = createServer((_request, response) => {
    requests += 1
    response.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' })
    response.end('recovered-weather')
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  t.after(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()))
    })
  })
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  const url = `http://127.0.0.1:${address.port}/weather`

  const workflowDir = join(makeTempDir('host-recovery-'), 'workflows')
  mkdirSync(workflowDir, { recursive: true })
  writeFileSync(
    join(workflowDir, 'child-call.ts'),
    `import { defineWorkflow, z } from '@flowx/sdk'
export default defineWorkflow({
  id: 'child-call',
  input: z.object({ text: z.string() }),
  output: z.object({ upper: z.string() }),
  async run(ctx) { return { upper: ctx.input.text.toUpperCase() } },
})
`,
  )
  writeFileSync(
    join(workflowDir, 'parent-call.ts'),
    `import { defineWorkflow, z } from '@flowx/sdk'
export default defineWorkflow({
  id: 'parent-call',
  input: z.object({ text: z.string() }),
  async run(ctx) {
    return await ctx.call('workflow.call', { definitionId: 'child-call', input: { text: ctx.input.text } })
  },
})
`,
  )
  writeFileSync(
    join(workflowDir, 'fetch-graph.ts'),
    `import { defineGraphWorkflow } from '@flowx/sdk'
export default defineGraphWorkflow({
  id: 'fetch-graph',
  graph: {
    nodes: [
      { id: 'manual', type: 'trigger.manual', config: {} },
      { id: 'fetch', type: 'test.fetch', config: { url: ${JSON.stringify(url)} } },
    ],
    edges: [{ id: 'e1', from: 'manual', to: 'fetch' }],
  },
})
`,
  )

  const fixturePluginDirs = [join(process.cwd(), 'tests/fixtures/plugins')]
  const enabled = [...BASE_ENABLED, 'zz-test-nodes']
  const first = await startExampleHost({ workflowDir, enabledPlugins: enabled, pluginDirs: fixturePluginDirs })
  let second: Awaited<ReturnType<typeof startExampleHost>> | undefined
  t.after(async () => {
    await second?.host.stop()
  })
  const definitions = first.host.ctx.definitions
  const childRecord = definitions.get('child-call')!
  const parentRecord = definitions.get('parent-call')!
  const fetchRecord = definitions.get('fetch-graph')!

  const fetchRunId = 'run-fetch-recovery'
  const fetchNodeInput = { url }
  first.host.ctx.runStore.append(fetchRunId, [
    {
      type: 'run/created',
      data: { definitionId: 'fetch-graph', revision: fetchRecord.revision, input: {}, trigger: { type: 'manual' } },
    },
    {
      type: 'step/started',
      data: {
        callIndex: 1,
        node: 'test.fetch',
        effect: 'idempotent',
        input: fetchNodeInput,
        inputHash: sha256(canonicalJson(fetchNodeInput)),
        attempt: 1,
      },
    },
  ])

  const parentRunId = 'run-parent-recovery'
  const childRunId = `sub-${createHash('sha256')
    .update(`flowx-subflow:${parentRunId}:1`)
    .digest('hex')
    .slice(0, 32)}`
  const childInput = { text: 'heal' }
  const callInput = { definitionId: 'child-call', input: childInput }
  first.host.ctx.runStore.append(parentRunId, [
    {
      type: 'run/created',
      data: { definitionId: 'parent-call', revision: parentRecord.revision, input: childInput },
    },
    {
      type: 'step/started',
      data: {
        callIndex: 1,
        node: 'workflow.call',
        effect: 'idempotent',
        input: callInput,
        inputHash: sha256(canonicalJson(callInput)),
        attempt: 1,
      },
    },
  ])
  first.host.ctx.runStore.append(childRunId, [
    {
      type: 'run/created',
      data: {
        definitionId: 'child-call',
        revision: childRecord.revision,
        input: childInput,
        trigger: {
          type: 'workflow',
          definitionId: 'child-call',
          parentRunId,
          parentCallIndex: 1,
          node: 'workflow.call',
        },
      },
    },
  ])
  await first.host.stop()

  second = await startExampleHost({ workflowDir, dataDir: first.dataDir, enabledPlugins: enabled, pluginDirs: fixturePluginDirs })
  await second.host.ctx.workflows.waitForIdle()

  const fetchRun = await second.host.ctx.workflows.get(fetchRunId)
  assert.equal(fetchRun?.status, 'completed')
  assert.equal((fetchRun?.output as { text?: string } | undefined)?.text, 'recovered-weather')
  assert.equal(requests, 1, 'test.fetch retried exactly once after recovery')
  const fetchEvents = await second.host.ctx.workflows.getEvents(fetchRunId)
  assert.deepEqual(
    fetchEvents.map((event) => [event.type, event.data.attempt]),
    [
      ['run/created', undefined],
      ['step/started', 1],
      ['step/started', 2],
      ['step/completed', 2],
      ['run/completed', undefined],
    ],
  )

  const parentRun = await second.host.ctx.workflows.get(parentRunId)
  assert.equal(parentRun?.status, 'completed')
  assert.deepEqual(parentRun?.output, {
    runId: childRunId,
    status: 'completed',
    output: { upper: 'HEAL' },
  })
  const childRuns = await second.host.ctx.workflows.list({ definitionId: 'child-call' })
  assert.equal(childRuns.length, 1, 'workflow.call recovery must not create a duplicate child run')
  assert.equal(childRuns[0]?.runId, childRunId)
  assert.equal(childRuns[0]?.status, 'completed')
  const parentEvents = await second.host.ctx.workflows.getEvents(parentRunId)
  assert.deepEqual(
    parentEvents.map((event) => [event.type, event.data.attempt]),
    [
      ['run/created', undefined],
      ['step/started', 1],
      ['step/started', 2],
      ['step/completed', 2],
      ['run/completed', undefined],
    ],
  )
  assert.equal((second.host.ctx.workflows as unknown as { errors: unknown[] }).errors.length, 0)
})
