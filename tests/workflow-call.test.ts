import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { FlowxError, z } from '../packages/sdk/src/index.ts'
import { canonicalJson, sha256, type AnyNodeDefinition, type JournalEvent } from '../packages/runtime/src/index.ts'
import { upperNode } from './fixtures/plugins/zz-test-nodes/src/index.ts'
import { apply as applyWorkflowCall } from '../packages/workflow-call/src/index.ts'
import { apply as applyFlowNodes } from '../packages/node-flow/src/index.ts'
import { expectLength } from './assertions.ts'
import { coreFor, createCoreHarness, echoNode, makeTempDir, runToIdle, waitFor, writeGraph, writeSteps } from './helpers.ts'

const askNode = {
  name: 'ask',
  effect: 'external' as const,
  input: z.object({ question: z.string() }),
  output: z.string(),
  execute(input: { question: string }, exec: { suspend(payload: unknown): never }) {
    exec.suspend(input)
  },
}

const boomNode = {
  name: 'boom',
  effect: 'pure' as const,
  input: z.object({}),
  output: z.object({}),
  execute() {
    throw new FlowxError('BOOM_CHILD', 'child exploded')
  },
}

function callHarness(t: TestContext, dir: string, nodes: AnyNodeDefinition[]) {
  const h = coreFor(t, dir, { nodes, recover: false })
  h.ctx.plugin({ name: 'test-workflow-call', inject: ['nodes', 'workflows'], apply: applyWorkflowCall })
  h.runtime.recover()
  return h
}

function childTrigger(parentRunId: string, definitionId: string, parentCallIndex: number) {
  return { type: 'workflow', definitionId, parentRunId, parentCallIndex, node: 'workflow.call' }
}

// Crash after starting the call, either side of creating its deterministic child.
function seedParent(dir: string, definitionId: string, child: string, input: object, existingChild?: string) {
  const setup = createCoreHarness(dir)
  const parent = 'crashed-parent'
  const nodeInput = { definitionId: child, input }
  const revision = setup.definitions.get(definitionId)!.revision
  try {
    setup.store.append(parent, [
      { type: 'run/created', data: { definitionId, revision, input } },
      { type: 'step/started', data: {
        callIndex: 1, graph: { nodeId: 'step1' }, node: 'workflow.call', attempt: 1, effect: 'idempotent',
        input: nodeInput, inputHash: sha256(canonicalJson(nodeInput)),
      } },
    ])
    if (existingChild) setup.store.append(existingChild, [{ type: 'run/created', data: {
      definitionId: child, revision: setup.definitions.get(child)!.revision, input,
      trigger: childTrigger(parent, child, 1),
    } }])
  } finally {
    setup.cleanup()
  }
  return parent
}

const completed = ['run/created', 'step/started', 'step/completed', 'run/completed']
const resumed = ['run/created', 'step/started', 'step/waiting', 'wait/resolved', 'step/completed', 'run/completed']
const attempts = (events: JournalEvent[]) => events.map(e => [e.type, e.data.attempt])
const recovered = [
  ['run/created', undefined], ['step/started', 1], ['step/started', 2], ['step/completed', 2], ['run/completed', undefined],
]

test('workflow.disableTriggers only switches off its own workflow and never accepts a target', async t => {
  const dir = makeTempDir()
  writeSteps(dir, 'parent', ['workflow.call', { definitionId: 'child', input: { definitionId: 'parent' } }])
  writeSteps(dir, 'child', ['workflow.disableTriggers'])
  writeSteps(dir, 'invalid', ['workflow.disableTriggers', { definitionId: 'parent' }])
  const { ctx, definitions, workflows } = callHarness(t, dir, [])
  const disabled: string[] = []
  ctx.on('flowx/triggers-disabled', id => disabled.push(id))

  const parent = await runToIdle(workflows, 'parent')
  const output = { definitionId: 'child', triggersEnabled: false }
  assert.partialDeepStrictEqual(parent.output, { status: 'completed', output })
  assert.equal(definitions.triggersEnabled('child'), false)
  await assert.rejects(workflows.start('child', null, { trigger: { type: 'webhook' } }), { code: 'INVALID_STATE' })
  const manual = await workflows.start('child', null, { trigger: { type: 'manual' } })
  await workflows.waitForIdle()
  assert.deepEqual((await workflows.get(manual.runId))?.output, output)
  assert.equal((await runToIdle(workflows, 'invalid')).error?.code, 'SCHEMA_VALIDATION')
  assert.equal(definitions.triggersEnabled('invalid'), true)
  assert.equal(definitions.triggersEnabled('parent'), true)
  assert.deepEqual(disabled, ['child'])
})

test('replaying a completed workflow.disableTriggers step respects a later manual re-enable', async t => {
  const dir = makeTempDir()
  writeSteps(dir, 'once', ['workflow.disableTriggers'], ['ask', { question: 'continue?' }])
  const { definitions, workflows } = callHarness(t, dir, [askNode])
  const run = await runToIdle(workflows, 'once')
  assert.ok(run.wait)
  assert.equal(definitions.triggersEnabled('once'), false)
  definitions.setTriggersEnabled('once', true)
  await workflows.resume(run.wait.waitId, 'done')
  await workflows.waitForIdle()
  assert.equal((await workflows.get(run.runId))?.output, 'done')
  assert.equal(definitions.triggersEnabled('once'), true)
})

for (const restart of [false, true]) {
  test(restart ? 'recovered parent re-attaches to its deterministic child run instead of starting a duplicate'
    : 'workflow.call runs a scheduled child directly with workflow metadata', async t => {
    const dir = makeTempDir()
    writeGraph(dir, { id: 'child', graph: {
      nodes: [
        { id: 'tick', type: 'trigger.schedule', config: { cron: '* * * * * *' } },
        { id: 'upper', type: 'test.upper', config: { text: '{{input.text}}' } },
      ],
      edges: [{ id: 'e', from: 'tick', to: 'upper' }],
    } })
    writeSteps(dir, 'parent', ['workflow.call', { definitionId: 'child', input: { text: '{{input.text}}' } }])
    const input = { text: 'hello' }
    const expected = 'sub-' + sha256('flowx-subflow:crashed-parent:1').slice(0, 32)
    const previous = restart && seedParent(dir, 'parent', 'child', input, expected)
    const h = callHarness(t, dir, [upperNode])
    const w = h.workflows
    assert.deepEqual(h.definitions.load(h.definitions.get('child')!).triggers,
      [{ id: 'tick', type: 'schedule', config: { cron: '* * * * * *' } }])
    const parent = previous || (await w.start('parent', input)).runId
    await w.waitForIdle()
    const children = await w.list({ definitionId: 'child' })
    expectLength(children, 1)
    const { runId, status, output, trigger } = children[0]!
    assert.match(runId, /^sub-[0-9a-f]{32}$/)
    if (restart) {
      assert.equal(runId, expected)
      assert.deepEqual(attempts(await w.getEvents(parent)), recovered)
    }
    assert.equal(status, 'completed')
    assert.deepEqual(output, { upper: 'HELLO' })
    assert.deepEqual(trigger, childTrigger(parent, 'child', 1))
    const result = await w.get(parent)
    assert.equal(result?.status, 'completed')
    assert.deepEqual(result?.output, { runId, status, output })
    assert.deepEqual(h.runtime.errors, [])
  })
}

async function waitingChild(t: TestContext, restart = false) {
  const dir = makeTempDir()
  writeSteps(dir, 'child', ['ask', { question: 'continue?' }])
  writeSteps(dir, 'parent', ['workflow.call', { definitionId: 'child', input: {} }])
  const previous = restart && seedParent(dir, 'parent', 'child', {})
  const execute = t.mock.fn(askNode.execute)
  const h = callHarness(t, dir, [{ ...askNode, execute }])
  const w = h.workflows
  const trigger = { type: 'manual', source: 'test' }
  const parent = previous || (await w.start('parent', {}, { trigger })).runId
  const child = await waitFor(async () => (await w.list({ definitionId: 'child', status: 'waiting' }))[0], 'waiting child')
  const active = await w.get(parent)
  assert.equal(active?.status, 'running')
  assert.equal(active?.wait, undefined)
  if (!restart) assert.deepEqual(active?.trigger, trigger)
  assert.deepEqual(attempts(await w.getEvents(parent)), recovered.slice(0, restart ? 3 : 2))
  assert.deepEqual(child.trigger, childTrigger(parent, 'child', 1))
  assert.partialDeepStrictEqual(child.wait, { payload: { question: 'continue?' }, node: 'ask', callIndex: 1, status: 'open' })
  assert.deepEqual((await w.getEvents(child.runId)).map(e => e.type), resumed.slice(0, 3))
  assert.equal(execute.mock.callCount(), 1)
  return { h, w, parent, runId: child.runId, waitId: child.wait!.waitId, execute }
}

for (const restart of [false, true]) {
  test(`workflow.call resumes a waiting child exactly once ${restart ? 'after a crash' : 'in a live run'}`, async t => {
    const { h, w, parent, runId, waitId, execute } = await waitingChild(t, restart)
    assert.deepEqual(await w.resume(waitId, 'done'), { runId })
    await w.waitForIdle()
    const result = await w.get(parent)
    assert.equal(result?.status, 'completed')
    assert.deepEqual(result?.output, { runId, status: 'completed', output: 'done' })
    const child = await w.get(runId)
    assert.equal(child?.status, 'completed')
    assert.equal(child?.output, 'done')
    const parentEvents = await w.getEvents(parent)
    const childEvents = await w.getEvents(runId)
    if (restart) assert.deepEqual(attempts(parentEvents), recovered)
    else assert.deepEqual(parentEvents.map(e => e.type), completed)
    assert.deepEqual(childEvents.map(e => e.type), resumed)

    h.runtime.recover()
    await w.waitForIdle()
    await assert.rejects(w.resume(waitId, 'again'), { code: 'WAIT_ALREADY_RESOLVED' })
    await assert.rejects(w.start('child', {}, { runId }), { code: 'RUN_ALREADY_EXISTS' })
    assert.deepEqual(await w.get(parent), result)
    assert.deepEqual(await w.list({ definitionId: 'child' }), [child])
    assert.deepEqual(await w.getEvents(parent), parentEvents)
    assert.deepEqual(await w.getEvents(runId), childEvents)
    assert.equal(execute.mock.callCount(), 1)
    assert.deepEqual(h.runtime.errors, [])
  })
}

test('cancelling the parent cancels an in-flight waiting child and both become cancelled', async t => {
  const { w, parent, runId } = await waitingChild(t)
  await w.cancel(parent, 'stop it')
  await w.waitForIdle()
  assert.equal((await w.get(parent))?.status, 'cancelled')
  const child = await w.get(runId)
  assert.equal(child?.status, 'cancelled')
  assert.equal(child?.error, undefined)
  assert.equal((await w.getEvents(runId)).at(-1)?.data.reason, 'parent workflow was cancelled')
})

test('host shutdown leaves an in-flight parent/child pair recoverable instead of cancelling the child', async t => {
  const { h, w, parent, runId } = await waitingChild(t)
  const events = await w.getEvents(runId)
  h.runtime.shutdown()
  await w.waitForIdle()
  assert.equal((await w.get(parent))?.status, 'running')
  assert.equal((await w.get(runId))?.status, 'waiting')
  assert.deepEqual(await w.getEvents(runId), events)
  assert.deepEqual(h.runtime.errors, [])
})

for (const missing of [false, true]) {
  test(missing ? 'a missing definition fails the call without creating a child' : 'a failed child reports SUBFLOW_FAILED', async t => {
    const dir = makeTempDir()
    if (!missing) writeSteps(dir, 'child', ['boom'])
    writeSteps(dir, 'parent', ['workflow.call', { definitionId: 'child', input: {} }])
    const { workflows: w } = callHarness(t, dir, [boomNode])
    const { runId } = await w.start('parent')
    await w.waitForIdle()
    const parent = await w.get(runId)
    assert.equal(parent?.status, 'failed')
    assert.equal(parent?.error?.code, missing ? 'DEFINITION_NOT_FOUND' : 'SUBFLOW_FAILED')
    assert.match(parent!.error!.message, missing ? /child/ : /BOOM_CHILD/)
    const events = await w.getEvents(runId)
    assert.deepEqual(events.map(e => e.type), ['run/created', 'step/started', 'step/failed', 'run/failed'])
    assert.partialDeepStrictEqual(events[2]!.data, { callIndex: 1, node: 'workflow.call', error: parent!.error })
    assert.deepEqual(events.at(-1)?.data.error, parent!.error)
    assert.deepEqual(await w.listWaits({ onlyOpen: true }), [])
    const children = await w.list({ definitionId: 'child' })
    if (missing) {
      assert.deepEqual(children, [])
      expectLength((await w.list()), 1)
    } else {
      assert.equal(children[0]?.status, 'failed')
      assert.equal(children[0]?.error?.code, 'BOOM_CHILD')
    }
  })
}

for (const waitFirst of [false, true]) {
  test(`sequential identical calls create distinct children ${waitFirst ? 'after a parent wait' : 'alongside a scheduled graph'}`, async t => {
    const dir = makeTempDir()
    writeSteps(dir, 'echo', ['test.upper', { text: '{{input.text}}' }])
    writeGraph(dir, { id: 'graph', graph: {
      nodes: [
        { id: 'cron', type: 'trigger.schedule', config: { cron: '* * * * * *' } },
        { id: 'echo', type: 'echo', config: { text: 'graph:{{input.text}}' } },
      ],
      edges: [{ id: 'e1', from: 'cron', to: 'echo' }],
    } })
    const text = waitFirst ? '{{step1}}' : 'one'
    const call: [string, { definitionId: string; input: { text: string } }] = ['workflow.call', { definitionId: 'echo', input: { text } }]
    if (waitFirst) writeSteps(dir, 'parent', ['ask', { question: 'ready {{input.tag}}' }], call, call)
    else writeSteps(dir, 'parent', call, call, ['workflow.call', { definitionId: 'graph', input: { text: 'two' } }])

    const execute = t.mock.fn(askNode.execute)
    const { workflows: w, runtime } = callHarness(t, dir, [upperNode, echoNode, { ...askNode, execute }])
    const { runId } = await w.start('parent', { tag: 'now' })
    await w.waitForIdle()
    if (waitFirst) {
      const waiting = await w.get(runId)
      assert.equal(waiting?.status, 'waiting')
      assert.partialDeepStrictEqual(waiting?.wait, { callIndex: 1, payload: { question: 'ready now' } })
      assert.deepEqual((await w.getEvents(runId)).map(e => e.type), resumed.slice(0, 3))
      assert.deepEqual(await w.list({ definitionId: 'echo' }), [])
      await w.resume(waiting!.wait!.waitId, 'done')
      await w.waitForIdle()
    }
    const events = await w.getEvents(runId)
    const steps = events.filter(e => e.type === 'step/completed')
    const parent = await w.get(runId)
    assert.equal(parent?.status, 'completed')
    assert.equal(parent?.callCount, 3)
    assert.deepEqual(parent?.output, steps[2]!.data.output)
    assert.deepEqual(events.map(e => e.type), [
      ...(waitFirst ? resumed : completed).slice(0, -1),
      'step/started', 'step/completed', 'step/started', 'step/completed', 'run/completed',
    ])
    assert.deepEqual(events.filter(e => e.type === 'step/started').map(e => [e.data.callIndex, e.data.node]),
      [[1, waitFirst ? 'ask' : 'workflow.call'], [2, 'workflow.call'], [3, 'workflow.call']])
    if (waitFirst) assert.equal(steps[0]!.data.output, 'done')
    const children = (await w.list()).filter(run => run.runId !== runId)
    assert.equal(children.length, waitFirst ? 2 : 3)
    for (const { data } of steps.slice(waitFirst ? 1 : 0)) {
      const child = children.find(run => run.runId === (data.output as { runId: string }).runId)!
      const graph = !waitFirst && data.callIndex === 3
      const output = graph ? { text: 'graph:two' } : { upper: waitFirst ? 'DONE' : 'ONE' }
      assert.deepEqual(child.trigger, childTrigger(runId, graph ? 'graph' : 'echo', Number(data.callIndex)))
      assert.equal(child.status, 'completed')
      assert.deepEqual(child.output, output)
      assert.deepEqual(data.output, { runId: child.runId, status: 'completed', output })
      assert.deepEqual((await w.getEvents(child.runId)).map(e => e.type), completed)
    }
    runtime.recover()
    await w.waitForIdle()
    assert.deepEqual(await w.getEvents(runId), events)
    expectLength((await w.list({ definitionId: 'echo' })), 2)
    assert.equal(execute.mock.callCount(), waitFirst ? 1 : 0)
    assert.deepEqual(runtime.errors, [])
  })
}

test('a restarted parent remains attached through external interruption and a single manual retry', async t => {
  const dir = makeTempDir()
  writeSteps(dir, 'outer', ['workflow.call', { definitionId: 'inner' }], ['after'])
  writeSteps(dir, 'inner', ['external'])
  let attempts = 0
  let after = 0
  function start() {
    const h = createCoreHarness(dir, { recover: false, nodes: [
      { name: 'external', effect: 'external', input: z.object({}), output: z.string(),
        execute() { return ++attempts === 1 ? new Promise<string>(() => {}) : 'ok' } },
      { name: 'after', effect: 'pure', input: z.object({}), output: z.number(), execute() { return ++after } },
    ] })
    h.ctx.plugin({ inject: ['nodes', 'workflows'], apply: applyWorkflowCall })
    h.runtime.recover()
    return h
  }
  const first = start()
  const { runId } = await first.workflows.start('outer')
  await waitFor(() => attempts === 1)
  const childId = (await first.workflows.list({ definitionId: 'inner' }))[0]!.runId
  first.cleanup()
  const h = start()
  t.after(() => h.cleanup())
  const w = h.workflows
  await waitFor(async () => (await w.get(childId))?.status === 'interrupted')
  assert.equal((await w.get(runId))!.status, 'running')
  assert.equal(after, 0)
  await w.retry(childId, (await w.get(childId))!.interruption!)
  await w.waitForIdle()
  assert.equal((await w.get(runId))!.status, 'completed')
  assert.equal(after, 1)
  assert.equal(attempts, 2)
  expectLength((await w.list({ definitionId: 'inner' })), 1)
})

test('a foreach branch waits for the same child through backoff, then continues or stops before done', async t => {
  const dir = makeTempDir()
  writeGraph(dir, { id: 'parent', graph: {
    nodes: [
      { id: 'start', type: 'trigger.manual' },
      { id: 'each', type: 'flow.foreach', config: { items: ['A', 'B', 'C'] } },
      { id: 'choose', type: 'flow.if', config: { left: '{{loop.item}}', operator: 'eq', right: 'B' } },
      { id: 'child', type: 'workflow.call', config: { definitionId: 'child' } },
      { id: 'record', type: 'record', config: { item: '{{loop.item}}' } },
      { id: 'finish', type: 'record', config: { item: 'done' } },
    ],
    edges: [
      { id: 'start', from: 'start', to: 'each' },
      { id: 'body', from: 'each', fromPort: 'body', to: 'choose' },
      { id: 'yes', from: 'choose', fromPort: 'true', to: 'child' },
      { id: 'no', from: 'choose', fromPort: 'false', to: 'record' },
      { id: 'join', from: 'child', to: 'record' },
      { id: 'return', from: 'record', to: 'each' },
      { id: 'done', from: 'each', fromPort: 'done', to: 'finish' },
    ],
  } })
  writeGraph(dir, { id: 'child', graph: {
    nodes: [{ id: 'query', type: 'query', retry: { maxAttempts: 2, initialDelayMs: 10 } }], edges: [],
  } })
  const trace: string[] = []
  let recover = false
  const h = coreFor(t, dir, { nodes: [
    { name: 'record', effect: 'external', input: z.object({ item: z.string() }), output: z.string(),
      execute({ item }) { trace.push(item); return item } },
    { name: 'query', effect: 'pure', input: z.object({}), output: z.string(),
      execute(_, exec) {
        trace.push('query-' + exec.attempt)
        if (!recover || exec.attempt === 1) throw new FlowxError('BUSY', 'busy', { kind: 'transient' })
        return 'ok'
      } },
  ] })
  h.ctx.plugin({ inject: ['nodes'], apply: applyFlowNodes })
  h.ctx.plugin({ inject: ['nodes', 'workflows'], apply: applyWorkflowCall })
  for (recover of [false, true]) {
    trace.length = 0
    const { runId } = await h.workflows.start('parent')
    await waitFor(async () => (await h.workflows.get(runId))?.status !== 'running')
    const run = (await h.workflows.get(runId))!
    assert.equal(run.status, recover ? 'completed' : 'failed')
    if (!recover) assert.equal(run.error?.code, 'SUBFLOW_FAILED')
    assert.deepEqual(trace, ['A', 'query-1', 'query-2', ...(recover ? ['B', 'C', 'done'] : [])])
    const calls = h.store.read(runId).filter(e => e.type === 'step/started' && e.data.node === 'workflow.call')
    expectLength(calls, 1)
    assert.deepEqual(calls[0]!.data.graph, {
      nodeId: 'child', loops: [{ nodeId: 'each', kind: 'foreach', index: 1, total: 3 }],
    })
  }
  expectLength((await h.workflows.list({ definitionId: 'child' })), 2)
})

test('collect continues past a failed child, but not a broken child definition or a recursive call', async t => {
  const dir = makeTempDir()
  writeGraph(dir, { id: 'batch', graph: {
    nodes: [
      { id: 'start', type: 'trigger.manual' },
      { id: 'each', type: 'flow.foreach', config: { items: '{{input}}', onError: 'collect' } },
      { id: 'child', type: 'workflow.call', config: { definitionId: '{{loop.item}}' } },
    ],
    edges: [
      { id: 's', from: 'start', to: 'each' },
      { id: 'b', from: 'each', fromPort: 'body', to: 'child' },
      { id: 'r', from: 'child', to: 'each' },
    ],
  } })
  writeSteps(dir, 'bad', ['boom'])
  writeSteps(dir, 'broken', ['missing-node'])
  writeSteps(dir, 'ok', ['test.upper', { text: 'ok' }])
  const h = coreFor(t, dir, { nodes: [boomNode, upperNode] })
  h.ctx.plugin({ inject: ['nodes', 'workflows'], apply: applyWorkflowCall })
  const scans = t.mock.method(h.workflows, 'listSummaries')
  const batch = async (input: string[]) => {
    const { runId } = await h.workflows.start('batch', input)
    await h.workflows.waitForIdle()
    return (await h.workflows.get(runId))!
  }
  const run = await batch(['bad', 'ok', 'ok'])
  assert.equal(run.status, 'completed')
  const output = run.output as { errors: { item: string }[]; results: unknown[] }
  assert.deepEqual(output.errors.map(f => f.item), ['bad'])
  expectLength(output.results, 2)
  assert.equal((await batch(['broken', 'ok'])).error?.code, 'SUBFLOW_FAILED')
  assert.equal((await batch(['batch', 'ok'])).error?.code, 'WORKFLOW_RECURSION')
  assert.equal(scans.mock.callCount(), 0)
})

test('recovery counts completed descendants before allowing new child calls', async t => {
  const dir = makeTempDir()
  const child: [string, { definitionId: string }] = ['workflow.call', { definitionId: 'ok' }]
  writeSteps(dir, 'outer', child, ['ask', { question: 'continue?' }], child)
  writeSteps(dir, 'ok', ['test.upper', { text: 'ok' }])
  function setup() {
    const h = createCoreHarness(dir, { nodes: [upperNode, askNode], recover: false })
    h.ctx.plugin({ inject: ['nodes', 'workflows'], apply: applyWorkflowCall }, { maxCalls: 1 })
    h.runtime.recover()
    return h
  }
  const first = setup()
  const { runId } = await first.workflows.start('outer')
  await first.workflows.waitForIdle()
  const waitId = (await first.workflows.get(runId))!.wait!.waitId
  first.cleanup()
  const h = setup()
  t.after(() => h.cleanup())
  await h.workflows.resume(waitId, 'yes')
  await h.workflows.waitForIdle()
  assert.equal((await h.workflows.get(runId))?.error?.code, 'WORKFLOW_CALL_LIMIT')
  expectLength((await h.workflows.listSummaries({ definitionId: 'ok' })), 1)
})

test('workflow.call rejects direct and indirect recursion, excessive depth and exhausted root budgets', async t => {
  const dir = makeTempDir()
  const call = (definitionId: string): [string, { definitionId: string }] => ['workflow.call', { definitionId }]
  writeSteps(dir, 'self', call('self'))
  writeSteps(dir, 'a', call('b'))
  writeSteps(dir, 'b', call('a'))
  writeSteps(dir, 'deep', call('middle'))
  writeSteps(dir, 'middle', call('leaf'))
  writeSteps(dir, 'leaf', ['test.upper', { text: 'ok' }])
  writeSteps(dir, 'many', call('leaf'), call('leaf'))
  const h = coreFor(t, dir, { nodes: [upperNode] })
  h.ctx.plugin({ inject: ['nodes', 'workflows'], apply: applyWorkflowCall }, { maxDepth: 1, maxCalls: 1 })
  const w = h.workflows
  const failure = async (id: string) => {
    const { runId } = await w.start(id)
    await w.waitForIdle()
    return (await w.get(runId))?.error
  }
  assert.equal((await failure('self'))?.code, 'WORKFLOW_RECURSION')
  assert.match((await failure('a'))!.message, /WORKFLOW_RECURSION/)
  assert.match((await failure('deep'))!.message, /WORKFLOW_DEPTH_LIMIT/)
  assert.equal((await failure('many'))?.code, 'WORKFLOW_CALL_LIMIT')
  expectLength((await w.list({ definitionId: 'leaf' })), 1)
})
