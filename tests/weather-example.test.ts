import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { apply as applyHttpLogNodes } from '../examples/basic/plugins/http-log-nodes/src/index.ts'
import { createCoreHarness, makeTempDir } from './helpers.ts'

function useHttpLogNodes(harness: ReturnType<typeof createCoreHarness>): void {
  harness.ctx.plugin({
    name: 'test-http-log-nodes',
    inject: ['nodes'],
    apply(pluginCtx) {
      applyHttpLogNodes(pluginCtx)
    },
  })
}

test('chengdu-weather example: graph with schedule trigger, http.fetch and log.print; manual run skips trigger and logs the weather', async (t) => {
  const base = makeTempDir('weather-example-')
  const harness = createCoreHarness(base, {
    workflowDir: join(process.cwd(), 'examples/basic/workflows'),
  })
  t.after(() => harness.cleanup())
  useHttpLogNodes(harness)

  const record = harness.definitions.get('chengdu-weather')
  assert.ok(record, 'the example weather workflow must be registered')
  const definition = harness.definitions.load(record)
  assert.deepEqual(definition.triggers, [
    { id: 'schedule', type: 'schedule', config: { cron: '* * * * *', timezone: 'Asia/Shanghai' } },
  ])
  assert.deepEqual(
    definition.graph?.nodes.map((node) => node.type),
    ['trigger.schedule', 'http.fetch', 'log.print'],
  )

  const originalFetch = globalThis.fetch
  const originalLog = console.log
  const requests: Array<{ url: string; init: RequestInit | undefined }> = []
  const logged: string[] = []
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    requests.push({ url: String(input), init })
    return new Response('Chengdu: 🌦️  +5°C\n', {
      status: 200,
      headers: { 'content-type': 'text/plain; charset=utf-8' },
    })
  }) as typeof fetch
  console.log = (...args: unknown[]) => {
    logged.push(args.map(String).join(' '))
  }
  t.after(() => {
    globalThis.fetch = originalFetch
    console.log = originalLog
  })

  const { runId } = await harness.workflows.start(
    'chengdu-weather',
    {},
    { trigger: { type: 'manual', source: 'test' } },
  )
  await harness.workflows.waitForIdle()
  const view = await harness.workflows.get(runId)
  assert.equal(view?.status, 'completed')
  assert.deepEqual(view?.output, {
    printed: true,
    message: '成都天气：Chengdu: 🌦️  +5°C',
  })
  assert.deepEqual(logged, ['[flowx] 成都天气：Chengdu: 🌦️  +5°C'])
  assert.equal(requests.length, 1)
  const request = requests[0]!
  assert.match(request.url, /^https:\/\/wttr\.in\/Chengdu\?format=3&lang=zh$/)
  assert.equal((request.init?.headers as Record<string, string>)['user-agent'], 'flowx-weather-demo/0.1')
  assert.ok(request.init?.signal instanceof AbortSignal)

  // Trigger nodes are metadata only: no step for trigger.schedule appears.
  const events = await harness.workflows.getEvents(runId)
  assert.deepEqual(
    events
      .filter((event) => event.type === 'step/started')
      .map((event) => event.data.node),
    ['http.fetch', 'log.print'],
  )
})

test('http.fetch parses JSON responses and templates can read nested json fields', async (t) => {
  const workflows = join(makeTempDir('http-json-'), 'workflows')
  mkdirSync(workflows, { recursive: true })
  const server = createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
    response.end(JSON.stringify({ city: 'Chengdu', current: { temperature_2m: 5.3 } }))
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
  writeFileSync(
    join(workflows, 'json-weather.ts'),
    `import { defineGraphWorkflow } from '@flowx/sdk'
export default defineGraphWorkflow({
  id: 'json-weather',
  graph: {
    nodes: [
      { id: 'manual', type: 'trigger.manual', config: {} },
      { id: 'weather', type: 'http.fetch', config: { url: ${JSON.stringify(url)} } },
      { id: 'log', type: 'log.print', config: { message: '{{weather.json.city}} {{weather.json.current.temperature_2m}}' } },
    ],
    edges: [
      { id: 'e1', from: 'manual', to: 'weather' },
      { id: 'e2', from: 'weather', to: 'log' },
    ],
  },
})
`,
  )
  const harness = createCoreHarness(join(workflows, '..'), { workflowDir: workflows })
  t.after(() => harness.cleanup())
  useHttpLogNodes(harness)
  const originalLog = console.log
  console.log = () => undefined
  t.after(() => {
    console.log = originalLog
  })
  const { runId } = await harness.workflows.start('json-weather', {})
  await harness.workflows.waitForIdle()
  const view = await harness.workflows.get(runId)
  assert.equal(view?.status, 'completed')
  assert.deepEqual(view?.output, { printed: true, message: 'Chengdu 5.3' })
  const events = await harness.workflows.getEvents(runId)
  const fetchEvent = events.find((event) => event.type === 'step/completed' && event.data.node === 'http.fetch')
  const output = fetchEvent?.data.output as { status: number; ok: boolean; json: { city: string }; contentType: string }
  assert.equal(output.status, 200)
  assert.equal(output.ok, true)
  assert.equal(output.json.city, 'Chengdu')
  assert.match(output.contentType, /application\/json/)
})
