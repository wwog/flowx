import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  FlowxError,
  runWorkflowGraph,
  z,
  type WorkflowGraph,
} from '../packages/sdk/src/index.ts'
import { apply as applyNodeFlow } from '../packages/node-flow/src/index.ts'
import { createCoreHarness, makeTempDir } from './helpers.ts'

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
  writeFileSync(
    join(workflows, 'branch.ts'),
    `import { defineGraphWorkflow } from '@flowx/sdk'
export default defineGraphWorkflow({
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
`,
  )
  const harness = createCoreHarness(join(workflows, '..'), { workflowDir: workflows, nodes: [echoNode] })
  t.after(() => harness.cleanup())
  installFlowNodes(harness)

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
  writeFileSync(
    join(workflows, 'loop-count.ts'),
    `import { defineGraphWorkflow } from '@flowx/sdk'
export default defineGraphWorkflow({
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
`,
  )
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

test('flow.loop with items iterates an input array and collects body results', async (t) => {
  const workflows = workflowDir('loop-items-')
  writeFileSync(
    join(workflows, 'loop-items.ts'),
    `import { defineGraphWorkflow } from '@flowx/sdk'
export default defineGraphWorkflow({
  id: 'loop-items',
  graph: {
    nodes: [
      { id: 'manual', type: 'trigger.manual', config: {} },
      { id: 'repeat', type: 'flow.loop', config: { items: '{{input.items}}' } },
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
`,
  )
  const harness = createCoreHarness(join(workflows, '..'), { workflowDir: workflows, nodes: [echoNode] })
  t.after(() => harness.cleanup())
  installFlowNodes(harness)

  const { runId } = await harness.workflows.start('loop-items', { items: ['a', 'b'] })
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
  writeFileSync(
    join(workflows, 'loop-empty.ts'),
    `import { defineGraphWorkflow } from '@flowx/sdk'
export default defineGraphWorkflow({
  id: 'loop-empty',
  graph: {
    nodes: [
      { id: 'manual', type: 'trigger.manual', config: {} },
      { id: 'repeat', type: 'flow.loop', config: { items: '{{input.items}}' } },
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
`,
  )
  assert.deepEqual(
    harness.definitions.registerDirectory(workflows),
    [],
  )
  const empty = await harness.workflows.start('loop-empty', { items: [] })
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

test('flow.loop enforces maxIterations and reports a clear GRAPH_CONFIG_ERROR before any step starts', async (t) => {
  const workflows = workflowDir('loop-limit-')
  writeFileSync(
    join(workflows, 'too-many.ts'),
    `import { defineGraphWorkflow } from '@flowx/sdk'
export default defineGraphWorkflow({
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
`,
  )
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
      } as never,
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
