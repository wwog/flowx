import test from 'node:test'
import assert from 'node:assert/strict'
import { homedir, hostname, userInfo } from 'node:os'
import { basename, relative } from 'node:path'
import { makeTempDir, writeSteps } from './helpers.ts'
import { startExampleHost } from './host-helpers.ts'

test('Bash prompts show the resolved working folder without changing the journal or workflow output', async t => {
  const workflowDir = makeTempDir('terminal-folders-')
  writeSteps(workflowDir, 'folders',
    ['bash', { command: 'echo ready', cwd: '{{input.cwd}}' }],
    ['bash', { command: 'echo done', cwd: homedir() }])
  const th = await startExampleHost({ workflowDir })
  t.after(() => th.host.stop())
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
  const th = await startExampleHost({ workflowDir })
  t.after(() => th.host.stop())
  const { workflows } = th.host.ctx
  const { runId } = await workflows.start('shell')
  const path = '/api/runs/' + runId + '/terminal'
  const connect = async () => {
    const res = await fetch(th.base + path, { signal: AbortSignal.timeout(4000) })
    assert.equal(res.status, 200)
    assert.match(res.headers.get('content-type')!, /text\/event-stream/)
    const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader()
    let buffer = ''
    async function until(pattern: RegExp) {
      while (!pattern.test(buffer)) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += value
      }
      assert.match(buffer, pattern)
    }
    await until(/data: .*ready.*warning|data: .*warning.*ready/)
    const line = buffer.split('\n').filter(line => line.startsWith('data: ')).at(-1)!
    const result = JSON.parse(line.slice(6))
    assert.equal(result.runId, runId)
    assert.equal(result.callIndex, 1)
    assert.equal(result.attempt, 1)
    const chunks = result.chunks as { stream: string; chunk: string }[]
    assert.ok(chunks.some(c => c.stream === 'stdout' && c.chunk.endsWith('ready\n')))
    assert.ok(chunks.some(c => c.stream === 'stderr' && c.chunk === 'warning\n'))
    assert.ok(chunks.map(c => c.chunk).join('').length <= 8192)
    return { reader, until }
  }
  const first = await connect()
  assert.equal((await workflows.get(runId))!.status, 'running')
  await first.reader.cancel()
  const second = await connect()
  await workflows.cancel(runId)
  await second.until(/event: end/)
  assert.equal((await second.reader.read()).done, true)
  assert.equal((await th.url(path)).status, 204)
  await workflows.waitForIdle()
  assert.deepEqual((await workflows.getEvents(runId)).map(event => event.type),
    ['run/created', 'step/started', 'run/cancelled'])
})

test('GET /api/events streams hello + run-event SSE notifications directly', async (t) => {
  const workflowDir = makeTempDir('sse-')
  writeSteps(workflowDir, 'sse-test', ['delay', { durationMs: 1 }])
  const th = await startExampleHost({ workflowDir })
  t.after(async () => {
    await th.host.stop()
  })

  const controller = new AbortController()
  t.after(() => controller.abort())
  const response = await fetch(`${th.base}/api/events`, {
    signal: controller.signal,
  })
  assert.equal(response.status, 200)
  assert.match(response.headers.get('content-type') ?? '', /text\/event-stream/)
  assert.match(response.headers.get('cache-control') ?? '', /no-cache/)
  assert.ok(response.body)
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''

  const timeout = (): Promise<never> =>
    new Promise((_resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`SSE read timed out. Buffer: ${buffer}`)), 3000)
      timer.unref?.()
    })
  const readUntil = async (pattern: RegExp): Promise<string> => {
    while (!pattern.test(buffer)) {
      const result = await Promise.race([reader.read(), timeout()])
      if (result.done) break
      if (result.value) buffer += decoder.decode(result.value, { stream: true })
    }
    assert.match(buffer, pattern)
    return buffer
  }

  await readUntil(/event: hello\ndata: \{.*"now":/)

  const started = await th.url('/api/runs', {
    method: 'POST',
    body: { definitionId: 'sse-test', input: { name: 'sse' } },
  })
  assert.equal(started.status, 200)
  const { runId } = (await started.json()) as { runId: string }

  await readUntil(/event: run-event\ndata: .*"runId":"[^"]+"/)
  const blocks = buffer.split('\n\n')
  const runEventBlock = blocks.find(
    (block) => block.startsWith('event: run-event') && block.includes(runId),
  )
  assert.ok(runEventBlock, 'a run-event block for the new run must be present')
  const dataLine = runEventBlock.split('\n').find((line) => line.startsWith('data: '))
  assert.ok(dataLine)
  const payload = JSON.parse(dataLine.slice('data: '.length)) as {
    runId: string
    seq: number
    type: string
    ts: string
  }
  assert.equal(payload.runId, runId)
  assert.equal(payload.seq, 1)
  assert.equal(payload.type, 'run/created')
  assert.match(payload.ts, /^\d{4}-\d{2}-\d{2}T/)

  await th.host.ctx.workflows.waitForIdle()
  // Wait for the run to complete over SSE too: the notification stream
  // reports run-level events in order.
  await readUntil(/event: run-event\ndata: .*"type":"run\/completed"/)

  th.host.ctx.emit('flowx/nodes-changed')
  await readUntil(/event: nodes-changed\ndata: \{\}/)
  controller.abort()
  await Promise.resolve()
})
