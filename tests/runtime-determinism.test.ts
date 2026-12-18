import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from '../packages/sdk/src/index.ts'
import { canonicalJson, sha256 } from '../packages/runtime/src/index.ts'
import { createCoreHarness, makeTempDir } from './helpers.ts'

test('replay compares node name and inputHash and fails DETERMINISM_VIOLATION on a mismatch', async (t) => {
  const dir = makeTempDir('determinism-hash-')
  const workflows = join(dir, 'workflows')
  mkdirSync(workflows, { recursive: true })
  writeFileSync(
    join(workflows, 'wf.ts'),
    `import { defineWorkflow, z } from '@flowx/sdk'
export default defineWorkflow({
  id: 'mismatch',
  input: z.object({ text: z.string() }),
  async run(ctx) {
    return await ctx.call('echo', { text: ctx.input.text })
  },
})
`,
  )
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
        node: 'echo',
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
  writeFileSync(
    join(workflows, 'noop.ts'),
    `import { defineWorkflow, z } from '@flowx/sdk'
export default defineWorkflow({
  id: 'noop',
  input: z.object({}),
  async run() { return { ok: true } },
})
`,
  )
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
        node: 'stale',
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
  writeFileSync(
    join(workflows, 'name.ts'),
    `import { defineWorkflow, z } from '@flowx/sdk'
export default defineWorkflow({
  id: 'name-mismatch',
  input: z.object({ text: z.string() }),
  async run(ctx) { return await ctx.call('right', { text: ctx.input.text }) },
})
`,
  )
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
      data: { callIndex: 1, node: 'wrong', attempt: 1, inputHash, output: { text: 'a' } },
    },
  ])
  const worker = createCoreHarness(dir, { workflowDir: workflows })
  t.after(() => worker.cleanup())
  await worker.workflows.waitForIdle()
  assert.equal((await worker.workflows.get(runId))?.error?.code, 'DETERMINISM_VIOLATION')
})
