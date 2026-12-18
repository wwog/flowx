import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { FlowxError, z } from '../packages/sdk/src/index.ts'
import { canonicalJson, sha256 } from '../packages/runtime/src/index.ts'
import { apply as applyWorkflowCall } from '../packages/workflow-call/src/index.ts'
import { createCoreHarness, makeTempDir, sleep } from './helpers.ts'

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
  writeFileSync(
    join(workflows, 'child-echo.ts'),
    `import { defineWorkflow, z } from '@flowx/sdk'
export default defineWorkflow({
  id: 'child-echo',
  triggers: [{ id: 'every-sec', type: 'schedule', config: { cron: '* * * * * *' } }],
  input: z.object({ text: z.string() }),
  output: z.object({ upper: z.string() }),
  async run(ctx) {
    return { upper: ctx.input.text.toUpperCase() }
  },
})
`,
  )
  writeFileSync(
    join(workflows, 'parent-call.ts'),
    `import { defineWorkflow, z } from '@flowx/sdk'
export default defineWorkflow({
  id: 'parent-call',
  input: z.object({ text: z.string() }),
  async run(ctx) {
    return await ctx.call('workflow.call', { definitionId: 'child-echo', input: { text: ctx.input.text } })
  },
})
`,
  )
  writeFileSync(
    join(workflows, 'child-wait.ts'),
    `import { defineWorkflow } from '@flowx/sdk'
export default defineWorkflow({
  id: 'child-wait',
  async run(ctx) { return await ctx.call('ask', { question: 'continue?' }) },
})
`,
  )
  writeFileSync(
    join(workflows, 'parent-wait.ts'),
    `import { defineWorkflow } from '@flowx/sdk'
export default defineWorkflow({
  id: 'parent-wait',
  async run(ctx) { return await ctx.call('workflow.call', { definitionId: 'child-wait', input: {} }) },
})
`,
  )
  writeFileSync(
    join(workflows, 'child-fail.ts'),
    `import { defineWorkflow } from '@flowx/sdk'
export default defineWorkflow({
  id: 'child-fail',
  async run(ctx) { return await ctx.call('boom', {}) },
})
`,
  )
  writeFileSync(
    join(workflows, 'parent-fail.ts'),
    `import { defineWorkflow } from '@flowx/sdk'
export default defineWorkflow({
  id: 'parent-fail',
  async run(ctx) { return await ctx.call('workflow.call', { definitionId: 'child-fail', input: {} }) },
})
`,
  )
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
  let harness = createCoreHarness(join(workflows, '..'), { workflowDir: workflows, nodes: [askNode, boomNode] })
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
        node: 'workflow.call',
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
    nodes: [askNode, boomNode],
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
    nodes: [askNode, boomNode],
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
    nodes: [askNode, boomNode],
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
    nodes: [askNode, boomNode],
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
