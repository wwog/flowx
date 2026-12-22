import { mkdtempSync, rmSync } from 'node:fs'
import { join, relative } from 'node:path'
import type { Fiber, Kernel, PluginLike } from '@flowx/kernel'
import type { WorkflowsService } from '@flowx/runtime'
import { HttpError } from '@flowx/server'
import type { ResolvedHostConfig } from './config.ts'
import { reloadablePlugin } from './hot-contract.ts'
import { loadHostPlugin, resolvePluginConfig, type PluginManifest } from './loader.ts'
import { copyRevision, probePlugin, validatePluginDirectory } from './plugin-check.ts'

interface ClientModules {
  prepare(entry: { name: string; clientPath: string }): () => void
  remove(name: string): boolean
}

interface Revision {
  snapshot: PluginManifest
  plugin: PluginLike
  config: unknown
  requests: Set<object>
}
interface Live extends Revision {
  fiber: Fiber
}

function discard(dir: string) {
  try { rmSync(dir, { recursive: true, force: true }) }
  catch (error) { console.warn('Could not remove plugin revision', dir, error) }
}

function busy(message: string): never {
  throw new HttpError(409, 'PLUGIN_BUSY', message)
}

/** One controller per host. Only the plugin manager and startup path can switch revisions. */
export class HotPlugins {
  private readonly kernel: Kernel
  private readonly host: ResolvedHostConfig
  private readonly manifests: PluginManifest[]
  private readonly live = new Map<string, Live>()
  private readonly shutdown = new AbortController()
  private readonly blocked = new Set<string>()
  private readonly failures = new Map<string, string>()
  private starting = true

  constructor(kernel: Kernel, host: ResolvedHostConfig, manifests: PluginManifest[]) {
    this.kernel = kernel
    this.host = host
    this.manifests = manifests
  }

  ready() { this.starting = false }
  get writable() { return !this.starting && !this.shutdown.signal.aborted }
  failure(name: string) { return this.failures.get(name) }

  async initialize(source: PluginManifest) {
    try {
      await this.change(source.name, source, () => {}, { startup: true })
    } catch (error) {
      // Never resume a non-terminal journal with a missing implementation.
      const workflows = this.kernel.getService<WorkflowsService>('workflows')
      if (workflows && !workflows.canChangePlugins?.()) throw error
      this.manifests.splice(this.manifests.indexOf(source), 1)
      const reason = error instanceof Error ? error.message : String(error)
      this.failures.set(source.name, reason)
      console.error('[flowx] skipped hot plugin', source.name, reason)
    }
  }

  stop() { this.shutdown.abort() }
  dispose() {
    for (const rev of this.live.values()) discard(rev.snapshot.dir)
    this.live.clear()
  }
  has(name: string) { return this.live.has(name) }

  private guard(name: string, startup: boolean) {
    this.shutdown.signal.throwIfAborted()
    if (startup) return
    if (this.starting || this.blocked.has(name)) busy('插件尚未就绪或清理失败，请检查后重启')
    const current = this.live.get(name)
    if (current?.requests.size) busy('插件仍有正在处理的请求，请稍后重试')
    const services = this.kernel.pluginServices()
    const owner = services.find(p => p.name === name)
    if (owner && !current) busy('此插件未以热加载模式启动，需重启')
    if (owner && services.some(p => p !== owner && p.requires.some(s => owner.provides.includes(s)))) {
      busy('其他插件依赖该插件提供的服务，无法热切换')
    }
    const workflows = this.kernel.getService<WorkflowsService>('workflows')
    if (workflows && !workflows.canChangePlugins?.()) busy('存在未结束的工作流，请结束后重试')
  }

  private async prepare(source: PluginManifest, startup: boolean, signal: AbortSignal): Promise<Revision> {
    const dir = mkdtempSync(join(this.host.dataDir, '.plugin-revision-'))
    try {
      copyRevision(source.dir, dir)
      const snapshot = validatePluginDirectory(dir)
      if (snapshot.name !== source.name || !snapshot.hotReload) throw new Error('Plugin manifest changed')
      const config = resolvePluginConfig(snapshot, this.host, [])
      const report = await probePlugin(dir, 'test', { config, signal })
      signal.throwIfAborted()
      if (!report.ok) throw new HttpError(400, 'PLUGIN_TEST_FAILED', `${report.phase}: ${report.error}`)
      const requests = new Set<object>()
      const plugin = reloadablePlugin(await loadHostPlugin(snapshot), requests, startup)
      return { snapshot, plugin, config, requests }
    } catch (error) {
      discard(dir)
      throw error
    }
  }

  private start(rev: Revision): Live {
    const before = this.kernel.errors.length
    // Detached fibers are still kernel-owned, without retaining every old version on root.
    const fiber = this.kernel.createFiber(undefined, rev.plugin, structuredClone(rev.config))
    if (fiber.state !== 'active' || this.kernel.errors.length !== before) {
      fiber.dispose()
      const error = fiber.error ?? this.kernel.errors[before]?.error ?? new Error('Missing plugin dependencies')
      // Failure is reported to the caller. Keep errors of other fibers fatal during startup.
      for (let i = this.kernel.errors.length - 1; i >= before; i--) {
        if (this.kernel.errors[i]!.fiberId === fiber.id) this.kernel.errors.splice(i, 1)
      }
      throw error
    }
    return { ...rev, fiber }
  }

  // Prepare asynchronously while the old fiber and files are untouched. Recheck
  // after the last await. No other request can enter between disposal and commit.
  async change(name: string, source: PluginManifest | undefined, commit: () => void,
    options: { signal?: AbortSignal; startup?: boolean; installedDir?: string } = {}) {
    const startup = !!options.startup
    const signal = options.signal ? AbortSignal.any([this.shutdown.signal, options.signal]) : this.shutdown.signal
    const previous = this.live.get(name)
    this.guard(name, startup)
    const next = source ? await this.prepare(source, startup, signal) : undefined
    let replacement: Live | undefined
    let switching = false
    let publish: (() => void) | undefined
    try {
      signal.throwIfAborted()
      this.guard(name, startup)
      if (next?.plugin.inject?.some(dep => !this.kernel.hasService(dep))) {
        throw new Error('Missing required host service: ' + next.plugin.inject.join(', '))
      }
      const modules = this.kernel.getService<ClientModules>('clientModules')
      if (next?.snapshot.client) {
        if (!modules) throw new Error('Missing clientModules service')
        publish = modules.prepare({ name, clientPath: next.snapshot.client })
      } else if (previous?.snapshot.client) publish = () => modules?.remove(name)
      switching = true
      const errors = this.kernel.errors.length
      previous?.fiber.dispose()
      if (this.kernel.errors.length !== errors) {
        this.blocked.add(name)
        throw new Error('Plugin cleanup failed. Restart required')
      }
      if (next) replacement = this.start(next)
      commit()
    } catch (error) {
      try {
        if (switching) {
          replacement?.fiber.dispose()
          this.live.delete(name)
          if (previous) this.live.set(name, this.start(previous))
        }
      } catch (rollback) {
        this.blocked.add(name)
        this.failures.set(name, '恢复插件失败，请重启')
        if (previous && !this.live.has(name)) {
          discard(previous.snapshot.dir)
          if (previous.snapshot.client) this.kernel.getService<ClientModules>('clientModules')?.remove(name)
        }
        throw new HttpError(500, 'PLUGIN_ROLLBACK_FAILED', `恢复插件失败，请重启：${String(rollback)}`)
      } finally {
        if (next) discard(next.snapshot.dir)
      }
      throw error
    }
    if (replacement) this.live.set(name, replacement)
    else this.live.delete(name)
    this.failures.delete(name)
    publish?.()
    if (previous) discard(previous.snapshot.dir)
    if (!startup) {
      const index = this.manifests.findIndex(m => m.name === name)
      if (index >= 0) this.manifests.splice(index, 1)
      if (source) {
        const dir = options.installedDir ?? source.dir
        const path = (file: string) => join(dir, relative(source.dir, file))
        this.manifests.push({ ...source, dir, entry: path(source.entry!), client: source.client && path(source.client) })
      }
      this.kernel.emit('flowx/nodes-changed')
    }
  }
}
