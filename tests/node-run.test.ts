import test from 'node:test'
import assert from 'node:assert/strict'
import { z } from '@flowx/sdk'
import { createCoreHarness, makeTempDir, writeGraph, writeLoopWorkflow, writeSteps } from './helpers.ts'
import { startExampleHost } from './host-helpers.ts'

test('only can reuse a previous path without invoking other nodes, even after edits and restart', async t => {
  const workflowDir = makeTempDir('reuse-')
  writeSteps(workflowDir, 'review', ['bash', { command: 'printf first' }],
    ['human.confirm', { question: 'old' }], ['bash', { command: 'echo downstream' }])
  writeSteps(workflowDir, 'another', ['delay', { durationMs: 0 }])
  const host = await startExampleHost({ workflowDir })
  const { workflows, definitions } = host.host.ctx
  let runId: string, waitId: string, sourceId: string
  try {
    const started = await workflows.start('review', { tag: 'saved' }, { target: { mode: 'through', nodeId: 'step1' } })
    sourceId = started.runId
    await workflows.waitForIdle()
    const graph = structuredClone(definitions.load(definitions.get('review')!).graph)
    graph.nodes[0]!.config = { command: 'printf changed' }
    graph.nodes[1]!.config = { question: '{{input.tag}} {{prev.stdout}} {{step1.stdout}}' }
    const { revision } = definitions.saveGraph({ id: 'review', ...graph })
    const target = { mode: 'only', nodeId: 'step2', reuseRunId: sourceId }
    const start = (definitionId: string, target: unknown) => host.url('/api/runs', {
      method: 'POST', body: { definitionId, target, revision: definitionId === 'review' ? revision : undefined },
    })
    assert.equal((await start('review', { ...target, mode: 'through' })).status, 400)
    assert.equal((await start('review', { ...target, reuseRunId: 'unknown' })).status, 400)
    assert.equal((await start('another', { ...target, nodeId: 'step1' })).status, 400)
    const isolated = await workflows.start('review', { tag: 'new' }, { target: { mode: 'only', nodeId: 'step2' } })
    await workflows.waitForIdle()
    assert.equal((await workflows.get(isolated.runId))?.error?.code, 'GRAPH_TEMPLATE_ERROR')
    const response = await start('review', target)
    assert.equal(response.status, 200)
    runId = (await response.json()).runId
    await workflows.waitForIdle()
    const run = (await workflows.get(runId))!
    assert.equal(run.callCount, 1)
    assert.deepEqual(run.target, target)
    waitId = run.wait!.waitId
    const events = await workflows.getEvents(runId)
    assert.deepEqual(events.find(e => e.type === 'step/started')!.data.input, { question: 'saved first first' })
    definitions.saveGraph({ id: 'review', nodes: [], edges: [] })
  } finally {
    await host.host.stop()
  }
  const restarted = await startExampleHost({ workflowDir, dataDir: host.dataDir })
  t.after(() => restarted.host.stop())
  const resumed = restarted.host.ctx.workflows
  await resumed.resume(waitId, true)
  await resumed.waitForIdle()
  const result = (await resumed.get(runId))!
  assert.equal(result.output, true)
  assert.equal(result.target?.reuseRunId, sourceId)
  assert.equal(result.callCount, 1)
})

test('consecutive single steps keep named outputs, advance prev and accept explicit input', async t => {
  const workflowDir = makeTempDir('reuse-chain-')
  writeSteps(workflowDir, 'chain', ['echo', { text: '{{input.name}}' }],
    ['echo', { text: 'second-{{prev.text}}' }],
    ['echo', { text: '{{step1.text}} / {{prev.text}} / {{input.name}}' }])
  const harness = createCoreHarness(makeTempDir(), { workflowDir, nodes: [
    { name: 'echo', effect: 'external', input: z.any(), output: z.any(), execute: input => input },
  ] })
  t.after(() => harness.cleanup())
  const { workflows } = harness
  const single = async (nodeId: string, input?: unknown, reuseRunId?: string) => {
    const target = { mode: 'only' as const, nodeId, ...(reuseRunId && { reuseRunId }) }
    const { runId } = await workflows.start('chain', input, { target })
    await workflows.waitForIdle()
    const run = (await workflows.get(runId))!
    assert.equal(run.callCount, 1)
    return run
  }
  const first = await single('step1', { name: 'old' })
  const second = await single('step2', undefined, first.runId)
  const third = await single('step3', { name: 'new' }, second.runId)
  assert.deepEqual(third.output, { text: 'old / second-old / new' })
})

test('reused graph context uses the last actual iteration, skips other branches and excludes downstream results', async t => {
  const workflowDir = makeTempDir('reuse-loop-')
  writeGraph(workflowDir, { id: 'items', graph: {
    nodes: [
      { id: 'start', type: 'trigger.manual' },
      { id: 'each', type: 'flow.foreach', config: { items: '{{input.items}}' } },
      { id: 'check', type: 'flow.if', config: { value: '{{loop.index}}' } },
      { id: 'first', type: 'echo', config: { message: 'first only' } },
      { id: 'report', type: 'inspect' },
      { id: 'finish', type: 'echo', config: { summary: '{{each.results}}' } },
    ],
    edges: [
      { id: 'a', from: 'start', to: 'each' },
      { id: 'b', from: 'each', fromPort: 'body', to: 'check' },
      { id: 'c', from: 'check', fromPort: 'true', to: 'first' },
      { id: 'd', from: 'first', to: 'report' },
      { id: 'e', from: 'check', fromPort: 'false', to: 'report' },
      { id: 'f', from: 'report', to: 'each' },
      { id: 'g', from: 'each', fromPort: 'done', to: 'finish' },
    ],
  } })
  let upstreamCalls = 0
  const harness = createCoreHarness(makeTempDir(), { workflowDir, nodes: [
    { name: 'flow.if', effect: 'pure', input: z.any(), output: z.any(),
      execute: input => { upstreamCalls++; return { result: input.value === 0 } } },
    { name: 'echo', effect: 'external', input: z.any(), output: z.any(),
      execute: input => { upstreamCalls++; return input } },
    { name: 'inspect', effect: 'pure', graphContext: true, input: z.any(), output: z.any(),
      execute: (_, exec) => exec.graphContext },
  ] })
  t.after(() => harness.cleanup())
  const { workflows } = harness
  const { runId } = await workflows.start('items', { items: ['a', 'b'] })
  await workflows.waitForIdle()
  const original = (await workflows.get(runId))!
  assert.equal(original.status, 'completed')
  const graph = structuredClone(harness.definitions.load(harness.definitions.get('items')!).graph)
  graph.nodes.find(node => node.id === 'each')!.config = { items: ['new-a', 'new-b'] }
  harness.definitions.saveGraph({ id: 'items', ...graph })
  async function reuse(nodeId: string, reuseRunId = runId) {
    const next = await workflows.start('items', undefined, { target: { mode: 'only', nodeId, reuseRunId } })
    await workflows.waitForIdle()
    const run = (await workflows.get(next.runId))!
    assert.equal(run.callCount, 1)
    assert.equal(run.status, 'completed')
    return run
  }
  const report = await reuse('report')
  const expected = (original.output as { summary: unknown[] }).summary[1]
  assert.deepEqual(report.output, expected)
  assert.deepEqual((await reuse('report', report.runId)).output, expected)
  assert.equal(upstreamCalls, 4)
  assert.deepEqual((await reuse('finish')).output, original.output)
})

test('manual node runs validate the saved graph and stop at the requested step or loop', async t => {
  const workflowDir = makeTempDir('targeted-')
  writeLoopWorkflow(workflowDir)
  const host = await startExampleHost({ workflowDir })
  t.after(() => host.host.stop())
  const { workflows, definitions } = host.host.ctx
  const definitionId = 'loop-test'
  const revision = definitions.get(definitionId)!.revision
  const start = (target: unknown, version = revision) => host.url('/api/runs', {
    method: 'POST', body: { definitionId, revision: version, target },
  })
  for (const target of [null, {}, { nodeId: 'hello', mode: 'other' }, { nodeId: 'missing', mode: 'only' },
    { nodeId: 'manual', mode: 'through' }, { nodeId: 'repeat', mode: 'only' }]) {
    const res = await start(target)
    assert.equal(res.status, 400)
    assert.equal((await res.json() as any).error.code, 'INVALID_TARGET')
  }
  assert.equal((await start({ nodeId: 'hello', mode: 'through' }, 'stale')).status, 412)
  assert.deepEqual(await workflows.list(), [])
  async function run(nodeId: string, mode = 'through') {
    const target = { nodeId, mode }
    const res = await start(target)
    assert.equal(res.status, 200)
    const { runId } = await res.json() as { runId: string }
    await workflows.waitForIdle()
    const view = (await workflows.get(runId))!
    assert.deepEqual(view.target, target)
    assert.equal(view.revision, revision)
    assert.deepEqual((await workflows.listSummaries()).find(item => item.runId === runId)?.target, target)
    return view
  }
  const body = await run('hello')
  assert.equal(body.callCount, 1)
  assert.equal((body.output as any).stdout, '第 0 轮\n')
  const loop = await run('repeat')
  assert.equal(loop.callCount, 3)
  assert.equal((loop.output as any).results.length, 3)
  const check = await run('check')
  assert.deepEqual(check.output, { result: true })
  const skipped = await start({ nodeId: 'fallback', mode: 'only', reuseRunId: check.runId })
  assert.equal(skipped.status, 400)
  assert.equal((await skipped.json() as any).error.code, 'UPSTREAM_UNAVAILABLE')
  const missed = await run('fallback')
  assert.equal(missed.error?.code, 'TARGET_NOT_REACHED')
  assert.equal(missed.callCount, 4, 'did not execute the unrelated branch')
  const single = await run('fallback', 'only')
  assert.equal(single.callCount, 1)
  assert.equal((single.output as any).exitCode, 1)
  const missing = await run('hello', 'only')
  assert.equal(missing.error?.code, 'GRAPH_TEMPLATE_ERROR')
  assert.equal(missing.callCount, 0)
  assert.equal(definitions.get(definitionId)!.revision, revision)
  const graph = definitions.load(definitions.get(definitionId)!).graph
  const draft = definitions.saveGraph({ id: definitionId, nodes: graph.nodes, edges: [] })
  const incomplete = await start({ nodeId: 'fallback', mode: 'only' }, draft.revision)
  assert.equal(incomplete.status, 400)
  assert.equal((await incomplete.json() as any).error.code, 'INVALID_GRAPH')
})

test('through skips side effects once the last iteration cannot reach the target', async t => {
  const workflowDir = makeTempDir('target-loop-')
  writeGraph(workflowDir, { id: 'branch', graph: {
    nodes: [
      { id: 'start', type: 'trigger.manual' },
      { id: 'each', type: 'flow.foreach', config: { items: '{{input}}' } },
      { id: 'check', type: 'flow.if', config: { result: '{{loop.item}}' } },
      { id: 'target', type: 'send', config: { text: 'wanted' } },
      { id: 'other', type: 'send', config: { text: 'other-{{loop.index}}' } },
      { id: 'after', type: 'send', config: { text: 'done' } },
    ],
    edges: [
      { id: 'a', from: 'start', to: 'each' },
      { id: 'b', from: 'each', fromPort: 'body', to: 'check' },
      { id: 'c', from: 'check', fromPort: 'true', to: 'target' },
      { id: 'd', from: 'check', fromPort: 'false', to: 'other' },
      { id: 'e', from: 'target', to: 'each' },
      { id: 'f', from: 'other', to: 'each' },
      { id: 'g', from: 'each', fromPort: 'done', to: 'after' },
    ],
  } })
  const sent: string[] = []
  const harness = createCoreHarness(makeTempDir(), { workflowDir, nodes: [
    { name: 'flow.if', effect: 'pure', input: z.any(), output: z.any(), execute: input => input },
    { name: 'send', effect: 'external', input: z.any(), output: z.any(),
      execute: input => { sent.push(input.text); return input.text } },
  ] })
  t.after(() => harness.cleanup())
  const { workflows } = harness
  async function through(nodeId: string, items: boolean[]) {
    sent.length = 0
    const { runId } = await workflows.start('branch', items, { target: { mode: 'through', nodeId } })
    await workflows.waitForIdle()
    return (await workflows.get(runId))!
  }
  assert.equal((await through('target', [false, false])).error?.code, 'TARGET_NOT_REACHED')
  assert.deepEqual(sent, ['other-0'])
  const reached = await through('target', [false, true])
  assert.equal(reached.output, 'wanted')
  assert.deepEqual(sent, ['other-0', 'wanted'])
  const single = await workflows.start('branch', undefined, {
    target: { mode: 'only', nodeId: 'target', reuseRunId: reached.runId },
  })
  await workflows.waitForIdle()
  await assert.rejects(workflows.start('branch', undefined, {
    target: { mode: 'only', nodeId: 'check', reuseRunId: single.runId },
  }), { code: 'UPSTREAM_UNAVAILABLE' })
  assert.equal((await through('each', [false])).status, 'completed')
  assert.deepEqual(sent, ['other-0'])
  assert.equal((await through('after', [false])).output, 'done')
  assert.deepEqual(sent, ['other-0', 'done'])
})

test('single-node reuse rejects a rewired last edge before starting an external call', async t => {
  const workflowDir = makeTempDir('reuse-rewired-')
  writeSteps(workflowDir, 'chain', ['send'], ['send'], ['send'])
  const harness = createCoreHarness(makeTempDir(), { workflowDir, nodes: [
    { name: 'send', effect: 'external', input: z.any(), output: z.any(), execute: () => 'sent' },
  ] })
  t.after(() => harness.cleanup())
  const { definitions, workflows } = harness
  const { runId } = await workflows.start('chain', {}, { target: { mode: 'through', nodeId: 'step1' } })
  await workflows.waitForIdle()
  const { nodes } = definitions.load(definitions.get('chain')!).graph
  definitions.saveGraph({ id: 'chain', nodes, edges: [
    { id: 'a', from: 'step1', to: 'step3' }, { id: 'b', from: 'step3', to: 'step2' },
  ] })
  await assert.rejects(workflows.start('chain', undefined, {
    target: { mode: 'only', nodeId: 'step3', reuseRunId: runId },
  }), { code: 'UPSTREAM_UNAVAILABLE' })
  assert.equal((await workflows.list()).length, 1)
})

test('node run scope survives suspension, revision changes and host restart', async t => {
  const workflowDir = makeTempDir('targeted-wait-')
  writeSteps(workflowDir, 'review', ['delay', { durationMs: 1 }], ['human.confirm', { question: '继续？' }],
    ['bash', { command: 'echo {{prev}}' }], ['human.confirm', { question: '不应执行' }])
  const first = await startExampleHost({ workflowDir })
  const { workflows, definitions } = first.host.ctx
  const revision = definitions.get('review')!.revision
  const cases = [
    { mode: 'only', nodeId: 'step2' },
    { mode: 'through', nodeId: 'step3' },
  ] as const
  const waits = []
  try {
    for (const target of cases) {
      const { runId } = await workflows.start('review', {}, { target })
      await workflows.waitForIdle()
      waits.push((await workflows.get(runId))!.wait!)
    }
    definitions.saveGraph({ id: 'review', nodes: [], edges: [] })
  } finally {
    await first.host.stop()
  }
  const second = await startExampleHost({ workflowDir, dataDir: first.dataDir })
  t.after(() => second.host.stop())
  const resumed = second.host.ctx.workflows
  for (const [index, wait] of waits.entries()) {
    await resumed.resume(wait.waitId, true)
    await resumed.waitForIdle()
    const view = (await resumed.get(wait.runId))!
    assert.equal(view.revision, revision)
    assert.equal(view.status, 'completed')
    assert.equal(view.callCount, index ? 3 : 1)
    assert.deepEqual(view.target, cases[index])
    assert.equal(index ? (view.output as any).stdout : view.output, index ? 'true\n' : true)
    const calls = (await resumed.getEvents(wait.runId)).filter(event => event.type === 'step/started')
    assert.equal(calls.length, view.callCount)
  }
})
