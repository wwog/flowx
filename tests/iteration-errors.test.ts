import test from 'node:test'
import assert from 'node:assert/strict'
import { FlowxError, parseWorkflowCanvas, z, type WorkflowGraph } from '@flowx/sdk'
import { apply as flowNodes } from '../packages/node-flow/src/index.ts'
import { createCoreHarness, makeTempDir, sleep, writeGraph } from './helpers.ts'

function batch(onError?: string): WorkflowGraph {
  return {
    nodes: [
      { id: 'start', type: 'trigger.manual' },
      { id: 'each', type: 'flow.foreach', config: { items: '{{input}}', ...(onError && { onError }) } },
      { id: 'check', type: 'flow.if', config: { left: '{{loop.item}}', operator: 'eq', right: 'B' } },
      { id: 'query', type: 'query', config: { item: '{{loop.item}}' }, retry: { maxAttempts: 2, initialDelayMs: 5 } },
      { id: 'record', type: 'record', config: { item: '{{loop.item}}' } },
    ],
    edges: [
      { id: 'a', from: 'start', to: 'each' },
      { id: 'b', from: 'each', fromPort: 'body', to: 'check' },
      { id: 'c', from: 'check', fromPort: 'true', to: 'query' },
      { id: 'd', from: 'check', fromPort: 'false', to: 'record' },
      { id: 'e', from: 'query', to: 'record' },
      { id: 'f', from: 'record', to: 'each' },
    ],
  }
}

const base = { name: 'query', effect: 'pure' as const, input: z.object({ item: z.string() }), output: z.string() }
const record = { ...base, name: 'record', execute: ({ item }: { item: string }) => item }

test('item policy defaults to fail, skips the rest of a branch or collects its original index and error', async t => {
  const dir = makeTempDir()
  for (const policy of ['fail', 'skip', 'collect']) writeGraph(dir, { id: policy, graph: batch(policy === 'fail' ? undefined : policy) })
  for (const value of ['continue', '{{input}}', 'retry']) {
    assert.throws(() => parseWorkflowCanvas({ id: 'bad', graph: batch(value) }), { code: 'INVALID_GRAPH' })
  }
  const h = createCoreHarness(dir, { workflowDir: dir, nodes: [record, {
    ...base, execute() { throw new FlowxError('BAD_ITEM', 'bad B', { kind: 'business' }) },
  }] })
  h.ctx.plugin({ inject: ['nodes'], apply: flowNodes })
  t.after(() => h.cleanup())
  for (const policy of ['fail', 'skip', 'collect']) {
    const { runId } = await h.workflows.start(policy, ['A', 'B', 'C', 'B'])
    await h.workflows.waitForIdle()
    const run = (await h.workflows.get(runId))!
    const log = h.store.read(runId)
    const failed = log.filter(e => e.type === 'step/failed')
    assert.equal(run.status, policy === 'fail' ? 'failed' : 'completed')
    const executed = log.filter(e => e.type === 'step/completed' && e.data.node === 'record')
    assert.deepEqual(executed.map(e => e.data.output), policy === 'fail' ? ['A'] : ['A', 'C'])
    if (policy === 'fail') {
      assert.equal(run.error?.code, 'BAD_ITEM')
      continue
    }
    assert.deepEqual(failed.map(e => e.data.handled), [policy, policy])
    const errors = [1, 3].map(index => ({
      index, item: 'B', nodeId: 'query', node: 'query', callIndex: (index + 1) * 2, attempt: 1,
      error: { name: 'FlowxError', kind: 'business', code: 'BAD_ITEM', message: 'bad B' },
    }))
    assert.deepEqual(run.output, { count: 4, failedCount: 2, results: ['A', 'C'], ...(policy === 'collect' && { errors }) })
  }
})

test('an exhausted item is collected once across retry, restart and resume with the original revision', async t => {
  const dir = makeTempDir()
  const graph = batch('collect')
  graph.nodes.push({ id: 'ask', type: 'ask', config: { failures: '{{loop.errors}}', prior: '{{loop.results}}' } })
  graph.edges.at(-1)!.to = 'ask'
  graph.edges.push({ id: 'back', from: 'ask', to: 'each' })
  writeGraph(dir, { id: 'batch', graph })
  let calls = 0
  const first = createCoreHarness(dir, { workflowDir: dir, nodes: [record, {
    ...base, execute() { calls++; throw new FlowxError('BUSY', 'busy', { kind: 'transient' }) },
  }, {
    name: 'ask', effect: 'external', input: z.unknown(), output: z.boolean(),
    execute(input, exec) { exec.suspend(input) },
  }] })
  first.ctx.plugin({ inject: ['nodes'], apply: flowNodes })
  const { runId } = await first.workflows.start('batch', ['A', 'B', 'C'])
  await first.workflows.waitForIdle()
  await first.workflows.resume((await first.workflows.get(runId))!.wait!.waitId, true)
  await first.workflows.waitForIdle()
  for (let i = 0; i < 100 && !(await first.workflows.get(runId))?.wait; i++) await sleep(10)
  const wait = (await first.workflows.get(runId))!.wait!
  const payload = wait.payload as { prior: boolean[]; failures: { index: number; attempt: number }[] }
  assert.deepEqual(payload.prior, [true])
  assert.equal(payload.failures.length, 1)
  assert.equal(payload.failures[0]!.index, 1)
  assert.equal(payload.failures[0]!.attempt, 2)
  assert.equal(calls, 2)
  first.cleanup()
  writeGraph(dir, { id: 'batch', graph: batch('fail') })
  // No installed nodes. Every prior call, including the error, must replay.
  const h = createCoreHarness(dir, { workflowDir: dir })
  t.after(() => h.cleanup())
  await h.workflows.resume(wait.waitId, false)
  await h.workflows.waitForIdle()
  const run = (await h.workflows.get(runId))!
  assert.deepEqual(run.output, { count: 3, failedCount: 1, results: [true, false], errors: payload.failures })
  assert.equal(h.store.read(runId).filter(e => e.type === 'step/failed').length, 1)
})

test('only the closest loop handles item errors, including empty and all-failed batches', async t => {
  const dir = makeTempDir()
  const graph: WorkflowGraph = {
    nodes: [
      { id: 'start', type: 'trigger.manual' },
      { id: 'outer', type: 'flow.foreach', config: { items: [0, 2], onError: 'skip' } },
      { id: 'inner', type: 'flow.loop', config: { count: '{{loop.item}}', onError: 'collect' } },
      { id: 'query', type: 'query', config: { item: 'bad' } },
    ],
    edges: [
      { id: 'a', from: 'start', to: 'outer' },
      { id: 'b', from: 'outer', fromPort: 'body', to: 'inner' },
      { id: 'c', from: 'inner', fromPort: 'body', to: 'query' },
      { id: 'd', from: 'query', to: 'inner' },
      { id: 'e', from: 'inner', fromPort: 'done', to: 'outer' },
    ],
  }
  writeGraph(dir, { id: 'nested', graph })
  graph.nodes[2]!.config!.onError = 'fail'
  writeGraph(dir, { id: 'strict', graph })
  const h = createCoreHarness(dir, { workflowDir: dir, nodes: [{
    ...base, execute() { throw new FlowxError('REJECTED', 'rejected') },
  }] })
  t.after(() => h.cleanup())
  const { runId } = await h.workflows.start('nested')
  await h.workflows.waitForIdle()
  const output = (await h.workflows.get(runId))!.output as { results: {errors: {index: number}[]}[]; failedCount: number }
  assert.equal(output.failedCount, 0)
  assert.deepEqual(output.results[0], { count: 0, failedCount: 0, results: [], errors: [] })
  assert.deepEqual(output.results[1]!.errors.map(f => f.index), [0, 1])
  const strict = await h.workflows.start('strict')
  await h.workflows.waitForIdle()
  assert.equal((await h.workflows.get(strict.runId))!.error?.code, 'REJECTED')
})

test('collect never swallows interruptions, cancellations, internal errors or invalid output', async t => {
  const dir = makeTempDir()
  writeGraph(dir, { id: 'batch', graph: batch('collect') })
  let mode = ''
  const h = createCoreHarness(dir, { workflowDir: dir, nodes: [record, {
    ...base, effect: 'external',
    execute() {
      if (mode === 'schema') return 123
      if (mode === 'cancel') throw new FlowxError('CANCEL', 'stop', { kind: 'cancelled' })
      if (mode === 'internal') throw new FlowxError('INTERNAL', 'stop', { kind: 'internal' })
      throw new FlowxError('TIMEOUT', 'check', { kind: 'uncertain' })
    },
  }] })
  t.after(() => h.cleanup())
  h.ctx.plugin({ inject: ['nodes'], apply: flowNodes })
  for (const [name, status] of Object.entries({ schema: 'failed', cancel: 'cancelled', internal: 'failed', unknown: 'interrupted' })) {
    mode = name
    const { runId } = await h.workflows.start('batch', ['B', 'C'])
    await h.workflows.waitForIdle()
    assert.equal((await h.workflows.get(runId))!.status, status)
    assert.equal(h.store.read(runId).some(e => e.data.handled || e.data.node === 'record'), false)
    if (name === 'unknown') {
      await h.workflows.confirm(runId, 2, 1, 'verified')
      await h.workflows.waitForIdle()
      assert.deepEqual((await h.workflows.get(runId))!.output, { count: 2, results: ['B', 'C'], failedCount: 0, errors: [] })
    }
  }
})
