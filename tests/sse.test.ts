import test from 'node:test'
import assert from 'node:assert/strict'
import { homedir, hostname, userInfo } from 'node:os'
import { basename, relative } from 'node:path'
import { makeTempDir, writeSteps } from './helpers.ts'
import { hostFor, openSse } from './host-helpers.ts'

test('Bash prompts show the resolved working folder without changing the journal or workflow output', async t => {
  const workflowDir = makeTempDir('terminal-folders-')
  writeSteps(workflowDir, 'folders',
    ['bash', { command: 'echo ready', cwd: '{{input.cwd}}' }],
    ['bash', { command: 'echo done', cwd: homedir() }])
  const th = await hostFor(t, { workflowDir })
  const { workflows } = th.host.ctx
  const { runId } = await workflows.start('folders', { cwd: relative(process.cwd(), workflowDir) })
  await workflows.waitForIdle()
  const { run, events } = await (await th.url('/api/runs/' + runId)).json()
  const identity = userInfo().username + '@' + hostname().split('.')[0]
  assert.deepEqual(run.terminalPrompts, { 1: identity + ' ' + basename(workflowDir) + ' %', 2: identity + ' ~ %' })
  assert.equal(run.output.stdout, 'done\n')
  assert.deepEqual(run.output, (await workflows.get(runId))!.output)
  assert.deepEqual(events, await workflows.getEvents(runId))
})

test('Bash streams bounded output before exit, restores the tail on reconnect and stops on cancel', async t => {
  const workflowDir = makeTempDir('terminal-')
  writeSteps(workflowDir, 'shell', ['bash', {
    command: 'printf "%09000d" 0; echo ready; sleep 0.15; echo warning >&2; sleep 15',
  }])
  const th = await hostFor(t, { workflowDir })
  const { workflows } = th.host.ctx
  const { runId } = await workflows.start('shell')
  const path = '/api/runs/' + runId + '/terminal'
  const connect = async () => {
    const stream = await openSse(th.base + path)
    const { data: result } = await stream.waitForEvent(({ event, data }) =>
      event === 'terminal' && data.chunks.some((c: { chunk: string }) => c.chunk.includes('warning')),
      'stderr after stdout')
    assert.equal(result.runId, runId)
    assert.equal(result.callIndex, 1)
    assert.equal(result.attempt, 1)
    const chunks = result.chunks as { stream: string; chunk: string }[]
    assert.ok(chunks.some(c => c.stream === 'stdout' && c.chunk.endsWith('ready\n')))
    assert.ok(chunks.some(c => c.stream === 'stderr' && c.chunk === 'warning\n'))
    assert.ok(chunks.map(c => c.chunk).join('').length <= 8192)
    return stream
  }
  const first = await connect()
  assert.equal((await workflows.get(runId))!.status, 'running')
  await first.close()
  const second = await connect()
  await workflows.cancel(runId)
  await second.waitForEvent(e => e.event === 'end', 'terminal end')
  await second.expectEnd()
  assert.equal((await th.url(path)).status, 204)
  await workflows.waitForIdle()
  assert.deepEqual((await workflows.getEvents(runId)).map(event => event.type),
    ['run/created', 'step/started', 'run/cancelled'])
})

test('GET /api/events streams hello + run-event SSE notifications directly', async (t) => {
  const workflowDir = makeTempDir('sse-')
  writeSteps(workflowDir, 'sse-test', ['delay', { durationMs: 1 }])
  const th = await hostFor(t, { workflowDir })

  const stream = await openSse(th.base + '/api/events')
  const other = await openSse(th.base + '/api/events')
  t.after(() => stream.close())
  const next = async (name: string) => (await stream.waitForEvent(e => e.event === name, name)).data
  assert.ok((await next('hello')).now)

  const started = await th.url('/api/runs', {
    method: 'POST',
    body: { definitionId: 'sse-test', input: { name: 'sse' } },
  })
  assert.equal(started.status, 200)
  const { runId } = (await started.json()) as { runId: string }

  const payload = await next('run-event')
  const duplicate = await other.waitForEvent(e => e.event === 'run-event', 'second subscriber')
  assert.deepEqual(duplicate.data, payload)
  await other.close()
  assert.equal(payload.runId, runId)
  assert.equal(payload.seq, 1)
  assert.equal(payload.type, 'run/created')
  assert.match(payload.ts, /^\d{4}-\d{2}-\d{2}T/)

  await th.host.ctx.workflows.waitForIdle()
  for (const type of ['step/started', 'step/completed', 'run/completed']) {
    const event = await next('run-event')
    assert.equal(event.runId, runId)
    assert.equal(event.type, type)
  }
  th.host.ctx.emit('flowx/nodes-changed')
  assert.deepEqual(await next('nodes-changed'), {})
  const id = 'daily'
  th.host.ctx.definitions.saveGraph({ id, nodes: [], edges: [] })
  assert.deepEqual(await next('workflows-changed'), {})
  for (const [path, body] of [['title', { title: '早报' }], ['triggers', { enabled: false }], ['triggers', { enabled: true }]] as const) {
    const response = await th.url('/api/workflows/' + id + '/' + path, { method: 'PUT', body })
    assert.equal(response.status, 200)
    assert.deepEqual(await next('workflows-changed'), {})
  }
  th.host.ctx.definitions.deleteGraph(id)
  assert.deepEqual(await next('workflows-changed'), {})
})
