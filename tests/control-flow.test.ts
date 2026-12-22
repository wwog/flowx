import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  FlowxError,
  runWorkflowGraph,
  z,
  type WorkflowGraph,
} from '../packages/sdk/src/index.ts'
import { apply as applyNodeFlow } from '../packages/node-flow/src/index.ts'
import { createCoreHarness, makeTempDir, writeGraph } from './helpers.ts'
import { startExampleHost } from './host-helpers.ts'

function workflowDir(prefix: string): string {
  const dir = join(makeTempDir(prefix), 'workflows')
  mkdirSync(dir, { recursive: true })
  return dir
}

const echoNode = {
  name: 'echo',
  effect: 'pure' as const,
  input: z.object({ text: z.string() }),
  output: z.object({ text: z.string() }),
  execute(input: { text: string }) {
    return { text: input.text }
  },
}

function installFlowNodes(harness: ReturnType<typeof createCoreHarness>): void {
  harness.ctx.plugin({
    name: 'test-node-flow',
    inject: ['nodes'],
    apply(pluginCtx) {
      applyNodeFlow(pluginCtx)
    },
  })
}

test('flow.if takes the true/false branch and merges at the shared continuation', async (t) => {
  const workflows = workflowDir('branch-')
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
  const harness = createCoreHarness(join(workflows, '..'), { workflowDir: workflows, nodes: [echoNode] })
  t.after(() => harness.cleanup())
  installFlowNodes(harness)
  const customEcho = harness.ctx.nodes.entries().find((entry) => entry.definition.name === 'echo')
  assert.equal(customEcho?.builtin, false)
  assert.equal(customEcho?.plugin, 'test-test-nodes')
  const officialIf = harness.ctx.nodes.entries().find((entry) => entry.definition.name === 'flow.if')
  assert.equal(officialIf?.builtin, true)
  assert.equal(officialIf?.plugin, 'test-node-flow')

  const ok = await harness.workflows.start('branch', { status: 200, name: 'Ada' })
  await harness.workflows.waitForIdle()
  const okView = await harness.workflows.get(ok.runId)
  assert.equal(okView?.status, 'completed')
  assert.deepEqual(okView?.output, { text: 'merged' })
  const okEvents = await harness.workflows.getEvents(ok.runId)
  assert.deepEqual(
    okEvents.filter((event) => event.type === 'step/started').map((event) => event.data.node),
    ['flow.if', 'echo', 'echo'],
  )
  const okInputs = okEvents
    .filter((event) => event.type === 'step/started' && event.data.node === 'echo')
    .map((event) => (event.data.input as { text: string }).text)
  assert.deepEqual(okInputs, ['ok Ada', 'merged'])

  const bad = await harness.workflows.start('branch', { status: 500, name: 'Bob' })
  await harness.workflows.waitForIdle()
  const badView = await harness.workflows.get(bad.runId)
  assert.equal(badView?.status, 'completed')
  const badInputs = (await harness.workflows.getEvents(bad.runId))
    .filter((event) => event.type === 'step/started' && event.data.node === 'echo')
    .map((event) => (event.data.input as { text: string }).text)
  assert.deepEqual(badInputs, ['bad Bob', 'merged'])
  assert.equal(harness.runtime.errors.length, 0)
})

test('flow.loop with count repeats its body via body/done edges and exposes loop variables/results', async (t) => {
  const workflows = workflowDir('loop-count-')
  writeGraph(workflows, {
    id: 'loop-count',
    graph: {
      nodes: [
        { id: 'manual', type: 'trigger.manual', config: {} },
        { id: 'repeat', type: 'flow.loop', config: { count: 3 } },
        { id: 'body', type: 'echo', config: { text: 'n={{loop.index}}' } },
        { id: 'after', type: 'echo', config: { text: 'done={{repeat.count}} first={{repeat.results.0.text}} last={{repeat.results.2.text}}' } },
      ],
      edges: [
        { id: 'e0', from: 'manual', to: 'repeat' },
        { id: 'e1', from: 'repeat', to: 'body', fromPort: 'body' },
        { id: 'e2', from: 'body', to: 'repeat' },
        { id: 'e3', from: 'repeat', to: 'after', fromPort: 'done' },
      ],
    },
  })
  const harness = createCoreHarness(join(workflows, '..'), { workflowDir: workflows, nodes: [echoNode] })
  t.after(() => harness.cleanup())
  installFlowNodes(harness)

  const { runId } = await harness.workflows.start('loop-count', {})
  await harness.workflows.waitForIdle()
  const view = await harness.workflows.get(runId)
  assert.equal(view?.status, 'completed')
  assert.deepEqual(view?.output, {
    text: 'done=3 first=n=0 last=n=2',
  })
  const events = await harness.workflows.getEvents(runId)
  assert.deepEqual(
    events
      .filter((event) => event.type === 'step/started')
      .map((event) => `${event.data.callIndex}:${event.data.node}:${(event.data.input as { text: string }).text}`),
    [
      '1:echo:n=0',
      '2:echo:n=1',
      '3:echo:n=2',
      '4:echo:done=3 first=n=0 last=n=2',
    ],
  )
  assert.equal(
    events.some((event) => event.data.node === 'flow.loop'),
    false,
    'flow.loop is an interpreter control node, not a journaled call',
  )
})

test('flow.loop count can come from a {{...}} variable and rejects non-integer values', async (t) => {
  const workflows = workflowDir('loop-count-var-')
  writeGraph(workflows, {
    id: 'loop-count-var',
    graph: {
      nodes: [
        { id: 'manual', type: 'trigger.manual', config: {} },
        { id: 'repeat', type: 'flow.loop', config: { count: '{{input.times}}' } },
        { id: 'body', type: 'echo', config: { text: 'n={{loop.index}}' } },
        { id: 'after', type: 'echo', config: { text: 'total={{repeat.count}}' } },
      ],
      edges: [
        { id: 'e0', from: 'manual', to: 'repeat' },
        { id: 'e1', from: 'repeat', to: 'body', fromPort: 'body' },
        { id: 'e2', from: 'body', to: 'repeat' },
        { id: 'e3', from: 'repeat', to: 'after', fromPort: 'done' },
      ],
    },
  })
  const harness = createCoreHarness(join(workflows, '..'), { workflowDir: workflows, nodes: [echoNode] })
  t.after(() => harness.cleanup())
  installFlowNodes(harness)

  const numeric = await harness.workflows.start('loop-count-var', { times: 2 })
  await harness.workflows.waitForIdle()
  assert.deepEqual((await harness.workflows.get(numeric.runId))?.output, { text: 'total=2' })

  const numericString = await harness.workflows.start('loop-count-var', { times: '3' })
  await harness.workflows.waitForIdle()
  const stringView = await harness.workflows.get(numericString.runId)
  assert.equal(stringView?.status, 'completed')
  assert.deepEqual(stringView?.output, { text: 'total=3' })
  assert.deepEqual(
    (await harness.workflows.getEvents(numericString.runId))
      .filter((event) => event.type === 'step/started' && event.data.node === 'echo')
      .map((event) => (event.data.input as { text: string }).text),
    ['n=0', 'n=1', 'n=2', 'total=3'],
  )

  const invalid = await harness.workflows.start('loop-count-var', { times: 2.5 })
  await harness.workflows.waitForIdle()
  const invalidView = await harness.workflows.get(invalid.runId)
  assert.equal(invalidView?.status, 'failed')
  assert.equal(invalidView?.error?.code, 'GRAPH_CONFIG_ERROR')
  assert.match(invalidView?.error?.message ?? '', /count must be a non-negative integer/)
})

test('flow.foreach with items iterates an input array and collects body results', async (t) => {
  const workflows = workflowDir('foreach-items-')
  writeGraph(workflows, {
    id: 'foreach-items',
    graph: {
      nodes: [
        { id: 'manual', type: 'trigger.manual', config: {} },
        { id: 'repeat', type: 'flow.foreach', config: { items: '{{input.items}}' } },
        { id: 'body', type: 'echo', config: { text: 'item={{loop.item}}@{{loop.index}}' } },
        { id: 'after', type: 'echo', config: { text: 'count={{repeat.count}};first={{repeat.results.0.text}};second={{repeat.results.1.text}}' } },
      ],
      edges: [
        { id: 'e0', from: 'manual', to: 'repeat' },
        { id: 'e1', from: 'repeat', to: 'body', fromPort: 'body' },
        { id: 'e2', from: 'body', to: 'repeat' },
        { id: 'e3', from: 'repeat', to: 'after', fromPort: 'done' },
      ],
    },
  })
  const harness = createCoreHarness(join(workflows, '..'), { workflowDir: workflows, nodes: [echoNode] })
  t.after(() => harness.cleanup())
  installFlowNodes(harness)

  const { runId } = await harness.workflows.start('foreach-items', { items: ['a', 'b'] })
  await harness.workflows.waitForIdle()
  const view = await harness.workflows.get(runId)
  assert.equal(view?.status, 'completed')
  assert.deepEqual(view?.output, {
    text: 'count=2;first=item=a@0;second=item=b@1',
  })
  const inputs = (await harness.workflows.getEvents(runId))
    .filter((event) => event.type === 'step/started' && event.data.node === 'echo')
    .map((event) => (event.data.input as { text: string }).text)
  assert.deepEqual(inputs, [
    'item=a@0',
    'item=b@1',
    'count=2;first=item=a@0;second=item=b@1',
  ])

  // An empty array skips the body and goes straight to done.
  writeGraph(workflows, {
    id: 'foreach-empty',
    graph: {
      nodes: [
        { id: 'manual', type: 'trigger.manual', config: {} },
        { id: 'repeat', type: 'flow.foreach', config: { items: '{{input.items}}' } },
        { id: 'body', type: 'echo', config: { text: 'item={{loop.item}}' } },
        { id: 'after', type: 'echo', config: { text: 'empty count={{repeat.count}}' } },
      ],
      edges: [
        { id: 'e0', from: 'manual', to: 'repeat' },
        { id: 'e1', from: 'repeat', to: 'body', fromPort: 'body' },
        { id: 'e2', from: 'body', to: 'repeat' },
        { id: 'e3', from: 'repeat', to: 'after', fromPort: 'done' },
      ],
    },
  })
  assert.deepEqual(
    harness.definitions.registerDirectory(workflows),
    [],
  )
  const empty = await harness.workflows.start('foreach-empty', { items: [] })
  await harness.workflows.waitForIdle()
  const emptyView = await harness.workflows.get(empty.runId)
  assert.equal(emptyView?.status, 'completed')
  assert.deepEqual(emptyView?.output, { text: 'empty count=0' })
  assert.equal(
    (await harness.workflows.getEvents(empty.runId)).some(
      (event) => event.type === 'step/started' && event.data.node === 'echo' && (event.data.input as { text: string }).text.startsWith('item='),
    ),
    false,
    'empty items must not run the loop body',
  )
})

test('nested flow.loop nodes maintain separate frames and restore the outer loop after the inner done', async (t) => {
  const workflows = workflowDir('loop-nested-')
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
  const harness = createCoreHarness(join(workflows, '..'), { workflowDir: workflows, nodes: [echoNode] })
  t.after(() => harness.cleanup())
  installFlowNodes(harness)

  const { runId } = await harness.workflows.start('loop-nested', {})
  await harness.workflows.waitForIdle()
  const view = await harness.workflows.get(runId)
  assert.equal(view?.status, 'completed')
  assert.deepEqual(view?.output, { text: 'outer=2;inner=2' })
  const texts = (await harness.workflows.getEvents(runId))
    .filter((event) => event.type === 'step/started' && event.data.node === 'echo')
    .map((event) => (event.data.input as { text: string }).text)
  assert.deepEqual(texts, [
    'i=0',
    'i=1',
    'after=2',
    'i=0',
    'i=1',
    'after=2',
    'outer=2;inner=2',
  ])
})

test('saving a flow.if/flow.loop graph via API round-trips fromPort edges and the saved graph runs', async (t) => {
  const workflows = workflowDir('save-control-')
  const th = await startExampleHost({ workflowDir: workflows })
  t.after(async () => {
    await th.host.stop()
  })
  const response = await th.url('/api/workflows/saved-control/graph', {
    method: 'PUT',
    body: {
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
    },
  })
  assert.equal(response.status, 200, await response.clone().text())
  const saved = (await response.json()) as { ok: boolean; workflow: { id: string; graph: { edges: unknown[] } } }
  assert.equal(saved.ok, true)
  assert.equal(saved.workflow.id, 'saved-control')
  assert.equal(saved.workflow.graph.edges.length, 6)
  const source = readFileSync(join(workflows, 'saved-control.flowx.json'), 'utf8')
  assert.match(source, /"fromPort": "body"/)
  assert.match(source, /"fromPort": "true"/)
  assert.deepEqual(
    (saved.workflow.graph.edges as Array<{ from: string; to: string; fromPort?: string }>).map(
      (edge) => `${edge.from}${edge.fromPort ? ':' + edge.fromPort : ''}->${edge.to}`,
    ),
    [
      'manual->repeat',
      'repeat:body->body',
      'body->repeat',
      'repeat:done->check',
      'check:true->ok',
      'check:false->fail',
    ],
  )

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
  const started = (await th.host.ctx.workflows.getEvents(runId)).filter(
    (event) => event.type === 'step/started',
  )
  assert.deepEqual(
    started.map((event) => event.data.node),
    ['bash', 'bash', 'flow.if', 'bash'],
  )
  assert.deepEqual(
    started.slice(0, 2).map((event) => (event.data.input as { command: string }).command),
    ['echo "n=0"', 'echo "n=1"'],
  )
  assert.deepEqual(started[2]!.data.input, { left: 2, operator: 'eq', right: 2 })
  assert.equal((started[3]!.data.input as { command: string }).command, 'echo ok')
})

test('flow.loop enforces maxIterations and reports a clear GRAPH_CONFIG_ERROR before any step starts', async (t) => {
  const workflows = workflowDir('loop-limit-')
  writeGraph(workflows, {
    id: 'too-many',
    graph: {
      nodes: [
        { id: 'manual', type: 'trigger.manual', config: {} },
        { id: 'repeat', type: 'flow.loop', config: { count: 5, maxIterations: 2 } },
        { id: 'body', type: 'echo', config: { text: 'x' } },
        { id: 'after', type: 'echo', config: { text: 'after' } },
      ],
      edges: [
        { id: 'e0', from: 'manual', to: 'repeat' },
        { id: 'e1', from: 'repeat', to: 'body', fromPort: 'body' },
        { id: 'e2', from: 'body', to: 'repeat' },
        { id: 'e3', from: 'repeat', to: 'after', fromPort: 'done' },
      ],
    },
  })
  const harness = createCoreHarness(join(workflows, '..'), { workflowDir: workflows, nodes: [echoNode] })
  t.after(() => harness.cleanup())
  installFlowNodes(harness)
  const { runId } = await harness.workflows.start('too-many', {})
  await harness.workflows.waitForIdle()
  const view = await harness.workflows.get(runId)
  assert.equal(view?.status, 'failed')
  assert.equal(view?.error?.code, 'GRAPH_CONFIG_ERROR')
  assert.match(view?.error?.message ?? '', /count \(5\) exceeds maxIterations \(2\)/)
  assert.deepEqual(
    (await harness.workflows.getEvents(runId)).map((event) => event.type),
    ['run/created', 'run/failed'],
  )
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
  const harness = createCoreHarness(makeTempDir('flow-if-operators-'), {})
  t.after(() => harness.cleanup())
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
  const h = createCoreHarness(dir, { workflowDir: dir })
  t.after(() => h.cleanup())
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
  const h = createCoreHarness(dir, { workflowDir: dir, nodes: [echoNode, {
    name: 'ask', effect: 'external', input: z.object({}), output: z.boolean(),
    execute(_, exec) { exec.suspend('continue?') },
  }] })
  t.after(() => h.cleanup())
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
    async call(name, input, info, scope) {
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
