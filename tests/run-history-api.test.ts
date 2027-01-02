import assert from 'node:assert/strict'
import test from 'node:test'
import { openFlowxDatabase } from '../packages/sqlite/src/index.ts'
import { expectLength } from './assertions.ts'
import { writeSteps } from './helpers.ts'
import { expectStatus, hostFor } from './host-helpers.ts'

test('run history filters before paging and leaves the full snapshot API intact', async (t) => {
  const th = await hostFor(t, { seed: dir => writeSteps(dir, 'daily', ['human.confirm', { question: '继续？' }]) })
  const { definitions, runStore, workflows } = th.ctx
  const revision = definitions.get('daily')!.revision
  const { runId } = await workflows.start('daily')
  await workflows.waitForIdle()

  const read = t.mock.method(runStore, 'read')
  const snapshot = await th.json('/api/runs/' + runId)
  assert.equal(read.mock.callCount(), 1)
  assert.equal(snapshot.run.wait.waitId, snapshot.events.at(-1).data.waitId)
  read.mock.restore()

  const append = (id: string, trigger?: unknown, definitionId = 'daily') => {
    runStore.append(id, [
      { type: 'run/created', data: { definitionId, workflowInstanceId: definitions.instanceId(definitionId), revision, input: id, trigger } },
      { type: 'run/completed', data: { output: id } },
    ])
  }
  append('Old-A')
  append('Old-B', { type: 'manual' })
  append('Old-C', { type: 'manual' }, 'another')
  append('timer', { type: 'schedule', triggerId: 'timer' })
  append('child', { type: 'workflow', parentRunId: 'Old-A' })
  append('hook', { plugin: 'trigger-webhook', hook: 'ping' })

  const path = '/api/runs?definitionId=daily'
  const list = async (query: string) => {
    return await th.json(path + query) as {
      runs: { runId: string; input?: string; output?: string; status: string }[]
      page: number; pageSize: number; total: number
      activeRuns: { runId: string }[]
      overview: { id: string; status: string | null }[]
    }
  }
  const full = await list('')
  expectLength(full.runs, 6)
  assert.equal(full.runs.find((run) => run.runId === 'Old-A')?.output, 'Old-A')
  assert.equal('total' in full, false)
  const query = '&trigger=manual&status=completed&q=OLD-&pageSize=1'
  const first = await list(query)
  const second = await list(query + '&page=2')
  assert.deepEqual([first.total, first.page, second.page, second.pageSize], [2, 1, 2, 1])
  assert.deepEqual([...first.runs, ...second.runs].map((run) => run.runId).sort(), ['Old-A', 'Old-B'])
  assert.equal('input' in first.runs[0]!, false)
  assert.equal('output' in first.runs[0]!, false)
  assert.deepEqual((await list(query + '&page=3')).runs, [])
  for (const [trigger, id] of [['schedule', 'timer'], ['workflow', 'child'], ['webhook', 'hook']]) {
    assert.deepEqual((await list(`&page=1&trigger=${trigger}`)).runs.map((run) => run.runId), [id])
  }
  definitions.setDisplayTitle('daily', 'Daily')
  definitions.pauseTriggers('daily', { kind: 'plugin', name: 'demo' })
  const instanceId = definitions.instanceId('daily')
  const metadata = t.mock.method(definitions, 'overview')
  const switches = t.mock.method(definitions, 'triggersEnabled')
  const instances = t.mock.method(definitions, 'instanceId')
  const summaries = t.mock.method(workflows, 'activeRuns')
  const overview = await list('&overview=1&pageSize=1')
  assert.deepEqual(summaries.mock.calls.map(c => c.arguments), [['daily', instanceId]])
  assert.equal(overview.total, 6)
  expectLength(overview.runs, 1)
  assert.deepEqual(overview.activeRuns.map((run) => run.runId), [runId])
  assert.deepEqual(overview.overview, [{ id: 'daily', revision, title: 'Daily', triggersEnabled: false,
    autoPaused: true, status: 'waiting', interrupted: 0, nextRunAt: null }])
  assert.equal(metadata.mock.callCount(), 1)
  assert.equal(switches.mock.callCount() + instances.mock.callCount(), 0)
  await workflows.cancel(runId)
  assert.deepEqual((await list('&overview=1&pageSize=1')).activeRuns, [])
  assert.equal((await list('&status=cancelled&page=1')).runs[0]?.runId, runId)
  for (const invalid of ['page=0', 'page=1.5', 'pageSize=-1', 'pageSize=101', 'pageSize=']) {
    await expectStatus(th.url(`${path}&${invalid}`), 400)
  }
})

test('indexed history and fallback agree on ties, Unicode search and active runs outside a page', async t => {
  const host = await hostFor(t, { seed: dir => writeSteps(dir, 'daily', ['delay', { durationMs: 1 }]) })
  const { definitions, runStore, workflows } = host.ctx
  const { revision } = definitions.get('daily')!
  const workflowInstanceId = definitions.instanceId('daily')
  const data = { definitionId: 'daily', workflowInstanceId, revision }
  const db = openFlowxDatabase(host.dataDir)
  const insert = db.prepare('INSERT INTO run_events (run_id,seq,ts,type,data) VALUES (?,?,?,?,?)')
  const ts = '2026-01-01T00:00:00.000Z'
  for (const id of ['z', 'A', 'Å', 'B', 'å2', 'a', 'old', 'active']) {
    const trigger = id === 'Å' ? { plugin: 'trigger-webhook' } : { type: 'schedule' }
    insert.run(id, 1, ts, 'run/created', JSON.stringify({ ...data, trigger,
      workflowInstanceId: id === 'old' ? 'retired' : workflowInstanceId }))
    if (id !== 'active') insert.run(id, 2, id === 'z' ? '2026-01-02T00:00:00.000Z' : ts, 'run/completed', '{}')
  }
  const queries = ['page=1', 'page=2', 'page=3', 'page=4', 'page=5', 'page=1&q=Å',
    'page=1&trigger=webhook', 'page=2&trigger=schedule&status=completed', 'page=1&overview=1&q=z']
  const pages = () => Promise.all(queries.map(query =>
    host.json('/api/runs?definitionId=daily&pageSize=2&' + query)))
  const indexed = await pages()
  const expected = await workflows.listSummaries({ definitionId: 'daily' })
  assert.deepEqual(indexed.slice(0, 4).flatMap(page => page.runs).map(run => run.runId), expected.map(run => run.runId))
  assert.equal(indexed[4].total, 8)
  assert.equal(indexed[5].total, 2)
  assert.equal(indexed.at(-1).activeRuns[0].runId, 'active')
  assert.deepEqual(runStore.listSummaries!('daily', true).map(run => run.runId), ['active'])
  assert.ok(runStore.summaryPage)
  // The SQLite method lives on the prototype. Shadow it to exercise other stores.
  Object.defineProperty(runStore, 'summaryPage', { value: undefined, configurable: true })
  try { assert.deepEqual(await pages(), indexed) } finally { delete runStore.summaryPage }
})
