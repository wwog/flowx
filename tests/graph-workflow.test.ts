import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { FlowxError, defineGraphWorkflow, z } from '../packages/sdk/src/index.ts'
import { SqliteDefinitions } from '../packages/runtime/src/index.ts'
import { closeFlowxDatabase, openFlowxDatabase } from '../packages/sqlite/src/index.ts'
import { coreFor, echoNode, makeTempDir, runToIdle, writeGraph, writeSteps } from './helpers.ts'

test('defineGraphWorkflow rejects invalid topology with INVALID_GRAPH', () => {
  const step = (id: string, type = 'echo') => ({ id, type })
  const edge = (from: string, to: string, fromPort?: string) => ({ id: from + '-' + to, from, to, fromPort })
  const invalid = (nodes: ReturnType<typeof step>[], edges: ReturnType<typeof edge>[], message: RegExp) => {
    assert.throws(() => defineGraphWorkflow({ id: 'bad-graph', graph: { nodes, edges } }),
      { name: 'FlowxError', code: 'INVALID_GRAPH', message })
  }
  const a = step('a'), b = step('b'), c = step('c'), d = step('d')
  const trigger = step('t', 'trigger.manual')
  const check = step('check', 'flow.if')
  invalid([a, b, c], [edge('a', 'b'), edge('a', 'c')], /more than one outgoing/)
  invalid([a, b], [edge('a', 'b'), edge('b', 'a')], /exactly one starting step node/)
  invalid([a, a], [], /duplicate graph node id/)
  for (const id of ['loop', 'constructor', '__defineGetter__']) invalid([step(id)], [], /reserved node id/)
  invalid([step('input', 'trigger.manual'), a], [edge('input', 'a')], /reserved node id/)
  invalid([step('t', 'trigger.'), a], [edge('t', 'a')], /empty trigger type/)
  invalid([trigger, a], [edge('a', 't')], /trigger node .* cannot have incoming/)
  invalid([trigger, a], [edge('t', 'a', 'body')], /does not support edge ports/)
  invalid([a, b, c, d], [edge('a', 'b'), edge('c', 'd'), edge('d', 'c')], /disconnected or unreachable/)
  invalid([a, b, trigger], [edge('a', 'b'), edge('t', 'b')], /unreachable node "a"/)
  invalid([check, a], [edge('check', 'a')], /fromPort "true" or "false"/)
  invalid([check, a, b], [edge('check', 'a', 'true'), edge('check', 'b', 'true')], /more than one "true" edge/)
  invalid([a, b], [edge('a', 'b', 'out')], /does not support edge ports/)
  invalid([step('repeat', 'flow.loop'), a], [edge('repeat', 'a', 'done')], /needs a "body" edge/)
  invalid([step('each', 'flow.foreach'), a], [edge('each', 'a', 'done')], /iteration node "each" needs a "body" edge/)
  invalid([step('repeat', 'flow.loop'), a], [edge('repeat', 'a')], /need fromPort "body" or "done"/)
})

test('graph workflow skips trigger nodes, resolves {{input}}/{{nodeId}} templates, and runs as a normal run', async (t) => {
  const workflows = makeTempDir('graph-basic-')
  writeGraph(workflows, {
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
  const harness = coreFor(t, workflows, { nodes: [echoNode] })

  const record = harness.definitions.get('graph-basic')!
  const definition = harness.definitions.load(record)
  assert.deepEqual(definition.triggers, [{ id: 'manual', type: 'manual', config: {} }])
  assert.equal(definition.graph.nodes.length, 3)
  assert.equal(definition.graph.edges.length, 2)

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
  const workflows = makeTempDir('graph-wait-')
  writeGraph(workflows, {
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
  let asks = 0
  let echoes = 0
  const harness = coreFor(t, workflows, {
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
  const steps = (await harness.workflows.getEvents(runId)).filter(e => e.type.startsWith('step/'))
  assert.deepEqual(steps.map(e => [e.type, e.data.graph]), [
    ['step/started', { nodeId: 'ask' }],
    ['step/waiting', { nodeId: 'ask' }],
    ['step/completed', { nodeId: 'ask' }],
    ['step/started', { nodeId: 'finish' }],
    ['step/completed', { nodeId: 'finish' }],
  ])
})

test('missing and inherited template properties fail before executing the node', async t => {
  const dir = makeTempDir()
  const cases = { missing: '{{missing.field}}', inherited: '{{constructor}}', nested: '{{input.toString}}' }
  for (const [id, text] of Object.entries(cases)) writeSteps(dir, id, ['echo', { text }])
  const { workflows } = coreFor(t, dir, { nodes: [echoNode] })
  for (const id of Object.keys(cases)) {
    const run = await runToIdle(workflows, id, {})
    assert.equal(run.status, 'failed', id)
    assert.equal(run.error?.code, 'GRAPH_TEMPLATE_ERROR')
    assert.deepEqual((await workflows.getEvents(run.runId)).map(e => e.type), ['run/created', 'run/failed'])
  }
})

test('SqliteDefinitions.saveGraph writes a data-only graph, bumps revision, and rejects invalid graphs without touching the file', (t) => {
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
  const file = join(workflowDirPath, 'saved-graph.flowx.json')
  assert.equal(existsSync(file), true)
  const source = readFileSync(file, 'utf8')
  assert.deepEqual(JSON.parse(source).graph, { nodes, edges })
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
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).title, 'Saved graph v2')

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

test('graph templates preserve whole-placeholder types, resolve nested arrays/objects, and expose prev', async t => {
  const dir = makeTempDir()
  const input = {
    name: 'Ada', count: 3, flag: true, nothing: null,
    obj: { a: 1, b: { c: 'd' } }, list: [1, 'two', { k: true }],
  }
  const pack = Object.fromEntries(Object.keys(input).map(key => [key, `{{input.${key}}}`]))
  writeGraph(dir, { id: 'template-types', graph: {
    nodes: [
      { id: 'pack', type: 'pack', config: { ...pack, firstPrev: '{{prev}}' } },
      { id: 'inspect', type: 'inspect', config: {
        wholePrev: '{{prev}}', prevName: '{{prev.name}}', wholeCount: '{{pack.count}}',
        wholeFlag: '{{input.flag}}', wholeNothing: '{{input.nothing}}', wholeList: '{{pack.list}}',
        embedded: 'name={{input.name}} count={{input.count}} obj={{input.obj}} none={{input.nothing}}',
        nested: {
          arr: ['{{input.name}}', { deep: '{{pack.count}}', fromNode: '{{pack.label}}' },
            ['{{input.flag}}', '{{input.flag}}'], { keep: 'literal', pick: '{{pack.count}}' }],
          inner: { keep: 'still-literal', pick: '{{prev.label}}' },
        },
      } },
    ],
    edges: [{ id: 'e1', from: 'pack', to: 'inspect' }],
  } })
  const object = z.record(z.string(), z.unknown())
  const { workflows, runtime } = coreFor(t, dir, { nodes: [
    { name: 'pack', effect: 'pure', input: object, output: object,
      execute: data => ({ ...data, label: 'packed-' + data.name }) },
    { name: 'inspect', effect: 'pure', input: object, output: object, execute: data => data },
  ] })
  const packed = { ...input, firstPrev: null, label: 'packed-Ada' }
  const expected = {
    wholePrev: packed, prevName: 'Ada', wholeCount: 3, wholeFlag: true, wholeNothing: null, wholeList: input.list,
    embedded: 'name=Ada count=3 obj={"a":1,"b":{"c":"d"}} none=null',
    nested: {
      arr: ['Ada', { deep: 3, fromNode: 'packed-Ada' }, [true, true], { keep: 'literal', pick: 3 }],
      inner: { keep: 'still-literal', pick: 'packed-Ada' },
    },
  }
  const { runId } = await workflows.start('template-types', input)
  await workflows.waitForIdle()
  const run = await workflows.get(runId)
  assert.equal(run?.status, 'completed')
  assert.deepEqual(run.output, expected)
  const events = await workflows.getEvents(runId)
  assert.deepEqual(events.filter(e => e.type === 'step/started').map(e => e.data.node), ['pack', 'inspect'])
  assert.deepEqual(events.filter(e => e.type === 'step/completed').map(e => e.data.output), [packed, expected])
  assert.deepEqual(runtime.errors, [])
})
