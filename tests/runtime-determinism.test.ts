import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { z } from '../packages/sdk/src/index.ts'
import { canonicalJson, sha256 } from '../packages/runtime/src/index.ts'
import { createCoreHarness, makeTempDir, writeGraph, writeSteps } from './helpers.ts'

test('replay compares node name and inputHash and fails DETERMINISM_VIOLATION on a mismatch', async (t) => {
  const dir = makeTempDir('determinism-hash-')
  const workflows = join(dir, 'workflows')
  mkdirSync(workflows, { recursive: true })
  writeSteps(workflows, 'mismatch', ['echo', { text: '{{input.text}}' }])
  const setup = createCoreHarness(dir, { workflowDir: workflows })
  t.after(() => setup.cleanup())
  const record = setup.definitions.get('mismatch')!
  const runId = 'run-mismatch'
  const input = { text: 'a' }
  const wrongHash = sha256(canonicalJson({ text: 'b' }))
  setup.store.append(runId, [
    { type: 'run/created', data: { definitionId: 'mismatch', revision: record.revision, input } },
    {
      type: 'step/completed',
      data: {
        callIndex: 1,
        graph: { nodeId: 'step1' }, node: 'echo',
        attempt: 1,
        inputHash: wrongHash,
        output: { text: 'b!' },
      },
    },
  ])

  let calls = 0
  const worker = createCoreHarness(dir, {
    workflowDir: workflows,
    nodes: [
      {
        name: 'echo',
        effect: 'pure',
        input: z.object({ text: z.string() }),
        output: z.object({ text: z.string() }),
        execute() {
          calls += 1
          return { text: 'must not run' }
        },
      },
    ],
  })
  t.after(() => worker.cleanup())
  await worker.workflows.waitForIdle()
  const view = await worker.workflows.get(runId)
  assert.equal(view?.status, 'failed')
  assert.equal(view?.error?.code, 'DETERMINISM_VIOLATION')
  assert.equal(view?.error?.kind, 'internal')
  assert.equal(calls, 0)
  const last = (await worker.workflows.getEvents(runId)).at(-1)!
  assert.equal(last.type, 'run/failed')
  assert.equal(
    (last.data.error as { code?: string } | undefined)?.code,
    'DETERMINISM_VIOLATION',
  )
})

test('finishing without consuming every recorded callIndex is DETERMINISM_VIOLATION', async (t) => {
  const dir = makeTempDir('determinism-exhaust-')
  const workflows = join(dir, 'workflows')
  mkdirSync(workflows, { recursive: true })
  writeGraph(workflows, {
    id: 'noop',
    graph: {
      nodes: [
        { id: 'manual', type: 'trigger.manual' },
        { id: 'skip', type: 'flow.loop', config: { count: 0 } },
        { id: 'body', type: 'stale' },
      ],
      edges: [
        { id: 'start', from: 'manual', to: 'skip' },
        { id: 'e', from: 'skip', fromPort: 'body', to: 'body' },
        { id: 'back', from: 'body', to: 'skip' },
      ],
    },
  })
  const setup = createCoreHarness(dir, { workflowDir: workflows })
  t.after(() => setup.cleanup())
  const record = setup.definitions.get('noop')!
  const runId = 'run-noop-with-stale-journal'
  setup.store.append(runId, [
    { type: 'run/created', data: { definitionId: 'noop', revision: record.revision, input: {} } },
    {
      type: 'step/completed',
      data: {
        callIndex: 1,
        graph: { nodeId: 'body' }, node: 'stale',
        attempt: 1,
        inputHash: sha256(canonicalJson({})),
        output: true,
      },
    },
  ])

  const worker = createCoreHarness(dir, { workflowDir: workflows })
  t.after(() => worker.cleanup())
  await worker.workflows.waitForIdle()
  const view = await worker.workflows.get(runId)
  assert.equal(view?.status, 'failed')
  assert.equal(view?.error?.code, 'DETERMINISM_VIOLATION')
  const events = await worker.workflows.getEvents(runId)
  assert.equal(events.at(-1)?.type, 'run/failed')
  assert.ok(events.every((event) => event.type !== 'run/completed'))
})

test('changing a call name on replay is a determinism violation', async (t) => {
  const dir = makeTempDir('determinism-name-')
  const workflows = join(dir, 'workflows')
  mkdirSync(workflows, { recursive: true })
  writeSteps(workflows, 'name-mismatch', ['right', { text: '{{input.text}}' }])
  const setup = createCoreHarness(dir, { workflowDir: workflows })
  t.after(() => setup.cleanup())
  const record = setup.definitions.get('name-mismatch')!
  const runId = 'run-name-mismatch'
  const input = { text: 'a' }
  const inputHash = sha256(canonicalJson(input))
  setup.store.append(runId, [
    { type: 'run/created', data: { definitionId: 'name-mismatch', revision: record.revision, input } },
    {
      type: 'step/completed',
      data: { callIndex: 1, graph: { nodeId: 'step1' }, node: 'wrong', attempt: 1, inputHash, output: { text: 'a' } },
    },
  ])
  const worker = createCoreHarness(dir, { workflowDir: workflows })
  t.after(() => worker.cleanup())
  await worker.workflows.waitForIdle()
  assert.equal((await worker.workflows.get(runId))?.error?.code, 'DETERMINISM_VIOLATION')
})

test('replay rejects a different iteration even with the same node, input and call index', async t => {
  const dir = makeTempDir()
  writeGraph(dir, { id: 'batch', graph: {
    nodes: [
      { id: 'start', type: 'trigger.manual' },
      { id: 'twice', type: 'flow.loop', config: { count: 2 } },
      { id: 'work', type: 'echo' },
    ],
    edges: [
      { id: 'start', from: 'start', to: 'twice' },
      { id: 'body', from: 'twice', fromPort: 'body', to: 'work' },
      { id: 'back', from: 'work', to: 'twice' },
    ],
  } })
  const h = createCoreHarness(dir, { workflowDir: dir, recover: false })
  t.after(() => h.cleanup())
  const revision = h.definitions.get('batch')!.revision
  h.store.append('mismatch', [
    { type: 'run/created', data: { definitionId: 'batch', revision, input: null } },
    { type: 'step/completed', data: {
      callIndex: 1, node: 'echo', attempt: 1, inputHash: sha256(canonicalJson({})), output: true,
      graph: { nodeId: 'work', loops: [{ nodeId: 'twice', kind: 'loop', index: 1, total: 2 }] },
    } },
  ])
  h.runtime.recover()
  await h.workflows.waitForIdle()
  assert.equal((await h.workflows.get('mismatch'))?.error?.code, 'DETERMINISM_VIOLATION')
  assert.deepEqual(h.store.read('mismatch').map(e => e.type), ['run/created', 'step/completed', 'run/failed'])
})
