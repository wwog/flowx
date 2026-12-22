import test from 'node:test'
import assert from 'node:assert/strict'
import { BASE_ENABLED, startExampleHost } from './host-helpers.ts'
import { makeTempDir, writeSteps, writeGraph } from './helpers.ts'

test('JS reads literal code and isolated graph context, outputs JSON, times out and replays', async t => {
  const workflowDir = makeTempDir('js-node-')
  const enabledPlugins = [...BASE_ENABLED, 'flowx-node-js']
  writeGraph(workflowDir, { id: 'iterate', graph: {
    nodes: [
      { id: 'start', type: 'trigger.manual' },
      { id: 'each', type: 'flow.foreach', config: { items: '{{input.tasks}}' } },
      { id: 'transform', type: 'js', config: { code: `
        ctx.input.tasks[0] = 'modified'
        return { text: await Promise.resolve(ctx.loop.item + ctx.loop.index), literal: '{{missing.key}}' }
      ` } },
      { id: 'finish', type: 'js', config: { code: 'return { original: ctx.input.tasks, summary: ctx.each.results }' } },
    ],
    edges: [{ id: 'start-edge', from: 'start', to: 'each' }, { id: 'a', from: 'each', fromPort: 'body', to: 'transform' },
      { id: 'b', from: 'transform', to: 'each' }, { id: 'c', from: 'each', fromPort: 'done', to: 'finish' }],
  } })
  writeSteps(workflowDir, 'timeout', ['js', { code: 'while (true) {}', timeoutMs: 80 }])
  writeSteps(workflowDir, 'invalid', ['js', { code: 'return { bad: undefined }' }])
  writeSteps(workflowDir, 'replay', ['js', { code: 'return { id: Math.random() }' }],
    ['human.confirm', { question: 'OK?' }], ['js', { code: 'return { id: ctx.step1.id }' }])
  const h = await startExampleHost({ workflowDir, enabledPlugins })
  t.after(() => h.host.stop())
  const { workflows } = h.host.ctx
  const run = async (definitionId: string) => {
    const { runId } = await (await h.url('/api/runs', { method: 'POST',
      body: { definitionId, input: { tasks: ['A', 'B'] } } })).json()
    await workflows.waitForIdle()
    return (await workflows.get(runId))!
  }
  const meta = (await (await h.url('/api/nodes')).json()).nodes.find((n: { name: string }) => n.name === 'js')
  assert.equal(meta.plugin, 'flowx-node-js')
  assert.equal(meta.inputSchema.properties.code.editor, 'javascript')
  assert.equal(meta.effect, 'external')
  const result = await run('iterate')
  assert.equal(result.status, 'completed', result.error?.message)
  assert.deepEqual(result.output, { original: ['A', 'B'], summary: [
    { text: 'A0', literal: '{{missing.key}}' }, { text: 'B1', literal: '{{missing.key}}' },
  ] })
  const timeout = await run('timeout')
  assert.equal(timeout.status, 'interrupted')
  assert.equal(timeout.error?.kind, 'uncertain')
  assert.equal(timeout.error?.code, 'JS_TIMEOUT')
  assert.match((await run('invalid')).error!.message, /JSON/)
  const waiting = await run('replay')
  assert.equal(waiting.status, 'waiting')
  const events = await workflows.getEvents(waiting.runId)
  const first = events.find(event => event.type === 'step/completed')!
  const waitId = events.find(event => event.type === 'step/waiting')!.data.waitId
  await workflows.resume(String(waitId), true)
  await workflows.waitForIdle()
  assert.deepEqual((await workflows.get(waiting.runId))?.output, first.data.output)
})

test('completed script replays from its journal after restarting without the JS plugin', async t => {
  const workflowDir = makeTempDir('js-replay-')
  writeSteps(workflowDir, 'saved', ['js', { code: 'return { text: "{{literal}}" }' }],
    ['human.confirm', { question: '{{step1.text}}' }])
  const first = await startExampleHost({ workflowDir, enabledPlugins: [...BASE_ENABLED, 'flowx-node-js'] })
  let waitId: string
  let runId: string
  try {
    const response = await first.url('/api/runs', { method: 'POST', body: { definitionId: 'saved', input: {} } })
    runId = (await response.json()).runId
    const { workflows } = first.host.ctx
    await workflows.waitForIdle()
    const waiting = await workflows.get(runId)
    assert.equal(waiting?.status, 'waiting')
    waitId = waiting!.wait!.waitId
  } finally {
    await first.host.stop()
  }
  const second = await startExampleHost({ workflowDir, dataDir: first.dataDir })
  t.after(() => second.host.stop())
  const { workflows } = second.host.ctx
  await workflows.resume(waitId, true)
  await workflows.waitForIdle()
  assert.equal((await workflows.get(runId))?.status, 'completed')
})
