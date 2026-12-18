import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { z, type NodeDefinition } from '../packages/sdk/src/index.ts'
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

interface GraphTrace {
  nodeId: string
  loops?: Array<{ nodeId: string; kind: string; index: number; total: number }>
}

function traceOf(event: { data: Record<string, unknown> }): GraphTrace | undefined {
  return event.data.graph as GraphTrace | undefined
}

test('graph step events record graph node ids and enclosing loop frames', async (t) => {
  const workflows = workflowDir('history-graph-meta-')
  writeFileSync(
    join(workflows, 'graph-history.ts'),
    `import { defineGraphWorkflow } from '@flowx/sdk'
export default defineGraphWorkflow({
  id: 'graph-history',
  graph: {
    nodes: [
      { id: 'manual', type: 'trigger.manual', config: {} },
      { id: 'repeat', type: 'flow.loop', config: { count: 2 } },
      { id: 'body', type: 'echo', config: { text: 'n={{loop.index}}' } },
      { id: 'check', type: 'flow.if', config: { left: '{{repeat.count}}', operator: 'eq', right: 2 } },
      { id: 'ok', type: 'echo', config: { text: 'ok' } },
      { id: 'bad', type: 'echo', config: { text: 'bad' } },
    ],
    edges: [
      { id: 'e0', from: 'manual', to: 'repeat' },
      { id: 'e1', from: 'repeat', to: 'body', fromPort: 'body' },
      { id: 'e2', from: 'body', to: 'repeat' },
      { id: 'e3', from: 'repeat', to: 'check', fromPort: 'done' },
      { id: 'e4', from: 'check', to: 'ok', fromPort: 'true' },
      { id: 'e5', from: 'check', to: 'bad', fromPort: 'false' },
    ],
  },
})
`,
  )
  const harness = createCoreHarness(join(workflows, '..'), { workflowDir: workflows, nodes: [echoNode] })
  t.after(() => harness.cleanup())
  installFlowNodes(harness)

  const { runId } = await harness.workflows.start('graph-history', {})
  await harness.workflows.waitForIdle()
  const view = await harness.workflows.get(runId)
  assert.equal(view?.status, 'completed')
  const events = await harness.workflows.getEvents(runId)
  const started = events.filter((event) => event.type === 'step/started')
  assert.deepEqual(
    started.map((event) => traceOf(event)?.nodeId),
    ['body', 'body', 'check', 'ok'],
  )
  assert.deepEqual(started[0]!.data.graph, {
    nodeId: 'body',
    loops: [{ nodeId: 'repeat', kind: 'loop', index: 0, total: 2 }],
  })
  assert.deepEqual(started[1]!.data.graph, {
    nodeId: 'body',
    loops: [{ nodeId: 'repeat', kind: 'loop', index: 1, total: 2 }],
  })
  assert.deepEqual(started[2]!.data.graph, { nodeId: 'check' })
  assert.deepEqual(started[3]!.data.graph, { nodeId: 'ok' })

  // Every journal event of a call carries the same graph trace, so a history
  // reader does not need to correlate only the started event.
  for (const step of started) {
    const callEvents = events.filter(
      (event) =>
        event.type.startsWith('step/') && event.data.callIndex === step.data.callIndex,
    )
    assert.equal(callEvents.length, 2)
    for (const event of callEvents) {
      assert.deepEqual(event.data.graph, step.data.graph)
    }
  }
})

test('nested loop frames are recorded outermost first', async (t) => {
  const workflows = workflowDir('history-nested-loops-')
  writeFileSync(
    join(workflows, 'nested.ts'),
    `import { defineGraphWorkflow } from '@flowx/sdk'
export default defineGraphWorkflow({
  id: 'nested',
  graph: {
    nodes: [
      { id: 'manual', type: 'trigger.manual', config: {} },
      { id: 'outer', type: 'flow.loop', config: { count: 2 } },
      { id: 'inner', type: 'flow.loop', config: { count: 2 } },
      { id: 'leaf', type: 'echo', config: { text: 'x' } },
      { id: 'after', type: 'echo', config: { text: 'after' } },
    ],
    edges: [
      { id: 'e0', from: 'manual', to: 'outer' },
      { id: 'e1', from: 'outer', to: 'inner', fromPort: 'body' },
      { id: 'e2', from: 'inner', to: 'leaf', fromPort: 'body' },
      { id: 'e3', from: 'leaf', to: 'inner' },
      { id: 'e4', from: 'inner', to: 'outer', fromPort: 'done' },
      { id: 'e5', from: 'outer', to: 'after', fromPort: 'done' },
    ],
  },
})
`,
  )
  const harness = createCoreHarness(join(workflows, '..'), { workflowDir: workflows, nodes: [echoNode] })
  t.after(() => harness.cleanup())
  installFlowNodes(harness)

  const { runId } = await harness.workflows.start('nested', {})
  await harness.workflows.waitForIdle()
  const view = await harness.workflows.get(runId)
  assert.equal(view?.status, 'completed')
  const started = (await harness.workflows.getEvents(runId)).filter(
    (event) => event.type === 'step/started',
  )
  assert.deepEqual(
    started.map((event) => traceOf(event)?.nodeId),
    ['leaf', 'leaf', 'leaf', 'leaf', 'after'],
  )
  assert.deepEqual(
    started.slice(0, 4).map((event) => traceOf(event)?.loops),
    [
      [
        { nodeId: 'outer', kind: 'loop', index: 0, total: 2 },
        { nodeId: 'inner', kind: 'loop', index: 0, total: 2 },
      ],
      [
        { nodeId: 'outer', kind: 'loop', index: 0, total: 2 },
        { nodeId: 'inner', kind: 'loop', index: 1, total: 2 },
      ],
      [
        { nodeId: 'outer', kind: 'loop', index: 1, total: 2 },
        { nodeId: 'inner', kind: 'loop', index: 0, total: 2 },
      ],
      [
        { nodeId: 'outer', kind: 'loop', index: 1, total: 2 },
        { nodeId: 'inner', kind: 'loop', index: 1, total: 2 },
      ],
    ],
  )
  assert.deepEqual(started[4]!.data.graph, { nodeId: 'after' })
})

test('graph trace survives wait/resume and replay does not duplicate step events', async (t) => {
  const workflows = workflowDir('history-wait-meta-')
  writeFileSync(
    join(workflows, 'wait-history.ts'),
    `import { defineGraphWorkflow } from '@flowx/sdk'
export default defineGraphWorkflow({
  id: 'wait-history',
  graph: {
    nodes: [
      { id: 'manual', type: 'trigger.manual', config: {} },
      { id: 'question', type: 'ask', config: { question: 'continue {{input.name}}?' } },
      { id: 'finish', type: 'echo', config: { text: 'answer={{question}}' } },
    ],
    edges: [
      { id: 'e0', from: 'manual', to: 'question' },
      { id: 'e1', from: 'question', to: 'finish' },
    ],
  },
})
`,
  )
  const askNode: NodeDefinition<{ question: string }, string> = {
    name: 'ask',
    effect: 'external',
    input: z.object({ question: z.string() }),
    output: z.string(),
    execute(input, exec) {
      exec.suspend({ question: input.question })
    },
  }
  const harness = createCoreHarness(join(workflows, '..'), {
    workflowDir: workflows,
    nodes: [echoNode, askNode],
  })
  t.after(() => harness.cleanup())

  const { runId } = await harness.workflows.start('wait-history', { name: 'Ada' })
  await harness.workflows.waitForIdle()
  const waiting = await harness.workflows.get(runId)
  assert.equal(waiting?.status, 'waiting')
  await harness.workflows.resume(waiting!.wait!.waitId, 'yes')
  await harness.workflows.waitForIdle()
  const completed = await harness.workflows.get(runId)
  assert.equal(completed?.status, 'completed')

  const events = await harness.workflows.getEvents(runId)
  const questionEvents = events.filter(
    (event) => event.type.startsWith('step/') && event.data.node === 'ask',
  )
  assert.deepEqual(
    questionEvents.map((event) => event.type),
    ['step/started', 'step/waiting', 'step/completed'],
  )
  for (const event of questionEvents) {
    assert.deepEqual(event.data.graph, { nodeId: 'question' })
  }
  const finishEvents = events.filter(
    (event) => event.type.startsWith('step/') && event.data.node === 'echo',
  )
  assert.equal(finishEvents.length, 2)
  for (const event of finishEvents) {
    assert.deepEqual(event.data.graph, { nodeId: 'finish' })
  }
  assert.equal(
    events.filter((event) => event.type === 'step/started').length,
    2,
    'resume must replay without appending duplicate started events',
  )
})
