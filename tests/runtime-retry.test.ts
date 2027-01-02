import test from 'node:test'
import assert from 'node:assert/strict'
import { FlowxError, defineGraphWorkflow, z, type ErrorKind, type NodeEffect, type NodeExecutionContext } from '@flowx/sdk'
import { canonicalJson, sha256 } from '../packages/runtime/src/index.ts'
import { expectLength } from './assertions.ts'
import {
  coreFor, createCoreHarness, makeTempDir, runToIdle, sleep, type CoreHarness, writeGraph, writeSteps,
} from './helpers.ts'

function fixture(effect: NodeEffect, execute: (exec: NodeExecutionContext) => string) {
  return {
    name: 'probe', effect, input: z.object({}), output: z.string(),
    execute(_: unknown, exec: NodeExecutionContext) { return execute(exec) },
  }
}

async function settled(h: CoreHarness, runId: string) {
  const start = Date.now()
  for (;;) {
    await h.workflows.waitForIdle()
    const run = await h.workflows.get(runId)
    if (run?.status !== 'retry_wait') return run!
    if (Date.now() - start > 3000) throw new Error('retry timer did not fire')
    await sleep(5)
  }
}

test('a transient failure retries only that item, keeps the call key and resumes its pinned graph after restart', async t => {
  const dir = makeTempDir()
  writeGraph(dir, { id: 'iterate', graph: {
    nodes: [
      { id: 'manual', type: 'trigger.manual' },
      { id: 'each', type: 'flow.foreach', config: { items: ['a', 'b', 'c'] } },
      { id: 'work', type: 'probe', retry: { initialDelayMs: 10 }, config: { item: '{{loop.item}}' } },
    ],
    edges: [
      { id: 'a', from: 'manual', to: 'each' }, { id: 'b', from: 'each', fromPort: 'body', to: 'work' },
      { id: 'c', from: 'work', to: 'each' },
    ],
  } })
  const keys: string[] = []
  const nodes = [{
    name: 'probe', effect: 'idempotent' as const, input: z.strictObject({ item: z.string() }), output: z.string(),
    execute({ item }: { item: string }, exec: NodeExecutionContext) {
      keys.push(exec.idempotencyKey + '/' + exec.attempt)
      if (item === 'b' && exec.attempt === 1) {
        throw new FlowxError('LIMIT', 'slow down', { kind: 'transient', retryAfterMs: 120 })
      }
      return item
    },
  }]
  const first = createCoreHarness(dir, { nodes })
  const paused = await runToIdle(first.workflows, 'iterate')
  const { runId } = paused
  assert.equal(paused.status, 'retry_wait')
  assert.equal(paused.error?.retryAfterMs, 120)
  assert.equal(first.store.recentRuns!(1)[0]!.status, 'retry_wait')
  assert.equal(first.workflows.canChangePlugins!(), false)
  await assert.rejects(first.workflows.retry(runId, { callIndex: 1, attempt: 1 }), { code: 'INVALID_STATE' })
  first.cleanup()
  writeSteps(dir, 'iterate', ['missing'])
  const h = coreFor(t, dir, { nodes })
  h.runtime.recover()
  assert.equal((await h.workflows.get(runId))!.retryAt, paused.retryAt)
  const view = await settled(h, runId)
  assert.equal(view.revision, paused.revision)
  assert.deepEqual(view.output, { count: 3, results: ['a', 'b', 'c'] })
  assert.deepEqual(keys, ['1/1', '2/1', '2/2', '3/1'].map(k => runId + ':' + k))
  const events = h.store.read(runId)
  const wake = events.filter(e => e.type === 'run/retrying')
  expectLength(wake, 1)
  assert.ok(Date.parse(wake[0]!.ts) >= Date.parse(paused.retryAt!))
  assert.equal(events.some(e => e.type === 'step/failed'), false)
  expectLength(h.runtime.errors, 0)
})

test('backoff doubles, exhausts at maxAttempts and never retries an exhausted run', async t => {
  const dir = makeTempDir()
  const graph = { nodes: [{ id: 'p', type: 'probe', retry: { initialDelayMs: 20, maxAttempts: 3 } }], edges: [] }
  writeGraph(dir, { id: 'exhaust', graph })
  for (const retry of [{ maxAttempts: 0 }, { maxAttempts: 21 }, { backoff: 0 }, { initialDelayMs: -1 }, { typo: 1 }]) {
    assert.throws(() => defineGraphWorkflow({ id: 'bad', graph: {
      nodes: [{ id: 'p', type: 'probe', retry }], edges: [],
    } }), { code: 'INVALID_GRAPH' })
  }
  const h = coreFor(t, dir, { nodes: [
    fixture('pure', () => { throw new FlowxError('OFFLINE', 'down', { kind: 'transient' }) }),
  ] })
  const { runId } = await h.workflows.start('exhaust')
  const view = await settled(h, runId)
  assert.equal(view.status, 'failed')
  assert.equal(view.error?.kind, 'transient')
  const events = h.store.read(runId)
  const planned = events.filter(e => e.type === 'run/retry-scheduled')
  expectLength(planned, 2)
  for (const [i, event] of planned.entries()) {
    const start = events.find(e => e.type === 'step/started' && e.data.attempt === i + 1)!
    assert.ok(Date.parse(String(event.data.retryAt)) >= Date.parse(start.ts) + 20 * (i + 1))
  }
  assert.deepEqual(events.filter(e => e.type === 'step/started').map(e => e.data.attempt), [1, 2, 3])
  assert.deepEqual(events.slice(-2).map(e => e.type), ['step/failed', 'run/failed'])
  await assert.rejects(h.workflows.retry(runId, { callIndex: 1, attempt: 1 }), { code: 'INVALID_STATE' })
})

test('permanent, business, internal, cancellation and ambiguous errors have distinct terminal or manual paths', async () => {
  const cases: [ErrorKind, NodeEffect, string][] = [
    ['permanent', 'pure', 'failed'], ['business', 'idempotent', 'failed'], ['internal', 'external', 'failed'],
    ['cancelled', 'pure', 'cancelled'], ['uncertain', 'idempotent', 'interrupted'],
    ['transient', 'external', 'interrupted'], ['uncertain', 'external', 'interrupted'],
  ]
  for (const [kind, effect, expected] of cases) {
    const dir = makeTempDir()
    writeSteps(dir, 'run', ['probe'])
    let calls = 0
    const h = createCoreHarness(dir, { nodes: [fixture(effect, () => {
      if (++calls === 1) throw new FlowxError('ERROR', 'stop', { kind })
      return 'ok'
    })] })
    try {
      const { runId } = await h.workflows.start('run')
      await h.workflows.waitForIdle()
      h.runtime.recover()
      const run = (await h.workflows.get(runId))!
      assert.equal(run.status, expected)
      assert.equal(calls, 1)
      if (expected === 'cancelled') continue
      assert.equal(run.error?.kind, kind)
      if (expected !== 'interrupted') continue
      assert.equal(run.interruption!.canConfirm, effect === 'external')
      if (effect !== 'external') await assert.rejects(h.workflows.confirm(runId, 1, 1, 'ok'), { code: 'INVALID_STATE' })
      await h.workflows.retry(runId, (await h.workflows.get(runId))!.interruption!)
      assert.equal((await settled(h, runId)).output, 'ok')
      assert.equal(calls, 2)
    } finally { h.cleanup() }
  }
})

test('an external effect installed during backoff requires manual authorization, and cancellation clears the timer', async t => {
  const dir = makeTempDir()
  writeSteps(dir, 'job', ['probe'])
  const first = createCoreHarness(dir, { nodes: [
    fixture('pure', () => { throw new FlowxError('NET', 'down', { kind: 'transient' }) }),
  ] })
  const { runId } = await first.workflows.start('job')
  await first.workflows.waitForIdle()
  const cancelled = await first.workflows.start('job')
  await first.workflows.waitForIdle()
  await first.workflows.cancel(cancelled.runId)
  first.cleanup()
  let calls = 0
  const h = coreFor(t, dir, { nodes: [
    fixture('external', () => { calls++; return 'ok' }),
  ] })
  assert.equal((await settled(h, runId)).status, 'interrupted')
  assert.equal(calls, 0)
  assert.equal((await h.workflows.get(cancelled.runId))?.status, 'cancelled')
  await h.workflows.retry(runId, (await h.workflows.get(runId))!.interruption!)
  assert.equal((await settled(h, runId)).status, 'completed')
  assert.equal(calls, 1)
})

test('unconfirmed external actions can be resolved once without repeating them, including stale attempts', async t => {
  const dir = makeTempDir()
  writeSteps(dir, 'job', ['probe'], ['next', { value: '{{prev}}' }])
  let calls = 0
  const h = coreFor(t, dir, { nodes: [
    fixture('external', () => { calls++; throw new FlowxError('TIMEOUT', '?', { kind: 'uncertain' }) }),
    { name: 'next', effect: 'pure', input: z.unknown(), output: z.unknown(), execute: x => x },
  ] })
  const w = h.workflows
  const { runId } = await w.start('job')
  await w.waitForIdle()
  const first = (await w.get(runId))!.interruption!
  await w.retry(runId, first)
  await w.waitForIdle()
  await assert.rejects(w.retry(runId, first), { code: 'INVALID_STATE' })
  await assert.rejects(w.confirm(runId, 1, 1, 'old'), { code: 'INVALID_STATE' })
  await assert.rejects(w.confirm(runId, 1, 2, 42), { code: 'SCHEMA_VALIDATION' })
  assert.equal((await w.get(runId))!.status, 'interrupted')
  const outcomes = await Promise.allSettled([w.confirm(runId, 1, 2, 'done'), w.confirm(runId, 1, 2, 'duplicate')])
  assert.deepEqual(outcomes.map(r => r.status), ['fulfilled', 'rejected'])
  await w.waitForIdle()
  assert.deepEqual((await w.get(runId))!.output, { value: 'done' })
  assert.equal(calls, 2)
  expectLength(h.store.read(runId).filter(e => e.data.confirmed), 1)
})

test('a synchronous step-start listener can cancel before external execution', async t => {
  const dir = makeTempDir()
  writeSteps(dir, 'stop', ['probe'])
  let entered = false
  const h = coreFor(t, dir, { nodes: [fixture('external', () => {
    entered = true
    return 'bad'
  })] })
  h.ctx.on('flowx/run-event', ({ runId, event }) => {
    if (event.type === 'step/started') void h.workflows.cancel(runId)
  })
  const { runId } = await h.workflows.start('stop')
  await h.workflows.waitForIdle()
  assert.equal(entered, false)
  assert.deepEqual(h.store.read(runId).map(e => e.type), ['run/created', 'step/started', 'run/cancelled'])
})

test('recovery respects the automatic attempt limit for repeated process crashes', async t => {
  const dir = makeTempDir()
  writeSteps(dir, 'job', ['probe'])
  const h = coreFor(t, dir, { nodes: [fixture('pure', () => 'manual')] })
  const runId = 'crashed'
  h.store.append(runId, [
    { type: 'run/created', data: { definitionId: 'job', revision: h.definitions.get('job')!.revision, input: null } },
    { type: 'step/started', data: { attempt: 3, graph: { nodeId: 'step1' }, node: 'probe', effect: 'pure', callIndex: 1, inputHash: sha256(canonicalJson({})) } },
  ])
  h.runtime.recover()
  await h.workflows.waitForIdle()
  assert.equal((await h.workflows.get(runId))!.error?.code, 'RETRY_LIMIT')
  await h.workflows.retry(runId, (await h.workflows.get(runId))!.interruption!)
  assert.equal((await settled(h, runId)).output, 'manual')
})

test('completed calls retain the original graphContext mode across plugin changes', async t => {
  const dir = makeTempDir()
  writeSteps(dir, 'pinned', ['probe'], ['ask'])
  const h = createCoreHarness(dir, { nodes: [
    fixture('pure', () => 'once'),
    { name: 'ask', effect: 'external', input: z.object({}), output: z.boolean(), execute(_, exec) { exec.suspend('ok?') } },
  ] })
  const { runId } = await h.workflows.start('pinned')
  await h.workflows.waitForIdle()
  const waitId = (await h.workflows.get(runId))!.wait!.waitId
  h.cleanup()
  const next = coreFor(t, dir, { nodes: [
    { ...fixture('pure', () => assert.fail('completed calls never re-enter')), graphContext: true },
  ] })
  await next.workflows.resume(waitId, true)
  assert.equal((await settled(next, runId)).output, true)
})

test('manual retry survives a crash before dispatch and cannot authorize the next external call', async t => {
  const dir = makeTempDir()
  writeSteps(dir, 'two', ['probe'], ['probe'])
  const calls: [number, number][] = []
  const guarded: boolean[] = []
  const start = () => createCoreHarness(dir, { nodes: [fixture('external', exec => {
    calls.push([exec.callIndex, exec.attempt])
    guarded.push(!!exec.guardCommands)
    if (exec.attempt === 1) throw new FlowxError('TIMEOUT', 'verify result', { kind: 'uncertain' })
    return 'ok'
  })] })
  const h = start()
  const w = h.workflows
  const { runId } = await w.start('two')
  const first = (await settled(h, runId)).interruption!
  // Stop just after authorization commits. The next driver must consume that exact decision once.
  const off = h.ctx.on('flowx/run-event', ({ event }) => {
    if (event.type === 'run/retried') h.runtime.shutdown()
  })
  await w.retry(runId, first, { guardCommands: true })
  off()
  assert.deepEqual(h.store.read(runId).at(-1)!.data, { callIndex: 1, attempt: 1, guardCommands: true })
  h.cleanup()
  const next = start()
  t.after(() => next.cleanup())
  const second = (await settled(next, runId)).interruption!
  assert.equal(second.callIndex, 2)
  await assert.rejects(next.workflows.retry(runId, first), { code: 'INVALID_STATE' })
  assert.deepEqual(calls, [[1, 1], [1, 2], [2, 1]])
  await next.workflows.retry(runId, second)
  assert.equal((await settled(next, runId)).status, 'completed')
  assert.deepEqual(guarded, [false, true, true, true])
})

test('a live retry uses its committed deadline without reading the journal again', async t => {
  const dir = makeTempDir()
  writeGraph(dir, { id: 'job', graph: {
    nodes: [{ id: 'probe', type: 'probe', retry: { initialDelayMs: 10 } }], edges: [],
  } })
  const h = coreFor(t, dir, { nodes: [fixture('pure', exec => {
    if (exec.attempt === 1) throw new FlowxError('NET', 'offline', { kind: 'transient' })
    return 'done'
  })] })
  const reads = t.mock.method(h.store, 'read')
  h.ctx.on('flowx/run-event', ({ event }) => {
    if (event.type === 'run/retry-scheduled') event.data.retryAt = 'changed by a listener'
  })
  const { runId } = await h.workflows.start('job')
  await h.workflows.waitForIdle()
  assert.equal(reads.mock.callCount(), 1)
  assert.equal((await settled(h, runId)).output, 'done')
  assert.deepEqual(h.runtime.errors, [])
})
