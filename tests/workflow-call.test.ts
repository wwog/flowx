import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { FlowxError, z } from '../packages/sdk/src/index.ts'
import { canonicalJson, sha256 } from '../packages/runtime/src/index.ts'
import { upperNode } from './fixtures/plugins/zz-test-nodes/src/index.ts'
import { apply as applyWorkflowCall } from '../packages/workflow-call/src/index.ts'
import { apply as applyFlowNodes } from '../packages/node-flow/src/index.ts'
import { createCoreHarness, makeTempDir, sleep, writeGraph, writeSteps } from './helpers.ts'

function workflowDir(prefix: string): string {
  const dir = join(makeTempDir(prefix), 'workflows')
  mkdirSync(dir, { recursive: true })
  return dir
}

async function waitFor(predicate: () => boolean | Promise<boolean>, timeoutMs = 3000, label = 'condition'): Promise<void> {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (await predicate()) return
    await sleep(10)
  }
  throw new Error(`timed out waiting for ${label}`)
}

function writeCallWorkflows(workflows: string): void {
  writeGraph(workflows, {
    id: 'child-echo',
    graph: {
      nodes: [
        { id: 'every-sec', type: 'trigger.schedule', config: { cron: '* * * * * *' } },
        { id: 'upper', type: 'test.upper', config: { text: '{{input.text}}' } },
      ],
      edges: [{ id: 'e', from: 'every-sec', to: 'upper' }],
    },
  })
  writeSteps(workflows, 'parent-call', ['workflow.call', { definitionId: 'child-echo', input: { text: '{{input.text}}' } }])
  writeSteps(workflows, 'child-wait', ['ask', { question: 'continue?' }])
  writeSteps(workflows, 'parent-wait', ['workflow.call', { definitionId: 'child-wait', input: {} }])
  writeSteps(workflows, 'child-fail', ['boom'])
  writeSteps(workflows, 'parent-fail', ['workflow.call', { definitionId: 'child-fail', input: {} }])
}

const askNode = {
  name: 'ask',
  effect: 'external' as const,
  input: z.object({ question: z.string() }),
  output: z.string(),
  execute(_input: unknown, exec: { suspend(payload: unknown): never }) {
    exec.suspend({ question: 'continue?' })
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

test('workflow.call runs a child workflow directly (trigger.type=workflow) and returns its output', async (t) => {
  const workflows = workflowDir('call-success-')
  writeCallWorkflows(workflows)
  let harness = createCoreHarness(join(workflows, '..'), { workflowDir: workflows, nodes: [askNode, boomNode, upperNode] })
  t.after(() => harness.cleanup())
  harness.ctx.plugin({
    name: 'test-workflow-call',
    inject: ['nodes', 'workflows'],
    apply(pluginCtx) {
      applyWorkflowCall(pluginCtx)
    },
  })

  const childRecord = harness.definitions.get('child-echo')!
  assert.deepEqual(harness.definitions.load(childRecord).triggers, [
    { id: 'every-sec', type: 'schedule', config: { cron: '* * * * * *' } },
  ])

  const { runId: parentRunId } = await harness.workflows.start('parent-call', { text: 'hello' })
  await harness.workflows.waitForIdle()
  const parent = await harness.workflows.get(parentRunId)
  assert.equal(parent?.status, 'completed')
  const childRuns = await harness.workflows.list({ definitionId: 'child-echo' })
  assert.equal(childRuns.length, 1)
  const child = childRuns[0]!
  assert.match(child.runId, /^sub-[0-9a-f]{32}$/)
  assert.equal(child.status, 'completed')
  assert.deepEqual(child.output, { upper: 'HELLO' })
  // The child was started by the subflow node, not by its schedule trigger.
  assert.deepEqual(child.trigger, {
    type: 'workflow',
    definitionId: 'child-echo',
    parentRunId,
    parentCallIndex: 1,
    node: 'workflow.call',
  })
  assert.deepEqual(parent?.output, {
    runId: child.runId,
    status: 'completed',
    output: { upper: 'HELLO' },
  })
  assert.equal(harness.runtime.errors.length, 0)
})

test('recovered parent re-attaches to its deterministic child run instead of starting a duplicate', async (t) => {
  const workflows = workflowDir('call-recovery-')
  writeCallWorkflows(workflows)
  const setup = createCoreHarness(join(workflows, '..'), { workflowDir: workflows })
  t.after(() => setup.cleanup())
  const parentRecord = setup.definitions.get('parent-call')!
  const childRecord = setup.definitions.get('child-echo')!
  const parentRunId = 'run-parent-crash'
  const childRunId = `sub-${createHash('sha256')
    .update(`flowx-subflow:${parentRunId}:1`)
    .digest('hex')
    .slice(0, 32)}`
  const input = { text: 'heal' }
  const nodeInput = { definitionId: 'child-echo', input }
  const nodeInputHash = sha256(canonicalJson(nodeInput))
  setup.store.append(parentRunId, [
    {
      type: 'run/created',
      data: { definitionId: 'parent-call', revision: parentRecord.revision, input },
    },
    {
      type: 'step/started',
      data: {
        callIndex: 1,
        graph: { nodeId: 'step1' }, node: 'workflow.call',
        effect: 'idempotent',
        input: nodeInput,
        inputHash: nodeInputHash,
        attempt: 1,
      },
    },
  ])
  // The child journal exists but has only run/created: recovery must drive it
  // and the retried parent node must find and await this same run.
  setup.store.append(childRunId, [
    {
      type: 'run/created',
      data: {
        definitionId: 'child-echo',
        revision: childRecord.revision,
        input,
        trigger: {
          type: 'workflow',
          definitionId: 'child-echo',
          parentRunId,
          parentCallIndex: 1,
          node: 'workflow.call',
        },
      },
    },
  ])

  const worker = createCoreHarness(join(workflows, '..'), {
    workflowDir: workflows,
    nodes: [askNode, boomNode, upperNode],
    recover: false,
  })
  t.after(() => worker.cleanup())
  worker.ctx.plugin({
    name: 'test-workflow-call',
    inject: ['nodes', 'workflows'],
    apply(pluginCtx) {
      applyWorkflowCall(pluginCtx)
    },
  })
  worker.runtime.recover()
  await worker.workflows.waitForIdle()

  const parent = await worker.workflows.get(parentRunId)
  assert.equal(parent?.status, 'completed')
  assert.deepEqual(parent?.output, {
    runId: childRunId,
    status: 'completed',
    output: { upper: 'HEAL' },
  })
  const childRuns = await worker.workflows.list({ definitionId: 'child-echo' })
  assert.equal(childRuns.length, 1, 'recovery must not create a second child run')
  assert.equal(childRuns[0]?.runId, childRunId)
  assert.deepEqual(childRuns[0]?.output, { upper: 'HEAL' })
  const parentEvents = await worker.workflows.getEvents(parentRunId)
  assert.deepEqual(
    parentEvents.map((event) => [event.type, event.data.attempt]),
    [
      ['run/created', undefined],
      ['step/started', 1],
      ['step/started', 2],
      ['step/completed', 2],
      ['run/completed', undefined],
    ],
  )
})

test('cancelling the parent cancels an in-flight waiting child and both become cancelled', async (t) => {
  const workflows = workflowDir('call-cancel-')
  writeCallWorkflows(workflows)
  const harness = createCoreHarness(join(workflows, '..'), {
    workflowDir: workflows,
    nodes: [askNode, boomNode, upperNode],
  })
  t.after(() => harness.cleanup())
  harness.ctx.plugin({
    name: 'test-workflow-call',
    inject: ['nodes', 'workflows'],
    apply(pluginCtx) {
      applyWorkflowCall(pluginCtx)
    },
  })

  const { runId: parentRunId } = await harness.workflows.start('parent-wait', {})
  let childRunId = ''
  await waitFor(
    async () => {
      const runs = await harness.workflows.list({ definitionId: 'child-wait' })
      if (runs.length === 0) return false
      childRunId = runs[0]!.runId
      return runs[0]!.status === 'waiting'
    },
    3000,
    'child waiting',
  )
  assert.equal((await harness.workflows.get(parentRunId))?.status, 'running')

  await harness.workflows.cancel(parentRunId, 'stop it')
  await harness.workflows.waitForIdle()
  assert.equal((await harness.workflows.get(parentRunId))?.status, 'cancelled')
  const child = await harness.workflows.get(childRunId)
  assert.equal(child?.status, 'cancelled')
  assert.equal(child?.error, undefined)
  const childEvents = await harness.workflows.getEvents(childRunId)
  const cancelled = childEvents.find((event) => event.type === 'run/cancelled')
  assert.equal(cancelled?.data.reason, 'parent workflow was cancelled')
})

test('a failed child turns the parent step into SUBFLOW_FAILED', async (t) => {
  const workflows = workflowDir('call-fail-')
  writeCallWorkflows(workflows)
  const harness = createCoreHarness(join(workflows, '..'), {
    workflowDir: workflows,
    nodes: [askNode, boomNode, upperNode],
  })
  t.after(() => harness.cleanup())
  harness.ctx.plugin({
    name: 'test-workflow-call',
    inject: ['nodes', 'workflows'],
    apply(pluginCtx) {
      applyWorkflowCall(pluginCtx)
    },
  })
  const { runId } = await harness.workflows.start('parent-fail', {})
  await harness.workflows.waitForIdle()
  const parent = await harness.workflows.get(runId)
  assert.equal(parent?.status, 'failed')
  assert.equal(parent?.error?.code, 'SUBFLOW_FAILED')
  assert.match(parent?.error?.message ?? '', /BOOM_CHILD/)
  const child = (await harness.workflows.list({ definitionId: 'child-fail' }))[0]
  assert.equal(child?.status, 'failed')
  assert.equal(child?.error?.code, 'BOOM_CHILD')
})

test('host shutdown leaves an in-flight parent/child pair recoverable instead of cancelling the child', async (t) => {
  const workflows = workflowDir('call-shutdown-')
  writeCallWorkflows(workflows)
  const harness = createCoreHarness(join(workflows, '..'), {
    workflowDir: workflows,
    nodes: [askNode, boomNode, upperNode],
  })
  t.after(() => harness.cleanup())
  harness.ctx.plugin({
    name: 'test-workflow-call',
    inject: ['nodes', 'workflows'],
    apply(pluginCtx) {
      applyWorkflowCall(pluginCtx)
    },
  })

  const { runId: parentRunId } = await harness.workflows.start('parent-wait', {})
  let childRunId = ''
  await waitFor(
    async () => {
      const runs = await harness.workflows.list({ definitionId: 'child-wait' })
      if (runs.length === 0) return false
      childRunId = runs[0]!.runId
      return runs[0]!.status === 'waiting'
    },
    3000,
    'child waiting before shutdown',
  )
  const childEventsBefore = (await harness.workflows.getEvents(childRunId)).length

  harness.runtime.shutdown()
  await harness.workflows.waitForIdle()

  // Shutdown is not a user cancellation: the parent stays open (recoverable
  // attempt 1) and the waiting child is not cancelled.
  assert.equal((await harness.workflows.get(parentRunId))?.status, 'running')
  assert.equal((await harness.workflows.get(childRunId))?.status, 'waiting')
  assert.equal((await harness.workflows.getEvents(childRunId)).length, childEventsBefore)
  assert.equal(
    (await harness.workflows.getEvents(parentRunId)).some((event) => event.type === 'run/failed'),
    false,
  )
  assert.equal(harness.runtime.errors.length, 0)
})

test('a restarted parent remains attached through external interruption and a single manual retry', async t => {
  const dir = makeTempDir()
  writeSteps(dir, 'outer', ['workflow.call', { definitionId: 'inner' }], ['after'])
  writeSteps(dir, 'inner', ['external'])
  let attempts = 0
  let after = 0
  function start() {
    const h = createCoreHarness(dir, { workflowDir: dir, recover: false, nodes: [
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
  assert.equal((await w.list({ definitionId: 'inner' })).length, 1)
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
  const h = createCoreHarness(dir, { workflowDir: dir, nodes: [
    { name: 'record', effect: 'external', input: z.object({ item: z.string() }), output: z.string(),
      execute({ item }) { trace.push(item); return item } },
    { name: 'query', effect: 'pure', input: z.object({}), output: z.string(),
      execute(_, exec) {
        trace.push('query-' + exec.attempt)
        if (!recover || exec.attempt === 1) throw new FlowxError('BUSY', 'busy', { kind: 'transient' })
        return 'ok'
      } },
  ] })
  t.after(() => h.cleanup())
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
    assert.equal(calls.length, 1)
    assert.deepEqual(calls[0]!.data.graph, {
      nodeId: 'child', loops: [{ nodeId: 'each', kind: 'foreach', index: 1, total: 3 }],
    })
  }
  assert.equal((await h.workflows.list({ definitionId: 'child' })).length, 2)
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
  const h = createCoreHarness(dir, { workflowDir: dir, nodes: [boomNode, upperNode] })
  t.after(() => h.cleanup())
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
  assert.equal(output.results.length, 2)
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
    const h = createCoreHarness(dir, { workflowDir: dir, nodes: [upperNode, askNode], recover: false })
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
  assert.equal((await h.workflows.listSummaries({ definitionId: 'ok' })).length, 1)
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
  const h = createCoreHarness(dir, { workflowDir: dir, nodes: [upperNode] })
  t.after(() => h.cleanup())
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
  assert.equal((await w.list({ definitionId: 'leaf' })).length, 1)
})
