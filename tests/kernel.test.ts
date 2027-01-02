import test from 'node:test'
import assert from 'node:assert/strict'
import { createKernel, type Context } from '../packages/kernel/src/index.ts'
import { expectFields, expectLength } from './assertions.ts'

test('kernel: inject waits for a provider, unloads consumers when it disappears, and re-applies when it returns', () => {
  const kernel = createKernel()
  let started = 0
  let stopped = 0

  const consumer = kernel.rootContext.plugin({
    name: 'consumer',
    inject: ['a'],
    apply(ctx) {
      started += 1
      ctx.provide('b', { derived: true })
      ctx.effect(() => () => {
        stopped += 1
      })
    },
  })
  assert.equal(started, 0)
  assert.equal(kernel.hasService('b'), false)

  const provider = kernel.rootContext.plugin({
    name: 'provider',
    apply(ctx) {
      ctx.provide('a', { value: 1 })
    },
  })
  assert.equal(started, 1)
  assert.equal(kernel.hasService('b'), true)
  assert.deepEqual(kernel.rootContext.get('b'), { derived: true })
  assert.equal(consumer.state, 'active')
  assert.equal(provider.state, 'active')

  provider.dispose()
  assert.equal(stopped, 1)
  assert.equal(kernel.hasService('a'), false)
  assert.equal(kernel.hasService('b'), false)
  assert.equal(consumer.state, 'pending')

  const providerAgain = kernel.rootContext.plugin({
    name: 'provider-again',
    apply(ctx) {
      ctx.provide('a', { value: 2 })
    },
  })
  assert.equal(started, 2)
  assert.equal(kernel.hasService('b'), true)
  assert.equal(consumer.state, 'active')
  assert.equal(providerAgain.state, 'active')

  kernel.shutdown()
  assert.equal(stopped, 2)
  expectLength(kernel.serviceNames(), 0)
})

test('kernel: effects and event listeners belong to the applying fiber and are cleaned up on dispose', () => {
  const kernel = createKernel()
  const log: string[] = []
  const fiber = kernel.rootContext.plugin({
    name: 'listener',
    apply(ctx) {
      ctx.provide('probe', { ok: true })
      ctx.effect(() => {
        log.push('setup')
        return () => log.push('cleanup')
      })
      ctx.on('probe/ping', (value: unknown) => log.push(`ping:${String(value)}`))
      ctx.effect(() => () => log.push('cleanup-2'))
    },
  })
  kernel.emit('probe/ping', 1)
  assert.deepEqual(log, ['setup', 'ping:1'])
  assert.deepEqual(kernel.rootContext.get('probe'), { ok: true })

  fiber.dispose()
  kernel.emit('probe/ping', 2)
  assert.equal(kernel.hasService('probe'), false)
  assert.deepEqual(log, ['setup', 'ping:1', 'cleanup-2', 'cleanup'])
  assert.equal(kernel.rootContext.get('probe'), undefined)
  kernel.shutdown()
})

test('kernel: config is parsed before apply, and invalid config never creates a running fiber', () => {
  const kernel = createKernel()
  const seen: unknown[] = []
  const schema = {
    safeParse(value: unknown) {
      if (typeof value === 'object' && value !== null && (value as { n?: unknown }).n === 1) {
        return { success: true, data: value }
      }
      return { success: false, error: new Error('n must be 1') }
    },
  }
  const plugin = {
    name: 'configured',
    Config: schema,
    apply(ctx: { config: unknown }) {
      seen.push(ctx.config)
    },
  }
  assert.throws(() => kernel.rootContext.plugin(plugin, { n: 2 }), /invalid config/)
  expectLength(seen, 0)
  kernel.rootContext.plugin(plugin, { n: 1 })
  assert.deepEqual(seen, [{ n: 1 }])
  expectLength(kernel.errors, 0)
  kernel.shutdown()
})

test('kernel: a throwing apply is reported and does not leave partial services behind', () => {
  const kernel = createKernel()
  const originalError = console.error
  console.error = () => undefined
  try {
    const fiber = kernel.rootContext.plugin({
      name: 'broken',
      apply(ctx) {
        ctx.provide('broken-service', 1)
        throw new Error('boom')
      },
    })
    assert.equal(fiber.state, 'failed')
    assert.equal(kernel.hasService('broken-service'), false)
    expectLength(kernel.errors, 1)
    assert.equal(kernel.errors[0]!.pluginName, 'broken')
  } finally {
    console.error = originalError
  }
  kernel.shutdown()
})

test('a stopped, reactivated or disposed plugin cannot register resources from stale contexts', () => {
  const kernel = createKernel()
  const root = kernel.rootContext
  const supply = () => root.plugin({ apply(ctx) { ctx.provide('dep', true) } })
  const provider = supply()
  const consumer = root.plugin({ inject: ['dep'], apply(ctx) { ctx.provide('live', true) } })
  const old = consumer.ctx
  let effects = 0
  const leaked = () => { effects++ }
  function check(ctx: typeof old) {
    assert.throws(() => ctx.provide('leak', true), /inactive/)
    assert.throws(() => ctx.on('leak', leaked), /inactive/)
    assert.throws(() => ctx.effect(leaked), /inactive/)
    assert.throws(() => ctx.plugin({ apply: leaked }), /inactive/)
    root.emit('leak')
    assert.equal(kernel.hasService('leak'), false)
    assert.equal(effects, 0)
  }
  provider.dispose()
  check(old)
  supply()
  check(old)
  old.dispose()
  assert.equal(kernel.hasService('live'), true)
  const active = consumer.ctx
  active.effect(() => { active.dispose(); return leaked })
  assert.equal(effects, 1)
  effects = 0
  check(active)
  kernel.shutdown()
})

test('an apply error respects permanent disposal and prevents a stopped fiber from retrying', t => {
  t.mock.method(console, 'error', () => {})
  const kernel = createKernel()
  const error = new Error('during apply')
  const disposed = kernel.rootContext.plugin({ apply(ctx) { ctx.dispose(); throw error } })
  let attempts = 0
  const stopped = kernel.rootContext.plugin({ apply(ctx) {
    if (++attempts === 1) { ctx.fiber.stop(); throw error }
  } })
  expectFields(disposed, { state: 'disposed', error })
  expectFields(stopped, { state: 'failed', error })
  assert.equal(attempts, 1)
  kernel.shutdown()
})

test('manual unsubscribe cannot remove a later registration of the same callback', () => {
  const kernel = createKernel()
  const old = kernel.rootContext.plugin({ apply() {} })
  const next = kernel.rootContext.plugin({ apply() {} })
  let calls = 0
  const tick = () => { calls++ }
  const off = old.ctx.on('tick', tick)
  off()
  old.ctx.on('tick', tick)
  next.ctx.on('tick', tick)
  kernel.emit('tick')
  assert.equal(calls, 1)
  calls = 0
  off()
  old.dispose()
  kernel.emit('tick')
  assert.equal(calls, 1)
  const stale = kernel.on('tick', tick)
  kernel.shutdown()
  kernel.on('tick', tick)
  stale()
  kernel.emit('tick')
  assert.equal(calls, 2)
  kernel.shutdown()
})

test('manual stop finishes teardown before a service can reactivate its owner', () => {
  const kernel = createKernel()
  const trace: string[] = []
  const provider = kernel.rootContext.plugin({
    apply(ctx) {
      trace.push('start')
      ctx.effect(() => () => { trace.push('finish') })
      ctx.provide('context', ctx)
    },
  })
  provider.stop()
  assert.deepEqual(trace, ['start', 'finish', 'start'])
  assert.equal(kernel.getService('context'), provider.ctx)
  kernel.shutdown()
})

test('kernel: long chains converge at the root and inside a single plugin activation', () => {
  for (const nested of [false, true]) {
    const kernel = createKernel()
    const root = kernel.rootContext
    function apply(owner: Context) {
      for (let i = 1005; i > 0; i--) {
        owner.plugin({ inject: [`s${i - 1}`], apply(ctx) { ctx.provide(`s${i}`, i) } })
      }
      owner.provide('s0', 0)
    }
    if (nested) root.plugin({ apply })
    else apply(root)
    assert.equal(root.get('s1005'), 1005)
    kernel.shutdown()
  }
})

test('kernel: repeated self-restart and unbounded plugin creation still fail', () => {
  const kernel = createKernel()
  const root = kernel.rootContext
  function repeat() { root.plugin({ apply: repeat }) }
  assert.throws(() => root.plugin({ apply(ctx) { ctx.fiber.stop() } }), /did not converge/)
  assert.throws(repeat, /did not converge/)
  kernel.shutdown()
})

test('kernel: replacement during apply releases consumers before binding the new service', () => {
  const kernel = createKernel()
  const root = kernel.rootContext
  const provider = root.plugin({ apply(ctx) { ctx.provide('clock', 1) } })
  const trace: number[] = []
  root.plugin({ inject: ['clock'], apply(ctx) {
    const clock = ctx.get<number>('clock')!
    trace.push(clock)
    ctx.effect(() => () => { trace.push(-clock) })
    ctx.provide('time', clock)
  } })
  root.plugin({ apply() { provider.dispose(); root.provide('clock', 2) } })
  assert.deepEqual(trace, [1, -1, 2])
  assert.equal(root.get('time'), 2)
  kernel.shutdown()
})

test('kernel: wait for transitive withdrawals before activating a newly eligible consumer', t => {
  const kernel = createKernel()
  t.after(() => kernel.shutdown())
  const root = kernel.rootContext
  const provider = root.plugin({ apply(ctx) { ctx.provide('source', 1) } })
  const seen: number[] = []
  // This consumer is earlier in registration order than both intermediate services.
  root.plugin({ inject: ['gate', 'derived'], apply(ctx) { seen.push(ctx.get<number>('derived')!) } })
  root.plugin({ inject: ['middle'], apply(ctx) { ctx.provide('derived', ctx.get('middle')) } })
  root.plugin({ inject: ['source'], apply(ctx) { ctx.provide('middle', ctx.get('source')) } })
  root.plugin({ apply(ctx) {
    provider.dispose()
    ctx.provide('source', 2)
    ctx.provide('gate', true)
  } })
  assert.deepEqual(seen, [2])
})

test('kernel: a withdrawal during a batch takes priority over later activations', t => {
  const kernel = createKernel()
  t.after(() => kernel.shutdown())
  const root = kernel.rootContext
  const provider = root.plugin({ apply(ctx) { ctx.provide('source', 1) } })
  root.plugin({ inject: ['source'], apply(ctx) { ctx.provide('derived', ctx.get('source')) } })
  root.plugin({ inject: ['go'], apply() { provider.dispose() } })
  const seen: number[] = []
  root.plugin({ inject: ['go', 'derived'], apply(ctx) { seen.push(ctx.get<number>('derived')!) } })
  root.provide('go', true)
  assert.deepEqual(seen, [])
  root.provide('source', 2)
  assert.deepEqual(seen, [2])
})

test('kernel: registration order breaks ties across services and invalid dependencies never start', () => {
  const kernel = createKernel()
  const root = kernel.rootContext
  const trace: string[] = []
  assert.throws(() => root.plugin({ inject: 'a' as unknown as string[], apply() { trace.push('invalid') } }), /inject/)
  for (const name of ['a', 'b']) root.plugin({ inject: [name], apply() { trace.push(name) } })
  root.plugin({ apply(ctx) { ctx.provide('b', 2); ctx.provide('a', 1) } })
  assert.deepEqual(trace, ['a', 'b'])
  kernel.shutdown()
})
