import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from '../packages/sdk/src/index.ts'
import { canonicalJson, sha256 } from '../packages/runtime/src/index.ts'
import { createCoreHarness, makeTempDir } from './helpers.ts'

function setupWorkflows(prefix: string, name: string, source: string) {
  const dir = makeTempDir(prefix)
  const workflows = join(dir, 'workflows')
  mkdirSync(workflows, { recursive: true })
  writeFileSync(join(workflows, name), source)
  return { dir, workflows }
}

const flakyNode = (seen: Array<{ attempt: number; key: string }>) => ({
  name: 'flaky',
  effect: 'pure' as const,
  input: z.object({ text: z.string() }),
  output: z.object({ text: z.string() }),
  execute(input: { text: string }, exec: { attempt: number; idempotencyKey: string }) {
    seen.push({ attempt: exec.attempt, key: exec.idempotencyKey })
    return { text: `${input.text}!` }
  },
})

test('crash recovery auto-retries an open pure step with attempt+1 and a stable idempotencyKey', async (t) => {
  const { dir, workflows } = setupWorkflows(
    'recovery-pure-',
    'crash-pure.ts',
    `import { defineWorkflow, z } from '@flowx/sdk'
export default defineWorkflow({
  id: 'crash-pure',
  input: z.object({ text: z.string() }),
  output: z.object({ text: z.string() }),
  async run(ctx) {
    const value = await ctx.call('flaky', { text: ctx.input.text })
    return { text: value.text }
  },
})
`,
  )

  const setup = createCoreHarness(dir, { workflowDir: workflows })
  t.after(() => setup.cleanup())
  const record = setup.definitions.get('crash-pure')
  assert.ok(record)

  const input = { text: 'go' }
  const inputHash = sha256(canonicalJson(input))
  const runId = 'run-crash-pure'
  setup.store.append(runId, [
    { type: 'run/created', data: { definitionId: 'crash-pure', revision: record.revision, input } },
    {
      type: 'step/started',
      data: { callIndex: 1, node: 'flaky', effect: 'pure', input, inputHash, attempt: 1 },
    },
  ])
  assert.equal((await setup.workflows.get(runId))?.status, 'running')

  const seen: Array<{ attempt: number; key: string }> = []
  const worker = createCoreHarness(dir, {
    workflowDir: workflows,
    nodes: [flakyNode(seen)],
  })
  t.after(() => worker.cleanup())
  await worker.workflows.waitForIdle()

  const view = await worker.workflows.get(runId)
  assert.equal(view?.status, 'completed')
  assert.deepEqual(view?.output, { text: 'go!' })
  assert.deepEqual(seen, [{ attempt: 2, key: `${runId}:1` }])
  const events = await worker.workflows.getEvents(runId)
  assert.deepEqual(
    events.map((event) => [event.type, event.data.attempt]),
    [
      ['run/created', undefined],
      ['step/started', 1],
      ['step/started', 2],
      ['step/completed', 2],
      ['run/completed', undefined],
    ],
  )
})

test('an open external step becomes interrupted on recovery; retry authorizes exactly one new attempt', async (t) => {
  const { dir, workflows } = setupWorkflows(
    'recovery-external-',
    'crash-ext.ts',
    `import { defineWorkflow, z } from '@flowx/sdk'
export default defineWorkflow({
  id: 'crash-ext',
  input: z.object({ text: z.string() }),
  async run(ctx) {
    const value = await ctx.call('ext', { text: ctx.input.text })
    return { ok: value.ok }
  },
})
`,
  )
  const setup = createCoreHarness(dir, { workflowDir: workflows })
  t.after(() => setup.cleanup())
  const record = setup.definitions.get('crash-ext')!
  const input = { text: 'x' }
  const inputHash = sha256(canonicalJson(input))
  const runId = 'run-crash-ext'
  setup.store.append(runId, [
    { type: 'run/created', data: { definitionId: 'crash-ext', revision: record.revision, input } },
    {
      type: 'step/started',
      data: { callIndex: 1, node: 'ext', effect: 'external', input, inputHash, attempt: 1 },
    },
  ])

  const seen: number[] = []
  const node = {
    name: 'ext',
    effect: 'external' as const,
    input: z.object({ text: z.string() }),
    output: z.object({ ok: z.boolean() }),
    execute(_input: { text: string }, exec: { attempt: number }) {
      seen.push(exec.attempt)
      return { ok: true }
    },
  }
  const worker = createCoreHarness(dir, { workflowDir: workflows, nodes: [node] })
  t.after(() => worker.cleanup())
  await worker.workflows.waitForIdle()

  let view = await worker.workflows.get(runId)
  assert.equal(view?.status, 'interrupted')
  assert.equal(view?.error?.code, 'INTERRUPTED')
  assert.deepEqual(seen, [], 'external nodes must not be retried automatically')
  assert.deepEqual(
    (await worker.workflows.getEvents(runId)).map((event) => event.type),
    ['run/created', 'step/started', 'run/interrupted'],
  )

  await worker.workflows.retry(runId)
  await worker.workflows.waitForIdle()
  view = await worker.workflows.get(runId)
  assert.equal(view?.status, 'completed')
  assert.deepEqual(view?.output, { ok: true })
  assert.deepEqual(seen, [2])
  assert.ok(
    (await worker.workflows.getEvents(runId)).some(
      (event) => event.type === 'run/retried' && event.data.callIndex === 1,
    ),
  )

  await assert.rejects(
    worker.workflows.retry(runId),
    (error: unknown) => (error as { code?: string }).code === 'INVALID_STATE',
  )
})

test('auto-retry requires both the recorded effect and the current node effect to be safe', async (t) => {
  const { dir, workflows } = setupWorkflows(
    'recovery-effect-change-',
    'effect-change.ts',
    `import { defineWorkflow, z } from '@flowx/sdk'
export default defineWorkflow({
  id: 'effect-change',
  input: z.object({ text: z.string() }),
  async run(ctx) { return await ctx.call('changed', { text: ctx.input.text }) },
})
`,
  )
  const setup = createCoreHarness(dir, { workflowDir: workflows })
  t.after(() => setup.cleanup())
  const record = setup.definitions.get('effect-change')!
  const input = { text: 'x' }
  const inputHash = sha256(canonicalJson(input))
  const runId = 'run-effect-change'
  setup.store.append(runId, [
    { type: 'run/created', data: { definitionId: 'effect-change', revision: record.revision, input } },
    {
      type: 'step/started',
      data: { callIndex: 1, node: 'changed', effect: 'pure', input, inputHash, attempt: 1 },
    },
  ])

  let calls = 0
  const worker = createCoreHarness(dir, {
    workflowDir: workflows,
    nodes: [
      {
        name: 'changed',
        effect: 'external',
        input: z.object({ text: z.string() }),
        output: z.object({ text: z.string() }),
        execute(input: { text: string }) {
          calls += 1
          return { text: input.text }
        },
      },
    ],
  })
  t.after(() => worker.cleanup())
  await worker.workflows.waitForIdle()
  const view = await worker.workflows.get(runId)
  assert.equal(view?.status, 'interrupted')
  assert.equal(calls, 0)
  assert.equal((await worker.workflows.getEvents(runId)).at(-1)?.type, 'run/interrupted')
})

test('a spent retry authorization does not auto-retry a second crash of an external step', async (t) => {
  const { dir, workflows } = setupWorkflows(
    'recovery-auth-spent-',
    'auth-spent.ts',
    `import { defineWorkflow, z } from '@flowx/sdk'
export default defineWorkflow({
  id: 'auth-spent',
  input: z.object({ text: z.string() }),
  async run(ctx) { return await ctx.call('ext', { text: ctx.input.text }) },
})
`,
  )
  const setup = createCoreHarness(dir, { workflowDir: workflows })
  t.after(() => setup.cleanup())
  const record = setup.definitions.get('auth-spent')!
  const input = { text: 'x' }
  const inputHash = sha256(canonicalJson(input))
  const runId = 'run-auth-spent'
  setup.store.append(runId, [
    { type: 'run/created', data: { definitionId: 'auth-spent', revision: record.revision, input } },
    {
      type: 'step/started',
      data: { callIndex: 1, node: 'ext', effect: 'external', input, inputHash, attempt: 1 },
    },
    { type: 'run/interrupted', data: { callIndex: 1, error: { name: 'FlowxError', code: 'INTERRUPTED', message: 'first crash' } } },
    { type: 'run/retried', data: { callIndex: 1 } },
    {
      type: 'step/started',
      data: { callIndex: 1, node: 'ext', effect: 'external', input, inputHash, attempt: 2 },
    },
  ])

  let calls = 0
  const worker = createCoreHarness(dir, {
    workflowDir: workflows,
    nodes: [
      {
        name: 'ext',
        effect: 'external',
        input: z.object({ text: z.string() }),
        output: z.boolean(),
        execute() {
          calls += 1
          return true
        },
      },
    ],
  })
  t.after(() => worker.cleanup())
  await worker.workflows.waitForIdle()
  assert.equal(calls, 0)
  assert.equal((await worker.workflows.get(runId))?.status, 'interrupted')
  assert.equal(
    (await worker.workflows.getEvents(runId)).filter((event) => event.type === 'run/interrupted').length,
    2,
  )
})

test('a wait resolved before the crash is continued on recovery without re-running the node', async (t) => {
  const { dir, workflows } = setupWorkflows(
    'recovery-resolved-wait-',
    'wait-recover.ts',
    `import { defineWorkflow, z } from '@flowx/sdk'
export default defineWorkflow({
  id: 'wait-recover',
  async run(ctx) {
    const ok = await ctx.call('confirm', {})
    return { ok }
  },
})
`,
  )
  const setup = createCoreHarness(dir, {
    workflowDir: workflows,
    nodes: [
      {
        name: 'confirm',
        effect: 'external',
        input: z.object({}),
        output: z.boolean(),
        execute(_input, exec) {
          exec.suspend({})
        },
      },
    ],
  })
  t.after(() => setup.cleanup())
  const { runId } = await setup.workflows.start('wait-recover', {})
  await setup.workflows.waitForIdle()
  assert.equal((await setup.workflows.get(runId))?.status, 'waiting')
  const wait = (await setup.workflows.listWaits({ onlyOpen: true }))[0]!

  // Simulate crash after wait/resolved was written but before the continuation drive.
  setup.store.append(runId, [
    { type: 'wait/resolved', data: { waitId: wait.waitId, payload: true } },
  ])
  assert.equal((await setup.workflows.get(runId))?.status, 'running')

  let workerExecutions = 0
  const worker = createCoreHarness(dir, {
    workflowDir: workflows,
    nodes: [
      {
        name: 'confirm',
        effect: 'external',
        input: z.object({}),
        output: z.boolean(),
        execute(_input, exec) {
          workerExecutions += 1
          exec.suspend({})
        },
      },
    ],
  })
  t.after(() => worker.cleanup())
  await worker.workflows.waitForIdle()
  const view = await worker.workflows.get(runId)
  assert.equal(view?.status, 'completed')
  assert.deepEqual(view?.output, { ok: true })
  assert.equal(workerExecutions, 0)
  assert.deepEqual(
    (await worker.workflows.getEvents(runId)).map((event) => event.type),
    [
      'run/created',
      'step/started',
      'step/waiting',
      'wait/resolved',
      'step/completed',
      'run/completed',
    ],
  )
})
