import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { FlowxError, z } from '../packages/sdk/src/index.ts'
import { createCoreHarness, coreFor, echoNode, makeTempDir, writeSteps } from './helpers.ts'

test('executes a workflow, validates its output, and replays completed calls from the journal', async (t) => {
  const dir = makeTempDir('core-echo-')
  writeSteps(dir, 'echo', ['echo', { text: '{{input.text}}' }], ['echo', { text: '{{prev.text}}' }])

  const execute = t.mock.fn(({ text }: { text: string }) => ({ text: text + '!' }))
  const nodes = [{ ...echoNode, execute }]
  const harness = createCoreHarness(dir, { workflowDir: dir, nodes })

  const { runId } = await harness.workflows.start('echo', { text: 'hi' })
  await harness.workflows.waitForIdle()
  const view = await harness.workflows.get(runId)
  assert.equal(view?.status, 'completed')
  assert.deepEqual(view?.output, { text: 'hi!!' })
  assert.equal(execute.mock.callCount(), 2)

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
  assert.deepEqual((await harness.workflows.get(second.runId))?.output, { text: 'yo!!' })
  assert.equal(execute.mock.callCount(), 4)
  harness.cleanup()

  const next = coreFor(t, dir, { nodes })
  await next.workflows.waitForIdle()
  assert.equal((await next.workflows.get(runId))?.status, 'completed')
  assert.equal(execute.mock.callCount(), 4)
  assert.equal(next.runtime.errors.length, 0)
})

test('canvas steps wait for the previous node to settle and stop on errors', async (t) => {
  const dir = makeTempDir('core-serial-')
  writeSteps(dir, 'serial', ['first'], ['fail'], ['unreachable'])
  const { promise: started, resolve: signalStart } = Promise.withResolvers<void>()
  const { promise: blocked, resolve: release } = Promise.withResolvers<void>()
  const harness = coreFor(t, dir, {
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

test('invalid input and trigger metadata cannot create a journal or masquerade as blob references', async t => {
  const dir = makeTempDir()
  writeSteps(dir, 'typed', ['echo'])
  const h = coreFor(t, dir)
  const invalid = [{ n: 1n }, new Array(1), [1, , 3], { $flowxBlob: 'a'.repeat(64), $flowxBlobBytes: 8 }]
  for (const value of invalid) {
    await assert.rejects(h.workflows.start('typed', value), { code: 'SCHEMA_VALIDATION' })
    await assert.rejects(h.workflows.start('typed', null, { trigger: value }), { code: 'SCHEMA_VALIDATION' })
  }
  assert.deepEqual(h.store.listRunIds(), [])
})

function confirmation(t: TestContext) {
  const dir = makeTempDir()
  writeSteps(dir, 'confirm', ['confirm', { q: '{{input.q}}' }])
  let executions = 0
  const harness = coreFor(t, dir, { nodes: [{
    name: 'confirm', effect: 'external', input: z.object({ q: z.string() }), output: z.boolean(),
    execute(input, exec) {
      executions++
      exec.suspend({ q: input.q })
    },
  }] })
  return { ...harness, executions: () => executions }
}

test('wait/resume: validation, one-time use, no execute re-entry, and JSON Schema snapshot', async (t) => {
  const harness = confirmation(t)
  const { runId } = await harness.workflows.start('confirm', { q: 'sure?' })
  await harness.workflows.waitForIdle()
  assert.equal((await harness.workflows.get(runId))?.status, 'waiting')
  assert.equal(harness.executions(), 1)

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

  await assert.rejects(harness.workflows.resume(wait.waitId, 'not-a-boolean'), { code: 'SCHEMA_VALIDATION' })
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
  assert.equal(harness.executions(), 1, 'resume must not run the node execute() again')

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
  await assert.rejects(harness.workflows.resume(wait.waitId, false), { code: 'WAIT_ALREADY_RESOLVED' })
})

test('cancelling a waiting run invalidates its wait', async (t) => {
  const harness = confirmation(t)
  const { runId } = await harness.workflows.start('confirm', { q: 'cancel?' })
  await harness.workflows.waitForIdle()
  const wait = (await harness.workflows.listWaits({ onlyOpen: true }))[0]!
  await harness.workflows.cancel(runId, 'never mind')
  assert.equal((await harness.workflows.get(runId))?.status, 'cancelled')
  assert.deepEqual(await harness.workflows.listWaits({ onlyOpen: true }), [])
  await assert.rejects(harness.workflows.resume(wait.waitId, true), { code: 'INVALID_STATE' })
  const events = await harness.workflows.getEvents(runId)
  assert.equal(events.at(-1)?.type, 'run/cancelled')
  assert.equal(events.at(-1)?.data.reason, 'never mind')
})

test('cancel while a node is executing is terminal, aborts the signal, and discards late results', async (t) => {
  const dir = makeTempDir('core-cancel-run-')
  writeSteps(dir, 'hang', ['hang'])
  const { promise: nodeStarted, resolve: startedResolve } = Promise.withResolvers<void>()
  let aborted = false
  const harness = coreFor(t, dir, {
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
