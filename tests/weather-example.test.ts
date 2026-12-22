import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { cpSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { apply as applyNodeDelay } from '../packages/node-delay/src/index.ts'
import { apply as applyNodeBash } from '../packages/node-bash/src/index.ts'
import type { GraphWorkflowSpec } from '../packages/sdk/src/index.ts'
import { createCoreHarness, makeTempDir } from './helpers.ts'

function useBashNode(harness: ReturnType<typeof createCoreHarness>): void {
  harness.ctx.plugin({
    name: 'test-node-bash',
    inject: ['nodes'],
    apply(pluginCtx) {
      applyNodeBash(pluginCtx)
    },
  })
}

test('chengdu-weather uses the system bash node: schedule trigger, curl command, and a manual run returns weather stdout', async (t) => {
  const repo = process.cwd()
  const sourcePath = join(repo, 'examples/basic/workflows/chengdu-weather.flowx.json')
  const source = readFileSync(sourcePath, 'utf8')
  assert.doesNotMatch(source, /http\.fetch|log\.print|node-http-log/)
  assert.match(source, /https:\/\/wttr\.in\/Chengdu\?format=3&lang=zh/)
  assert.match(source, /trigger\.schedule/)

  // Check the shipped delay, then skip the wait only in the temporary copy.
  const spec: GraphWorkflowSpec = JSON.parse(source)
  const delay = spec.graph.nodes.find((node) => node.type === 'delay')
  assert.equal(delay?.config?.durationMs, 10_000)
  delay.config.durationMs = 0

  let requests = 0
  const seenHeaders: Array<Record<string, string | string[] | undefined>> = []
  const server = createServer((request, response) => {
    requests += 1
    seenHeaders.push(request.headers)
    response.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' })
    response.end('Chengdu: 🌦️  +5°C\n')
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  t.after(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()))
    })
  })
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  const localUrl = `http://127.0.0.1:${address.port}/weather`

  const workflows = join(makeTempDir('weather-example-'), 'workflows')
  cpSync(join(repo, 'examples/basic/workflows'), workflows, { recursive: true })
  writeFileSync(
    join(workflows, 'chengdu-weather.flowx.json'),
    JSON.stringify(spec).replace('https://wttr.in/Chengdu?format=3&lang=zh', localUrl),
  )
  const harness = createCoreHarness(join(workflows, '..'), { workflowDir: workflows })
  t.after(() => harness.cleanup())
  useBashNode(harness)
  harness.ctx.plugin({ name: 'test-node-delay', inject: ['nodes', 'workflows'], apply: applyNodeDelay })

  const record = harness.definitions.get('chengdu-weather')
  assert.ok(record, 'the weather workflow must be registered')
  const definition = harness.definitions.load(record)
  assert.deepEqual(definition.triggers, [
    { id: 'schedule', type: 'schedule', config: { cron: '*/30 * * * *', timezone: 'Asia/Shanghai' } },
  ])
  // Graph saves can change source quoting and append an inserted node to
  // the nodes array. Verify the actual path and journal execution order.
  const graph = definition.graph
  const path = ['schedule', delay.id, 'weather']
  assert.equal(graph.nodes.length, path.length)
  assert.equal(graph.nodes.find((node) => node.id === 'weather')?.type, 'bash')
  for (const [i, from] of path.slice(0, -1).entries()) {
    assert.equal(graph.edges.find((edge) => edge.from === from)?.to, path[i + 1])
  }

  const { runId } = await harness.workflows.start(
    'chengdu-weather',
    {},
    { trigger: { type: 'manual', source: 'test' } },
  )
  await harness.workflows.waitForIdle()
  const view = await harness.workflows.get(runId)
  assert.equal(view?.status, 'completed')
  const output = view?.output as {
    command: string
    exitCode: number
    signal: string | null
    stdout: string
    stderr: string
    ok: boolean
    durationMs: number
  }
  assert.equal(output.exitCode, 0)
  assert.equal(output.ok, true)
  assert.equal(output.signal, null)
  assert.equal(output.stdout, 'Chengdu: 🌦️  +5°C\n')
  assert.equal(output.stderr, '')
  assert.equal(
    output.command,
    `curl -fsS --max-time 15 -A "flowx-weather-demo/0.1" "${localUrl}"`,
  )
  assert.equal(requests, 1)
  assert.equal(seenHeaders[0]?.['user-agent'], 'flowx-weather-demo/0.1')

  // Trigger nodes are metadata only: no step for trigger.schedule appears.
  const events = await harness.workflows.getEvents(runId)
  assert.deepEqual(
    events
      .filter((event) => event.type === 'step/started')
      .map((event) => event.data.node),
    ['delay', 'bash'],
  )
})
