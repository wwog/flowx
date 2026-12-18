import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { BASE_ENABLED, startExampleHost } from './host-helpers.ts'
import { makeTempDir, sleep } from './helpers.ts'

async function waitFor<T>(probe: () => Promise<T | undefined | false>, timeoutMs = 5000): Promise<T> {
  const started = Date.now()
  for (;;) {
    const value = await probe()
    if (value) return value
    if (Date.now() - started > timeoutMs) throw new Error('timed out waiting for condition')
    await sleep(25)
  }
}

test('trigger.schedule starts graph runs with schedule metadata; manual runs skip it; saving a graph resyncs schedules', async (t) => {
  const workflowDir = join(makeTempDir('schedule-workflows-'), 'workflows')
  mkdirSync(workflowDir, { recursive: true })
  const th = await startExampleHost({
    workflowDir,
    enabledPlugins: [...BASE_ENABLED, 'flowx-schedule'],
  })
  t.after(async () => {
    await th.host.stop()
  })

  const graph = {
    nodes: [
      {
        id: 'every',
        type: 'trigger.schedule',
        title: '每秒触发',
        config: { cron: '* * * * * *', timezone: 'Asia/Shanghai', input: { who: 'cron' } },
        position: { x: 20, y: 40 },
      },
      {
        id: 'echo',
        type: 'demo.echo',
        title: '回显',
        config: { text: 'hi {{input.who}}' },
        position: { x: 300, y: 40 },
      },
    ],
    edges: [{ id: 'e1', from: 'every', to: 'echo' }],
  }
  const created = await th.url('/api/workflows/tick-graph/graph', {
    method: 'PUT',
    body: { title: 'Tick graph', description: 'schedule integration', ...graph },
  })
  assert.equal(created.status, 200, await created.clone().text())
  const createdBody = (await created.json()) as { workflow: { id: string; graph: unknown } }
  assert.equal(createdBody.workflow.id, 'tick-graph')
  assert.equal((createdBody.workflow.graph as { nodes: unknown[] }).nodes.length, 2)

  // The save emits flowx/definitions-changed; the schedule plugin picks up the
  // new trigger without a restart and starts runs every second.
  const scheduled = await waitFor(async () => {
    const response = await th.url('/api/runs?definitionId=tick-graph')
    const { runs } = (await response.json()) as {
      runs: Array<{
        runId: string
        status: string
        output?: unknown
        trigger?: { type?: string; definitionId?: string; triggerId?: string }
      }>
    }
    return runs.find((run) => run.trigger?.type === 'schedule')
  })
  assert.equal(scheduled.trigger?.definitionId, 'tick-graph')
  assert.equal(scheduled.trigger?.triggerId, 'every')
  await waitFor(async () => {
    const view = await th.host.ctx.workflows.get(scheduled.runId)
    return view?.status === 'completed' ? view : undefined
  })
  const scheduledView = await th.host.ctx.workflows.get(scheduled.runId)
  assert.deepEqual(scheduledView?.output, { text: 'hi cron' })

  // A second scheduled run proves it is recurring, not a one-shot.
  const secondScheduled = await waitFor(async () => {
    const response = await th.url('/api/runs?definitionId=tick-graph')
    const { runs } = (await response.json()) as { runs: Array<{ runId: string; trigger?: { type?: string } }> }
    return runs.filter((run) => run.trigger?.type === 'schedule' && run.runId !== scheduled.runId)[0]
  }, 5000)
  assert.notEqual(secondScheduled.runId, scheduled.runId)

  // Manual POST /api/runs does not involve the schedule trigger: trigger.type
  // is manual, and it receives the manually supplied input.
  const manual = await th.url('/api/runs', {
    method: 'POST',
    body: { definitionId: 'tick-graph', input: { who: 'manual' } },
  })
  assert.equal(manual.status, 200)
  const manualId = ((await manual.json()) as { runId: string }).runId
  await th.host.ctx.workflows.waitForIdle()
  const manualView = await th.host.ctx.workflows.get(manualId)
  assert.equal(manualView?.status, 'completed')
  assert.deepEqual(manualView?.output, { text: 'hi manual' })
  assert.deepEqual(manualView?.trigger, { type: 'manual', source: 'http' })

  // Remove the trigger from the graph.  The save must stop the existing cron
  // job; after the in-flight runs settle no further scheduled runs appear.
  await th.host.ctx.workflows.waitForIdle()
  const noTrigger = await th.url('/api/workflows/tick-graph/graph', {
    method: 'PUT',
    body: {
      title: 'Tick graph',
      description: 'manual only now',
      nodes: [{ id: 'echo', type: 'demo.echo', config: { text: 'manual only' }, position: { x: 300, y: 40 } }],
      edges: [],
    },
  })
  assert.equal(noTrigger.status, 200, await noTrigger.clone().text())
  await th.host.ctx.workflows.waitForIdle()
  await sleep(150)
  const before = await th.host.ctx.workflows.list({ definitionId: 'tick-graph' })
  const scheduledCount = before.filter((run) => (run.trigger as { type?: string } | undefined)?.type === 'schedule').length
  await sleep(1400)
  const after = await th.host.ctx.workflows.list({ definitionId: 'tick-graph' })
  const scheduledAfter = after.filter((run) => (run.trigger as { type?: string } | undefined)?.type === 'schedule').length
  assert.equal(scheduledAfter, scheduledCount, 'stopped cron job must not start more scheduled runs')
  const saved = await th.url('/api/workflows/tick-graph')
  const savedBody = (await saved.json()) as { workflow: { triggers: unknown[]; graph: { nodes: unknown[] } } }
  assert.deepEqual(savedBody.workflow.triggers, [])
  assert.equal(savedBody.workflow.graph.nodes.length, 1)
})
