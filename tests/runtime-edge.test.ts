import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { FlowxError, z } from '../packages/sdk/src/index.ts'
import { canonicalJson, sha256 } from '../packages/runtime/src/index.ts'
import { createCoreHarness, makeTempDir, sleep } from './helpers.ts'

function writeWorkflowFile(dir: string, file: string, source: string): string {
  const path = join(dir, file)
  writeFileSync(path, source)
  return path
}

function workflowDir(prefix: string): string {
  const dir = join(makeTempDir(prefix), 'workflows')
  mkdirSync(dir, { recursive: true })
  return dir
}

const confirmNode = {
  name: 'confirm',
  effect: 'external' as const,
  input: z.object({}),
  output: z.boolean(),
  execute(_input: unknown, exec: { suspend(payload: unknown): never }) {
    exec.suspend({})
  },
}

test('a failed call is replayed as the same error so a workflow catch branch works after resume', async (t) => {
  const workflows = workflowDir('edge-catch-')
  writeWorkflowFile(
    workflows,
    'catch-error.ts',
    `import { defineWorkflow, z } from '@flowx/sdk'
export default defineWorkflow({
  id: 'catch-error',
  output: z.object({ code: z.string(), ok: z.boolean() }),
  async run(ctx) {
    let code = 'none'
    try {
      await ctx.call('always-fail', {})
    } catch (error) {
      code = error?.code ?? error?.message ?? 'unknown'
    }
    const ok = await ctx.call('confirm', {})
    return { code, ok }
  },
})
`,
  )
  let failures = 0
  let confirms = 0
  const harness = createCoreHarness(join(workflows, '..'), {
    workflowDir: workflows,
    nodes: [
      {
        name: 'always-fail',
        effect: 'pure',
        input: z.object({}),
        output: z.object({}),
        execute() {
          failures += 1
          throw new FlowxError('BOOM', 'intentional failure')
        },
      },
      {
        ...confirmNode,
        execute(_input, exec) {
          confirms += 1
          exec.suspend({})
        },
      },
    ],
  })
  t.after(() => harness.cleanup())

  const { runId } = await harness.workflows.start('catch-error', {})
  await harness.workflows.waitForIdle()
  assert.equal((await harness.workflows.get(runId))?.status, 'waiting')
  assert.equal(failures, 1)
  assert.equal(confirms, 1)

  const before = await harness.workflows.getEvents(runId)
  assert.deepEqual(
    before.map((event) => event.type),
    ['run/created', 'step/started', 'step/failed', 'step/started', 'step/waiting'],
  )
  assert.equal(before[2]?.data.callIndex, 1)
  assert.equal((before[2]?.data.error as { code?: string }).code, 'BOOM')

  const wait = (await harness.workflows.listWaits({ onlyOpen: true }))[0]!
  await harness.workflows.resume(wait.waitId, true)
  await harness.workflows.waitForIdle()
  const view = await harness.workflows.get(runId)
  assert.equal(view?.status, 'completed')
  assert.deepEqual(view?.output, { code: 'BOOM', ok: true })
  // Replay reused the recorded failure: the node did not run a second time.
  assert.equal(failures, 1)
  assert.equal(confirms, 1)
})

test('unknown nodes and schema-invalid node inputs/outputs record step/failed with clear codes', async (t) => {
  const workflows = workflowDir('edge-validation-')
  writeWorkflowFile(
    workflows,
    'unknown.ts',
    `import { defineWorkflow } from '@flowx/sdk'
export default defineWorkflow({ id: 'unknown', async run(ctx) { return await ctx.call('ghost', {}) } })
`,
  )
  writeWorkflowFile(
    workflows,
    'bad-input.ts',
    `import { defineWorkflow } from '@flowx/sdk'
export default defineWorkflow({
  id: 'bad-input',
  async run(ctx) { return await ctx.call('strict', { n: 'nope' }) },
})
`,
  )
  writeWorkflowFile(
    workflows,
    'bad-output.ts',
    `import { defineWorkflow } from '@flowx/sdk'
export default defineWorkflow({
  id: 'bad-output-node',
  async run(ctx) { return await ctx.call('wrong-output', {}) },
})
`,
  )
  let strictCalls = 0
  let wrongOutputCalls = 0
  const harness = createCoreHarness(join(workflows, '..'), {
    workflowDir: workflows,
    nodes: [
      {
        name: 'strict',
        effect: 'pure',
        input: z.object({ n: z.number() }),
        output: z.number(),
        execute(input: { n: number }) {
          strictCalls += 1
          return input.n
        },
      },
      {
        name: 'wrong-output',
        effect: 'pure',
        input: z.object({}),
        output: z.object({ n: z.number() }),
        execute() {
          wrongOutputCalls += 1
          return { n: 'not-a-number' }
        },
      },
    ],
  })
  t.after(() => harness.cleanup())

  const unknown = await harness.workflows.start('unknown', {})
  await harness.workflows.waitForIdle()
  const unknownView = await harness.workflows.get(unknown.runId)
  assert.equal(unknownView?.status, 'failed')
  assert.equal(unknownView?.error?.code, 'NODE_NOT_FOUND')
  const unknownEvents = await harness.workflows.getEvents(unknown.runId)
  assert.deepEqual(
    unknownEvents.map((event) => event.type),
    ['run/created', 'step/failed', 'run/failed'],
  )
  assert.equal(
    (unknownEvents[1]?.data.error as { code?: string }).code,
    'NODE_NOT_FOUND',
  )

  const badInput = await harness.workflows.start('bad-input', {})
  await harness.workflows.waitForIdle()
  const badInputView = await harness.workflows.get(badInput.runId)
  assert.equal(badInputView?.status, 'failed')
  assert.equal(badInputView?.error?.code, 'SCHEMA_VALIDATION')
  assert.equal(strictCalls, 0, 'schema validation must happen before execute()')
  const badInputEvents = await harness.workflows.getEvents(badInput.runId)
  assert.deepEqual(
    badInputEvents.map((event) => event.type),
    ['run/created', 'step/failed', 'run/failed'],
  )

  const badOutput = await harness.workflows.start('bad-output-node', {})
  await harness.workflows.waitForIdle()
  const badOutputView = await harness.workflows.get(badOutput.runId)
  assert.equal(badOutputView?.status, 'failed')
  assert.equal(badOutputView?.error?.code, 'SCHEMA_VALIDATION')
  assert.equal(wrongOutputCalls, 1)
  assert.deepEqual(
    (await harness.workflows.getEvents(badOutput.runId)).map((event) => event.type),
    ['run/created', 'step/started', 'step/failed', 'run/failed'],
  )
})

test('sequential waits in one run resolve independently and listWaits tracks each status', async (t) => {
  const workflows = workflowDir('edge-multi-wait-')
  writeWorkflowFile(
    workflows,
    'two-waits.ts',
    `import { defineWorkflow, z } from '@flowx/sdk'
export default defineWorkflow({
  id: 'two-waits',
  output: z.object({ first: z.boolean(), second: z.boolean() }),
  async run(ctx) {
    const first = await ctx.call('confirm', {})
    const second = await ctx.call('confirm', {})
    return { first, second }
  },
})
`,
  )
  let calls = 0
  const harness = createCoreHarness(join(workflows, '..'), {
    workflowDir: workflows,
    nodes: [
      {
        ...confirmNode,
        execute(_input, exec) {
          calls += 1
          exec.suspend({})
        },
      },
    ],
  })
  t.after(() => harness.cleanup())

  const { runId } = await harness.workflows.start('two-waits', {})
  await harness.workflows.waitForIdle()
  assert.equal((await harness.workflows.get(runId))?.status, 'waiting')
  const firstWait = (await harness.workflows.listWaits({ onlyOpen: true }))[0]!
  assert.equal(firstWait.callIndex, 1)

  await assert.rejects(
    harness.workflows.retry(runId),
    (error: unknown) => (error as { code?: string }).code === 'INVALID_STATE',
  )

  await harness.workflows.resume(firstWait.waitId, true)
  await harness.workflows.waitForIdle()
  const viewAfterFirst = await harness.workflows.get(runId)
  assert.equal(viewAfterFirst?.status, 'waiting')
  assert.equal(viewAfterFirst?.wait?.callIndex, 2)
  assert.notEqual(viewAfterFirst?.wait?.waitId, firstWait.waitId)
  assert.equal(viewAfterFirst?.wait?.status, 'open')
  const waits = await harness.workflows.listWaits({ runId })
  assert.deepEqual(waits.map((wait) => wait.status).sort(), ['open', 'resolved'])
  assert.equal(calls, 2)

  await harness.workflows.resume(viewAfterFirst!.wait!.waitId, false)
  await harness.workflows.waitForIdle()
  const completed = await harness.workflows.get(runId)
  assert.equal(completed?.status, 'completed')
  assert.deepEqual(completed?.output, { first: true, second: false })
  assert.equal(await harness.workflows.getWait(firstWait.waitId).then((wait) => wait?.status), 'resolved')
  assert.equal((await harness.workflows.listWaits({ onlyOpen: true })).length, 0)
  await assert.rejects(
    harness.workflows.retry(runId),
    (error: unknown) => (error as { code?: string }).code === 'INVALID_STATE',
  )

  // cancel is a no-op on a terminal run and must not append anything.
  const eventCount = (await harness.workflows.getEvents(runId)).length
  await harness.workflows.cancel(runId)
  assert.equal((await harness.workflows.getEvents(runId)).length, eventCount)
  assert.equal((await harness.workflows.get(runId))?.status, 'completed')
})

test('retry requires interrupted state and an installed node; installing the node later lets retry finish', async (t) => {
  const workflows = workflowDir('edge-retry-missing-')
  writeWorkflowFile(
    workflows,
    'ext.ts',
    `import { defineWorkflow, z } from '@flowx/sdk'
export default defineWorkflow({
  id: 'ext-retry',
  input: z.object({ text: z.string() }),
  output: z.object({ text: z.string() }),
  async run(ctx) { return await ctx.call('ext', { text: ctx.input.text }) },
})
`,
  )
  const base = join(workflows, '..')
  const setup = createCoreHarness(base, { workflowDir: workflows })
  t.after(() => setup.cleanup())
  const record = setup.definitions.get('ext-retry')!
  const input = { text: 'retry-me' }
  const inputHash = sha256(canonicalJson(input))
  const runId = 'run-ext-missing-node'
  setup.store.append(runId, [
    { type: 'run/created', data: { definitionId: 'ext-retry', revision: record.revision, input } },
    {
      type: 'step/started',
      data: { callIndex: 1, node: 'ext', effect: 'external', input, inputHash, attempt: 1 },
    },
  ])

  let calls = 0
  const extNode = {
    name: 'ext',
    effect: 'external' as const,
    input: z.object({ text: z.string() }),
    output: z.object({ text: z.string() }),
    execute(nodeInput: { text: string }, exec: { attempt: number }) {
      calls += 1
      assert.equal(exec.attempt, 2)
      return { text: nodeInput.text.toUpperCase() }
    },
  }

  // Worker without the node: recovery must interrupt (not silently drop).
  const worker = createCoreHarness(base, { workflowDir: workflows })
  t.after(() => worker.cleanup())
  await worker.workflows.waitForIdle()
  const interrupted = await worker.workflows.get(runId)
  assert.equal(interrupted?.status, 'interrupted')
  assert.equal(interrupted?.error?.code, 'NODE_NOT_FOUND')
  assert.equal(calls, 0)

  // retry without the node is rejected and leaves the run interrupted.
  await assert.rejects(
    worker.workflows.retry(runId),
    (error: unknown) => (error as { code?: string }).code === 'NODE_NOT_FOUND',
  )
  assert.equal((await worker.workflows.get(runId))?.status, 'interrupted')

  // Install the node plugin later: retry now succeeds, exactly once.
  worker.ctx.plugin({
    name: 'late-ext-node',
    inject: ['nodes'],
    apply(pluginCtx) {
      pluginCtx.nodes.register(extNode)
    },
  })
  await worker.workflows.retry(runId)
  await worker.workflows.waitForIdle()
  const completed = await worker.workflows.get(runId)
  assert.equal(completed?.status, 'completed')
  assert.deepEqual(completed?.output, { text: 'RETRY-ME' })
  assert.equal(calls, 1)

  await assert.rejects(
    worker.workflows.retry(runId),
    (error: unknown) => (error as { code?: string }).code === 'INVALID_STATE',
  )
})

test('a run stays pinned to its definition revision while new runs use the newly registered revision', async (t) => {
  const workflows = workflowDir('edge-revision-')
  const source = (version: string) => `import { defineWorkflow, z } from '@flowx/sdk'
export default defineWorkflow({
  id: 'pin',
  output: z.object({ version: z.string(), ok: z.boolean() }),
  async run(ctx) {
    const ok = await ctx.call('confirm', {})
    return { version: '${version}', ok }
  },
})
`
  const path = writeWorkflowFile(workflows, 'pin.ts', source('v1'))
  let confirms = 0
  const harness = createCoreHarness(join(workflows, '..'), {
    workflowDir: workflows,
    nodes: [
      {
        ...confirmNode,
        execute(_input, exec) {
          confirms += 1
          exec.suspend({})
        },
      },
    ],
  })
  t.after(() => harness.cleanup())
  const oldRevision = harness.definitions.get('pin')!.revision

  const oldRun = await harness.workflows.start('pin', {})
  await harness.workflows.waitForIdle()
  assert.equal((await harness.workflows.get(oldRun.runId))?.status, 'waiting')

  writeFileSync(path, source('v2'))
  assert.deepEqual(harness.definitions.registerDirectory(workflows), [])
  const newRevision = harness.definitions.get('pin')!.revision
  assert.notEqual(newRevision, oldRevision)
  assert.equal(harness.definitions.get('pin', oldRevision)!.revision, oldRevision)

  const newRun = await harness.workflows.start('pin', {})
  await harness.workflows.waitForIdle()
  assert.equal((await harness.workflows.get(newRun.runId))?.revision, newRevision)
  assert.equal((await harness.workflows.get(oldRun.runId))?.revision, oldRevision)

  const oldWait = (await harness.workflows.get(oldRun.runId))!.wait!
  await harness.workflows.resume(oldWait.waitId, true)
  await harness.workflows.waitForIdle()
  assert.deepEqual((await harness.workflows.get(oldRun.runId))?.output, {
    version: 'v1',
    ok: true,
  })

  const newWait = (await harness.workflows.get(newRun.runId))!.wait!
  await harness.workflows.resume(newWait.waitId, false)
  await harness.workflows.waitForIdle()
  assert.deepEqual((await harness.workflows.get(newRun.runId))?.output, {
    version: 'v2',
    ok: false,
  })
  assert.equal(confirms, 2)
})

test('node registration is owned by the registering plugin: dispose removes the type and re-registering restores it', async (t) => {
  const workflows = workflowDir('edge-node-plugin-')
  writeWorkflowFile(
    workflows,
    'uses-temp.ts',
    `import { defineWorkflow, z } from '@flowx/sdk'
export default defineWorkflow({
  id: 'uses-temp',
  output: z.object({ text: z.string() }),
  async run(ctx) { return await ctx.call('temp.node', {}) },
})
`,
  )
  const harness = createCoreHarness(join(workflows, '..'), { workflowDir: workflows })
  t.after(() => harness.cleanup())

  const registerTemp = () =>
    harness.ctx.plugin({
      name: 'temp-node-plugin',
      inject: ['nodes'],
      apply(pluginCtx) {
        pluginCtx.nodes.register({
          name: 'temp.node',
          effect: 'pure',
          input: z.object({}),
          output: z.object({ text: z.string() }),
          execute() {
            return { text: 'temp' }
          },
        })
      },
    })

  const first = registerTemp()
  assert.equal(harness.ctx.nodes.get('temp.node')?.name, 'temp.node')
  const ok = await harness.workflows.start('uses-temp', {})
  await harness.workflows.waitForIdle()
  assert.deepEqual((await harness.workflows.get(ok.runId))?.output, { text: 'temp' })

  first.dispose()
  assert.equal(harness.ctx.nodes.get('temp.node'), undefined)
  const missing = await harness.workflows.start('uses-temp', {})
  await harness.workflows.waitForIdle()
  assert.equal((await harness.workflows.get(missing.runId))?.error?.code, 'NODE_NOT_FOUND')

  registerTemp()
  const restored = await harness.workflows.start('uses-temp', {})
  await harness.workflows.waitForIdle()
  assert.deepEqual((await harness.workflows.get(restored.runId))?.output, { text: 'temp' })
})

test('a node that catches the suspend control-flow signal still cannot fake a result', async (t) => {
  const workflows = workflowDir('edge-suspend-catch-')
  writeWorkflowFile(
    workflows,
    'sneaky.ts',
    `import { defineWorkflow, z } from '@flowx/sdk'
export default defineWorkflow({
  id: 'sneaky',
  output: z.object({ answer: z.boolean() }),
  async run(ctx) { return { answer: await ctx.call('sneaky', {}) } },
})
`,
  )
  let executions = 0
  const harness = createCoreHarness(join(workflows, '..'), {
    workflowDir: workflows,
    nodes: [
      {
        name: 'sneaky',
        effect: 'external',
        input: z.object({}),
        output: z.boolean(),
        execute(_input, exec) {
          executions += 1
          try {
            exec.suspend({ question: 'try to sneak past' })
          } catch {
            // The node should not be able to swallow the suspend signal.
          }
          return false
        },
      },
    ],
  })
  t.after(() => harness.cleanup())

  const { runId } = await harness.workflows.start('sneaky', {})
  await harness.workflows.waitForIdle()
  assert.equal((await harness.workflows.get(runId))?.status, 'waiting')
  const wait = (await harness.workflows.listWaits({ onlyOpen: true }))[0]!
  await harness.workflows.resume(wait.waitId, true)
  await harness.workflows.waitForIdle()
  assert.deepEqual((await harness.workflows.get(runId))?.output, { answer: true })
  assert.equal(executions, 1)
})

test('many overlapping runs make progress concurrently without crossing their journals', async (t) => {
  const workflows = workflowDir('edge-many-')
  writeWorkflowFile(
    workflows,
    'echo.ts',
    `import { defineWorkflow, z } from '@flowx/sdk'
export default defineWorkflow({
  id: 'echo-many',
  input: z.object({ n: z.number() }),
  output: z.object({ n: z.number() }),
  async run(ctx) {
    await ctx.call('slow-echo', { n: ctx.input.n })
    return await ctx.call('echo', { n: ctx.input.n })
  },
})
`,
  )
  const harness = createCoreHarness(join(workflows, '..'), {
    workflowDir: workflows,
    nodes: [
      {
        name: 'slow-echo',
        effect: 'pure',
        input: z.object({ n: z.number() }),
        output: z.object({ n: z.number() }),
        async execute(input) {
          await sleep(10)
          return input
        },
      },
      {
        name: 'echo',
        effect: 'pure',
        input: z.object({ n: z.number() }),
        output: z.object({ n: z.number() }),
        execute: (input) => input,
      },
    ],
  })
  t.after(() => harness.cleanup())
  const started = await Promise.all(
    [1, 2, 3, 4, 5, 6].map((n) => harness.workflows.start('echo-many', { n })),
  )
  await harness.workflows.waitForIdle()
  for (let index = 0; index < started.length; index += 1) {
    const view = await harness.workflows.get(started[index]!.runId)
    assert.equal(view?.status, 'completed')
    assert.deepEqual(view?.output, { n: index + 1 })
    const events = await harness.workflows.getEvents(started[index]!.runId)
    assert.deepEqual(events.map((event) => event.seq), events.map((_event, i) => i + 1))
    assert.ok(events.every((event) => event.runId === started[index]!.runId))
  }
  assert.equal(harness.runtime.errors.length, 0)
})
