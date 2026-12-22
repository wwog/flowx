import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { FlowxError, z } from '../packages/sdk/src/index.ts'
import { canonicalJson, sha256 } from '../packages/runtime/src/index.ts'
import { createCoreHarness, makeTempDir, sleep, writeSteps } from './helpers.ts'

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

test('unknown nodes and schema-invalid node inputs/outputs record step/failed with clear codes', async (t) => {
  const workflows = workflowDir('edge-validation-')
  writeSteps(workflows, 'unknown', ['ghost'])
  writeSteps(workflows, 'bad-input', ['strict', { n: 'nope' }])
  writeSteps(workflows, 'bad-output-node', ['wrong-output'])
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

test('replay reuses a recorded failure and never starts its downstream step', async (t) => {
  const workflows = workflowDir('edge-replay-failed-')
  writeSteps(workflows, 'failed', ['first'], ['second'], ['unreachable'])
  const harness = createCoreHarness(join(workflows, '..'), { workflowDir: workflows, recover: false })
  t.after(() => harness.cleanup())
  const { revision } = harness.definitions.get('failed')!
  const runId = 'crash-after-step-failed'
  const inputHash = sha256(canonicalJson({}))
  const error = { name: 'FlowxError', code: 'EXTERNAL_FAILED', kind: 'permanent', message: 'recorded failure' }
  harness.store.append(runId, [
    { type: 'run/created', data: { definitionId: 'failed', revision, input: {} } },
    { type: 'step/completed', data: { callIndex: 1, graph: { nodeId: 'step1' }, node: 'first', attempt: 1, inputHash, output: true } },
    { type: 'step/failed', data: { callIndex: 2, graph: { nodeId: 'step2' }, node: 'second', attempt: 1, inputHash, error } },
  ])
  harness.runtime.recover()
  await harness.workflows.waitForIdle()
  assert.deepEqual((await harness.workflows.get(runId))?.error, error)
  assert.deepEqual(harness.store.read(runId).map((event) => event.type), [
    'run/created', 'step/completed', 'step/failed', 'run/failed',
  ])
})

test('sequential waits in one run resolve independently and listWaits tracks each status', async (t) => {
  const workflows = workflowDir('edge-multi-wait-')
  writeSteps(workflows, 'two-waits', ['confirm'], ['confirm'])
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
    harness.workflows.retry(runId, { callIndex: 1, attempt: 1 }),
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
  assert.equal(completed?.output, false)
  assert.deepEqual((await harness.workflows.getEvents(runId))
    .filter((event) => event.type === 'step/completed').map((event) => event.data.output), [true, false])
  assert.equal(await harness.workflows.getWait(firstWait.waitId).then((wait) => wait?.status), 'resolved')
  assert.equal((await harness.workflows.listWaits({ onlyOpen: true })).length, 0)
  await assert.rejects(
    harness.workflows.retry(runId, { callIndex: 1, attempt: 1 }),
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
  writeSteps(workflows, 'ext-retry', ['ext', { text: '{{input.text}}' }])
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
      data: { callIndex: 1, graph: { nodeId: 'step1' }, node: 'ext', effect: 'external', input, inputHash, attempt: 1 },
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
    worker.workflows.retry(runId, { callIndex: 1, attempt: 1 }),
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
  await worker.workflows.retry(runId, { callIndex: 1, attempt: 1 })
  await worker.workflows.waitForIdle()
  const completed = await worker.workflows.get(runId)
  assert.equal(completed?.status, 'completed')
  assert.deepEqual(completed?.output, { text: 'RETRY-ME' })
  assert.equal(calls, 1)

  await assert.rejects(
    worker.workflows.retry(runId, { callIndex: 1, attempt: 1 }),
    (error: unknown) => (error as { code?: string }).code === 'INVALID_STATE',
  )
})

test('a run stays pinned to its definition revision while new runs use the newly registered revision', async (t) => {
  const workflows = workflowDir('edge-revision-')
  const writeVersion = (version: string) => writeSteps(workflows, 'pin',
    ['confirm'], ['result', { version, ok: '{{prev}}' }])
  writeVersion('v1')
  let confirms = 0
  const harness = createCoreHarness(join(workflows, '..'), {
    workflowDir: workflows,
    nodes: [
      {
        name: 'result',
        effect: 'pure',
        input: z.object({ version: z.string(), ok: z.boolean() }),
        output: z.object({ version: z.string(), ok: z.boolean() }),
        execute: (input) => input,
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
  const oldRevision = harness.definitions.get('pin')!.revision

  const oldRun = await harness.workflows.start('pin', {})
  await harness.workflows.waitForIdle()
  assert.equal((await harness.workflows.get(oldRun.runId))?.status, 'waiting')

  writeVersion('v2')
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
  writeSteps(workflows, 'uses-temp', ['temp.node'])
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
  writeSteps(workflows, 'sneaky', ['sneaky'])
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
  assert.equal((await harness.workflows.get(runId))?.output, true)
  assert.equal(executions, 1)
})

test('many overlapping runs make progress concurrently without crossing their journals', async (t) => {
  const workflows = workflowDir('edge-many-')
  writeSteps(workflows, 'echo-many', ['slow-echo', { n: '{{input.n}}' }], ['echo', { n: '{{input.n}}' }])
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
