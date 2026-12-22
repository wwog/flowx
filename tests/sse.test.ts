import test from 'node:test'
import assert from 'node:assert/strict'
import { makeTempDir, writeSteps } from './helpers.ts'
import { startExampleHost } from './host-helpers.ts'

test('GET /api/events streams hello + run-event SSE notifications and requires the token', async (t) => {
  const workflowDir = makeTempDir('sse-')
  writeSteps(workflowDir, 'sse-test', ['delay', { durationMs: 1 }])
  const th = await startExampleHost({ workflowDir })
  t.after(async () => {
    await th.host.stop()
  })

  assert.equal((await fetch(`${th.base}/api/events`)).status, 401)

  const controller = new AbortController()
  t.after(() => controller.abort())
  const response = await fetch(`${th.base}/api/events`, {
    headers: { authorization: `Bearer ${th.token}` },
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

  controller.abort()
  await Promise.resolve()
})
