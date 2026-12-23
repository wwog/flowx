import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  FlowxError,
  runWorkflowGraph,
  z,
  type WorkflowGraph,
} from '../packages/sdk/src/index.ts'
import { coreFor, echoNode, installFlowNodes, makeTempDir, runToIdle, writeGraph } from './helpers.ts'
import { hostFor } from './host-helpers.ts'

test('flow.if takes the true/false branch and merges at the shared continuation', async (t) => {
  const workflows = makeTempDir('branch-')
  writeGraph(workflows, {
    id: 'branch',
    graph: {
      nodes: [
        { id: 'manual', type: 'trigger.manual', config: {} },
        { id: 'check', type: 'flow.if', config: { left: '{{input.status}}', operator: 'eq', right: 200 } },
        { id: 'ok', type: 'echo', config: { text: 'ok {{input.name}}' } },
        { id: 'bad', type: 'echo', config: { text: 'bad {{input.name}}' } },
        { id: 'merge', type: 'echo', config: { text: 'merged' } },
      ],
      edges: [
        { id: 'e0', from: 'manual', to: 'check' },
        { id: 'e1', from: 'check', to: 'ok', fromPort: 'true' },
        { id: 'e2', from: 'check', to: 'bad', fromPort: 'false' },
        { id: 'e3', from: 'ok', to: 'merge' },
        { id: 'e4', from: 'bad', to: 'merge' },
      ],
    },
  })
  const harness = coreFor(t, workflows, { nodes: [echoNode] })
  installFlowNodes(harness)
  const customEcho = harness.ctx.nodes.entries().find((entry) => entry.definition.name === 'echo')
  assert.equal(customEcho?.builtin, false)
  assert.equal(customEcho?.plugin, 'test-test-nodes')
  const officialIf = harness.ctx.nodes.entries().find((entry) => entry.definition.name === 'flow.if')
  assert.equal(officialIf?.builtin, true)
  assert.equal(officialIf?.plugin, 'test-node-flow')

  for (const [status, name, branch] of [[200, 'Ada', 'ok'], [500, 'Bob', 'bad']] as const) {
    const run = await runToIdle(harness.workflows, 'branch', { status, name })
    assert.equal(run.status, 'completed')
    assert.deepEqual(run.output, { text: 'merged' })
    const events = await harness.workflows.getEvents(run.runId)
    const steps = events.filter(e => e.type === 'step/started')
    assert.deepEqual(steps.map(e => e.data.node), ['flow.if', 'echo', 'echo'])
    assert.deepEqual(steps.slice(1).map(e => e.data.input), [{ text: branch + ' ' + name }, { text: 'merged' }])
  }
  assert.deepEqual(harness.runtime.errors, [])
})

function loopGraph(type: 'flow.loop' | 'flow.foreach', config: Record<string, unknown>, body: string, after: string): WorkflowGraph {
  return {
    nodes: [
      { id: 'manual', type: 'trigger.manual' },
      { id: 'repeat', type, config },
      { id: 'body', type: 'echo', config: { text: body } },
      { id: 'after', type: 'echo', config: { text: after } },
    ],
    edges: [
      { id: 'e0', from: 'manual', to: 'repeat' },
      { id: 'e1', from: 'repeat', to: 'body', fromPort: 'body' },
      { id: 'e2', from: 'body', to: 'repeat' },
      { id: 'e3', from: 'repeat', to: 'after', fromPort: 'done' },
    ],
  }
}

test('loop and foreach collect results in order, skip empty inputs and never create control calls', async t => {
  const dir = makeTempDir()
  const indexed = 'n={{loop.index}}'
  const item = 'item={{loop.item}}@{{loop.index}}'
  const summary = 'total={{repeat.count}}'
  const graphs = {
    fixed: loopGraph('flow.loop', { count: 3 }, indexed, summary + ' {{repeat.results.0.text}} {{repeat.results.2.text}}'),
    variable: loopGraph('flow.loop', { count: '{{input.times}}' }, indexed, summary),
    items: loopGraph('flow.foreach', { items: '{{input.items}}' }, item, summary + ' {{repeat.results.0.text}} {{repeat.results.1.text}}'),
    empty: loopGraph('flow.foreach', { items: '{{input.items}}' }, item, summary),
  }
  for (const [id, graph] of Object.entries(graphs)) writeGraph(dir, { id, graph })
  const harness = coreFor(t, dir, { nodes: [echoNode] })
  installFlowNodes(harness)

  async function check(id: keyof typeof graphs, input: object, texts: string[]) {
    const run = await runToIdle(harness.workflows, id, input)
    assert.equal(run.status, 'completed', id)
    assert.deepEqual(run.output, { text: texts.at(-1) })
    const events = await harness.workflows.getEvents(run.runId)
    const calls = events.filter(e => e.type === 'step/started')
    assert.deepEqual(calls.map(e => [e.data.callIndex, e.data.node, e.data.input]),
      texts.map((text, i) => [i + 1, 'echo', { text }]))
    assert.ok(events.every(e => !String(e.data.node).startsWith('flow.')))
  }
  await check('fixed', {}, ['n=0', 'n=1', 'n=2', 'total=3 n=0 n=2'])
  await check('variable', { times: 2 }, ['n=0', 'n=1', 'total=2'])
  await check('variable', { times: '3' }, ['n=0', 'n=1', 'n=2', 'total=3'])
  await check('variable', { times: 0 }, ['total=0'])
  await check('items', { items: ['a', 'b'] }, ['item=a@0', 'item=b@1', 'total=2 item=a@0 item=b@1'])
  await check('empty', { items: [] }, ['total=0'])
})

test('non-integer and over-limit counts fail before any step starts', async t => {
  const dir = makeTempDir()
  const graph = loopGraph('flow.loop', { count: '{{input.count}}', maxIterations: 2 }, 'body', 'done')
  writeGraph(dir, { id: 'limit', graph })
  const harness = coreFor(t, dir, { nodes: [echoNode] })
  installFlowNodes(harness)
  for (const [count, message] of [
    [2.5, /count must be a non-negative integer/],
    [5, /count \(5\) exceeds maxIterations \(2\)/],
  ] as const) {
    const run = await runToIdle(harness.workflows, 'limit', { count })
    assert.equal(run.status, 'failed')
    assert.equal(run.error?.code, 'GRAPH_CONFIG_ERROR')
    assert.match(run.error.message, message)
    const events = await harness.workflows.getEvents(run.runId)
    assert.deepEqual(events.map(e => e.type), ['run/created', 'run/failed'])
  }
})

test('nested flow.loop nodes maintain separate frames and restore the outer loop after the inner done', async (t) => {
  const workflows = makeTempDir('loop-nested-')
  writeGraph(workflows, {
    id: 'loop-nested',
    graph: {
      nodes: [
        { id: 'manual', type: 'trigger.manual', config: {} },
        { id: 'outer', type: 'flow.loop', config: { count: 2 } },
        { id: 'inner', type: 'flow.loop', config: { count: 2 } },
        { id: 'tick', type: 'echo', config: { text: 'i={{loop.index}}' } },
        { id: 'afterInner', type: 'echo', config: { text: 'after={{inner.count}}' } },
        { id: 'summary', type: 'echo', config: { text: 'outer={{outer.count}};inner={{inner.count}}' } },
      ],
      edges: [
        { id: 'e0', from: 'manual', to: 'outer' },
        { id: 'e1', from: 'outer', to: 'inner', fromPort: 'body' },
        { id: 'e2', from: 'inner', to: 'tick', fromPort: 'body' },
        { id: 'e3', from: 'tick', to: 'inner' },
        { id: 'e4', from: 'inner', to: 'afterInner', fromPort: 'done' },
        { id: 'e5', from: 'afterInner', to: 'outer' },
        { id: 'e6', from: 'outer', to: 'summary', fromPort: 'done' },
      ],
    },
  })
  const harness = coreFor(t, workflows, { nodes: [echoNode] })
  installFlowNodes(harness)

  const run = await runToIdle(harness.workflows, 'loop-nested')
  assert.equal(run.status, 'completed')
  assert.deepEqual(run.output, { text: 'outer=2;inner=2' })
  const events = await harness.workflows.getEvents(run.runId)
  const steps = events.filter(e => e.type === 'step/started')
  const frame = (nodeId: string, index: number) => ({ nodeId, kind: 'loop', index, total: 2 })
  const expected = [0, 1].flatMap(outer => [
    { nodeId: 'tick', loops: [frame('outer', outer), frame('inner', 0)] },
    { nodeId: 'tick', loops: [frame('outer', outer), frame('inner', 1)] },
    { nodeId: 'afterInner', loops: [frame('outer', outer)] },
  ])
  assert.deepEqual(steps.map(e => e.data.graph), [...expected, { nodeId: 'summary' }])
  assert.deepEqual(steps.map(e => (e.data.input as { text: string }).text),
    ['i=0', 'i=1', 'after=2', 'i=0', 'i=1', 'after=2', 'outer=2;inner=2'])
})

test('saving a flow.if/flow.loop graph via API round-trips fromPort edges and the saved graph runs', async (t) => {
  const workflows = makeTempDir('save-control-')
  const th = await hostFor(t, { workflowDir: workflows })
  const graph = {
    title: 'Saved control flow',
    nodes: [
      { id: 'manual', type: 'trigger.manual', config: {}, position: { x: 10, y: 20 } },
      { id: 'repeat', type: 'flow.loop', config: { count: '{{input.times}}' }, position: { x: 200, y: 20 } },
      { id: 'body', type: 'bash', config: { command: 'echo "n={{loop.index}}"' }, position: { x: 400, y: 10 } },
      { id: 'check', type: 'flow.if', config: { left: '{{repeat.count}}', operator: 'eq', right: 2 }, position: { x: 400, y: 160 } },
      { id: 'ok', type: 'bash', config: { command: 'echo ok' }, position: { x: 600, y: 120 } },
      { id: 'fail', type: 'bash', config: { command: 'echo fail' }, position: { x: 600, y: 220 } },
    ],
    edges: [
      { id: 'e0', from: 'manual', to: 'repeat' },
      { id: 'e1', from: 'repeat', to: 'body', fromPort: 'body' },
      { id: 'e2', from: 'body', to: 'repeat' },
      { id: 'e3', from: 'repeat', to: 'check', fromPort: 'done' },
      { id: 'e4', from: 'check', to: 'ok', fromPort: 'true' },
      { id: 'e5', from: 'check', to: 'fail', fromPort: 'false' },
    ],
  }
  const response = await th.url('/api/workflows/saved-control/graph', { method: 'PUT', body: graph })
  assert.equal(response.status, 200, await response.clone().text())
  const saved = await response.json()
  assert.equal(saved.ok, true)
  assert.equal(saved.workflow.id, 'saved-control')
  assert.deepEqual(saved.workflow.graph.edges, graph.edges)
  const source = JSON.parse(readFileSync(join(workflows, 'saved-control.flowx.json'), 'utf8'))
  assert.deepEqual(source.graph.edges, graph.edges)

  const start = await th.url('/api/runs', {
    method: 'POST',
    body: { definitionId: 'saved-control', input: { times: 2 } },
  })
  assert.equal(start.status, 200, await start.clone().text())
  const runId = ((await start.json()) as { runId: string }).runId
  await th.host.ctx.workflows.waitForIdle()
  const run = await th.host.ctx.workflows.get(runId)
  assert.equal(run?.status, 'completed')
  const output = run?.output as { exitCode: number; stdout: string; ok: boolean }
  assert.equal(output.exitCode, 0)
  assert.equal(output.ok, true)
  assert.equal(output.stdout, 'ok\n')
  assert.equal((run.output as { stderr: string }).stderr, '')
  const events = await th.host.ctx.workflows.getEvents(runId)
  const started = events.filter(e => e.type === 'step/started')
  assert.deepEqual(started.map(e => e.data.node), ['bash', 'bash', 'flow.if', 'bash'])
  assert.deepEqual(started.map(e => e.data.input), [
    { command: 'echo "n=0"' }, { command: 'echo "n=1"' },
    { left: 2, operator: 'eq', right: 2 }, { command: 'echo ok' },
  ])
  const completed = events.filter(e => e.type === 'step/completed')
  assert.deepEqual(completed[2].data.output, { result: true })
  const traces = [
    ...[0, 1].map(index => ({ nodeId: 'body', loops: [{ nodeId: 'repeat', kind: 'loop', index, total: 2 }] })),
    { nodeId: 'check' }, { nodeId: 'ok' },
  ]
  for (const steps of [started, completed]) {
    assert.deepEqual(steps.map(e => e.data.graph), traces)
    assert.deepEqual(steps.map(e => e.data.callIndex), [1, 2, 3, 4])
  }
  assert.deepEqual(th.host.kernel.errors, [])
})

test('a cycle without flow.loop is bounded by GRAPH_STEP_LIMIT and does not hang', async () => {
  const graph: WorkflowGraph = {
    nodes: [
      { id: 'manual', type: 'trigger.manual', config: {} },
      { id: 'a', type: 'echo', config: { text: 'a' } },
      { id: 'b', type: 'echo', config: { text: 'b' } },
    ],
    edges: [
      { id: 'e0', from: 'manual', to: 'a' },
      { id: 'e1', from: 'a', to: 'b' },
      { id: 'e2', from: 'b', to: 'a' },
    ],
  }
  let calls = 0
  await assert.rejects(
    runWorkflowGraph(
      {
        input: null,
        async call() {
          calls += 1
          return { text: 'x' }
        },
      },
      graph,
    ),
    (error: unknown) => error instanceof FlowxError && error.code === 'GRAPH_STEP_LIMIT',
  )
  assert.ok(calls > 1000)
})

test('flow.if operators cover truthiness, equality, ordering and contains', async (t) => {
  const harness = coreFor(t, makeTempDir('flow-if-operators-'))
  installFlowNodes(harness)
  const node = harness.ctx.nodes.get('flow.if')
  assert.ok(node)
  const evaluate = async (input: Record<string, unknown>): Promise<boolean> => {
    const result = (await node.execute(input as never, {} as never)) as { result: boolean }
    return result.result
  }
  assert.equal(await evaluate({ left: 'yes' }), true)
  assert.equal(await evaluate({ left: 'false' }), false)
  assert.equal(await evaluate({ left: 0, operator: 'truthy' }), false)
  assert.equal(await evaluate({ left: 0, operator: 'falsy' }), true)
  assert.equal(await evaluate({ left: 200, operator: 'eq', right: '200' }), true)
  assert.equal(await evaluate({ left: 'hello', operator: 'eq', right: 'hello' }), true)
  assert.equal(await evaluate({ left: { a: 1, b: [2] }, operator: 'eq', right: { b: [2], a: 1 } }), true)
  assert.equal(await evaluate({ left: 'abc', operator: 'ne', right: 'abd' }), true)
  assert.equal(await evaluate({ left: 5, operator: 'gt', right: 3 }), true)
  assert.equal(await evaluate({ left: 5, operator: 'gte', right: 5 }), true)
  assert.equal(await evaluate({ left: 5, operator: 'lt', right: 5 }), false)
  assert.equal(await evaluate({ left: 5, operator: 'lte', right: 5 }), true)
  assert.equal(await evaluate({ left: 'hello world', operator: 'contains', right: 'world' }), true)
  assert.equal(await evaluate({ left: ['a', 'b'], operator: 'contains', right: 'b' }), true)
  assert.equal(await evaluate({ left: ['a', 'b'], operator: 'contains', right: 'z' }), false)
})

test('every loop path must return, including unselected branches and nested done paths', async t => {
  const dir = makeTempDir()
  const graph: WorkflowGraph = {
    nodes: [
      { id: 'start', type: 'trigger.manual' },
      { id: 'each', type: 'flow.foreach', config: { items: [true, false, true] } },
      { id: 'if1', type: 'flow.if', config: { left: '{{loop.item}}' } },
      { id: 'body', type: 'echo', config: { text: 'yes' } },
    ],
    edges: [
      { id: 'a', from: 'start', to: 'each' }, { id: 'b', from: 'each', to: 'if1', fromPort: 'body' },
      { id: 'c', from: 'if1', to: 'body', fromPort: 'true' }, { id: 'd', from: 'body', to: 'each' },
    ],
  }
  writeGraph(dir, { id: 'short', graph })
  const h = coreFor(t, dir)
  assert.match(h.definitions.load(h.definitions.get('short')!).incompleteReason!, /return to loop/)
  await assert.rejects(h.workflows.start('short'), { code: 'INVALID_GRAPH' })
  assert.deepEqual(h.store.listRunIds(), [])
  const ctx = { input: null, async call() { assert.fail('must validate before dispatch') } }
  const incomplete = () => assert.rejects(runWorkflowGraph(ctx, graph), { code: 'INVALID_GRAPH' })
  graph.edges.push({ id: 'e', from: 'if1', to: 'end', fromPort: 'false' })
  graph.nodes.push({ id: 'end', type: 'echo' })
  await incomplete()
  graph.nodes.push({ id: 'trap', type: 'echo' })
  graph.edges.push({ id: 'f', from: 'end', to: 'trap' }, { id: 'g', from: 'trap', to: 'end' })
  await incomplete()
  graph.nodes.at(-2)!.type = 'flow.loop'
  graph.edges.at(-2)!.fromPort = 'body'
  await incomplete()
  graph.edges.push({ id: 'h', from: 'end', fromPort: 'done', to: 'each' })
  graph.edges.at(-2)!.to = 'each'
  await incomplete()
})

test('a merge cannot consume another iteration’s output, even after a wait and replay', async t => {
  const dir = makeTempDir()
  const graph: WorkflowGraph = {
    nodes: [
      { id: 'start', type: 'trigger.manual' },
      { id: 'each', type: 'flow.foreach', config: { items: ['A', 'B', 'C'] } },
      { id: 'check', type: 'flow.if', config: { left: '{{loop.item}}', operator: 'eq', right: 'B' } },
      { id: 'ok', type: 'echo', config: { text: '{{loop.item}}' } },
      { id: 'ask', type: 'ask' },
      { id: 'merge', type: 'echo', config: { text: '{{ok.text}}' } },
    ],
    edges: [
      { id: 'a', from: 'start', to: 'each' }, { id: 'b', from: 'each', fromPort: 'body', to: 'check' },
      { id: 'c', from: 'check', fromPort: 'false', to: 'ok' }, { id: 'd', from: 'check', fromPort: 'true', to: 'ask' },
      { id: 'e', from: 'ok', to: 'merge' }, { id: 'f', from: 'ask', to: 'merge' },
      { id: 'g', from: 'merge', to: 'each' },
    ],
  }
  writeGraph(dir, { id: 'guard', graph })
  const h = coreFor(t, dir, { nodes: [echoNode, {
    name: 'ask', effect: 'external', input: z.object({}), output: z.boolean(),
    execute(_, exec) { exec.suspend('continue?') },
  }] })
  installFlowNodes(h)
  const { runId } = await h.workflows.start('guard')
  await h.workflows.waitForIdle()
  await h.workflows.resume((await h.workflows.get(runId))!.wait!.waitId, true)
  await h.workflows.waitForIdle()
  assert.equal((await h.workflows.get(runId))?.error?.code, 'GRAPH_TEMPLATE_ERROR')
  assert.equal(h.store.read(runId).filter(e => e.type === 'step/started' && e.data.node === 'echo').length, 2)
  const scopes: any[] = []
  const result = await runWorkflowGraph({
    input: 'original',
    usesGraphContext: name => name === 'echo',
    async call(name, _input, info, scope) {
      if (name === 'flow.if') return { result: info.loops![0]!.index === 1 }
      if (info.nodeId === 'merge') scopes.push(scope)
      return info.nodeId
    },
  }, graph)
  assert.deepEqual(result, { results: ['merge', 'merge', 'merge'], count: 3 })
  assert.deepEqual(scopes.map(s => s.ok), ['ok', undefined, 'ok'])
  assert.deepEqual(scopes[1].loop.results, ['merge'])
  assert.equal(scopes[1].input, 'original')
})
