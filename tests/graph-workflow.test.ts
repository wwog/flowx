import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { FlowxError, defineGraphWorkflow, z } from '../packages/sdk/src/index.ts'
import {
  SqliteDefinitions,
  validateWorkflowDefinition,
  type AnyNodeDefinition,
} from '../packages/runtime/src/index.ts'
import { closeFlowxDatabase, openFlowxDatabase } from '../packages/sqlite/src/index.ts'
import { createCoreHarness, makeTempDir } from './helpers.ts'

function workflowDir(prefix: string): string {
  const dir = join(makeTempDir(prefix), 'workflows')
  mkdirSync(dir, { recursive: true })
  return dir
}

const echoNode: AnyNodeDefinition = {
  name: 'echo',
  effect: 'pure',
  input: z.object({ text: z.string() }),
  output: z.object({ text: z.string() }),
  execute(input) {
    return { text: input.text }
  },
}

test('defineGraphWorkflow rejects invalid topology with INVALID_GRAPH', () => {
  const invalid = (graph: Parameters<typeof defineGraphWorkflow>[0]['graph'], pattern?: RegExp) => {
    assert.throws(
      () => defineGraphWorkflow({ id: 'bad-graph', graph }),
      (error: unknown) => {
        assert.ok(error instanceof FlowxError)
        assert.equal((error as FlowxError).code, 'INVALID_GRAPH')
        if (pattern) assert.match((error as FlowxError).message, pattern)
        return true
      },
    )
  }
  const step = (id: string) => ({ id, type: 'echo', config: { text: id } })
  invalid(
    {
      nodes: [step('a'), step('b'), step('c')],
      edges: [
        { id: 'e1', from: 'a', to: 'b' },
        { id: 'e2', from: 'a', to: 'c' },
      ],
    },
    /more than one outgoing/,
  )
  invalid(
    {
      nodes: [step('a'), step('b')],
      edges: [
        { id: 'e1', from: 'a', to: 'b' },
        { id: 'e2', from: 'b', to: 'a' },
      ],
    },
    /exactly one starting step node/,
  )
  invalid(
    { nodes: [step('a'), step('a')], edges: [] },
    /duplicate graph node id/,
  )
  invalid(
    {
      nodes: [{ id: 'input', type: 'trigger.manual' }, step('a')],
      edges: [{ id: 'e1', from: 'input', to: 'a' }],
    },
    /reserved node id/,
  )
  invalid(
    { nodes: [step('constructor')], edges: [] },
    /reserved node id/,
  )
  invalid(
    {
      nodes: [{ id: 't', type: 'trigger.' }, step('a')],
      edges: [{ id: 'e1', from: 't', to: 'a' }],
    },
    /empty trigger type/,
  )
  invalid(
    {
      nodes: [{ id: 't', type: 'trigger.manual' }, step('a')],
      edges: [{ id: 'e1', from: 'a', to: 't' }],
    },
    /trigger node .* cannot have incoming/,
  )
  invalid(
    {
      nodes: [step('a'), step('b'), step('c'), step('d')],
      edges: [
        { id: 'e1', from: 'a', to: 'b' },
        { id: 'e2', from: 'c', to: 'd' },
        { id: 'e3', from: 'd', to: 'c' },
      ],
    },
    /disconnected or unreachable/,
  )
  invalid(
    {
      nodes: [step('a'), step('b'), { id: 't', type: 'trigger.manual' }],
      edges: [
        { id: 'e1', from: 'a', to: 'b' },
        { id: 'e2', from: 't', to: 'b' },
      ],
    },
    /unreachable node "a"/,
  )
  invalid(
    {
      nodes: [{ id: 'check', type: 'flow.if', config: {} }, step('a'), step('b')],
      edges: [
        { id: 'e1', from: 'check', to: 'a', fromPort: 'true' },
        { id: 'e2', from: 'check', to: 'b', fromPort: 'true' },
      ],
    },
    /more than one "true" edge/,
  )
  invalid(
    {
      nodes: [step('a'), step('b')],
      edges: [{ id: 'e1', from: 'a', to: 'b', fromPort: 'out' }],
    },
    /does not support edge ports/,
  )
  invalid(
    {
      nodes: [
        { id: 'repeat', type: 'flow.loop', config: {} },
        step('a'),
      ],
      edges: [{ id: 'e1', from: 'repeat', to: 'a', fromPort: 'done' }],
    },
    /needs a "body" edge/,
  )
  invalid(
    {
      nodes: [
        { id: 'each', type: 'flow.foreach', config: { items: [] } },
        step('a'),
      ],
      edges: [{ id: 'e1', from: 'each', to: 'a', fromPort: 'done' }],
    },
    /iteration node "each" needs a "body" edge/,
  )
  invalid(
    {
      nodes: [
        { id: 'repeat', type: 'flow.loop', config: {} },
        step('a'),
      ],
      edges: [{ id: 'e1', from: 'repeat', to: 'a' }],
    },
    /need fromPort "body" or "done"/,
  )
  invalid({ nodes: [{ id: 'loop', type: 'echo' }], edges: [] }, /reserved node id/)
})

test('workflow definition validation rejects malformed triggers and invalid graph metadata', () => {
  const base = { id: 'validated', run() { return null } }
  assert.doesNotThrow(() =>
    validateWorkflowDefinition({
      ...base,
      triggers: [
        { id: 'every', type: 'schedule', config: { cron: '* * * * *' } },
        { type: 'manual' },
      ],
    }),
  )
  assert.throws(
    () => validateWorkflowDefinition({ ...base, triggers: 'not-an-array' }),
    /triggers must be an array/,
  )
  assert.throws(
    () => validateWorkflowDefinition({ ...base, triggers: [null] }),
    /triggers\[0\] must be an object/,
  )
  assert.throws(
    () => validateWorkflowDefinition({ ...base, triggers: [{ type: '' }] }),
    /type must be a non-empty string/,
  )
  assert.throws(
    () => validateWorkflowDefinition({ ...base, triggers: [{ type: 'schedule', config: 1n }] }),
    /config must be JSON/,
  )
  assert.throws(
    () =>
      validateWorkflowDefinition({
        ...base,
        graph: {
          nodes: [{ id: 'a', type: 'echo' }, { id: 'b', type: 'echo' }],
          edges: [{ id: 'e1', from: 'a', to: 'b' }, { id: 'e2', from: 'a', to: 'b' }],
        },
      }),
    /invalid graph/,
  )
})

test('graph workflow skips trigger nodes, resolves {{input}}/{{nodeId}} templates, and runs as a normal run', async (t) => {
  const workflows = workflowDir('graph-basic-')
  writeFileSync(
    join(workflows, 'graph-basic.ts'),
    `import { defineGraphWorkflow } from '@flowx/sdk'
export default defineGraphWorkflow({
  id: 'graph-basic',
  title: 'Graph basic',
  graph: {
    nodes: [
      { id: 'manual', type: 'trigger.manual', title: '手动触发', config: {} },
      { id: 'first', type: 'echo', config: { text: 'Hi {{input.name}}' } },
      { id: 'second', type: 'echo', config: { text: '{{first.text}} => {{input.city}}' } },
    ],
    edges: [
      { id: 'e1', from: 'manual', to: 'first' },
      { id: 'e2', from: 'first', to: 'second' },
    ],
  },
})
`,
  )
  const harness = createCoreHarness(join(workflows, '..'), { workflowDir: workflows, nodes: [echoNode] })
  t.after(() => harness.cleanup())

  const record = harness.definitions.get('graph-basic')!
  const definition = harness.definitions.load(record)
  assert.deepEqual(definition.triggers, [{ id: 'manual', type: 'manual', config: {} }])
  assert.equal(definition.graph?.nodes.length, 3)
  assert.equal(definition.graph?.edges.length, 2)

  const { runId } = await harness.workflows.start(
    'graph-basic',
    { name: 'Ada', city: '成都' },
    { trigger: { type: 'manual', source: 'test' } },
  )
  await harness.workflows.waitForIdle()
  const view = await harness.workflows.get(runId)
  assert.equal(view?.status, 'completed')
  assert.deepEqual(view?.output, { text: 'Hi Ada => 成都' })
  assert.deepEqual(view?.trigger, { type: 'manual', source: 'test' })
  const events = await harness.workflows.getEvents(runId)
  // Trigger node is metadata only and never becomes a step.
  assert.deepEqual(
    events.map((event) => `${event.type}:${event.data.node ?? ''}`),
    [
      'run/created:',
      'step/started:echo',
      'step/completed:echo',
      'step/started:echo',
      'step/completed:echo',
      'run/completed:',
    ],
  )
})

test('graph workflow wait/resume replays completed steps and continues after the suspended node', async (t) => {
  const workflows = workflowDir('graph-wait-')
  writeFileSync(
    join(workflows, 'graph-wait.ts'),
    `import { defineGraphWorkflow } from '@flowx/sdk'
export default defineGraphWorkflow({
  id: 'graph-wait',
  graph: {
    nodes: [
      { id: 'manual', type: 'trigger.manual', config: {} },
      { id: 'ask', type: 'ask', config: { question: 'Q for {{input.name}}' } },
      { id: 'finish', type: 'echo', config: { text: 'answer={{ask}}' } },
    ],
    edges: [
      { id: 'e1', from: 'manual', to: 'ask' },
      { id: 'e2', from: 'ask', to: 'finish' },
    ],
  },
})
`,
  )
  let asks = 0
  let echoes = 0
  const harness = createCoreHarness(join(workflows, '..'), {
    workflowDir: workflows,
    nodes: [
      {
        name: 'ask',
        effect: 'external',
        input: z.object({ question: z.string() }),
        output: z.string(),
        execute(input, exec) {
          asks += 1
          exec.suspend({ question: input.question })
        },
      },
      {
        ...echoNode,
        execute(input) {
          echoes += 1
          return { text: input.text }
        },
      },
    ],
  })
  t.after(() => harness.cleanup())

  const { runId } = await harness.workflows.start('graph-wait', { name: 'Bob' })
  await harness.workflows.waitForIdle()
  const waiting = await harness.workflows.get(runId)
  assert.equal(waiting?.status, 'waiting')
  assert.deepEqual(waiting?.wait?.payload, { question: 'Q for Bob' })
  assert.equal(asks, 1)
  assert.equal(echoes, 0)
  const before = await harness.workflows.getEvents(runId)
  assert.deepEqual(before.map((event) => event.type), [
    'run/created',
    'step/started',
    'step/waiting',
  ])

  await harness.workflows.resume(waiting!.wait!.waitId, 'yes')
  await harness.workflows.waitForIdle()
  const completed = await harness.workflows.get(runId)
  assert.equal(completed?.status, 'completed')
  assert.deepEqual(completed?.output, { text: 'answer=yes' })
  assert.equal(asks, 1, 'resume must not re-enter the suspended node')
  assert.equal(echoes, 1)
})

test('a graph template error fails the run before the step starts', async (t) => {
  const workflows = workflowDir('graph-bad-template-')
  writeFileSync(
    join(workflows, 'bad-template.ts'),
    `import { defineGraphWorkflow } from '@flowx/sdk'
export default defineGraphWorkflow({
  id: 'bad-template',
  graph: {
    nodes: [
      { id: 'manual', type: 'trigger.manual', config: {} },
      { id: 'e', type: 'echo', config: { text: '{{missing.field}}' } },
    ],
    edges: [{ id: 'e1', from: 'manual', to: 'e' }],
  },
})
`,
  )
  const harness = createCoreHarness(join(workflows, '..'), { workflowDir: workflows, nodes: [echoNode] })
  t.after(() => harness.cleanup())
  const { runId } = await harness.workflows.start('bad-template', {})
  await harness.workflows.waitForIdle()
  const view = await harness.workflows.get(runId)
  assert.equal(view?.status, 'failed')
  assert.equal(view?.error?.code, 'GRAPH_TEMPLATE_ERROR')
  assert.deepEqual(
    (await harness.workflows.getEvents(runId)).map((event) => event.type),
    ['run/created', 'run/failed'],
  )
})

test('graph templates only read own properties (prototype-chain paths are template errors)', async (t) => {
  const workflows = workflowDir('graph-proto-template-')
  writeFileSync(
    join(workflows, 'proto-template.ts'),
    `import { defineGraphWorkflow } from '@flowx/sdk'
export default defineGraphWorkflow({
  id: 'proto-template',
  graph: {
    nodes: [
      { id: 'manual', type: 'trigger.manual', config: {} },
      { id: 'e', type: 'echo', config: { text: '{{constructor}}' } },
    ],
    edges: [{ id: 'e1', from: 'manual', to: 'e' }],
  },
})
`,
  )
  const harness = createCoreHarness(join(workflows, '..'), { workflowDir: workflows, nodes: [echoNode] })
  t.after(() => harness.cleanup())
  const { runId } = await harness.workflows.start('proto-template', {})
  await harness.workflows.waitForIdle()
  const view = await harness.workflows.get(runId)
  assert.equal(view?.status, 'failed')
  assert.equal(view?.error?.code, 'GRAPH_TEMPLATE_ERROR')
  assert.deepEqual(
    (await harness.workflows.getEvents(runId)).map((event) => event.type),
    ['run/created', 'run/failed'],
  )
})

test('SqliteDefinitions.saveGraph writes a generated TS graph, bumps revision, and rejects invalid graphs without touching the file', (t) => {
  const dir = makeTempDir('graph-save-')
  const workflowDirPath = join(dir, 'workflows')
  mkdirSync(workflowDirPath, { recursive: true })
  const db = openFlowxDatabase(join(dir, 'data'))
  let saved = 0
  const definitions = new SqliteDefinitions(db, {
    workflowDir: workflowDirPath,
    onGraphSaved: () => {
      saved += 1
    },
  })
  t.after(() => closeFlowxDatabase(join(dir, 'data')))

  const nodes = [
    { id: 'manual', type: 'trigger.manual', config: {}, position: { x: 10, y: 20 } },
    { id: 'step', type: 'echo', title: 'Say hi', config: { text: 'hi' }, position: { x: 30, y: 20 } },
  ]
  const edges = [{ id: 'e1', from: 'manual', to: 'step' }]
  const first = definitions.saveGraph({
    id: 'saved-graph',
    title: 'Saved graph',
    description: 'written by test',
    nodes,
    edges,
  })
  assert.equal(saved, 1)
  const file = join(workflowDirPath, 'saved-graph.ts')
  assert.equal(existsSync(file), true)
  const source = readFileSync(file, 'utf8')
  assert.match(source, /defineGraphWorkflow/)
  assert.match(source, /saved-graph/)
  assert.equal(first.id, 'saved-graph')
  assert.equal(first.title, 'Saved graph')
  assert.equal(first.description, 'written by test')
  assert.equal(definitions.list().filter((item) => item.id === 'saved-graph').length, 1)

  const loaded = definitions.load(first)
  assert.deepEqual(loaded.graph, { nodes, edges })
  assert.deepEqual(loaded.triggers, [{ id: 'manual', type: 'manual', config: {} }])

  // Updating keeps the same source file and produces a new revision.
  const second = definitions.saveGraph({
    id: 'saved-graph',
    title: 'Saved graph v2',
    description: 'updated',
    nodes: [
      nodes[0]!,
      { ...nodes[1]!, config: { text: 'hello again' } },
    ],
    edges,
  })
  assert.equal(saved, 2)
  assert.notEqual(second.revision, first.revision)
  assert.equal(definitions.get('saved-graph')!.revision, second.revision)
  assert.equal(readFileSync(file, 'utf8'), readFileSync(file, 'utf8'))

  // Invalid topology is rejected before writing; old source and current
  // revision stay intact.
  const sourceBeforeInvalid = readFileSync(file, 'utf8')
  assert.throws(
    () =>
      definitions.saveGraph({
        id: 'saved-graph',
        nodes: [nodes[0]!, nodes[1]!, { id: 'extra', type: 'echo', config: {} }],
        edges: [
          { id: 'e1', from: 'manual', to: 'step' },
          { id: 'e2', from: 'step', to: 'extra' },
          { id: 'e3', from: 'manual', to: 'extra' },
        ],
      }),
    (error: unknown) => error instanceof FlowxError && error.code === 'INVALID_GRAPH',
  )
  assert.equal(readFileSync(file, 'utf8'), sourceBeforeInvalid)
  assert.equal(definitions.get('saved-graph')!.revision, second.revision)
  assert.equal(saved, 2)

  // A hand-written TS workflow must not be overwritten by a graph save.
  const plainFile = join(workflowDirPath, 'plain-ts.ts')
  const plainSource = `import { defineWorkflow } from '@flowx/sdk'
export default defineWorkflow({
  id: 'plain-ts',
  async run() { return { ok: true } },
})
`
  writeFileSync(plainFile, plainSource)
  const plainRecord = definitions.registerSource(plainFile)
  assert.equal(plainRecord.id, 'plain-ts')
  assert.throws(
    () => definitions.saveGraph({ id: 'plain-ts', nodes, edges }),
    (error: unknown) => error instanceof FlowxError && error.code === 'NOT_A_GRAPH_WORKFLOW',
  )
  assert.equal(readFileSync(plainFile, 'utf8'), plainSource)
  assert.equal(definitions.get('plain-ts')!.revision, plainRecord.revision)
  assert.equal(saved, 2)

  // New ids need a filesystem-safe name.
  assert.throws(
    () =>
      definitions.saveGraph({
        id: 'bad id/with slash',
        nodes,
        edges,
      }),
    (error: unknown) => error instanceof FlowxError && error.code === 'INVALID_GRAPH',
  )
})
