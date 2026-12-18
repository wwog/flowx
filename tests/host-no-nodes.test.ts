import test from 'node:test'
import assert from 'node:assert/strict'
import { BASE_ENABLED, startExampleHost } from './host-helpers.ts'

test('a host with no node plugin still starts, runs pure workflows, and reports NODE_NOT_FOUND', async (t) => {
  const th = await startExampleHost({
    enabledPlugins: BASE_ENABLED.filter(
      (name) =>
        ![
          'flowx-workflow-call',
          'flowx-node-bash',
          'flowx-node-flow',
          'flowx-node-http-log',
          'flowx-node-human',
        ].includes(name),
    ),
  })
  t.after(async () => {
    await th.host.stop()
  })

  const definitions = (await (await th.url('/api/definitions')).json()) as {
    definitions: Array<{ id: string }>
  }
  assert.ok(definitions.definitions.some((item) => item.id === 'hello'))
  assert.equal(th.host.ctx.nodes.list().length, 0)

  const hello = await th.url('/api/runs', {
    method: 'POST',
    body: { definitionId: 'hello', input: { name: 'no-nodes' } },
  })
  assert.equal(hello.status, 200)
  const helloId = ((await hello.json()) as { runId: string }).runId
  await th.host.ctx.workflows.waitForIdle()
  const helloView = await th.host.ctx.workflows.get(helloId)
  assert.equal(helloView?.status, 'completed')
  assert.deepEqual(helloView?.output, { message: 'Hello, no-nodes!' })

  const needsNode = await th.url('/api/runs', {
    method: 'POST',
    body: { definitionId: 'confirm-demo', input: { question: 'anyone there?' } },
  })
  assert.equal(needsNode.status, 200)
  const nodeRunId = ((await needsNode.json()) as { runId: string }).runId
  await th.host.ctx.workflows.waitForIdle()
  const failed = await th.host.ctx.workflows.get(nodeRunId)
  assert.equal(failed?.status, 'failed')
  assert.equal(failed?.error?.code, 'NODE_NOT_FOUND')
  assert.deepEqual(
    (await th.host.ctx.workflows.getEvents(nodeRunId)).map((event) => event.type),
    ['run/created', 'step/failed', 'run/failed'],
  )
})
