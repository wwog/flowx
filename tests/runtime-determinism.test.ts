import test from 'node:test'
import assert from 'node:assert/strict'
import { canonicalJson, sha256 } from '../packages/runtime/src/index.ts'
import { coreFor, echoNode, makeTempDir, writeGraph, writeSteps } from './helpers.ts'

const input = { text: 'a' }
const wrongIteration = { nodeId: 'work', loops: [{ nodeId: 'repeat', kind: 'loop', index: 1, total: 2 }] }

for (const { reason, count, change } of [
  { reason: 'different input', change: { inputHash: sha256(canonicalJson({ text: 'b' })) } },
  { reason: 'different node type', change: { node: 'wrong' } },
  { reason: 'different graph location', change: { graph: { nodeId: 'other' } } },
  { reason: 'missing earlier call', change: { callIndex: 2 } },
  { reason: 'unconsumed call in a skipped loop', count: 0, change: { graph: { nodeId: 'work' } } },
  { reason: 'different loop iteration', count: 2, change: { graph: wrongIteration } },
]) {
  test(`replay rejects ${reason} before executing more steps`, async t => {
    const dir = makeTempDir()
    if (count === undefined) {
      writeSteps(dir, 'job', ['echo', { text: '{{input.text}}' }])
    } else {
      writeGraph(dir, { id: 'job', graph: {
        nodes: [
          { id: 'start', type: 'trigger.manual' },
          { id: 'repeat', type: 'flow.loop', config: { count } },
          { id: 'work', type: 'echo', config: input },
        ],
        edges: [
          { id: 'start', from: 'start', to: 'repeat' },
          { id: 'body', from: 'repeat', fromPort: 'body', to: 'work' },
          { id: 'back', from: 'work', to: 'repeat' },
        ],
      } })
    }
    const execute = t.mock.fn(echoNode.execute)
    const h = coreFor(t, dir, { recover: false, nodes: [{ ...echoNode, execute }] })
    const revision = h.definitions.get('job')!.revision
    h.store.append('mismatch', [
      { type: 'run/created', data: { definitionId: 'job', revision, input } },
      { type: 'step/completed', data: {
        callIndex: 1, node: 'echo', graph: { nodeId: 'step1' }, attempt: 1,
        inputHash: sha256(canonicalJson(input)), output: input, ...change,
      } },
    ])
    h.runtime.recover()
    await h.workflows.waitForIdle()
    const view = await h.workflows.get('mismatch')
    assert.equal(view?.status, 'failed')
    assert.equal(view.error?.code, 'DETERMINISM_VIOLATION')
    assert.equal(view.error.kind, 'internal')
    assert.equal(execute.mock.callCount(), 0)
    const events = h.store.read('mismatch')
    assert.deepEqual(events.map(e => e.type), ['run/created', 'step/completed', 'run/failed'])
    assert.deepEqual(events.at(-1)!.data.error, view.error)
  })
}
