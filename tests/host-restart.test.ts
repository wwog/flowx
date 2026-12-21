import test from 'node:test'
import assert from 'node:assert/strict'
import { makeTempDir, writeConfirmation, writeSteps } from './helpers.ts'
import { startExampleHost } from './host-helpers.ts'

test('host restart: waiting run, journal and API wait survive; resume completes it; blobs stay hydrated', async (t) => {
  const workflowDir = makeTempDir('restart-')
  writeConfirmation(workflowDir)
  writeSteps(workflowDir, 'quick', ['delay', { durationMs: 0 }])
  const first = await startExampleHost({ workflowDir })
  let second: Awaited<ReturnType<typeof startExampleHost>> | undefined
  t.after(async () => {
    await second?.host.stop()
  })

  const starting = await first.url('/api/runs', {
    method: 'POST',
    body: { definitionId: 'confirmation', input: { question: 'across restart?' } },
  })
  assert.equal(starting.status, 200)
  const { runId } = (await starting.json()) as { runId: string }
  await first.host.ctx.workflows.waitForIdle()
  const before = await first.host.ctx.workflows.get(runId)
  assert.equal(before?.status, 'waiting')
  const waitId = before!.wait!.waitId
  const eventsBefore = await first.url(`/api/runs/${runId}`).then(
    async (response) => ((await response.json()) as { events: unknown[] }).events.length,
  )

  // Large payload integration through the real host config: flowx-blobs is
  // discovered and receives dataDir from the host.
  const blobs = first.host.ctx.get<{ has(id: string): boolean }>('blobs')
  assert.ok(blobs, 'the example host should have the flowx-blobs plugin enabled')
  const big = 'z'.repeat(50000)
  const bigRun = await first.url('/api/runs', {
    method: 'POST',
    body: { definitionId: 'quick', input: { name: big } },
  })
  const bigRunId = ((await bigRun.json()) as { runId: string }).runId
  await first.host.ctx.workflows.waitForIdle()
  const bigRawEvents = first.host.ctx.runStore.read(bigRunId)
  const rawCreated = bigRawEvents.find((event) => event.type === 'run/created')!
  assert.equal(typeof (rawCreated.data.input as Record<string, unknown>)['$flowxBlob'], 'string')
  const bigView = await first.host.ctx.workflows.get(bigRunId)
  assert.deepEqual(bigView?.output, { durationMs: 0 })
  assert.deepEqual(bigView?.input, { name: big })

  await first.host.stop()

  second = await startExampleHost({ workflowDir, dataDir: first.dataDir })
  await second.host.ctx.workflows.waitForIdle()
  const persisted = await second.host.ctx.workflows.get(runId)
  assert.equal(persisted?.status, 'waiting')
  assert.equal(persisted?.wait?.waitId, waitId)
  const detail = await second.url(`/api/runs/${runId}`)
  assert.equal(detail.status, 200)
  const body = (await detail.json()) as { events: unknown[] }
  assert.equal(body.events.length, eventsBefore)

  const resumed = await second.url(`/api/waits/${waitId}/resume`, {
    method: 'POST',
    body: { payload: true },
  })
  assert.equal(resumed.status, 200)
  await second.host.ctx.workflows.waitForIdle()
  const after = await second.host.ctx.workflows.get(runId)
  assert.equal(after?.status, 'completed')
  assert.equal(after?.output, true)
  const eventsAfter = await second.host.ctx.workflows.getEvents(runId)
  assert.ok(eventsAfter.length > eventsBefore)
  assert.ok(eventsAfter.some((event) => event.type === 'run/completed'))

  // The completed large-payload run from the first host is also readable
  // again with blobs hydrated.
  const bigAfter = await second.host.ctx.workflows.get(bigRunId)
  assert.equal((bigAfter?.input as { name: string }).name, big)
})
