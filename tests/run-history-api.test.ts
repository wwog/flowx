import assert from 'node:assert/strict'
import test from 'node:test'
import { makeTempDir, writeSteps } from './helpers.ts'
import { hostFor } from './host-helpers.ts'

test('run history filters before paging and leaves the full snapshot API intact', async (t) => {
  const workflowDir = makeTempDir('run-history-')
  writeSteps(workflowDir, 'daily', ['human.confirm', { question: '继续？' }])
  const th = await hostFor(t, { workflowDir })
  const { definitions, runStore, workflows } = th.host.ctx
  const revision = definitions.get('daily')!.revision
  const { runId } = await workflows.start('daily')
  await workflows.waitForIdle()

  const read = t.mock.method(runStore, 'read')
  const snapshot = await (await th.url('/api/runs/' + runId)).json()
  assert.equal(read.mock.callCount(), 1)
  assert.equal(snapshot.run.wait.waitId, snapshot.events.at(-1).data.waitId)
  read.mock.restore()

  const append = (id: string, trigger?: unknown, definitionId = 'daily') => {
    runStore.append(id, [
      { type: 'run/created', data: { definitionId, revision, input: id, trigger } },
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
    const response = await th.url(path + query)
    assert.equal(response.status, 200)
    return await response.json() as {
      runs: { runId: string; input?: string; output?: string; status: string }[]
      page: number; pageSize: number; total: number
      activeRuns: { runId: string }[]
      overview: { id: string; status: string | null }[]
    }
  }
  const full = await list('')
  assert.equal(full.runs.length, 6)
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
  const overview = await list('&overview=1&pageSize=1')
  assert.equal(overview.total, 6)
  assert.equal(overview.runs.length, 1)
  assert.deepEqual(overview.activeRuns.map((run) => run.runId), [runId])
  assert.equal(overview.overview[0]?.status, 'waiting')
  await workflows.cancel(runId)
  assert.deepEqual((await list('&overview=1&pageSize=1')).activeRuns, [])
  assert.equal((await list('&status=cancelled&page=1')).runs[0]?.runId, runId)
  for (const invalid of ['page=0', 'page=1.5', 'pageSize=-1', 'pageSize=101', 'pageSize=']) {
    assert.equal((await th.url(`${path}&${invalid}`)).status, 400)
  }
})
