import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { z } from '../packages/sdk/src/index.ts'
import { LocalBlobStore } from '../packages/blobs/src/index.ts'
import { createCoreHarness, coreFor, echoNode, makeTempDir, writeSteps } from './helpers.ts'

test('LocalBlobStore: content-addressed writes, dedupe, and path validation', () => {
  const dir = makeTempDir('blobs-store-')
  const store = new LocalBlobStore(dir)
  const first = store.put('hello blob')
  const second = store.put(Buffer.from('hello blob'))
  const expected = createHash('sha256').update('hello blob').digest('hex')
  assert.equal(first.id, expected)
  assert.equal(second.id, expected)
  assert.equal(first.size, 10)
  assert.equal(store.getText(expected), 'hello blob')
  assert.equal(Buffer.from(store.get(expected)).toString('utf8'), 'hello blob')
  assert.equal(store.has(expected), true)
  assert.equal(store.has('0'.repeat(64)), false)
  assert.equal(readdirSync(dir).length, 1, 'identical content must not be stored twice')
  assert.throws(() => store.get('../../etc/passwd'), /invalid blob id/)
  assert.throws(() => store.get('0'.repeat(64)), /not found/)
  assert.equal(store.has('../../etc/passwd'), false)
})

test('large data is stored once per value and hydrated in views, events and after restart', async t => {
  const dir = makeTempDir()
  const blobsDir = join(dir, 'blobs')
  writeSteps(dir, 'big', ['echo', { text: '{{input.text}}' }])
  const execute = t.mock.fn(({ text }: { text: string }) => ({ text: text + text }))
  const nodes = [{ ...echoNode, execute }]
  const first = createCoreHarness(dir, { workflowDir: dir, nodes })
  const blobs = new LocalBlobStore(blobsDir)
  first.ctx.plugin({ name: 'test-blobs', apply(ctx) { ctx.provide('blobs', blobs) } })

  const text = '大'.repeat(20000) // Under 32K characters, over 32 KiB.
  const input = { text }
  const output = { text: text + text }
  const trigger = { type: 'workflow', parentRunId: 'parent', detail: text }
  const { runId } = await first.workflows.start('big', input, { trigger })
  await first.workflows.waitForIdle()
  const view = await first.workflows.get(runId)
  assert.equal(view?.status, 'completed')
  assert.deepEqual(view.input, input)
  assert.deepEqual(view.output, output)
  assert.deepEqual(view.trigger, trigger)
  const stored = first.store.read(runId)
  const events = await first.workflows.getEvents(runId)
  for (const [index, field, value] of [
    [0, 'input', input], [0, 'trigger', trigger], [1, 'input', input],
    [2, 'output', output], [3, 'output', output],
  ] as const) {
    const bytes = JSON.stringify(value)
    assert.deepEqual(stored[index]!.data[field], {
      $flowxBlob: createHash('sha256').update(bytes).digest('hex'), $flowxBlobBytes: Buffer.byteLength(bytes),
    })
    assert.deepEqual(events[index]!.data[field], value)
  }
  assert.equal(readdirSync(blobsDir).length, 3)
  first.cleanup()

  const next = coreFor(t, dir, { blobsDir, nodes })
  await next.workflows.waitForIdle()
  assert.equal(execute.mock.callCount(), 1)
  assert.deepEqual(await next.workflows.get(runId), view)
  assert.deepEqual(await next.workflows.getEvents(runId), events)
  const summaries = await next.workflows.listSummaries()
  assert.deepEqual(summaries[0]!.trigger, { type: 'workflow', parentRunId: 'parent' })
  next.store.listSummaries = undefined
  assert.deepEqual(await next.workflows.listSummaries(), summaries)
})

test('wait and resume payloads are offloaded, validated and hydrated', async t => {
  const dir = makeTempDir()
  writeSteps(dir, 'wait-big', ['ask-big'])
  const question = 'q'.repeat(50000)
  const { workflows, store } = coreFor(t, dir, { blobsDir: join(dir, 'blobs'), nodes: [{
    name: 'ask-big', effect: 'external', input: z.object({}), output: z.string(),
    execute(_input, exec) { exec.suspend({ question }) },
  }] })
  const { runId } = await workflows.start('wait-big', {})
  await workflows.waitForIdle()
  const [wait] = await workflows.listWaits({ onlyOpen: true })
  assert.deepEqual(wait!.payload, { question })
  const answer = 'b'.repeat(50000)
  await assert.rejects(workflows.resume(wait!.waitId, false), { code: 'SCHEMA_VALIDATION' })
  await workflows.resume(wait!.waitId, answer)
  await workflows.waitForIdle()
  const view = await workflows.get(runId)
  assert.equal(view?.status, 'completed')
  assert.equal(view.output, answer)
  const raw = store.read(runId)
  for (const type of ['step/waiting', 'wait/resolved']) {
    const payload = raw.find(e => e.type === type)!.data.payload
    assert.equal(typeof (payload as Record<string, unknown>).$flowxBlob, 'string')
  }
})

test('missing terminal blobs do not block recovery, schedule metadata or unrelated waits', async t => {
  const dir = makeTempDir()
  writeSteps(dir, 'archived', ['large'])
  writeSteps(dir, 'pending', ['ask'])
  const first = createCoreHarness(dir, { workflowDir: dir, blobsDir: join(dir, 'old'), nodes: [{
    name: 'large', effect: 'pure', input: z.object({}), output: z.string(), execute: () => 'x'.repeat(40000),
  }] })
  const { runId } = await first.workflows.start('archived', {}, { runId: '000-archive' })
  await first.workflows.waitForIdle()
  first.cleanup()
  const h = coreFor(t, dir, { blobsDir: join(dir, 'empty'), nodes: [{
    name: 'ask', effect: 'external', input: z.object({}), output: z.boolean(), execute(_, exec) { exec.suspend('ok?') },
  }] })
  assert.equal((await h.workflows.listSummaries())[0]!.status, 'completed')
  await assert.rejects(h.workflows.get(runId), { code: 'BLOB_UNAVAILABLE' })
  const next = await h.workflows.start('pending')
  await h.workflows.waitForIdle()
  const [wait] = await h.workflows.listWaits({ onlyOpen: true })
  await h.workflows.resume(wait!.waitId, true)
  await h.workflows.waitForIdle()
  assert.equal((await h.workflows.list({ definitionId: 'pending' }))[0]?.runId, next.runId)
  assert.equal(await h.workflows.canChangePlugins!(), true)
})
