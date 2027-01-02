import test from 'node:test'
import assert from 'node:assert/strict'
import { z } from '@flowx/sdk'
import { canonicalJson, sha256 } from '../packages/runtime/src/index.ts'
import { expectFields, expectLength } from './assertions.ts'
import { coreFor, makeTempDir, writeGraph, writeSteps } from './helpers.ts'

test('a thousand iterations read one journal per drive, including replay after a wait', async t => {
  const dir = makeTempDir()
  writeGraph(dir, { id: 'long', graph: {
    nodes: [
      { id: 'start', type: 'trigger.manual' },
      { id: 'each', type: 'flow.loop', config: { count: 1000 } },
      { id: 'work', type: 'work', config: { n: '{{loop.index}}' } },
      { id: 'done', type: 'wait' },
    ],
    edges: [
      { id: 'a', from: 'start', to: 'each' },
      { id: 'b', from: 'each', fromPort: 'body', to: 'work' },
      { id: 'c', from: 'work', to: 'each' },
      { id: 'd', from: 'each', fromPort: 'done', to: 'done' },
    ],
  } })
  let calls = 0
  const h = coreFor(t, dir, { nodes: [
    { name: 'work', effect: 'pure', input: z.object({ n: z.number() }), output: z.number(),
      execute({ n }) { calls++; return n } },
    { name: 'wait', effect: 'external', input: z.object({}), output: z.boolean(),
      execute(_, exec) { exec.suspend('ok?') } },
  ] })
  const reads = t.mock.method(h.store, 'read')
  const { runId } = await h.workflows.start('long', null, { trigger: { type: 'manual', privateData: 'not for listings' } })
  await h.workflows.waitForIdle()
  assert.equal(calls, 1000)
  assert.equal(reads.mock.callCount(), 1)
  const [summary] = await h.workflows.listSummaries({ definitionId: 'long' })
  assert.equal(summary?.callCount, 1001)
  assert.equal(summary?.status, 'waiting')
  assert.deepEqual(summary?.trigger, { type: 'manual' })
  assert.deepEqual(await h.workflows.listSummaries({ status: 'running' }), [])
  assert.equal(reads.mock.callCount(), 1)
  const [wait] = await h.workflows.listWaits({ onlyOpen: true })
  assert.equal(h.store.findWaitRun!(wait!.waitId), runId)
  await h.workflows.resume(wait!.waitId, true)
  await h.workflows.waitForIdle()
  assert.equal(calls, 1000)
  assert.ok(reads.mock.callCount() <= 5)
  const result = (await h.workflows.get(runId))!
  expectFields(result, { output: true, callCount: 1001 })
  reads.mock.resetCalls()
  h.runtime.recover()
  assert.deepEqual(await h.workflows.listWaits({ onlyOpen: true }), [])
  assert.equal(await h.workflows.getWait('missing'), undefined)
  assert.equal(reads.mock.callCount(), 0)
})

for (const indexed of [true, false]) test(`SQLite rejects stale step completions and reconciles activity (indexed: ${indexed})`, async t => {
  const dir = makeTempDir()
  writeSteps(dir, 'run', ['work'])
  const h = coreFor(t, dir, { nodes: [{
    name: 'work', effect: 'pure', input: z.object({}), output: z.boolean(),
    execute(_, exec) {
      h.store.append(exec.runId, [{ type: 'run/cancelled', data: {} }])
      return true
    },
  }] })
  if (!indexed) Object.assign(h.store, { appendIfSeq: undefined, listSummaries: undefined })
  const counts: number[] = []
  h.ctx.on('flowx/activity-changed', () => counts.push(h.workflows.activity().running))
  const { runId } = await h.workflows.start('run')
  await h.workflows.waitForIdle()
  assert.deepEqual(h.store.read(runId).map(e => e.type), ['run/created', 'step/started', 'run/cancelled'])
  if (indexed) assert.equal(h.store.appendIfSeq!(runId, 2, { type: 'run/completed', data: {} }), undefined)
  assert.equal((await h.workflows.get(runId))?.status, 'cancelled')
  assert.deepEqual(h.workflows.running(), [])
  assert.deepEqual(counts, [1, 0])
  expectLength(h.runtime.errors, 0)
})

test('the optional indexes can be omitted by a store without changing replay or conditional writes', async t => {
  const dir = makeTempDir()
  writeSteps(dir, 'run', ['work'], ['work'])
  const h = coreFor(t, dir, { nodes: [{
    name: 'work', effect: 'pure', input: z.object({}), output: z.boolean(), execute() { return true },
  }] })
  Object.assign(h.store, { appendIfSeq: undefined, findWaitRun: undefined, listSummaries: undefined })
  h.store.append('index-free', [
    { type: 'run/created', data: { definitionId: 'run', revision: h.definitions.get('run')!.revision, input: null } },
    { type: 'step/completed', data: { graph: { nodeId: 'step1' }, node: 'work', callIndex: 1, attempt: 1, inputHash: sha256(canonicalJson({})), output: true } },
  ])
  h.runtime.recover()
  await h.workflows.waitForIdle()
  const [run] = await h.workflows.listSummaries()
  assert.equal(run?.status, 'completed')
  assert.equal(run?.callCount, 2)
  assert.equal(h.store.read('index-free').filter(e => e.type === 'step/started').length, 1)
})
