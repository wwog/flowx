import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { mkdirSync } from 'node:fs'
import { z } from '../packages/sdk/src/index.ts'
import { LocalBlobStore } from '../packages/blobs/src/index.ts'
import { createCoreHarness, makeTempDir, writeSteps } from './helpers.ts'

test('LocalBlobStore: content-addressed writes, dedupe, and path validation', (t) => {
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

test('runtime offloads large inputs/outputs to ctx.blobs and hydrates views, events, and replay', async (t) => {
  const dir = makeTempDir('blobs-runtime-')
  const workflows = join(dir, 'workflows')
  mkdirSync(workflows, { recursive: true })
  writeSteps(workflows, 'big', ['big', { text: '{{input.text}}' }])

  const harness = createCoreHarness(dir, {
    workflowDir: workflows,
    nodes: [
      {
        name: 'big',
        effect: 'pure',
        input: z.object({ text: z.string() }),
        output: z.object({ text: z.string() }),
        execute(input) {
          return { text: input.text + input.text }
        },
      },
    ],
  })
  t.after(() => harness.cleanup())

  const blobDirectory = join(dir, 'blobs')
  const blobs = new LocalBlobStore(blobDirectory)
  harness.ctx.plugin({ name: 'test-blobs', apply(ctx) { ctx.provide('blobs', blobs) } })

  const big = 'abcdefghij'.repeat(8000) // 80k chars, well over the 32 KiB threshold
  const { runId } = await harness.workflows.start('big', { text: big })
  await harness.workflows.waitForIdle()
  const view = await harness.workflows.get(runId)
  assert.equal(view?.status, 'completed')
  assert.equal((view?.input as { text: string }).text, big)
  assert.equal((view?.output as { text: string }).text, big + big)
  assert.equal((view?.output as { text: string }).text.length, big.length * 2)

  const rawEvents = harness.store.read(runId)
  const rawCreated = rawEvents.find((event) => event.type === 'run/created')!
  assert.equal(typeof (rawCreated.data.input as Record<string, unknown>)['$flowxBlob'], 'string')
  const rawCompleted = rawEvents.find((event) => event.type === 'step/completed')!
  assert.equal(typeof (rawCompleted.data.output as Record<string, unknown>)['$flowxBlob'], 'string')
  const rawFinal = rawEvents.find((event) => event.type === 'run/completed')!
  assert.equal(typeof (rawFinal.data.output as Record<string, unknown>)['$flowxBlob'], 'string')
  assert.ok(readdirSync(blobDirectory).length > 0)

  // getEvents must be hydrated too; no blob marker should leak to callers.
  const hydrated = await harness.workflows.getEvents(runId)
  assert.equal((hydrated.find((event) => event.type === 'run/completed')!.data.output as { text: string }).text, big + big)

  // A new kernel over the same data dir and blob dir replays/hydrates the run
  // without executing the node again (the run is already terminal).
  const second = createCoreHarness(dir, {
    workflowDir: workflows,
    blobsDir: blobDirectory,
    nodes: [
      {
        name: 'big',
        effect: 'pure',
        input: z.object({ text: z.string() }),
        output: z.object({ text: z.string() }),
        execute() {
          throw new Error('a terminal run must not execute the node during replay')
        },
      },
    ],
  })
  t.after(() => second.cleanup())
  const replayView = await second.workflows.get(runId)
  assert.equal((replayView?.input as { text: string }).text, big)
  assert.equal((replayView?.output as { text: string }).text, big + big)
  const replayEvents = await second.workflows.getEvents(runId)
  assert.equal(replayEvents.length, rawEvents.length)
})

test('runtime offloads large wait payloads and resume payloads and validates them after hydration', async (t) => {
  const dir = makeTempDir('blobs-wait-')
  const workflows = join(dir, 'workflows')
  mkdirSync(workflows, { recursive: true })
  writeSteps(workflows, 'wait-big', ['ask-big'])
  const harness = createCoreHarness(dir, {
    workflowDir: workflows,
    nodes: [
      {
        name: 'ask-big',
        effect: 'external',
        input: z.object({}),
        output: z.string(),
        execute(_input, exec) {
          exec.suspend({ question: 'q'.repeat(50000) })
        },
      },
    ],
  })
  t.after(() => harness.cleanup())
  harness.ctx.plugin({
    name: 'test-blobs-wait',
    apply(ctx) {
      ctx.provide('blobs', new LocalBlobStore(join(dir, 'blobs')))
    },
  })

  const { runId } = await harness.workflows.start('wait-big', {})
  await harness.workflows.waitForIdle()
  const wait = (await harness.workflows.listWaits({ onlyOpen: true }))[0]!
  assert.equal((wait.payload as { question: string }).question.length, 50000)
  const rawWaiting = harness.store
    .read(runId)
    .find((event) => event.type === 'step/waiting')!
  assert.equal(typeof (rawWaiting.data.payload as Record<string, unknown>)['$flowxBlob'], 'string')

  const answer = 'b'.repeat(50000)
  await harness.workflows.resume(wait.waitId, answer)
  await harness.workflows.waitForIdle()
  const view = await harness.workflows.get(runId)
  assert.equal(view?.status, 'completed')
  assert.equal(view?.output, answer)
  const rawResolved = harness.store
    .read(runId)
    .find((event) => event.type === 'wait/resolved')!
  assert.equal(typeof (rawResolved.data.payload as Record<string, unknown>)['$flowxBlob'], 'string')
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
  const h = createCoreHarness(dir, { workflowDir: dir, blobsDir: join(dir, 'empty'), nodes: [{
    name: 'ask', effect: 'external', input: z.object({}), output: z.boolean(), execute(_, exec) { exec.suspend('ok?') },
  }] })
  t.after(() => h.cleanup())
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
