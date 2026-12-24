import test from 'node:test'
import assert from 'node:assert/strict'
import { BASE_ENABLED, hostFor, startExampleHost } from './host-helpers.ts'
import { apply as applyScheduleTrigger } from '../packages/schedule-trigger/src/index.ts'
import { coreFor, echoNode, makeTempDir, sleep, waitFor, writeSteps, writeGraph } from './helpers.ts'

const enabledPlugins = [...BASE_ENABLED, 'flowx-schedule']
const everySecond = { id: 'every', type: 'trigger.schedule',
  config: { cron: '* * * * * *', timezone: 'Asia/Shanghai', input: { who: 'cron' } } }

test('saving and disabling a recurring schedule updates its timer and keeps manual starts independent', async t => {
  const th = await hostFor(t, { enabledPlugins })
  const { workflows, definitions } = th.host.ctx
  const graph = {
    nodes: [everySecond, { id: 'echo', type: 'bash', config: { command: 'echo "hi {{input.who}}"' } }],
    edges: [{ id: 'e1', from: 'every', to: 'echo' }],
  }
  const save = (body: object) => th.url('/api/workflows/tick-graph/graph', { method: 'PUT', body })
  const created = await save(graph)
  assert.equal(created.status, 200, await created.clone().text())
  const { workflow } = await created.json()
  assert.equal(workflow.id, 'tick-graph')
  assert.equal(workflow.graph.nodes.length, 2)

  const scheduled = async () => {
    const { runs } = await (await th.url('/api/runs?definitionId=tick-graph')).json()
    return runs.filter((run: { trigger?: { type?: string } }) => run.trigger?.type === 'schedule')
  }
  const tick = await waitFor(async () => (await scheduled()).find((r: { status: string }) => r.status === 'completed'))
  assert.equal(tick.trigger.definitionId, 'tick-graph')
  assert.equal(tick.trigger.triggerId, 'every')
  assert.equal(tick.output.exitCode, 0)
  assert.equal(tick.output.stdout, 'hi cron\n')
  await waitFor(async () => (await scheduled()).some((r: { runId: string }) => r.runId !== tick.runId))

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
  definitions.saveGraph({ id: 'tick-graph', ...graph, nodes: [...graph.nodes, { id: 'extra', type: 'delay' }] })
  assert.equal((await overview()).nextRunAt, null)
  assert.equal(definitions.triggersEnabled('tick-graph'), true)
  definitions.saveGraph({ id: 'tick-graph', ...graph })
  assert.ok((await overview()).nextRunAt)
  assert.equal((await toggle(false)).status, 200)
  assert.equal((await overview()).nextRunAt, null)
  const countBefore = (await scheduled()).length
  await sleep(1250)
  assert.equal((await scheduled()).length, countBefore)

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
  await waitFor(async () => (await scheduled()).length > countBefore)

  await workflows.waitForIdle()
  const noTrigger = await save({ confirmStop: true, nodes: [graph.nodes[1]], edges: [] })
  assert.equal(noTrigger.status, 200, await noTrigger.clone().text())
  const before = (await scheduled()).length
  await sleep(1250)
  assert.equal((await scheduled()).length, before)
  const saved = await (await th.url('/api/workflows/tick-graph')).json()
  assert.deepEqual(saved.workflow.triggers, [])
  assert.equal(saved.workflow.graph.nodes.length, 1)
})

test('waiting blocks ticks across graph changes and releases the schedule on resume', async t => {
  const th = await hostFor(t, { enabledPlugins })
  const definitions = th.host.ctx.definitions
  definitions.saveGraph({
    id: 'overlap-graph',
    nodes: [everySecond, { id: 'confirm', type: 'human.confirm', config: { question: 'overlap?' } }],
    edges: [{ id: 'e1', from: 'every', to: 'confirm' }],
  })
  const scheduleRuns = async () => {
    const runs = await th.host.ctx.workflows.list({ definitionId: 'overlap-graph' })
    return runs.filter((run) => (run.trigger as { type?: string } | undefined)?.type === 'schedule')
  }
  const first = await waitFor(async () => {
    const runs = await scheduleRuns()
    const run = runs[0]
    return run && run.status === 'waiting' ? run : undefined
  })
  assert.ok(first)
  assert.ok(first.wait)
  const response = await th.url('/api/runs?definitionId=another&overview=1')
  const { overview } = await response.json() as { overview: unknown[] }
  assert.deepEqual(overview, [{ id: 'overlap-graph', title: 'overlap-graph', revision: definitions.get('overlap-graph')!.revision,
    status: 'waiting', interrupted: 0, triggersEnabled: true, nextRunAt: null }])
  assert.equal((await scheduleRuns()).length, 1)

  const reads = t.mock.method(definitions, 'list')
  const copy = definitions.cloneGraph('overlap-graph')
  reads.mock.resetCalls()
  const schedule = th.host.ctx.get<{ nextRuns(): Map<string, string> }>('schedule')!
  assert.ok(schedule.nextRuns().has(copy.id))
  assert.equal(schedule.nextRuns().has('overlap-graph'), false)
  definitions.deleteGraph(copy.id)
  assert.equal(reads.mock.callCount(), 0, 'deleting a workflow must not reload the others')
  reads.mock.restore()
  assert.equal(schedule.nextRuns().size, 0)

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
  })
  assert.ok(second)
  assert.notEqual(second.runId, first.runId)
  assert.equal(second.status === 'waiting' || second.status === 'completed', true)
})

test('schedule restores waiting and interrupted jobs before ticking, and keeps guards across trigger reordering', async t => {
  const dir = makeTempDir()
  const start = (dataDir?: string) => startExampleHost({
    workflowDir: dir, dataDir, enabledPlugins,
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

test('invalid cron is isolated on startup and resync, manual workflows never tick', async t => {
  const dir = makeTempDir()
  writeSteps(dir, 'manual', ['echo', { text: 'hello {{input.name}}' }])
  const triggers = [{ id: 'tick', type: 'trigger.schedule', config: { cron: '* * * * * *' } }]
  triggers.unshift({ id: 'broken', type: 'trigger.schedule', config: { cron: 'not a cron' } })
  writeGraph(dir, { id: 'scheduled', graph: {
    nodes: [...triggers, { id: 'say', type: 'echo', config: { text: 'tick' } }],
    edges: triggers.map(({ id }) => ({ id, from: id, to: 'say' })),
  } })
  const { definitions, workflows, ctx, kernel, runtime } = coreFor(t, dir, { nodes: [echoNode] })
  const errors = t.mock.method(console, 'error', () => {})
  assert.deepEqual(definitions.load(definitions.get('manual')!).triggers, [])
  assert.deepEqual(definitions.load(definitions.get('scheduled')!).triggers,
    triggers.map(({ id, config }) => ({ id, type: 'schedule', config })))
  ctx.plugin({ name: 'test-schedule', inject: ['definitions', 'workflows'], apply: applyScheduleTrigger })

  const trigger = { type: 'manual', source: 'test' }
  const { runId } = await workflows.start('manual', { name: 'Ada' }, { trigger })
  await workflows.waitForIdle()
  const manual = await workflows.get(runId)
  assert.equal(manual?.status, 'completed')
  assert.deepEqual(manual.output, { text: 'hello Ada' })
  assert.deepEqual(manual.trigger, trigger)
  assert.deepEqual((await workflows.getEvents(runId)).map(e => e.type),
    ['run/created', 'step/started', 'step/completed', 'run/completed'])

  const seen = new Set<string>()
  for (let i = 0; i < 2; i++) {
    const before = errors.mock.callCount()
    if (i) ctx.emit('flowx/definitions-changed')
    const run = await waitFor(async () => {
      const runs = await workflows.list({ definitionId: 'scheduled', status: 'completed' })
      return runs.find(run => !seen.has(run.runId))
    }, 'next cron run')
    seen.add(run.runId)
    assert.deepEqual(run.output, { text: 'tick' })
    assert.deepEqual(run.trigger, { type: 'schedule', definitionId: 'scheduled', triggerId: 'tick' })
    if (i) assert.ok(errors.mock.callCount() > before)
  }
  const diagnostics = errors.mock.calls.map(call => call.arguments.join(' '))
  assert.match(diagnostics.join('\n'), /invalid cron for trigger "broken" of workflow "scheduled"/)
  assert.deepEqual(await workflows.list({ definitionId: 'manual' }), [manual])
  for (const run of await workflows.list({ definitionId: 'scheduled' })) {
    assert.equal((run.trigger as { triggerId: string }).triggerId, 'tick')
  }
  assert.deepEqual(kernel.errors, [])
  assert.deepEqual(runtime.errors, [])
})
