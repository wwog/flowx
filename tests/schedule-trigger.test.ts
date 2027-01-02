import test from 'node:test'
import assert from 'node:assert/strict'
import { expectFields, expectLength } from './assertions.ts'
import { BASE_ENABLED, expectJson, expectStatus, hostFor, startExampleHost } from './host-helpers.ts'
import { apply as applyScheduleTrigger } from '../packages/schedule-trigger/src/index.ts'
import { coreFor, echoNode, makeTempDir, runToIdle, sleep, waitFor, writeGraph, writeSteps } from './helpers.ts'

const enabledPlugins = [...BASE_ENABLED, 'flowx-schedule']
const everySecond = { id: 'every', type: 'trigger.schedule',
  config: { cron: '* * * * * *', timezone: 'Asia/Shanghai', input: { who: 'cron' } } }

test('workflow.disableTriggers makes a schedule fire once and lets downstream steps finish', async t => {
  const first = await startExampleHost({ enabledPlugins })
  const id = 'once'
  try {
    const { definitions, workflows } = first.ctx
    const { nodes } = await first.json('/api/nodes')
    const node = nodes.find((n: { name: string }) => n.name === 'workflow.disableTriggers')
    assert.partialDeepStrictEqual(node, {
      title: '关闭自动触发', builtin: true, plugin: 'flowx-workflow-call', effect: 'idempotent',
      inputSchema: { properties: {}, additionalProperties: false },
    })
    const { revision } = definitions.saveGraph({
      id,
      nodes: [everySecond, { id: 'off', type: node.name }, { id: 'after', type: 'delay', config: { durationMs: 0 } }],
      edges: [{ id: 'e1', from: 'every', to: 'off' }, { id: 'e2', from: 'off', to: 'after' }],
    })
    const tick = await waitFor(async () => (await workflows.list({ definitionId: id, status: 'completed' }))[0])
    assert.deepEqual(tick.trigger, { type: 'schedule', definitionId: id, triggerId: 'every' })
    assert.deepEqual(tick.output, { durationMs: 0 })
    assert.equal(definitions.get(id)?.revision, revision)
    const { overview } = await first.json('/api/runs?definitionId=once&overview=1')
    assert.partialDeepStrictEqual(overview[0], { id, triggersEnabled: false, nextRunAt: null })
  } finally {
    await first.stop()
  }

  const restarted = await hostFor(t, { enabledPlugins, dataDir: first.dataDir })
  const { workflows, definitions } = restarted.ctx
  assert.equal(definitions.triggersEnabled(id), false)
  await sleep(1200)
  expectLength((await workflows.list({ definitionId: id })), 1)
  await expectStatus(restarted.url('/api/workflows/once/triggers', { method: 'PUT', body: { enabled: true } }), 200)
  await waitFor(async () => (await workflows.list({ definitionId: id, status: 'completed' })).length === 2)
  assert.equal(definitions.triggersEnabled(id), false)
})

test('saving and disabling a recurring schedule updates its timer and keeps manual starts independent', async t => {
  const th = await hostFor(t, { enabledPlugins })
  const { workflows, definitions } = th.ctx
  const graph = {
    nodes: [everySecond, { id: 'echo', type: 'bash', config: { command: 'echo "hi {{input.who}}"' } }],
    edges: [{ id: 'e1', from: 'every', to: 'echo' }],
  }
  const save = (body: object) => th.url('/api/workflows/tick-graph/graph', { method: 'PUT', body })
  const { workflow } = await expectJson(save(graph))
  assert.equal(workflow.id, 'tick-graph')
  expectLength(workflow.graph.nodes, 2)

  const scheduled = async () => {
    const { runs } = await th.json('/api/runs?definitionId=tick-graph')
    return runs.filter((run: { trigger?: { type?: string } }) => run.trigger?.type === 'schedule')
  }
  const tick = await waitFor(async () => (await scheduled()).find((r: { status: string }) => r.status === 'completed'))
  expectFields(tick.trigger, { definitionId: 'tick-graph', triggerId: 'every' })
  expectFields(tick.output, { exitCode: 0, stdout: 'hi cron\n' })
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
  await expectStatus(toggle(false), 200)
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
  await th.ctx.workflows.waitForIdle()
  const manualView = await th.ctx.workflows.get(manualId)
  assert.equal(manualView?.status, 'completed')
  assert.equal((manualView?.output as { exitCode?: number }).exitCode, 0)
  assert.equal((manualView?.output as { stdout?: string }).stdout, 'hi manual\n')
  assert.deepEqual(manualView?.trigger, { type: 'manual', source: 'http' })

  await expectStatus(toggle(true), 200)
  await waitFor(async () => (await scheduled()).length > countBefore)

  await workflows.waitForIdle()
  await expectStatus(save({ confirmStop: true, nodes: [graph.nodes[1]], edges: [] }), 200)
  const before = (await scheduled()).length
  await sleep(1250)
  assert.equal((await scheduled()).length, before)
  const saved = await th.json('/api/workflows/tick-graph')
  assert.deepEqual(saved.workflow.triggers, [])
  expectLength(saved.workflow.graph.nodes, 1)
})

test('waiting blocks ticks across graph changes and releases the schedule on resume', async t => {
  const th = await hostFor(t, { enabledPlugins })
  const definitions = th.ctx.definitions
  definitions.saveGraph({
    id: 'overlap-graph',
    nodes: [everySecond, { id: 'confirm', type: 'human.confirm', config: { question: 'overlap?' } }],
    edges: [{ id: 'e1', from: 'every', to: 'confirm' }],
  })
  const scheduleRuns = async () => {
    const runs = await th.ctx.workflows.list({ definitionId: 'overlap-graph' })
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
  expectLength((await scheduleRuns()), 1)

  const reads = t.mock.method(definitions, 'list')
  const copy = definitions.cloneGraph('overlap-graph')
  reads.mock.resetCalls()
  const schedule = th.ctx.get<{ nextRuns(): Map<string, string> }>('schedule')!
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
  expectLength(whileWaiting, 1, 'ticks while a previous run is waiting must be skipped')
  assert.equal(whileWaiting[0]?.runId, first.runId)
  assert.equal(whileWaiting[0]?.status, 'waiting')

  await th.ctx.workflows.resume(first.wait.waitId, true)
  await th.ctx.workflows.waitForIdle()
  assert.equal((await th.ctx.workflows.get(first.runId))?.status, 'completed')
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
  const definitions = first.ctx.definitions
  for (const id of ['waiting', 'interrupted']) {
    const record = definitions.saveGraph({ id, nodes, edges: [] })
    const trigger = { type: 'schedule', definitionId: id, triggerId: 'tick' }
    if (id === 'waiting') await first.ctx.workflows.start(id, null, { trigger })
    else first.ctx.runStore.append('halted', [
      { type: 'run/created', data: { definitionId: id, workflowInstanceId: definitions.instanceId(id), trigger, revision: record.revision, input: null } },
      { type: 'run/interrupted', data: { callIndex: 1 } },
    ])
    definitions.saveGraph({ id, nodes: [nodes[1]!, nodes[0]!, nodes[2]!], edges: [] })
  }
  await first.ctx.workflows.waitForIdle()
  await first.stop()
  const second = await start(first.dataDir)
  t.after(() => second.stop())
  const ctx = second.ctx
  const schedule = ctx.get<{ nextRuns(): Map<string, string> }>('schedule')!
  assert.equal(schedule.nextRuns().size, 0)
  await sleep(1200)
  const runs = await ctx.workflows.list()
  expectLength(runs, 2)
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
  const scans = t.mock.method(workflows, 'listSummaries')
  ctx.plugin({ name: 'test-schedule', inject: ['definitions', 'workflows'], apply: applyScheduleTrigger })

  assert.equal(scans.mock.callCount(), 0, 'installing a schedule reuses the runtime recovery index')
  const trigger = { type: 'manual', source: 'test' }
  const manual = await runToIdle(workflows, 'manual', { name: 'Ada' }, { trigger })
  const { runId } = manual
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

test('one-shot deadlines survive the timer limit and are cancelled on release or unload', t => {
  const { ctx } = coreFor(t, makeTempDir())
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 0 })
  const plugin = ctx.plugin({ apply: applyScheduleTrigger })
  const clock = ctx.get<{ at(deadline: number, wake: () => void): () => void }>('schedule')!
  const limit = 2_147_483_647
  const calls: number[] = []
  const wake = () => { calls.push(Date.now()) }
  const cancel = clock.at(limit + 1, wake)
  clock.at(limit + 2, wake)
  clock.at(limit + 3, wake)
  t.mock.timers.tick(limit)
  assert.deepEqual(calls, [])
  cancel()
  t.mock.timers.tick(2)
  plugin.dispose()
  t.mock.timers.tick(1)
  assert.deepEqual(calls, [limit + 2])
})
