import { mkdtempSync, rmSync } from 'node:fs'
import { join, relative } from 'node:path'
import type { Fiber, Kernel, PluginLike } from '@flowx/kernel'
import type { NodesService, WorkflowsService } from '@flowx/runtime'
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
  routeGroup: object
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

class CleanupFailed extends Error {}

function unload(fiber: Fiber) {
  fiber.dispose()
  if (fiber.cleanupFailed) throw new CleanupFailed()
}

/** One controller per host. Only the plugin manager and startup path can switch revisions. */
export class HotPlugins {
  private readonly kernel: Kernel
  private readonly host: ResolvedHostConfig
  private readonly manifests: Map<string, PluginManifest>
  private readonly live = new Map<string, Live>()
  private readonly shutdown = new AbortController()
  private readonly blocked = new Set<string>()
  private readonly failures = new Map<string, string>()
  private starting = true

  constructor(kernel: Kernel, host: ResolvedHostConfig, manifests: PluginManifest[]) {
    this.kernel = kernel
    this.host = host
    this.manifests = new Map(manifests.map(plugin => [plugin.name, plugin]))
  }

  ready() { this.starting = false }
  get writable() { return !this.starting && !this.shutdown.signal.aborted }
  failure(name: string) { return this.failures.get(name) }

  async initialize(source: PluginManifest) {
    try {
      await this.change(source.name, source, () => {}, { startup: true })
    } catch (error) {
      // Never resume a non-terminal journal with a missing implementation.
      if (this.blocked.has(source.name)) throw error
      const workflows = this.kernel.getService<WorkflowsService>('workflows')
      if (workflows && !workflows.canChangePlugins?.()) throw error
      this.manifests.delete(source.name)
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
  snapshotDirectory(name: string) { return this.live.get(name)?.snapshot.dir }
  hasRevision(name: string) { return this.live.has(name) }
  active(name: string) { return this.manifests.has(name) }
  list() { return [...this.manifests.values()] }

  // Client-only changes share the same host catalog as mixed revisions.
  changeClient(name: string, manifest?: PluginManifest): boolean {
    const modules = this.kernel.getService<ClientModules>('clientModules')
    if (!modules) return false
    if (manifest) {
      if (manifest.entry || !manifest.client) return false
      modules.prepare({ name, clientPath: manifest.client })()
      this.manifests.set(name, manifest)
    } else {
      modules.remove(name)
      if (this.manifests.get(name)?.entry) return false
      this.manifests.delete(name)
    }
    return true
  }

  // Check host constraints before asking the runtime to cancel any work.
  checkUnload(name: string) {
    this.shutdown.signal.throwIfAborted()
    if (this.starting || this.blocked.has(name)) busy('插件尚未就绪或清理失败，请检查后重启')
    const current = this.live.get(name)
    if (current?.requests.size) busy('插件仍有正在处理的请求，请稍后重试')
    const owner = this.kernel.pluginServices().find(p => p.name === name)
    if (owner && !current) busy('此插件未以热加载模式启动，需重启')
    if (owner?.dependents.length) {
      busy('其他插件依赖该插件提供的服务，无法热切换')
    }
  }

  private guard(name: string, startup: boolean, unloading: boolean) {
    this.shutdown.signal.throwIfAborted()
    if (startup) return
    this.checkUnload(name)
    const workflows = this.kernel.getService<WorkflowsService>('workflows')
    const types = unloading ? this.kernel.getService<NodesService>('nodes')?.pluginTypes(name) : undefined
    if (workflows && !workflows.canChangePlugins?.(types)) busy('存在未结束的工作流，请结束后重试')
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
      const routeGroup = this.live.get(source.name)?.routeGroup ?? {}
      const plugin = reloadablePlugin(await loadHostPlugin(snapshot), requests, startup, routeGroup)
      return { snapshot, plugin, config, requests, routeGroup }
    } catch (error) {
      discard(dir)
      throw error
    }
  }

  private start(rev: Revision): Live {
    const before = this.kernel.errors.length
    const fiber = this.kernel.rootContext.plugin(rev.plugin, structuredClone(rev.config))
    if (fiber.state !== 'active' || this.kernel.errors.length !== before) {
      unload(fiber)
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
    if (source) this.guard(name, startup, false)
    const next = source ? await this.prepare(source, startup, signal) : undefined
    let replacement: Live | undefined
    let switching = false
    let publish: (() => void) | undefined
    try {
      signal.throwIfAborted()
      this.guard(name, startup, !source)
      if (next?.plugin.inject?.some(dep => !this.kernel.hasService(dep))) {
        throw new Error('Missing required host service: ' + next.plugin.inject.join(', '))
      }
      const modules = this.kernel.getService<ClientModules>('clientModules')
      if (next?.snapshot.client) {
        if (!modules) throw new Error('Missing clientModules service')
        publish = modules.prepare({ name, clientPath: next.snapshot.client })
      } else if (previous?.snapshot.client) publish = () => modules?.remove(name)
      switching = true
      if (previous) unload(previous.fiber)
      if (next) replacement = this.start(next)
      commit()
    } catch (error) {
      try {
        if (switching) {
          this.live.delete(name)
          // Never allocate more resources if the old or candidate revision
          // could still be running, including after a partially failed apply.
          if (error instanceof CleanupFailed) throw error
          if (replacement) unload(replacement.fiber)
          if (previous) {
            const restored = this.start(previous)
            this.live.set(name, restored)
            this.kernel.emit('flowx/hot-ready', restored.fiber.id)
          }
        }
      } catch (rollback) {
        const cleanup = rollback instanceof CleanupFailed
        const message = cleanup ? '插件清理失败，已停止热加载，请重启' : '恢复插件失败，请重启'
        this.blocked.add(name)
        this.failures.set(name, message)
        if (previous) {
          discard(previous.snapshot.dir)
          if (previous.snapshot.client) this.kernel.getService<ClientModules>('clientModules')?.remove(name)
          this.manifests.delete(name)
          this.kernel.emit('flowx/nodes-changed')
        }
        if (cleanup) throw new HttpError(500, 'PLUGIN_CLEANUP_FAILED', message)
        throw new HttpError(500, 'PLUGIN_ROLLBACK_FAILED', `${message}：${String(rollback)}`)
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
      if (source && options.installedDir) {
        const dir = options.installedDir
        const from = source.dir
        const path = (file: string) => join(dir, relative(from, file))
        source = { ...source, dir, entry: path(source.entry!), client: source.client && path(source.client) }
      }
      if (source) this.manifests.set(name, source)
      else this.manifests.delete(name)
      if (replacement) this.kernel.emit('flowx/hot-ready', replacement.fiber.id)
      this.kernel.emit('flowx/nodes-changed')
    }
  }
}
