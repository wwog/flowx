import test from 'node:test'
import assert from 'node:assert/strict'
import { createKernel } from '../packages/kernel/src/index.ts'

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
  assert.equal(kernel.serviceNames().length, 0)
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
  assert.equal(seen.length, 0)
  kernel.rootContext.plugin(plugin, { n: 1 })
  assert.deepEqual(seen, [{ n: 1 }])
  assert.equal(kernel.errors.length, 0)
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
    assert.equal(kernel.errors.length, 1)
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

test('manual unsubscribe cannot remove a later registration of the same callback', () => {
  const kernel = createKernel()
  const old = kernel.rootContext.plugin({ apply() {} })
  const next = kernel.rootContext.plugin({ apply() {} })
  let calls = 0
  const tick = () => { calls++ }
  const off = old.ctx.on('tick', tick)
  off()
  next.ctx.on('tick', tick)
  off()
  old.dispose()
  kernel.emit('tick')
  assert.equal(calls, 1)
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
