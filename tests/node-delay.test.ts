import test from 'node:test'
import assert from 'node:assert/strict'
import * as delay from '../packages/node-delay/src/index.ts'
import { createCoreHarness, makeTempDir } from './helpers.ts'

test('delay validates milliseconds, waits, aborts and counts downtime on recovery', async (t) => {
  const harness = createCoreHarness(makeTempDir('delay-'))
  t.after(() => harness.cleanup())
  harness.ctx.plugin({ name: 'flowx-node-delay', ...delay })
  const node = harness.ctx.nodes.get('delay')!
  assert.equal(node.effect, 'idempotent')
  for (const durationMs of [-1, 0.5, '1', 2_147_483_648, undefined]) {
    assert.equal(node.input.safeParse({ durationMs }).success, false)
  }
  const controller = new AbortController()
  const exec = {
    signal: controller.signal, runId: 'run', callIndex: 1, attempt: 1,
    idempotencyKey: 'run:1', suspend(): never { throw new Error('unexpected suspend') },
  }
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10000 })
  const run = async (durationMs: number) => node.execute({ durationMs }, exec)
  assert.deepEqual(await run(0), { durationMs: 0 })
  let completed = false
  const pending = run(1000).then((output) => {
    completed = true
    return output
  })
  t.mock.timers.tick(999)
  await new Promise<void>((resolve) => setImmediate(resolve))
  assert.equal(completed, false)
  t.mock.timers.tick(1)
  assert.deepEqual(await pending, { durationMs: 1000 })

  harness.store.append('run', [{ type: 'step/started', data: { callIndex: 1 } }])
  t.mock.timers.tick(700)
  exec.attempt = 2
  const recovered = run(1000)
  await new Promise<void>((resolve) => setImmediate(resolve))
  t.mock.timers.tick(300)
  assert.deepEqual(await recovered, { durationMs: 1000 })

  exec.attempt = 1
  const cancelled = run(1000)
  controller.abort()
  await assert.rejects(cancelled, { name: 'AbortError' })
})
