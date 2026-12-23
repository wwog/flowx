import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { z, type NodeEffect } from '../packages/sdk/src/index.ts'
import { canonicalJson, sha256, type AnyNodeDefinition } from '../packages/runtime/src/index.ts'
import { coreFor, createCoreHarness, echoNode, makeTempDir, writeSteps } from './helpers.ts'

const runId = 'crashed'

async function recoverOpenStep(t: TestContext, recorded: NodeEffect, installed = recorded, spentRetry = false) {
  const dir = makeTempDir()
  writeSteps(dir, 'job', ['echo', { text: '{{input.text}}' }])
  const setup = createCoreHarness(dir, { workflowDir: dir })
  try {
    const revision = setup.definitions.get('job')!.revision
    const input = { text: 'go' }
    const step = {
      callIndex: 1, graph: { nodeId: 'step1' }, node: 'echo', effect: recorded,
      input, inputHash: sha256(canonicalJson(input)),
    }
    setup.store.append(runId, [
      { type: 'run/created', data: { definitionId: 'job', revision, input } },
      { type: 'step/started', data: { ...step, attempt: 1 } },
    ])
    if (spentRetry) {
      const error = { name: 'FlowxError', code: 'INTERRUPTED', kind: 'uncertain', message: 'first crash' }
      setup.store.append(runId, [
        { type: 'run/interrupted', data: { callIndex: 1, error } },
        { type: 'run/retried', data: { callIndex: 1, attempt: 1 } },
        { type: 'step/started', data: { ...step, attempt: 2 } },
      ])
    }
    assert.equal((await setup.workflows.get(runId))?.status, 'running')
  } finally {
    setup.cleanup()
  }

  const seen: { attempt: number; key: string }[] = []
  const { workflows } = coreFor(t, dir, { nodes: [{
    ...echoNode, effect: installed,
    execute({ text }, { attempt, idempotencyKey }) {
      seen.push({ attempt, key: idempotencyKey })
      return { text: text + '!' }
    },
  }] })
  await workflows.waitForIdle()
  return { workflows, seen, view: await workflows.get(runId), events: await workflows.getEvents(runId) }
}

for (const effect of ['pure', 'idempotent'] as const) {
  test(`recovery retries an open ${effect} step with attempt+1 and a stable key`, async t => {
    const { view, seen, events } = await recoverOpenStep(t, effect)
    assert.equal(view?.status, 'completed')
    assert.deepEqual(view.output, { text: 'go!' })
    assert.deepEqual(seen, [{ attempt: 2, key: runId + ':1' }])
    assert.deepEqual(events.map(e => [e.type, e.data.attempt]), [
      ['run/created', undefined], ['step/started', 1], ['step/started', 2],
      ['step/completed', 2], ['run/completed', undefined],
    ])
  })
}

test('recovery interrupts an external step until a manual retry authorizes exactly one attempt', async t => {
  const { workflows, seen, view, events } = await recoverOpenStep(t, 'external')
  assert.equal(view?.status, 'interrupted')
  assert.equal(view.error?.code, 'INTERRUPTED')
  assert.deepEqual(seen, [])
  assert.deepEqual(events.map(e => e.type), ['run/created', 'step/started', 'run/interrupted'])

  const expected = { callIndex: 1, attempt: 1 }
  await workflows.retry(runId, expected)
  await workflows.waitForIdle()
  const completed = await workflows.get(runId)
  assert.equal(completed?.status, 'completed')
  assert.deepEqual(completed.output, { text: 'go!' })
  assert.deepEqual(seen, [{ attempt: 2, key: runId + ':1' }])
  assert.ok((await workflows.getEvents(runId)).some(e => e.type === 'run/retried' && e.data.callIndex === 1))
  await assert.rejects(workflows.retry(runId, expected), { code: 'INVALID_STATE' })
})

for (const [recorded, installed] of [['pure', 'external'], ['external', 'pure']] as const) {
  test(`recovery refuses an automatic retry after ${recorded} changes to ${installed}`, async t => {
    const { view, seen, events } = await recoverOpenStep(t, recorded, installed)
    assert.equal(view?.status, 'interrupted')
    assert.deepEqual(seen, [])
    assert.equal(events.at(-1)?.type, 'run/interrupted')
  })
}

test('a spent retry authorization does not survive another crash', async t => {
  const { view, seen, events } = await recoverOpenStep(t, 'external', 'external', true)
  assert.deepEqual(seen, [])
  assert.equal(view?.status, 'interrupted')
  assert.equal(events.filter(e => e.type === 'run/interrupted').length, 2)
})

test('recovery continues a resolved wait without re-entering the node', async t => {
  const dir = makeTempDir()
  writeSteps(dir, 'job', ['confirm'])
  let calls = 0
  const confirm: AnyNodeDefinition = {
    name: 'confirm', effect: 'external', input: z.object({}), output: z.boolean(),
    execute(_input, exec) {
      calls++
      exec.suspend({})
    },
  }
  const setup = createCoreHarness(dir, { workflowDir: dir, nodes: [confirm] })
  const { runId } = await setup.workflows.start('job', {})
  await setup.workflows.waitForIdle()
  assert.equal((await setup.workflows.get(runId))?.status, 'waiting')
  const [wait] = await setup.workflows.listWaits({ onlyOpen: true })
  // Crash between persisting the resolution and scheduling the continuation.
  setup.store.append(runId, [{ type: 'wait/resolved', data: { waitId: wait!.waitId, payload: true } }])
  assert.equal((await setup.workflows.get(runId))?.status, 'running')
  setup.cleanup()

  const { workflows } = coreFor(t, dir, { nodes: [confirm] })
  await workflows.waitForIdle()
  const view = await workflows.get(runId)
  assert.equal(view?.status, 'completed')
  assert.equal(view.output, true)
  assert.equal(calls, 1)
  assert.deepEqual((await workflows.getEvents(runId)).map(e => e.type), [
    'run/created', 'step/started', 'step/waiting', 'wait/resolved', 'step/completed', 'run/completed',
  ])
})
