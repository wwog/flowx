import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer, type ServerResponse } from 'node:http'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { BASE_ENABLED, startExampleHost } from './host-helpers.ts'
import { makeTempDir, sleep } from './helpers.ts'

test('host.stop during an in-flight idempotent node leaves the run recoverable and does not hit the closed store', async (t) => {
  let requests = 0
  const held: ServerResponse[] = []
  const server = createServer((_request, response) => {
    requests += 1
    if (requests === 1) {
      // Hold the first request open until the host stops and aborts it.
      held.push(response)
      return
    }
    response.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' })
    response.end('after-restart')
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  t.after(async () => {
    for (const response of held) response.destroy()
    server.closeAllConnections?.()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  })
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  const url = `http://127.0.0.1:${address.port}/slow`

  const workflowDir = join(makeTempDir('host-shutdown-'), 'workflows')
  mkdirSync(workflowDir, { recursive: true })
  writeFileSync(
    join(workflowDir, 'slow-fetch.ts'),
    `import { defineGraphWorkflow } from '@flowx/sdk'
export default defineGraphWorkflow({
  id: 'slow-fetch',
  graph: {
    nodes: [
      { id: 'manual', type: 'trigger.manual', config: {} },
      { id: 'fetch', type: 'test.fetch', config: { url: ${JSON.stringify(url)}, timeoutMs: 5000 } },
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
  const started = await first.url('/api/runs', {
    method: 'POST',
    body: { definitionId: 'slow-fetch', input: {} },
  })
  assert.equal(started.status, 200)
  const runId = ((await started.json()) as { runId: string }).runId
  for (let index = 0; index < 100 && requests === 0; index += 1) await sleep(20)
  assert.equal(requests, 1, 'the fetch node must have started before shutdown')
  await sleep(80)

  const errors: string[] = []
  const originalError = console.error
  console.error = (...args: unknown[]) => {
    errors.push(args.map(String).join(' '))
  }
  try {
    await first.host.stop()
  } finally {
    console.error = originalError
  }
  assert.equal(
    errors.some((line) => /database is not open|\[flowx\] drive failed/.test(line)),
    false,
    `host.stop should not drive a closed store: ${errors.join('\n')}`,
  )

  second = await startExampleHost({
    workflowDir,
    dataDir: first.dataDir,
    enabledPlugins: enabled,
    pluginDirs: fixturePluginDirs,
  })
  await second.host.ctx.workflows.waitForIdle()
  const run = await second.host.ctx.workflows.get(runId)
  assert.equal(run?.status, 'completed')
  assert.equal((run?.output as { text?: string } | undefined)?.text, 'after-restart')
  assert.equal(requests, 2, 'recovery retried the idempotent fixture fetch exactly once')
  const events = await second.host.ctx.workflows.getEvents(runId)
  assert.deepEqual(
    events.map((event) => [event.type, event.data.attempt]),
    [
      ['run/created', undefined],
      ['step/started', 1],
      ['step/started', 2],
      ['step/completed', 2],
      ['run/completed', undefined],
    ],
  )
})
