import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { createKernel } from '@flowx/kernel'
import { pluginStorage } from './storage.ts'
import { NodesRegistry, prepareSuspension, validateNodeValue, type AnyNodeDefinition } from '@flowx/runtime'
import { readPluginManifest, loadHostPlugin } from './loader.ts'
import { reloadablePlugin } from './hot-contract.ts'
import type { ProbeReport } from './plugin-check.ts'

async function execute(node: AnyNodeDefinition, input: unknown, report: ProbeReport) {
  const parsed = validateNodeValue(node, 'input', input)
  const suspended = new Error('suspended')
  const runId = 'probe-' + randomUUID()
  try {
    const value = await node.execute(parsed, {
      runId, callIndex: 0, attempt: 1, idempotencyKey: runId + ':0',
      signal: new AbortController().signal,
      suspend(payload) {
        report.suspended = prepareSuspension(node, payload).payload
        throw suspended
      },
    })
    if ('suspended' in report) throw new Error('execute must not return after suspend')
    report.output = validateNodeValue(node, 'output', value)
  } catch (error) {
    if (error !== suspended) throw error
  }
}

async function test(): Promise<ProbeReport> {
  const options = JSON.parse(readFileSync(0, 'utf8'))
  if (options.config && typeof options.config === 'object' && 'dataDir' in options.config) {
    mkdirSync('data')
    options.config.dataDir = join(process.cwd(), 'data')
  }
  const manifest = readPluginManifest('plugin')
  const kernel = createKernel(ctx => pluginStorage(ctx, ':memory:'))
  const ctx = kernel.rootContext
  const nodes = new NodesRegistry(ctx)
  const routes = new Set<string>()
  ctx.provide('nodes', nodes)
  ctx.provide('server', {
    route(method: string, path: string, handler: unknown) {
      const key = method.toUpperCase() + ' ' + path
      if (routes.has(key) || typeof handler !== 'function') throw new Error('Duplicate or invalid route: ' + key)
      return kernel.currentFiber!.ctx.effect(() => {
        routes.add(key)
        return () => { routes.delete(key) }
      })
    },
  })
  // A tunnel plugin may register during a probe, but cannot start live pairing.
  if (!manifest.hotReload) {
    const unavailable = () => { throw new Error('Device linking unavailable during plugin test') }
    ctx.provide('deviceLink', {
      status: () => ({ lan: false, remote: 'unavailable', durationHours: 720 }),
      openTunnel: unavailable, set: unavailable,
    })
  }
  // Hot connectors only register during preflight. Never signal host-ready,
  // open credentials, poll external services or run a workflow here.
  const apps = new Set<string>()
  if (manifest.hotReload) {
    ctx.provide('apps', {
      register({ id }: { id: string }) {
        if (!id || apps.has(id)) throw new Error('Duplicate or invalid app: ' + id)
        return kernel.currentFiber!.ctx.effect(() => {
          apps.add(id)
          return () => { apps.delete(id) }
        })
      },
    })
    // A probe may register public capabilities but never receives a live session.
    const capabilities = new Set<string>()
    ctx.provide('discovery', {
      register({ name }: { name: string }) {
        if (!name || capabilities.has(name)) throw new Error('Duplicate or invalid capability: ' + name)
        return ctx.kernel.currentFiber!.ctx.effect(() => {
          capabilities.add(name)
          return () => { capabilities.delete(name) }
        })
      },
    })
    ctx.provide('definitions', {})
    ctx.provide('workflows', {})
  }
  const baseline = new Set(kernel.serviceNames())
  const report: ProbeReport = { ok: false, phase: 'import' }
  try {
    const plugin = await loadHostPlugin(manifest)
    report.phase = 'apply'
    if (plugin.apply.constructor.name === 'AsyncFunction') throw new Error('Plugin apply must be synchronous')
    const fiber = ctx.plugin(manifest.hotReload ? reloadablePlugin(plugin, new Set()) : plugin, options.config)
    if (fiber.state === 'pending') throw new Error('Missing test services: ' + fiber.inject.filter(s => !kernel.hasService(s)).join(', '))
    if (fiber.state !== 'active') throw fiber.error ?? new Error('Plugin did not start')
    if (kernel.errors.length) throw kernel.errors[0]!.error
    report.nodes = nodes.list().map(node => node.name)
    report.services = kernel.serviceNames().filter(s => !baseline.has(s))
    report.routes = [...routes]
    if (options.node) {
      report.phase = 'execute'
      const node = nodes.get(options.node)
      if (!node) throw new Error('Unknown node: ' + options.node)
      await execute(node, options.input, report)
    }
    report.phase = 'cleanup'
    fiber.dispose()
    if (kernel.errors.length) throw kernel.errors[0]!.error
    if (nodes.list().length || routes.size || apps.size || kernel.serviceNames().length !== baseline.size) {
      throw new Error('Plugin left registered resources after disposal')
    }
    await new Promise<void>(resolve => setImmediate(resolve))
    const leaks = process.getActiveResourcesInfo().filter(name => ['Timeout', 'TCPServerWrap', 'FSEventWrap'].includes(name))
    if (leaks.length) throw new Error('Resources still active after disposal: ' + leaks.join(', '))
    report.phase = 'tested'
    report.ok = true
  } catch (error) {
    report.error = (error instanceof Error ? error.message : String(error)).slice(0, 2048)
  } finally {
    kernel.shutdown()
  }
  return report
}

const result = await test()
await new Promise<void>(resolve => setImmediate(resolve))
writeFileSync(3, JSON.stringify(result))
process.exit(0)
