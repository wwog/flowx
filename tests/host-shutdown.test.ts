import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { expectLength } from './assertions.ts'
import { BASE_ENABLED, expectStatus, hostFor } from './host-helpers.ts'
import { makeTempDir, writeSteps } from './helpers.ts'

test('restart waits for late plugins, retries an aborted request and reattaches its parent exactly once', async t => {
  let requests = 0
  const server = createServer((_request, response) => {
    // Hold the first request until the node aborts during shutdown.
    if (++requests > 1) response.end('after-restart')
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.closeAllConnections()
    return server[Symbol.asyncDispose]()
  })
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  const url = `http://127.0.0.1:${address.port}/slow`
  const workflowDir = makeTempDir()
  writeSteps(workflowDir, 'child', ['test.fetch', { url: '{{input.url}}' }])
  writeSteps(workflowDir, 'parent', ['workflow.call', { definitionId: 'child', input: { url } }])
  const options = {
    workflowDir, enabledPlugins: [...BASE_ENABLED, 'zz-test-nodes'],
    externalPluginDirs: [join(process.cwd(), 'tests/fixtures/plugins')],
  }
  const first = await hostFor(t, options)
  const request = once(server, 'request', { signal: AbortSignal.timeout(5000) })
  const started = await expectStatus(first.url('/api/runs', { method: 'POST', body: { definitionId: 'parent' } }), 200)
  const { runId } = await started.json()
  await request
  const [child] = await first.ctx.workflows.list({ definitionId: 'child' })
  assert.equal(child.status, 'running')
  const errors = t.mock.method(console, 'error')
  await first.stop()
  assert.doesNotMatch(errors.mock.calls.map(c => c.arguments.join(' ')).join('\n'), /database is not open|drive failed/)
  errors.mock.restore()

  const second = await first.restart()
  const { workflows } = second.ctx
  await workflows.waitForIdle()
  assert.equal(requests, 2)
  expectLength((await workflows.list({ definitionId: 'child' })), 1)
  const parent = await workflows.get(runId)
  assert.equal(parent?.status, 'completed')
  assert.deepEqual(parent.output, { runId: child.runId, status: 'completed', output: { text: 'after-restart' } })
  for (const id of [runId, child.runId]) {
    const events = await workflows.getEvents(id)
    assert.deepEqual(events.map(e => [e.type, e.data.attempt]), [
      ['run/created', undefined], ['step/started', 1], ['step/started', 2],
      ['step/completed', 2], ['run/completed', undefined],
    ])
  }
  assert.deepEqual(second.kernel.errors, [])
})

test('concurrent and reentrant stops all wait for the HTTP listener and plugin disposal', async t => {
  const host = await hostFor(t)
  let reentered!: Promise<void>
  host.ctx.on('flowx/server-closing', () => { reentered = host.stop() })
  const first = host.stop()
  assert.equal(reentered, first)
  assert.equal(host.stop(), first)
  await first
  assert.equal(host.ctx.fiber.state, 'disposed')
})
