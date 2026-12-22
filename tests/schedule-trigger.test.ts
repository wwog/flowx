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
        type: 'bash',
        title: '回显',
        config: { command: 'echo "hi {{input.who}}"' },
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
  assert.equal((scheduledView?.output as { exitCode?: number }).exitCode, 0)
  assert.equal((scheduledView?.output as { stdout?: string }).stdout, 'hi cron\n')

  // A second scheduled run proves it is recurring, not a one-shot.
  const secondScheduled = await waitFor(async () => {
    const response = await th.url('/api/runs?definitionId=tick-graph')
    const { runs } = (await response.json()) as { runs: Array<{ runId: string; trigger?: { type?: string } }> }
    return runs.filter((run) => run.trigger?.type === 'schedule' && run.runId !== scheduled.runId)[0]
  }, 5000)
  assert.notEqual(secondScheduled.runId, scheduled.runId)

  const toggle = (enabled: boolean) => th.url('/api/workflows/tick-graph/triggers', {
    method: 'PUT', body: { enabled },
  })
  const overview = async () => {
    const response = await th.url('/api/runs?definitionId=other&overview=1')
    const body = await response.json() as { runs: unknown[]; overview: { id: string; nextRunAt: string | null }[] }
    assert.deepEqual(body.runs, [])
    return body.overview.find((item) => item.id === 'tick-graph')!
  }
  await waitFor(async () => (await overview()).nextRunAt || false)
  const definitions = th.host.ctx.definitions
  definitions.saveGraph({ id: 'tick-graph', ...graph, nodes: [...graph.nodes, { id: 'extra', type: 'delay' }] })
  assert.equal((await overview()).nextRunAt, null)
  assert.equal(definitions.triggersEnabled('tick-graph'), true)
  definitions.saveGraph({ id: 'tick-graph', ...graph })
  assert.ok((await overview()).nextRunAt)
  assert.equal((await toggle(false)).status, 200)
  assert.equal((await overview()).nextRunAt, null)
  const count = async () => (await th.host.ctx.workflows.list({ definitionId: 'tick-graph' })).length
  const countBefore = await count()
  await sleep(1250)
  assert.equal(await count(), countBefore)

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
  assert.equal((manualView?.output as { exitCode?: number }).exitCode, 0)
  assert.equal((manualView?.output as { stdout?: string }).stdout, 'hi manual\n')
  assert.deepEqual(manualView?.trigger, { type: 'manual', source: 'http' })

  assert.equal((await toggle(true)).status, 200)
  await waitFor(async () => (await count()) > countBefore + 1)

  // Remove the trigger from the graph.  The save must stop the existing cron
  // job; after the in-flight runs settle no further scheduled runs appear.
  await th.host.ctx.workflows.waitForIdle()
  const noTrigger = await th.url('/api/workflows/tick-graph/graph', {
    method: 'PUT',
    body: {
      title: 'Tick graph',
      description: 'manual only now',
      confirmStop: true,
      nodes: [{ id: 'echo', type: 'bash', config: { command: 'echo "manual only"' }, position: { x: 300, y: 40 } }],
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

test('a schedule trigger does not stack runs while its previous run is running or waiting; after resolution it fires again', async (t) => {
  const workflowDir = join(makeTempDir('schedule-overlap-'), 'workflows')
  mkdirSync(workflowDir, { recursive: true })
  const th = await startExampleHost({
    workflowDir,
    enabledPlugins: [...BASE_ENABLED, 'flowx-schedule'],
  })
  t.after(async () => {
    await th.host.stop()
  })

  const saved = await th.url('/api/workflows/overlap-graph/graph', {
    method: 'PUT',
    body: {
      title: 'Overlap graph',
      description: 'schedule must not stack waiting runs',
      nodes: [
        {
          id: 'every',
          type: 'trigger.schedule',
          config: { cron: '* * * * * *', timezone: 'Asia/Shanghai' },
        },
        {
          id: 'confirm',
          type: 'human.confirm',
          config: { question: 'overlap?' },
        },
      ],
      edges: [{ id: 'e1', from: 'every', to: 'confirm' }],
    },
  })
  assert.equal(saved.status, 200, await saved.clone().text())

  const scheduleRuns = async () => {
    const runs = await th.host.ctx.workflows.list({ definitionId: 'overlap-graph' })
    return runs.filter((run) => (run.trigger as { type?: string } | undefined)?.type === 'schedule')
  }
  const first = await waitFor(async () => {
    const runs = await scheduleRuns()
    const run = runs[0]
    return run && run.status === 'waiting' ? run : undefined
  }, 5000)
  assert.ok(first)
  assert.ok(first.wait)
  const response = await th.url('/api/runs?definitionId=another&overview=1')
  const { overview } = await response.json() as { overview: unknown[] }
  assert.deepEqual(overview, [{ id: 'overlap-graph', status: 'waiting', triggersEnabled: true, nextRunAt: null }])
  assert.equal((await scheduleRuns()).length, 1)

  // Adding and removing a copy rebuilds timers, preserving the original run's guard.
  const copy = th.host.ctx.definitions.cloneGraph('overlap-graph')
  const schedule = th.host.ctx.get<{ nextRuns(): Map<string, string> }>('schedule')!
  assert.ok(schedule.nextRuns().has(copy.id))
  assert.equal(schedule.nextRuns().has('overlap-graph'), false)
  th.host.ctx.definitions.deleteGraph(copy.id)
  assert.equal(schedule.nextRuns().size, 0)

  const definitions = th.host.ctx.definitions
  const graph = definitions.load(definitions.get('overlap-graph')!).graph
  definitions.saveGraph({ id: 'overlap-graph', ...graph, nodes: [...graph.nodes, { id: 'extra', type: 'delay' }] })
  definitions.saveGraph({ id: 'overlap-graph', ...graph })
  assert.equal(schedule.nextRuns().size, 0)

  // Several one-second ticks pass while the first run is waiting; none may
  // start another scheduled run.
  await sleep(1500)
  const whileWaiting = await scheduleRuns()
  assert.equal(whileWaiting.length, 1, 'ticks while a previous run is waiting must be skipped')
  assert.equal(whileWaiting[0]?.runId, first.runId)
  assert.equal(whileWaiting[0]?.status, 'waiting')

  await th.host.ctx.workflows.resume(first.wait.waitId, true)
  await th.host.ctx.workflows.waitForIdle()
  assert.equal((await th.host.ctx.workflows.get(first.runId))?.status, 'completed')
  const second = await waitFor(async () => {
    const runs = await scheduleRuns()
    return runs.find((run) => run.runId !== first.runId)
  }, 5000)
  assert.ok(second)
  assert.notEqual(second.runId, first.runId)
  assert.equal(second.status === 'waiting' || second.status === 'completed', true)
})

test('schedule restores waiting and interrupted jobs before ticking, and keeps guards across trigger reordering', async t => {
  const dir = makeTempDir()
  const start = (dataDir?: string) => startExampleHost({
    workflowDir: dir, dataDir, enabledPlugins: [...BASE_ENABLED, 'flowx-schedule'],
  })
  const first = await start()
  const nodes = [
    { id: 'tick', type: 'trigger.schedule', config: { cron: '* * * * * *' } },
    { id: 'manual', type: 'trigger.manual' },
    { id: 'ask', type: 'human.confirm', config: { question: 'ok?' } },
  ]
  const definitions = first.host.ctx.definitions
  for (const id of ['waiting', 'interrupted']) {
    const record = definitions.saveGraph({ id, nodes, edges: [] })
    const trigger = { type: 'schedule', definitionId: id, triggerId: 'tick' }
    if (id === 'waiting') await first.host.ctx.workflows.start(id, null, { trigger })
    else first.host.ctx.runStore.append('halted', [
      { type: 'run/created', data: { definitionId: id, trigger, revision: record.revision, input: null } },
      { type: 'run/interrupted', data: { callIndex: 1 } },
    ])
    definitions.saveGraph({ id, nodes: [nodes[1]!, nodes[0]!, nodes[2]!], edges: [] })
  }
  await first.host.ctx.workflows.waitForIdle()
  await first.host.stop()
  const second = await start(first.dataDir)
  t.after(() => second.host.stop())
  const ctx = second.host.ctx
  const schedule = ctx.get<{ nextRuns(): Map<string, string> }>('schedule')!
  assert.equal(schedule.nextRuns().size, 0)
  await sleep(1200)
  const runs = await ctx.workflows.list()
  assert.equal(runs.length, 2)
  for (const run of runs) await ctx.workflows.cancel(run.runId)
  assert.equal(schedule.nextRuns().size, 2)
})
