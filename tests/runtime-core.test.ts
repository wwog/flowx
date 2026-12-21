import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { FlowxError, z } from '../packages/sdk/src/index.ts'
import { createCoreHarness, makeTempDir, writeSteps } from './helpers.ts'

test('executes a workflow, validates its output, and replays completed calls from the journal', async (t) => {
  const dir = makeTempDir('core-echo-')
  const workflows = join(dir, 'workflows')
  mkdirSync(workflows, { recursive: true })
  writeSteps(workflows, 'echo', ['echo', { text: '{{input.text}}' }], ['echo', { text: '{{prev.text}}' }])

  let calls = 0
  const harness = createCoreHarness(dir, {
    workflowDir: workflows,
    nodes: [
      {
        name: 'echo',
        effect: 'pure',
        input: z.object({ text: z.string() }),
        output: z.object({ text: z.string() }),
        execute(input) {
          calls += 1
          return { text: `${input.text}!` }
        },
      },
    ],
  })
  t.after(() => harness.cleanup())

  const { runId } = await harness.workflows.start('echo', { text: 'hi' })
  await harness.workflows.waitForIdle()
  const view = await harness.workflows.get(runId)
  assert.equal(view?.status, 'completed')
  assert.deepEqual(view?.output, { text: 'hi!!' })
  assert.equal(calls, 2)

  const events = await harness.workflows.getEvents(runId)
  assert.deepEqual(
    events.map((event) => event.type),
    [
      'run/created',
      'step/started',
      'step/completed',
      'step/started',
      'step/completed',
      'run/completed',
    ],
  )
  assert.equal(events[1]!.data.callIndex, 1)
  assert.equal(events[3]!.data.callIndex, 2)
  assert.equal(events[1]!.data.effect, 'pure')
  assert.match(String(events[1]!.data.inputHash), /^[0-9a-f]{64}$/)

  // A second run of the same definition is independent.
  const second = await harness.workflows.start('echo', { text: 'yo' })
  await harness.workflows.waitForIdle()
  assert.equal(
    ((await harness.workflows.get(second.runId))?.output as { text?: string } | undefined)?.text,
    'yo!!',
  )
  assert.equal(calls, 4)

  // A fresh kernel replays a finished run without executing any node.
  const secondHarness = createCoreHarness(dir, {
    workflowDir: workflows,
    nodes: [
      {
        name: 'echo',
        effect: 'pure',
        input: z.object({ text: z.string() }),
        output: z.object({ text: z.string() }),
        execute() {
          throw new Error('must not execute for a terminal run')
        },
      },
    ],
  })
  t.after(() => secondHarness.cleanup())
  await secondHarness.workflows.waitForIdle()
  assert.equal((await secondHarness.workflows.get(runId))?.status, 'completed')
  assert.equal(secondHarness.runtime.errors.length, 0)
})

test('canvas steps wait for the previous node to settle and stop on errors', async (t) => {
  const dir = makeTempDir('core-serial-')
  writeSteps(dir, 'serial', ['first'], ['fail'], ['unreachable'])
  let signalStart!: () => void
  let release!: () => void
  const started = new Promise<void>((resolve) => { signalStart = resolve })
  const blocked = new Promise<void>((resolve) => { release = resolve })
  const harness = createCoreHarness(dir, {
    workflowDir: dir,
    nodes: [
      {
        name: 'first',
        effect: 'pure',
        input: z.object({}),
        output: z.boolean(),
        async execute() {
          signalStart()
          await blocked
          return true
        },
      },
      {
        name: 'fail',
        effect: 'pure',
        input: z.object({}),
        output: z.boolean(),
        execute() { throw new FlowxError('STEP_ERROR', 'stop here') },
      },
    ],
  })
  t.after(() => harness.cleanup())
  const { runId } = await harness.workflows.start('serial')
  await started
  const events = () => harness.store.read(runId).map((event) => event.type)
  assert.deepEqual(events(), ['run/created', 'step/started'])
  release()
  await harness.workflows.waitForIdle()
  assert.deepEqual(events(), [
    'run/created', 'step/started', 'step/completed', 'step/started', 'step/failed', 'run/failed',
  ])
  assert.equal((await harness.workflows.get(runId))?.error?.code, 'STEP_ERROR')
})

test('rejects non-JSON workflow input without creating a run', async (t) => {
  const dir = makeTempDir('core-input-')
  const workflows = join(dir, 'workflows')
  mkdirSync(workflows, { recursive: true })
  writeSteps(workflows, 'typed', ['echo'])
  const harness = createCoreHarness(dir, { workflowDir: workflows })
  t.after(() => harness.cleanup())

  await assert.rejects(
    harness.workflows.start('typed', { n: 1n }),
    (error: unknown) => (error as { code?: string }).code === 'SCHEMA_VALIDATION',
  )
  assert.deepEqual(await harness.workflows.list(), [])
})

test('wait/resume: validation, one-time use, no execute re-entry, and JSON Schema snapshot', async (t) => {
  const dir = makeTempDir('core-wait-')
  const workflows = join(dir, 'workflows')
  mkdirSync(workflows, { recursive: true })
  writeSteps(workflows, 'confirm', ['confirm', { q: '{{input.q}}' }])
  let executions = 0
  const harness = createCoreHarness(dir, {
    workflowDir: workflows,
    nodes: [
      {
        name: 'confirm',
        effect: 'external',
        input: z.object({ q: z.string() }),
        output: z.boolean(),
        execute(input, exec) {
          executions += 1
          exec.suspend({ q: input.q })
        },
      },
    ],
  })
  t.after(() => harness.cleanup())

  const { runId } = await harness.workflows.start('confirm', { q: 'sure?' })
  await harness.workflows.waitForIdle()
  assert.equal((await harness.workflows.get(runId))?.status, 'waiting')
  assert.equal(executions, 1)

  const waits = await harness.workflows.listWaits({ onlyOpen: true })
  assert.equal(waits.length, 1)
  const wait = waits[0]!
  assert.equal(wait.status, 'open')
  assert.equal(wait.callIndex, 1)
  assert.equal(wait.node, 'confirm')
  assert.deepEqual(wait.payload, { q: 'sure?' })
  assert.deepEqual(wait.responseSchema, {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    type: 'boolean',
  })

  await assert.rejects(
    harness.workflows.resume(wait.waitId, 'not-a-boolean'),
    (error: unknown) => (error as { code?: string }).code === 'SCHEMA_VALIDATION',
  )
  assert.equal((await harness.workflows.get(runId))?.status, 'waiting')

  const results = await Promise.allSettled([
    harness.workflows.resume(wait.waitId, true),
    harness.workflows.resume(wait.waitId, false),
  ])
  assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1)
  assert.equal(results.filter((result) => result.status === 'rejected').length, 1)
  await harness.workflows.waitForIdle()

  const view = await harness.workflows.get(runId)
  assert.equal(view?.status, 'completed')
  assert.equal(view?.output, true)
  assert.equal(executions, 1, 'resume must not run the node execute() again')

  const events = await harness.workflows.getEvents(runId)
  assert.deepEqual(
    events.map((event) => event.type),
    [
      'run/created',
      'step/started',
      'step/waiting',
      'wait/resolved',
      'step/completed',
      'run/completed',
    ],
  )
  await assert.rejects(
    harness.workflows.resume(wait.waitId, false),
    (error: unknown) => (error as { code?: string }).code === 'WAIT_ALREADY_RESOLVED',
  )
})

test('cancelling a waiting run invalidates its wait', async (t) => {
  const dir = makeTempDir('core-cancel-wait-')
  const workflows = join(dir, 'workflows')
  mkdirSync(workflows, { recursive: true })
  writeSteps(workflows, 'confirm', ['confirm'])
  const harness = createCoreHarness(dir, {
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
  t.after(() => harness.cleanup())

  const { runId } = await harness.workflows.start('confirm', {})
  await harness.workflows.waitForIdle()
  const wait = (await harness.workflows.listWaits({ onlyOpen: true }))[0]!
  await harness.workflows.cancel(runId, 'never mind')
  assert.equal((await harness.workflows.get(runId))?.status, 'cancelled')
  assert.deepEqual(await harness.workflows.listWaits({ onlyOpen: true }), [])
  await assert.rejects(
    harness.workflows.resume(wait.waitId, true),
    (error: unknown) => (error as { code?: string }).code === 'INVALID_STATE',
  )
  const events = await harness.workflows.getEvents(runId)
  assert.equal(events.at(-1)?.type, 'run/cancelled')
  assert.equal(events.at(-1)?.data.reason, 'never mind')
})

test('cancel while a node is executing is terminal, aborts the signal, and discards late results', async (t) => {
  const dir = makeTempDir('core-cancel-run-')
  const workflows = join(dir, 'workflows')
  mkdirSync(workflows, { recursive: true })
  writeSteps(workflows, 'hang', ['hang'])
  let startedResolve!: () => void
  const nodeStarted = new Promise<void>((resolve) => {
    startedResolve = resolve
  })
  let aborted = false
  const harness = createCoreHarness(dir, {
    workflowDir: workflows,
    nodes: [
      {
        name: 'hang',
        effect: 'external',
        input: z.object({}),
        output: z.boolean(),
        execute(_input, exec) {
          startedResolve()
          return new Promise<boolean>((_resolve, reject) => {
            exec.signal.addEventListener('abort', () => {
              aborted = true
              reject(new FlowxError('ABORTED', 'aborted by test'))
            })
          })
        },
      },
    ],
  })
  t.after(() => harness.cleanup())

  const { runId } = await harness.workflows.start('hang', {})
  await nodeStarted
  await harness.workflows.cancel(runId, 'stop now')
  assert.equal((await harness.workflows.get(runId))?.status, 'cancelled')
  await harness.workflows.waitForIdle()
  assert.equal(aborted, true)
  const events = await harness.workflows.getEvents(runId)
  assert.deepEqual(
    events.map((event) => event.type),
    ['run/created', 'step/started', 'run/cancelled'],
  )
})
