import test from 'node:test'
import assert from 'node:assert/strict'
import { makeTempDir, writeConfirmation, writeSteps } from './helpers.ts'
import { hostFor } from './host-helpers.ts'

test('host restart: waiting run, journal and API wait survive; resume completes it; blobs stay hydrated', async (t) => {
  const workflowDir = makeTempDir('restart-')
  writeConfirmation(workflowDir)
  writeSteps(workflowDir, 'quick', ['delay', { durationMs: 0 }])
  const first = await hostFor(t, { workflowDir })
  const starting = await first.url('/api/runs', {
    method: 'POST',
    body: { definitionId: 'confirmation', input: { question: 'across restart?' } },
  })
  assert.equal(starting.status, 200)
  const { runId } = (await starting.json()) as { runId: string }
  await first.ctx.workflows.waitForIdle()
  const before = await first.ctx.workflows.get(runId)
  assert.equal(before?.status, 'waiting')
  const waitId = before!.wait!.waitId
  const eventsBefore = (await first.json(`/api/runs/${runId}`)).events

  // Large payload integration through the real host config: flowx-blobs is
  // discovered and receives dataDir from the host.
  const blobs = first.ctx.get<{ has(id: string): boolean }>('blobs')
  assert.ok(blobs, 'the example host should have the flowx-blobs plugin enabled')
  const big = 'z'.repeat(50000)
  const bigRun = await first.url('/api/runs', {
    method: 'POST',
    body: { definitionId: 'quick', input: { name: big } },
  })
  const bigRunId = ((await bigRun.json()) as { runId: string }).runId
  await first.ctx.workflows.waitForIdle()
  const bigRawEvents = first.ctx.runStore.read(bigRunId)
  const rawCreated = bigRawEvents.find((event) => event.type === 'run/created')!
  assert.equal(typeof (rawCreated.data.input as Record<string, unknown>)['$flowxBlob'], 'string')
  const bigView = await first.ctx.workflows.get(bigRunId)
  assert.deepEqual(bigView?.output, { durationMs: 0 })
  assert.deepEqual(bigView?.input, { name: big })

  await first.stop()

  const second = await hostFor(t, { workflowDir, dataDir: first.dataDir })
  await second.ctx.workflows.waitForIdle()
  const persisted = await second.ctx.workflows.get(runId)
  assert.equal(persisted?.status, 'waiting')
  assert.deepEqual(second.ctx.workflows.activity(), { running: 0, waiting: 1, retry_wait: 0, interrupted: 0 })
  assert.deepEqual(second.ctx.workflows.running(), [])
  assert.equal(persisted?.wait?.waitId, waitId)
  const body = (await second.json(`/api/runs/${runId}`)) as { events: unknown[] }
  assert.deepEqual(body.events, eventsBefore)

  const snapshots: unknown[] = []
  second.ctx.on('flowx/activity-changed', () => snapshots.push(second.ctx.workflows.running()))
  const resumed = await second.url(`/api/waits/${waitId}/resume`, {
    method: 'POST',
    body: { payload: true },
  })
  assert.equal(resumed.status, 200)
  await second.ctx.workflows.waitForIdle()
  const after = await second.ctx.workflows.get(runId)
  assert.equal(after?.status, 'completed')
  assert.equal(second.ctx.workflows.activity().waiting, 0)
  assert.deepEqual(snapshots, [[{ runId, definitionId: 'confirmation', createdAt: before!.createdAt }], []])
  assert.equal(after?.output, true)
  const eventsAfter = await second.ctx.workflows.getEvents(runId)
  assert.ok(eventsAfter.length > eventsBefore.length)
  assert.ok(eventsAfter.some((event) => event.type === 'run/completed'))

  // The completed large-payload run from the first host is also readable
  // again with blobs hydrated.
  const bigAfter = await second.ctx.workflows.get(bigRunId)
  assert.equal((bigAfter?.input as { name: string }).name, big)
})
