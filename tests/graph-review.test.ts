import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { FlowxError, z } from '../packages/sdk/src/index.ts'
import {
  canonicalJson,
  sha256,
  type AnyNodeDefinition,
} from '../packages/runtime/src/index.ts'
import { apply as applyWorkflowCall } from '../packages/workflow-call/src/index.ts'
import { apply as applyScheduleTrigger } from '../packages/schedule-trigger/src/index.ts'
import { createCoreHarness, makeTempDir, sleep } from './helpers.ts'

type Harness = ReturnType<typeof createCoreHarness>

interface SubflowCallResult {
  runId: string
  status: 'completed'
  output: unknown
}

function workflowDir(prefix: string): string {
  const dir = join(makeTempDir(prefix), 'workflows')
  mkdirSync(dir, { recursive: true })
  return dir
}

function writeWorkflow(dir: string, file: string, source: string): string {
  const path = join(dir, file)
  writeFileSync(path, source)
  return path
}

async function waitFor<T>(
  probe: () => T | undefined | false | Promise<T | undefined | false>,
  label: string,
  timeoutMs = 5000,
): Promise<T> {
  const started = Date.now()
  for (;;) {
    const value = await probe()
    if (value) return value
    if (Date.now() - started > timeoutMs) throw new Error(`timed out waiting for ${label}`)
    await sleep(20)
  }
}

function installWorkflowCall(harness: Harness): void {
  harness.ctx.plugin({
    name: 'test-workflow-call',
    inject: ['nodes', 'workflows'],
    apply(pluginCtx) {
      applyWorkflowCall(pluginCtx)
    },
  })
}

function installScheduleTrigger(harness: Harness): void {
  harness.ctx.plugin({
    name: 'test-schedule-trigger',
    inject: ['definitions', 'workflows'],
    apply(pluginCtx) {
      applyScheduleTrigger(pluginCtx)
    },
  })
}

const echoNode: AnyNodeDefinition = {
  name: 'echo',
  effect: 'pure',
  input: z.object({ text: z.string() }),
  output: z.object({ text: z.string() }),
  execute(input: { text: string }) {
    return { text: input.text }
  },
}

function createAskNode(): { node: AnyNodeDefinition; calls: () => number } {
  let count = 0
  const node: AnyNodeDefinition = {
    name: 'ask',
    effect: 'external',
    input: z.object({ question: z.string() }),
    output: z.string(),
    execute(input: { question: string }, exec) {
      count += 1
      exec.suspend({ question: input.question })
    },
  }
  return { node, calls: () => count }
}

test('graph workflow without trigger nodes has empty triggers, runs manually, and is never started by the scheduler', async (t) => {
  const workflows = workflowDir('review-no-trigger-')
  writeWorkflow(
    workflows,
    'plain-graph.ts',
    `import { defineGraphWorkflow } from '@flowx/sdk'
export default defineGraphWorkflow({
  id: 'plain-graph',
  graph: {
    nodes: [{ id: 'say', type: 'echo', config: { text: 'hello {{input.name}}' } }],
    edges: [],
  },
})
`,
  )
  writeWorkflow(
    workflows,
    'cron-graph.ts',
    `import { defineGraphWorkflow } from '@flowx/sdk'
export default defineGraphWorkflow({
  id: 'cron-graph',
  graph: {
    nodes: [
      { id: 'tick', type: 'trigger.schedule', config: { cron: '* * * * * *' } },
      { id: 'say', type: 'echo', config: { text: 'tick' } },
    ],
    edges: [{ id: 'e1', from: 'tick', to: 'say' }],
  },
})
`,
  )
  const harness = createCoreHarness(join(workflows, '..'), {
    workflowDir: workflows,
    nodes: [echoNode],
  })
  const originalError = console.error
  const loggedErrors: string[] = []
  console.error = (...args: unknown[]) => {
    loggedErrors.push(args.map(String).join(' '))
  }
  t.after(() => {
    harness.cleanup()
    console.error = originalError
  })

  assert.deepEqual(harness.definitions.load(harness.definitions.get('plain-graph')!).triggers, [])
  assert.deepEqual(harness.definitions.load(harness.definitions.get('cron-graph')!).triggers, [
    { id: 'tick', type: 'schedule', config: { cron: '* * * * * *' } },
  ])

  installScheduleTrigger(harness)

  // Positive control: the scheduler is alive and starts the graph that has a
  // trigger.schedule node.
  const scheduled = await waitFor(async () => {
    const runs = await harness.workflows.list({ definitionId: 'cron-graph' })
    return runs.find((run) => (run.trigger as { type?: string } | undefined)?.type === 'schedule')
  }, 'cron-graph scheduled run')
  const scheduledView = await waitFor(async () => {
    const view = await harness.workflows.get(scheduled.runId)
    return view?.status === 'completed' ? view : undefined
  }, 'cron-graph scheduled run to complete')
  assert.deepEqual(scheduledView.output, { text: 'tick' })
  assert.deepEqual(scheduledView.trigger, {
    type: 'schedule',
    definitionId: 'cron-graph',
    triggerId: 'tick',
  })

  // The trigger-less graph is still manually runnable with the normal manual
  // trigger metadata; its lone node is the chain entry.
  const manual = await harness.workflows.start(
    'plain-graph',
    { name: 'Ada' },
    { trigger: { type: 'manual', source: 'test' } },
  )
  await harness.workflows.waitForIdle()
  const manualView = await harness.workflows.get(manual.runId)
  assert.equal(manualView?.status, 'completed')
  assert.deepEqual(manualView?.output, { text: 'hello Ada' })
  assert.deepEqual(manualView?.trigger, { type: 'manual', source: 'test' })
  assert.deepEqual(
    (await harness.workflows.getEvents(manual.runId)).map((event) => event.type),
    ['run/created', 'step/started', 'step/completed', 'run/completed'],
  )

  // Give the scheduler time to tick several times: plain-graph must never get
  // an automatic run.
  await sleep(1200)
  const plainRuns = await harness.workflows.list({ definitionId: 'plain-graph' })
  assert.equal(plainRuns.length, 1)
  assert.deepEqual(plainRuns[0]?.trigger, { type: 'manual', source: 'test' })
  assert.deepEqual(loggedErrors, [])
  assert.equal(harness.kernel.errors.length, 0)
  assert.equal(harness.runtime.errors.length, 0)
})

test('workflow.call keeps the parent running while the child waits; resuming the child completes the parent once', async (t) => {
  const workflows = workflowDir('review-call-wait-')
  writeWorkflow(
    workflows,
    'child-wait.ts',
    `import { defineWorkflow } from '@flowx/sdk'
export default defineWorkflow({
  id: 'child-wait',
  async run(ctx) {
    return await ctx.call('ask', { question: 'continue?' })
  },
})
`,
  )
  writeWorkflow(
    workflows,
    'parent-wait.ts',
    `import { defineWorkflow } from '@flowx/sdk'
export default defineWorkflow({
  id: 'parent-wait',
  async run(ctx) {
    return await ctx.call('workflow.call', { definitionId: 'child-wait', input: {} })
  },
})
`,
  )
  const ask = createAskNode()
  const harness = createCoreHarness(join(workflows, '..'), {
    workflowDir: workflows,
    nodes: [ask.node],
  })
  t.after(() => harness.cleanup())
  installWorkflowCall(harness)

  const { runId: parentRunId } = await harness.workflows.start(
    'parent-wait',
    {},
    { trigger: { type: 'manual', source: 'test' } },
  )
  const childRun = await waitFor(async () => {
    const runs = await harness.workflows.list({ definitionId: 'child-wait' })
    return runs.find((run) => run.status === 'waiting')
  }, 'child-wait to suspend')

  const parentWhileWaiting = await harness.workflows.get(parentRunId)
  assert.equal(parentWhileWaiting?.status, 'running')
  assert.equal(parentWhileWaiting?.wait, undefined)
  assert.deepEqual(parentWhileWaiting?.trigger, { type: 'manual', source: 'test' })
  assert.deepEqual(
    (await harness.workflows.getEvents(parentRunId)).map((event) => event.type),
    ['run/created', 'step/started'],
  )

  assert.equal(childRun.status, 'waiting')
  assert.deepEqual(childRun.trigger, {
    type: 'workflow',
    definitionId: 'child-wait',
    parentRunId,
    parentCallIndex: 1,
    node: 'workflow.call',
  })
  assert.deepEqual(childRun.wait?.payload, { question: 'continue?' })
  assert.deepEqual(childRun.wait?.status, 'open')
  assert.equal(childRun.wait?.callIndex, 1)
  assert.equal(childRun.wait?.node, 'ask')
  assert.equal(ask.calls(), 1)
  assert.deepEqual(
    (await harness.workflows.getEvents(childRun.runId)).map((event) => event.type),
    ['run/created', 'step/started', 'step/waiting'],
  )

  const waitId = childRun.wait!.waitId
  const resumed = await harness.workflows.resume(waitId, 'done')
  assert.equal(resumed.runId, childRun.runId)
  await harness.workflows.waitForIdle()

  const parent = await harness.workflows.get(parentRunId)
  const child = await harness.workflows.get(childRun.runId)
  assert.equal(parent?.status, 'completed')
  assert.deepEqual(parent?.output, {
    runId: childRun.runId,
    status: 'completed',
    output: 'done',
  })
  assert.equal(child?.status, 'completed')
  assert.equal(child?.output, 'done')
  assert.equal(ask.calls(), 1, 'resume must not re-enter the suspended ask node')
  assert.equal((await harness.workflows.list({ definitionId: 'child-wait' })).length, 1)
  assert.deepEqual(
    (await harness.workflows.getEvents(parentRunId)).map((event) => event.type),
    ['run/created', 'step/started', 'step/completed', 'run/completed'],
  )
  assert.deepEqual(
    (await harness.workflows.getEvents(childRun.runId)).map((event) => event.type),
    ['run/created', 'step/started', 'step/waiting', 'wait/resolved', 'step/completed', 'run/completed'],
  )

  // Repeated reads, recovery and a second resume must not add events or
  // re-execute the child.
  const parentEvents = await harness.workflows.getEvents(parentRunId)
  const childEvents = await harness.workflows.getEvents(childRun.runId)
  const childView = await harness.workflows.get(childRun.runId)
  assert.deepEqual(await harness.workflows.get(parentRunId), parent)
  assert.deepEqual(await harness.workflows.get(childRun.runId), childView)
  assert.deepEqual(await harness.workflows.getEvents(parentRunId), parentEvents)
  assert.deepEqual(await harness.workflows.getEvents(childRun.runId), childEvents)
  harness.runtime.recover()
  await harness.workflows.waitForIdle()
  assert.deepEqual(await harness.workflows.getEvents(parentRunId), parentEvents)
  assert.deepEqual(await harness.workflows.getEvents(childRun.runId), childEvents)
  await assert.rejects(
    harness.workflows.resume(waitId, 'again'),
    (error: unknown) => error instanceof FlowxError && error.code === 'WAIT_ALREADY_RESOLVED',
  )
  await assert.rejects(
    harness.workflows.start('child-wait', {}, { runId: childRun.runId, trigger: { type: 'workflow' } }),
    (error: unknown) => error instanceof FlowxError && error.code === 'RUN_ALREADY_EXISTS',
  )
  assert.equal(ask.calls(), 1)
  assert.equal((await harness.workflows.list({ definitionId: 'child-wait' })).length, 1)
  assert.equal((await harness.workflows.getEvents(childRun.runId)).length, childEvents.length)
  assert.equal(harness.runtime.errors.length, 0)
})

test('recovering a parent whose workflow.call step was open re-attaches to the same waiting child', async (t) => {
  const workflows = workflowDir('review-call-replay-')
  writeWorkflow(
    workflows,
    'child-wait.ts',
    `import { defineWorkflow } from '@flowx/sdk'
export default defineWorkflow({
  id: 'child-wait',
  async run(ctx) {
    return await ctx.call('ask', { question: 'continue?' })
  },
})
`,
  )
  writeWorkflow(
    workflows,
    'parent-wait.ts',
    `import { defineWorkflow } from '@flowx/sdk'
export default defineWorkflow({
  id: 'parent-wait',
  async run(ctx) {
    return await ctx.call('workflow.call', { definitionId: 'child-wait', input: {} })
  },
})
`,
  )
  const base = join(workflows, '..')
  const setup = createCoreHarness(base, { workflowDir: workflows })
  const parentRunId = 'review-parent-crashed-during-call'
  try {
    const record = setup.definitions.get('parent-wait')!
    const nodeInput = { definitionId: 'child-wait', input: {} }
    setup.store.append(parentRunId, [
      { type: 'run/created', data: { definitionId: 'parent-wait', revision: record.revision, input: null } },
      {
        type: 'step/started',
        data: {
          callIndex: 1,
          node: 'workflow.call',
          effect: 'idempotent',
          input: nodeInput,
          inputHash: sha256(canonicalJson(nodeInput)),
          attempt: 1,
        },
      },
    ])
  } finally {
    setup.cleanup()
  }

  const ask = createAskNode()
  const worker = createCoreHarness(base, {
    workflowDir: workflows,
    nodes: [ask.node],
    recover: false,
  })
  t.after(() => worker.cleanup())
  installWorkflowCall(worker)
  worker.runtime.recover()

  const childRun = await waitFor(async () => {
    const runs = await worker.workflows.list({ definitionId: 'child-wait' })
    return runs.find((run) => run.status === 'waiting')
  }, 'recovered parent to start waiting child')

  assert.equal((await worker.workflows.get(parentRunId))?.status, 'running')
  assert.deepEqual(childRun.trigger, {
    type: 'workflow',
    definitionId: 'child-wait',
    parentRunId,
    parentCallIndex: 1,
    node: 'workflow.call',
  })
  assert.deepEqual(
    (await worker.workflows.getEvents(parentRunId)).map((event) => [event.type, event.data.attempt]),
    [
      ['run/created', undefined],
      ['step/started', 1],
      ['step/started', 2],
    ],
  )
  assert.equal(ask.calls(), 1)
  assert.equal((await worker.workflows.list({ definitionId: 'child-wait' })).length, 1)

  await worker.workflows.resume(childRun.wait!.waitId, 'recovered')
  await worker.workflows.waitForIdle()

  const parent = await worker.workflows.get(parentRunId)
  const child = await worker.workflows.get(childRun.runId)
  assert.equal(parent?.status, 'completed')
  assert.deepEqual(parent?.output, {
    runId: childRun.runId,
    status: 'completed',
    output: 'recovered',
  })
  assert.equal(child?.status, 'completed')
  assert.equal(child?.output, 'recovered')
  assert.equal(ask.calls(), 1, 'the recovered workflow.call must re-attach, not rerun the child')
  assert.equal((await worker.workflows.list({ definitionId: 'child-wait' })).length, 1)
  assert.deepEqual(
    (await worker.workflows.getEvents(parentRunId)).map((event) => [event.type, event.data.attempt]),
    [
      ['run/created', undefined],
      ['step/started', 1],
      ['step/started', 2],
      ['step/completed', 2],
      ['run/completed', undefined],
    ],
  )
  assert.deepEqual(
    (await worker.workflows.getEvents(childRun.runId)).map((event) => event.type),
    ['run/created', 'step/started', 'step/waiting', 'wait/resolved', 'step/completed', 'run/completed'],
  )

  const parentEvents = await worker.workflows.getEvents(parentRunId)
  worker.runtime.recover()
  await worker.workflows.waitForIdle()
  assert.deepEqual(await worker.workflows.getEvents(parentRunId), parentEvents)
  assert.equal(ask.calls(), 1)
  assert.equal(worker.runtime.errors.length, 0)
})

test('workflow.call to a missing definition fails the parent step/run with DEFINITION_NOT_FOUND and does not create a child', async (t) => {
  const workflows = workflowDir('review-call-missing-')
  writeWorkflow(
    workflows,
    'parent-missing.ts',
    `import { defineWorkflow } from '@flowx/sdk'
export default defineWorkflow({
  id: 'parent-missing',
  async run(ctx) {
    return await ctx.call('workflow.call', { definitionId: 'ghost-child', input: { x: 1 } })
  },
})
`,
  )
  const harness = createCoreHarness(join(workflows, '..'), { workflowDir: workflows })
  t.after(() => harness.cleanup())
  installWorkflowCall(harness)

  const { runId } = await harness.workflows.start('parent-missing', {}, { trigger: { type: 'manual', source: 'test' } })
  await harness.workflows.waitForIdle()

  const parent = await harness.workflows.get(runId)
  assert.equal(parent?.status, 'failed')
  assert.equal(parent?.error?.code, 'DEFINITION_NOT_FOUND')
  assert.match(parent?.error?.message ?? '', /ghost-child/)
  const events = await harness.workflows.getEvents(runId)
  assert.deepEqual(
    events.map((event) => event.type),
    ['run/created', 'step/started', 'step/failed', 'run/failed'],
  )
  const failedStep = events.find((event) => event.type === 'step/failed')!
  assert.equal(failedStep.data.callIndex, 1)
  assert.equal(failedStep.data.node, 'workflow.call')
  assert.equal((failedStep.data.error as { code?: string }).code, 'DEFINITION_NOT_FOUND')
  assert.deepEqual(events.at(-1)?.data.error, parent?.error)
  assert.equal((await harness.workflows.list()).length, 1, 'no child run may be created')
  assert.equal((await harness.workflows.list({ definitionId: 'ghost-child' })).length, 0)
  assert.deepEqual(await harness.workflows.listWaits({ onlyOpen: true }), [])
  assert.equal(harness.runtime.errors.length, 0)
})

test('sequential workflow.call steps in one parent create distinct child runs with correct outputs', async (t) => {
  const workflows = workflowDir('review-call-multi-')
  writeWorkflow(
    workflows,
    'child-echo.ts',
    `import { defineWorkflow, z } from '@flowx/sdk'
export default defineWorkflow({
  id: 'child-echo',
  input: z.object({ text: z.string() }),
  output: z.object({ upper: z.string() }),
  async run(ctx) {
    return { upper: ctx.input.text.toUpperCase() }
  },
})
`,
  )
  writeWorkflow(
    workflows,
    'child-graph.ts',
    `import { defineGraphWorkflow } from '@flowx/sdk'
export default defineGraphWorkflow({
  id: 'child-graph',
  graph: {
    nodes: [
      { id: 'cron', type: 'trigger.schedule', config: { cron: '* * * * * *' } },
      { id: 'echo', type: 'echo', config: { text: 'graph:{{input.text}}' } },
    ],
    edges: [{ id: 'e1', from: 'cron', to: 'echo' }],
  },
})
`,
  )
  writeWorkflow(
    workflows,
    'parent-multi.ts',
    `import { defineWorkflow } from '@flowx/sdk'
export default defineWorkflow({
  id: 'parent-multi',
  async run(ctx) {
    const first = await ctx.call('workflow.call', { definitionId: 'child-echo', input: { text: 'one' } })
    const second = await ctx.call('workflow.call', { definitionId: 'child-echo', input: { text: 'one' } })
    const third = await ctx.call('workflow.call', { definitionId: 'child-graph', input: { text: 'two' } })
    return { first, second, third }
  },
})
`,
  )
  const harness = createCoreHarness(join(workflows, '..'), {
    workflowDir: workflows,
    nodes: [echoNode],
  })
  t.after(() => harness.cleanup())
  installWorkflowCall(harness)

  assert.deepEqual(harness.definitions.load(harness.definitions.get('child-graph')!).triggers, [
    { id: 'cron', type: 'schedule', config: { cron: '* * * * * *' } },
  ])

  const { runId: parentRunId } = await harness.workflows.start('parent-multi', {})
  await harness.workflows.waitForIdle()

  const parent = await harness.workflows.get(parentRunId)
  assert.equal(parent?.status, 'completed')
  assert.equal(parent?.callCount, 3)
  const output = parent?.output as {
    first: SubflowCallResult
    second: SubflowCallResult
    third: SubflowCallResult
  }
  assert.ok(output)
  assert.equal(output.first.status, 'completed')
  assert.equal(output.second.status, 'completed')
  assert.equal(output.third.status, 'completed')
  assert.deepEqual(output.first.output, { upper: 'ONE' })
  assert.deepEqual(output.second.output, { upper: 'ONE' })
  assert.deepEqual(output.third.output, { text: 'graph:two' })
  assert.notEqual(output.first.runId, output.second.runId)
  assert.notEqual(output.first.runId, output.third.runId)
  assert.notEqual(output.second.runId, output.third.runId)

  const parentEvents = await harness.workflows.getEvents(parentRunId)
  assert.deepEqual(
    parentEvents.map((event) => event.type),
    [
      'run/created',
      'step/started',
      'step/completed',
      'step/started',
      'step/completed',
      'step/started',
      'step/completed',
      'run/completed',
    ],
  )
  assert.deepEqual(
    parentEvents.filter((event) => event.type === 'step/started').map((event) => event.data.callIndex),
    [1, 2, 3],
  )
  assert.deepEqual(
    parentEvents.filter((event) => event.type === 'step/started').map((event) => event.data.node),
    ['workflow.call', 'workflow.call', 'workflow.call'],
  )

  const echoRuns = await harness.workflows.list({ definitionId: 'child-echo' })
  assert.equal(echoRuns.length, 2)
  const echoById = new Map(echoRuns.map((run) => [run.runId, run]))
  const firstChild = echoById.get(output.first.runId)
  const secondChild = echoById.get(output.second.runId)
  assert.ok(firstChild)
  assert.ok(secondChild)
  assert.deepEqual(firstChild.output, { upper: 'ONE' })
  assert.deepEqual(secondChild.output, { upper: 'ONE' })
  assert.deepEqual(firstChild.trigger, {
    type: 'workflow',
    definitionId: 'child-echo',
    parentRunId,
    parentCallIndex: 1,
    node: 'workflow.call',
  })
  assert.deepEqual(secondChild.trigger, {
    type: 'workflow',
    definitionId: 'child-echo',
    parentRunId,
    parentCallIndex: 2,
    node: 'workflow.call',
  })

  const graphRuns = await harness.workflows.list({ definitionId: 'child-graph' })
  assert.equal(graphRuns.length, 1)
  const graphChild = graphRuns[0]!
  assert.equal(graphChild.runId, output.third.runId)
  assert.equal(graphChild.status, 'completed')
  assert.deepEqual(graphChild.output, { text: 'graph:two' })
  // The child graph declares a schedule trigger, but workflow.call starts it
  // directly and only runs the step chain (trigger node is metadata only).
  assert.deepEqual(graphChild.trigger, {
    type: 'workflow',
    definitionId: 'child-graph',
    parentRunId,
    parentCallIndex: 3,
    node: 'workflow.call',
  })
  assert.deepEqual(
    (await harness.workflows.getEvents(graphChild.runId)).map((event) => event.type),
    ['run/created', 'step/started', 'step/completed', 'run/completed'],
  )
  assert.equal(harness.runtime.errors.length, 0)
})

test('workflow.call after a parent wait suspends at the wait, then resumes and replays only once', async (t) => {
  const workflows = workflowDir('review-call-after-wait-')
  writeWorkflow(
    workflows,
    'child-echo.ts',
    `import { defineWorkflow, z } from '@flowx/sdk'
export default defineWorkflow({
  id: 'child-echo',
  input: z.object({ text: z.string() }),
  output: z.object({ upper: z.string() }),
  async run(ctx) {
    return { upper: ctx.input.text.toUpperCase() }
  },
})
`,
  )
  writeWorkflow(
    workflows,
    'parent-wait-then-call.ts',
    `import { defineWorkflow, z } from '@flowx/sdk'
export default defineWorkflow({
  id: 'parent-wait-then-call',
  input: z.object({ tag: z.string() }),
  async run(ctx) {
    const answer = await ctx.call('ask', { question: 'ready ' + ctx.input.tag })
    const first = await ctx.call('workflow.call', { definitionId: 'child-echo', input: { text: answer } })
    const second = await ctx.call('workflow.call', { definitionId: 'child-echo', input: { text: answer } })
    return { answer, first, second }
  },
})
`,
  )
  const ask = createAskNode()
  const harness = createCoreHarness(join(workflows, '..'), {
    workflowDir: workflows,
    nodes: [ask.node],
  })
  t.after(() => harness.cleanup())
  installWorkflowCall(harness)

  const { runId: parentRunId } = await harness.workflows.start(
    'parent-wait-then-call',
    { tag: 'now' },
    { trigger: { type: 'manual', source: 'test' } },
  )
  await harness.workflows.waitForIdle()

  const waiting = await harness.workflows.get(parentRunId)
  assert.equal(waiting?.status, 'waiting')
  assert.deepEqual(waiting?.wait?.payload, { question: 'ready now' })
  assert.equal(waiting?.wait?.callIndex, 1)
  assert.equal(ask.calls(), 1)
  assert.deepEqual(
    (await harness.workflows.getEvents(parentRunId)).map((event) => event.type),
    ['run/created', 'step/started', 'step/waiting'],
  )
  assert.equal((await harness.workflows.list({ definitionId: 'child-echo' })).length, 0)

  await harness.workflows.resume(waiting!.wait!.waitId, 'done')
  await harness.workflows.waitForIdle()

  const parent = await harness.workflows.get(parentRunId)
  assert.equal(parent?.status, 'completed')
  assert.equal(ask.calls(), 1, 'resuming the parent wait must not re-enter the ask node')
  const output = parent?.output as {
    answer: string
    first: SubflowCallResult
    second: SubflowCallResult
  }
  assert.equal(output.answer, 'done')
  assert.deepEqual(output.first.output, { upper: 'DONE' })
  assert.deepEqual(output.second.output, { upper: 'DONE' })
  assert.notEqual(output.first.runId, output.second.runId)
  assert.equal(output.first.status, 'completed')
  assert.equal(output.second.status, 'completed')

  assert.deepEqual(
    (await harness.workflows.getEvents(parentRunId)).map((event) => event.type),
    [
      'run/created',
      'step/started',
      'step/waiting',
      'wait/resolved',
      'step/completed',
      'step/started',
      'step/completed',
      'step/started',
      'step/completed',
      'run/completed',
    ],
  )
  assert.equal(parent?.callCount, 3)
  const childRuns = await harness.workflows.list({ definitionId: 'child-echo' })
  assert.equal(childRuns.length, 2)
  const childById = new Map(childRuns.map((run) => [run.runId, run]))
  assert.deepEqual(childById.get(output.first.runId)?.trigger, {
    type: 'workflow',
    definitionId: 'child-echo',
    parentRunId,
    parentCallIndex: 2,
    node: 'workflow.call',
  })
  assert.deepEqual(childById.get(output.second.runId)?.trigger, {
    type: 'workflow',
    definitionId: 'child-echo',
    parentRunId,
    parentCallIndex: 3,
    node: 'workflow.call',
  })
  assert.deepEqual(childById.get(output.first.runId)?.output, { upper: 'DONE' })
  assert.deepEqual(childById.get(output.second.runId)?.output, { upper: 'DONE' })

  const parentEvents = await harness.workflows.getEvents(parentRunId)
  harness.runtime.recover()
  await harness.workflows.waitForIdle()
  assert.deepEqual(await harness.workflows.getEvents(parentRunId), parentEvents)
  assert.equal(ask.calls(), 1)
  assert.equal((await harness.workflows.list({ definitionId: 'child-echo' })).length, 2)
  assert.equal(harness.runtime.errors.length, 0)
})

const packInputSchema = z.object({
  name: z.string(),
  count: z.number(),
  flag: z.boolean(),
  nothing: z.null(),
  obj: z.object({ a: z.number(), b: z.object({ c: z.string() }) }),
  list: z.array(z.union([z.number(), z.string(), z.object({ k: z.boolean() })])),
  firstPrev: z.null(),
})
const packOutputSchema = packInputSchema.extend({ label: z.string() })
type PackInput = z.infer<typeof packInputSchema>
type PackOutput = z.infer<typeof packOutputSchema>

const inspectSchema = z.object({
  wholePrev: packOutputSchema,
  prevName: z.string(),
  wholeCount: z.number(),
  wholeFlag: z.boolean(),
  wholeNothing: z.null(),
  wholeList: z.array(z.union([z.number(), z.string(), z.object({ k: z.boolean() })])),
  embedded: z.string(),
  nested: z.object({
    arr: z.tuple([
      z.string(),
      z.object({ deep: z.number(), fromNode: z.string() }),
      z.array(z.boolean()),
      z.object({ keep: z.string(), pick: z.number() }),
    ]),
    inner: z.object({ keep: z.string(), pick: z.string() }),
  }),
})
type InspectPayload = z.infer<typeof inspectSchema>

const packNode: AnyNodeDefinition = {
  name: 'pack',
  effect: 'pure',
  input: packInputSchema,
  output: packOutputSchema,
  execute(input: PackInput): PackOutput {
    return { ...input, label: `packed-${input.name}` }
  },
}

const inspectNode: AnyNodeDefinition = {
  name: 'inspect',
  effect: 'pure',
  input: inspectSchema,
  output: inspectSchema,
  execute(input: InspectPayload): InspectPayload {
    return input
  },
}

test('graph templates preserve whole-placeholder types, resolve nested arrays/objects, and expose prev', async (t) => {
  const workflows = workflowDir('review-graph-templates-')
  const graph = {
    nodes: [
      {
        id: 'pack',
        type: 'pack',
        config: {
          name: '{{input.name}}',
          count: '{{input.count}}',
          flag: '{{input.flag}}',
          nothing: '{{input.nothing}}',
          obj: '{{input.obj}}',
          list: '{{input.list}}',
          firstPrev: '{{prev}}',
        },
      },
      {
        id: 'inspect',
        type: 'inspect',
        config: {
          wholePrev: '{{prev}}',
          prevName: '{{prev.name}}',
          wholeCount: '{{pack.count}}',
          wholeFlag: '{{input.flag}}',
          wholeNothing: '{{input.nothing}}',
          wholeList: '{{pack.list}}',
          embedded: 'name={{input.name}} count={{input.count}} obj={{input.obj}} none={{input.nothing}}',
          nested: {
            arr: [
              '{{input.name}}',
              { deep: '{{pack.count}}', fromNode: '{{pack.label}}' },
              ['{{input.flag}}', '{{input.flag}}'],
              { keep: 'literal', pick: '{{pack.count}}' },
            ],
            inner: { keep: 'still-literal', pick: '{{prev.label}}' },
          },
        },
      },
    ],
    edges: [{ id: 'e1', from: 'pack', to: 'inspect' }],
  }
  writeWorkflow(
    workflows,
    'template-types.ts',
    `import { defineGraphWorkflow } from '@flowx/sdk'
export default defineGraphWorkflow({
  id: 'template-types',
  graph: ${JSON.stringify(graph, null, 2)},
})
`,
  )
  const harness = createCoreHarness(join(workflows, '..'), {
    workflowDir: workflows,
    nodes: [packNode, inspectNode],
  })
  t.after(() => harness.cleanup())

  const input = {
    name: 'Ada',
    count: 3,
    flag: true,
    nothing: null,
    obj: { a: 1, b: { c: 'd' } },
    list: [1, 'two', { k: true }],
  }
  const packed: PackOutput = { ...input, firstPrev: null, label: 'packed-Ada' }
  const expected: InspectPayload = {
    wholePrev: packed,
    prevName: 'Ada',
    wholeCount: 3,
    wholeFlag: true,
    wholeNothing: null,
    wholeList: [1, 'two', { k: true }],
    embedded: 'name=Ada count=3 obj={"a":1,"b":{"c":"d"}} none=null',
    nested: {
      arr: ['Ada', { deep: 3, fromNode: 'packed-Ada' }, [true, true], { keep: 'literal', pick: 3 }],
      inner: { keep: 'still-literal', pick: 'packed-Ada' },
    },
  }

  const { runId } = await harness.workflows.start('template-types', input)
  await harness.workflows.waitForIdle()
  const view = await harness.workflows.get(runId)
  assert.equal(view?.status, 'completed', JSON.stringify(view?.error))
  assert.deepEqual(view?.output, expected)

  const events = await harness.workflows.getEvents(runId)
  assert.deepEqual(
    events.filter((event) => event.type === 'step/started').map((event) => event.data.node),
    ['pack', 'inspect'],
  )
  assert.deepEqual(
    events.find((event) => event.type === 'step/completed' && event.data.node === 'pack')?.data.output,
    packed,
  )
  assert.deepEqual(
    events.find((event) => event.type === 'step/completed' && event.data.node === 'inspect')?.data.output,
    expected,
  )
  assert.equal(harness.runtime.errors.length, 0)
})

test('an invalid cron trigger is logged while a valid schedule trigger in the same graph still fires and resyncs', async (t) => {
  const workflows = workflowDir('review-invalid-cron-')
  writeWorkflow(
    workflows,
    'mixed-cron.ts',
    `import { defineGraphWorkflow } from '@flowx/sdk'
export default defineGraphWorkflow({
  id: 'mixed-cron',
  graph: {
    nodes: [
      { id: 'broken', type: 'trigger.schedule', config: { cron: 'not a cron' } },
      { id: 'tick', type: 'trigger.schedule', config: { cron: '* * * * * *' } },
      { id: 'say', type: 'echo', config: { text: 'tick' } },
    ],
    edges: [
      { id: 'e1', from: 'broken', to: 'say' },
      { id: 'e2', from: 'tick', to: 'say' },
    ],
  },
})
`,
  )
  const harness = createCoreHarness(join(workflows, '..'), {
    workflowDir: workflows,
    nodes: [echoNode],
  })
  const originalError = console.error
  const loggedErrors: string[] = []
  console.error = (...args: unknown[]) => {
    loggedErrors.push(args.map(String).join(' '))
  }
  t.after(() => {
    harness.cleanup()
    console.error = originalError
  })

  assert.deepEqual(harness.definitions.load(harness.definitions.get('mixed-cron')!).triggers, [
    { id: 'broken', type: 'schedule', config: { cron: 'not a cron' } },
    { id: 'tick', type: 'schedule', config: { cron: '* * * * * *' } },
  ])

  installScheduleTrigger(harness)

  const first = await waitFor(async () => {
    const runs = await harness.workflows.list({ definitionId: 'mixed-cron' })
    return runs.find((run) => (run.trigger as { triggerId?: string } | undefined)?.triggerId === 'tick')
  }, 'valid schedule trigger to fire despite invalid sibling')
  const firstView = await waitFor(async () => {
    const view = await harness.workflows.get(first.runId)
    return view?.status === 'completed' ? view : undefined
  }, 'first scheduled run to complete')
  assert.deepEqual(firstView.output, { text: 'tick' })
  assert.deepEqual(firstView.trigger, {
    type: 'schedule',
    definitionId: 'mixed-cron',
    triggerId: 'tick',
  })
  assert.ok(
    loggedErrors.some((line) =>
      /invalid cron for trigger "broken" of workflow "mixed-cron"/.test(line),
    ),
    `expected invalid-cron diagnostic, got: ${loggedErrors.join(' | ')}`,
  )
  const errorsBeforeResync = loggedErrors.length

  // A definitions-changed resync tears down and recreates all jobs; the bad
  // sibling must not prevent the valid cron from being scheduled again.
  harness.ctx.emit('flowx/definitions-changed')
  const second = await waitFor(async () => {
    const runs = await harness.workflows.list({ definitionId: 'mixed-cron' })
    return runs.find(
      (run) =>
        (run.trigger as { triggerId?: string } | undefined)?.triggerId === 'tick' &&
        run.runId !== first.runId,
    )
  }, 'valid schedule trigger to fire again after resync')
  const secondView = await waitFor(async () => {
    const view = await harness.workflows.get(second.runId)
    return view?.status === 'completed' ? view : undefined
  }, 'second scheduled run to complete')
  assert.deepEqual(secondView.output, { text: 'tick' })
  assert.ok(loggedErrors.length > errorsBeforeResync, 'resync should log the invalid cron again')

  const allRuns = await harness.workflows.list({ definitionId: 'mixed-cron' })
  assert.equal(
    allRuns.filter((run) => (run.trigger as { triggerId?: string } | undefined)?.triggerId === 'broken').length,
    0,
  )
  assert.equal(harness.kernel.errors.length, 0)
  assert.equal(harness.runtime.errors.length, 0)
})
